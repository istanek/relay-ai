/**
 * How long a decision model on this computer is waited for.
 *
 * TypeSafe answers in well under a second whatever a question's size, so its two limits are fixed: 2.5 s for a question
 * asked before or during the work and 30 s for the review of an answer (lib/review/typesafe.ts). A decision model on
 * this computer reads every token on this computer's GPU, beside whatever else that GPU is doing. The owner's trial of
 * 2026-12-20 (installed 3.3.0, Nemotron 3.5 Decision 8B Q4_K_M, a 95B chat model on the same GPU) showed:
 *
 * - **Size.** The model reads the state once for each question of a request: it is not causal, so nothing of one
 *   question's prompt is kept for the next. Three reviews of two questions reported 9,034, 10,404 and 20,816 tokens
 *   for requests whose questions, with the state counted once for each, came to 3.21 to 3.29 bytes a token. A review
 *   of eight questions over a state of 65 kB is then about 164,000 tokens; TypeSafe counted 21,318 for that request.
 * - **Speed.** Alone the model read 2,900 to 3,500 tokens a second, and 1,260 to 1,700 while the chat model generated.
 * - **The fixed limits.** Three content checks of 2,200 to 5,400 tokens were given up at 2.5 s and a fourth came back
 *   after 2.48 s. Both reviews of eight questions were given up at 30 s.
 *
 * So a question put to this computer is waited for by its size: the tokens it is estimated to be (localJevTokens), at
 * the reading speed, and a quarter more. The wait is never shorter than TypeSafe's limit for that kind of question and
 * never longer than a ceiling. The ceiling is 6 s before or during the work, where the user looks at a reply that has
 * not begun or a step that waits: that is 5,760 tokens at the stated speed, a little over the largest content check a
 * run sends (three questions over an excerpt of 4 kB, 5,355 tokens in the trial). It is 90 s for the review, which is
 * asked after the answer was written: the review of 164,000 tokens takes about 50 s on a GPU that does nothing else.
 *
 * The reading speed is stated as 1,200 tokens a second, just under the slowest reading beside a generating chat model.
 * A computer that has been seen to read slower is waited for at its own speed: the slowest of its last four answers
 * of 500 tokens or more counts instead (noteLocalReading). A faster reading changes nothing, because another model may
 * begin to use the GPU at any moment.
 *
 * This module imports nothing, like lib/review/jevService.ts, and keeps the readings in this process only.
 */
const BYTES_A_TOKEN = 3.2, STATED_READING = 1200, MARGIN = 1.25, READINGS_KEPT = 4, SMALLEST_READING = 500;
/**
 * The context and batch the app's own decision model is started with where the GPU has room: the largest question it
 * takes, the state and one question. A server that runs with it is sent every request, as it always was.
 */
export const LOCAL_WHOLE_CONTEXT = 32768;
/** The longest wait for the decision model on this computer: for a question before or during the work, and for a review. */
export const LOCAL_START_CEILING_MS = 6000, LOCAL_REVIEW_CEILING_MS = 90_000;

const shared = globalThis as typeof globalThis & { sparkJevReadings?: number[] };
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));

/** The tokens a request is for a decision model on this computer: every question's own text, and the state once for each. */
export function localJevTokens(request: { state?: unknown; questions?: unknown }): number {
  const questions = request.questions && typeof request.questions === "object" ? Object.values(request.questions) : [];
  const state = bytes(request.state);
  return Math.ceil(questions.reduce<number>((sum, question) => sum + state + bytes(question), 0) / BYTES_A_TOKEN);
}

/**
 * The tokens of a request's largest question for a decision model on this computer: the state and that question's
 * own text, which the model reads as one prompt in one batch. It has to fit the context the server runs with.
 */
export function localJevLargestQuestion(request: { state?: unknown; questions?: unknown }): number {
  const questions = request.questions && typeof request.questions === "object" ? Object.values(request.questions) : [];
  const state = bytes(request.state);
  return Math.ceil(questions.reduce<number>((most, question) => Math.max(most, state + bytes(question)), 0) / BYTES_A_TOKEN);
}

/** Tokens a second this computer is taken to read at: the stated speed, or the slowest of its recent answers when that is slower. */
export function localReadingSpeed(): number {
  return Math.min(STATED_READING, ...(shared.sparkJevReadings ?? []));
}

/**
 * An answer of the decision model on this computer: `tokens` read in `ms`, the wait for its one slot included. An
 * answer under 500 tokens says little about reading, and one without a token count nothing.
 */
export function noteLocalReading(tokens: unknown, ms: number) {
  if (typeof tokens !== "number" || !(tokens >= SMALLEST_READING) || !(ms > 0)) return;
  const readings = shared.sparkJevReadings ??= [];
  readings.push(tokens / (ms / 1000));
  if (readings.length > READINGS_KEPT) readings.shift();
}

/**
 * How long `request` is waited for when the decision model on this computer answers it, in milliseconds, to a tenth
 * of a second: at least `floorMs`, TypeSafe's limit for a question of its kind, and at most `ceilingMs`.
 */
export function localJevLimit(request: { state?: unknown; questions?: unknown }, floorMs: number, ceilingMs: number): number {
  const reading = Math.ceil(localJevTokens(request) / localReadingSpeed() * MARGIN * 10) * 100;
  return Math.max(floorMs, Math.min(ceilingMs, reading));
}
