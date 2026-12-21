import { resolve } from "node:path";
import { displayUrl, urlScope } from "../../electron/browser-policy.js";
import { keyLabel, parseKey } from "../../electron/browser-page.js";
import { cssSelectorProblem, FILL_INPUT_TYPES } from "../../electron/browser-acceptance-contract.js";
import { browserStepSchema, SEQUENCE_ACTION } from "./browserSchema";
import { validate } from "../harness/arguments";
import { saveBrowserScreenshot } from "../tools/artifacts";
import { blockedOriginsFor, classifyAction, decide, decideRequest, normalizeTarget, requestLabel, requestReason, sendsWithoutAsking } from "./browserPolicy";
import { type BrowserToolAction, type BrowserActed, type BrowserApprovalPreview, type BrowserBridge, type BrowserReply, type BrowserRequest, type BrowserScope, type CancelledEntry, type CanvasFigure, type ConsoleEntry, type ElementFacts, type HeldRequest, type PageSnapshot, type RefusedRequest, type RequestEntry, type SnapshotElement } from "./browserTypes";
import { botIdentity } from "../team/botTypes";
import { browserBridge } from "./browserGuidance";
import { publishCodeProgress } from "../agent/codeProgress";
import { getSetting } from "../storage/db";
import { harnessSettings } from "../storage/harnessSettings";
import { httpSession } from "../security/httpPerimeter";
import { readImageEvidence } from "../tools/imageEvidence";
import { llamaBaseUrl } from "../models/localModelConnection";
import { ownServerGeneration } from "../models/localModels";
import { log } from "../platform/log";
import { modelContext } from "../models/modelContext";
import { contextLimit, readConfig, resolveEndpoint } from "../models/provider";
import { approveBrowserAction, decideApproval, pendingApprovals } from "../tools/toolApprovals";
import { nobodyAnswers } from "../tools/toolApprovalPolicy";
import type { ToolContext, ToolOutcome } from "../tools/tools";
import { ensureWorkspace } from "../tools/workspace";
import { assertOperationMayCommit } from "../tools/operationEffects";
import { assertExternalOperationReplayAllowed, recordExternalOperation } from "../tools/toolOperations";

/**
 * The built-in browser as the model's `browser` tool (docs/BROWSER.md). The
 * Electron main process drives Chromium and returns raw, bounded data
 * (electron/browser-sessions.js, lib/integrations/browserTypes.ts); this module checks the
 * arguments, resolves targets, refuses secret typing on external sites, and
 * decides about every request the agent's action causes that could change
 * something on an external site (lib/integrations/browserPolicy.ts decideRequest): in Auto
 * mode main sends them at once (allowRequests), in Ask mode main holds them and
 * the user is asked about each. It answers main and turns each reply into at
 * most 6 KB of JSON with the verdict first. Screenshots are saved as workspace
 * files; their pixels go to the model only on `screenshot` and only when it
 * takes images.
 *
 * One session per run (the run id is its key; `conv:<id>` without a run),
 * shared across handoffs and closed when the run ends (lib/agent/execution.ts). Each
 * session's state also carries the live view's line, what the agent does now or
 * did last (lib/integrations/browserView.ts), and each open tells the chat to show the view.
 * Every role can use it under its bot's permissions, delegated consultants and specialists
 * included (lib/team/workerPolicy.ts). Without the
 * bridge (`npm run dev`, `app:dev`, node tests) the tool is not offered, so the
 * catalog stays the same there.
 */

export const DESKTOP_ONLY = "The built-in browser runs only inside the Relay AI desktop app; this server was started without it. Use fetch_page for page text, or start the app with npm run app.";
const FIDELITY_NOTE = "Chrome/Edge block module scripts and fetch from file:// when the file is double-clicked; serve it (for example npx serve) or inline the code.";

// The tool's schema is lib/integrations/browserSchema.ts, apart from this runner: lib/tools/tools.ts reads it while its catalog loads.

type Shared = typeof globalThis & { sparkBrowserRuns?: Map<string, RunState> };
const shared = globalThis as Shared;

/**
 * What the server remembers about a session: the page it showed last (lines,
 * elements and what was in view, for deltas), the highest buffer sequence
 * number it reported, the run's declines, and per model whether screenshots may
 * carry pixels.
 */
type RunState = {
  key: string;
  /** The conversation the session works for, and its run: the live view finds the session by them (lib/integrations/browserView.ts). */
  conversationId: string;
  runId?: string;
  /** The workspace root of the last action: the live view shows workspace files relative to it. */
  root: string;
  /** The live view's line: what the agent does now, or what its last action did. Element names and URLs without queries, never typed text. */
  status: "idle" | "loading" | "acting" | "waiting";
  activity: string;
  /** Element names by ref from the last page shown, for the activity line ("Clicking button 'Save'"). */
  names: Map<string, string>;
  /** The session the last reply came from: a new one restarts sequence numbers and refs. */
  instance?: string;
  url: string;
  scope: BrowserScope | "blocked" | "none";
  /** Held requests the user declined, as requestLabel (method, origin and path) and the control that caused them: asked once, then cancelled without asking. */
  declined: Set<string>;
  lines: string[];
  elements: Map<string, string>;
  viewport: Set<string>;
  /** Highest sequence number shown, and the one before the current page loaded. */
  seen: number;
  pageSince: number;
  vision: Map<string, boolean>;
  used: number;
};

const MAX_STATES = 64;
const runStates = () => shared.sparkBrowserRuns ??= new Map();
const sessionKey = (context: ToolContext) => context.runId ?? `conv:${context.conversationId}`;

function stateFor(key: string, context: ToolContext, root: string): RunState {
  const states = runStates();
  let state = states.get(key);
  if (!state) {
    while (states.size >= MAX_STATES) {
      // The least recently used conversation-level session goes with its state; a run's goes when the run ends.
      const oldest = [...states.values()].reduce((a, b) => (a.used <= b.used ? a : b));
      states.delete(oldest.key);
      void browserBridge()?.close(oldest.key).catch(() => { /* Already gone. */ });
    }
    state = { key, conversationId: context.conversationId, ...(context.runId ? { runId: context.runId } : {}), root, status: "idle", activity: "", names: new Map(),
      url: "", scope: "none", declined: new Set(), lines: [], elements: new Map(), viewport: new Set(), seen: 0, pageSince: 0, vision: new Map(), used: Date.now() };
    states.set(key, state);
  }
  state.used = Date.now(); state.root = root;
  return state;
}

function forgetPage(state: RunState) {
  state.lines = []; state.elements = new Map(); state.viewport = new Set(); state.names = new Map();
}

/** The session is gone: its page, its address and its buffer numbers do not hold for the next one. */
function forgetSession(state: RunState) {
  state.instance = undefined; state.url = ""; state.scope = "none"; state.seen = 0; state.pageSince = 0; forgetPage(state);
}

/** The live view's line; `status` idle after an action, with what it did. */
function doing(state: RunState, status: RunState["status"], activity: string) {
  state.status = status; state.activity = cut(activity, 160);
}

/** What the agent is doing, before main answers: element names from the last page, never typed text. */
function startingLine(args: Args, state: RunState): string {
  const target = args.ref ?? args.selector, named = (state.names.get(target ?? "") ?? cut(target ?? "", 60)) || "the page";
  const key = args.key === undefined ? "" : (() => { try { return keyLabel(args.key!); } catch { return cut(args.key!, 20); } })();
  switch (args.action) {
    case "open": return "Opening a page";
    case "snapshot": return "Reading the page";
    case "viewport": return `Resizing the private browser to ${args.width} × ${args.height}`;
    case "click": return `Clicking ${named}`;
    case "fill": return `Typing into ${named}${key ? ` and pressing ${key}` : ""}`;
    case "select": return `Choosing an option in ${named}`;
    case "focus": return `Focusing ${named}`;
    case "press": return `Pressing ${key}`;
    case "reload": return "Reloading the page";
    case "scroll": return target ? `Scrolling to ${named}` : "Scrolling";
    case "wait": return args.text ? `Waiting for '${cut(args.text, 60)}'` : `Waiting ${seconds(args.ms ?? 0)}`;
    case "wait_for": return `Waiting for ${cut(args.selector ?? "an element", 60)}`;
    case "screenshot": return "Taking a screenshot";
    case "back": return "Going back";
    case "close": return "Closing the browser session";
  }
}

/**
 * The session the live view of a conversation shows: the one it used last (one run at a time per conversation; a run's
 * state goes when the run ends). With `runId`, only that run's: a run's view never shows a later run's page.
 */
export function browserViewSession(conversationId: string, runId?: string): Readonly<Pick<RunState, "key" | "runId" | "root" | "status" | "activity">> | undefined {
  const states = [...runStates().values()].filter(state => state.conversationId === conversationId && (runId === undefined || state.runId === runId));
  return states.sort((a, b) => b.used - a.used)[0];
}

/**
 * The user ended the session from the live view: main closes it now (an action under way ends with "the browser session
 * was closed"), and the next action of the agent is told so. A request of the session that waits for the user's
 * approval is declined with it, so no card is left for a page that is gone. The run's declines stay; the page does not.
 */
export async function endBrowserSession(conversationId: string, runId?: string): Promise<boolean> {
  const state = browserViewSession(conversationId, runId) as RunState | undefined, bridge = browserBridge();
  if (!state || !bridge) return false;
  const open = bridge.view(state.key).active;
  await bridge.close(state.key, USER_ENDED);
  for (const request of state.runId ? pendingApprovals(conversationId) : []) {
    if (request.browser && request.runId === state.runId) try { decideApproval(request.id, request.runId, false); } catch { /* Answered or expired meanwhile. */ }
  }
  forgetSession(state);
  doing(state, "idle", "");
  return open;
}
/** main's reason for a session the user ended, as the live view names it (lib/integrations/browserView.ts). */
export const USER_ENDED = "the user ended it in the live view";
/** What the agent's next action is told instead of main's "open the page again": the user chose to end it. */
const ENDED_BY_USER = "The user ended this browser session in the live view. Open a page again only if the task still needs the browser.";

