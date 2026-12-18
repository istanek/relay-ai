import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { listLocalModels, type LocalModel } from "../models/localModels";
import { ensureLlamaRuntime, installedRuntime, llamaExecutable } from "../models/nativeRuntime";
import { harnessSettings, jevEnabled } from "../storage/harnessSettings";
import { log } from "../platform/log";
import { registerManagedJev } from "./jevManaged";

/**
 * The decision model the app runs itself for Jev (the owner's word of 2026-12-18: "Myslel jsem ze v local models nam
 * umozni uz rovnou stahnout a pustit decision model stejne jako to mame s normalnim modelem").
 *
 * A decision model is a GGUF whose header names a decision type (ModelMemoryMetadata.decisionType), for example NVIDIA
 * Nemotron 3.5 Decision. It answers questions about a state at /v1/systemone and cannot chat. It is downloaded or
 * imported like any model and listed in Local models, where its row has Run and Stop instead of Load.
 *
 * - **Its own process.** A second llama-server beside the chat model's, never that server's state or port
 *   (lib/models/localModels.ts keeps one chat server and its port is the user's setting). It listens on a free port
 *   of this computer only. The flags are the ones the model was measured with on 2026-12-15 (28 of 30 on Jev's
 *   labelled set): every layer on the GPU, flash attention, and a context and batch of 32,768 tokens, because the
 *   model is not causal and reads a question's whole prompt in one batch.
 * - **When it runs.** When the user presses Run; when Jev is on, its service is "This computer" and no address is
 *   given, once after the app starts; and when a question arrives and it is not running. It stops after ten minutes
 *   without a question, at Stop and when the app quits.
 * - **A question while it loads** waits for it within the question's own time (managedJevAddress). When it is not
 *   ready by then, or cannot start at all (no decision model, a llama.cpp that does not know the model, not enough
 *   memory), the question is one the local service did not answer, and lib/review/typesafe.ts does what the owner
 *   decided for that on 2026-12-16: TypeSafe answers when its key is set, and Jev is unavailable without one.
 * - **What is checked.** After the start the server must say it is ready (/health) and list the model under its
 *   name, and where it says what it puts out, that must include decisions: an older llama.cpp loads such a file as a
 *   text model or refuses it.
 *
 * Not done here: no memory check before a start (the chat model's Load has none either; the download shows the fit),
 * and nothing remembers across restarts which of several decision models was last run.
 */
const FLAGS = ["-ngl", "99", "-fa", "on", "-c", "32768", "-b", "32768", "-ub", "32768", "-np", "1"];
/** How long a start may take, and how long the server stays without a question. */
const loadMs = () => Number(process.env.JEV_LOCAL_LOAD_TIMEOUT_MS ?? 180_000), idleMs = () => Number(process.env.JEV_LOCAL_IDLE_MS ?? 600_000);
const NOT_A_DECISION_MODEL = "That file is not a decision model in a configured model folder.";
const OLD_BUILD = "This engine (llama.cpp) does not serve this decision model. "
  + "Update the engine in Local models > Get models > Advanced, then run the model again.";
/**
 * The first official llama.cpp build that knows a decision type, where that is known. The owner's own engine, b12987,
 * answered "unsupported decision model type: nvidia-nemotron-decision" on 2026-12-18; b13335 serves it.
 */
