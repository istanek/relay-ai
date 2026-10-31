/** A deliberately small browser test language. No expressions, scripts, URLs,
 * arbitrary waits or network permissions can be supplied through a step. */
export function validateBrowserFlow(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) throw new Error("A browser flow needs 1–12 steps.");
  let assertions = 0;
  for (const step of value) {
    if (!step || typeof step !== "object" || Array.isArray(step)) throw new Error("Invalid browser flow step.");
    const keys = step.action === "reload" ? ["action"] : step.action === "expect_count" ? ["action", "selector", "count"]
      : ["fill", "select", "expect_text", "expect_value"].includes(step.action) ? ["action", "selector", "value"] : ["action", "selector"];
    if (!["click", "fill", "select", "reload", "expect_text", "expect_value", "expect_count"].includes(step.action)
      || Object.keys(step).some(key => !keys.includes(key))) throw new Error("Unsupported browser flow action or fields.");
    if (step.action !== "reload" && (typeof step.selector !== "string" || !step.selector.trim() || step.selector.length > 300)) throw new Error("Each browser flow selector needs 1–300 characters.");
    if (keys.includes("value") && (typeof step.value !== "string" || step.value.length > 1000)) throw new Error("Browser flow values must be strings of at most 1000 characters.");
    if (step.action === "expect_count" && (!Number.isInteger(step.count) || step.count < 0 || step.count > 1000)) throw new Error("Browser flow count must be an integer from 0 to 1000.");
    if (step.action.startsWith("expect_")) assertions++;
  }
  if (!assertions || !value.at(-1).action.startsWith("expect_")) throw new Error("A browser flow must finish with an explicit expectation.");
  return value.map(step => ({ ...step }));
}

export const browserFlowSource = key => `(${installFlow.toString()})(${JSON.stringify(key)})`;

/** Installed before page scripts. Capture native DOM accessors so a page cannot
 * replace querySelectorAll/value/innerText to manufacture a passing observation.
 * The page still controls its DOM: this is an acceptance check, not attestation. */
function installFlow(key) {
  const query = Document.prototype.querySelectorAll, rect = Element.prototype.getBoundingClientRect;
  const style = window.getComputedStyle.bind(window), matches = Element.prototype.matches;
  const text = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "innerText").get;
  const click = HTMLElement.prototype.click, focus = HTMLElement.prototype.focus, dispatch = EventTarget.prototype.dispatchEvent, EventClass = Event;
  const accessors = [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement].map(type => ({ type, ...Object.getOwnPropertyDescriptor(type.prototype, "value") }));
  const visible = element => {
    const box = rect.call(element);
    if (!box.width || !box.height) return false;
    for (let node = element; node instanceof Element; node = node.parentElement) {
      const css = style(node);
      if (css.display === "none" || ["hidden", "collapse"].includes(css.visibility) || Number(css.opacity) === 0) return false;
    }
    return true;
  };
  const normalize = value => value.replace(/\s+/g, " ").trim();
  Object.defineProperty(window, key, { value: step => {
    try {
      const elements = [...query.call(document, step.selector)].filter(visible), matched = elements.length;
      if (step.action === "expect_count") return { passed: matched === step.count, matched, actual: matched, detail: `Visible count ${matched}; expected ${step.count}.` };
      if (matched !== 1) return { passed: false, matched, detail: `Expected one visible element; found ${matched}.` + (matched > 1
        ? " The selector is ambiguous. A step must identify one intended element. If this selector is already frozen in the contract, report the check conflict to the coordinator; do not hide valid controls or choose an arbitrary match to make it pass." : "") };
      const element = elements[0];
      if (!(element instanceof HTMLElement)) return { passed: false, matched, detail: "This step requires an HTML element." };
      if (step.action === "expect_text") {
        const actual = normalize(text.call(element));
        return { passed: actual === normalize(step.value), matched, actual: actual.slice(0, 1000), detail: "Compared exact visible text after whitespace normalization." };
      }
      const accessor = accessors.find(item => element instanceof item.type);
      if (step.action === "expect_value") {
        const actual = accessor?.get.call(element);
        return { passed: actual === step.value, matched, actual: actual?.slice(0, 1000), detail: "Compared the current form value." };
      }
      if (matches.call(element, ':disabled,[aria-disabled="true"],[inert], [inert] *')) return { passed: false, matched, detail: "Element is disabled or inert." };
      if (step.action === "click") { click.call(element); return { passed: true, matched, detail: "Dispatched a DOM click; subsequent expectations verify its effect." }; }
      if (step.action === "select" && !(element instanceof HTMLSelectElement)) return { passed: false, matched, detail: "Select requires a select element." };
      if (step.action === "fill" && (!(element instanceof HTMLTextAreaElement) && !(element instanceof HTMLInputElement
        && ["text", "search", "email", "url", "tel", "password", "number"].includes(element.type)) || element.readOnly))
        return { passed: false, matched, detail: "Fill requires an editable text, number or textarea field." };
      if (!accessor) return { passed: false, matched, detail: "No form value accessor." };
      focus.call(element); accessor.set.call(element, step.value);
      dispatch.call(element, new EventClass("input", { bubbles: true })); dispatch.call(element, new EventClass("change", { bubbles: true }));
      return { passed: accessor.get.call(element) === step.value, matched, detail: "Set the form value and dispatched input/change; subsequent expectations verify application behavior." };
    } catch (error) { return { passed: false, detail: `Browser flow step failed: ${String(error).slice(0, 300)}` }; }
  } });
}

/** Native host owns ordering, deadlines and reloads. A failed assertion stops the
 * flow: later actions cannot conceal a broken intermediate state. */
export async function executeBrowserFlow(view, target, key, steps, signal) {
  const results = [];
  for (const [index, step] of steps.entries()) {
    signal?.throwIfAborted();
    let observed;
    if (step.action === "reload") {
      await view.loadURL(target); observed = { passed: true, detail: "Reloaded the original target in the same isolated session." };
    } else {
      const deadline = Date.now() + 1500;
      do {
        signal?.throwIfAborted();
        observed = await view.webContents.executeJavaScript(`window[${JSON.stringify(key)}](${JSON.stringify(step)})`);
        if (observed.passed || !step.action.startsWith("expect_") || Date.now() >= deadline) break;
        await new Promise(done => setTimeout(done, 50));
      } while (!view.isDestroyed());
    }
    results.push({ index, action: step.action, selector: step.selector, ...observed });
    if (!observed.passed) break;
    // Let the application's scheduled render run before the next action/check.
    await new Promise(done => setTimeout(done, 50));
  }
  const passed = results.length === steps.length && results.every(result => result.passed);
  return { passed, matched: results.length, detail: passed ? `All ${steps.length} browser flow steps passed.` : `Browser flow stopped at step ${results.length}: ${results.at(-1)?.detail ?? "No observation"}`,
    elements: results };
}
