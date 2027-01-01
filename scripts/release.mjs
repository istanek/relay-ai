import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, Platform, Arch } from "electron-builder";
import { auditRelease, secretNeedles } from "./release-audit.mjs";
import { auditNsisExtraction, configureNsisCompression } from "./nsis-extraction.mjs";
import { preparePortableExport } from "./prepare-portable-export.mjs";
import { buildStampProblems, readBuildStamp, sourceIdentity, writeBuildStamp } from "./release-stamp.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
// SPARK_RELEASE_OUT picks a fresh output folder when a scanner still holds a file in dist\win-unpacked from a previous build.
const work = join(root, ".release"), output = resolve(process.env.SPARK_RELEASE_OUT || join(root, "dist"));
const platformFlags = process.argv.filter(arg => ["--win", "--mac", "--linux"].includes(arg));
if (new Set(platformFlags).size > 1) throw new Error("Choose one release platform: --win, --mac or --linux.");
const platform = process.argv.includes("--linux") ? "linux" : process.argv.includes("--mac") ? "darwin" : "win32";
const requested = process.argv.find(arg => arg.startsWith("--arch="))?.slice(7) || process.env.BUILD_ARCH;
const arches = requested ? requested.split(",") : platform === "win32" ? ["x64", "arm64"] : [process.arch];
if (arches.some(arch => !["x64", "arm64"].includes(arch))) throw new Error("Architectures must be x64 and/or arm64.");
if (platform === "darwin" && process.platform !== "darwin") throw new Error("Build macOS installers on a Mac or macOS GitLab runner: npm ci && npm run dist:mac. Windows installers can be built on this host.");
if (platform === "linux" && process.platform !== "linux") throw new Error("Build Linux packages on Linux: npm ci && npm run dist:linux. This preserves native dependency and executable permissions.");
mkdirSync(work, { recursive: true }); mkdirSync(output, { recursive: true });
// Downloaded builder helpers use CommonJS; do not inherit this app's ESM scope.
const builderCache = join(work, "builder-cache");
mkdirSync(builderCache, { recursive: true });
writeFileSync(join(builderCache, "package.json"), JSON.stringify({ private: true, type: "commonjs" }) + "\n");
process.env.ELECTRON_BUILDER_CACHE ??= builderCache;
process.env.ELECTRON_CACHE ??= join(work, "electron-cache");
if (platform === "win32") configureNsisCompression();

