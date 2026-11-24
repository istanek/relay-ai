import { createHash } from "node:crypto";
import { FILL_INPUT_TYPES } from "./browser-acceptance-contract.js";

/**
 * Pure helpers of the agent browser (browser-sessions.js): the page script that
 * runs in isolated world 1001, key parsing for sendInputEvent, the refusals of
 * click, fill and press, canvas statistics over captured bitmaps, the user agent,
 * element fingerprints and the live view's frame lease. No electron import, so node tests load it
 * (tests/browser-electron-policy.test.mjs, tests/fakeBrowser.mjs).
 */

/**
 * Runs inside the page, in an isolated world: page scripts can neither see nor
 * tamper with its state or prototypes. Refs (e12) come from a counter main keeps
 * per session (args.next), so a ref is never reused within a session: a stale
 * ref fails instead of hitting another element. Must stay self-contained, it is
 * sent as source text; what fill types into and what it sets at once is handed in for that reason (PAGE_AGENT).
 * @param {string} command @param {Record<string, any>} args @param {{ typed: string[], set: string[] }} fillTypes
 */
export function pageAgent(command, args, fillTypes) {
  const S = (globalThis.__spark ??= { ids: new WeakMap(), refs: new Map(), next: 1 });
  if (Number.isInteger(args.next) && args.next > S.next) S.next = args.next;
  const TEXT_INPUTS = new Set(fillTypes.typed), VALUE_INPUTS = new Set(fillTypes.set);
  const STRONG = "a[href],area[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=spinbutton],[contenteditable]:not([contenteditable=false]),[onclick],canvas,video";
  // What a click, Enter or Space activates even when the page makes it editable (contenteditable on it or around it,
  // designMode): measured in Electron 44. lib/integrations/browserPolicy.ts keeps the same tags and roles.
  const CONTROL = "a[href],area[href],button,summary,label,select,option,[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],[role=treeitem],[role=slider]";
  const clean = (value, max = 80) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const tagOf = el => el.localName;
  const editable = el => el.isContentEditable || tagOf(el) === "textarea" || (tagOf(el) === "input" && TEXT_INPUTS.has(el.type));
  // contenteditable set on the element itself, not inherited from a region around it or from designMode.
  const editingHost = el => el.isContentEditable && (el.contentEditable === "true" || el.contentEditable === "plaintext-only");
  // The ancestors a click passes through: the slot an element is assigned to, its parent, a shadow root's host.
  const flatParent = node => node.assignedSlot ?? node.parentElement ?? node.parentNode?.host ?? null;
  const enclosing = (el, selector) => { for (let node = flatParent(el); node; node = flatParent(node)) if (node.matches?.(selector)) return node; return null; };
  const disabled = el => Boolean(el.matches?.(":disabled")) || el.getAttribute?.("aria-disabled") === "true";
  const roleOf = el => {
    const explicit = clean(el.getAttribute("role"), 40).split(" ")[0];
    if (explicit) return explicit;
    const tag = tagOf(el), type = el.type;
    if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : "clickable";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      if (type === "file") return "file input";
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (type === "checkbox" || type === "radio") return type;
      if (type === "range") return "slider";
      if (type === "number") return "spinbutton";
      if (type === "search") return "searchbox";
      if (VALUE_INPUTS.has(type)) return type === "color" ? "color input" : "date input";
      return el.list ? "combobox" : "textbox";
    }
    if (tag === "canvas" || tag === "video") return tag;
    if (el.isContentEditable) return "textbox";
    return "clickable";
  };
  const byIds = (el, ids) => ids.split(/\s+/).map(id => (el.getRootNode()?.getElementById?.(id) ?? document.getElementById(id))?.innerText ?? "").join(" ");
  const labelText = el => el.labels?.length ? clean([...el.labels].map(label => label.innerText).join(" ")) : "";
  const nameOf = el => {
    const aria = clean(el.getAttribute("aria-label"));
    if (aria) return aria;
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) { const text = clean(byIds(el, labelledby)); if (text) return text; }
    const label = labelText(el);
    if (label) return label;
    const tag = tagOf(el);
    if (tag === "input" && ["submit", "button", "reset"].includes(el.type)) return clean(el.value) || (el.type === "submit" ? "Submit" : el.type === "reset" ? "Reset" : "");
    const alt = clean(el.getAttribute("alt"));
    if (alt) return alt;
    const title = clean(el.getAttribute("title")), placeholder = clean(el.getAttribute("placeholder"));
    if (["input", "textarea", "select"].includes(tag)) return title || placeholder;
    const text = clean(el.innerText);
    if (text) return text;
    // An icon button: whatever names the picture inside names the button.
    const icon = el.querySelector?.("img[alt],[aria-label],svg title");
    return clean(icon?.getAttribute?.("alt") || icon?.getAttribute?.("aria-label") || icon?.textContent) || title || placeholder;
  };
  const valueOf = el => {
    const tag = tagOf(el);
    if (tag === "select") return clean([...el.selectedOptions].map(option => option.label || option.text).join(", "));
    if (tag === "textarea") return clean(el.value);
    if (tag === "input") {
      if (["checkbox", "radio", "button", "submit", "reset", "image", "file"].includes(el.type)) return undefined;
      if (el.type === "password") return el.value ? `(${el.value.length} characters hidden)` : "";
      return clean(el.value);
    }
    if (el.isContentEditable) return clean(el.innerText);
    return undefined;
  };
  // An SVG link's href is not a string; javascript: code is never returned, only its scheme.
  const hrefOf = el => typeof el.href === "string" && el.hasAttribute?.("href") ? (/^javascript:/i.test(el.href) ? "javascript:" : el.href.slice(0, 500)) : undefined;
  const refOf = el => {
    let id = S.ids.get(el);
    if (!id) {
      id = S.next++;
      S.ids.set(el, id);
      S.refs.set(id, new WeakRef(el));
      if (S.refs.size > 5000) for (const [key, value] of S.refs) { const node = value.deref(); if (!node || !node.isConnected) S.refs.delete(key); }
    }
    return `e${id}`;
  };
  const lookup = ref => {
    const match = /^e(\d{1,9})$/i.exec(String(ref ?? ""));
    const el = match ? S.refs.get(Number(match[1]))?.deref() : undefined;
    return el && el.isConnected ? el : null;
  };
  const rectOf = rect => ({ x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) });
  // innerWidth includes the scrollbar: its pixels cannot receive a page click.
  const viewportSize = () => ({ width: Math.min(innerWidth, document.documentElement?.clientWidth || innerWidth), height: Math.min(innerHeight, document.documentElement?.clientHeight || innerHeight) });
  const viewportPart = rect => {
    const { width, height } = viewportSize();
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top), right = Math.min(width, rect.right), bottom = Math.min(height, rect.bottom);
    return right > left && bottom > top ? { left, top, right, bottom } : null;
  };
  const styles = new WeakMap();
  const styleOf = el => { let style = styles.get(el); if (!style) { style = getComputedStyle(el); styles.set(el, style); } return style; };
  // JavaScript property/listener handlers are invisible to attribute selectors
  // (and may live in the page world). Include visual pointer controls without
  // evaluating page code. Only the pointer boundary is a candidate, not every
  // nested label/icon inheriting its cursor. These are hints, never permission
  // to bypass the normal visibility, hit-test or external-action policy.
  const pointerControl = el => {
    if (["html", "body", "script", "style", "link", "meta", "title"].includes(tagOf(el))) return false;
    if (styleOf(el).cursor !== "pointer") return false;
    const parent = flatParent(el);
    return (!parent || styleOf(parent).cursor !== "pointer") && !enclosing(el, STRONG);
  };
  // A translated fixed drawer cannot be revealed by scrolling the document. A fixed
  // child of a transformed/contained ancestor can, so do not classify that as closed.
  const outsideFixedPanel = el => {
    for (let node = el; node; node = flatParent(node)) {
      if (styleOf(node).position !== "fixed" || viewportPart(node.getBoundingClientRect())) continue;
      let viewportFixed = true;
      for (let parent = flatParent(node); parent; parent = flatParent(parent)) {
        const style = styleOf(parent);
        if (style.transform !== "none" || style.perspective !== "none" || style.filter !== "none" || (style.backdropFilter && style.backdropFilter !== "none") || /(?:layout|paint|strict|content)/.test(style.contain) || /(?:transform|perspective|filter)/.test(style.willChange) || style.contentVisibility === "auto") { viewportFixed = false; break; }
      }
      if (viewportFixed) return node;
    }
    return null;
  };
  const visibleRect = el => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (el.checkVisibility && !el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true, contentVisibilityAuto: true })) return null;
    for (let node = el; node; node = flatParent(node)) if (node.hasAttribute("inert")) return null;
    return rect;
  };
  const unavailable = el => {
    const target = `${refOf(el)} (${describe(el)})`, rect = visibleRect(el);
    if (!rect) return `${target} is hidden or inert; reveal it through the page controls, then take a snapshot`;
    const panel = outsideFixedPanel(el);
    if (panel) return `${target} is outside the viewport in a fixed-position panel (${describe(panel)}). Page scrolling cannot reveal it. Open the panel using a visible control, or wait for its opening animation, then take a fresh snapshot`;
    if (!viewportPart(rect)) return `${target} is still outside the viewport after scrolling; check whether its containing panel is closed or clipped, then take a snapshot`;
    return null;
  };
  const composedContains = (outer, inner) => { for (let node = inner; node; node = node.parentNode ?? node.host) if (node === outer) return true; return false; };
  const deepHit = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
    return hit;
  };
  const deepActive = () => { let el = document.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return el; };
  // Where the element a key reaches may lie beyond this world's sight: a frame holds the focus, or an element that can
  // host a closed shadow root (a custom element or one of these tags) has none open, so a focused field inside a closed
  // one would look like the host. Main then looks with DevTools (browser-sessions.js focusInside).
  const FRAME_OWNERS = new Set(["iframe", "frame", "object", "embed"]);
  const SHADOW_HOSTS = new Set(["article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "main", "nav", "p", "section", "span"]);
  const hiddenFocus = el => FRAME_OWNERS.has(tagOf(el)) ? "frame" : !el.shadowRoot && (tagOf(el).includes("-") || SHADOW_HOSTS.has(tagOf(el))) ? "shadow" : undefined;
  const describe = el => { const name = nameOf(el); return `${roleOf(el)}${name ? `: ${name}` : ""}`; };
  // Inputs that Enter or Space activates like a button. Enter on any other input, or on a select, submits its form
  // implicitly instead (Chromium's HTMLFormElement::SubmitImplicitly).
  const BUTTON_INPUTS = new Set(["submit", "image", "button", "reset", "color", "file"]);
  const submitButton = el => (tagOf(el) === "button" && el.type === "submit") || (tagOf(el) === "input" && (el.type === "submit" || el.type === "image"));
  /**
   * What Enter on a form field sends, as Chromium decides it (measured in Electron 44 for every input type and these
   * layouts). It clicks a submit button among the form's controls in tree order, image buttons and controls tied to
   * the form with form= included, so that button's formmethod and formaction apply. From a text input it is the first
   * submit button, and a disabled one sends nothing; without any, the form's only text input sends the form itself.
   * From any other input that is not a button, or from a list box, it is the first enabled one, and without one
   * nothing is sent. A drop-down select opens its list instead, except on macOS (args.selectEnterSubmits).
   * @returns {Element | HTMLFormElement | null} the button that is clicked, the form, or null when Enter sends nothing
   */
  const enterSubmitter = (el, form) => {
    const text = tagOf(el) === "input" && TEXT_INPUTS.has(el.type);
    if (tagOf(el) === "select" && !el.multiple && el.size <= 1 && !args.selectEnterSubmits) return null;
    // form.elements leaves image buttons out; the form's own tree holds every control tied to it.
    const controls = [...(form.getRootNode()?.querySelectorAll?.("button, input") ?? [])].filter(control => control.form === form);
    for (const control of controls) {
      if (!submitButton(control)) continue;
      // Only a disabled control is passed over: aria-disabled does not stop a button.
      if (!control.matches(":disabled")) return control;
      if (text) return null;
    }
    return text && controls.filter(control => tagOf(control) === "input" && TEXT_INPUTS.has(control.type)).length === 1 ? form : null;
  };
  // Values in password and other secret fields of this document, its open shadow roots and same-origin frames, taken
  // before the agent acts: main refuses any request to an external site that carries one (browser-sessions.js).
  const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z-]+)(?:\s|$)/i;
  const secretValues = () => {
    const values = new Set();
    let walked = 0;
    const visit = (root, depth) => {
      const walker = (root.ownerDocument ?? root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let node = walker.nextNode(); node && walked < 50000 && values.size < 20; node = walker.nextNode()) {
        walked++;
        if (tagOf(node) === "input" && (node.type === "password" || SECRET_AUTOCOMPLETE.test(node.getAttribute("autocomplete") ?? ""))) {
          const value = node.value;
          if (value && value.length >= 4 && value.length <= 500) values.add(value);
        }
        if (node.shadowRoot) visit(node.shadowRoot, depth);
        if (depth < 3 && (tagOf(node) === "iframe" || tagOf(node) === "frame")) { try { const inner = node.contentDocument; if (inner) visit(inner, depth + 1); } catch { /* Another origin. */ } }
      }
    };
    visit(document, 0);
    return [...values];
  };
  const factsOf = el => {
    const tag = tagOf(el), facts = { ref: refOf(el), tag, role: roleOf(el), name: nameOf(el) };
    if (tag === "input" || tag === "button") facts.type = String(el.type).toLowerCase();
    const value = tag === "button" ? clean(el.value) : valueOf(el);
    if (value) facts.value = value;
    const title = clean(el.getAttribute("title"));
    if (title) facts.title = title;
    const href = hrefOf(el);
    if (href) { facts.href = href; if (el.hasAttribute("download")) facts.download = true; }
    const autocomplete = clean(el.getAttribute("autocomplete"), 120).toLowerCase();
    if (autocomplete) facts.autocomplete = autocomplete;
    const fieldName = clean(el.getAttribute("name") || el.id, 80);
    if (fieldName) facts.fieldName = fieldName;
    const label = labelText(el);
    if (label) facts.label = label;
    const placeholder = clean(el.getAttribute("placeholder"));
    if (placeholder) facts.placeholder = placeholder;
    if (editable(el)) {
      facts.editable = true;
      // The server takes a click into an editing host for a click into a text field, unless it is or sits in a control.
      if (editingHost(el)) facts.editingHost = true;
      if (enclosing(el, CONTROL)) facts.inControl = true;
    }
    if (el.type === "checkbox" || el.type === "radio") facts.checked = el.checked;
    if (disabled(el)) facts.disabled = true;
    // A click anywhere inside a submit button sends its form, on an editable span in it too (measured): the button speaks for it.
    const submitter = tag === "button" || tag === "input" ? el : enclosing(el, "button") ?? el;
    const form = submitter.form ?? el.closest?.("form") ?? null;
    if (form) {
      // What it sends: a submit button its own submission; Enter in a field what the button Chromium clicks then sends.
      const field = tagOf(submitter) === "select" || (tagOf(submitter) === "input" && !BUTTON_INPUTS.has(submitter.type));
      const via = field ? enterSubmitter(submitter, form) : submitButton(submitter) ? submitter : null;
      const button = via && via !== form ? via : null;
      facts.form = { method: String(button?.hasAttribute("formmethod") ? button.formMethod : form.method).toLowerCase(),
        action: String(button?.hasAttribute("formaction") ? button.formAction : form.action).slice(0, 500),
        hasPassword: [...form.elements].some(control => tagOf(control) === "input" && control.type === "password") };
      facts.submits = Boolean(via);
    }
    return facts;
  };

  switch (command) {
    case "ping": return 1;
    case "invalidateRefs": {
      S.ids = new WeakMap(); S.refs.clear();
      return { next: S.next };
    }
    case "snapshot": {
      const filter = String(args.filter ?? "").toLowerCase(), maxElements = args.maxElements ?? 200, maxText = args.maxText ?? 20000;
      const vw = innerWidth, vh = innerHeight, candidates = [];
      let walked = 0;
      const walk = root => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let node = walker.nextNode(); node && walked < 50000 && candidates.length < 5000; node = walker.nextNode()) {
          walked++;
          if (node.matches(STRONG) || (node.hasAttribute("tabindex") && node.tabIndex >= 0) || pointerControl(node)) candidates.push(node);
          if (node.shadowRoot) walk(node.shadowRoot);
        }
      };
      walk(document);
      const seen = [];
      for (const [index, el] of candidates.entries()) {
        const rect = visibleRect(el);
        if (rect && !outsideFixedPanel(el)) seen.push({ el, rect, index, inViewport: Boolean(viewportPart(rect)) });
      }
      const matching = filter ? seen.filter(({ el }) => [nameOf(el), valueOf(el), hrefOf(el), roleOf(el)].some(value => value && String(value).toLowerCase().includes(filter))) : seen;
      const chosen = [...matching].sort((a, b) => Number(b.inViewport) - Number(a.inViewport) || a.index - b.index).slice(0, maxElements);
      const elements = chosen.map(({ el, rect, inViewport }) => {
        const tag = tagOf(el), item = { ref: refOf(el), role: roleOf(el), name: nameOf(el), tag, inViewport, rect: rectOf(rect) };
        if (tag === "input" || tag === "button") item.type = String(el.type).toLowerCase();
        const value = valueOf(el);
        if (value !== undefined && (value !== "" || editable(el))) item.value = value;
        const ariaChecked = el.getAttribute("aria-checked");
        if (el.type === "checkbox" || el.type === "radio") item.checked = el.checked;
        else if (ariaChecked === "true" || ariaChecked === "false" || ariaChecked === "mixed") item.checked = ariaChecked === "true";
        if (disabled(el)) item.disabled = true;
        const expanded = el.getAttribute("aria-expanded");
        if (expanded === "true" || expanded === "false") item.expanded = expanded === "true";
        else if (tag === "summary" && tagOf(el.parentElement ?? el) === "details") item.expanded = el.parentElement.open;
        if (el.getAttribute("aria-selected") === "true") item.selected = true;
        const href = hrefOf(el);
        if (href) item.href = href;
        if (tag === "canvas") { item.canvasWidth = el.width; item.canvasHeight = el.height; }
        return item;
      });
      let text = maxText > 0 ? (document.body ?? document.documentElement)?.innerText ?? "" : "";
      if (filter) text = text.split("\n").filter(line => line.toLowerCase().includes(filter)).join("\n");
      const canvases = seen.filter(({ el }) => tagOf(el) === "canvas").slice(0, 20).map(({ el, rect }) => ({ ref: refOf(el), width: el.width, height: el.height, rect: rectOf(rect) }));
      const root = document.documentElement;
      return { viewport: { width: vw, height: vh }, scroll: { x: Math.round(scrollX), y: Math.round(scrollY), width: Math.max(root?.scrollWidth ?? 0, document.body?.scrollWidth ?? 0), height: Math.max(root?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0) },
        elements, total: matching.length, text: text.slice(0, maxText), textTruncated: text.length > maxText, moduleScripts: document.querySelectorAll("script[type=module]").length, canvases, title: document.title, next: S.next };
    }
    // An element named by a CSS selector instead of a ref gets its ref here, under the rule a check's step follows
    // (electron/html-verifier-probe.js): the selector names exactly one element.
    case "locate": {
      const selector = clean(args.selector, 120);
      let found;
      try { found = document.querySelectorAll(String(args.selector)); } catch { return { error: `selector ${selector} is not valid CSS`, next: S.next }; }
      if (found.length !== 1) return { next: S.next, error: found.length ? `selector ${selector} matches ${found.length} elements; it must match exactly one`
        : `selector ${selector} matches no element on the current page; take a snapshot, or wait if it appears later` };
      return { ref: refOf(found[0]), next: S.next };
    }
    case "resolve": {
      const el = lookup(args.ref);
      if (!el) return { error: `ref ${clean(args.ref, 12)} is not on the current page; take a snapshot` };
      if (args.scroll) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const facts = factsOf(el), result = { facts, next: S.next, ...(args.secrets ? { secrets: secretValues() } : {}) };
      if (!args.hitTest) return result;
      const error = unavailable(el);
      if (error) return { ...result, error };
      // Aim at the visible intersection, not a clamped offscreen centre or scrollbar.
      const part = viewportPart(el.getBoundingClientRect());
      const minX = Math.ceil(part.left), maxX = Math.ceil(part.right) - 1, minY = Math.ceil(part.top), maxY = Math.ceil(part.bottom) - 1;
      if (maxX < minX || maxY < minY) return { ...result, error: `${facts.ref} (${describe(el)}) has no visible pixel to click` };
      const x = Math.min(maxX, Math.max(minX, Math.round((part.left + part.right) / 2))), y = Math.min(maxY, Math.max(minY, Math.round((part.top + part.bottom) / 2)));
      const hit = deepHit(x, y);
      const label = hit?.closest?.("label");
      if (!hit) return { ...result, error: `${facts.ref} (${describe(el)}) has no clickable page surface at its visible position; take a snapshot and check its containing panel` };
      if (!(composedContains(el, hit) || label?.control === el)) result.covered = describe(hit);
      result.point = { x: Math.round(x), y: Math.round(y) };
      return result;
    }
    case "active": {
      const el = deepActive(), secrets = args.secrets ? { secrets: secretValues() } : {}, hidden = el ? hiddenFocus(el) : undefined;
      if (!el || el === document.body || el === document.documentElement) return { facts: { ref: "", tag: "body", role: "document", name: clean(document.title) }, next: S.next, ...secrets, ...(hidden ? { hidden } : {}) };
      return { facts: factsOf(el), next: S.next, ...secrets, ...(hidden ? { hidden } : {}) };
    }
    // The element main reached through DevTools (args.element: inside a closed shadow root or a frame), in a DevTools
    // isolated world: its facts without a ref (no snapshot lists it) and, when asked, the secret values of its document
    // and its own, so a password typed there key by key never reaches an external site either.
    case "describe": {
      const el = args.element, home = el?.ownerDocument ?? document;
      const found = args.secrets ? secretValues() : [];
      if (el?.nodeType !== 1 || el === home.body || el === home.documentElement) return { facts: { ref: "", tag: "body", role: "document", name: clean(home.title) }, ...(found.length ? { secrets: found } : {}) };
      if (args.secrets && tagOf(el) === "input" && (el.type === "password" || SECRET_AUTOCOMPLETE.test(el.getAttribute("autocomplete") ?? "")) && el.value.length >= 4 && el.value.length <= 500) found.push(el.value);
      return { facts: { ...factsOf(el), ref: "" }, ...(found.length ? { secrets: found } : {}) };
    }
    case "prepareFill": {
      const el = lookup(args.ref);
      if (!el) return { error: `ref ${clean(args.ref, 12)} is not on the current page; take a snapshot` };
      const text = String(args.value ?? ""), tag = tagOf(el);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const fire = () => { el.dispatchEvent(new Event("input", { bubbles: true, composed: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
      // Offscreen pages cannot open native popups: a select is set here, by label or value.
      if (tag === "select") {
        const wanted = text.trim().toLowerCase(), options = [...el.options], label = option => clean(option.label || option.text, 500).toLowerCase();
        const option = options.find(item => item.value === text) ?? options.find(item => label(item) === wanted) ?? (wanted ? options.find(item => label(item).includes(wanted)) : undefined);
        if (!option) return { error: `no option '${clean(text, 60)}' in ${args.ref}; options: ${options.slice(0, 20).map(item => clean(item.label || item.text, 40)).join(", ")}` };
        if (option.disabled) return { error: `option '${clean(option.label || option.text, 60)}' in ${args.ref} is disabled` };
        el.focus();
        if (el.multiple) option.selected = true; else el.selectedIndex = option.index;
        fire();
        return { done: true };
      }
      if (tag === "input" && VALUE_INPUTS.has(el.type)) {
        el.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
        fire();
        if (text && el.value === "") return { error: `${args.ref} (${el.type} input) did not accept '${clean(text, 40)}'; use the value format it expects, e.g. 2026-09-30 or #3366ff` };
        return { done: true };
      }
      if (tag === "input" && (el.type === "checkbox" || el.type === "radio")) return { error: `${args.ref} is a ${el.type}; use click to change it` };
      if (!editable(el)) return { error: `${args.ref} (${describe(el)}) does not take text; use click` };
      el.focus();
      if (el.isContentEditable) { const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); }
      else { try { el.select(); } catch { /* Some input types have no selection: the value is replaced anyway. */ } }
      return { done: false, focused: composedContains(el, deepActive() ?? document.body) };
    }
    // focus: the keyboard focus goes to the element, as a check's focus step puts it there; nothing is clicked or typed.
    case "focus": {
      const el = lookup(args.ref);
      if (!el) return { error: `ref ${clean(args.ref, 12)} is not on the current page; take a snapshot` };
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      el.focus();
      return { focused: composedContains(el, deepActive() ?? document.body) };
    }
    case "scrollTo": {
      const el = lookup(args.ref);
      if (!el) return { error: `ref ${clean(args.ref, 12)} is not on the current page; take a snapshot` };
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const error = unavailable(el);
      if (error) return { error };
      return { ok: true };
    }
    // The document's first paint was presented: Chromium drops trusted input before it (browser-sessions.js firstPaint).
    case "painted": return { painted: performance.getEntriesByType("paint").length > 0 };
    // Where the page is scrolled along the chain a wheel at (x, y) scrolls: a change says the last wheel arrived (browser-sessions.js scroll).
    case "scrollMark": {
      const parts = [scrollX, scrollY];
      for (let el = document.elementFromPoint(args.x, args.y), depth = 0; el && depth < 200; el = el.parentElement ?? el.getRootNode()?.host ?? null, depth++) parts.push(el.scrollLeft, el.scrollTop);
      return { mark: parts.join(",") };
    }
    // wait_for: is any element matching the selector visible yet? Any one, as in a check's wait_for step.
    case "hasVisible": {
      try { return { found: [...document.querySelectorAll(String(args.selector))].some(el => Boolean(visibleRect(el))) }; }
      catch { return { error: `selector ${clean(args.selector, 120)} is not valid CSS` }; }
    }
    case "hasText": return { found: ((document.body ?? document.documentElement)?.innerText ?? "").toLowerCase().includes(String(args.text).toLowerCase()) };
    case "quiet": return new Promise(resolve => {
      // Settled: no DOM mutation and no scrolling for quietMs, or capMs at most.
      const started = performance.now();
      let timer = 0, cap = 0;
      const finish = () => { observer.disconnect(); removeEventListener("scroll", poke, true); clearTimeout(timer); clearTimeout(cap); resolve(Math.round(performance.now() - started)); };
      const poke = () => { clearTimeout(timer); timer = setTimeout(finish, args.quietMs); };
      const observer = new MutationObserver(poke);
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      addEventListener("scroll", poke, true);
      poke();
      cap = setTimeout(finish, args.capMs);
    });
    default: return { error: `unknown page command ${command}` };
  }
}

// The page agent with FILL_INPUT_TYPES bound: one definition for the tool and for a browser check.
const PAGE_AGENT = `((command, args) => (${pageAgent.toString()})(command, args, ${JSON.stringify(FILL_INPUT_TYPES)}))`;
/** Source for executeJavaScriptInIsolatedWorld. */
export const pageScript = (command, args = {}) => `${PAGE_AGENT}(${JSON.stringify(command)}, ${JSON.stringify(args)})`;
/**
 * For DevTools in a DevTools isolated world (browser-sessions.js focusInside): the focused element of a document and of a
 * shadow root (`this`) through the open shadow roots below it, and pageAgent's describe for the element (`this`) found.
 */
export const DEEP_ACTIVE = "(() => { let el = document.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return el; })()";
export const ACTIVE_IN_ROOT = "function () { let el = this.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return el; }";
export const DESCRIBE_ELEMENT = `function (secrets) { return ${PAGE_AGENT}("describe", { element: this, secrets: secrets === true }); }`;

/**
 * Main-world guard injected before any page script (CDP addScriptToEvaluateOnNewDocument),
 * in the page and in every frame that runs in another process (browser-sessions.js
 * attaches each): print() and the File System Access pickers open native dialogs
 * on the user's desktop even from an offscreen window, so the page never gets
 * them. The Blink features are also switched off in webPreferences; this covers
 * iframes created later and a feature name that changed. A colour input's picker
 * is cancelled however the page activates it (a click, its label, Space or
 * Enter, click(), dispatchEvent or showPicker()): the agent sets colours with
 * type. Everything it relies on is taken before any page script can change it.
 */
export const NO_NATIVE_DIALOGS = `(() => {
  const noPrint = function print() {};
  const lock = win => {
    try { Object.defineProperty(win, "print", { value: noPrint, writable: false, configurable: false }); } catch {}
    // Deleted, not set to undefined: libraries test "showOpenFilePicker" in self and would then call it.
    for (const name of ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"]) { try { delete win[name]; } catch {} }
  };
  lock(window);
  const frame = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
  if (frame?.get) Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", { ...frame, get() { const win = frame.get.call(this); if (win) lock(win); return win; } });
  const apply = Reflect.apply, uncurry = fn => Function.prototype.call.bind(fn);
  const inputType = uncurry(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "type").get);
  const labelControl = uncurry(Object.getOwnPropertyDescriptor(HTMLLabelElement.prototype, "control").get);
  const eventType = uncurry(Object.getOwnPropertyDescriptor(Event.prototype, "type").get);
  const composedPath = uncurry(Event.prototype.composedPath), preventDefault = uncurry(Event.prototype.preventDefault);
  // Brand checks through the original getters: a page cannot disguise a colour input or its label.
  const colour = node => {
    try { return inputType(node) === "color"; } catch {}
    try { const control = labelControl(node); return Boolean(control) && inputType(control) === "color"; } catch {}
    return false;
  };
  addEventListener("click", event => { try { if (colour(composedPath(event)[0])) preventDefault(event); } catch {} }, true);
  const wrap = (proto, name, guard, refused) => {
    const original = proto[name];
    if (typeof original === "function") Object.defineProperty(proto, name, { value: { [name](...args) { return guard(this, args) ? refused : apply(original, this, args); } }[name], writable: true, enumerable: true, configurable: true });
  };
  // A detached input or one inside a shadow root never reaches the window listener.
  wrap(HTMLElement.prototype, "click", target => colour(target), undefined);
  wrap(EventTarget.prototype, "dispatchEvent", (target, [event]) => { try { return eventType(event) === "click" && colour(target); } catch { return false; } }, false);
  const picker = HTMLInputElement.prototype.showPicker;
  if (typeof picker === "function") Object.defineProperty(HTMLInputElement.prototype, "showPicker", { value: function showPicker() { if (colour(this)) throw new DOMException("Colour pickers do not open in this browser.", "NotSupportedError"); return apply(picker, this, arguments); }, writable: true, enumerable: true, configurable: true });
})();`;

const NAMED_KEYS = {
  enter: ["Enter", "\r"], return: ["Enter", "\r"], numpadenter: ["Enter", "\r"], tab: ["Tab"], escape: ["Escape"], esc: ["Escape"],
  space: ["Space", " "], spacebar: ["Space", " "], backspace: ["Backspace"], delete: ["Delete"], del: ["Delete"], insert: ["Insert"],
  arrowup: ["Up"], up: ["Up"], arrowdown: ["Down"], down: ["Down"], arrowleft: ["Left"], left: ["Left"], arrowright: ["Right"], right: ["Right"],
  home: ["Home"], end: ["End"], pageup: ["PageUp"], pagedown: ["PageDown"],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`f${index + 1}`, [`F${index + 1}`]])),
};
const MODIFIERS = { control: "control", ctrl: "control", shift: "shift", alt: "alt", option: "alt", meta: "meta", cmd: "meta", command: "meta", super: "meta", win: "meta" };
// Sent alone, a carriage return is Return to Chromium (it submits forms) and a tab is Tab; a line feed is meant as
// Enter. They are pressed as those keys, so main and the server's classes (lib/integrations/browserPolicy.ts) read them alike.
const CONTROL_KEYS = { "\r": "enter", "\n": "enter", "\r\n": "enter", "\t": "tab" };
// Other control, format and separator characters are no key anyone means, and some reach Chromium as named keys
// (backspace, escape, delete): refused.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Z}]/u;

