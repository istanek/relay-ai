import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { answerPart, presentResponses, presentLiveSteps, turnActionsPartId, RECENT_LIVE_STEPS, SUBSTANTIAL_PROSE } from "../lib/client/responsePresentation.ts";

const spark = { id: "spark", name: "Spark", avatar: "S", color: "#888" };
const mia = { id: "mia", name: "Mia", avatar: "M", color: "#999" };
const part = (id, content = "", thinking = "", bot = spark) => ({ id, bot, content, thinking });

test("a long live run retains every step exactly once while bounding its visible completed rows", () => {
  const parts = Array.from({ length: 300 }, (_, i) => ({ ...part(`round-${i}`, i === 0 ? "Reading the sources." : "", "", i % 2 ? mia : spark),
    steps: Array.from({ length: 10 }, (_, j) => ({ id: `step-${i}-${j}`, label: "Reading a file", state: "done" })) }));
  const before = structuredClone(parts), shown = presentResponses(parts, true);
  const view = presentLiveSteps(shown.visible);
  assert.equal([...view.current.values()].flat().length, RECENT_LIVE_STEPS);
  assert.equal(view.count, 3000 - RECENT_LIVE_STEPS);
  const all = [...view.current.values()].flat().concat(view.earlier.flatMap(part => part.steps));
  assert.equal(new Set(all.map(step => step.id)).size, 3000);
  assert.deepEqual(all.map(step => step.id).sort(), parts.flatMap(part => part.steps.map(step => step.id)).sort());
  assert.equal(view.earlier[1].bot.id, "mia", "Earlier rows keep their actual speaker.");
  assert.equal(shown.visible[0].content, "Reading the sources.", "Folding steps does not withdraw user-facing prose.");
  assert.deepEqual(parts, before, "The journal and response objects remain unchanged.");
});

test("older active and queued actions stay visible while finished failures remain discoverable", () => {
  const parts = [{ ...part("old"), steps: [
    { id: "active", label: "Working", state: "active" },
    { id: "queued", label: "Queued", state: "queued" },
    { id: "failure", label: "Failed check", state: "error" },
  ] }, { ...part("new"), steps: Array.from({ length: RECENT_LIVE_STEPS }, (_, i) => ({ id: `done-${i}`, label: "Saved", state: "done" })) }];
  const view = presentLiveSteps(parts);
  assert.deepEqual(view.current.get("old").map(step => step.id), ["active", "queued"]);
  assert.equal(view.current.get("new").length, RECENT_LIVE_STEPS);
  assert.equal(view.count, 1); assert.equal(view.failed, 1);
  assert.equal(view.earlier[0].steps[0].id, "failure");
  assert.deepEqual(presentLiveSteps([]).earlier, []);
});

test("dozens of reasoning-only rounds produce no empty main-chat replies", () => {
  const rounds = Array.from({ length: 40 }, (_, i) => part(String(i), "", `Synthetic reasoning fixture ${i}`));
  const before = structuredClone(rounds);
  const result = presentResponses(rounds);
  assert.deepEqual(result.visible, []);
  assert.equal(result.history.length, 40);
  assert.deepEqual(rounds, before, "Presentation must not mutate or discard stored history");
});

test("latest meaningful content stays visible through empty rounds and moves to history when replaced", () => {
  const rounds = [part("first", "First progress update"), part("next", "", "Fixture thinking"), part("pending", "  ")];
  assert.equal(presentResponses(rounds).visible[0].content, "First progress update");
  const done = presentResponses([...rounds, part("answer", "Final user-facing result", "Final fixture thinking")]);
  assert.deepEqual(done.visible.map(item => item.content), ["Final user-facing result"]);
  assert.deepEqual(done.history.map(item => item.id), ["first", "next", "answer"]);
  assert.equal(done.history.at(-1).content, "", "The visible response is not repeated in activity");
  assert.equal(done.history.at(-1).thinking, "Final fixture thinking");
});

test("handoff cards and speaker identity survive while the target bot is thinking", () => {
  const handoff = { from: spark, to: mia, reason: "Fixture implementation handoff" };
  const rounds = [{ ...part("source", "Spark progress"), handoff }, part("target", "", "Mia fixture thinking", mia)];
  const active = presentResponses(rounds);
  assert.equal(active.visible.length, 1);
  assert.equal(active.visible[0].bot.id, "spark");
  assert.equal(active.visible[0].handoff, handoff);
  assert.equal(active.activeMessageId, "target");
  const completed = presentResponses([...rounds, part("result", "Mia result", "", mia)]);
  assert.equal(completed.visible[0].content, "");
  assert.equal(completed.visible[0].handoff, handoff);
  assert.equal(completed.visible[1].bot.id, "mia");
  assert.equal(completed.history[0].bot.id, "spark");
});

