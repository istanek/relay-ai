#!/usr/bin/env node
/**
 * Copy a built stage's Windows installers to dist/<version>, after checking they are the build of one commit.
 *
 *   node scripts/deliver-release.mjs [--stage=relay-ai-<version>-build] [--arch=arm64,x64] [--allow-dirty]
 *
 * The versioned form of .release/deliver-release-<version>.mjs (audit 2026-10-21, item 27), with what those copies
 * did not check: every manifest must name the stage's commit, BUILD_ID and source digest and say it was not dirty, so
 * dist/<version> can only receive installers of the source scripts/prepare-release-stage.mjs recorded. A stage
 * prepared with --allow-dirty is refused unless --allow-dirty is given here too: a release is a commit, not a working
 * tree.
 *
 * It never overwrites dist/<version>, requires the architecture audit (scripts/audit-release-architecture.mjs) to
 * have passed in the stage, compares every copied byte, and writes .release/release-<version>-delivery-proof.json.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseCommit, SOURCE_RECORD } from "./release-stamp.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const readJson = path => JSON.parse(readFileSync(path, "utf8"));

export function deliverRelease({ root, stage, arches = ["arm64", "x64"], allowDirty = false }) {
  root = resolve(root);
  const version = readJson(join(root, "package.json")).version;
  const stageDir = resolve(root, ".release", stage ?? `relay-ai-${version}-build`);
  const source = join(stageDir, "dist"), target = join(root, "dist", version);
  if (existsSync(target)) throw new Error(`${target} already exists; a delivered release is not overwritten.`);
  const recorded = readJson(join(stageDir, SOURCE_RECORD));
  if (recorded.version !== version) throw new Error(`The stage holds ${recorded.version}, this checkout is ${version}.`);
  if (recorded.dirty && !allowDirty) throw new Error("The stage was prepared with uncommitted changes (--allow-dirty); it is a preview, not a release.");
  const audit = readJson(join(stageDir, "tests", ".tmp", "release-arch-proof.json"));
  for (const arch of arches) {
    if (!audit.passed || !audit.architectures?.some(item => item.arch === arch && item.passed)) throw new Error(`The ${arch} architecture audit has not passed in the stage.`);
  }
  const buildId = readFileSync(join(stageDir, ".next-release", "BUILD_ID"), "utf8").trim();
  const manifests = arches.map(arch => readJson(join(source, `manifest-win32-${arch}.json`)));
  manifests.forEach((manifest, index) => {
    if (manifest.version !== version || manifest.platform !== "win32" || manifest.arch !== arches[index]) throw new Error(`Unexpected manifest-win32-${arches[index]}.json`);
    if (manifest.buildId !== buildId) throw new Error(`manifest-win32-${arches[index]}.json is BUILD_ID ${manifest.buildId}, the stage is ${buildId}.`);
    // A stage prepared clean and then edited before `npm run dist` builds installers that name its commit and say
    // dirty:true, while release-source.json still says clean; only the manifests know (review of item 27, 21 Oct 2026).
    if (allowDirty) return;
    if (manifest.dirty !== false) throw new Error(`manifest-win32-${arches[index]}.json was built with uncommitted changes: the stage was edited after it was prepared. Prepare a new stage.`);
    if (manifest.sourceDigest !== recorded.sourceDigest) throw new Error(`manifest-win32-${arches[index]}.json was built from sources other than the ones the stage recorded.`);
  });
  const commit = releaseCommit(manifests);
  if (!commit || commit !== recorded.commit) throw new Error(`The installers record commit ${commit ?? "none"}, the stage was prepared from ${recorded.commit}.`);
  const sums = new Map(readFileSync(join(source, "SHA256SUMS.txt"), "utf8").trim().split(/\r?\n/).map(line => {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (!match) throw new Error("SHA256SUMS.txt has a line that is not a checksum.");
    return [match[2], match[1]];
  }));
  for (const arch of arches) {
    const name = `Relay-AI-${version}-windows-${arch}-setup.exe`;
    if (sha256(readFileSync(join(source, name))) !== sums.get(name)) throw new Error(`${name} does not match SHA256SUMS.txt`);
  }
  const names = readdirSync(source).filter(name => name === "SHA256SUMS.txt"
    || arches.some(arch => name === `Relay-AI-${version}-windows-${arch}-setup.exe` || name === `Relay-AI-${version}-windows-${arch}-setup.exe.blockmap` || name === `manifest-win32-${arch}.json`));
  mkdirSync(target, { recursive: true });
  const files = names.map(name => {
    copyFileSync(join(source, name), join(target, name));
    const original = readFileSync(join(source, name)), copy = readFileSync(join(target, name));
    if (!original.equals(copy)) throw new Error(`${name} changed while it was copied.`);
    return { file: name, bytes: copy.length, sha256: sha256(copy) };
  });
  const proof = { version, commit, buildId, stage: stageDir, target, passed: true, files };
  writeFileSync(join(root, ".release", `release-${version}-delivery-proof.json`), JSON.stringify(proof, null, 2) + "\n");
  return proof;
}

/**
 * dist/<version>, once it is checked to still hold `names` exactly as deliverRelease copied them. Publishing reads
 * this: it read dist/ itself, which this script never writes and a checkout's own `npm run dist` does, so the documented
 * prepare/deliver/publish flow stopped at "Missing release file", or published whatever installers dist/ held
 * (review of item 27, 21 Oct 2026). The 2.1.0 scripts this replaced published from dist/2.1.0 only.
 */
export function deliveredRelease({ root, version, names }) {
  root = resolve(root);
  const target = join(root, "dist", version), proofPath = join(root, ".release", `release-${version}-delivery-proof.json`);
  if (!existsSync(proofPath)) throw new Error(`${version} has not been delivered (${proofPath} is missing). Run node scripts/deliver-release.mjs first.`);
  const proof = readJson(proofPath);
  if (!proof.passed || proof.version !== version) throw new Error(`${proofPath} is not a passed delivery of ${version}.`);
  const delivered = new Map(proof.files.map(file => [file.file, file.sha256]));
  for (const name of names) {
    if (!delivered.has(name)) throw new Error(`${name} was not delivered to ${target}.`);
    const path = join(target, name);
    if (!existsSync(path) || sha256(readFileSync(path)) !== delivered.get(name)) throw new Error(`${path} is not the file that was delivered.`);
  }
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const proof = deliverRelease({ root: dirname(dirname(fileURLToPath(import.meta.url))), stage: option("stage"),
    arches: option("arch")?.split(","), allowDirty: process.argv.includes("--allow-dirty") });
  console.log(JSON.stringify({ passed: true, version: proof.version, commit: proof.commit, buildId: proof.buildId, target: proof.target, files: proof.files.length }));
}
