// Actual Electron/API/SQLite deletion, with sanitized persisted metadata from an
// actual cancelled image request. This replays its terminal state, not generation.
// Usage, from the stage: SPARK_BUILD_DIR=<build folder> SPARK_PLAYWRIGHT_MODULE=<stage>/node_modules/playwright/index.mjs
//   node scripts/ui-delete-cancelled-image.mjs <stage> [deleted|blocked]
// "deleted" (the default) is what a stage with the fix shows; "blocked" is what a baseline from before it shows.
// 2026-11-13: the loader, as in ui-jev-usage.mjs. The fixture imports lib/*.ts into this process, and Node alone does
// not resolve the extensionless imports between those sources (scripts/README.md). lib/storage/db.ts imports
// ../harness/contract since efe5ef3, so plain `node` stopped with ERR_MODULE_NOT_FOUND before the app was opened.
import "../tests/register.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";
import { desktopApiFetch } from "./desktop-api.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), expected = process.argv[3] || "deleted";
assert.ok(["blocked", "deleted"].includes(expected));
const playwright = process.env.SPARK_PLAYWRIGHT_MODULE;
// 2026-11-13: the build is the folder SPARK_BUILD_DIR names, read here before the purge below removes the variable.
// ".next-check" stood in both places as the only name, and a release stage is built into .next-release
// (scripts/release.mjs), so the check stopped at a missing BUILD_ID. buildDirectory() is the helper the other
// checks use; it also refuses a build that is older than the stage's source.
const build = buildDirectory(stage, ".next-check");
const output = join(root, "tests/.tmp", `cancelled-image-delete-${expected}-${Date.now()}`);
const profile = join(output, "profile"), workspace = join(output, "workspace"), otherWorkspace = join(output, "other-workspace");
for (const path of [profile, workspace, otherWorkspace]) mkdirSync(path, { recursive: true });
const sentinel = join(workspace, "keep-original-file.txt");
writeFileSync(sentinel, "This existing workspace file must survive chat deletion.\n");
const fileHash = () => createHash("sha256").update(readFileSync(sentinel)).digest("hex"), initialHash = fileHash();
for (const key of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|LLAMA_|OLLAMA_|AGENT_|OBSIDIAN_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete process.env[key];
Object.assign(process.env, { NODE_ENV: "production", SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"),
  SPARK_AGENT_HOME: join(profile, "agent"), SPARK_LOG_DIR: join(profile, "logs"), AGENT_WORKSPACE: workspace,
  AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(output, "no-models"),
  LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });

const { addMessage, closeDb, createConversation, db, finishRun, saveReceipt } = await import("../lib/storage/db.ts");
const { beginRun } = await import("../lib/agent/runs.ts");
const { acquireWorkspaceWriter, operationsForRun } = await import("../lib/tools/toolOperations.ts");
const { ImageGenerationError } = await import("../lib/tools/imageGenerationError.ts");
const { buildReceipt } = await import("../lib/storage/receipts.ts");
const imageError = new ImageGenerationError("cancelled", "dispatch").message;
assert.equal(imageError, "Image generation was cancelled. The provider may still finish or charge for the request; it was not retried.");
const conversation = createConversation("Cancelled image request", "spark"), unrelated = createConversation("Keep unrelated uncertain history", "coder");
addMessage(unrelated.id, "user", "Unrelated history must stay.");
// Prepare the unrelated guard first. No later writer acquisition may normalize
// the cancellation replay before the baseline application sees it.
const generic = beginRun(unrelated.id, otherWorkspace, "unconfigured", "no-provider-request");
const genericScope = acquireWorkspaceWriter(generic.run.id, otherWorkspace), genericId = randomUUID();
db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,ended,detail) VALUES(?,?,?,'run_command','negative-fixture','outcome_unknown',?,?,?)")
  .run(genericId, generic.run.id, genericScope, Date.now(), Date.now(), "Command outcome is unknown; historical negative fixture.");
finishRun(generic.run.id, "stopped"); generic.dispose();
const run = beginRun(conversation.id, workspace, "unconfigured", "no-provider-request");
const scope = acquireWorkspaceWriter(run.run.id, workspace), operationId = randomUUID(), at = Date.now() - 60000;
const user = addMessage(conversation.id, "user", "Sanitized replay of a cancelled image request.", { runId: run.run.id });
const callId = randomUUID();
const call = addMessage(conversation.id, "assistant", "", { runId: run.run.id,
  toolCalls: JSON.stringify([{ id: callId, type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: "Sanitized replay; no new image requested." }) } }]) });
const tool = addMessage(conversation.id, "tool", JSON.stringify({ error: imageError, cancelled: true, class: "cancelled",
  recovery: "Inspect the last action before resuming; it may already have taken effect." }),
  { runId: run.run.id, name: "generate_image", state: "stopped", detail: imageError, toolCallId: callId });
