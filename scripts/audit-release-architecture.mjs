// Read-only structural audit. This does not run the app or establish ARM64 runtime support.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";

const root = dirname(dirname(fileURLToPath(import.meta.url))), dist = join(root, "dist");
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const architectures = (process.argv.find(value => value.startsWith("--arch="))?.slice(7) || "x64,arm64").split(",");
if (architectures.some(arch => !["x64", "arm64"].includes(arch))) throw new Error("Only Windows x64 and arm64 are supported by this audit.");
const digest = (bytes, algorithm = "sha256", encoding = "hex") => createHash(algorithm).update(bytes).digest(encoding);
const json = path => JSON.parse(readFileSync(path, "utf8"));
const fail = (condition, message) => { if (!condition) throw new Error(message); };
const portable = path => path.replaceAll("\\", "/");
function filesUnder(folder) {
  const files = [];
  const visit = path => {
    for (const item of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, item.name);
      fail(!lstatSync(file).isSymbolicLink(), `Unexpected link: ${portable(relative(root, file))}`);
      if (item.isDirectory()) visit(file); else files.push(file);
    }
  };
  visit(folder); return files.sort();
}
function machine(file) {
  const bytes = readFileSync(file);
  fail(bytes.length >= 64 && bytes.toString("ascii", 0, 2) === "MZ", `Not a PE binary: ${file}`);
  const offset = bytes.readUInt32LE(0x3c);
  fail(offset + 24 <= bytes.length && bytes.readUInt32LE(offset) === 0x4550, `Invalid PE header: ${file}`);
  const value = bytes.readUInt16LE(offset + 4);
  return { machine: `0x${value.toString(16).padStart(4, "0")}`, architecture: ({ 0x8664: "x64", 0xaa64: "arm64", 0x14c: "ia32" })[value] || "other", bytes: bytes.length, sha256: digest(bytes) };
}
function tarFiles(archive) {
  const tar = gunzipSync(archive), entries = new Map();
  const text = (buffer, start, end) => buffer.toString("utf8", start, end).split("\0")[0];
  let longName = null, paxPath = null;
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const size = Number.parseInt(text(header, 124, 136).trim() || "0", 8);
    fail(Number.isSafeInteger(size) && size >= 0 && offset + 512 + size <= tar.length, "Invalid locked archive entry");
    const data = tar.subarray(offset + 512, offset + 512 + size), type = text(header, 156, 157);
    const prefix = text(header, 345, 500), shortName = text(header, 0, 100);
    const name = paxPath || longName || (prefix ? `${prefix}/${shortName}` : shortName);
    if (type === "L") longName = text(data, 0, data.length);
    else if (type === "x" || type === "g") {
      for (let position = 0; position < data.length;) {
        const space = data.indexOf(32, position), length = Number(data.toString("ascii", position, space));
        fail(space >= 0 && Number.isSafeInteger(length) && length > 0, "Invalid archive metadata");
        const entry = data.toString("utf8", space + 1, position + length - 1);
        if (entry.startsWith("path=")) paxPath = entry.slice(5);
        position += length;
      }
    } else {
      if (type === "0" || type === "") entries.set(name.replace(/^package\//, ""), { bytes: data.length, sha256: digest(data) });
      longName = null; paxPath = null;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

const proof = { version, checkedAt: new Date().toISOString(), scope: "Static package integrity; no application or model execution", arm64NativeExecution: false,
  requestedArchitectures: architectures, source: {}, architectures: [], passed: false };
try {
  const manifest = json(join(root, "package.json")), lock = json(join(root, "package-lock.json"));
  fail(manifest.version === version && lock.version === version && lock.packages[""].version === version, "Source and lock root versions do not match the expected candidate");
  proof.source = { packageJsonSha256: digest(readFileSync(join(root, "package.json"))), lockSha256: digest(readFileSync(join(root, "package-lock.json"))), electronVersion: lock.packages["node_modules/electron"].version };
  for (const arch of architectures) {
    const folder = join(dist, arch === "x64" ? "win-unpacked" : "win-arm64-unpacked"), app = join(folder, "resources", "app");
    const report = { arch, folder: portable(relative(root, folder)), nativeBinaries: [], helperExecutables: [], nativePackages: [], passed: false };
    proof.architectures.push(report);
    fail(existsSync(join(app, "package.json")), `Packaged ${arch} application is not ready`);
    fail(json(join(app, "package.json")).version === version, `${arch} app version mismatch`);
    fail(json(join(app, ".next", "standalone", "package.json")).version === version, `${arch} standalone version mismatch`);
    // Retain inspection of existing audited runtimes while new builds use Relay AI.
    const appExe = ["Relay AI.exe", "RTX SPARK AI.exe"].map(name => join(folder, name)).find(existsSync) || join(folder, "Relay AI.exe"), appMachine = machine(appExe);
    fail(appMachine.architecture === arch, `${arch} app executable is ${appMachine.architecture}`);
    report.appExecutable = { path: portable(relative(folder, appExe)), ...appMachine };
    for (const file of filesUnder(folder)) {
      if (/\.(node|dll)$/i.test(file)) {
        const binary = { path: portable(relative(folder, file)), ...machine(file) };
        report.nativeBinaries.push(binary);
        fail(binary.architecture === arch, `${arch} package contains ${binary.architecture} native dependency: ${binary.path}`);
      } else if (/\.exe$/i.test(file) && resolve(file) !== resolve(appExe)) {
        const binary = { path: portable(relative(folder, file)), ...machine(file) };
        if (binary.architecture !== arch) {
          // Reviewed electron-builder CopyElevateHelper copies one shared NSIS
          // executable without an architecture argument, even with allowElevation=false.
          // This exact helper is not a loaded Node/DLL dependency of the app.
          const reviewedHash = "9b1fbf0c11c520ae714af8aa9af12cfd48503eedecd7398d8992ee94d1b4dc37";
          const cache = join(resolve(process.env.ELECTRON_BUILDER_CACHE || join(root, ".release/builder-cache")), "nsis-3.0.4.1/nsis-3.0.4.1-1mx3n/elevate.exe");
          fail(binary.path === "resources/elevate.exe" && binary.architecture === "ia32" && binary.sha256 === reviewedHash
            && existsSync(cache) && digest(readFileSync(cache)) === reviewedHash,
          `${arch} helper requires individual compatibility review: ${binary.path} (${binary.architecture})`);
          binary.compatibilityException = { reason: "Shared 32-bit NSIS helper copied by electron-builder independently of target architecture; per-user installer has allowElevation=false. No app runtime usage or ARM native execution claim.",
            cachePath: portable(relative(root, cache)), cacheSha256: reviewedHash, source: "node_modules/app-builder-lib/out/targets/nsis/nsisUtil.js:CopyElevateHelper.copy" };
        }
        report.helperExecutables.push(binary);
      }
    }
    fail(report.nativeBinaries.some(file => file.path.endsWith(".node")), `${arch} contains no native Node dependencies`);
    const payloadFile = join(dist, `manifest-win32-${arch}.json`), payload = json(payloadFile);
    fail(payload.version === version && payload.platform === "win32" && payload.arch === arch, `${arch} payload manifest metadata mismatch`);
    const expected = new Map(payload.files.map(file => [file.path, file]));
    fail(expected.size === payload.files.length, `${arch} manifest repeats paths`);
    let payloadBytes = 0;
    for (const file of filesUnder(app)) {
      const name = portable(relative(app, file)), entry = expected.get(name), bytes = readFileSync(file);
      fail(entry && entry.bytes === bytes.length && entry.sha256 === digest(bytes), `${arch} payload SHA-256 mismatch or unlisted file: ${name}`);
      expected.delete(name); payloadBytes += bytes.length;
    }
    fail(expected.size === 0, `${arch} missing manifest paths: ${[...expected.keys()].slice(0, 3).join(", ")}`);
    report.payloadManifest = { path: portable(relative(root, payloadFile)), sha256: digest(readFileSync(payloadFile)), files: payload.files.length, bytes: payloadBytes, exactMatch: true };
    for (const name of [`@napi-rs/canvas-win32-${arch}-msvc`, `@img/sharp-win32-${arch}`]) {
      const locked = lock.packages[`node_modules/${name}`];
      fail(locked?.integrity?.startsWith("sha512-") && locked.resolved?.startsWith("https://registry.npmjs.org/"), `Missing locked native integrity for ${name}`);
      const archiveFile = join(root, ".release", `${name.replaceAll("/", "-").replaceAll("@", "")}-${locked.version}.tgz`), archive = readFileSync(archiveFile);
      fail(`sha512-${digest(archive, "sha512", "base64")}` === locked.integrity, `Locked archive integrity mismatch: ${name}`);
      const packageFolder = join(app, ".next", "standalone", "node_modules", name), packageManifest = json(join(packageFolder, "package.json"));
      fail(packageManifest.name === name && packageManifest.version === locked.version, `Packaged native version mismatch: ${name}`);
      const archivedFiles = tarFiles(archive), count = archivedFiles.size;
      for (const file of filesUnder(packageFolder)) {
        const path = portable(relative(packageFolder, file)), expected = archivedFiles.get(path), bytes = readFileSync(file);
        fail(expected && expected.bytes === bytes.length && expected.sha256 === digest(bytes), `Packaged native bytes differ from locked archive: ${name}/${path}`);
        archivedFiles.delete(path);
      }
      fail(!archivedFiles.size, `Native package files missing: ${name}`);
      report.nativePackages.push({ name, version: locked.version, integrity: locked.integrity, archiveSha256: digest(archive), files: count, lockedArchiveAndPackagedBytesMatch: true });
    }
    report.passed = true;
  }
  const sumsPath = join(dist, "SHA256SUMS.txt");
  fail(existsSync(sumsPath), "Final installer SHA256SUMS.txt is not ready");
  const sums = new Map(readFileSync(sumsPath, "utf8").trim().split(/\r?\n/).map(line => { const match = /^([a-f0-9]{64})  (.+)$/.exec(line); fail(match, "Malformed installer SHA256SUMS line"); return [match[2], match[1]]; }));
  const archiveTool = [process.env.SPARK_7ZIP_AUDIT_EXE, "C:/Program Files/7-Zip/7z.exe", "C:/Program Files (x86)/7-Zip/7z.exe", join(root, "node_modules/7zip-bin/win/x64/7za.exe")].find(path => path && existsSync(path));
  proof.archiveTester = archiveTool ? { path: archiveTool, sha256: digest(readFileSync(archiveTool)) } : { available: false };
  proof.installers = architectures.map(arch => {
    const name = `Relay-AI-${version}-windows-${arch}-setup.exe`, file = join(dist, name), bytes = readFileSync(file), sha256 = digest(bytes);
    fail(sums.get(name) === sha256, `Installer does not match final SHA256SUMS: ${name}`);
    let archiveIntegrity = { performed: false, limitation: "No existing 7-Zip tool found; only hashes and unpacked payload were verified." };
    if (archiveTool) {
      const tested = spawnSync(archiveTool, ["t", "-bd", "-bsp0", file], { encoding: "utf8", windowsHide: true, timeout: 120000 });
      const output = `${tested.stdout || ""}\n${tested.stderr || ""}`.trim();
      const supported = /Type = Nsis/i.test(output);
      if (!supported && /(?:^|[\\/])7za\.exe$/i.test(archiveTool)) archiveIntegrity = { performed: false, limitation: "Existing standalone 7za did not recognize NSIS; no installer archive integrity claim.", output: output.slice(-6000) };
      else {
        fail(!tested.error && tested.status === 0 && supported && /Everything is Ok/.test(output), `Installer archive test failed: ${name}: ${tested.error?.message || output.slice(-1200)}`);
        archiveIntegrity = { performed: true, format: "NSIS", command: "7z t (no extraction or installation)", exitCode: tested.status, passed: true, output };
      }
    }
    return { arch, file: name, bytes: bytes.length, sha256, checksumMatches: true, archiveIntegrity };
  });
  proof.passed = true;
} catch (error) { proof.failure = error.message; process.exitCode = 1; }
const output = join(root, "tests", ".tmp", "release-arch-proof.json");
mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(proof, null, 2) + "\n");
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, architectures: proof.architectures.map(report => ({ arch: report.arch, passed: report.passed, nativeBinaries: report.nativeBinaries.length, helpers: report.helperExecutables.length, files: report.payloadManifest?.files })), proof: output, arm64NativeExecution: false }));
