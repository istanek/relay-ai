import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, normalize, relative, resolve } from "node:path";
import { resolveInside, startWorkspaceCommand } from "./workspace";
import { findDevelopmentExecutable, findNpmCli } from "./runtimePaths";
import { excerpt } from "./limits";
import type { AcceptanceCheck, CheckResult, Emit } from "./types";

export type ProjectCheckInput = { path: string; sha256: string; bytes: number; missing?: true };
export type ProjectCheck = { check: AcceptanceCheck; cwd: string; timeoutMs: number; script?: string; source?: string; kind: "syntax" | "project" };
export type ProjectCheckPlan = { checks: ProjectCheck[]; notes: string[]; inputs: ProjectCheckInput[]; unavailable?: CheckResult[]; protectedInputs?: string[]; checkScripts?: { script: string; cwd: string }[] };
const MAX_CHECKS = 8, MAX_PROJECTS = 3, MAX_TOTAL_MS = 120_000, MAX_INPUT_BYTES = 2 * 1024 * 1024;
const codeExtensions = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".py", ".pyw", ".html", ".htm", ".css", ".vue", ".svelte", ".go", ".rs", ".java", ".cs", ".c", ".cpp", ".h"]);
export const isCodeArtifact = (path: string) => codeExtensions.has(extname(path).toLowerCase()) || /(?:^|[/\\])package\.json$/i.test(path);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const quote = (value: string) => process.platform === "win32" ? `'${value.replace(/'/g, "''")}'` : `'${value.replace(/'/g, `'"'"'`)}'`;
const invoke = (exe: string, args: string[]) => `${process.platform === "win32" ? "& " : ""}${quote(exe)} ${args.map(quote).join(" ")}`;
const inputKey = (path: string) => process.platform === "win32" ? normalize(path).toLowerCase() : normalize(path);
const configInput = (path: string) => /^(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig\.json|\.npmrc)$/i.test(basename(path));
function scriptEntries(script: string, cwd: string, includePatterns = false): string[] {
  // Script-file arguments only; glob discovery and shell expressions are not executed.
  const entries: string[] = [];
  for (const match of script.matchAll(/(?:^|[\s;&|])(?:"([^"\r\n]+\.(?:[cm]?js|py|ps1|sh|cmd|bat))"|'([^'\r\n]+\.(?:[cm]?js|py|ps1|sh|cmd|bat))'|([^\s;&|"']+\.(?:[cm]?js|py|ps1|sh|cmd|bat)))(?=$|[\s;&|])/gi)) {
    const entry = match[1] || match[2] || match[3];
    if ((includePatterns || !/[?*]/.test(entry)) && !entry.startsWith("-")) entries.push(join(cwd, entry));
  }
  return entries;
}
/** Check runners/configuration stay pinned; ordinary source files only have syntax pins.
 * Derive the same distinction for handoffs saved before protectedInputs was added. */
export function protectedProjectCheckInputs(plan: ProjectCheckPlan): string[] {
  const scripts = [...(plan.checkScripts ?? []), ...plan.checks.filter(check => check.kind === "project").map(check => ({ script: check.script ?? "", cwd: check.cwd })),
    ...(plan.unavailable ?? []).map(result => {
      const evidence = result.evidence as { script?: string; cwd?: string } | undefined;
      return { script: evidence?.script ?? "", cwd: evidence?.cwd ?? "." };
    })];
  // Keep conventional/discovered tests from disappearing into a zero-test pass.
  // These are only already pinned paths, not a recursive/transitive test scanner.
  const patterns = scripts.flatMap(item => scriptEntries(item.script, item.cwd, true)).filter(path => /[?*]/.test(path)).map(path =>
    new RegExp(`^${[...inputKey(path)].map(char => char === "*" ? ".*" : char === "?" ? "." : /[\\^$.[\]{}()+|]/.test(char) ? `\\${char}` : char).join("")}$`));
  const testSource = (path: string) => /(?:^|[/\\])(?:__tests__|tests?)(?:[/\\]|$)|(?:^|[/\\])(?:test[-_.]|[^/\\]+\.(?:test|spec)\.)/i.test(path);
  return [...new Set([...(plan.protectedInputs ?? []), ...plan.inputs.filter(input => configInput(input.path)
    || scripts.length > 0 && (testSource(input.path) || patterns.some(pattern => pattern.test(inputKey(input.path))))).map(input => input.path),
    ...scripts.flatMap(item => scriptEntries(item.script, item.cwd))])];
}
/** Explicit cleanup removes only that temporary source's syntax pin. Project test commands and
 * their inputs retain their original bytes; the verifier separately pins continued absence. */
