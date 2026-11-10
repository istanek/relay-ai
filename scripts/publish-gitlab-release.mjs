#!/usr/bin/env node
/**
 * Publish a built release to GitLab the way 1.0.0 to 1.0.4 were published:
 * upload the installers, checksums and manifests to the project's generic
 * package registry (package "sparkai", version = app version) and create the
 * release for the tag with one asset link per file.
 *
 *   node scripts/publish-gitlab-release.mjs [--dry] [--notes docs/releases/RELEASE-<version>.md]
 *   node scripts/publish-gitlab-release.mjs --replace    rebuild of an already published version
 *
 * The files come from dist/<version>, as scripts/deliver-release.mjs left it and its delivery proof lists them;
 * SPARK_RELEASE_OUT=<folder> publishes another folder instead, without that check.
 *
 * `--replace` is for the case where a published build has to be corrected and the owner decides
 * against a new version number: it overwrites the stored files and updates the release description
 * instead of refusing. The asset links keep their URLs, so they serve the new bytes. Whoever
 * downloaded the old build keeps a different binary under the same version - that is the cost, and
 * it is why this is a flag someone has to type rather than the default.
 *
 * The token is the credential Git already stores for the GitLab host
 * (`git credential fill`); it is used in request headers only and never printed
 * or written. The tag must exist on the remote before the release is created.
 * Uploads are verified by downloading each file again and comparing SHA-256.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { request } from "node:https";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deliveredRelease } from "./deliver-release.mjs";
import { releaseCommit } from "./release-stamp.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2), dry = args.includes("--dry"), replace = args.includes("--replace");
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = manifest.version, tag = `v${version}`;
const notesPath = option("--notes", join(root, "docs", "releases", `RELEASE-${version}.md`));
const remote = spawnSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" }).stdout.trim();
const url = new URL(remote), host = url.host, projectPath = url.pathname.replace(/^\//, "").replace(/\.git$/, "");
const api = `https://${host}/api/v4/projects/${encodeURIComponent(projectPath)}`;

const names = [
  `Relay-AI-${version}-windows-x64-setup.exe`, `Relay-AI-${version}-windows-arm64-setup.exe`,
  "SHA256SUMS.txt", "manifest-win32-x64.json", "manifest-win32-arm64.json",
];
// What scripts/deliver-release.mjs put in dist/<version> and proved, not whatever dist/ holds. SPARK_RELEASE_OUT names
// another folder, which nothing proves.
let distDir;
if (process.env.SPARK_RELEASE_OUT) {
  distDir = resolve(process.env.SPARK_RELEASE_OUT);
  console.warn(`Publishing ${distDir} (SPARK_RELEASE_OUT), which no delivery proof covers.`);
} else {
  try { distDir = deliveredRelease({ root, version, names }); }
  catch (error) { console.error(error.message); process.exit(2); }
}
const files = names.map(name => join(distDir, name));
for (const file of files) if (!existsSync(file)) { console.error(`Missing release file: ${file}`); process.exit(2); }
if (!existsSync(notesPath)) { console.error(`Missing release notes: ${notesPath}`); process.exit(2); }
const sha256 = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const sums = readFileSync(join(distDir, "SHA256SUMS.txt"), "utf8");
for (const file of files.filter(f => f.endsWith(".exe"))) if (!sums.includes(`${sha256(file)}  ${file.split(/[\\/]/).pop()}`)) { console.error(`SHA256SUMS.txt does not list the current ${file}`); process.exit(2); }

const fill = spawnSync("git", ["credential", "fill"], { cwd: root, input: `protocol=https\nhost=${host}\n\n`, encoding: "utf8" });
const credential = Object.fromEntries(fill.stdout.split(/\r?\n/).filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2)));
const token = credential.password;
if (!token) { console.error(`No stored Git credential for ${host}.`); process.exit(2); }
// Git credential helpers may store a PAT, an OAuth token or a username/password
// accepted by the enterprise gateway. Resolve the scheme with a read-only request
// before any upload; never print credentials or forward them through redirects.
let headers, project;
const candidates = [{ "PRIVATE-TOKEN": token }, { Authorization: `Bearer ${token}` },
  ...(credential.username ? [{ Authorization: `Basic ${Buffer.from(`${credential.username}:${token}`).toString("base64")}` }] : [])];
for (const candidate of candidates) {
  const response = await fetch(api, { headers: candidate, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (response.status === 401) continue;
  if (!response.ok) throw new Error(`GitLab project access failed (${response.status}).`);
  project = await response.json();
  if (project.path_with_namespace !== projectPath || !Number.isInteger(project.id)) throw new Error("GitLab returned an unexpected project.");
  headers = candidate; break;
}
if (!headers) throw new Error(`Stored Git credentials could not authenticate the GitLab API at ${host}.`);
const call = async (path, init = {}) => {
  const response = await fetch(`${api}${path}`, { ...init, redirect: "error", headers: { ...headers, ...(init.headers ?? {}) } });
  const text = await response.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!response.ok) throw Object.assign(new Error(`${init.method ?? "GET"} ${path} -> ${response.status}: ${typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`), { status: response.status });
  return body;
};
const missingOnly = error => { if (error.status === 404) return null; throw error; };

/**
 * Large files go through node:https, streamed and without the 300-second
 * header timeout of fetch: GitLab answers a 175 MiB PUT only after it has stored
 * the file, which took longer than that for 1.0.6 on this connection.
 */
