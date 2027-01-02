import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, jevAnswers } from "./helpers.mjs";
import * as db from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { harnessSettings, jevEnabled, saveHarnessSettings, setJevAgent, withJevAgent } from "../lib/storage/harnessSettings.ts";
import { judgeCheckableOutcomeProbability, judgeStart, reviewAnswer } from "../lib/review/typesafe.ts";
import { jevRunState } from "../lib/review/jevRunContext.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { POST as saveProfile } from "../app/api/bots/route.ts";
import { inspectExternalContent } from "../lib/review/jevAssistance.ts";
import { prioritizeSearchResults } from "../lib/tools/searchRelevance.ts";
import { POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const saveSettings = async request => settingsRoutePost(await withSettingsRevision(request));

/**
 * One Settings switch, labelled "Review completed answers", turned off all of Jev: routing, clarification, skill
 * suggestions, content checks and search re-ranking went with the noisy final review (docs/reports/JEV-AUDIT-2026-10-11.md
 * section 6, audit 2026-10-21). Each of the three jobs has its own switch now, under Jev itself.
 */
const env = { ...process.env }, fetchOriginal = globalThis.fetch, cleanup = [];
afterEach(() => { globalThis.fetch = fetchOriginal; for (const fn of cleanup.splice(0).reverse()) fn(); db.closeDb(); for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]; Object.assign(process.env, env); });
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:9/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "isolated-switch-key", TYPESAFE_BASE_URL: "https://judge.example" });
  const conv = db.createConversation("Jev switches", "spark");
  db.addMessage(conv.id, "user", "Summarize this technical document and identify its sources.");
  const entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanup.push(() => { db.finishRun(entry.run.id, "completed"); entry.dispose(); db.closeDb(); });
  const purposes = [];
  globalThis.fetch = async (_url, init) => { const body = JSON.parse(init.body); purposes.push(body.purpose ?? Object.keys(body.questions).join(",")); return Response.json(jevAnswers(body, { override: .05, disclosure: .05, unauthorized_action: .05 })); };
  return { ctx: { conversationId: conv.id, runId: entry.run.id }, purposes };
}
const checkable = ctx => judgeCheckableOutcomeProbability({ request: "Create report.md with the results.", ...ctx });
const content = (ctx, text) => inspectExternalContent("fetch_page", {}, { text }, {}, ctx);

test("an unchecked agent bypasses Jev before routing, during work and at final review while other agents keep the global switches", async () => {
  const { ctx, purposes } = setup();
  saveBot({ ...getBot("spark"), jevChecks: { start: false, assist: false, review: false } });
  assert.equal(await judgeStart({ botId: "spark", purpose: "start_task_route", request: "hello", questions: { task_route: {} } }), null);
  assert.equal(await checkable(ctx), null);
  assert.equal(await content(ctx, "Fixture content."), null);
  assert.equal((await reviewAnswer(ctx.conversationId, ctx.runId, "No review here.")).status, "unavailable");
  assert.equal(jevRunState(ctx.runId).enabled, false);
  assert.equal(jevRunState(ctx.runId).finalAnswerReview.reason, "agent_switch_off");
  assert.deepEqual(purposes, []);
  await Promise.all([
    withJevAgent("spark", async () => {
      assert.equal(jevEnabled("review"), false);
      await withJevAgent("researcher", async () => {
        assert.equal(jevEnabled("assist"), true);
        assert.notEqual(await checkable(ctx), null);
      });
      assert.equal(jevEnabled("review"), false, "the owner is separate from the child");
      setJevAgent("researcher");
      assert.equal(jevEnabled("review"), true, "an approved handoff changes which switches apply");
    }),
    withJevAgent("researcher", async () => {
      await Promise.resolve();
      assert.equal(jevEnabled("review"), true);
      setJevAgent("spark");
      assert.deepEqual(["start", "assist", "review"].map(part => jevEnabled(part)), [false, false, false]);
    }),
  ]);
  assert.equal(purposes.length, 1);
  assert.equal(jevEnabled("review"), true, "agent exclusions leave the global switch alone");
});

