/** One validation boundary for saved contracts and the native verifier. */
export function normalizeBrowserAssertion(value) {
  if (!value || !["visible", "in_view", "hidden", "text_contains", "text_equals", "focused", "no_horizontal_overflow", "value", "images_loaded", "webgl_rendered"].includes(value.assertion)) throw new Error("Invalid browser acceptance assertion.");
  if (typeof value.selector !== "string" || !value.selector.trim() || value.selector.length > 300) throw new Error("Browser checks require a CSS selector of at most 300 characters.");
  if (value.minCount !== undefined && (!Number.isInteger(value.minCount) || value.minCount < 1 || value.minCount > 32)) throw new Error("Browser minCount must be an integer from 1 to 32.");
  if (value.animated !== undefined && (typeof value.animated !== "boolean" || value.assertion !== "webgl_rendered")) throw new Error("animated is only valid for webgl_rendered.");
  const needsText = ["text_contains", "text_equals", "value"].includes(value.assertion);
  if (needsText && (typeof value.expected !== "string" || value.expected.length > 1000)) throw new Error(`Browser ${value.assertion} check for ${value.selector} requires an explicit expected string (up to 1000 characters). Add the expected field to this check; its description is not the expected value.`);
  if (!needsText && value.expected !== undefined) throw new Error(`Browser ${value.assertion} check for ${value.selector} does not use expected text. Remove its expected field; only text_contains/text_equals/value assertions use it.`);
  // Only identify an unambiguous single compound selector here. IDs, classes,
  // descendant selectors and other CSS remain valid and are checked natively.
  const explicitTag = value.selector.trim().match(/^([a-z][a-z0-9-]*)(?:[.#][\w-]+|\[(?:[^\]"']|"[^"]*"|'[^']*')*\]|:[\w-]+(?:\([^()]*\))?)*$/i)?.[1].toLowerCase();
  if (value.assertion === "value" && explicitTag && !["input", "textarea", "select"].includes(explicitTag)) {
    throw new Error("value checks require a native input, textarea or select. To check an attribute, use visible with a CSS selector such as html[data-theme=\"light\"] and omit expected. Correct this check before freezing the contract; do not add artificial value properties to the page.");
  }
  return { assertion: value.assertion, selector: value.selector, ...(value.expected === undefined ? {} : { expected: value.expected }),
    ...(value.minCount === undefined ? {} : { minCount: value.minCount }), ...(value.animated === undefined ? {} : { animated: value.animated }) };
}

/** No executable expressions, arbitrary navigation, scripts or native desktop input. */
export function normalizeBrowserSteps(steps = []) {
  if (!Array.isArray(steps) || steps.length > 24) throw new Error("Browser checks allow up to 24 setup steps.");
  return steps.map(step => {
    if (!step || typeof step !== "object" || !["click", "fill", "focus", "reload", "viewport", "press"].includes(step.action)
      || Object.keys(step).some(key => !["action", "selector", "value", "width", "height", "key"].includes(key))) throw new Error("Browser steps support click, fill, focus, reload, viewport or isolated press.");
    if (step.action === "viewport") {
      if (step.selector !== undefined || step.value !== undefined || step.key !== undefined
        || !Number.isInteger(step.width) || step.width < 240 || step.width > 2560
        || !Number.isInteger(step.height) || step.height < 240 || step.height > 1600) throw new Error("viewport requires width 240-2560 and height 240-1600 only.");
      return { action: "viewport", width: step.width, height: step.height };
    }
    if (step.width !== undefined || step.height !== undefined) throw new Error("Only viewport takes dimensions.");
    if (step.action === "press") {
      if (!["Escape", "Enter", "Tab", "Shift+Tab", "Space"].includes(step.key) || step.selector !== undefined || step.value !== undefined) throw new Error("press accepts Escape, Enter, Tab, Shift+Tab or Space only, in the isolated page.");
      return { action: "press", key: step.key };
    }
    if (step.key !== undefined) throw new Error("Only press takes key.");
    if (step.action === "reload") {
      if (step.selector !== undefined || step.value !== undefined) throw new Error("reload takes no selector or value.");
      return { action: "reload" };
    }
    if (typeof step.selector !== "string" || !step.selector.trim() || step.selector.length > 300) throw new Error("A browser action requires a CSS selector up to 300 characters.");
    if (step.action === "fill" ? typeof step.value !== "string" || step.value.length > 2000 : step.value !== undefined) throw new Error("Only fill takes a text value, up to 2000 characters.");
    return { action: step.action, selector: step.selector, ...(step.action === "fill" ? { value: step.value } : {}) };
  });
}
