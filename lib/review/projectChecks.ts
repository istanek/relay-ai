import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { resolveInside, startWorkspaceCommand } from "../tools/workspace";
import { findDevelopmentExecutable, findNpmCli } from "../tools/runtimePaths";
import { excerpt } from "../platform/limits";
import type { AcceptanceCheck, CheckResult, Emit } from "../types";

export type ProjectCheckInput = { path: string; sha256: string; bytes: number; missing?: true };
export type ProjectCheck = { check: AcceptanceCheck; cwd: string; timeoutMs: number; script?: string; kind: "syntax" | "project" };
export type ProjectCheckPlan = { checks: ProjectCheck[]; notes: string[]; inputs: ProjectCheckInput[] };
/**
 * What a task has to do with the files its verification names. `changed` says whether the task changed a file;
 * `requested` are the project checks its contract names as the evidence of a requirement. A project's own scripts run
 * for a project the task changed, and otherwise only the ones a requirement asks for: a file that a check or an output
 * list merely names (the package.json of a repository under review) is no reason to run that repository's tests.
 * A task that changed none of the files it names is a verification of what exists, and every named file counts.
 */
export type ProjectCheckScope = { changed: (path: string) => boolean; requested: readonly string[] };
const PROJECT_SCRIPTS = ["typecheck", "test", "build"] as const;
/** The name a project check goes by, in results and in a requirement's projectChecks. */
const projectCheckName = (script: string, cwd: string) => `Existing project ${script}: ${cwd}`;
const MAX_CHECKS = 8, MAX_PROJECTS = 3, MAX_TOTAL_MS = 120_000, MAX_INPUT_BYTES = 2 * 1024 * 1024;
const codeExtensions = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".py", ".pyw", ".html", ".htm", ".css", ".vue", ".svelte", ".go", ".rs", ".java", ".cs", ".c", ".cpp", ".h"]);
export const isCodeArtifact = (path: string) => codeExtensions.has(extname(path).toLowerCase()) || /(?:^|[/\\])package\.json$/i.test(path);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const quote = (value: string) => process.platform === "win32" ? `'${value.replace(/'/g, "''")}'` : `'${value.replace(/'/g, `'"'"'`)}'`;
const invoke = (exe: string, args: string[]) => `${process.platform === "win32" ? "& " : ""}${quote(exe)} ${args.map(quote).join(" ")}`;

/** A note of a plan that says why a project's script was not selected, or why no project was looked at. */
const SCRIPT_LEFT_OUT = new RegExp([" / (?:typecheck|test|build): ", "no existing test, typecheck or build script", "existing project scripts not run",
  "extra project checks omitted", "project discovery unavailable", "^No worker handoff yet"].join("|"));

/**
 * What a model is told when it links a project check the workspace does not have (projectNames in
 * lib/harness/contract.ts): why discovery left a script out, and what a project check is.
 *
 * Until 2026-12-18 the refusal ended "available: none in this workspace yet". For a behavior that is not a page's, a
 * coding coordinator has one proof, a project test: it may not write a command check (docs/CODING-ORCHESTRATION.md).
 * Nothing told it that a project test is the project's own test script, or that one was left out because the
 * project's dependencies were not installed, so the requirement stayed unproven and the task ended for review. The
 * owner's bot reported it as a deadlock (finding 2 of its report of 2026-12-17). The notes were always in the plan;
 * they reached the model only with a verification's result.
 */
export function projectCheckHelp(plan: Pick<ProjectCheckPlan, "notes">, coding: boolean): string {
  const leftOut = plan.notes.filter(note => SCRIPT_LEFT_OUT.test(note)).slice(0, 4).map(note => note.slice(0, 240).replace(/\.$/, ""));
  return (leftOut.length ? `Left out: ${leftOut.join(" | ")}. ` : "")
    + "A project check is the typecheck, test or build script of the package.json nearest to the task's code files, in their folder or above it, "
    + "which the harness runs with npm; only a test proves a behavior. It can be linked once the script exists, Node.js with npm is set up and the "
    + "project's dependencies are installed."
    + (coding ? " In a coding task the scripts are looked for again at each worker handback: have the worker add or repair what is missing, "
      + "then link the check." : "");
}