/**
 * "Control+Shift+ArrowDown" → { keyCode, char, modifiers } for sendInputEvent.
 * char is the text a keypress carries (Enter submits forms through it); keys
 * with Control, Alt or Meta type nothing. The server classifies keys through
 * this same parse.
 * @param {string} key
 * @returns {{ name: string, keyCode: string, char?: string, modifiers: string[] }}
 */
export function parseKey(key) {
  if (typeof key !== "string" || !key || key.length > 40) throw new Error("A key such as Enter, Tab, Escape, ArrowDown or Control+A is required.");
  const parts = key === " " ? [" "] : key.split("+");
  let name = parts.pop();
  if (name === "" && key.endsWith("+")) { name = "+"; parts.pop(); }
  const modifiers = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part.trim().toLowerCase()];
    if (!modifier) throw new Error(`Unknown modifier ${shownKey(part.trim())} in ${shownKey(key)}; use Control, Shift, Alt or Meta.`);
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  const typing = !modifiers.some(modifier => modifier !== "shift");
  // A lone space is Space; blanks around a name are not part of it.
  const lower = CONTROL_KEYS[name] ?? (name === " " ? "space" : name.trim().toLowerCase());
  if (NAMED_KEYS[lower]) { const [keyCode, char] = NAMED_KEYS[lower]; return { name: keyCode, keyCode, ...(char && typing ? { char } : {}), modifiers }; }
  const bare = name.trim();
  if ([...bare].length === 1 && !INVISIBLE.test(bare)) return { name: bare, keyCode: bare, ...(typing ? { char: modifiers.includes("shift") ? bare.toUpperCase() : bare } : {}), modifiers };
  throw new Error(`Unknown key ${shownKey(name)}; use Enter, Tab, Escape, Space, Backspace, Delete, arrows, Home, End, PageUp, PageDown, F1-F12 or one character.`);
}

