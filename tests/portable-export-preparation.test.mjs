import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NtExecutable, NtExecutableResource, Resource } from "resedit";
import { WinPackager, PlatformPackager } from "app-builder-lib";
import { extractFile, getRawHeader } from "@electron/asar";
import { preparePortableExport, auditPortableArchive } from "../scripts/prepare-portable-export.mjs";
import { createPortableAppExport } from "../electron/portable-export.js";
import { tempWorkspace } from "./helpers.mjs";

// This is Node-based packaging tooling: archive bytes must remain physical files.
// Each test file has its own process; this never disables ASAR in the application.
if (process.versions.electron) process.noAsar = true;

function fixture(base, arch = "arm64", dependenciesRoot) {
  const runtime = join(base, "installed"), app = join(runtime, "resources", "app");
  const write = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); };
  const object = (path, value) => write(path, JSON.stringify(value));
  const binary = NtExecutable.createEmpty(false, false);
  binary.newHeader.fileHeader.machine = arch === "arm64" ? 0xaa64 : 0x8664;
  const resources = NtExecutableResource.from(binary);
  Resource.VersionInfo.create(1033, { fileVersionMS: 0x10008, fileVersionLS: 0 }, [{ lang: 1033, codepage: 1200, values: {
    ProductName: "Relay AI", FileDescription: "Relay AI", FileVersion: "1.8.0", OriginalFilename: "Relay AI.exe",
  } }]).outputToResourceEntries(resources.entries);
  resources.outputResource(binary);
  const pe = Buffer.from(binary.generate());
  write(join(runtime, "Relay AI.exe"), pe); write(join(runtime, "ffmpeg.dll"), pe);
  for (const name of ["chrome_100_percent.pak", "chrome_200_percent.pak", "icudtl.dat", "resources.pak", "v8_context_snapshot.bin", "locales/en-US.pak"]) write(join(runtime, name), "electron shell fixture");
  const packageJson = { name: "spark-chat", version: "1.8.0", dependencies: { fixture: "1.0.0" } };
  object(join(app, "package.json"), packageJson);
  write(join(app, "electron", "main.js"), "// main"); write(join(app, "electron", "portable-mode.js"), "// isolated boot");
  for (const name of ["fixer-icon.ico", "fixer-icon.png"]) write(join(app, "build", name), readFileSync(new URL(`../build/${name}`, import.meta.url)));
  const server = join(app, ".next", "standalone"), compiled = join(server, ".next-release");
  object(join(server, "package.json"), packageJson); write(join(server, "server.js"), "// server\nprocess.chdir(__dirname)\n// start Next\n");
  write(join(compiled, "BUILD_ID"), "test-build-v1");
  object(join(compiled, "server", "app-paths-manifest.json"), { "/portable/page": "app/portable/page.js" });
  write(join(compiled, "server", "app", "portable", "page.js"), "// portable page");
  const dependencies = dependenciesRoot ?? join(server, "node_modules");
  write(join(dependencies, "fixture", "binding.node"), pe);
  object(join(dependencies, "fixture", "package.json"), { name: "fixture", version: "1.0.0" });
  // A legitimate Next runtime package, not a browser's private Cookies database.
  write(join(dependencies, "next", "dist", "compiled", "@edge-runtime", "cookies", "index.js"), "// packaged cookie parser");
  return { runtime, app, server, compiled, pe, write, object, arch };
}

