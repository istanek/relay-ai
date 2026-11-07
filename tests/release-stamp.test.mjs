import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUILD_INPUTS, buildStampProblems, releaseCommit, sourceIdentity, writeBuildStamp } from "../scripts/release-stamp.mjs";
import { prepareStage } from "../scripts/prepare-release-stage.mjs";
import { deliveredRelease, deliverRelease } from "../scripts/deliver-release.mjs";
import { tempWorkspace } from "./helpers.mjs";

const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

/** A one-commit checkout with the files a stage needs. */
function checkout(t) {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const root = join(temp.path, "repo");
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
      { cwd: root, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  write(join(root, "package.json"), JSON.stringify({ name: "spark-chat", version: "9.9.9" }));
  write(join(root, "package-lock.json"), JSON.stringify({ packages: { "": {} } }));
  write(join(root, "next.config.ts"), "const nextConfig: NextConfig = {\n  output: \"standalone\",\n};\n");
  write(join(root, "lib", "a.ts"), "export const a = 1;\n");
  write(join(root, "docs", "guide.md"), "# Guide\n");
  write(join(root, "Start-Local-Fix.cmd"), "@echo off\r\n");
  write(join(root, "skills", "agent-browser", "SKILL.md"), "# Browser guidance fixture\n");
  write(join(root, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
  write(join(root, ".gitignore"), "node_modules/\n.release/\n.next-release/\n");
  git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "fixture");
  return { root, temp, git, head: git("rev-parse", "HEAD") };
}

test("a build is stamped with its commit, and --skip-build is refused once the runtime sources change", t => {
  const { root, git, head } = checkout(t);
  const buildDir = join(root, ".next-release");
  write(join(buildDir, "BUILD_ID"), "build-one");
  const identity = sourceIdentity(root);
  assert.equal(identity.commit, head); assert.equal(identity.dirty, false); assert.match(identity.sourceDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(buildStampProblems(buildDir, identity, "9.9.9"), [`${buildDir} has no relay-build.json: it was built before builds were stamped, or by another script`]);
  const stamp = writeBuildStamp(buildDir, identity, "9.9.9");
  assert.equal(stamp.commit, head); assert.equal(stamp.buildId, "build-one");
  assert.deepEqual(buildStampProblems(buildDir, sourceIdentity(root), "9.9.9"), []);

  // Docs are not in the installer: editing and committing them leaves the build valid.
  write(join(root, "docs", "guide.md"), "# Guide\n\nFinal checks: all passed.\n");
  assert.equal(sourceIdentity(root).dirty, false);
  git("commit", "-q", "-am", "notes");
  assert.deepEqual(buildStampProblems(buildDir, sourceIdentity(root), "9.9.9"), []);

  write(join(root, "lib", "a.ts"), "export const a = 2;\n");
  const changed = sourceIdentity(root);
  assert.equal(changed.dirty, true);
  assert.match(buildStampProblems(buildDir, changed, "9.9.9").join(), /runtime sources changed since it was built \(built at [a-f0-9]{12}, now [a-f0-9]{12} with uncommitted changes\)/);
  write(join(root, "lib", "a.ts"), "export const a = 1;\n");
  // The case that would have shipped 1.5.0 code as 2.1.0.
  assert.match(buildStampProblems(buildDir, sourceIdentity(root), "9.9.10").join(), /it was built as 9\.9\.9, this is 9\.9\.10/);
  write(join(buildDir, "BUILD_ID"), "build-two");
  assert.match(buildStampProblems(buildDir, sourceIdentity(root), "9.9.9").join(), /stamp is for BUILD_ID build-one, the folder holds build-two/);
});

test("a folder inside another checkout does not borrow that checkout's commit", t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  write(join(temp.path, "lib", "a.ts"), "export const a = 1;\n");
  assert.deepEqual(sourceIdentity(temp.path), { commit: null, dirty: null, sourceDigest: null, from: null });
  write(join(temp.path, ".next-release", "BUILD_ID"), "x");
  writeBuildStamp(join(temp.path, ".next-release"), sourceIdentity(temp.path), "9.9.9");
  assert.match(buildStampProblems(join(temp.path, ".next-release"), sourceIdentity(temp.path), "9.9.9").join(), /source cannot be compared/);
});

test("the release script stamps every build, checks the stamp before --skip-build and puts it in each manifest", () => {
  const source = readFileSync(new URL("../scripts/release.mjs", import.meta.url), "utf8");
  assert.match(source, /"build"\], \{ env \}\);\n.*\n\s+writeBuildStamp\(buildDir, identity, manifest\.version\);/);
  assert.match(source, /buildStampProblems\(buildDir, identity, manifest\.version\);\n\s+if \(problems\.length\) throw new Error\(`--skip-build refused/);
  assert.equal(source.match(/platform, arch, \.\.\.origin, files/g).length, 2, "both manifest writes carry commit and BUILD_ID");
});

test("a prepared stage names its commit, hard-links node_modules and refuses uncommitted runtime changes", t => {
  const { root, head } = checkout(t);
  write(join(root, "lib", "a.ts"), "export const a = 2;\n");
  assert.throws(() => prepareStage({ root, name: "stage", log: () => {} }), /Uncommitted runtime changes[\s\S]*lib\/a\.ts/);
  assert.equal(existsSync(join(root, ".release", "stage")), false);
  write(join(root, "lib", "a.ts"), "export const a = 1;\n");

  const { dest, record } = prepareStage({ root, name: "stage", log: () => {} });
  assert.equal(record.commit, head); assert.equal(record.dirty, false); assert.equal(record.version, "9.9.9");
  assert.deepEqual(record.files.map(file => file.path), ["Start-Local-Fix.cmd", "docs/guide.md", "lib/a.ts", "next.config.ts", "package-lock.json", "package.json", "skills/agent-browser/SKILL.md"]);
  assert.equal(existsSync(join(dest, "Start-Local-Fix.cmd")), true, "the tested local launcher travels with the isolated build");
  assert.equal(existsSync(join(dest, "skills", "agent-browser", "SKILL.md")), true, "UI checks can install the same repository skill in an isolated profile");
  assert.match(readFileSync(join(dest, "next.config.ts"), "utf8"), /turbopack: \{ root: process\.cwd\(\) \},\n {2}outputFileTracingRoot: process\.cwd\(\),/);
  assert.equal(statSync(join(dest, "node_modules", "pkg", "index.js")).ino, statSync(join(root, "node_modules", "pkg", "index.js")).ino, "hard-linked, not copied");
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".release", "stage-source-proof.json"), "utf8")), record);

  const identity = sourceIdentity(dest);
  assert.deepEqual(identity, { commit: head, dirty: false, sourceDigest: record.sourceDigest, from: "release-source.json" });
  write(join(dest, "lib", "a.ts"), "export const a = 3;\n");
  assert.equal(sourceIdentity(dest).dirty, true, "a stage edited after preparation is not its commit any more");
  assert.throws(() => prepareStage({ root, name: "stage", log: () => {} }), /already exists/);

  write(join(root, "lib", "new.ts"), "export const b = 1;\n");
  const preview = prepareStage({ root, name: "preview", allowDirty: true, log: () => {} });
  assert.equal(preview.record.dirty, true);
  assert.ok(existsSync(join(preview.dest, "lib", "new.ts")), "a preview carries the uncommitted work");
});

test("staging preserves the already isolated production Next config without duplicate properties", t => {
  const { root, git } = checkout(t);
  const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  write(join(root, "next.config.ts"), config);
  git("commit", "-q", "-am", "production Next config");
  const { dest } = prepareStage({ root, name: "isolated", log: () => {} });
  assert.equal(readFileSync(join(dest, "next.config.ts"), "utf8"), config);
  assert.equal(sourceIdentity(dest).dirty, false);
});

test("the scripts that package the installer are its source too: an uncommitted edit to one is a dirty build", t => {
  // prepare-portable-export.mjs copies the Fixer's PowerShell into every Windows installer, and an edited copy shipped
  // in a stage every manifest called a clean HEAD (review of item 27, 21 Oct 2026).
  const { root, git } = checkout(t);
  const fixer = join(root, "scripts", "portable-windows-integration.ps1");
  write(fixer, "Write-Output 'registered'\r\n"); write(join(root, "scripts", "ui-smoke.mjs"), "console.log('a UI check');\n");
  git("add", "-A"); git("commit", "-q", "-m", "scripts");
  write(join(root, "scripts", "ui-smoke.mjs"), "console.log('edited');\n");
  assert.equal(sourceIdentity(root).dirty, false, "a UI check is not in the installer");
  write(fixer, "Write-Output 'edited'\r\n");
  assert.equal(sourceIdentity(root).dirty, true);
  assert.throws(() => prepareStage({ root, name: "stage", log: () => {} }), /Uncommitted runtime changes[\s\S]*scripts\/portable-windows-integration\.ps1/);

  write(fixer, "Write-Output 'registered'\r\n");
  const { dest } = prepareStage({ root, name: "stage", log: () => {} });
  assert.equal(sourceIdentity(dest).dirty, false);
  write(join(dest, "scripts", "portable-windows-integration.ps1"), "Write-Output 'edited in the stage'\r\n");
  assert.equal(sourceIdentity(dest).dirty, true, "a stage whose packaging script was edited is not its commit any more");
});

test("a stage carries every tsconfig, so lint, typecheck and npm test run inside it", t => {
  // eslint.config.mjs reads tsconfig.desktop.json and `npm run typecheck` runs tsconfig.checkjs.json.
  const { root, git } = checkout(t);
  const configs = ["tsconfig.json", "tsconfig.desktop.json", "tsconfig.checkjs.json"];
  for (const name of configs) write(join(root, name), "{}\n");
  git("add", "-A"); git("commit", "-q", "-m", "tsconfigs");
  const { dest, record } = prepareStage({ root, name: "stage", log: () => {} });
  for (const name of configs) assert.ok(existsSync(join(dest, name)) && record.files.some(file => file.path === name), name);
});

test("every script release.mjs runs, imports or copies into the installer counts as a build input", () => {
  const scripts = new URL("../scripts/", import.meta.url), seen = new Set(), queue = ["release.mjs"];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    if (!name.endsWith(".mjs")) continue;
    const source = readFileSync(new URL(name, scripts), "utf8");
    for (const match of source.matchAll(/(?:from |import\(|new URL\()\s*["']\.\/([^"']+)["']|join\(root, ["']scripts\/([^"']+)["']\)/g)) queue.push(match[1] ?? match[2]);
  }
  assert.ok(seen.has("portable-windows-integration.ps1") && seen.has("bundle.mjs"), [...seen].join());
  for (const name of seen) assert.match(`scripts/${name}`, BUILD_INPUTS, `scripts/${name} is packaged or shapes the package; add it to BUILD_INPUTS`);
  assert.doesNotMatch("scripts/ui-smoke.mjs", BUILD_INPUTS); assert.doesNotMatch("tests/release-stamp.test.mjs", BUILD_INPUTS);
});

test("delivery copies only the installers of the stage's commit and BUILD_ID, and never over a delivered release", t => {
  const { root, head } = checkout(t);
  const stage = join(root, ".release", "relay-ai-9.9.9-build"), dist = join(stage, "dist"), digest = "d".repeat(64);
  write(join(stage, "release-source.json"), JSON.stringify({ version: "9.9.9", commit: head, dirty: false, sourceDigest: digest, files: [] }));
  write(join(stage, ".next-release", "BUILD_ID"), "build-one\n");
  write(join(stage, "tests", ".tmp", "release-arch-proof.json"), JSON.stringify({ passed: true, architectures: [{ arch: "arm64", passed: true }, { arch: "x64", passed: true }] }));
  const sums = [];
  for (const arch of ["arm64", "x64"]) {
    const name = `Relay-AI-9.9.9-windows-${arch}-setup.exe`, bytes = Buffer.from(`installer ${arch}`);
    write(join(dist, name), bytes); write(join(dist, `${name}.blockmap`), "map"); sums.push(`${sha256(bytes)}  ${name}`);
    write(join(dist, `manifest-win32-${arch}.json`), JSON.stringify({ version: "9.9.9", platform: "win32", arch, commit: head, dirty: false, sourceDigest: digest, buildId: "build-one", files: [] }));
  }
  write(join(dist, "SHA256SUMS.txt"), sums.join("\n") + "\n");
  write(join(dist, "builder-debug.yml"), "not delivered");
  const manifest = arch => join(dist, `manifest-win32-${arch}.json`), original = readFileSync(manifest("x64"));
  const refused = (pattern, edit) => {
    edit(); assert.throws(() => deliverRelease({ root }), pattern);
    assert.equal(existsSync(join(root, "dist", "9.9.9")), false, "nothing is delivered before every check passed");
    writeFileSync(manifest("x64"), original);
  };
  refused(/record different commits/, () => writeFileSync(manifest("x64"), JSON.stringify({ ...JSON.parse(original), commit: "0".repeat(40) })));
  refused(/manifest-win32-x64\.json is BUILD_ID build-zero, the stage is build-one/, () => writeFileSync(manifest("x64"), JSON.stringify({ ...JSON.parse(original), buildId: "build-zero" })));
  // The stage was edited between preparation and `npm run dist`: same commit and BUILD_ID, a dirty build.
  refused(/manifest-win32-x64\.json was built with uncommitted changes/, () => writeFileSync(manifest("x64"), JSON.stringify({ ...JSON.parse(original), dirty: true, sourceDigest: "e".repeat(64) })));
  refused(/manifest-win32-x64\.json was built with uncommitted changes/, () => writeFileSync(manifest("x64"), JSON.stringify({ ...JSON.parse(original), dirty: undefined })));
  refused(/manifest-win32-x64\.json was built from sources other than the ones the stage recorded/, () => writeFileSync(manifest("x64"), JSON.stringify({ ...JSON.parse(original), sourceDigest: "e".repeat(64) })));
  refused(/Relay-AI-9\.9\.9-windows-x64-setup\.exe does not match SHA256SUMS\.txt/, () => write(join(dist, "Relay-AI-9.9.9-windows-x64-setup.exe"), "swapped"));
  write(join(dist, "Relay-AI-9.9.9-windows-x64-setup.exe"), "installer x64");

  const proof = deliverRelease({ root });
  assert.equal(proof.commit, head); assert.equal(proof.buildId, "build-one");
  assert.deepEqual(proof.files.map(file => file.file).sort(), ["Relay-AI-9.9.9-windows-arm64-setup.exe", "Relay-AI-9.9.9-windows-arm64-setup.exe.blockmap",
    "Relay-AI-9.9.9-windows-x64-setup.exe", "Relay-AI-9.9.9-windows-x64-setup.exe.blockmap", "SHA256SUMS.txt", "manifest-win32-arm64.json", "manifest-win32-x64.json"]);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".release", "release-9.9.9-delivery-proof.json"), "utf8")), proof);
  assert.throws(() => deliverRelease({ root }), /already exists; a delivered release is not overwritten/);

  rmSync(join(root, "dist", "9.9.9"), { recursive: true });
  write(join(stage, "release-source.json"), JSON.stringify({ version: "9.9.9", commit: head, dirty: true, files: [] }));
  assert.throws(() => deliverRelease({ root }), /prepared with uncommitted changes/);
  writeFileSync(manifest("x64"), JSON.stringify({ ...JSON.parse(original), dirty: true, sourceDigest: "e".repeat(64) }));
  assert.equal(deliverRelease({ root, allowDirty: true }).passed, true, "a preview says so on both commands, and is delivered");
});

test("publishing takes dist/<version> as delivery left it, not whatever dist/ holds", t => {
  // Step 3 wrote dist/<version>, step 4 read dist/: the documented flow stopped at "Missing release file", or published
  // a checkout's own `npm run dist` of the same version (review of item 27, 21 Oct 2026).
  const { root, git } = checkout(t);
  git("remote", "add", "origin", "https://gitlab.invalid/team/relay.git");
  for (const name of ["publish-gitlab-release.mjs", "deliver-release.mjs", "release-stamp.mjs"]) {
    write(join(root, "scripts", name), readFileSync(new URL(`../scripts/${name}`, import.meta.url)));
  }
  const names = ["Relay-AI-9.9.9-windows-x64-setup.exe", "Relay-AI-9.9.9-windows-arm64-setup.exe", "SHA256SUMS.txt", "manifest-win32-x64.json", "manifest-win32-arm64.json"];
  for (const name of names) write(join(root, "dist", name), `checkout build ${name}`);
  const env = { ...process.env }; delete env.SPARK_RELEASE_OUT;
  // It stops before the notes, the stored credential and the network.
  const publish = spawnSync(process.execPath, [join(root, "scripts", "publish-gitlab-release.mjs"), "--dry"], { cwd: root, encoding: "utf8", windowsHide: true, env, timeout: 60_000 });
  assert.equal(publish.status, 2, publish.stdout + publish.stderr);
  assert.match(publish.stderr, /9\.9\.9 has not been delivered \(.*release-9\.9\.9-delivery-proof\.json is missing\)/);

  const target = join(root, "dist", "9.9.9");
  const files = names.slice(0, 3).map(name => {
    const bytes = Buffer.from(`delivered ${name}`); write(join(target, name), bytes);
    return { file: name, bytes: bytes.length, sha256: sha256(bytes) };
  });
  write(join(root, ".release", "release-9.9.9-delivery-proof.json"), JSON.stringify({ version: "9.9.9", passed: true, target, files }));
  assert.equal(deliveredRelease({ root, version: "9.9.9", names: names.slice(0, 3) }), target);
  assert.throws(() => deliveredRelease({ root, version: "9.9.9", names }), /manifest-win32-x64\.json was not delivered/);
  write(join(target, names[0]), "swapped after delivery");
  assert.throws(() => deliveredRelease({ root, version: "9.9.9", names: names.slice(0, 3) }), /Relay-AI-9\.9\.9-windows-x64-setup\.exe is not the file that was delivered/);
});

test("all manifests of a release must name one commit", () => {
  assert.equal(releaseCommit([{ commit: "a".repeat(40) }, { commit: "a".repeat(40) }]), "a".repeat(40));
  assert.equal(releaseCommit([{}, {}]), null, "builds from before the stamp name none");
  assert.throws(() => releaseCommit([{ commit: "a".repeat(40) }, { commit: "b".repeat(40) }]), /record different commits/);
});
