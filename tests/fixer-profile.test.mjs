import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { bots, getBot, saveBot, bundledBots } from "../lib/team/bots.ts";
import { BOT_PRESETS } from "../lib/team/botTypes.ts";
import { closeDb, createConversation, db, getSetting, setSetting } from "../lib/storage/db.ts";
import { FIXER_BOT, validateComputerAccess } from "../lib/team/fixerBot.ts";
import { computerToolAllowed } from "../lib/security/computerAccessPolicy.ts";
import { exportBotBundle, previewBotImport, importBotBundle } from "../lib/team/botTransfer.ts";
import { parseBotBundle } from "../lib/team/botTransferValidation.ts";
import { validateCodingConfig } from "../lib/team/codingOrchestrationState.ts";
import { assertCodingRoute, automaticCodingConfig, bindCodingRoute } from "../lib/team/codingRouting.ts";
import { assertBotRoutingTransfer, routingRoster, suggestBot } from "../lib/team/botRouting.ts";
import { automaticTaskRoute } from "../lib/team/taskRouting.ts";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb(); delete globalThis.sparkBotTransferPreviews;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: join(temp.path, "logs"), SEARCH_PROVIDER: "duckduckgo", SPARK_MCP_SERVERS: "", LLAMA_MODEL_DIRS: join(temp.path, "models") });
  return temp;
}
function migrate() {
  setSetting("bot_profiles", JSON.stringify(BOT_PRESETS));
  process.env.SPARK_DEFAULT_TEAM = "bundled";
  return bots();
}

