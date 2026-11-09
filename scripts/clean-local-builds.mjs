#!/usr/bin/env node
/**
 * What local builds left on the disk, and how much space it holds. It only lists, unless told to delete.
 *
 *   node scripts/clean-local-builds.mjs              list what would go, and how much it would free
 *   node scripts/clean-local-builds.mjs --delete     delete exactly what the listing shows
 *     --keep-days=N   anything changed in the last N days stays (default 3): another session may be using it
 *     --tmp-days=N    tests/.tmp folders changed in the last N days stay (default 14)
 *     --keep=NAME     keep one more .release folder by name (repeatable)
 *     --root=PATH     another checkout of this repository (default: the one this script is in)
 *
 * Every preview stage copied about 1 GB of node_modules and installers into .release, nothing ever removed one,
 * and by 21 Oct 2026 there were 146 stages, 18 .next-* builds and 31 leaked Chrome profiles on a C: drive that was
 * 89% full and losing gigabytes a day (audit 2026-10-21, item 23). Builds, Defender scans and the app's own SQLite
 * writes are what fail when it fills up.
 *
 * What it considers: .release folders that look like a build stage, the .next-* builds in the root, installers in
 * dist/ older than the newest version there, and tests/.tmp folders - each only once nothing in it has changed for
 * the days above. Never, whatever their age:
 * - .release/chrome-browser-build (the Chrome tab-control build the handoff points at), the newest versioned release
 *   stage (relay-ai-X.Y.Z-build / release-X.Y.Z-build) and .release/builder-cache (electron-builder's downloads)
 * - .next-preview, which Start-Local-Fix.cmd runs (LAUNCHED_BUILDS)
 * - any file directly in .release: the handoff ZIPs and bundles, top-level proofs and the release scripts themselves
 * - any proof JSON (`*proof*.json`, `*result*.json`, `*evidence*.json`, `*audit*.json`) anywhere: a stage is emptied
 *   around its proofs rather than removed with them
 * - any folder holding a .git, which may be a worktree or carry commits that exist nowhere else
 * - a .release folder that does not look like a build stage, the dev server's .next, and dist files with no version
 * Links and junctions are removed as links; what they point to is never entered.
 */
import { lstatSync, readdirSync, readFileSync, rmSync, rmdirSync, statfsSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DAY = 24 * 60 * 60 * 1000;
export const ALWAYS_KEEP = ["chrome-browser-build", "builder-cache", "workspace-final-2026-10-21", "workspace-redesign-verified-2026-10-21", "workspace-ready-2026-10-21", "delete-last-chat-2026-10-21", "chrome-main-2026-10-21", "run-completion-2026-10-21", "stop-cancelled-image-2026-10-21",
  "memory-project-preview-2026-11-02-v2", "relay-evidence-preview-v3", "relay-team-phases-preview-v4", "relay-team-repair-preview-v3",
  "relay-continuation-contract-20261109", "relay-repair-final-20261109",
  "relay-harness-consolidation-preview-v41", "relay-local-budget-preview-v43", "relay-harness-contracts-preview-v44", "relay-acceptance-review-preview-v45", "relay-acceptance-review-preview-v45-final", "relay-acceptance-correction-preview-v46", "relay-acceptance-correction-preview-v47", "relay-acceptance-correction-preview-v48", "relay-acceptance-correction-preview-v49", "relay-acceptance-correction-preview-v50", "relay-acceptance-correction-preview-v51"];
/**
 * Root builds a tracked launcher runs. Running the app writes nothing into its build, so a preview someone opens every
 * day looked unchanged after three, and --delete took it: the next double-click said "Local fix is not built"
 * (review of item 23, 21 Oct 2026).
 */
export const LAUNCHED_BUILDS = { ".next-preview": "Start-Local-Fix.cmd runs it", ".next-check": "Local preview launcher selects it",
  ".next-continuation-contract-20261109": "Continuation repair preview launcher selects it",
  ".next-memory": "Memory preview launcher selects it", ".next-evidence": "Run-evidence preview launcher selects it", ".next-consolidation": "Validated harness preview launcher selects it" };
const RELEASE_STAGE = /^(?:relay-ai|release)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-build$/;
const PROOF = /(?:proof|result|evidence|audit)[^\\/]*\.json$/i;
/** Top-level entries that make a .release folder a build stage rather than something someone put there. */
const STAGE_MARKERS = /^(?:node_modules|dist|out|runtime|resources|win-unpacked|win-arm64-unpacked|mac(?:-arm64)?|\.next(?:-.+)?)$/;
/** `RTX-Spark-AI-1.0.5-windows-x64-setup.exe`, `Relay-AI-1.0.4-rc.1-...`, `2.1.0/`: "-windows" is not a prerelease. */
const VERSION = /(?:^|[-_ ])v?(\d+\.\d+\.\d+(?:-(?:rc|alpha|beta|pre|preview)[0-9A-Za-z.]*?)?)(?=$|[-_ ]|\.(?:exe|zip|dmg|blockmap|7z)$)/i;

/** -1, 0 or 1, by semver precedence; a prerelease sorts before its release. */
export function compareVersions(a, b) {
  const [mainA, preA = ""] = a.split(/-(.*)/s), [mainB, preB = ""] = b.split(/-(.*)/s);
  const partsA = mainA.split(".").map(Number), partsB = mainB.split(".").map(Number);
  for (let index = 0; index < 3; index++) if (partsA[index] !== partsB[index]) return partsA[index] < partsB[index] ? -1 : 1;
  if (preA === preB) return 0;
  if (!preA || !preB) return preA ? -1 : 1;
  return preA < preB ? -1 : 1;
}

/**
 * Size, newest change and proofs of one folder, without following a link. Build output is never a proof: a
 * package's own audit.json inside node_modules or .next is not evidence anyone wrote.
 */
function scan(path) {
  // `careful`: folders holding a proof or a link somewhere inside, which deletion walks entry by entry.
  const result = { bytes: 0, shared: 0, files: 0, newest: 0, proofs: [], careful: new Set(), git: false };
  const mark = current => {
    for (let parent = dirname(current); parent.length >= path.length; parent = dirname(parent)) {
      result.careful.add(parent);
      if (parent === path) break;
    }
  };
  const walk = (current, buildOutput) => {
    const info = lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      // Files only: a folder's own time moves when anything lists into it, a link's when it was made.
      if (info.isFile()) result.newest = Math.max(result.newest, info.mtimeMs);
      result.files++;
      // A hard-linked file frees nothing until its last link goes.
      if (info.nlink > 1) result.shared += info.size; else result.bytes += info.size;
      if (info.isSymbolicLink()) mark(current);
      else if (!buildOutput && PROOF.test(current)) { result.proofs.push(current); mark(current); }
      return;
    }
    for (const entry of readdirSync(current)) {
      if (entry === ".git") result.git = true;
      walk(join(current, entry), buildOutput || entry === "node_modules" || /^\.next(?:-|$)/.test(entry));
    }
  };
  walk(path, false);
  return result;
}

