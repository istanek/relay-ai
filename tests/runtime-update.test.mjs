import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, setSetting } from "../lib/db.ts";
import { checkEngineUpdate, chooseWindowsAssets, installedRuntime, lastEngineCheck, runtimeUpdateStatus } from "../lib/nativeRuntime.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb(); delete globalThis.sparkRuntimeCatalog;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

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

/** The newest build, without going to GitHub: latestRuntime reads this cache before it reaches the network. */
const upstream = (release, published) => { globalThis.sparkRuntimeCatalog = { at: Date.now(), release, backend: "cpu", ...(published ? { published } : {}) }; };

test("the daily check records how long the installed engine has been sitting there, not only that a newer one exists", async () => {
  const day = 86_400_000, installedAt = Date.now() - 40 * day;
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
