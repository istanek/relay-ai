import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation } from "../lib/storage/db.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { responseLanguageReminder, systemPrompt } from "../lib/prompt/prompts.ts";
import { bundledBots, personaInstruction } from "../lib/team/bots.ts";
import bundled from "../lib/team/defaultBots.ts";
import { googleAccountInstructions, withGoogleRun } from "../lib/integrations/googleWorkspacePolicy.ts";
import { withResearchBudget } from "../lib/tools/researchBudget.ts";
import { availableTools } from "../lib/tools/tools.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * The prompt diet (docs/reports/HARNESS-SIMPLIFICATION-2026-11-09.md 3.6): each rule is stated once, and a rule about a tool
 * travels with the tool.
 */
const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup(env = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", ...env });
  return temp.path;
}
const occurrences = (text, pattern) => (text.match(pattern) ?? []).length;

test("a rule about a tool is in the head only when the tool is offered", () => {
  setup();
  const none = systemPrompt("/w", "", new Set(["read_file", "list_files"]));
  for (const tool of ["schedule_task", "user_profile", "session_search", "install_mcp_server", "install_skill", "x_search", "set_task_contract",
    "revise_checks", "verify_task", "edit_file", "fetch_page"]) assert.ok(!none.includes(tool), `${tool} is not mentioned without the tool`);
  const all = systemPrompt("/w", "", new Set(["schedule_task", "memory", "set_task_contract", "revise_checks", "verify_task", "edit_file"]));
  assert.match(all, /call schedule_task/);
  assert.match(all, /record the\s+user's requirements and first checks with set_task_contract/);
  assert.match(all, /change checks only with revise_checks/);
  assert.match(all, /Run verify_task before calling an artifact task done/);
  assert.match(all, /images_loaded for a picture the page must show/, "a generated image is proven on the page, not by the file existing");
  assert.match(all, /Workspace: \/w\./, "the workspace is always named");
  const legacy = systemPrompt("/w");
  for (const removed of [/correct_check/, /extend_verification/, /\boperation\b/, /finalReviews/]) assert.doesNotMatch(legacy, removed);
});

// The owner's word of 2026-12-17: a bot's report of its findings read like a programming language.
test("every head says once how an answer reads: for a person, with the references after the explanation", () => {
  for (const head of [systemPrompt("/w"), systemPrompt("/w", "", new Set(["read_file", "list_files"])), systemPrompt("/w", "About the user.", new Set(["run_command"]))]) {
    assert.equal(head.split("Answer in prose a person can read without the code open").length - 1, 1);
    assert.match(head, /the outcome and what it\nmeans first, then the cause\. Explain uncommon terms\./);
    assert.match(head, /File paths, line numbers and identifiers follow the explanation,\nexact, never replace it\./);
    assert.ok(head.trimEnd().endsWith("Keep it as short as the question deserves."), "The rule closes the head, after the user's own profile.");
  }
});

test("sample arguments do not authorize a service reply, even for a bot asked to summarize in chat", () => {
  setup();
  for (const tool of ["browser", "run_command", "mcp_call"]) {
    const head = systemPrompt("/w", "Summarize every change in chat.", new Set([tool]));
    const guidance = head.slice(head.indexOf("Before sending data to a service"), head.indexOf("For your reply in chat"));
    assert.match(guidance, /omit optional reply fields by default, even if examples fill them/);
    assert.match(guidance, /Send only what the user asks to share/);
  }
});

test("the chat writing style is separate from optional content sent to a service", () => {
  setup();
  const identity = "Give the user a detailed summary.";
  for (const tools of [["run_command"], ["mcp_call"], ["browser"], ["mcp_call", "run_command"]]) {
    const head = systemPrompt("/w", identity, new Set(tools));
    const rule = head.indexOf("Before sending data to a service");
    const chat = head.indexOf("For your reply in chat");
    assert.ok(rule > head.indexOf(identity) && chat > rule);
    const guidance = head.slice(rule, chat);
    assert.match(guidance, /calls inside code/);
    assert.match(guidance, /omit optional .*fields/);
    assert.match(guidance, /requested value.*type and format/);
    assert.equal(occurrences(head, /Before sending data to a service/g), 1);
    assert.ok(head.indexOf("Answer in prose") > chat);
  }
  const chatOnly = systemPrompt("/w", identity, new Set());
  assert.doesNotMatch(chatOnly, /Before sending data to a service/);
  assert.match(chatOnly, /For your reply in chat/);
});

test("the response language is stated once per request, at its end", async () => {
  const root = setup();
  const conversation = createConversation("Language once");
  addMessage(conversation.id, "user", "Please check the attached plan and tell me what is missing.");
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 32768, maxTokens: 4096, temperature: 0, enableThinking: false,
    responseLanguage: { code: "en", name: "English" }, agentIdentity: personaInstruction(bundledBots(bundled)[0], bundledBots(bundled), false) };
  const { messages } = await prepareMessages(conversation.id, 1, cfg, root);
  const wire = messages.map(message => typeof message.content === "string" ? message.content : "").join("\n");
  assert.equal(occurrences(wire, /Response language/g), 1);
  assert.equal(messages.at(-1).content, responseLanguageReminder({ name: "English" }));
  assert.doesNotMatch(wire, /response-language rules|language of the user's latest request unless/);
});

test("the team is listed once, one line per teammate, with no JSON roster", () => {
  setup();
  const roster = bundledBots(bundled), spark = roster.find(bot => bot.id === "spark");
  const text = personaInstruction(spark, roster, false);
  assert.doesNotMatch(text, /Team: \[|Allowed teammates: \[|"description"/);
  for (const id of spark.teammates) assert.equal(occurrences(text, new RegExp(`^- ${id}: `, "gm")), 1, `${id} is one line`);
  assert.match(text, /user's agreement/);
  assert.doesNotMatch(spark.instructions, /^\s*- (Elon|Einstein|Picaso|Mia): /m, "the persona no longer repeats the roster");
  assert.doesNotMatch(personaInstruction(spark, roster, true), /Teammates/, "a worker gets no team to delegate to");
  assert.match(personaInstruction({ ...spark, handoffs: false }, roster, false), /Handoffs are off for this bot/);
});

test("bundled personas leave the language to the app and agree with the tool rules", () => {
  const bots = Object.fromEntries(bundledBots(bundled).map(bot => [bot.id, bot]));
  for (const bot of Object.values(bots)) assert.doesNotMatch(bot.instructions, /^Language:/m, `${bot.name} has no language rule of its own`);
  assert.doesNotMatch(bots.spark.instructions, /verbatim/);
  assert.match(bots.spark.instructions, /\(handoff_to_bot\) only when the user agrees/);
  assert.match(bots.spark.instructions, /delegate_tasks with outputs naming the files/, "a specialist creates its own files");
  const mia = bots.mucrkrotswy69u.instructions;
  assert.match(mia, /As a coding worker you inherit the task's checks; you do not define them/);
  assert.match(mia, /a coding worker does not delegate/);
  assert.doesNotMatch(mia, /One change → verify → next change/);
  assert.match(bots.reviewer.instructions, /when consulted by a teammate \(read-only\), return the whole report in your answer/);
});

test("Google setup text needs a configured account or a conversation about Google", () => {
  setup();
  const quiet = createConversation("Unrelated", "spark");
  addMessage(quiet.id, "user", "Summarize the local notes file.");
  assert.equal(withGoogleRun(quiet.id, "spark", () => googleAccountInstructions()), "");
  const asked = createConversation("About mail", "spark");
  addMessage(asked.id, "user", "Can you read my Gmail inbox?");
  assert.match(withGoogleRun(asked.id, "spark", () => googleAccountInstructions()), /No Google account is configured on this device/);
  const czech = createConversation("Kalendář", "spark");
  addMessage(czech.id, "user", "Co mám zítra v kalendáři?");
  assert.match(withGoogleRun(czech.id, "spark", () => googleAccountInstructions()), /Google Workspace uses built-in account tools/);
  const accented = createConversation("Kalendář 2", "spark");
  addMessage(accented.id, "user", "Otevři kalendář");
  assert.match(withGoogleRun(accented.id, "spark", () => googleAccountInstructions()), /Google Workspace uses built-in account tools/);
});

test("the X research allowance travels with x_search", () => {
  setup();
  withResearchBudget(() => {
    assert.match(systemPrompt("/w", "", new Set(["x_search"])), /X research allowance: 4 passes per run/);
    assert.doesNotMatch(systemPrompt("/w", "", new Set(["web_search"])), /X research allowance|x_search/);
  });
  delete process.env.X_SEARCH_ENDPOINT;
  assert.equal(availableTools().some(tool => tool.function.name === "x_search"), false, "without an endpoint the tool, and so its rule, is absent");
});