function entries(path) {
  try { return readdirSync(path, { withFileTypes: true }); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
}

/**
 * What would be deleted and what is kept, with reasons. Nothing is changed. `progress` hears each folder as it is
 * measured: a stage with a full node_modules is a few hundred thousand files.
 */
export function planCleanup({ root, now = Date.now(), keepDays = 3, tmpDays = 14, keep = [], progress = () => {} }) {
  root = resolve(root);
  const plan = { root, remove: [], keep: [] };
  const recentFor = days => now - days * DAY;
  const kept = (path, reason) => plan.keep.push({ path, relative: relative(root, path), reason });
  const consider = (path, kind, cutoff, extra = "") => {
    progress(relative(root, path));
    let found;
    // A folder a running preview still holds can refuse a listing; that one stays and the rest are still measured.
    try { found = scan(path); } catch (error) { return kept(path, `could not be measured (${error.code || error.message})`); }
    if (found.git) return kept(path, "contains a .git");
    if (found.newest > cutoff) return kept(path, `changed ${age(now - found.newest)} ago`);
    plan.remove.push({ path, relative: relative(root, path), kind, bytes: found.bytes, shared: found.shared, files: found.files,
      newest: found.newest, proofs: found.proofs, careful: found.careful, note: extra });
  };

  const release = join(root, ".release");
  const stages = entries(release).filter(entry => entry.isDirectory());
  const newestRelease = stages.map(entry => RELEASE_STAGE.exec(entry.name)).filter(Boolean)
    .sort((a, b) => compareVersions(b[1], a[1]))[0]?.[0];
  for (const entry of stages) {
    const path = join(release, entry.name);
    if (ALWAYS_KEEP.includes(entry.name) || keep.includes(entry.name)) { kept(path, "always kept"); continue; }
    if (entry.name === newestRelease) { kept(path, "newest release stage"); continue; }
    const looksBuilt = entry.name.startsWith("nsis-extraction-") || RELEASE_STAGE.test(entry.name)
      || entries(path).some(child => STAGE_MARKERS.test(child.name));
    if (!looksBuilt) { kept(path, "not recognised as a build stage"); continue; }
    consider(path, "release stage", recentFor(keepDays));
  }

  for (const entry of entries(root)) {
    if (!entry.isDirectory() || !/^\.next-./.test(entry.name)) continue;
    if (Object.hasOwn(LAUNCHED_BUILDS, entry.name)) kept(join(root, entry.name), LAUNCHED_BUILDS[entry.name]);
    else consider(join(root, entry.name), "next build", recentFor(keepDays));
  }

  const dist = join(root, "dist");
  const current = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const versioned = entries(dist).map(entry => ({ entry, version: VERSION.exec(entry.name)?.[1] })).filter(item => item.version);
  const newestDist = versioned.map(item => item.version).sort((a, b) => compareVersions(b, a))[0];
  for (const { entry, version } of versioned) {
    const path = join(dist, entry.name);
    if (version === newestDist || version === current) { kept(path, `installers of ${version}`); continue; }
    consider(path, "old installer", recentFor(keepDays), version);
  }

  const temp = join(root, "tests", ".tmp");
  for (const entry of entries(temp)) {
    // Loose files there are logs and proofs that the handoff notes cite; the space is in the folders.
    if (entry.isDirectory()) consider(join(temp, entry.name), "test leftovers", recentFor(tmpDays));
  }
  plan.remove.sort((a, b) => b.bytes - a.bytes);
  return plan;
}

/** Deletes what the plan lists, around its proofs. Failures are collected rather than stopping the rest. */
export function applyCleanup(plan) {
  const failures = [];
  const inside = path => { const rel = relative(plan.root, path); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel); };
  const remove = (path, item) => {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) return;
    // The link itself. A junction is a directory to Windows, so unlink may refuse it; rmdir removes only the link.
    if (info.isSymbolicLink()) { try { return unlinkSync(path); } catch { return rmdirSync(path); } }
    if (!info.isDirectory()) { if (!item.proofs.includes(path)) unlinkSync(path); return; }
    // Folders with no proof and no link inside go in one call. The others are walked: Electron 44's Node (24.21)
    // rmSync({ recursive }) deletes what a junction inside the tree points to, which Node 22 does not
    // (scratch repro, 21 Oct 2026), so a recursive rm never meets a link here.
    if (!item.careful.has(path)) return rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    for (const entry of readdirSync(path)) remove(join(path, entry), item);
    if (!readdirSync(path).length) rmdirSync(path);
  };
  for (const item of plan.remove) {
    if (!inside(item.path)) { failures.push({ item, error: new Error("outside the checkout") }); continue; }
    try { remove(item.path, item); } catch (error) { failures.push({ item, error }); }
  }
  return failures;
}

