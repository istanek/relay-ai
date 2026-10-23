const MAX_FRAME = 2_000_000;
const keyCodes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Up: 38, Down: 40, Left: 37, Right: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35 };
const error = code => Object.assign(new Error(code), { code });
const PAIRING_STORAGE_KEY = 'relayPairing';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();
function base64url(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function secretBytes(value) {
  if (typeof value !== 'string' || !tokenPattern.test(value)) return null;
  try {
    const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='), character => character.charCodeAt(0));
    return bytes.length === 32 && base64url(bytes) === value ? bytes : null;
  } catch { return null; }
}
function concat(...values) {
  const result = new Uint8Array(values.reduce((length, value) => length + value.length, 0));
  let offset = 0; for (const value of values) { result.set(value, offset); offset += value.length; }
  return result;
}

function storedPairing(value) {
  if (value?.version !== 1 || typeof value.endpoint !== 'string' || !secretBytes(value.trustToken)) return null;
  const match = /^http:\/\/127\.0\.0\.1:(\d{4,5})$/.exec(value.endpoint);
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) return null;
  // Persist only a browser credential and local address, never page/session data.
  return { version: 1, endpoint: value.endpoint, trustToken: value.trustToken, automatic: value.automatic === true };
}

// Only fixed application messages may reach the popup. Browser/network errors
// may contain private URLs, pairing codes or other untrusted diagnostic text.
export function connectionErrorMessage(cause) {
  switch (cause?.code) {
    case 'unsupported_page': return 'Open a normal website in Chrome, then ask Relay to read it. Chrome settings, the extensions page, new tabs, local files and localhost cannot be read.';
    case 'invalid_code': return 'Copy the complete pairing code from Pair Chrome browser in Relay, then paste it here.';
    case 'unsupported_viewport': return 'Reset pinch zoom on this page, then try connecting again.';
    case 'target_changed': return 'The page changed while connecting. Wait for it to finish loading, then try again.';
    case 'connection_failed': return 'Relay did not accept the request. For first pairing, keep Pair Chrome browser open in the updated Relay app and use its current code.';
    case 'reconnect_failed': return 'Relay could not reconnect this paired browser. Keep Relay running and ask it to read the current page again.';
    case 'pairing_required': return 'Pair this browser once using the code from Pair Chrome browser in Relay.';
    case 'storage_unavailable': return 'Chrome could not save the pairing. Check extension storage access, then try pairing again.';
    case 'storage_timeout': return 'Chrome did not finish accessing its saved pairing. Reload the Relay extension in chrome://extensions, then try again.';
    case 'disconnected': return 'The connection request was canceled. Try again from Relay when you are ready.';
    case 'operation_timeout': return 'Chrome did not respond in time. Wait for the page to finish loading, then try again.';
    case 'pairing_timeout': return 'Chrome did not finish connecting in time. Try again; if it keeps waiting, reload the Relay extension in chrome://extensions.';
    case 'forget_unconfirmed': return 'Pairing removed from this browser. Relay did not confirm it, so it may still list this browser: in Relay, choose Share screen > Forget paired browsers.';
    default: return 'Could not connect to Relay. Keep the updated Relay app running. For first pairing, use its Pair Chrome browser code; no website needs to be open.';
  }
}

export function allowedPage(value) {
  try {
    const url = new URL(value), host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || /(?:^|\.)localhost\.?$/.test(host) || host === '::1' || host === '::' || host === '0.0.0.0'
      || /^127\./.test(host) || /^::ffff:(?:127\.|7f[0-9a-f]{2}:)/.test(host)) return false;
    return true;
  } catch { return false; }
}
export function parsePairCode(code) {
  const match = /^(\d{4,5})\.([a-f0-9]{32})$/.exec(String(code).trim());
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) throw error('invalid_code');
  return { code: match[0], endpoint: `http://127.0.0.1:${match[1]}` };
}
function cleanAction(value) {
  if (!value || !['click', 'scroll', 'fill', 'type', 'key'].includes(value.action)) throw error('invalid_action');
  if (['click', 'scroll', 'fill'].includes(value.action) && !['x', 'y'].every(k => Number.isFinite(value[k]) && value[k] >= 0 && value[k] <= 1000)) throw error('invalid_action');
  if (value.action === 'scroll' && (!Number.isInteger(value.steps) || !value.steps || Math.abs(value.steps) > 10)) throw error('invalid_action');
  if (['type', 'fill'].includes(value.action) && (typeof value.text !== 'string' || !value.text || value.text.length > 2000 || /[\x00-\x1f\x7f]/.test(value.text))) throw error('invalid_action');
  if (value.action === 'key' && !Object.hasOwn(keyCodes, value.key)) throw error('invalid_action');
  return value;
}
// pageX/pageY: a scrolled page moves what is under a coordinate without changing the viewport. Binding the root scroll
// position lets Relay accept an older Chrome observation (a slow model). It cannot see a panel scrolled inside the
// page (webmail, chat apps), so Relay still requires unchanged pixels for an older click or fill (lib/sharedScreen.ts).
// `scroll = false` is for the later events of an action already under way: its own keyDown or focus may scroll the
// page (PageDown, Tab to a field below the fold), and that is the action working, not a stale observation.
const sameSnapshot = (a, b, scroll = true) => a?.document === b?.document && ['width', 'height', 'contentWidth', 'contentHeight', 'scale', 'zoom', 'offsetX', 'offsetY', ...(scroll ? ['pageX', 'pageY'] : [])].every(k => a?.viewport?.[k] === b?.viewport?.[k]);

// Fixed, read-only probes run in an isolated world. No page-provided functions,
// field values or model-supplied JavaScript are evaluated or returned. A fill
// pins the exact field through visible iframe owners. Overlays, inaccessible
// frame contexts, transformed iframe chains and shadow hosts fail closed.
// What a wheel at (x, y) would scroll: the innermost element there that can still move that way, else the page. Runs
// in an isolated world, so no page-provided function is called; only whether something moved comes back.
const scrollAt = `function(x, y, deltaY) {
  const root = document.scrollingElement || document.documentElement;
  const movable = element => {
    if (element === root) return true;
    if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(element).overflowY)) return false;
    const room = element.scrollHeight - element.clientHeight;
    return room > 0 && (deltaY > 0 ? element.scrollTop < room - 1 : element.scrollTop > 0);
  };
  let element = document.elementFromPoint(x, y);
  while (element && !movable(element)) element = element.parentElement;
  const target = element || root, before = target.scrollTop;
  target.scrollBy({ top: deltaY, left: 0, behavior: 'instant' });
  return target.scrollTop !== before;
}`;
const SCREENSHOT = { format: 'jpeg', quality: 65, fromSurface: true, captureBeyondViewport: false };
// Chrome captures in device pixels: a high-DPI screen gives a 3840 px frame, and an image-heavy page then passed the
// 2 MB limit and paused sharing as read_unavailable (audit, 2026-10-21). Relay shows the model at most 1536 px anyway,
// and its native frames are 1600 px (app/ScreenShare.tsx). The whole image is scaled, never clipped, so coordinates
// 0..1000 still cover the same viewport.
const MAX_FRAME_SIDE = 1600;

