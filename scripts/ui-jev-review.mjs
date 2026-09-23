import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { fakeProvider, jevAnswers, reply, tempWorkspace } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Fully isolated fixtures: no real API keys, chats or paid model requests.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, page, url, codingTurns = 0;
const errors = [], output = join(root, "tests/.tmp/ui-jev-review");
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (request.url.endsWith("/systemone")) {
    const scenario = body.state.user_request;
    if (scenario === "unavailable") { response.writeHead(401); return response.end("Fixture unavailable"); }
    const values = scenario === "inconclusive" ? { unsupported_completion: .39 } : scenario === "concern" ? { unsupported_completion: .96 } : { unsupported_completion: .02 };
    return response.end(JSON.stringify(jevAnswers(body, values, "jev-fixture")));
  }
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Review fixture" }, finish_reason: "stop" }] }));
  if (body.messages.some(message => message.role === "user" && message.content === "coding-recovery")) {
    codingTurns++;
    if (codingTurns === 1) return reply(response, { thinking: "Reasoning-only output limit fixture.", finish: "length" });
    assert.ok(body.messages.some(message => message.role === "system" && message.content.includes("small working file first")));
    if (codingTurns === 2) return reply(response, { calls: [{ name: "write_file", args: { path: "recovered.html", content: "<!doctype html><title>Recovered code</title>", expected_hash: "" } }] });
    return reply(response, { content: "Created recovered.html after recovering from the response limit." });
  }
  return reply(response, { content: "This is an isolated answer used to check how review results are displayed." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
  SPARK_MCP_SERVERS: "", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test", LLM_MODEL: "test-model", LLM_TEST_MODEL: "", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "true", TYPESAFE_BASE_URL: provider.url, AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "", IMAGE_GENERATOR_ENDPOINT: "", LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
env.TYPESAFE_API_KEY = "isolated-fixture-key";
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); url = `http://127.0.0.1:${port}`;
  let log = "";
  Object.assign(env, standaloneSession(url).env);
  server = spawn(process.execPath, [join(root, process.env.SPARK_BUILD_DIR || ".next", "standalone/server.js")], { cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  let ready = false;
  for (let i = 0; i < 100; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, url)).ok) { ready = true; break; } } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready, `UI server did not become ready: ${log}`);
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") }; delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], env: electronEnv });
  page = await app.firstWindow(); page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "light" }) });
  await page.reload(); await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  for (const [scenario, label] of [["inconclusive", "Jev: inconclusive"], ["supported", "Jev: checks supported"], ["unavailable", "Jev: unavailable"], ["concern", "Jev: concern found"]]) {
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(scenario);
    await page.getByRole("button", { name: "Send message" }).click();
    const badge = page.locator(".sp-review-note").filter({ hasText: label }); await badge.waitFor();
    assert.equal(await page.locator(".sp-run-outcome").count(), scenario === "concern" ? 1 : 0);
    if (scenario === "inconclusive") {
      await shot("inconclusive-light.png");
      await page.locator(".sp-receipt > summary").click();
      await page.locator(".sp-jev-criteria").getByText(/Possible unsupported completion claim/).waitFor();
      await page.locator(".sp-jev-criteria").getByText(/39 % yes/).waitFor();
      await page.locator(".sp-jev-criteria").getByText(/Provides the outcome/).waitFor();
      await page.locator(".sp-jev-review").getByText(/not a confirmed error or a verification pass/).waitFor();
      await page.getByRole("button", { name: "Continue task", exact: true }).waitFor();
      await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
      await page.reload(); await page.locator('.sp-rail-row').filter({ hasText: 'Review fixture' }).first().click(); await badge.waitFor();
      assert.equal(await page.locator(".sp-run-outcome").count(), 0, "Stored inconclusive run stays inconclusive after reopen");
      await shot("inconclusive-dark.png");
    }
    if (scenario === "concern") {
      await page.getByText("Jev flagged a completion claim without supporting evidence.", { exact: false }).first().waitFor();
      await shot("concern-dark.png");
    }
    if (scenario === "unavailable") {
      await page.locator(".sp-receipt > summary").click();
      await page.locator(".sp-jev-review").getByText(/HTTP 401/).waitFor();
    }
  }
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("coding-recovery");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.locator(".sp-review-note").filter({ hasText: "Jev: checks supported" }).waitFor();
  assert.equal(await page.locator(".sp-run-outcome").count(), 0);
  await page.locator(".sp-receipt > summary").click();
  await page.locator(".sp-run-steps").getByText("Recovering from response limit", { exact: true }).waitFor();
  assert.equal(readFileSync(join(temp.path, "recovered.html"), "utf8"), "<!doctype html><title>Recovered code</title>");
  assert.equal(codingTurns, 3);
  await shot("coding-recovered.png");
  assert.deepEqual(errors, []);
  console.log("PASS: supported, inconclusive, unavailable and concern are distinct; only concern has a banner; uncertain probabilities/details and Continue remain accessible; historical reload and both themes checked; a reasoning-only cutoff recovers and writes the file with a visible recovery record.");
} catch (error) { if (app) await shot("failure.png").catch(() => {}); throw error; }
finally {
  if (app) await app.close(); if (server?.exitCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; } await provider.close(); temp.cleanup();
}
