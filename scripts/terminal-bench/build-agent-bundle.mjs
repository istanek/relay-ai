// Builds what relay_terminal_bench.py uploads into a Terminal-Bench container:
//   .release/terminal-bench/relay-agent.tar.gz       Relay's runtime (lib/, the electron modules lib imports, the TS loader,
//                                                    relay-agent.mjs) with its dependencies installed for Linux x64
//   .release/terminal-bench/node-linux-<arch>.tar.gz the official Node build of the same version as this Node, SHA-256 checked
//   .release/terminal-bench/bundle.json              what the bundle was built from
// Usage: node scripts/terminal-bench/build-agent-bundle.mjs [--arch x64|arm64] [--ref <tag or commit>] [--out <folder>]
// No window, no Next.js and no React: the agent loop needs only lib/. The working tree is copied as it is, dirty or not;
// bundle.json says which. With --ref, Relay's runtime comes from that commit instead, to measure one version against
// another; relay-agent.mjs is always the working tree's, so both versions are run the same way.
import { cpSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const option = (name, fallback) => { const index = process.argv.indexOf(name); return index > 0 ? process.argv[index + 1] : fallback; };
const arch = option("--arch", "x64"), ref = option("--ref", "");
if (!["x64", "arm64"].includes(arch)) throw new Error("--arch takes x64 or arm64.");
const home = join(root, ".release", "terminal-bench"), cache = join(home, "cache");
const out = resolve(option("--out", home)), stage = join(out, "relay-agent");
// The packages lib/ and electron/ import (react and the markdown packages are imported only by lib/client, which the
// agent loop does not load). The versions are the ones installed here, so the container runs what the tests ran.
const PACKAGES = ["@modelcontextprotocol/sdk", "@napi-rs/canvas", "cron-parser", "cross-spawn", "mammoth", "pdfjs-dist", "sharp", "yaml", "zod"];

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
mkdirSync(cache, { recursive: true });
const source = ref ? sourceOf(ref) : root;
cpSync(join(source, "lib"), join(stage, "lib"), { recursive: true });
mkdirSync(join(stage, "electron"));
for (const name of readdirSync(join(source, "electron")).filter(name => name.endsWith(".js"))) {
  cpSync(join(source, "electron", name), join(stage, "electron", name));
}
mkdirSync(join(stage, "tests"));
for (const name of ["register.mjs", "resolve.mjs"]) cpSync(join(source, "tests", name), join(stage, "tests", name));
mkdirSync(join(stage, "scripts", "terminal-bench"), { recursive: true });
cpSync(join(root, "scripts", "terminal-bench", "relay-agent.mjs"), join(stage, "scripts", "terminal-bench", "relay-agent.mjs"));

const installed = name => JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version;
const dependencies = Object.fromEntries(PACKAGES.map(name => [name, installed(name)]));
writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "relay-terminal-bench-agent", private: true, type: "module", dependencies }, null, 2));
run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts", "--os=linux", `--cpu=${arch}`, "--libc=glibc"], stage);
for (const native of ["@img/sharp-linux-" + arch, "@napi-rs/canvas-linux-" + arch + "-gnu"]) {
  if (!existsSync(join(stage, "node_modules", native))) throw new Error(`npm did not install ${native}; the bundle would not load in Linux.`);
}

const nodeArchive = await linuxNode(process.version, arch);
const tarball = join(out, "relay-agent.tar.gz");
run(tarProgram(), ["-czf", tarball, "-C", stage, "."], root);
const revision = git(["rev-parse", `${ref || "HEAD"}^{commit}`]), dirty = !ref && Boolean(git(["status", "--porcelain"]));
writeFileSync(join(out, "bundle.json"), JSON.stringify({ revision, ...(ref ? { ref } : {}), dirty, node: process.version, arch, dependencies,
  relayAgent: { file: "relay-agent.tar.gz", sha256: sha256(tarball) }, node_runtime: { file: basename(nodeArchive), sha256: sha256(nodeArchive) },
  built: new Date().toISOString() }, null, 2));
console.log(`Bundle of ${revision.slice(0, 7)}${dirty ? " (with uncommitted changes)" : ""} in ${out}`);

/** Relay's runtime as it is in a commit, unpacked beside the bundle. */
function sourceOf(commit) {
  const folder = join(out, "source"), archive = join(out, "source.tar");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  run("git", ["archive", "--format=tar", "-o", archive, commit, "lib", "electron", "tests/register.mjs", "tests/resolve.mjs"], root);
  run(tarProgram(), ["-xf", archive, "-C", folder], root);
  return folder;
}

/** The official Linux build of this Node version, checked against nodejs.org's SHASUMS256.txt; kept in the cache. */
async function linuxNode(version, cpu) {
  const name = `node-${version}-linux-${cpu}.tar.gz`, cached = join(cache, name), target = join(out, `node-linux-${cpu}.tar.gz`);
  const sums = await (await fetchOk(`https://nodejs.org/dist/${version}/SHASUMS256.txt`)).text();
  const expected = sums.split("\n").find(line => line.endsWith(`  ${name}`))?.split(" ")[0];
  if (!expected) throw new Error(`nodejs.org lists no ${name}.`);
  if (!existsSync(cached) || sha256(cached) !== expected) {
    await pipeline(Readable.fromWeb((await fetchOk(`https://nodejs.org/dist/${version}/${name}`)).body), createWriteStream(cached));
    if (sha256(cached) !== expected) throw new Error(`${name} does not match its SHA-256 on nodejs.org.`);
  }
  cpSync(cached, target);
  return target;
}

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32" && command === "npm" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed with ${result.status ?? result.error}`);
}

/** Windows' own bsdtar: Git's GNU tar reads "C:" in a path as a remote host. */
function tarProgram() {
  return process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
}

function git(args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout?.trim() ?? "";
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