const invisible = text => INVISIBLE.test(text.replace(/ /g, ""));
/** Part of a key for an error message: as written, or quoted with invisible characters as \u escapes (a tab, a no-break space). */
const shownKey = text => {
  const cut = text.slice(0, 20);
  return invisible(cut) || !cut.trim() ? `'${cut.replace(/[\p{Cc}\p{Cf}\p{Z}]/gu, char => (char === " " ? char : `\\u${char.codePointAt(0).toString(16).padStart(4, "0")}`))}'` : cut;
};

/**
 * A key for summaries and the approval card: as the model wrote it, or as parseKey reads it when it holds a control
 * or another invisible character, so a carriage return reads "Enter" and "Shift+\r" reads "Shift+Enter".
 */
export function keyLabel(key) {
  const text = String(key ?? "");
  if (!invisible(text)) return text;
  try {
    const { name, modifiers } = parseKey(text);
    return [...modifiers.map(modifier => modifier[0].toUpperCase() + modifier.slice(1)), name].join("+");
  } catch { return shownKey(text); }
}

/** Copy, cut and paste would read or overwrite this computer's clipboard. */
export function clipboardShortcut({ name, modifiers }) {
  const key = name.toLowerCase();
  return (modifiers.some(modifier => modifier === "control" || modifier === "meta") && ["c", "x", "v", "insert"].includes(key)) || (modifiers.includes("shift") && ["insert", "delete"].includes(key));
}

