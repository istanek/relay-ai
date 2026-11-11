#!/usr/bin/env node
/**
 * Copy this checkout into a fresh, isolated build stage under .release, recording which commit it is.
 *
 *   node scripts/prepare-release-stage.mjs                              .release/relay-ai-<version>-build, clean tree only
 *   node scripts/prepare-release-stage.mjs --name=chrome-tab-build --allow-dirty    a preview of uncommitted work
 *
 * then, in the stage: `npm run dist` (scripts/release.mjs stamps the build and every manifest with the commit and
 * BUILD_ID), and from the checkout: `node scripts/deliver-release.mjs --stage=<name>`.
 *
 * Releases 1.6.0 to 2.1.0 and every preview were prepared by scripts kept in .release, which is gitignored: 138 of
 * them, 14 per-version copies, 48 with C:/Code/spark-chat written in. No one else could reproduce a release, and no
 * installer named its commit (audit 2026-10-21, item 27). This is the procedure of prepare-release-2.1.0.mjs with
 * the version from package.json, the commit from HEAD and the root from the script's own location:
 * - only tracked files, plus untracked ones with --allow-dirty; a release refuses uncommitted runtime changes
 * - private paths are refused and known secret values are searched for, as the release audit does
 * - node_modules is hard-linked, not copied: a copy was about 1 GB per stage and the disk filled up (item 23).
 *   Turbopack refuses a symlinked node_modules and accepts hard links, as the Chrome preview stages already used.
 *   A build only adds files; nothing may patch node_modules in place in a stage, since a hard-linked file written
 *   in place changes in the checkout too
 * - next.config.ts gets the stage as its tracing root, so the build cannot reach back into the checkout
 * - release-source.json in the stage, and a proof beside it in .release, list every file with its SHA-256
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { secretNeedles } from "./release-audit.mjs";
import { changedInputs, SOURCE_RECORD, sourceDigest, sourceIdentity } from "./release-stamp.mjs";

/**
 * What a stage needs to build, test and package; the tested local launcher is included, other root shortcuts stay behind. Every tsconfig*.json:
 * eslint reads tsconfig.desktop.json and `npm run typecheck` tsconfig.checkjs.json, and without them lint, typecheck
 * and tests/desktop-lint.test.mjs failed inside a stage (review of item 40, 21 Oct 2026).
 */
const STAGE_FILES = /^(?:(?:app|lib|electron|extensions|public|build|docs|scripts|tests|skills)\/|(?:package(?:-lock)?\.json|next\.config\.ts|tsconfig(?:\.[\w-]+)?\.json|proxy\.ts|instrumentation\.ts|eslint\.config\.mjs|README\.md|Start-Local-Fix\.cmd|\.gitattributes)$)/;
const PRIVATE = /(?:^|\/)(?:\.env[^/]*|config\.env|config\.secrets[^/]*|credentials[^/]*|data|node_modules|\.git|\.tmp)(?:\/|$)|\.(?:db(?:-wal|-shm)?|sqlite3?|pfx|p12|pem|key)$/i;
const TRACING_ANCHOR = "const nextConfig: NextConfig = {";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
function git(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** Hard links where the volume allows them, copies where it does not; links inside node_modules are resolved. */
function linkTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name), target = join(to, entry.name);
    if (entry.isSymbolicLink()) cpSync(source, target, { recursive: true, dereference: true });
    else if (entry.isDirectory()) linkTree(source, target);
    else {
      try { linkSync(source, target); }
      catch (error) { if (!["EXDEV", "EPERM", "EMLINK"].includes(error.code)) throw error; copyFileSync(source, target); }
    }
  }
}

