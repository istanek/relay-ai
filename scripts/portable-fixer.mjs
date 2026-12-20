import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditRelease, privateReleasePath } from "./release-audit.mjs";
import { portableExecutableIcon } from "./portable-fixer-icon.mjs";

const json = path => JSON.parse(readFileSync(path, "utf8"));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const fail = (ok, message) => { if (!ok) throw new Error(message); };
const inside = (root, target) => { const path = relative(root, target); return path === "" || path !== ".." && !path.startsWith("../") && !path.startsWith("..\\") && !isAbsolute(path); };

function peArchitecture(file) {
  const bytes = readFileSync(file);
  fail(bytes.length >= 64 && bytes.toString("ascii", 0, 2) === "MZ", "The runtime executable is not a Windows PE file.");
  const at = bytes.readUInt32LE(0x3c);
  fail(at + 24 <= bytes.length && bytes.readUInt32LE(at) === 0x4550, "The runtime has an invalid PE header.");
  return ({ 0xaa64: "arm64", 0x8664: "x64" })[bytes.readUInt16LE(at + 4)] || "other";
}

function assertNoLinks(root, aliases = new Map()) {
  fail(!lstatSync(root).isSymbolicLink(), "Portable source folders must not be links.");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    fail(!entry.isSymbolicLink() || aliases.has(path), "Portable input contains a link.");
    if (entry.isDirectory()) assertNoLinks(path, aliases);
  }
}

/** Next creates hashed external-package aliases. Never dereference build-host native modules. */
function nextAliases(standalone, buildDir, source, modules, lock) {
  const aliases = new Map(), aliasRoot = join(standalone, buildDir, "node_modules");
  const visit = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) { visit(path); continue; }
      if (!entry.isSymbolicLink()) continue;
      const name = relative(aliasRoot, path).replaceAll("\\", "/");
      const match = name.match(/^(@[a-z0-9][a-z0-9._-]*\/)?([a-z0-9][a-z0-9._-]*)-[a-f0-9]{16}$/i);
      fail(match, "Portable input contains an unrecognized link.");
      const packageName = (match[1] || "") + match[2], target = realpathSync(path);
      const allowed = [join(source, "node_modules"), join(standalone, "node_modules")];
      fail(allowed.some(base => target === join(base, packageName)), "Next package alias points outside the approved dependency folders.");
      const freshManifest = json(join(target, "package.json")), packaged = join(modules, packageName);
      fail(freshManifest.name === packageName && freshManifest.version === lock.packages[`node_modules/${packageName}`]?.version,
        "Next package alias does not match the fresh lockfile.");
      fail(existsSync(join(packaged, "package.json")), "Next package alias has no matching reusable runtime dependency.");
      const runtimeManifest = json(join(packaged, "package.json"));
      fail(runtimeManifest.name === packageName && runtimeManifest.version === freshManifest.version,
        "Next package alias does not match the reusable runtime dependency.");
      aliases.set(path, packaged);
    }
  };
  visit(standalone);
  return aliases;
}

// Preflight the fresh tree without following the aliases. The complete materialized output
// still goes through auditRelease, including the reusable dependencies that replace them.
function auditFreshSource(root, aliases, secrets) {
  const visit = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name), name = relative(root, path).replaceAll("\\", "/");
      fail(!privateReleasePath(name), `Private/development file in release: ${name}`);
      if (aliases.has(path)) continue;
      fail(!entry.isSymbolicLink(), "Portable input contains a link.");
      if (entry.isDirectory()) { visit(path); continue; }
      const bytes = readFileSync(path);
      fail(!secrets.some(secret => bytes.includes(Buffer.from(secret))), `Credential found in release: ${name} (value suppressed)`);
      fail(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/=\r\n]{64,}\s*-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(bytes.toString("utf8")), `Private key in release: ${name}`);
    }
  };
  visit(root);
}

function assertNativeArchitecture(root, arch) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) assertNativeArchitecture(path, arch);
    else if (/\.(node|dll)$/i.test(entry.name)) fail(peArchitecture(path) === arch, "The reusable runtime contains a native binary from another architecture.");
  }
}

/** Reuse only the already packaged dependency closure, and only with an identical lock-resolved version set. */
function verifyDependencies(modules, lock) {
  let count = 0;
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const folder = join(directory, entry.name);
      if (entry.name.startsWith("@")) { visit(folder); continue; }
      const manifest = join(folder, "package.json");
      fail(existsSync(manifest), "The reusable runtime contains an incomplete dependency.");
      const name = `node_modules/${relative(modules, folder).replaceAll("\\", "/")}`;
      const installed = json(manifest);
      fail(lock.packages[name]?.version === installed.version, `Runtime dependency does not match the fresh lockfile: ${name}`);
      count++;
      if (existsSync(join(folder, "node_modules"))) visit(join(folder, "node_modules"));
    }
  };
  visit(modules);
  return count;
}