export const CLIPBOARD_REFUSAL = "clipboard shortcuts are not available: they would read or overwrite this computer's clipboard";
/** e3 (button: Save), or the page for a key pressed with nothing focused. */
export const describeTarget = facts => `${facts.ref || "the page"} (${facts.role}${facts.name ? `: ${facts.name}` : ""})`;
// Inputs whose value fill sets at once, as pageAgent's prepareFill does (FILL_INPUT_TYPES.set).
const VALUE_TYPES = new Set(FILL_INPUT_TYPES.set);
// Single-line text inputs (FILL_INPUT_TYPES.typed). A line feed inserted into one submits its form, as Enter would
// (measured: Chromium submits implicitly on a typed "\n"), and any other line break is dropped from the value.
const SINGLE_LINE = new Set(FILL_INPUT_TYPES.typed);

/**
 * Why main does not act on a target, from its facts, the hit test (error,
 * covered), the parsed key and the value to fill in. Main gives the same answer when
 * the server only inspects the target as when it acts, so nobody is asked to
 * approve a click that cannot happen.
 * @param {"click" | "fill" | "select" | "focus" | "press"} action @param {Record<string, any>} facts
 * @param {{ error?: string, covered?: string, key?: { name: string, modifiers: string[] }, value?: string }=} target
 * @returns {string | undefined}
 */
