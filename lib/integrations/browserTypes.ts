/**
 * The built-in browser's bridge contract: the Electron main process
 * (electron/browser-sessions.js) owns Chromium and returns raw, bounded data;
 * the server owns validation, policy (lib/integrations/browserPolicy.ts), approvals,
 * formatting and caps. Same process, no IPC: main parks the bridge on
 * globalThis.__sparkChatBrowser before the server starts, and it is absent
 * under `npm run dev`, `app:dev` and in node tests.
 */
/**
 * Two lists, one per boundary. BROWSER_TOOL_ACTIONS is what a model can ask of the `browser` tool: the tool's schema,
 * its arguments and every reader of a recorded call use it. It holds every step of a browser check
 * (electron/browser-acceptance-contract.js BROWSER_STEP_ACTIONS) under the same name and with the same fields: the steps an
 * agent tried in the tool are the steps it writes into a check, and a check's steps run in the tool as written
 * (tests/browser-steps-vocabulary.test.mjs). The tool adds what a check has no use for: it opens pages, observes them,
 * scrolls and goes back, names an element by a ref as well, presses more keys and fills more kinds of field.
 * BROWSER_ACTIONS is what the bridge carries out for the server: requests to main and the policy use it. It has the
 * same words without two that the tool makes of others: reload opens the page's own address again, and wait_for is
 * wait with a selector.
 */
export const BROWSER_TOOL_ACTIONS = ["open", "snapshot", "viewport", "click", "fill", "select", "focus", "press", "reload", "scroll", "wait", "wait_for",
  "screenshot", "back", "close"] as const;
export type BrowserToolAction = typeof BROWSER_TOOL_ACTIONS[number];
export const BROWSER_ACTIONS = ["open", "snapshot", "viewport", "click", "fill", "select", "focus", "press", "scroll", "wait",
  "screenshot", "back", "close"] as const;
export type BrowserAction = typeof BROWSER_ACTIONS[number];

/**
 * A browser call is a list of actions, and a call with one action is the list of one. The runner (lib/integrations/browserTool.ts)
 * carries them out in order and reports them as one; everything that reads a recorded call asks here what it did, so
 * a sequence counts as its actions wherever a single action does.
 */
export const MAX_BROWSER_STEPS = 12;
export function browserCallSteps(args: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(args.steps)) return [args];
  return args.steps.filter((step): step is Record<string, unknown> => Boolean(step) && typeof step === "object" && !Array.isArray(step));
}
/** How a call recorded by an earlier version named an action that has another name now: `fill` was `type` until 2.6.0. */
const RECORDED_AS: Record<string, BrowserToolAction> = { type: "fill" };
/** The actions a call names, in order and in today's words; a step without a known action names none. */
export const browserCallActions = (args: Record<string, unknown>): BrowserToolAction[] =>
  browserCallSteps(args).map(step => RECORDED_AS[String(step.action)] ?? step.action)
    .filter((action): action is BrowserToolAction => (BROWSER_TOOL_ACTIONS as readonly unknown[]).includes(action));
/** One word for what a call did: its action, or "steps" for a sequence. */
export const browserCallLabel = (args: Record<string, unknown>): string | undefined => (Array.isArray(args.steps) ? "steps" : browserCallActions(args)[0]);

/** Which approval rules a page falls under: a file inside the workspace, a loopback server, or anything else. */
export type BrowserScope = "workspace" | "loopback" | "external";

