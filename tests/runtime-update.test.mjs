import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { checkEngineUpdate, chooseWindowsAssets, installedRuntime, lastEngineCheck, runtimeUpdateStatus, usableCuda } from "../lib/models/nativeRuntime.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb(); delete globalThis.sparkRuntimeCatalog;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

/**
 * Engine updates are Windows behaviour: the app installs llama.cpp only there, so only there is there a newer build to
 * offer. Tests of that behaviour say so, rather than assume the host - on a Mac they all failed, since the catalog is
 * never read there (macOS preview, 18 Oct 2026). The platform is restored after each test.
 */
function on(platform) {
  const actual = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...actual, value: platform });
  cleanups.push(() => Object.defineProperty(process, "platform", actual));
}

/** An installed engine: the executable and the record install() writes beside it. */
function installed(record) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  const folder = join(temp.path, "engine"); mkdirSync(folder, { recursive: true });
  const exe = join(folder, "llama-server.exe");
  writeFileSync(exe, "binary");
  if (record) writeFileSync(join(folder, "spark-runtime.json"), JSON.stringify(record));
  setSetting("models.llamaExecutable", exe);
  return temp.path;
}

test("the installed build is read from the record the installer already wrote", () => {
  // It was written since the first version and read by nothing: the app installed llama.cpp once, used it
  // forever, and could not say which build that was.
  installed({ release: "b10360", arch: "arm64", backend: "cpu", installed: 1_700_000_000_000 });
  const record = installedRuntime();
  assert.equal(record.managed, true);
  assert.deepEqual({ release: record.release, backend: record.backend, arch: record.arch, installed: record.installed },
    { release: "b10360", backend: "cpu", arch: "arm64", installed: 1_700_000_000_000 });
});

test("a hand-placed engine is still reported, because its owner has no other way to learn its version", async () => {
  // The first version of this read only the installer's record, which made the whole section invisible to exactly
  // the person who had put a llama-server in C:\llama themselves. Reported here: a user running that setup saw
  // nothing at all where the engine build was supposed to be.
  installed(null);
  const unmanaged = installedRuntime();
  assert.equal(unmanaged.managed, false, "there is an executable, it is simply not ours");
  assert.equal(unmanaged.release, "", "its build comes from the running server, not from a file");
  assert.ok(unmanaged.path.endsWith("llama-server.exe"));

  // And it is never offered an in-place update: that folder is not this app's to replace.
  globalThis.sparkRuntimeCatalog = { at: Date.now(), release: "b99999", backend: "cpu" };
  assert.equal((await runtimeUpdateStatus()).updatable, false);
  delete globalThis.sparkRuntimeCatalog;
});

test("a record that is not an official build is treated as no record", () => {
  installed({ release: "nightly-2026-10-06", arch: "arm64", backend: "cpu" });
  assert.equal(installedRuntime().managed, false, "only official bNNNN builds are a version this can compare");
});

test("with no executable at all there is nothing to report", () => {
  const root = installed(null);
  setSetting("models.llamaExecutable", join(root, "nowhere", "llama-server.exe"));
  assert.equal(installedRuntime(), null);
});

test("a newer build is an update, the same build is not, and an unreadable catalog is neither", async () => {
  on("win32");
  installed({ release: "b10360", arch: "arm64", backend: "cpu", installed: Date.now() });
  const ask = async latest => {
    delete globalThis.sparkRuntimeCatalog;
    globalThis.sparkRuntimeCatalog = latest ? { at: Date.now(), ...latest } : undefined;
    return runtimeUpdateStatus();
  };
  assert.equal((await ask({ release: "b11000", backend: "cpu" })).updatable, true);
  assert.equal((await ask({ release: "b10360", backend: "cpu" })).updatable, false, "the same build is not an update");
  assert.equal((await ask({ release: "b9000", backend: "cpu" })).updatable, false, "and neither is an older one");
  delete globalThis.sparkRuntimeCatalog;
});