export function projectChecksAfterRemovals(plan: ProjectCheckPlan, removedPaths: readonly string[]): ProjectCheckPlan {
  if (!removedPaths.length) return plan;
  const removed = new Set(removedPaths.map(inputKey)), protectedKeys = new Set(protectedProjectCheckInputs(plan).map(inputKey));
  if ([...removed].some(path => protectedKeys.has(path))) throw new Error("Recorded cleanup conflicts with pinned project check inputs; keep the checks and report this blocker.");
  return { ...plan, inputs: plan.inputs.filter(input => !removed.has(inputKey(input.path))), checks: plan.checks.filter(item => {
    if (item.kind !== "syntax") return true;
    const source = item.source ?? plan.inputs.find(input => item.check.description === `Syntax only: ${input.path}`)?.path;
    return !source || !removed.has(inputKey(source));
  }) };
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

/** Read-only discovery. No scripts are run, no runtime or dependency is installed. */
export function planProjectChecks(paths: string[], root: string, contractCommands: string[] = []): ProjectCheckPlan {
  const plan: ProjectCheckPlan = { checks: [], notes: [], inputs: [], protectedInputs: [], checkScripts: [] };
  const code = [...new Set(paths.filter(isCodeArtifact))].sort();
  if (!code.length) return plan;
  const pinned = new Set<string>(), inspectable = new Set<string>(), projects = new Map<string, { scripts: Record<string, unknown>; hasDependencies: boolean }>();
  const pin = (path: string, protect = false) => {
    if (protect && !plan.protectedInputs!.includes(path)) plan.protectedInputs!.push(path);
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
        pin(manifest, true);
        if (existsSync(resolveInside(manifest, root))) {
          const pkg = JSON.parse(readFileSync(resolveInside(manifest, root), "utf8"));
          const cwd = relative(root, directory) || ".";
          if (!projects.has(cwd) && projects.size < MAX_PROJECTS) projects.set(cwd, { scripts: pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {}, hasDependencies: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0 });
          else if (!projects.has(cwd)) plan.notes.push(`${cwd}: extra project checks omitted (at most ${MAX_PROJECTS} projects per verification).`);
          break;
        }
        if (resolve(directory) === resolve(root)) break;
        directory = dirname(directory);
      }
    } catch (error) { plan.notes.push(`${path}: project discovery unavailable — ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (code.length > 32) plan.notes.push(`${code.length - 32} additional code files were not inspected for automatic project checks.`);
  for (const [cwd, project] of projects) {
    const directory = resolveInside(cwd, root);
    for (const name of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "tsconfig.json", ".npmrc"]) {
      // Large lockfiles are not required to select commands. Record the limitation rather than read unbounded data.
      try { pin(relative(root, join(directory, name)), true); } catch (error) { plan.notes.push(String(error)); }
    }
    let selected = 0;
    // An eligible existing check that cannot start is missing verification, not a passing check.
    // Keep exclusions such as watch/placeholder scripts informational; record runtime/setup/limit
    // failures structurally so the coordinator's normal completion gate can catch them.
    const unavailable = (name: string, script: string, reason: string) => {
      const detail = `Not run: ${reason}`;
      plan.notes.push(`${cwd} / ${name}: ${detail}`);
      (plan.unavailable ??= []).push({ check: { kind: "command", target: `npm run ${name}`, description: `Existing project ${name}: ${cwd}` },
        passed: false, detail, evidence: { kind: "project", cwd, script, notRun: true } });
    };
    for (const name of ["typecheck", "test", "build"]) {
      const script = project.scripts[name];
      if (typeof script !== "string" || !script.trim()) continue;
      const reason = skipScript(script);
      if (reason) { plan.notes.push(`${cwd} / ${name}: not run — ${reason}.`); continue; }
      // Covered commands still own their test inputs, even when no duplicate automatic
      // invocation is planned. Cleanup must not turn the fixed command into a zero-test pass.
      plan.checkScripts!.push({ script, cwd });
      if (contractCommands.some(command => command.trim() === script.trim() || new RegExp(`\\b(?:npm(?:\\.cmd)?|pnpm|yarn|bun)\\s+(?:run\\s+)?${name}\\b`).test(command) && (cwd === "." || command.includes(cwd)))) {
        plan.notes.push(`${cwd} / ${name}: covered by the task's explicit command checks.`); continue;
      }
      if (!node || !npm || !existsSync(npm)) { unavailable(name, script, "a configured Node.js installation with npm is required; nothing was installed."); continue; }
      if (project.hasDependencies && !existsSync(join(directory, "node_modules"))) { unavailable(name, script, "project dependencies are missing; nothing was installed."); continue; }
      if (plan.checks.length >= MAX_CHECKS) { unavailable(name, script, "automatic check count limit reached."); continue; }
      // Pin directly named script entries, in addition to the manifest. This is not a recursive dependency scanner.
      try {
        for (const entry of scriptEntries(script, cwd)) pin(entry, true);
      } catch (error) { unavailable(name, script, error instanceof Error ? error.message : String(error)); continue; }
      const extra = /^\s*vitest(?:\s|$)/.test(script) && !/\brun\b/.test(script) ? ["--run"]
        : /^\s*(?:jest|react-scripts\s+test)(?:\s|$)/.test(script) ? ["--watchAll=false", "--runInBand"] : [];
      const command = invoke(node, [npm, "--prefix", directory, "--ignore-scripts", "--offline", "run", name, ...(extra.length ? ["--", ...extra] : [])]);
      plan.checks.push({ check: { kind: "command", target: command, description: `Existing project ${name}: ${cwd}` }, cwd, timeoutMs: name === "build" ? 60_000 : 45_000, kind: "project", script }); selected++;
    }
    if (!selected && !["typecheck", "test", "build"].some(name => typeof project.scripts[name] === "string")) plan.notes.push(`${cwd}: no existing test, typecheck or build script was found; no tests were invented.`);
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
    plan.checks.push({ check: { kind: "command", target: invoke(exe, args), description: `Syntax only: ${path}` }, cwd: ".", timeoutMs: 10_000, kind: "syntax", source: path });
  }
  if (!plan.checks.length) plan.notes.push("No automatic project command was run. Only the explicitly recorded artifact/acceptance checks apply.");
  plan.notes.push("Syntax, build and existing tests check only what they exercise; untested requested behavior is not proven. Project commands run with the user's privileges, not in an OS sandbox.");
  plan.notes = [...new Set(plan.notes)].slice(0, 40);
  return plan;
}