export type BrowserRequest = {
  /** Session key: the run id, or conv:<conversationId> without a run. One page per session. */
  session: string;
  /** The model's actions, and decide: the server's answer for requests main holds (never offered to the model). */
  action: BrowserAction | "decide";
  /** open: a file:// URL the server resolved inside the workspace, or an http(s) URL it checked. */
  url?: string;
  /** open: the run's workspace root; main confines file requests to it for the session. */
  root?: string;
  /** open: the app origin and loopback model servers, refused for the session (main adds the app origin itself). */
  blockedOrigins?: string[];
  /** click, fill, select, focus, scroll: a ref such as e3 from the latest snapshot. */
  ref?: string;
  /**
   * click, fill, select, focus, scroll: instead of ref, plain CSS that names exactly one element (the rule a check's step
   * follows). wait: what to wait for, any visible element that matches.
   */
  selector?: string;
  /** fill: the new value (replaces the field's); select: the option's value or label. */
  value?: string;
  /** wait: the text to wait for. */
  text?: string;
  /** press, or after fill and select: Enter, Tab, Escape, ArrowDown, Control+A. */
  key?: string;
  /** scroll: pixels, negative scrolls up; default one screen down. */
  amount?: number;
  /** wait: milliseconds. */
  ms?: number;
  /** viewport: CSS pixel dimensions of this private session; no device/touch emulation. */
  width?: number;
  height?: number;
  /** open, snapshot: keep only elements and text lines containing this, before the caps apply. */
  filter?: string;
  /**
   * click, fill, select, focus, press: resolve and describe the target without acting (the typing checks); main's refusals
   * come back as error, as when acting.
   */
  phase?: "inspect";
  /** click, fill, select, focus, press: act only when the target's fingerprint still matches the inspected one. */
  expect?: string;
  /** fill: the field is a secret one (password, card, PIN...): main never lets the typed value reach an external site. */
  secret?: boolean;
  /**
   * decide: for each held request, whether it may go. A held request it leaves out is cancelled if a reply showed it;
   * one the page sent after that reply stays held and comes back in this decision's reply, to be asked about next.
   */
  decisions?: { id: number; allow: boolean }[];
  /** decide: nothing more will be asked; every held request not approved here is cancelled, and so is what the page sends meanwhile. */
  final?: boolean;
  /**
   * click, fill, select, focus, press, decide: the server allows every request with an external effect this action causes (Auto
   * mode, lib/integrations/browserPolicy.ts decideRequest): main sends each at once, as if approved, and lists it in `sent`. A
   * password, a beacon, a request no action caused and a redirect on to another site are refused or cancelled as ever.
   */
  allowRequests?: boolean;
  /** A shorter limit than the action's own (open 20 s, wait ms + 1 s, others 10 s), 1,000–30,000 ms, e.g. a run's remaining time. */
  timeoutMs?: number;
};

/**
 * The element an action targets (the focused element for press): what the approval card names and what typing is
 * checked against. The approval itself is decided by the requests the action causes (HeldRequest), not by these facts.
 */
export type ElementFacts = {
  ref: string;
  tag: string;
  role: string;
  /** Accessible name: aria-label, labelledby, label, alt, title, placeholder or text; at most 80 characters. */
  name: string;
  /** input or button type attribute, lower case. */
  type?: string;
  /** A button's value, or a field's value with passwords masked. */
  value?: string;
  title?: string;
  /** A link's resolved target. */
  href?: string;
  /** The link has a download attribute. */
  download?: boolean;
  autocomplete?: string;
  /** The field's name or id attribute. */
  fieldName?: string;
  /** Text of the field's label. */
  label?: string;
  placeholder?: string;
  /** Accepts typed text: a text-like input, a textarea or contenteditable (on it, around it or designMode). */
  editable?: boolean;
  /** Editable because contenteditable is set on the element itself, not inherited from a region or designMode. */
  editingHost?: boolean;
  /** Editable and inside a link, button, summary, label or another control, which a click on it activates too. */
  inControl?: boolean;
  checked?: boolean;
  disabled?: boolean;
  /**
   * It sends its form: a submit button, an image input or anything inside a submit button when activated; a field
   * (any input that is not a button, or a select) when Enter is pressed in it, as Chromium submits implicitly.
   */
  submits?: boolean;
  /**
   * The element's form, or that of the button it sits in: method in lower case, action as an absolute URL, and whether
   * it has a password field. Method and action are what the element sends: a submit button's own formmethod and
   * formaction count, and for a field that Enter submits, those of the button Chromium clicks for it (the form's default).
   */
  form?: { method: string; action: string; hasPassword: boolean };
  /** press: the focused element sits inside a frame or a closed shadow root that main looked into with DevTools; it has no ref. */
  inside?: "frame" | "shadow";
  /** press: the focus is inside a frame or a closed shadow root main could not look into, so what a key types there is unknown. */
  opaque?: "frame" | "shadow";
};

export type SnapshotElement = {
  ref: string;
  role: string;
  name: string;
  tag: string;
  type?: string;
  /** Field value, passwords masked; the selected option of a select. */
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  href?: string;
  /** canvas: the drawing buffer size. */
  canvasWidth?: number;
  canvasHeight?: number;
  inViewport: boolean;
  rect: { x: number; y: number; width: number; height: number };
};

export type PageSnapshot = {
  viewport: { width: number; height: number };
  /** Scroll offsets and the document's scrollable size. */
  scroll: { x: number; y: number; width: number; height: number };
  /** Visible interactive elements, viewport first then document order; at most 200. */
  elements: SnapshotElement[];
  /** Visible interactive elements found, before the cap. */
  total: number;
  /** Visible text (innerText); at most 20,000 characters. */
  text: string;
  textTruncated: boolean;
  /** Module scripts on the page: relative ones fail in Chrome and Edge when the file is double-clicked. */
  moduleScripts: number;
};

