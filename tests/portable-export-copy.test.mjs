import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import nativeFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createPortableAppExport } from "../electron/portable-export.js";
import { encryptPortableConnection, decryptPortableConnection } from "../lib/integrations/portableConnection.ts";
import { tempWorkspace } from "./helpers.mjs";

// Assert physical archive bytes and inject failures into the same FS that the
// exporter uses. Electron's virtual ASAR reader cannot parse a synthetic blob.
const fs = process.versions.electron ? process.getBuiltinModule("original-fs") : nativeFs;
const { mkdir, readFile, readdir, rename, symlink, unlink, writeFile } = fs.promises;

const connection = { type: "openai", baseUrl: "https://example.invalid/v1", model: "fixture-model", label: "Fixture" };
const profile = { version: 1, connection, vault: { format: "spark-portable-connection", version: 1, kdf: "scrypt",
  salt: Buffer.alloc(16, 1).toString("base64"), iv: Buffer.alloc(12, 2).toString("base64"), tag: Buffer.alloc(16, 3).toString("base64"), data: Buffer.from("opaque encrypted fixture").toString("base64") } };
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
async function fixture(t, options = {}) {
  const temp = tempWorkspace(), root = join(temp.path, "runtime"), target = join(temp.path, "usb");
  await mkdir(root); await mkdir(target);
  const contents = new Map([
    ["resources/portable-export/Fixer.exe", "fixture executable"],
    ["resources/portable-export/package.json", '{"name":"spark-chat","version":"1.8.0"}'],
    ["resources/portable-export/portable-mode.json", '{"format":"spark-fixer-portable","version":1}'],
    ["resources/portable-export/Start Fixer.cmd", "@echo off\r\nstart runtime\\Fixer.exe\r\n"],
    ["resources/portable-export/README.txt", "Fixture portable app"],
    ["resources/app/.next/standalone/server.js", "// fixture server"],
    ["resources/app/.next/standalone/.next-release/server/app/api/workspace/route.js", "// legitimate application route"],
    ["resources.pak", "fixture runtime resource"],
    ["resources/app/.next/standalone/node_modules/next/dist/compiled/@edge-runtime/cookies/index.js", "// legitimate Next cookie package"],
  ]);
  const targets = ["runtime/Fixer.exe", "runtime/resources/app/package.json", "runtime/resources/app/portable-mode.json", "Start Fixer.cmd", "README.txt",
    "runtime/resources/app/.next/standalone/server.js", "runtime/resources/app/.next/standalone/.next-release/server/app/api/workspace/route.js", "runtime/resources.pak",
    "runtime/resources/app/.next/standalone/node_modules/next/dist/compiled/@edge-runtime/cookies/index.js"];
  const manifest = { format: "spark-fixer-export", version: 1, architecture: "arm64", appVersion: "1.8.0", buildId: "fixture-build", files: [] };
  let index = 0;
  for (const [source, text] of contents) {
    const file = join(root, source), bytes = Buffer.from(text);
    await mkdir(dirname(file), { recursive: true }); await writeFile(file, bytes);
    manifest.files.push({ source, destination: targets[index++], size: bytes.length, sha256: sha(bytes) });
  }
  const writeManifest = () => writeFile(join(root, "resources/portable-export/manifest.json"), JSON.stringify(manifest));
  await writeManifest();
  const exporter = createPortableAppExport({ runtimeRoot: root, architecture: "arm64", platform: "win32", pickDirectory: async () => target, ...options });
  t.after(async () => { await exporter.shutdown(); temp.cleanup(); });
  return { temp, root, target, exporter, manifest, writeManifest, contents };
}
async function finish(exporter) {
  for (let i = 0; i < 1000; i++) {
    const status = await exporter.status();
    if (status.job.state !== "copying") return status;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("The isolated export did not finish.");
}

test("copies only manifest-listed runtime files and encrypted connection into a fresh standalone folder", async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, "profile")); await writeFile(join(f.root, "profile", "config.env"), "must-not-copy");
  const encrypted = { version: 1, connection, vault: await encryptPortableConnection({ ...connection, apiKey: "fake-test-key-never-plain" }, "fixture-password-123") };
  assert.equal((await f.exporter.status()).available, true);
  const chosen = await f.exporter.pickDestination();
  assert.equal(chosen.path, f.target);
  const started = await f.exporter.start({ destinationToken: chosen.token, profile: encrypted });
  assert.equal(started.available, true); assert.equal(started.job.state, "copying");
  const final = await finish(f.exporter);
  assert.equal(final.job.state, "complete"); assert.equal(final.job.completedBytes, final.job.totalBytes);
  assert.equal(started.job.completedFiles, 0); assert.equal(started.job.totalFiles, f.manifest.files.length + 3);
  assert.equal(started.job.layout, "files");
  assert.equal(final.job.completedFiles, final.job.totalFiles);
  for (const file of f.manifest.files) assert.equal(sha(await readFile(join(final.job.outputPath, file.destination))), file.sha256);
  const savedBytes = await readFile(join(final.job.outputPath, "profile", "portable.json"));
  assert.ok(!savedBytes.includes(Buffer.from("fake-test-key-never-plain")));
  const saved = JSON.parse(savedBytes.toString());
  assert.equal((await decryptPortableConnection(saved.vault, "fixture-password-123")).apiKey, "fake-test-key-never-plain");
  assert.deepEqual(Object.keys(saved).sort(), ["connection", "vault", "version"]);
  assert.deepEqual(await readdir(join(final.job.outputPath, "profile")), ["portable.json"]);
  assert.deepEqual((await readdir(final.job.outputPath)).sort(), ["Fixer connection.json", "README.txt", "Start Fixer.cmd", "portable-manifest.json", "profile", "runtime"]);
  const recovery = JSON.parse(await readFile(join(final.job.outputPath, "Fixer connection.json"), "utf8"));
  assert.deepEqual(recovery, saved.vault);
  assert.equal((await decryptPortableConnection(recovery, "fixture-password-123")).apiKey, "fake-test-key-never-plain");
  const proof = JSON.parse(await readFile(join(final.job.outputPath, "portable-manifest.json"), "utf8"));
  assert.equal(proof.architecture, "arm64"); assert.equal(proof.buildId, "fixture-build"); assert.equal(proof.encryptedConnection, true);
  assert.equal(proof.exportId, started.job.id);
});

