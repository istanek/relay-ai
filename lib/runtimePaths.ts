import { existsSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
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
export function developmentEnvironment(root: string): NodeJS.ProcessEnv {
  const env = { ...process.env }, paths: string[] = [];
  for (const runtime of ["node", "python"] as const) {
    const exe = managedExecutable(runtime);
    if (exe) paths.push(dirname(exe), ...(runtime === "python" ? [join(dirname(exe), "Scripts")] : []));
  }
  const venv = join(root, ".venv"), scripts = join(venv, process.platform === "win32" ? "Scripts" : "bin");
  if (existsSync(join(venv, "pyvenv.cfg")) && existsSync(join(scripts, process.platform === "win32" ? "python.exe" : "python"))) {
    paths.unshift(scripts); env.VIRTUAL_ENV = venv; delete env.PYTHONHOME;
  }
  // Windows treats PATH case-insensitively; don't leave competing Path/PATH keys.
  const oldPath = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] || "";
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  env.PATH = [...paths, oldPath].filter(Boolean).join(delimiter);
  return env;
}