test("intermediate markdown images/code remain intact in optional history", () => {
  const rich = "![Generated preview](/api/artifacts?path=images%2Ffixture.png)\n\n```js\nconsole.log('fixture');\n```";
  const result = presentResponses([part("artifact", rich), part("answer", "Saved and checked.")]);
  assert.equal(result.history[0].content, rich);
  assert.equal(result.visible[0].content, "Saved and checked.");
  assert.deepEqual(presentResponses([part("empty", " \n", " \n")]).history, []);
});

test("a working run keeps every round it has written on screen, in order", () => {
  // Watching a long task meant reading one sentence with everything else folded away, and the sentence changed each
  // round, so there was nothing to follow. A finished turn still folds back to its answer.
  const parts = [
    part("1", "Reading the file first."),
    part("2", "", "weighing the approach"),
    part("3", "The sort was the slow part; switching to a binary search."),
    part("4", "Done, and the browser loads it with no console errors."),
  ];
  // A round that only called a tool wrote nothing; it still belongs on screen, because its steps hang on it.
  parts.splice(2, 0, { ...part("t1"), steps: [{ id: "s1", label: "Reading a file", state: "done" }] });
  const live = presentResponses(parts, true);
  assert.deepEqual(live.visible.map(p => p.steps?.[0]?.label ?? p.content.slice(0, 12)), ["Reading the ", "Reading a file", "The sort was", "Done, and th"]);
  assert.deepEqual(live.visible.filter(part => part.content.trim()).map(part => part.content), [
    "Reading the file first.",
    "The sort was the slow part; switching to a binary search.",
    "Done, and the browser loads it with no console errors.",
  ]);
  // Nothing is in both places: the rounds are on screen, so history keeps only the reasoning behind them.
  assert.deepEqual(live.history.map(part => part.thinking), ["weighing the approach"]);
  assert.ok(live.history.every(part => !part.content.trim()));

  const finished = presentResponses(parts, false);
  assert.deepEqual(finished.visible.map(part => part.content), ["Done, and the browser loads it with no console errors."]);
  assert.equal(finished.history.length, 3, "the rounds that led there are history once the run ends");
});

test("a withdrawn round folds away and stays folded once the turn is finished", () => {
  // The run took its answer back - a failed check, or a reviewer's concern. It was on screen being read, so it stays
  // where it was with its reason, and the round that replaces it is the one the turn ends on.
  const rounds = [
    { ...part("taken-back", "The build passes on every platform."), withdrawn: "Replaced after review: an unsupported claim." },
    part("replacement", "The build passes on Windows; the other platforms were not run."),
  ];
  const live = presentResponses(rounds, true);
  assert.deepEqual(live.visible.map(item => item.id), ["taken-back", "replacement"]);
  assert.equal(live.visible[0].withdrawn, "Replaced after review: an unsupported claim.");
  assert.equal(live.visible[0].content, "The build passes on every platform.", "The withdrawn text is kept to be folded, not emptied");
  const done = presentResponses(rounds);
  assert.deepEqual(done.visible.map(item => item.id), ["taken-back", "replacement"], "it stays after the turn ends too");
  assert.equal(done.visible[0].content, "The build passes on every platform.", "still folded, still readable");
  assert.deepEqual(done.history.map(item => item.id), [], "and it is not repeated in the run activity");
});

test("a withdrawn round does not take the place of the answer when it is the only prose", () => {
  const rounds = [{ ...part("only", "Half an answer"), withdrawn: "Replaced: the provider interrupted this response." }, part("quiet", "", "Fixture thinking")];
  const done = presentResponses(rounds);
  assert.deepEqual(done.visible.map(item => item.id), ["only"], "shown, but as a withdrawal rather than as the answer");
  assert.equal(done.visible[0].withdrawn, "Replaced: the provider interrupted this response.");
  assert.deepEqual(done.history.map(item => item.id), ["quiet"]);
});

