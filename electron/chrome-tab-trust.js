import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

const ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_BYTES = 16_384;
const MAX_BROWSERS = 8;
const RENAME_DELAYS = [20, 40, 60, 80, 100];
const BUSY_RENAME = new Set(['EPERM', 'EBUSY', 'EACCES']);
const validPort = value => Number.isInteger(value) && value >= 1024 && value <= 65535;
const blank = () => ({ version: 1, browsers: [] });
const storageError = () => new Error('Could not save remembered Chrome connections. Check this application\'s profile folder and try again.');

function secretBytes(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const bytes = Buffer.from(token, 'base64url');
  return bytes.length === 32 && bytes.toString('base64url') === token ? bytes : null;
}
function secretHash(origin, token) {
  if (!ORIGIN.test(origin || '')) return null;
  const bytes = secretBytes(token);
  if (!bytes) return null;
  return createHash('sha256').update(origin).update('\0').update(bytes).digest('hex');
}
function credentialBytes(hash) {
  return createHash('sha256').update('relay-tab-credential-v1\0').update(Buffer.from(hash, 'hex')).digest();
}

function regularFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error('Invalid trust file.');
  return stat;
}

function readState(filePath) {
  let fd;
  try {
    regularFile(filePath);
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Invalid trust file.');
    const value = JSON.parse(readFileSync(fd, 'utf8'));
    if (!value || value.version !== 1 || !Array.isArray(value.browsers) || value.browsers.length > MAX_BROWSERS
      || (value.port !== undefined && !validPort(value.port))
      || value.browsers.some(item => !item || !ORIGIN.test(item.origin || '') || !HASH.test(item.hash || '')))
      throw new Error('Invalid trust data.');
    const browsers = value.browsers.map(({ origin, hash }) => ({ origin, hash }));
    if (new Set(browsers.map(({ origin, hash }) => `${origin}:${hash}`)).size !== browsers.length) throw new Error('Invalid trust data.');
    return { version: 1, ...(value.port === undefined ? {} : { port: value.port }), browsers };
  } catch (error) {
    if (error?.code === 'ENOENT') return blank();
    throw new Error('Could not read remembered Chrome connections. Check this application\'s profile folder before pairing again.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Profile-local browser trust, independent of capture/input grants. The saved
 * origin-bound digest is a sensitive HMAC key, not the raw browser token. Keep
 * this profile file out of exports and diagnostics. Current sessions are never
 * persisted. Windows inherits the profile ACL; POSIX creation is owner-only. */
export function createChromeTabTrustStore({ filePath } = {}) {
  if (typeof filePath !== 'string' || !isAbsolute(filePath)) throw new Error('Chrome trust needs an absolute profile file path.');
  const path = resolve(filePath);
  let state = readState(path);

  function commit(next) {
    let temporary, fd;
    try {
      const directory = dirname(path);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const parent = lstatSync(directory);
      if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error('Invalid profile folder.');
      if (existsSync(path)) regularFile(path);
      temporary = `${path}.${randomBytes(12).toString('hex')}.tmp`;
      fd = openSync(temporary, 'wx', 0o600);
      writeFileSync(fd, `${JSON.stringify(next)}\n`, 'utf8');
      fsyncSync(fd);
      closeSync(fd); fd = undefined;
      // Windows scanners/readers can briefly hold the target without allowing
      // replacement. Retry only the atomic rename, never write over or delete
      // the previous file. Recheck the directory and target before each retry.
      for (let attempt = 0; ; attempt++) {
        const currentParent = lstatSync(directory);
        if (!currentParent.isDirectory() || currentParent.isSymbolicLink()
          || currentParent.dev !== parent.dev || currentParent.ino !== parent.ino) throw new Error('Profile folder changed.');
        if (existsSync(path)) regularFile(path);
        try { renameSync(temporary, path); break; }
        catch (error) {
          if (attempt >= RENAME_DELAYS.length || !BUSY_RENAME.has(error?.code)) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_DELAYS[attempt]);
        }
      }
      temporary = undefined;
      state = next;
    } catch {
      throw storageError();
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* Preserve the storage error. */ } }
      if (temporary) { try { unlinkSync(temporary); } catch { /* No token was written to the temporary file. */ } }
    }
  }
  function find(origin, token) {
    const hash = secretHash(origin, token);
    if (!hash) return -1;
    const bytes = Buffer.from(hash, 'hex');
    return state.browsers.findIndex(item => item.origin === origin && timingSafeEqual(Buffer.from(item.hash, 'hex'), bytes));
  }
  function findCredential(origin, credentialId) {
    if (!ORIGIN.test(origin || '') || typeof credentialId !== 'string' || !HASH.test(credentialId)) return -1;
    const requested = Buffer.from(credentialId, 'hex');
    return state.browsers.findIndex(item => item.origin === origin && timingSafeEqual(
      credentialBytes(item.hash), requested));
  }
  function proofFor(role, origin, credentialId, challenge, port, nonce, purpose) {
    if (!secretBytes(challenge) || !secretBytes(nonce) || !validPort(port) || !['connect', 'automatic_connect', 'forget'].includes(purpose)) return undefined;
    const index = findCredential(origin, credentialId);
    if (index < 0) return undefined;
    const key = Buffer.from(state.browsers[index].hash, 'hex');
    const message = JSON.stringify([`relay-tab-${role}-v1`, origin, port, challenge, nonce, purpose]);
    return createHmac('sha256', key).update(message).digest();
  }
  return Object.freeze({
    getPort: () => state.port,
    setPort(port) {
      if (!validPort(port)) throw new Error('Invalid remembered Chrome connection port.');
      if (state.port !== port) commit({ ...state, port });
    },
    remember(origin, token) {
      const hash = secretHash(origin, token);
      if (!hash) throw new Error('Invalid remembered Chrome connection.');
      const browsers = state.browsers.filter(item => item.origin !== origin || item.hash !== hash);
      browsers.push({ origin, hash });
      commit({ ...state, browsers: browsers.slice(-MAX_BROWSERS) });
      return credentialBytes(hash).toString('hex');
    },
    // Mutual proofs bind both random challenges, this endpoint and the intended
    // operation. The bridge owns nonce expiry and one-time consumption; neither
    // a remembered secret nor its digest needs to cross the socket again.
    prove: (origin, credentialId, challenge, port, nonce, purpose) => proofFor('server', origin, credentialId, challenge, port, nonce, purpose)?.toString('base64url'),
    verifyProof(origin, credentialId, challenge, port, nonce, purpose, proof) {
      const received = secretBytes(proof), expected = proofFor('client', origin, credentialId, challenge, port, nonce, purpose);
      return Boolean(received && expected && timingSafeEqual(received, expected));
    },
    // Only the bridge calls this, after it verifies and consumes a forget proof.
    revokeCredential(origin, credentialId) {
      const index = findCredential(origin, credentialId);
      if (index < 0) return false;
      commit({ ...state, browsers: state.browsers.filter((_, position) => position !== index) });
      return true;
    },
    verify: (origin, token) => find(origin, token) >= 0,
    revoke(origin, token) {
      const index = find(origin, token);
      if (index < 0) return false;
      commit({ ...state, browsers: state.browsers.filter((_, position) => position !== index) });
      return true;
    },
    hasTrusted: () => state.browsers.length > 0,
    // Relay's own Forget: the extension's /forget reaches Relay only while it listens for a page request, so a browser
    // forgotten in Chrome (or paired with Fixer instead) otherwise stayed "paired" here for good. The port is kept.
    forgetAll() {
      const count = state.browsers.length;
      if (count) commit({ ...state, browsers: [] });
      return count;
    },
  });
}
