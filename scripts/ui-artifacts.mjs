import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import sharp from "sharp";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], usedPorts = new Set();
let app, server, page, url;

let releaseImage; const imageGate = new Promise(resolve => { releaseImage = resolve; });
let releaseCode; const codeGate = new Promise(resolve => { releaseCode = resolve; });
// 2026-11-12: holds the run's last answer back, so the generated image can be read in the panel while the run still
// works; at the run's end the panel shows something else (see where releaseAnswer is called).
let releaseAnswer; const answerGate = new Promise(resolve => { releaseAnswer = resolve; });
const markdown = "# Project notes\n\nA **rendered** Markdown artifact.\n\n| Item | Status |\n| --- | --- |\n| Preview | Ready |\n\n<img src=x onerror=\"window.previewExecuted=true\">\n\n```js\nconst n = 42;\n```\n";
const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#e2a75c" } }).png().toBuffer();
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (request.url.endsWith("/images/generations")) { await imageGate; return response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })); }
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Artifacts" }, finish_reason: "stop" }] }));
  const result = body.messages.filter(message => message.role === "tool").map(message => ({ name: message.name, data: JSON.parse(message.content) }));
  if (!result.some(item => item.data.path === "notes.md")) {
    const args = JSON.stringify({ path: "notes.md", content: markdown }), cut = args.indexOf("\\n");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Creating notes.md.", tool_calls: [{ index: 0, id: "write_notes", type: "function", function: { name: "write_file", arguments: args.slice(0, cut) } }] } }] })}\n\n`);
    await codeGate;
    response.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(cut) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`); return;
  }
  if (!result.some(item => item.data.path === "index.html")) return reply(response, { calls: [{ name: "write_file", args: { path: "index.html", content: "<!doctype html><h1>Preview test</h1>" } }] });
  if (!result.some(item => item.name === "generate_image")) return reply(response, { calls: [{ name: "generate_image", args: { prompt: "A sunset" } }] });
  await answerGate;
  return reply(response, { content: "Created **notes.md**, **index.html** and a generated image in your workspace." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1",
  SPARK_MCP_HIDDEN: "*", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "external"),
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "NVIDIA test",
  LLM_TEST_MODEL: "", LLM_MODEL: "test-model", OLLAMA_LAN_DISCOVERY: "false", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "false",
  REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];

async function start() {
  let port;
  do {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
    port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  } while (usedPorts.has(port));
  usedPorts.add(port); url = `http://127.0.0.1:${port}`;
  let log = "", ready = false;
  Object.assign(env, standaloneSession(url).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
  });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "The isolated server must start.");
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
}
async function stop() {
  if (app) { await app.close(); app = null; }
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  server = null;
}

const output = join(root, "tests/.tmp/ui-artifacts");
const snapshotFolder=join(temp.path,"agent/models/nvidia/example-NVFP4/fixture/safetensors");
mkdirSync(snapshotFolder,{recursive:true});
writeFileSync(join(snapshotFolder,"model.safetensors"),"test model weights");
writeFileSync(join(snapshotFolder,"config.json"),JSON.stringify({model_type:"fixture",quantization_config:{quant_method:"modelopt",quant_algo:"NVFP4"}}));
writeFileSync(join(snapshotFolder,"spark-model.json"),JSON.stringify({repo:"nvidia/example-NVFP4",revision:"a".repeat(40),format:"safetensors",runtime:"vllm",files:["model.safetensors","config.json"]}));
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}

