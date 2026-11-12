import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { chooseWhisperAssets, WHISPER_MODELS, WHISPER_VAD, whisperSupport } from "../lib/integrations/speechRuntime.ts";

const HOST = "https://github.com/ggml-org/whisper.cpp/releases/download";
const asset = (tag, name, extra = {}) => ({ name, size: 4 * 1024 * 1024, digest: `sha256:${"a".repeat(64)}`,
  browser_download_url: `${HOST}/${tag}/${name}`, ...extra });
/** The shape of a real listing: upstream ships a tagged vN.N.N release with nothing on it beside the bNNNN build. */
const listing = (tag, names) => [{ tag_name: "v1.9.5", assets: [] }, { tag_name: tag, assets: names.map(name => asset(tag, name)) }];
const windows = ["whisper-bin-win-cpu-arm64.zip", "whisper-bin-win-cuda-13.4-arm64.zip",
  "whisper-bin-win-cpu-x64.zip", "whisper-bin-win-cuda-11.8.0-x64.zip", "whisper-bin-win-cuda-12.4.0-x64.zip",
  "whisper-bin-win-opencl-adreno-arm64.zip", "whisper-bin-ubuntu-arm64.tar.gz", "whisper-bin-Win32.zip"];

test("the newest CUDA build the driver can run wins, and no driver means the CPU build", () => {
  const releases = listing("b5454", windows);
  assert.deepEqual(chooseWhisperAssets(releases, "arm64", 13.4).assets.map(item => item.name), ["whisper-bin-win-cuda-13.4-arm64.zip"]);
  assert.deepEqual(chooseWhisperAssets(releases, "x64", 12.4).assets.map(item => item.name), ["whisper-bin-win-cuda-12.4.0-x64.zip"]);
  // An older driver takes the newest toolkit it can run, not the newest that exists.
  assert.deepEqual(chooseWhisperAssets(releases, "x64", 11.8).assets.map(item => item.name), ["whisper-bin-win-cuda-11.8.0-x64.zip"]);
  assert.deepEqual(chooseWhisperAssets(releases, "arm64", null).assets.map(item => item.name), ["whisper-bin-win-cpu-arm64.zip"]);
  assert.equal(chooseWhisperAssets(releases, "arm64", 13.4).backend, "cuda-13.4");
  assert.equal(chooseWhisperAssets(releases, "arm64", 13.4).release, "b5454");
});

test("a driver older than every CUDA build is told so rather than handed one it cannot run", () => {
  const releases = listing("b5454", ["whisper-bin-win-cuda-13.4-arm64.zip"]);
  assert.throws(() => chooseWhisperAssets(releases, "arm64", 12.0), /does not match|No verified/i);
});

test("only upstream's own numbered builds and its own download host count", () => {
  assert.throws(() => chooseWhisperAssets([{ tag_name: "v1.9.5", assets: [asset("v1.9.5", "whisper-bin-win-cpu-arm64.zip")] }], "arm64", null), /No verified/);
  assert.throws(() => chooseWhisperAssets([{ tag_name: "b5454", draft: true, assets: [asset("b5454", "whisper-bin-win-cpu-arm64.zip")] }], "arm64", null), /No verified/);
  const elsewhere = [{ tag_name: "b5454", assets: [{ ...asset("b5454", "whisper-bin-win-cpu-arm64.zip"), browser_download_url: "https://example.org/whisper-bin-win-cpu-arm64.zip" }] }];
  assert.throws(() => chooseWhisperAssets(elsewhere, "arm64", null), /No verified/);
});

test("an asset without a stated digest or with an unreasonable size is not downloaded", () => {
  const bad = extra => [{ tag_name: "b5454", assets: [{ ...asset("b5454", "whisper-bin-win-cpu-arm64.zip"), ...extra }] }];
  assert.throws(() => chooseWhisperAssets(bad({ digest: "" }), "arm64", null), /No verified/);
  assert.throws(() => chooseWhisperAssets(bad({ digest: "md5:abc" }), "arm64", null), /No verified/);
  assert.throws(() => chooseWhisperAssets(bad({ size: 0 }), "arm64", null), /No verified/);
  assert.throws(() => chooseWhisperAssets(bad({ size: 3 * 1024 ** 3 }), "arm64", null), /No verified/);
});

test("an architecture with no Windows build is refused before anything is fetched", () => {
  assert.throws(() => chooseWhisperAssets(listing("b5454", windows), "ia32", null), /No native Windows build/);
  assert.equal(whisperSupport("linux", "x64").automatic, false);
  assert.equal(whisperSupport("win32", "arm64").automatic, true);
});