// The relative times and canonical result are from the genuine stopped request.
// IDs, prompt, conversation and workspace are new; no personal DB is copied.
db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,ended,detail) VALUES(?,?,?,'generate_image',?,'outcome_unknown',?,?,?)")
  .run(operationId, run.run.id, scope, createHash("sha256").update("sanitized actual cancellation replay").digest("hex"), at + 29921, at + 48621,
    "Action interrupted or failed after intent was recorded. Its outcome needs review.");
finishRun(run.run.id, "stopped", "Stopped by the user."); run.dispose();
db().prepare("UPDATE runs SET started=?,ended=? WHERE id=?").run(at, at + 48626, run.run.id);
for (const [id, created] of [[user.id, at], [call.id, at + 29920], [tool.id, at + 48624]]) db().prepare("UPDATE messages SET created=? WHERE id=?").run(created, id);
const originalReceipt = buildReceipt(run.run.id);
saveReceipt(run.run.id, originalReceipt);
const originalSavedReceipt = db().prepare("SELECT receipt FROM runs WHERE id=?").get(run.run.id).receipt;

assert.equal(operationsForRun(run.run.id)[0].state, "outcome_unknown"); closeDb();
const snapshot = () => {
  const handle = new DatabaseSync(join(profile, "spark-chat.db"), { readOnly: true });
  try { return { chats: handle.prepare("SELECT id FROM conversations").all().map(row => row.id),
    operations: handle.prepare("SELECT id,run_id,tool,state FROM tool_operations ORDER BY rowid").all(),
    owners: handle.prepare("SELECT run_id FROM workspace_write_owners").all().map(row => row.run_id),
    savedReceipt: handle.prepare("SELECT receipt FROM runs WHERE id=?").get(run.run.id)?.receipt ?? null }; }
  finally { handle.close(); }
};
const proof = { stage, buildId: readFileSync(join(stage, build, "BUILD_ID"), "utf8").trim(), profile, workspace, expected,
  actualElectronMain: true, actualHttpRoutes: true, responseMocks: false, modelRequests: false, imageProviderRequests: false,
  personalChatCopied: false, fixture: "Sanitized persisted cancellation replay; deletion itself runs through actual UI and production APIs",
  originalIncident: { runId: "mvigygkfm7mso7", operationId: "fee6670b-8db9-4ea5-bd50-ee0321b6ae85", imageRequestDurationMs: 18700 },
  ownConversationId: conversation.id, ownRunId: run.run.id, ownOperationId: operationId, before: snapshot(), checks: {}, passed: false };
