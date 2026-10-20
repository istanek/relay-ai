import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../extensions/relay-tab/popup.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function popup() {
  const nodes = new Map(), requests = [];
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', hidden: false, disabled: false, textContent: '', listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; }, focus() {} });
    return nodes.get(id);
  };
  runInNewContext(source, { document: { querySelector: get }, chrome: { runtime: {
    sendMessage(message) { return new Promise((resolve, reject) => requests.push({ message, resolve, reject })); },
  } } });
  return { get, requests };
}

test('popup displays connection progress until the bounded background attempt answers', async () => {
  const { get, requests } = popup();
  assert.match(get('#status').textContent, /Checking/);
  requests[0].resolve({ state: 'idle', remembered: false }); await tick();
  get('#code').value = '9000.' + 'a'.repeat(32);
  get('#pair').listeners.click();
  assert.match(get('#status').textContent, /Pairing.*20 seconds/);
  assert.equal(get('#pair').disabled, true);
  assert.equal(get('#code').disabled, true);
  get('#pair').listeners.click();
  assert.equal(requests.length, 2, 'a pending attempt cannot be submitted twice');
  requests[1].resolve({ state: 'idle', remembered: false, error: 'Connection timed out. Try again.' }); await tick();
  assert.match(get('#status').textContent, /timed out/);
  assert.equal(get('#pair').disabled, false);
  assert.equal(get('#code').disabled, false);
  assert.notEqual(get('#code').value, '', 'an unsuccessful attempt preserves the code for retry');
  get('#pair').listeners.click();
  requests[2].resolve({ state: 'idle', remembered: true, automatic: true }); await tick();
  assert.match(get('#status').textContent, /Browser paired.*no popup/);
  assert.equal(get('#pair').hidden, true);
  assert.equal(get('#code').value, '');
});

test('popup reports an absent or rejected response instead of silently displaying unpaired state', async () => {
  for (const reject of [false, true]) {
    const { get, requests } = popup();
    requests[0].resolve({ state: 'idle', remembered: true }); await tick();
    get('#pair').listeners.click();
    if (reject) requests[1].reject(new Error('fixture error'));
    else requests[1].resolve(undefined);
    await tick();
    assert.match(get('#status').textContent, /extension could not respond/);
    assert.equal(get('#pair').disabled, false);
    assert.equal(get('#forget').hidden, false, 'an unanswered request does not erase a saved pairing');
  }
});