test("fresh exports never overwrite an existing folder and destination tokens are single-use", async t => {
  const f = await fixture(t), previous = join(f.target, "Fixer-1.8.0-arm64");
  await mkdir(previous); await writeFile(join(previous, "keep.txt"), "existing user data");
  const chosen = await f.exporter.pickDestination();
  await f.exporter.start({ destinationToken: chosen.token, profile });
  const final = await finish(f.exporter);
  assert.equal(final.job.state, "complete"); assert.notEqual(final.job.outputPath, previous);
  assert.equal(await readFile(join(previous, "keep.txt"), "utf8"), "existing user data");
  await assert.rejects(f.exporter.start({ destinationToken: chosen.token, profile }), /Choose the export folder again/);
});

test("archive export copies physical archive bytes and native libraries with accurate final file counts", async t => {
  const f = await fixture(t);
  f.manifest.version = 2;
  f.manifest.files = f.manifest.files.filter(item => !item.destination.startsWith("runtime/resources/app/"));
  for (const [name, destination, bytes] of [
    ["app.asar", "runtime/resources/app.asar", Buffer.from("immutable archive fixture bytes")],
    ["native.node", "runtime/resources/app.asar.unpacked/.next/standalone/node_modules/native/binding.node", Buffer.from("native fixture")],
  ]) {
    const source = `resources/portable-export/${name}`;
    await writeFile(join(f.root, source), bytes);
    f.manifest.files.push({ source, destination, size: bytes.length, sha256: sha(bytes) });
  }
  await f.writeManifest();
  const chosen = await f.exporter.pickDestination();
  await f.exporter.start({ destinationToken: chosen.token, profile });
  const final = await finish(f.exporter);
  assert.equal(final.job.state, "complete");
  assert.equal(final.job.completedFiles, f.manifest.files.length + 3);
  assert.equal(final.job.totalFiles, final.job.completedFiles);
  assert.equal(final.job.layout, "archive");
  assert.equal(final.job.completedBytes, final.job.totalBytes);
  assert.equal(await readFile(join(final.job.outputPath, "runtime/resources/app.asar"), "utf8"), "immutable archive fixture bytes");
  assert.ok(!(await readdir(join(final.job.outputPath, "runtime/resources"))).includes("app"));
  for (const destination of ["runtime/resources/app/package.json", "runtime/resources/app.asar.unpacked/profile.json"]) {
    f.manifest.files.push({ ...f.manifest.files.at(-1), destination });
    await f.writeManifest();
    await assert.rejects(f.exporter.pickDestination(), /unexpected loose/);
    f.manifest.files.pop();
  }
});

