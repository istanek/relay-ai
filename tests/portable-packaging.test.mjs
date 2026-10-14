import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { packagePortableFixer } from "../scripts/portable-fixer.mjs";
import { portableExecutableIcon } from "../scripts/portable-fixer-icon.mjs";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";
import { tempWorkspace } from "./helpers.mjs";

function fixture(root, arch = "arm64") {
  const source = join(root, "source"), runtime = join(root, "runtime"), output = join(root, "portable");
  const write = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); };
  const object = (path, value) => write(path, JSON.stringify(value));
  const executable = NtExecutable.createEmpty(false, false); executable.newHeader.fileHeader.machine = arch === "arm64" ? 0xaa64 : 0x8664;
  const resources = NtExecutableResource.from(executable);
  for (const lang of [1033, 1029]) Resource.VersionInfo.create(lang, {
    fileVersionMS: 0x10008, fileVersionLS: 17, productVersionMS: 0x10008, productVersionLS: 17,
  }, [{ lang, codepage: 1200, values: {
    ProductName: "RTX SPARK AI", FileDescription: "RTX SPARK AI", InternalName: "RTX SPARK AI", OriginalFilename: "RTX SPARK AI.exe",
    FileVersion: "1.8.0.17", ProductVersion: "1.8.0.17", CompanyName: "Fixture publisher",
  } }]).outputToResourceEntries(resources.entries);
  resources.outputResource(executable);
  const pe = Buffer.from(executable.generate());
  const manifest = { version: "1.8.0", dependencies: { fixture: "1.0.0" } };
  object(join(source, "package.json"), manifest); object(join(source, "package-lock.json"), { packages: { "node_modules/fixture": { version: "1.0.0" } } });
  write(join(source, "electron", "main.js"), "// fresh portable main"); write(join(source, "electron", "portable-mode.js"), "// fresh portable isolation");
  write(join(source, "build", "icon.ico"), "fixture icon"); write(join(source, "build", "icon.png"), "fixture icon");
  write(join(source, "build", "fixer-icon.ico"), readFileSync(new URL("../build/fixer-icon.ico", import.meta.url)));
  write(join(source, "build", "fixer-icon.png"), readFileSync(new URL("../build/fixer-icon.png", import.meta.url)));
  const fresh = join(source, ".next-portable", "standalone");
  write(join(source, ".next-portable", "BUILD_ID"), "fresh-build"); write(join(fresh, "server.js"), "// fresh server"); object(join(fresh, "package.json"), manifest);
  write(join(fresh, ".next-portable", "BUILD_ID"), "fresh-build");
  object(join(fresh, ".next-portable", "server", "app-paths-manifest.json"), { "/portable/page": "app/portable/page.js" });
  write(join(fresh, ".next-portable", "server", "app", "portable", "page.js"), "// fresh portable page");
  write(join(runtime, "RTX SPARK AI.exe"), pe); write(join(runtime, "runtime.dll"), pe);
  const old = join(runtime, "resources", "app");
  object(join(old, "package.json"), manifest); write(join(old, "electron", "main.js"), "// stale app main");
  object(join(old, ".next", "standalone", "package.json"), manifest);
  write(join(old, ".next", "standalone", ".next-release", "old-only.js"), "// never copy stale app code");
  object(join(old, ".next", "standalone", "node_modules", "fixture", "package.json"), { name: "fixture", version: "1.0.0" });
  write(join(old, ".next", "standalone", "node_modules", "fixture", "binding.node"), pe);
  return { source, runtime, output, buildDir: ".next-portable", arch };
}

