import test from "node:test";
import assert from "node:assert/strict";
import { encodeAnswerDetail, decodeAnswerDetail } from "../lib/agent/answerRevision.ts";
import { toTurns, newTurn } from "../lib/client/chatTurns.ts";
import { presentResponses } from "../lib/client/responsePresentation.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";

const mia = { id: "mia", name: "Mia", avatar: "M", color: "#888" };
const correction = { source: "jev", action: "gather_evidence" };
const original = "An original answer with a citation.\n\n".repeat(20);
const revised = "The revised answer explains what the recorded sources actually establish.\n\n".repeat(10);
const reason = "A cited source has no matching recorded evidence. Gathering evidence before drawing a conclusion. The original answer is retained; a complete revised answer is requested.";
const row = (id, content, extra = {}) => ({ id, role: "assistant", content, runId: "run", bot: mia, state: "done", ...extra });
const user = { id: "user", role: "user", content: "Explain the topic", runId: "run" };
const review = id => row(id, "", { toolCalls: [{ id: `tool-${id}`, name: "review_answer", state: "unverified" }] });
const run = { id: "run", status: "needs_review", workspace: "C:\\fixture", stats: "", receipt: "", error: "", started: 1, ended: 2 };
const part = (id, content, extra = {}) => ({ id, bot: mia, content, thinking: "", ...extra });

test("structured correction and replacement survive reload without implying that Jev accepted the result", () => {
  for (const action of ["repair", "gather_evidence"]) {
    const change = { ...correction, action }, replacement = { ...change, previousMessageId: "original" };
    const messages = [user, row("original", original, { detail: encodeAnswerDetail({ corrected: reason, reviewCorrection: change }) }), review("check1"),
      row("answer", revised, { detail: encodeAnswerDetail({ reviewRevision: replacement }) }), review("check2")];
    const before = structuredClone(messages), turn = toTurns(messages, [run])[0];
    const display = presentResponses(turn.responses, true, false);
    assert.equal(display.visible.find(item => item.id === "original").earlierVersion, "superseded");
    assert.equal(display.visible.find(item => item.id === "original").content, original);
    assert.equal(display.visible.find(item => item.id === "answer").revisionLabel, action === "repair" ? "Correction after Jev review" : "Revised after Jev review");
    assert.equal(display.visible.find(item => item.id === "answer").content, revised);
    assert.equal(turn.run.status, "needs_review");
    assert.deepEqual(messages, before, "The stored answers, review reasons and source attribution remain untouched");
    assert.deepEqual(display.visible.filter(item => item.content).map(item => item.bot.id), ["mia", "mia"]);
  }
});

test("legacy Jev recovery needs an actual candidate review and never guesses a confirmed correction from its prose", () => {
  const messages = [user, row("original", original, { detail: reason }), review("check1"),
    row("progress", "Checking another source.", { toolCalls: [{ id: "fetch", name: "fetch_page", state: "done" }] }),
    row("answer", revised), review("check2")];
  const parts = toTurns(messages, [run])[0].responses;
  assert.deepEqual(parts.find(item => item.id === "original").reviewCorrection, correction);
  assert.equal(parts.find(item => item.id === "progress").reviewRevision, undefined);
  assert.deepEqual(parts.find(item => item.id === "answer").reviewRevision, { ...correction, previousMessageId: "original" });
  const unrelated = toTurns([user, row("original", original, { detail: reason }), row("answer", revised)], [run])[0].responses;
  assert.equal(unrelated[0].reviewCorrection, undefined, "An arbitrary stored reason alone cannot claim Jev provenance");
});

test("progress, partial streamed text, Stop and failed review retain the usable original until a replacement candidate exists", () => {
  const source = part("original", original, { corrected: reason, reviewCorrection: correction });
  for (const following of [[], [part("empty", "")], [part("progress", "Checking sources.", { steps: [{ id: "read", label: "Read file", state: "done" }] })],
    [part("partial", "A partially streamed revision")], [part("cutoff", "Incomplete response", { withdrawn: "Stopped" })]]) {
    const parts = [source, ...following];
    assert.equal(presentResponses(parts, true, true).visible[0].earlierVersion, "pending");
    assert.equal(presentResponses(parts, true, false).visible[0].earlierVersion, "unfinished");
    assert.equal(presentResponses(parts, true, false).visible[0].content, original);
  }
});

test("streaming and historical projections agree; later tool progress cannot impersonate a revised answer", () => {
  let state = { ...EMPTY_CHAT_VIEW, turns: [newTurn("turn", "Explain", [])] };
  const event = data => { state = chatViewReducer(state, { type: "streamEvent", turnId: "turn", conversationId: "conversation", fallbackBotId: "mia", event: data }); };
  event({ type: "speaker", messageId: "original", bot: mia }); event({ type: "delta", text: original });
  event({ type: "correction", messageId: "original", reason, reviewCorrection: correction });
  event({ type: "speaker", messageId: "answer", bot: mia }); event({ type: "delta", text: revised });
  assert.equal(presentResponses(state.turns[0].responses, true).visible[0].earlierVersion, "pending");
  event({ type: "answer_revision", messageId: "answer", reviewRevision: { ...correction, previousMessageId: "original" } });
  assert.equal(presentResponses(state.turns[0].responses, true).visible[0].earlierVersion, "superseded");
  const saved = toTurns([user, row("original", original, { detail: encodeAnswerDetail({ corrected: reason, reviewCorrection: correction }) }),
    row("answer", revised, { detail: encodeAnswerDetail({ reviewRevision: { ...correction, previousMessageId: "original" } }) })], [run])[0];
  const wire = value => JSON.parse(JSON.stringify(value)); // Optional absent keys and undefined share the same wire representation.
  assert.deepEqual(wire(presentResponses(state.turns[0].responses, true, false).visible), wire(presentResponses(saved.responses, true, false).visible));
});

test("revision chains retain every version and metadata never crosses a new user turn", () => {
  const middle = { reviewRevision: { ...correction, previousMessageId: "first" }, reviewCorrection: correction, corrected: reason };
  const parts = [part("first", original, { reviewCorrection: correction, corrected: reason }), part("middle", revised, middle),
    part("last", "Final candidate", { reviewRevision: { ...correction, previousMessageId: "middle" } })];
  assert.deepEqual(presentResponses(parts).visible.map(item => item.earlierVersion), ["superseded", "superseded", undefined]);
  const turns = toTurns([user, row("first", original, { detail: reason }), review("check1"), { ...user, id: "steering", content: "A different request" },
    row("last", revised), review("check2")], [run]);
  assert.equal(turns[1].responses.find(item => item.id === "last").reviewRevision, undefined);
});

test("malformed or unknown internal metadata is never displayed as a raw correction note", () => {
  for (const detail of ["{broken", '{"kind":"answer_review","version":2}', '{"kind":"answer_review","version":1,"corrected":{},"reviewCorrection":{"source":"other","action":"repair"}}']) {
    assert.deepEqual(decodeAnswerDetail(detail), {});
  }
  assert.deepEqual(decodeAnswerDetail("Verification incomplete: saved checker failed."), { corrected: "Verification incomplete: saved checker failed." });
});
