/**
 * The check vocabulary of a task contract: what a check can say, and whether a given check is well formed.
 *
 * Pure module. It knows nothing about the database, Electron or the run loop, so another harness can use it
 * as is. Running checks is the job of the runners in lib/review/verification.ts; this file only decides whether a
 * check is valid and which requirements it can prove.
 *
 * Every rule here exists for one of two reasons:
 *  - the check could never produce a meaningful result (a missing path, Playwright syntax the verifier
 *    cannot evaluate, a count that is not a number), or
 *  - it would let a weaker check stand in for the requirement (a file merely existing does not prove that
 *    an app behaves correctly).
 * There are no style rules. Error messages say what to change.
 */
import { BROWSER_ASSERTIONS, BROWSER_LIMITS, normalizeBrowserAssertion, normalizeBrowserSteps, PAGE_ASSERTIONS, PAGE_INTERACTIONS,
  type PRESS_KEY_EVENTS, usesPageControls } from "../../electron/browser-acceptance-contract.js";

export const CHECK_KINDS = [
  "file_exists",       // target exists as a file
  "file_absent",       // target does not exist
  "file_contains",     // literal substring or entire file with an optional final newline
  "file_not_contains", // target's text does not contain expected: "no CDN links", "no TODO left"
  "file_unchanged",    // target (file or folder) keeps the content it had when the check was added
  "command",           // target is a shell command; passes on exit code (default 0) and expected stdout substring
  "browser",           // target is a workspace .html page; steps, then one assertion
  "source_url",        // target URL was fetched and read during the task
  "source_read",       // every file under target was read in full; expected is the file count
] as const;
export type CheckKind = typeof CHECK_KINDS[number];

export type BrowserStep = {
  action: "click" | "fill" | "select" | "focus" | "press" | "reload" | "viewport" | "wait" | "wait_for";
  selector?: string; value?: string; width?: number; height?: number; ms?: number;
  key?: keyof typeof PRESS_KEY_EVENTS;
};
type BrowserAssertionName = typeof BROWSER_ASSERTIONS[number];

/** A check as the model writes it. Flat on purpose: small models fill flat objects far more reliably. */
export type CheckSpec = {
  kind: CheckKind;
  target: string;
  description?: string;
  expected?: string;
  /** command only: the exit code that counts as a pass. Default 0. */
  exitCode?: number;
  assertion?: BrowserAssertionName;
  selector?: string;
  minCount?: number;
  animated?: boolean;
  steps?: BrowserStep[];
};

/** What a requirement is about, in the order the contract tool offers the kinds. */
export const REQUIREMENT_KINDS = ["behavior", "artifact", "source"] as const;
export type RequirementKind = typeof REQUIREMENT_KINDS[number];

/**
 * What the actor writing the check may use (a coding coordinator, for example, may not author commands), and what the
 * host knows about the workspace: whether a path is an existing folder, and whether it lies inside the workspace at all.
 */
/** The bounds of every check, enforced by checkProblems; the contract tools' schemas state them. A browser check's own
 * bounds are BROWSER_LIMITS. */
export const CHECK_LIMITS = { target: 2000, description: 160, expected: BROWSER_LIMITS.expected, exitCode: 255 } as const;

export type CheckPolicy = { allowCommands: boolean; isFolder?: (target: string) => boolean; insideWorkspace?: (target: string) => boolean };

/** The fields a stored check keeps. Its description is derived from them when the model gave none. */
export const SPEC_FIELDS = ["kind", "target", "expected", "exitCode", "assertion", "selector", "minCount", "animated", "steps"] as const;
const BROWSER_ONLY_FIELDS = ["assertion", "selector", "minCount", "animated", "steps"] as const;
/** Kinds whose target must be a single file (file_unchanged and file_absent may name a folder). */
const ONE_FILE_KINDS = new Set<CheckKind>(["file_exists", "file_contains", "file_not_contains"]);
/** Kinds whose target is a path the verifier opens in the workspace. A target it cannot open could never pass. */
const WORKSPACE_KINDS = new Set<CheckKind>(CHECK_KINDS.filter(kind => kind !== "command" && kind !== "source_url"));