test("the owner selects each Jev part on the bot. Global off overrides all three without erasing any of them", async () => {
  const { ctx, purposes } = setup();
  const checks = { start: true, assist: false, review: false };
  const save = jevChecks => saveProfile(new Request("http://localhost/api/bots", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ ...getBot("spark"), jevChecks }) }));
  assert.equal((await save(checks)).status, 200);
  assert.deepEqual(getBot("spark").jevChecks, checks);
  assert.equal(getBot("researcher").jevChecks, undefined);
  assert.notEqual(await checkable(ctx), null);
  assert.equal(await content(ctx, "Fixture content."), null);
  assert.equal(jevRunState(ctx.runId).finalAnswerReview.reason, "final_review_switch_off");
  assert.equal(purposes.length, 1);
  saveHarnessSettings({ ...harnessSettings(), typeSafeEnabled: false });
  assert.equal(await checkable(ctx), null);
  assert.equal(purposes.length, 1);
  saveHarnessSettings({ ...harnessSettings(), typeSafeEnabled: true, jevStartChecks: false });
  assert.equal(jevEnabled("start", undefined, { botId: "spark" }), true);
  assert.equal(jevEnabled("start", undefined, { botId: "researcher" }), false);
  assert.equal((await save(undefined)).status, 200);
  assert.deepEqual(getBot("spark").jevChecks, checks);
  for (const invalid of ["spark", null, { start: false }, { ...checks, review: "no" }]) assert.equal((await save(invalid)).status, 400);
  saveBot({ ...getBot("spark"), jevChecks: { ...checks, review: true } }, { author: "agent" });
  assert.deepEqual(getBot("spark").jevChecks, checks);
  assert.equal((await save({ start: false, assist: true, review: true })).status, 200);
  assert.equal(await checkable(ctx), null);
  assert.notEqual(await content(ctx, "Another page."), null);
  assert.equal(jevEnabled("review", undefined, { botId: "spark" }), true);
});

test("settings saved with the one old switch keep meaning what they meant", () => {
  setup();
  db.setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true }));
  assert.deepEqual(["start", "assist", "review"].map(part => jevEnabled(part)), [true, true, true]);
  db.setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: false }));
  assert.deepEqual(["start", "assist", "review"].map(part => jevEnabled(part)), [false, false, false], "Jev off is all of it off");
  db.setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: false, jevStartChecks: true }));
  assert.equal(jevEnabled("start"), false, "a part never runs without Jev itself");
});

test("turning off the final review keeps routing and request checks, and suggestions and content checks", async () => {
  const { ctx, purposes } = setup();
  saveHarnessSettings({ ...harnessSettings(), typeSafeEnabled: true, jevAnswerReview: false });
  assert.equal(jevEnabled("review"), false);
  assert.notEqual(await checkable(ctx), null, "the start judgment is still asked");
  assert.notEqual(await content(ctx, "An ordinary page."), null, "and the content check");
  assert.ok(purposes.length >= 2, JSON.stringify(purposes));
  // The completion gate reads the review switch, not Jev as a whole.
  assert.match(readFileSync(new URL("../lib/agent/runLoopCompletion.ts", import.meta.url), "utf8"), /const reviewable = jevEnabled\("review"\) && ctx\.runId && !codingReviewApplicability/);
});

test("each of the other two parts can be turned off on its own", async () => {
  const { ctx, purposes } = setup();
  saveHarnessSettings({ ...harnessSettings(), typeSafeEnabled: true, jevStartChecks: false });
  assert.equal(await checkable(ctx), null);
  assert.equal(purposes.length, 0, "no request before the work starts");
  assert.notEqual(await content(ctx, "A page about tools."), null, "suggestions and content checks still run");
  assert.equal(purposes.length, 1);

  saveHarnessSettings({ ...harnessSettings(), jevStartChecks: true, jevAssistance: false });
  assert.equal(await content(ctx, "Another page."), null);
  const results = [{ title: "a", url: "https://a.example", snippet: "a" }, { title: "b", url: "https://b.example", snippet: "b" }];
  assert.equal((await prioritizeSearchResults("query", results, ctx)).relevance.reason, "Jev suggestions and content checks are off.");
  assert.equal(purposes.length, 1, "neither the content check nor the search ordering asked");
  assert.notEqual(await checkable(ctx), null, "while the start judgment does");
});

test("Settings saves the three switches, keeps them when a client does not send them, and rejects anything else", async () => {
  const { ctx } = setup();
  db.finishRun(ctx.runId, "completed"); // Settings refuse changes while a run is active.
  const save = body => saveSettings(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  const base = { ...harnessSettings(), maxOutputTokens: 512 };
  assert.equal((await save({ ...base, typeSafeEnabled: true, jevAssistance: false })).status, 200);
  assert.equal(harnessSettings().jevAssistance, false);
  const { jevAssistance: _omitted, ...older } = { ...harnessSettings(), maxOutputTokens: 512 };
  assert.equal((await save(older)).status, 200);
  assert.equal(harnessSettings().jevAssistance, false, "an older client keeps the saved choice");
  assert.equal((await save({ ...base, jevAnswerReview: "no" })).status, 400);
  const editor = readFileSync(new URL("../app/AgentSettings.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(editor, /<span>Review completed answers<\/span>/, "the label that described only one of Jev's jobs is gone");
  // The owner moved the three switches to each agent. Older global values still initialize untouched profiles.
  const botEditor = readFileSync(new URL("../app/BotSettings.tsx", import.meta.url), "utf8");
  assert.ok(editor.includes("Use Jev"));
  for (const label of ["Routing and request checks", "Suggestions and content checks", "Final answer review"]) {
    assert.ok(botEditor.includes(label), label);
    assert.ok(!editor.includes(label), label);
  }
});
