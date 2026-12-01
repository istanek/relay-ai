import test from "node:test";
import assert from "node:assert/strict";
import { failureNotice, runNotice } from "../lib/review/reviewPresentation.ts";

/**
 * A failed run used to read "The agent could not finish this task" whatever broke: on 2026-10-17 the Tailscale server
 * timed out ("fetch failed"), on 2026-10-19 the gateway refused the key (a 401 with escaped JSON). The banner now names
 * the connection, the cause and what to do, and hides Continue where it would meet the same refusal.
 */
const failed = error => ({ id: "r", conversation_id: "c", status: "failed", workspace: "", endpoint: "nvidia", model: "m", started: 1, ended: 2, error, stats: "" });

test("a refused key names the connection and hides Continue; a missing model too", () => {
  const notice = runNotice(failed('Model endpoint "NVIDIA Inference" returned 401. {"error":{"message":"Authentication Error, Invalid proxy server token passed"}}'));
  assert.deepEqual(notice, { tone: "error", title: "Model connection refused", canContinue: false,
    message: "The model connection “NVIDIA Inference” rejected its API key. Replace the key in Settings → Connections, then start the task again." });
  assert.equal(runNotice(failed("Model endpoint returned 403. Forbidden")).canContinue, false, "messages written before the connection was named still read");
  assert.match(runNotice(failed("Model endpoint returned 403. Forbidden")).message, /^The model connection rejected its API key/);
  // A 404 that says nothing stays a missing model that Continue would meet again. One that says the model is unknown to the
  // connection is the owner's decision of 2026-12-01: a setting to correct, where Continue asks for another model or connection.
  assert.deepEqual([failureNotice('Model endpoint "Cloud" returned 404.').title, failureNotice('Model endpoint "Cloud" returned 404.').canContinue], ["Model not found", false]);
  assert.deepEqual([failureNotice('Model endpoint "Cloud" returned 404. model not found').title, failureNotice('Model endpoint "Cloud" returned 404. model not found').canContinue], ["Model not offered", true]);
});

test("an unreachable server, a busy one and a dropped stream say so and keep Continue", () => {
  const unreachable = runNotice(failed('Could not reach the model connection "Tailscale" (UND_ERR_CONNECT_TIMEOUT).'));
  assert.equal(unreachable.title, "Model server unreachable"); assert.equal(unreachable.canContinue, true);
  assert.match(unreachable.message, /“Tailscale” did not answer\. Check that its server is running/);
  assert.equal(runNotice(failed("fetch failed")).title, "Model server unreachable", "older runs that kept only fetch's message");
  assert.deepEqual([failureNotice('Model endpoint "Local" returned 503. busy').title, failureNotice('Model endpoint "Local" returned 503. busy').canContinue], ["Model server error", true]);
  assert.equal(failureNotice("The model stream ended before a completion marker. Partial text was kept; retry to continue.").title, "Model stream interrupted");
});

test("a request the server did not receive whole says it did not arrive, not that it was rejected", () => {
  // The run's error as the live test of 2026-11-13 stored it, over a VPN, after the adapter had sent it twice.
  const lost = runNotice(failed('Model endpoint "Spark 2X" returned 400. {"error": {"message": "incomplete request body", "type": "invalid_request_error"}}'));
  assert.deepEqual(lost, { tone: "error", title: "Request did not arrive", canContinue: true,
    message: "The model connection “Spark 2X” did not receive the whole request, twice in a row: the connection broke off while it was being sent, as a VPN or an unstable network can do. Continue sends it again." });
  assert.equal(failureNotice('Model endpoint "Cloud" returned 408. Request Timeout').title, "Request did not arrive");
  // The same words outside the provider's error, or in the connection's own name, are not the condition.
  assert.equal(failureNotice('Model endpoint "Cloud" returned 400. {"error":{"message":"Bad value"},"request":"incomplete request body"}').title, "Request rejected");
  assert.equal(failureNotice('Model endpoint "incomplete request body" returned 400. {"error":{"message":"Bad value"}}').title, "Request rejected");
});

test("a rejected request names the parameter it rejected, and anything else stays a plain failure with Continue", () => {
  const rejected = failureNotice('Model endpoint "NVIDIA Inference" returned 400. {"error":{"message":"litellm.BadRequestError: `temperature` is deprecated for this model."}}');
  assert.equal(rejected.title, "Request rejected"); assert.match(rejected.message, /it does not accept temperature \(400\)/);
  assert.deepEqual(failureNotice("Something unexpected"), { title: "Task failed", message: "The agent could not finish this task. The technical detail is in Run details.", canContinue: true });
  assert.equal(runNotice(undefined, 'Model endpoint "X" returned 401.').canContinue, false, "the live error event reads the same way");
});

