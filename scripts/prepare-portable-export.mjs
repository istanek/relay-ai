// Build-time only: prepare an immutable, same-architecture export recipe. The
// installed app copies these exact files; it never walks its live profile.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createPackageFromStreams, getRawHeader } from "@electron/asar";
import { auditRelease, privateReleasePath } from "./release-audit.mjs";
import { portableExecutableIcon } from "./portable-fixer-icon.mjs";

const SUPPORT = "resources/portable-export";
const SHELL_FILES = ["chrome_100_percent.pak", "chrome_200_percent.pak", "d3dcompiler_47.dll", "dxcompiler.dll", "dxil.dll", "ffmpeg.dll", "icudtl.dat", "LICENSE.electron.txt", "LICENSES.chromium.html", "resources.pak", "snapshot_blob.bin", "v8_context_snapshot.bin", "vk_swiftshader.dll", "vk_swiftshader_icd.json", "vulkan-1.dll"];
const REQUIRED_SHELL = ["chrome_100_percent.pak", "chrome_200_percent.pak", "ffmpeg.dll", "icudtl.dat", "resources.pak", "v8_context_snapshot.bin", "locales/en-US.pak"];
// Only the shipped tab connector belongs in Fixer's archive. Do not allow the
// extensions directory wholesale: it may contain unrelated development inputs.
const CHROME_EXTENSION_FILES = new Set([
  "manifest.json", "background.js", "client.js", "watcher.js", "popup.html", "popup.css", "popup.js", "README.md",
].map(name => `extensions/relay-tab/${name}`));
const json = file => JSON.parse(readFileSync(file, "utf8"));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const fail = (condition, message) => { if (!condition) throw new Error(message); };
const samePath = (left, right) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
const safeRelative = path => typeof path === "string" && path.length > 0 && !/[\\\u0000-\u001f\u007f<>:"|?*]/.test(path)
  && path.split("/").every(part => part && part !== "." && part !== ".." && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
const nativeFile = path => /\.(?:exe|dll|node)$/i.test(path);

/** Audit archive contents, not merely its opaque checksum. Expected entries are
 * the audited app inputs plus the two explicit portable overlays. Native addons
 * stay as physical files so Electron never extracts them to a temporary path. */
export function auditPortableArchive(archive, expectedFiles) {
  const info = lstatSync(archive);
  fail(info.isFile() && !info.isSymbolicLink(), "Portable archive must be a regular file.");
  const expected = new Map(expectedFiles.map(file => [file.path, file]));
  fail(expected.size === expectedFiles.length, "Portable archive inputs contain duplicates.");
  const descriptor = openSync(archive, "r"), buffer = Buffer.alloc(256 * 1024);
  const unpacked = [], packed = [], seen = new Set();
  try {
    fail(readSync(descriptor, buffer, 0, 8, 0) === 8 && buffer.readUInt32LE(4) <= 32 * 1024 * 1024, "Portable archive header is invalid.");
    const { header, headerSize } = getRawHeader(archive), dataStart = headerSize + 8;
    const visit = (directory, parent = "") => {
      fail(directory && typeof directory === "object" && directory.files && typeof directory.files === "object" && !Array.isArray(directory.files)
        && Object.keys(directory).every(key => key === "files"), "Portable archive contains an invalid directory.");
      for (const [name, entry] of Object.entries(directory.files)) {
        const path = parent ? `${parent}/${name}` : name;
        fail(safeRelative(path) && !name.includes("/") && !privateReleasePath(path), "Portable archive contains an unsafe path.");
        fail(!seen.has(path.toLowerCase()) && seen.size < 100000, "Portable archive contains colliding paths."); seen.add(path.toLowerCase());
        if (entry && Object.hasOwn(entry, "files")) { visit(entry, path); continue; }
        const source = expected.get(path);
        fail(source && entry && typeof entry === "object" && Object.keys(entry).every(key => ["size", "offset", "unpacked", "integrity", "executable"].includes(key)), "Portable archive contains an unexpected file or link.");
        fail(entry.size === source.bytes && Boolean(entry.unpacked) === nativeFile(path) && entry.integrity?.algorithm === "SHA256" && entry.integrity.hash === source.sha256,
          "Portable archive metadata differs from its audited input.");
        expected.delete(path);
        if (entry.unpacked) { fail(entry.offset === undefined, "Unpacked portable file has an archive offset."); unpacked.push(source); continue; }
        fail(typeof entry.offset === "string" && /^(?:0|[1-9][0-9]*)$/.test(entry.offset), "Portable archive contains an invalid file offset.");
        const offset = Number(entry.offset);
        fail(Number.isSafeInteger(offset) && Number.isSafeInteger(entry.size) && entry.size >= 0 && dataStart + offset + entry.size <= info.size, "Portable archive file is out of bounds.");
        const hash = createHash("sha256");
        for (let position = 0; position < entry.size;) {
          const bytes = readSync(descriptor, buffer, 0, Math.min(buffer.length, entry.size - position), dataStart + offset + position);
          fail(bytes > 0, "Portable archive ended before the audited file was read."); hash.update(buffer.subarray(0, bytes)); position += bytes;
        }
        fail(hash.digest("hex") === source.sha256, "Portable archive bytes differ from their audited input.");
        packed.push({ offset, bytes: entry.size });
      }
    };
    visit(header);
    fail(expected.size === 0, "Portable archive is missing audited input files.");
    let end = 0;
    for (const file of packed.sort((left, right) => left.offset - right.offset || left.bytes - right.bytes)) {
      fail(file.offset === end, "Portable archive contains overlapping or unexpected data."); end += file.bytes;
    }
    fail(dataStart + end === info.size, "Portable archive contains unexpected trailing data.");
  } finally { closeSync(descriptor); }
  const directory = `${archive}.unpacked`;
  if (existsSync(directory)) plainTree(directory);
  const actual = existsSync(directory) ? auditRelease(directory) : [];
  const allowed = new Map(unpacked.map(file => [file.path, file]));
  for (const file of actual) {
    const source = allowed.get(file.path);
    fail(source && file.bytes === source.bytes && file.sha256 === source.sha256, "Portable archive native files differ from their audited inputs."); allowed.delete(file.path);
  }
  fail(allowed.size === 0, "Portable archive is missing native files.");
  return actual;
}

function plainTree(folder) {
  fail(lstatSync(folder).isDirectory() && !lstatSync(folder).isSymbolicLink(), "Portable export input must be an ordinary directory.");
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    fail(safeRelative(entry.name), "Portable export input contains an invalid path.");
    fail(!entry.isSymbolicLink(), "Portable export input contains a link.");
    if (entry.isDirectory()) plainTree(join(folder, entry.name));
    else fail(entry.isFile(), "Portable export input contains a non-file entry.");
  }
}

function architecture(file) {
  const descriptor = openSync(file, "r");
  try {
    const dos = Buffer.alloc(64), pe = Buffer.alloc(6);
    fail(readSync(descriptor, dos, 0, dos.length, 0) === dos.length && dos.toString("ascii", 0, 2) === "MZ", "Portable export input is not a Windows PE binary.");
    fail(readSync(descriptor, pe, 0, pe.length, dos.readUInt32LE(0x3c)) === pe.length && pe.readUInt32LE() === 0x4550, "Portable export input has an invalid PE header.");
    return ({ 0xaa64: "arm64", 0x8664: "x64" })[pe.readUInt16LE(4)];
  } finally { closeSync(descriptor); }
}

/** Returns the manifest written under resources/portable-export. No profile is read or exported. */
export async function preparePortableExport({ runtime, arch, secrets = [], sceneHelpers = new Map() }) {
  fail(typeof runtime === "string", "Supply the unpacked main application's runtime folder.");
  const root = resolve(runtime);
  fail(samePath(root, realpathSync(root)) && !lstatSync(root).isSymbolicLink(), "Portable export runtime cannot be redirected.");
  const app = join(root, "resources", "app"), support = join(root, SUPPORT);
  fail(!existsSync(support), "Portable export support already exists; use a fresh unpacked runtime.");
  fail(!lstatSync(join(root, "resources")).isSymbolicLink(), "Portable export resources cannot be redirected.");
  plainTree(app);
  const executableNames = ["Relay AI.exe", "RTX SPARK AI.exe"].filter(name => existsSync(join(root, name)));
  fail(executableNames.length === 1, "The unpacked runtime must contain exactly one Relay AI executable.");
  const executable = join(root, executableNames[0]);
  fail(lstatSync(executable).isFile() && !lstatSync(executable).isSymbolicLink(), "Portable export executable cannot be redirected.");
  const nativeArch = architecture(executable);
  arch ??= nativeArch;
  fail(["arm64", "x64"].includes(arch) && nativeArch === arch, "Portable export needs the matching Windows ARM64 or x64 runtime.");
  const metadata = json(join(app, "package.json"));
  fail(typeof metadata.version === "string" && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(metadata.version), "Portable export needs a valid application version.");
  fail(!existsSync(join(app, "portable-mode.json")), "Prepare portable export from the main application, not another portable export.");
  for (const file of ["electron/main.js", "electron/portable-mode.js", "build/fixer-icon.ico", "build/fixer-icon.png", ".next/standalone/server.js", ".next/standalone/package.json"]) fail(existsSync(join(app, file)), `Portable export is missing ${file}.`);
  const server = join(app, ".next", "standalone");
  fail(json(join(server, "package.json")).version === metadata.version, "Portable export server version does not match the application.");
  const builds = readdirSync(server, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^\.next(?:-[a-z0-9_-]+)?$/i.test(entry.name));
  fail(builds.length === 1, "Portable export requires exactly one compiled Next build.");
  const buildDir = builds[0].name, compiled = join(server, buildDir);
  const buildId = readFileSync(join(compiled, "BUILD_ID"), "utf8").trim();
  fail(/^[A-Za-z0-9_-]{1,200}$/.test(buildId), "Portable export needs a valid build ID.");
  const portablePage = json(join(compiled, "server", "app-paths-manifest.json"))["/portable/page"];
  fail(safeRelative(portablePage) && portablePage.startsWith("app/portable/") && existsSync(join(compiled, "server", portablePage)), "The packaged build has no valid portable page.");

  const files = [], destinations = new Set();
  const add = (source, destination, bytes, hash) => {
    fail(safeRelative(source) && safeRelative(destination), "Portable export contains an invalid manifest path.");
    const identity = destination.toLowerCase();
    fail(!destinations.has(identity), "Portable export contains duplicate destinations.");
    destinations.add(identity);
    files.push({ source, destination, size: bytes, sha256: hash });
  };
  const addFile = (source, destination) => {
    const path = join(root, source), info = lstatSync(path);
    fail(info.isFile() && !info.isSymbolicLink(), "Portable export source cannot be redirected.");
    if (/\.(?:exe|dll|node)$/i.test(source)) fail(architecture(path) === arch, "Portable export contains a native binary from another architecture.");
    const bytes = readFileSync(path);
    fail(!secrets.some(secret => bytes.includes(Buffer.from(secret))), "Portable export contains a build credential (value suppressed).");
    add(source, destination, info.size, digest(bytes));
  };
  for (const name of REQUIRED_SHELL) fail(existsSync(join(root, name)), `Portable export runtime is missing ${name}.`);
  for (const name of SHELL_FILES) if (existsSync(join(root, name))) addFile(name, `runtime/${name}`);
  const locales = join(root, "locales");
  fail(!lstatSync(locales).isSymbolicLink(), "Portable export locales cannot be redirected.");
  for (const entry of readdirSync(locales, { withFileTypes: true })) {
    fail(entry.isFile() && !entry.isSymbolicLink() && /^[A-Za-z0-9_-]+\.pak$/.test(entry.name), "Portable export locales contain an unexpected file.");
    addFile(`locales/${entry.name}`, `runtime/locales/${entry.name}`);
  }
  const audited = auditRelease(app, secrets), archiveInputs = [];
  const pendingHelpers = new Map(sceneHelpers);
  for (const file of audited) {
    fail(/^(?:electron\/|build\/|\.next\/standalone\/|package\.json$)/.test(file.path) || CHROME_EXTENSION_FILES.has(file.path), "Portable export app contains an unexpected top-level file.");
    if (file.path.startsWith(".next/standalone/")) {
      const within = file.path.slice(".next/standalone/".length);
      if (within.startsWith("skills/")) {
        fail(pendingHelpers.get(file.path) === file.sha256, "Portable export contains an unexpected or changed scene helper.");
        pendingHelpers.delete(file.path);
      } else {
        fail(within === "server.js" || within === "package.json" || ["node_modules/", "public/", `${buildDir}/`].some(prefix => within.startsWith(prefix)), "Portable export standalone contains an unexpected file.");
      }
      fail(!within.startsWith(`${buildDir}/cache/`), "Portable export must not include a build cache.");
    }
    if (file.path === "package.json") continue; // Replaced by the immutable Fixer overlay.
    if (nativeFile(file.path)) fail(architecture(join(app, file.path)) === arch, "Portable export contains a native binary from another architecture.");
    if (file.path === ".next/standalone/server.js") {
      const original = readFileSync(join(app, file.path));
      fail(digest(original) === file.sha256, "Portable server changed after its source audit.");
      const text = original.toString("utf8"), cwd = /^process\.chdir\(__dirname\);?\r?$/gm;
      fail([...text.matchAll(cwd)].length === 1, "Portable server has an unsupported working-directory bootstrap.");
      // ASAR files are read in place. The marker-protected Electron launcher
      // creates this physical workspace before importing the Next bootstrap.
      const value = Buffer.from(text.replace(cwd, 'if (!process.env.SPARK_PORTABLE_ROOT || !process.env.AGENT_WORKSPACE) throw new Error("Start Fixer with its portable launcher.");\nprocess.chdir(process.env.AGENT_WORKSPACE)'));
      archiveInputs.push({ ...file, bytes: value.length, sha256: digest(value), value });
    } else archiveInputs.push(file);
  }
  fail(pendingHelpers.size === 0, "Portable export is missing a staged scene helper.");
  const overlays = new Map([
    ["Fixer.exe", portableExecutableIcon(readFileSync(executable), readFileSync(join(app, "build", "fixer-icon.ico")))],
    ["package.json", JSON.stringify({ name: "spark-fixer-portable", productName: "Fixer", version: metadata.version, private: true, type: "module", main: "electron/main.js" }, null, 2) + "\n"],
    ["portable-mode.json", JSON.stringify({ format: "spark-fixer-portable", version: 1 }) + "\n"],
    ["prepare-local.ps1", readFileSync(new URL("./portable-local-launcher.ps1", import.meta.url))],
    ["windows-integration.ps1", readFileSync(new URL("./portable-windows-integration.ps1", import.meta.url))],
    ["Start Fixer.cmd", ["@echo off", "setlocal", '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0runtime\\prepare-local.ps1"', "if errorlevel 1 pause", "endlocal", ""].join("\r\n")],
    ["README.txt", [`Fixer - Windows ${arch === "arm64" ? "ARM64" : "x64 (Intel/AMD)"}`, "",
      "Keep this entire folder together. Open Start Fixer.cmd from USB or a local drive.",
      "The launcher prepares a local copy under %LOCALAPPDATA%\\Relay AI\\Fixer, then starts it. The first copy shows progress; later launches reuse it. No installer or preinstalled Node.js/Python is required.",
      "After preparation, find Fixer in the Windows Start menu or search. The shortcut starts the local copy without the USB drive. Starting a new export updates this shortcut to that copy.",
      "Uninstall through Windows Settings > Apps > Installed apps > Fixer. By default chats, saved connections and workspace files are kept; the uninstaller also offers to delete them. Relay AI and the USB export are not removed.",
      "Chats, logs, workspace and the encrypted connection stay in that local copy on this computer. The USB original is unchanged. Windows may also keep ordinary OS logs and temporary files.",
      "Unlock in Connection & access with the export password after every app restart. The password is not stored. Lock connection keeps the encrypted key for the next unlock.",
      "Forget saved key removes the key from this copy only, not from the provider or backup files. To restore it, import Fixer connection.json from the original export with the same password. portable-manifest.json only describes the app and contains no connection key.",
      "The launcher never overwrites an existing local profile or restores a forgotten key automatically. A fresh export creates a separate local copy.",
      "Start with read-only diagnostics. Select folders on this computer and explicitly approve every repair command.",
      "Commands use your Windows account's privileges; this app does not automatically grant administrator access.",
      "An inference connection is required. This is not bootable recovery media or an offline model bundle.",
      "Keep the exported folder, encrypted recovery file and local profile private. Close Fixer before moving or deleting its local copy.",
      "Exported by Relay AI. No main-app chats, computer permissions or unencrypted credentials were copied.", ""].join("\r\n")],
  ]);
  const staging = join(root, "resources", ".portable-export-preparing");
  fail(!existsSync(staging), "Portable export preparation is already present; use a fresh unpacked runtime.");
  mkdirSync(staging);
  try {
    for (const [name, value] of overlays) {
      const bytes = Buffer.from(value);
      if (["package.json", "portable-mode.json"].includes(name)) {
        archiveInputs.push({ path: name, bytes: bytes.length, sha256: digest(bytes), value: bytes }); continue;
      }
      writeFileSync(join(staging, name), value, { flag: "wx" });
      const destination = ["Fixer.exe", "prepare-local.ps1", "windows-integration.ps1"].includes(name) ? `runtime/${name}` : name;
      add(`${SUPPORT}/${name}`, destination, bytes.length, digest(bytes));
    }
    archiveInputs.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    const archive = join(staging, "app.asar");
    const output = await createPackageFromStreams(archive, archiveInputs.map(file => ({
      path: file.path, type: "file", unpacked: nativeFile(file.path), stat: { size: file.bytes, mode: 0o644 },
      streamGenerator: () => file.value ? Readable.from([file.value]) : createReadStream(join(app, file.path)),
    })));
    await finished(output);
    const nativeInputs = auditPortableArchive(archive, archiveInputs);
    const archiveBytes = readFileSync(archive);
    add(`${SUPPORT}/app.asar`, "runtime/resources/app.asar", archiveBytes.length, digest(archiveBytes));
    for (const file of nativeInputs) add(`${SUPPORT}/app.asar.unpacked/${file.path}`, `runtime/resources/app.asar.unpacked/${file.path}`, file.bytes, file.sha256);
    const localRecipe = Buffer.from(JSON.stringify({ format: "spark-fixer-local-copy", version: 1, architecture: arch, buildId,
      files: files.map(file => ({ path: file.destination, size: file.size, sha256: file.sha256 })) }, null, 2) + "\n");
    writeFileSync(join(staging, "local-copy-files.json"), localRecipe, { flag: "wx" });
    add(`${SUPPORT}/local-copy-files.json`, "runtime/local-copy-files.json", localRecipe.length, digest(localRecipe));
    const manifest = { format: "spark-fixer-export", version: 2, architecture: arch, appVersion: metadata.version, buildId,
      files: files.sort((left, right) => left.destination < right.destination ? -1 : left.destination > right.destination ? 1 : 0) };
    writeFileSync(join(staging, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    // The overlay is audited separately because it deliberately sits outside resources/app.
    auditRelease(staging, secrets);
    // Windows can briefly hold freshly audited files (for example while scanning
    // an EXE). Retry only transient sharing failures, never a changed destination
    // or redirected staging directory, and publish the same verified tree.
    for (let attempt = 0; ; attempt++) {
      fail(!existsSync(support), "Portable export support already exists.");
      fail(!lstatSync(staging).isSymbolicLink() && samePath(realpathSync(staging), staging), "Portable export staging was redirected.");
      try { renameSync(staging, support); break; }
      catch (error) {
        if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error?.code) || attempt >= 5) throw error;
        await delay(50 * 2 ** attempt);
      }
    }
    return manifest;
  } finally {
    // This exact freshly created build folder is owned by this call, never a profile or arbitrary path.
    if (existsSync(staging) && !lstatSync(staging).isSymbolicLink() && samePath(realpathSync(staging), staging)) rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {};
  for (let index = 0; index < args.length; index += 2) {
    fail(["--runtime", "--arch"].includes(args[index]) && args[index + 1], "Usage: node scripts/prepare-portable-export.mjs --runtime <unpacked main app> [--arch arm64|x64]");
    options[args[index].slice(2)] = args[index + 1];
  }
  const manifest = await preparePortableExport(options);
  console.log(JSON.stringify({ architecture: manifest.architecture, appVersion: manifest.appVersion, buildId: manifest.buildId, files: manifest.files.length }));
}