/** These are applicability filters, not an OS sandbox or a safety proof of project scripts. */
function skipScript(script: string): string | null {
  if (/(?:--watch(?:All)?(?:=true)?|-w)(?=\s|$)|(?:^|\s)(?:watch|dev|serve|start)(?:\s|$)|\b(?:nodemon|concurrently)\b|^\s*(?:vite|next)\s*$/i.test(script)) return "watch/server commands are not automatic completion checks";
  if (/\b(?:npx|uvx)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:install|ci|add|exec|dlx|publish)\b|\bpip(?:3)?\s+install\b|\b(?:curl|wget)\b/i.test(script)) return "dependency downloads, package installation or network setup need a separate action";
  if (/\bno test specified\b/i.test(script)) return "this is the package's placeholder test script";
  if (script.length > 2000 || /[\r\n\0]/.test(script)) return "the script is too large or multiline for automatic selection";
  return null;
}

function inputAt(path: string, root: string): ProjectCheckInput {
  const file = resolveInside(path, root);
  try {
    const info = statSync(file);
    if (!info.isFile() || info.size > MAX_INPUT_BYTES) throw new Error(`${path} cannot be pinned for automatic project checks (2 MiB limit).`);
    const bytes = readFileSync(file);
    return { path, sha256: sha(bytes), bytes: bytes.length };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { path, sha256: "", bytes: 0, missing: true };
    throw error;
  }
}

/** Pins the exact selected package/configuration bytes, including missing nearer package manifests.
 * Transitive project dependencies are executable project code, not an immutable or isolated environment. */
export function projectCheckInputsCurrent(inputs: ProjectCheckInput[], root: string): boolean {
  try { return inputs.every(input => JSON.stringify(inputAt(input.path, root)) === JSON.stringify(input)); }
  catch { return false; }
}
export function assertProjectCheckInputs(plan: ProjectCheckPlan, root: string): void {
  if (!projectCheckInputsCurrent(plan.inputs, root)) throw new Error("Code or project-check configuration changed after the check plan was prepared. Verify the current version again; no further checks were started.");
}

