import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { listLocalModels, type LocalModel } from "../models/localModels";
import { ensureLlamaRuntime, installedRuntime, llamaExecutable } from "../models/nativeRuntime";
import { endProcess, isAlive } from "../models/serverProcess";
import { gpuMemoryNow } from "../models/modelHardware";
import { runtimeOverhead } from "../models/modelFit";
import { harnessSettings, jevEnabled } from "../storage/harnessSettings";
import { log } from "../platform/log";
import { registerManagedJev } from "./jevManaged";
import { LOCAL_WHOLE_CONTEXT } from "./jevLocalLimit";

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
 *   model is not causal and reads a question's whole prompt in one batch. Where the GPU has no room for that, the
 *   context and batch are 16,384 or 8,192 tokens (see "By the GPU's memory").
 * - **When it runs.** When the user presses Run; when Jev is on, its service is "This computer" and no address is
 *   given, once after the app starts; and when a question arrives and it is not running. It stops after ten minutes
 *   without a question it takes, at Stop and when the app quits.
 * - **A question while it loads** waits for it within the question's own time (managedJevAddress). When it is not
 *   ready by then, or cannot start at all (no decision model, a llama.cpp that does not know the model, not enough
 *   memory), the question is one the local service did not answer, and lib/review/typesafe.ts does what the owner
 *   decided for that on 2026-12-16: TypeSafe answers when its key is set, and Jev is unavailable without one.
 * - **What is checked.** After the start the server must say it is ready (/health) and list the model under its
 *   name, and where it says what it puts out, that must include decisions: an older llama.cpp loads such a file as a
 *   text model or refuses it.
 * - **One process, and never one the app has lost.** The state keeps a server's process id until that process is
 *   known to have ended: by its exit, or by a stop that told it to end and then saw it gone, which is the chat
 *   model's own confirmation (lib/models/serverProcess.ts). A stop reaches a start wherever it waits, for the engine,
 *   for a port or for the model to load: the means of stopping is made before the start's first wait and looked at
 *   once more right before the spawn, and the stop reads the process id only after the start has settled. A process
 *   that is still alive when the wait is over stays in the state: Stop says so and can be pressed again, and Run
 *   starts nothing beside it, because two servers would each hold the model in the GPU's memory. A start that waited
 *   for a stop which then failed is not begun. It is one start for all who asked for it, and each of them is
 *   answered by what it asked for. One that named a model, as Run does, is given the server that is still there
 *   when it serves that model and is refused otherwise, also when it had joined a start that a question began. One
 *   that named no model, as a question does, is given that server whatever its model: it serves, and the next
 *   question would be given it too. That holds also when a Run that is refused had joined the question's start or
 *   taken its place.
 * - **The engine's setup.** A start that finds no llama.cpp waits for its setup (lib/models/nativeRuntime.ts). A stop
 *   ends that wait. When the start itself began the setup, the stop cancels the setup too, as the chat model's Stop
 *   does for a Load, and whoever else waited for it, Set up llama.cpp or a download, is told that it was cancelled.
 *   A setup that was under way before the start goes on.
 * - **What the state says.** Whether the server serves is one thing and whether its process is still there is
 *   another. A server that is being stopped is not one to send a question to, and the state says `stopping` for it
 *   and names its file until the process is gone, so that its row shows what is being done whoever asked for it. A
 *   start names its model from its first moment, before the engine is there and before anything is spawned, also
 *   when no model was named and it chose one: the row shows Starting… and a Run of that model joins the start
 *   instead of ending it. A model's file counts as in use while a start for it is under way or the process spawned
 *   for it has not been seen to end (decisionModelInUse): it is not deleted under a server that has it open or is
 *   about to open it.
 * - **Why a start or a stop failed** is kept in the state as two things, because they are about two things and may
 *   hold at once. Why the last start failed is kept with the model that was to run, not the one whose server
 *   happened to be there, and ends when the next start or stop begins. That a stop which was asked for, by Stop, by
 *   the idle stop or by the quit, did not end the server is kept with that server's process for as long as that
 *   process is there, and is said while the server serves, on the row of its model, where Stop can be pressed
 *   again. A stop that is the first step of a start is that start's to speak of and says nothing of the server. What
 *   is about a server ends when that server has ended, since nothing is then left of what it says. A stop that fails
 *   answers only after the start that waited for it has been dealt with, so the state read on its answer names no
 *   start that is already over.
 * - **Nothing is started once the app quits.** The quit closes this module before it stops the server. A run that is
 *   still winding down may ask Jev while the server's process ends, or after it: that question gets no address, and
 *   neither Run nor the warm start begins anything. A server started then would be the child of an app that is
 *   exiting, and on Windows a child does not end with its parent: it would keep the model in the GPU's memory and
 *   the next launch of the app would start a second one beside it.
 *
 * - **After a start that failed** a question begins no new one for five minutes (launched): it is one the local service
 *   did not answer. Run starts the model at any time.
 * - **By the GPU's memory.** The model runs beside the chat model whenever both have room. With the app's own engine
 *   for NVIDIA the GPU's free memory is asked before every start, and the model is started with the largest context
 *   and batch that memory has room for: 32,768 tokens, else 16,384, else 8,192 (roomFor; the owner's word of
 *   2026-12-20). Nemotron 3.5 Decision 8B was measured to take 17.7, 10.6 and 7.5 GiB with them. Where there is no
 *   room for the smallest, a start that a question or the app began spawns nothing and says how much is missing, and
 *   Run starts the model with the smallest all the same. The context is the largest
 *   question the server takes, the state and one question: a request with a larger one is not sent to it
 *   (lib/review/typesafe.ts) and is one the local service did not answer. A type that was not measured has one
 *   context, the whole one, and a low guess of what it takes. A start that passes may still end for memory; a server that
 *   ended that way says so, in the words of the driver's error and not of the place where ggml gave up (lastWords).
 *
 * Not done here: a server that was started with a smaller context keeps it when memory comes free, until it is
 * stopped, by Stop or by ten minutes without a question it takes, and the question that starts it again waits for
 * its model to load also when it is then too large for the context the memory still allows; a start that ran out of
 * memory is not tried with
 * the next smaller context, so the start after it makes the same choice from the same free memory; the model's row
 * does not show the context; the chat model's Load keeps no memory free for the decision model; nothing remembers across restarts which
 * of several decision models was last run; and a server that does not end when told to is told again by the next
 * Stop or Run, never ended by other means.
 */
