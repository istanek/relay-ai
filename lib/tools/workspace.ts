import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import nodeFs, { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, lstatSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { homedir } from "node:os";
import { getSetting, recentRunWorkspaces, setSetting } from "../storage/db";
import { notStarted } from "./failures";
import { boundedNumber } from "../platform/limits";
import { developmentEnvironment } from "./runtimePaths";
import { runWindowsCommand } from "../platform/windowsJob";
import { rewriteChains } from "../security/powershellChains";
import { replaceFile } from "../platform/replaceFile";
import { assertOperationMayCommit, recordOperationResource, type OperationResource } from "./operationEffects";
import { processBirth } from "../platform/processOwner";

export const WORKSPACE_SETTING = "workspace.root";
export const MAX_READ_BYTES = 2 * 1024 * 1024;
const hash = (content: string) => createHash("sha256").update(content).digest("hex");

export function workspaceRoot(): string {
  if (process.env.SPARK_PORTABLE_FIXER === "1") {
    const root = process.env.AGENT_WORKSPACE;
    if (!root || !isAbsolute(root)) throw new Error("Start Portable Fixer with its portable launcher.");
    return resolve(root);
  }
  return resolve(/* turbopackIgnore: true */ getSetting(WORKSPACE_SETTING) || process.env.AGENT_WORKSPACE || join(homedir(), "Spark Workspace"));
}

export function setWorkspaceRoot(candidate: string): string {
  if (process.env.SPARK_PORTABLE_FIXER === "1") throw new Error("Portable Fixer keeps its workspace in the portable folder. Add read-only folders in Connection & access.");
  const raw = String(candidate ?? "").trim();
  if (!isAbsolute(raw)) throw new Error("Choose a full, absolute folder path.");
  const root = ensureWorkspace(resolve(raw));
  setSetting(WORKSPACE_SETTING, root);
  return root;
}

/**
 * Folders to offer beside the current one when the user chooses where to work: those of the latest runs that are
 * still folders on this computer, the most recent first. Nothing is stored for this; a folder no run used is not in it.
 */
export function recentWorkspaceRoots(limit = 5): string[] {
  const key = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  const current = key(workspaceRoot()), seen = new Set([current]);
  return recentRunWorkspaces(limit * 4).filter(path => {
    if (!path || seen.has(key(path))) return false;
    seen.add(key(path));
    try { return statSync(path).isDirectory(); } catch { return false; }
  }).slice(0, limit);
}

export const commandTimeoutMs = () => boundedNumber(process.env.AGENT_COMMAND_TIMEOUT_MS, 120000, 100, 600000);

export function ensureWorkspace(root = workspaceRoot()): string {
  let info;
  try { info = statSync(root); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    mkdirSync(root, { recursive: true });
    info = statSync(root);
  }
  // Windows rejects mkdir on an existing drive root, even with recursive: true.
  // Reads of a granted drive must not attempt to create that directory.
  if (!info.isDirectory()) throw new Error(`${root} is not a folder.`);
  return root;
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Lexical and real-path checks. Commands still require OS isolation for a sandbox. */
export function resolveInside(candidate: string, root = workspaceRoot()): string {
  ensureWorkspace(root);
  if (!candidate.trim()) throw new Error("A path is required.");
  const target = resolve(root, candidate);
  let parent = target;
  while (parent !== dirname(parent)) {
    try { lstatSync(parent); break; } catch { parent = dirname(parent); }
  }
  let actual: string;
  try { actual = realpathSync(parent); } catch { throw new Error(`Cannot resolve ${candidate}.`); }
  if (!inside(target, root) || !inside(actual, realpathSync(root))) {
    throw new Error(`${candidate} is outside the workspace ${root}.`);
  }
  return target;
}

/**
 * The command review's look at the disk (lib/security/commandSafety.ts, READ; asked by lib/tools/toolApprovals.ts):
 * whether a place a command names lies below the working folder there too. The place is walked name by name from the
 * folder's real path, and the walk may never leave the folder:
 * - a name that is no link is an entry of the folder the walk stands in, which is then entered;
 * - a link must lead, by its own text, to the working folder or below it, and its text is walked in turn: a step up
 *   in it is a step to the parent of the folder the walk stands in, never above the working folder. On Windows a
 *   text that holds a step up is refused instead: Windows takes such steps out of the text (`jin\..` is nothing
 *   to it, whatever `jin` leads to), which is another place than the walk's as soon as `jin` is a link;
 * - a name that is not there ends the walk. For a name the command wrote that is a yes: nothing of the rest is
 *   there either, and it would be below. For a name out of a link's text it is a no: the walk reads the disk
 *   through Node and the shell through the operating system, and where the two differ about a name the system may
 *   find what Node does not. A link that leads to nothing therefore asks. (One such link the walk does not see at
 *   all: on Windows a junction written as a volume path that leads to nothing is "not there" to lstat. The shell
 *   can remove only that junction, which sits in the folder.);
 * - text that comes from the disk is taken only when Node can spell it: the working folder's real path, a link's
 *   text, and on Windows a name's real path. Each is read as bytes; one that is not valid UTF-8, or that Node
 *   could only write with a replacement character (a name with half of a UTF-16 pair), is refused. Taken as
 *   text it would name a folder that is not there, below which every name the command wrote is "not found";
 * - the walk must end below the working folder, not on it.
 * So a place counts only when its own name sits below the folder (a deletion with no separator after the name
 * removes that entry, which for a link is not where the link leads), what it leads to lies below the folder (a
 * deletion with a separator after the name, and a `cd`, go there; a link back to the folder itself would empty it),
 * and no name on the way leads out, wherever the way ends.
 *
 * Why the walk and not the operating system's real path of the place. A real path says where a way ends for the
 * process that asks. A link out and a second one back in (`out -> elsewhere`, `elsewhere/back -> sub`) end in the
 * folder while `out/back` is an entry of another; and Linux leads a link to /proc/self/cwd to the app's folder for
 * the app and to the command's folder for rm. A link's own text is the same for every process.
 *
 * What the names are compared with. On Windows a name that lstat calls a folder may be a junction to a volume path
 * (lib/platform/removeTree.ts), so each name's real path must be an entry of the folder the walk stands in. Paths
 * are compared to the letter: path.relative folds case on Windows by JavaScript's table, in which the Kelvin sign
 * is a `k`, and to Windows a folder named with it is another folder. A link whose text spells the working folder
 * otherwise than its real path does therefore asks.
 *
 * The disk is asked itself, not through Electron's own fs, on which the app's server runs. That fs takes a name
 * that ends in .asar for an archive and keeps what it first saw of such a name: a file the app has looked at and a
 * link then replaced stayed "not there" to it (shown by Main on Electron 44.4.1, 2026-12-21). lib/platform/
 * removeTree.ts reaches the disk the same way.
 *
 * Undefined, and so nothing is read that way, for a working folder that is not written as the platform's own shell
 * takes it: the review picks sh's reading or PowerShell's by the shape of that path. False for every place of a
 * working folder that is a whole disk in fact (a link to its root), and for a path that is not that folder as it was
 * given, a separator and names. The disk is asked as it is when the command is judged, which is before it runs. A
 * working folder that is not there is not made for the question.
 *
 * What a look costs. It runs on the server's own thread, as the approval does. A place is at most LOOK_STEPS names,
 * each one lstat and on Windows one real path; the review puts at most 16 places of one command (READ_PLACES,
 * lib/security/commandSafety.ts). That is some 2,000 calls for the largest command it reads, which only links
 * that lead to each other reach; a cleanup of a few folders costs a few.
 */
const LOOK_STEPS = 64;
const diskFs: typeof nodeFs = process.versions.electron ? process.getBuiltinModule("original-fs") as typeof nodeFs : nodeFs;
export const liesBelow = (workspace: string): ((path: string) => boolean) | undefined => {
  const windows = process.platform === "win32";
  if (windows ? !/^[a-z]:[\\/]/i.test(workspace) : !workspace.startsWith("/")) return undefined;
  // A drive's letter counts in either case, the one thing Windows itself does not tell apart in a path's text.
  const spelled = (path: string) => windows && /^[a-z]:/.test(path) ? path[0].toUpperCase() + path.slice(1) : path;
  // The names of a path's text. Under sh a backslash is a character of a name.
  const written = workspace.replace(/[\\/]+$/, ""), named = (text: string) => text.split(windows ? /[\\/]/ : "/").filter(Boolean);
  // What Node makes of a path's bytes, when those bytes are that text again and hold no replacement character; else nothing.
  const text = (bytes: Buffer) => {
    const made = bytes.toString("utf8");
    return Buffer.from(made, "utf8").equals(bytes) && !made.includes("\uFFFD") ? made : "";
  };
  let root = "";
  return path => {
    try {
      if (!root) root = spelled(text(diskFs.realpathSync.native(workspace, { encoding: "buffer" })));
      const below = path.slice(written.length);
      if (!root || dirname(root) === root || !path.startsWith(written) || (below && !(windows ? /^[\\/]/ : /^\//).test(below))) return false;
      const names = named(below);
      // linked: how many names at the front of the list came out of a link's text.
      let folder = root, linked = 0;
      for (let steps = 0; names.length; steps++) {
        if (steps >= LOOK_STEPS) return false;
        const name = names.shift()!, ofLink = linked > 0;
        if (ofLink) linked--;
        if (name === ".") continue;
        if (name === "..") {
          if (folder === root) return false;
          folder = dirname(folder);
          continue;
        }
        const entry = join(folder, name), info = diskFs.lstatSync(entry, { throwIfNoEntry: false });
        if (!info) return !ofLink;
        if (info.isSymbolicLink()) {
          const leads = spelled(text(diskFs.readlinkSync(entry, { encoding: "buffer" })));
          if (!leads || (isAbsolute(leads) && leads !== root && !leads.startsWith(root + sep))) return false;
          const rest = named(isAbsolute(leads) ? leads.slice(root.length) : leads);
          // On Windows a step up in the text is taken out of the text, and a colon in a name is no part of a name.
          if (windows && rest.some(part => part === ".." || part.includes(":"))) return false;
          if (isAbsolute(leads)) folder = root;
          names.unshift(...rest);
          linked += rest.length;
          continue;
        }
        const real = windows ? text(diskFs.realpathSync.native(entry, { encoding: "buffer" })) : entry;
        if (!real || dirname(real) !== folder) return false;
        folder = real;
      }
      return folder !== root;
    } catch { return false; }
  };
};

export const displayPath = (absolute: string, root = workspaceRoot()) => relative(root, absolute) || ".";

/** A confirmed pre-write conflict. No rename or file mutation has happened. */
export class WorkspaceHashConflict extends Error {
  readonly path: string;
  readonly expectedHash: string;
  readonly actualHash: string;
  constructor(path: string, expectedHash: string, actualHash: string) {
    super("The file changed since it was read. Read it again before writing.");
    this.name = "WorkspaceHashConflict";
    this.path = path; this.expectedHash = expectedHash; this.actualHash = actualHash;
  }
}

/** Invalid input is not evidence that the file changed. In particular it must
 * not enter HTML version recovery or encourage another identical stale read. */
export function validateExpectedHash(value: unknown): void {
  if (value === undefined || value === "") return;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    const detail = typeof value === "string" ? ` Received ${value.length} characters.` : "";
    throw new Error(`Invalid expected_hash: copy the complete 64-character hexadecimal sha256 from read_file.${detail} Correct the argument; this does not mean the file changed. No file was written. Use an empty hash only when creating a new file.`);
  }
}

/** The nearest thing above `target` that is there: the folder a write goes into, or a file that stands in its place. */
function nearestAbove(target: string): string {
  let path = dirname(target);
  while (!existsSync(path) && dirname(path) !== path) path = dirname(path);
  return path;
}

/**
 * Makes the folder of a new file. A model that means to create a folder may write an empty file with its name, and then
 * every write into it fails with "EEXIST: file already exists, mkdir …", which reads as if the folder were there: a real
 * one made the folder again, was told that it had worked, and never got out (2026-12-25). So the file is named as such.
 */
function makeFolderFor(target: string, root: string) {
  try { mkdirSync(dirname(target), { recursive: true }); }
  catch (error) {
    const above = nearestAbove(target); if (statSync(above).isDirectory()) throw error;
    throw Object.assign(new Error(`${displayPath(above, root)} is a file, not a folder, so nothing can be written into it. Nothing was written.`
      + " If you created that file in this task by mistake, delete it and send this call again: missing folders are made by the write itself."
      + " If it was there before, leave it and write to another folder."), { code: (error as NodeJS.ErrnoException).code });
  }
}

export function writeWorkspaceFile(path: string, content: string, root = workspaceRoot(), expectedHash?: string) {
  validateExpectedHash(expectedHash);
  if (Buffer.byteLength(content) > MAX_READ_BYTES) throw new Error("A single file write is limited to 2 MiB.");
  const target = resolveInside(path, root);
  let replaced = false;
  try { statSync(target); replaced = true; } catch { /* New file. */ }
  if (expectedHash !== undefined) {
    const actual = replaced ? hash(readFileSync(target, "utf8")) : "";
    if (actual !== expectedHash) throw new WorkspaceHashConflict(displayPath(target, root), expectedHash, actual);
  }
  assertOperationMayCommit();
  makeFolderFor(target, root);
  const temp = join(dirname(target), `.spark-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
    replaceFile(temp, target);
  } finally {
    try { unlinkSync(temp); } catch { /* Renamed, or never created. */ }
  }
  const sha256 = hash(content);
  if (hash(readFileSync(target, "utf8")) !== sha256) throw new Error("The file changed immediately after writing. Read it again.");
  return { path: displayPath(target, root), bytes: Buffer.byteLength(content), replaced, sha256, verified: true };
}

/**
 * Whether read_file can show this file as it is: within the size limit, no NUL byte, valid UTF-8. A sound, a font, a
 * PDF or a text in another encoding is not, and nothing may demand that such a file be read.
 */
export function readableAsText(path: string, root = workspaceRoot()): boolean {
  try {
    const target = resolveInside(path, root), info = statSync(target);
    if (!info.isFile() || info.size > MAX_READ_BYTES) return false;
    const bytes = readFileSync(target);
    return !bytes.includes(0) && Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes);
  } catch { return false; }
}

export function readWorkspaceFile(path: string, root = workspaceRoot(), startLine = 1, maxLines?: number) {
  const target = resolveInside(path, root);
  const info = statSync(target);
  if (!info.isFile()) throw new Error(`${path} is not a file.`);
  if (info.size > MAX_READ_BYTES) throw new Error(`${path} is larger than the 2 MiB text-file limit.`);
  const text = readFileSync(target, "utf8");
  if (text.includes("\0")) throw new Error("This looks like a binary file. Use an attachment for documents or images.");
  const lines = text.split(/\r?\n/);
  const start = boundedNumber(startLine, 1, 1, Math.max(1, lines.length));
  const count = maxLines === undefined ? lines.length : boundedNumber(maxLines, 200, 1, 2000);
  return { path: displayPath(target, root), bytes: info.size, sha256: hash(text),
    startLine: start, totalLines: lines.length, truncated: start > 1 || count < lines.length,
    content: start === 1 && count >= lines.length ? text : lines.slice(start - 1, start - 1 + count).join("\n") };
}

/**
 * The same text with the line endings the file uses. A Windows file holds \r\n and a model writing a multi-line
 * old_text into a tool call reliably sends \n, so an edit that is correct to the character fails on bytes nobody
 * can see, and the next attempt fails the same way. This is not fuzzy matching: the text still has to match
 * exactly, once the invisible difference is removed.
 */
function withFileLineEndings(text: string, file: string): string {
  const fileHasCrlf = file.includes("\r\n"), textHasCrlf = text.includes("\r\n");
  if (fileHasCrlf === textHasCrlf) return text;
  return fileHasCrlf ? text.replace(/\r?\n/g, "\r\n") : text.replace(/\r\n/g, "\n");
}

/**
 * Why an edit's old_text did not match, in terms the caller can act on.
 *
 * "Read the file again and copy its exact text" is true and useless: it was observed sending an agent
 * to re-read a 174 KB file three times in one run, failing identically each time, because nothing told
 * it *what* differed. The file is right here, so the mismatch can be located instead of guessed at.
 *
 * Lines are compared with their surrounding whitespace removed, which is how the common failures look -
 * indentation lost on the way through a tool call, a trailing space, a block re-indented since it was
 * read. Nothing is edited on that basis: the quoted file text is for the caller to copy, and the match
 * itself stays exact. Whitespace is not noise in every language, and this code cannot tell which.
 */
const SHOW = 200;
const LINES = /\r?\n/;
const quote = (text: string) => JSON.stringify(text.length > SHOW ? `${text.slice(0, SHOW)}…` : text);

export function describeMissingEdit(oldText: string, content: string): string {
  const wanted = oldText.split(LINES), fileLines = content.split(LINES);
  const from = wanted.findIndex(line => line.trim());
  if (from === -1) return "old_text was not found: it is only whitespace. Copy a line that has text on it.";
  const same = (a: string, b: string) => a.trim() === b.trim();
  let best = { matched: 0, at: -1 };
  for (let index = 0; index < fileLines.length; index++) {
    if (!same(fileLines[index], wanted[from])) continue;
    let matched = 0;
    while (from + matched < wanted.length && index + matched < fileLines.length && same(fileLines[index + matched], wanted[from + matched])) matched++;
    if (matched > best.matched) best = { matched, at: index };
  }
  if (best.at === -1) return `old_text was not found, and none of it is in the file: its first line ${quote(wanted[from].trim())} does not appear. Check the path, or read the file to see what is there.`;
  const line = best.at + 1;
  if (from + best.matched >= wanted.length) {
    const actual = fileLines.slice(best.at, best.at + best.matched).join("\n");
    return `old_text was not found, but the same text is at line ${line} with different whitespace. Copy it exactly as the file has it: ${quote(actual)}`;
  }
  const differs = best.at + best.matched;
  return `old_text was not found. Its first ${best.matched} line${best.matched === 1 ? " matches" : "s match"} at line ${line}; line ${differs + 1} differs. The file has ${quote(fileLines[differs] ?? "")}, old_text has ${quote(wanted[from + best.matched])}.`;
}

export function editWorkspaceFile(path: string, oldText: string, newText: string, root = workspaceRoot(), expectedHash?: string) {
  validateExpectedHash(expectedHash);
  if (!oldText) throw new Error("old_text must not be empty. Use write_file to create a file.");
  const file = readWorkspaceFile(path, root);
  if (expectedHash !== undefined && file.sha256 !== expectedHash) throw new WorkspaceHashConflict(file.path, expectedHash, file.sha256);
  return writeWorkspaceFile(path, previewTextEdit(file.content, oldText, newText), root, expectedHash ?? file.sha256);
}

/** Shared with script approval: inspect exactly the replacement that would be written, without changing a file. */
export function previewTextEdit(content: string, oldText: string, newText: string): string {
  if (!oldText) throw new Error("old_text must not be empty. Use write_file to create a file.");
  let needle = oldText, first = content.indexOf(needle);
  if (first === -1) {
    const adjusted = withFileLineEndings(oldText, content);
    if (adjusted !== needle) { needle = adjusted; first = content.indexOf(needle); }
  }
  if (first === -1) throw new Error(describeMissingEdit(oldText, content));
  const second = content.indexOf(needle, first + 1);
  if (second !== -1) {
    const lineOf = (index: number) => content.slice(0, index).split(LINES).length;
    throw new Error(`old_text matches more than once, at line ${lineOf(first)} and line ${lineOf(second)}. Include more surrounding text so only one place matches.`);
  }
  // The replacement takes the file's endings too, so an edit does not leave one block in the other convention.
  const replacement = withFileLineEndings(newText, content);
  return content.slice(0, first) + replacement + content.slice(first + needle.length);
}

/** Large blocks can be replaced without echoing their old bytes into a tool call.
 * A full-file hash is mandatory; line numbers alone are never a write authority. */
export function editWorkspaceLines(path: string, startLine: number, endLine: number, newText: string, root = workspaceRoot(), expectedHash?: string) {
  if (!expectedHash || !/^[a-f0-9]{64}$/i.test(expectedHash)) throw new Error("Line-range edits require the full SHA-256 from read_file in expected_hash.");
  const file = readWorkspaceFile(path, root);
  if (file.sha256 !== expectedHash) throw new WorkspaceHashConflict(file.path, expectedHash, file.sha256);
  return writeWorkspaceFile(path, previewLineEdit(file.content, startLine, endLine, newText), root, expectedHash);
}

/** Pure counterpart to editWorkspaceLines; validation and write freshness remain in the caller. */
export function previewLineEdit(content: string, startLine: number, endLine: number, newText: string): string {
  const lines = content.split(/(?<=\n)/);
  if (content.endsWith("\n")) lines.push("");
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine || endLine > lines.length) throw new Error(`Choose an inclusive line range within 1–${lines.length}.`);
  const removed = lines.slice(startLine - 1, endLine).join("");
  const ending = removed.endsWith("\r\n") ? "\r\n" : removed.endsWith("\n") ? "\n" : "";
  const replacement = newText && ending && !newText.endsWith("\n") ? newText + ending : newText;
  return lines.slice(0, startLine - 1).join("") + replacement + lines.slice(endLine).join("");
}

export type WorkspaceEntry = { path: string; kind: "file" | "folder"; bytes: number };

export function listWorkspace(path = ".", depth = 3, root = workspaceRoot()): WorkspaceEntry[] {
  const start = resolveInside(path, root);
  const skip = new Set(["node_modules", ".git", ".next", "dist", "__pycache__", ".venv"]);
  const found: WorkspaceEntry[] = [];
  const walk = (dir: string, left: number) => {
    if (found.length >= 500) return;
    for (const entry of readdirSync(dir).sort()) {
      if (found.length >= 500) return;
      if (skip.has(entry)) continue;
      const full = join(dir, entry);
      let info;
      try { info = lstatSync(full); } catch { continue; }
      // Also skip junctions: a directory listing must not traverse outside the root.
      if (info.isSymbolicLink()) continue;
      if (!info.isDirectory() && !info.isFile()) continue;
      found.push({ path: displayPath(full, root), kind: info.isDirectory() ? "folder" : "file", bytes: info.isDirectory() ? 0 : info.size });
      if (info.isDirectory() && left > 1) {
        try { walk(resolveInside(full, root), left - 1); } catch { /* Inaccessible folder. */ }
      }
    }
  };
  walk(start, boundedNumber(depth, 3, 1, 20));
  return found;
}

/**
 * What a folder costs, for the workspace browser.
 *
 * `listWorkspace` reports a folder as 0 bytes, because the agent's `list_files` must not walk a
 * whole tree to answer a question about one directory. The browser has the opposite need: the
 * complaint it exists to answer is "where did 128 MB go", and a 24 MB generated image looks exactly
 * like a 4 kB note in a list of names. So this walks once, here, and nowhere near the tool path.
 *
 * `entries` is each immediate child's weight - a folder's whole subtree, a file its own size.
 * `largest` is the heaviest files anywhere beneath, which is usually the answer on its own.
 * The walk stops at WEIGHT_LIMIT entries and says so, so a folder someone pointed at a source tree
 * cannot hang the panel.
 */
const WEIGHT_LIMIT = 50000;
const LARGEST = 5;
export type WorkspaceWeight = { bytes: number; files: number; entries: Record<string, number>; largest: { path: string; bytes: number }[]; limited: boolean };

export function workspaceWeight(path = ".", root = workspaceRoot()): WorkspaceWeight {
  const start = resolveInside(path, root);
  const skip = new Set(["node_modules", ".git", ".next", "dist", "__pycache__", ".venv"]);
  const largest: { path: string; bytes: number }[] = [];
  let seen = 0, limited = false, files = 0;
  const walk = (dir: string): number => {
    let total = 0;
    let names: string[];
    try { names = readdirSync(dir); } catch { return 0; }
    for (const entry of names) {
      if (seen >= WEIGHT_LIMIT) { limited = true; return total; }
      if (skip.has(entry)) continue;
      const full = join(dir, entry);
      let info;
      try { info = lstatSync(full); } catch { continue; }
      // A junction or symlink is not followed: its target may be outside the root, and counting it
      // here would charge this folder for bytes it does not hold.
      if (info.isSymbolicLink()) continue;
      seen++;
      if (info.isDirectory()) { total += walk(full); continue; }
      if (!info.isFile()) continue;
      files++;
      total += info.size;
      largest.push({ path: displayPath(full, root), bytes: info.size });
      if (largest.length > LARGEST * 4) { largest.sort((a, b) => b.bytes - a.bytes); largest.length = LARGEST; }
    }
    return total;
  };
  const entries: Record<string, number> = {};
  let names: string[] = [];
  try { names = readdirSync(start).sort(); } catch { /* Unreadable: an empty weight is still an answer. */ }
  let bytes = 0;
  for (const entry of names) {
    if (skip.has(entry)) continue;
    const full = join(start, entry);
    let info;
    try { info = lstatSync(full); } catch { continue; }
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) { const weight = walk(full); entries[displayPath(full, root)] = weight; bytes += weight; continue; }
    if (!info.isFile()) continue;
    seen++; files++; bytes += info.size;
    entries[displayPath(full, root)] = info.size;
    largest.push({ path: displayPath(full, root), bytes: info.size });
  }
  largest.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  largest.length = Math.min(largest.length, LARGEST);
  return { bytes, files, entries, largest, limited };
}

export function searchWorkspace(query: string, path = ".", root = workspaceRoot()) {
  if (!query) throw new Error("A literal search query is required.");
  const target = resolveInside(path, root), info = statSync(target);
  const entries: WorkspaceEntry[] = info.isFile()
    ? [{ path: displayPath(target, root), kind: "file", bytes: info.size }]
    : listWorkspace(path, 20, root);
  const matches: { path: string; line: number; text: string }[] = [];
  let scanned = 0;
  for (const entry of entries) {
    if (entry.kind !== "file" || entry.bytes > MAX_READ_BYTES) continue;
    try {
      const file = readWorkspaceFile(entry.path, root);
      scanned += 1;
      for (const [index, line] of file.content.split(/\r?\n/).entries()) {
        if (line.includes(query)) matches.push({ path: entry.path, line: index + 1, text: line.slice(0, 500) });
        if (matches.length >= 100) return { matches, scanned, truncated: true };
      }
    } catch { /* Binary or unreadable. */ }
  }
  return { matches, scanned, truncated: entries.length >= 500 };
}

export type CommandResult = {
  command: string; exitCode: number | null; timedOut: boolean; cancelled: boolean;
  stdout: string; stderr: string; ms: number; outputTruncated: boolean; terminationError: string;
  terminationProof?: { kind: "windows-job" | "posix-process-group"; empty: true; primaryPid: number; started: boolean };
};

/** Commands are autonomous, bounded and cancellable, but NOT an OS sandbox. */
export function runWorkspaceCommand(command: string, timeoutMs = commandTimeoutMs(), root = workspaceRoot(), signal?: AbortSignal): Promise<CommandResult> {
  return startWorkspaceCommand(command, boundedNumber(timeoutMs, 120000, 100, 600000), root, signal);
}

/** What a caller watching a running command (lib/tools/backgroundCommands.ts) gets besides the final result: the
 * command's pid, its output as it arrives, a synchronous kill for process exit, and extra environment. */
export type CommandWatch = {
  resourceRole?: OperationResource["role"]; onResource?: (identity: Promise<OperationResource>) => void;
  program?: { executable: string; args: string[] }; onInput?: (send: (text: string) => Promise<void>) => void;
  env?: Record<string, string>; environment?: NodeJS.ProcessEnv; onStart?: (pid: number) => void; onHost?: (pid: number) => void; onOutput?: (stream: "stdout" | "stderr", text: string) => void; onSpawn?: (killNow: () => void) => void;
};

/** The same containment and && rewrite as runWorkspaceCommand, with the caller's own time bound. */
export function startWorkspaceCommand(command: string, timeoutMs: number, root: string, signal?: AbortSignal, watch: CommandWatch = {}): Promise<CommandResult> {
  // Nothing runs yet: a Stop or a missing folder here leaves no outcome to review (lib/tools/toolOperations.ts).
  try { assertOperationMayCommit(signal); ensureWorkspace(root); } catch (error) { throw notStarted(error); }
  const caller = watch, journalController = new AbortController();
  signal = signal ? AbortSignal.any([signal, journalController.signal]) : journalController.signal;
  let resource: OperationResource = { kind: process.platform === "win32" ? "windows-job" : "posix-process-group", role: watch.resourceRole ?? "foreground", pid: 0, started: "" };
  let identity = Promise.resolve(resource), hostBirth: Promise<string> = Promise.resolve("");
  const persist = () => {
    try { recordOperationResource(resource); }
    catch (error) { journalController.abort(error); }
  };
  watch = { ...caller,
    onHost: pid => {
      resource = { ...resource, hostPid: pid }; persist(); // Before the native job can start user code.
      hostBirth = processBirth(pid); caller.onHost?.(pid);
    },
    onStart: pid => {
      resource = { ...resource, pid }; persist(); // Synchronous PID first; never wait for a birth probe to journal ownership.
      identity = Promise.all([processBirth(pid), hostBirth]).then(([started, hostStarted]) => {
        resource = { ...resource, started, ...(resource.hostPid ? { hostStarted } : {}) }; persist(); return resource;
      });
      caller.onResource?.(identity); caller.onStart?.(pid);
    },
  };
  const recorded = async (result: CommandResult) => { await identity; return result; };
  const started = Date.now(), env = { ...(watch.environment ?? developmentEnvironment(root)), ...watch.env };
  if (process.platform === "win32") {
    // Windows PowerShell 5.1 has no && or ||; the result still reports the command as the model wrote it.
    return runWindowsCommand(rewriteChains(command), timeoutMs, root, env, signal, watch)
      .then(result => recorded({ command, ...result, ms: Date.now() - started }));
  }
  return new Promise<CommandResult>((resolveResult) => {
    const child = spawn(watch.program?.executable ?? "/bin/sh", watch.program?.args ?? ["-c", command], { cwd: root, env, detached: true, stdio: [watch.onInput ? "pipe" : "ignore", "pipe", "pipe"] });
    if (child.stdin) { child.stdin.on("error", () => {}); watch.onInput?.(text => new Promise<void>((resolve, reject) => {
      if (signal?.aborted || child.stdin!.destroyed || child.stdin!.writableEnded) { reject(signal?.reason ?? new Error("The contained process input is closed.")); return; }
      child.stdin!.write(text, error => error ? reject(error) : resolve());
    })); }
    const limit = 2 * 1024 * 1024;
    const outputs = { stdout: "", stderr: "" };
    const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    let outputTruncated = false;
    let timedOut = false;
    let cancelled = false;
    let terminationError = "";
    let finishing = false, finished = false, closed = false;
    let forcedFinish: ReturnType<typeof setTimeout> | undefined;
    const append = (key: "stdout" | "stderr", text: string) => {
      if (text) watch.onOutput?.(key, text);
      outputs[key] += text;
      if (outputs[key].length > limit) {
        outputs[key] = outputs[key].slice(0, limit / 2) + outputs[key].slice(-limit / 2);
        outputTruncated = true;
      }
    };
    // The proof below covers the owned group, not descendants which deliberately
    // escape it via setsid. These commands are not an OS sandbox.
    if (child.pid) {
      const pid = child.pid;
      watch.onSpawn?.(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* Already gone. */ } });
      watch.onStart?.(pid);
    }
    child.stdout!.on("data", (chunk: Buffer) => append("stdout", decoders.stdout.write(chunk)));
    child.stderr!.on("data", (chunk: Buffer) => append("stderr", decoders.stderr.write(chunk)));
    const groupGone = () => {
      if (!child.pid) return true;
      try { process.kill(-child.pid, 0); return false; }
      catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
    };
    const kill = () => {
      if (child.pid) try { process.kill(-child.pid, "SIGKILL"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") terminationError = "Could not signal the owned process group."; }
      // Escaped descendants can keep inherited pipes open. A bounded callback
      // returns uncertainty rather than leaving the tool promise hung forever.
      forcedFinish ??= setTimeout(() => { void finish(null); }, 5000);
    };
    const abort = () => { cancelled = true; kill(); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.on("error", error => append("stderr", `\n${error.message}`));
    const finish = async (code: number | null) => {
      if (finishing || finished) return;
      finishing = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (!groupGone()) kill(); // A shell may exit while its background child is still writing.
      const deadline = Date.now() + 5000;
      while (!groupGone() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      const empty = groupGone();
      if (!empty) terminationError ||= "Owned process group termination was not confirmed; writer ownership retained.";
      if (!closed) terminationError ||= "Process streams did not close after cancellation; a descendant may still be running.";
      // A signal can fail while the child is exiting on its own. A later empty
      // group and closed streams prove local settlement despite that transient
      // failure; without both proofs the uncertainty must remain recorded.
      if (empty && closed && terminationError === "Could not signal the owned process group.") terminationError = "";
      clearTimeout(forcedFinish);
      append("stdout", decoders.stdout.end());
      append("stderr", decoders.stderr.end());
      child.stdout!.destroy(); child.stderr!.destroy(); child.stdin?.destroy();
      finished = true;
      resolveResult({ command, exitCode: code, timedOut, cancelled, ...outputs, ms: Date.now() - started, outputTruncated, terminationError,
        ...(empty ? { terminationProof: { kind: "posix-process-group", empty: true, primaryPid: child.pid ?? 0, started: Boolean(child.pid) } as const } : {}) });
    };
    child.on("close", code => { closed = true; void finish(code); });
  }).then(recorded);
}