test("an explained blocker leads with the setting or boundary that blocked it", () => {
  const blocker = { status: "uncertain", detail: "Jev read the answer as explaining a blocker rather than delivering the requested outcome. Check the reason before continuing.", model: "jev", probabilities: {}, coverage: "complete", inputHash: "x", ms: 1, usage: null,
    answers: { addresses_request: { kind: "choice", value: "explains_blocker", probabilities: { explains_blocker: 0.9, provides_outcome: 0.05, other: 0.05 }, confidence: 0.9, decision: "explains_blocker" },
      unsupported_completion: { kind: "noul", value: 0.02, confidence: null, decision: "no" } } };
  const run = failures => ({ ...failed(blocker.detail), status: "needs_review", receipt: JSON.stringify({ semanticReview: blocker, failures }) });
  const key = "Ollama web search rejected the API key. Check your Ollama account key in Settings. The DuckDuckGo fallback failed as well: DuckDuckGo returned 503.";
  assert.deepEqual(runNotice(run([{ tool: "read_file", class: "policy", detail: "Path is outside the workspace." }, { tool: "web_search", class: "configuration", detail: key }])),
    { tone: "warning", title: "Blocked by a setting", message: key, canContinue: false });
  assert.deepEqual(runNotice(run([{ tool: "read_file", class: "policy", detail: "Path is outside the workspace." }, { tool: "fetch_page", class: "transient", detail: "example.com returned 503." }])),
    { tone: "warning", title: "Blocked by a boundary", message: "Path is outside the workspace.", canContinue: true });
  assert.equal(runNotice(run([])), null, "a blocker the answer explains itself keeps no banner, as before");
  // Review 2026-10-21: a path refused early in a run that ended on a login page named the wrong cause.
  const passed = { tool: "read_file", class: "policy", detail: "Path is outside the workspace.", recovered: true };
  assert.equal(runNotice(run([passed])), null, "a refusal a later call of the same tool got past does not lead the banner");
  assert.equal(runNotice(run([{ tool: "web_search", class: "configuration", detail: key }, passed])).title, "Blocked by a setting", "the one still standing does");
});

test("Fixer names its own connection dialog, and the browser pin's refusal reads as the user's choice", () => {
  // Integration review 2026-10-21: Fixer showed Relay's "Settings → Connections", and a model-directed browser-pin
  // refusal was shown verbatim under "Blocked by a boundary".
  assert.match(runNotice(failed('Model endpoint "Portable" returned 401.'), undefined, "Connection & access").message, /Replace the key in Connection & access, then start/);
  assert.match(failureNotice('Model endpoint "Cloud" returned 404.').message, /check the model ID in Settings → Connections\./, "Relay keeps its own wording");
  const review = { status: "uncertain", detail: "", model: "jev", probabilities: {}, coverage: "complete", inputHash: "x", ms: 1, usage: null,
    answers: { addresses_request: { kind: "choice", value: "explains_blocker", probabilities: { explains_blocker: 0.9 }, confidence: 0.9, decision: "explains_blocker" } } };
  const pinned = { tool: "run_command", class: "policy", detail: "Not run: this command would open another browser. This user turn asked for the user's paired Chrome tab with read_chrome_tab, and no Chrome tab is shared now." };
  const notice = runNotice({ ...failed(""), status: "needs_review", receipt: JSON.stringify({ semanticReview: review, failures: [pinned] }) });
  assert.equal(notice.title, "Kept to your browser tab");
  assert.match(notice.message, /^Another browser was not opened, because this task works with your Chrome tab or shared window\./);
  assert.doesNotMatch(notice.message, /read_chrome_tab|user turn/, "no model-facing wording reaches the owner");
});

test("a run that stopped for review says why in the chat, and Jev's own reason stays with its badge", () => {
  // UI checks of 2026-11-12: the chat showed a bare "Continue task" or "This result could not be fully verified", and
  // the reason was only the "Technical detail" line inside the closed Run details.
  const reason = "The same unfinished state came back: requirement r2 still needs a check that uses it.";
  const stopped = (review, error = reason) => ({ ...failed(error), status: "needs_review", receipt: JSON.stringify(review ? { semanticReview: review } : {}) });
  assert.deepEqual(runNotice(stopped(null)), { tone: "warning", title: "Review needed", message: reason });
  assert.deepEqual(runNotice(stopped({ status: "uncertain", detail: "Partial review: some inputs were shortened.", probabilities: {} })),
    { tone: "warning", title: "Review needed", message: reason }, "an uncertain review does not hide why the run stopped");
  assert.equal(runNotice(stopped({ status: "uncertain", detail: reason, probabilities: {} })), null, "Jev's reason is its badge's");
  assert.equal(runNotice(stopped(null, "")).message, "This result could not be fully verified.");
});
