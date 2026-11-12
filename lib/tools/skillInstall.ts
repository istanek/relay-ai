import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { addSkill, listSkills, skillsHome } from "./skills";
import { commandEnvironment } from "../security/commandEnvironment";
import { ensureDevelopmentRuntime, runDevelopmentHelper } from "./developmentRuntime";
import { removeTreeSync } from "../platform/removeTree";
import { assertOperationMayCommit, operationEffects, settledOperationFailure } from "./operationEffects";

export const SKILLS_CLI_VERSION = "1.7.0";
export function skillInstallPlan(repository: string, skill: string) {
  const match = repository.trim().match(/^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*?)(?:\.git)?\/?$/);
  if (!match || match[1] === ".." || match[2] === "..") throw new Error("Use a public GitHub repository URL or owner/repository.");
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(skill)) throw new Error("Use one exact skill name, for example grill-me.");
  const source = `${match[1]}/${match[2]}`;
  return { repository: `https://github.com/${source}`, skill, source, cli: `skills@${SKILLS_CLI_VERSION}`,
    destination: skillsHome(), prepareNodeIfMissing: true, command: `Download ${source}/${skill} at a fixed Git commit, then npx --yes skills@${SKILLS_CLI_VERSION} add <downloaded-folder> --skill ${skill} --agent codex --copy --yes`,
    activation: "Import after compatibility inspection. Scripted or conditional skills stay disabled for review. No skill scripts or project dependencies are executed." };
}
async function publicBytes(url: string, max: number, signal: AbortSignal) {
  const response = await fetch(url, { redirect: "error", signal, headers: { "user-agent": "RTX-Spark-skills" } });
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`Public GitHub download returned HTTP ${response.status}. Check the repository or retry after rate limits reset.`); }
  const reader = response.body.getReader(), chunks: Buffer[] = []; let length = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > max) throw new Error("Skill download exceeds its size limit."); chunks.push(Buffer.from(value)); } }
  finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}
const selectedArchiveScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($env:SPARK_SKILL_ARCHIVE)
try {
  if ($archive.Entries.Count -gt 20000) { throw 'Repository archive has too many entries' }
  $matches = @($archive.Entries | Where-Object { $_.FullName.Replace('\','/').EndsWith('/' + $env:SPARK_SKILL_NAME + '/SKILL.md', [StringComparison]::Ordinal) })
  if ($matches.Count -ne 1) { throw 'Choose one exact skill folder name in this repository' }
  $prefix = $matches[0].FullName.Replace('\','/').Substring(0, $matches[0].FullName.Length - 8)
  $root = [IO.Path]::GetFullPath($env:SPARK_SKILL_TARGET).TrimEnd('\') + '\'
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $selected = @(); $total = [long]0
  foreach ($entry in $archive.Entries) {
    $name = $entry.FullName.Replace('\','/')
    if (!$name.StartsWith($prefix, [StringComparison]::Ordinal)) { continue }
    $name = $name.Substring($prefix.Length)
    if (!$name) { continue }
    if ($name.StartsWith('/') -or $name.Contains(':') -or $name.Contains([char]0)) { throw 'Unsafe skill path' }
    foreach ($part in $name.TrimEnd('/').Split('/')) { if (!$part -or $part -match '^\.{1,2}$|[. ]$|^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)' -or $part.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) { throw 'Unsafe skill path' } }
    if ((($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000 -or ($entry.ExternalAttributes -band 0x400) -ne 0) { throw 'Selected skill contains links' }
    $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $name))
    if (!$target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or !$seen.Add($target) -or [IO.File]::Exists($target)) { throw 'Unsafe or duplicate skill path' }
    $total += $entry.Length
    if ($seen.Count -gt 1000 -or $total -gt 25MB) { throw 'Skill resources exceed supported size' }
    $selected += @{ Entry = $entry; Target = $target }
  }
  foreach ($item in $selected) {
    $target = if ($item.Target.StartsWith('\\')) { '\\?\UNC\' + $item.Target.Substring(2) } else { '\\?\' + $item.Target }
    if ($item.Entry.FullName.EndsWith('/')) { [IO.Directory]::CreateDirectory($target) | Out-Null; continue }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
    [IO.Compression.ZipFileExtensions]::ExtractToFile($item.Entry, $target, $false)
  }
} finally { $archive.Dispose() }
`;
export async function downloadSkillArchive(source: string, skill: string, stage: string, signal: AbortSignal) {
  if (process.platform !== "win32") throw new Error("GitHub API rate limit reached. Retry later; the archive fallback currently supports Windows only.");
  const bytes = await publicBytes(`https://codeload.github.com/${source}/legacy.zip/HEAD`, 25 * 1024 ** 2, signal);
  // GitHub's ZIP comment contains the full commit ID for this exact snapshot.
  let revision = "";
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50 && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) { revision = bytes.subarray(offset + 22).toString("utf8"); break; }
  }
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Repository archive does not identify its source commit.");
  assertOperationMayCommit(signal);
  const archive = join(stage, "repository.zip"), folder = join(stage, "source", skill); mkdirSync(stage, { recursive: true }); writeFileSync(archive, bytes, { flag: "wx" });
  await runDevelopmentHelper(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(selectedArchiveScript, "utf16le").toString("base64")], signal, undefined, 120000,
    { ...commandEnvironment(), SPARK_SKILL_ARCHIVE: archive, SPARK_SKILL_TARGET: folder, SPARK_SKILL_NAME: skill });
  return { folder, revision };
}
export async function downloadSkillSource(source: string, skill: string, stage: string, signal: AbortSignal) {
  // Resolve once, then fetch every file by immutable commit. No Git executable,
  // credentials, clone hooks, unrelated repository symlinks or global installs.
  let commit: { sha: string };
  try { commit = JSON.parse((await publicBytes(`https://api.github.com/repos/${source}/commits/HEAD`, 2 * 1024 ** 2, signal)).toString("utf8")); }
  catch (error) { signal.throwIfAborted(); if (/HTTP (403|429)/.test((error as Error).message)) return downloadSkillArchive(source, skill, stage, signal); throw error; }
  if (!/^[a-f0-9]{40}$/.test(commit.sha)) throw new Error("Could not resolve the repository commit.");
  const tree = JSON.parse((await publicBytes(`https://api.github.com/repos/${source}/git/trees/${commit.sha}?recursive=1`, 8 * 1024 ** 2, signal)).toString("utf8"));
  if (!/^[a-f0-9]{40}$/.test(tree.sha) || !Array.isArray(tree.tree) || tree.truncated) throw new Error("The public repository tree is unavailable or too large.");
  type Entry = { path: string; type: string; mode: string; size: number; sha: string };
  const matches = (tree.tree as Entry[]).filter(entry => entry.type === "blob" && (entry.path === `${skill}/SKILL.md` || entry.path.endsWith(`/${skill}/SKILL.md`)));
  if (matches.length !== 1) throw new Error("Choose an exact skill folder name with one matching SKILL.md in the repository.");
  const prefix = matches[0].path.slice(0, -"SKILL.md".length), files = (tree.tree as Entry[]).filter(entry => entry.path.startsWith(prefix) && entry.type !== "tree");
  if (files.length > 1000 || files.reduce((sum, file) => sum + (file.size || 0), 0) > 25 * 1024 ** 2) throw new Error("Skill resources exceed the supported size.");
  assertOperationMayCommit(signal);
  const folder = join(stage, "source", skill); mkdirSync(folder, { recursive: true });
  for (const file of files) {
    const name = file.path.slice(prefix.length);
    if (file.type !== "blob" || !["100644", "100755"].includes(file.mode) || !/^[a-f0-9]{40}$/.test(file.sha) || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 25 * 1024 ** 2 || name.split("/").some(part => !part || /[\\:\x00-\x1f<>"|?*]|[. ]$|^\.{1,2}$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("Selected skill contains unsupported links or unsafe file paths.");
    const target = resolve(folder, ...name.split("/"));
    if (!target.startsWith(resolve(folder) + sep)) throw new Error("Skill path escapes its folder.");
    const bytes = await publicBytes(`https://raw.githubusercontent.com/${source}/${commit.sha}/${file.path.split("/").map(encodeURIComponent).join("/")}`, file.size, signal);
    const hash = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (bytes.length !== file.size || hash !== file.sha) throw new Error("Downloaded skill file failed its Git integrity check.");
    assertOperationMayCommit(signal);
    mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes, { flag: "wx" });
  }
  return { folder, revision: commit.sha };
}
function validateTree(root: string) {
  let count = 0, total = 0;
  const scan = (folder: string, depth: number) => {
    if (depth > 12) throw new Error("Skill resources are nested too deeply.");
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name), stat = lstatSync(path);
      if (++count > 1000 || stat.isSymbolicLink()) throw new Error("Skill contains too many resources or links.");
      if (stat.isDirectory()) scan(path, depth + 1);
      else if (!stat.isFile() || (total += stat.size) > 25 * 1024 ** 2) throw new Error("Skill resources exceed the supported size.");
    }
  }; scan(root, 0);
}
export async function installSkill(repository: string, skill: string, workspace: string, signal = new AbortController().signal) {
  try {
  signal.throwIfAborted();
  const plan = skillInstallPlan(repository, skill), home = skillsHome();
  if (!home) throw new Error("No agent folder is configured.");
  if (listSkills().length >= 64) throw new Error("At most 64 skills can be registered.");
  const node = await ensureDevelopmentRuntime("node", workspace, signal);
  signal = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
  assertOperationMayCommit(signal); mkdirSync(home, { recursive: true });
  const stage = join(home, `.download-${randomUUID()}`), destination = join(home, `${skill}-${randomUUID()}`);
  mkdirSync(stage);
  try {
    const downloaded = await downloadSkillSource(plan.source, skill, stage, signal);
    assertOperationMayCommit(signal);
    const config = join(stage, "npmrc"), globalConfig = join(stage, "global-npmrc"); writeFileSync(config, "registry=https://registry.npmjs.org/\nignore-scripts=true\naudit=false\nfund=false\n"); writeFileSync(globalConfig, "");
    const env: NodeJS.ProcessEnv = { NODE_ENV: "production" };
    for (const key of ["SystemRoot", "SYSTEMROOT", "WINDIR", "ComSpec", "COMSPEC", "PATHEXT"]) if (process.env[key]) env[key] = process.env[key];
    // Isolate CLI configuration/cache and do not pass provider keys or Git credentials.
    Object.assign(env, { PATH: [dirname(node.executable), process.env.PATH || ""].join(delimiter), HOME: stage, USERPROFILE: stage, APPDATA: stage, LOCALAPPDATA: stage, TEMP: stage, TMP: stage,
      npm_config_userconfig: config, npm_config_globalconfig: globalConfig, npm_config_cache: join(stage, "npm-cache"), npm_config_registry: "https://registry.npmjs.org/", npm_config_ignore_scripts: "true",
      CI: "1", DO_NOT_TRACK: "1", DISABLE_TELEMETRY: "1", NO_COLOR: "1", SKILLS_DOWNLOAD_MAX_BYTES: "10485760", SKILLS_EXTRACT_MAX_BYTES: "26214400", SKILLS_EXTRACT_MAX_FILES: "1000" });
    await runDevelopmentHelper(node.executable, [join(dirname(node.executable), "node_modules", "npm", "bin", "npx-cli.js"), "--yes", `--package=skills@${SKILLS_CLI_VERSION}`, "skills", "add", downloaded.folder, "--skill", skill, "--agent", "codex", "--copy", "--yes"], signal, stage, 300000, env);
    signal.throwIfAborted();
    const paths = [join(stage, ".agents", "skills", skill), join(stage, ".codex", "skills", skill)];
    const source = paths.find(path => existsSync(join(path, "SKILL.md")));
    if (!source) throw new Error("The skills CLI did not install the requested skill. Check its exact name and source repository.");
    if (lstatSync(source).isSymbolicLink()) throw new Error("The downloaded skill must be a regular folder.");
    validateTree(source);
    assertOperationMayCommit(signal);
    writeFileSync(join(source, "spark-source.json"), JSON.stringify({ repository: plan.repository, revision: downloaded.revision, skill, cli: plan.cli, installed: Date.now() }), { flag: "wx" });
    renameSync(source, destination);
    const id = addSkill({ path: destination });
    return { skill: listSkills().find(item => item.id === id)!, repository: plan.repository, message: "Imported into Settings → Skills. Check enabled state and compatibility; importing does not run the skill." };
  } finally {
    if (resolve(stage).startsWith(resolve(home) + sep) && /^\.download-[a-f0-9-]+$/.test(stage.slice(stage.lastIndexOf(sep) + 1)) && existsSync(stage) && !lstatSync(stage).isSymbolicLink()) {
      try { removeTreeSync(stage, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* Locked temporary files can be removed later. */ }
    }
  }
  } catch (error) { throw operationEffects(error) ? error : settledOperationFailure(error); }
}
