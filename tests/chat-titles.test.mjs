import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { summariseTitle } from "../lib/agent/llm.ts";
import { closeDb, createConversation, getConversation, renameConversation } from "../lib/storage/db.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const fake = await fakeProvider(handler); cleanups.push(() => fake.close());
  useProvider(fake.url, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path });
  return fake;
}

test("automatic titles reject introduced Chinese or Cyrillic for Latin requests while preserving Czech and Chinese titles", async () => {
  let generated;
  const fake = await setup((_body, response) => response.end(JSON.stringify({ choices: [{ message: { content: generated } }] })));
  const cases = [
    ["Create an HTML music visualizer", "HTML音乐可视化器", "Create an HTML music visualizer"],
    ["Vytvoř hudební vizualizér v HTML.", "HTML音乐可视化器", "Vytvoř hudební vizualizér v HTML."],
    ["Create an HTML music visualizer", "Музыкальный визуализатор", "Create an HTML music visualizer"],
    ["Vytvoř hudební vizualizér v HTML.", '"Hudební vizualizér v HTML"', "Hudební vizualizér v HTML"],
    ["Create an HTML music visualizer", "HTML Music Visualizer", "HTML Music Visualizer"],
    ["创建一个HTML音乐可视化器", "HTML音乐可视化器", "HTML音乐可视化器"],
  ];
  for (const [question, output, expected] of cases) {
    generated = output;
    assert.equal(await summariseTitle(question, "An answer in another language.", { endpoint: "test", model: "test" }), expected);
  }
  assert.equal(fake.requests.length, cases.length, "no extra repair or language-classifier requests");
});

test("an invalid model title is replaced on the chat stream and cannot overwrite a concurrent manual rename", async () => {
  let renameDuringTitle = "";
  await setup((body, response) => {
    if (body.stream) return reply(response, { content: "The HTML music visualizer is ready." });
    if (renameDuringTitle) renameConversation(renameDuringTitle, "My visualizer");
    response.end(JSON.stringify({ choices: [{ message: { content: "HTML音乐可视化器" } }] }));
  });
  const question = "Create an HTML music visualizer";
  const send = id => chat(new Request("http://localhost/api/chat", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId: id, endpoint: "test", model: "test-model", message: { content: question } }) }));
  const conv = createConversation("New chat"), events = await (await send(conv.id)).text();
  assert.equal(getConversation(conv.id).title, question);
  assert.ok(events.includes(JSON.stringify({ type: "title", title: question })), "the displayed title gets the validated fallback immediately");
  assert.ok(!events.includes("HTML音乐可视化器"));
  const manual = createConversation("New chat"); renameDuringTitle = manual.id;
  await (await send(manual.id)).text();
  assert.equal(getConversation(manual.id).title, "My visualizer");
});

test("a deliberating model still gets a title: the budget leaves room, and a cut-off title beats the raw question", async () => {
  // Reasoning a model cannot switch off is spent before its first visible character. At the old 400-token
  // budget the reply came back empty with finish_reason "length", summariseTitle threw, and the chat kept the
  // opening words of the question - which is what the sidebar was showing.
  let mode = "deliberates";
  await setup((body, response) => {
    if (body.stream) return reply(response, { content: "Here is the report." });
    const room = Number(body.max_tokens ?? body.max_completion_tokens ?? 0);
    const thinking = "Weighing what this conversation is really about. ".repeat(20);
    if (mode === "deliberates") {
      return response.end(JSON.stringify(room < 1200
        ? { choices: [{ message: { content: "", reasoning_content: thinking }, finish_reason: "length" }] }
        : { choices: [{ message: { content: "Mor na Sibiři", reasoning_content: thinking }, finish_reason: "stop" }] }));
    }
    response.end(JSON.stringify({ choices: [{ message: { content: "Mor na Sibiři a jeho" }, finish_reason: "length" }] }));
  });
  const question = "hele, hodne tedka slysim o epidemii moru na sibiri, napis mi o tom report";
  assert.equal(await summariseTitle(question, "Here is the report.", { endpoint: "test", model: "test" }), "Mor na Sibiři");
  mode = "cut off";
  assert.equal(await summariseTitle(question, "Here is the report.", { endpoint: "test", model: "test" }), "Mor na Sibiři a jeho");
});