// The owner's Advanced page on 2026-12-18 said "newest build unknown offline" with the network up: GitHub had refused
// this address after sixty requests in an hour, and the line had one sentence for every failure.
test("when the newest build cannot be read, the status says why", async () => {
  on("win32");
  installed({ release: "b12987", arch: "arm64", backend: "cuda-13.5", installed: Date.now() });
  const fetched = globalThis.fetch;
  cleanups.push(() => { globalThis.fetch = fetched; delete globalThis.sparkRuntimeCatalogWhy; delete globalThis.sparkRuntimeCatalogFailed; });
  const reset = String(Math.ceil((Date.now() + 5 * 60_000) / 1000));
  globalThis.fetch = async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } });
  const limited = await runtimeUpdateStatus();
  assert.equal(limited.latest, null); assert.equal(limited.updatable, false);
  assert.match(limited.unknown, /^GitHub is rate-limiting this machine; it resets in about [56] minutes\.$/);
  // The page asks every few seconds: a read that just failed stands, and only Check again asks GitHub at once.
  let asked = 0;
  globalThis.fetch = async () => { asked++; throw new TypeError("fetch failed"); };
  assert.match((await runtimeUpdateStatus()).unknown, /rate-limiting/); assert.equal(asked, 0, "not asked again within the minute");
  assert.equal((await runtimeUpdateStatus(undefined, true)).unknown, "GitHub could not be reached."); assert.equal(asked, 1);
  globalThis.fetch = async () => new Response("{}", { status: 502 });
  assert.match((await runtimeUpdateStatus(undefined, true)).unknown, /^The download returned HTTP 502\./);
  // A read that works says nothing of the kind, and an earlier reason does not outlive it.
  globalThis.sparkRuntimeCatalog = { at: Date.now(), release: "b13400", backend: "cuda-13.5" };
  const known = await runtimeUpdateStatus();
  assert.equal(known.updatable, true); assert.equal("unknown" in known, false);
});

test("the build offered is one this machine could actually install", () => {
  // latestRuntime answers from the same chooser as the installer, so "newer available" never names a build
  // with no asset for this architecture and driver.
  const release = tag => ({ tag_name: tag, assets: ["arm64", "x64"].map(arch => ({
    name: `llama-${tag}-bin-win-cpu-${arch}.zip`, size: 1024, digest: `sha256:${"a".repeat(64)}`,
    browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/llama-${tag}-bin-win-cpu-${arch}.zip` })) });
  const chosen = chooseWindowsAssets([release("b11000"), release("b10999")], "arm64", null);
  assert.equal(chosen.release, "b11000");
  assert.equal(chosen.backend, "cpu");
  assert.throws(() => chooseWindowsAssets([release("b11000")], "riscv64", null), /No native Windows build/);
});

// The owner's driver reported CUDA 13.4 on 2026-12-18 beside a working engine this app had installed for 13.5. Every
// newer build needed 13.5, so none was offered, and Check again could only repeat a reason that named no number.
test("an engine this app installed for a CUDA version shows that a build for it runs here, whatever the driver reports", () => {
  const release = (tag, cuda) => ({ tag_name: tag, assets: [`llama-${tag}-bin-win-cuda-${cuda}-arm64.zip`, `cudart-llama-bin-win-cuda-${cuda}-arm64.zip`]
    .map(name => ({ name, size: 1024, digest: `sha256:${"a".repeat(64)}`, browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${name}` })) });
  const releases = [release("b13435", "13.5"), release("b13433", "13.5")];
  // By the driver alone nothing matches, and the reason names what is needed and what this machine has.
  assert.throws(() => chooseWindowsAssets(releases, "arm64", 13.04),
    { message: "No verified native Windows arm64 CUDA release matches this driver: the newest builds need CUDA 13.5 and this machine supports up to 13.4."
      + " Update the NVIDIA driver or choose your own compatible llama-server executable." });
  // With the engine that is installed, a build for the same CUDA is one this machine can use.
  const mine = { managed: true, backend: "cuda-13.5" };
  assert.equal(usableCuda(13.04, mine), 13.05);
  const chosen = chooseWindowsAssets(releases, "arm64", usableCuda(13.04, mine));
  assert.deepEqual([chosen.release, chosen.backend, chosen.assets.length], ["b13435", "cuda-13.5", 2]);
  // Never above what is installed.
  assert.throws(() => chooseWindowsAssets([release("b13500", "13.6")], "arm64", usableCuda(13.04, mine)), /need CUDA 13\.6 and this machine supports up to 13\.5\./);
  // Not for an engine someone placed by hand or a CPU build, not without a driver, and a newer driver counts as it is.
  assert.equal(usableCuda(13.04, { managed: false, backend: "cuda-13.5" }), 13.04);
  assert.equal(usableCuda(13.04, { managed: true, backend: "cpu" }), 13.04);
  assert.equal(usableCuda(13.04, null), 13.04);
  assert.equal(usableCuda(null, mine), null, "a machine whose driver reports nothing stays on CPU builds");
  assert.equal(usableCuda(13.06, mine), 13.06);
});

