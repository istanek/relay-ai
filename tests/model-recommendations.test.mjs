import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { modelCatalog } from "../lib/models/modelCatalog.ts";
import { recommendedModels, suggestedStarter } from "../lib/models/modelRecommendations.ts";
import { starterPick } from "../lib/client/starterPick.ts";
import { assessModelFit } from "../lib/models/modelFit.ts";
import { parseNvidiaMemory, inspectHardware } from "../lib/models/modelHardware.ts";
import { listDownloads, stopModelDownloads } from "../lib/models/modelLibrary.ts";
import { GET } from "../app/api/model-recommendations/route.ts";
import { closeDb } from "../lib/storage/db.ts";
import { fakeProvider, tempWorkspace } from "./helpers.mjs";
const GiB = 1024 ** 3, initial = { ...process.env }, cleanups = [];
const hardware = (extra = {}) => ({ checkedAt: Date.now(), platform: "win32", arch: "arm64", cpu: "Fixture ARM CPU", ramTotal: 48 * GiB, ramAvailable: 44 * GiB, diskFree: 200 * GiB,
  gpus: [{ name: "NVIDIA RTX Spark N1X (fixture)", total: 46 * GiB, free: 40 * GiB, unified: true }], notes: [], ...extra });
const candidates = (h = hardware()) => modelCatalog.map((entry, i) => ({ ...entry, manifest: null, error: "", assessment: assessModelFit({ hardware: h, weightBytes: (i ? 21 : 15) * GiB, downloadBytes: (i ? 21 : 15) * GiB, contextTokens: 32768 }) }));
afterEach(async () => { await stopModelDownloads(); closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); delete globalThis.sparkHardwareProbe; delete globalThis.sparkModelDownloads; for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
async function fixture(mode = "normal") {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { NODE_ENV: "test", SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), HF_TOKEN: "", LLM_CONTEXT_TOKENS: "32768", LLAMA_NGL: "99", LLAMA_EXTRA_ARGS: "" });
  const revision = randomBytes(20).toString("hex"), requests = [], releases = [];
  const provider = await fakeProvider(async (_body, response, _n, request) => {
    requests.push({ method: request.method, url: request.url, range: request.headers.range });
    const entry = modelCatalog.find(m => request.url.includes(m.repo));
    assert.ok(entry, "only the two code-owned catalog repositories may be queried");
    if (request.url.startsWith("/api/models/")) {
      if (mode === "delayed") await new Promise(resolve => releases.push(resolve));
      if (mode === "offline" || mode === "partial" && entry.id === modelCatalog[1].id) { response.writeHead(503); return response.end("unavailable"); }
      const files = [{ rfilename: mode === "missing" ? "other-Q2.gguf" : entry.file, size: (entry.id === modelCatalog[0].id ? 15 : 21) * GiB }, { rfilename: "mmproj-BF16.gguf", lfs: { size: GiB, sha256: "a".repeat(64) } }];
      return response.end(JSON.stringify({ sha: revision, siblings: files }));
    }
    assert.ok(request.url.includes(`/resolve/${revision}/`)); assert.equal(request.headers.range, "bytes=0-524287");
    // Deliberately unreadable header: the real hybrid caches must remain uncertain.
    response.end(Buffer.from("unknown hybrid metadata"));
  }, { metadata: true }); cleanups.push(() => provider.close()); process.env.SPARK_HF_TEST_URL = new URL(provider.url).origin;
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve(hardware()) };
  return { requests, revision, releases, setMode(value) { mode = value; } };
}
test("the RTX Spark shortlist contains only the requested models and explicit four-bit files", () => {
  assert.deepEqual(modelCatalog.map(m => m.name), ["Qwen3.8 27B", "Qwen3.6 35B-A3B"]);
  assert.ok(modelCatalog.every(m => m.file.endsWith("UD-Q4_K_M.gguf") && m.repo.startsWith("unsloth/")));
});
test("N1X is shared memory in NVIDIA and Windows fallback probes without reclassifying discrete RTX cards", async () => {
  const rows = parseNvidiaMemory("NVIDIA RTX Spark N1X (5120-core Blackwell RTX GPU), 46000, 42000\nNVIDIA RTX 4090, 24576, 24000");
  assert.equal(rows[0].unified, true); assert.equal(rows[1].unified, false);
  const h = await inspectHardware(hardware(), async exe => { if (exe.includes("powershell")) return "NVIDIA RTX Spark N1X (fixture)"; throw new Error("Unavailable"); });
  assert.equal(h.gpus[0].unified, true); assert.equal(h.gpus[0].total, null);
  assert.equal(candidates(h)[0].assessment.memoryBudget, h.ramTotal * .7);
});
test("provisional starter reflects free shared memory and never turns unknown hybrid cache into a verified fit", () => {
  process.env.LLAMA_NGL = "99"; process.env.LLAMA_EXTRA_ARGS = "";
  const models = candidates(); assert.equal(suggestedStarter(models), "qwen36-35b"); assert.ok(models.every(m => m.assessment.status === "caution" && m.assessment.kvBytes === null));
  assert.equal(suggestedStarter(candidates(hardware({ ramTotal: 32 * GiB, ramAvailable: 30 * GiB }))), "qwen38-27b");
  assert.equal(suggestedStarter(candidates(hardware({ ramAvailable: 8 * GiB }))), null);
  assert.equal(suggestedStarter(candidates(hardware({ ramTotal: 16 * GiB }))), null);
  assert.equal(suggestedStarter(candidates(hardware({ gpus: [] }))), null);
  assert.equal(suggestedStarter(candidates(hardware({ diskFree: GiB }))), null);
  assert.equal(suggestedStarter(candidates(hardware({ ramTotal: 8 * GiB, ramAvailable: 6 * GiB, gpus: [{ name: "Discrete", total: 48 * GiB, free: 46 * GiB, unified: false }] }))), null);
  process.env.LLAMA_EXTRA_ARGS = "--parallel 4"; assert.equal(suggestedStarter(models), null);
  process.env.LLAMA_EXTRA_ARGS = ""; process.env.LLAMA_NGL = "0"; assert.equal(suggestedStarter(models), null);
});
// What Get models marks in the shortlist (lib/client/starterPick.ts), as the list shows it: the model and the badge's words.
const marked = data => { const pick = starterPick(data); return pick && `${pick.id}: ${pick.label}`; };
// The shortlist as the server answers with it, each model with the status of its check, in the catalog's order.
const shortlist = (...statuses) => candidates().map((model, i) => ({ ...model, assessment: { ...model.assessment, status: statuses[i] },
  manifest: { repo: model.repo, revision: "c".repeat(40), files: [{ path: model.file, bytes: model.assessment.weightBytes }] } }));