/** No installer, downloads, profile export or in-place updates. The output must be a new folder. */
export function packagePortableFixer({ source, buildDir, runtime, output, arch = "arm64" }) {
  fail(["arm64", "x64"].includes(arch), "Portable Fixer supports Windows ARM64 and x64.");
  fail(typeof source === "string" && typeof runtime === "string" && typeof output === "string", "Supply source, runtime and output folders explicitly.");
  fail(/^\.next(?:-[a-z0-9_-]+)?$/i.test(buildDir || ""), "Supply the fresh standalone build directory explicitly.");
  source = realpathSync(source); runtime = realpathSync(runtime); output = resolve(output);
  fail(!existsSync(output), "Portable output already exists; choose a new folder. Nothing was overwritten.");
  fail(!inside(source, output) && !inside(runtime, output), "Portable output must be outside the source and reusable runtime folders.");
  fail(existsSync(dirname(output)) && realpathSync(dirname(output)) === dirname(output), "Portable output needs an existing, unredirected parent folder.");
  for (const entry of readdirSync(source)) fail(entry === ".env.example" || !/^(?:\.env(?:\..*)?|config\.env|config\.secrets(?:\..*)?)$/i.test(entry), "Build from an isolated source tree without local configuration or secrets.");
  const standalone = join(source, buildDir, "standalone"), fresh = join(standalone, buildDir);
  const executableNames = ["Relay AI.exe", "RTX SPARK AI.exe"].filter(name => existsSync(join(runtime, name)));
  fail(executableNames.length === 1, "The reusable runtime must contain exactly one Relay AI.exe or legacy RTX SPARK AI.exe.");
  const executableName = executableNames[0], executable = join(runtime, executableName), oldApp = join(runtime, "resources", "app");
  const oldServer = join(oldApp, ".next", "standalone"), modules = join(oldServer, "node_modules");
  const manifest = json(join(source, "package.json")), lock = json(join(source, "package-lock.json"));
  fail(peArchitecture(executable) === arch, `Use the native Windows ${arch} packaged runtime for this prototype.`);
  fail(json(join(oldApp, "package.json")).version === manifest.version, "Reusable runtime version differs from the fresh source version.");
  fail(JSON.stringify(json(join(oldServer, "package.json")).dependencies) === JSON.stringify(manifest.dependencies), "Runtime dependencies changed; prepare a matching complete packaged runtime first.");
  fail(existsSync(join(source, "electron", "portable-mode.js")), "The source has no portable boot implementation.");
  const buildId = readFileSync(join(source, buildDir, "BUILD_ID"), "utf8").trim();
  fail(buildId && readFileSync(join(fresh, "BUILD_ID"), "utf8").trim() === buildId, "The standalone output does not match the fresh build.");
  fail(Object.hasOwn(json(join(fresh, "server", "app-paths-manifest.json")), "/portable/page"), "The fresh build does not contain the portable page.");
  for (const folder of [runtime, join(source, "electron"), join(source, "build")]) assertNoLinks(folder);
  const aliases = nextAliases(standalone, buildDir, source, modules, lock);
  assertNoLinks(standalone, aliases);
  assertNativeArchitecture(runtime, arch);
  const dependencies = verifyDependencies(modules, lock);
  // Inspect only inherited values, never read the author's configuration files.
  const secrets = Object.entries(process.env).filter(([name, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name) && value?.length >= 16).map(([, value]) => value);
  auditRelease(oldApp, secrets);
  // Reject private paths before creating output, including a stale standalone configuration.
  auditFreshSource(standalone, aliases, secrets);
  auditRelease(join(source, "electron"), secrets);
  const shellFiles = [];
  for (const entry of readdirSync(runtime, { withFileTypes: true })) {
    if (entry.name === "resources" || entry.name === executableName) continue;
    fail(!privateReleasePath(entry.name), "Reusable Electron shell contains private files.");
    shellFiles.push(entry.name);
  }

  const fixerIcon = readFileSync(join(source, "build", "fixer-icon.ico"));
  const brandedExecutable = portableExecutableIcon(readFileSync(executable), fixerIcon);

  mkdirSync(output);
  const shell = join(output, "runtime"), app = join(shell, "resources", "app"), server = join(app, ".next", "standalone");
  mkdirSync(shell);
  for (const name of shellFiles) cpSync(join(runtime, name), join(shell, name), { recursive: true, errorOnExist: true, force: false });
  writeFileSync(join(shell, "Fixer.exe"), brandedExecutable, { flag: "wx" });
  mkdirSync(join(shell, "resources"));
  for (const name of readdirSync(join(runtime, "resources"))) {
    if (name === "app" || name === "elevate.exe") continue;
    fail(!privateReleasePath(name), "Reusable Electron resources contain private files.");
    cpSync(join(runtime, "resources", name), join(shell, "resources", name), { recursive: true, errorOnExist: true, force: false });
  }
  mkdirSync(server, { recursive: true });
  for (const name of ["server.js", "package.json", buildDir, "public"]) {
    if (name === "public" && !existsSync(join(standalone, name))) continue;
    cpSync(join(standalone, name), join(server, name), { recursive: true, errorOnExist: true, force: false, filter: path => !aliases.has(path) });
  }
  cpSync(modules, join(server, "node_modules"), { recursive: true, errorOnExist: true, force: false });
  for (const [alias, packaged] of aliases) {
    const destination = join(server, relative(standalone, alias));
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(packaged, destination, { recursive: true, errorOnExist: true, force: false });
  }
  cpSync(join(source, "electron"), join(app, "electron"), { recursive: true, errorOnExist: true, force: false });
  mkdirSync(join(app, "build"));
  for (const name of ["icon.ico", "icon.png", "fixer-icon.ico", "fixer-icon.png"]) cpSync(join(source, "build", name), join(app, "build", name));
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "spark-fixer-portable", productName: "Fixer", version: manifest.version, private: true, type: "module", main: "electron/main.js" }, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(app, "portable-mode.json"), JSON.stringify({ format: "spark-fixer-portable", version: 1 }) + "\n", { flag: "wx" });
  writeFileSync(join(output, "Start Fixer.cmd"), ["@echo off", "setlocal", 'set "ELECTRON_RUN_AS_NODE="', 'set "NODE_OPTIONS="', 'set "NODE_PATH="', 'set "SPARK_PORTABLE_FIXER=1"', 'set "SPARK_PORTABLE_ROOT=%~dp0"', 'start "Fixer" /D "%~dp0" "%~dp0runtime\\Fixer.exe"', "endlocal", ""].join("\r\n"), { flag: "wx" });
  writeFileSync(join(output, "README.txt"), [`Fixer - Windows ${arch === "arm64" ? "ARM64" : "x64 (Intel/AMD)"} prototype`, "", "Keep this entire folder together on a writable local drive or USB drive.", "Open Start Fixer.cmd. No installer or preinstalled Node.js/Python is required to launch.", "Reuse a saved NVIDIA or other connection: in Relay AI Settings > Import & export > Portable Fixer, choose Export connection only with a password. Import the encrypted JSON in Portable Fixer settings. After restart, unlock with that password instead of retyping the API key. Manual keys stay in memory for one launch.", "The profile, conversation history, logs and workspace stay in this folder. Windows may still keep its ordinary OS logs and temporary files.", "Start with read-only diagnostics. Select folders on this computer and explicitly approve every repair command.", "Commands use your Windows account's privileges; this app does not automatically grant administrator access.", "An inference connection is required. This is not bootable recovery media or an offline model bundle.", "Close the app before removing the USB drive. Keep your exported folder private: its later history/logs may contain diagnostic information.", ""].join("\r\n"), { flag: "wx" });
  const files = auditRelease(app, secrets);
  for (const file of files) if (/\.(node|dll)$/i.test(file.path)) fail(peArchitecture(join(app, file.path)) === arch, `A native dependency does not match Windows ${arch}.`);
  const proof = { format: "spark-fixer-portable", version: 1, appVersion: manifest.version, architecture: arch, buildId,
    sourceLockSha256: digest(readFileSync(join(source, "package-lock.json"))), runtimeExecutableSha256: digest(readFileSync(executable)),
    portableExecutableSha256: digest(brandedExecutable), fixerIconSha256: digest(fixerIcon),
    reusableDependencies: dependencies, apiKeysIncluded: false, files };
  writeFileSync(join(output, "portable-manifest.json"), JSON.stringify(proof, null, 2) + "\n", { flag: "wx" });
  return { output, buildId, architecture: arch, files: files.length, reusableDependencies: dependencies };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {};
  for (let index = 0; index < args.length; index += 2) {
    fail(["--source", "--build-dir", "--runtime", "--output", "--arch"].includes(args[index]) && args[index + 1], "Usage: node scripts/portable-fixer.mjs --source <fresh-source> --build-dir .next-portable --runtime <unpacked-runtime> --output <new-folder> [--arch arm64|x64]");
    options[args[index] === "--build-dir" ? "buildDir" : args[index].slice(2)] = args[index + 1];
  }
  console.log(JSON.stringify(packagePortableFixer(options)));
}
