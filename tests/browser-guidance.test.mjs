import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { installFakeBrowser } from "./fakeBrowser.mjs";
import { closeDb, createConversation, db, finishRun, getSetting, listMessages, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, bundledBots, getBot, saveBot } from "../lib/team/bots.ts";
import { BOT_PRESETS } from "../lib/team/botTypes.ts";
import file from "../lib/team/defaultBots.ts";
import { availableTools } from "../lib/tools/tools.ts";
import { addSkill, listSkills, skillInstructions, updateSkill } from "../lib/tools/skills.ts";
import { systemPrompt } from "../lib/prompt/prompts.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { dispatchToolCall } from "../lib/agent/runLoopDispatch.ts";
import { BROWSER_COMMAND_HINT, BROWSER_SKILL_NOTE, isBrowserCommand } from "../lib/integrations/browserGuidance.ts";
import { GET as capabilities } from "../app/api/capabilities/route.ts";

/**
 * Spec B7-B9 (docs/BROWSER.md, "Agent guidance, bots and the capabilities line"): browser-like skills point to the
 * built-in browser tool in the prompt's head only when the bridge exists, a browser-like run_command gets one hint per
 * run when its speaker has the tool (and still runs), bots with run_command get the tool (bundled team at load, stored
 * profiles once under a flag) and /api/capabilities names it. Node tests have no bridge unless one installs the fake.
 */
const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env"); // after useProvider, which clears it
  return temp.path;
}
const bridge = () => { const fake = installFakeBrowser(); cleanups.push(() => fake.uninstall()); return fake; };
const names = list => list.map(tool => tool.function.name);
const byId = list => Object.fromEntries(list.map(bot => [bot.id, bot]));
const skillsIn = text => JSON.parse(/Available skills \(user-enabled local instructions\): (\[.*?\])\. When a skill matches/s.exec(text)?.[1] ?? "[]");

// ---- B7: the skills note -----------------------------------------------------------------------------------------