export function actionRefusal(action, facts, { error, covered, key, value } = {}) {
  const what = describeTarget(facts), colour = facts.tag === "input" && facts.type === "color";
  const picker = `${what} is a colour picker, which cannot open here; use fill with a value such as #3366ff`;
  // Space or Enter on a colour input would open its picker, as a click would.
  const activates = Boolean(key) && (key.name === "Enter" || key.name === "Space");
  if (action === "click") {
    if (error) return error;
    if (facts.tag === "input" && facts.type === "file") return `${what} is a file input; uploads are out of scope`;
    if (facts.download) return `${what} downloads a file; downloads are out of scope`;
    if (facts.disabled) return `${what} is disabled`;
    if (facts.tag === "select") return `${what} is a select; use select with the option's label or value`;
    if (colour) return picker;
    if (covered) return `${what} is covered by ${covered}; scroll it into view or close what covers it`;
    return undefined;
  }
  if (action === "focus") return facts.disabled ? `${what} is disabled` : undefined;
  // One word, one meaning, as in a browser check: select chooses an option of a list, fill puts a value into a field.
  if (action === "select") {
    if (facts.disabled) return `${what} is disabled`;
    return facts.tag === "select" ? undefined : `${what} is not a list of options (a select element); use fill for a field or click for another control`;
  }
  if (action === "fill") {
    if (facts.disabled) return `${what} is disabled`;
    if (facts.tag === "select") return `${what} is a select; use select with the option's label or value`;
    if (facts.tag === "input" && facts.type === "file") return `${what} is a file input; uploads are out of scope`;
    if (facts.tag === "input" && (facts.type === "checkbox" || facts.type === "radio")) return `${facts.ref} is a ${facts.type}; use click to change it`;
    if (!facts.editable && !(facts.tag === "input" && VALUE_TYPES.has(facts.type))) return `${what} does not take text; use click`;
    // Typing never sends a form: only a key does, and the server classifies the key.
    if (facts.tag === "input" && SINGLE_LINE.has(facts.type ?? "text") && /[\r\n]/.test(value ?? "")) return `${what} is a single-line field and takes no line breaks; fill it without them, and add key Enter to press Enter`;
    if (key && clipboardShortcut(key)) return CLIPBOARD_REFUSAL;
    if (colour && activates) return `${picker}, without a key`;
    return undefined;
  }
  if (key && clipboardShortcut(key)) return CLIPBOARD_REFUSAL;
  return colour && activates ? picker : undefined;
}