test("Fixer is added once with read-only defaults and Spark routing, without changing existing models or profiles", () => {
  setup(); const originalProfiles = structuredClone(BOT_PRESETS);
  originalProfiles[0].model = "chosen-model"; originalProfiles[0].endpoint = "test";
  setSetting("bot_profiles", JSON.stringify(originalProfiles)); process.env.SPARK_DEFAULT_TEAM = "bundled";
  const first = bots(), fixer = first.find(bot => bot.id === "fixer");
  assert.deepEqual(fixer.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(fixer.handoffs, false); assert.deepEqual(fixer.teammates, []);
  assert.equal(getBot("spark").model, "chosen-model"); assert.ok(getBot("spark").teammates.includes("fixer"));
  assert.deepEqual(first.filter(bot => bot.id !== "fixer" && bot.id !== "spark"), originalProfiles.filter(bot => bot.id !== "spark"));
  assert.deepEqual(bots(), first); assert.equal(getSetting("bot_fixer_profile_v1"), "added");
  setSetting("bot_profiles", JSON.stringify(first.filter(bot => bot.id !== "fixer").map(bot => ({ ...bot, teammates: bot.teammates.filter(id => id !== "fixer") }))));
  assert.ok(!bots().some(bot => bot.id === "fixer"), "deleting the profile does not resurrect it");
});

test("migration respects a user-created Fixer and a full roster", () => {
  setup(); process.env.SPARK_DEFAULT_TEAM = "bundled";
  const custom = { ...BOT_PRESETS[1], id: "custom-fixer", name: "Fixer", model: "custom", teammates: [] };
  setSetting("bot_profiles", JSON.stringify([...BOT_PRESETS, custom]));
  assert.deepEqual(bots().find(bot => bot.name === "Fixer"), custom);
  assert.equal(bots().filter(bot => bot.name === "Fixer").length, 1);
  db().prepare("DELETE FROM settings WHERE key=?").run("bot_fixer_profile_v1");
  const full = Array.from({ length: 20 }, (_, i) => ({ ...BOT_PRESETS[0], id: i ? `custom-${i}` : "spark", name: `Custom ${i}`, teammates: [] }));
  setSetting("bot_profiles", JSON.stringify(full)); assert.deepEqual(bots(), full);
});

test("computer policy is deny-by-default and is independent of the bot tool checklist", () => {
  const read = { commands: "disabled", readFolders: [] }, ask = { ...read, commands: "ask" };
  for (const name of ["computer_info", "computer_files", "read_file", "list_files", "fetch_page", "update_plan"]) assert.equal(computerToolAllowed(name, read), true, name);
  for (const name of ["write_file", "edit_file", "verify_task", "set_task_contract", "delegate_tasks", "handoff_to_bot", "dispatch_coding_worker", "schedule_task", "create_bot", "update_bot", "browser", "install_mcp_server", "mcp_call", "install_skill", "memory", "unknown_future_tool"]) {
    assert.equal(computerToolAllowed(name, read), false, name); assert.equal(computerToolAllowed(name, ask), false, name);
  }
  for (const name of ["run_command", "ensure_runtime"]) {
    assert.equal(computerToolAllowed(name, read), false); assert.equal(computerToolAllowed(name, ask), true);
  }
  assert.equal(computerToolAllowed("computer_info"), false); assert.equal(computerToolAllowed("computer_files"), false);
  assert.equal(computerToolAllowed("run_command"), true, "ordinary bot permissions are preserved");
});

test("save validates canonical existing folders and cannot drop established protection by omission", () => {
  const temp = setup(); migrate(); const dir = join(temp.path, "logs"); mkdirSync(dir, { recursive: true });
  const saved = saveBot({ ...getBot("fixer"), computerAccess: { commands: "ask", readFolders: [dir, join(dir, ".")] } });
  assert.deepEqual(saved.computerAccess, { commands: "ask", readFolders: [realpathSync(dir)] });
  const { computerAccess, ...legacyUpdate } = saved;
  assert.deepEqual(saveBot({ ...legacyUpdate, description: "Updated by an older client" }).computerAccess, computerAccess);
  for (const value of [null, {}, { commands: "auto", readFolders: [] }, { commands: ["ask"], readFolders: [] }, { commands: "disabled", readFolders: [], writeFolders: [dir] }, { commands: "disabled", readFolders: Array(9).fill(dir) }]) assert.throws(() => validateComputerAccess(value));
  const file = join(temp.path, "file.txt"); writeFileSync(file, "fixture");
  for (const path of ["relative", file, join(temp.path, "missing"), "\\\\host\\share", "\\\\?\\C:\\Windows", "bad\0path"]) assert.throws(() => validateComputerAccess({ commands: "disabled", readFolders: [path] }), undefined, path);
  assert.throws(() => saveBot({ ...saved, computerAccess: null }));
  assert.deepEqual(getBot("fixer").computerAccess, computerAccess);
  assert.deepEqual(bundledBots([...BOT_PRESETS, FIXER_BOT]).at(-1).computerAccess, FIXER_BOT.computerAccess);
});

test("bare Windows drive names explain full-drive grants without granting relative paths", { skip: process.platform !== "win32" }, () => {
  for (const path of ["C:", "c:", " D: "]) {
    assert.throws(() => validateComputerAccess({ commands: "disabled", readFolders: [path] }), error => {
      assert.match(error.message, /drive-relative/);
      assert.ok(error.message.includes(`${path.trim()}\\`));
      assert.match(error.message, /trailing backslash/);
      return true;
    });
  }
  assert.throws(() => validateComputerAccess({ commands: "disabled", readFolders: ["C:folder"] }), /absolute local folder/);
});

test("export preserves tool restrictions and protected mode; import resets local grants and shell permission", async () => {
  const temp = setup(); migrate();
  const server = await fakeProvider((_body, res) => res.end(JSON.stringify({ data: [{ id: "test-model" }] })), { metadata: true }); cleanup.push(() => server.close());
  useProvider(server.url);
  saveBot({ ...getBot("fixer"), tools: ["read_file", "computer_info"], computerAccess: { commands: "ask", readFolders: [temp.path] } });
  const bundle = exportBotBundle(), exported = bundle.bots.find(bot => bot.id === "fixer");
  assert.deepEqual(exported.tools, ["read_file", "computer_info"]);
  assert.deepEqual(exported.computerAccess, { commands: "ask", readFolders: [realpathSync(temp.path)] });
  assert.deepEqual(parseBotBundle(bundle), bundle);
  exported.computerAccess.readFolders = ["Z:\\folder-from-another-computer"];
  const options = { mode: "copy", models: [], workspaces: [] }, preview = await previewBotImport(bundle, options);
  assert.ok(preview.issues.some(issue => issue.subject === "Computer access: Fixer" && issue.severity === "warning"));
  const imported = await importBotBundle(preview.token), copy = imported.bots.find(bot => bot.id !== "fixer" && bot.name === "Fixer");
  assert.deepEqual(copy.computerAccess, { commands: "disabled", readFolders: [] });
  assert.deepEqual(copy.tools, exported.tools);
  assert.deepEqual(getBot("fixer").computerAccess, { commands: "ask", readFolders: [realpathSync(temp.path)] }, "copy import does not change original grants");
  const altered = structuredClone(bundle); altered.bots[0].tools = ["made_up_tool"]; assert.throws(() => parseBotBundle(altered));
});

test("merging an old export cannot remove an existing computer protection boundary", async () => {
  setup(); migrate();
  const server = await fakeProvider((_body, res) => res.end(JSON.stringify({ data: [{ id: "test-model" }] })), { metadata: true }); cleanup.push(() => server.close()); useProvider(server.url);
  const bundle = exportBotBundle(); delete bundle.bots.find(bot => bot.id === "fixer").computerAccess;
  const preview = await previewBotImport(bundle, { mode: "merge", models: [], workspaces: [] });
  assert.ok(preview.issues.some(issue => issue.subject === "Computer access: Fixer"));
  await importBotBundle(preview.token); assert.deepEqual(getBot("fixer").computerAccess, { commands: "disabled", readFolders: [] });
});

test("protected profiles cannot be coding workers or orchestrators even when their generic tool list is unrestricted", () => {
  setup(); migrate(); saveBot({ ...getBot("fixer"), computerAccess: { commands: "ask", readFolders: [] } });
  assert.throws(() => validateCodingConfig({ orchestratorBotId: "spark", workerBotId: "fixer", maxRepairs: 1 }), /computer-assistance/);
  assert.throws(() => validateCodingConfig({ orchestratorBotId: "fixer", workerBotId: "coder", maxRepairs: 1 }), /computer-assistance/);
  assert.throws(() => automaticCodingConfig({ botId: "spark" }, "fixer"), /computer-assistance/);
});

test("a converted protected bot cannot route through retained teammates or legacy coding APIs", () => {
  setup(); migrate();
  const prior = getBot("researcher"), protectedBot = saveBot({ ...prior, computerAccess: { commands: "ask", readFolders: [] } });
  assert.deepEqual(protectedBot.teammates, prior.teammates); assert.equal(protectedBot.handoffs, true, "the saved preference does not override computer policy");
  const conversation = createConversation("Protected troubleshooting", protectedBot.id);
  for (const input of [{ botId: protectedBot.id, message: "Transfer this to Forge." }, { botId: protectedBot.id, conversationId: conversation.id, message: "Build an app." }]) {
    assert.deepEqual(routingRoster(input).permitted, []); assert.equal(suggestBot(input), null);
    assert.throws(() => automaticCodingConfig(input, "coder"), /Protected computer-assistance/);
  }
  assert.throws(() => assertBotRoutingTransfer({ sourceConversationId: conversation.id, targetBotId: "coder" }), /Protected computer-assistance/);
  setSetting("coding.orchestration", JSON.stringify({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1, autoRouting: true }));
  const input = { botId: protectedBot.id, conversationId: conversation.id };
  assert.throws(() => assertCodingRoute(input), /Protected computer-assistance/);
  const target = createConversation("Would be worker", "coder");
  assert.throws(() => bindCodingRoute(target.id, input, false), /Protected computer-assistance/);
});

test("installation routes to the computer specialist as a job without creating a coding team", async () => {
  setup(); migrate();
  const server = await fakeProvider((body, res) => {
    const row = body.state.bots.find(bot => bot.name === "Fixer"); assert.ok(row);
    assert.equal(row.code_option, undefined, "even an unrestricted tools list cannot offer Fixer as coder");
    assert.match(body.questions.task_route.criteria[row.job_option], /installing existing tools/);
    res.end(JSON.stringify(jevAnswers(body, { task_route: row.job_option })));
  }); cleanup.push(() => server.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "fixture-only-key", TYPESAFE_BASE_URL: server.url });
  const result = await automaticTaskRoute({ botId: "spark", message: "Zjisti proc mi na Windows ARM64 nejde Python a pomoz s instalaci." });
  assert.equal(result.coding, null); assert.equal(result.suggestion.bot.id, "fixer");
});
