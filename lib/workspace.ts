import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, lstatSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { homedir } from "node:os";
import { getSetting, setSetting } from "./db";
import { boundedNumber } from "./limits";
import { developmentEnvironment } from "./runtimePaths";

export const WORKSPACE_SETTING = "workspace.root";
export const MAX_READ_BYTES = 2 * 1024 * 1024;
const hash = (content: string) => createHash("sha256").update(content).digest("hex");

export function workspaceRoot(): string {
  return resolve(/* turbopackIgnore: true */ getSetting(WORKSPACE_SETTING) || process.env.AGENT_WORKSPACE || join(homedir(), "Spark Workspace"));
}

export function setWorkspaceRoot(candidate: string): string {
  const raw = String(candidate ?? "").trim();
  if (!isAbsolute(raw)) throw new Error("Choose a full, absolute folder path.");
  const root = ensureWorkspace(resolve(raw));
  setSetting(WORKSPACE_SETTING, root);
  return root;
}

export const commandTimeoutMs = () => boundedNumber(process.env.AGENT_COMMAND_TIMEOUT_MS, 120000, 100, 600000);

export function ensureWorkspace(root = workspaceRoot()): string {
  mkdirSync(root, { recursive: true });
  if (!statSync(root).isDirectory()) throw new Error(`${root} is not a folder.`);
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

export const displayPath = (absolute: string, root = workspaceRoot()) => relative(root, absolute) || ".";

export function writeWorkspaceFile(path: string, content: string, root = workspaceRoot(), expectedHash?: string) {
  if (Buffer.byteLength(content) > MAX_READ_BYTES) throw new Error("A single file write is limited to 2 MiB.");
  const target = resolveInside(path, root);
  let replaced = false;
  try { statSync(target); replaced = true; } catch { /* New file. */ }
  if (expectedHash !== undefined) {
    const actual = replaced ? hash(readFileSync(target, "utf8")) : "";
    if (actual !== expectedHash) throw new Error("The file changed since it was read. Read it again before writing.");
  }
  mkdirSync(dirname(target), { recursive: true });
  const temp = join(dirname(target), `.spark-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
    renameSync(temp, target);
  } finally {
    try { unlinkSync(temp); } catch { /* Renamed, or never created. */ }
  }
  const sha256 = hash(content);
  if (hash(readFileSync(target, "utf8")) !== sha256) throw new Error("The file changed immediately after writing. Read it again.");
  return { path: displayPath(target, root), bytes: Buffer.byteLength(content), replaced, sha256, verified: true };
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

export function editWorkspaceFile(path: string, oldText: string, newText: string, root = workspaceRoot(), expectedHash?: string) {
  if (!oldText) throw new Error("old_text must not be empty. Use write_file to create a file.");
  const file = readWorkspaceFile(path, root);
  const first = file.content.indexOf(oldText);
  if (first === -1) throw new Error("old_text was not found. Read the file again and copy its exact text.");
  if (file.content.indexOf(oldText, first + 1) !== -1) throw new Error("old_text matches more than once. Include more surrounding text.");
  return writeWorkspaceFile(path, file.content.slice(0, first) + newText + file.content.slice(first + oldText.length), root, expectedHash ?? file.sha256);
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

export function searchWorkspace(query: string, path = ".", root = workspaceRoot()) {
  if (!query) throw new Error("A literal search query is required.");
  const entries = listWorkspace(path, 20, root);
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
};

/** Commands are autonomous, bounded and cancellable, but NOT an OS sandbox. */
export function runWorkspaceCommand(command: string, timeoutMs = commandTimeoutMs(), root = workspaceRoot(), signal?: AbortSignal): Promise<CommandResult> {
  signal?.throwIfAborted();
  ensureWorkspace(root);
  const started = Date.now();
  const windows = process.platform === "win32";
  return new Promise((resolveResult) => {
    const child = windows
      ? spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { cwd: root, env: developmentEnvironment(root), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
      : spawn("/bin/sh", ["-c", command], { cwd: root, env: developmentEnvironment(root), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const limit = 2 * 1024 * 1024;
    const outputs = { stdout: "", stderr: "" };
    const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    let outputTruncated = false;
    let timedOut = false;
    let cancelled = false;
    let terminationError = "";
    let killing: Promise<void> | undefined;
    const append = (key: "stdout" | "stderr", text: string) => {
      outputs[key] += text;
      if (outputs[key].length > limit) {
        outputs[key] = outputs[key].slice(0, limit / 2) + outputs[key].slice(-limit / 2);
        outputTruncated = true;
      }
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", decoders.stdout.write(chunk)));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", decoders.stderr.write(chunk)));
    const kill = () => {
      if (killing || !child.pid) return;
      const pid = child.pid;
      killing = new Promise<void>((done) => {
        if (!windows) {
          try { process.kill(-pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
          done();
          return;
        }
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
        let complaint = "";
        killer.stderr.on("data", chunk => { complaint = (complaint + chunk.toString()).slice(-1000); });
        const fallback = (message: string) => {
          terminationError = `Could not confirm termination of the process tree (PID ${pid}): ${message}. Descendants may still be running.`;
          child.kill();
          // Descendants can keep inherited pipes open after their shell exits.
          child.stdout.destroy(); child.stderr.destroy();
        };
        const killTimer = setTimeout(() => { killer.kill(); fallback("taskkill timed out"); done(); }, 5000);
        killer.on("error", error => { clearTimeout(killTimer); fallback(error.message); done(); });
        killer.on("close", code => { clearTimeout(killTimer); if (code) fallback(complaint.trim() || `taskkill exited ${code}`); done(); });
      });
    };
    const abort = () => { cancelled = true; kill(); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, boundedNumber(timeoutMs, 120000, 100, 600000));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.on("error", error => append("stderr", `\n${error.message}`));
    child.on("close", async code => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      await killing;
      append("stdout", decoders.stdout.end());
      append("stderr", decoders.stderr.end());
      resolveResult({ command, exitCode: code, timedOut, cancelled, ...outputs, ms: Date.now() - started, outputTruncated, terminationError });
    });
  });
}
