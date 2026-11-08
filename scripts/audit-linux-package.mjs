// Inspect the real unpacked Linux payload. This is integrity evidence, not an
// application launch or a substitute for native model/desktop tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const option = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const arch = option('arch') || process.arch;
assert.ok(['arm64', 'x64'].includes(arch), 'Choose --arch=arm64 or --arch=x64');
const dist = resolve(option('dist') || join(root, 'dist'));
const folder = realpathSync(join(dist, arch === 'x64' ? 'linux-unpacked' : 'linux-arm64-unpacked'));
const app = join(folder, 'resources', 'app');
const manifest = JSON.parse(readFileSync(join(dist, `manifest-linux-${arch}.json`), 'utf8'));
assert.equal(manifest.platform, 'linux'); assert.equal(manifest.arch, arch);
assert.equal(JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version, manifest.version);
const expected = new Map(manifest.files.map(file => [file.path, file.sha256]));
const native = [], payload = new Set();
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
function visit(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name), path = relative(folder, file).replaceAll('\\', '/');
    assert.equal(lstatSync(file).isSymbolicLink(), false, `Unexpected packaged link: ${path}`);
    if (entry.isDirectory()) { visit(file); continue; }
    const header = Buffer.alloc(20), fd = openSync(file, 'r');
    let length;
    try { length = readSync(fd, header, 0, header.length, 0); } finally { closeSync(fd); }
    if (length >= 20 && header.toString('hex', 0, 4) === '7f454c46') {
      assert.equal(header[4], 2, `Expected a 64-bit ELF: ${path}`);
      assert.equal(header[5], 1, `Expected little-endian ELF: ${path}`);
      const machine = header.readUInt16LE(18);
      assert.equal(machine, arch === 'arm64' ? 183 : 62, `Wrong ELF architecture: ${path}`);
      native.push({ path, machine, sha256: sha(file) });
    }
    if (file.startsWith(app + sep)) {
      const name = relative(app, file).replaceAll('\\', '/');
      assert.ok(expected.has(name), `Unmanifested application file: ${name}`);
      assert.equal(sha(file), expected.get(name), `Changed application file: ${name}`);
      payload.add(name);
    }
  }
}
visit(folder);
assert.equal(payload.size, expected.size, 'Missing manifest entries');
assert.ok(native.some(file => file.path === 'relay-ai'), 'Main executable must be native ELF');
assert.ok(native.some(file => file.path.endsWith('.node')), 'Native Node modules must be present');
const proof = { passed: true, checkedAt: new Date().toISOString(), scope: 'Static actual Linux package integrity and ELF architecture; no execution claim',
  arch, version: manifest.version, sourceDigest: manifest.sourceDigest, buildId: manifest.buildId, verifiedPayloadFiles: payload.size, native };
writeFileSync(join(dist, `audit-linux-${arch}.json`), JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify({ ...proof, native: native.length }));