/** rawKeyDown, the character (if any) and keyUp, as Chromium receives a real key press. */
export function keyEvents(parsed) {
  const base = { keyCode: parsed.keyCode, modifiers: parsed.modifiers };
  return [{ type: "keyDown", ...base }, ...(parsed.char ? [{ type: "char", keyCode: parsed.char, modifiers: parsed.modifiers }] : []), { type: "keyUp", ...base }];
}

const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;
/**
 * Luminance statistics of one viewport rectangle (CSS pixels) in 32-bit
 * bitmaps (NativeImage.toBitmap), every 4th pixel in both directions. blank:
 * stdev under 3 (one flat colour); changed: mean absolute difference between
 * the two captures over 1.
 * @param {Buffer} first @param {Buffer | undefined} second
 * @param {{width:number,height:number}} size bitmap size in pixels
 * @param {{width:number,height:number}} viewport CSS pixels
 * @param {{x:number,y:number,width:number,height:number}} rect CSS pixels
 */
export function canvasStats(first, second, size, viewport, rect) {
  const sx = size.width / Math.max(1, viewport.width), sy = size.height / Math.max(1, viewport.height);
  const x0 = Math.max(0, Math.floor(rect.x * sx)), x1 = Math.min(size.width, Math.ceil((rect.x + rect.width) * sx));
  const y0 = Math.max(0, Math.floor(rect.y * sy)), y1 = Math.min(size.height, Math.ceil((rect.y + rect.height) * sy));
  // Rows may be padded: the stride comes from the buffer, not from the width.
  const stride = Math.floor(first.length / Math.max(1, size.height));
  if (x1 - x0 < 1 || y1 - y0 < 1 || stride < size.width * 4) return { visible: false };
  const pair = second && second.length === first.length ? second : undefined;
  let count = 0, sum = 0, squares = 0, difference = 0;
  for (let y = y0; y < y1; y += 4) {
    for (let x = x0; x < x1; x += 4) {
      const index = y * stride + x * 4;
      const luminance = 0.114 * first[index] + 0.587 * first[index + 1] + 0.299 * first[index + 2];
      sum += luminance; squares += luminance * luminance; count++;
      if (pair) difference += Math.abs(luminance - (0.114 * pair[index] + 0.587 * pair[index + 1] + 0.299 * pair[index + 2]));
    }
  }
  const mean = sum / count, stdev = Math.sqrt(Math.max(0, squares / count - mean * mean));
  return { visible: true, stdev: round(stdev, 1), blank: stdev < 3, ...(pair ? { diff: round(difference / count, 2), changed: difference / count > 1 } : {}) };
}