test("portable packaging copies only fresh application code with the matching ARM64 runtime into a new folder", () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path), result = packagePortableFixer(options), app = join(options.output, "runtime", "resources", "app");
    assert.equal(result.buildId, "fresh-build"); assert.equal(result.architecture, "arm64"); assert.equal(result.reusableDependencies, 1);
    assert.equal(readFileSync(join(app, "electron", "main.js"), "utf8"), "// fresh portable main");
    const sourceIcon = readFileSync(join(options.source, "build", "fixer-icon.ico"));
    assert.deepEqual(readFileSync(join(app, "build", "fixer-icon.ico")), sourceIcon);
    assert.deepEqual(readFileSync(join(app, "build", "fixer-icon.png")), readFileSync(join(options.source, "build", "fixer-icon.png")));
    const packagedExe = NtExecutable.from(readFileSync(join(options.output, "runtime", "Fixer.exe")));
    const resources = NtExecutableResource.from(packagedExe), group = Resource.IconGroupEntry.fromEntries(resources.entries)[0];
    assert.equal(packagedExe.newHeader.fileHeader.machine, 0xaa64);
    assert.ok(!existsSync(join(options.output, "runtime", "RTX SPARK AI.exe")), "Old application executable is not included");
    const originalVersions = Resource.VersionInfo.fromEntries(NtExecutableResource.from(NtExecutable.from(readFileSync(join(options.runtime, "RTX SPARK AI.exe")))).entries);
    const versions = Resource.VersionInfo.fromEntries(resources.entries);
    assert.equal(versions.length, 2, "All original version resource languages remain");
    for (const [index, version] of versions.entries()) {
      const original = originalVersions[index];
      assert.deepEqual(version.fixedInfo, original.fixedInfo, "Fixed version and platform metadata are preserved");
      assert.equal(version.lang, original.lang);
      assert.deepEqual(version.getAvailableLanguages(), original.getAvailableLanguages());
      assert.deepEqual(version.getAllLanguagesForStringValues(), original.getAllLanguagesForStringValues());
      for (const language of version.getAllLanguagesForStringValues()) assert.deepEqual(version.getStringValues(language), {
        ...original.getStringValues(language), ProductName: "Fixer", FileDescription: "Fixer", InternalName: "Fixer", OriginalFilename: "Fixer.exe",
      });
      assert.equal(original.getStringValues({ lang: original.lang, codepage: 1200 }).ProductName, "RTX SPARK AI", "Source branding stays untouched");
    }
    assert.deepEqual(group.getIconItemsFromEntries(resources.entries).map(item => Buffer.from(item.bin)), Data.IconFile.from(sourceIcon).icons.map(item => Buffer.from(item.data.bin)), "Every Explorer icon size contains the exported Fixer portrait");
    assert.equal(Resource.IconGroupEntry.fromEntries(NtExecutableResource.from(NtExecutable.from(readFileSync(join(options.runtime, "RTX SPARK AI.exe")))).entries).length, 0, "Original runtime is unchanged");
    assert.ok(existsSync(join(app, ".next", "standalone", ".next-portable", "server", "app", "portable", "page.js")));
    assert.ok(!existsSync(join(app, ".next", "standalone", ".next-release")));
    assert.ok(!existsSync(join(options.output, "profile")), "Packaging never imports or creates a personal profile");
    assert.deepEqual(JSON.parse(readFileSync(join(app, "portable-mode.json"), "utf8")), { format: "spark-fixer-portable", version: 1 });
    const appManifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
    assert.equal(appManifest.productName, "Fixer");
    assert.equal(appManifest.name, "spark-fixer-portable", "Technical ID remains stable");
    const launcher = readFileSync(join(options.output, "Start Fixer.cmd"), "utf8");
    assert.match(launcher, /SPARK_PORTABLE_ROOT=%~dp0/); assert.match(launcher, /SPARK_PORTABLE_FIXER=1/);
    assert.ok(launcher.includes('start "Fixer" /D "%~dp0" "%~dp0runtime\\Fixer.exe"'));
    assert.ok(!launcher.includes("RTX SPARK AI"));
    assert.ok(!launcher.includes(realpathSync(temp.path)), "Launcher paths move with the USB drive");
    assert.throws(() => packagePortableFixer(options), /already exists/);
  } finally { temp.cleanup(); }
});

test("portable executable branding creates version information when a runtime has none", () => {
  const source = NtExecutable.createEmpty(false, false);
  source.newHeader.fileHeader.machine = 0x8664;
  const branded = NtExecutable.from(portableExecutableIcon(Buffer.from(source.generate()), readFileSync(new URL("../build/fixer-icon.ico", import.meta.url))));
  const versions = Resource.VersionInfo.fromEntries(NtExecutableResource.from(branded).entries);
  assert.equal(branded.newHeader.fileHeader.machine, 0x8664);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].getStringValues({ lang: 1033, codepage: 1200 }).ProductName, "Fixer");
});

test("portable packaging accepts a renamed Relay AI runtime but rejects ambiguous source executables", () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path, "x64"), oldPath = join(options.runtime, "RTX SPARK AI.exe"), newPath = join(options.runtime, "Relay AI.exe");
    const original = readFileSync(oldPath);
    writeFileSync(newPath, original);
    assert.throws(() => packagePortableFixer(options), /exactly one Relay AI.exe or legacy RTX SPARK AI.exe/);
    assert.ok(!existsSync(options.output));
    renameSync(oldPath, join(temp.path, "fixture-original.bin"));
    packagePortableFixer(options);
    assert.ok(existsSync(join(options.output, "runtime", "Fixer.exe")));
    assert.ok(!existsSync(join(options.output, "runtime", "Relay AI.exe")));
    assert.ok(!existsSync(join(options.output, "runtime", "RTX SPARK AI.exe")));
    assert.deepEqual(readFileSync(newPath), original);
    assert.match(readFileSync(join(options.output, "README.txt"), "utf8"), /in Relay AI Settings/);
  } finally { temp.cleanup(); }
});

test("portable packaging refuses stale builds and source configuration before creating an output", () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path);
    writeFileSync(join(options.source, ".next-portable", "BUILD_ID"), "newer-build");
    assert.throws(() => packagePortableFixer(options), /does not match the fresh build/);
    assert.ok(!existsSync(options.output));
    writeFileSync(join(options.source, ".env.local"), "LLM_API_KEY=fixture-only");
    assert.throws(() => packagePortableFixer(options), /without local configuration/);
    assert.ok(!existsSync(options.output));
  } finally { temp.cleanup(); }
});

