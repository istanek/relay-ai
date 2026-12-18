import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * What is kept with a command the user allowed a scheduled task to run without waiting after outside content
 * (owner's decision of 2026-12-18; the rule is in lib/tools/untrustedContent.ts, the rows in lib/storage/db.ts).
 *
 * The text of an allowed command is fixed, but `node scripts/report.mjs` runs a file, and a file write is not held
 * after outside content: a run that a page talked into it could rewrite the script and then call the allowed command.
 * So the places in the workspace that the command names are kept with it as they were when the user allowed it: a
 * file with the SHA-256 of its bytes, anything else as "no file there". The command waits again as soon as one of
 * them differs, and the card says which.
 *
 * Not covered by this, and guarded by the hold on the task's commands instead (lib/tools/toolApprovals.ts): a file
 * the command does not name, such as a module its script loads, a folder it is pointed at, or a script found by the
 * shell under a shorter name (`.\build` for `build.cmd`).
 */
export type CommandFile = { path: string; sha256: string | null };
/**
 * The workspace's own path check (resolveInside of lib/tools/workspace.ts): the absolute path of a place below the
 * folder, or an error for one outside it. Handed in by the caller, so that this module imports nothing of the app.
 */
export type InsideWorkspace = (candidate: string, root: string) => string;

/** How many places one command may name. A command that names more is not offered for a task's list. */
const NAMES = 40;
/** A file larger than this is not read for a fingerprint; a command that names one is not offered either. */
const MAX_BYTES = 32 * 1024 * 1024;
const WINDOWS = process.platform === "win32";

/**
 * The words of a command that can name a file: what stands between quotes, whole and in its parts (a quoted
 * `bash -c 'python run.py'` names run.py), and the rest split at spaces and at the shell's own signs. A word with a
 * wildcard names no one file.
 */
function words(command: string, quoted = false): string[] {
  const found: string[] = [];
  for (const match of command.matchAll(/"([^"]*)"|'([^']*)'|([^\s"'`;|&<>()\[\]{}=,]+)/g)) {
    const inner = match[1] ?? match[2], word = (inner ?? match[3]).trim();
    if (!word || /[*?]/.test(word)) continue;
    found.push(word);
    if (inner !== undefined && !quoted) found.push(...words(inner, true));
  }
  return found;
}

/** The SHA-256 of the file at a path below the workspace, or null where there is no regular file. */
function fingerprintOf(absolute: string, shown: string): string | null {
  let size: number;
  try { const info = statSync(absolute); if (!info.isFile()) return null; size = info.size; } catch { return null; }
  if (size > MAX_BYTES) throw new Error(`${shown} is too large to fingerprint.`);
  return createHash("sha256").update(readFileSync(absolute)).digest("hex");
}

/**
 * The places in the workspace that a command names, each with the fingerprint of the file there or null. Throws for a
 * command that names more places than are kept, or a file too large to read: such a command cannot be allowed.
 */
export function commandFiles(command: string, workspace: string, inside: InsideWorkspace): CommandFile[] {
  const files = new Map<string, CommandFile>();
  for (const word of words(command)) {
    let absolute: string;
    try { absolute = inside(word, workspace); } catch { continue; }
    const path = relative(workspace, absolute).replaceAll("\\", "/"), key = WINDOWS ? path.toLowerCase() : path;
    if (!path || files.has(key)) continue;
    if (files.size >= NAMES) throw new Error(`This command names more than ${NAMES} places in the folder.`);
    files.set(key, { path, sha256: fingerprintOf(absolute, path) });
  }
  return [...files.values()];
}

/** What differs from when the command was allowed, as the card says it; null while every place it names is as it was. */
export function changedFile(files: readonly CommandFile[], workspace: string, inside: InsideWorkspace, since = "when you allowed this command"): string | null {
  for (const file of files) {
    let now: string | null;
    try { now = fingerprintOf(inside(file.path, workspace), file.path); }
    catch (error) { return error instanceof Error ? error.message.replace(/\.$/, "") : `${file.path} cannot be read`; }
    if (now === file.sha256) continue;
    if (now === null) return `${file.path} is no longer there`;
    return file.sha256 === null ? `${file.path} was not there ${since}` : `${file.path} is not the file it was ${since}`;
  }
  return null;
}

/** The stored list of a command's files; a row that cannot be read names a place that never matches, so the command waits. */
export function storedFiles(json: string): CommandFile[] {
  try {
    const value: unknown = JSON.parse(json);
    if (Array.isArray(value) && value.every(item => item && typeof item.path === "string" && (item.sha256 === null || typeof item.sha256 === "string"))) {
      return value as CommandFile[];
    }
  } catch { /* As below. */ }
  return [{ path: ".", sha256: "unreadable" }];
}

/**
 * A file that is no script by its name and still decides what a command runs: git's own files (its config can name a
 * program for `git status` or `git push` to start, its hooks run on commit and push), the settings and lock files of
 * package managers, and a dotenv file. Scripts themselves are judged where writes are (lib/tools/toolApprovals.ts).
 */
const STEERS = new RegExp("(?:^|[\\\\/])\\.git[\\\\/]|(?:^|[\\\\/])(?:\\.gitmodules|\\.npmrc|\\.yarnrc(?:\\.yml)?|\\.pnpmfile\\.cjs|\\.env(?:\\.[^\\\\/]*)?"
  + "|package-lock\\.json|npm-shrinkwrap\\.json|yarn\\.lock|pnpm-lock\\.yaml|requirements[^\\\\/]*\\.txt|pyproject\\.toml|setup\\.cfg"
  + "|Pipfile(?:\\.lock)?|poetry\\.lock)$", "i");
export const steersCommands = (path: string): boolean => STEERS.test(path.trim());

/** Two spellings of one folder: a task's workspace as it was stored and as a run was given it. */
export function sameFolder(left: string, right: string): boolean {
  const a = resolve(left), b = resolve(right);
  return WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b;
}
