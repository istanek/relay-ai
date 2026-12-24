import { existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { commandEnvironment } from "../security/commandEnvironment";
import { getSetting } from "../storage/db";

export type DevelopmentRuntime = "python" | "node";
export function managedExecutable(runtime: DevelopmentRuntime): string | null {
  const path = getSetting(`development.${runtime}`);
  return path && existsSync(path) ? path : null;
}
export function findDevelopmentExecutable(runtime: DevelopmentRuntime): string | null {
  const managed = managedExecutable(runtime);
  if (managed) return managed;
  const names = runtime === "python" ? ["python", "python3"] : ["node"];
  for (const directory of (process.env.PATH || "").split(delimiter).filter(Boolean)) for (const name of names) {
    const path = join(directory, name + (process.platform === "win32" ? ".exe" : ""));
    if (/[/\\]WindowsApps[/\\]/i.test(path)) continue;
    try { if (statSync(path).isFile()) return path; } catch { /* Not installed. */ }
  }
  return null;
}
/** The python3 a command in this workspace would find, for one that asked for `python` or `pip` and found neither. */
export function commandPython3(root: string): string | null {
  const program = process.platform === "win32" ? "python3.exe" : "python3";
  for (const directory of (developmentEnvironment(root).PATH || "").split(delimiter).filter(Boolean)) {
    const path = join(directory, program);
    // The Microsoft Store's stand-in only says that Python is not there.
    if (/[/\\]WindowsApps[/\\]/i.test(path)) continue;
    try { if (statSync(path).isFile()) return path; } catch { /* Not in this folder. */ }
  }
  return null;
}
/**
 * npm's CLI for a Node executable. Windows and the official zips keep it beside node.exe; Unix installs keep it in
 * <prefix>/lib/node_modules/npm, and Homebrew's or nvm's bin/node is usually a symlink into that prefix. Only the
 * Windows layout was tried, so on a Mac every coding project check said npm was missing (macOS preview, 18 Oct 2026).
 */
export function findNpmCli(node: string): string | null {
  const executables = [node];
  try { const real = realpathSync(node); if (real !== node) executables.push(real); } catch { /* No such file: nothing beside it either. */ }
  for (const exe of executables) {
    for (const cli of [join(dirname(exe), "node_modules", "npm", "bin", "npm-cli.js"), join(dirname(exe), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]) {
      if (existsSync(cli)) return cli;
    }
  }
  return null;
}
/** Directories first on PATH. Windows treats PATH case-insensitively, so no competing Path/PATH keys are left. */
export function prependPath(env: NodeJS.ProcessEnv, directories: string[]): NodeJS.ProcessEnv {
  const oldPath = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] || "";
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  env.PATH = [...directories, oldPath].filter(Boolean).join(delimiter);
  return env;
}
/** A model's command: the user's environment without the app's secrets (lib/security/commandEnvironment.ts), managed runtimes and the project's venv first. */
export function developmentEnvironment(root: string): NodeJS.ProcessEnv {
  const env = commandEnvironment(), paths: string[] = [];
  for (const runtime of ["node", "python"] as const) {
    const exe = managedExecutable(runtime);
    if (exe) paths.push(dirname(exe), ...(runtime === "python" ? [join(dirname(exe), "Scripts")] : []));
  }
  const venv = join(root, ".venv"), scripts = join(venv, process.platform === "win32" ? "Scripts" : "bin");
  if (existsSync(join(venv, "pyvenv.cfg")) && existsSync(join(scripts, process.platform === "win32" ? "python.exe" : "python"))) {
    paths.unshift(scripts); env.VIRTUAL_ENV = venv; delete env.PYTHONHOME;
  }
  return prependPath(env, paths);
}