test("Get models marks a complete fit Recommended: the server's pick among them, the first of them otherwise", () => {
  assert.equal(marked({ models: shortlist("fits", "fits"), suggestedId: "qwen36-35b" }), "qwen36-35b: Recommended");
  assert.equal(marked({ models: shortlist("fits", "fits"), suggestedId: null }), "qwen38-27b: Recommended");
  assert.equal(marked({ models: shortlist("caution", "fits"), suggestedId: null }), "qwen36-35b: Recommended");
  assert.equal(marked({ models: shortlist("fits", "not-recommended"), suggestedId: "qwen38-27b" }), "qwen38-27b: Recommended");
  // A build that could not be verified on Hugging Face has no manifest: there is nothing to review or download.
  const unverified = shortlist("fits", "fits").map((model, i) => i ? model : { ...model, manifest: null });
  assert.equal(marked({ models: unverified, suggestedId: null }), "qwen36-35b: Recommended");
  assert.equal(marked({ models: shortlist("not-recommended", "unknown"), suggestedId: null }), null);
  assert.equal(marked({ models: [], suggestedId: null }), null);
  assert.equal(marked(null), null, "nothing is marked before the list is read, or when reading it failed");
});
test("Get models marks the server's provisional starter while no check is a complete fit, and says that it is provisional", () => {
  // Up to 3.2.0 the list marked whatever the server named: "Recommended" on a complete fit, "Starter pick · verify fit"
  // otherwise. The redesign of 3.3.0 marked a complete fit only; the owner asked for the provisional pick back
  // (2026-12-19). From the server's rule to the list's words, on the computers of the test above.
  process.env.LLAMA_NGL = "99"; process.env.LLAMA_EXTRA_ARGS = "";
  const answer = models => ({ models, suggestedId: suggestedStarter(models) });
  assert.deepEqual(starterPick(answer(candidates())), { id: "qwen36-35b", confirmed: false, label: "Starter pick · verify fit" });
  assert.equal(marked(answer(candidates(hardware({ ramTotal: 32 * GiB, ramAvailable: 30 * GiB })))), "qwen38-27b: Starter pick · verify fit");
  // Occupied memory, a full disk, no GPU: the server names no model and the list marks none.
  for (const short of [{ ramAvailable: 8 * GiB }, { diskFree: GiB }, { gpus: [] }]) {
    const models = candidates(hardware(short)); assert.equal(suggestedStarter(models), null); assert.equal(marked(answer(models)), null);
  }
  // A complete fit is never called provisional, and comes before a model that is not one.
  assert.deepEqual(starterPick({ models: shortlist("fits", "caution"), suggestedId: "qwen38-27b" }), { id: "qwen38-27b", confirmed: true, label: "Recommended" });
  assert.equal(marked({ models: shortlist("fits", "caution"), suggestedId: "qwen36-35b" }), "qwen38-27b: Recommended");
  assert.equal(marked({ models: shortlist("caution", "caution"), suggestedId: "qwen36-35b" }), "qwen36-35b: Starter pick · verify fit");
  assert.equal(marked({ models: shortlist("caution", "caution"), suggestedId: null }), null);
  assert.equal(marked({ models: [] }), null, "an answer that names no model marks none");
});
test("the list shows the pick's own words on its badge, and says No confirmed fit above a provisional pick too", () => {
  // The app has no component harness here: what the list does with the pick is read at the source.
  const source = readFileSync(new URL("../app/ModelRecommendations.tsx", import.meta.url), "utf8");
  assert.match(source, /const pick = starterPick\(data\), preferred = pick\?\.id;/, "the marked model is the pick");
  assert.match(source, /suggested = preferred === entry\.id;/);
  assert.match(source, /\{suggested && <span className="sp-starter-badge">\{pick\?\.label\}<\/span>\}/, "the badge says the pick's words");
  assert.match(source, /<article className="sp-recommendation" data-preferred=\{suggested \|\| undefined\}/, "the pick's card has the accent edge");
  assert.match(source, /className=\{suggested \? "sp-lm-primary" : "sp-lm-quiet"\}/, "the pick's Review download is the primary button");
  assert.match(source, /\{data && !pick\?\.confirmed && <p role="status" className="sp-modal-note">No confirmed fit\. /);
});
test("metadata is pinned and cached, hardware is recomputed, and recommendation browsing starts no downloads", async () => {
  const f = await fixture(); const first = await recommendedModels();
  assert.equal(first.models.length, 2); assert.ok(first.models.every(m => m.manifest.revision === f.revision && m.assessment.status !== "fits"));
  assert.equal(first.models[0].assessment.downloadBytes, 16 * GiB, "the pinned image component is included in disk and memory planning");
  assert.equal(first.models[0].assessment.imageComponent.bytes, GiB);
  assert.equal(f.requests.length, 4); assert.ok(f.requests.every(r => r.method === "GET")); assert.equal(listDownloads().length, 0);
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve(hardware({ ramTotal: 8 * GiB })) };
  const second = await recommendedModels(); assert.equal(f.requests.length, 4); assert.equal(second.suggestedId, null); assert.ok(second.models.every(m => m.assessment.status === "not-recommended"));
  const response = await GET(new Request("http://localhost/api/model-recommendations")); assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
});
test("one unavailable or missing build stays visible without hiding the other model or guessing a file", async () => {
  await fixture("partial"); const partial = await recommendedModels();
  assert.ok(partial.models[0].assessment); assert.equal(partial.models[1].manifest, null); assert.ok(partial.models[1].error);
  await fixture("missing"); const missing = await recommendedModels(); assert.ok(missing.models.every(m => m.manifest === null && m.assessment === null && m.error)); assert.equal(missing.suggestedId, null);
});
test("offline catalog failures are short-cached and do not claim old sizes or fit", async () => {
  const f = await fixture("offline"); const data = await recommendedModels(); assert.equal(data.models.length, 2); assert.equal(data.suggestedId, null); assert.ok(data.models.every(m => !m.assessment));
  await recommendedModels(); assert.equal(f.requests.length, 2); assert.equal(listDownloads().length, 0);
});
test("concurrent callers share metadata; cancelling one caller preserves the other's request", async () => {
  const f = await fixture("delayed"), controller = new AbortController();
  const first = recommendedModels(controller.signal); const rejected = assert.rejects(first, /cancelled/); const second = recommendedModels();
  for (let i = 0; i < 100 && f.releases.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.releases.length, 2); controller.abort(new Error("cancelled")); await rejected;
  f.releases.forEach(resolve => resolve()); const result = await second; assert.ok(result.models.every(m => m.assessment));
  assert.equal(f.requests.filter(r => r.url.startsWith("/api/models/")).length, 2); assert.equal(listDownloads().length, 0);
});