/** A reply from another session than the last one: its numbers and refs start again. */
function adopt(state: RunState, reply: BrowserReply) {
  if (!reply.instance || reply.instance === state.instance) return;
  state.instance = reply.instance; state.seen = 0; state.pageSince = 0;
  forgetPage(state);
}

/** Closes a run's session and forgets its state; lib/agent/execution.ts calls it when the run ends. */
export async function closeBrowserSession(runId: string): Promise<void> {
  const had = runStates().delete(runId);
  const bridge = browserBridge();
  if (!had || !bridge) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([bridge.close(runId), new Promise<void>(done => { timer = setTimeout(done, 5000); })]).finally(() => clearTimeout(timer));
}

type Discovery = { sparkOllamaDiscovery?: { results?: { baseUrl?: string }[] } };
/**
 * Model servers the app knows beyond its connections, which the browser never loads (blockedOriginsFor): the
 * llama-server this app started, while it runs (its port, LLAMA_PORT, is 8080 by default, a common port for other
 * apps too: without a running server or a connection to it, a page there opens), Ollama's own port on this computer
 * (127.0.0.1:11434; every loopback name on the port counts) and every Ollama server LAN discovery found, saved or in
 * its latest scan (lib/models/ollamaDiscovery.ts). Configured connections are blocked by blockedOriginsFor itself. Main gets
 * the list on every open.
 */
function knownModelServers(): string[] {
  const known = [...(ownServerGeneration() !== undefined ? [llamaBaseUrl()] : []), "http://127.0.0.1:11434"];
  try {
    const saved: unknown = JSON.parse(getSetting("ollama.discovered") || "[]");
    if (Array.isArray(saved)) for (const ip of saved) if (typeof ip === "string" && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) known.push(`http://${ip}:11434`);
  } catch { /* Malformed: the latest scan below still counts. */ }
  for (const result of (globalThis as typeof globalThis & Discovery).sparkOllamaDiscovery?.results ?? []) if (typeof result?.baseUrl === "string") known.push(result.baseUrl);
  return known;
}

// ---- Arguments ----------------------------------------------------------------------------------------------

type Args = { action: BrowserToolAction; url?: string; ref?: string; selector?: string; value?: string; text?: string; key?: string;
  amount?: number; ms?: number; width?: number; height?: number };
const REF = /^e\d{1,9}$/i;
/** Actions that name an element: by ref from a snapshot, or by a CSS selector that matches exactly one. */
const ELEMENT_ACTIONS = new Set<BrowserToolAction>(["click", "fill", "select", "focus", "scroll"]);
/** Actions whose result is complete in itself (a picture, a closed session): in a sequence only the last step. */
const LAST_ONLY = new Set<BrowserToolAction>(["screenshot", "close"]);

/** Per-action checks after the schema's: each names what is missing, so the model fixes it in one round. */
function browserArguments(args: Record<string, unknown>): Args {
  const value = args as Args, action = value.action;
  if (value.selector !== undefined) {
    if (!ELEMENT_ACTIONS.has(action) && action !== "wait_for")
      throw new Error(`browser ${action} does not take selector; it names the element for click, fill, select, focus and scroll, and what wait_for waits for.`);
    if (value.ref !== undefined) throw new Error(`browser ${action} takes ref or selector, not both.`);
    const problem = cssSelectorProblem(value.selector);
    if (problem) throw new Error(`browser ${action} selector: ${problem}.`);
  }
  const ref = () => {
    if (value.selector !== undefined) return;
    const missing = `browser ${action} needs ref from the latest snapshot, such as e3, or selector: plain CSS for exactly one element.`;
    if (value.ref === undefined) throw new Error(missing);
    if (!REF.test(value.ref)) throw new Error(`browser ref must be an element ref such as e3 from the latest open or snapshot result; received '${value.ref.slice(0, 12)}'. Use snapshot with text to find an element.`);
  };
  const key = () => { try { parseKey(value.key!); } catch (error) { throw new Error(`browser key: ${(error as Error).message}`); } };
  switch (action) {
    case "open": if (!value.url?.trim()) throw new Error("browser open needs url: a workspace path such as index.html, a file:// URL or an http(s) URL."); break;
    case "snapshot": if (value.text !== undefined && value.text.length > 200) throw new Error("browser snapshot text filters elements and lines; use at most 200 characters."); break;
    case "viewport":
      if (!Number.isInteger(value.width) || value.width! < 240 || value.width! > 2560 || !Number.isInteger(value.height) || value.height! < 240 || value.height! > 1600)
        throw new Error("browser viewport needs integer width (240–2560) and height (240–1600) in CSS pixels.");
      break;
    case "click": ref(); break;
    case "fill":
      ref();
      if (value.value === undefined) throw new Error("browser fill needs value, the field's new value; an empty value clears it.");
      if (value.key !== undefined) key();
      break;
    case "select":
      ref();
      if (value.value === undefined) throw new Error("browser select needs value: the option's value or its label.");
      if (value.key !== undefined) key();
      break;
    case "focus": ref(); break;
    case "wait_for":
      if (!value.selector) throw new Error("browser wait_for needs selector: plain CSS; it waits until an element that matches is visible.");
      break;
    case "press": if (value.key === undefined) throw new Error("browser press needs key, such as Enter, Tab, Escape, ArrowDown or Control+A."); key(); break;
    case "scroll": if (value.ref !== undefined) ref(); break;
    case "wait": if (!value.text && value.ms === undefined) throw new Error("browser wait needs text or ms."); break;
  }
  return value;
}

/**
 * The call's actions in order: its `steps`, or the call itself as the only one. Every step is checked before any runs,
 * so a sequence that could not finish does not start. The action `steps` names the sequence and is no step itself.
 */
function browserSteps(args: Record<string, unknown>): Args[] {
  const named = args.action === SEQUENCE_ACTION;
  if (args.steps === undefined) {
    if (named) throw new Error("browser action steps needs steps: the actions to run, each with its own action.");
    if (args.action === undefined) throw new Error("browser needs action, or steps: several actions in one call.");
    validate(args, browserStepSchema, "browser");
    return [browserArguments(args)];
  }
  const steps = args.steps as Record<string, unknown>[], beside = Object.keys(args).filter(name => name !== "steps" && !(named && name === "action"));
  if (beside.length) throw new Error(`browser takes one action or steps, not both; put ${beside.join(", ")} into a step.`);
  if (!steps.length) throw new Error("browser steps needs at least one action.");
  // The catalog gives no bounds (lib/integrations/browserSchema.ts): here every action meets them, a single one above and each step alike.
  for (const step of steps) validate(step, browserStepSchema, "browser.steps[]");
  return steps.map((step, index) => {
    try {
      const parsed = browserArguments(step);
      if (LAST_ONLY.has(parsed.action) && index < steps.length - 1) throw new Error(`browser ${parsed.action} ends a sequence; make it the last step.`);
      return parsed;
    } catch (error) { throw new Error(`Step ${index + 1}: ${(error as Error).message}`); }
  });
}

// ---- Bridge calls -------------------------------------------------------------------------------------------

/** Main's own limits (open 20 s, wait ms + 1 s, others 10 s); the server waits that long plus graceMs before it gives up on main. */
export const browserTimings = { graceMs: 15_000 };
const budgetOf = (request: BrowserRequest) => Math.min(30_000, request.action === "open" ? 20_000 : request.action === "wait" ? (request.ms ?? 5000) + 1000 : 10_000);
class BridgeTimeout extends Error {}

// C0 controls other than tab and line breaks, DEL, and lone surrogates: page strings carry them (aria-label, console
// text), JSON escapes each into six bytes, and none of them is readable text.
const SUSPECT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/;
const CONTROLS = / *[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+ */g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);
/** A run of controls becomes one space, or nothing at either end; a lone surrogate becomes U+FFFD. */
const printableText = (text: string) => !SUSPECT.test(text) ? text
  : text.replace(LONE_SURROGATE, REPLACEMENT_CHARACTER).replace(CONTROLS, (match: string, offset: number, whole: string) => (offset === 0 || offset + match.length === whole.length ? "" : " "));
/** Every string of a reply from main, as the rest of this module and the model read it. */
function printable<T>(value: T): T {
  if (typeof value === "string") return printableText(value) as T;
  if (Array.isArray(value)) return value.map(printable) as T;
  const prototype = value && typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  // Plain objects only: the screenshot's PNG Buffer stays as it is.
  if (prototype === Object.prototype || prototype === null) return Object.fromEntries(Object.entries(value as object).map(([key, item]) => [key, printable(item)])) as T;
  return value;
}

/**
 * "Send now" (lib/agent/steering.ts) aborts the step, not the run, with `interrupted: true`. Main then gives up the action
 * but keeps a session whose page still answers (keepSession); Stop, the run's time limit and quitting close it.
 */
const interruptedStep = (reason: unknown) => typeof reason === "object" && reason !== null && (reason as { interrupted?: unknown }).interrupted === true;
const keepSession = (reason: unknown) => Object.assign(new Error(reason instanceof Error ? reason.message : "Interrupted."), { name: "AbortError", keepSession: true });
/** What main had already done for an interrupted action, carried on an error (`acted`), or undefined. */
const actedOf = (error: unknown): BrowserActed | undefined => (typeof error === "object" && error !== null ? (error as { acted?: BrowserActed }).acted : undefined);
const ACTED_WAIT_MS = 500;
/**
 * "Send now" ended the action: main answers the abort at once (same process), with what the action had already sent,
 * refused or decided (`acted`), or with the reply it finished with just then. Waited for at most ACTED_WAIT_MS, and
 * carried on a new error of the interrupt's message (the step's own reason is shared by every call of the round).
 */
async function withActed(error: unknown, answer: Promise<BrowserReply>): Promise<unknown> {
  let acted: BrowserActed | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([answer.then(({ sent, sentMore, decided, refused, element }) => { acted = { sent, sentMore, decided, refused, element }; }, failure => { acted = actedOf(failure); }),
    new Promise(resolve => { timer = setTimeout(resolve, ACTED_WAIT_MS); })]);
  clearTimeout(timer);
  if (!acted?.sent?.length && !acted?.decided?.length) return error;
  return Object.assign(new Error(error instanceof Error ? error.message : "Interrupted."), { name: "AbortError", ...(interruptedStep(error) ? { interrupted: true } : {}), acted: printable(acted) });
}

