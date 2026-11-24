import { FILL_INPUT_TYPES } from "./browser-acceptance-contract.js";

/** Application-owned probe installed before page scripts. It observes the page;
 * assertions never contain executable JavaScript supplied by a model. */
export function browserProbeSource(key, assertions = []) {
  return `(${installProbe.toString()})(${JSON.stringify(key)},${JSON.stringify(assertions)},${JSON.stringify(FILL_INPUT_TYPES)})`;
}

function installProbe(key, requestedChecks, fillTypes) {
  const contexts = new WeakMap(), canvases = new WeakMap();
  const glChecks = requestedChecks.filter(check => check.assertion === "webgl_rendered");
  const matches = Element.prototype.matches;
  const tracked = new Set(), resources = { synchronizationAttempts: 0, readPixels: 0 };
  // A page has a finite observation budget, independent of its frame/draw count.
  // Failed or invalid-state attempts consume it too. Sampling never continues
  // after static evidence or the second animation observation is established.
  const MAX_ATTEMPTS = 64;
  let epoch = 0;
  let nextId = 0;
  const select = Document.prototype.querySelectorAll, rect = Element.prototype.getBoundingClientRect;
  const scroll = Element.prototype.scrollIntoView, hitTest = Document.prototype.elementFromPoint;
  const focus = HTMLElement.prototype.focus, contains = Node.prototype.contains;
  const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth").get;
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight").get;
  const readsText = requestedChecks.some(check => ["text_contains", "text_not_contains", "text_equals"].includes(check.assertion));
  const HtmlElement = HTMLElement, innerText = readsText ? Object.getOwnPropertyDescriptor(HtmlElement.prototype, "innerText").get : null;
  const textContent = readsText ? Object.getOwnPropertyDescriptor(Node.prototype, "textContent").get : null;
  const activeElement = requestedChecks.some(check => check.assertion === "focused") ? Object.getOwnPropertyDescriptor(Document.prototype, "activeElement").get : null;
  const scrollWidth = requestedChecks.some(check => check.assertion === "no_horizontal_overflow") ? Object.getOwnPropertyDescriptor(Element.prototype, "scrollWidth").get : null;
  // Capture native, brand-checked getters before page scripts can shadow an
  // element's value or replace its prototype getter. DOM expandos are not proof.
  const valueGetters = (requestedChecks.some(check => check.assertion === "value") ? [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement] : [])
    .map(type => Object.getOwnPropertyDescriptor(type.prototype, "value").get);
  const formValue = element => {
    for (const getter of valueGetters) {
      try { return { nativeFormValue: true, value: getter.call(element).slice(0, 2000) }; }
      catch { /* A native getter rejects an element of the wrong DOM type. */ }
    }
    return { nativeFormValue: false, value: null };
  };
  const style = window.getComputedStyle.bind(window), now = performance.now.bind(performance);
  const getContext = HTMLCanvasElement.prototype.getContext;
  const visible = element => {
    // The page as a whole is as large as its window: with only fixed or absolute content (a full-screen canvas and a
    // HUD), <body> itself is 0 px high and every whole-page check failed as "no visible layout" (audit 2026-11-11).
    const page = element === document.body || element === document.documentElement;
    const box = page ? { width: clientWidth.call(document.documentElement), height: clientHeight.call(document.documentElement) } : rect.call(element);
    if (box.width <= 0 || box.height <= 0) return false;
    for (let node = element; node instanceof Element; node = node.parentElement) {
      const css = style(node);
      if (css.display === "none" || ["hidden", "collapse"].includes(css.visibility) || Number(css.opacity) === 0) return false;
    }
    return true;
  };
  // What a visitor reads in an element: its text as the page shows it. That is innerText, the text the browser tool's
  // snapshot shows an agent too (electron/browser-page.js): scripts, styles and what CSS hides are left out, and
  // text-transform is applied. textContent returned script source and hidden text, so "the page says Paused" passed
  // when the word only stood in a <script> (audit 2026-11-11); text nodes as written made "ACTIVE MISSION" on the
  // screen fail a check for "MISSION" (live run 2026-11-12). An element that is not displayed has nothing to read
  // (innerText would hand back its textContent), and an SVG element has no innerText: its text is its text content.
  const readableText = element => {
    for (let node = element; node instanceof Element; node = node.parentElement) if (style(node).display === "none") return "";
    return element instanceof HtmlElement ? innerText.call(element) : textContent.call(element) ?? "";
  };
  const inView = element => {
    const box = rect.call(element), width = clientWidth.call(document.documentElement), height = clientHeight.call(document.documentElement);
    const fits = box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height;
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    const dx = Math.min(1, box.width / 2), dy = Math.min(1, box.height / 2);
    const points = [[x,y], [box.left+dx,y], [box.right-dx,y], [x,box.top+dy], [x,box.bottom-dy]];
    const unobscured = fits && points.every(([px,py]) => {
      const hit = hitTest.call(document, px, py);
      return hit && (hit === element || contains.call(element, hit));
    });
    return { inViewport: fits, unobscured, sampledPoints: fits ? points.length : 0,
      viewport: { width, height }, bounds: { left: box.left, top: box.top, right: box.right, bottom: box.bottom } };
  };
  function register(gl, canvas, kind) {
    if (!gl || contexts.has(gl)) return;
    const record = { contextId: ++nextId, kind, draws: 0, drewPixels: false, sampledAt: -Infinity, sample: null, sampleError: "",
      attemptEpoch: -1, attempts: 0, totalAttempts: 0, completeEpoch: -1, nextAt: 0, baseline: null };
    contexts.set(gl, record); canvases.set(canvas, record);
    const get = gl.getParameter.bind(gl), read = gl.readPixels.bind(gl), program = gl.getProgramParameter.bind(gl), lost = gl.isContextLost.bind(gl);
    const sample = () => {
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      if (!width || !height) throw new Error("Empty framebuffer");
        // A bound WebGL2 pack buffer changes readPixels semantics. Never change page state to sample it.
        if (gl.PIXEL_PACK_BUFFER_BINDING !== undefined && get(gl.PIXEL_PACK_BUFFER_BINDING) !== null) throw new Error("Pixel pack buffer prevents readback");
        let hash = 2166136261, nonzero = false;
        for (const y of [.15, .5, .85]) for (const x of [.15, .5, .85]) {
          const bytes = new Uint8Array(4);
          resources.readPixels++;
          read(Math.min(width - 1, Math.floor(width * x)), Math.min(height - 1, Math.floor(height * y)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          for (const byte of bytes) { hash = Math.imul(hash ^ byte, 16777619); nonzero ||= byte !== 0; }
        }
        return { digest: (hash >>> 0).toString(16), nonzero, width, height };
    };
    record.before = count => {
      if (!(count > 0) || record.completeEpoch === epoch || resources.synchronizationAttempts >= MAX_ATTEMPTS) return null;
      if (record.attemptEpoch !== epoch) { record.attemptEpoch = epoch; record.attempts = 0; record.nextAt = 0; }
      const stamp = now();
      if (record.attempts >= (epoch ? 3 : 4) || stamp < record.nextAt) return null;
      // Match before any GPU state query. Non-target canvases remain untouched.
      try { if (!glChecks.some(check => (!epoch || check.animated) && matches.call(canvas, check.selector))) return null; }
      catch { return null; }
      tracked.add(record);
      record.attempts++; record.totalAttempts++; resources.synchronizationAttempts++;
      // Two startup attempts allow a clipped/invalid first pass followed by a
      // real draw in the same frame. Later retries are few and spaced apart.
      record.nextAt = stamp + (epoch ? 250 : record.attempts >= 2 ? 100 : 0);
      try {
        if (lost() || get(gl.FRAMEBUFFER_BINDING) !== null) return null;
        const active = get(gl.CURRENT_PROGRAM);
        if (!active || !program(active, gl.LINK_STATUS)) return null;
        return { sample: sample(), epoch };
      } catch { record.sampleError = "Framebuffer sampling was unavailable"; return null; }
    };
    record.observe = before => {
      if (!before) return;
      record.draws++;
      if (!before.sample) return;
      try {
        record.sample = sample();
        // A clearColor plus a clipped/invalid draw is not visible shader output.
        record.drewPixels ||= before.sample.digest !== record.sample.digest;
        record.sampledAt = now(); record.sampleError = "";
        if (record.drewPixels && record.sample.nonzero && (!before.epoch || record.baseline !== record.sample.digest)) record.completeEpoch = before.epoch;
      } catch { record.sampleError = "Framebuffer sampling was unavailable"; }
    };
    // Instanced WebGL1 draw calls live on an extension object, not the context prototype.
    const extension = gl.getExtension.bind(gl);
    gl.getExtension = function (name) {
      const result = extension(name);
      if (result && name === "ANGLE_instanced_arrays" && !result.__relayObserved) {
        for (const [method, countAt, instancesAt] of [["drawArraysInstancedANGLE", 2, 3], ["drawElementsInstancedANGLE", 1, 4]]) {
          const native = result[method];
          result[method] = function (...args) { const before = args[instancesAt] > 0 ? record.before(args[countAt]) : null; const answer = native.apply(this, args); record.observe(before); return answer; };
        }
        Object.defineProperty(result, "__relayObserved", { value: true });
      }
      return result;
    };
  }
  if (glChecks.length) HTMLCanvasElement.prototype.getContext = function (...args) {
    const result = getContext.apply(this, args);
    if (["webgl", "webgl2", "experimental-webgl"].includes(args[0])) register(result, this, args[0]);
    return result;
  };
  for (const prototype of (glChecks.length ? [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype] : []).filter(Boolean)) {
    for (const [method, countAt, instancesAt] of [["drawArrays", 2], ["drawElements", 1], ["drawRangeElements", 3], ["drawArraysInstanced", 2, 3], ["drawElementsInstanced", 1, 4]]) {
      if (!Object.hasOwn(prototype, method)) continue;
      const native = prototype[method];
      prototype[method] = function (...args) {
        const record = contexts.get(this), before = instancesAt === undefined || args[instancesAt] > 0 ? record?.before(args[countAt]) : null;
        const result = native.apply(this, args);
        record?.observe(before);
        return result;
      };
    }
  }
  const inspect = (assertions, armAnimation = false) => {
    const results = assertions.map(assertion => {
    try {
      const matches = select.call(document, assertion.selector), observedAt = now();
      const elements = Array.from(matches).slice(0, 32).map(element => {
        const seen = visible(element), result = { tag: element.tagName.toLowerCase(), visible: seen };
        if (assertion.assertion === "in_view") return { ...result, ...inView(element) };
        if (["text_contains", "text_not_contains", "text_equals"].includes(assertion.assertion)) {
          const text = readableText(element);
          return { ...result, text: text.slice(0, 16000), textTruncated: text.length > 16000 };
        }
        if (assertion.assertion === "focused") return { ...result, focused: activeElement.call(document) === element };
        if (assertion.assertion === "no_horizontal_overflow") return { ...result, clientWidth: clientWidth.call(element), scrollWidth: scrollWidth.call(element),
          pageClientWidth: clientWidth.call(document.documentElement), pageScrollWidth: scrollWidth.call(document.documentElement) };
        if (assertion.assertion === "value") return { ...result, ...formValue(element) };
        if (assertion.assertion === "images_loaded") return { ...result, loaded: element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0 && element.naturalHeight > 0,
          width: element instanceof HTMLImageElement ? element.naturalWidth : 0, height: element instanceof HTMLImageElement ? element.naturalHeight : 0 };
        if (assertion.assertion === "webgl_rendered") {
          const gl = canvases.get(element);
          return { ...result, contextId: gl?.contextId ?? null, context: gl?.kind ?? null, draws: gl?.draws ?? 0, drewPixels: gl?.drewPixels ?? false,
            sample: gl?.sample ?? null, sampledAt: Number.isFinite(gl?.sampledAt) ? gl.sampledAt : null, sampleError: gl?.sampleError ?? "",
            samplingAttempts: gl?.totalAttempts ?? 0 };
        }
        return result;
      });
      return { matched: matches.length, observedAt, elements, resources: { ...resources } };
    } catch { return { matched: 0, observedAt: now(), elements: [], error: "Invalid CSS selector" }; }
    });
    if (armAnimation && !epoch && glChecks.some(check => check.animated)) {
      for (const record of tracked) record.baseline = record.sample?.digest ?? null;
      epoch = 1;
    }
    return results;
  };
  // Keep one action's identity and geometry, not coordinates from an earlier
  // click. The caller samples again after 50 ms before dispatching any input.
  let previousTarget = null;
  // The page can read observations, but cannot replace the observer or write its private draw records.
  const target = (selector, prepare = false, fill = false, focusOnly = false) => {
    const previous = prepare ? null : previousTarget;
    previousTarget = null;
    const found = select.call(document, selector);
    // Say which way it is wrong: nothing yet (often timing: add a wait_for step) differs from an ambiguous selector.
    if (found.length !== 1) return { error: found.length ? `Action selector matches ${found.length} elements; it must match exactly one`
      : "Action selector matches no element on the page at this step; add a wait_for step if it appears later" };
    const element = found[0];
    if (!visible(element) || element.closest('[inert], [aria-hidden="true"]') || element.disabled) return { error: "Action target is hidden, inert or disabled" };
    if (prepare) scroll.call(element, { block: "center", inline: "center", behavior: "instant" });
    const box = rect.call(element), x = Math.max(0, box.left) + (Math.min(innerWidth, box.right) - Math.max(0, box.left)) / 2,
      y = Math.max(0, box.top) + (Math.min(innerHeight, box.bottom) - Math.max(0, box.top)) / 2;
    const hit = hitTest.call(document, x, y);
    if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) || !hit || hit !== element && !element.contains(hit)) return { error: "Action target is outside the viewport or covered" };
    previousTarget = { element, left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    if (!previous || previous.element !== element || ["left", "top", "right", "bottom"].some(edge => Math.abs(previous[edge] - box[edge]) > 0.25)) {
      return { error: "Action target is still moving or changing; waiting for stable position" };
    }
    if (fill) {
      // What takes a value, and how, is FILL_INPUT_TYPES: typed into, or set at once (setValue below).
      const input = element instanceof HTMLInputElement;
      const typed = element instanceof HTMLTextAreaElement || input && fillTypes.typed.includes(element.type);
      const set = input && fillTypes.set.includes(element.type);
      if (!typed && !set || element.readOnly) return { error: "fill requires an editable text, number, date, colour or range input, or a textarea" };
      focus.call(element);
      if (set) return { x, y, set: true };
      element.select();
    }
    if (focusOnly) {
      focus.call(element);
      if (document.activeElement !== element) return { error: "focus target did not receive keyboard focus" };
    }
    return { x, y };
  };
  // wait_for: does any element matching the selector have visible layout yet?
  const visibleMatch = selector => {
    try { return Array.from(select.call(document, selector)).some(visible); } catch { return false; }
  };
  // select: choose an option of a native <select> by value or by its visible label, as a visitor would.
  // Captured before page scripts run, like the other native accessors above.
  const SelectElement = typeof HTMLSelectElement === "undefined" ? null : HTMLSelectElement;
  const selectedIndex = SelectElement ? Object.getOwnPropertyDescriptor(SelectElement.prototype, "selectedIndex").set : null;
  const selectOption = (selector, wanted) => {
    if (!SelectElement || !selectedIndex) return { error: "select is unavailable in this page" };
    let found;
    try { found = select.call(document, selector); } catch { return { error: "Invalid CSS selector" }; }
    if (found.length !== 1) return { error: "select needs a selector matching exactly one element" };
    const element = found[0];
    if (!(element instanceof SelectElement)) return { error: "select needs a native <select> element" };
    if (!visible(element) || element.disabled) return { error: "the <select> is hidden or disabled" };
    const options = Array.from(element.options);
    const index = options.findIndex(option => option.value === wanted || option.text.trim() === wanted.trim());
    if (index < 0) return { error: `no option with value or label ${JSON.stringify(wanted)}` };
    selectedIndex.call(element, index);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return { selected: options[index].value };
  };
  // fill on a field with no typed form (FILL_INPUT_TYPES.set): the native value is set and the page gets the events of
  // one change by a visitor. The accessor is captured before page scripts run, like the others above.
  const InputElement = typeof HTMLInputElement === "undefined" ? null : HTMLInputElement;
  const inputValue = InputElement ? Object.getOwnPropertyDescriptor(InputElement.prototype, "value") : null;
  const setValue = (selector, wanted) => {
    let found;
    try { found = select.call(document, selector); } catch { return { error: "Invalid CSS selector" }; }
    const element = found.length === 1 ? found[0] : null;
    if (!inputValue || !(element instanceof InputElement) || !fillTypes.set.includes(element.type)) {
      return { error: "fill target changed before its value was set" };
    }
    inputValue.set.call(element, wanted);
    element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    // A value in a form the field does not take leaves it empty: say so, or the check fails without a cause.
    if (!wanted || inputValue.get.call(element) !== "") return { set: true };
    const shown = JSON.stringify(String(wanted).slice(0, 40));
    return { error: `the ${element.type} input did not take ${shown}; use the form it expects, such as 2026-09-30 or #3366ff` };
  };
  Object.defineProperty(inspect, "target", { value: target });
  Object.defineProperty(inspect, "visibleMatch", { value: visibleMatch });
  Object.defineProperty(inspect, "selectOption", { value: selectOption });
  Object.defineProperty(inspect, "setValue", { value: setValue });
  Object.freeze(inspect);
  Object.defineProperty(window, key, { value: inspect, writable: false, configurable: false });
}

/** Text is compared the way it is read: a run of spaces and line breaks counts as one space. */
const spaced = text => String(text ?? "").replace(/\s+/g, " ");

/**
 * Said on a text check that failed although the page shows the words in another letter case, usually through CSS
 * text-transform: the check then needs the text as shown, and the page needs no change.
 */
function inOtherCase(shown, wanted, whole = false) {
  const lower = shown.toLowerCase(), at = whole ? (lower === wanted.toLowerCase() ? 0 : -1) : lower.indexOf(wanted.toLowerCase());
  if (at < 0 || !wanted || lower.length !== shown.length) return "";
  return `: the page shows it as ${JSON.stringify(shown.slice(at, at + wanted.length))}, and a check compares the text as shown, letter case included`;
}

/** Compare fixed observations, not model prose or screenshots affected only by CSS animation. */
export function assessBrowserAssertions(assertions, before, after) {
  return assertions.map((assertion, index) => {
    const first = before[index], last = after[index], minCount = assertion.minCount ?? 1;
    const matched = last?.matched ?? 0, problems = [];
    if (!last || last.error) problems.push(last?.error || "Browser observations unavailable");
    // Count-based assertions are decided by the number of matches alone.
    if (assertion.assertion === "absent" || assertion.assertion === "count") {
      const wanted = assertion.assertion === "absent" ? 0 : Number(assertion.expected);
      if (!problems.length && matched !== wanted) problems.push(`Expected exactly ${wanted} match${wanted === 1 ? "" : "es"}, observed ${matched}`);
      return { assertion, passed: !problems.length, matched, elements: [], resources: last?.resources,
        detail: problems.length ? problems.join("; ") : `${matched} match${matched === 1 ? "" : "es"}, as expected` };
    }
    // Page-level assertions are judged by the verifier from the session's records; the probe only saw <html>.
    if (assertion.assertion === "no_console_errors" || assertion.assertion === "no_external_requests")
      return { assertion, passed: true, matched, elements: [], resources: last?.resources, detail: "judged from the page session" };
    // hidden needs something to be hidden: a selector that matches nothing is a wrong selector, not a pass.
    if (matched < minCount) problems.push(`Expected at least ${minCount} match${minCount === 1 ? "" : "es"}, observed ${matched}${assertion.assertion === "hidden" ? ' (use "absent" for an element that must not exist)' : ""}`);
    if (matched > 32) problems.push("Selector matches more than the bounded 32 elements; narrow it");
    for (const [i, element] of (last?.elements ?? []).entries()) {
      if (assertion.assertion === "hidden") { if (element.visible) problems.push(`Element ${i + 1} is still visible`); continue; }
      const shown = spaced(element.text), wanted = spaced(assertion.expected);
      if (assertion.assertion === "text_not_contains") {
        if (shown.includes(wanted)) problems.push(`Element ${i + 1} contains the forbidden text`);
        // Absence cannot be shown from a part of the text.
        else if (element.textTruncated) problems.push(`Element ${i + 1} has more than 16000 characters of text; use a narrower selector`);
        continue;
      }
      if (!element.visible) problems.push(`Element ${i + 1} has no visible layout`);
      if (assertion.assertion === "in_view") {
        if (element.inViewport !== true) problems.push(`Element ${i + 1} is clipped by the viewport`);
        else if (element.unobscured !== true) problems.push(`Element ${i + 1} is covered at a sampled hit-test point`);
      }
      if (assertion.assertion === "text_contains" && !shown.includes(wanted))
        problems.push(`Element ${i + 1} lacks expected text${element.textTruncated ? " in its first 16000 characters; use a narrower selector" : inOtherCase(shown, wanted)}`);
      if (assertion.assertion === "text_equals" && (typeof element.text !== "string" || element.textTruncated || shown.trim() !== wanted.trim()))
        problems.push(`Element ${i + 1} does not have the exact expected rendered text${element.textTruncated ? "" : inOtherCase(shown.trim(), wanted.trim(), true)}`);
      if (assertion.assertion === "focused" && element.focused !== true) problems.push(`Element ${i + 1} does not have keyboard focus`);
      if (assertion.assertion === "no_horizontal_overflow" && (!(element.clientWidth > 0) || !Number.isFinite(element.scrollWidth)
        || element.scrollWidth > element.clientWidth + 1 || !(element.pageClientWidth > 0) || !Number.isFinite(element.pageScrollWidth)
        || element.pageScrollWidth > element.pageClientWidth + 1)) problems.push(`Element ${i + 1} or the page has horizontal overflow or unavailable geometry`);
      if (assertion.assertion === "value") {
        if (!element.nativeFormValue) problems.push(`Element ${i + 1} is not a native input, textarea or select; value properties and attributes on other elements are not form values`);
        else if (element.value !== assertion.expected) problems.push(`Element ${i + 1} has a different native form value`);
      }
      if (assertion.assertion === "images_loaded" && !element.loaded) problems.push(`Element ${i + 1} is not a decoded image`);
      if (assertion.assertion === "webgl_rendered") {
        if (!element.context || element.draws < 1 || !element.drewPixels || !element.sample?.nonzero || element.sampleError) problems.push(`Element ${i + 1} has no observed WebGL draw that changed readable framebuffer pixels`);
        if (assertion.animated) {
          const prior = first?.elements?.[i];
          if (!prior?.sample || prior.contextId !== element.contextId || !(element.draws > prior.draws)
            || !(element.sampledAt >= first.observedAt) || prior.sample.digest === element.sample?.digest) problems.push(`Element ${i + 1} has no changed WebGL framebuffer between observations`);
        }
      }
    }
    return { assertion, passed: !problems.length, matched: last?.matched ?? 0, elements: last?.elements ?? [], resources: last?.resources,
      detail: problems.length ? problems.join("; ") : `${last.matched} element(s) passed ${assertion.assertion}${assertion.animated ? "; WebGL framebuffer changed across observations" : ""}` };
  });
}