/** Returns every problem with one check, or [] when it is valid. */
export function checkProblems(spec: CheckSpec, policy: CheckPolicy): string[] {
  const problems: string[] = [];
  if (!spec || typeof spec !== "object") return ["a check must be an object"];
  if (!CHECK_KINDS.includes(spec.kind)) return [`unknown kind ${JSON.stringify(spec.kind)}; use one of ${CHECK_KINDS.join(", ")}`];
  if (typeof spec.target !== "string" || !spec.target.trim()) problems.push("target is required");
  else if (spec.target.length > CHECK_LIMITS.target) problems.push(`target is longer than ${CHECK_LIMITS.target} characters`);
  else if (WORKSPACE_KINDS.has(spec.kind) && /^[a-z][a-z0-9+.-]*:\/\//i.test(spec.target.trim()))
    problems.push(`${spec.kind} reads a file in the workspace; ${spec.target.trim().slice(0, 80)} is a URL`);
  else if (WORKSPACE_KINDS.has(spec.kind) && policy.insideWorkspace?.(spec.target.trim()) === false)
    problems.push(`${spec.target.trim().slice(0, 120)} is outside the workspace; a check reads files inside it`);
  else if (ONE_FILE_KINDS.has(spec.kind) && (/[\\/]\s*$/.test(spec.target) || policy.isFolder?.(spec.target.trim())))
    problems.push(`${spec.kind} checks one file; name the file, not the folder ${spec.target.trim()}`);
  if (spec.description !== undefined && (typeof spec.description !== "string" || spec.description.length > CHECK_LIMITS.description))
    problems.push(`description must be text up to ${CHECK_LIMITS.description} characters`);
  if (spec.expected !== undefined && (typeof spec.expected !== "string" || spec.expected.length > CHECK_LIMITS.expected))
    problems.push(`expected must be text up to ${CHECK_LIMITS.expected} characters`);
  if (spec.kind !== "browser") {
    const stray = BROWSER_ONLY_FIELDS.filter(field => spec[field] !== undefined);
    if (stray.length) problems.push(`${stray.join(", ")} belong to browser checks only`);
  }
  if (spec.kind !== "command" && spec.exitCode !== undefined) problems.push("exitCode belongs to command checks only");
  switch (spec.kind) {
    case "file_contains":
    case "file_not_contains":
      if (!spec.expected) problems.push(`${spec.kind} needs the text in "expected"`);
      break;
    case "command":
      if (!policy.allowCommands) problems.push("command checks are not available in this role; use file, browser or project checks");
      if (spec.exitCode !== undefined && (!Number.isInteger(spec.exitCode) || spec.exitCode < 0 || spec.exitCode > CHECK_LIMITS.exitCode))
        problems.push(`exitCode must be an integer from 0 to ${CHECK_LIMITS.exitCode}`);
      break;
    case "source_url":
      if (!/^https?:\/\//i.test(spec.target ?? "")) problems.push("source_url needs an http(s) URL as target");
      break;
    case "source_read":
      if (!/^[1-9]\d{0,4}$/.test(spec.expected ?? "") || Number(spec.expected) > 10000) problems.push('source_read needs "expected" as the exact number of files, e.g. "3"');
      break;
    case "browser":
      problems.push(...browserProblems(spec));
      break;
  }
  return problems;
}

function browserProblems(spec: CheckSpec): string[] {
  const problems: string[] = [];
  if (!/\.html?$/i.test(spec.target ?? "")) problems.push("browser checks open a workspace .html/.htm file; for a dev server, test with a command or a project test");
  try { normalizeBrowserSteps(spec.steps ?? []); } catch (error) { problems.push(message(error)); }
  if (!spec.assertion) problems.push(`browser checks need an assertion: ${BROWSER_ASSERTIONS.join(", ")}`);
  else {
    try { normalizeBrowserAssertion(spec); } catch (error) { problems.push(message(error)); }
  }
  return problems;
}

/** Whether a check can prove a requirement of the given kind. */
export function checkProves(kind: RequirementKind, spec: CheckSpec): boolean {
  if (kind === "source") return spec.kind === "source_url" || spec.kind === "source_read";
  if (kind === "artifact") return spec.kind !== "source_url" && spec.kind !== "source_read";
  // Behavior means something happens when the thing is used: a file's text, or what a page shows when it opens, cannot
  // show that. A page showing "Pause" is not a pause that works (live ABYSS run, 2026-11-10).
  return spec.kind === "command" || (spec.kind === "browser" && exercisesPage(spec));
}

/** The steps that use a page, as the contract tools name them to the model: "click, fill, select, focus or press". */
const PAGE_STEPS_IN_WORDS = `${PAGE_INTERACTIONS.slice(0, -1).join(", ")} or ${PAGE_INTERACTIONS.at(-1)}`;

/**
 * The checks that prove a behavior, as the contract tools and a requirement's status name them to the model. A role
 * without command checks is not told about them: told "a command", a coding coordinator wrote one and was refused
 * (audit 2026-11-11, A12, for the tools; live run of 2026-11-25 for the status).
 */
export const behaviorProofInWords = (policy: Pick<CheckPolicy, "allowCommands">) =>
  `a browser check with a ${PAGE_STEPS_IN_WORDS} step, ${policy.allowCommands ? "a command or a project test" : "or a project test"}`;

/**
 * A browser check exercises the page when it uses the page's controls, or when its assertion is about the page running:
 * console errors and outside requests on load, layout at a set width, a WebGL scene that keeps drawing. Loading the
 * page again does not use it: with reload as its only step, a check reads what the page shows when it opens, and the
 * verifier does not compare it with the fresh page. In the live run of 2026-11-19 such a check, "Total: 100" written in
 * the HTML, covered "raising one slider lowers the others". After a click or a key press, a reload still shows that the
 * result stays.
 */
function exercisesPage(spec: CheckSpec): boolean {
  if (usesPageControls(spec.steps)) return true;
  if (isPageAssertion(spec)) return true;
  if (spec.assertion === "no_horizontal_overflow") return Boolean(spec.steps?.some(step => step.action === "viewport"));
  return spec.assertion === "webgl_rendered" && spec.animated === true;
}

/** Page-level browser assertions need no selector; the verifier judges them from the page session. */
const isPageAssertion = (spec: CheckSpec) => spec.kind === "browser" && (PAGE_ASSERTIONS as readonly string[]).includes(spec.assertion ?? "");

/** A short human label for a check, used when the model gave no description. */
function describeCheck(spec: CheckSpec): string {
  if (spec.description?.trim()) return spec.description.trim();
  const quoted = spec.expected === undefined ? "" : ` ${JSON.stringify(spec.expected.slice(0, 60))}`;
  if (spec.kind === "browser") return `${spec.target}: ${spec.assertion}${spec.selector ? ` ${spec.selector}` : ""}${quoted}`.slice(0, 160);
  return `${spec.kind} ${spec.target}${quoted}`.slice(0, 160);
}

/** The check exactly as stored: known fields only, description filled in. */
export function normalizeCheck(spec: CheckSpec): CheckSpec & { description: string } {
  const clean = Object.fromEntries(SPEC_FIELDS.filter(field => spec[field] !== undefined).map(field => [field, structuredClone(spec[field])])) as CheckSpec;
  if (clean.kind === "browser") clean.steps = normalizeBrowserSteps(clean.steps ?? []) as BrowserStep[];
  if (clean.kind === "browser" && !clean.steps?.length) delete clean.steps;
  // Stored as it runs: a page text check without a selector reads <body>, and the saved check says so.
  if (clean.kind === "browser" && !clean.selector && !isPageAssertion(clean)) clean.selector = normalizeBrowserAssertion(clean).selector;
  return { ...clean, description: describeCheck({ ...clean, description: spec.description }) };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