const NEEDS_BUILD: Record<string, number> = { "nvidia-nemotron-decision": 13335 };
/** The colour codes llama-server writes into its log lines. */
const COLOUR = /\u001b\[[0-9;]*m/g;

type DecisionState = { pid: number | null; file: string | null; port: number | null; alias: string; starting: Promise<string> | null; error: string | null;
  used: number; stop?: AbortController; warmed?: boolean; found?: { at: number; models: LocalModel[] } };
const shared = globalThis as typeof globalThis & { sparkDecisionServer?: DecisionState; __sparkChatStopDecisionModel?: () => Promise<unknown> };
const state = () => (shared.sparkDecisionServer ??= { pid: null, file: null, port: null, alias: "", starting: null, error: null, used: 0 });

export type DecisionServerState = { running: boolean; starting: boolean; file: string | null; model: string; url: string; error: string | null;
  models: { file: string; name: string; bytes: number }[] };

function isAlive(pid: number | null): boolean {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
const running = () => { const current = state(); return Boolean(current.port && isAlive(current.pid) && !current.starting); };
const address = () => `http://127.0.0.1:${state().port}/v1`;

/** The decision models among the local files. The folders are read again at most every thirty seconds unless asked. */
export function decisionModels(fresh = false): LocalModel[] {
  const current = state();
  const stale = fresh || !current.found || Date.now() - current.found.at > 30_000;
  if (stale) current.found = { at: Date.now(), models: listLocalModels().filter(model => model.decision) };
  return current.found!.models;
}

export function decisionServerState(fresh = false): DecisionServerState {
  const current = state(), on = running();
  // The file is named while it runs or starts, and after a start that failed, so that its row can say why.
  const active = on || Boolean(current.starting);
  return { running: on, starting: Boolean(current.starting), file: active || current.error ? current.file : null, model: active ? current.alias : "",
    url: on ? address() : "", error: current.error, models: decisionModels(fresh).map(({ file, name, bytes }) => ({ file, name, bytes })) };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const at = probe.address();
      probe.close(() => typeof at === "object" && at ? resolve(at.port) : reject(new Error("No free port.")));
    });
  });
}

/**
 * What the server lists once it is ready: its model's name, and what that model puts out when the server says so.
 * llama-server answers its model list while the model is still loading and every question with 503 until then, so
 * the list alone would call it ready too early: /health is asked first and must be 200. A server without that route
 * (404) is taken by its list, as before.
 */
async function listed(port: number, signal: AbortSignal): Promise<{ id: string; outputs?: string[] } | null> {
  try {
    const within = () => AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: within() });
    if (!health.ok && health.status !== 404) return null;
    const answer = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: within() });
    if (!answer.ok) return null;
    const first = ((await answer.json()) as { data?: { id?: unknown; architecture?: { output_modalities?: unknown } }[] }).data?.[0];
    const outputs = first?.architecture?.output_modalities;
    return typeof first?.id === "string" ? { id: first.id, ...(Array.isArray(outputs) ? { outputs: outputs.map(String) } : {}) } : null;
  } catch { return null; }
}

