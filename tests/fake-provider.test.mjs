import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fakeProvider } from './helpers.mjs';

test('the mock model preserves UTF-8 request history split across network chunks', async () => {
  let received;
  const provider = await fakeProvider((body, response) => { received = body; response.end('{}'); });
  const body = { messages: [{ role: 'assistant', content: 'Příliš žluťoučký kůň 🐾' }] };
  const bytes = Buffer.from(JSON.stringify(body));
  let client;
  try {
    const finished = new Promise((accept, reject) => {
      client = request(provider.url, { method: 'POST', headers: { 'content-type': 'application/json' } }, response => {
        response.resume(); response.once('end', () => accept(response.statusCode)); response.once('error', reject);
      });
      client.once('error', reject);
    });
    client.setNoDelay(true);
    for (let index = 0; index < bytes.length; index++) { client.write(bytes.subarray(index, index + 1)); await delay(1); }
    client.end();
    assert.equal(await finished, 200);
    assert.deepEqual(received, body);
  } finally { client?.destroy(); await provider.close(); }
});