async function act(bridge: BrowserBridge, request: BrowserRequest, signal?: AbortSignal): Promise<BrowserReply> {
  signal?.throwIfAborted();
  const limit = budgetOf(request) + browserTimings.graceMs, forward = signal ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined, answer: Promise<BrowserReply> | undefined, interrupted = false;
  try {
    answer = bridge.act(request, forward?.signal);
    const reply = printable(await Promise.race([answer, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BridgeTimeout(`The browser did not answer within ${Math.round(limit / 1000)} s; its session was closed. Open the page again.`)), limit);
      if (signal) {
        onAbort = () => { interrupted = interruptedStep(signal.reason); forward!.abort(interrupted ? keepSession(signal.reason) : signal.reason); reject(signal.reason); };
        signal.addEventListener("abort", onAbort, { once: true });
      }
    })]));
    // main tells a closed session to open the page again; one the user ended is not reopened just because it was told to.
    return reply.error?.includes(`(${USER_ENDED})`) ? { ...reply, error: ENDED_BY_USER } : reply;
  } catch (error) {
    // Main closes a stopped session itself; a session that stopped answering is closed here.
    if (error instanceof BridgeTimeout) void bridge.close(request.session).catch(() => { /* Already gone. */ });
    if (signal?.aborted && answer) throw await withActed(error, answer);
    throw error;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

// ---- Formatting ---------------------------------------------------------------------------------------------

const REPLY_LIMIT = 6 * 1024;
type Caps = { elements: number; text: number; errors: number; errorChars: number; changed: number; newElements: number; requests: number };
/** Tried in order until the JSON fits 6 KB, well under the 10 KB at which a result would be archived (lib/prompt/observations.ts). */
const PRESETS: Caps[] = [
  { elements: 40, text: 2000, errors: 5, errorChars: 300, changed: 1200, newElements: 10, requests: 5 },
  { elements: 40, text: 1000, errors: 5, errorChars: 300, changed: 900, newElements: 10, requests: 5 },
  { elements: 25, text: 600, errors: 4, errorChars: 200, changed: 600, newElements: 8, requests: 4 },
  { elements: 15, text: 300, errors: 3, errorChars: 160, changed: 400, newElements: 5, requests: 3 },
  { elements: 8, text: 0, errors: 2, errorChars: 120, changed: 200, newElements: 3, requests: 2 },
];
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function fit(build: (caps: Caps) => Record<string, unknown>): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (const caps of PRESETS) { value = build(caps); if (bytes(value) <= REPLY_LIMIT) return value; }
  return shrink(value);
}

const LEFT_OUT = "(the rest of the page did not fit in this reply; use snapshot with text to filter)";
// Never cut: a screenshot's file and hash. Cut last: the verdict and the reason.
const WHOLE = new Set(["path", "sha256"]), LAST = new Set(["summary", "error"]);
/**
 * The last resort when even the smallest caps do not fit, e.g. a page whose script takes three bytes a character:
 * the page keeps its first line, every list its first entry, and then the longest string is halved until the reply
 * is at most 6 KB. The summary and the error are cut only when nothing else is left.
 */
function shrink(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...value };
  if (typeof result.page === "string") result.page = `${result.page.split("\n")[0]}\n${LEFT_OUT}`;
  for (const [key, item] of Object.entries(result)) if (Array.isArray(item) && item.length > 1) result[key] = item.slice(0, 1);
  for (let round = 0; round < 200 && bytes(result) > REPLY_LIMIT; round++) {
    const strings = Object.entries(result).filter(([key]) => !WHOLE.has(key)).flatMap(([key, item]) => typeof item === "string" ? [{ key, index: -1, text: item }]
      : Array.isArray(item) ? item.flatMap((entry, index) => (typeof entry === "string" ? [{ key, index, text: entry }] : [])) : []);
    const others = strings.filter(item => !LAST.has(item.key) && item.text.length > 20);
    const longest = (others.length ? others : strings).reduce<(typeof strings)[number] | undefined>((a, b) => (!a || Buffer.byteLength(b.text) > Buffer.byteLength(a.text) ? b : a), undefined);
    if (!longest || longest.text.length <= 1) break;
    const shorter = cut(longest.text, Math.floor(longest.text.length / 2));
    if (longest.index < 0) result[longest.key] = shorter; else (result[longest.key] as unknown[])[longest.index] = shorter;
  }
  return result;
}