/** Read-only discovery. No scripts are run, no runtime or dependency is installed. Without a scope every named file counts as changed. */
export function planProjectChecks(paths: string[], root: string, contractCommands: string[] = [], taskScope?: ProjectCheckScope): ProjectCheckPlan {
  const scope = taskScope && paths.some(taskScope.changed) ? taskScope : undefined;
  const plan: ProjectCheckPlan = { checks: [], notes: [], inputs: [] };
  const code = [...new Set(paths.filter(isCodeArtifact))].sort();
  if (!code.length) return plan;
  const pinned = new Set<string>(), inspectable = new Set<string>(), untouched = new Set<string>();
  const projects = new Map<string, { scripts: Record<string, unknown>; hasDependencies: boolean; changed: boolean }>();
  const pin = (path: string) => {
    if (pinned.has(path)) return;
    plan.inputs.push(inputAt(path, root)); pinned.add(path);
  };
  const node = findDevelopmentExecutable("node"), python = findDevelopmentExecutable("python");
  const npm = node && findNpmCli(node);
  for (const path of code.slice(0, 32)) {
    try {
      pin(path);
      inspectable.add(path);
      let directory = dirname(resolveInside(path, root));
      for (let depth = 0; depth < 12; depth++) {
        const manifest = relative(root, join(directory, "package.json")) || "package.json";
        pin(manifest);
        if (existsSync(resolveInside(manifest, root))) {
          const pkg = JSON.parse(readFileSync(resolveInside(manifest, root), "utf8"));
          const cwd = relative(root, directory) || ".", known = projects.get(cwd), changed = !scope || scope.changed(path);
          if (known) known.changed ||= changed;
          else if (!changed && !PROJECT_SCRIPTS.some(name => scope!.requested.includes(projectCheckName(name, cwd)))) untouched.add(cwd);
          else if (projects.size < MAX_PROJECTS) projects.set(cwd, { scripts: pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {},
            hasDependencies: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0, changed });
          else plan.notes.push(`${cwd}: extra project checks omitted (at most ${MAX_PROJECTS} projects per verification).`);
          break;
        }
        if (resolve(directory) === resolve(root)) break;
        directory = dirname(directory);
      }
    } catch (error) { plan.notes.push(`${path}: project discovery unavailable — ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (code.length > 32) plan.notes.push(`${code.length - 32} additional code files were not inspected for automatic project checks.`);
  for (const cwd of untouched) if (!projects.has(cwd)) plan.notes.push(`${cwd}: existing project scripts not run — this task changed no file of the project.`);
  for (const [cwd, project] of projects) {
    const directory = resolveInside(cwd, root);
    for (const name of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "tsconfig.json", ".npmrc"]) {
      // Large lockfiles are not required to select commands. Record the limitation rather than read unbounded data.
      try { pin(relative(root, join(directory, name))); } catch (error) { plan.notes.push(String(error)); }
    }
    let selected = 0;
    if (!project.changed) plan.notes.push(`${cwd}: this task changed no file of the project; only the project checks a requirement names were selected.`);
    for (const name of PROJECT_SCRIPTS) {
      const script = project.scripts[name];
      if (typeof script !== "string" || !script.trim()) continue;
      if (!project.changed && !scope!.requested.includes(projectCheckName(name, cwd))) continue;
      const reason = skipScript(script);
      if (reason) { plan.notes.push(`${cwd} / ${name}: not run — ${reason}.`); continue; }
      if (contractCommands.some(command => command.trim() === script.trim() || new RegExp(`\\b(?:npm(?:\\.cmd)?|pnpm|yarn|bun)\\s+(?:run\\s+)?${name}\\b`).test(command) && (cwd === "." || command.includes(cwd)))) {
        plan.notes.push(`${cwd} / ${name}: covered by the task's explicit command checks.`); continue;
      }
      if (!node || !npm || !existsSync(npm)) { plan.notes.push(`${cwd} / ${name}: not run — a configured Node.js installation with npm is required; nothing was installed.`); continue; }
      if (project.hasDependencies && !existsSync(join(directory, "node_modules"))) { plan.notes.push(`${cwd} / ${name}: not run — project dependencies are missing; nothing was installed.`); continue; }
      if (plan.checks.length >= MAX_CHECKS) { plan.notes.push(`${cwd} / ${name}: not run — automatic check count limit reached.`); continue; }
      // Pin directly named script entries, in addition to the manifest. This is not a recursive dependency scanner.
      try {
        for (const match of script.matchAll(/\b(?:node(?:\.exe)?|python(?:3)?(?:\.exe)?)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)) {
          const entry = match[1] || match[2] || match[3];
          if (/\.(?:[cm]?js|py)$/i.test(entry)) pin(relative(root, resolve(directory, entry)));
        }
      } catch (error) { plan.notes.push(`${cwd} / ${name}: not run — ${error instanceof Error ? error.message : String(error)}`); continue; }
      const extra = /^\s*vitest(?:\s|$)/.test(script) && !/\brun\b/.test(script) ? ["--run"]
        : /^\s*(?:jest|react-scripts\s+test)(?:\s|$)/.test(script) ? ["--watchAll=false", "--runInBand"] : [];
      const command = invoke(node, [npm, "--prefix", directory, "--ignore-scripts", "--offline", "run", name, ...(extra.length ? ["--", ...extra] : [])]);
      plan.checks.push({ check: { kind: "command", target: command, description: projectCheckName(name, cwd) }, cwd, timeoutMs: name === "build" ? 60_000 : 45_000, kind: "project", script }); selected++;
    }
    if (!selected && !PROJECT_SCRIPTS.some(name => typeof project.scripts[name] === "string")) plan.notes.push(`${cwd}: no existing test, typecheck or build script was found; no tests were invented.`);
  }
  for (const path of code) {
    const ext = extname(path).toLowerCase();
    const exe = [".js", ".mjs", ".cjs"].includes(ext) ? node : [".py", ".pyw"].includes(ext) ? python : null;
    if (![".js", ".mjs", ".cjs", ".py", ".pyw"].includes(ext)) continue;
    if (!inspectable.has(path)) { plan.notes.push(`${path}: syntax check not run — the source could not be pinned within the inspection limits.`); continue; }
    if (plan.checks.length >= MAX_CHECKS) { plan.notes.push(`${path}: syntax check not run — automatic check count limit reached.`); continue; }
    if (!exe) { plan.notes.push(`${path}: syntax check not run — ${ext.startsWith(".py") ? "Python" : "Node.js"} is unavailable; nothing was installed.`); continue; }
    const file = resolveInside(path, root);
    const args = ext.startsWith(".py") ? ["-I", "-c", "import ast,sys,tokenize; p=sys.argv[1]; f=tokenize.open(p); s=f.read(); f.close(); ast.parse(s,filename=p)", file] : ["--check", file];
    plan.checks.push({ check: { kind: "command", target: invoke(exe, args), description: `Syntax only: ${path}` }, cwd: ".", timeoutMs: 10_000, kind: "syntax" });
  }
  if (!plan.checks.length) plan.notes.push("No automatic project command was run. Only the explicitly recorded artifact/acceptance checks apply.");
  plan.notes.push("Syntax, build and existing tests check only what they exercise; untested requested behavior is not proven. Project commands run with the user's privileges, not in an OS sandbox.");
  plan.notes = [...new Set(plan.notes)].slice(0, 40);
  return plan;
}

