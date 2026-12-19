/**
 * The chat request each working run sent last, as it went over the wire, held in memory until the run's next request
 * replaces it. When a guard of the run loop acts on the response to it, the run loop marks it, and the app's tick keeps
 * it as a file (lib/review/recordedMoments.ts): "a recorded moment", the user's own case on which a change of the
 * harness can later be tried before it is made.
 *
 * A response is paired with its request by the model call, not by the run. Only a request the provider sends over the
 * OpenAI-compatible protocol is held, so what a run holds can be of an earlier call than the response a guard acts on:
 * after a handoff to a bot on Anthropic or native Ollama it is still the sender's last request. The provider therefore
 * holds a request under its caller's record of that one call (ModelCall), and a guard names the call whose response it
 * acted on. It finds the request of that call or nothing, so a moment's body and what the moment says it is of (bot,
 * connection, model) are of one request.
 *
 * No imports, so the provider, the run loop and the module that saves the settings can all use it without joining
 * anything. Nothing here is written to disk. What is held is bounded: the last request of SENT_RUNS runs and
 * PENDING_MOMENTS marked ones, and a request over SENT_CHARS is not held at all. Only the request's path and body are
 * here, never its headers, so no key is.
 *
 * Whether anything is held is the user's choice, "Let Relay adjust itself from experience", and this module does not
 * read it. The provider asks it as a request goes out and tells this module of none that is sent while the switch is
 * off; saving the switch off lets go of everything held here (forgetSentRequests, lib/storage/harnessSettings.ts).
 */
export type SentRequest = { path: string; body: string; at: number };
/**
 * One model call of a run, named by the record its caller keeps of it: the run loop's telemetry of that request
 * (lib/models/turnTelemetry.ts), which the caller makes anew for every request it sends. Any object, compared by identity.
 */
export type ModelCall = object;
/** A held request and the call it is of. */
type HeldRequest = SentRequest & { call?: ModelCall };
/** Which response the guard acted on: the run, its chat and bot, the connection and model, and the guard with its case. */
export type MomentOrigin = { runId: string; conversationId: string; botId: string; endpoint: string; model: string; guard: string; variant: string };
export type PendingMoment = SentRequest & { origin: MomentOrigin };
export const SENT_RUNS = 4, SENT_CHARS = 1_500_000, PENDING_MOMENTS = 4;

// One owner across the server's chunks.
const shared = globalThis as typeof globalThis & { sparkSentRequests?: Map<string, HeldRequest>; sparkPendingMoments?: PendingMoment[] };
const sent = () => shared.sparkSentRequests ??= new Map<string, HeldRequest>();
const pending = () => shared.sparkPendingMoments ??= [];

/**
 * The provider's word that a run's chat request was dispatched. url: where it went; only its path is kept. call: the
 * model call the request is of.
 */
export function noteSentRequest(runId: string | undefined, url: string, body: string, at = Date.now(), call?: ModelCall): void {
  if (!runId) return;
  sent().delete(runId);
  if (body.length > SENT_CHARS) return;
  let path = "/chat/completions";
  try { path = new URL(url).pathname; } catch { /* A base URL that is no URL keeps the plain path. */ }
  sent().set(runId, { path, body, at, call });
  for (const oldest of sent().keys()) { if (sent().size <= SENT_RUNS) break; sent().delete(oldest); }
}

/**
 * The run loop's word that a guard acted on the response of `call`, which every guard has to say. The run's held
 * request is marked only when it is the request of that call; one of another call stays held and is not this guard's.
 * False: no request of that call is held. A request noted without a call is found only by a guard that names none; the
 * provider always names one, so only a direct caller of this module gets there.
 */
export function markGuardMoment(runId: string | undefined, origin: Omit<MomentOrigin, "runId">, call: ModelCall | undefined): boolean {
  const request = runId ? sent().get(runId) : undefined;
  if (!runId || !request || request.call !== call) return false;
  sent().delete(runId);
  pending().push({ path: request.path, body: request.body, at: request.at, origin: { ...origin, runId } });
  while (pending().length > PENDING_MOMENTS) pending().shift();
  return true;
}

/** The marked requests, handed over once: the keeper takes them and nothing stays here. */
export function takePendingMoments(): PendingMoment[] {
  return pending().splice(0);
}

/** The user's word that none of their requests is to be kept: the last request of every run and the marked ones go, at once. */
export function forgetSentRequests(): void {
  sent().clear();
  pending().length = 0;
}
