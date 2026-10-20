const code = document.querySelector('#code'), pair = document.querySelector('#pair'), status = document.querySelector('#status');
const pairing = document.querySelector('#pairing'), forget = document.querySelector('#forget'), automatic = document.querySelector('#automatic');
let value = {}, firstPairAutomatic = true, busy = false;
function render(next) {
  value = next || {};
  const connected = value.state === 'connected';
  pairing.hidden = Boolean(value.remembered); pair.hidden = Boolean(value.remembered);
  forget.hidden = !value.remembered;
  automatic.checked = value.remembered ? value.automatic === true : firstPairAutomatic;
  if (value.remembered) code.value = '';
  status.textContent = value.error || (connected ? `Sharing: ${value.name}` : value.remembered
    ? value.automatic ? 'Browser paired. Ask Relay to read your current Chrome page; no popup or tab connection is needed.'
      : 'Browser paired. Enable automatic reading above to use the current page from Relay.'
    : 'Choose Pair Chrome browser in Relay, then paste its code here. No page is read during pairing.');
}
async function send(message) {
  if (busy) return;
  busy = true;
  for (const control of [code, pair, forget, automatic]) control.disabled = true;
  status.textContent = message.action === 'pairBrowser' ? 'Pairing this browser with Relay. This can take up to 20 seconds.'
    : message.action === 'forget' ? 'Forgetting the saved pairing.'
      : message.action === 'automatic' ? 'Saving your preference.' : 'Checking browser pairing.';
  try {
    const reply = await chrome.runtime.sendMessage(message);
    if (!reply || !['idle', 'connected'].includes(reply.state)) throw new Error('Missing connection status');
    render(reply);
  } catch { render({ ...value, error: 'The extension could not respond. Open it again to check browser pairing.' }); }
  finally {
    busy = false;
    for (const control of [code, pair, forget, automatic]) control.disabled = false;
  }
}
pair.addEventListener('click', () => { void send({ action: 'pairBrowser', code: code.value.trim(), allowAutomatic: automatic.checked }); });
automatic.addEventListener('change', () => {
  if (value.remembered) void send({ action: 'automatic', enabled: automatic.checked });
  else firstPairAutomatic = automatic.checked;
});
forget.addEventListener('click', () => { code.value = ''; void send({ action: 'forget' }); });
void send({ action: 'status' });
