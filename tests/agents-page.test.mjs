// The page that "Agents" in the sidebar opens (2026-12-25). Until then the item opened the header's menu, and an agent's
// settings had three ways to them on one screen: the sidebar's menu, a row of the header's menu and "Chat options".
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentRow } from "../lib/client/agentRows.ts";

const bot = (id, more = {}) => ({ id, name: id, avatar: "•", color: "#888888", description: `${id} does things`, instructions: "Work.",
  handoffs: true, endpoint: "", model: "", teammates: [], ...more });
const endpoints = [{ id: "local", label: "Local · llama.cpp", type: "openai", baseUrl: "http://127.0.0.1:8080/v1", models: ["Nano"] }];
const choice = { endpoint: "local", model: "Nano" };
const chat = (id, botId, more = {}) => ({ id, title: id, created: 0, updated: 0, bot_id: botId, ...more });
const row = (profile, more = {}) => agentRow(profile, { bots: [profile], endpoints, choice, conversations: [], activity: null, ...more });

test("an agent without a model of its own says which model the app gives it", () => {
  const { model, connection } = row(bot("spark"));
  assert.deepEqual({ model, connection }, { model: "App default", connection: "Nano" });
  assert.equal(row(bot("spark"), { choice: null }).connection, "No model chosen");
  assert.equal(row(bot("spark", { endpoint: "local" })).model, "App default", "a connection without a model is not a choice");
});

test("an agent with its own model says where that model runs", () => {
  const own = bot("mia", { endpoint: "local", model: "Coder" });
  assert.deepEqual([row(own).model, row(own).connection], ["Coder", "Local · llama.cpp"]);
  const removed = bot("mia", { endpoint: "old", model: "Coder" });
  assert.equal(row(removed).connection, "old (unavailable)");
  assert.equal(row(removed, { endpoints: null }).connection, "old", "the connections are still being read");
});

test("access names the tools, the computer access and the agents it works with", () => {
  const spark = bot("spark", { teammates: ["mia", "elon", "deleted", "spark"] }), bots = [spark, bot("mia"), bot("elon")];
  const said = (profile, more) => { const { access, detail } = row(profile, more); return [access, detail]; };
  assert.deepEqual(said(spark, { bots }), ["All tools", "Works with 2 agents"]);
  assert.deepEqual(said({ ...spark, teammates: ["mia"], tools: ["read_file"] }, { bots }), ["1 selected tool", "Works with 1 agent"]);
  assert.deepEqual(said({ ...spark, handoffs: false, tools: [] }, { bots }), ["0 selected tools", ""]);
  assert.deepEqual(said(bot("fixer", { computerAccess: { commands: "ask", readFolders: [] } })), ["Computer access", "Commands always ask"]);
  assert.deepEqual(said(bot("fixer", { computerAccess: { commands: "disabled", readFolders: [] }, tools: ["read_file"] })), ["Computer access", "Commands off"]);
});

test("the status is what the header's menu says, and a finished task is ready", () => {
  const said = (activity, conversations = []) => { const { state, status, tasks } = row(bot("spark"), { activity, conversations }); return [state, status, tasks]; };
  assert.deepEqual(said(null), ["ready", "Ready", ""]);
  assert.deepEqual(said({ kind: "completed", label: "Completed" }), ["ready", "Ready", ""]);
  assert.deepEqual(said({ kind: "attention", label: "Needs attention" }), ["attention", "Needs attention", ""]);
  const working = { kind: "working", label: "Working" };
  assert.deepEqual(said(working, [chat("a", "spark", { running: true }), chat("b", "mia", { running: true }), chat("c", "spark")]), ["working", "Working", "1 task running"]);
  assert.deepEqual(said(working, [chat("a", undefined, { running: true }), chat("b", "spark", { running: true })]), ["working", "Working", "2 tasks running"],
    "a chat from before the bots belongs to the first one");
});

test("an agent's settings have one way to them: its row of the Agents page", () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const page = read("app/page.tsx"), menu = read("app/BotMenu.tsx"), options = read("app/ChatStart.tsx");
  assert.equal(page.match(/onConfigure=/g).length, 1); assert.match(page, /<AgentsPage [^>]*[\s\S]{0,200}onConfigure=\{setBotEditor\}/);
  assert.doesNotMatch(menu, /onConfigure|onCreate/); assert.match(menu, /Manage agents/);
  assert.doesNotMatch(options, /Agent settings/);
  assert.match(read("app/ChatHistory.tsx"), /aria-current=\{props\.agents \? "page" : undefined\}/);
  assert.match(page, /onOpenConversation=\{id => \{ setBotEditor\(null\); setMainPage\(null\); void openConversation\(id\); \}\}/,
    "a chat opened from an agent's memory is shown, not left behind the page");
});