export function prepareStage({ root, name, allowDirty = false, log = console.log }) {
  root = resolve(root);
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  name ??= `relay-ai-${version}-build`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`Invalid stage name: ${name}`);
  const dest = join(root, ".release", name);
  if (existsSync(dest)) throw new Error(`${dest} already exists. A stage is prepared once; choose another --name.`);
  const identity = sourceIdentity(root);
  if (identity.from !== "git") throw new Error(`${root} is not a git checkout of its own; the stage could not name its commit.`);
  const changed = changedInputs(root);
  if (changed.length && !allowDirty) {
    throw new Error(`Uncommitted runtime changes; commit them, or pass --allow-dirty for a preview:\n  ${changed.slice(0, 20).join("\n  ")}`);
  }
  const listing = allowDirty ? ["ls-files", "-c", "-o", "--exclude-standard", "-z"] : ["ls-files", "-c", "-z"];
  const paths = [...new Set(git(root, ...listing).split("\0").filter(Boolean))].filter(path => STAGE_FILES.test(path)).sort();
  const secrets = secretNeedles(root).map(value => Buffer.from(value));
  const files = [];
  for (const path of paths) {
    if (path !== "lib/security/credentials.ts" && PRIVATE.test(path)) throw new Error(`Private source path refused: ${path}`);
    const source = join(root, path), target = resolve(dest, path);
    if (!target.startsWith(dest + sep)) throw new Error(`Source path escaped the stage: ${path}`);
    if (!existsSync(source)) continue; // deleted, not yet committed
    const info = lstatSync(source);
    if (!info.isFile()) throw new Error(`Unexpected source file type: ${path}`);
    const bytes = readFileSync(source);
    if (secrets.some(secret => bytes.includes(secret))) throw new Error(`Known secret value found in ${path} (value suppressed)`);
    mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes);
    files.push({ path, sha256: sha256(bytes) });
  }
  const config = join(dest, "next.config.ts"), text = readFileSync(config, "utf8");
  if (!text.includes(TRACING_ANCHOR)) throw new Error(`next.config.ts no longer contains "${TRACING_ANCHOR}"; isolate the stage's tracing root by hand.`);
  // Current source already scopes both roots to cwd. Older checkouts need the
  // fields added, but adding them twice makes Next's TypeScript build fail.
  const missing = [];
  for (const [key, value] of [["turbopack", "{ root: process.cwd() }"], ["outputFileTracingRoot", "process.cwd()"]]) {
    if (new RegExp(`\\b${key}\\s*:`).test(text)) {
      if (!text.replace(/\s/g, "").includes(`${key}:${value}`.replace(/\s/g, ""))) {
        throw new Error(`next.config.ts must scope ${key} to process.cwd() before preparing a release.`);
      }
    } else missing.push(`  ${key}: ${value},`);
  }
  if (missing.length) writeFileSync(config, text.replace(TRACING_ANCHOR, `${TRACING_ANCHOR}\n${missing.join("\n")}`));

  linkTree(realpathSync(join(root, "node_modules")), join(dest, "node_modules"));
  // The locked native packages release.mjs would otherwise download, when this checkout already verified them.
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  mkdirSync(join(dest, ".release"), { recursive: true });
  for (const [key, info] of Object.entries(lock.packages)) {
    if (!/^node_modules\/@(?:napi-rs\/canvas|img\/sharp(?:-libvips)?)-(?:win32|darwin|linux)-/.test(key) || !info.integrity) continue;
    const name = key.slice("node_modules/".length);
    const file = `${name.replaceAll("/", "-").replaceAll("@", "")}-${info.version}.tgz`, cached = join(root, ".release", file);
    if (!existsSync(cached)) continue;
    if (`sha512-${createHash("sha512").update(readFileSync(cached)).digest("base64")}` !== info.integrity) throw new Error(`Cached ${file} does not match package-lock.json`);
    copyFileSync(cached, join(dest, ".release", file));
  }

  const record = { format: "relay-release-source", version, commit: identity.commit, dirty: changed.length > 0,
    sourceDigest: sourceDigest(dest, files.map(file => file.path)), preparedAt: new Date().toISOString(), stage: name, files };
  writeFileSync(join(dest, SOURCE_RECORD), JSON.stringify(record, null, 2) + "\n");
  writeFileSync(join(root, ".release", `${name}-source-proof.json`), JSON.stringify(record, null, 2) + "\n");
  log(`Prepared ${files.length} files of ${version} at ${identity.commit.slice(0, 12)}${record.dirty ? " with uncommitted changes" : ""} in ${dest}`);
  return { dest, record };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const name = process.argv.find(value => value.startsWith("--name="))?.slice("--name=".length);
  const { dest } = prepareStage({ root: dirname(dirname(fileURLToPath(import.meta.url))), name, allowDirty: process.argv.includes("--allow-dirty") });
  console.log(`Next: cd "${dest}" && npm run dist, then node scripts/deliver-release.mjs --stage=${dest.split(/[\\/]/).pop()}`);
}
