import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs, { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChromeTabTrustStore } from '../electron/chrome-tab-trust.js';

const origin = `chrome-extension://${'a'.repeat(32)}`;
const otherOrigin = `chrome-extension://${'b'.repeat(32)}`;
const secret = () => randomBytes(32).toString('base64url');
function fixture(t) {
  const root = fileURLToPath(new URL('./.tmp/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'relay-chrome-trust-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'profile', 'chrome-tab-trust.json');
  return { directory, filePath, open: () => createChromeTabTrustStore({ filePath }) };
}

test('browser trust persists without a raw browser secret and is bound to the exact extension origin', t => {
  const f = fixture(t), token = secret(), store = f.open();
  assert.equal(store.hasTrusted(), false);
  assert.equal(existsSync(f.filePath), false);
  store.remember(origin, token);
  assert.equal(store.verify(origin, token), true);
  assert.equal(store.verify(otherOrigin, token), false);
  assert.equal(store.verify(`${origin}/`, token), false);
  assert.equal(store.verify(origin, secret()), false);
  const persisted = readFileSync(f.filePath, 'utf8');
  assert.equal(persisted.includes(token), false);
  assert.equal(persisted.includes('session'), false);
  assert.equal(f.open().verify(origin, token), true);
  assert.equal(f.open().hasTrusted(), true);
  if (process.platform !== 'win32') assert.equal(lstatSync(f.filePath).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(f.directory, 'profile')), ['chrome-tab-trust.json']);
});

test("Relay's own Forget removes every remembered browser for good and keeps the loopback port", t => {
  // The extension's /forget reaches Relay only while it waits for a page request; Relay needs its own (audit, 2026-10-21).
  const f = fixture(t), store = f.open(), first = secret(), second = secret();
  store.setPort(41234); store.remember(origin, first); store.remember(otherOrigin, second);
  assert.equal(store.forgetAll(), 2);
  assert.equal(store.hasTrusted(), false); assert.equal(store.verify(origin, first), false); assert.equal(store.verify(otherOrigin, second), false);
  const reopened = f.open();
  assert.equal(reopened.hasTrusted(), false, 'it survives a restart');
  assert.equal(reopened.getPort(), 41234, 'the port is kept, so a new pairing code is the only step');
  assert.equal(reopened.forgetAll(), 0);
});

test('preferred loopback port survives restart and invalid port changes leave the saved state untouched', t => {
  const f = fixture(t), store = f.open();
  assert.equal(store.getPort(), undefined);
  store.setPort(49152);
  assert.equal(f.open().getPort(), 49152);
  for (const port of [0, 80, -1, 65536, 123.5, '49152', null, NaN]) assert.throws(() => store.setPort(port), /Invalid remembered/);
  assert.equal(f.open().getPort(), 49152);
});

test('a fresh challenge proves the remembered server without exposing its credential and binds origin and exact port', t => {
  const f = fixture(t), token = secret(), challenge = secret(), nonce = secret(), purpose = 'connect', store = f.open();
  store.remember(origin, token);
  const key = createHash('sha256').update(origin).update('\0').update(Buffer.from(token, 'base64url')).digest();
  const id = createHash('sha256').update('relay-tab-credential-v1\0').update(key).digest('hex');
  const before = readFileSync(f.filePath, 'utf8');
  const proof = store.prove(origin, id, challenge, 49152, nonce, purpose);
  const expected = createHmac('sha256', key).update(JSON.stringify(['relay-tab-server-v1', origin, 49152, challenge, nonce, purpose])).digest('base64url');
  assert.equal(proof, expected);
  assert.notEqual(proof, token); assert.notEqual(proof, key.toString('base64url'));
  assert.equal(f.open().prove(origin, id, challenge, 49152, nonce, purpose), proof, 'only profile trust is needed after restart');
  assert.notEqual(store.prove(origin, id, secret(), 49152, nonce, purpose), proof, 'proof cannot be replayed against a fresh challenge');
  assert.notEqual(store.prove(origin, id, challenge, 49153, nonce, purpose), proof, 'a proof from a new port cannot authenticate the occupied old port');
  assert.notEqual(store.prove(origin, id, challenge, 49152, secret(), purpose), proof, 'server nonce is bound');
  assert.notEqual(store.prove(origin, id, challenge, 49152, nonce, 'forget'), proof, 'operation is bound');
  assert.equal(store.prove(otherOrigin, id, challenge, 49152, nonce, purpose), undefined);
  assert.equal(store.prove(origin, 'f'.repeat(64), challenge, 49152, nonce, purpose), undefined);
  assert.equal(store.prove(origin, id, `${'A'.repeat(42)}B`, 49152, nonce, purpose), undefined);
  assert.equal(store.prove(origin, id, 'short', 49152, nonce, purpose), undefined);
  assert.equal(store.prove(origin, id, challenge, 80, nonce, purpose), undefined);
  assert.equal(store.prove(origin, id, challenge, 49152, 'short', purpose), undefined);
  assert.equal(store.prove(origin, id, challenge, 49152, nonce, 'capture'), undefined);
  assert.equal(readFileSync(f.filePath, 'utf8'), before, 'challenge proof persists no nonce or active-session data');
  store.revoke(origin, token);
  assert.equal(store.prove(origin, id, challenge, 49152, nonce, purpose), undefined, 'forget also revokes server proof');
});

