import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const MAX_FRAME = 2_000_000;
const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Up', 'Down', 'Left', 'Right', 'PageUp', 'PageDown', 'Home', 'End']);
const READ_OPERATIONS = new Set(['capture', 'inspect', 'current_tab']);
const DISCONNECT_REASONS = new Set(['debugger_detached', 'tab_closed', 'protected_target', 'browser_dialog', 'transport_error', 'operation_failed', 'client_stopped']);
// A failed command's code, passed through rather than collapsed: the log could not tell these apart (2026-10-20).
const RESULT_END_REASONS = new Set(['target_changed', 'protected_target', 'transport_error']);
/** Only fixed labels reach the log: `op:step`, lower-case words. Anything else is dropped. */
const fixedDetail = value => typeof value === 'string' && /^[a-z_]{1,24}:[a-z_]{1,40}$/.test(value) ? value : undefined;
const fixedVersion = value => typeof value === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value) ? value : 'unreported';
/** Numerically older than `expected` (0.3.10 is newer than 0.3.9), or no version reported at all (0.3.0-0.3.4). */
function olderExtension(running, expected) {
  if (running === 'unreported') return true;
  const a = running.split('.').map(Number), b = expected.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
const equalSecret = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const failure = () => new Error('Chrome tab connection ended. Ask Relay to read the current page again using the paired browser, then inspect it before further input. No action is retried automatically.');
const readFailure = reason => Object.assign(new Error('The selected Chrome tab is temporarily not supplying an image. Sharing is still connected; wait for a fresh frame.'), { code: 'chrome_read_unavailable', reason });
const inputFailure = () => Object.assign(new Error('Chrome window control was revoked. Some earlier input may have occurred. Viewing remains connected; inspect the page before enabling control again. No action was retried.'), { code: 'chrome_input_revoked' });
function actionPayload(action) {
  if (!action || !['scroll', 'click', 'fill', 'type', 'key'].includes(action.action)) throw new Error('Unsupported Chrome tab action.');
  const result = { action: action.action };
  if (['scroll', 'click', 'fill'].includes(action.action)) {
    for (const k of ['x', 'y']) {
      if (!Number.isFinite(action[k]) || action[k] < 0 || action[k] > 1000) throw new Error('Invalid tab coordinates.');
      result[k] = action[k];
    }
  }
  if (action.action === 'scroll') {
    if (!Number.isInteger(action.steps) || !action.steps || Math.abs(action.steps) > 10) throw new Error('Invalid tab scroll.');
    result.steps = action.steps;
  }
  if (['type', 'fill'].includes(action.action)) {
    if (typeof action.text !== 'string' || !action.text || action.text.length > 2000 || /[\x00-\x1f\x7f]/.test(action.text)) throw new Error('Use key actions separately from text.');
    result.text = action.text;
  }
  if (action.action === 'key') {
    if (!KEYS.has(action.key)) throw new Error('Unsupported tab key.');
    result.key = action.key;
  }
  return result;
}
function validSnapshot(value) {
  return value && typeof value.document === 'string' && value.document.length > 0 && value.document.length < 4096
    && value.viewport && ['width', 'height', 'scale'].every(key => Number.isFinite(value.viewport[key]) && value.viewport[key] > 0)
    && value.viewport.width <= 16384 && value.viewport.height <= 16384 && value.viewport.scale <= 10;
}

/** What the bridge uses of electron/chrome-tab-trust.js. Written out rather than imported: that file does not pass
 * checkJs yet, and main.js hands in a wrapper that loads the store on first use.
 * @typedef {{ getPort: () => number | undefined, setPort: (port: number) => void, hasTrusted: () => boolean,
 *   remember: (origin: string, token: string) => string,
 *   prove: (origin: string, credentialId: string, challenge: string, port: number, nonce: string, purpose: string) => string | undefined,
 *   verifyProof: (origin: string, credentialId: string, challenge: string, port: number, nonce: string, purpose: string, proof: string) => boolean,
 *   revokeCredential: (origin: string, credentialId: string) => boolean, forgetAll?: () => number }} ChromeTabTrust */

/** Each share requires a scoped invitation from a user-requested page read.
 * Remembered browser credentials never restore an old share or input grant.
 * Input is a fixed operation, never an arbitrary CDP command.
 * Without a trust store nothing is remembered.
 * @param {{ onStop?: (event: { sourceId: string, reason: string } & Record<string, unknown>) => void,
 *   onStart?: (event: { sourceId: string, automatic: boolean, extensionVersion: string, expectedExtensionVersion?: string, extensionOutdated?: boolean }) => void,
 *   trustStore?: ChromeTabTrust, now?: () => number,
 *   pairTtlMs?: number, commandTimeoutMs?: number, pollTimeoutMs?: number, expectedExtensionVersion?: string }=} options */
export function createChromeTabBridge({ onStop, onStart, trustStore, now = Date.now, pairTtlMs = 120_000, commandTimeoutMs = 10_000, pollTimeoutMs = 18_000, expectedExtensionVersion } = {}) {
  let server, port, pairing, session, revision = 0, disposed = false, serial = Promise.resolve();
  // Chrome keeps running an extension's old code after its files are replaced, until Reload in chrome://extensions. Twice
  // (0.3.3/0.3.4, 0.3.5/0.3.6) that made old extension behaviour look like a new Relay bug and cost a day; on 20 October
  // every share still reported 0.3.5 while 0.3.6 was under test. The version Relay bundles (electron/main.js reads its
  // manifest) is compared with the one each new session reports. The last result outlives its session, so Share screen
  // can still say so after the tab disconnected.
  const expected = fixedVersion(expectedExtensionVersion);
  let extension = null;
  // What the extension did during the latest invitation, kept after it ends: 'none' (it never asked for a proof),
  // 'rejected' (its saved credential is not one this Relay knows) or 'accepted'. A page request that timed out used to
  // say "browser pairing is remembered" in every case, also after Forget or when the extension was paired with Fixer.
  let invitation = null;
  let closingListeners = Promise.resolve();
  let pendingListen;
  const sockets = new Set(), bindings = new Map(), proofs = new Map();
  function reply(res, status, data) {
    if (!res.writableEnded && !res.destroyed) { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); }
  }
  function end(unexpected = false, reason = 'reset', extra = {}) {
    revision++;
    if (pairing?.browserCredential && !pairing.complete) {
      try { trustStore?.revokeCredential(pairing.browserCredential.origin, pairing.browserCredential.id); } catch { /* Never revive a failed invitation. */ }
    }
    clearTimeout(pairing?.timer); pairing = undefined;
    const previous = session; session = undefined; bindings.clear(); proofs.clear();
    if (previous) {
      clearTimeout(previous.expiry);
      if (previous.poll) { clearTimeout(previous.poll.timer); reply(previous.poll.res, 200, { stop: true }); }
      previous.pending?.finish(failure());
    }
    const closing = server; server = undefined; port = undefined;
    if (closing) {
      if (pendingListen?.server === closing) {
        pendingListen.reject(failure());
        // A canceled bind must never surface as an orphaned listener later.
        closing.once('listening', () => closing.close());
      }
      const closed = new Promise(resolve => closing.close(resolve));
      closingListeners = Promise.allSettled([closingListeners, closed]).then(() => {});
      // Let a pending long poll receive Stop before closing its socket.
      const oldSockets = [...sockets]; setTimeout(() => { for (const socket of oldSockets) socket.destroy(); }, 50).unref();
    }
    if (unexpected && previous) {
      // Fixed fields only: which operation, which step, how long the session lived, and which extension spoke.
      const facts = { ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined)),
        ageMs: Math.max(0, now() - (previous.startedAt ?? now())), extensionVersion: previous.extensionVersion ?? 'unreported' };
      try { onStop?.({ sourceId: previous.id, reason, ...facts }); } catch { /* Cleanup must not recurse or fail. */ }
    }
  }
  function touch(s) {
    clearTimeout(s.expiry);
    s.expiry = setTimeout(() => { if (session === s) end(true, 'session_expired'); }, 45_000); s.expiry.unref();
  }
  function dispatch(s) {
    if (!s.poll || !s.pending || s.pending.delivered) return;
    const poll = s.poll; s.poll = undefined; clearTimeout(poll.timer);
    s.pending.delivered = true;
    reply(poll.res, 200, { command: s.pending.command });
  }
  async function body(req, limit) {
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('Request too large.'); chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  function consumeProof(origin, data, purpose) {
    const pending = proofs.get(data?.nonce); proofs.delete(data?.nonce);
    return Boolean(pending && pending.origin === origin && pending.id === data?.credentialId
      && pending.challenge === data?.challenge && pending.purpose === purpose && pending.revision === revision
      && now() < pending.expiresAt && trustStore?.verifyProof(origin, data.credentialId, data.challenge, port, data.nonce, purpose, data.proof));
  }
  function bindSnapshot(s, snapshot) {
    const binding = randomUUID(); bindings.set(binding, { session: s, snapshot });
    // Periodic images must not immediately evict an observation waiting for a
    // decision. Entries remain bounded and never survive their connection.
    if (bindings.size > 64) bindings.delete(bindings.keys().next().value);
    // The snapshot itself never leaves the bridge. Only this fixed flag does: whether the extension bound the scroll
    // position (0.3.5+), so Relay may accept an older observation of it (lib/integrations/sharedScreen.ts). 0.3.4 never sets it.
    const scrollBound = Number.isFinite(snapshot?.viewport?.pageX) && Number.isFinite(snapshot?.viewport?.pageY);
    return { sourceId: s.id, binding, ...(scrollBound ? { scrollBound: true } : {}) };
  }
  async function route(req, res) {
    const origin = req.headers.origin;
    if (req.headers.host !== `127.0.0.1:${port}` || !ORIGIN.test(origin || '') || (session && session.origin !== origin)
      || req.socket.remoteAddress !== '127.0.0.1') return reply(res, 403, { error: 'Denied.' });
    res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'POST'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      return reply(res, 200, {});
    }
    if (req.method !== 'POST' || !['/pair', '/pair-browser', '/pair-browser-ack', '/proof', '/reconnect', '/forget', '/poll', '/result', '/authorize', '/disconnect'].includes(req.url)
      || req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(res, 400, { error: 'Invalid request.' });
    const s = session;
    if (!['/pair', '/pair-browser', '/pair-browser-ack', '/proof', '/reconnect', '/forget'].includes(req.url) && (!s || !equalSecret(req.headers.authorization, `Bearer ${s.token}`))) return reply(res, 403, { error: 'Denied.' });
    const version = revision;
    let data;
    try { data = await body(req, req.url === '/result' ? MAX_FRAME + 16_384 : 4096); }
    catch { return reply(res, 400, { error: 'Invalid request.' }); }
    if (revision !== version) return reply(res, 410, { error: 'Connection ended.' });
    if (req.url === '/pair-browser') {
      if (!pairing?.browserOnly || pairing.complete || pairing.browserCredential || session || now() >= pairing.expiresAt
        || !trustStore || !equalSecret(data?.code, pairing.code)) {
        if (pairing && ++pairing.attempts >= 12) end();
        return reply(res, 403, { error: 'Browser pairing code is invalid or expired.' });
      }
      const trustToken = randomBytes(32).toString('base64url');
      const id = trustStore.remember(origin, trustToken), receipt = randomBytes(32).toString('base64url');
      pairing.browserCredential = { origin, id, receipt };
      proofs.clear();
      return reply(res, 200, { pending: true, trustToken, receipt });
    }
    if (req.url === '/pair-browser-ack') {
      const issued = pairing?.browserCredential;
      if (!pairing?.browserOnly || pairing.complete || !issued || session || now() >= pairing.expiresAt
        || issued.origin !== origin || !equalSecret(data?.receipt, issued.receipt)) return reply(res, 403, { error: 'Browser pairing confirmation is invalid or expired.' });
      pairing.complete = true;
      delete issued.receipt;
      return reply(res, 200, { paired: true });
    }
    if (req.url === '/proof') {
      const purpose = data?.purpose;
      if (!['connect', 'automatic_connect', 'forget'].includes(purpose) || (!session && (!pairing || now() >= pairing.expiresAt))
        || (purpose !== 'forget' && (session || pairing?.browserOnly)) || (purpose === 'automatic_connect' && (!pairing?.automatic || pairing.automaticClaimed))) return reply(res, 403, { error: 'Denied.' });
      const nonce = randomBytes(32).toString('base64url');
      const proof = trustStore?.prove(origin, data?.credentialId, data?.challenge, port, nonce, purpose);
      if (purpose === 'automatic_connect' && invitation && invitation.proof !== 'accepted') invitation.proof = proof ? 'accepted' : 'rejected';
      if (!proof) return reply(res, 403, { error: 'Denied.' });
      if (purpose === 'automatic_connect') pairing.automaticClaimed = true;
      proofs.set(nonce, { origin, id: data.credentialId, challenge: data.challenge, purpose, revision, expiresAt: now() + 30_000 });
      while (proofs.size > 16) proofs.delete(proofs.keys().next().value);
      return reply(res, 200, { proof, nonce });
    }
    if (req.url === '/forget') {
      if (!consumeProof(origin, data, 'forget')) return reply(res, 403, { error: 'Denied.' });
      trustStore.revokeCredential(origin, data.credentialId);
      reply(res, 200, {});
      // Forget only the browser credential named by this proof. A fresh pairing
      // invitation may already be visible, or another credential from the same
      // extension origin may own the current share.
      if (session?.credentialId === data.credentialId) end(true, 'credential_forgotten');
      else if (pairing?.browserCredential?.origin === origin && pairing.browserCredential.id === data.credentialId) end();
      return;
    }
    if (req.url === '/pair' || req.url === '/reconnect') {
      const reconnect = req.url === '/reconnect';
      const purpose = data?.automatic === true ? 'automatic_connect' : 'connect';
      if (!pairing || pairing.browserOnly || session || now() >= pairing.expiresAt || typeof data?.name !== 'string'
        || (data?.automatic === true && !pairing.automatic)
        || (reconnect ? !consumeProof(origin, data, purpose) : !equalSecret(data?.code, pairing.code))) {
        if (pairing && ++pairing.attempts >= 12) end();
        return reply(res, 403, { error: 'Pairing code is invalid or expired.' });
      }
      // Persist only a hash through the profile adapter. A failed write does not
      // turn an unremembered browser into an apparently remembered connection.
      let trustToken, credentialId = reconnect ? data.credentialId : undefined;
      if (!reconnect && trustStore) {
        trustToken = randomBytes(32).toString('base64url');
        credentialId = trustStore.remember(origin, trustToken);
      }
      clearTimeout(pairing.timer); pairing = undefined;
      proofs.clear();
      session = { startedAt: now(), extensionVersion: fixedVersion(data?.version), token: randomBytes(32).toString('base64url'), credentialId, origin, retiredReads: new Set(), retiredInputs: new Set(), inputRevision: 0, id: `chrome:${randomUUID()}`, name: `Chrome — ${data.name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200) || 'Selected tab'}` };
      touch(session);
      if (expected !== 'unreported') extension = Object.freeze({ expected, running: session.extensionVersion, outdated: olderExtension(session.extensionVersion, expected) });
      try { onStart?.({ sourceId: session.id, automatic: data?.automatic === true, extensionVersion: session.extensionVersion, ...(extension ? { expectedExtensionVersion: expected, extensionOutdated: extension.outdated } : {}) }); } catch { /* Logging must never refuse a connection. */ }
      return reply(res, 200, { token: session.token, ...(trustToken ? { trustToken } : {}), source: { id: session.id, name: session.name } });
    }
    if (session !== s) return reply(res, 410, { error: 'Connection ended.' });
    touch(s);
    if (req.url === '/disconnect') {
      reply(res, 200, {});
      // A body with no reason at all is how extensions 0.3.0-0.3.2 disconnect; name it, so a stale extension that is
      // still enabled shows up as itself instead of as a generic disconnect.
      end(true, DISCONNECT_REASONS.has(data?.reason) ? data.reason : data && typeof data === 'object' && !('reason' in data) ? 'legacy_extension_disconnected' : 'extension_disconnected',
        { detail: fixedDetail(data?.detail) }); return;
    }
    if (req.url === '/authorize') {
      const command = s.pending;
      if (!command || !command.delivered || command.command.id !== data?.id || command.command.op !== 'execute' || command.command.expiresAt <= now()) return reply(res, 409, { error: 'Action revoked.' });
      return reply(res, 200, { authorized: true });
    }
    if (req.url === '/poll') {
      if (s.poll) return reply(res, 409, { error: 'A poll is already pending.' });
      const poll = { res, timer: setTimeout(() => { if (s.poll === poll) { s.poll = undefined; reply(res, 200, {}); } }, Math.min(pollTimeoutMs, 20_000)) };
      s.poll = poll;
      res.on('close', () => { if (s.poll === poll) { clearTimeout(poll.timer); s.poll = undefined; } });
      dispatch(s); return;
    }
    // A canceled/timed-out read may finish after a new command was queued. Its
    // authenticated late result must not end the session or satisfy that new
    // command. Revoked input has its own one-shot tombstones; neither kind can
    // authorize input or replay an operation.
    if (s.retiredReads.delete(data?.id)) return reply(res, 200, { ignored: true });
    if (s.retiredInputs.delete(data?.id)) return reply(res, 200, { ignored: true });
    const pending = s.pending;
    if (!pending || !pending.delivered || data?.id !== pending.command.id) return reply(res, 409, { error: 'Unknown result.' });
    reply(res, 200, {});
    if (data.ok !== true) {
      if (READ_OPERATIONS.has(pending.command.op) && data.error === 'read_unavailable') {
        // 0.3.7 names a frame still too large after scaling in the detail only, so older Relay versions pause on it too.
        pending.finish(readFailure(fixedDetail(data.detail) === 'capture:image_too_large' ? 'image_too_large' : 'read_unavailable')); return;
      }
      if (pending.command.op === 'execute' && data.error === 'input_interrupted') {
        // Navigation can follow the first event of an approved action. Keep the
        // selected tab view, but discard observations and report the uncertain
        // result so the caller revokes input permission. Never replay the action.
        bindings.clear(); s.inputRevision++;
        pending.finish(Object.assign(new Error('The Chrome page navigated while input was being sent. Some input may have occurred. Viewing remains connected; inspect the new page and enable control again before another action. The action was not retried.'), { code: 'chrome_input_interrupted' }));
        return;
      }
      if (pending.command.op === 'execute' && data.error === 'action_revoked') {
        bindings.clear(); s.inputRevision++;
        pending.finish(inputFailure()); return;
      }
      const recoverable = pending.command.op === 'capture' && data.error === 'frame_changed'
        || pending.command.op === 'execute' && ['stale_target', 'field_not_editable'].includes(data.error);
      if (recoverable) {
        pending.finish(Object.assign(new Error(data.error === 'frame_changed'
          ? 'The Chrome page changed while its image was being read. Wait for a fresh image.'
          : data.error === 'field_not_editable' ? 'The selected point is not an uncovered editable text or number field. No input was sent. Read the shared screen and choose the visible field.'
            : 'The Chrome tab document or viewport changed since the observed image. No input was sent. Read the shared screen again.'),
        { code: data.error === 'frame_changed' ? 'chrome_frame_changed' : data.error === 'field_not_editable' ? 'chrome_field_not_editable' : 'chrome_target_changed' }));
        return;
      }
      // A failed action has an uncertain result. Never expose arbitrary browser errors or retry it.
      const error = new Error(data.error === 'target_changed' ? 'The Chrome tab document or viewport changed. Reconnect and inspect it before another action.' : 'Chrome could not complete the tab operation. Inspect its state before reconnecting; the operation was not retried.');
      pending.finish(error);
      end(true, RESULT_END_REASONS.has(data.error) ? data.error : 'operation_failed', { op: pending.command.op, detail: fixedDetail(data.detail) }); return;
    }
    pending.finish(undefined, data.value);
  }
  function request(op, payload = {}, signal) {
    signal?.throwIfAborted();
    const s = session;
    if (!s) return Promise.reject(failure());
    const readOnly = READ_OPERATIONS.has(op);
    const inputRevision = s.inputRevision;
    let owned, rejectCancellation;
    const canceled = signal ? new Promise((_, reject) => { rejectCancellation = reject; }) : undefined;
    const cancelRead = reason => {
      if (session !== s || !owned || s.pending !== owned) return;
      if (owned.delivered) {
        s.retiredReads.add(owned.command.id);
        while (s.retiredReads.size > 64) s.retiredReads.delete(s.retiredReads.values().next().value);
      }
      owned.finish(readFailure(reason));
    };
    const cancelInput = () => {
      bindings.clear(); s.inputRevision++;
      const pending = s.pending;
      if (pending?.command.op === 'execute') {
        if (pending.delivered) {
          s.retiredInputs.add(pending.command.id);
          while (s.retiredInputs.size > 64) s.retiredInputs.delete(s.retiredInputs.values().next().value);
        }
        pending.finish(inputFailure());
      }
      rejectCancellation?.(inputFailure());
    };
    // Reads never cancel unrelated input. Revoking input immediately rejects
    // further authorization and queued input, while retaining read-only viewing.
    // Late receipts are consumed once; already dispatched input cannot be undone.
    const abort = () => {
      if (session !== s) return;
      if (!readOnly) { cancelInput(); return; }
      cancelRead('read_cancelled'); rejectCancellation?.(readFailure('read_cancelled'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    const run = serial.catch(() => {}).then(() => {
      signal?.throwIfAborted();
      if (session !== s) throw failure();
      if (!readOnly && s.inputRevision !== inputRevision) throw inputFailure();
      return new Promise((resolve, reject) => {
        const command = { id: randomUUID(), op, ...payload, expiresAt: now() + commandTimeoutMs };
        const pending = owned = { command, delivered: false, finish(error, result) {
          if (s.pending !== pending) return;
          s.pending = undefined; clearTimeout(timer);
          if (error) reject(error); else resolve(result);
        } };
        const timer = setTimeout(() => {
          if (session !== s) return;
          if (readOnly) cancelRead('read_timeout'); else end(true, 'action_timeout');
        }, commandTimeoutMs);
        s.pending = pending; dispatch(s);
      });
    });
    serial = run.catch(() => {});
    return (canceled ? Promise.race([run, canceled]) : run).finally(() => signal?.removeEventListener('abort', abort));
  }
  return {
    async begin({ automatic = false, browserOnly = false } = {}) {
      if (disposed) throw new Error('Chrome bridge is closed.');
      if (automatic && browserOnly) throw new Error('Choose either browser pairing or a current-tab request.');
      end(); const version = revision;
      invitation = automatic ? { proof: 'none' } : null;
      // Reuse the saved loopback port only after the previous listener and its
      // pending long poll have closed. Never probe ports or contact another app.
      await closingListeners;
      if (disposed || revision !== version) throw failure();
      const preferredPort = trustStore?.getPort();
      const listening = http.createServer((req, res) => { void route(req, res).catch(() => reply(res, 400, { error: 'Invalid request.' })); });
      server = listening; listening.requestTimeout = 5000; listening.headersTimeout = 5000;
      listening.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
      const listen = value => new Promise((resolve, reject) => {
        const cleanup = () => {
          listening.removeListener('listening', ready); listening.removeListener('error', failed);
          if (pendingListen?.server === listening) pendingListen = undefined;
        };
        const failed = cause => { cleanup(); reject(cause); };
        const ready = () => { cleanup(); resolve(); };
        pendingListen = { server: listening, reject: failed };
        listening.once('error', failed); listening.once('listening', ready); listening.listen(value, '127.0.0.1');
      });
      try {
        try { await listen(preferredPort || 0); }
        catch (cause) {
          if (!preferredPort || cause?.code !== 'EADDRINUSE' || server !== listening || revision !== version) throw cause;
          await listen(0); // A collision needs a fresh pairing code, never a scan.
        }
        if (server !== listening || revision !== version) { listening.close(); throw failure(); }
        // Bound to a TCP port just above, so the address is never a pipe name (string) or null.
        port = /** @type {import('node:net').AddressInfo} */ (listening.address()).port; trustStore?.setPort(port);
      } catch (cause) { if (server === listening) end(); throw cause; }
      const code = `${port}.${randomBytes(16).toString('hex')}`, expiresAt = now() + pairTtlMs;
      pairing = { code, expiresAt, automatic: automatic === true, browserOnly: browserOnly === true, attempts: 0, timer: setTimeout(() => { if (pairing?.code === code) end(); }, pairTtlMs) };
      pairing.timer.unref();
      return { code, expiresAt, remembered: Boolean(trustStore?.hasTrusted()) && preferredPort === port };
    },
    status() { return session ? { state: 'connected', source: { id: session.id, name: session.name } } : pairing && now() < pairing.expiresAt ? { state: pairing.complete ? 'paired' : 'pairing' } : { state: 'idle' }; },
    active: () => Boolean(session),
    hasRemembered() { try { return Boolean(trustStore?.hasTrusted()); } catch { return false; } },
    /** The bundled and the running extension version as of the latest session, or null before one connected. */
    extension: () => extension,
    /** The latest automatic invitation's proof outcome ('none' | 'rejected' | 'accepted'), or null. */
    invitation: () => invitation && { proof: invitation.proof },
    /** Relay's own Forget. Ends any share or invitation first, then removes every remembered browser. */
    forgetBrowsers() { end(); return trustStore?.forgetAll?.() ?? 0; },
    target: () => session ? { id: session.id, name: session.name } : null,
    availability: async () => ({ available: Boolean(session), ...(session ? {} : { reason: 'unavailable' }) }),
    async currentTab(signal) {
      const s = session;
      const value = await request('current_tab', {}, signal);
      if (session !== s || typeof value?.matches !== 'boolean') throw readFailure('current_tab_unavailable');
      return value.matches;
    },
    reset: () => end(),
    dispose() { disposed = true; end(); return closingListeners; },
    async capture(signal) {
      const s = session;
      const value = await request('capture', {}, signal);
      if (session !== s || typeof value?.data !== 'string' || value.data.length > MAX_FRAME || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.data)
        || !validSnapshot(value.snapshot)) { end(true, 'invalid_capture'); throw new Error('Chrome returned an invalid or oversized page image or missing image binding. Update the Chrome extension.'); }
      return { data: value.data, target: bindSnapshot(s, value.snapshot) };
    },
    async inspect(sourceId, signal) {
      const s = session;
      if (!s || sourceId !== s.id) throw failure();
      const snapshot = await request('inspect', {}, signal);
      if (session !== s || !validSnapshot(snapshot)) { end(true, 'invalid_inspection'); throw failure(); }
      return bindSnapshot(s, snapshot);
    },
    async execute(target, action, signal) {
      const binding = bindings.get(target?.binding);
      if (!session || !binding || binding.session !== session || target.sourceId !== session.id) throw failure();
      const value = await request('execute', { expected: binding.snapshot, action: actionPayload(action) }, signal);
      if (value?.executed !== true) { end(true, 'invalid_execution'); throw failure(); }
      return { executed: true };
    },
  };
}