test("cancel and shutdown remove only the fresh incomplete export", async t => {
  const f = await fixture(t);
  await writeFile(join(f.target, "unrelated.txt"), "keep");
  const chosen = await f.exporter.pickDestination();
  const started = await f.exporter.start({ destinationToken: chosen.token, profile });
  await assert.rejects(f.exporter.start({ destinationToken: chosen.token, profile }), /current portable export/);
  await assert.rejects(f.exporter.cancel({ jobId: "wrong-id" }), /no longer available/);
  const cancelled = await f.exporter.cancel({ jobId: started.job.id });
  assert.equal(cancelled.job.state, "cancelled"); assert.equal(cancelled.job.outputPath, undefined);
  assert.deepEqual(await readdir(f.target), ["unrelated.txt"]);
  const next = await f.exporter.pickDestination();
  await f.exporter.start({ destinationToken: next.token, profile });
  await f.exporter.shutdown();
  assert.equal((await f.exporter.status()).job.state, "cancelled");
  assert.deepEqual(await readdir(f.target), ["unrelated.txt"]);
});

test("shutdown waits for an export paused after directory creation and removes its fresh output", async t => {
  const f = await fixture(t), chosen = await f.exporter.pickDestination();
  let arrived, release;
  const atDirectory = new Promise(resolve => { arrived = resolve; }), proceed = new Promise(resolve => { release = resolve; });
  const mkdirActual = fs.promises.mkdir;
  const mocked = mock.method(fs.promises, "mkdir", async (...args) => {
    const result = await mkdirActual(...args);
    if (String(args[0]).endsWith("Fixer-1.8.0-arm64")) { arrived(); await proceed; }
    return result;
  });
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  const pending = f.exporter.start({ destinationToken: chosen.token, profile });
  await atDirectory;
  let quit = false;
  const quitting = f.exporter.shutdown().then(() => { quit = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(quit, false, "Quit waits for preparation rather than allowing a copy to begin after it returns.");
  release(); await pending; await quitting;
  assert.equal((await f.exporter.status()).job.state, "cancelled");
  assert.deepEqual(await readdir(f.target), []);
});

test("partial cancellation removes copied files but preserves a file the user added to the new folder", async t => {
  const f = await fixture(t), chosen = await f.exporter.pickDestination();
  let arrived, release;
  const partial = new Promise(resolve => { arrived = resolve; }), proceed = new Promise(resolve => { release = resolve; });
  const mkdirActual = fs.promises.mkdir;
  const mocked = mock.method(fs.promises, "mkdir", async (...args) => {
    const result = await mkdirActual(...args);
    if (String(args[0]) === join(f.target, "Fixer-1.8.0-arm64", "runtime", "resources")) { arrived(); await proceed; }
    return result;
  });
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  const started = await f.exporter.start({ destinationToken: chosen.token, profile });
  await partial;
  const output = started.job.outputPath;
  assert.ok((await readFile(join(output, "runtime", "Fixer.exe"))).length > 0);
  assert.ok(!(await readdir(output)).includes("Start Fixer.cmd"), "Incomplete exports do not expose the launcher.");
  await writeFile(join(output, "user-note.txt"), "keep this user file");
  const cancelled = f.exporter.cancel({ jobId: started.job.id });
  release();
  const final = await cancelled;
  assert.equal(final.job.state, "cancelled"); assert.equal(final.job.outputPath, output);
  assert.match(final.job.error, /could not be fully removed/);
  assert.deepEqual(await readdir(output), ["user-note.txt"]);
  assert.equal(await readFile(join(output, "user-note.txt"), "utf8"), "keep this user file");
});

test("integrity failure removes partial files without reporting secret or provider data", async t => {
  const f = await fixture(t);
  const selected = await f.exporter.pickDestination();
  await writeFile(join(f.root, "resources.pak"), "BAD LENGTH");
  await f.exporter.start({ destinationToken: selected.token, profile });
  const final = await finish(f.exporter);
  assert.equal(final.job.state, "failed"); assert.deepEqual(await readdir(f.target), []);
  assert.ok(!JSON.stringify(final).includes(connection.baseUrl)); assert.ok(!JSON.stringify(final).includes(profile.vault.data));
});

test("hash mismatches fail even when the source file has the expected byte count", async t => {
  const f = await fixture(t), chosen = await f.exporter.pickDestination();
  const file = f.manifest.files.at(-1);
  await writeFile(join(f.root, file.source), Buffer.alloc(file.size, 65));
  await f.exporter.start({ destinationToken: chosen.token, profile });
  assert.equal((await finish(f.exporter)).job.state, "failed");
  assert.deepEqual(await readdir(f.target), []);
});

test("rejects raw destinations, expired tokens, changed folders, and source-overlapping destinations", async t => {
  let clock = 0;
  const f = await fixture(t, { now: () => clock });
  await assert.rejects(f.exporter.start({ destinationToken: f.target, profile }), /Choose the export folder again/);
  const chosen = await f.exporter.pickDestination(); clock = 31 * 60 * 1000;
  await assert.rejects(f.exporter.start({ destinationToken: chosen.token, profile }), /Choose the export folder again/);
  clock = 0;
  const fresh = await f.exporter.pickDestination();
  await rename(f.target, `${f.target}-original`); await mkdir(f.target);
  await assert.rejects(f.exporter.start({ destinationToken: fresh.token, profile }), /folder changed/);
  for (const selected of [f.root, f.temp.path, join(f.root, "resources")]) {
    const bridge = createPortableAppExport({ runtimeRoot: f.root, architecture: "arm64", platform: "win32", pickDirectory: async () => selected });
    await assert.rejects(bridge.pickDestination(), /separate from/);
  }
});

test("validates architecture, manifest paths, duplicates, and completeness before creating output", async t => {
  const f = await fixture(t), original = structuredClone(f.manifest);
  const invalid = [
    value => { value.architecture = "x64"; },
    value => { value.files[0].source = "../outside.exe"; },
    value => { value.files[0].destination = "runtime/C:bad.exe"; },
    value => { value.files[0].destination = "runtime/CON.txt"; },
    value => { value.files[0].source = "resources/app/config.env"; },
    value => { value.files[0].source = "resources/app/Cookies"; },
    value => { value.files.push({ ...value.files[0], destination: value.files[0].destination.toUpperCase() }); },
    value => { value.files = value.files.filter(item => item.destination !== "runtime/Fixer.exe"); },
  ];
  for (const corrupt of invalid) {
    Object.assign(f.manifest, structuredClone(original)); corrupt(f.manifest); await f.writeManifest();
    assert.equal((await f.exporter.status()).available, false);
    await assert.rejects(f.exporter.pickDestination());
    assert.deepEqual(await readdir(f.target), []);
  }
});

for (const version of [1, 2]) test(`portable manifest v${version} rejects Chrome pairing credentials in source or destination paths`, async t => {
  const f = await fixture(t);
  if (version === 2) {
    f.manifest.version = 2;
    f.manifest.files = f.manifest.files.filter(item => !item.destination.startsWith("runtime/resources/app/"));
    const source = "resources/portable-export/app.asar", bytes = Buffer.from("immutable archive fixture bytes");
    await writeFile(join(f.root, source), bytes);
    f.manifest.files.push({ source, destination: "runtime/resources/app.asar", size: bytes.length, sha256: sha(bytes) });
    await f.writeManifest();
  }
  assert.equal((await f.exporter.status()).available, true, "The baseline manifest is otherwise valid");
  const originalFiles = structuredClone(f.manifest.files);
  for (const name of ["chrome-tab-trust.json", "chrome-tab-trust.json.1234567890abcdef12345678.tmp", "CHROME-TAB-TRUST.JSON"]) {
    const source = `resources/app/electron/${name}`, bytes = Buffer.from("fixture private Chrome authentication material");
    await mkdir(dirname(join(f.root, source)), { recursive: true }); await writeFile(join(f.root, source), bytes);
    for (const field of ["source", "destination"]) {
      f.manifest.files = [...originalFiles, field === "source"
        ? { source, destination: "runtime/resources/ordinary-resource.json", size: bytes.length, sha256: sha(bytes) }
        : { ...originalFiles[0], destination: `runtime/resources/${name}` }];
      await f.writeManifest();
      assert.equal((await f.exporter.status()).available, false, `${field}: ${name}`);
      await assert.rejects(f.exporter.pickDestination(), /unsafe or duplicate destination/, `${field}: ${name}`);
      assert.deepEqual(await readdir(f.target), [], "Rejected credentials never reach the selected export folder");
    }
  }
});

test("source and destination junctions are rejected without following them", async t => {
  const f = await fixture(t), external = join(f.temp.path, "external");
  await mkdir(external); await writeFile(join(external, "keep.txt"), "keep");
  const redirected = join(f.temp.path, "redirected");
  await symlink(external, redirected, "junction");
  const bridge = createPortableAppExport({ runtimeRoot: f.root, architecture: "arm64", platform: "win32", pickDirectory: async () => redirected });
  await assert.rejects(bridge.pickDestination(), /junctions/);
  const chosen = await f.exporter.pickDestination();
  const app = join(f.root, "resources", "app");
  await rename(app, `${app}-original`); await symlink(external, app, "junction");
  await f.exporter.start({ destinationToken: chosen.token, profile });
  assert.equal((await finish(f.exporter)).job.state, "failed");
  assert.equal(await readFile(join(external, "keep.txt"), "utf8"), "keep");
  assert.deepEqual(await readdir(f.target), []);
});

for (const redirect of ["junction", "replacement ancestor"]) test(`existing nested export trees reject a ${redirect} before the next write`, async t => {
  const f = await fixture(t), external = join(f.temp.path, "external");
  await mkdir(external); await writeFile(join(external, "keep.txt"), "unrelated data");
  const nested = "resources/app/.next/standalone/node_modules/fixture/deep/leaf";
  for (const name of ["first.js", "second.js"]) {
    const source = `${nested}/${name}`, bytes = Buffer.from(`// ${name}`);
    await mkdir(dirname(join(f.root, source)), { recursive: true }); await writeFile(join(f.root, source), bytes);
    f.manifest.files.push({ source, destination: `runtime/${source}`, size: bytes.length, sha256: sha(bytes) });
  }
  await f.writeManifest();
  const chosen = await f.exporter.pickDestination();
  const branch = join(f.target, "Fixer-1.8.0-arm64", "runtime", "resources", "app", ".next", "standalone", "node_modules", "fixture");
  const sourceToPause = join(f.root, nested, "second.js"), openActual = fs.promises.open;
  let changed = false;
  let injectionError;
  const mocked = mock.method(fs.promises, "open", async (...args) => {
    if (!changed && String(args[0]) === sourceToPause && args[1] === "r") {
      changed = true;
      try {
        assert.equal(await readFile(join(branch, "deep", "leaf", "first.js"), "utf8"), "// first.js");
        await rename(branch, `${branch}-original`);
        if (redirect === "junction") await symlink(external, branch, "junction");
        else {
          await mkdir(branch);
          // Preserve the final parent inode: checking only that directory would miss this changed ancestor.
          await rename(join(`${branch}-original`, "deep"), join(branch, "deep"));
        }
      } catch (error) { injectionError = error; throw error; }
    }
    return openActual(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  await f.exporter.start({ destinationToken: chosen.token, profile });
  const final = await finish(f.exporter);
  // The exporter catches copy errors. Surface fixture failures separately, rather
  // than mistaking an unsuccessful Windows rename for a cleanup regression.
  assert.ifError(injectionError);
  assert.equal(changed, true); assert.equal(final.job.state, "failed");
  assert.match(final.job.error, /could not be fully removed/);
  assert.deepEqual(await readdir(external), ["keep.txt"]);
  assert.equal(await readFile(join(external, "keep.txt"), "utf8"), "unrelated data");
  if (redirect === "junction") await unlink(branch);
  else assert.deepEqual(await readdir(join(branch, "deep", "leaf")), ["first.js"]);
});

test("native boundary refuses plaintext credentials, permissions and malformed envelopes", async t => {
  const f = await fixture(t), chosen = await f.exporter.pickDestination();
  for (const bad of [
    { ...profile, apiKey: "must-not-be-copied" },
    { ...profile, connection: { ...connection, apiKey: "must-not-be-copied" } },
    { ...profile, commands: "enabled" },
    { ...profile, vault: { ...profile.vault, password: "must-not-be-copied" } },
    { ...profile, vault: { ...profile.vault, tag: "invalid" } },
    { ...profile, connection: { ...connection, baseUrl: "https://name:password@example.invalid/v1" } },
  ]) await assert.rejects(f.exporter.start({ destinationToken: chosen.token, profile: bad }), /encrypted portable connection/);
  assert.deepEqual(await readdir(f.target), []);
});

test("cancelled native picker grants nothing and missing export support is unavailable", async t => {
  const f = await fixture(t, { pickDirectory: async () => null });
  assert.deepEqual(await f.exporter.pickDestination(), { cancelled: true });
  assert.equal((await createPortableAppExport({ architecture: "arm64", platform: "win32" }).status()).available, false);
});
