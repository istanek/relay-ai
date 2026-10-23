/** Application-owned probe installed before page scripts. It observes the page;
 * assertions never contain executable JavaScript supplied by a model. */
export function browserProbeSource(key, assertions = []) {
  return `(${installProbe.toString()})(${JSON.stringify(key)},${JSON.stringify(assertions)})`;
}

function installProbe(key, requestedChecks) {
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
  const style = window.getComputedStyle.bind(window), now = performance.now.bind(performance);
  const getContext = HTMLCanvasElement.prototype.getContext;
  const visible = element => {
    const box = rect.call(element);
    if (box.width <= 0 || box.height <= 0) return false;
    for (let node = element; node instanceof Element; node = node.parentElement) {
      const css = style(node);
      if (css.display === "none" || ["hidden", "collapse"].includes(css.visibility) || Number(css.opacity) === 0) return false;
    }
    return true;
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
  // The page can read observations, but cannot replace the observer or write its private draw records.
  Object.defineProperty(window, key, { value: inspect, writable: false, configurable: false });
}

/** Compare fixed observations, not model prose or screenshots affected only by CSS animation. */
export function assessBrowserAssertions(assertions, before, after) {
  return assertions.map((assertion, index) => {
    const first = before[index], last = after[index], minCount = assertion.minCount ?? 1;
    const problems = [];
    if (!last || last.error) problems.push(last?.error || "Browser observations unavailable");
    if ((last?.matched ?? 0) < minCount) problems.push(`Expected at least ${minCount} matches, observed ${last?.matched ?? 0}`);
    if ((last?.matched ?? 0) > 32) problems.push("Selector matches more than the bounded 32 elements; narrow it");
    for (const [i, element] of (last?.elements ?? []).entries()) {
      if (!element.visible) problems.push(`Element ${i + 1} has no visible layout`);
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