export function size(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function age(ms) {
  const days = ms / DAY;
  return days >= 1 ? `${Math.floor(days)} d` : `${Math.max(1, Math.round(ms / 3600000))} h`;
}

export function report(plan, now = Date.now()) {
  const total = plan.remove.reduce((sum, item) => sum + item.bytes, 0);
  const lines = [];
  for (const item of plan.remove) {
    const notes = [item.kind, `${age(now - item.newest)} old`, item.note,
      item.proofs.length && `keeps ${item.proofs.length} proof file${item.proofs.length === 1 ? "" : "s"}`,
      item.shared && `${size(item.shared)} hard-linked elsewhere`].filter(Boolean).join(", ");
    lines.push(`  ${size(item.bytes).padStart(9)}  ${item.relative}  (${notes})`);
  }
  lines.push("", `${plan.remove.length} item${plan.remove.length === 1 ? "" : "s"}, ${size(total)}.`, "", "Kept:");
  for (const item of plan.keep) lines.push(`  ${item.relative}  (${item.reason})`);
  return { text: lines.join("\n"), total };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const days = (name, fallback) => {
    const value = option(name) === undefined ? fallback : Number(option(name));
    if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} takes a number of days.`);
    return value;
  };
  const root = resolve(option("root") ?? dirname(dirname(fileURLToPath(import.meta.url))));
  // --root with --delete on the wrong folder would be the one irreversible mistake this script can make.
  if (JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name !== "spark-chat") throw new Error(`${root} is not a spark-chat checkout.`);
  const deleting = process.argv.includes("--delete");
  const plan = planCleanup({ root, keepDays: days("keep-days", 3), tmpDays: days("tmp-days", 14),
    keep: process.argv.filter(value => value.startsWith("--keep=")).map(value => value.slice(7)),
    progress: path => process.stderr.write(`measuring ${path}\n`) });
  const { text, total } = report(plan);
  console.log(`${deleting ? "Deleting" : "Would delete"}:\n${text}`);
  if (!deleting) console.log(`\nNothing was deleted. Run again with --delete to free ${size(total)}.`);
  else {
    const failures = applyCleanup(plan);
    for (const { item, error } of failures) console.error(`Could not delete ${item.relative}: ${error.code || error.message}`);
    console.log(`\nDeleted ${plan.remove.length - failures.length} of ${plan.remove.length}.`);
    if (failures.length) process.exitCode = 1;
  }
  try {
    const disk = statfsSync(root);
    console.log(`Free on this drive: ${size(disk.bavail * disk.bsize)} of ${size(disk.blocks * disk.bsize)}.`);
  } catch { /* statfs is missing on old Node; the listing above is the point */ }
}