for (const arch of ["arm64", "x64"]) test(`same-architecture ${arch} export recipe preserves runtime hashes and changes only copied Fixer branding`, async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path, arch);
    // Installed-app extras are never considered export sources.
    for (const path of ["Uninstall Relay AI.exe", "profile/config.env", "profile/spark-chat.db", "workspace/private.txt", "resources/elevate.exe"]) input.write(join(input.runtime, path), "excluded fixture");
    const manifest = await preparePortableExport({ runtime: input.runtime });
    assert.equal(manifest.format, "spark-fixer-export"); assert.equal(manifest.version, 2);
    assert.equal(manifest.architecture, arch); assert.equal(manifest.appVersion, "1.8.0"); assert.equal(manifest.buildId, "test-build-v1");
    assert.deepEqual(JSON.parse(readFileSync(join(input.runtime, "resources/portable-export/manifest.json"), "utf8")), manifest);
    assert.deepEqual(manifest.files.map(file => file.destination), manifest.files.map(file => file.destination).sort());
    for (const file of manifest.files) {
      const bytes = readFileSync(join(input.runtime, file.source));
      assert.equal(file.size, bytes.length); assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));
      assert.ok(!file.source.includes("\\")); assert.ok(!file.destination.includes("\\"));
      assert.ok(file.destination.startsWith("runtime/") || ["Start Fixer.cmd", "README.txt"].includes(file.destination));
    }
    const archive = join(input.runtime, "resources/portable-export/app.asar");
    assert.ok(manifest.files.some(file => file.destination === "runtime/resources/app.asar"));
    assert.equal(extractFile(archive, join(".next/standalone/.next-release/server/app/portable/page.js")).toString(), "// portable page");
    assert.ok(!manifest.files.some(file => file.destination.startsWith("runtime/resources/app/")), "No loose application copy is shipped beside the archive");
    assert.ok(manifest.files.some(file => file.destination.endsWith("/fixture/binding.node")));
    assert.ok(!manifest.files.some(file => /(?:Relay AI\.exe|profile|workspace|elevate|manifest\.json$)/.test(file.source) && !file.source.endsWith("app-paths-manifest.json")));
    assert.ok(!manifest.files.some(file => file.destination.includes("portable-export/")));
    const fixer = NtExecutable.from(readFileSync(join(input.runtime, "resources/portable-export/Fixer.exe")));
    assert.equal(fixer.newHeader.fileHeader.machine, arch === "arm64" ? 0xaa64 : 0x8664);
    const version = Resource.VersionInfo.fromEntries(NtExecutableResource.from(fixer).entries)[0].getStringValues({ lang: 1033, codepage: 1200 });
    assert.equal(version.ProductName, "Fixer"); assert.equal(version.OriginalFilename, "Fixer.exe"); assert.equal(version.FileVersion, "1.8.0");
    assert.deepEqual(readFileSync(join(input.runtime, "Relay AI.exe")), input.pe, "The installed application executable is untouched");
    const launcher = readFileSync(join(input.runtime, "resources/portable-export/Start Fixer.cmd"), "utf8");
    assert.ok(launcher.includes('-File "%~dp0runtime\\prepare-local.ps1"'));
    const localRecipe = JSON.parse(readFileSync(join(input.runtime, "resources/portable-export/local-copy-files.json"), "utf8"));
    assert.equal(localRecipe.architecture, arch); assert.equal(localRecipe.buildId, manifest.buildId);
    assert.ok(localRecipe.files.some(file => file.path === "runtime/prepare-local.ps1"));
    assert.ok(localRecipe.files.some(file => file.path === "runtime/windows-integration.ps1"));
    assert.ok(localRecipe.files.some(file => file.path === "runtime/resources/app.asar"));
    assert.ok(!localRecipe.files.some(file => /^(?:profile|workspace)\//.test(file.path)));
    assert.ok(!launcher.includes(temp.path));
    const portable = JSON.parse(extractFile(archive, "package.json").toString());
    assert.equal(portable.productName, "Fixer"); assert.equal(portable.version, "1.8.0");
    assert.deepEqual(JSON.parse(extractFile(archive, "portable-mode.json").toString()), { format: "spark-fixer-portable", version: 1 });
    assert.match(extractFile(archive, join(".next/standalone/server.js")).toString(), /process\.chdir\(process\.env\.AGENT_WORKSPACE\)/);
    assert.match(readFileSync(join(input.server, "server.js"), "utf8"), /process\.chdir\(__dirname\)/, "The main installed bootstrap is untouched");
    await assert.rejects(() => preparePortableExport({ runtime: input.runtime }), /support already exists/);
  } finally { temp.cleanup(); }
});