/** A visible canvas, sampled every 4th pixel of one or two captures of the viewport. */
export type CanvasFigure = {
  ref: string;
  width: number;
  height: number;
  /** Part of the canvas inside the viewport, so the capture covered it. */
  visible: boolean;
  /** Standard deviation of luminance; under 3 is blank (one flat colour). */
  stdev?: number;
  blank?: boolean;
  /** Mean absolute luminance change between captures 300 ms apart; over 1 is animating. */
  diff?: number;
  changed?: boolean;
};

export type ConsoleEntry = { seq: number; level: "error" | "warning" | "info" | "debug"; text: string; source?: string; line?: number };
/** A failed or refused request, popup, download, file chooser or permission; url is origin+path or workspace-relative. */
export type RequestEntry = { seq: number; url: string; reason: string };
/** A request with an external effect that main cancelled without asking: the page sent it on its own, a beacon, no decision came. */
export type CancelledEntry = { seq: number; method: string; url: string; reason: string };

/**
 * How a held request was sent: a form or navigation of the page, of a frame, a page script's fetch or XHR, a beacon,
 * a browser report, other (electron/browser-policy.js requestVia).
 */
export type RequestVia = "form" | "frame" | "script" | "beacon" | "report" | "other";
/**
 * A request the agent's click, typing or key caused that can change something on an external site (a method other
 * than GET, HEAD or OPTIONS): main holds it until the server's decide. url is origin and path, never a query; digest
 * is a short hash of its method, full URL and body, equal for identical requests and revealing neither.
 */
export type HeldRequest = { id: number; method: string; url: string; origin: string; via: RequestVia; digest?: string };
/** A request the agent's action caused that main sent at once because the server allowed the action's requests (Auto mode). */
export type SentRequest = { id: number; method: string; url: string; via: RequestVia };
/** What became of a held request on decide: sent, cancelled, or gone (the page gave it up, the session changed). */
export type DecidedRequest = { id: number; outcome: "sent" | "cancelled" | "gone"; reason?: string };
/**
 * A request main refused outright during the action: it carried a password to an external site, or (kind "redirect")
 * a server redirected a request with an external effect on to an external site, from `from`, other than the approved one.
 */
export type RefusedRequest = { method: string; url: string; reason: string; kind?: "redirect"; from?: string };

export type BrowserReply = {
  /** The session this reply came from; a new value means a fresh session (sequence numbers and refs start again). */
  instance?: string;
  /** The page's current URL, in full: the server shortens it for the model. */
  url: string;
  title: string;
  ms: number;
  /** The main frame loaded another document or changed its URL during the action. */
  navigated: boolean;
  /** HTTP status of the page's last main-frame response. */
  status?: number;
  /** Model-facing reason the action failed or did not happen. */
  error?: string;
  /** After open, snapshot and every action that ran on a live page. */
  page?: PageSnapshot;
  /** scroll by an amount: whether the wheel moved the page or what it scrolls under the centre. Absent when unknown. */
  scrolled?: boolean;
  /** open and snapshot (two captures), screenshot (one capture). */
  canvases?: CanvasFigure[];
  /** The target of click, fill, select, focus and press, also in the inspect phase. */
  element?: ElementFacts;
  fingerprint?: string;
  /** Ring buffers of the session, oldest first, with sequence numbers the server remembers. */
  console: ConsoleEntry[];
  failed: RequestEntry[];
  blocked: RequestEntry[];
  /** Requests with an external effect cancelled without asking (ring of 30), and how many there were in the session. */
  cancelled?: CancelledEntry[];
  cancelledTotal?: number;
  /**
   * click, fill, press, decide: requests this action caused, or that the page sent while the user decided, waiting for
   * the server's decide. No page comes with them.
   */
  held?: HeldRequest[];
  /** decide: what became of each held request; also when the decision's action then fails or times out. */
  decided?: DecidedRequest[];
  /** click, fill, press, decide: requests refused outright: a password to an external site, or a redirect on to one. */
  refused?: RefusedRequest[];
  /** click, fill, press, decide with allowRequests: what the action caused and main sent at once (at most 20), and how many more; also when the action then fails or times out, so it is never sent twice. */
  sent?: SentRequest[];
  sentMore?: number;
  /** Highest sequence number in the session's buffers. */
  seq: number;
  /** One-off facts: a crash, a cancelled login, a native popup that cannot render here. */
  notes: string[];
  /** A workspace page loaded a module script or fetched a file: that Chrome and Edge refuse from file://. */
  fidelity?: { moduleFromFile: boolean; fetchFromFile: boolean };
  /** screenshot: PNG of the viewport. */
  png?: Buffer;
  width?: number;
  height?: number;
  /** screenshot: the whole viewport is one flat colour. */
  blank?: boolean;
  /** wait: the text appeared. */
  found?: boolean;
};