test('client proof is role-separated and binds both challenges, purpose, origin and port before revoking a credential', t => {
  const f = fixture(t), token = secret(), challenge = secret(), nonce = secret(), purpose = 'forget', port = 49152, store = f.open();
  store.remember(origin, token);
  const key = createHash('sha256').update(origin).update('\0').update(Buffer.from(token, 'base64url')).digest();
  const id = createHash('sha256').update('relay-tab-credential-v1\0').update(key).digest('hex');
  const proof = createHmac('sha256', key).update(JSON.stringify(['relay-tab-client-v1', origin, port, challenge, nonce, purpose])).digest('base64url');
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, purpose, proof), true);
  assert.equal(f.open().verifyProof(origin, id, challenge, port, nonce, purpose, proof), true);
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, purpose, store.prove(origin, id, challenge, port, nonce, purpose)), false, 'server proof cannot reflect as a client proof');
  assert.equal(store.verifyProof(otherOrigin, id, challenge, port, nonce, purpose, proof), false);
  assert.equal(store.verifyProof(origin, '0'.repeat(64), challenge, port, nonce, purpose, proof), false);
  assert.equal(store.verifyProof(origin, id, secret(), port, nonce, purpose, proof), false);
  assert.equal(store.verifyProof(origin, id, challenge, port + 1, nonce, purpose, proof), false);
  assert.equal(store.verifyProof(origin, id, challenge, port, secret(), purpose, proof), false);
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, 'connect', proof), false);
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, purpose, token), false);
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, purpose, 'invalid'), false);
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, purpose, `${'A'.repeat(42)}B`), false);
  assert.equal(store.revokeCredential(otherOrigin, id), false);
  assert.equal(store.revokeCredential(origin, id), true);
  assert.equal(store.verifyProof(origin, id, challenge, port, nonce, purpose, proof), false);
  assert.equal(f.open().hasTrusted(), false);
});

test('only eight browser credentials are retained, repeated pairing does not create duplicates, and revocation survives restart', t => {
  const f = fixture(t), store = f.open(), tokens = Array.from({ length: 9 }, secret);
  for (const token of tokens.slice(0, 8)) store.remember(origin, token);
  store.remember(origin, tokens[0]);
  store.remember(origin, tokens[8]);
  assert.equal(store.verify(origin, tokens[0]), true);
  assert.equal(store.verify(origin, tokens[1]), false);
  assert.equal(store.verify(origin, tokens[8]), true);
  assert.equal(JSON.parse(readFileSync(f.filePath, 'utf8')).browsers.length, 8);
  assert.equal(store.revoke(otherOrigin, tokens[0]), false);
  assert.equal(store.revoke(origin, tokens[0]), true);
  assert.equal(f.open().verify(origin, tokens[0]), false);
  for (const token of tokens.slice(2)) store.revoke(origin, token);
  assert.equal(store.hasTrusted(), false);
  assert.equal(f.open().hasTrusted(), false);
});

test('invalid origins and noncanonical or short secrets cannot be remembered or verified', t => {
  const f = fixture(t), store = f.open(), token = secret();
  for (const invalidOrigin of ['https://example.test', 'null', `${origin}/`, `chrome-extension://${'z'.repeat(32)}`]) {
    assert.throws(() => store.remember(invalidOrigin, token), /Invalid remembered/);
    assert.equal(store.verify(invalidOrigin, token), false);
  }
  for (const invalid of ['', 'a'.repeat(42), `${'A'.repeat(42)}B`, `${token}=`, 'private-token\n', null, {}]) {
    assert.throws(() => store.remember(origin, invalid), /Invalid remembered/);
    assert.equal(store.verify(origin, invalid), false);
    assert.equal(store.revoke(origin, invalid), false);
  }
  assert.equal(existsSync(f.filePath), false);
});