test("a browser-like skill carries the note only when the bridge exists, other skills never, in the same bytes every time", () => {
  const root = setup();
  // The repository's agent-browser skill, as the owner registered it, and two more.
  const agentBrowser = addSkill({ path: resolve("skills/agent-browser") });
  addSkill({ content: "---\nname: writing\ndescription: Write clear project notes.\n---\n\nKeep it short." });
  addSkill({ content: "---\nname: webapp-testing\ndescription: Test local web applications with Playwright scripts.\n---\n\nRun the tests." });
  assert.ok(listSkills().every(skill => skill.enabled), JSON.stringify(listSkills().map(skill => [skill.name, skill.compatibility?.status])));
  const without = skillInstructions();
  assert.ok(without.includes('"name":"agent-browser"') && !without.includes('"note"'), "no bridge (npm run dev, node tests): no note, as before");
  bridge();
  const withBridge = skillInstructions();
  assert.equal(withBridge, skillInstructions(), "byte-identical across calls: the head starts every prompt cache");
  const entries = byId(skillsIn(withBridge).map(skill => ({ ...skill, id: skill.name })));
  assert.equal(entries["agent-browser"].note, BROWSER_SKILL_NOTE);
  assert.equal(entries["webapp-testing"].note, BROWSER_SKILL_NOTE, "Playwright in the description is a browser skill too");
  assert.equal(entries.writing.note, undefined);
  assert.equal(withBridge.replaceAll(`,"note":${JSON.stringify(BROWSER_SKILL_NOTE)}`, ""), without, "the note is the only difference");
  // The skill itself says so as well: the live registry may point to another copy, so both mechanisms exist.
  assert.match(entries["agent-browser"].description, /Use only when the user asks for agent-browser or their installed Chrome; the app's built-in browser tool covers viewing, testing and clicking pages\./);
  // The head every request of a conversation starts with: the note is in it, the same twice.
  assert.ok(systemPrompt(root).includes(BROWSER_SKILL_NOTE)); assert.equal(systemPrompt(root), systemPrompt(root));
  // A disabled skill is not listed at all, so it carries nothing.
  updateSkill(agentBrowser, false);
  assert.ok(!skillInstructions().includes('"name":"agent-browser"'));
});

// ---- B7: the run_command hint ------------------------------------------------------------------------------------

const say = text => process.platform === "win32" ? `Write-Output '${text}'` : `echo '${text}'`;
function dispatcher({ bot } = {}) {
  const root = setup();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Browser hint", "spark");
  const entry = beginRun(conversation.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  let progress = new RunProgress(), id = 0;
  const context = () => ({ conversationId: conversation.id, runId: entry.run.id, root, emit: () => {}, settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress });
  const speaker = { bot: bot ?? getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set() };
  const run = async command => {
    await dispatchToolCall({ id: `call_${++id}`, type: "function", function: { name: "run_command", arguments: JSON.stringify({ command }) } },
      { ctx: context(), speaker, verdict, ledger, requestIndex: 1, looping: false, handoff: async () => { throw new Error("No handoff."); } });
    const row = listMessages(conversation.id).filter(message => message.role === "tool").at(-1);
    return { result: JSON.parse(row.content), state: row.state };
  };
  return { root, run, nextRun: () => { progress = new RunProgress(); } };
}

test("the first browser-like command of a run gets the hint when the speaker has the tool; the command runs either way", async () => {
  bridge();
  const { root, run, nextRun } = dispatcher();
  process.env.SPARK_LOG_DIR = join(root, "logs");
  const first = await run(say("agent-browser open shader-planet.html"));
  assert.equal(first.state, "done"); assert.equal(first.result.exitCode, 0); assert.match(first.result.stdout, /agent-browser open shader-planet\.html/, "the command ran");
  assert.equal(first.result.hint, BROWSER_COMMAND_HINT);
  assert.deepEqual(Object.keys(first.result).slice(-1), ["hint"], "after the command's own fields");
  const second = await run(say("msedge --headless --screenshot=page.png page.html"));
  assert.match(second.result.stdout, /msedge --headless/); assert.equal(second.result.hint, undefined, "once per run");
  const plain = await run(say("hello"));
  assert.equal(plain.result.hint, undefined);
  nextRun();
  assert.equal((await run(say("npx playwright test"))).result.hint, BROWSER_COMMAND_HINT, "a new run gets it again");
  // How often a model still reaches for a browser command line, in the log: the run only, never the command (credentials).
  const hints = readFileSync(join(root, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.event === "browser.hint");
  assert.equal(hints.length, 2);
  for (const line of hints) assert.deepEqual(Object.keys(line).sort(), ["event", "level", "pid", "runId", "ts"]);
});

test("no hint without the bridge or for a speaker whose list lacks the browser, and none for ordinary commands", async () => {
  const plainRun = dispatcher();
  const noBridge = await plainRun.run(say("agent-browser open index.html"));
  assert.equal(noBridge.result.exitCode, 0); assert.equal(noBridge.result.hint, undefined, "no bridge, no tool, no hint");
  bridge();
  const limited = { ...BOT_PRESETS.find(bot => bot.id === "coder"), tools: ["read_file", "run_command"] };
  const { run } = dispatcher({ bot: limited });
  const result = await run(say("Start-Process index.html"));
  assert.equal(result.result.exitCode, 0); assert.equal(result.result.hint, undefined, "the speaker cannot call the browser");
  for (const command of ["npm run build", "Get-ChildItem *.html", "git commit -m 'chrome tab fix'", "Start-Process notepad notes.txt"]) assert.equal(isBrowserCommand(command), false, command);
  for (const command of ["agent-browser snapshot", "& 'C:/Program Files/Google/Chrome/Application/chrome.exe' --headless=new --dump-dom file:///C:/x/a.html", "Invoke-Item .\\index.html", "Start-Process msedge index.html", "npx playwright test"]) assert.equal(isBrowserCommand(command), true, command);
});

// ---- B8: bots ----------------------------------------------------------------------------------------------------

test("the bundled team gives the browser to the specialists with run_command, not to Elon; Spark and Mia keep every tool", () => {
  setup(); process.env.SPARK_DEFAULT_TEAM = "bundled";
  const team = byId(bundledBots());
  assert.deepEqual(team.coder.tools, [...file.find(bot => bot.id === "coder").tools, "browser"], "Picaso");
  assert.deepEqual(team.reviewer.tools, [...file.find(bot => bot.id === "reviewer").tools, "browser"], "Einstein");
  assert.deepEqual(team.researcher.tools, file.find(bot => bot.id === "researcher").tools, "Elon has no run_command");
  assert.equal(team.spark.tools, undefined); assert.equal(Object.values(team).find(bot => bot.name === "Mia").tools, undefined);
  assert.ok(!file.find(bot => bot.id === "coder").tools.includes("browser"), "the generated file stays as exported; the rule applies when it loads");
  assert.deepEqual(byId(bots()).coder.tools, team.coder.tools, "a fresh profile sees the same");
  process.env.SPARK_DEFAULT_TEAM = "presets";
  assert.deepEqual(bundledBots(), BOT_PRESETS, "the presets have no lists");
  // The allow-list is a permission; the catalog still needs the bridge, so node tests and npm run dev send what they did.
  process.env.SPARK_DEFAULT_TEAM = "bundled";
  assert.ok(!names(availableTools(team.coder)).includes("browser"));
  bridge();
  assert.ok(names(availableTools(team.coder)).includes("browser") && names(availableTools(team.reviewer)).includes("browser"));
  assert.ok(!names(availableTools(team.researcher)).includes("browser"));
});

const preset = id => structuredClone(BOT_PRESETS.find(bot => bot.id === id));
const legacy = () => [preset("spark"), { ...preset("coder"), tools: ["read_file", "write_file", "run_command"] }, { ...preset("researcher"), tools: ["web_search", "fetch_page"] },
  { ...preset("reviewer"), tools: ["read_file", "run_command", "browser"] }];

test("a profile stored before the browser gets it once: only lists with run_command, additively, and a later removal stays", () => {
  setup();
  const before = legacy();
  setSetting("bot_profiles", JSON.stringify(before));
  assert.equal(getSetting("bot_tools_browser_v1"), null);
  const migrated = byId(bots());
  assert.deepEqual(migrated.coder.tools, ["read_file", "write_file", "run_command", "browser"]);
  assert.deepEqual(migrated.researcher.tools, ["web_search", "fetch_page"], "no run_command: unchanged");
  assert.deepEqual(migrated.reviewer.tools, ["read_file", "run_command", "browser"], "already there: not doubled");
  assert.equal(migrated.spark.tools, undefined, "no list: every tool already");
  for (const bot of before) { const { tools: _old, ...rest } = bot, { tools: _new, ...after } = migrated[bot.id]; assert.deepEqual(after, rest, `${bot.id}: nothing else changed`); }
  assert.deepEqual(JSON.parse(getSetting("bot_profiles")), Object.values(migrated), "stored, not only returned");
  assert.deepEqual(JSON.parse(getSetting("bot_tools_browser_v1")), ["coder"], "the flag names the bots that got it");
  const stored = getSetting("bot_profiles");
  bots(); getBot("coder");
  assert.equal(getSetting("bot_profiles"), stored, "idempotent under its flag");
  saveBot({ ...getBot("coder"), tools: ["read_file", "write_file", "run_command"] });
  assert.deepEqual(getBot("coder").tools, ["read_file", "write_file", "run_command"], "the user's later choice stays");
});

test("a fresh profile is marked on its first read, so a list the user saves without the browser keeps it out", () => {
  setup();
  bots();
  assert.equal(getSetting("bot_tools_browser_v1"), "[]");
  saveBot({ ...getBot("coder"), tools: ["read_file", "run_command"] });
  assert.deepEqual(getBot("coder").tools, ["read_file", "run_command"]);
});

test("the migration writes inside a caller's transaction and goes back with it", () => {
  setup();
  setSetting("bot_profiles", JSON.stringify(legacy()));
  db().exec("BEGIN IMMEDIATE"); // as lib/team/botTransfer.ts imports bots
  try { assert.ok(getBot("coder").tools.includes("browser")); } finally { db().exec("ROLLBACK"); }
  assert.equal(getSetting("bot_tools_browser_v1"), null);
  assert.ok(!JSON.parse(getSetting("bot_profiles")).find(bot => bot.id === "coder").tools.includes("browser"));
  assert.ok(getBot("coder").tools.includes("browser"), "the next read migrates again");
  assert.deepEqual(JSON.parse(getSetting("bot_tools_browser_v1")), ["coder"]);
});

// ---- B9: the capabilities line -----------------------------------------------------------------------------------

test("the capabilities list names the browser: built in with the bridge, desktop app only without", async () => {
  setup();
  const line = async () => (await (await capabilities(new Request("http://localhost/api/capabilities"))).json()).capabilities.find(item => item.id === "browser");
  assert.deepEqual(await line(), { id: "browser", icon: "globe", label: "Browser", note: "desktop app only", ready: false });
  bridge();
  assert.deepEqual(await line(), { id: "browser", icon: "globe", label: "Browser", note: "built-in · private session", ready: true });
  assert.ok(readFileSync(resolve("lib/client/icons.ts"), "utf8").includes("globe:"), "the icon exists");
});