const stream = (method, path, file) => new Promise((accept, reject) => {
  const target = new URL(`${api}${path}`);
  const req = request(target, { method, headers: { ...headers, ...(file ? { "content-type": "application/octet-stream", "content-length": statSync(file).size } : {}) } }, response => {
    if (method === "GET") {
      if (response.statusCode !== 200) { response.resume(); return reject(new Error(`GET ${path} -> ${response.statusCode}`)); }
      const hash = createHash("sha256"); response.on("data", chunk => hash.update(chunk)); response.on("end", () => accept(hash.digest("hex"))); response.on("error", reject); return;
    }
    let text = ""; response.setEncoding("utf8"); response.on("data", chunk => { text += chunk; });
    response.on("end", () => response.statusCode >= 200 && response.statusCode < 300 ? accept(text) : reject(new Error(`${method} ${path} -> ${response.statusCode}: ${text.slice(0, 300)}`)));
  });
  req.on("error", reject);
  if (file) createReadStream(file).pipe(req); else req.end();
});

console.log(`Project ${project.path_with_namespace} (id ${project.id}), tag ${tag}, ${files.length} files, notes ${notesPath}${dry ? " [dry run]" : ""}`);
const tags = await call(`/repository/tags/${encodeURIComponent(tag)}`).catch(missingOnly);
if (!tags) { console.error(`Tag ${tag} is not on the remote yet. Push it first.`); process.exit(2); }
// The installers name the commit they were built from (scripts/release-stamp.mjs); it has to be the tag's. Builds
// from before the stamp name none, and only a warning can be given for those.
const payloads = files.filter(file => /manifest-[^\\/]+\.json$/.test(file)).map(file => JSON.parse(readFileSync(file, "utf8")));
const built = releaseCommit(payloads);
if (built && built !== tags.commit?.id) { console.error(`These installers were built from ${built}, but ${tag} is ${tags.commit?.id}. Publish the build of the tagged commit.`); process.exit(2); }
if (payloads.some(payload => payload.dirty)) { console.error(`These installers were built with uncommitted changes; a release is a commit.`); process.exit(2); }
if (!built) console.warn(`The manifests do not say which commit they were built from; nothing ties these installers to ${tag}.`);
const existing = await call(`/releases/${encodeURIComponent(tag)}`).catch(missingOnly);
if (existing && !replace) { console.error(`Release ${tag} already exists (${existing.assets?.links?.length ?? 0} links). Releases are immutable here; bump the version instead, or pass --replace to overwrite this one deliberately.`); process.exit(2); }
if (existing) console.log(`Replacing the published ${tag} (${existing.assets?.links?.length ?? 0} links): stored files are overwritten and whoever downloaded the old build has different bytes under the same version.`);
if (!existing && replace) { console.error(`Release ${tag} does not exist, so there is nothing to replace. Publish it without --replace.`); process.exit(2); }

// A file already stored under this version with the same content is not uploaded again (a retried publish resumes).
const stored = new Map();
for (const item of await call(`/packages?package_name=sparkai&package_version=${encodeURIComponent(version)}`)) {
  for (const entry of await call(`/packages/${item.id}/package_files`)) stored.set(entry.file_name, entry);
}
const links = [];
for (const file of files) {
  const name = file.split(/[\\/]/).pop(), bytes = statSync(file).size, digest = sha256(file);
  const packagePath = `/packages/generic/sparkai/${version}/${encodeURIComponent(name)}`;
  console.log(`${dry ? "would upload" : "uploading"} ${name} (${(bytes / 1024 / 1024).toFixed(1)} MiB, sha256 ${digest.slice(0, 12)}…)`);
  if (!dry) {
    const previous = stored.get(name);
    const present = previous && previous.size === bytes && (!previous.file_sha256 || previous.file_sha256 === digest);
    if (previous && !present && !replace) throw new Error(`Stored ${name} differs from this build. Refusing to overwrite an existing version.`);
    // GitLab computes file_sha256 from the bytes it stored; a match is the same proof as downloading the file again, without the second transfer.
    if (present && previous.file_sha256 === digest) { console.log(`  verified ${name} (already stored; GitLab SHA-256 matches)`); links.push({ name, url: `https://${host}/api/v4/projects/${project.id}${packagePath}`, link_type: name.endsWith(".exe") ? "package" : "other" }); continue; }
    if (!present) await stream("PUT", packagePath, file);
    const verify = await stream("GET", packagePath);
    if (verify !== digest) throw new Error(`Stored ${name} does not match its local checksum.`);
    console.log(`  verified ${name}`);
  }
  links.push({ name, url: `https://${host}/api/v4/projects/${project.id}${packagePath}`, link_type: name.endsWith(".exe") ? "package" : "other" });
}
// Keep the install/setup README accessible from the release's assets, pinned
// to the same immutable tag as the installers instead of a moving branch.
links.push({ name: "README.md", url: `https://${host}/${project.path_with_namespace}/-/raw/${encodeURIComponent(tag)}/README.md`, link_type: "other" });
const description = readFileSync(notesPath, "utf8");
if (dry) { console.log(`would ${existing ? "update" : "create"} release ${tag} "Relay AI ${version}" with ${links.length} links`); process.exit(0); }
// A replaced release keeps its links: their URLs are the package paths just overwritten, so they
// already serve the new files. Only the description is rewritten, with whatever the notes now say.
const release = existing
  ? await call(`/releases/${encodeURIComponent(tag)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `Relay AI ${version}`, description }) })
  : await call("/releases", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tag_name: tag, name: `Relay AI ${version}`, description, assets: { links } }) });
console.log(`Release ${existing ? "updated" : "created"}: https://${host}/${project.path_with_namespace}/-/releases/${encodeURIComponent(tag)} (${release.assets?.links?.length ?? 0} links)`);
