/**
 * The browser check vocabulary: one validation boundary shared by the contract (lib/harness/checks.ts)
 * and the native verifier (electron/html-verifier.js), so a check that saves is a check that can run.
 *
 * Assertions observe the page; nothing here lets a model run JavaScript, navigate, or touch the desktop.
 */

/** Assertions about matched elements. Every match must satisfy the assertion. Those marked "page" read <body> when the
 * check names no selector: "the page says X" needs no element. The rest need a selector to mean anything. */
const ELEMENT_ASSERTIONS = [
  "visible",                // every match has layout and is not hidden by CSS
  "in_view",                // every match is fully inside the viewport and not covered
  "hidden",                 // at least one match, and none is visible (use "absent" for "does not exist")
  "absent",                 // no element matches the selector
  "count",                  // exactly `expected` elements match (expected is an integer as a string)
  "text_contains",          // every match's text contains `expected` (page); text is the text as shown, see readableText
  "text_not_contains",      // no match's text contains `expected` (page)
  "text_equals",            // every match's text is exactly `expected`
  "focused",                // the match has keyboard focus
  "no_horizontal_overflow", // neither the match nor the page scrolls horizontally (page)
  "value",                  // a native input/textarea/select has exactly `expected` as its value
  "images_loaded",          // every match is a decoded <img>
  "webgl_rendered",         // a WebGL canvas drew visible pixels (with animated: and keeps changing)
];

/** Assertions about the whole page. They take no selector. */
export const PAGE_ASSERTIONS = [
  "no_console_errors",      // the page logged no console error and threw no uncaught exception
  "no_external_requests",   // the page requested nothing outside the workspace (no CDN, fonts, analytics)
];

export const BROWSER_ASSERTIONS = [...ELEMENT_ASSERTIONS, ...PAGE_ASSERTIONS];
const TEXT_ASSERTIONS = ["text_contains", "text_not_contains", "text_equals", "value"];
const BODY_BY_DEFAULT = ["text_contains", "text_not_contains", "no_horizontal_overflow"];

export const BROWSER_STEP_ACTIONS = ["click", "fill", "select", "focus", "press", "reload", "viewport", "wait", "wait_for"];
/**
 * What `fill` puts its value into, the same for a browser check (electron/html-verifier-probe.js) and for the browser
 * tool (electron/browser-page.js). Both run in the page as source text, so each is handed these lists.
 *  typed: the value is typed into the field, in place of what it held.
 *  set:   a field with no typed form (a slider, a date, a colour). Its value is set at once and the page receives one
 *         `input` and one `change` event, as it does when a visitor clicks a slider's track or picks a date.
 */
export const FILL_INPUT_TYPES = {
  typed: ["text", "search", "email", "url", "tel", "password", "number"],
  set: ["date", "datetime-local", "month", "week", "time", "color", "range"],
};
/**
 * The keys a press step sends, as the page receives them: DOM `key` and `code`, the Windows key code, the text a key
 * types, and Shift where the name says so. The verifier (electron/html-verifier.js) sends them into its hidden renderer
 * only; they never move the OS pointer or reach the desktop as a system shortcut.
 *
 * Keys a keyboard user moves through a page with: focus (Tab), activation (Enter, Space), dismissal (Escape), and the
 * arrows, Home, End, PageUp and PageDown, which move a slider, a radio group, a list, a game or the page itself. The
 * names are those the browser tool's press takes, so steps tried there can be written into a check. No character and
 * no shortcut with Control, Alt or Meta: typing is `fill`.
 */
export const PRESS_KEY_EVENTS = {
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  "Shift+Tab": { key: "Tab", code: "Tab", keyCode: 9, shift: true },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};
export const PRESS_KEYS = Object.keys(PRESS_KEY_EVENTS);
export const MAX_STEP_WAIT_MS = 10000;
/** The bounds of a browser check, enforced here; the contract tools' schemas (lib/review/taskContractTools.ts) state them.
 * expected is also the bound of every check's expected text (lib/harness/checks.ts). */
export const BROWSER_LIMITS = { selector: 300, expected: 1000, minCount: 32, steps: 24, value: 2000,
  width: { min: 240, max: 2560 }, height: { min: 240, max: 1600 } };
/** How long a wait_for step waits when it names no time. */
const DEFAULT_WAIT_FOR_MS = 5000;
/** The verifier observes at most this many assertions on one page load; more are split over several loads. */
export const MAX_ASSERTIONS_PER_LOAD = 8;

/**
 * Playwright and jQuery selector dialects are the most common reason a model-written check could never
 * pass. The verifier evaluates plain CSS with querySelectorAll, so they are rejected when the check is saved.
 */
