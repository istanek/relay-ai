// The kept versions of a bot's profile and the way back to one (lib/team/bots.ts writeBotProfiles, botHistory,
// restoreBotVersion). Owner decision 2026-12-10: until then the roster was one stored value that every save replaced,
// so a change, by the user or by a bot through update_bot, could not be seen afterwards or taken back.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addBotVersion, addMessage, botVersions, BOT_VERSIONS_KEPT, closeDb, createConversation, db, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { botHistory, bots, getBot, restoreBotVersion, saveBot } from "../lib/team/bots.ts";
import { exportBotBundle, importBotBundle, previewBotImport } from "../lib/team/botTransfer.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { GET as botsGet, POST as botsPost } from "../app/api/bots/route.ts";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkBotTransferPreviews;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
/** A profile of its own with the preset team (Spark, Scout, Forge, Sage) and one connection, "test", that lists two models. */
async function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: [{ id: "test-model" }, { id: "other-model" }] })), { metadata: true });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return temp;
}
const shape = version => ({ author: version.author, change: version.change, note: version.note, current: version.current, changes: version.changes });
const post = body => new Request("http://localhost/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a saved change leaves the state the bot was in and the new one, with who made it; a save that changes nothing leaves none", async () => {
  await setup();
  const before = getBot("coder");
  assert.deepEqual(botHistory("coder"), [], "nothing is kept of a bot that was never changed");

  saveBot({ ...before, description: "Fixes and builds." });
  assert.deepEqual(botHistory("coder").map(shape), [
    { author: "user", change: "changed", note: "", current: true, changes: [{ field: "Specialty", from: before.description, to: "Fixes and builds." }] },
    { author: "app", change: "baseline", note: "", current: false, changes: [] }],
  "the state the bot is leaving is kept first, so that the first recorded change can be taken back");

  saveBot({ ...getBot("coder") });
  assert.equal(botHistory("coder").length, 2, "a save that changes nothing is no version");

  saveBot({ ...getBot("coder"), endpoint: "test", model: "test-model", teammates: ["spark"], tools: ["read_file", "list_files"], handoffs: false },
    { author: "agent", runId: "run-1", note: "Spark" });
  const [newest] = botHistory("coder");
  assert.deepEqual(shape(newest), { author: "agent", change: "changed", note: "Spark", current: true, changes: [
    { field: "Model", from: "the app's default", to: "test-model on test" },
    { field: "Handoffs", from: "allowed", to: "off" },
    { field: "Teammates", from: "Spark, Scout, Sage", to: "Spark" },
    { field: "Tools", from: "every tool", to: "2 selected: read_file, list_files" }] });
  assert.equal(botVersions("coder")[0].run_id, "run-1", "the run a bot changed it in is kept with the version");
  assert.equal(botHistory("coder").length, 3, "the earlier version was the state it left, so no second baseline");

  const created = saveBot({ name: "Atlas", avatar: "🧭", color: "#112233", description: "Maps.", instructions: "Read maps.", handoffs: true, teammates: ["spark"] });
  assert.deepEqual(botHistory(created.id).map(shape), [{ author: "user", change: "created", note: "", current: true, changes: [] }]);
  assert.deepEqual(botHistory("reviewer"), [], "a bot that was not changed gets no version from another bot's save");
  assert.throws(() => botHistory("nobody"), /no longer exists/);
});

test("update_bot through the tool leaves a version that names the bot and the run that made it", async () => {
  const temp = await setup();
  const conversation = createConversation("Change a bot");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "change the coder bot's specialty", { runId: entry.run.id });
  await executeTool("update_bot", { id: "coder", description: "Repairs and refactors." }, { conversationId: conversation.id, runId: entry.run.id, bot: getBot() });
  const [newest, baseline] = botHistory("coder");
  assert.deepEqual([newest.author, newest.change, newest.note, baseline.change], ["agent", "changed", "Spark", "baseline"]);
  assert.equal(botVersions("coder")[0].run_id, entry.run.id);
});

