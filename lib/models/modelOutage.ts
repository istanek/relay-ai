import { log, errorCode } from "../platform/log";
import { boundedNumber, combinedSignal, wait } from "../platform/limits";
import { ModelEndpointError, type ModelOutage } from "./modelEndpointError";

/**
 * A model server that is not there for a while, in the middle of a run. An adapter tries a request three times within a
 * second (provider.ts, anthropicChat.ts, ollamaChat.ts), which covers a hiccup. A network that changes, a laptop that
 * wakes up, a server that restarts or a gateway that is redeployed takes longer, and the run ended as failed with its
 * work half done and waited for the user's Continue: a name that could not be looked up for a moment was enough. A run
 * that has done something therefore waits for the server, says so in the chat, and goes on where it was. No response had
 * started, so nothing is done twice.
 */

/** What this module needs of a connection (Endpoint in ./provider). localServer: it is the llama-server this app starts. */
type Connection = { id: string; label: string; baseUrl: string; localServer?: boolean };

/** The network is not up: names cannot be looked up, or there is no way out. ENOENT is Windows' answer to a lookup without a network. */
const NETWORK_DOWN = new Set(["ENOTFOUND", "EAI_AGAIN", "ENOENT", "ENETUNREACH", "ENETDOWN"]);
/** The network is up and the server did not take the connection, or let it go. A wrong certificate is not here: it stays wrong. */
const SERVER_AWAY = new Set(["ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EHOSTUNREACH", "EHOSTDOWN", "EPIPE",
  "EADDRNOTAVAIL", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

/** The error of a request no server answered, naming the connection and the reason for the run's banner (failureNotice in lib/review/reviewPresentation.ts). */
export function unreachable(error: TypeError, endpoint: { label: string }): ModelEndpointError {
  const code = errorCode(error);
  return new ModelEndpointError(`Could not reach the model connection "${endpoint.label}" (${code ?? "connection failed"}).`, code ?? "connection failed",
    { cause: error, outage: code && (NETWORK_DOWN.has(code) || SERVER_AWAY.has(code)) ? { kind: "connection", code } : undefined });
}

/** How long a run waits, in seconds of waiting: LLM_CONNECTION_WAIT_SECONDS, ten minutes unless set, 0 for not at all. */
export const outageWaitMs = (env: NodeJS.ProcessEnv = process.env): number => boundedNumber(env.LLM_CONNECTION_WAIT_SECONDS, 600, 0, 3600) * 1000;
/** A run that has done nothing yet waits only for the network itself, and only this long: with nothing to lose, its user is better told at once. */
export const FIRST_REQUEST_WAIT_MS = 30_000;

/** The pauses before the server is asked again; the last one repeats. Looking whether it answers costs nothing (answers). */
const CONNECTION_PAUSES = [1, 2, 3, 5, 10, 15, 30];
/** A failing gateway can only be asked with the request itself, so each entry is one more request, and there are no more. */
const STATUS_PAUSES: Record<number, number[]> = { 429: [60, 120, 120, 120], 500: [2, 10, 30] };
const GATEWAY_PAUSES = [2, 10, 30, 60, 120, 120, 120];
/** The same for a server that answers and then does not take the request: it is sent again this many times. */
const RESENDS = 6;
const PROBE_MS = 5_000;
/** The longest pause while this computer loads the model: its end can be seen, and asking for it costs nothing. */
const LOADING_PAUSE_MS = 5_000;

/** Whether anything answers at the connection's address; for a llama.cpp server that is loading its model, whether it
 * has loaded (its /health says 503 until then). Otherwise any answer will do, a refusal too, so no key is sent. */
async function answers(endpoint: Connection, loading: boolean, signal?: AbortSignal): Promise<boolean> {
  try {
    const url = loading ? `${endpoint.baseUrl.replace(/\/v1$/, "")}/health` : `${endpoint.baseUrl}/models`;
    const response = await fetch(url, { redirect: "manual", signal: combinedSignal(signal, PROBE_MS) });
    await response.body?.cancel().catch(() => {});
    return !loading || response.status !== 503;
  } catch { signal?.throwIfAborted(); return false; }
}

export type OutageRun = {
  endpoint: Connection; signal?: AbortSignal;
  /** The run has work that would be left unfinished, or nobody is there to press Continue. */
  hasWork: boolean;
  /** Whether the loop has its own answer to this error: some of the response was shown, or the request is too long. */
  answered: (error: ModelEndpointError) => boolean;
  /** For the app's own local server: loads its model again when it ended by itself (reloadCrashedModel in ./localModels.ts);
   * `loaded` ends with the reason when that failed. Undefined: there is nothing to load again. */
  reload?: () => Promise<{ loaded: Promise<string | undefined> } | undefined>;
  /** Called before the request is sent again. */
  again: () => void;
  /** What the chat says while the run waits, and how the wait ended. */
  onWait: (state: "active" | "done" | "error" | "stopped", detail: string) => void;
};

/** What became of loading a local model again whose server ended by itself (OutageRun.reload): neither is set while it loads. */
type Reload = { loaded?: boolean; failed?: string };

/** What the chat says of the wait. */
export function outageDetail(outage: ModelOutage, endpoint: Connection, waitMs: number, reload?: Reload): string {
  if (reload && !reload.failed) return `The model of “${endpoint.label}” stopped unexpectedly. Relay AI is loading it again, and the run then goes on from where it is; Stop ends the wait.`;
  const what = outage.kind === "connection" ? `did not answer (${outage.code})` : outage.loading ? "is still loading its model"
    : `answered HTTP ${outage.status}`;
  const minutes = Math.round(waitMs / 60_000), time = minutes >= 1 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${Math.round(waitMs / 1000)} seconds`;
  const local = outage.kind !== "connection" || !endpoint.localServer ? "" : reload?.failed ? ` The local model stopped and could not be loaded again: ${reload.failed}`
    : " If the local model is not running, load it in Settings → Local models.";
  return `“${endpoint.label}” ${what}. The run waits for it for up to ${time} and then goes on from where it is; Stop ends the wait.${local}`;
}

/** How long the run waits at the first sign of an outage. A model that is loading is waited for by any request: it is on its way. */
function firstWait(outage: ModelOutage, hasWork: boolean): number {
  if (hasWork || (outage.kind === "status" && outage.loading)) return outageWaitMs();
  return outage.kind === "connection" && NETWORK_DOWN.has(outage.code) ? Math.min(FIRST_REQUEST_WAIT_MS, outageWaitMs()) : 0;
}

/** Sends a model request; when its server is away, waits for it and sends the same request again. When the wait was in
 * vain, the error is the request's own. */
export async function throughOutage<T>(send: () => Promise<T>, run: OutageRun): Promise<T> {
  let left: number | undefined, sent = 0, pause = 0, reload: Reload | undefined;
  /** Has a crashed local model loaded again, once; the wait then lasts as long as for a run with work in it. */
  const loadAgain = async (outage: ModelOutage): Promise<boolean> => {
    if (reload || outage.kind !== "connection" || !outageWaitMs()) return false;
    const started = await run.reload?.();
    if (!started) return false;
    const state: Reload = reload = {};
    void started.loaded.then(failed => { state.failed = failed; state.loaded = !failed; });
    left = outageWaitMs();
    return true;
  };
  for (;;) {
    try { return await send(); }
    catch (error) {
      const outage = error instanceof ModelEndpointError && !run.answered(error) ? error.outage : undefined;
      if (!outage || run.signal?.aborted) throw error;
      await loadAgain(outage);
      // Waiting is counted, not the clock: a computer that sleeps through the wait has not used it up when it wakes.
      left ??= firstWait(outage, run.hasWork);
      // Whether the server is back can be looked up, except behind a gateway that answers and fails.
      const loading = outage.kind === "status" && Boolean(outage.loading);
      const pauses = outage.kind === "status" && !loading
        ? (STATUS_PAUSES[outage.status] ?? GATEWAY_PAUSES).slice(sent).map(seconds => seconds * 1000) : undefined;
      if (pauses ? !pauses.length || pauses[0] > left : sent >= RESENDS || left <= 0) throw error;
      log("warn", "provider.outage_wait", { endpoint: run.endpoint.id, ...outage, sent, leftMs: left });
      const say = (ms: number) => run.onWait("active", outageDetail(outage, run.endpoint, ms, reload));
      say(pauses ? Math.min(left, pauses.reduce((sum, ms) => sum + ms, 0)) : left);
      let back = false, told = reload?.failed;
      try {
        if (pauses) { await wait(pauses[0], run.signal); left -= pauses[0]; back = true; }
        else while (!back && left > 0) {
          const here = loading || Boolean(reload && !reload.failed);
          const ms = Math.min(left, here ? LOADING_PAUSE_MS : Infinity, CONNECTION_PAUSES[Math.min(pause++, CONNECTION_PAUSES.length - 1)] * 1000);
          await wait(ms, run.signal);
          const asked = performance.now(), loaded = reload?.loaded;
          back = await answers(run.endpoint, here, run.signal);
          left -= ms + Math.min(PROBE_MS, performance.now() - asked);
          if (back) break;
          if (reload && loaded) reload.failed ??= "It stopped again after it was loaded.";
          const started = await loadAgain(outage);
          if (!started && reload?.failed === told) continue;
          told = reload?.failed;
          // Without work in it the run does not wait for the user to load another model.
          if (told && !run.hasWork) left = 0; else say(left);
        }
      } finally {
        if (run.signal?.aborted) run.onWait("stopped", "The wait for the model server was ended.");
        else if (back) run.onWait("done", pauses ? "Asking the model server again." : "The model server answers again.");
        else run.onWait("error", reload?.failed ? `The local model stopped and could not be loaded again: ${reload.failed}` : "The model server did not answer in that time.");
      }
      if (!back) throw error;
      sent++; run.again();
    }
  }
}