/** Width and height from a JPEG's frame header, or null. Reads markers only; no pixel is decoded here. */
export function jpegSize(bytes) {
  if (bytes?.[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let i = 2; i + 8 < bytes.length;) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd8) { i += 2; continue; }
    const length = bytes[i + 2] << 8 | bytes[i + 3];
    if (length < 2) return null;
    // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = bytes[i + 5] << 8 | bytes[i + 6], width = bytes[i + 7] << 8 | bytes[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + length;
  }
  return null;
}
const base64Bytes = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
function bytesBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
/** The worker's own scaler (OffscreenCanvas). Returns base64 JPEG, or null where the platform cannot scale. */
async function scaleJpeg(data, width, height) {
  if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') return null;
  const scale = MAX_FRAME_SIDE / Math.max(width, height);
  const bitmap = await createImageBitmap(new Blob([base64Bytes(data)], { type: 'image/jpeg' }));
  try {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return bytesBase64(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: SCREENSHOT.quality / 100 })).arrayBuffer()));
  } finally { bitmap.close?.(); }
}

const fillFieldCheck = `function(x, y, focused, selected) {
  if (!(this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement)
    || !this.isConnected || this.ownerDocument !== document || this.getRootNode() !== document
    || this instanceof HTMLInputElement && !['text','number','tel','email','search','url'].includes(this.type)
    || this.disabled || this.readOnly || this.matches(':disabled') || this.closest('[inert]')) return false;
  const style = getComputedStyle(this), rect = this.getBoundingClientRect();
  const eligible = style.visibility === 'visible' && style.display !== 'none' && Number(style.opacity) > 0
    && rect.width > 0 && rect.height > 0 && document.elementFromPoint(x, y) === this
    && (!focused || document.activeElement === this);
  if (!eligible || !selected) return eligible;
  if (typeof this.selectionStart === 'number') return this.selectionStart === 0 && this.selectionEnd === this.value.length;
  return document.getSelection()?.toString() === this.value;
}`;
const fillFrameCheck = `function(x, y, focused) {
  if (!(this instanceof HTMLIFrameElement) || !this.isConnected || this.ownerDocument !== document
    || this.getRootNode() !== document || document.elementFromPoint(x,y) !== this
    || focused && document.activeElement !== this) return null;
  for (let node=this; node; node=node.parentElement) {
    const style=getComputedStyle(node);
    if (style.transform !== 'none' || !['none','1'].includes(style.scale || 'none')
      || !['none','0deg'].includes(style.rotate || 'none') || !['normal','1'].includes(style.zoom || '1')
      || style.visibility !== 'visible' || Number(style.opacity) === 0) return null;
  }
  const rect=this.getBoundingClientRect(), style=getComputedStyle(this);
  if (['paddingLeft','paddingRight','paddingTop','paddingBottom'].some(key=>parseFloat(style[key]) !== 0)
    || Math.abs(rect.width-this.offsetWidth) > 1 || Math.abs(rect.height-this.offsetHeight) > 1) return null;
  const left=rect.left+parseFloat(style.borderLeftWidth),top=rect.top+parseFloat(style.borderTopWidth);
  const width=rect.width-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth);
  const height=rect.height-parseFloat(style.borderTopWidth)-parseFloat(style.borderBottomWidth);
  if (![left,top,width,height].every(Number.isFinite) || width <= 0 || height <= 0
    || x < left || x >= left+width || y < top || y >= top+height) return null;
  return {left,top,width,height};
}`;

/** Extension-only controller. Tests inject Chrome and HTTP; no arbitrary page JavaScript,
 * native input, active-tab switching, cookie access or arbitrary CDP transport.
 * chromeApi is the extension's `chrome` (storage, debugger, tabs, runtime) and is needed, though the signature's `= {}`
 * makes it optional to TypeScript. It is untyped: the repository has no @types/chrome, and the tests hand in a fake.
 * @param {{ chromeApi?: any, fetchImpl?: typeof fetch, cryptoApi?: Crypto, now?: () => number, commandTimeoutMs?: number,
 *   pairingTimeoutMs?: number, scaleImage?: typeof scaleJpeg }=} options */