/** Cut on a code point, with an ellipsis. */
const cut = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).replace(/[\uD800-\uDBFF]$/, "")}…`;
/** The page string and its lines carry no double quotes, so JSON never escapes them; values are quoted with '. */
const unquote = (text: string) => text.replace(/"/g, "'");
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const seconds = (ms: number) => `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
const textLines = (text: string) => text.split(/\r?\n/).map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean);
const HIDDEN = /^\(\d+ characters hidden\)$/;
/** What stands for a value that is never shown: its length only. */
const hidden = (text: string) => `(${[...text].length} characters hidden)`;
const withoutHash = (url: string) => url.replace(/#.*$/s, "");
/** A thrown message never carries a query string or fragment: they can hold tokens, and failures are logged. */
const withoutQueries = (text: string) => text.replace(/\b((?:https?|wss?|file):\/\/[^\s?#'"]*)[?#][^\s'"]*/gi, "$1");

/** Passwords never come back, whatever the page or main reports. */
function shownValue(element: SnapshotElement): string | undefined {
  if (element.value === undefined) return undefined;
  if (element.type === "password" && element.value && !HIDDEN.test(element.value)) return hidden(element.value);
  return cut(element.value, 60);
}

function canvasWords(figure: CanvasFigure): string {
  if (!figure.visible) return "outside the viewport";
  return `${figure.blank ? "blank" : "drawn"}${figure.changed === true ? ", animating" : figure.changed === false ? ", still" : ""}`;
}

function linkTarget(href: string, pageUrl: string, root: string): string {
  if (href === "javascript:") return href;
  try { const hash = new URL(href).hash; if (hash && withoutHash(href) === withoutHash(pageUrl)) return hash; } catch { /* Not a URL: shown as given. */ }
  return displayUrl(href, root);
}

/** One element line, e.g. [e3] textbox: Name = 'Ada' (disabled) -> form.html; figures only on open, snapshot and screenshot. */
function elementLine(element: SnapshotElement, pageUrl: string, root: string, figure?: CanvasFigure): string {
  let line = `[${element.ref}] ${element.role}${element.name ? `: ${element.name}` : ""}`;
  if (element.tag === "canvas") line += ` ${element.canvasWidth ?? element.rect.width}x${element.canvasHeight ?? element.rect.height}`;
  const value = shownValue(element);
  if (value !== undefined) line += ` = '${value}'`;
  const states = [
    element.checked === true ? "checked" : element.checked === false ? "not checked" : "",
    element.disabled ? "disabled" : "", element.expanded === true ? "expanded" : element.expanded === false ? "collapsed" : "", element.selected ? "selected" : "",
    figure ? canvasWords(figure) : "",
  ].filter(Boolean);
  if (states.length) line += ` (${states.join(", ")})`;
  if (element.href) line += ` -> ${linkTarget(element.href, pageUrl, root)}`;
  return cut(unquote(line), 120);
}

function pageString(page: PageSnapshot, pageUrl: string, root: string, figures: Map<string, CanvasFigure>, caps: Caps): string {
  const lines = [`viewport ${page.viewport.width}x${page.viewport.height} · scroll ${page.scroll.y}/${page.scroll.height}`];
  // Main sends what is in view first; a stable sort keeps that true whatever it sends.
  const shown = [...page.elements].sort((a, b) => Number(b.inViewport) - Number(a.inViewport)).slice(0, caps.elements);
  let inView = true;
  for (const element of shown) {
    if (inView && !element.inViewport) { inView = false; lines.push("(outside the viewport:)"); }
    lines.push(elementLine(element, pageUrl, root, figures.get(element.ref)));
  }
  const more = Math.max(0, page.total - shown.length);
  if (more) lines.push(`(+${more} more; scroll or use text to filter)`);
  const text = textLines(page.text).join("\n");
  if (caps.text > 0 && text) lines.push(`text:\n${cut(unquote(text), caps.text)}${page.textTruncated || text.length > caps.text ? "\n(more text; use text to filter)" : ""}`);
  return lines.join("\n");
}

/** Console errors as "source:line message", identical ones once with a count. */
function errorLines(entries: ConsoleEntry[], limit: number, max: number): string[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const line = cut(`${entry.source ? `${entry.source}${entry.line ? `:${entry.line}` : ""} ` : ""}${entry.text}`, max);
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts].slice(0, limit).map(([line, count]) => count > 1 ? `${line} (${count} times)` : line);
}
const requestLines = (entries: RequestEntry[], limit: number) => [...new Set(entries.map(entry => cut(`${entry.url} (${entry.reason})`, 220)))].slice(0, limit);

/**
 * What a reply reports from the session's buffers: entries new since the last
 * reply, or for a snapshot (`current`) the current page's latest ones: its last
 * 10 errors and its last 5 failed and 5 blocked requests. Cancelled requests are
 * all kept here; bufferFields lists at most three. Popups are always the new ones.
 */
type Reported = { errors: ConsoleEntry[]; errorTotal: number; failed: RequestEntry[]; blocked: RequestEntry[]; popups: RequestEntry[]; cancelled: CancelledEntry[]; current: boolean };
function reported(reply: BrowserReply, state: RunState, current: boolean): Reported {
  const since = current ? state.pageSince : state.seen, fresh = <T extends { seq: number }>(list: T[]) => list.filter(item => item.seq > since);
  const errors = fresh(reply.console.filter(item => item.level === "error")), blocked = fresh(reply.blocked), failed = fresh(reply.failed), cancelled = fresh(reply.cancelled ?? []);
  const popups = blocked.filter(item => item.reason === "popup" && item.seq > state.seen), others = blocked.filter(item => item.reason !== "popup");
  return current ? { errors: errors.slice(-10), errorTotal: errors.length, failed: failed.slice(-5), blocked: others.slice(-5), popups, cancelled, current }
    : { errors, errorTotal: errors.length, failed, blocked: others, popups, cancelled, current };
}
const anything = (found: Reported) => Boolean(found.errorTotal || found.failed.length || found.blocked.length || found.popups.length || found.cancelled.length);
/** Requests with an external effect main cancelled without asking, e.g. "POST https://stats.example/collect (sent while no agent action was running)". */
const cancelledLines = (entries: CancelledEntry[], limit: number) => [...new Set(entries.map(entry => cut(`${entry.method} ${entry.url} (${entry.reason})`, 220)))].slice(0, limit);
function bufferFields(found: Reported, caps: Caps) {
  const popup = found.popups.at(-1);
  // Not "cancelled": the run loop reads that field as a stopped call.
  return { errors: errorLines(found.errors, found.current ? caps.errors * 2 : caps.errors, caps.errorChars), errorCount: found.errorTotal,
    failedRequests: requestLines(found.failed, caps.requests), blocked: requestLines(found.blocked, caps.requests),
    ...(found.cancelled.length ? { cancelledCount: found.cancelled.length, cancelledRequests: cancelledLines(found.cancelled, Math.min(3, caps.requests)) } : {}),
    ...(popup ? { popup: cut(`${popup.url}${found.popups.length > 1 ? ` (+${found.popups.length - 1} more)` : ""}`, 220) } : {}) };
}
function noteOf(reply: BrowserReply): string | undefined {
  const notes = [...reply.notes, ...(reply.fidelity ? [FIDELITY_NOTE] : [])];
  return notes.length ? cut(notes.join("; "), 600) : undefined;
}
/** The summary's counts: errors and failures always; blocked, popups and requests cancelled without asking when there are any. */
function countParts(found: Reported, fresh: boolean): string[] {
  return [plural(found.errorTotal, fresh ? "new console error" : "console error"), plural(found.failed.length, fresh ? "new failed request" : "failed request"),
    ...(found.blocked.length ? [`${found.blocked.length} blocked`] : []), ...(found.popups.length ? ["popup blocked"] : []),
    ...(found.cancelled.length ? [`${plural(found.cancelled.length, "outgoing request")} cancelled`] : [])];
}

type Built = { result: Record<string, unknown>; detail: string; images?: ToolOutcome["images"] };
/** The summary goes first in the result; the stage detail is the same line with the time after its first part, at most 120 characters. */
function summarize(parts: string[], ms?: number): { summary: string; detail: string } {
  const [head, ...rest] = parts.filter(Boolean);
  return { summary: cut([head, ...rest].join(" · "), 300), detail: cut([ms === undefined ? head : `${head} in ${seconds(ms)}`, ...rest].join(" · "), 120) };
}

/** Remembers what this reply showed: the next delta and the next "new" errors start from here. */
function remember(state: RunState, reply: BrowserReply, root: string, page?: PageSnapshot) {
  state.seen = Math.max(state.seen, reply.seq);
  if (reply.url) { state.url = reply.url; state.scope = urlScope(reply.url, root); }
  if (!page) return;
  state.lines = textLines(page.text);
  state.elements = new Map(page.elements.map(element => [element.ref, elementLine(element, reply.url, root)]));
  state.viewport = new Set(page.elements.filter(element => element.inViewport).map(element => element.ref));
  state.names = new Map(page.elements.map(element => [element.ref, element.name ? `${element.role} '${cut(element.name, 60)}'` : `${element.role} ${element.ref}`]));
}

/** open, snapshot, back and any action that navigated: the whole page. */
function fullReply(reply: BrowserReply, state: RunState, root: string, head: string, { current = false, filter, navigated, parts = [], extra = {} }: { current?: boolean; filter?: string; navigated?: boolean; parts?: string[]; extra?: Record<string, unknown> } = {}): Built {
  const page = reply.page!;
  if (!current) state.pageSince = state.seen;
  const found = reported(reply, state, current);
  const figures = new Map((reply.canvases ?? []).map(figure => [figure.ref, figure]));
  const canvases = (reply.canvases ?? []).slice(0, 2).map(figure => `canvas ${figure.ref} ${figure.width}x${figure.height} ${canvasWords(figure)}`);
  const status = reply.status && reply.status !== 200 && /^https?:/i.test(reply.url) ? ` (HTTP ${reply.status})` : "";
  const matched = filter ? `${plural(page.total, "element")} and ${plural(textLines(page.text).length, "line")} match '${cut(filter, 40)}'` : "";
  const { summary, detail } = summarize([`${head}${status}`, ...parts, matched, ...countParts(found, false), ...canvases], current ? undefined : reply.ms);
  const note = noteOf(reply), shown = displayUrl(reply.url, root);
  const result = fit(caps => ({ summary, ...(navigated ? { navigated: true } : {}), url: shown, title: cut(reply.title, 200), ...(reply.status ? { status: reply.status } : {}), ms: reply.ms,
    browserSession: { id: reply.instance, localStorage: "temporary; cleared when this session closes", sharedWithOtherRuns: false, sharedWithUserBrowser: false,
      persistenceCheck: "Change non-default data and reopen the same URL in this session. For preservation across an update, establish the data before editing and check it afterwards. Default samples and an unchanged storage key do not prove persistence." },
    page: pageString(page, reply.url, root, figures, caps), ...bufferFields(found, caps), ...(note ? { note } : {}), ...extra }));
  remember(state, reply, root, filter ? undefined : page);
  return { result, detail };
}

/** Same-page actions compare text and described controls, not pixels. A CSS-only change may leave both unchanged. */
function deltaReply(reply: BrowserReply, state: RunState, root: string, head: string, { scrolled = false, parts = [], extra = {} }: { scrolled?: boolean; parts?: string[]; extra?: Record<string, unknown> } = {}): Built {
  const page = reply.page!;
  const found = reported(reply, state, false);
  const before = new Set(state.lines), lines = textLines(page.text), now = new Set(lines);
  const changed = [...new Set(lines.filter(line => !before.has(line)))];
  const removed = [...before].filter(line => !now.has(line)).length;
  const fresh = scrolled
    ? page.elements.filter(element => element.inViewport && !state.viewport.has(element.ref)).map(element => elementLine(element, reply.url, root))
    : page.elements.map(element => elementLine(element, reply.url, root)).filter((line, index) => state.elements.get(page.elements[index].ref) !== line);
  const elementsPart = !fresh.length ? "" : scrolled ? `${fresh.length} ${fresh.length === 1 ? "element came" : "elements came"} into view` : plural(fresh.length, "new or changed element");
  const change = changed.length || removed || fresh.length
    ? [changed.length ? plural(changed.length, "new line") : "", removed ? `${removed} removed` : "", elementsPart].filter(Boolean).join(", ")
    : "no text or control changes; pixels not compared";
  const errorParts = anything(found) ? countParts(found, true) : [];
  const { summary, detail } = summarize([head, ...parts, scrolled ? `scroll ${page.scroll.y}/${page.scroll.height}` : "", change, ...errorParts], reply.ms);
  const note = noteOf(reply);
  const result = fit(caps => ({ summary, navigated: false, ms: reply.ms, changed: cut(unquote(changed.join("\n")), caps.changed), removedLines: removed,
    newElements: fresh.slice(0, caps.newElements), ...bufferFields(found, caps), ...(note ? { note } : {}), ...extra }));
  remember(state, reply, root, page);
  return { result, detail };
}

/** The bridge refused or failed: its reason, plus anything new in the buffers. `head` is the summary when the reason is an instruction to the model. */
function errorReply(reply: BrowserReply, state: RunState, root: string, error: string, { extra = {}, head }: { extra?: Record<string, unknown>; head?: string } = {}): Built {
  const found = reported(reply, state, false), note = noteOf(reply);
  const { summary, detail } = summarize([head ?? error]);
  const result = fit(caps => ({ summary, error, ms: reply.ms, ...extra, ...(anything(found) ? bufferFields(found, caps) : {}), ...(note ? { note } : {}) }));
  remember(state, reply, root);
  return { result, detail };
}

// ---- Findings ------------------------------------------------------------------------------------------------

/**
 * What one action found, before it is put into words: the whole page, what changed on it, a failure, or a result that
 * is complete in itself (a screenshot, a closed session). A call puts its finding into words once (render), against
 * the page the model saw before the call; a sequence first folds its steps' findings into one (sequence). `ends`: the
 * steps after this one do not run, because the model has to look first (an error, a request sent or held back).
 */
type Finding =
  | { kind: "page"; reply: BrowserReply; head: string; options?: Parameters<typeof fullReply>[4]; ends?: boolean }
  | { kind: "change"; reply: BrowserReply; head: string; options?: Parameters<typeof deltaReply>[4]; ends?: boolean }
  | { kind: "failure"; reply: BrowserReply; error: string; options?: Parameters<typeof errorReply>[4] }
  | { kind: "complete"; built: Built };

function render(finding: Finding, state: RunState, root: string): Built {
  switch (finding.kind) {
    case "page": return fullReply(finding.reply, state, root, finding.head, finding.options);
    case "change": return deltaReply(finding.reply, state, root, finding.head, finding.options);
    case "failure": return errorReply(finding.reply, state, root, finding.error, finding.options);
    case "complete": return finding.built;
  }
}

const endsSequence = (finding: Finding) => finding.kind === "failure" || finding.kind === "complete" || Boolean(finding.ends);
const failed = (finding: Finding) => finding.kind === "failure"
  || Boolean(finding.kind === "complete" ? finding.built.result.error : finding.options?.extra?.error);
/** A step's line in the sequence's result: what it did, or why it did not. */
function stepLine(finding: Finding): string {
  if (finding.kind === "failure") return cut(finding.options?.head ?? finding.error, 160);
  return cut(finding.kind === "complete" ? String(finding.built.result.summary ?? "") : finding.head, 160);
}

/**
 * The steps of one call as one finding: the last step's, with a line per step. The model saw the page before the call,
 * so the change is reported against that page; where a step loaded or re-read the page, the whole page is. A step
 * that ended the sequence early says so first, and how many steps did not run.
 */
function sequence(done: Finding[], planned: Args[]): Finding {
  const last = done.at(-1)!;
  if (planned.length === 1) return last;
  const at = done.length, notRun = planned.length - at, action = planned[at - 1].action;
  const steps = done.map((finding, index) => `${index + 1}. ${stepLine(finding)}`);
  const extra = { steps, ...(notRun ? { notRun: `${plural(notRun, "step")} after step ${at} did not run` } : {}) };
  if (last.kind === "complete") return { kind: "complete", built: { ...last.built, result: { ...last.built.result, ...extra } } };
  if (last.kind === "failure") {
    const around = at > 1 ? ` The steps before it ran${notRun ? "; the steps after it did not" : ""}.` : notRun ? " The steps after it did not run." : "";
    const error = `Step ${at} of ${planned.length} (${action}) failed: ${last.error.replace(/[.\s]+$/, "")}.${around}`;
    const head = `Stopped at step ${at} of ${planned.length}: ${last.options?.head ?? last.error}`;
    return { ...last, error, options: { ...last.options, head, extra: { ...last.options?.extra, ...extra } } };
  }
  const head = notRun ? `Stopped after step ${at} of ${planned.length}: ${last.head}` : `${plural(at, "step")}, last: ${last.head}`;
  const whole = done.some(finding => finding.kind === "page");
  if (!whole && last.kind === "change") {
    // "Came into view" describes a call that only scrolled.
    const scrolled = done.every(finding => finding.kind === "change" && finding.options?.scrolled);
    return { ...last, head, options: { ...last.options, scrolled, extra: { ...last.options?.extra, ...extra } } };
  }
  const options = last.kind === "page" ? last.options : { parts: last.options?.parts };
  return { kind: "page", reply: last.reply, head, ends: last.ends, options: { ...options, extra: { ...last.options?.extra, ...extra } } };
}

// ---- Actions and the requests they cause ---------------------------------------------------------------------

/** set: fill sets this field's value at once instead of typing it (FILL_INPUT_TYPES.set): a slider, a date, a colour. */
type Target = { ref?: string; role: string; name: string; set?: true };
const described = (target: Target) => `${target.ref ? `${target.ref} ` : ""}(${target.role}${target.name ? `: ${cut(target.name, 60)}` : ""})`;
/** A key's target worth naming: a listed element, or a field main found in a frame or a closed shadow root (no ref); not the page itself. */
const keyTarget = (target: Target) => Boolean(target.ref) || (target.role !== "document" && Boolean(target.name));
function actionPhrase(action: Interaction["action"], target: Target, key?: string): string {
  const name = cut(target.name || target.role, 60);
  if (action === "click") return `clicking '${name}'`;
  if (action === "select") return `choosing an option in '${name}'`;
  if (action === "focus") return `focusing '${name}'`;
  if (action === "fill") return `typing into '${name}'${key ? ` and pressing ${key}` : ""}`;
  return `pressing ${key}${keyTarget(target) ? ` on '${name}'` : ""}`;
}

/** What an action on an element did, as the reply's first words. */
function actedHead(args: Args, target: Target, keyName?: string): string {
  switch (args.action) {
    case "click": return `Clicked ${described(target)}`;
    // A slider, a date or a colour is set, not typed. "Typed 2 characters into e1 (slider: Design 50)" read as a tool that
    // had not moved the slider, and a page's own defect was taken for a test artifact (live run of 2026-11-25).
    case "fill": return (target.set ? `Set ${described(target)} to '${cut(args.value ?? "", 60)}'`
      : `Typed ${plural([...(args.value ?? "")].length, "character")} into ${described(target)}`) + (keyName ? ` and pressed ${keyName}` : "");
    case "select": return `Chose '${cut(args.value ?? "", 60)}' in ${described(target)}`;
    case "focus": return `Focused ${described(target)}`;
    default: return `Pressed ${keyName}${keyTarget(target) ? ` on ${described(target)}` : ""}`;
  }
}

type Interaction = { action: "click" | "fill" | "select" | "focus" | "press"; args: Args };
/** The element an action names, as main takes it: a ref, or a selector main turns into one. */
const elementOf = (args: Args): Pick<BrowserRequest, "ref" | "selector"> => (args.ref ? { ref: args.ref } : args.selector ? { selector: args.selector } : {});
/** The target's words when main described no element: what the call named it by. */
const namedTarget = (args: Args): Target => ({ ref: args.ref ?? args.selector, role: "element", name: "" });
/** An action's target in words: the element main described, else what the call named it by. */
const setsValue = (element: ElementFacts) => element.tag === "input" && FILL_INPUT_TYPES.set.includes(element.type ?? "");
const targetOf = (element: ElementFacts | undefined, args: Args): Target =>
  element ? { ref: element.ref, role: element.role, name: element.name, ...(setsValue(element) ? { set: true as const } : {}) } : namedTarget(args);
/**
 * What became of a request the action caused (identical ones in one batch count once), as the reply tells the model;
 * `asked` when the user approved it, not when it went in Auto mode.
 */
type RequestOutcome = { label: string; ids: number[]; result: "sent" | "declined" | "not asked" | "refused" | "gone" | "cancelled"; reason?: string; asked?: boolean };
type Interacted = { reply?: BrowserReply; failure?: Finding; outcome?: "refused"; element?: ElementFacts; requests: RequestOutcome[]; refused: RefusedRequest[]; firstError?: string; sentMore?: number };

const approvalMode = () => harnessSettings().approvalMode === "ask" ? "ask" : "auto";
/**
 * Main may send what the action causes at once: Auto mode, unless the user declined a request in this run (in Ask mode,
 * before switching): then main holds them again, and decideRequest cancels the declined one and lets the rest go.
 */
const allowsRequests = (mode: string, state: RunState) => sendsWithoutAsking(mode) && !state.declined.size;
/** What main sent at once with allowRequests, one outcome per address (method, origin and path). */
function sentAtOnce(reply: Pick<BrowserReply, "sent">): RequestOutcome[] {
  const groups = new Map<string, number[]>();
  for (const item of reply.sent ?? []) groups.set(requestLabel(item), [...(groups.get(requestLabel(item)) ?? []), item.id]);
  return [...groups].map(([label, ids]) => ({ label, ids, result: "sent" as const }));
}
/** Rounds of held requests one action may lead to (the page sends the next after an answer); the last round is cancelled unasked. */
const MAX_DECISION_ROUNDS = 5;
/** main's refusal of a field or element that changed between the check and the action. */
const MAIN_CHANGED = / after it was checked; (nothing was \w+)$/;

/**
 * click, fill, select, focus and press. Typing, choosing and keys are inspected first: a secret is never typed on an external site
 * (lib/integrations/browserPolicy.ts decide), and on one main types only into the field that was checked (its fingerprint). Then
 * main acts. The approval boundary is the network, not the element: whatever the page sends as a result that can
 * change something on an external site (a method other than GET, HEAD or OPTIONS: a form, a frame, a script's fetch)
 * goes at once in Auto mode (main lists it as `sent`); in Ask mode main holds it and returns it as `held`, however
 * the element looked (a contenteditable control, a label, Enter in a frame or a closed shadow root, a carriage return),
 * and settleHeld asks the user about each and answers main. Passwords, beacons and the rest are refused in both.
 */
async function interact(bridge: BrowserBridge, { action, args }: Interaction, context: ToolContext, state: RunState, root: string, count: (reply: BrowserReply) => void): Promise<Interacted> {
  const value = args.value !== undefined && (action === "fill" || action === "select") ? { value: args.value } : {};
  const request: BrowserRequest = { session: state.key, action, ...elementOf(args), ...value, ...(args.key ? { key: args.key } : {}) };
  const keyName = args.key === undefined ? undefined : keyLabel(args.key);
  let checked: Partial<BrowserRequest> = {}, inspectedElement: ElementFacts | undefined, secret = false;
  if (action !== "click" && action !== "focus") {
    // Main refuses here what it would refuse when typing (disabled, a file input, a line break in a one-line field...).
    const inspected = await act(bridge, { ...request, phase: "inspect" }, context.signal);
    adopt(state, inspected); count(inspected);
    if (inspected.error || !inspected.element || !inspected.fingerprint) return { failure: { kind: "failure", reply: inspected, error: inspected.error ?? "the page did not describe the element; take a snapshot" }, requests: [], refused: [] };
    const element = inspected.element, scope = urlScope(inspected.url, root);
    const classification = classifyAction({ action, element, key: args.key, pageUrl: inspected.url }), decision = decide(scope, classification.class);
    if (decision.verdict === "refuse") {
      const target = targetOf(element, args);
      const why = classification.class === "blocked" ? classification.reason : `${decision.reason} (${classification.reason})`;
      const error = `Refused ${actionPhrase(action, target, keyName)}: ${why}. ${action === "fill" ? "Nothing was typed." : action === "select" ? "Nothing was chosen." : "No key was pressed."}`;
      return { failure: { kind: "failure", reply: inspected, error }, outcome: "refused", requests: [], refused: [] };
    }
    // A secret typed on the user's own page (a dummy login) may never reach an external site: main remembers it.
    secret = classification.class === "credential";
    checked = { ...(scope === "external" ? { expect: inspected.fingerprint } : {}), ...(secret && action === "fill" ? { secret: true } : {}) };
    inspectedElement = element;
  }
  const mode = approvalMode(), requests: RequestOutcome[] = [], refused: RefusedRequest[] = [];
  const intent = { url: state.url, action, target: inspectedElement ? { role: inspectedElement.role, name: inspectedElement.name } : args.ref ?? args.selector, value: args.value, key: args.key };
  assertExternalOperationReplayAllowed(root, "browser", intent);
  let element = inspectedElement, sentMore = 0;
  try {
    let reply = await act(bridge, { ...request, ...checked, ...(allowsRequests(mode, state) ? { allowRequests: true } : {}) }, context.signal);
    adopt(state, reply); count(reply);
    if (reply.error && MAIN_CHANGED.test(reply.error)) reply.error = `${reply.error.replace(MAIN_CHANGED, " while it was being checked; $1")}. Take a snapshot and try again.`;
    element = reply.element ?? inspectedElement; requests.push(...sentAtOnce(reply)); refused.push(...(reply.refused ?? [])); sentMore = reply.sentMore ?? 0;
    const firstError = reply.error;
    // A decline is remembered for this request from this element: the same button sending it again is not asked about,
    // another control that posts to the same endpoint is.
    const source = `${action}:${reply.fingerprint ?? (element ? `${element.role}:${element.name}` : "page")}`;
    if (reply.held?.length) {
      reply = await settleHeld(bridge, reply, { action, args, element, keyName, secret, source, pageUrl: reply.url || state.url, mode }, context, state, root, count, requests, refused, more => { sentMore += more; });
    }
    return { reply, element, requests, refused, ...(firstError ? { firstError } : {}), ...(sentMore ? { sentMore } : {}) };
  } catch (error) {
    const acted = actedOf(error);
    element ??= acted?.element;
    const target = targetOf(element, args);
    throw sentBeforeInterrupt(error, context, root, intent, [...requests, ...sentAtOnce(acted ?? {})], sentMore + (acted?.sentMore ?? 0), actionPhrase(action, target, keyName));
  }
}

/**
 * "Send now" (lib/agent/steering.ts) ended the action after main had let something go (an Auto-mode click's order on its
 * way, an approved request): the interrupted result says first what went, from the replies so far and main's answer to
 * the abort, or a model told only to check its effects could order a second time. Anything else passes unchanged.
 */
function sentBeforeInterrupt(error: unknown, context: ToolContext, root: string, intent: Record<string, unknown>, requests: RequestOutcome[], sentMore: number, phrase: string): unknown {
  const signal = context.signal;
  if (!signal?.aborted) return error;
  const sent = requestReport({ requests, refused: [], sentMore }, phrase).fields.sent as string[] | undefined;
  if (!sent) return error;
  recordExternalOperation(context.runId, root, "browser", intent, `Browser request sent before Stop/interruption: ${sent.map(withoutQueries).join("; ")}. Local browser dispatch ended; inspect the destination before repeating this action.`);
  return Object.assign(new Error(alreadySent(sent, phrase, error instanceof Error ? error.message : "Interrupted.")), { name: "AbortError", ...(interruptedStep(signal.reason) ? { interrupted: true } : {}) });
}

/**
 * Held requests (Ask mode): the user decides each; the run pauses and the approval card shows the request (method,
 * origin and path, how the page sent it, how many in the batch go to that address) and the action that led to it. In
 * Auto mode (main held them because the run has a decline) decideRequest lets each go unasked, except a declined one.
 * Requests to one address in a batch are asked once, and the card counts them. Main holds the session and the requests meanwhile,
 * however long the user takes, and what the page sends meanwhile is held with them. Then main is told (decide):
 * approved ones go, declined ones are cancelled and remembered for the run, and the action goes on, so a request that
 * follows is held and asked about in turn. Without a run nobody can answer, so they are cancelled. The last round, an
 * abort (Stop, Send now) or any failure ends with a final decision: nothing is left held.
 */
async function settleHeld(bridge: BrowserBridge, first: BrowserReply, action: { action: Interaction["action"]; args: Args; element?: ElementFacts; keyName?: string; secret: boolean; source: string; pageUrl: string; mode: string },
  context: ToolContext, state: RunState, root: string, count: (reply: BrowserReply) => void, outcomes: RequestOutcome[], refused: RefusedRequest[], addMore: (more: number) => void): Promise<BrowserReply> {
  const mode = action.mode, pageScope = urlScope(action.pageUrl, root);
  const bot = context.bot ? botIdentity(context.bot, false) : { id: "agent", name: "The agent", avatar: "✦", color: "#a78bfa" };
  const typed = action.action === "fill" || action.action === "select"
    ? { text: action.secret ? hidden(action.args.value ?? "") : cut(action.args.value ?? "", 200) } : {};
  let reply = first, settled = false;
  // The final decision: nothing more is asked, and main cancels every held request that was not approved before it.
  const cancelRest = (): BrowserRequest => ({ session: state.key, action: "decide", decisions: [], final: true });
  const release = bridge.hold(state.key);
  try {
    for (let round = 0; reply.held?.length; round++) {
      const last = round >= MAX_DECISION_ROUNDS, groups = new Map<string, HeldRequest[]>(), decisions: { id: number; allow: boolean }[] = [], current: RequestOutcome[] = [];
      for (const held of reply.held) groups.set(requestLabel(held), [...(groups.get(requestLabel(held)) ?? []), held]);
      for (const [label, items] of groups) {
        const held = items[0], outcome: RequestOutcome = { label, ids: items.map(item => item.id), result: "cancelled" };
        const declineKey = `${label}|${action.source}`;
        if (last) outcome.reason = "the page kept sending one request after another";
        else {
          const verdict = decideRequest({ mode, canAsk: Boolean(context.runId), declined: state.declined.has(declineKey) });
          if (verdict.verdict === "refuse") Object.assign(outcome, { result: verdict.declined ? "not asked" : "refused", reason: verdict.reason });
          else if (verdict.verdict === "allow") outcome.result = "sent";
          else {
            const differ = items.length > 1 && new Set(items.map(item => item.digest ?? item.id)).size > 1;
            const preview: BrowserApprovalPreview = { site: held.origin, page: displayUrl(action.pageUrl, root), action: action.action,
              element: { role: action.element?.role ?? "element", name: cut(action.element?.name ?? "", 80) }, ...typed, ...(action.keyName ? { key: action.keyName } : {}),
              request: { method: held.method, target: held.url, via: held.via, ...(items.length > 1 ? { count: items.length, differ } : {}) },
              reason: requestReason({ request: held, element: action.element, pageScope, count: items.length }), bot };
            doing(state, "waiting", `Waiting for your approval: ${label}`);
            const approved = await approveBrowserAction(preview, context, context.workspace ?? root);
            const unsent = nobodyAnswers() ? "nobody is there to approve it" : "declined";
            doing(state, "acting", approved ? `Sending ${label}` : `Not sending ${label}: ${unsent}`);
            if (!approved) state.declined.add(declineKey);
            Object.assign(outcome, { result: approved ? "sent" : "declined", asked: true });
          }
        }
        for (const id of outcome.ids) decisions.push({ id, allow: outcome.result === "sent" });
        current.push(outcome);
      }
      // The last round answers for good: what the page sends after it is cancelled too, not held for a round nobody asks.
      try { reply = await act(bridge, { session: state.key, action: "decide", decisions, ...(last ? { final: true } : allowsRequests(mode, state) ? { allowRequests: true } : {}) }, context.signal); }
      catch (error) {
        // "Send now" while main carried out the decision: what main says it sent did go, and the interrupted result says so.
        const went = new Set((actedOf(error)?.decided ?? []).filter(item => item.outcome === "sent").map(item => item.id));
        for (const outcome of current) if (outcome.result === "sent" && outcome.ids.some(id => went.has(id))) outcomes.push({ ...outcome, ids: outcome.ids.filter(id => went.has(id)) });
        throw error;
      }
      // Counted only once main has the decision: an interrupt before it sent nothing of this round.
      outcomes.push(...current);
      adopt(state, reply); count(reply);
      refused.push(...(reply.refused ?? [])); outcomes.push(...sentAtOnce(reply)); addMore(reply.sentMore ?? 0);
      // Approved, but no longer there: the page gave it up, or the session closed while the user decided. Nothing went.
      for (const outcome of current.filter(item => item.result === "sent")) {
        const gone = reply.decided?.find(item => outcome.ids.includes(item.id) && item.outcome === "gone");
        if (gone || !reply.decided) Object.assign(outcome, { result: "gone", reason: (gone?.reason ?? reply.error ?? "the browser session no longer had it").replace(/^[A-Z]/, letter => letter.toLowerCase()).replace(/\.$/, "") });
      }
      if (last) break;
    }
    // A page that still holds something after the last round gets nothing sent; main is told to cancel it now.
    if (reply.held?.length) { reply = await act(bridge, cancelRest(), context.signal); adopt(state, reply); count(reply); }
    settled = !reply.held?.length;
  } finally {
    // Stopped, interrupted or failed while asking: nothing held may go out unanswered.
    if (!settled) void act(bridge, cancelRest()).catch(() => { /* The session is gone or closing. */ });
    release();
  }
  return reply;
}

const NOT_SENT: Record<Exclude<RequestOutcome["result"], "sent">, (outcome: RequestOutcome) => string> = {
  // Where nobody will answer (lib/tools/toolApprovalPolicy.ts) no user declined anything: the request was not approved.
  declined: () => nobodyAnswers() ? "nobody is there to approve it" : "declined by the user",
  "not asked": () => `${nobodyAnswers() ? "not approved" : "declined"} earlier in this run; cancelled without asking`,
  refused: outcome => `refused: ${outcome.reason}`,
  gone: outcome => `not sent: ${outcome.reason}`,
  cancelled: outcome => `cancelled: ${outcome.reason}`,
};

/**
 * What the reply says about the requests an action caused: `sent` (approved and sent), `notSent` with the reason each
 * did not go, `declined` when the user declined one. When nothing went and something was declined or refused, the
 * action's effect did not happen: `error` tells the model why and what to do, and `head` is the stage line.
 */
function requestReport({ requests, refused, sentMore = 0 }: { requests: RequestOutcome[]; refused: RefusedRequest[]; sentMore?: number }, phrase: string): { parts: string[]; fields: Record<string, unknown>; error?: string; head?: string; outcome?: "declined" | "refused" } {
  // Sent requests per address, counted across the rounds: "POST https://shop.example/api (2 requests)".
  const sentCounts = new Map<string, number>();
  for (const item of requests.filter(entry => entry.result === "sent")) sentCounts.set(item.label, (sentCounts.get(item.label) ?? 0) + item.ids.length);
  const sent = [...sentCounts].map(([label, total]) => (total > 1 ? `${label} (${total} requests)` : label));
  const notSent = [...new Set([...refused.map(item => `${item.method} ${item.url} (refused: ${item.reason})`), ...requests.filter(item => item.result !== "sent").map(item => `${item.label}${item.ids.length > 1 ? ` (${item.ids.length} requests)` : ""} (${NOT_SENT[item.result as Exclude<RequestOutcome["result"], "sent">](item)})`)])];
  if (!sent.length && !notSent.length) return { parts: [], fields: {} };
  const declined = requests.find(item => item.result === "declined"), again = requests.find(item => item.result === "not asked");
  // Auto mode sends unasked; "after the user's approval" only when the user approved every one of them.
  const approved = requests.filter(item => item.result === "sent").every(item => item.asked);
  const fields = { ...(sent.length ? { sent: [...sent.slice(0, 5), ...(sentMore ? [`(+${sentMore} more requests)`] : [])] } : {}), ...(notSent.length ? { notSent: notSent.slice(0, 5).map(line => cut(line, 300)) } : {}), ...(declined || again ? { declined: true } : {}) };
  const parts = [...(sent.length ? [`sent ${sent.length === 1 && !sentMore ? sent[0] : plural([...sentCounts.values()].reduce((sum, total) => sum + total, sentMore), "request")}${approved ? " after the user's approval" : ""}`] : []), ...(notSent.length ? [`${plural(notSent.length, "request")} not sent`] : [])];
  const outcome = declined || again ? "declined" as const : refused.length || requests.some(item => item.result === "refused") ? "refused" as const : undefined;
  if (sent.length) return { parts, fields, ...(outcome ? { outcome } : {}) };
  const password = refused.find(item => item.kind !== "redirect"), redirect = refused.find(item => item.kind === "redirect");
  const noRun = requests.find(item => item.result === "refused"), gone = requests.find(item => item.result === "gone"), capped = requests.find(item => item.result === "cancelled");
  if (password) return { parts: [], fields, outcome: "refused", head: `Refused: ${password.method} ${password.url} carried a password to an external site`,
    error: `Refused ${password.method} ${password.url} after ${phrase}: it carries a password to an external site, so it was cancelled. Login and payment on external sites are out of scope; this browser has no accounts.` };
  if (declined) {
    const many = declined.ids.length > 1, label = many ? `${declined.label} (${declined.ids.length} requests)` : declined.label, it = many ? "them" : "it";
    if (nobodyAnswers()) {
      return { parts: [], fields, outcome: "declined", head: `Not approved, nobody is there: ${label} after ${phrase}`,
        error: `Nobody is there to approve ${label} after ${phrase} in this run; the page did not send ${it}. `
          + `Do not retry ${it}; continue without ${it} and say so in your answer.` };
    }
    return { parts: [], fields, outcome: "declined", head: `Declined by the user: ${label} after ${phrase}`,
      error: `The user declined ${label} after ${phrase}; the page did not send ${it}. Do not retry ${it}; continue without ${it} or ask the user.` };
  }
  if (again && nobodyAnswers()) {
    return { parts: [], fields, outcome: "declined", head: `Not asked again: ${again.label} was not approved earlier in this run`,
      error: `${again.label} was not approved earlier in this run, and nobody is there to approve it; it was cancelled again. `
        + "Do not retry it; continue without it and say so in your answer." };
  }
  if (again) return { parts: [], fields, outcome: "declined", head: `Not asked again: the user declined ${again.label} earlier in this run`,
    error: `The user already declined ${again.label} in this run; it was cancelled again without asking. Do not retry it; continue without it or ask the user.` };
  if (redirect) return { parts: [], fields, outcome: "refused", head: `Not followed: a redirect of ${redirect.method} to ${redirect.url}`,
    error: `After ${phrase}, ${redirect.from ?? "the server"} redirected the page's ${redirect.method} on to ${redirect.url}; a redirect that carries such a request on to an external site is not followed, so nothing was sent there.` };
  if (noRun) return { parts: [], fields, outcome: "refused", error: `Refused ${noRun.label} after ${phrase}: ${noRun.reason}. The page did not send it.` };
  if (gone) return { parts: [], fields, error: `Nothing was sent: ${gone.label} after ${phrase} was approved, but ${gone.reason}.` };
  return { parts: [], fields, error: `Nothing was sent after ${phrase}: ${capped?.label ?? "the page's requests"} ${capped?.reason ? `was cancelled (${capped.reason})` : "was cancelled"}.` };
}

/**
 * An action that failed after main let its requests go (an answer slower than the action's time limit, a page that
 * stopped responding): the model reads first that they went, or a retry sends the same order or post again, unasked.
 */
const alreadySent = (sent: string[], phrase: string, failure: string) =>
  `Already sent after ${phrase}: ${sent.join(", ")}. Do not repeat the action. ${failure.charAt(0).toUpperCase()}${failure.slice(1)}`;

// ---- Screenshots --------------------------------------------------------------------------------------------

/**
 * Whether the speaking model takes images, asked once per run and model the way
 * the run itself asks (lib/models/modelContext.ts). Unknown counts as yes, as for
 * view_image; only an explicit "no" keeps the pixels back, because the next turn
 * would otherwise fail with ImageInputUnsupportedError.
 */
async function acceptsImages(context: ToolContext, state: RunState): Promise<boolean> {
  const key = `${context.endpoint ?? ""}\n${context.model ?? ""}`, known = state.vision.get(key);
  if (known !== undefined) return known;
  let accepts = true;
  try {
    const endpoint = resolveEndpoint(context.endpoint);
    accepts = (await modelContext(endpoint, context.model || endpoint.model || readConfig().defaultModel, contextLimit(endpoint), context.signal)).supportsImages !== false;
  } catch { context.signal?.throwIfAborted(); }
  state.vision.set(key, accepts);
  return accepts;
}

const canvasFigureText = (figure: CanvasFigure) => `${figure.ref} ${figure.width}x${figure.height} ${!figure.visible ? "outside the viewport" : `${figure.blank ? "blank" : "drawn"} (stdev ${figure.stdev ?? 0})`}`;

async function screenshot(bridge: BrowserBridge, context: ToolContext, state: RunState, root: string, count: (reply: BrowserReply) => void): Promise<Built> {
  const reply = await act(bridge, { session: state.key, action: "screenshot" }, context.signal);
  adopt(state, reply); count(reply);
  if (reply.error || !reply.png) return errorReply(reply, state, root, reply.error ?? "the browser returned no picture");
  assertOperationMayCommit(context.signal);
  const file = saveBrowserScreenshot(Buffer.isBuffer(reply.png) ? reply.png : Buffer.from(reply.png), root);
  if (context.runId && context.emit) publishCodeProgress({ id: `${context.runId}:${file.path}`, runId: context.runId, root, path: file.path, content: "", phase: "saved", operation: "write", sha256: file.sha256 }, context.emit);
  const pixels = await acceptsImages(context, state);
  const found = reported(reply, state, false), canvases = (reply.canvases ?? []).slice(0, 6).map(canvasFigureText);
  const { summary, detail } = summarize([`Saved ${file.path} (${reply.width}x${reply.height})`, reply.blank ? "the whole viewport is one flat colour" : "",
    ...canvases.slice(0, 2).map(text => `canvas ${text.replace(/ \(stdev [\d.]+\)/, "")}`), pixels ? "pixels attached" : "pixels not attached (no image input)",
    ...(found.errors.length ? [plural(found.errors.length, "new console error")] : [])], reply.ms);
  // sha256 and verified (read back after writing) put the file among the run receipt's changes (lib/storage/receipts.ts).
  const result = fit(caps => ({ summary, path: file.path, sha256: file.sha256, verified: file.verified, width: reply.width, height: reply.height, blank: Boolean(reply.blank), canvases, ms: reply.ms,
    ...(pixels ? { evidence: "Image pixels attached separately to this tool result." } : { pixels: "not attached: this model has no image input; use snapshot and the canvas figures" }),
    ...(anything(found) ? bufferFields(found, caps) : {}) }));
  remember(state, reply, root);
  // A repeated identical picture is the same file and the same result: the progress guard sees no new evidence.
  const evidence = pixels ? await readImageEvidence(file.path, root, context.signal) : undefined;
  if (evidence && evidence.metadata.sha256 !== file.sha256) throw new Error("The screenshot changed before its pixels could be attached. Capture it again.");
  const images = evidence ? [evidence.attachment] : undefined;
  return { result, detail, ...(images ? { images } : {}) };
}

// ---- The tool -----------------------------------------------------------------------------------------------

type Outcome = "ok" | "error" | "refused" | "declined" | "stopped" | "failed";

/**
 * Runs a browser call for executeTool: its actions in order, reported as one. A step that fails, or one after which
 * the model has to look first, ends the sequence. Throws for bad arguments and targets; failures on the page come back
 * in the result's error field.
 */
export async function runBrowser(args: Record<string, unknown>, context: ToolContext, workspace: string): Promise<ToolOutcome> {
  const bridge = browserBridge();
  if (!bridge) throw new Error(DESKTOP_ONLY);
  const steps = browserSteps(args), root = resolve(workspace), state = stateFor(sessionKey(context), context, root), done: Finding[] = [];
  for (const [index, step] of steps.entries()) {
    const finding = await runStep(bridge, step, steps.length > 1 ? { step: index + 1, of: steps.length } : {}, context, state, root);
    done.push(finding);
    if (endsSequence(finding)) break;
  }
  const built = render(sequence(done, steps), state, root);
  doing(state, "idle", built.detail);
  return { result: built.result, detail: built.detail, ...(built.images ? { images: built.images } : {}) };
}

/** One action, with its line in the live view and in the log. `place` is the step's number in a sequence. */
async function runStep(bridge: BrowserBridge, args: Args, place: { step?: number; of?: number }, context: ToolContext, state: RunState, root: string,
): Promise<Finding> {
  const logged = { ms: 0, navigated: false, errors: 0, failed: 0, blocked: 0, outcome: "ok" as Outcome };
  doing(state, args.action === "open" || args.action === "reload" || args.action === "back" ? "loading" : "acting", startingLine(args, state));
  // Counted before formatting, which advances what counts as new.
  const count = (reply: BrowserReply) => {
    const found = reported(reply, state, false);
    Object.assign(logged, { ms: reply.ms, navigated: reply.navigated, errors: found.errorTotal, failed: found.failed.length, blocked: found.blocked.length + found.popups.length });
  };
  try {
    const finding = await perform(bridge, args, context, state, root, count, outcome => { logged.outcome = outcome; });
    if (logged.outcome === "ok" && failed(finding)) logged.outcome = "error";
    // Where the session is now: the next step's checks read it. What the model was shown changes when the call is rendered.
    if (finding.kind !== "complete" && finding.reply.url) { state.url = finding.reply.url; state.scope = urlScope(finding.reply.url, root); }
    return finding;
  } catch (error) {
    logged.outcome = context.signal?.aborted ? "stopped" : "failed";
    if (error instanceof Error && !context.signal?.aborted) {
      // A step of a sequence that threw: the model reads which one, and that the steps before it had run.
      const message = withoutQueries(error.message), before = place.step && place.step > 1 ? " The steps before it ran." : "";
      error.message = place.step ? `Step ${place.step} of ${place.of} (${args.action}): ${message}${before}` : message;
    }
    doing(state, "idle", context.signal?.aborted ? (interruptedStep(context.signal.reason) ? "Interrupted by your message" : "Stopped") : error instanceof Error ? error.message : "The browser action failed");
    throw error;
  } finally {
    // Structured fields only: no URL, no typed text, no page content.
    const { ms, navigated, errors, failed: failedRequests, blocked, outcome } = logged;
    log("info", "browser.action", { runId: context.runId ?? null, action: args.action, ...place, scope: state.scope, ms, navigated, errors, failed: failedRequests, blocked, outcome });
  }
}

async function perform(bridge: BrowserBridge, args: Args, context: ToolContext, state: RunState, root: string, count: (reply: BrowserReply) => void, mark: (outcome: Outcome) => void): Promise<Finding> {
  try { return await performAction(bridge, args, context, state, root, count, mark); }
  catch (error) {
    // Main stopped answering: act() closed the session; the model gets a plain error and may open the page again.
    if (!(error instanceof BridgeTimeout)) throw error;
    mark("error");
    return { kind: "complete", built: { result: { summary: error.message, error: error.message }, detail: cut(error.message, 120) } };
  }
}

/** What an action reports when main returns neither a page nor a reason of its own. */
const NO_SNAPSHOT = "the page returned no snapshot";
/** A scroll by an amount that moved nothing (BrowserReply.scrolled): the page is at its end, or nothing under its centre scrolls. */
const NOT_SCROLLED = "Did not scroll: already at the end in that direction, or nothing there scrolls";

async function performAction(bridge: BrowserBridge, args: Args, context: ToolContext, state: RunState, root: string, count: (reply: BrowserReply) => void, mark: (outcome: Outcome) => void): Promise<Finding> {
  const key = state.key;
  const call = async (request: BrowserRequest) => { const reply = await act(bridge, request, context.signal); adopt(state, reply); count(reply); return reply; };
  const failure = (reply: BrowserReply, fallback: string): Finding => ({ kind: "failure", reply, error: reply.error ?? fallback });
  // Another document, or main saw a navigation: main's wait does not report one, and a page may also move by itself.
  const moved = (reply: BrowserReply) => reply.navigated || Boolean(state.url && reply.url && withoutHash(reply.url) !== withoutHash(state.url));
  switch (args.action) {
    // reload is the page opened again at its own address in the same session: its storage stays, as after a check's
    // reload step, and the address passes the same policy as any other open.
    case "open": case "reload": {
      const again = args.action === "reload";
      if (again && !state.url) throw new Error("browser reload needs an open page; open one first.");
      ensureWorkspace(root);
      const blockedOrigins = blockedOriginsFor(readConfig().endpoints, httpSession()?.origin, knownModelServers());
      const target = normalizeTarget(again ? state.url : args.url!, { root, blockedOrigins });
      doing(state, "loading", `${again ? "Reloading" : "Opening"} ${target.display}`);
      // Every page the run opens shows its live view in the side panel's Browser tab while it loads, unless the user
      // closed the panel for this run (lib/client/chatView.ts); the same view again changes nothing there.
      if (context.runId) context.emit?.({ type: "browser_view", conversationId: context.conversationId, runId: context.runId });
      const reply = await call({ session: key, action: "open", url: target.url, root, blockedOrigins });
      if (reply.error || !reply.page) return failure(reply, `${target.display} did not load`);
      return { kind: "page", reply, head: `${again ? "Reloaded" : "Loaded"} ${displayUrl(reply.url, root)}` };
    }
    case "snapshot": {
      const filter = args.text || undefined;
      const reply = await call({ session: key, action: "snapshot", ...(filter ? { filter } : {}) });
      if (reply.error || !reply.page) return failure(reply, NO_SNAPSHOT);
      return { kind: "page", reply, head: displayUrl(reply.url, root), options: { current: true, filter } };
    }
    case "viewport": {
      const reply = await call({ session: key, action: "viewport", width: args.width, height: args.height });
      if (reply.error || !reply.page) return failure(reply, `${NO_SNAPSHOT} after resizing`);
      forgetPage(state);
      return { kind: "page", reply, head: `Viewport ${reply.page.viewport.width} × ${reply.page.viewport.height} CSS pixels`, options: {
        current: true,
        extra: { viewport: reply.page.viewport, responsiveCheck: "Viewport resized in the same private session; use the fresh refs. Check layout and controls at this width. This does not emulate a mobile device or touch input." },
      } };
    }
    case "click": case "fill": case "select": case "focus": case "press": {
      const interaction = await interact(bridge, { action: args.action, args }, context, state, root, count);
      if (interaction.outcome) mark(interaction.outcome);
      if (interaction.failure) return interaction.failure;
      const reply = interaction.reply!, element = reply.element ?? interaction.element;
      const target = targetOf(element, args);
      const keyName = args.key === undefined ? undefined : keyLabel(args.key);
      // What became of the requests the action caused, and whether its effect happened at all.
      const phrase = actionPhrase(args.action, target, keyName), report = requestReport(interaction, phrase);
      if (report.outcome) mark(report.outcome);
      const error = interaction.firstError ?? report.error, extra = { ...report.fields, ...(error ? { error } : {}) };
      if (reply.error || !reply.page) {
        // The decision that continued the action is main's own step: the model knows the action it took.
        const reason = error ?? reply.error?.replace(/^decide\b/, args.action) ?? NO_SNAPSHOT;
        const sent = report.fields.sent as string[] | undefined, options = { extra: report.fields, ...(report.head ? { head: report.head } : {}) };
        return { kind: "failure", reply, error: sent ? alreadySent(sent, phrase, reason) : reason, options };
      }
      const head = report.head ?? actedHead(args, target, keyName);
      // A request that went out or was held back is something to look at before the next step.
      const ends = Boolean(error) || Object.keys(report.fields).length > 0;
      const options = { parts: report.parts, extra };
      if (moved(reply)) return { kind: "page", reply, head: `${head} · opened ${displayUrl(reply.url, root)}`, ends, options: { navigated: true, ...options } };
      return { kind: "change", reply, head, ends, options };
    }
    case "scroll": {
      const named = args.ref ?? args.selector;
      const reply = await call({ session: key, action: "scroll", ...(named ? elementOf(args) : args.amount !== undefined ? { amount: args.amount } : {}) });
      if (reply.error || !reply.page) return failure(reply, NO_SNAPSHOT);
      if (moved(reply)) return { kind: "page", reply, head: `Scrolled · opened ${displayUrl(reply.url, root)}`, options: { navigated: true } };
      const options = { scrolled: true, extra: { scroll: { ...reply.page.scroll } } };
      return { kind: "change", reply, head: reply.scrolled === false ? NOT_SCROLLED : named ? `Scrolled to ${named}` : "Scrolled", options };
    }
    // wait_for is the bridge's wait with a selector: until an element that matches is visible, as a check's step waits.
    case "wait": case "wait_for": {
      const selector = args.action === "wait_for" ? args.selector : undefined, text = selector ? undefined : args.text || undefined, awaited = selector ?? text;
      const awaiting = { ...(text ? { text } : {}), ...(selector ? { selector } : {}) };
      const reply = await call({ session: key, action: "wait", ...awaiting, ...(args.ms !== undefined ? { ms: args.ms } : {}) });
      if (!reply.page) return failure(reply, NO_SNAPSHOT);
      const came = `'${cut(awaited ?? "", 60)}' ${selector ? "is visible" : "appeared"}`;
      const head = awaited ? (reply.found ? came : reply.error ?? `'${cut(awaited, 60)}' did not appear`) : `Waited ${seconds(args.ms ?? 0)}`;
      // What never came is an error with the page as it is now: a red stage, and the model sees what is there instead.
      const extra = { ...(awaited ? { found: Boolean(reply.found) } : {}), ...(reply.error ? { error: reply.error } : {}) }, ends = Boolean(reply.error);
      if (moved(reply)) return { kind: "page", reply, head: `${head} · opened ${displayUrl(reply.url, root)}`, ends, options: { navigated: true } };
      return { kind: "change", reply, head, ends, options: { extra } };
    }
    case "screenshot": return { kind: "complete", built: await screenshot(bridge, context, state, root, count) };
    case "back": {
      const reply = await call({ session: key, action: "back" });
      if (reply.error || !reply.page) return failure(reply, NO_SNAPSHOT);
      if (moved(reply)) return { kind: "page", reply, head: `Back to ${displayUrl(reply.url, root)}`, options: { navigated: true } };
      return { kind: "change", reply, head: "Went back within the page" };
    }
    case "close": {
      const reply = await call({ session: key, action: "close" });
      // Approvals and declines stay for the rest of the run; the page does not.
      forgetSession(state);
      const summary = reply.notes[0]?.startsWith("No browser session") ? "No browser session was open" : "Closed the browser session";
      return { kind: "complete", built: { result: { summary }, detail: summary } };
    }
    default: throw new Error(`Unknown browser action ${String(args.action).slice(0, 20)}.`);
  }
}
