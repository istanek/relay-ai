import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

// A small, uncompressed ZIP with a fixed allowlist. No profile, credentials or
// user-supplied path can enter this download. Works inside the packaged ASAR too.
export const extensionFiles = ['manifest.json', 'popup.html', 'popup.js', 'popup.css', 'background.js', 'client.js', 'watcher.js', 'README.md'];
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** The version of the extension this build ships, from its own manifest; undefined if it cannot be read. */
export function bundledExtensionVersion(folder) {
  try {
    const version = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'))?.version;
    return typeof version === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version) ? version : undefined;
  } catch { return undefined; }
}
export function chromeExtensionArchive(folder) {
  const local = [], central = []; let offset = 0;
  for (const filename of extensionFiles) {
    const path = join(folder, filename), info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 256_000) throw new Error('Chrome extension package is unavailable.');
    const data = readFileSync(path), name = Buffer.from(filename), crc = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    central.push(entry, name); offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(extensionFiles.length, 8); end.writeUInt16LE(extensionFiles.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