try {
  await start();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  // MCP now has its own section. Scope every operation to the isolated fixture server.
  await settings.getByRole("button", { name: "MCP servers", exact: true }).click();
  await settings.getByRole("button", { name: "Add MCP server", exact: true }).click();
  await settings.getByLabel("Server name", { exact: true }).fill("Local test tools");
  await settings.getByLabel("Transport", { exact: true }).selectOption("stdio");
  await settings.getByLabel("Executable", { exact: true }).fill("node");
  await settings.getByLabel("Arguments (JSON array)", { exact: true }).fill(JSON.stringify([join(root, "tests/fixtures/mcp-server.mjs")]));
  await settings.getByRole("button", { name: "Save server", exact: true }).click();
  const mcp = settings.getByRole("article").filter({ has: page.getByText("Local test tools", { exact: true }) });
  await mcp.getByRole("button", { name: "Connect / refresh tools", exact: true }).click();
  await settings.getByText("Connected: echo", { exact: true }).waitFor();
  await shot("mcp-settings.png");
  console.log("MCP settings and actual stdio connection passed.");
  await mcp.getByRole("button", { name: "Remove", exact: true }).click();
  await mcp.getByRole("button", { name: "Remove server", exact: true }).click();
  await mcp.waitFor({ state: "detached" });
  await settings.getByRole("button", { name: "Skills", exact: true }).click();
  await settings.getByRole("button", { name: "Add a skill", exact: true }).click();
  await settings.getByRole("button", { name: "Paste SKILL.md", exact: true }).click();
  await settings.getByLabel("SKILL.md content", { exact: true }).fill("---\nname: project-notes\ndescription: Write clear project notes and reports.\n---\n\nUse concise Markdown and cite the source conversation.");
  await settings.getByRole("button", { name: "Add skill", exact: true }).click();
  await settings.getByRole("button", { name: "Details for project-notes", exact: true }).click();
  await settings.getByRole("button", { name: "Read skill", exact: true }).click();
  await settings.locator(".sp-skill-preview").filter({ hasText: "Use concise Markdown" }).waitFor();
  await shot("skills-settings.png");
  console.log("Skill import and progressive loading preview passed.");
  await settings.getByLabel("Enable project-notes", { exact: true }).uncheck();
  const scriptedSkill = join(temp.path, "scripted-skill"); mkdirSync(join(scriptedSkill, "scripts"), { recursive: true });
  writeFileSync(join(scriptedSkill, "SKILL.md"), "---\nname: scripted-report\ndescription: Build a report with a helper script.\nallowed-tools: Read Write\n---\nRead scripts/report.mjs before use.");
  writeFileSync(join(scriptedSkill, "scripts/report.mjs"), "// Test script: inspect only; never run on import.\nconsole.log('report');\n");
  writeFileSync(join(scriptedSkill, "package.json"), JSON.stringify({ dependencies: { "example-package": "^1" } }));
  await settings.getByRole("button", { name: "Add a skill", exact: true }).click();
  await settings.getByRole("button", { name: "Local skill folder", exact: true }).click();
  await settings.getByLabel("Skill folder", { exact: true }).fill(scriptedSkill);
  await settings.getByRole("button", { name: "Add skill", exact: true }).click();
  const scriptedCard = settings.locator(".sp-integration-card").filter({ hasText: "scripted-report" });
  await scriptedCard.getByRole("button", { name: "Details for scripted-report", exact: true }).click();
  await scriptedCard.getByText("Review requirements before use", { exact: true }).waitFor();
  assert.equal(await scriptedCard.getByLabel("Enable scripted-report", { exact: true }).isChecked(), false);
  await scriptedCard.getByText("Scripts (1)", { exact: true }).click();
  await scriptedCard.getByRole("button", { name: "Read scripts/report.mjs", exact: true }).click();
  await settings.locator(".sp-skill-preview").filter({ hasText: "never run on import" }).waitFor();
  await shot("skill-compatibility.png"); console.log("Scripted skill compatibility report and disabled-by-default import passed.");
  await settings.getByRole("button", { name: "Obsidian", exact: true }).click();
  const vault = join(temp.path, "obsidian-vault"); mkdirSync(vault);
  await settings.getByLabel("Obsidian vault folder", { exact: true }).fill(vault);
  await settings.getByRole("button", { name: "Save vault", exact: true }).click();
  await settings.getByText(/Vault saved/).waitFor(); await shot("obsidian-settings.png");
  // The redesign keeps this section mounted behind the others while Settings is open, where main mounted it anew on
  // every return, and it read what is saved once for the whole time. It reads again each time it is shown
  // (app/useReadWhenShown.ts). The switch saved from outside the page is on after the next return; a folder typed and
  // not saved is still in its field after the read of another return, with the switch as it stood, still unsaved.
  const folderField = settings.getByLabel("Obsidian vault folder", { exact: true });
  const backupSwitch = settings.getByLabel("Automatically back up bot history and memory after each task", { exact: true });
  const savedFolder = await folderField.inputValue();
  const saveOutside = async automaticBackup => {
    const response = await sessionFetch(env, `${url}/api/obsidian`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "save", vault: savedFolder, automaticBackup }) });
    assert.ok(response.ok, `The vault must be saved from outside the page: ${response.status}`);
  };
  // Leaves for Skills, comes back and waits for the read the return makes. With an unsaved folder the section's name
  // carries its mark, so its button is found by the start of its name.
  const returnToObsidian = async () => {
    await settings.getByRole("button", { name: "Skills", exact: true }).click();
    await settings.getByRole("button", { name: "Add a skill", exact: true }).waitFor();
    const read = page.waitForResponse(response => new URL(response.url()).pathname === "/api/obsidian" && response.request().method() === "GET");
    await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: /^Obsidian/ }).click();
    await read;
  };
  assert.equal(await backupSwitch.isChecked(), false);
  await saveOutside(true); await returnToObsidian();
  for (let attempt = 0; attempt < 50 && !await backupSwitch.isChecked(); attempt++) await page.waitForTimeout(100);
  assert.equal(await backupSwitch.isChecked(), true, "The read on return shows what is saved now");
  assert.equal(await folderField.inputValue(), savedFolder);
  await folderField.fill(`${savedFolder}-typed`);
  await saveOutside(false); await returnToObsidian();
  await page.waitForTimeout(300);
  assert.equal(await folderField.inputValue(), `${savedFolder}-typed`, "The read on return keeps a folder that was typed and not saved");
  assert.equal(await backupSwitch.isChecked(), true, "A form with an unsaved change stays whole");
  await shot("obsidian-read-on-return.png");
  // Back to what is saved, the folder as it was and the switch off, so that nothing is left unsaved for what follows.
  await folderField.fill(savedFolder); await backupSwitch.uncheck();
  await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Obsidian", exact: true }).waitFor();
  console.log("Obsidian vault configuration and its read on return passed.");
  await settings.getByRole("button", { name: "Identity & memory", exact: true }).click();
  await settings.getByRole("button", { name: "Memory", exact: true }).click();
  await settings.getByLabel("Automatically learn from completed tasks", { exact: true }).uncheck();
  await settings.getByText("Saved. New runs will use the updated profile and memory.", { exact: true }).waitFor();
  await shot("automatic-learning.png");
  console.log("Automatic learning preference passed.");
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  for (const [id, label, address, protocol] of [
    ["openai", "OpenAI API", "https://api.openai.com/v1", "openai"],
    ["anthropic", "Anthropic Claude API", "https://api.anthropic.com/v1", "anthropic"],
    ["xai", "xAI / Grok API", "https://api.x.ai/v1", "openai"],
    ["openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "openai"],
  ]) {
    await settings.getByLabel("Add connection").selectOption(id);
    const card = settings.getByRole("region", { name: label, exact: true });
    assert.equal(await card.getByLabel("Server type").inputValue(), protocol);
    await card.locator(".sp-advanced summary").click();
    assert.equal(await card.getByLabel("Base URL", { exact: true }).inputValue(), address);
    await card.getByLabel("Base URL", { exact: true }).fill(provider.url); // isolated test service, no real provider traffic
    await card.getByLabel("API key", { exact: true }).fill("test-only-" + id);
    await card.getByRole("button", { name: "Test connection", exact: true }).click();
    await card.getByText(/Connected.*models available/).waitFor();
  }
  await shot("cloud-provider-settings.png");
  await settings.getByRole("button", { name: "Image generator", exact: true }).click();
  assert.equal(await settings.getByLabel("Image generator connection").locator('option[value="anthropic"]').count(), 0);
  await settings.getByLabel("Image generator connection").selectOption("test");
  assert.equal(await settings.getByLabel("Image model", { exact: true }).inputValue(), "openai/openai/gpt-image-2");
  await settings.getByLabel("Always use this model for image generation").check();
  await shot("image-generator-settings.png");
  await settings.getByRole("button", { name: "Agent", exact: true }).click();
  await settings.getByText("Development environment", { exact: true }).click();
  await settings.getByText("Node.js", { exact: true }).waitFor();
  await settings.getByText("Python", { exact: true }).waitFor();
  assert.equal(await settings.getByLabel("Coding approvals").count(), 0);
  await shot("agent-settings.png");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  await settings.getByText("Settings saved.", { exact: true }).waitFor();
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Approvals: auto", exact: true }).click();
  await page.getByRole("button", { name: "Approvals: ask", exact: true }).waitFor();
  const saved = await (await sessionFetch(env, url + "/api/agent-settings")).json();
  assert.equal(saved.connections.imageAlwaysUse, true); assert.equal(saved.settings.approvalMode, "ask");
  assert.equal(saved.connections.endpoints.length, 5); assert.ok(!JSON.stringify(saved).includes("test-only-"));
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await settings.getByRole("button", { name: "Image generator", exact: true }).click();
  assert.equal(await settings.getByLabel("Always use this model for image generation").isChecked(), true);
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Create notes.md, index.html and an image.");
  await page.getByRole("button", { name: "Send message" }).click();
  const panel = page.getByRole("complementary", { name: "Code review", exact: true });
  // The Files tab marks the cached preview without interrupting the owner's default Team map.
  const filesTab = page.getByRole("tab", { name: /^Files\b/ });
  const fileMenu = panel.locator("details.sp-reader-actions");
  const openUtilities = async () => {
    if (!await fileMenu.evaluate(node => node.open)) await fileMenu.getByLabel("More file actions", { exact: true }).click();
  };
  await filesTab.locator('[aria-label="Content available"]').waitFor();
  assert.equal(await page.getByRole("tab", { name: "Team", exact: true }).getAttribute("aria-selected"), "true", "a task opens its panel on Team");
  await filesTab.click();
  await panel.getByText("Generating code · Not saved yet", { exact: true }).waitFor();
  assert.match(await panel.locator(".sp-review-source").textContent(), /# Project notes/);
  assert.equal(existsSync(join(temp.path, "notes.md")), false);
  await shot("live-code-generation.png"); releaseCode();
  const approval = page.getByRole("region", { name: "Approval required" });
  await approval.locator("header").getByText("notes.md", { exact: true }).waitFor();
  const activeChat = (await (await sessionFetch(env, url + "/api/conversations")).json()).conversations.find(chat => chat.running);
  assert.ok(activeChat);
  await shot("coding-approval-action.png");
  // Review survives switching chats; detaching the UI does not approve the action.
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.locator(`[data-conversation-id="${activeChat.id}"] .sp-rail-item`).click();
  await approval.locator("header").getByText("notes.md", { exact: true }).waitFor();
  await approval.getByRole("button", { name: "Approve once" }).click();
  await approval.locator("header").getByText("index.html", { exact: true }).waitFor();
  await approval.getByRole("button", { name: "Approve once" }).click();
  await page.locator(".sp-team-node .sp-team-status").filter({ hasText: "Generating an image" }).waitFor();
  await page.locator(".sp-receipt > summary").click();
  const toolHistory = page.getByRole("list", { name: "Tool history", exact: true });
  await toolHistory.getByText("Generating an image", { exact: true }).waitFor();
  assert.ok(await toolHistory.locator("li").count() >= 3);
  await shot("run-details-live.png");
  releaseImage();
  // The generated image appears first in Files. A verified HTML deliverable takes its place at completion.
  // The answer now leads with the website and keeps the supporting notes under the remaining files.
  await filesTab.click();
  await panel.locator(".sp-image-preview img").waitFor();
  assert.equal(await panel.locator(".sp-image-preview img").evaluate(img => img.complete && img.naturalWidth > 0), true);
  releaseAnswer();
  const outputs = page.locator(".sp-result-files").last();
  await outputs.getByRole("button", { name: "Review index.html", exact: true }).waitFor();
  await outputs.locator("summary").filter({ hasText: /^\d+ more files?$/ }).click();
  const notesButton = outputs.getByRole("button", { name: "Review notes.md", exact: true });
  await notesButton.waitFor();
  await panel.locator("h2", { hasText: "index.html" }).waitFor();
  await input.fill("Unsent artifact draft");
  await notesButton.click();
  await panel.getByRole("button", { name: "Current file", exact: true }).click();
  await panel.getByRole("heading", { name: "Project notes" }).waitFor();
  await panel.getByRole("button", { name: "Edit file", exact: true }).click();
  const editor = panel.getByRole("textbox", { name: "Edit notes.md", exact: true });
  await editor.fill(markdown + "\nEdited in the side panel.\n");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await panel.getByText(/Save or cancel editing before/).waitFor();
  assert.equal(await editor.inputValue(), markdown + "\nEdited in the side panel.\n");
  await shot("code-editor.png");
  await panel.getByRole("button", { name: "Save file", exact: true }).click();
  await panel.getByText("Edited in the side panel.", { exact: true }).waitFor();
  assert.equal(readFileSync(join(temp.path, "notes.md"), "utf8"), markdown + "\nEdited in the side panel.\n");
  await panel.getByRole("button", { name: "Edit file", exact: true }).click();
  await editor.fill("My unsaved edit");
  writeFileSync(join(temp.path, "notes.md"), markdown + "\nChanged on disk.\n");
  await panel.getByRole("button", { name: "Save file", exact: true }).click();
  await panel.getByRole("alert").filter({ hasText: "file changed on disk" }).waitFor();
  assert.equal(await editor.inputValue(), "My unsaved edit"); assert.match(readFileSync(join(temp.path, "notes.md"), "utf8"), /Changed on disk/);
  await panel.getByRole("button", { name: "Cancel edit", exact: true }).click();
  await panel.getByRole("button", { name: "Discard edits", exact: true }).click();
  writeFileSync(join(temp.path, "notes.md"), markdown);
  await openUtilities();
  await panel.getByRole("button", { name: "Refresh code file", exact: true }).click();
  await panel.getByRole("heading", { name: "Project notes" }).waitFor();
  assert.equal(await panel.locator("table").count(), 1);
  // Every note lives under its bot: Agents/<bot>/<folder>/<day> <name>.md (lib/integrations/obsidian.ts). Rather than pin that
  // shape again, this reads the path the app reports and checks that the file is really there - which is the promise
  // the status makes, and the only one that survives the layout changing.
  const savedNote = async (where, folder) => {
    const status = where.getByText(new RegExp(`^Saved: .*\/${folder}\/`));
    await status.waitFor();
    const path = (await status.innerText()).replace(/^.*?Saved:\s*/s, "").trim();
    assert.match(path, new RegExp(`^Agents/[^/]+/${folder}/`), path);
    assert.ok(existsSync(join(vault, ...path.split("/"))), `${path} is in the vault`);
    return path;
  };
  await openUtilities();
  await panel.getByRole("button", { name: "Export to Obsidian", exact: true }).click();
  await savedNote(panel, "Markdowns");
  // Export moved to Chat options alongside the session controls. The saved path appears directly in that menu.
  const options = page.locator(".sp-topbar .rs-options");
  await options.getByLabel("Chat options", { exact: true }).click();
  await options.getByRole("button", { name: "Export chat to Obsidian", exact: true }).click();
  await savedNote(options, "Chats");
  await options.locator("summary").press("Escape");
  const reportButton = page.getByRole("button", { name: "Export report to Obsidian", exact: true });
  if (!await reportButton.isVisible()) await page.locator(".sp-receipt > summary").click();
  await reportButton.click(); await savedNote(page.locator(".sp-receipt"), "Reports");
  console.log("Obsidian Markdown, chat and report exports passed.");
  assert.equal(await page.evaluate(() => window.previewExecuted), undefined);
  await shot("markdown-preview-light.png");
  await panel.getByRole("button", { name: "Source", exact: true }).click();
  assert.equal(await panel.locator(".sp-review-source").textContent(), markdown);
  await panel.getByRole("button", { name: "Preview", exact: true }).click();
  await panel.getByRole("heading", { name: "Project notes" }).waitFor();
  let opened = null;
  await page.route("**/api/artifacts", async route => { opened = route.request().postDataJSON(); await route.fulfill({ json: { opened: true } }); });
  await outputs.getByRole("button", { name: "Open index.html in default app", exact: true }).click();
  assert.equal(opened.file, "index.html"); assert.ok(opened.runId); assert.equal(opened.root, temp.path);
  assert.equal(await input.inputValue(), "Unsent artifact draft");
  await outputs.getByRole("button", { name: "Review index.html", exact: true }).click();
  await panel.getByRole("button", { name: "Current file", exact: true }).click();
  await openUtilities();
  await panel.getByRole("button", { name: "Open index.html in default app" }).waitFor();
  await page.getByRole("button", { name: "Close task panel" }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const library = { settings: { directory: join(temp.path,"agent/models"), llamaExecutable: join(temp.path,"missing-server.exe"), runtimeInstalled: false, tokenConfigured: false, native: { platform:"win32", arch:"arm64", automatic:true, install:{phase:"idle",message:"",downloaded:0,total:0} } }, externalModels: [], downloads: [{id:"old-transfer",repo:"Earlier GGUF model",status:"completed",downloaded:2048,total:2048,file:"old.gguf",destination:join(temp.path,"agent/models/old"),error:"",created:Date.now()}] };
  let downloadRequest;
  await page.route("**/api/model-recommendations*", route => route.fulfill({ status: 503, json: { error: "Catalog disabled in this isolated artifact test." } }));
  await page.route("**/api/model-library", async route => {
    if(route.request().method()==="GET") return route.fulfill({json:library});
    const body=route.request().postDataJSON();
    if(body.action==="delete-model") return route.continue();
    if(body.action==="check-fit") return route.fulfill({json:{assessment:{status:"caution",title:"May fit, with limitations",reasons:["Fixture memory estimate"],suggestions:[],hardware:{cpu:"Fixture CPU",ramTotal:32*1024**3,ramAvailable:24*1024**3,diskFree:100*1024**3,gpus:[],notes:[]},downloadBytes:8388608,weightBytes:8388608,contextTokens:32768,kvBytes:null,estimatedBytes:null,overheadBytes:1024**3,memoryBudget:null,memoryLabel:"Unknown GPU",diskEnough:true,alternatives:[]}}});
    if(body.action==="download") { downloadRequest=body; library.settings.native.install={phase:"downloading",message:"Downloading native Windows ARM64 CUDA server",downloaded:1024,total:2048}; const job={id:"new-transfer",repo:body.repo,status:"downloading",phase:"runtime",downloaded:0,total:8388608,file:"",destination:"",error:"",created:Date.now()};library.downloads.unshift(job);return route.fulfill({json:{job}}); }
    if(body.action==="cancel") { library.downloads[0].status="cancelled"; library.downloads[0].error="Download cancelled."; library.settings.native.install.phase="cancelled";library.settings.native.install.message="Runtime setup cancelled.";return route.fulfill({json:{cancelled:true}}); }
    throw new Error(`Unexpected library action ${body.action}`);
  });
  await settings.getByRole("button", { name: "Local models", exact: true }).click();
  const offlineRow=settings.getByRole("list",{name:"Downloaded models"}).locator("li").filter({hasText:"nvidia/example-NVFP4"});
  assert.equal(await offlineRow.getByRole("button",{name:"Load",exact:true}).count(),0);
  await offlineRow.getByText("Needs a separate server",{exact:true}).waitFor();
  // Hardware and format metadata moved into the installed model's Details panel.
  await offlineRow.getByRole("button",{name:/^Details for/}).click();
  await offlineRow.locator(".sp-lm-row-details p").filter({hasText:/Safetensors.*NVFP4/}).waitFor();
  await offlineRow.getByText(/managed llama.cpp server loads GGUF only/).waitFor();
  await offlineRow.scrollIntoViewIfNeeded();await shot("offline-safetensors-visible.png");
  await settings.getByRole("button",{name:"Delete nvidia/example-NVFP4 from library",exact:true}).click();
  const deletion=page.getByRole("dialog",{name:"Delete downloaded model",exact:true});
  await deletion.getByRole("button",{name:"Cancel",exact:true}).click();assert.equal(await offlineRow.count(),1);
  await settings.getByRole("button",{name:"Delete nvidia/example-NVFP4 from library",exact:true}).click();
  await shot("offline-model-delete-confirmation.png");
  await deletion.getByRole("button",{name:"Delete model files",exact:true}).click();await deletion.waitFor({state:"hidden"});await offlineRow.waitFor({state:"detached"});
  // Transfer history is a flat table under Advanced, not a disclosure in the way of the installed list.
  assert.equal(await settings.getByText("Earlier GGUF model",{exact:true}).isVisible(),false);
  await settings.getByRole("tab",{name:"Advanced"}).click();
  await settings.locator(".sp-transfer-history").getByText("Earlier GGUF model",{exact:true}).waitFor();
  await new Promise(resolve=>setTimeout(resolve,1700));
  assert.equal(await settings.locator(".sp-transfer-history tbody tr").count(),1,"the history stays through library polling");
  await settings.getByRole("tab",{name:/^Get models/}).click();
  const formatFilter=settings.getByRole("group",{name:"Hugging Face format filter"});
  assert.equal(await formatFilter.getByRole("button",{name:"For llama.cpp · GGUF",exact:true}).getAttribute("aria-pressed"),"true");
  await formatFilter.getByRole("button",{name:"Other servers · Safetensors",exact:true}).click();
  assert.equal(await settings.getByLabel("Model runtime").inputValue(),"vllm");
  await formatFilter.getByRole("button",{name:"For llama.cpp · GGUF",exact:true}).click();
  assert.equal(await settings.getByLabel("Model runtime").inputValue(),"llama");
  await page.route("**/api/model-library?*", async route => {
    const q = new URL(route.request().url()).searchParams;
    if (q.has("repo")) return route.fulfill({ json: { repo: "unsloth/example", revision: "a".repeat(40), files: [{path: "example-Q4.gguf",bytes:1024*1024*8},{path:"model.safetensors",bytes:1024*1024*16}] } });
    // The page also asks this route which runtimes exist (app/ModelLibrary.tsx); that is real local data, not a search,
    // and answering it with a search result made the format assertion below read a request that never carried one.
    if (q.has("runtime")) return route.fallback();
    assert.equal(q.get("format"), "gguf"); return route.fulfill({ json: { models: [{id:"unsloth/example",downloads:1000,gated:false}] } });
  });
  await settings.getByRole("textbox", { name: "Search Hugging Face" }).fill("example");
  await settings.locator(".sp-library-search").getByRole("button", { name: "Search", exact: true }).click();
  await settings.getByRole("button", { name: /unsloth\/example/ }).click();
  await settings.getByLabel("GGUF file").selectOption("example-Q4.gguf");
  await settings.getByText("May fit, with limitations", {exact:true}).waitFor();
  assert.equal(await settings.getByRole("button", { name: "Download & prepare", exact: true }).isEnabled(), true);
  await shot("model-library.png");
  await settings.getByRole("button",{name:"Download & prepare",exact:true}).click();
  await settings.getByRole("status",{name:"Runtime installation"}).getByText(/Downloading native Windows ARM64/).waitFor();
  assert.equal(downloadRequest.runtime,"llama");assert.equal(downloadRequest.autoSetup,true);
  await settings.getByText(/Setting up native runtime before downloading/).waitFor();
  await shot("native-runtime-progress.png");
  await settings.getByRole("button",{name:"Cancel download",exact:true}).click();
  await settings.getByRole("region",{name:"Active transfers"}).waitFor({state:"detached"});
  assert.equal(await settings.locator(".sp-transfer-history tbody tr").count(),2);
  // Safetensors runtimes are offered under their own format.
  await settings.getByRole("button",{name:"Other servers · Safetensors",exact:true}).click();
  assert.equal(await settings.getByLabel("Model runtime").inputValue(),"vllm");
  await settings.getByText(/vLLM does not run natively on Windows/).waitFor();
  await settings.getByRole("textbox",{name:"Search Hugging Face"}).fill("unsloth/example");
  await settings.getByRole("button",{name:"Open repo",exact:true}).click();
  assert.equal(await settings.getByRole("button",{name:"Download & prepare",exact:true}).isEnabled(),false);
  await settings.getByRole("checkbox",{name:/Download files only/}).check();
  await settings.getByText("May fit, with limitations", {exact:true}).waitFor();
  assert.equal(await settings.getByRole("button",{name:"Download model files",exact:true}).isEnabled(),true);
  await shot("native-runtime-vllm-explanation.png");
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Dark", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await notesButton.click();
  await panel.getByRole("button", { name: "Current file", exact: true }).click();
  await panel.getByRole("heading", { name: "Project notes" }).waitFor();
  await shot("markdown-preview-dark.png");
  // A finished run keeps what it did under the answer: one line, and the list one click away in place rather than
  // a count inside a closed Run details. The rows are not in the page until it is opened.
  const steps = page.locator("details.sp-done-steps").first();
  await steps.waitFor();
  assert.match(await steps.locator("summary").innerText(), /step/);
  assert.equal(await steps.locator("li").count(), 0, "the rows wait until the line is opened");
  await steps.locator("summary").click();
  await steps.locator("li").first().waitFor();
  assert.ok(await steps.locator("li").count() >= 1);
  await shot("finished-run-steps.png");

  assert.deepEqual(errors, []);
  console.log("Artifacts UI passed: live tool details, configured image tool and automatic image preview, Markdown preview/source, safe HTML, default-app action, preserved draft, HF runtime filters, light/dark rendering.");
} catch (error) { if (app && page) await shot("test-failure.png").catch(() => {}); console.error({ error: String(error), errors }); throw error; }
finally { releaseCode(); releaseImage(); releaseAnswer(); await stop(); await provider.close(); temp.cleanup(); }