/**
 * A session's idle close (browser-sessions.js): armed when an action ends, off while one runs, and held while the
 * server waits for the user's decision on a held request, so an approval given after the idle time still finds the
 * request waiting and the page the user saw, its typed fields and cart. The clock starts again when the last hold
 * lets go. A stopped clock never fires.
 * @param {number} ms @param {() => void} onIdle
 * @param {{ setTimeout: (callback: () => void, ms: number) => unknown, clearTimeout: (timer: any) => void }=} timers
 */
export function idleClock(ms, onIdle, timers = globalThis) {
  let timer, holds = 0, running = false, stopped = false;
  const disarm = () => { if (timer !== undefined) timers.clearTimeout(timer); timer = undefined; };
  const arm = () => { disarm(); if (!holds && !running && !stopped) timer = timers.setTimeout(() => { timer = undefined; onIdle(); }, ms); };
  return {
    /** An action starts. */
    busy() { running = true; disarm(); },
    /** An action ended: the clock starts, unless the session is held. */
    idle() { running = false; arm(); },
    /** No idle close until the returned function is called; calling it again does nothing. */
    hold() {
      holds++; disarm();
      let released = false;
      return () => { if (released) return; released = true; holds--; arm(); };
    },
    stop() { stopped = true; disarm(); },
    get held() { return holds > 0; },
  };
}

