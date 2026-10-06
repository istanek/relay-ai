import test from "node:test";
import assert from "node:assert/strict";
import { presentResponses } from "../lib/responsePresentation.ts";

const spark = { id: "spark", name: "Spark", avatar: "S", color: "#888" };
const mia = { id: "mia", name: "Mia", avatar: "M", color: "#999" };
const part = (id, content = "", thinking = "", bot = spark) => ({ id, bot, content, thinking });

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
