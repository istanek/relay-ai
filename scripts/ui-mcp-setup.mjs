import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, page, url, toolCalls = 0, discovered = "";
const errors = [], output = join(root, "tests/.tmp/ui-mcp-setup");
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET" && request.url.endsWith("/docs")) { response.writeHead(200, { "content-type": "text/html" }); return response.end(`<html><title>MCP setup</title><body><h1>Local fixture</h1><p>Register command node, args ${JSON.stringify([join(root, "tests/fixtures/mcp-server.mjs")])}. Credential variant requires SERVICE_API_KEY in environment.</p></body></html>`); }
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "MCP setup" }, finish_reason: "stop" }] }));
  const results = body.messages.filter(message => message.role === "tool"), credential = body.messages.some(message => message.role === "user" && String(message.content).includes("credentials"));
  const id = credential ? "credential-fixture" : "connected-fixture";
  const call = (name, args) => { toolCalls++; return reply(response, { calls: [{ name, args }] }); };
  if (!results.some(item => item.name === "fetch_page")) return call("fetch_page", { url: provider.url + "/docs" });
  if (!results.some(item => item.name === "mcp_list_servers")) return call("mcp_list_servers", {});
  if (!results.some(item => item.name === "install_mcp_server")) return call("install_mcp_server", { id, name: credential ? "Credential fixture" : "Connected fixture", source_url: provider.url + "/docs", transport: "stdio", command: "node", args: [join(root, "tests/fixtures/mcp-server.mjs")], ...(credential ? { required_env: ["SERVICE_API_KEY"] } : {}) });
  if (!credential && !results.some(item => item.name === "mcp_list_tools")) {
    assert.ok(body.tools.some(tool => tool.function.name === "mcp_list_tools"), "New server tools must be available in the same run"); return call("mcp_list_tools", { server: id });
  }
  // What mcp_list_tools gave the model in the installing run: the proof of same-run discovery, read after the run.
  if (!credential) discovered = String(results.find(item => item.name === "mcp_list_tools")?.content);
  return reply(response, { content: credential ? "Server saved. Enter SERVICE_API_KEY in Settings > Accounts and MCP → MCP servers." : "Server connected and echo tool discovered." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_MCP_HIDDEN: "*", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
  SPARK_MCP_SERVERS: "", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test", LLM_MODEL: "test-model", LLM_TEST_MODEL: "", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "";
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  for (let i = 0; i < 100; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") }; delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message)); await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await page.getByRole("button", { name: "Approvals: auto", exact: true }).click();
  await page.getByRole("button", { name: "Approvals: ask", exact: true }).waitFor();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Install the MCP server documented at " + provider.url + "/docs"); await page.getByRole("button", { name: "Send message" }).click();
  const approval = page.getByRole("region", { name: "Approval required" }); await approval.getByText("connected-fixture", { exact: true }).first().waitFor();
  // Nothing is registered while the approval is pending. A fresh profile is no longer empty - it ships with
  // ComfyUI (lib/integrations/mcpBuiltIn.ts) - so this asks about the server under approval, not about the count.
  assert.ok(!(await (await sessionFetch(env, url + "/api/integrations")).json()).servers.some(server => server.id === "connected-fixture"), "the approval has not registered it yet"); await shot("install-approval.png");
  await approval.getByRole("button", { name: "Approve once" }).click(); await page.getByText("Server connected and echo tool discovered.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message" }).waitFor();
  // 2026-11-12: the card used to read "connected · 1 tools" right after the run, from the session the run had opened.
  // Since a43e354 (2026-11-04) a stdio server started in a run belongs to that run (lib/integrations/mcpServers.ts
  // keys its session by run, lib/integrations/containedMcpTransport.ts) and lib/agent/execution.ts stops it when the
  // run's loop ends, like a background command. So the discovery is read from what the run's own mcp_list_tools
  // returned, the card says the run's server is gone, and Settings connects the registered server again by itself.
  const listed = JSON.parse(discovered);
  assert.deepEqual([listed.server, listed.total, listed.tools.map(tool => tool.name)], ["connected-fixture", 1, ["echo"]], discovered);
  // 2026-12-19: the redesign of 3.3.0 split the Settings section "Accounts and MCP" in two (app/SettingsNavigation.tsx:
  // "Google Workspace" and "MCP servers"); the servers are in the second, here and after the second run below.
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await settings.getByRole("button", { name: "MCP servers", exact: true }).click();
  const connected = settings.locator(".sp-integration-card").filter({ hasText: "Connected fixture" }); await connected.getByText("stdio · disconnected · 0 tools", { exact: true }).waitFor();
  await connected.getByRole("button", { name: "Connect / refresh tools", exact: true }).click(); await settings.getByText("Connected: echo", { exact: true }).waitFor();
  await connected.getByText("stdio · connected · 1 tools", { exact: true }).waitFor();
  assert.equal(await connected.getByRole("link", { name: "Setup documentation" }).getAttribute("href"), provider.url + "/docs"); await shot("installed-server.png");
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Approvals: ask", exact: true }).click(); await page.getByRole("button", { name: "Turn off approvals", exact: true }).click();
  await page.getByRole("button", { name: "Approvals: auto", exact: true }).waitFor();
  await page.getByRole("button", { name: "New chat", exact: true }).click(); await page.getByRole("textbox", { name: "Message", exact: true }).fill("Install the credentials variant from " + provider.url + "/docs"); await page.getByRole("button", { name: "Send message" }).click();
  await page.getByText("Server saved. Enter SERVICE_API_KEY in Settings > Accounts and MCP → MCP servers.", { exact: true }).waitFor(); await page.getByRole("button", { name: "Send message" }).waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click(); await settings.getByRole("button", { name: "MCP servers", exact: true }).click();
  const credential = settings.locator(".sp-integration-card").filter({ hasText: "Credential fixture" }); await credential.getByText(/Needs credentials/).waitFor();
  assert.equal(await credential.getByRole("button", { name: "Connect / refresh tools", exact: true }).isEnabled(), false); await credential.getByRole("button", { name: "Edit", exact: true }).click();
  const secretInput = settings.getByLabel("MCP SERVICE_API_KEY", { exact: true }); assert.equal(await secretInput.getAttribute("type"), "password"); assert.equal(await secretInput.inputValue(), "");
  await shot("required-credentials.png"); await secretInput.fill("isolated-fixture-key"); await settings.getByRole("button", { name: "Save server", exact: true }).click();
  await credential.getByRole("button", { name: "Connect / refresh tools", exact: true }).click(); await settings.getByText("Connected: echo", { exact: true }).waitFor();
  assert.ok(!JSON.stringify(await (await sessionFetch(env, url + "/api/integrations")).json()).includes("isolated-fixture-key"));
  await credential.getByRole("button", { name: "Edit", exact: true }).click(); assert.equal(await secretInput.inputValue(), ""); await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  // 2026-12-19: Remove used to remove at once. Since the redesign it asks in the server's own card and "Remove server"
  // confirms (app/IntegrationsSettings.tsx); the card goes when the server is removed, as scripts/ui-artifacts.mjs waits.
  for (const card of [credential, connected]) {
    await card.getByRole("button", { name: "Remove", exact: true }).click(); await card.getByRole("button", { name: "Remove server", exact: true }).click();
    await card.waitFor({ state: "detached" });
  }
  await settings.getByRole("button", { name: "Skills", exact: true }).click(); await settings.getByRole("button", { name: "Add a skill", exact: true }).click(); await settings.getByRole("button", { name: "Paste SKILL.md", exact: true }).click();
  await settings.getByLabel("SKILL.md content", { exact: true }).fill('---\nname: pdf-examples\ndescription: PDF command examples.\nallowed-tools: Bash Read\n---\n```bash\nqpdf --empty --pages a.pdf b.pdf -- result.pdf\n```');
  await settings.getByRole("button", { name: "Add skill", exact: true }).click();
  const skill = settings.locator(".sp-skill-card").filter({ hasText: "pdf-examples" }), toggle = skill.getByRole("button", { name: "Details for pdf-examples", exact: true });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false"); assert.equal(await skill.getByText("PDF command examples.", { exact: true }).count(), 0);
  assert.equal(await skill.getByLabel("Enable pdf-examples", { exact: true }).isEnabled(), true); await skill.getByLabel("Enable pdf-examples", { exact: true }).check();
  await toggle.click(); await skill.getByText("PDF command examples.", { exact: true }).waitFor(); await shot("skill-details.png"); await toggle.click();
  await shot("skill-list.png"); const managed = (await (await sessionFetch(env, url + "/api/integrations")).json()).skills.find(item => item.name === "pdf-examples");
  await skill.getByRole("button", { name: "Delete pdf-examples", exact: true }).click(); await skill.getByRole("button", { name: "Keep skill", exact: true }).click(); assert.ok(managed.canDeleteFiles);
  await skill.getByRole("button", { name: "Delete pdf-examples", exact: true }).click(); await skill.getByRole("button", { name: "Delete skill and files", exact: true }).click(); await settings.getByText("Skill and its managed files deleted.", { exact: true }).waitFor();
  const { existsSync } = await import("node:fs"); assert.equal(existsSync(managed.path), false);
  console.log("PASS: compact skill list, expansion/collapse, Bash-example skill enablement, cancel/delete managed files.");
  assert.deepEqual(errors, []); assert.equal(toolCalls, 7); console.log("PASS: documentation -> Ask approval -> MCP registration -> same-run discovery -> Settings (the run's server ended with the run; Connect starts it again); Auto credentials setup -> masked field -> save/connect; no secrets returned.");
} catch (error) { if (app) await shot("failure.png").catch(() => {}); throw error; }
finally {
  if (url) { const data = await sessionFetch(env, url + "/api/integrations").then(response => response.json()).catch(() => null); for (const item of data?.servers || []) await sessionFetch(env, url + "/api/integrations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "remove-mcp", id: item.id }) }).catch(() => {}); }
  if (app) await app.close(); if (server?.exitCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; } await provider.close(); temp.cleanup();
}
