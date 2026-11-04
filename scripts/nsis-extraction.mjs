import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { getMakeNsisPath, getNsisPluginsPath } from "app-builder-lib/out/toolsets/windows.js";

// Recent 7-Zip automatically selects an ARM64 executable filter that the
// bundled Nsis7z decoder cannot read. Explicit BCJ is supported by that decoder
// on both target architectures (it affects compression, not executable code).
export function configureNsisCompression(env = process.env) {
  env.ELECTRON_BUILDER_7Z_FILTER = "BCJ";
}

function filesIn(root) {
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Invalid installer payload directory.");
  const files = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Unexpected link in installer payload: ${file}`);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.push(relative(root, file));
      else throw new Error(`Unexpected installer payload entry: ${file}`);
    }
  }
  visit(root);
  return files;
}

const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");

export function compareExtractedPayload(expectedRoot, extractedRoot) {
  const expected = filesIn(expectedRoot), actual = new Set(filesIn(extractedRoot));
  if (!expected.length) throw new Error("Cannot verify an empty installer payload.");
  const missing = [], changed = [];
  for (const file of expected) {
    if (!actual.delete(file)) missing.push(file);
    else if (digest(join(expectedRoot, file)) !== digest(join(extractedRoot, file))) changed.push(file);
  }
  if (missing.length || changed.length || actual.size) {
    throw new Error(`NSIS extraction mismatch: ${missing.length} missing, ${changed.length} changed, ${actual.size} unexpected files. Missing: ${missing.slice(0, 12).join(", ")}`);
  }
  return { files: expected.length, sha256Matched: true };
}

function nsisPath(value) {
  if (/[\r\n\0]/.test(value)) throw new Error("Invalid NSIS path.");
  return value.replaceAll("$", () => "$$").replaceAll('"', () => '$\\"');
}

function run(file, args, options = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(file, args, { windowsHide: true, timeout: 180000, ...options });
    let output = "";
    const collect = bytes => { output = (output + bytes).slice(-6000); };
    child.stdout?.on("data", collect); child.stderr?.on("data", collect);
    child.once("error", reject);
    child.once("close", code => code === 0 ? accept() : reject(new Error(`NSIS extraction check failed (${code}): ${output}`)));
  });
}

// Run only a generated, registry-free extraction probe, never the installer.
// This uses the same plugin as electron-builder and compares every extracted
// byte against the staged runtime, including Electron's EXE/DLLs outside app/.
export async function auditNsisExtraction(archive, expectedRoot, workRoot) {
  if (process.platform !== "win32") throw new Error("NSIS extraction must be verified on Windows before release.");
  archive = resolve(archive); expectedRoot = resolve(expectedRoot); workRoot = resolve(workRoot);
  if (!existsSync(archive) || !lstatSync(archive).isFile()) throw new Error("Missing NSIS payload archive.");
  mkdirSync(workRoot, { recursive: true });
  const scratch = mkdtempSync(join(workRoot, "nsis-extraction-"));
  // The bundled decoder still has MAX_PATH limits. Nesting its destination
  // under a long source/build path produced missing files at exactly 260 chars,
  // even though the same archive fits an ordinary installation directory.
  // Keep probe/proof artifacts with the build, but extract into a short temp root.
  const extracted = mkdtempSync(join(tmpdir(), "relay-nsis-"));
  const extractionRoot = realpathSync(extracted);
  const probe = join(scratch, "probe.exe"), script = join(scratch, "probe.nsi");
  if (filesIn(expectedRoot).some(file => join(extracted, file).length >= 260))
    throw new Error(`NSIS probe destination exceeds MAX_PATH; use a shorter TEMP directory. Extraction root: ${extracted}`);
  const [compiler, plugins] = await Promise.all([getMakeNsisPath(), getNsisPluginsPath()]);
  writeFileSync(script, `Unicode true
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
OutFile "${nsisPath(probe)}"
!addplugindir /x86-unicode "${nsisPath(join(plugins, "x86-unicode"))}"
Section
  SetOutPath "${nsisPath(extracted)}"
  Nsis7z::Extract "${nsisPath(archive)}"
  SetErrorLevel 0
SectionEnd
`, "utf8");
  await run(compiler.path, ["/V2", script], { env: { ...process.env, ...compiler.env } });
  // NSIS GUI helpers can retain inherited pipe handles after the probe exits.
  // The extraction result is checked on disk; it needs no stdio pipes.
  await run(probe, [], { cwd: scratch, stdio: "ignore" });
  const result = { ...compareExtractedPayload(expectedRoot, extracted), archiveSha256: digest(archive), decoderSha256: digest(join(plugins, "x86-unicode", "nsis7z.dll")) };
  writeFileSync(join(scratch, "proof.json"), JSON.stringify(result, null, 2) + "\n");
  // Only remove our newly created, verified output, never the release payload.
  if (realpathSync(extracted) !== extractionRoot || lstatSync(extracted).isSymbolicLink()) throw new Error("Extraction cleanup path changed.");
  rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  return result;
}