test("the model is pinned to a commit and a digest, so \"base\" cannot change underneath", () => {
  const model = WHISPER_MODELS.base;
  assert.match(model.url, /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\//, model.url);
  assert.match(model.sha256, /^[a-f0-9]{64}$/);
  assert.equal(model.file, "ggml-base.bin");
  // The size caps the stream while it downloads; the digest is the verdict once it has. Neither alone is enough:
  // a digest check on its own would let an endless response fill the disk before it could fail.
  assert.equal(model.bytes, 147951465);
});

test("nothing is installed until a setup has written its record", async () => {
  const { installedWhisper, speechStatus } = await import("../lib/integrations/speechInstall.ts");
  const { closeDb } = await import("../lib/storage/db.ts");
  const { tempWorkspace } = await import("./helpers.mjs");
  const temp = tempWorkspace();
  const before = { ...process.env };
  try {
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent") });
    assert.equal(installedWhisper(), null, "no executable setting, nothing installed");
    const status = speechStatus();
    assert.equal(status.install.phase, "idle");
    assert.equal(status.installed, null);
    assert.equal(typeof status.support.automatic, "boolean");
  } finally {
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    temp.cleanup();
  }
});

test("the model may come from Hugging Face and its CDN, and nowhere else", async () => {
  const { huggingFaceHost } = await import("../lib/integrations/speechInstall.ts");
  // The download redirects to a regional CDN, so the rule is the domain rather than the hosts seen on one machine.
  for (const host of ["huggingface.co", "us.aws.cdn.hf.co", "eu.aws.cdn.hf.co", "cdn-lfs.huggingface.co"]) assert.equal(huggingFaceHost(host), true, host);
  for (const host of ["example.org", "huggingface.co.attacker.com", "hf.co.attacker.com", "nothuggingface.co", ""]) assert.equal(huggingFaceHost(host), false, host);
});

test("the installed build is read from the record at its root, not from beside the executable", async () => {
  const { installedWhisper, speechHome } = await import("../lib/integrations/speechInstall.ts");
  const { setSetting, closeDb } = await import("../lib/storage/db.ts");
  const { tempWorkspace } = await import("./helpers.mjs");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const temp = tempWorkspace();
  const before = { ...process.env };
  try {
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent") });
    // The shape upstream's Windows archive actually unpacks into: the binaries one folder down, in `Release`.
    const build = join(speechHome(), "b5454-cpu-arm64-73c69a09"), release = join(build, "Release");
    mkdirSync(release, { recursive: true });
    const exe = join(release, "whisper-cli.exe"), model = join(build, "models", "ggml-base.bin");
    mkdirSync(join(build, "models"));
    writeFileSync(exe, "MZ"); writeFileSync(model, "ggml");
    writeFileSync(join(build, "spark-whisper.json"), JSON.stringify({ release: "b5454", arch: "arm64", backend: "cpu", model: "base", installed: 1 }));
    setSetting("speech.whisperExecutable", exe);
    setSetting("speech.whisperModel", model);

    const installed = installedWhisper();
    assert.equal(installed?.release, "b5454");
    assert.equal(installed?.backend, "cpu");
    assert.equal(installed?.model, "base");
    assert.equal(installed?.modelPath, model);

    // A build the user installed themselves is outside the managed root and has no record: not ours to describe.
    const own = join(temp.path, "my-whisper", "whisper-cli.exe");
    mkdirSync(join(temp.path, "my-whisper")); writeFileSync(own, "MZ");
    setSetting("speech.whisperExecutable", own);
    assert.equal(installedWhisper(), null);
  } finally {
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    temp.cleanup();
  }
});

test("a new build removes the one it replaced, and nothing else in the folder", async () => {
  const { speechHome, sweepSupersededBuilds } = await import("../lib/integrations/speechInstall.ts");
  const { closeDb } = await import("../lib/storage/db.ts");
  const { tempWorkspace } = await import("./helpers.mjs");
  const { existsSync, mkdirSync, symlinkSync, writeFileSync } = await import("node:fs");
  const temp = tempWorkspace();
  const before = { ...process.env };
  try {
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent") });
    const build = name => {
      const path = join(speechHome(), name);
      mkdirSync(join(path, "Release"), { recursive: true });
      writeFileSync(join(path, "Release", "whisper-cli.exe"), "MZ");
      writeFileSync(join(path, "spark-whisper.json"), "{}");
      return path;
    };
    const keep = build("b5500-cpu-arm64-aabbccdd"), old = build("b5454-cuda-13.4-arm64-12345678");
    // Not ours to delete: the scratch folder transcription writes into, and a folder nobody here named.
    mkdirSync(join(speechHome(), ".audio"), { recursive: true });
    const stranger = join(speechHome(), "notes"); mkdirSync(stranger); writeFileSync(join(stranger, "spark-whisper.json"), "{}");
    // Named right but with no record: an interrupted install, not a build. Left alone rather than guessed about.
    const half = join(speechHome(), "b5300-cpu-arm64-deadbeef"); mkdirSync(half);
    // Named right, with a record, but no executable in it: not the shape this installer leaves behind either.
    const empty = join(speechHome(), "b5200-cpu-arm64-feedface"); mkdirSync(empty); writeFileSync(join(empty, "spark-whisper.json"), "{}");

    // The old build's models/ swapped for a junction to a shared model folder. Electron's Node 24.21 rmSync({ recursive })
    // went through it and deleted the shared models.
    const shared = join(temp.path, "shared-models"); mkdirSync(shared); writeFileSync(join(shared, "ggml-base.bin"), "weights");
    symlinkSync(shared, join(old, "models"), process.platform === "win32" ? "junction" : "dir");

    sweepSupersededBuilds(keep);
    assert.equal(existsSync(keep), true, "the new build");
    assert.equal(existsSync(old), false, "the one it replaced");
    assert.equal(existsSync(join(shared, "ggml-base.bin")), true, "the folder its models/ link pointed to");
    assert.equal(existsSync(join(speechHome(), ".audio")), true, "the scratch folder");
    assert.equal(existsSync(stranger), true, "a folder this installer did not name");
    assert.equal(existsSync(half), true, "a folder with no record");
    assert.equal(existsSync(empty), true, "a folder with no executable");
  } finally {
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    temp.cleanup();
  }
});

test("every offered model is multilingual, because the first thing dictated here is Czech", async () => {
  const names = Object.keys(WHISPER_MODELS);
  assert.deepEqual(names, ["base", "small", "large-v3-turbo"]);
  for (const [name, pin] of Object.entries(WHISPER_MODELS)) {
    assert.equal(pin.file.endsWith(".en.bin"), false, name);
    assert.match(pin.url, new RegExp(`^https://huggingface\.co/ggerganov/whisper\.cpp/resolve/[0-9a-f]{40}/${pin.file.replace(".", "\.")}$`));
    assert.match(pin.sha256, /^[a-f0-9]{64}$/, name);
    assert.ok(pin.bytes > 10 * 1024 ** 2, name);
    assert.ok(pin.note.length > 20, name);
  }
});

test("the silence model is pinned the same way, and reported only once it is there", async () => {
  assert.match(WHISPER_VAD.url, /^https:\/\/huggingface\.co\/ggml-org\/whisper-vad\/resolve\/[0-9a-f]{40}\/ggml-silero-v5\.1\.2\.bin$/);
  assert.match(WHISPER_VAD.sha256, /^[a-f0-9]{64}$/);
  assert.equal(WHISPER_VAD.bytes, 885_098);

  const { installedWhisper, speechHome } = await import("../lib/integrations/speechInstall.ts");
  const { setSetting, closeDb } = await import("../lib/storage/db.ts");
  const { tempWorkspace } = await import("./helpers.mjs");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const temp = tempWorkspace();
  const before = { ...process.env };
  try {
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent") });
    const build = join(speechHome(), "b5454-cpu-arm64-73c69a09");
    mkdirSync(join(build, "Release"), { recursive: true }); mkdirSync(join(build, "models"));
    const exe = join(build, "Release", "whisper-cli.exe"), model = join(build, "models", "ggml-base.bin");
    writeFileSync(exe, "MZ"); writeFileSync(model, "ggml");
    writeFileSync(join(build, "spark-whisper.json"), JSON.stringify({ release: "b5454", arch: "arm64", backend: "cpu", model: "base", installed: 1 }));
    setSetting("speech.whisperExecutable", exe); setSetting("speech.whisperModel", model);

    // An install from before the silence model was pinned: transcription simply does not pass --vad.
    setSetting("speech.vadModel", join(build, "models", WHISPER_VAD.file));
    assert.equal(installedWhisper().vadPath, "", "a path that is not there is not reported");
    writeFileSync(join(build, "models", WHISPER_VAD.file), "silero");
    assert.equal(installedWhisper().vadPath, join(build, "models", WHISPER_VAD.file));
  } finally {
    closeDb();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    temp.cleanup();
  }
});