test("portable export manifests are deterministic across matching unpacked roots", async () => {
  const temp = tempWorkspace();
  try {
    const a = fixture(join(temp.path, "a")), b = fixture(join(temp.path, "b"));
    assert.deepEqual(await preparePortableExport(a), await preparePortableExport(b));
  } finally { temp.cleanup(); }
});

test("portable archive preserves all eight shipped Chrome connector files", async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path);
    const filenames = ["manifest.json", "background.js", "client.js", "watcher.js", "popup.html", "popup.css", "popup.js", "README.md"];
    const originals = new Map(filenames.map(name => [name, readFileSync(new URL(`../extensions/relay-tab/${name}`, import.meta.url))]));
    for (const [name, bytes] of originals) input.write(join(input.app, "extensions", "relay-tab", name), bytes);
    const manifest = await preparePortableExport(input);
    const archive = join(input.runtime, "resources/portable-export/app.asar");
    const entries = getRawHeader(archive).header.files.extensions.files;
    assert.deepEqual(Object.keys(entries), ["relay-tab"], "Only the shipped connector may enter the extensions tree");
    assert.deepEqual(Object.keys(entries["relay-tab"].files).sort(), [...filenames].sort());
    for (const [name, bytes] of originals) assert.deepEqual(extractFile(archive, join("extensions", "relay-tab", name)), bytes);
    const archived = manifest.files.find(file => file.destination === "runtime/resources/app.asar");
    assert.equal(archived.sha256, createHash("sha256").update(readFileSync(archive)).digest("hex"));
  } finally { temp.cleanup(); }
});

test("portable preparation refuses unrelated extension files and lookalike paths", async () => {
  for (const path of [
    "extensions/relay-tab/unrelated.js", "extensions/other/manifest.json",
    "extensions/relay-tab-extra/client.js", "extensions/relay-tab/nested/client.js",
    "extensions/client.js", "extensions/relay-tab/client.js.backup",
  ]) {
    const temp = tempWorkspace();
    try {
      const input = fixture(temp.path); input.write(join(input.app, path), "unrelated extension fixture");
      await assert.rejects(() => preparePortableExport(input), /unexpected top-level file/, path);
      assert.ok(!existsSync(join(input.runtime, "resources/portable-export")), path);
      assert.ok(!existsSync(join(input.runtime, "resources/.portable-export-preparing")), path);
    } finally { temp.cleanup(); }
  }
});

test("portable export fails closed for missing or escaping portable routes before creating support", async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path), path = join(input.compiled, "server", "app-paths-manifest.json");
    for (const page of [undefined, "../../private.js", "app/portable/missing.js", "app\\portable\\page.js"]) {
      input.object(path, { "/portable/page": page });
      await assert.rejects(() => preparePortableExport(input), /no valid portable page/);
      assert.ok(!existsSync(join(input.runtime, "resources/portable-export")));
    }
  } finally { temp.cleanup(); }
});

test("portable export rejects wrong native architecture and missing shell inputs", async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path), binding = join(input.server, "node_modules/fixture/binding.node");
    await assert.rejects(() => preparePortableExport({ ...input, arch: "x64" }), /matching Windows/);
    const wrong = Buffer.from(input.pe); wrong.writeUInt16LE(0x8664, wrong.readUInt32LE(0x3c) + 4); writeFileSync(binding, wrong);
    await assert.rejects(() => preparePortableExport(input), /another architecture/);
    writeFileSync(binding, input.pe);
    renameSync(join(input.runtime, "resources.pak"), join(input.runtime, "unused.pak"));
    await assert.rejects(() => preparePortableExport(input), /missing resources.pak/);
    assert.ok(!existsSync(join(input.runtime, "resources/portable-export")));
  } finally { temp.cleanup(); }
});

test("portable export refuses private application files, cache and build credentials", async () => {
  for (const [path, content, expected] of [[".next/standalone/.env.local", "fixture", /Private\/development/], [".next/standalone/.next-release/cache/stale", "fixture", /build cache/], ["electron/credential.js", "const key='fake-export-secret-123456789';", /Credential found/]]) {
    const temp = tempWorkspace();
    try {
      const input = fixture(temp.path); input.write(join(input.app, path), content);
      await assert.rejects(() => preparePortableExport({ ...input, secrets: ["fake-export-secret-123456789"] }), expected);
      assert.ok(!existsSync(join(input.runtime, "resources/portable-export")));
    } finally { temp.cleanup(); }
  }
});