/**
 * The contexts a decision model is started with, largest first. The context is also the batch, and with it the
 * largest question the server takes: the model reads a question's whole prompt in one batch.
 */
const CONTEXTS = [LOCAL_WHOLE_CONTEXT, 16384, 8192];
const flags = (context: number) => ["-ngl", "99", "-fa", "on", "-c", String(context), "-b", String(context), "-ub", String(context), "-np", "1"];
/** How long a start may take, and how long the server stays without a question. */
const loadMs = () => Number(process.env.JEV_LOCAL_LOAD_TIMEOUT_MS ?? 180_000), idleMs = () => Number(process.env.JEV_LOCAL_IDLE_MS ?? 600_000);
/** How long after a start that failed a question begins no new one. */
const retryMs = () => Number(process.env.JEV_LOCAL_RETRY_MS ?? 300_000);
const NOT_A_DECISION_MODEL = "That file is not a decision model in a configured model folder.";
const OLD_BUILD = "This engine (llama.cpp) does not serve this decision model. "
  + "Update the engine in Local models > Advanced, then run the model again.";
const STOPPED = "The decision model was stopped while it was starting.";
/** What a stop says when its process is still alive after the wait. */
const NOT_STOPPED = "The decision model did not stop in time. Press Stop again.";
/** What a start says that would have put a second server beside one that did not end. */
const NOT_REPLACED = "The previous decision model server did not stop in time. A second one was not started; run the model again to retry.";
/** What a start says after the app has begun to quit. */
const CLOSING = "The decision model was not started, because the app is closing.";
/** What a start says whose server ended because the GPU had no memory for it, and what to do about it. */
const OUT_OF_MEMORY = "The GPU ran out of memory while the decision model was starting";
const FREE_THE_GPU = "Unload the chat model or close another program that uses the GPU, then run the decision model again.";
/** What a start that found no room says: Run is the user's own word and starts the model all the same (launch). */
const OR_RUN = "Unload the chat model or close another program that uses the GPU. Run starts it all the same, "
  + "and it then takes the computer's memory where the GPU's is short.";
/**
 * The first official llama.cpp build that knows a decision type, where that is known. The owner's own engine, b12987,
 * answered "unsupported decision model type: nvidia-nemotron-decision" on 2026-12-18; b13335 serves it.
 */