/** The newest build, without going to GitHub: latestRuntime reads this cache before it reaches the network. */
const upstream = (release, published) => { globalThis.sparkRuntimeCatalog = { at: Date.now(), release, backend: "cpu", ...(published ? { published } : {}) }; };

test("the daily check records how long the installed engine has been sitting there, not only that a newer one exists", async () => {
  const day = 86_400_000, installedAt = Date.now() - 40 * day;
  on("win32");
  installed({ release: "b10360", arch: "arm64", backend: "cpu", installed: installedAt });
  upstream("b11903", "2026-10-01T00:00:00Z");
  const check = await checkEngineUpdate(Date.now());
  // "Newer exists" is true within hours of any install; the install's own age is what says whether to act.
  assert.deepEqual({ installed: check.installed, latest: check.latest, installedAt: check.installedAt },
    { installed: "b10360", latest: "b11903", installedAt });
  assert.equal(check.published, "2026-10-01T00:00:00Z");
  assert.deepEqual(lastEngineCheck(), check, "and anything can read it without touching the network");
});

test("the check holds for a day, and clears itself once the engine is current", async () => {
  const now = Date.now();
  on("win32");
  installed({ release: "b10360", arch: "arm64", backend: "cpu", installed: now - 86_400_000 });
  upstream("b11903");
  await checkEngineUpdate(now);
  upstream("b12000");
  assert.equal((await checkEngineUpdate(now + 3_600_000)).latest, "b11903", "an hour later it does not ask again");
  // The user updated: the note goes, rather than telling a current install that it is behind.
  installed({ release: "b12000", arch: "arm64", backend: "cpu", installed: now });
  upstream("b12000");
  assert.equal(await checkEngineUpdate(now + 2 * 86_400_000), null);
  assert.equal(lastEngineCheck(), null);
});

test("a Mac is never offered the Windows engine, even with a newer build in the catalog cache", async () => {
  // The installer stays Windows-only; a cached catalog from anywhere must not turn into an update offer there.
  on("darwin");
  installed({ release: "b10360", arch: "arm64", backend: "cpu", installed: Date.now() - 40 * 86_400_000 });
  upstream("b12000");
  const status = await runtimeUpdateStatus();
  assert.equal(status.latest, null); assert.equal(status.updatable, false);
  assert.equal(await checkEngineUpdate(Date.now()), null);
});

test("a hand-placed engine is never called behind, because replacing it was never ours to offer", async () => {
  installed(null);
  upstream("b12000");
  assert.equal(await checkEngineUpdate(Date.now()), null);
  assert.equal(lastEngineCheck(), null);
});

test("with nothing of ours installed, the daily check never reaches the network", async () => {
  // GitHub's catalog is read unauthenticated: sixty requests an hour for this whole machine, shared by the engine
  // installer, the speech installer and this. A fresh profile asking on every start - which is every UI check, and
  // every new install - spent that budget on an answer the next line threw away.
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  const before = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (...args) => { asked += 1; return before(...args); };
  cleanups.push(() => { globalThis.fetch = before; });
  try {
    assert.equal(await checkEngineUpdate(Date.now()), null);
    assert.equal(asked, 0, "nothing installed, nothing asked");
    assert.equal(lastEngineCheck(), null);
  } finally { globalThis.fetch = before; }
});