export function cssSelectorProblem(selector) {
  const value = String(selector ?? "").trim();
  if (!value) return "a CSS selector is required";
  if (value.length > BROWSER_LIMITS.selector) return `the selector is longer than ${BROWSER_LIMITS.selector} characters`;
  if (/^(?:text|xpath|css|id|data-testid|role)=/i.test(value) || value.includes(">>"))
    return `"${value}" is Playwright syntax; use plain CSS (for text, use the text_contains assertion on a CSS selector)`;
  if (/:(?:has-text|text|text-is|text-matches|contains|visible|nth-match|eq|first|last)\(/i.test(value) || /:(?:visible|first|last)\b(?!-)/.test(value))
    return `"${value}" uses a non-CSS pseudo-class; use plain CSS such as :first-child or :nth-of-type(2)`;
  return null;
}

/** Normalizes one assertion or throws an Error naming what to change. */
export function normalizeBrowserAssertion(value) {
  if (!value || !BROWSER_ASSERTIONS.includes(value.assertion))
    throw new Error(`Unknown browser assertion ${JSON.stringify(value?.assertion)}. Use one of: ${BROWSER_ASSERTIONS.join(", ")}.`);
  const pageLevel = PAGE_ASSERTIONS.includes(value.assertion);
  // A model that means "the whole page" sends "" as often as it leaves the field out; both are the default.
  const named = typeof value.selector === "string" && !value.selector.trim() ? undefined : value.selector;
  const selector = named ?? (pageLevel ? "html" : BODY_BY_DEFAULT.includes(value.assertion) ? "body" : undefined);
  const selectorProblem = cssSelectorProblem(selector);
  if (selectorProblem) throw new Error(`Browser ${value.assertion} check: ${selectorProblem}.`);
  if (value.minCount !== undefined && (!Number.isInteger(value.minCount) || value.minCount < 1 || value.minCount > BROWSER_LIMITS.minCount))
    throw new Error(`minCount must be an integer from 1 to ${BROWSER_LIMITS.minCount}.`);
  if (value.animated !== undefined && (typeof value.animated !== "boolean" || value.assertion !== "webgl_rendered"))
    throw new Error("animated is only valid for webgl_rendered.");
  const needsText = TEXT_ASSERTIONS.includes(value.assertion);
  if (needsText && (typeof value.expected !== "string" || value.expected.length > BROWSER_LIMITS.expected))
    throw new Error(`Browser ${value.assertion} check for ${selector} needs the expected text in "expected" (up to ${BROWSER_LIMITS.expected} characters).`);
  // Every text contains "", so such a check passes on any page and its opposite fails on any page.
  if (["text_contains", "text_not_contains"].includes(value.assertion) && !value.expected.trim())
    throw new Error(`Browser ${value.assertion} check for ${selector} needs the text to look for in "expected"; it is empty.`);
  if (value.assertion === "count" && !/^\d{1,2}$/.test(String(value.expected ?? "")))
    throw new Error(`Browser count check for ${selector} needs "expected" as the exact number of matches, e.g. "3".`);
  if (!needsText && value.assertion !== "count" && value.expected !== undefined)
    throw new Error(`Browser ${value.assertion} check for ${selector} does not use "expected"; remove it.`);
  // value reads the native form value; on other elements an attribute selector with visible is the way.
  const explicitTag = String(selector).trim().match(/^([a-z][a-z0-9-]*)(?:[.#][\w-]+|\[(?:[^\]"']|"[^"]*"|'[^']*')*\]|:[\w-]+(?:\([^()]*\))?)*$/i)?.[1].toLowerCase();
  if (value.assertion === "value" && explicitTag && !["input", "textarea", "select"].includes(explicitTag))
    throw new Error("value checks read a native input, textarea or select. To check an attribute, use visible with a selector such as html[data-theme=\"light\"].");
  return {
    assertion: value.assertion, selector,
    ...(value.expected === undefined ? {} : { expected: String(value.expected) }),
    ...(value.minCount === undefined ? {} : { minCount: value.minCount }),
    ...(value.animated === undefined ? {} : { animated: value.animated }),
  };
}

const STEP_KEYS = ["action", "selector", "value", "width", "height", "key", "ms"];

/** The most one page check may take. */
export const PAGE_BUDGET_MS = 90000;
/** What a page gets before its waits: with setup steps, and for a load alone. */
const STEPS_BASE_MS = 15000, LOAD_ONLY_MS = 5000;
const pageTimeMs = steps => (steps.length ? STEPS_BASE_MS : LOAD_ONLY_MS)
  + steps.reduce((sum, step) => sum + (step.action === "wait" || step.action === "wait_for" ? step.ms ?? DEFAULT_WAIT_FOR_MS : 0), 0);

/** Normalizes setup steps or throws. No executable expressions, navigation, scripts or desktop input. */
export function normalizeBrowserSteps(steps = []) {
  if (!Array.isArray(steps) || steps.length > BROWSER_LIMITS.steps) throw new Error(`Browser checks allow up to ${BROWSER_LIMITS.steps} setup steps.`);
  const normalized = steps.map((step, index) => {
    const at = `Step ${index + 1}`;
    if (!step || typeof step !== "object" || !BROWSER_STEP_ACTIONS.includes(step.action))
      throw new Error(`${at}: unknown action ${JSON.stringify(step?.action)}. Use one of: ${BROWSER_STEP_ACTIONS.join(", ")}.`);
    const extra = Object.keys(step).filter(key => !STEP_KEYS.includes(key));
    if (extra.length) throw new Error(`${at}: unknown field ${extra.join(", ")}.`);
    const only = (...allowed) => {
      const unexpected = STEP_KEYS.filter(key => key !== "action" && !allowed.includes(key) && step[key] !== undefined);
      if (unexpected.length) throw new Error(`${at} (${step.action}) does not take ${unexpected.join(", ")}.`);
    };
    const selector = () => {
      const problem = cssSelectorProblem(step.selector);
      if (problem) throw new Error(`${at} (${step.action}): ${problem}.`);
      return step.selector;
    };
    const ms = (fallback) => {
      const value = step.ms ?? fallback;
      if (!Number.isInteger(value) || value < 1 || value > MAX_STEP_WAIT_MS) throw new Error(`${at} (${step.action}): ms must be an integer from 1 to ${MAX_STEP_WAIT_MS}.`);
      return value;
    };
    switch (step.action) {
      case "viewport":
        only("width", "height");
        const { width, height } = BROWSER_LIMITS;
        if (!Number.isInteger(step.width) || step.width < width.min || step.width > width.max
          || !Number.isInteger(step.height) || step.height < height.min || step.height > height.max)
          throw new Error(`${at}: viewport needs width ${width.min}-${width.max} and height ${height.min}-${height.max}.`);
        return { action: "viewport", width: step.width, height: step.height };
      case "press":
        only("key");
        if (!PRESS_KEYS.includes(step.key)) throw new Error(`${at}: press accepts ${PRESS_KEYS.join(", ")}.`);
        return { action: "press", key: step.key };
      case "reload":
        only();
        return { action: "reload" };
      case "wait":
        only("ms");
        return { action: "wait", ms: ms(undefined) };
      case "wait_for":
        only("selector", "ms");
        return { action: "wait_for", selector: selector(), ms: ms(DEFAULT_WAIT_FOR_MS) };
      case "fill":
      case "select":
        only("selector", "value");
        if (typeof step.value !== "string" || step.value.length > BROWSER_LIMITS.value)
          throw new Error(`${at} (${step.action}): value must be text up to ${BROWSER_LIMITS.value} characters.`);
        return { action: step.action, selector: selector(), value: step.value };
      default: // click, focus
        only("selector");
        return { action: step.action, selector: selector() };
    }
  });
  // The page is closed at its budget, so waits that add up to more could never finish: the check would fail on time
  // alone, whatever the page does.
  const needed = pageTimeMs(normalized);
  if (needed > PAGE_BUDGET_MS) throw new Error(`The steps wait up to ${Math.ceil((needed - STEPS_BASE_MS) / 1000)} s in total; one page check has `
    + `${(PAGE_BUDGET_MS - STEPS_BASE_MS) / 1000} s of waiting. Shorten the waits or split the check.`);
  return normalized;
}

/** Steps the page's own controls answer. The rest (reload, viewport, wait, wait_for) the verifier carries out itself. */
export const PAGE_INTERACTIONS = ["click", "fill", "select", "focus", "press"];
/** Whether steps use the page's controls. */
export const usesPageControls = (steps = []) => steps.some(step => PAGE_INTERACTIONS.includes(step.action));

/**
 * Whether an assertion says something about its steps only when one of them made it true. That holds when the steps
 * use the page's controls, and the assertion reads the page: not the session's record (page-level, where "nothing
 * went wrong during the steps" is the point) and not motion over time (animated).
 *
 * A step made it true when it was false at some look before a step that uses the page's controls: on the fresh page,
 * or between two steps, so a round trip back to the starting state counts (press End, click Reset, read the default).
 * The verifier takes those looks (electron/html-verifier.js). An assertion that was true at every one of them passes
 * on a page whose controls do nothing; the verifier says so on the result, and it stays a pass.
 */
export const comparableBeforeSteps = (assertion, steps = []) => usesPageControls(steps)
  && !PAGE_ASSERTIONS.includes(assertion.assertion) && !assertion.animated;

/** How long one page may take: a base budget plus every explicit wait. */
export function browserCheckTimeoutMs(steps = []) {
  return Math.min(PAGE_BUDGET_MS, pageTimeMs(steps));
}
