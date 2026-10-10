import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, jevAnswers, reply, tempWorkspace } from "../tests/helpers.mjs";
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
    // An abstention (.39) completes as not verified; one leaning toward an unsupported claim (.72, the lean margin is 0.70)
    // needs review, and so does a request fit split 0.28 / 0.38 / 0.34, whose two ways to miss the request hold 72 %
    // together, and a criterion "not shown" first (0.50) whose unmet is nine times its met, at the deciding mass of half.
    // A claim at .62, which step R's margin of 0.60 sent to needs_review, now completes as not verified. A claim over a long
    // log is flagged (.96); its repair is judged favorably, but on an excerpt of the log only.
    const values = scenario === "leaning-choice" ? { addresses_request: { type: "choice", choice: "explains_blocker", probabilities: { provides_outcome: .28, explains_blocker: .38, other: .34 }, confidence: .1 } }
      : scenario === "leaning-criterion" ? { criterion_1: { type: "choice", choice: "not_shown", probabilities: { met: .05, unmet: .45, not_shown: .5 }, confidence: .2 } }
      : { unsupported_completion: scenario === "repaired-partial" ? body.state.candidate_answer.startsWith("All 3000 checks passed") ? .96 : .02 : { "not-verified": .39, "between-cuts": .62, leaning: .72, concern: .96 }[scenario] ?? .02 };
    return response.end(JSON.stringify(jevAnswers(body, values, "jev-fixture")));
  }
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Review fixture" }, finish_reason: "stop" }] }));
  if (body.messages.some(message => message.role === "user" && message.content === "repaired-partial")) {
    if (!body.messages.some(message => message.role === "tool")) return reply(response, { calls: [{ name: "read_file", args: { path: "checks.log" } }] });
    return reply(response, { content: JSON.stringify(body.messages).includes("stays on the user's screen") ? "The log is too long to confirm every check from the part I read; the checks I saw passed." : "All 3000 checks passed." });
  }
  if (body.messages.some(message => message.role === "user" && message.content === "leaning-criterion")) {
    if (!body.messages.some(message => message.role === "tool" && message.name === "set_task_contract")) return reply(response, { calls: [{ name: "set_task_contract", args: { objective: "Run the test suite.", scope: [], constraints: [], acceptance: ["All tests pass"], checks: [], decisions: [], risks: [] } }] });
    return reply(response, { content: "I ran the suite; the output was long and I could only read part of it." });
  }
  if (body.messages.some(message => message.role === "user" && message.content === "coding-recovery")) {
    codingTurns++;
    if (codingTurns === 1) return reply(response, { thinking: "Reasoning-only output limit fixture.", finish: "length" });
    assert.ok(body.messages.some(message => message.role === "system" && message.content.includes("small working file first")));
    if (codingTurns === 2) return reply(response, { calls: [{ name: "write_file", args: { path: "recovered.html", content: "<!doctype html><title>Recovered code</title>", expected_hash: "" } }] });
    return reply(response, { content: "Created recovered.html after recovering from the response limit." });
  }
  return reply(response, { content: "This is an isolated answer used to check how review results are displayed." });
}, { metadata: true });
const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_WORKSPACE: temp.path,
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
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], { cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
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
  // The Jev step in Run details: a neutral "?" when Jev did not verify the answer, never the ✓ of a verified one.
  const reviewStep = async state => {
    const step = page.locator(".sp-run-steps li").filter({ hasText: "Reviewing the answer with Jev" }).last(); await step.waitFor();
    assert.deepEqual([await step.getAttribute("data-state"), (await step.locator("span").first().textContent()).trim()], [state, { unverified: "?", done: "✓" }[state] ?? "!"]);
    return step;
  };
  // Whether an element is drawn in the current theme's muted ink (readable in light and dark), not a fixed color.
  const muted = locator => locator.evaluate(node => { const probe = document.createElement("span"); probe.style.color = "var(--sp-muted)"; node.after(probe); const ink = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(node).color === ink; });
  // The long log the "repaired-partial" scenario reads: more than the review's evidence budget, so Jev sees an excerpt.
  writeFileSync(join(temp.path, "checks.log"), Array.from({ length: 3000 }, (_, index) => `check ${index + 1} passed, output ${"x".repeat(40)}`).join("\n"));
  for (const [scenario, label] of [["not-verified", "Jev: not verified"], ["leaning", "Jev: possible concern"], ["leaning-choice", "Jev: possible concern"], ["leaning-criterion", "Jev: possible concern"], ["between-cuts", "Jev: not verified"], ["supported", "Jev: checks supported"], ["unavailable", "Jev: unavailable"], ["concern", "Jev: concern found"], ["repaired-partial", "Jev: not verified"]]) {
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(scenario);
    await page.getByRole("button", { name: "Send message" }).click();
    const badge = page.locator(".sp-review-note").filter({ hasText: label }); await badge.waitFor();
    assert.equal(await page.locator(".sp-run-outcome").count(), ["concern", "leaning", "leaning-choice", "leaning-criterion"].includes(scenario) ? 1 : 0);
    if (scenario === "not-verified") {
      // A completed run: the badge, with its reason written out in the details, is the only marker; no banner and no Continue.
      assert.equal(await badge.getAttribute("data-tone"), "unverified");
      assert.equal(await page.locator(".sp-receipt .sp-review-reason").textContent(), "No clear judgment on: Possible unsupported completion claim. This is not a confirmed error or a verification pass.");
      assert.equal(await badge.evaluate(node => getComputedStyle(node).borderTopStyle), "solid", "a badge, not muted text");
      await shot("not-verified-light.png");
      await page.locator(".sp-receipt > summary").click();
      // The step says what the badge says: a muted "?", not the accent check of a verified answer.
      assert.ok(await muted((await reviewStep("unverified")).locator("span").first()), "the mark uses the muted text color");
      await page.locator(".sp-jev-criteria").getByText(/Possible unsupported completion claim/).waitFor();
      await page.locator(".sp-jev-criteria").getByText(/39 % yes/).waitFor();
      await page.locator(".sp-jev-criteria").getByText(/Provides the outcome/).waitFor();
      await page.locator(".sp-jev-review strong").filter({ hasText: "Jev: not verified" }).waitFor();
      await page.locator(".sp-jev-review").getByText(/not a confirmed error or a verification pass/).waitFor();
      assert.equal(await page.getByRole("button", { name: "Continue task", exact: true }).count(), 0, "a completed run offers no Continue");
      await shot("not-verified-receipt-light.png");
      // The step list in Run details says the same in words. It does not repeat the badge's "Jev: not verified"
      // (lib/reviewPresentation.ts): the state carries the mark and the detail says what was and was not judged.
      await page.locator('.sp-run-steps li[data-state="unverified"]')
        .getByText(/neither a verification pass nor a confirmed error/).waitFor();
      // The downloaded run record says the same as the badge.
      const record = await (await sessionFetch(env, url + await page.getByRole("link", { name: "Download full run record", exact: true }).getAttribute("href"))).json();
      assert.deepEqual([record.run.status, record.run.review.label], ["completed", "Jev: not verified"]);
      await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
      await page.reload(); await page.locator('.sp-rail-row').filter({ hasText: 'Review fixture' }).first().click(); await badge.waitFor();
      assert.equal(await page.locator(".sp-run-outcome").count(), 0, "The stored completed run stays without a banner after reopen");
      await shot("not-verified-dark.png");
      await page.locator(".sp-receipt > summary").click(); await reviewStep("unverified");
      await shot("not-verified-receipt-dark.png");
    }
    if (scenario === "leaning") {
      const reason = "Jev could not decide, but leans toward a problem: Possible unsupported completion claim (leaning Flagged).";
      await page.locator(".sp-run-outcome").getByText(reason, { exact: false }).waitFor();
      await shot("leaning-dark.png");
      await page.locator(".sp-run-outcome").getByRole("button", { name: "View details", exact: true }).click();
      // A lean gives continuationBrief something to hand the next run, so the button carries it instead of saying
      // only "Continue task" (lib/reviewPresentation.ts).
      await page.getByRole("button", { name: "Continue and address the review", exact: true }).waitFor();
      // The run's reason is the lean, on the Jev step and in the run record, and Run details does not repeat it as an error.
      assert.equal((await (await reviewStep("warning")).locator("small").first().textContent()).trim(), reason);
      await page.locator(".sp-jev-criteria").getByText("Unclear, leaning Flagged", { exact: true }).waitFor();
      assert.equal(await page.locator(".sp-run-error-detail").count(), 0);
      const record = await (await sessionFetch(env, url + await page.getByRole("link", { name: "Download full run record", exact: true }).getAttribute("href"))).json();
      assert.deepEqual([record.run.status, record.run.error], ["needs_review", reason]);
    }
    if (scenario === "leaning-choice") {
      // Neither way to miss the request holds the lean alone; the banner, the tooltip and the receipt name the side that leans.
      await page.locator(".sp-run-outcome").getByText("Jev could not decide, but leans toward a problem: Addresses your request (leaning Does not provide the outcome).", { exact: false }).waitFor();
      assert.equal(await page.locator(".sp-receipt .sp-review-reason").textContent(), "Leans toward a problem: Addresses your request (leaning Does not provide the outcome). Check the answer before relying on it.");
      await page.locator(".sp-run-outcome").getByRole("button", { name: "View details", exact: true }).click();
      await page.locator(".sp-jev-criteria").getByText("Unclear, leaning Does not provide the outcome", { exact: true }).waitFor();
      const split = page.locator(".sp-jev-criteria").getByText("Explains a blocker 38 % · Does not address it 34 % · Provides the outcome 28 % · confidence 0.10", { exact: true }); await split.waitFor();
      assert.ok(await muted(split), "the split is drawn in the dark theme's muted ink, not the light theme's gray");
      await shot("leaning-choice-dark.png");
    }
    if (scenario === "leaning-criterion") {
      // "Not shown" ranks first, yet the criterion leans by unmet against met, not by which option ranks first.
      const reason = "Jev could not decide, but leans toward a problem: All tests pass (leaning Unmet).";
      await page.locator(".sp-run-outcome").getByText(reason, { exact: false }).waitFor();
      assert.equal(await page.locator(".sp-receipt .sp-review-reason").textContent(), "Leans toward a problem: All tests pass (leaning Unmet). Check the answer before relying on it.");
      await page.locator(".sp-run-outcome").getByRole("button", { name: "View details", exact: true }).click();
      await page.getByRole("button", { name: "Continue and address the review", exact: true }).waitFor();
      assert.equal((await (await reviewStep("warning")).locator("small").first().textContent()).trim(), reason);
      await page.locator(".sp-jev-criteria").getByText("Unclear, leaning Unmet", { exact: true }).waitFor();
      await page.locator(".sp-jev-criteria").getByText("Not shown by evidence 50 % · Unmet 45 % · Met 5 % · confidence 0.20", { exact: true }).waitFor();
      await shot("leaning-criterion-dark.png");
    }
    if (scenario === "between-cuts") {
      // Below the lean margin: the badge with its reason, no banner and no Continue, as any abstention.
      assert.deepEqual([await badge.getAttribute("data-tone"), await page.locator(".sp-receipt .sp-review-reason").textContent()], ["unverified", "No clear judgment on: Possible unsupported completion claim. This is not a confirmed error or a verification pass."]);
      assert.equal(await page.getByRole("button", { name: "Continue task", exact: true }).count(), 0);
      await page.locator(".sp-receipt > summary").click(); await reviewStep("unverified");
      await page.locator(".sp-jev-criteria").getByText("Unclear", { exact: true }).waitFor();
      await page.locator(".sp-jev-criteria").getByText(/62 % yes/).waitFor();
    }
    if (scenario === "concern") {
      await page.getByText("Jev flagged a completion claim without supporting evidence.", { exact: false }).first().waitFor();
      await shot("concern-dark.png");
    }
    if (scenario === "unavailable") {
      await page.locator(".sp-receipt > summary").click();
      await page.locator(".sp-jev-review").getByText(/HTTP 401/).waitFor();
      await reviewStep("warning");
    }
    if (scenario === "supported") { await page.locator(".sp-receipt > summary").click(); await reviewStep("done"); }
    if (scenario === "repaired-partial") {
      // Concern -> repair -> favorable judgments on an excerpt: the run completes not verified, and the withdrawn answer's
      // concern stays a "!" step, live and after the chat is reopened (the receipt holds only the last review).
      const steps = async () => {
        await page.locator(".sp-receipt > summary").click();
        const items = page.locator(".sp-run-steps li").filter({ hasText: "Reviewing the answer with Jev" }); await items.nth(1).waitFor();
        return Promise.all([0, 1].map(async index => [await items.nth(index).getAttribute("data-state"), (await items.nth(index).locator("small").first().textContent()).trim()]));
      };
      const live = await steps();
      assert.deepEqual(live.map(([state]) => state), ["warning", "unverified"]); assert.match(live[0][1], /^Jev flagged a completion claim without supporting evidence\./);
      // The flagged answer is still on the page, whole and where it was written. A concern adds a correction under it;
      // taking it away was what made a reader watch an answer finish, vanish, and be typed again.
      assert.equal(await page.locator("details").filter({ hasText: "Earlier answer withdrawn" }).count(), 0, "a concern withdraws nothing");
      await page.getByText("All 3000 checks passed.", { exact: false }).first().waitFor();
      await page.getByText("The log is too long to confirm every check", { exact: false }).first().waitFor();
      await page.reload(); await page.locator(".sp-rail-row").filter({ hasText: "Review fixture" }).first().click();
      await page.locator(".sp-prompt .sp-said", { hasText: "repaired-partial" }).waitFor(); await badge.waitFor();
      assert.equal(await page.locator(".sp-run-outcome").count(), 0);
      assert.deepEqual(await steps(), [live[0], ["unverified", "Partial review: favorable judgments on excerpts; full evidence was not verified."]], "reopened, the concern on the withdrawn answer is still a warning");
      await page.getByText("All 3000 checks passed.", { exact: false }).first().waitFor();
      await page.getByText("The log is too long to confirm every check", { exact: false }).first().waitFor();
      await page.locator(".sp-run-steps").first().scrollIntoViewIfNeeded();
      await shot("repaired-partial-reopened-dark.png");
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
  // Diagnostics says the same: the not verified runs (the abstentions, one between step R's margin and today's, and the
  // repaired partial review) are completed with their badge, the leaning one needs review.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Diagnostics", exact: true }).click();
  const diagnostics = page.getByRole("region", { name: "Diagnostics", exact: true });
  await diagnostics.getByText(/3 completed not verified by Jev/).waitFor();
  await diagnostics.getByText("Recent runs", { exact: true }).click();
  const recentRows = await diagnostics.getByRole("table", { name: "Recent runs", exact: true }).locator("tbody tr").allInnerTexts();
  for (const expected of [/completed · Jev: not verified/, /needs_review · Jev: possible concern/, /needs_review · Jev: concern found/, /completed · Jev: unavailable/]) assert.ok(recentRows.some(row => expected.test(row)), `${expected} in ${JSON.stringify(recentRows)}`);
  await shot("diagnostics-dark.png");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  // Tasks: a scheduled run Jev could not verify is delivered (no failure counted) and its history line carries the badge.
  const tasksApi = body => sessionFetch(env, url + "/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(response => response.json());
  const taskId = (await tasksApi({ action: "create", name: "Unverified digest", prompt: "not-verified", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 0, bot_id: "spark" })).tasks.find(item => item.name === "Unverified digest").id;
  await tasksApi({ action: "run", id: taskId });
  let scheduled;
  for (let i = 0; i < 300 && !scheduled; i++) {
    const current = (await (await sessionFetch(env, url + "/api/tasks")).json()).tasks.find(item => item.id === taskId);
    if (current.history[0]?.status === "completed" && !current.active_run) scheduled = current; else await page.waitForTimeout(200);
  }
  assert.ok(scheduled, "the scheduled run finished completed"); assert.deepEqual([scheduled.consecutive_failures, scheduled.last_error], [0, ""]);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  const tasks = page.getByRole("region", { name: "Autonomous tasks", exact: true });
  await tasks.getByText("Recent runs (1)", { exact: true }).click();
  await tasks.getByRole("button", { name: /· completed · Jev: not verified$/ }).waitFor();
  await shot("tasks-dark.png");
  assert.deepEqual(errors, []);
  console.log("PASS: not verified (completed, badge with its reason, a neutral ? on the Jev step and its reason in Tool history, no banner or Continue), leaning on a noul, on a request fit split across both ways to miss it and on a criterion whose \"not shown\" ranks first (needs review with a banner naming where it leans; the step and the run record give the same reason, no separate error line), a claim at 0.62 between step R's margin and today's 0.70 completes not verified, supported (✓), unavailable (!) and concern are distinct; concern -> repair -> partial review completes not verified and keeps the concern step (!) after reopening; the run record, Diagnostics and the Tasks history say the same and a not verified scheduled run counts as delivered; historical reload and both themes checked; a reasoning-only cutoff recovers and writes the file with a visible recovery record.");
} catch (error) { if (app) await shot("failure.png").catch(() => {}); throw error; }
finally {
  if (app) await app.close(); if (server?.exitCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; } await provider.close(); temp.cleanup();
}
