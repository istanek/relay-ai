/**
 * Which source a build came from, written beside the build and into every release manifest.
 *
 * Before this, nothing tied an installer to a commit. `npm run dist -- --skip-build` checked only that a
 * server.js existed, then wrote the current version over whatever .next-release held - on 21 Oct 2026 that was a
 * 1.5.0 build from 8 Oct, which would have shipped as 2.1.0 and passed every audit (audit 2026-10-21, item 27).
 *
 * The identity is the commit plus a digest of the runtime inputs (BUILD_INPUTS) as they are on disk, so a build
 * made with uncommitted edits is still recognisable as that build. A release stage prepared by
 * scripts/prepare-release-stage.mjs is a copy without a .git; its release-source.json says which commit it was
 * copied from, and the digest is recomputed from the copy's own files.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const SOURCE_RECORD = "release-source.json";
export const BUILD_STAMP = "relay-build.json";
/**
 * What the Next build and the installer are made of. Docs and tests change nothing in an installer, and neither do
 * most scripts; the ones that build and package it do. bundle.mjs shapes the build, release.mjs and what it runs decide
 * what is packaged, and the Fixer's two PowerShell scripts are copied into every Windows installer. Without them here,
 * an uncommitted edit to one shipped in a build every manifest called a clean HEAD (review of item 27, 21 Oct 2026).
 * tests/release-stamp.test.mjs fails when release.mjs starts using a script this does not name.
 */
export const BUILD_INPUTS = /^(?:(?:app|lib|electron|extensions|public|build)\/|skills\/relay-(?:blender|unreal|realityscan)\/[^/]+\.(?:md|py|cjs|mjs|json)$|scripts\/(?:bundle|bundle-photo|photo-(?:revisions|proposals|details|report|report-page|model|pipeline|register|runtime|session|vision)|check-built-references|standalone-cleanup|release|release-audit|release-stamp|nsis-extraction|prepare-portable-export|portable-fixer-icon)\.mjs$|scripts\/photo-loader\.cjs$|scripts\/portable-(?:local-launcher|windows-integration)\.ps1$|(?:package\.json|package-lock\.json|next\.config\.ts|tsconfig\.json|proxy\.ts|instrumentation\.ts)$)/;

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const samePath = (a, b) => process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

/** SHA-256 over the sorted runtime inputs among `paths`, by path and content. */
export function sourceDigest(root, paths) {
  const hash = createHash("sha256");
  for (const path of [...new Set(paths)].filter(path => BUILD_INPUTS.test(path)).sort()) {
    const full = join(root, path);
    // Deleted in the working tree but still tracked: absent from the build too.
    if (!existsSync(full)) continue;
    hash.update(`${path}\0${sha256(readFileSync(full))}\n`);
  }
  return hash.digest("hex");
}

/** Paths among the runtime inputs that differ from HEAD, untracked ones included. */
export function changedInputs(root) {
  const tokens = (git(root, "status", "--porcelain", "-z", "--untracked-files=all") ?? "").split("\0");
  const changed = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.length < 4) continue;
    if (/^[RC]/.test(token)) index++; // a rename's original path follows it
    if (BUILD_INPUTS.test(token.slice(3))) changed.push(token.slice(3));
  }
  return changed;
}

/**
 * { commit, dirty, sourceDigest, from }. `commit` is null when `root` is not itself a git checkout (a copied folder
 * inside another repository's tree must not borrow that repository's HEAD) and has no release-source.json.
 */
export function sourceIdentity(root) {
  const record = join(root, SOURCE_RECORD);
  if (existsSync(record)) {
    const recorded = JSON.parse(readFileSync(record, "utf8"));
    const digest = sourceDigest(root, recorded.files.map(file => file.path));
    return { commit: recorded.commit, dirty: Boolean(recorded.dirty) || digest !== recorded.sourceDigest, sourceDigest: digest, from: SOURCE_RECORD };
  }
  const top = git(root, "rev-parse", "--show-toplevel")?.trim();
  if (!top || !samePath(top, root)) return { commit: null, dirty: null, sourceDigest: null, from: null };
  const paths = git(root, "ls-files", "-c", "-o", "--exclude-standard", "-z").split("\0").filter(Boolean);
  return { commit: git(root, "rev-parse", "HEAD").trim(), dirty: changedInputs(root).length > 0, sourceDigest: sourceDigest(root, paths), from: "git" };
}

/** Written once a build finished: which source, which version, which BUILD_ID. */
export function writeBuildStamp(buildDir, identity, version) {
  const stamp = { version, commit: identity.commit, dirty: identity.dirty, sourceDigest: identity.sourceDigest,
    buildId: readFileSync(join(buildDir, "BUILD_ID"), "utf8").trim(), builtAt: new Date().toISOString() };
  writeFileSync(join(buildDir, BUILD_STAMP), JSON.stringify(stamp, null, 2) + "\n");
  return stamp;
}

export function readBuildStamp(buildDir) {
  try { return JSON.parse(readFileSync(join(buildDir, BUILD_STAMP), "utf8")); } catch { return null; }
}

/** Why an existing build may not be packaged as this source and version; empty when it may. */
export function buildStampProblems(buildDir, identity, version) {
  const stamp = readBuildStamp(buildDir);
  if (!stamp) return [`${buildDir} has no ${BUILD_STAMP}: it was built before builds were stamped, or by another script`];
  const problems = [];
  let buildId = null;
  try { buildId = readFileSync(join(buildDir, "BUILD_ID"), "utf8").trim(); } catch { /* reported below */ }
  if (stamp.buildId !== buildId) problems.push(`the stamp is for BUILD_ID ${stamp.buildId}, the folder holds ${buildId ?? "no BUILD_ID"}`);
  if (stamp.version !== version) problems.push(`it was built as ${stamp.version}, this is ${version}`);
  if (!identity.sourceDigest) problems.push("this folder is not a git checkout and has no release-source.json, so its source cannot be compared");
  else if (stamp.sourceDigest !== identity.sourceDigest) {
    problems.push(`the runtime sources changed since it was built (built at ${stamp.commit?.slice(0, 12) ?? "an unknown commit"}${stamp.dirty ? " with uncommitted changes" : ""}, now ${identity.commit?.slice(0, 12) ?? "unknown"}${identity.dirty ? " with uncommitted changes" : ""})`);
  }
  return problems;
}

/** The one commit every manifest of a release records; throws when they disagree. Null when none records one. */
export function releaseCommit(manifests) {
  const commits = new Set(manifests.map(manifest => manifest.commit ?? null));
  if (commits.size > 1) throw new Error(`The release manifests record different commits: ${[...commits].join(", ")}`);
  return [...commits][0] ?? null;
}
