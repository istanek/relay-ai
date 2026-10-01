import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { installFakeBrowser } from "./fakeBrowser.mjs";
import { closeDb, createConversation, finishRun, listMessages } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { bots, getBot } from "../lib/bots.ts";
import { BOT_PRESETS } from "../lib/botTypes.ts";
import { addSkill, listSkills, skillInstructions, updateSkill } from "../lib/skills.ts";
import { systemPrompt } from "../lib/prompts.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { RunProgress } from "../lib/runProgress.ts";
import { dispatchToolCall } from "../lib/runLoopDispatch.ts";
import { BROWSER_COMMAND_HINT, BROWSER_SKILL_NOTE, isBrowserCommand } from "../lib/browserGuidance.ts";

/**
 * Spec B7 (docs/BROWSER.md, "Agent guidance, bots and the capabilities line"): browser-like skills point to the
 * built-in browser tool in the prompt's head only when the bridge exists, and a browser-like run_command gets one hint
 * per run when its speaker has the tool (and still runs). Node tests have no bridge unless one installs the fake.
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
