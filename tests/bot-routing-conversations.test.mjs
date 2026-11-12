import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, closeDb, createConversation, db, deleteConversation, getConversation, listAttachments, listConversations, listMessages, listRuns, setSetting } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { googleConversationSources, recordGoogleSource } from "../lib/integrations/googleWorkspacePolicy.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";
import { POST as create } from "../app/api/conversations/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { sseData } from "../lib/platform/sse.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  await globalThis.__sparkChatStopGoogle?.();
  delete globalThis.__sparkChatGoogleRuntimes;
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const request = body => new Request("http://localhost/api/conversations", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });
async function drain(response) { for await (const _ of sseData(response.body)) { /* Finish the mock model run. */ } }
async function fixture() {
  const workspace = tempWorkspace(); cleanup.push(() => workspace.cleanup());
  const provider = await fakeProvider((body, response) => {
    assert.ok(!JSON.stringify(body.messages).includes("private-old-history"), "Routing never copies prior messages to the new model request");
    reply(response, { content: "Handled only the new request." });
  });
  cleanup.push(() => provider.close());
  useProvider(provider.url, { SPARK_AGENT_HOME: join(workspace.path, "agent"), AGENT_WORKSPACE: workspace.path });
  const account = { id: "google_routing_fixture", subject: "routing-subject", email: "fixture@example.test",
    grantedScopes: Object.values(GOOGLE_SERVICE_SCOPES).flat(), enabledServices: ["gmail"],
    grants: [{ botId: "spark", services: ["gmail"] }, { botId: "researcher", services: ["gmail"] }],
    calendarIds: ["primary"], status: "connected", connectedAt: Date.now(), updatedAt: Date.now() };
  const save = () => setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts: [account] }));
  save();
  const source = createConversation("Original Google task", "spark");
  const message = addMessage(source.id, "user", "private-old-history");
  addAttachment(message.id, { id: "original-attachment", kind: "document", name: "original.txt", mime: "text/plain", text: "private-old-history attachment", data: "", note: "" });
  addMessage(source.id, "assistant", "private-old-history answer");
  recordGoogleSource(source.id, account.id, "gmail");
  const transfer = () => create(request({ title: "Routed request", bot_id: "researcher", routingSourceConversationId: source.id }));
  const send = id => chat(request({ conversationId: id, endpoint: "test", model: "test-model", message: { content: "Handle a new request." } }));
  return { provider, source, account, save, transfer, send };
}

test("routing POST binds Google provenance atomically without copying history and revocation blocks later requests", async () => {
  const { provider, source, account, save, transfer, send } = await fixture();
  const originalMessages = listMessages(source.id), originalFiles = listAttachments(originalMessages.map(message => message.id));
  const response = await transfer(); assert.equal(response.status, 200);
  const { conversation: target } = await response.json();
  assert.equal(target.bot_id, "researcher"); assert.notEqual(target.id, source.id);
  assert.deepEqual(googleConversationSources(target.id), googleConversationSources(source.id));
  assert.deepEqual(listMessages(target.id), []);
  assert.deepEqual(listMessages(source.id), originalMessages); assert.deepEqual(listAttachments(originalMessages.map(message => message.id)), originalFiles);
  await drain(await send(target.id));
  assert.equal(listRuns(target.id).at(-1).status, "completed"); assert.equal(provider.requests.length, 1);
  const before = listMessages(target.id).length;
  account.grants = account.grants.filter(grant => grant.botId !== "researcher"); save();
  const denied = await send(target.id);
  assert.equal(denied.status, 400); assert.match((await denied.json()).error, /can no longer access/);
  assert.equal(provider.requests.length, 1); assert.equal(listMessages(target.id).length, before);
  assert.deepEqual(listMessages(source.id), originalMessages);
});

test("the independently routed chat stays usable after the original chat is deleted", async () => {
  const { provider, source, transfer, send } = await fixture();
  const response = await transfer(); assert.equal(response.status, 200);
  const { conversation: target } = await response.json();
  deleteConversation(source.id);
  saveBot({ ...getBot("spark"), teammates: [] });
  assert.equal(getConversation(source.id), null); assert.ok(getConversation(target.id));
  const next = await send(target.id); assert.equal(next.status, 200);
  await drain(next);
  assert.equal(listRuns(target.id).at(-1).status, "completed"); assert.equal(provider.requests.length, 1);
  assert.equal(googleConversationSources(target.id).length, 1, "The surviving chat retains its own grant protection");
});

test("a forbidden target or a binding failure leaves no unbound conversation behind", async () => {
  const { account, save, transfer } = await fixture();
  account.grants = [{ botId: "spark", services: ["gmail"] }]; save();
  assert.equal((await transfer()).status, 400); assert.equal(listConversations().length, 1);
  account.grants.push({ botId: "researcher", services: ["gmail"] }); save();
  db().exec(`CREATE TRIGGER reject_new_routing_source BEFORE INSERT ON settings
    WHEN NEW.key LIKE 'google.sources.%' AND NOT EXISTS (SELECT 1 FROM settings WHERE key=NEW.key)
    BEGIN SELECT RAISE(ABORT, 'Fixture rejects a new source binding'); END`);
  const failed = await transfer();
  assert.equal(failed.status, 400); assert.match((await failed.json()).error, /Fixture rejects/);
  assert.equal(listConversations().length, 1, "A provenance-write failure rolls back conversation creation");
});