/** The exact plan is prepared before approval. Its commands and source bytes cannot be silently rediscovered afterward. */
export async function runProjectChecks(plan: ProjectCheckPlan, root: string, signal?: AbortSignal, emit?: Emit): Promise<{ results: CheckResult[]; notes: string[] }> {
  signal?.throwIfAborted();
  const results: CheckResult[] = [...(plan.unavailable ?? [])], notes = [...plan.notes], deadline = Date.now() + MAX_TOTAL_MS;
  for (const [index, item] of plan.checks.entries()) {
    signal?.throwIfAborted();
    if (deadline - Date.now() < 100) {
      const detail = "Not run: the automatic checks' two-minute allowance was used.";
      notes.push(`${item.check.description}: ${detail}`);
      results.push({ check: item.check, passed: false, detail, evidence: { kind: item.kind, cwd: item.cwd, notRun: true } });
      continue;
    }
    const id = `project-check-${index}`;
    emit?.({ type: "stage", id, label: item.check.description, icon: "chart", state: "active" });
    let result: CheckResult;
    try {
      assertProjectCheckInputs(plan, root);
      const outcome = await startWorkspaceCommand(item.check.target, Math.min(item.timeoutMs, deadline - Date.now()), resolveInside(item.cwd, root), signal,
        { env: { CI: "true", npm_config_offline: "true", npm_config_ignore_scripts: "true", npm_config_update_notifier: "false" } });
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
