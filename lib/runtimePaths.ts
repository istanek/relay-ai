import { existsSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { commandEnvironment } from "./commandEnvironment";
import { getSetting } from "./db";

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
/** Directories first on PATH. Windows treats PATH case-insensitively, so no competing Path/PATH keys are left. */
export function prependPath(env: NodeJS.ProcessEnv, directories: string[]): NodeJS.ProcessEnv {
  const oldPath = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] || "";
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  env.PATH = [...directories, oldPath].filter(Boolean).join(delimiter);
  return env;
}
/** A model's command: the user's environment without the app's secrets (lib/commandEnvironment.ts), managed runtimes and the project's venv first. */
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