test("a restore brings a version back as a new version; it keeps computer access and leaves out what no longer exists", async () => {
  await setup();
  const before = getBot("coder");
  saveBot({ ...before, description: "Second specialty.", endpoint: "test", model: "test-model" });
  saveBot({ ...getBot("coder"), instructions: "Third instructions.", computerAccess: { commands: "disabled", readFolders: [] } });
  const baseline = botHistory("coder").at(-1);

  const restored = restoreBotVersion(baseline.id);
  assert.deepEqual([restored.description, restored.instructions, restored.endpoint, restored.model], [before.description, before.instructions, "", ""]);
  assert.deepEqual(restored.computerAccess, { commands: "disabled", readFolders: [] }, "a restore never removes a protected boundary");
  assert.deepEqual(getBot("coder"), restored);
  const [newest] = botHistory("coder");
  assert.deepEqual([newest.author, newest.change, newest.note, newest.current], ["user", "restored", String(baseline.saved), true]);
  assert.equal(botHistory("coder").length, 4, "the restore is a version of its own, so it can be taken back too");

  // A version that names what is gone since: a teammate, a tool of the catalog, a connection.
  const state = extra => JSON.stringify({ ...before, ...extra });
  const kept = extra => { addBotVersion({ bot_id: "coder", saved: 1, author: "user", run_id: null, change: "changed", note: "", profile: state(extra) }); return botVersions("coder")[0].id; };
  const partial = restoreBotVersion(kept({ teammates: ["ghost", "reviewer", "coder"], tools: ["read_file", "a_tool_that_is_gone"] }));
  assert.deepEqual([partial.teammates, partial.tools], [["reviewer"], ["read_file"]]);
  assert.throws(() => restoreBotVersion(kept({ endpoint: "gone", model: "gone-model" })), Error, "a version on a connection that is not configured is refused");
  assert.equal(getBot("coder").endpoint, "", "and the bot stays as it was");
  assert.throws(() => restoreBotVersion(987654), /no longer kept/);
  assert.throws(() => restoreBotVersion(Number.NaN), /no longer kept/);
});

test("the newest versions of a bot are kept, and a picture stays as long as a version shows it", async () => {
  await setup();
  const profile = JSON.stringify(getBot("reviewer")), picture = { hash: "a".repeat(64), image: "data:image/png;base64,AAAA" };
  const add = (note, shown) => addBotVersion({ bot_id: "reviewer", saved: Date.now(), author: "user", run_id: null, change: "changed", note, profile }, shown);
  const pictures = () => db().prepare("SELECT hash FROM bot_profile_images").all().map(row => row.hash);
  add("with a picture", picture);
  for (let index = 1; index < BOT_VERSIONS_KEPT; index++) add(`version ${index}`);
  assert.equal(botVersions("reviewer").length, BOT_VERSIONS_KEPT);
  assert.deepEqual(pictures(), [picture.hash]);
  add("one more");
  const rows = botVersions("reviewer");
  assert.equal(rows.length, BOT_VERSIONS_KEPT, "the oldest version goes first");
  assert.deepEqual([rows[0].note, rows.at(-1).note], ["one more", "version 1"]);
  assert.deepEqual(pictures(), [], "a picture no kept version shows is not kept either");
  add("another bot's version does not count against this one", picture);
  db().prepare("UPDATE bot_profile_versions SET bot_id='coder' WHERE note LIKE 'another bot%'").run();
  assert.equal(botVersions("reviewer").length, BOT_VERSIONS_KEPT - 1);
});

test("an import leaves a version for each bot it changed, marked as an import", async () => {
  await setup();
  const bundle = exportBotBundle();
  bundle.bots.find(bot => bot.id === "coder").name = "Imported Forge";
  const checked = await previewBotImport(bundle, { mode: "merge", models: [], workspaces: [] });
  assert.equal(checked.canImport, true);
  await importBotBundle(checked.token);
  assert.equal(getBot("coder").name, "Imported Forge");
  assert.deepEqual(botHistory("coder").map(shape), [
    { author: "import", change: "imported", note: "", current: true, changes: [{ field: "Name", from: "Forge", to: "Imported Forge" }] },
    { author: "app", change: "baseline", note: "", current: false, changes: [] }]);
  assert.deepEqual(botHistory("reviewer"), [], "a bot the import left as it was gets no version");
});

test("the bots route lists a bot's history and restores a version through a same-origin request", async () => {
  await setup();
  const before = getBot("researcher");
  saveBot({ ...before, description: "Reads sources." });
  const listed = await (await botsGet(new Request("http://localhost/api/bots?history=researcher"))).json();
  assert.deepEqual(listed.versions.map(version => version.change), ["changed", "baseline"]);
  assert.equal((await botsGet(new Request("http://localhost/api/bots?history=nobody"))).status, 404);
  assert.equal((await (await botsGet(new Request("http://localhost/api/bots"))).json()).bots.length, 4, "without the parameter the route answers with the roster");
  assert.equal((await (await botsGet()).json()).bots.length, 4);

  const response = await botsPost(post({ action: "restore", version: listed.versions[1].id }));
  const data = await response.json();
  assert.equal(response.status, 200, data.error);
  assert.equal(data.bot.description, before.description);
  assert.equal(data.bots.find(bot => bot.id === "researcher").description, before.description);
  assert.equal((await botsPost(post({ action: "restore", version: "not a number" }))).status, 400);
  const foreign = new Request("http://localhost/api/bots", { method: "POST", headers: { "content-type": "application/json", origin: "https://elsewhere.example" },
    body: JSON.stringify({ action: "restore", version: listed.versions[0].id }) });
  assert.equal((await botsPost(foreign)).status, 403, "a restore is a change like any other: same origin only");
  assert.equal(bots().find(bot => bot.id === "researcher").description, before.description);
});