test("portable packaging rejects incompatible dependencies and native binaries", () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path), modules = join(options.runtime, "resources", "app", ".next", "standalone", "node_modules");
    const manifest = join(modules, "fixture", "package.json");
    writeFileSync(manifest, JSON.stringify({ name: "fixture", version: "9.0.0" }));
    assert.throws(() => packagePortableFixer(options), /does not match the fresh lockfile/);
    assert.ok(!existsSync(options.output));
    writeFileSync(manifest, JSON.stringify({ name: "fixture", version: "1.0.0" }));
    const wrong = readFileSync(join(options.runtime, "runtime.dll")); wrong.writeUInt16LE(0x8664, wrong.readUInt32LE(0x3c) + 4);
    writeFileSync(join(options.runtime, "runtime.dll"), wrong);
    assert.throws(() => packagePortableFixer(options), /another architecture/);
    assert.ok(!existsSync(options.output));
  } finally { temp.cleanup(); }
});

for (const arch of ["arm64", "x64"]) test(`portable packaging supports ${arch} with a tracked .env.example but requires its matching runtime`, () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path, arch);
    writeFileSync(join(options.source, ".env.example"), "# Public configuration reference\nLLM_API_KEY=your-api-key\n");
    assert.throws(() => packagePortableFixer({ ...options, arch: arch === "arm64" ? "x64" : "arm64" }), /Use the native Windows/);
    assert.ok(!existsSync(options.output));
    const result = packagePortableFixer(options);
    assert.equal(result.architecture, arch);
    const packaged = NtExecutable.from(readFileSync(join(options.output, "runtime", "Fixer.exe")));
    assert.equal(packaged.newHeader.fileHeader.machine, arch === "arm64" ? 0xaa64 : 0x8664);
    for (const version of Resource.VersionInfo.fromEntries(NtExecutableResource.from(packaged).entries)) {
      for (const language of version.getAllLanguagesForStringValues()) assert.equal(version.getStringValues(language).FileDescription, "Fixer");
    }
    assert.ok(!existsSync(join(options.output, ".env.example")));
    assert.match(readFileSync(join(options.output, "README.txt"), "utf8"), arch === "arm64" ? /Windows ARM64/ : /Windows x64 \(Intel\/AMD\)/);
  } finally { temp.cleanup(); }
});

for (const arch of ["arm64", "x64"]) test(`portable packaging materializes Next aliases from the ${arch} runtime, never the build-host native package`, () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path, arch), standalone = join(options.source, options.buildDir, "standalone");
    const modules = join(options.runtime, "resources", "app", ".next", "standalone", "node_modules");
    const lockPath = join(options.source, "package-lock.json"), lock = JSON.parse(readFileSync(lockPath, "utf8"));
    const runtimeBinary = readFileSync(join(modules, "fixture", "binding.node"));
    const hostBinary = Buffer.from(runtimeBinary); hostBinary.writeUInt16LE(arch === "arm64" ? 0x8664 : 0xaa64, hostBinary.readUInt32LE(0x3c) + 4);
    for (const [packageName, base] of [["fixture", options.source], ["@test/scoped", standalone]]) {
      const target = join(base, "node_modules", packageName), packaged = join(modules, packageName);
      mkdirSync(target, { recursive: true }); mkdirSync(packaged, { recursive: true });
      const manifest = JSON.stringify({ name: packageName, version: "1.0.0" });
      writeFileSync(join(target, "package.json"), manifest); writeFileSync(join(target, "binding.node"), hostBinary);
      writeFileSync(join(packaged, "package.json"), manifest); writeFileSync(join(packaged, "binding.node"), runtimeBinary);
      lock.packages[`node_modules/${packageName}`] = { version: "1.0.0" };
      const alias = join(standalone, options.buildDir, "node_modules", `${packageName}-0123456789abcdef`);
      mkdirSync(dirname(alias), { recursive: true }); symlinkSync(target, alias, "junction");
    }
    writeFileSync(lockPath, JSON.stringify(lock));
    packagePortableFixer(options);
    for (const packageName of ["fixture", "@test/scoped"]) {
      const alias = join(options.output, "runtime", "resources", "app", ".next", "standalone", options.buildDir, "node_modules", `${packageName}-0123456789abcdef`);
      assert.ok(!lstatSync(alias).isSymbolicLink());
      assert.deepEqual(readFileSync(join(alias, "binding.node")), runtimeBinary);
    }
  } finally { temp.cleanup(); }
});

for (const external of [true, false]) test(`portable packaging refuses ${external ? "external alias targets" : "unrecognized links"} before output creation`, () => {
  const temp = tempWorkspace();
  try {
    const options = fixture(temp.path), standalone = join(options.source, options.buildDir, "standalone");
    const target = external ? join(temp.path, "outside") : join(options.source, "node_modules", "fixture");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
    const alias = join(standalone, options.buildDir, "node_modules", external ? "fixture-0123456789abcdef" : "arbitrary");
    mkdirSync(dirname(alias), { recursive: true }); symlinkSync(target, alias, "junction");
    assert.throws(() => packagePortableFixer(options), external ? /outside the approved dependency folders/ : /unrecognized link/);
    assert.ok(!existsSync(options.output));
  } finally { temp.cleanup(); }
});