/**
 * The live view's frames (browser-sessions.js, app/BrowserView.tsx): kept only while a viewer polls for them. Each poll
 * (`watch`) renews a lease of leaseMs; paints in that time keep the newest frame, encoded at most once per intervalMs,
 * the last paint of a burst included, so the page as an action left it always shows. Without a lease a paint is dropped
 * unencoded, and when the lease lapses the kept frame goes too: nothing is kept for nobody. `next` numbers frames; main
 * shares one counter across sessions, so a viewer's `after` never hides the first frames of a newer session. Frames
 * live in memory only; nothing writes them anywhere or gives them to the model.
 * @param {{ encode: (image: any) => ({ jpeg: Buffer, width: number, height: number } & Record<string, unknown>) | null, next: () => number,
 *   intervalMs?: number, leaseMs?: number, onWatch?: () => void, onLapse?: () => void, now?: () => number,
 *   timers?: { setTimeout: (callback: () => void, ms: number) => unknown, clearTimeout: (timer: any) => void } }} options
 */
export function frameLease({ encode, next, intervalMs = 250, leaseMs = 3000, onWatch, onLapse, now = Date.now, timers = globalThis }) {
  let until = 0, frame = null, last = -Infinity, waiting = null, flushTimer, lapseTimer, stopped = false;
  const watched = () => !stopped && now() < until;
  const clearFlush = () => { if (flushTimer !== undefined) timers.clearTimeout(flushTimer); flushTimer = undefined; };
  const flush = () => {
    flushTimer = undefined;
    const image = waiting;
    waiting = null;
    if (!image || !watched()) return;
    last = now();
    const encoded = encode(image);
    if (encoded) frame = { ...encoded, seq: next() };
  };
  const lapse = () => {
    lapseTimer = undefined;
    if (stopped) return;
    if (now() < until) { lapseTimer = timers.setTimeout(lapse, until - now()); return; }
    clearFlush(); waiting = null; frame = null;
    onLapse?.();
  };
  return {
    /** A viewer asks for a frame newer than `after`: the lease is renewed, and the kept frame comes back when it is newer. */
    watch(after = 0) {
      if (stopped) return null;
      const fresh = !watched();
      until = now() + leaseMs;
      if (lapseTimer === undefined) lapseTimer = timers.setTimeout(lapse, leaseMs);
      if (fresh) onWatch?.();
      return frame && frame.seq > after ? frame : null;
    },
    /** The page painted: kept for encoding only while a viewer holds the lease. */
    paint(image) {
      if (!watched()) return;
      waiting = image;
      if (flushTimer !== undefined) return;
      const wait = last + intervalMs - now();
      if (wait <= 0) flush(); else flushTimer = timers.setTimeout(flush, wait);
    },
    get watched() { return watched(); },
    /** The kept frame's number, 0 without one. */
    get seq() { return frame?.seq ?? 0; },
    stop() {
      stopped = true; clearFlush(); waiting = null; frame = null;
      if (lapseTimer !== undefined) timers.clearTimeout(lapseTimer);
      lapseTimer = undefined;
    },
  };
}

/** Electron's default user agent names Electron and the app; sites see a plain Chrome of the same version. */
export function browserUserAgent(defaultAgent, chromeVersion) {
  const platform = /\(([^)]*)\)/.exec(String(defaultAgent ?? ""))?.[1] ?? "Windows NT 10.0; Win64; x64";
  const major = String(chromeVersion ?? "").split(".")[0] || "0";
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** What must not change between an approval and the click: identity, target, form and whether it is a text field, not position or typed value. */
export function fingerprint(facts) {
  const button = facts.tag === "button" || ["submit", "button", "reset", "image"].includes(facts.type ?? "");
  const stable = [facts.ref, facts.tag, facts.role, facts.name, facts.type ?? "", facts.href ?? "", Boolean(facts.download), facts.form ? [facts.form.method, facts.form.action, facts.form.hasPassword] : null,
    Boolean(facts.disabled), Boolean(facts.submits), button ? facts.value ?? "" : "", Boolean(facts.editable), Boolean(facts.editingHost), Boolean(facts.inControl), facts.inside ?? "", facts.opaque ?? ""];
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex").slice(0, 32);
}