/** The exact plan is prepared before approval. Its commands and source bytes cannot be silently rediscovered afterward. */
export async function runProjectChecks(plan: ProjectCheckPlan, root: string, signal?: AbortSignal, emit?: Emit): Promise<{ results: CheckResult[]; notes: string[] }> {
  signal?.throwIfAborted();
  const results: CheckResult[] = [], notes = [...plan.notes], deadline = Date.now() + MAX_TOTAL_MS;
  for (const [index, item] of plan.checks.entries()) {
    // A returned cancelled command contains the actual termination receipt.
    // Hand it to verification; do not discard it at the next check boundary.
    if (signal?.aborted) break;
    if (deadline - Date.now() < 100) { notes.push(`${item.check.description}: not run — the automatic checks' two-minute allowance was used.`); continue; }
    const id = `project-check-${index}`;
    emit?.({ type: "stage", id, label: item.check.description, icon: "chart", state: "active" });
    if (signal?.aborted) break;
    let result: CheckResult;
    try {
      assertProjectCheckInputs(plan, root);
      const limit = Math.min(item.timeoutMs, deadline - Date.now());
      const outcome = await startWorkspaceCommand(item.check.target, limit, resolveInside(item.cwd, root), signal,
        { env: { CI: "true", npm_config_offline: "true", npm_config_ignore_scripts: "true", npm_config_update_notifier: "false" } });
      // The limit is the automatic check's, not the project's: a suite that takes longer has not failed, and nothing the
      // task does makes it faster. It is reported as not finished and proves nothing, so a requirement that names it
      // stays unproven. A syntax check that hangs and a command whose termination is unconfirmed remain failures.
      if (item.kind === "project" && outcome.timedOut && !outcome.cancelled && !outcome.terminationError) {
        const seconds = Math.round(limit / 1000);
        // First among the notes: a model reads only the start of a long list.
        notes.unshift(`${item.check.description}: not finished — stopped at the automatic limit of ${seconds} s, which says nothing about the script's result. `
          + "Where the task depends on that result, run the script with run_command and a timeout_seconds that fits it.");
        emit?.({ type: "stage", id, label: item.check.description, detail: `Not finished within the automatic limit of ${seconds} s; nothing is proven about it`, icon: "chart", state: "warning" });
        continue;
      }
      const passed = outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled && !outcome.terminationError;
      const detail = outcome.terminationError || `Exit ${outcome.exitCode}${outcome.timedOut ? "; timed out" : ""}${outcome.cancelled ? "; stopped" : ""}${item.kind === "syntax" ? "; syntax only, code was not executed" : "; existing project script (pre/post hooks disabled)"}`;
      result = { check: item.check, passed, detail, evidence: { ...outcome, stdout: excerpt(outcome.stdout, 6000), stderr: excerpt(outcome.stderr, 6000), cwd: item.cwd, kind: item.kind, ...(item.script ? { script: item.script } : {}) } };
    } catch (error) {
      signal?.throwIfAborted();
      result = { check: item.check, passed: false, detail: error instanceof Error ? error.message : String(error), evidence: { error: String(error), cwd: item.cwd } };
    }
    results.push(result);
    emit?.({ type: "stage", id, label: item.check.description, detail: result.detail, icon: "chart", state: result.passed ? "done" : "error" });
    if ((result.evidence as { terminationError?: string }).terminationError) { notes.push("Remaining project checks were not started because command termination was not confirmed."); break; }
  }
  return { results, notes };
}