test("a long answer followed by a tool call and a closing line stays on screen when the turn finishes", () => {
  // The owner read the long reply while the run worked, the run then checked something and said "Hotovo", and the
  // finished turn folded the reply into Run activity: the disappearing answer once more (audit 2026-10-21).
  const long = "Analýza konfigurace: ".padEnd(SUBSTANTIAL_PROSE + 20, "podrobné vysvětlení ");
  const rounds = [
    part("preamble", "Podívám se do konfigurace.", "plan"),
    { ...part("long", long, "reasoning behind it"), steps: [{ id: "s1", label: "Reading a file", state: "done" }] },
    part("closing", "Hotovo."),
  ];
  const done = presentResponses(rounds);
  assert.deepEqual(done.visible.map(item => item.id), ["long", "closing"], "the long reply and the last line are both answers");
  assert.equal(done.visible[0].content, long);
  assert.deepEqual(done.history.map(item => [item.id, item.content]), [["preamble", "Podívám se do konfigurace."], ["long", ""]],
    "the short preamble still folds; the long reply leaves only its reasoning in the activity");
  assert.equal(done.history[1].thinking, "reasoning behind it");
});

test("Regenerate stands with the answer's actions, and in a row of its own when the turn has no answer to carry it", () => {
  // A finished turn as app/TurnResponses.tsx presents it. The row of actions under an ordinary reply is the only one
  // the button was given to, so a turn without such a reply offered no Regenerate at all (review of the redesign, 3.3.0).
  const carrier = parts => turnActionsPartId(presentResponses(parts, false, false).visible);
  assert.equal(carrier([part("preamble", "Let me check the files."), part("answer", "Final result")]), "answer");
  // A run that failed, or was stopped, before its first words: the page gives the turn one part with no text.
  assert.equal(carrier([part("turn-1")]), undefined);
  assert.equal(carrier([part("first", "", "Fixture reasoning"), part("second", "  ", "Fixture reasoning")]), undefined, "reasoning alone is no answer");
  assert.equal(carrier([{ ...part("only", "Half an answer"), withdrawn: "Replaced: the provider interrupted this response." }]), undefined,
    "a withdrawn round is shown folded, without a row of actions");
  // A review asked for a revision and the run ended before one came: the answer stands as an earlier version, in a
  // card of its own that has no place for the turn's actions.
  const correction = { source: "jev", action: "repair" };
  const held = { ...part("original", "The first answer"), corrected: "Jev asked for a repair.", reviewCorrection: correction };
  assert.equal(answerPart(presentResponses([held], false, false).visible).earlierVersion, "unfinished");
  assert.equal(carrier([held]), undefined);
  // The revision, once it is there, is the answer and carries them.
  assert.equal(carrier([held, { ...part("revised", "The repaired answer"), reviewRevision: { ...correction, previousMessageId: "original" } }]), "revised");

  // app/TurnResponses.tsx has no component harness here, so this pins its wiring at the source: one id decides both places.
  const responses = readFileSync(new URL("../app/TurnResponses.tsx", import.meta.url), "utf8");
  assert.match(responses, /const turnActionsId = turnActionsPartId\(visible\);/);
  assert.match(responses, /\{part\.id === turnActionsId && regenerate\}/);
  assert.match(responses, /\{regenerate && !turnActionsId && <div className="sp-message-actions sp-regenerate">\{regenerate\}<\/div>\}/);
});

test("a chat being opened shows placeholder lines, not the empty greeting", () => {
  // openConversation clears the old turns before the new ones arrive, and the gap showed "What shall we work on?" with
  // its suggestions - an empty chat, for as long as the request took. app/page.tsx has no component harness here, so
  // this pins the wiring at the source.
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const loadingChat = conversationLoading && Boolean\(activeId\) && visibleTurns\.length === 0;/);
  assert.match(page, /loadingChat \? <div className="sp-transcript-loading" role="status">/);
  // Contextual model setup and recent work replace the old greeting. The redesign of 3.3.0 also took the start
  // suggestions away; the owner had them brought back beside the two (2026-12-19), under the page's loadingChat as
  // before. When the rule draws them is asked in tests/start-suggestions.test.mjs.
  assert.match(page, /visibleTurns\.length === 0 && !loadingChat && <ChatStart /, "no model setup while loading");
  assert.match(page, /!activeId && !loadingChat && !draft && !pending\.length[^>]*<ResumeWork /, "no recent work while loading");
  assert.match(page, /\{suggestsStart\(visibleTurns, loadingChat, draft, pending\) && <StartSuggestions /, "no start suggestions while loading");
});
