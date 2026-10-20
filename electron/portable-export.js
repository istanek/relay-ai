import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

// Electron treats app.asar as a virtual directory. Export must read, hash and
// write the physical archive bytes, never traverse its virtual contents.
const physicalFs = process.versions.electron ? createRequire(import.meta.url)("original-fs") : fs;
const lstat = (...args) => physicalFs.promises.lstat(...args);
const mkdir = (...args) => physicalFs.promises.mkdir(...args);
const open = (...args) => physicalFs.promises.open(...args);
const readFile = (...args) => physicalFs.promises.readFile(...args);
const realpath = (...args) => physicalFs.promises.realpath(...args);
const rmdir = (...args) => physicalFs.promises.rmdir(...args);
const unlink = (...args) => physicalFs.promises.unlink(...args);

const FORMAT = "spark-fixer-export";
const MANIFEST = "resources/portable-export/manifest.json";
const MAX_MANIFEST = 32 * 1024 * 1024;
const MAX_FILES = 50000;
const MAX_BYTES = 32 * 1024 * 1024 * 1024;
const TOKEN_LIFETIME = 30 * 60 * 1000;
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
const identity = info => `${info.dev}:${info.ino}`;
const samePath = (left, right) => process.platform === "win32" ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right);
const contains = (root, path) => { const part = relative(root, path); return !part || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`)); };
const fail = message => { throw new Error(message); };

/** Manifest paths are portable relative paths, not Windows drive paths or alternate data streams. */
function manifestPath(value) {
  if (typeof value !== "string" || !value || value.length > 1500 || /[\\\x00-\x1f\x7f:*?"<>|]/.test(value)) fail("The portable export manifest contains an invalid path.");
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) fail("The portable export manifest contains an invalid path.");
  return parts;
}

function privateFile(value) {
  return /^(?:runtime\/)?(?:profile|workspace|user-data)\//i.test(value)
    || value.split("/").some(part => /^(?:\.env(?:\..*)?|config\.env|config\.secrets.*|chrome-tab-trust\.json(?:\..*)?|portable\.json|spark-chat\.db(?:-wal|-shm)?)$/i.test(part))
    // Chromium's Cookies and Local State are files. A dependency directory named cookies is ordinary app code.
    || /^(?:Cookies|Local State)$/i.test(value.split("/").at(-1));
}

function validateManifest(value, architecture) {
  if (!exactKeys(value, ["format", "version", "architecture", "appVersion", "buildId", "files"])
    || value.format !== FORMAT || ![1, 2].includes(value.version) || value.architecture !== architecture
    || typeof value.appVersion !== "string" || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(value.appVersion) || value.appVersion.length > 80
    || typeof value.buildId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value.buildId)
    || !Array.isArray(value.files) || !value.files.length || value.files.length > MAX_FILES) fail("The portable export files do not match this application architecture or build format.");
  const destinations = new Set(), files = [];
  let totalBytes = 0;
  for (const item of value.files) {
    if (!exactKeys(item, ["source", "destination", "size", "sha256"]) || !Number.isSafeInteger(item.size) || item.size < 0
      || typeof item.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.sha256)) fail("The portable export manifest is invalid.");
    manifestPath(item.source); manifestPath(item.destination);
    const destination = item.destination.toLowerCase();
    if (destinations.has(destination) || (item.destination !== "Start Fixer.cmd" && item.destination !== "README.txt" && !item.destination.startsWith("runtime/"))
      || privateFile(item.source) || privateFile(item.destination) || destination.startsWith("runtime/resources/portable-export/")) fail("The portable export manifest contains an unsafe or duplicate destination.");
    if (value.version === 2 && (destination.startsWith("runtime/resources/app/")
      || (destination.startsWith("runtime/resources/app.asar.unpacked/") && !/\.(?:node|dll|exe)$/.test(destination)))) fail("The portable archive export contains unexpected loose application files.");
    destinations.add(destination); files.push({ ...item }); totalBytes += item.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_BYTES) fail("The portable export is too large.");
  }
  for (const name of destinations) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) if (destinations.has(parts.slice(0, i).join("/"))) fail("The portable export manifest contains conflicting paths.");
  }
  const appFiles = value.version === 2 ? ["runtime/resources/app.asar"] : ["runtime/resources/app/package.json", "runtime/resources/app/portable-mode.json"];
  for (const required of ["start fixer.cmd", "readme.txt", "runtime/fixer.exe", ...appFiles]) {
    if (!destinations.has(required)) fail("The portable export files are incomplete.");
  }
  return { ...value, files, totalBytes };
}

function base64(value, minimum, maximum = minimum) {
  if (typeof value !== "string" || value.length > 4 * Math.ceil(maximum / 3) || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
  const data = Buffer.from(value, "base64");
  return data.length >= minimum && data.length <= maximum && data.toString("base64") === value;
}

/** A second narrow check at the native boundary. Plain credentials and computer permissions cannot enter the copy. */
function profileBytes(profile) {
  if (!exactKeys(profile, ["version", "connection", "vault"]) || profile.version !== 1
    || !exactKeys(profile.connection, ["baseUrl", "model", "type", "label"])) fail("Expected an encrypted portable connection profile.");
  const connection = profile.connection, vault = profile.vault;
  let url;
  try { url = new URL(connection.baseUrl); } catch { fail("Expected an encrypted portable connection profile."); }
  if (typeof connection.baseUrl !== "string" || connection.baseUrl.length > 2048 || /[\x00-\x1f\x7f?#]/.test(connection.baseUrl)
    || !["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password
    || typeof connection.model !== "string" || !connection.model.trim() || connection.model.length > 300 || /[\x00-\x1f\x7f]/.test(connection.model)
    || !["openai", "ollama", "anthropic"].includes(connection.type)
    || (connection.label !== undefined && (typeof connection.label !== "string" || connection.label.length > 200 || /[\x00-\x1f\x7f]/.test(connection.label)))
    || !exactKeys(vault, ["format", "version", "kdf", "salt", "iv", "tag", "data"])
    || vault.format !== "spark-portable-connection" || vault.version !== 1 || vault.kdf !== "scrypt"
    || !base64(vault.salt, 16) || !base64(vault.iv, 12) || !base64(vault.tag, 16) || !base64(vault.data, 1, 65536)) fail("Expected an encrypted portable connection profile.");
  return Buffer.from(JSON.stringify({ version: 1, connection: { ...connection }, vault: { ...vault } }, null, 2) + "\n");
}

/** Check each ancestor, including the root selected by the native picker. Junctions are symlinks to lstat on Windows. */
async function directory(path, ownedDirectories) {
  if (typeof path !== "string" || !isAbsolute(path) || /^[\\/]{2}/.test(path)) fail("Choose a local folder or USB drive.");
  const absolute = resolve(path), volume = parse(absolute).root;
  let current = volume;
  for (const part of ["", ...relative(volume, absolute).split(sep).filter(Boolean)]) {
    if (part) current = join(current, part);
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(current), current)) fail("Export folders cannot use symbolic links or junctions.");
    if (ownedDirectories?.has(current) && ownedDirectories.get(current) !== identity(info)) fail("The export folder changed while files were being copied.");
  }
  return absolute;
}

async function sourceFile(root, name) {
  const file = resolve(root, ...manifestPath(name));
  if (!contains(root, file) || samePath(root, file)) fail("A portable export file is outside its runtime.");
  await directory(dirname(file));
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || !samePath(await realpath(file), file)) fail("Portable export files cannot use symbolic links or junctions.");
  return { file, info };
}

/** Main-process bridge. Only the injectable picker can issue a destination token; callers cannot pass a path to start. */
export function createPortableAppExport({ runtimeRoot, architecture = process.arch, platform = process.platform, pickDirectory, now = Date.now } = {}) {
  const tokens = new Map();
  let job, work, manifestDetails, preparation, starting = false, stopped = false;
  const publicJob = () => job ? { id: job.id, state: job.state, completedBytes: job.completedBytes, totalBytes: job.totalBytes,
    completedFiles: job.completedFiles, totalFiles: job.totalFiles, layout: job.layout,
    ...(job.outputPath ? { outputPath: job.outputPath } : {}), ...(job.error ? { error: job.error } : {}) } : undefined;
  const manifest = async () => {
    if (platform !== "win32" || !["arm64", "x64"].includes(architecture) || !runtimeRoot) fail("Portable Fixer export is available in a Windows ARM64 or x64 build with export files included.");
    const root = await directory(runtimeRoot), { file, info } = await sourceFile(root, MANIFEST);
    if (info.size > MAX_MANIFEST) fail("The portable export manifest is too large.");
    let parsed;
    try { parsed = JSON.parse(await readFile(file, "utf8")); } catch { fail("The portable export manifest could not be read."); }
    const data = validateManifest(parsed, architecture);
    manifestDetails = { available: true, architecture, appVersion: data.appVersion };
    return { root, data };
  };
  const status = async () => {
    let details;
    try { if (job && manifestDetails) details = manifestDetails; else { await manifest(); details = manifestDetails; } }
    catch { details = { available: false, architecture, reason: "This build does not include valid portable Fixer export files for its architecture." }; }
    return { ...details, ...(job ? { job: publicJob() } : {}) };
  };
  const destination = async (token, source) => {
    const grant = typeof token === "string" && tokens.get(token);
    if (!grant || now() - grant.created > TOKEN_LIFETIME) fail("Choose the export folder again.");
    const path = await directory(grant.path), info = await lstat(path);
    if (identity(info) !== grant.identity || !samePath(path, grant.path)) fail("The chosen export folder changed. Choose it again.");
    if (contains(source, path) || contains(path, source)) fail("Choose a destination separate from the installed application folder.");
    return path;
  };
  const validateDestinationToken = async token => { const { root } = await manifest(); await destination(token, root); };
  const pickDestination = async () => {
    if (stopped || starting || job?.state === "copying") fail("Wait for the current portable export to finish.");
    const { root } = await manifest();
    const chosen = await pickDirectory?.();
    if (!chosen) return { cancelled: true };
    const path = await directory(chosen);
    if (contains(root, path) || contains(path, root)) fail("Choose a destination separate from the installed application folder.");
    const token = randomUUID();
    tokens.clear(); tokens.set(token, { path, created: now(), identity: identity(await lstat(path)) });
    return { token, path };
  };

  const start = async input => {
    if (stopped || starting || job?.state === "copying") fail("Wait for the current portable export to finish.");
    if (!exactKeys(input, ["destinationToken", "profile"])) fail("Choose an export folder and encrypted connection.");
    const bytes = profileBytes(input.profile);
    const recovery = Buffer.from(JSON.stringify(JSON.parse(bytes.toString("utf8")).vault, null, 2) + "\n");
    starting = true;
    let prepared;
    preparation = new Promise(resolve => { prepared = resolve; });
    try {
      const { root, data } = await manifest(), target = await destination(input.destinationToken, root);
      const exportId = randomUUID();
      const proof = Buffer.from(JSON.stringify({ format: "spark-fixer-portable", version: 1, exportId, appVersion: data.appVersion,
        architecture, buildId: data.buildId, files: data.files.length + 3, runtimeBytes: data.totalBytes, encryptedConnection: true }, null, 2) + "\n");
      if (stopped) fail("Portable export was cancelled.");
      let output;
      const name = `Fixer-${data.appVersion}-${architecture}`;
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate = join(target, attempt ? `${name}-${randomUUID().slice(0, 8)}` : name);
        try { await mkdir(candidate); output = candidate; break; }
        catch (error) { if (error.code !== "EEXIST") fail("The export folder could not be created. Check free space and write access."); }
      }
      if (!output) fail("A new portable export folder could not be created.");
      tokens.delete(input.destinationToken);
      const directories = new Map([[output, identity(await lstat(output))]]), files = new Map();
      job = { id: exportId, state: "copying", completedBytes: 0, totalBytes: data.totalBytes + bytes.length + recovery.length + proof.length,
        completedFiles: 0, totalFiles: data.files.length + 3, layout: data.version === 2 ? "archive" : "files",
        outputPath: output, controller: new AbortController() };
      const current = job, signal = current.controller.signal;
      if (stopped) current.controller.abort();
      const checkedDirectory = async path => {
        if (!contains(output, path) || !directories.has(path)) fail("The export folder changed while files were being copied.");
        // One fresh walk checks links and every owned ancestor's identity together.
        await directory(path, directories);
      };
      const parentFor = async name => {
        const parts = manifestPath(name); parts.pop();
        let path = output;
        for (const part of parts) {
          const child = join(path, part);
          if (!directories.has(child)) {
            signal.throwIfAborted();
            await checkedDirectory(path);
            await mkdir(child); directories.set(child, identity(await lstat(child)));
          }
          path = child;
        }
        // Existing trees need one full check, not a full root walk for each prefix.
        await checkedDirectory(path);
      };
      const write = async (name, producer) => {
        signal.throwIfAborted(); await parentFor(name); signal.throwIfAborted();
        const file = join(output, ...manifestPath(name));
        const handle = await open(file, "wx", 0o600);
        files.set(file, identity(await handle.stat()));
        try { await producer(handle); await handle.sync(); }
        finally { await handle.close(); }
        current.completedFiles++;
      };
      // Delete only entries this export created, after rechecking their ancestors and identities.
      // A changed or populated directory is kept for the user; no recursive removal follows a redirected path.
      const cleanup = async () => {
        let clean = true;
        for (const [file, expected] of [...files].reverse()) {
          try { await checkedDirectory(dirname(file)); const info = await lstat(file); if (info.isSymbolicLink() || identity(info) !== expected) throw new Error(); await unlink(file); }
          catch (error) { if (error.code !== "ENOENT") clean = false; }
        }
        for (const [path] of [...directories].reverse()) {
          try { await checkedDirectory(path); await rmdir(path); }
          catch (error) { if (error.code !== "ENOENT") clean = false; }
        }
        if (clean) delete current.outputPath;
        return clean;
      };
      work = new Promise(resolve => setImmediate(resolve)).then(async () => {
        try {
          const copy = async item => {
            signal.throwIfAborted();
            const source = await sourceFile(root, item.source), input = await open(source.file, "r");
            try {
              const info = await input.stat();
              if (identity(info) !== identity(source.info) || info.size !== item.size) fail("A portable export file changed or has the wrong size.");
              await write(item.destination, async outputFile => {
                const hash = createHash("sha256"), buffer = Buffer.alloc(256 * 1024);
                let position = 0;
                while (true) {
                  signal.throwIfAborted();
                  const { bytesRead } = await input.read(buffer, 0, buffer.length, position);
                  if (!bytesRead) break;
                  if (position + bytesRead > item.size) fail("A portable export file changed while copying.");
                  hash.update(buffer.subarray(0, bytesRead));
                  let written = 0;
                  while (written < bytesRead) { signal.throwIfAborted(); written += (await outputFile.write(buffer, written, bytesRead - written, position + written)).bytesWritten; }
                  position += bytesRead; current.completedBytes += bytesRead;
                }
                if (position !== item.size || hash.digest("hex") !== item.sha256) fail("A portable export file failed its integrity check. Reinstall or rebuild the application before exporting.");
              });
            } finally { await input.close(); }
          };
          for (const item of data.files) if (item.destination !== "Start Fixer.cmd") await copy(item);
          await write("profile/portable.json", async handle => { await handle.writeFile(bytes); current.completedBytes += bytes.length; });
          await write("Fixer connection.json", async handle => { await handle.writeFile(recovery); current.completedBytes += recovery.length; });
          await write("portable-manifest.json", async handle => { await handle.writeFile(proof); current.completedBytes += proof.length; });
          // The obvious launch entry appears only after the runtime and encrypted profile have been verified.
          await copy(data.files.find(item => item.destination === "Start Fixer.cmd"));
          signal.throwIfAborted(); current.state = "complete";
        } catch {
          const cancelled = signal.aborted;
          const clean = await cleanup();
          current.state = cancelled ? "cancelled" : "failed";
          if (!cancelled) current.error = "The portable app could not be copied or a file failed verification. Check the destination drive and try again.";
          if (!clean) current.error = "The incomplete export could not be fully removed because its folder changed or is in use. Its location is shown above.";
        } finally { bytes.fill(0); recovery.fill(0); }
      });
      return status();
    } finally { starting = false; prepared(); }
  };
  const cancel = async ({ jobId } = {}) => {
    if (!job || typeof jobId !== "string" || job.id !== jobId) fail("This portable export job is no longer available.");
    if (job.state === "copying") { job.controller.abort(); await work; }
    return status();
  };
  const shutdown = async () => { stopped = true; tokens.clear(); await preparation; if (job?.state === "copying") job.controller.abort(); await work; };
  return Object.freeze({ status, pickDestination, validateDestinationToken, start, cancel, shutdown });
}