test('corrupt, oversized and directory trust files fail closed without overwriting evidence', t => {
  const f = fixture(t);
  mkdirSync(join(f.directory, 'profile'));
  const invalid = ['not-json', JSON.stringify({ version: 2, browsers: [] }), JSON.stringify({ version: 1, port: 0, browsers: [] }),
    JSON.stringify({ version: 1, browsers: [{ origin, hash: 'token-not-hash' }] }), 'x'.repeat(16_385)];
  for (const text of invalid) {
    writeFileSync(f.filePath, text);
    assert.throws(f.open, /Could not read remembered/);
    assert.equal(readFileSync(f.filePath, 'utf8'), text);
  }
  rmSync(f.filePath);
  mkdirSync(f.filePath);
  assert.throws(f.open, /Could not read remembered/);
});

test('a failed atomic update never grants unsaved trust or destroys the in-memory previous trust', t => {
  const f = fixture(t), first = secret(), second = secret(), store = f.open();
  store.remember(origin, first);
  rmSync(f.filePath);
  mkdirSync(f.filePath);
  assert.throws(() => store.remember(origin, second), /Could not save remembered/);
  assert.equal(store.verify(origin, second), false);
  assert.equal(store.verify(origin, first), true);
  assert.throws(() => store.revoke(origin, first), /Could not save remembered/);
  assert.equal(store.verify(origin, first), true);
  assert.deepEqual(readdirSync(join(f.directory, 'profile')), ['chrome-tab-trust.json']);
});

test('temporary rename locks retry the same atomic replacement and preserve saved browser trust', t => {
  const f = fixture(t), first = secret(), second = secret(), store = f.open();
  store.remember(origin, first);
  const original = fs.renameSync; let attempts = 0;
  t.mock.method(fs, 'renameSync', (source, target) => {
    attempts++;
    assert.equal(store.verify(origin, second), false, 'new trust is not visible until the atomic replacement succeeds');
    assert.equal(f.open().verify(origin, first), true, 'the old complete file remains readable during contention');
    if (attempts <= 3) throw Object.assign(new Error('Fixture: target briefly held open'), { code: ['EPERM', 'EBUSY', 'EACCES'][attempts - 1] });
    return original(source, target);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  store.remember(origin, second);
  assert.equal(attempts, 4);
  assert.equal(store.verify(origin, second), true); assert.equal(f.open().verify(origin, second), true);
  assert.deepEqual(readdirSync(join(f.directory, 'profile')), ['chrome-tab-trust.json']);
});

test('persistent rename locks stop after bounded retries without changing trust or leaving a temporary file', t => {
  const f = fixture(t), token = secret(), store = f.open();
  store.remember(origin, token);
  const before = readFileSync(f.filePath, 'utf8'); let attempts = 0;
  t.mock.method(fs, 'renameSync', () => { attempts++; throw Object.assign(new Error('Fixture: persistent lock'), { code: 'EPERM' }); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => store.revoke(origin, token), /Could not save remembered/);
  assert.equal(attempts, 6);
  assert.equal(store.verify(origin, token), true); assert.equal(readFileSync(f.filePath, 'utf8'), before);
  assert.deepEqual(readdirSync(join(f.directory, 'profile')), ['chrome-tab-trust.json']);
});

test('non-contention rename failures are not retried and a changed destination is not overwritten', t => {
  const f = fixture(t), token = secret(), store = f.open();
  store.remember(origin, token);
  const before = readFileSync(f.filePath, 'utf8'); let attempts = 0, redirect = false;
  t.mock.method(fs, 'renameSync', () => {
    attempts++;
    if (redirect) {
      rmSync(f.filePath); mkdirSync(f.filePath);
      throw Object.assign(new Error('Fixture: destination changed during contention'), { code: 'EPERM' });
    }
    throw Object.assign(new Error('Fixture: disk full'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => store.revoke(origin, token), /Could not save remembered/);
  assert.equal(attempts, 1); assert.equal(readFileSync(f.filePath, 'utf8'), before);
  redirect = true;
  assert.throws(() => store.revoke(origin, token), /Could not save remembered/);
  assert.equal(attempts, 2, 'the replacement directory is rejected before another rename attempt');
  assert.equal(lstatSync(f.filePath).isDirectory(), true); assert.equal(store.verify(origin, token), true);
  assert.deepEqual(readdirSync(join(f.directory, 'profile')), ['chrome-tab-trust.json']);
});

test('a trust file cannot be redirected through a symbolic link', t => {
  const f = fixture(t), target = join(f.directory, 'target.json');
  mkdirSync(join(f.directory, 'profile'));
  writeFileSync(target, JSON.stringify({ version: 1, browsers: [] }));
  try { symlinkSync(target, f.filePath, 'file'); }
  catch (error) { if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) { t.skip('Creating Windows file symlinks requires Developer mode.'); return; } throw error; }
  assert.throws(f.open, /Could not read remembered/);
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { version: 1, browsers: [] });
});