/** What main had already done for an action "Send now" interrupted: the reply fields that say what went, and its target. */
export type BrowserActed = Pick<BrowserReply, "sent" | "sentMore" | "decided" | "refused" | "element">;

export type BrowserBridge = Readonly<{
  version: 1;
  /**
   * An abort gives up the action at once and rejects with the signal's reason. Main closes the session then (Stop),
   * unless the reason has `keepSession: true` ("Send now" ended the step, not the run): a page that still answers
   * within 500 ms keeps its session, and only a hung one goes. Such an abort of an action that had already sent,
   * refused or decided something rejects instead with an AbortError of the same message whose `acted` says what.
   */
  act(request: BrowserRequest, signal?: AbortSignal): Promise<BrowserReply>;
  /** `reason` is what a later action of the agent is told the session was closed for (main says "closed" without one). */
  close(session: string, reason?: string): Promise<void>;
  closeAll(): Promise<void>;
  /** The live view's facts about a session (lib/integrations/browserView.ts); reading them changes nothing in it. */
  view(session: string): BrowserViewFacts;
  /**
   * The newest live-view frame numbered above `after`, or null. Every call renews the viewer's lease for 3 s; only
   * while it is fresh does main keep frames (at most 4 a second, 960 px JPEG), and when it lapses the kept one goes.
   */
  frame(session: string, after: number): BrowserFrame | null;
  /**
   * Keeps a live session from its 10-minute idle close, and its held requests from being cancelled for want of a
   * decision, while the server waits for the user, until the returned function is called (once counts); both clocks
   * start again then. Closing still works and cancels what is held.
   */
  hold(session: string): () => void;
}>;

/** main's facts for the live view: a live session's page, whether it loads or acts, its console errors and failed requests since the page loaded. */
export type BrowserViewFacts =
  | { active: true; url: string; title: string; loading: boolean; busy: boolean; frameSeq: number; errorCount: number;
    errors: { text: string; source?: string; line?: number }[]; failedCount: number }
  /** No session under the key; `reason` when main remembers why it closed. */
  | { active: false; reason?: string };

/** A live-view frame: frames are numbered across all sessions, so a newer session's are always above an older one's. */
export type BrowserFrame = { seq: number; jpeg: Buffer; width: number; height: number; ms?: number };

/**
 * What GET /api/browser returns for a conversation's live view (app/BrowserView.tsx): the page as origin and path (a
 * workspace file relative to the workspace), its scope, what the agent does now or did last, its console errors, and
 * the newest frame's number. Never typed text, never a query string; frames come from /api/browser/frame.
 */
export type BrowserViewStatus = {
  active: boolean;
  runId?: string;
  page: string;
  title: string;
  scope: BrowserScope | null;
  /** loading: an open or a navigation; acting: another action; waiting: a request waits for the user's approval. */
  status: "idle" | "loading" | "acting" | "waiting" | "closed";
  activity: string;
  errorCount: number;
  /** The page's latest console errors as "source:line message", at most 5. */
  errors: string[];
  failedCount: number;
  seq: number;
};

/** A screenshot the browser tool saved (lib/tools/artifacts.ts saveBrowserScreenshot): the live view already shows that page. */
export const isBrowserScreenshot = (path: string): boolean => /^screenshots\/browser-[0-9a-f]{10}(?:[0-9a-f]{10}|-[0-9a-f]{8})?\.png$/.test(path);

/**
 * What the user confirms in Ask mode before a request the agent's action caused
 * leaves for an external site (ToolApprovalRequest.browser,
 * app/ToolApproval.tsx): the request as main holds it, and the action that led
 * to it. Auto mode does not ask. URLs are origin and
 * path, never a query string; typed text is at most 200 characters and never a
 * secret, because typing into secret fields on external sites is refused before
 * anything happens and a request that carries a password is refused outright.
 */
export type BrowserApprovalPreview = {
  /** The origin the request goes to. */
  site: string;
  /** Origin and path of the page the agent acted on; workspace files relative to the workspace. */
  page: string;
  /** The agent's action that led the page to send it. */
  action: "click" | "fill" | "select" | "focus" | "press";
  element: { role: string; name: string };
  text?: string;
  key?: string;
  /**
   * The held request: its method, origin and path, and how the page sent it. One approval covers every request held in
   * the batch to that address: `count` of them when more than one, and `differ` when their queries or bodies differ.
   */
  request: { method: string; target: string; via: RequestVia; count?: number; differ?: boolean };
  reason: string;
  /** The bot that acted, without its picture. */
  bot: { id: string; name: string; avatar: string; color: string };
};
