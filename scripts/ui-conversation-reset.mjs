import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import sharp from "sharp";

// Exercise the real Home component in a hidden, isolated Electron window.
// Controlled responses deliberately complete after navigation; no live account,
// user workspace, model inference, or installed app participates in this test.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, log = "", holdList = false, holdDelete = null, holdDetail = null;
let pendingList, pendingDelete, pendingDetail;
const errors = [], stops = [], deleted = [], artifactReads = [];
const reviewedRuns = [], deleteAttempts = [];
const unknownReason = "This conversation contains an operation with an unknown outcome. Review and resolve that operation before deleting its evidence.";
const imagePath = "images\\generated-preview.png";
const imageBytes = await sharp({ create: { width: 160, height: 96, channels: 3, background: "#38bdf8" } }).png().toBuffer();
const bots = [
  { id: "spark", name: "Elon", avatar: "𝕏", color: "#38bdf8" },
  { id: "mia", name: "Mia", avatar: "M", color: "#a78bfa" },
].map(bot => ({ ...bot, description: `${bot.name} fixture`, instructions: "Fixture", endpoint: "test", model: "test-model", handoffs: false, teammates: [] }));
const plan = prefix => ["Read context", "Gather evidence", "Check result", "Report result"].map((step, index) => ({ step: `${prefix}: ${step}`, status: index === 0 ? "completed" : "pending" }));
const contract = id => ({ objective: `${id} objective`, scope: [], constraints: [], acceptance: [], checks: [], decisions: [], risks: [], proposedBy: "agent", runId: `${id}-run` });
const run = (id, status = "completed") => ({ id: `${id}-run`, conversation_id: id, workspace: temp.path, endpoint: "test", model: "test-model", status, started: Date.now(), ended: status === "running" ? null : Date.now(), error: "", stats: "", receipt: "" });
const snapshots = new Map(["partial", "other", "delete-race", "slow", "stream", "stopped-image", "forget-image", "delete-denied"].map(id => {
  const r = run(id), conversation = { id, bot_id: "spark", title: `${id} task`, model: "test-model", endpoint: "test", created: 1, updated: 2 };
  return [id, { conversation, runs: id === "stream" ? [] : [r], plan: id === "stream" ? [] : plan(id), contract: id === "stream" ? null : contract(id),
    messages: id === "stream" ? [] : [{ id: `${id}-user`, role: "user", content: `${id} question`, runId: r.id },
      { id: `${id}-assistant`, role: "assistant", content: `${id} reply`, state: "done", runId: r.id, bot: bots[0], toolCalls: [{ id: `${id}-tool`, name: "read_file", state: "done" }] }] }];
}));
const unresolved = id => [{ id: `${id}-operation`, runId: `${id}-run`, conversationId: id, tool: "generate_image", state: "outcome_unknown", started: 1, ended: 2 }];
for (const id of ["stopped-image", "forget-image"]) {
  const item = snapshots.get(id); item.runs[0].status = "stopped";
  item.runs[0].receipt = JSON.stringify({ changes: [], commands: [], sources: [], failures: [], operations: unresolved(id) });
  item.messages[1].toolCalls[0] = { id: `${id}-tool`, name: "generate_image", state: "error" };
}
const rows = () => [...snapshots.values()].map(item => ({ ...item.conversation, running: false }));
const provider = await fakeProvider((_body, response, _count, request) => {
  assert.equal(request.method, "GET", "The fixture must never run model inference");
  response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
}, { metadata: true });

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-handoff"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated UI server must start"); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
  // Keep delivering buffered events even after abort so the observer identity
  // guard, rather than the test transport, must protect the new view.
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    window.__resetStreams = [];
    window.fetch = async (input, init) => {
      if (typeof input === "string" && input === "/api/chat") {
        return new Response(new ReadableStream({ start(controller) {
          window.__resetStreams.push({ body: JSON.parse(init.body), controller });
        } }), { headers: { "content-type": "text/event-stream" } });
      }
      return fetchOriginal(input, init);
    };
  });
  await page.route("**/api/bots", route => route.fulfill({ json: { bots } }));
  await page.route("**/api/bots/suggest", route => route.fulfill({ json: { suggestion: null } }));
  await page.route("**/api/conversations", async route => {
    assert.equal(route.request().method(), "GET", "All test chats already exist");
    const body = { conversations: rows() };
    if (holdList) { holdList = false; pendingList = () => route.fulfill({ json: body }); return; }
    return route.fulfill({ json: body });
  });
  await page.route("**/api/conversations/*", route => {
    const url = new URL(route.request().url()), id = url.pathname.split("/").at(-1);
    if (url.searchParams.get("memories") === "1") return route.fulfill({ json: { memories: id === "forget-image" ? 1 : 0, keys: id === "forget-image" ? ["image preference"] : [] } });
    if (route.request().method() === "DELETE") {
      deleteAttempts.push({ id, forget: url.searchParams.get("forget") === "1" });
      if (["stopped-image", "forget-image"].includes(id) && !reviewedRuns.includes(`${id}-run`)) {
        return route.fulfill({ status: 409, json: { code: "unresolved_operations", error: unknownReason, operations: unresolved(id) } });
      }
      if (id === "delete-denied") return route.fulfill({ status: 409, json: { error: "Stop the running agent and its workers before deleting this conversation." } });
      const finish = () => { deleted.push(id); snapshots.delete(id); return route.fulfill({ json: { ok: true } }); };
      if (holdDelete === id) { holdDelete = null; pendingDelete = finish; return; }
      return finish();
    }
    const body = structuredClone(snapshots.get(id));
    if (holdDetail === id) { holdDetail = null; pendingDetail = () => route.fulfill({ json: body }); return; }
    return body ? route.fulfill({ json: body }) : route.fulfill({ status: 404, json: { error: "Deleted" } });
  });
  await page.route("**/api/runs/*/release", route => {
    assert.equal(route.request().method(), "POST");
    const runId = new URL(route.request().url()).pathname.split("/").at(-2);
    assert.ok(["stopped-image-run", "forget-image-run"].includes(runId), "Release must target only the explicitly reviewed run");
    reviewedRuns.push(runId);
    return route.fulfill({ json: { released: 1 } });
  });
  await page.route("**/api/runs/*/workers", route => route.fulfill({ json: { workers: [] } }));
  await page.route("**/api/runs/*/stop", route => { stops.push(route.request().url()); const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-2)); return route.fulfill({ json: { run: { id, status: "running", cancel_requested: Date.now() } } }); });
  await page.route("**/api/tool-approvals*", route => route.fulfill({ json: { approvals: [] } }));
  await page.route("**/api/artifacts?*", route => {
    const query = new URL(route.request().url()).searchParams;
    artifactReads.push(Object.fromEntries(query));
    return route.fulfill({ contentType: "image/png", headers: { "x-artifact-sha256": "fixture-sha" }, body: imageBytes });
  });
  await page.reload(); await page.emulateMedia({ reducedMotion: "reduce" });
  const output = join(root, "tests/.tmp/ui-conversation-reset"); mkdirSync(output, { recursive: true });
  const capture = async name => {
    // Capture only this isolated app window's webContents, never the desktop.
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(100);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(png, "base64"));
  };
  const rail = id => page.locator(`[data-conversation-id="${id}"] > button`);
  const bot = name => ({ click: async () => {
    await page.getByRole("button", { name: /^Choose bot:/ }).click();
    await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name, exact: true }).click();
  } });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const answer = text => page.locator(".sp-turn > .sp-bot-response").getByText(text, { exact: true });
  const open = async id => { await rail(id).click(); await answer(`${id} reply`).waitFor(); };
  const openDetails = async () => {
    const details = page.locator(".sp-receipt").last();
    await details.waitFor();
    if (!await details.evaluate(element => element.open)) await details.locator(":scope > summary").click();
    return details.getByRole("region", { name: "Detailed task activity", exact: true });
  };
  const openFiles = async () => {
    if (!await page.locator(".sp-task-panel").isVisible()) await page.getByRole("button", { name: "Team details", exact: true }).click();
    await page.getByRole("tab", { name: "Code & files", exact: true }).click();
  };
  const clean = async () => {
    await page.getByRole("heading", { name: "What shall we work on?", exact: true }).waitFor();
    assert.equal(await page.locator(".sp-agent-plan,.sp-detailed-activity,.sp-receipt,.sp-compact-activity,.sp-context-note,.sp-tool-activity,.sp-task-panel,.sp-code-review,.sp-turn").count(), 0, "Empty chat must not retain a plan, task, activity, review, or response");
    assert.equal(await page.getByRole("button", { name: "Stop agent", exact: true }).count(), 0);
    assert.equal(await page.getByRole("region", { name: "Approval required", exact: true }).count(), 0);
    assert.doesNotMatch(await page.locator(".sp-composer-meta").innerText(), /Context ≈/, "Context usage belongs only to the previous run");
    assert.equal(await input.isEnabled(), true);
  };
  const waitFor = async (condition, message) => {
    const end = Date.now() + 15000;
    while (!condition() && Date.now() < end) await page.waitForTimeout(50);
    assert.ok(condition(), message);
  };

  // The user's report: delete a finished chat with one of four plan steps done.
  await open("partial");
  assert.equal(await page.locator(".sp-detailed-activity").count(), 0, "A saved plan stays behind Details until requested.");
  const partialActivity = await openDetails();
  await partialActivity.getByRole("heading", { name: "Plan", exact: true }).waitFor();
  assert.equal(await partialActivity.locator("li[data-status]").count(), 4);
  assert.equal(await partialActivity.locator('li[data-status="completed"]').count(), 1);
  assert.equal(await partialActivity.locator('li[data-status="pending"]').count(), 3);
  await page.getByRole("button", { name: "Team details", exact: true }).waitFor();
  await capture("partial-plan-before-delete.png");
  await input.fill("Unsent draft belongs to partial");
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await clean();
  assert.equal(await input.inputValue(), "");
  await open("partial"); assert.equal(await input.inputValue(), "Unsent draft belongs to partial", "Navigating preserves that chat's draft");
  await bot("Mia").click(); await clean();
  await bot("Elon").click(); await answer("partial reply").waitFor();
  holdList = true;
  await waitFor(() => pendingList, "A pre-delete sidebar response must be held");
  // A deleted chat waits ten seconds for Undo (lib/undoableDelete.ts); Delete now in its toast sends it at once.
  const deleteNow = () => page.getByRole("button", { name: "Delete now", exact: true }).click();
  await page.getByRole("button", { name: "Delete partial task", exact: true }).click(); await deleteNow(); await clean();
  await waitFor(() => deleted.includes("partial"), "Delete now must send the DELETE"); assert.equal(await input.inputValue(), "");
  await capture("deleted-chat-clean.png");
  await pendingList(); pendingList = null;
  await page.waitForTimeout(150);
  assert.equal(await rail("partial").count(), 0, "A delayed sidebar response must not resurrect the deleted chat");
  // Clicking a bot is not "clear the view": selectBot opens that bot's last chat, or the first one it owns
  // (app/page.tsx). Mia owns none of this fixture's conversations, so she is genuinely empty; Elon owns them all,
  // so switching back to him lands on "other" now that "partial" is deleted. Asserting an empty chat there was
  // asserting against the app working - it passed only when the snapshot fetch happened to be slower than the
  // assertions, which measured 11 passes and 9 failures over twenty runs. The same two steps ten lines above
  // already do it correctly: clean() for Mia, wait for the content for Elon.
  await bot("Mia").click(); await clean();
  await bot("Elon").click(); await answer("other reply").waitFor();
  assert.equal(await rail("partial").count(), 0, "Switching bots must not bring the deleted chat back");

  // A stopped image action with an unknown outcome keeps its evidence until the user explicitly reviews it.
  await open("stopped-image");
  await page.getByRole("button", { name: "Delete stopped-image task", exact: true }).click(); await deleteNow();
  const recovery =page.getByRole("dialog", { name: "Review before deleting chat", exact: true });
  await recovery.waitFor(); assert.ok((await recovery.innerText()).includes(unknownReason));
  assert.ok((await recovery.innerText()).includes("generate_image"));
  assert.deepEqual(reviewedRuns, [], "Attempting deletion must not automatically release an unknown action");
  await recovery.getByRole("button", { name: "Cancel deletion", exact: true }).last().click();
  assert.ok(snapshots.has("stopped-image")); assert.deepEqual(reviewedRuns, []);
  await page.getByRole("button", { name: "Delete stopped-image task", exact: true }).click(); await deleteNow(); await recovery.waitFor();
  await recovery.getByRole("button", { name: "Open chat to inspect", exact: true }).click();
  await recovery.waitFor({ state: "hidden" }); await answer("stopped-image reply").waitFor();
  await page.getByRole("button", { name: "Review and finish deleting", exact: true }).click(); await recovery.waitFor();
  await recovery.getByRole("button", { name: "I have reviewed it · release", exact: true }).click();
  await recovery.getByText(/record as reviewed, not confirmed/).waitFor();
  assert.deepEqual(reviewedRuns, ["stopped-image-run"]); await capture("delete-unknown-action-reviewed.png");
  await recovery.getByRole("button", { name: "Retry delete", exact: true }).click();
  await recovery.waitFor({ state: "hidden" }); await clean();
  assert.equal(await rail("stopped-image").count(), 0); assert.ok(snapshots.has("other"));

  // The existing Run details release control works too, and Delete and forget survives the recovery round trip.
  await open("forget-image"); await page.getByRole("button", { name: "Delete forget-image task", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Delete chat", exact: true }); await confirmation.waitFor();
  await confirmation.getByRole("checkbox", { name: "Also forget what was learned here", exact: true }).check();
  await confirmation.getByRole("button", { name: "Delete and forget", exact: true }).click(); await deleteNow(); await recovery.waitFor();
  await recovery.getByRole("button", { name: "Open chat to inspect", exact: true }).click();
  await recovery.waitFor({ state: "hidden" }); await answer("forget-image reply").waitFor();
  await openDetails();
  await page.getByRole("button", { name: "I have reviewed it · release", exact: true }).click();
  await page.getByText(/record as reviewed, not confirmed/).waitFor();
  await page.getByRole("button", { name: "Review and finish deleting", exact: true }).click();
  await recovery.getByRole("button", { name: "Retry delete and forget", exact: true }).click();
  await recovery.waitFor({ state: "hidden" }); await clean();
  assert.deepEqual(reviewedRuns, ["stopped-image-run", "forget-image-run"]);
  assert.ok(deleteAttempts.filter(attempt => attempt.id === "forget-image").every(attempt => attempt.forget), "Recovery must preserve the selected memory deletion scope");

  // Other server conflicts retain their actionable reason instead of the old generic retry message.
  await open("delete-denied"); await page.getByRole("button", { name: "Delete delete-denied task", exact: true }).click(); await deleteNow();
  await page.getByText(/“delete-denied task” was not deleted\. Stop the running agent and its workers before deleting this conversation\./).waitFor();
  assert.ok(snapshots.has("delete-denied")); assert.equal(await recovery.count(), 0);

  // DELETE can finish after the user has already selected a different chat.
  await open("delete-race"); holdDelete = "delete-race";
  await page.getByRole("button", { name: "Delete delete-race task", exact: true }).click(); await deleteNow();
  await waitFor(() => pendingDelete, "DELETE must be waiting");
  await open("other"); await pendingDelete(); pendingDelete = null;
  await rail("delete-race").waitFor({ state: "hidden" });
  const otherActivity = await openDetails();
  assert.match(await otherActivity.textContent(), /other: Read context/);
  assert.equal(await answer("other reply").count(), 1, "A late delete must preserve the newly selected conversation");

  // Opening a conversation also races with New chat and bot navigation.
  holdDetail = "slow"; await rail("slow").click();
  await waitFor(() => pendingDetail, "Conversation snapshot must be waiting");
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await clean();
  await pendingDetail(); pendingDetail = null; await page.waitForTimeout(150); await clean();

  const emit = async (index, events, close = false) => page.evaluate(({ index, events, close }) => {
    const stream = window.__resetStreams[index], encoder = new TextEncoder();
    for (const event of events) stream.controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    if (close) stream.controller.close();
  }, { index, events, close });
  const events = [
    { type: "run", run: run("stream", "running") },
    { type: "plan", steps: plan("Live task") },
    { type: "contract", contract: contract("Live task") },
    { type: "context", estimatedTokens: 400, limit: 32000, omittedMessages: 2 },
    { type: "stage", id: "late-stage", label: "Reading old task", state: "active" },
    { type: "code_preview", preview: { id: "draft", runId: "stream-run", root: temp.path, path: "draft.ts", content: "const oldTask = true;", phase: "generating", operation: "write" } },
    { type: "delta", text: "Response from previous conversation" },
  ];
  const imageEvent = { type: "code_preview", preview: { id: "stream-run:image", runId: "stream-run", root: temp.path, path: imagePath, content: "", phase: "saved", operation: "write", sha256: "fixture-sha" } };
  for (let index = 0; index < 2; index++) {
    await rail("stream").click(); await input.fill(`Start stream ${index}`);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await page.waitForFunction(count => window.__resetStreams.length === count, index + 1);
    await emit(index, events);
    assert.equal(await page.locator(".sp-task-panel").count(), 0, "Streamed progress caches previews without opening the panel.");
    await openFiles();
    await page.getByRole("complementary", { name: "Code review", exact: true }).waitFor();
    const liveActivity = await openDetails();
    await liveActivity.getByText("Live task objective", { exact: true }).waitFor();
    assert.match(await page.locator(".sp-stream").innerText(), /Reading old task/);
    await emit(index, [imageEvent]);
    await page.waitForFunction(path => document.querySelector(".sp-image-preview img")?.getAttribute("alt") === path && document.querySelector(".sp-image-preview img").naturalWidth === 160, imagePath);
    assert.deepEqual(artifactReads.at(-1), { file: imagePath, root: temp.path, runId: "stream-run" }, "Saved Windows image paths must reach the existing artifact API intact");
    if (index === 0) await capture("generated-image-preview.png");
    const reads = artifactReads.length;
    await emit(index, [imageEvent]); await page.waitForTimeout(150);
    assert.equal(artifactReads.length, reads, "Repeated progress snapshots must not reload the same image");
    if (index === 0) await page.getByRole("button", { name: "New chat", exact: true }).click();
    else await bot("Mia").click();
    await clean();
    await emit(index, events.concat(imageEvent, { type: "done" }), true);
    await page.waitForTimeout(150); await clean();
    assert.equal(artifactReads.length, reads, "A late image from the previous chat must not open or fetch a preview");
  }

  // A generated image remains discoverable when reopening its finished chat.
  const finished = snapshots.get("other");
  finished.runs[0].receipt = JSON.stringify({ changes: [{ path: imagePath, operation: "generate_image", sha256: "fixture-sha" }], commands: [], sources: [], failures: [] });
  await bot("Elon").click(); await open("other");
  assert.equal(await page.locator(".sp-task-panel").count(), 0, "Reopening a chat preserves the quiet view until files are requested.");
  await openFiles();
  await page.waitForFunction(() => document.querySelector(".sp-image-preview img")?.naturalWidth === 160);
  assert.equal(artifactReads.at(-1).runId, "other-run");
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();
  assert.equal(await page.locator(".sp-code-review").count(), 0, "User can dismiss the requested preview");
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await clean();

  // Defensive client check for an older server snapshot: the first run's
  // retained preview must never open over a later active or completed task.
  const later = { ...run("other", "running"), id: "other-later-run" };
  finished.runs.push(later); finished.codePreview = { ...imageEvent.preview, runId: "other-run" };
  await open("other"); await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor();
  await openFiles();
  assert.equal(await page.locator(".sp-code-review").count(), 0, "Stale preview run IDs must be ignored");
  const beforeLatest = artifactReads.length;
  finished.codePreview = { ...imageEvent.preview, runId: later.id };
  await open("other");
  await openFiles();
  await page.waitForFunction(() => document.querySelector(".sp-image-preview img")?.naturalWidth === 160);
  assert.equal(artifactReads.at(-1).runId, later.id);
  assert.ok(artifactReads.slice(beforeLatest).every(read => read.runId === later.id), "Reopening a newer run must fetch only that run's artifact");
  later.status = "completed"; later.ended = Date.now();
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await clean();
  await open("other");
  await openFiles();
  assert.equal(await page.locator(".sp-code-review").count(), 0, "A newer completed run without artifacts must not reopen the first run's image");
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await clean();
  assert.deepEqual(stops, [], "Leaving a chat only detaches its observer; background work continues");
  assert.deepEqual(errors, []);
  console.log("PASS: stopped-image deletion recovery, explicit review with both controls, retained Delete and forget, precise server errors, partial-plan delete, activity/reset, New chat, bot switch, per-chat drafts, stale sidebar/snapshot/stream guards, delayed DELETE, requested generated-image preview/reopen, Windows paths, and late image protection. Hidden Electron, mocked UI, no inference.");
} catch (error) {
  console.error(log.slice(-3000));
  if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-6000)); console.error(errors); }
  throw error;
} finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
