import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";

/**
 * What the user waits through before the first model request, measured against slow fakes.
 *
 * Model discovery (/props and /models of the app's own server), the request brief, the checkable-outcome question and
 * the skill advice all happen before the first request. Audit 2026-10-21 measured 0.7-14 s of it, one step after
 * another. Every endpoint here answers after a fixed delay and every request is put on one timeline, so these tests
 * read the order and the overlap directly. The one duration asserted is the first request against the bare sum of
 * the delays a serial start waits through: one step after another never beats it, on any machine.
 *
 * Measured on 21 Oct 2026 with these delays, ms from the run's start to the first model request, one after another
 * and then overlapped: a fresh chat 2233 -> 1310, a follow-up 1584 -> 940, a clarification 1554 -> 932.
 */
const DISCOVERY_MS = 900, JEV_MS = 600;
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** The kind of one Jev request, by the questions it asks. */
const jevKind = body => "request_brief" in body.questions ? "brief" : "checkable_outcome" in body.questions ? "checkable"
  : "tool_group" in body.questions || Object.keys(body.questions).some(id => id.startsWith("skill")) ? "skills" : "review";

async function setup(values = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const spans = [];
  let origin = performance.now();
  /** Records [start, end] in ms since the run began, on the server side of each fake. */
  const span = async (kind, wait) => {
    const item = { kind, start: performance.now() - origin, end: Infinity };
    spans.push(item);
    await sleep(wait);
    item.end = performance.now() - origin;
  };
  // metadata: discovery reaches this handler too, slowly; a 404 is a definite answer, so nothing is retried.
  const model = await fakeProvider(async (_body, response, _count, request) => {
    if (/\/(props|models|apply-template)$/.test(request.url)) { await span("discovery", DISCOVERY_MS); response.writeHead(404); response.end(); return; }
    spans.push({ kind: "model", start: performance.now() - origin, end: performance.now() - origin });
    reply(response, { content: "Done." });
  }, { metadata: true });
  cleanups.push(() => model.close());
  useProvider(model.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "",
    IMAGE_GENERATOR_ENDPOINT: "", SPARK_LOG_DIR: join(temp.path, "logs") });
  const jev = await fakeProvider(async (body, response) => {
    await span(jevKind(body), JEV_MS);
    response.end(JSON.stringify(jevAnswers(body, values, "jev-test")));
  });
  cleanups.push(() => jev.close());
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true",
    TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  /** Runs `prompt` as the newest user message of `conversation` and returns the run-start timeline. */
  const run = async (prompt, conversation = createConversation("Start", "spark")) => {
    const entry = beginRun(conversation.id, temp.path, "test", "test-model");
    addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
    spans.length = 0; origin = performance.now();
    await executeRun(entry, () => {});
    const firstRequest = spans.find(item => item.kind === "model")?.start ?? Infinity;
    const phase = kind => {
      const items = spans.filter(item => item.kind === kind && item.start <= firstRequest);
      return items.length ? { start: Math.min(...items.map(item => item.start)), end: Math.max(...items.map(item => item.end)), count: items.length } : undefined;
    };
    const timeline = { discovery: phase("discovery"), brief: phase("brief"), checkable: phase("checkable"), skills: phase("skills"), firstRequest };
    return { timeline, firstBlock: JSON.stringify(model.requests.find(body => body.messages)?.messages ?? []) };
  };
  return { run };
}

/** True when the two spans were in flight at the same moment. */
const overlap = (a, b) => a.start < b.end && b.start < a.end;
const show = timeline => JSON.stringify(timeline, (_key, value) => typeof value === "number" ? Math.round(value) : value);

test("a fresh chat asks its request brief while the model is still being discovered", async () => {
  const { run } = await setup({ tool_group: "research" });
  const { timeline: t, firstBlock } = await run("Compare two storage engines and write the comparison to notes.md.");
  console.log(`  fresh chat: ${show(t)}`);
  assert.ok(t.discovery && t.brief && t.checkable && t.skills, `every step ran before the first request: ${show(t)}`);
  assert.ok(overlap(t.brief, t.discovery), `the brief does not wait for discovery: ${show(t)}`);
  // The clarification rule: the metered skill advice and the checkable question wait for the brief's answer.
  assert.ok(t.skills.start >= t.brief.end, `the skill advice waits for the brief: ${show(t)}`);
  assert.ok(t.checkable.start >= t.brief.end, `the checkable question waits for the brief: ${show(t)}`);
  assert.ok(overlap(t.skills, t.checkable), `the skill advice and the checkable question are asked together: ${show(t)}`);
  assert.ok(t.firstRequest >= Math.max(t.discovery.end, t.skills.end, t.checkable.end), "the block still carries every answer");
  assert.match(firstBlock, /Optional Jev suggestion/, "and the advice still reaches it");
  assert.ok(t.firstRequest < DISCOVERY_MS + 2 * JEV_MS, `the first request comes before discovery, brief and advice one after another could: ${show(t)}`);
});

test("a follow-up asks the checkable question and the skill advice while the model is being discovered", async () => {
  const { run } = await setup({ tool_group: "research" });
  const conversation = createConversation("Existing work", "spark");
  addMessage(conversation.id, "user", "Fix the save button in notes-app.html.");
  addMessage(conversation.id, "assistant", "The save handler has an error.");
  const { timeline: t, firstBlock } = await run("Now compare two storage engines and write the comparison to notes.md.", conversation);
  console.log(`  follow-up: ${show(t)}`);
  assert.equal(t.brief, undefined, "a follow-up is never a clarification");
  assert.ok(t.discovery && t.checkable && t.skills, show(t));
  assert.ok(overlap(t.checkable, t.discovery), `the checkable question does not wait for discovery: ${show(t)}`);
  assert.ok(overlap(t.skills, t.discovery), `the skill advice does not wait for discovery: ${show(t)}`);
  assert.match(firstBlock, /Optional Jev suggestion/);
  assert.ok(t.firstRequest < DISCOVERY_MS + JEV_MS, `the first request comes before discovery and the judgments one after another could: ${show(t)}`);
});

test("a fresh chat that needs a clarification asks its brief during discovery, and nothing else", async () => {
  const { run } = await setup({ request_brief: "missing_target" });
  const { timeline: t, firstBlock } = await run("Please fix the problem we talked about before, it still fails.");
  console.log(`  clarification: ${show(t)}`);
  assert.ok(t.discovery && t.brief, show(t));
  assert.ok(overlap(t.brief, t.discovery), `the brief does not wait for discovery: ${show(t)}`);
  assert.equal(t.skills, undefined, "no skill advice for a clarification");
  assert.equal(t.checkable, undefined, "no checkable question for a clarification");
  assert.match(firstBlock, /Ask one short clarification question/);
  assert.ok(t.firstRequest < DISCOVERY_MS + JEV_MS, `the first request comes before discovery and the brief one after another could: ${show(t)}`);
});