const { _electron } = playwright ? await import(pathToFileURL(playwright).href) : await import("playwright");
let app, appProcess;
try {
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"), args: [join(stage, "electron/main.js")],
    cwd: launchFolder(join(output, "launch")), env: { ...process.env }, timeout: 60000 });
  appProcess = app.process();
  const page = await appWindow(app); page.setDefaultTimeout(20000);
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.setBackgroundThrottling(false));
  const base = new URL(page.url()).origin, fetch = await desktopApiFetch(app, base), requests = [];
  page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push({ method: request.method(), path: new URL(request.url()).pathname }); });
  const endpoint = `/api/conversations/${conversation.id}`;
  if (expected === "deleted") {
    await page.locator(`[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
    const opened = await fetch(base + endpoint); assert.equal(opened.status, 200);
    const openedData = await opened.json(), openedRun = openedData.runs.find(item => item.id === run.run.id);
    const currentReceipt = JSON.parse(openedRun.receipt);
    assert.equal(currentReceipt.operations.find(item => item.id === operationId).state, "remote_outcome_unknown");
    const historical = receipt => Object.fromEntries(Object.entries(receipt).filter(([key]) => key !== "operations"));
    assert.deepEqual(historical(currentReceipt), historical(originalReceipt), "Read projection preserves historical acceptance and evidence");
    assert.equal(snapshot().savedReceipt, originalSavedReceipt, "Read projection does not rewrite the saved receipt");
    const download = await fetch(`${base}/api/runs/${run.run.id}/receipt`); assert.equal(download.status, 200);
    const downloaded = (await download.json()).receipt;
    assert.equal(downloaded.operations.find(item => item.id === operationId).state, "remote_outcome_unknown");
    for (const [key, value] of Object.entries(historical(originalReceipt))) assert.deepEqual(downloaded[key], value, `Downloaded historical ${key} remains unchanged`);
    assert.equal(snapshot().savedReceipt, originalSavedReceipt);
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "I have reviewed it · release", exact: true }).count(), 0);
    proof.checks.currentOperationsProjectedWithoutRewritingHistory = { conversationGet: true, receiptDownload: true, noReleaseButton: true };
  }
  const deletes = () => page.waitForResponse(response => new URL(response.url()).pathname === endpoint && response.request().method() === "DELETE");
  const beginDeletion = async () => {
    // 2026-11-13: the row is the one in the chat list. The header's activity button carried the open chat's id as well
    // (e95f575 of 2026-10-29; removed on 2026-12-11), and this chat was opened above, so the id alone named two
    // elements. As in ui-chat-search.mjs.
    const row = page.getByRole("navigation", { name: "Chats", exact: true }).locator(`[data-conversation-id="${conversation.id}"]`);
    await row.waitFor();
    const response = deletes();
    // 2026-12-19, the redesign (840a18e8): Rename and Delete of a chat are in its row's menu, which "Actions for <title>"
    // opens (app/ChatHistory.tsx:83-94); Delete stood in the row itself (0e29acb:app/page.tsx:1597-1604). Pressed first,
    // as scripts/ui-run-activity.mjs deletes a chat.
    await row.getByRole("button", { name: `Actions for ${conversation.title}`, exact: true }).click();
    await row.getByRole("button", { name: `Delete ${conversation.title}`, exact: true }).click();
    // The chat waits ten seconds for Undo (lib/storage/undoableDelete.ts); Delete now sends it at once. Since the redesign
    // Delete now is inside the toast's closed "Options" (app/page.tsx:1743-1747), where it stood in the toast itself
    // (0e29acb:app/page.tsx:1776). Opened first, as scripts/ui-run-activity.mjs does.
    await page.locator(".sp-undo-toast summary").click();
    await page.getByRole("button", { name: "Delete now", exact: true }).click();
    return response;
  };
  const response = await beginDeletion(), result = await response.json();
  proof.deleteStatus = response.status();
  if (expected === "blocked") {
    assert.equal(response.status(), 409); assert.equal(result.code, "unresolved_operations");
    assert.ok(result.operations.some(operation => operation.id === operationId));
    assert.equal(snapshot().operations.find(row => row.id === operationId).state, "outcome_unknown");
    await page.getByRole("dialog", { name: "Review before deleting chat", exact: true }).waitFor();
    assert.equal((await fetch(base + endpoint)).status, 200);
    proof.checks.baselineOrdinaryDeleteBlocked = true;
  } else {
    assert.equal(response.status(), 200); assert.ok(result.deletedConversationIds.includes(conversation.id));
    assert.equal(response.request().postData(), null, "Ordinary deletion needs no acknowledgement payload");
    assert.equal(await page.getByRole("dialog", { name: /Review before deleting chat|Delete chat after cancelled image generation/ }).count(), 0);
    assert.equal((await fetch(base + endpoint)).status, 404);
    await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    assert.equal(await page.locator(`[data-conversation-id="${conversation.id}"]`).count(), 0);
    assert.equal(snapshot().operations.some(row => row.id === operationId), false);
    assert.equal(snapshot().owners.includes(run.run.id), false);
    proof.checks.ordinaryDeleteWithoutAdditionalConfirmation = true;
    const negative = await fetch(`${base}/api/conversations/${unrelated.id}`, { method: "DELETE" });
    assert.equal(negative.status, 409); const negativeBody = await negative.json();
    assert.equal(negativeBody.code, "unresolved_operations"); assert.notEqual(negativeBody.canDeleteCancelledImages, true);
    assert.equal(snapshot().operations.find(row => row.id === genericId).state, "outcome_unknown");
    proof.checks.genericUnknownStillProtected = true;
    try { await page.screenshot({ path: join(output, "deleted.png"), timeout: 8000 }); proof.appScreenshotCaptured = true; }
    catch { proof.appScreenshotCaptured = false; }
  }
  const other = await fetch(`${base}/api/conversations/${unrelated.id}`); assert.equal(other.status, 200);
  assert.equal((await other.json()).messages[0].content, "Unrelated history must stay.");
  assert.equal(fileHash(), initialHash); assert.equal(requests.some(request => request.path.endsWith("/release")), false);
  assert.equal(requests.some(request => request.path === "/api/chat"), false);
  proof.checks.workspaceFileAndOtherHistoryUnchanged = true;
  proof.checks.noReleaseOrModelDispatch = true;
  proof.after = snapshot(); proof.passed = true;
  console.log(`PASS actual cancelled-image deletion ${expected}: ${output}`);
} catch (error) { proof.error = String(error); throw error; }
finally {
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  if (app) {
    let timer; await Promise.race([app.close().catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, 10000); })]); clearTimeout(timer);
    if (appProcess.exitCode === null) { proof.forcedOwnedAppExit = true; await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); }
  }
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
