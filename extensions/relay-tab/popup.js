const code = document.querySelector('#code'), pair = document.querySelector('#pair'), status = document.querySelector('#status');
const pairing = document.querySelector('#pairing'), forget = document.querySelector('#forget'), automatic = document.querySelector('#automatic');
const sharing = document.querySelector('#sharing'), endShare = document.querySelector('#stop');
let value = {}, firstPairAutomatic = true, busy = false;
let revision = 0, observing = false, actionError = false;
function restoreFocus(previous) {
  if (!previous || previous === document.body || document.activeElement !== document.body) return;
  if (!previous.closest('[hidden]')) previous.focus();
  else if (!sharing.hidden) endShare.focus();
  else if (!pairing.hidden) code.focus();
  else automatic.focus();
}
function render(next) {
  value = next || {};
  const connected = value.state === 'connected';
  pairing.hidden = connected || Boolean(value.remembered); pair.hidden = pairing.hidden;
  sharing.hidden = !connected;
  forget.hidden = connected || !value.remembered;
  automatic.checked = value.remembered ? value.automatic === true : firstPairAutomatic;
  if (value.remembered && code.value) code.value = '';
  status.textContent = value.error || (connected ? `Sharing with Relay · ${value.name}` : value.remembered
    ? value.automatic ? 'Browser paired · no tab shared. Ask Relay to read your active tab, no popup needed.'
      : 'Browser paired · no tab shared. Enable automatic reading below to use your current page.'
    : 'In Relay, choose Add source → Chrome → Pair Chrome browser.');
}
async function request(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply || !['idle', 'connected'].includes(reply.state)) throw new Error('Missing connection status');
  return reply;
}

// Relay can connect or stop a tab while this popup is open. Leave controls enabled and
// ignore snapshots taken before a user action, even when the response arrives later.
async function observeStatus() {
  if (busy || observing || document.hidden || (value.state === 'idle' && !value.remembered)) return;
  observing = true;
  const ticket = revision;
  try {
    const reply = await request({ action: 'status', observe: true });
    if (ticket !== revision || document.hidden) return;
    const unchanged = ['state', 'name', 'remembered', 'automatic'].every(key => value[key] === reply[key]);
    // A failed preference change can have an error that the next idle snapshot omits.
    if (unchanged && (reply.error === value.error || (actionError && !reply.error))) return;
    actionError = false;
    const previous = document.activeElement;
    render(reply);
    restoreFocus(previous);
  } catch {
    const warning = 'Cannot verify tab sharing. Check Relay for the current status.';
    if (ticket === revision && value.error !== warning) {
      actionError = false;
      render({ ...value, error: warning });
    }
  } finally { observing = false; }
}
async function send(message) {
  if (busy) return;
  revision++;
  actionError = false;
  const previous = document.activeElement;
  busy = true;
  for (const control of [code, pair, forget, automatic, endShare]) control.disabled = true;
  status.textContent = message.action === 'pairBrowser' ? 'Pairing this browser with Relay. This can take up to 20 seconds.'
    : message.action === 'disconnect' ? 'Stopping tab sharing…'
    : message.action === 'forget' ? 'Forgetting the saved pairing.'
      : message.action === 'automatic' ? 'Saving your preference.' : 'Checking browser pairing.';
  try {
    const reply = await request(message);
    actionError = message.action !== 'status' && Boolean(reply.error);
    render(reply);
  } catch { render({ ...value, error: 'The extension could not respond. Open it again to check browser pairing.' }); }
  finally {
    busy = false;
    for (const control of [code, pair, forget, automatic, endShare]) control.disabled = false;
    restoreFocus(previous);
  }
}
pair.addEventListener('click', () => { void send({ action: 'pairBrowser', code: code.value.trim(), allowAutomatic: automatic.checked }); });
code.addEventListener('keydown', event => { if (!event.isComposing && event.key === 'Enter' && code.value.trim()) pair.click(); });
endShare.addEventListener('click', () => { void send({ action: 'disconnect' }); });
automatic.addEventListener('change', () => {
  if (value.remembered) void send({ action: 'automatic', enabled: automatic.checked });
  else firstPairAutomatic = automatic.checked;
});
forget.addEventListener('click', () => { code.value = ''; void send({ action: 'forget' }); });
void send({ action: 'status' });
const view = document.defaultView;
if (view) {
  const timer = view.setInterval(observeStatus, 1000);
  view.addEventListener('pagehide', () => { revision++; view.clearInterval(timer); }, { once: true });
}