test("portable preparation refuses remembered Chrome authentication files and atomic-write leftovers", async () => {
  for (const name of ["chrome-tab-trust.json", "chrome-tab-trust.json.1234567890abcdef12345678.tmp", "CHROME-TAB-TRUST.JSON"]) {
    for (const folder of ["electron", ".next/standalone", ".next/standalone/node_modules/fixture"]) {
      const temp = tempWorkspace();
      try {
        const input = fixture(temp.path);
        input.write(join(input.app, folder, name), '{"version":1,"browsers":[{"fixture":"private authentication material"}]}');
        await assert.rejects(() => preparePortableExport(input), /Private\/development/, `${folder}/${name}`);
        assert.ok(!existsSync(join(input.runtime, "resources/portable-export")), "No portable support is published after a private-path failure");
        assert.ok(!existsSync(join(input.runtime, "resources/.portable-export-preparing")), "No staging copy with authentication material remains");
      } finally { temp.cleanup(); }
    }
  }
});

test("portable export rejects redirected app and native input folders", async () => {
  const temp = tempWorkspace();
  try {
    // Populate the target directly: Windows scanners can briefly lock newly
    // written native files, so renaming their whole parent is unnecessary here.
    const redirected = join(temp.path, "redirected"), input = fixture(temp.path, "arm64", redirected), nodeModules = join(input.server, "node_modules");
    symlinkSync(redirected, nodeModules, "junction");
    assert.equal(lstatSync(nodeModules).isSymbolicLink(), true);
    assert.equal(realpathSync(nodeModules), realpathSync(redirected));
    assert.deepEqual(readFileSync(join(nodeModules, "fixture/binding.node")), input.pe);
    await assert.rejects(() => preparePortableExport(input), /contains a link/);
    assert.ok(!existsSync(join(input.runtime, "resources/portable-export")));
  } finally { temp.cleanup(); }
});

test("portable archive refuses an unexpected Next bootstrap instead of guessing a cwd rewrite", async () => {
  for (const code of ["// no cwd bootstrap", "process.chdir(__dirname)\nprocess.chdir(__dirname)\n"]) {
    const temp = tempWorkspace();
    try {
      const input = fixture(temp.path); input.write(join(input.server, "server.js"), code);
      await assert.rejects(() => preparePortableExport(input), /unsupported working-directory bootstrap/);
      assert.ok(!existsSync(join(input.runtime, "resources/portable-export")));
    } finally { temp.cleanup(); }
  }
});

test("archive audit catches changed payload bytes, extra native files and trailing content", async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path); await preparePortableExport(input);
    const archive = join(input.runtime, "resources/portable-export/app.asar"), before = readFileSync(archive);
    const { header, headerSize } = getRawHeader(archive), expected = [];
    const visit = (value, parent = "") => {
      for (const [name, item] of Object.entries(value.files)) {
        const path = parent ? `${parent}/${name}` : name;
        if (item.files) visit(item, path);
        else expected.push({ path, bytes: item.size, sha256: item.integrity.hash });
      }
    };
    visit(header); assert.equal(auditPortableArchive(archive, expected).length, 1);
    const corrupt = Buffer.from(before); corrupt[headerSize + 8] ^= 1; writeFileSync(archive, corrupt);
    assert.throws(() => auditPortableArchive(archive, expected), /bytes differ/);
    writeFileSync(archive, before); appendFileSync(archive, "unexpected extra payload");
    assert.throws(() => auditPortableArchive(archive, expected), /unexpected trailing data/);
    writeFileSync(archive, before);
    input.write(join(`${archive}.unpacked`, "extra.dll"), input.pe);
    assert.throws(() => auditPortableArchive(archive, expected), /native files differ/);
  } finally { temp.cleanup(); }
});

