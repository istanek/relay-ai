import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, addMessage } from "../lib/db.ts";
import { getBot, saveBot, bundledBots } from "../lib/bots.ts";
import { availableTools, executeTool, tools } from "../lib/tools.ts";
import { ALL_TOOL_NAMES, TOOL_GROUPS, toolsInGroups } from "../lib/toolMetadata.ts";
import { asWorker } from "../lib/workerPolicy.ts";
import { runChat } from "../lib/llm.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const provider = handler ? fakeProvider(handler) : null;
  return { temp, provider };
}
const names = list => list.map(tool => tool.function.name);

test("every catalog tool belongs to exactly one group, so a group checkbox is a complete statement", () => {
  const catalog = names(tools).sort();
  const grouped = TOOL_GROUPS.flatMap(group => group.tools);
  assert.deepEqual([...new Set(grouped)].sort(), catalog, "groups cover the catalog exactly");
  assert.equal(grouped.length, new Set(grouped).size, "no tool sits in two groups");
  assert.deepEqual([...ALL_TOOL_NAMES].sort(), catalog);
  assert.deepEqual(toolsInGroups(["research", "images"]), ["web_search", "x_search", "fetch_page", "obs_recall", "generate_image"]);
});

test("a bot's allow-list narrows the catalog it sees, a bot that cannot hand off does not see handoff_to_bot, and workers still only read", () => {
  setup(); useProvider("http://127.0.0.1:1/v1");
  // x_search ships only where it is configured, so this says so rather than asserting a tool the profile cannot use.
  process.env.X_SEARCH_ENDPOINT = "xai";
  const all = names(availableTools());
  assert.ok(all.includes("write_file") && all.includes("handoff_to_bot"));
  const research = { tools: toolsInGroups(["research", "workspace", "team"]), handoffs: true, teammates: ["coder"] };
  const seen = names(availableTools(research));
  assert.deepEqual(seen, all.filter(name => research.tools.includes(name)), "the allow-list keeps catalog order and service gating");
  assert.ok(!seen.includes("write_file") && !seen.includes("install_mcp_server") && seen.includes("x_search") && seen.includes("handoff_to_bot"));
  assert.ok(!names(availableTools({ ...research, handoffs: false })).includes("handoff_to_bot"), "handoffs disabled removes the tool instead of contradicting the persona text");
  assert.ok(!names(availableTools({ ...research, teammates: [] })).includes("handoff_to_bot"), "no teammates, no transfer tool");
  assert.ok(names(availableTools({ tools: undefined, handoffs: true, teammates: ["coder"] })).includes("write_file"), "an absent list means every tool");
  const worker = asWorker(() => names(availableTools({ tools: toolsInGroups(["research", "editing"]), handoffs: true, teammates: [] })));
  assert.deepEqual(worker, ["team_message", "web_search", "x_search", "fetch_page", "obs_recall"], "worker protocol adds only communication with its assigned coordinator; data tools still intersect the bot's list");
  const bytes = list => Buffer.byteLength(JSON.stringify(list));
  assert.ok(bytes(availableTools(research)) < bytes(availableTools()) * 0.6, "a research bot sends well under two thirds of the catalog");
});

test("executeTool refuses a tool outside the bot's set before doing anything, and runs one inside it", async () => {
  const { temp } = setup(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conv = createConversation("Tools");
  const bot = { ...getBot("researcher"), tools: toolsInGroups(["research", "workspace"]) };
  const context = { conversationId: conv.id, workspace: temp.path, bot };
  await assert.rejects(executeTool("write_file", { path: "note.txt", content: "x" }, context), /Scout's toolset does not include write_file/);
  const listed = await executeTool("list_files", {}, context);
  assert.ok(Array.isArray(listed.result.entries));
  await assert.rejects(executeTool("nonexistent_tool", {}, context), /Unknown tool/);
});

test("saveBot validates the list against the catalog, keeps it unique, and leaves it absent when not sent", () => {
  setup(); useProvider("http://127.0.0.1:1/v1");
  assert.throws(() => saveBot({ ...getBot("coder"), tools: ["write_file", "teleport"] }), /Choose tools from the catalog/);
  assert.throws(() => saveBot({ ...getBot("coder"), tools: "write_file" }), /Choose tools from the catalog/);
  const saved = saveBot({ ...getBot("coder"), tools: ["write_file", "write_file", "read_file"] });
  assert.deepEqual(saved.tools, ["write_file", "read_file"]);
  assert.deepEqual(getBot("coder").tools, ["write_file", "read_file"]);
  const { tools: _dropped, ...withoutTools } = getBot("coder");
  assert.equal(saveBot(withoutTools).tools, undefined, "omitting the field restores every tool");
  assert.deepEqual(saveBot({ ...getBot("reviewer"), tools: [] }).tools, [], "an empty list is a bot without tools");
});

test("the bundled team limits the specialists and keeps the coordinator and the coder complete", () => {
  process.env.SPARK_DEFAULT_TEAM = "bundled";
  const team = bundledBots();
  const byId = Object.fromEntries(team.map(bot => [bot.id, bot]));
  assert.equal(byId.spark.tools, undefined, "Spark keeps every tool");
  const mia = team.find(bot => bot.name === "Mia"); assert.equal(mia.tools, undefined, "Mia keeps every tool");
  for (const id of ["researcher", "reviewer", "coder"]) {
    assert.ok(Array.isArray(byId[id].tools) && byId[id].tools.length, `${id} has a limited set`);
    assert.ok(byId[id].tools.every(name => ALL_TOOL_NAMES.has(name)));
    assert.ok(!byId[id].tools.includes("install_mcp_server"), `${id} does not install servers`);
  }
  assert.ok(!byId.researcher.tools.includes("write_file") && byId.researcher.tools.includes("x_search"), "Elon researches, he does not edit files");
  assert.ok(byId.reviewer.tools.includes("write_file"), "Einstein saves reports");
  assert.ok(byId.coder.tools.includes("generate_image") && !byId.coder.tools.includes("x_search"), "Picaso draws");
});

test("a run sends the speaker's catalog to the provider and reserves output from that size", async () => {
  const requests = [];
  const { temp } = setup(); const provider = await fakeProvider((body, response) => { requests.push(body); reply(response, { content: "Done." }); }); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const bot = saveBot({ ...getBot("researcher"), tools: toolsInGroups(["research", "workspace", "memory"]) });
  const conv = createConversation("Limited tools", bot.id); addMessage(conv.id, "user", "Co je nového?");
  const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, bot });
  assert.equal(outcome.status, "completed");
  const sent = requests[0].tools.map(tool => tool.function.name);
  assert.ok(sent.length > 0 && sent.every(name => bot.tools.includes(name)), `only allowed tools were offered: ${sent.join(", ")}`);
  assert.ok(!sent.includes("write_file") && !sent.includes("handoff_to_bot"), "editing and team tools are outside this bot's groups");
  const full = createConversation("Full tools"); addMessage(full.id, "user", "Co je nového?");
  await runChat(full.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path });
  assert.ok(requests[1].tools.length > sent.length, "the coordinator's request carries the whole catalog");
  assert.ok(requests[0].max_tokens >= requests[1].max_tokens, "a smaller catalog never leaves less room for the answer");
});
