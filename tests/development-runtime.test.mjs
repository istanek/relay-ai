import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync, readdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, delimiter } from "node:path";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { developmentEnvironment, findNpmCli } from "../lib/tools/runtimePaths.ts";
import { developmentRelease, developmentHome, ensureDevelopmentRuntime, noRuntime } from "../lib/tools/developmentRuntime.ts";
import { tempWorkspace } from "./helpers.mjs";
import { skillInstallPlan, downloadSkillSource } from "../lib/tools/skillInstall.ts";
const initial = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(async () => { await globalThis.__sparkChatStopDevelopment?.(); closeDb(); globalThis.fetch = originalFetch; for (const fn of cleanups.splice(0).reverse()) fn(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
function setup() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_AGENT_HOME: join(temp.path, "agent") }); return temp.path; }
test("Skill installer accepts only a concrete public repository and one exact skill, never shell input", () => {
  setup(); const plan = skillInstallPlan("https://github.com/mattpocock/skills", "grill-me");
  assert.equal(plan.source, "mattpocock/skills");
  assert.equal(skillInstallPlan("mattpocock/skills.git", "grill-me").repository, plan.repository);
  for (const repo of ["https://evil.example/skills", "https://github.com/a/b?token=secret", "https://user:pass@github.com/a/b", "a/b;whoami", "a/../b"]) assert.throws(() => skillInstallPlan(repo, "grill-me"), /repository/);
  for (const skill of ["*", "../outside", "--global", "grill-me;whoami"]) assert.throws(() => skillInstallPlan("a/b", skill), /exact skill/);
});
test("Official development releases select native architecture with a pinned integrity hash", () => {
  for (const runtime of ["python", "node"]) for (const arch of ["arm64", "x64"]) {
    const release = developmentRelease(runtime, arch); assert.match(release.digest, /^sha256:[a-f0-9]{64}$/);
    assert.equal(new URL(release.url).hostname, runtime === "python" ? "www.python.org" : "nodejs.org");
    assert.equal(release.arch, arch); assert.ok(release.filename.includes(arch === "x64" && runtime === "python" ? "amd64" : arch));
  }
  assert.throws(() => developmentRelease("node", "ia32"), /ARM64/);
});
test("Skill download pins a commit, preserves resources, checks hashes and rejects selected symlinks", async () => {
  const root = setup(), bytes = Buffer.from("---\nname: grill-me\ndescription: Test\n---\nInstructions"), commit = "a".repeat(40);
  const file = { path: "skills/grill-me/SKILL.md", type: "blob", mode: "100644", size: bytes.length, sha: createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") };
  let corrupt = false, link = false;
  globalThis.fetch = async url => {
    if (String(url).endsWith("/commits/HEAD")) return Response.json({ sha: commit });
    if (String(url).includes("/git/trees/")) { assert.ok(String(url).includes(commit)); return Response.json({ sha: "b".repeat(40), tree: [{ ...file, mode: link ? "120000" : file.mode }, { path: "unrelated/link", type: "blob", mode: "120000" }] }); }
    assert.equal(String(url), `https://raw.githubusercontent.com/owner/repo/${commit}/skills/grill-me/SKILL.md`); return new Response(corrupt ? "bad" : bytes);
  };
  const result = await downloadSkillSource("owner/repo", "grill-me", join(root, "good"), new AbortController().signal);
  assert.equal(result.revision, commit); assert.equal(readFileSync(join(result.folder, "SKILL.md"), "utf8"), bytes.toString());
  corrupt = true; await assert.rejects(downloadSkillSource("owner/repo", "grill-me", join(root, "bad"), new AbortController().signal), /integrity/);
  link = true; await assert.rejects(downloadSkillSource("owner/repo", "grill-me", join(root, "link"), new AbortController().signal), /links/);
});
function skillZip(entries) {
  const local = [], central = []; let offset = 0;
  for (const { name, body = "text", attributes = 0 } of entries) {
    const n = Buffer.from(name), b = Buffer.from(body), h = Buffer.alloc(30), c = Buffer.alloc(46); let crc = 0xffffffff;
    for (const value of b) { crc ^= value; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } crc = (crc ^ 0xffffffff) >>> 0;
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(b.length, 18); h.writeUInt32LE(b.length, 22); h.writeUInt16LE(n.length, 26); local.push(h, n, b);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(0x314, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(b.length, 20); c.writeUInt32LE(b.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(attributes >>> 0, 38); c.writeUInt32LE(offset, 42); central.push(c, n); offset += h.length + n.length + b.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), comment = Buffer.from("a".repeat(40));
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...local, directory, end, comment]);
}
test("Rate-limited GitHub falls back to the selected ZIP folder without extracting unrelated links or unsafe resources", { skip: process.platform !== "win32" }, async () => {
  const root = setup(); let entries = [{ name: "repo/skills/grill-me/SKILL.md", body: "Instructions" }, { name: "repo/unrelated/link", attributes: 0xa1ff0000 }];
  globalThis.fetch = async url => String(url).startsWith("https://api.github.com/") ? new Response("limited", { status: 403 }) : new Response(skillZip(entries));
  const result = await downloadSkillSource("owner/repo", "grill-me", join(root, "good"), new AbortController().signal);
  assert.equal(result.revision, "a".repeat(40)); assert.equal(readFileSync(join(result.folder, "SKILL.md"), "utf8"), "Instructions");
  assert.deepEqual(readdirSync(result.folder), ["SKILL.md"]);
  entries = [entries[0], { name: "repo/skills/grill-me/../../escaped.txt" }];
  await assert.rejects(downloadSkillSource("owner/repo", "grill-me", join(root, "unsafe"), new AbortController().signal), /Unsafe/);
  entries = [entries[0], { name: "repo/skills/grill-me/link", attributes: 0xa1ff0000 }];
  await assert.rejects(downloadSkillSource("owner/repo", "grill-me", join(root, "link"), new AbortController().signal), /links/);
});
test("npm is found beside node on Windows and in the Unix prefix, through a linked bin folder", () => {
  // On the Mac every coding project check reported npm missing: only node's own folder was tried, and Homebrew/nvm
  // keep npm in <prefix>/lib/node_modules with bin/node a link into the Cellar (macOS preview, 18 Oct 2026).
  const root = setup(), cli = (...parts) => join(root, ...parts, "node_modules", "npm", "bin", "npm-cli.js");
  const touch = path => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, ""); return path; };
  touch(join(root, "win", "node.exe")); const windowsCli = touch(cli("win"));
  assert.equal(findNpmCli(join(root, "win", "node.exe")), windowsCli);
  touch(join(root, "usr", "bin", "node")); const prefixCli = touch(cli("usr", "lib"));
  assert.equal(findNpmCli(join(root, "usr", "bin", "node")), join(root, "usr", "bin", "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  assert.ok(existsSync(prefixCli));
  // brew/bin -> Cellar/node/24/bin; npm is only in the Cellar's own lib. A junction needs no privilege on Windows.
  touch(join(root, "Cellar", "node", "24", "bin", "node")); touch(cli("Cellar", "node", "24", "lib"));
  mkdirSync(join(root, "brew")); symlinkSync(join(root, "Cellar", "node", "24", "bin"), join(root, "brew", "bin"), "junction");
  assert.equal(realpathSync(findNpmCli(join(root, "brew", "bin", "node"))), realpathSync(cli("Cellar", "node", "24", "lib")));
  assert.equal(findNpmCli(join(root, "nowhere", "node")), null);
});
test("Command environments prepend managed runtimes and only this project's venv without changing global PATH", () => {
  const root = setup(), node = join(root, "managed", "node.exe"), venv = join(root, ".venv"), bin = join(venv, process.platform === "win32" ? "Scripts" : "bin");
  mkdirSync(join(root, "managed")); writeFileSync(node, "placeholder"); setSetting("development.node", node);
  mkdirSync(bin, { recursive: true }); writeFileSync(join(venv, "pyvenv.cfg"), "home=example"); writeFileSync(join(bin, process.platform === "win32" ? "python.exe" : "python"), "placeholder");
  const before = process.env.PATH, env = developmentEnvironment(root);
  assert.equal(env.PATH.split(delimiter)[0], bin); assert.equal(env.VIRTUAL_ENV, venv); assert.equal(process.env.PATH, before);
  assert.equal(developmentEnvironment(join(root, "other")).VIRTUAL_ENV, initial.VIRTUAL_ENV);
});
// Terminal-Bench, 2026-12-20 (bn-fit-modify, both trials, a Linux container with python3): the step "Preparing the
// development environment" ended with "Automatic runtime download currently supports Windows only. Configure a working
// Python/Node installation." The Python that was there had been found and had failed the check, and the reason was
// dropped, so the message said the same as where there is no Python at all.
test("where no runtime can be downloaded, a failed check names the runtime it found and what the check said", async () => {
  // External commands do not keep Electron's Node-mode flag.
  const root = setup(), python = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
  assert.ok(python, "The native test runner must supply SPARK_TEST_NODE");
  // A stand-in for a Python without what the check asks for: this Node, set as the app's Python, refuses the check's "-I".
  setSetting("development.python", python);
  const actual = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...actual, value: "linux" }); cleanups.push(() => Object.defineProperty(process, "platform", actual));
  process.env.PATH = join(root, "empty");
  await assert.rejects(ensureDevelopmentRuntime("python", root), error => {
    assert.ok(error.message.includes(`Python was found at ${python} but did not pass the check`), "the Python that was found is named");
    assert.match(error.message, /The check said: [^\n]*bad option: -I\. Automatic/, "with what the check said, in its last line");
    assert.doesNotMatch(error.message, /Runtime check failed/, "without the helper's own words before it");
    assert.match(error.message, /Python 3\.10 or newer with the venv and ensurepip modules/, "and what the check asks for");
    assert.match(error.message, /download supports Windows only/);
    assert.ok(error.message.length < 900 && !error.message.includes("\n"), "one line, not the whole output");
    return true;
  });
  assert.equal(existsSync(join(root, ".venv")), false, "no environment is made with a runtime that failed");
  // With none set and none on PATH the message says that, and what it said before.
  setSetting("development.python", "");
  await assert.rejects(ensureDevelopmentRuntime("python", root), /^Error: No Python was found on PATH\. Automatic runtime download currently supports Windows only\. Configure a working Python\/Node installation\.$/);
  await assert.rejects(ensureDevelopmentRuntime("node", root), /^Error: No Node\.js was found on PATH\. Automatic runtime download currently supports Windows only\./);
});