test("a new engine build removes the one it replaced, unless a server is still running out of it", async () => {
  const { runtimeHome, sweepSupersededRuntimes, binaryInUse } = await import("../lib/models/nativeRuntime.ts");
  const { chmodSync, existsSync, mkdirSync } = await import("node:fs");
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  const build = name => {
    const path = join(runtimeHome(), name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "llama-server.exe"), "MZ");
    writeFileSync(join(path, "ggml-cuda.dll"), "MZ");
    writeFileSync(join(path, "spark-runtime.json"), "{}");
    return path;
  };
  const keep = build("b11461-cuda-13.4-arm64-095e63d8"), old = build("b11457-cuda-13.4-arm64-84c2ef89");
  // Named right but not this installer's work: no record, or no server in it.
  const half = join(runtimeHome(), "b11000-cpu-arm64-deadbeef"); mkdirSync(half);
  const stranger = join(runtimeHome(), "my-own-build"); mkdirSync(stranger); writeFileSync(join(stranger, "spark-runtime.json"), "{}");

  sweepSupersededRuntimes(keep);
  assert.equal(existsSync(keep), true, "the new build");
  assert.equal(existsSync(old), false, "the one it replaced");
  assert.equal(existsSync(half), true, "a folder with no record");
  assert.equal(existsSync(stranger), true, "a folder this installer did not name");

  // 370 MB apiece and nothing removed them: two were found side by side on the machine this was written on. The one
  // case where that is right is a server still running out of the old folder - startRuntimeUpdate leaves it running
  // until it is restarted, so deleting the DLLs it has not loaded yet would break a working server.
  //
  // What `binaryInUse` actually asks is whether the file can be opened for writing, because Windows maps a running
  // image without write sharing. A running llama-server cannot be started from a test, so what stands in for it here
  // is the same refusal from the same call: a read-only executable, which gives the EPERM a running one gives EBUSY.
  const busy = build("b11458-cuda-13.4-arm64-aabbccdd"), busyExe = join(busy, "llama-server.exe");
  chmodSync(busyExe, 0o444);
  try {
    assert.equal(binaryInUse(busyExe), true, "an executable that cannot be opened for writing reads as in use");
    sweepSupersededRuntimes(keep);
    assert.equal(existsSync(busy), true, "a build whose server is up is skipped whole");
    assert.equal(existsSync(join(busy, "ggml-cuda.dll")), true, "including the libraries beside it, which are not locked");
  } finally { chmodSync(busyExe, 0o666); }
  assert.equal(binaryInUse(busyExe), false, "and it is taken once the server has stopped");
  sweepSupersededRuntimes(keep);
  assert.equal(existsSync(busy), false);

  // A path that is not there is not in use; everything else is, because a file this cannot open is one it must not
  // delete.
  assert.equal(binaryInUse(join(runtimeHome(), "absent.exe")), false);
});

test("removing a replaced engine build takes a junction inside it, not the folder it points to", async () => {
  const { runtimeHome, sweepSupersededRuntimes } = await import("../lib/models/nativeRuntime.ts");
  const { existsSync, mkdirSync, symlinkSync } = await import("node:fs");
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  const build = name => {
    const path = join(runtimeHome(), name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "llama-server.exe"), "MZ");
    writeFileSync(join(path, "spark-runtime.json"), "{}");
    return path;
  };
  const keep = build("b11461-cuda-13.4-arm64-095e63d8"), old = build("b11457-cuda-13.4-arm64-84c2ef89");
  // Someone's own folder linked into the old build. On Electron's Node 24.21 rmSync({ recursive }) emptied it.
  // findServer refuses a build with a link in its first six levels, so this one sits below them, where only the
  // delete reaches it.
  const outside = join(temp.path, "outside"), deep = join(old, "a", "b", "c", "d", "e", "f");
  mkdirSync(outside); writeFileSync(join(outside, "keep.txt"), "mine"); mkdirSync(deep, { recursive: true });
  symlinkSync(outside, join(deep, "linked"), process.platform === "win32" ? "junction" : "dir");

  sweepSupersededRuntimes(keep);
  assert.equal(existsSync(old), false, "the replaced build, link and all");
  assert.equal(existsSync(join(outside, "keep.txt")), true, "the folder the link pointed to");
});