const NEEDS_BUILD: Record<string, number> = { "nvidia-nemotron-decision": 13335 };
/**
 * What a decision model takes of the GPU's memory beside its file, by decision type and by the context and batch it
 * is started with, where that was measured. NVIDIA Nemotron 3.5 Decision 8B Q4_K_M, a file of 4.84 GiB, was started
 * three times on the owner's GPU on 2026-12-20 (b13465, nvidia-smi before each start and after the server was ready):
 * with 32,768 tokens it took 17.72 GiB, with 16,384 tokens 10.64 and with 8,192 tokens 7.53, which is 12.88, 5.80 and
 * 2.69 GiB beside the file. That part is asked for by the context and the batch and by the model's width, not by how
 * its weights are quantized. The server's own account of the smaller two: 4,662 MiB of weights each, a key/value
 * cache of 2,176 and 1,088 MiB, and a compute buffer of 3,968 and 1,856 MiB. Each figure is one start on one
 * computer. They are rounded up to the next tenth of a GiB, 5.80 to 5.9, so that a context which is chosen has a
 * little room beyond what was measured: 20, 100 and 10 MiB.
 *
 * Why the app asks nvidia-smi and leaves it to no check of the engine's: at each of those starts llama.cpp's own
 * fit counted 100,815 MiB on this GPU, of which nvidia-smi reports 73,728, and 100,613 of them free, also while
 * another server held 18 GiB.
 */
const BESIDE_THE_FILE: Record<string, Record<number, number>> = {
  "nvidia-nemotron-decision": { 32768: 12.9 * 1024 ** 3, 16384: 5.9 * 1024 ** 3, 8192: 2.7 * 1024 ** 3 } };
/**
 * What a review's detail says of a start that failed (managedJevWhy): which kind of failure it was, in words of this
 * module, and never the reason itself. The reason can hold a path of this computer, the engine that is missing or a
 * file llama-server named in its last words, and a review's detail travels with the chat's later requests to its
 * model, which may be elsewhere. A pattern that took the paths out of the reason missed those with a space in them
 * (e2725d51). The reason stays where it was before: on the model's row and in the log.
 */