test("the installed Windows packager runs afterSign after resource editing when signing is disabled", async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path), calls = [];
    const packager = {
      appInfo: { productFilename: "Relay AI" },
      platformSpecificBuildOptions: { signExecutable: false }, forceCodeSigning: false,
      computeAsarOptions: async () => null,
      signApp: WinPackager.prototype.signApp,
      shouldSignFile: () => false,
      signAndEditResources: async file => { assert.equal(file, join(input.runtime, "Relay AI.exe")); calls.push("resources"); },
      info: { emitAfterSign: async () => { calls.push("afterSign"); }, filterPackagerEventListeners: () => [true] },
    };
    await PlatformPackager.prototype.doSignAfterPack.call(packager, temp.path, input.runtime, "win32", 3, packager.platformSpecificBuildOptions, []);
    assert.deepEqual(calls, ["resources", "afterSign"]);
  } finally { temp.cleanup(); }
});

test("the desktop copier accepts the actual prepared recipe and creates the portable app layout", async () => {
  const temp = tempWorkspace();
  let exporter;
  try {
    const input = fixture(temp.path), manifest = await preparePortableExport(input), destination = join(temp.path, "USB drive");
    mkdirSync(destination);
    exporter = createPortableAppExport({ runtimeRoot: input.runtime, architecture: "arm64", platform: "win32", pickDirectory: async () => destination });
    const status = await exporter.status(); assert.equal(status.available, true); assert.equal(status.appVersion, manifest.appVersion);
    const selected = await exporter.pickDestination();
    const profile = { version: 1, connection: { type: "openai", baseUrl: "https://example.invalid/v1", model: "fixture-model" }, vault: {
      format: "spark-portable-connection", version: 1, kdf: "scrypt", salt: Buffer.alloc(16).toString("base64"), iv: Buffer.alloc(12).toString("base64"),
      tag: Buffer.alloc(16).toString("base64"), data: Buffer.from("opaque fixture").toString("base64"),
    } };
    await exporter.start({ destinationToken: selected.token, profile });
    const deadline = Date.now() + 10000;
    let result;
    do { result = await exporter.status(); if (result.job.state !== "copying") break; await new Promise(resolve => setTimeout(resolve, 10)); } while (Date.now() < deadline);
    assert.equal(result.job.state, "complete", JSON.stringify(result));
    for (const file of manifest.files) assert.equal(createHash("sha256").update(readFileSync(join(result.job.outputPath, file.destination))).digest("hex"), file.sha256);
    assert.deepEqual(JSON.parse(readFileSync(join(result.job.outputPath, "profile/portable.json"), "utf8")), profile);
    assert.equal(JSON.parse(readFileSync(join(result.job.outputPath, "portable-manifest.json"), "utf8")).buildId, manifest.buildId);
    assert.ok(!existsSync(join(result.job.outputPath, "runtime/Relay AI.exe")));
    assert.ok(!existsSync(join(result.job.outputPath, "runtime/resources/portable-export")));
  } finally { await exporter?.shutdown(); temp.cleanup(); }
});

test("portable export includes exactly the scene helpers verified during staging", async () => {
  const temp = tempWorkspace();
  try {
    const input = fixture(temp.path);
    const path = ".next/standalone/skills/relay-blender/scene_kit.py";
    const source = "# packaged scene helper";
    const sceneHelpers = new Map([[path, createHash("sha256").update(source).digest("hex")]]);
    const options = { runtime: input.runtime, sceneHelpers };
    await assert.rejects(preparePortableExport(options), /missing a staged scene helper/);
    input.write(join(input.app, path), "# edited after staging");
    await assert.rejects(preparePortableExport(options), /unexpected or changed scene helper/);
    input.write(join(input.app, path), source);
    await assert.rejects(preparePortableExport({ runtime: input.runtime }), /unexpected or changed scene helper/);
    await preparePortableExport(options);
    const archive = join(input.runtime, "resources/portable-export/app.asar");
    assert.equal(extractFile(archive, join(path)).toString(), source);
    assert.equal(sceneHelpers.size, 1);
  } finally { temp.cleanup(); }
});
