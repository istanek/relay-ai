import { lstatSync, realpathSync, statSync } from "node:fs";
import { arch, cpus, freemem, machine, platform, release, totalmem } from "node:os";
import { delimiter, isAbsolute, join, resolve, win32 } from "node:path";
import type { ComputerAccess } from "../team/botTypes";
import { managedExecutable } from "../tools/runtimePaths";
import { listWorkspace, readWorkspaceFile, resolveInside } from "../tools/workspace";

const samePath = (left: string, right: string) => process.platform === "win32"
  ? left.toLowerCase() === right.toLowerCase() : left === right;

/** Inventory only: never runs a discovered program or reads its contents. */
function executablePresent(path: string): boolean {
  if (!isAbsolute(path) || (process.platform === "win32" && path.startsWith("\\\\"))) return false;
  try { return statSync(path).isFile(); } catch { return false; }
}

function runtimeInventory() {
  const windows = process.platform === "win32";
  const extension = windows ? ".exe" : "";
  const pathValue = Object.entries(process.env).find(([key]) => key.toUpperCase() === "PATH")?.[1] || "";
  // A relative PATH entry depends on cwd and cannot establish a system installation.
  const directories = pathValue.split(delimiter).filter(directory => isAbsolute(directory)).slice(0, 128);
  const programFiles = process.env.ProgramFiles || process.env.PROGRAMFILES;
  const local = process.env.LOCALAPPDATA;
  const system = process.env.SystemRoot || process.env.SYSTEMROOT;
  const standard: Record<string, string[]> = {
    node: programFiles ? [join(programFiles, "nodejs", "node.exe")] : [],
    python: [],
    git: programFiles ? [join(programFiles, "Git", "cmd", "git.exe"), join(programFiles, "Git", "bin", "git.exe")] : [],
    powershell: system ? [join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")] : [],
    winget: local ? [join(local, "Microsoft", "WindowsApps", "winget.exe")] : [],
    dotnet: programFiles ? [join(programFiles, "dotnet", "dotnet.exe")] : [],
  };
  const names: Record<string, string[]> = { node: ["node"], python: ["python", "python3"], git: ["git"],
    powershell: ["pwsh", ...(windows ? ["powershell"] : [])], winget: windows ? ["winget"] : [], dotnet: ["dotnet"] };
  return Object.entries(names).map(([runtime, aliases]) => {
    const locations: string[] = [];
    if (runtime === "node" || runtime === "python") {
      const managed = managedExecutable(runtime);
      if (managed && executablePresent(managed)) locations.push("agent-managed runtime");
    }
    if (directories.some(directory => aliases.some(name => {
      const candidate = join(directory, name + extension);
      // Windows Python Store aliases are launchers, not evidence of installed Python.
      return !(runtime === "python" && /[/\\]WindowsApps[/\\]/i.test(candidate)) && executablePresent(candidate);
    }))) locations.push("PATH");
    if (windows && standard[runtime].some(executablePresent)) locations.push("standard installation location");
    return { runtime, executableFound: locations.length > 0, locations, versionChecked: false };
  });
}

/** Fixed, non-secret diagnostics. No environment dump, username, hostname or command execution. */
export function computerInfo() {
  const processors = cpus();
  return {
    system: { platform: platform(), release: release(), architecture: machine(), processArchitecture: arch() },
    memory: { totalBytes: totalmem(), availableBytes: freemem() },
    cpu: { model: processors[0]?.model || "Unknown", logicalProcessors: processors.length },
    runtimes: runtimeInventory(),
    note: "Read-only system information and executable presence. Programs were not started; versions, dependencies and working installations were not verified. Missing executables may be installed outside the checked locations.",
  };
}

export type ComputerFileArguments = { folder: number; path?: string; action: "list" | "read"; start_line?: number; end_line?: number };

/** Recheck the canonical directory saved by Settings before every read. */
function grantedRoot(folder: number, access: ComputerAccess): string {
  if (!Number.isInteger(folder) || folder < 0 || folder >= access.readFolders.length) {
    throw new Error("Choose a folder ID listed by computer_info. Additional folders must be granted in Bot settings.");
  }
  const root = access.readFolders[folder];
  if (!isAbsolute(root)) throw new Error("This folder grant is invalid. Select the folder again in Bot settings.");
  try {
    const info = lstatSync(root);
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(resolve(root), realpathSync(root))) throw new Error("changed");
  } catch {
    throw new Error("The granted folder is missing or was replaced by a link. Select the folder again in Bot settings.");
  }
  return root;
}

/** Read-only access to explicitly granted folders, using the same real-path confinement as workspace files. */
export function computerFiles(args: ComputerFileArguments, access: ComputerAccess) {
  const root = grantedRoot(args.folder, access);
  if (args.action !== "list" && args.action !== "read") throw new Error("Computer files supports only list or read.");
  const path = args.path ?? ".";
  if (typeof path !== "string" || !path.trim() || path.length > 4096 || path.includes("\0") || path.includes(":") ||
      isAbsolute(path) || win32.isAbsolute(path) || path.split(/[/\\]/).includes("..")) {
    throw new Error("Use a relative path inside the selected folder, without '..', drive names or alternate data streams.");
  }
  resolveInside(path, root);
  if (args.action === "list") {
    const entries = listWorkspace(path, 1, root);
    grantedRoot(args.folder, access);
    return { folder: args.folder, path, entries, limit: 500, limitReached: entries.length >= 500 };
  }
  const start = args.start_line ?? 1;
  const end = args.end_line ?? start + 199;
  if (!Number.isInteger(start) || start < 1 || !Number.isInteger(end) || end < start || end - start + 1 > 400) {
    throw new Error("Choose a positive line range of at most 400 lines.");
  }
  const result = readWorkspaceFile(path, root, start, end - start + 1);
  grantedRoot(args.folder, access);
  return { folder: args.folder, ...result };
}