export function createRelayTabClient({ chromeApi, fetchImpl = fetch, cryptoApi = globalThis.crypto, now = Date.now, commandTimeoutMs = 6000, pairingTimeoutMs = 20_000, scaleImage = scaleJpeg } = {}) {
  let current, revision = 0, lastError = '', disposed = false, lifecycle = Promise.resolve(), nativeOwner, remembered = null;
  let storageLifecycle = Promise.resolve(), automaticProbe, pendingMutation = 0, automaticGeneration = 0, automaticBlocked = false, connecting, browserPairing;
  const storage = chromeApi.storage?.local;
  const ready = (async () => {
    if (!storage) return;
    try {
      await storage.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
      remembered = storedPairing((await storage.get(PAIRING_STORAGE_KEY))?.[PAIRING_STORAGE_KEY]);
    } catch { lastError = connectionErrorMessage(error('storage_unavailable')); }
  })();
  async function waitForStorage(operation) {
    let timer;
    try {
      return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(error('storage_timeout')), pairingTimeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  }
  function storeExclusive(task) {
    const result = storageLifecycle.catch(() => {}).then(task);
    storageLifecycle = result.catch(() => {});
    return result;
  }
  function exclusive(task) {
    const result = lifecycle.catch(() => {}).then(task);
    lifecycle = result.catch(() => {});
    return result;
  }
  async function detachOwned(s) {
    if (nativeOwner !== s) return;
    nativeOwner = undefined; s.attached = false;
    try { await chromeApi.debugger.detach({ tabId: s.tabId }); } catch { /* Already detached is stopped. */ }
  }
  const check = s => {
    if (current !== s || s.abort.signal.aborted || s.automaticRequest && !s.token &&
      (s.automaticGeneration !== automaticGeneration || automaticBlocked || !remembered?.automatic)) throw error('disconnected');
  };
  async function proveServer(pairing, purpose, request) {
    const extensionId = chromeApi.runtime?.id;
    if (!/^[a-p]{32}$/.test(extensionId || '')) throw error('reconnect_failed');
    const origin = `chrome-extension://${extensionId}`, rawSecret = secretBytes(pairing.trustToken);
    if (!rawSecret) throw error('reconnect_failed');
    const digest = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', concat(encoder.encode(origin + '\0'), rawSecret)));
    const identifier = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', concat(encoder.encode('relay-tab-credential-v1\0'), digest)));
    const credentialId = Array.from(identifier, byte => byte.toString(16).padStart(2, '0')).join('');
    const challenge = base64url(cryptoApi.getRandomValues(new Uint8Array(32)));
    const response = await request('/proof', { credentialId, challenge, purpose });
    const proof = secretBytes(response?.proof), nonce = response?.nonce;
    if (!proof || !secretBytes(nonce)) throw error('reconnect_failed');
    const key = await cryptoApi.subtle.importKey('raw', digest, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify', 'sign']);
    const port = Number(new URL(pairing.endpoint).port);
    const message = encoder.encode(JSON.stringify(['relay-tab-server-v1', origin, port, challenge, nonce, purpose]));
    if (!await cryptoApi.subtle.verify('HMAC', key, proof, message)) throw error('reconnect_failed');
    // The saved secret never leaves this browser. This response is valid only
    // for this server's one-use nonce, current connection window and purpose.
    const clientMessage = encoder.encode(JSON.stringify(['relay-tab-client-v1', origin, port, challenge, nonce, purpose]));
    const clientProof = base64url(new Uint8Array(await cryptoApi.subtle.sign('HMAC', key, clientMessage)));
    return { credentialId, challenge, nonce, proof: clientProof };
  }
  async function post(s, path, payload, timeout = 6000) {
    check(s);
    const abort = new AbortController();
    const cancel = () => abort.abort(); s.abort.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, timeout);
    try {
      const response = await fetchImpl(s.endpoint + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}) },
        body: JSON.stringify(payload), signal: abort.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
      const text = await response.text();
      check(s);
      if (path === '/authorize' && response.status === 409) throw error('action_revoked');
      if (!response.ok || text.length > 65_536) throw error(path === '/reconnect' ? 'reconnect_failed' : 'connection_failed');
      return JSON.parse(text);
    } catch (cause) {
      if (path === '/reconnect' && current === s && !s.abort.signal.aborted) throw error('reconnect_failed');
      throw cause;
    } finally { clearTimeout(timer); s.abort.signal.removeEventListener('abort', cancel); }
  }
  async function chromeOperation(s, task) {
    check(s);
    const timeout = s.readDeadline === undefined ? commandTimeoutMs : Math.min(commandTimeoutMs, s.readDeadline - now());
    if (timeout <= 0) throw error('operation_timeout');
    let timer;
    try {
      const value = await Promise.race([task(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(error('operation_timeout')), timeout); })]);
      check(s); return value;
    } finally { clearTimeout(timer); }
  }
  const cdp = (s, method, params = {}) => chromeOperation(s, () => chromeApi.debugger.sendCommand({ tabId: s.tabId }, method, params));
  // A covered or minimized Chrome window counts as hidden (Windows native occlusion): Chrome stops rendering the page,
  // a wheel then waits for a frame that never comes (the 2026-10-20 operation_timeout) and screenshots stall. Focus
  // emulation holds a visible capturer on the tab (content/browser/devtools/protocol/emulation_handler.cc), so the
  // shared page keeps rendering while Relay stays in front of Chrome. Only while the shared tab is the active tab of
  // its window: Chrome can hang a screenshot of a focus-emulated background tab (crbug.com/377715191). Detaching the
  // debugger releases it. A failure only leaves `rendering` unknown; scroll then works without frames (below).
  // Calls run one at a time and only the latest wish is sent. `renderingWanted` is the wish; `rendering` is what Chrome
  // last confirmed - true, false, or undefined after a failed call, when Chrome's state is unknown and the next wish is
  // always sent. A re-assert (`again`, after a navigation) never changes the wish: a tab switch while it is pending
  // must win (review, 2026-10-20).
  async function keepRendering(s, on, again = false) {
    if (!again) s.renderingWanted = on;
    else if (s.renderingWanted !== on) return;
    s.renderingQueue = (s.renderingQueue ?? Promise.resolve()).then(async () => {
      if (!s.attached || current !== s || s.renderingWanted !== on || s.rendering === on && !again) return;
      try { await cdp(s, 'Emulation.setFocusEmulationEnabled', { enabled: on }); s.rendering = on; }
      catch { s.rendering = undefined; }
    });
    await s.renderingQueue;
    check(s);
  }
  // Whether the shared tab is the active tab of its window decides it. Asked from Chrome every time, so a tab moved to
  // another window, or switched while connecting, is judged by where it is now.
  async function syncRendering(s) {
    const tab = await chromeOperation(s, () => chromeApi.tabs.get(s.tabId));
    await keepRendering(s, tab?.active !== false);
  }
  const renders = s => s.rendering === true && s.renderingWanted === true;
  // A hidden page paints only when asked, and Chrome can hold such a screenshot until the next one is requested. Ask a
  // second time after 700 ms and take whichever image arrives first: both show the page between the two snapshots
  // read() compares. (Chrome 155, minimized window: alternate timeouts without it, none with it.)
  async function screenshot(s) {
    const shot = () => { const pending = cdp(s, 'Page.captureScreenshot', SCREENSHOT); pending.catch(() => {}); return pending; };
    const first = shot();
    let timer;
    const late = await Promise.race([first.then(() => false, () => false), new Promise(resolve => { timer = setTimeout(resolve, 700, true); })]);
    clearTimeout(timer);
    if (!late) return first;
    return Promise.any([first, shot()]).catch(failure => { throw failure?.errors?.[0] ?? failure; });
  }
  // Without rendering (the shared tab is in the background, or focus emulation is unavailable) Chrome does not even send
  // a wheel: it first waits for a frame. A scroll then moves what the wheel would have moved, from an isolated world
  // created before any input.
  async function isolatedWorld(s) {
    let world;
    try { world = await cdp(s, 'Page.createIsolatedWorld', { frameId: s.frameId, worldName: 'Relay scroll' }); }
    catch (cause) { if (cause?.code) throw cause; throw error('stale_target'); }
    if (!Number.isInteger(world?.executionContextId)) throw error('stale_target');
    return world.executionContextId;
  }
  async function stop(reason = '', notify = true, diagnosticReason = 'client_stopped') {
    browserPairing?.abort.abort();
    automaticProbe?.abort(); automaticProbe = undefined;
    revision++;
    const s = current; current = undefined; lastError = reason;
    if (!s) return;
    s.abort.abort();
    if (notify && s.token) {
      // Independent bounded notification: never keep the old command alive to send it.
      const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 2000);
      void fetchImpl(s.endpoint + '/disconnect', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` }, body: JSON.stringify({ reason: diagnosticReason }), signal: abort.signal,
        credentials: 'omit', redirect: 'error', cache: 'no-store' }).catch(() => {}).finally(() => clearTimeout(timer));
    }
    // An attach that finishes after Stop cleans up before a replacement attach.
    // Late cleanup can therefore never detach a newer session on the same tab.
    await exclusive(() => detachOwned(s));
  }
  async function snapshot(s) {
    check(s);
    const tab = await chromeOperation(s, () => chromeApi.tabs.get(s.tabId));
    if (tab.id !== s.tabId || !allowedPage(tab.url)) throw error('protected_target');
    const tree = await cdp(s, 'Page.getFrameTree'), layout = await cdp(s, 'Page.getLayoutMetrics');
    const frame = tree?.frameTree?.frame, viewport = layout?.cssVisualViewport;
    if (frame?.url && !allowedPage(frame.url)) throw error('protected_target');
    if (!frame?.id || !frame.loaderId || !viewport
      || !['clientWidth', 'clientHeight', 'scale'].every(k => Number.isFinite(viewport[k]) && viewport[k] > 0)
      || viewport.clientWidth > 16384 || viewport.clientHeight > 16384 || viewport.scale > 10) throw error('read_unavailable');
    // Normal page scrolling changes pageX/pageY, not viewport-local coordinates.
    // Pinch zoom introduces a separate visual viewport; fail closed until its
    // coordinate transformation has been verified rather than guessing clicks.
    const offsetX = viewport.offsetX ?? 0, offsetY = viewport.offsetY ?? 0, zoom = viewport.zoom ?? 1;
    if (viewport.scale !== 1 || offsetX !== 0 || offsetY !== 0 || !Number.isFinite(zoom) || zoom <= 0) throw error('unsupported_viewport');
    // Tab bounds cover the whole screenshot, including scrollbars. CDP's
    // clientWidth/clientHeight exclude scrollbars and would compress normalized
    // image coordinates. Chrome reports tab bounds in DIP; zoom is CSS -> DIP.
    const width = tab.width / zoom, height = tab.height / zoom;
    if (![width, height].every(v => Number.isFinite(v) && v > 0 && v <= 16384)) throw error('unsupported_viewport');
    // A child calculator can navigate without changing the top document. Bind
    // its document identity to the captured image too; only a digest crosses
    // the bridge, not the child URLs or any document contents.
    const frames = new Map(), pending = [{ tree: tree.frameTree, parent: '' }];
    while (pending.length) {
      const item = pending.pop(), child = item.tree?.frame;
      if (!child?.id || frames.has(child.id) || frames.size >= 256) throw error('frame_changed');
      frames.set(child.id, { id: child.id, parent: item.parent, loader: child.loaderId || '', url: child.url || '' });
      for (const next of item.tree.childFrames ?? []) pending.push({ tree: next, parent: child.id });
    }
    const fingerprint = base64url(new Uint8Array(await cryptoApi.subtle.digest('SHA-256', encoder.encode(JSON.stringify([...frames.values()].sort((a,b) => a.id.localeCompare(b.id)))))));
    check(s); s.frames = frames;
    const value = { document: JSON.stringify([frame.id, frame.loaderId, frame.url, fingerprint]), viewport: { width, height,
      contentWidth: viewport.clientWidth, contentHeight: viewport.clientHeight, scale: viewport.scale, zoom, offsetX, offsetY,
      pageX: Number.isFinite(viewport.pageX) ? viewport.pageX : 0, pageY: Number.isFinite(viewport.pageY) ? viewport.pageY : 0 } };
    s.frameId = frame.id;
    return value;
  }
  async function authorize(s, command) {
    check(s);
    if (!command.id || !Number.isFinite(command.expiresAt) || command.expiresAt <= now()) throw error('action_revoked');
    const result = await post(s, '/authorize', { id: command.id });
    if (result.authorized !== true || command.expiresAt <= now()) throw error('action_revoked');
    check(s);
  }
  async function input(s, command, method, params, guard) {
    // Stop in Relay revokes the server receipt even while this worker is busy.
    // Check before each input event, including mouse/key release; never retry.
    await authorize(s, command);
    // An authorization round trip can race navigation. Never send an old
    // image's coordinates, text or remaining key event to a new document.
    const observed = await snapshot(s);
    // The scroll position binds the observation up to the first input event only; see sameSnapshot.
    if (!sameSnapshot(command.expected, observed, !command.inputStarted)) {
      throw error(!command.inputStarted ? 'stale_target'
        : command.expected.document !== observed.document ? 'input_interrupted' : 'target_changed');
    }
    if (guard) await guard();
    // A method chosen only now, after the awaits above (scroll: wheel or isolated world, see execute()).
    if (typeof method === 'function') [method, params] = await method();
    command.inputStarted = true;
    return cdp(s, method, params);
  }
  async function fill(s, command, x, y, text) {
    const objectGroup = `relay-fill-${command.id}`;
    try {
      const ancestors = [];
      let frameId = s.frameId, localX = x, localY = y, fieldId;
      for (let depth = 0; depth <= 6; depth++) {
        let world;
        try { world = await cdp(s, 'Page.createIsolatedWorld', { frameId, worldName: 'Relay field checks' }); }
        catch (cause) { if (cause?.code) throw cause; throw error('field_not_editable'); }
        if (!Number.isInteger(world.executionContextId)) throw error('field_not_editable');
        const hit = await cdp(s, 'Runtime.evaluate', { contextId: world.executionContextId, objectGroup,
          expression: `(() => { const hit = document.elementFromPoint(${localX}, ${localY}); return (${fillFieldCheck}).call(hit, ${localX}, ${localY}, false) || (${fillFrameCheck}).call(hit, ${localX}, ${localY}, false) ? hit : null; })()`,
          returnByValue: false, silent: true });
        if (hit.exceptionDetails || hit.result?.subtype !== 'node' || typeof hit.result.objectId !== 'string') throw error('field_not_editable');
        const objectId = hit.result.objectId;
        const field = await cdp(s, 'Runtime.callFunctionOn', { objectId, functionDeclaration: fillFieldCheck,
          arguments: [{ value: localX }, { value: localY }, { value: false }, { value: false }], returnByValue: true, silent: true });
        if (!field.exceptionDetails && field.result?.value === true) { fieldId = objectId; break; }
        const owner = await cdp(s, 'Runtime.callFunctionOn', { objectId, functionDeclaration: fillFrameCheck,
          arguments: [{ value: localX }, { value: localY }, { value: false }], returnByValue: true, silent: true });
        const bounds = owner.result?.value;
        if (owner.exceptionDetails || !bounds || !['left','top','width','height'].every(k => Number.isFinite(bounds[k]))) throw error('field_not_editable');
        const node = await cdp(s, 'DOM.describeNode', { objectId, depth: 0, pierce: false });
        const child = s.frames?.get(node.node?.frameId);
        if (!child || child.parent !== frameId || !child.loader || !allowedPage(child.url)) throw error('field_not_editable');
        ancestors.push({ objectId, x: localX, y: localY, bounds, child: child.id });
        frameId = child.id; localX -= bounds.left; localY -= bounds.top;
      }
      if (!fieldId) throw error('field_not_editable');
      const guard = (focused, selected = false) => async () => {
        for (const ancestor of ancestors) {
          const owner = await cdp(s, 'Runtime.callFunctionOn', { objectId: ancestor.objectId, functionDeclaration: fillFrameCheck,
            arguments: [{ value: ancestor.x }, { value: ancestor.y }, { value: focused }], returnByValue: true, silent: true });
          const node = await cdp(s, 'DOM.describeNode', { objectId: ancestor.objectId, depth: 0, pierce: false });
          if (owner.exceptionDetails || node.node?.frameId !== ancestor.child || !owner.result?.value
            || ['left','top','width','height'].some(k => owner.result.value[k] !== ancestor.bounds[k])) throw error(command.inputStarted ? 'field_target_changed' : 'field_not_editable');
        }
        const result = await cdp(s, 'Runtime.callFunctionOn', { objectId: fieldId, functionDeclaration: fillFieldCheck,
          arguments: [{ value: localX }, { value: localY }, { value: focused }, { value: selected }], returnByValue: true, silent: true });
        if (result.exceptionDetails || result.result?.value !== true) throw error(command.inputStarted ? 'field_target_changed' : 'field_not_editable');
      };
      await input(s, command, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, guard(false));
      await input(s, command, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, guard(true));
      // A fixed editing command selects only this focused field's contents. It
      // avoids guessing the existing length or exposing arbitrary shortcuts.
      const key = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 };
      await input(s, command, 'Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown', commands: ['selectAll'] }, guard(true));
      await input(s, command, 'Input.dispatchKeyEvent', { ...key, type: 'keyUp' }, guard(true));
      // Pages may cancel selectAll in a key handler. Confirm full selection,
      // returning only a boolean, so blocked selection can never append text.
      // Numeric inputs expose selection through Selection, not selectionStart.
      await input(s, command, 'Input.insertText', { text }, guard(true, true));
    } finally {
      // Detaching also releases this context if Stop/navigation already ended it.
      await cdp(s, 'Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
    }
  }
  async function execute(s, command) {
    const a = cleanAction(command.action), observed = await snapshot(s);
    if (!sameSnapshot(command.expected, observed)) throw error('stale_target');
    const x = a.x / 1000 * (observed.viewport.width - 1), y = a.y / 1000 * (observed.viewport.height - 1);
    if (a.action === 'scroll') {
      // Chosen at the last moment, after authorization and the binding check: a tab switch while those were awaited
      // must not send a wheel to a page that no longer renders - it would never complete.
      const deltaY = -a.steps * 120;
      const moved = await input(s, command, async () => renders(s)
        ? ['Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY }]
        : ['Runtime.evaluate', { contextId: await isolatedWorld(s), returnByValue: true, silent: true, expression: `(${scrollAt})(${x}, ${y}, ${deltaY})` }]);
      if (moved?.exceptionDetails) throw error('operation_failed');
    } else if (a.action === 'click') {
      await input(s, command, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await input(s, command, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    } else if (a.action === 'fill') {
      await fill(s, command, x, y, a.text);
    } else if (a.action === 'type') {
      await input(s, command, 'Input.insertText', { text: a.text });
    } else {
      const key = ['Up', 'Down', 'Left', 'Right'].includes(a.key) ? `Arrow${a.key}` : a.key;
      const params = { key, code: key, windowsVirtualKeyCode: keyCodes[a.key], nativeVirtualKeyCode: keyCodes[a.key] };
      await input(s, command, 'Input.dispatchKeyEvent', { ...params, type: 'keyDown', ...(a.key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
      await input(s, command, 'Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
    }
    // The application must inspect a new screenshot before claiming success.
    return { executed: true };
  }
  async function perform(s, command) {
    if (!command || typeof command.id !== 'string' || command.expiresAt <= now()) throw error('action_revoked');
    if (command.op === 'execute') return execute(s, command);
    if (!['capture', 'inspect', 'current_tab'].includes(command.op)) throw error('invalid_action');
    s.readDeadline = command.expiresAt;
    try { return await read(s, command); }
    finally { delete s.readDeadline; }
  }
  // Scaled only after the second snapshot matched: the binding describes the page the pixels came from, and scaling
  // the whole image changes neither. A platform that cannot scale keeps the full image under the same size limit.
  async function frameData(s, raw) {
    let encoded = typeof raw === 'string' ? raw : '';
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw error('image_unavailable');
    const size = jpegSize(base64Bytes(encoded.slice(0, 65_536)));
    if (size && Math.max(size.width, size.height) > MAX_FRAME_SIDE) {
      let scaled = null;
      try { scaled = await chromeOperation(s, () => scaleImage(encoded, size.width, size.height)); }
      catch (cause) { if (cause?.code === 'disconnected') throw cause; }
      if (typeof scaled === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(scaled)) encoded = scaled;
    }
    const data = `data:image/jpeg;base64,${encoded}`;
    if (data.length > MAX_FRAME) throw error('image_too_large');
    return data;
  }
  async function read(s, command) {
    if (command.op === 'current_tab') {
      try {
        const [tab] = await chromeOperation(s, () => chromeApi.tabs.query({ active: true, lastFocusedWindow: true }));
        return { matches: Number.isInteger(tab?.id) && tab.id === s.tabId && allowedPage(tab.url) };
      } catch { check(s); throw error('read_unavailable'); }
    }
    // Rendering and document swaps can briefly make CDP reads unavailable.
    // Only reads are retried, with both a deadline and an attempt limit. A
    // successful result always contains newly captured pixels and their binding.
    const deadline = Math.min(command.expiresAt, now() + 2000);
    let cause;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const before = await snapshot(s);
        if (command.op === 'inspect') return before;
        const image = await screenshot(s);
        const after = await snapshot(s);
        // A page that only scrolled during the capture is named apart: it is still moving, not gone (see poll).
        if (!sameSnapshot(before, after)) throw error(sameSnapshot(before, after, false) ? 'page_scrolled' : 'frame_changed');
        return { data: await frameData(s, image?.data), snapshot: after };
      } catch (failure) {
        check(s);
        // Another attempt would capture the same oversized page; it is reported as itself instead (see poll).
        if (failure?.code === 'protected_target' || failure?.code === 'image_too_large') throw failure;
        cause = failure;
      }
      if (attempt === 2 || now() + 75 >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 75));
      check(s);
    }
    throw error(['frame_changed', 'page_scrolled'].includes(cause?.code) ? cause.code : 'read_unavailable');
  }
  async function poll(s) {
    try {
      while (current === s) {
        const result = await post(s, '/poll', {}, 22_000);
        if (result.stop) { await stop('Connection ended in Relay.', false); return; }
        if (!result.command) continue;
        const command = result.command;
        try {
          const value = await perform(s, command);
          try { await post(s, '/result', { id: command.id, ok: true, value }); }
          catch { throw Object.assign(error('transport_error'), { stage: 'result_upload' }); }
        } catch (cause) {
          // A capture taken while the page was scrolling (the user's wheel, or the smooth scroll of the model's own
          // action) goes to Relay's frame_changed retry, which keeps the share and its control grant. Reported as
          // read_unavailable it paused the share and revoked control - which binding the scroll position in 0.3.5 made
          // happen on every scroll that outlasted the three attempts (review, 2026-10-20). Every Relay version retries it.
          const scrolling = command.op === 'capture' && cause?.code === 'page_scrolled';
          // An oversized frame goes out as read_unavailable, which every Relay version pauses on rather than disconnects;
          // its detail (capture:image_too_large) names it for a Relay that knows the code.
          const readUnavailable = !scrolling && ['capture', 'inspect', 'current_tab'].includes(command.op) && ['read_unavailable', 'frame_changed', 'page_scrolled', 'action_revoked', 'image_too_large'].includes(cause?.code);
          const recoverable = scrolling || readUnavailable
            || command.op === 'execute' && ['input_interrupted', 'action_revoked'].includes(cause?.code)
            || command.op === 'execute' && !command.inputStarted && ['stale_target', 'field_not_editable'].includes(cause?.code);
          if (current === s) {
            const reported = scrolling ? 'frame_changed' : readUnavailable ? 'read_unavailable' : recoverable ? cause.code
              : ['target_changed', 'protected_target', 'transport_error'].includes(cause?.code) ? cause.code : 'operation_failed';
            // A fixed step label, never an error message: messages can carry page URLs.
            const detail = `${command.op}:${cause?.stage ?? (/^[a-z_]{1,40}$/.test(cause?.code ?? '') ? cause.code : 'other')}`;
            await post(s, '/result', { id: command.id, ok: false, error: reported, detail });
          }
          if (recoverable) continue;
          throw cause;
        }
      }
    } catch (cause) { if (current === s) await stop('Connection ended. Browser pairing is saved; ask Relay to read the current page again. The last operation was not retried.', true,
      cause?.code === 'protected_target' ? 'protected_target' : ['connection_failed', 'transport_error'].includes(cause?.code) ? 'transport_error' : 'operation_failed'); }
  }
  const detach = source => {
    const s = current;
    // Explicit cleanup of an older attach can emit onDetach while a new
    // session for the same tab is queued. Only the native owner can be lost.
    if (s?.tabId === source.tabId && nativeOwner === s && s.attached) void stop('Chrome disconnected the tab. Browser pairing is saved; ask Relay to read the current page again.', true, 'debugger_detached');
  };
  const removed = tabId => { if (current?.tabId === tabId) void stop('The shared tab was closed.', true, 'tab_closed'); };
  const protectedPage = url => typeof url === 'string' && !allowedPage(url);
  const updated = (tabId, change) => { if (current?.tabId === tabId && current.document && protectedPage(change.url)) void stop('The shared tab opened a protected or local page.', true, 'protected_target'); };
  const event = (source, method, params) => {
    const s = current;
    if (!s || source.tabId !== s.tabId || !s.document) return;
    const topNavigation = method === 'Page.frameNavigated' && !params?.frame?.parentId;
    const sameDocument = method === 'Page.navigatedWithinDocument' && params?.frameId === s.frameId;
    if ((topNavigation && protectedPage(params?.frame?.url)) || (sameDocument && protectedPage(params?.url))) {
      void stop('The shared tab opened a protected or local page.', true, 'protected_target');
    } else if (method === 'Page.javascriptDialogOpening' || method === 'Page.fileChooserOpened') {
      void stop('The page opened a browser dialog. Reconnect after handling it.', true, 'browser_dialog');
    } else if (topNavigation && s.renderingWanted) {
      // A new document can land in a new renderer; assert rendering for it too (idempotent).
      void keepRendering(s, true, true).catch(() => {});
    }
  };
  // The shared tab keeps rendering only while it is the active tab of its window (see keepRendering). Any switch, in
  // any window, or the tab moving to another window, asks Chrome where the shared tab is now (syncRendering).
  const reconsider = () => { const s = current; if (s?.attached) void syncRendering(s).catch(() => {}); };
  const activated = () => reconsider();
  const moved = tabId => { if (tabId === current?.tabId) reconsider(); };
  chromeApi.debugger.onDetach.addListener(detach); chromeApi.debugger.onEvent.addListener(event);
  chromeApi.tabs.onRemoved.addListener(removed); chromeApi.tabs.onUpdated.addListener(updated);
  chromeApi.tabs.onActivated?.addListener(activated); chromeApi.tabs.onAttached?.addListener(moved);
  const controller = {
    ready: () => waitForStorage(ready),
    status: () => {
      const saved = browserPairing?.trusted && !browserPairing.confirmed && remembered?.trustToken === browserPairing.trusted.trustToken ? null : remembered;
      return current?.token ? { state: 'connected', name: current.name, remembered: Boolean(saved), automatic: saved?.automatic === true && !automaticBlocked }
        : { state: 'idle', error: lastError, remembered: Boolean(saved), automatic: saved?.automatic === true && !automaticBlocked };
    },
    async pairBrowser(code, { allowAutomatic = false } = {}) {
      // Pair the browser, never whichever page happens to be open. In
      // particular chrome://extensions is a valid place to open this popup.
      if (browserPairing || pendingMutation) throw error('disconnected');
      pendingMutation++;
      const attempt = { abort: new AbortController(), generation: automaticGeneration, version: revision, trusted: undefined, ackStarted: false };
      browserPairing = attempt;
      const checkAttempt = () => {
        if (disposed || browserPairing !== attempt || attempt.abort.signal.aborted || revision !== attempt.version
          || automaticGeneration !== attempt.generation) throw error('disconnected');
      };
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => { attempt.abort.abort(); reject(error('pairing_timeout')); }, pairingTimeoutMs);
      });
      const handshake = (async () => {
        await ready; checkAttempt();
        if (remembered) return controller.status();
        if (!storage) throw error('storage_unavailable');
        const pairing = parsePairCode(code);
        const request = async (path, payload) => {
          checkAttempt();
          const response = await fetchImpl(pairing.endpoint + path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
            signal: attempt.abort.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
          });
          const text = await response.text(); checkAttempt();
          if (!response.ok) {
            if (path === '/pair-browser-ack') attempt.ackRejected = true;
            throw error('connection_failed');
          }
          if (text.length > 4096) throw error('connection_failed');
          return JSON.parse(text);
        };
        const issued = await request('/pair-browser', { code: pairing.code });
        const trusted = storedPairing({ version: 1, endpoint: pairing.endpoint, trustToken: issued?.trustToken, automatic: allowAutomatic === true });
        if (!issued?.pending || !trusted || !secretBytes(issued.receipt)) throw error('connection_failed');
        attempt.trusted = trusted;
        await storeExclusive(async () => {
          checkAttempt();
          try { await storage.set({ [PAIRING_STORAGE_KEY]: trusted }); }
          catch { throw error('storage_unavailable'); }
          // A canceled storage API can finish late. Erase its own write
          // before a queued Forget or replacement pairing can proceed.
          try { checkAttempt(); }
          catch (cause) { await storage.remove(PAIRING_STORAGE_KEY); throw cause; }
          remembered = trusted;
        });
        checkAttempt();
        attempt.ackStarted = true;
        const confirmed = await request('/pair-browser-ack', { receipt: issued.receipt });
        if (confirmed?.paired !== true) throw error('connection_failed');
        checkAttempt(); attempt.confirmed = true; lastError = ''; automaticBlocked = !trusted.automatic;
        return controller.status();
      })();
      try { return await Promise.race([handshake, deadline]); }
      catch (cause) {
        attempt.abort.abort();
        if (browserPairing === attempt) lastError = connectionErrorMessage(cause);
        // Once ack was sent the server may have accepted it despite a lost
        // reply. Keep the durable credential; never invent completion.
        if ((!attempt.ackStarted || attempt.ackRejected) && attempt.trusted) {
          const cleanup = storeExclusive(async () => {
            if (remembered?.endpoint !== attempt.trusted.endpoint || remembered?.trustToken !== attempt.trusted.trustToken) return;
            await storage.remove(PAIRING_STORAGE_KEY); remembered = null;
          });
          // Cleanup shares the original deadline; a stalled storage API must
          // not extend the popup's bounded request or erase a newer credential.
          await Promise.race([cleanup, deadline]).catch(() => {});
        }
        throw cause;
      } finally {
        clearTimeout(timer); pendingMutation--;
        if (browserPairing === attempt) browserPairing = undefined;
      }
    },
    async connect(code, options = {}) {
      pendingMutation++;
      const preferenceGeneration = automaticGeneration;
      const attempt = { cancelled: false, session: undefined };
      connecting = attempt;
      const checkAttempt = () => { if (attempt.cancelled) throw error('pairing_timeout'); };
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          attempt.cancelled = true;
          const cause = error('pairing_timeout'), message = connectionErrorMessage(cause);
          if (attempt.session && current === attempt.session) void stop(message).catch(() => {});
          else if (connecting === attempt) { revision++; lastError = message; }
          reject(cause);
        }, pairingTimeoutMs);
      });
      // Chrome APIs can remain pending independently of our HTTP/CDP limits.
      // End the UI request on time, but keep native attach/detach serialized:
      // a late attach must clean up before any replacement can attach.
      const handshake = (async () => {
        await ready;
        checkAttempt();
        if (disposed) throw error('disconnected');
        if (options.automaticRequest && (pendingMutation > 1 || current || revision !== options.revision || remembered !== options.pairing || !remembered?.automatic
          || automaticBlocked || options.generation !== automaticGeneration)) throw error('disconnected');
        const pairing = code === undefined ? remembered : parsePairCode(code);
        if (!pairing) throw error('pairing_required');
        await stop(); checkAttempt(); const version = ++revision;
        const [tab] = await chromeApi.tabs.query({ active: true, ...(options.automaticRequest ? { lastFocusedWindow: true } : { currentWindow: true }) });
        checkAttempt();
        if (revision !== version) throw error('disconnected');
        if (options.automaticRequest && (automaticBlocked || options.generation !== automaticGeneration || !remembered?.automatic)) throw error('disconnected');
        if (!Number.isInteger(tab?.id) || !allowedPage(tab.url)) {
          const cause = error('unsupported_page'); lastError = connectionErrorMessage(cause); throw cause;
        }
        const s = { ...pairing, automaticRequest: options.automaticRequest === true, automaticGeneration: options.generation, tabId: tab.id, name: String(tab.title || 'Selected tab').slice(0, 200), abort: new AbortController(), attached: false };
        attempt.session = s;
        current = s;
        try {
          await exclusive(async () => {
            checkAttempt();
            check(s);
            try { await chromeApi.debugger.attach({ tabId: s.tabId }, '1.3'); }
            catch (cause) {
              // Chrome may keep this extension's debugger attachment when its
              // MV3 worker restarts. sendCommand is accepted only for a client
              // owned by this extension, never another debugger/DevTools. Probe
              // only this newly requested tab; do not detach anything to retry.
              if (cause?.message !== `Another debugger is already attached to the tab with id: ${s.tabId}.`) throw cause;
              await cdp(s, 'Page.getFrameTree');
            }
            s.attached = true; nativeOwner = s;
            if (current !== s) { await detachOwned(s); throw error('disconnected'); }
          });
          await cdp(s, 'Page.enable', { enableFileChooserOpenedEvent: true });
          // Relay usually covers Chrome while it works with the tab: keep the page rendering (see keepRendering). Asked
          // after attaching, so a switch made while connecting is seen; later switches arrive as events.
          await syncRendering(s);
          const initial = await snapshot(s); s.document = initial.document;
          let authentication = options.authentication;
          if (!s.code && !authentication) {
            try { authentication = await proveServer(s, 'connect', (path, payload) => post(s, path, payload)); check(s); }
            catch (cause) { check(s); throw cause?.code === 'disconnected' ? cause : error('reconnect_failed'); }
          }
          const version = chromeApi.runtime?.getManifest?.()?.version;
          const joined = s.code ? await post(s, '/pair', { code: s.code, name: s.name, ...(version ? { version } : {}) })
            : await post(s, '/reconnect', { ...authentication, name: s.name, ...(version ? { version } : {}), ...(s.automaticRequest ? { automatic: true } : {}) });
          if (typeof joined.token !== 'string' || !tokenPattern.test(joined.token)) throw error('connection_failed');
          s.token = joined.token; delete s.code;
          if (joined.trustToken !== undefined) {
            const trusted = storedPairing({ version: 1, endpoint: s.endpoint, trustToken: joined.trustToken, automatic: options.allowAutomatic === true });
            if (!trusted) throw error('connection_failed');
            if (storage) await storeExclusive(async () => {
              check(s);
              try { await storage.set({ [PAIRING_STORAGE_KEY]: trusted }); }
              catch { throw error('storage_unavailable'); }
              remembered = trusted;
              if (automaticGeneration === preferenceGeneration) automaticBlocked = !trusted.automatic;
            });
          }
          delete s.trustToken; check(s);
          void poll(s);
          return { state: 'connected', name: s.name };
        } catch (cause) {
          if (current === s) await stop(connectionErrorMessage(cause));
          throw cause;
        }
      })();
      try { return await Promise.race([handshake, deadline]); }
      finally {
        clearTimeout(timer); pendingMutation--;
        if (connecting === attempt) connecting = undefined;
      }
    },
    async tryAutomaticConnect() {
      await ready;
      if (disposed || current || pendingMutation || automaticProbe || automaticBlocked || !remembered?.automatic) return { state: 'idle' };
      const pairing = remembered, expectedRevision = revision, generation = automaticGeneration, abort = new AbortController();
      automaticProbe = abort;
      const timer = setTimeout(() => abort.abort(), 2000);
      // Relay listens only while it waits for a page request, so a refused connection is the usual idle answer. The
      // watcher backs off on it (watcher.js); any answer from Relay, even a refusal of the proof, is not one.
      let answered = false;
      try {
        // No tab query, debugger attach or page metadata before mutual proof of
        // a fresh request from the paired app. An absent invitation is idle.
        const authentication = await proveServer(pairing, 'automatic_connect', async (path, payload) => {
          const response = await fetchImpl(pairing.endpoint + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
            signal: abort.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
          answered = true;
          const text = await response.text();
          if (!response.ok || text.length > 65_536) throw error('reconnect_failed');
          return JSON.parse(text);
        });
        if (abort.signal.aborted || automaticProbe !== abort || pendingMutation || automaticBlocked || generation !== automaticGeneration
          || revision !== expectedRevision || remembered !== pairing || !remembered.automatic) return { state: 'idle' };
        automaticProbe = undefined;
        return await controller.connect(undefined, { automaticRequest: true, authentication, revision: expectedRevision, pairing, generation });
      } catch { return answered ? { state: 'idle' } : { state: 'idle', unreachable: true }; }
      finally { clearTimeout(timer); if (automaticProbe === abort) automaticProbe = undefined; }
    },
    async setAutomatic(enabled) {
      if (typeof enabled !== 'boolean') throw error('invalid_action');
      pendingMutation++;
      const generation = ++automaticGeneration;
      if (!enabled) automaticBlocked = true;
      try {
        await waitForStorage(ready);
        if (!enabled) {
          automaticProbe?.abort(); automaticProbe = undefined;
          if (current?.automaticRequest && !current.token) void stop().catch(() => {});
        }
        await waitForStorage(storeExclusive(async () => {
          if (!remembered) return;
          const updated = { ...remembered, automatic: enabled };
          try { await storage?.set({ [PAIRING_STORAGE_KEY]: updated }); }
          catch { throw error('storage_unavailable'); }
          remembered = updated;
          if (generation === automaticGeneration) automaticBlocked = !enabled;
        }));
      } finally { pendingMutation--; }
    },
    disconnect: () => stop(),
    async forget() {
      pendingMutation++; automaticGeneration++; automaticBlocked = true;
      browserPairing?.abort.abort();
      try {
        await waitForStorage(ready);
        // /forget also ends the server session. Sending /disconnect first could
        // close its listener before it can revoke the remembered credential.
        // Revocation is immediate; a stalled native attach must not block local
        // forgetting. Its late cleanup stays ahead of every replacement attach.
        void stop('', false).catch(() => {});
        // Typed because the callback below assigns it: inferred, TypeScript sees only `undefined` and calls it never.
        /** @type {ReturnType<typeof storedPairing>} */
        let trusted;
        await waitForStorage(storeExclusive(async () => {
          trusted = remembered;
          try { await storage?.remove(PAIRING_STORAGE_KEY); }
          catch { throw error('storage_unavailable'); }
          remembered = null;
        }));
        if (!trusted) return;
        // Local forgetting succeeds even if Relay is closed. A restarted invitation can close a pooled socket:
        // retry only that proof fetch once, within the same deadline, never the one-use /forget mutation.
        const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 2000);
        let confirmed = false;
        try {
          const authentication = await proveServer(trusted, 'forget', async (path, payload) => {
            const request = () => fetchImpl(trusted.endpoint + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
              signal: abort.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
            let response;
            try { response = await request(); }
            catch (cause) {
              if (abort.signal.aborted || !(cause instanceof TypeError)) throw cause;
              response = await request();
            }
            const text = await response.text();
            if (!response.ok || text.length > 65_536) throw error('reconnect_failed');
            return JSON.parse(text);
          });
          if (abort.signal.aborted) return;
          const response = await fetchImpl(trusted.endpoint + '/forget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(authentication),
            signal: abort.signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
          confirmed = response.ok;
        } catch { /* The credential is already gone from this browser. */ }
        finally {
          clearTimeout(timer);
          if (!confirmed && !remembered) lastError = connectionErrorMessage(error('forget_unconfirmed'));
        }
      } finally { pendingMutation--; }
    },
    async dispose() {
      disposed = true; await stop();
      chromeApi.debugger.onDetach.removeListener(detach); chromeApi.debugger.onEvent.removeListener(event);
      chromeApi.tabs.onRemoved.removeListener(removed); chromeApi.tabs.onUpdated.removeListener(updated);
      chromeApi.tabs.onActivated?.removeListener(activated); chromeApi.tabs.onAttached?.removeListener(moved);
    },
  };
  return controller;
}