// Terminal-Bench, 2026-12-23 (finding 5): Debian's python3 has no ensurepip, so the check refused it in all five runs that
// asked, and nothing said that it runs scripts.
test("a Python that only lacks what an environment needs is still named as one that runs scripts", async () => {
  const said = noRuntime("python", "/usr/bin/python3", "ModuleNotFoundError: No module named 'ensurepip'", "3.11.2");
  assert.match(said, /did not pass the check.*No module named 'ensurepip'\./);
  assert.match(said, /no environment was prepared\. This Python itself works \(3\.11\.2\): run scripts with python3\. Only a \.venv with pip could not be made\.$/);
  assert.doesNotMatch(noRuntime("python", "/usr/bin/python3", "it crashed"), /itself works/, "one that does not run at all is not recommended");
});
test("the interpreter is asked whether it runs after it failed the check", { skip: process.platform === "win32" && "a script cannot stand in for python.exe" }, async () => {
  const root = setup(), python = join(root, "python3");
  const stand = body => { writeFileSync(python, `#!/bin/sh\ncase "$*" in *ensurepip*) echo "ModuleNotFoundError: No module named 'ensurepip'" >&2; exit 1;; esac\n${body}\n`, { mode: 0o755 }); chmodSync(python, 0o755); };
  const actual = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...actual, value: "linux" }); cleanups.push(() => Object.defineProperty(process, "platform", actual));
  setSetting("development.python", python);
  stand("echo 3.11.2");
  await assert.rejects(ensureDevelopmentRuntime("python", root), /No module named 'ensurepip'\..*This Python itself works \(3\.11\.2\): run scripts with python3\./);
  stand("exit 1");
  await assert.rejects(ensureDevelopmentRuntime("python", root), error => !/itself works/.test(error.message));
});

test("Corrupt runtime download never executes or activates, and its staging folder is cleaned", { skip: process.platform !== "win32" }, async () => {
  setup(); process.env.PATH = ""; let calls = 0;
  globalThis.fetch = async (url, options) => { calls++; assert.match(String(url), /^https:\/\/www\.python\.org\//); assert.equal(options.redirect, "error"); return new Response("corrupt", { headers: { "content-length": "7" } }); };
  await assert.rejects(ensureDevelopmentRuntime("python", process.env.SPARK_AGENT_HOME), /integrity/);
  assert.equal(calls, 1); assert.deepEqual(readdirSync(developmentHome()), []);
  assert.equal(existsSync(join(process.env.SPARK_AGENT_HOME, ".venv")), false);
  const aborted = new AbortController(); aborted.abort(); await assert.rejects(ensureDevelopmentRuntime("node", process.env.SPARK_AGENT_HOME, aborted.signal), /abort/i); assert.equal(calls, 1);
});