function run(executable, args, options = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(executable, args, { cwd: root, windowsHide: true, stdio: "inherit", ...options });
    child.once("error", reject); child.once("exit", code => code === 0 ? accept() : reject(new Error(`${executable} failed (${code}).`)));
  });
}
function removeStage(path) {
  const target = resolve(path), parent = realpathSync(work);
  if (!target.startsWith(parent + sep) || target === parent) throw new Error("Release cleanup escaped its staging folder.");
  if (existsSync(target) && !realpathSync(target).startsWith(parent + sep)) throw new Error("Release staging folder was redirected.");
  rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

async function nativePackage(name, destination) {
  const info = lock.packages[`node_modules/${name}`];
  if (!info?.resolved?.startsWith("https://registry.npmjs.org/") || !info.integrity?.startsWith("sha512-")) throw new Error(`No locked registry integrity for ${name}`);
  const archive = join(work, `${name.replaceAll("/", "-").replaceAll("@", "")}-${info.version}.tgz`);
  let bytes = existsSync(archive) ? readFileSync(archive) : null;
  const valid = value => value && createHash("sha512").update(value).digest("base64") === info.integrity.slice(7);
  if (!valid(bytes)) {
    console.log(`Fetching locked native dependency ${name}@${info.version}`);
    const response = await fetch(info.resolved, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error(`Native dependency download failed (${response.status}) for ${name}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw new Error(`Integrity mismatch for ${name}`);
    writeFileSync(archive, bytes);
  }
  mkdirSync(destination, { recursive: true });
  // Windows ships bsdtar in System32; GNU tar from Git for Windows, when it is first on PATH, reads "C:\..." as a remote host ("Cannot connect to C") and mishandles the archive.
  const systemTar = process.platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  await run(existsSync(systemTar) ? systemTar : "tar", ["-xzf", archive, "-C", destination, "--strip-components", "1"]);
}

const identity = sourceIdentity(root), buildDir = join(root, ".next-release");
if (!process.argv.includes("--skip-build")) {
  const env = { ...process.env, SPARK_BUILD_DIR: ".next-release" };
  await run(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "build"], { env });
  await run(process.execPath, [join(root, "scripts/bundle.mjs")], { env });
  writeBuildStamp(buildDir, identity, manifest.version);
} else {
  // A server.js was the only check, and the version below was then written over whatever build was there.
  const problems = buildStampProblems(buildDir, identity, manifest.version);
  if (problems.length) throw new Error(`--skip-build refused: ${problems.join("; ")}. Run without --skip-build.`);
}
const source = join(root, ".next-release", "standalone");
if (!existsSync(join(source, "server.js"))) throw new Error("Missing isolated release build. Run without --skip-build first.");
const stamp = readBuildStamp(buildDir);
// Every manifest says which source and build it is, so an installer can be traced back to a commit.
const origin = { commit: stamp.commit, dirty: stamp.dirty, sourceDigest: stamp.sourceDigest, buildId: stamp.buildId };
console.log(`Packaging ${manifest.version}, BUILD_ID ${stamp.buildId}, commit ${stamp.commit ?? "unknown"}${stamp.dirty ? " with uncommitted changes" : ""}.`);
const secrets = secretNeedles(root);
// Keep this allowlist in sync with bundle.mjs. The photo runtime is generated
// separately by bundlePhoto. Never stage a user's entire skills directory.
const sceneHelpers = {
  "relay-blender": ["quick_primitives.py", "scene_kit.py", "dining_set.py", "scene_transfer.py",
    "PHOTO.md", "photo.mjs", "photo-runtime.cjs", "photo_workflow.mjs", "photo_build.py", "photo_space.py", "photo_shapes.py", "photo_context.py",
    "photo_fit.py", "photo_evidence.mjs", "photo_inputs.mjs", "photo_room.py", "photo_furniture.py", "photo_decor.py", "photo_room_audit.py", "photo_spacing.py",
    "photo_measure.py", "photo_vision.py", "photo_stereo.py", "photo_segments.py", "photo_depth.py",
    "photo_depth_pose.py", "photo_room_fit.py", "photo_object_fit.py", "photo_occlusion.py",
    "photo_preflight.py",
    "photo_exterior.py", "photo_glazing.py", "photo_envelope.py", "photo_outdoors.py",
    "STUDIO.md", "architecture.py", "furniture.py", "materials.py", "placement.py", "vision.py", "site_3d.py",
    "studio.cjs", "director.py", "seating.py", "styling.py", "studio-example.json", "projection.py", "cycles_preview.py"],
  "relay-unreal": ["scene_sync.py", "scene_check.cjs"],
  "relay-realityscan": ["SKILL.md", "align.cjs", "mesh.cjs", "fragment.py", "landmarks.cjs"],
};
const scenePaths = Object.entries(sceneHelpers).flatMap(([skill, files]) => files.map(file => `skills/${skill}/${file}`));
for (const arch of arches) {
  const stage = join(work, `app-${platform}-${arch}`);
  const server = join(stage, ".next", "standalone");
  if (!process.argv.includes("--reuse-stage")) {
  removeStage(stage); mkdirSync(stage, { recursive: true });
  mkdirSync(server, { recursive: true });
  const dependencyAliases = [];
  const bundledRoot = realpathSync(source);
  for (const file of scenePaths) {
    const path = join(source, file);
    if (!lstatSync(path).isFile() || realpathSync(path) !== join(bundledRoot, file)) {
      throw new Error("Missing or redirected scene helper " + file);
    }
    cpSync(path, join(server, file));
  }
  // Only runtime entry points and runtime dependencies. Never recursively ship
  // everything copied by Next's filesystem tracer.
  for (const name of ["server.js", "package.json", ".next-release", "node_modules", "public"]) {
    if (!existsSync(join(source, name))) continue;
    cpSync(join(source, name), join(server, name), { recursive: true, dereference: true, filter: path => {
      if (lstatSync(path).isSymbolicLink()) {
        // Some Turbopack aliases refer to packages absent from the traced subset.
        // Materialize them only after the complete production closure is staged.
        const target = resolve(dirname(path), readlinkSync(path));
        const tracedModules = join(source, "node_modules");
        if (target.startsWith(tracedModules + sep)) {
          const dependency = relative(tracedModules, target);
          const installed = realpathSync(join(root, "node_modules", dependency));
          if (!installed.startsWith(realpathSync(join(root, "node_modules")) + sep)) throw new Error(`Redirected dependency: ${path}`);
          dependencyAliases.push({ path: relative(source, path), dependency });
          return false;
        }
        if (!realpathSync(path).startsWith(realpathSync(join(root, "node_modules")) + sep)) throw new Error(`Unexpected dependency link outside node_modules: ${path}`);
      }
      return !/(?:^|[\\/])(?:cache|\.env(?:\.[^\\/]*)?|config\.env)(?:[\\/]|$)/i.test(path);
    } });
  }
  cpSync(join(root, "electron"), join(stage, "electron"), { recursive: true });
  cpSync(join(root, "extensions", "relay-tab"), join(stage, "extensions", "relay-tab"), { recursive: true });
  mkdirSync(join(stage, "build"));
  for (const name of ["icon.ico", "icon.png", "fixer-icon.ico", "fixer-icon.png"]) cpSync(join(root, "build", name), join(stage, "build", name));
  writeFileSync(join(stage, "package.json"), JSON.stringify({ name: manifest.name, version: manifest.version, private: true, type: "module", main: "electron/main.js", description: manifest.description, author: manifest.author, license: manifest.license,
    ...(platform === "linux" ? { desktopName: "relay-ai.desktop" } : {}) }, null, 2) + "\n");
  const modules = join(server, "node_modules");
  const serverManifest = JSON.parse(readFileSync(join(server, "package.json"), "utf8"));
  serverManifest.version = manifest.version;
  writeFileSync(join(server, "package.json"), JSON.stringify(serverManifest, null, 2) + "\n");
  // Next's traced subsets can omit dynamically loaded files, including
  // transitive PDF/DOCX dependencies. Copy the complete production dependency
  // closure; preserve npm's nested version layout and omit development assets.
  const copied = new Set();
  const copyRuntime = (name, from = root) => {
    let cursor = from, sourcePackage;
    while (true) {
      const candidate = join(cursor, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) { sourcePackage = candidate; break; }
      const parent = dirname(cursor); if (parent === cursor) throw new Error(`Missing installed runtime dependency: ${name}`); cursor = parent;
    }
    if (copied.has(sourcePackage)) return;
    if (!realpathSync(sourcePackage).startsWith(realpathSync(join(root, "node_modules")) + sep)) throw new Error("A runtime dependency is outside this checkout's node_modules.");
    copied.add(sourcePackage);
    const info = JSON.parse(readFileSync(join(sourcePackage, "package.json"), "utf8"));
    cpSync(sourcePackage, join(modules, relative(join(root, "node_modules"), sourcePackage)), { recursive: true, dereference: true, filter: path => {
      const name = relative(sourcePackage, path).replaceAll("\\", "/");
      return !/^(?:node_modules|test|tests|test-data|__tests__|examples|fixtures|docs)(?:\/|$)/.test(name)
        && !/^dist\/docs(?:\/|$)/.test(name) && !/^(?:AGENTS|CLAUDE)\.md$/i.test(basename(path)) && !path.endsWith(".map");
    } });
    for (const dependency of Object.keys(info.dependencies || {})) if (!info.optionalDependencies?.[dependency]) copyRuntime(dependency, sourcePackage);
  };
  for (const name of Object.keys(manifest.dependencies)) copyRuntime(name);
  console.log(`Staged ${copied.size} complete runtime packages for ${arch}.`);
  for (const scope of ["@napi-rs", "@img"]) {
    if (!existsSync(join(modules, scope))) continue;
    for (const name of readdirSync(join(modules, scope))) if (/^(?:canvas-|sharp-)/.test(name)) removeStage(join(modules, scope, name));
  }
  const packages = platform === "win32"
    ? [`@napi-rs/canvas-win32-${arch}-msvc`, `@img/sharp-win32-${arch}`]
    : platform === "darwin"
      ? [`@napi-rs/canvas-darwin-${arch}`, `@img/sharp-darwin-${arch}`, `@img/sharp-libvips-darwin-${arch}`]
      : [`@napi-rs/canvas-linux-${arch}-gnu`, `@img/sharp-linux-${arch}`, `@img/sharp-libvips-linux-${arch}`];
  for (const name of packages) await nativePackage(name, join(modules, name));
  for (const alias of dependencyAliases) cpSync(join(modules, alias.dependency), join(server, alias.path), { recursive: true, dereference: true });
  }
  if (JSON.parse(readFileSync(join(stage, "package.json"), "utf8")).version !== manifest.version) throw new Error("The staged app version does not match this release.");
  const files = auditRelease(stage, secrets);
  // A reused stage can predate a helper or contain stale files. Check it too.
  const prefix = ".next/standalone/skills/";
  const stagedHelpers = new Map(files.filter(item => item.path.startsWith(prefix)).map(item => [item.path, item.sha256]));
  if (stagedHelpers.size !== scenePaths.length || scenePaths.some(file => !stagedHelpers.has(".next/standalone/" + file))) {
    throw new Error("Unexpected or missing staged scene helpers. Rebuild without --reuse-stage.");
  }
  writeFileSync(join(output, `manifest-${platform}-${arch}.json`), JSON.stringify({ version: manifest.version, platform, arch, ...origin, files }, null, 2));
  console.log(`Audited ${files.length} files for ${platform} ${arch}.`);
  let packagedFiles, portableExportFiles;
  const config = {
    appId: "com.istanek.rtx-spark-ai", productName: "Relay AI", extends: null,
    electronVersion: lock.packages["node_modules/electron"].version,
    directories: { app: stage, output, buildResources: join(root, "build") },
    files: ["electron/**", "extensions/relay-tab/**", "build/**", "package.json", "!node_modules/**"],
    asar: false, nodeGypRebuild: false,
    // Returning false tells electron-builder that dependencies are managed here.
    // npmRebuild:false skips this hook and still invokes its redundant collector.
    // afterPack copies and audits the complete architecture-specific runtime.
    beforeBuild: async () => false,
    win: { icon: join(root, "build/icon.ico"), signExecutable: false, artifactName: "Relay-AI-${version}-windows-${arch}-setup.${ext}" },
    nsis: { oneClick: false, perMachine: false, allowElevation: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true, deleteAppDataOnUninstall: false, runAfterFinish: false },
    mac: { icon: join(root, "build/icon.png"), category: "public.app-category.productivity", identity: "-", hardenedRuntime: false, notarize: false, extendInfo: { NSMicrophoneUsageDescription: "Relay AI uses the microphone only when you start dictation." }, artifactName: "Relay-AI-${version}-macos-${arch}.${ext}" },
    linux: { icon: join(root, "build/icon.png"), category: "Office", executableName: "relay-ai", syncDesktopName: true, artifactName: "Relay-AI-${version}-linux-${arch}.${ext}" },
    publish: null,
    afterPack: async context => {
      const appFolder = platform === "darwin" ? join(context.appOutDir, "Relay AI.app/Contents/Resources/app") : join(context.appOutDir, "resources/app");
      // Electron-builder's file filters strip nested node_modules. Preserve
      // the exact audited Next runtime before the installer/signing steps.
      cpSync(server, join(appFolder, ".next/standalone"), { recursive: true, dereference: true });
      packagedFiles = auditRelease(appFolder, secrets);
      const expected = new Map(files.map(file => [file.path, file.sha256]));
      for (const file of packagedFiles) {
        if (!expected.has(file.path)) throw new Error(`Unexpected packaged runtime file: ${file.path}`);
        if (file.path !== "package.json" && expected.get(file.path) !== file.sha256) throw new Error(`Packaged runtime changed: ${file.path}`);
        expected.delete(file.path);
      }
      if (expected.size) throw new Error(`Packaged runtime is missing ${[...expected.keys()].slice(0, 3).join(", ")}`);
    },
    afterSign: async context => {
      if (platform === "win32") {
        // Build the same-architecture USB export from this exact audited runtime,
        // after Windows version/icon editing and before NSIS archives it.
        // electron-builder runs this hook after resource editing even when
        // signExecutable is false. No profile/config data enters the overlay.
        if (!packagedFiles) throw new Error("Audit the app before preparing its portable export.");
        const portable = await preparePortableExport({ runtime: context.appOutDir, arch, secrets, sceneHelpers: stagedHelpers });
        portableExportFiles = auditRelease(join(context.appOutDir, "resources", "portable-export"), secrets);
        console.log(`Prepared ${portable.files.length} verified Fixer export entries for ${arch}.`);
      }
    },
  };
  const target = platform === "win32" ? Platform.WINDOWS : platform === "darwin" ? Platform.MAC : Platform.LINUX;
  const formats = process.argv.includes("--dir") ? ["dir"] : platform === "win32" ? ["nsis"] : platform === "darwin" ? ["dmg", "zip"] : ["AppImage", "tar.gz"];
  await build({ projectDir: root, config, targets: target.createTarget(formats, arch === "arm64" ? Arch.arm64 : Arch.x64), publish: "never",
    effectiveOptionComputed: async options => {
      if (platform !== "win32" || !Array.isArray(options)) return false;
      const [defines] = options;
      const archive = defines.APP_ARM64 || defines.APP_64;
      if (!archive) throw new Error("NSIS build has no payload archive to verify.");
      const unpacked = join(output, arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked");
      const proof = await auditNsisExtraction(archive, unpacked, work);
      console.log(`NSIS decoder extracted and SHA-256 verified ${proof.files} files for ${arch}.`);
      return false;
    },
  });
  // afterPack verified the exact payload before archiving. Windows packaging
  // leaves it unchanged; macOS signing can change embedded native binaries.
  if (!packagedFiles) throw new Error("The packaged payload was not audited.");
  if (platform === "darwin") packagedFiles = auditRelease(join(output, arch === "arm64" ? "mac-arm64" : "mac", "Relay AI.app/Contents/Resources/app"), secrets);
  if (platform === "win32" && !portableExportFiles) throw new Error("The portable export support was not audited.");
  writeFileSync(join(output, `manifest-${platform}-${arch}.json`), JSON.stringify({ version: manifest.version, platform, arch, ...origin, files: packagedFiles,
    ...(portableExportFiles ? { portableExport: { root: "resources/portable-export", files: portableExportFiles } } : {}) }, null, 2));
}
const artifacts = readdirSync(output).filter(name => name.startsWith(`Relay-AI-${manifest.version}-`) && /\.(?:exe|dmg|zip|AppImage|tar\.gz)$/.test(name));
writeFileSync(join(output, "SHA256SUMS.txt"), artifacts.map(name => `${createHash("sha256").update(readFileSync(join(output, name))).digest("hex")}  ${name}`).join("\n") + "\n");
console.log(`Release artifacts and SHA256SUMS.txt are in ${output}`);
