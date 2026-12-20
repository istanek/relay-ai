// 2026-11-13: the loader, as in ui-jev-usage.mjs. The fixture imports lib/*.ts into this process, and Node alone does
// not resolve the extensionless imports between those sources (scripts/README.md). lib/storage/db.ts imports
// ../harness/contract since efe5ef3, so plain `node` stopped with ERR_MODULE_NOT_FOUND before the app was opened.
import "../tests/register.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { desktopApiFetch } from "./desktop-api.mjs";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";

// Actual Electron/main.js + production HTTP routes. Only the historical SQLite
// classification is seeded; no browser routes, model responses or services are mocked.
// Run against immutable baseline/fixed stages, never the user's profile.
// Usage, from the stage: SPARK_BUILD_DIR=<build folder> SPARK_PLAYWRIGHT_MODULE=<stage>/node_modules/playwright/index.mjs
//   node scripts/ui-delete-last-chat.mjs <stage> [deleted|blocked]
// "deleted" (the default) is what a stage with the fix shows; "blocked" is what a baseline from before it shows.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), expected = process.argv[3] || "deleted";
assert.ok(["blocked", "deleted"].includes(expected));
assert.equal(existsSync(join(stage, ".env.local")), false, "Stage must have no credential fallback");
const playwright = process.env.SPARK_PLAYWRIGHT_MODULE;
assert.ok(playwright, "Set SPARK_PLAYWRIGHT_MODULE");
// 2026-11-13: the build is the folder SPARK_BUILD_DIR names, read here before the purge below removes the variable.
// ".next-check" stood in both places as the only name, and a release stage is built into .next-release
// (scripts/release.mjs), so the check stopped at a missing BUILD_ID. buildDirectory() is the helper the other
// checks use; it also refuses a build that is older than the stage's source.
const build = buildDirectory(stage, ".next-check");
const output = join(root, "tests/.tmp", `last-chat-${expected}-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace"), dbPath = join(profile, "spark-chat.db");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const sentinel = join(workspace, "keep-this-file.txt");
writeFileSync(sentinel, "Deleting a chat must preserve this workspace file.\n");
const hash = () => createHash("sha256").update(readFileSync(sentinel)).digest("hex");
const beforeHash = hash();
for (const name of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete process.env[name];
Object.assign(process.env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: dbPath,
  SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
  SPARK_BUILD_DIR: build, AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false",
  LLAMA_MODEL_DIRS: join(output, "no-models"), LLM_ENDPOINTS: "unconfigured",
  LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete process.env.ELECTRON_RUN_AS_NODE;
const { addMessage, closeDb, createConversation, db, finishRun } = await import("../lib/storage/db.ts");
const { beginRun } = await import("../lib/agent/runs.ts");
const { executeTool } = await import("../lib/tools/tools.ts");
const { operationsForRun } = await import("../lib/tools/toolOperations.ts");
const { ActionNotStarted, NO_ACCEPTANCE_CHECKS } = await import("../lib/tools/failures.ts");
const other = createConversation("Keep unrelated Mia history", "coder");
addMessage(other.id, "user", "This unrelated test chat must survive deletion.");
const conversation = createConversation("Only Spark chat with old verification refusal", "spark");
addMessage(conversation.id, "user", "Synthetic local verification history for the deletion regression.");
const entry = beginRun(conversation.id, workspace, "unconfigured", "no-model-request");
await assert.rejects(executeTool("verify_task", {}, { conversationId: conversation.id, runId: entry.run.id,
  workspace, signal: entry.controller.signal }), error => error instanceof ActionNotStarted && error.message === NO_ACCEPTANCE_CHECKS);
const operation = operationsForRun(entry.run.id)[0];
assert.equal(operation.state, "failed", "Current production tool refuses before execution");
// The old release stored this exact preflight error as uncertain. Reproduce only
// that durable state, after all schema/setup work so no writer call auto-repairs it.
// 2026-11-13: since a43e354 an old release's record is more than its state. The current tool writes lifecycle_version 1
// and a settled local result, and only a record of the earlier lifecycle (0 and unsettled, the columns' defaults in a
// migrated database) is repaired: with the state alone changed, the 2.6.0 stage refused the deletion with 409, as it
// must for a current record. The old release also kept its run-wide writer after the refusal, where the lease is now
// released when the action settles, so the call above leaves no owner row. The fixture writes all three, as
// tests/conversation-delete-recovery.test.mjs does since that commit.
db().prepare("UPDATE tool_operations SET state='outcome_unknown',local_settled=0,lifecycle_version=0,detail=? WHERE id=?")
  .run("Action interrupted or failed after intent was recorded. Its outcome needs review.", operation.id);
db().prepare("INSERT OR REPLACE INTO workspace_write_owners(scope,run_id,acquired) SELECT scope,run_id,started FROM tool_operations WHERE id=?")
  .run(operation.id);
addMessage(conversation.id, "tool", JSON.stringify({ error: NO_ACCEPTANCE_CHECKS, cancelled: false }), {
  runId: entry.run.id, name: "verify_task", state: "error", detail: NO_ACCEPTANCE_CHECKS });
finishRun(entry.run.id, "stopped"); entry.dispose();
assert.equal(db().prepare("SELECT count(*) AS n FROM workspace_write_owners WHERE run_id=?").get(entry.run.id).n, 1);
closeDb();
const read = query => { const handle = new DatabaseSync(dbPath, { readOnly: true }); try { return handle.prepare(query).all(); } finally { handle.close(); } };
const snapshot = () => ({ conversations: read("SELECT id,bot_id,title FROM conversations ORDER BY rowid"),
  operations: read("SELECT id,run_id,tool,state FROM tool_operations ORDER BY rowid"),
  owners: read("SELECT run_id FROM workspace_write_owners ORDER BY rowid") });
const proof = { actualElectronMain: join(stage, "electron/main.js"),
  buildId: readFileSync(join(stage, build, "BUILD_ID"), "utf8").trim(),
  stage, expected, profile, workspace, responseMocks: false, providerRequests: false, copiedUserData: false,
  fixture: "Real verify_task preflight refusal; its stored operation and writer owner rewritten to the old release's record of it",
  conversationId: conversation.id, runId: entry.run.id, operationId: operation.id, otherConversationId: other.id, before: snapshot() };
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron');\napp.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); });\nimport(${JSON.stringify(pathToFileURL(join(stage, "electron/main.js")).href)});\n`);
const { _electron } = await import(pathToFileURL(playwright).href);
let app;
try {
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(profile), env: { ...process.env } });
  const page = await appWindow(app); page.setDefaultTimeout(20000);
  const requests = [], pageErrors = [];
  page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/")) requests.push({ method: request.method(), path: url.pathname }); });
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const base = new URL(page.url()).origin, fetch = await desktopApiFetch(app, base);
  await page.getByRole("button", { name: "Choose bot: Spark", exact: true }).waitFor();
  const row = page.locator(`[data-conversation-id="${conversation.id}"]`);
  await row.waitFor(); assert.equal(await page.locator("[data-conversation-id]").count(), 1, "Exactly one Spark chat is shown");
  // Leave the chat unopened: viewing a recovery panel can itself repair legacy
  // evidence. DELETE must work even when it is the first relevant user action.
  assert.equal(snapshot().operations[0].state, "outcome_unknown", "Legacy state survives startup until deletion");
  const deleted = page.waitForResponse(response => new URL(response.url()).pathname === `/api/conversations/${conversation.id}` && response.request().method() === "DELETE");
  // 2026-12-19, the redesign: a history row holds the chat's own button and "Actions for <title>", and Rename and Delete
  // are in the menu that button opens (app/ChatHistory.tsx:83-94), where Delete stood in the row itself
  // (0e29acb:app/page.tsx:1597-1604). Opening the menu opens no chat and sends no request, so the chat stays unopened.
  await row.getByRole("button", { name: `Actions for ${conversation.title}`, exact: true }).click();
  await row.getByRole("button", { name: `Delete ${conversation.title}`, exact: true }).click();
  // A deleted chat waits ten seconds for Undo (lib/storage/undoableDelete.ts); Delete now in its toast sends it at once.
  // Delete now is inside the toast's closed "Options" since the redesign (app/page.tsx:1743-1747), where it stood in the
  // toast itself (0e29acb:app/page.tsx:1776). Opened first, as scripts/ui-run-activity.mjs:213 does.
  await page.locator(".sp-undo-toast summary").click();
  await page.getByRole("button", { name: "Delete now", exact: true }).click();
  const response = await deleted; proof.deleteResponse = { status: response.status(), body: await response.json() };
  proof.requestsBeforeDelete = requests.slice(0, requests.findIndex(request => request.method === "DELETE"));
  assert.equal(proof.requestsBeforeDelete.some(request => request.path.endsWith("/workspace-blockers")), false);
  if (expected === "blocked") {
    assert.equal(response.status(), 409); assert.equal(proof.deleteResponse.body.code, "unresolved_operations");
    await page.getByRole("dialog", { name: "Review before deleting chat", exact: true }).waitFor();
    assert.equal((await fetch(`${base}/api/conversations/${conversation.id}`)).status, 200);
    assert.equal(snapshot().operations[0].state, "outcome_unknown");
    proof.baselineFailureReproduced = true;
  } else {
    assert.equal(response.status(), 200);
    await row.waitFor({ state: "hidden" });
    assert.equal((await fetch(`${base}/api/conversations/${conversation.id}`)).status, 404);
    assert.equal(await page.getByRole("dialog", { name: "Review before deleting chat", exact: true }).count(), 0);
    assert.equal(await page.locator("[data-conversation-id]").count(), 0);
    await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    assert.equal(await page.locator("[data-conversation-id]").count(), 0, "Last Spark chat stays deleted after reload");
    assert.equal(snapshot().operations.length, 0); assert.equal(snapshot().owners.length, 0);
    proof.deletedAfterReload = true;
  }
  const otherResponse = await fetch(`${base}/api/conversations/${other.id}`); assert.equal(otherResponse.status, 200);
  const otherData = await otherResponse.json();
  assert.equal(otherData.messages[0].content, "This unrelated test chat must survive deletion.");
  assert.equal(hash(), beforeHash);
  proof.otherChatPreserved = true; proof.workspaceFileUnchanged = true; proof.after = snapshot();
  // Hidden native windows may retain their previous compositor frame until a
  // capture requests a paint. Flush once before recording the asserted view.
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.capturePage(); });
  await page.waitForTimeout(150);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, `${expected}.png`), Buffer.from(png, "base64"));
  assert.deepEqual(pageErrors, []); proof.passed = true;
  console.log(`PASS actual Electron last-chat ${expected}: ${output}`);
} catch (error) { proof.passed = false; proof.error = String(error); throw error; }
finally { if (app) await app.close(); writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2)); }