const NO_ROOM_BRIEF = "The GPU has no room for the decision model.";
const START_FAILED_BRIEF = "The decision model could not be started; its row in Local models says why.";
/** The colour codes llama-server writes into its log lines. */
const COLOUR = /\u001b\[[0-9;]*m/g;

/**
 * Why a start failed. `file` is the model that was to run, and `server` the process, when it failed because that
 * server did not end. `room`: it was not begun because the GPU had no room (NoRoom).
 */
type Reason = { file: string; text: string; server?: number; room?: boolean };
/**
 * `pid` is the process this module spawned, kept until that process is known to have ended. `port` is set while that
 * server is meant to serve: a server that failed its start has a process id and no port until it is gone. `file` and
 * `alias` are the model that process was spawned for, and `context` the tokens of context and batch it was spawned
 * with. `starting` is the start under way and `target` the model it
 * is for, from its first moment, when it may have no process yet or the process of the server before it. `named`
 * says that one who asked for that start named its model, as Run does; a question and the warm start name none.
 * `stop` cancels the start under way and exists from before that start's first wait; `stopping` is the stop under
 * way. `closed` is set when the app quits, and stays: nothing is started after it. `reason` is why the last start
 * failed, for as long as that holds (keepReason), and `unstopped` the process that a stop which was asked for could
 * not end, until that process has ended (stopDecisionServer). `retryAt` is the time before which a question begins
 * no start, after one that failed (launched).
 */
type DecisionState = { pid: number | null; file: string | null; port: number | null; alias: string; context?: number; starting: Promise<string> | null;
  target?: string; named?: boolean; reason: Reason | null; unstopped?: number; retryAt?: number; used: number; stop?: AbortController;
  stopping?: Promise<{ stopped: boolean }>; closed?: boolean; warmed?: boolean; found?: { at: number; models: LocalModel[] } };
const shared = globalThis as typeof globalThis & { sparkDecisionServer?: DecisionState; __sparkChatStopDecisionModel?: () => Promise<unknown> };
const state = () => (shared.sparkDecisionServer ??= { pid: null, file: null, port: null, alias: "", starting: null, reason: null, used: 0 });

/**
 * What the row in Local models and the routes read. `running` is a server that serves: questions go to `url`.
 * `stopping` is a stop under way whose process is still there. `file` is the one model this is about: the server's
 * while it serves or is being stopped, also when the start of another model already waits for its end; else the model
 * that is being started; else the one a reason is about. `error` is why the last start failed, while that holds, and
 * `errorFile` the model that was to run, which is not `file` while another model's server is the one that is there.
 * `stopError` says, of the server that serves, that a stop which was asked for did not end it. It is about `file`,
 * and it is apart from `error` because both may hold at once: a start that failed with that stop or after it says
 * its own, on its own row, and leaves this standing. `context` is the largest question the server that serves takes,
 * in tokens: the context it was started with (roomFor).
 */
export type DecisionServerState = { running: boolean; starting: boolean; stopping: boolean; file: string | null; model: string; url: string;
  context: number | null; error: string | null; errorFile: string | null; stopError: string | null;
  models: { file: string; name: string; bytes: number }[] };

/**
 * Whether the process in the state serves. A server that is being stopped is not one to send a question to; when the
 * stop fails it serves again, which it does. A start that has not spawned yet finds the server before it this way.
 */
const serves = () => {
  const current = state();
  return Boolean(current.port && isAlive(current.pid) && !current.stopping);
};
/** A server that serves with no start under way: a start's own process has a port from its spawn, while its model still loads. */
const running = () => serves() && !state().starting;
const address = () => `http://127.0.0.1:${state().port}/v1`;
/**
 * The address of the server that answers one who asked for the model `file`, or for any model when none is named, as
 * a question and the warm start name none: a model that runs is not started again. "" when no such server serves,
 * and once the app has begun to quit. A start asks this about the server before it (`before`), after its wait for a
 * stop that failed: it has spawned nothing itself, so the process in the state is that server, which counts although
 * a start is under way.
 */
function serverFor(file?: string | null, before = false): string {
  const current = state();
  if (current.closed || !(before ? serves() : running()) || (file && file !== current.file)) return "";
  current.used = Date.now();
  return address();
}

/** A stop, or a start that waited for one, that failed because a server's process had not ended. `server` is that process. */
/** A start that was not begun because the GPU's free memory had no room for the model (roomFor). */
class NoRoom extends Error {}

class NotEnded extends Error {
  server: number;
  constructor(message: string, server: number) { super(message); this.server = server; }
}

/**
 * Keeps why a start failed, for the row of the model `file` that was to run. One reason is kept, the last: it ends
 * when the next start or stop begins. A reason about a server that did not end names that server's process
 * (`server`) and ends with it (ended). A failure that is about no model is in the log alone and leaves the reason
 * that is kept.
 */
function keepReason(file: string | null | undefined, text: string, server?: number, room = false) {
  if (file) state().reason = { file, text, ...(server ? { server } : {}), ...(room ? { room } : {}) };
}

/**
 * The process `pid` is known to have ended, by its exit or by a stop that saw it gone: the state forgets it, and
 * what was said about that server has ended with it, by a start or of a stop.
 */
function ended(pid: number | null | undefined) {
  const current = state();
  if (current.pid === pid) Object.assign(current, { pid: null, port: null });
  if (pid && current.reason?.server === pid) current.reason = null;
  if (pid && current.unstopped === pid) current.unstopped = undefined;
}

/** The decision models among the local files. The folders are read again at most every thirty seconds unless asked. */
export function decisionModels(fresh = false): LocalModel[] {
  const current = state();
  const stale = fresh || !current.found || Date.now() - current.found.at > 30_000;
  if (stale) current.found = { at: Date.now(), models: listLocalModels().filter(model => model.decision) };
  return current.found!.models;
}

export function decisionServerState(fresh = false): DecisionServerState {
  const current = state(), on = running(), starting = Boolean(current.starting);
  // A stop that only waits for a start which has spawned nothing yet has no process to show for itself.
  const stopping = Boolean(current.stopping) && isAlive(current.pid);
  const reason = current.reason, about = on || stopping ? current.file : starting ? current.target ?? null : reason?.file ?? null;
  // The name the server lists the model under is known once a process was spawned for it.
  const model = on || stopping || (starting && about === current.file) ? current.alias : "";
  // That a stop did not end the server is said while that server serves: its row then has the Stop to press again,
  // and not while it is being stopped or replaced.
  const stopError = on && current.unstopped === current.pid ? NOT_STOPPED : null;
  return { running: on, starting, stopping, file: about, model, url: on ? address() : "", context: on ? current.context ?? null : null,
    error: reason?.text ?? null,
    errorFile: reason?.file ?? null, stopError, models: decisionModels(fresh).map(({ file, name, bytes }) => ({ file, name, bytes })) };
}

/**
 * Whether a server of the app's has the model `file` open or is about to open it: the process spawned for it has
 * not been seen to end, whether it serves, is being stopped, or failed its start and was told to end; or a start
 * for it is under way, from that start's first moment.
 */
export function decisionModelInUse(file: string): boolean {
  const current = state();
  return (current.file === file && isAlive(current.pid)) || (Boolean(current.starting) && current.target === file);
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

/**
 * What a server that ended said last. On an error of the GPU ggml ends with a line that says only where it gave up
 * (ggml_abort: "…\ggml-cuda.cu:115: CUDA error"), and the error itself stands three lines above it (ggml_cuda_error:
 * "CUDA error: out of memory", then the device and the statement). For such an end the line that names the error is
 * passed on, without the log's own prefix. On 2026-12-20 the owner's log kept the last line alone, which could not
 * tell a GPU without memory from any other failure of the driver.
 */
function lastWords(said: string): string | undefined {
  const lines = said.split(/\r?\n/).map(line => line.trim()).filter(Boolean), last = lines.at(-1);
  const gaveUp = last?.match(/:\d+: (\w+ error)$/)?.[1];
  const named = gaveUp ? [...lines].reverse().find(line => line.includes(`${gaveUp}: `)) : undefined;
  return (named ? named.slice(named.indexOf(`${gaveUp}: `)) : last)?.slice(0, 300);
}

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
/**
 * The context `model` is started with: the largest the GPU's free memory has room for, or the whole one when that
 * memory is not known. `short` instead when there is room for none: why the model is not started (the owner's words of
 * 2026-12-20: the model is started by memory, beside a chat model whenever both have room, and with the largest
 * context that fits).
 *
 * The model goes into the GPU's memory whole, so it needs its file and the runtime's buffers beside it: what its
 * type was measured to take with each context (BESIDE_THE_FILE). A type that was not measured has the allowance a chat
 * model's fit plans with (runtimeOverhead), which is on the low side, and is started with the whole context or not at
 * all: what a smaller one would save it is not known. A start that passes may still end for memory, and then says so
 * (OUT_OF_MEMORY).
 *
 * A start that does not pass is not tried when a question or the app itself began it, although it might have run:
 * where the GPU's own memory is short, Windows lets a model take the computer's memory in its place. That is how the
 * model ran with the whole context beside a 95B chat model on 2026-12-20, whose files alone left it 14 GiB of the 18
 * it takes, and how one start there failed after 144 s with the app not responding for 37 s of them. Run is the
 * user's own word: it starts the model there with the smallest context its type is known to run with (`least`: the
 * whole one for a type that was not measured), as 3.3.0 started it with the whole one, so that a GPU which never has
 * the room, one of 8 GiB with a desktop on it, can run the model. That word is for the one start: after the idle stop
 * or the app's next start nothing starts the model there until Run is pressed again. Several GPUs count together,
 * because llama.cpp splits a model's layers across them.
 */
function roomFor(model: LocalModel, gpus: Awaited<ReturnType<typeof gpuMemoryNow>>): { context: number } | { short: string; least: number } {
  const whole = CONTEXTS[0], measured = BESIDE_THE_FILE[model.decision ?? ""];
  if (!gpus.length || gpus.some(gpu => gpu.free === null)) return { context: whole };
  const free = gpus.reduce((sum, gpu) => sum + gpu.free!, 0), sizes = measured ? CONTEXTS : [whole];
  const wanted = (context: number) => model.bytes + (measured?.[context] ?? runtimeOverhead(model.bytes));
  const context = sizes.find(size => free >= wanted(size));
  return context ? { context }
    : { short: `The decision model was not started: it needs at least ${gib(wanted(sizes.at(-1)!))} of GPU memory and ${gib(free)} is free. ${OR_RUN}`,
      least: sizes.at(-1)! };
}

/** Spawns the server for `model` and waits until it serves. `signal` is the start's means of stopping (startDecisionServer). */
async function launch(model: LocalModel, signal: AbortSignal): Promise<string> {
  const current = state();
  const stopped = () => { if (signal.aborted) throw new Error(STOPPED); };
  let exe = model.server;
  if (!existsSync(exe)) {
    if (exe !== llamaExecutable()) throw new Error(`The model's runtime is missing at ${exe}. Set up llama.cpp in Local models, then run the model again.`);
    // The engine's setup ends its wait at a stop in words of its own; what the row shows is this module's.
    exe = await ensureLlamaRuntime(signal).catch(error => { stopped(); throw error; });
  }
  // An engine the app installed says which build it is: one too old for this model's type is not started at all.
  const engine = exe === llamaExecutable() ? installedRuntime() : null, build = Number(engine?.release.replace(/^b/, "")) || 0;
  const needs = NEEDS_BUILD[model.decision ?? ""];
  if (needs && build && build < needs) throw new Error(`${OLD_BUILD} The engine in use is ${engine!.release}; this model needs b${needs} or newer.`);
  // The app's own engine for NVIDIA puts the whole model into the GPU's memory (-ngl 99): the context is the largest
  // that memory has room for, and where it is known to be short of the smallest nothing is spawned (roomFor). Another
  // engine's memory is not known to be the GPU's, and is not asked: it is started with the whole context, as before.
  let context = CONTEXTS[0];
  if (engine?.managed && engine.backend.startsWith("cuda")) {
    const room = roomFor(model, await gpuMemoryNow());
    stopped();
    // No room for the smallest context: refused, unless Run asked for this start, alone or with a question.
    if ("short" in room && !current.named) throw new NoRoom(room.short);
    context = "short" in room ? room.least : room.context;
    if ("short" in room) log("warn", "jev.local_server", { state: "no_room", model: model.name, context, reason: room.short.slice(0, 200) });
  }
  const port = await freePort();
  // A stop may have come during any wait above. Nothing is spawned for a start that was stopped: between this
  // look and the process id reaching the state below there is no wait in which a stop could miss the process.
  stopped();
  const child = spawn(exe, ["--model", model.file, "--alias", model.name, "--host", "127.0.0.1", "--port", String(port), ...flags(context)],
    { detached: false, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let said = "", exited = false;
  child.stderr?.on("data", chunk => { said = (said + String(chunk).replace(COLOUR, "")).slice(-2000); });
  child.once("error", () => { exited = true; });
  child.once("exit", () => { exited = true; ended(child.pid); });
  Object.assign(current, { pid: child.pid ?? null, file: model.file, port, alias: model.name, context });
  log("info", "jev.local_server", { state: "starting", model: model.name, port, context });
  // A server that fails its start is told to end and is not one that serves. Its process id stays in the state until
  // its end is known, by the exit above or by a stop that sees it gone, so that nothing is started beside it.
  const fail = (message: string): never => {
    try { if (child.pid) process.kill(child.pid); } catch { /* Already gone. */ }
    current.port = null;
    throw new Error(message);
  };
  const deadline = Date.now() + loadMs();
  for (;;) {
    if (signal.aborted) fail(STOPPED);
    if (exited) {
      if (/unsupported decision model type/i.test(said)) fail(OLD_BUILD);
      const last = lastWords(said);
      if (last && /out of memory/i.test(last)) fail(`${OUT_OF_MEMORY} (${last}). ${FREE_THE_GPU}`);
      fail(`llama-server could not start the decision model${last ? ` (${last})` : ""}. It needs llama.cpp b13335 or newer and enough free memory.`);
    }
    const answer = await listed(port, signal);
    if (answer?.id === model.name) {
      if (answer.outputs && !answer.outputs.includes("decisions")) fail(OLD_BUILD);
      break;
    }
    if (Date.now() > deadline) fail("The decision model did not answer in time. Check free memory, then run it again.");
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  current.used = Date.now();
  log("info", "jev.local_server", { state: "running", model: model.name, port, context });
  return address();
}

/**
 * What a start that reached its launch came to, for the questions that follow it. A server that could not be started
 * is not tried again with every question: one that fails for the GPU's memory takes minutes to fail and takes that
 * memory from the chat model meanwhile (144 s on 2026-12-20), and a task asks Jev every few seconds. For five minutes
 * after such a start a question begins none (addressFor) and is one the local service did not answer. Run starts the
 * model at any time, and a start that works ends the wait. A start that was told to stop did not fail.
 */
function launched(launch: Promise<string>, stop: AbortSignal): Promise<string> {
  const current = state();
  return launch.then(url => { current.retryAt = undefined; return url; }, error => {
    if (!stop.aborted) current.retryAt = Date.now() + retryMs();
    throw error;
  });
}

/**
 * Starts the decision model `file`, or the installed one when none is named. A start of that model that is under way
 * is joined, not doubled, unless it has been told to stop: that one is ending, and a new start waits for its end.
 * What ran or was starting before is stopped first and its end waited for; when its process does not end, nothing is
 * started. The start then says so to whoever named its model, unless the server that is still there serves that
 * model: that server is what was asked for, and the start is given it. Whoever named none is given the server that
 * is still there whatever its model (whateverServes). Once the app has begun to quit, every start is refused.
 */
export function startDecisionServer(file?: string): Promise<string> {
  const current = state();
  if (current.closed) { keepReason(file, CLOSING); return Promise.reject(new Error(CLOSING)); }
  if (current.starting && !current.stop?.signal.aborted && (!file || file === current.target)) {
    if (!file) return whateverServes(current.starting);
    // The start is one for all who asked for it, and from here on one of them named its model.
    current.named = true;
    return current.starting;
  }
  const there = serverFor(file);
  if (there) return Promise.resolve(there);
  // The earlier start is told to stop here, before this start's own means of stopping takes its place in the state.
  const earlier = current.starting || current.stopping || current.pid ? ending() : null;
  // Made before the first wait of this start, so that a stop reaches it wherever it waits.
  const stop = new AbortController();
  current.stop = stop;
  // A start that begins ends the reason of the start before it. Its own reason, should it fail, is about the model
  // it is for.
  current.reason = null;
  current.target = file;
  current.named = Boolean(file);
  const begin = async () => {
    // The model is chosen before this start's first wait, so that the state names it for as long as the start lasts.
    const models = decisionModels(true), model = file ? models.find(item => item.file === file) : models[0];
    current.target = model?.file ?? file;
    // Whether that stop ended the server is the stop's own word, so that the stop and this start say the same of it:
    // a start does not go on after a stop that failed, also when the process should end in the moment after. The
    // process the stop could not end is still named in the state.
    const failed = earlier ? await earlier.then(() => false, () => true) : false;
    if (stop.signal.aborted) throw new Error(STOPPED);
    if (failed) {
      // What is there is looked at once more, as before the wait: a server that serves the model this start is for,
      // or any model when nobody who asked named one, is what was asked for. Nothing failed, so no reason is kept.
      // Otherwise the start is refused, which is the answer to whoever named its model; whoever named none is given
      // the server that serves all the same (whateverServes).
      const still = serverFor(current.named ? current.target : null, true);
      if (still) return still;
      throw new NotEnded(NOT_REPLACED, current.pid!);
    }
    if (!model) throw new Error(file ? NOT_A_DECISION_MODEL : "No decision model is installed. Get one in Local models.");
    return launched(launch(model, stop.signal), stop.signal);
  };
  // Why a start failed is kept for the row of the model it was for, and says nothing about the server that was there
  // before it. A start that another one has replaced keeps no reason: what the rows show is its successor's.
  const started = begin().catch(error => {
    const reason = error instanceof Error ? error.message : String(error);
    if (current.starting === started) keepReason(current.target, reason, error instanceof NotEnded ? error.server : undefined, error instanceof NoRoom);
    log("warn", "jev.local_server", { state: "failed", reason: reason.slice(0, 300) });
    throw error;
  }).finally(() => {
    if (current.starting === started) Object.assign(current, { starting: null, target: undefined, named: undefined });
    if (current.stop === stop) current.stop = undefined;
  });
  current.starting = started;
  // A start nobody waits for must not become an unhandled rejection; why it failed is kept in the state.
  started.catch(() => {});
  return file ? started : whateverServes(started);
}

/**
 * What a caller that named no model, a question or the warm start, is answered by the start it waits for. Any
 * model's server answers such a caller, and the start is not its alone: a Run of the start's model may have joined
 * it, and the start is then refused beside a server of another model that did not end; or a Run of another model
 * may have taken its place and been refused there. So when the start brings no server, this caller is given the
 * server that serves at that moment, if one does, as a question would be that comes then. No other start is joined
 * or begun for it, and it is given nothing once the app has begun to quit.
 */
function whateverServes(start: Promise<string>): Promise<string> {
  const answer = start.catch(error => {
    const there = serverFor();
    if (!there) throw error;
    return there;
  });
  // Like the start itself, an answer nobody waits for must not become an unhandled rejection.
  answer.catch(() => {});
  return answer;
}

/**
 * Stops the server, a start under way included, and sees that its process has ended. `stopped` is true when a process
 * was ended and false when none was left to end. When the process is still alive after the wait it throws: the
 * process id stays in the state, the server counts as running again and is said not to have stopped, and a second
 * stop tells it once more. Stops asked for at the same time are one.
 */
export function stopDecisionServer(): Promise<{ stopped: boolean }> {
  const current = state();
  return ending().catch(async error => {
    // Said of the server for as long as its process is there, apart from why a start failed: a start that waited for
    // this stop says its own.
    if (error instanceof NotEnded) current.unstopped = error.server;
    // That start is not begun beside the server that is still there: it is refused, or given that server, without
    // another wait (startDecisionServer). The stop answers after it, so that whoever reads the state on this
    // answer finds no start in it that is already over.
    await current.starting?.catch(() => {});
    throw error;
  });
}

/**
 * The stop under way, begun here when there is none. It is what a stop that was asked for waits for
 * (stopDecisionServer), and what a start waits for before it puts a server in the place of what was there
 * (startDecisionServer).
 */
function ending(): Promise<{ stopped: boolean }> {
  const current = state();
  // The start under way is told at once, wherever it waits: it spawns nothing after this, or ends what it spawned.
  current.stop?.abort();
  if (current.stopping) return current.stopping;
  // A stop that begins ends the reason of the start before it.
  current.reason = null;
  return current.stopping = end().finally(() => { current.stopping = undefined; });
}

async function end(): Promise<{ stopped: boolean }> {
  const current = state();
  if (current.starting) await current.starting.catch(() => {});
  // Read only now: the start that was under way has settled, and the state names the process it spawned, if any.
  const pid = current.pid;
  if (!isAlive(pid)) { ended(pid); return { stopped: false }; }
  if (!(await endProcess(pid!))) {
    log("warn", "jev.local_server", { state: "not_stopped", pid });
    // Who asked for this stop says what it means: a stop that was asked for, that the server did not stop
    // (stopDecisionServer); a start, that nothing was started beside it (startDecisionServer).
    throw new NotEnded(NOT_STOPPED, pid!);
  }
  // The child's exit may have cleared the state already; this stop forgets only the process it saw end.
  ended(pid);
  log("info", "jev.local_server", { state: "stopped" });
  return { stopped: true };
}

/**
 * The address for one question: the running server's at once, otherwise a start that is waited for up to `waitMs`.
 * None once the app has begun to quit: the server is being ended, or was, and a start in its place is refused. None
 * either for a while after a start that failed, unless a start is under way, which is joined.
 */
async function addressFor(waitMs: number, signal?: AbortSignal): Promise<string> {
  const there = serverFor();
  if (there) return there;
  // Nothing to start, or a start that failed a short while ago (launched): a question begins none.
  if (!state().starting && (!decisionModels().length || Date.now() < (state().retryAt ?? 0))) return "";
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
 * and a server no question has reached for ten minutes is stopped. Neither is waited for. A tick that still comes
 * while the app quits does neither: the quit stops the server itself.
 */
export function keepDecisionServer(now = Date.now()) {
  const current = state();
  if (current.closed) return;
  if (!current.warmed) {
    current.warmed = true;
    try { if (wanted() && decisionModels().length) void startDecisionServer().catch(() => {}); } catch { /* A profile that cannot be read warms nothing. */ }
    return;
  }
  if (running() && now - current.used > idleMs()) void stopDecisionServer().catch(() => {});
}

// The app's quit (electron/main.js). The module is closed before the server is stopped, so that nothing is started
// while the stop waits for the process to end or after it. The quit waits for every such hook together, and one that
// rejected would end its wait for the others: a server that did not end is in the log, and the quit goes on.
shared.__sparkChatStopDecisionModel = () => {
  state().closed = true;
  return stopDecisionServer().catch(() => {});
};
registerManagedJev({ available: () => decisionModels().length > 0, address: addressFor, context: () => running() ? state().context ?? null : null,
  why: () => { const reason = state().reason; return reason ? reason.room ? NO_ROOM_BRIEF : START_FAILED_BRIEF : null; } });