async function launch(model: LocalModel): Promise<string> {
  const current = state(), stop = new AbortController();
  let exe = model.server;
  if (!existsSync(exe)) {
    if (exe !== llamaExecutable()) throw new Error(`The model's runtime is missing at ${exe}. Set up llama.cpp in Local models, then run the model again.`);
    exe = await ensureLlamaRuntime(stop.signal);
  }
  // An engine the app installed says which build it is: one too old for this model's type is not started at all.
  const engine = exe === llamaExecutable() ? installedRuntime() : null, build = Number(engine?.release.replace(/^b/, "")) || 0;
  const needs = NEEDS_BUILD[model.decision ?? ""];
  if (needs && build && build < needs) throw new Error(`${OLD_BUILD} The engine in use is ${engine!.release}; this model needs b${needs} or newer.`);
  const port = await freePort();
  const child = spawn(exe, ["--model", model.file, "--alias", model.name, "--host", "127.0.0.1", "--port", String(port), ...FLAGS],
    { detached: false, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let said = "", exited = false;
  child.stderr?.on("data", chunk => { said = (said + String(chunk).replace(COLOUR, "")).slice(-2000); });
  child.once("error", () => { exited = true; });
  child.once("exit", () => { exited = true; if (state().pid === child.pid) Object.assign(state(), { pid: null, port: null }); });
  Object.assign(current, { pid: child.pid ?? null, file: model.file, port, alias: model.name, stop, error: null });
  log("info", "jev.local_server", { state: "starting", model: model.name, port });
  const fail = (message: string): never => { try { if (child.pid) process.kill(child.pid); } catch { /* Already gone. */ } throw new Error(message); };
  const deadline = Date.now() + loadMs();
  for (;;) {
    if (stop.signal.aborted) fail("The decision model was stopped while it was starting.");
    if (exited) {
      if (/unsupported decision model type/i.test(said)) fail(OLD_BUILD);
      const last = said.trim().split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 300);
      fail(`llama-server could not start the decision model${last ? ` (${last})` : ""}. It needs llama.cpp b13335 or newer and enough free memory.`);
    }
    const answer = await listed(port, stop.signal);
    if (answer?.id === model.name) {
      if (answer.outputs && !answer.outputs.includes("decisions")) fail(OLD_BUILD);
      break;
    }
    if (Date.now() > deadline) fail("The decision model did not answer in time. Check free memory, then run it again.");
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  current.used = Date.now();
  log("info", "jev.local_server", { state: "running", model: model.name, port });
  return address();
}

/** Starts the decision model `file`, or the installed one when none is named. A start under way is joined, not doubled. */
export function startDecisionServer(file?: string): Promise<string> {
  const current = state();
  if (current.starting && (!file || file === current.file)) return current.starting;
  if (running() && (!file || file === current.file)) { current.used = Date.now(); return Promise.resolve(address()); }
  const begin = async () => {
    if (current.starting || running()) await stopDecisionServer();
    const models = decisionModels(true), model = file ? models.find(item => item.file === file) : models[0];
    if (!model) throw new Error(file ? NOT_A_DECISION_MODEL : "No decision model is installed. Get one in Local models.");
    return launch(model);
  };
  const started = begin().catch(error => {
    current.error = error instanceof Error ? error.message : String(error);
    Object.assign(current, { pid: null, port: null });
    log("warn", "jev.local_server", { state: "failed", reason: current.error.slice(0, 300) });
    throw error;
  }).finally(() => { if (current.starting === started) current.starting = null; });
  current.starting = started;
  // A start nobody waits for must not become an unhandled rejection; its error is kept in the state.
  started.catch(() => {});
  return started;
}

export async function stopDecisionServer(): Promise<{ stopped: boolean }> {
  const current = state(), pid = current.pid;
  current.stop?.abort();
  if (current.starting) await current.starting.catch(() => {});
  if (!isAlive(pid)) { Object.assign(current, { pid: null, port: null }); return { stopped: false }; }
  try { process.kill(pid!); } catch { /* Already gone. */ }
  const deadline = Date.now() + Math.min(30_000, Math.max(10, Number(process.env.LLAMA_STOP_TIMEOUT_MS ?? 10_000)));
  while (isAlive(pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  Object.assign(current, { pid: null, port: null });
  log("info", "jev.local_server", { state: "stopped" });
  return { stopped: true };
}

/** The address for one question: the running server's at once, otherwise a start that is waited for up to `waitMs`. */
async function addressFor(waitMs: number, signal?: AbortSignal): Promise<string> {
  const current = state();
  if (running()) { current.used = Date.now(); return address(); }
  if (!current.starting && !decisionModels().length) return "";
  const start = startDecisionServer();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<string>(resolve => {
    timer = setTimeout(() => resolve(""), Math.max(0, waitMs));
    signal?.addEventListener("abort", () => resolve(""), { once: true });
  });
  try { return await Promise.race([start.catch(() => ""), waited]); } finally { clearTimeout(timer); }
}

/** Whether the settings ask for the app's own decision model: Jev on, its service this computer, no address given. */
function wanted(): boolean {
  const settings = harnessSettings();
  return settings.jevService === "local" && !settings.jevLocalUrl.trim() && (["start", "assist", "review"] as const).some(part => jevEnabled(part, settings));
}

/**
 * The scheduler's part, on every tick: once after the app starts the server is warmed when the settings ask for it,
 * and a server no question has reached for ten minutes is stopped. Neither is waited for.
 */
export function keepDecisionServer(now = Date.now()) {
  const current = state();
  if (!current.warmed) {
    current.warmed = true;
    try { if (wanted() && decisionModels().length) void startDecisionServer().catch(() => {}); } catch { /* A profile that cannot be read warms nothing. */ }
    return;
  }
  if (running() && now - current.used > idleMs()) void stopDecisionServer().catch(() => {});
}

shared.__sparkChatStopDecisionModel = stopDecisionServer;
registerManagedJev({ available: () => decisionModels().length > 0, address: addressFor });
