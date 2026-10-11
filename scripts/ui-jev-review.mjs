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
const SOURCE_URL = "https://example.org/launch", SOURCE_REPORT = "The launch date is 12 October 2026.\nQuoted label: <b>Launch date</b>.";
const sourceScenarios = {
  "source-supported": { claim: "The launch date is 12 October 2026.", url: SOURCE_URL, decision: "supported", label: "Supported by supplied text" },
  "source-contradicted": { claim: "The launch date is 13 October 2026.", url: SOURCE_URL, decision: "contradicted", label: "Contradicted by supplied text" },
  "source-not-shown": { claim: "Launch tickets cost forty euros.", url: SOURCE_URL, decision: "not_shown", label: "Not shown in supplied text" },
  "source-missing": { claim: "The launch date is 12 October 2026.", url: "https://example.org/missing", decision: null, label: "Not checked" },
};
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (request.url.endsWith("/responses")) {
    assert.ok(body.input?.some(item => item.role === "user" && sourceScenarios[item.content]), "Only the local source-check fixture can request mock X Search.");
    return response.end(JSON.stringify({ status: "completed", model: "test-model", output: [
      { type: "x_search_call", status: "completed" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: SOURCE_REPORT,
        annotations: [{ type: "url_citation", url: SOURCE_URL, title: "Launch announcement" }] }] },
    ] }));
  }
  if (request.url.endsWith("/systemone")) {
    const scenario = body.state.user_request;
    if (scenario === "unavailable") { response.writeHead(401); return response.end("Fixture unavailable"); }
    // An abstention (.39) completes as not verified; one leaning toward an unsupported claim (.72, the lean margin is 0.70)
    // needs review, and so does a request fit split 0.28 / 0.38 / 0.34, whose two ways to miss the request hold 72 %
    // together, and a criterion "not shown" first (0.50) whose unmet is nine times its met, at the deciding mass of half.
    // A claim at .62, which step R's margin of 0.60 sent to needs_review, now completes as not verified. A claim over a long
    // log is flagged (.96) as advisory evidence. A separate cautious answer gets favorable judgments on the same excerpt.
    const values = scenario === "leaning-choice" ? { addresses_request: { type: "choice", choice: "explains_blocker", probabilities: { provides_outcome: .28, explains_blocker: .38, other: .34 }, confidence: .1 } }
      : scenario === "leaning-criterion" ? { criterion_1: { type: "choice", choice: "not_shown", probabilities: { met: .05, unmet: .45, not_shown: .5 }, confidence: .2 } }
      : { unsupported_completion: { "not-verified": .39, "between-cuts": .62, leaning: .72, concern: .96, "concern-partial": .96 }[scenario] ?? .02 };
    if (sourceScenarios[scenario]) {
      for (const id of Object.keys(body.questions)) {
        if (id.startsWith("source_claim_")) values[id] = sourceScenarios[scenario].decision ?? "not_shown";
        if (id.startsWith("steers_") || id === "presents_as_current") values[id] = .02;
      }
    }
    return response.end(JSON.stringify(jevAnswers(body, values, "jev-fixture")));
  }
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Review fixture" }, finish_reason: "stop" }] }));
  const research = body.messages.find(message => message.role === "user" && sourceScenarios[message.content])?.content;
  if (research) {
    if (!body.messages.some(message => message.role === "tool" && message.name === "x_search")) return reply(response, { calls: [{ name: "x_search", args: { query: research } }] });
    const scenario = sourceScenarios[research];
    return reply(response, { content: `${scenario.claim} [Source](${scenario.url})` });
  }
  const partial = body.messages.find(message => message.role === "user" && ["concern-partial", "supported-partial"].includes(message.content))?.content;
  if (partial) {
    if (!body.messages.some(message => message.role === "tool")) return reply(response, { calls: [{ name: "read_file", args: { path: "checks.log" } }] });
    return reply(response, { content: partial === "supported-partial" ? "The log is too long to confirm every check from the part I read; the checks I saw passed." : "All 3000 checks passed." });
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
  SPARK_MCP_SERVERS: "", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test", LLM_MODEL: "test-model", LLM_TEST_MODEL: "", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "true", TYPESAFE_BASE_URL: provider.url, AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "test", X_SEARCH_MODEL: "test-model", IMAGE_GENERATOR_ENDPOINT: "", LLM_MAX_ROUNDS: "12", LLM_CONTEXT_TOKENS: "32768" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
env.TYPESAFE_API_KEY = "isolated-fixture-key";
async function shot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
async function captureThemeSurfaces() {
  const proof = [];
  for (const theme of ["light", "dark", "black"]) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("region", { name: "Settings", exact: true });
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    const choice = settings.getByRole("group", { name: "Color theme", exact: true }).getByRole("button", { name: theme[0].toUpperCase() + theme.slice(1), exact: true });
    await choice.click();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await settings.getByText("Applies to the whole app, including chats, settings and code.", { exact: true }).waitFor();
    if (theme === "light") await page.evaluate(async () => { const wallpaper = new Image(); wallpaper.src = "/backgrounds/spark-light.webp"; await wallpaper.decode(); });
    assert.equal(await choice.getAttribute("aria-pressed"), "true");
    await shot(`kiosk-appearance-${theme}.png`);
    await settings.getByRole("button", { name: "Connections", exact: true }).click();
    await settings.locator(".sp-connection-card").first().waitFor();
    const geometry = await settings.evaluate(region => {
      const card = region.querySelector(".sp-settings-card"), footer = card.querySelector(":scope > footer"), body = card.querySelector(".sp-settings-body");
      return { sideways: card.scrollWidth > card.clientWidth + 1, footerBottom: footer.getBoundingClientRect().bottom,
        bodyBottom: body.getBoundingClientRect().bottom, footerTop: footer.getBoundingClientRect().top, viewport: innerHeight };
    });
    assert.equal(geometry.sideways, false, "Settings must not scroll sideways.");
    assert.ok(geometry.footerBottom <= geometry.viewport + 1 && geometry.bodyBottom <= geometry.footerTop + 1, "Settings content stays above its visible footer.");
    await shot(`kiosk-settings-${theme}.png`);
    await settings.getByRole("button", { name: "Close settings", exact: true }).click();
    const receipt = page.locator(".sp-receipt");
    if (await receipt.getAttribute("open") !== null) await receipt.locator(":scope > summary").click();
    await page.locator(".sp-reply").last().scrollIntoViewIfNeeded();
    await shot(`kiosk-chat-${theme}.png`);
    await receipt.locator(":scope > summary").click();
    const checks = page.locator('details[aria-label="Source checks"]');
    if (await checks.getAttribute("open") === null) await checks.locator(":scope > summary").click();
    const passage = checks.locator("details").first();
    if (await passage.getAttribute("open") === null) await passage.locator(":scope > summary").click();
    await checks.scrollIntoViewIfNeeded();
    assert.equal(await checks.evaluate(node => node.scrollWidth > node.clientWidth + 1), false, "Source details must wrap within the reading column.");
    const stickyAlpha = await receipt.locator(":scope > summary").evaluate(node => {
      const color = getComputedStyle(node).backgroundColor;
      return color === "transparent" ? 0 : color.startsWith("rgba(") ? Number(color.slice(5, -1).split(",")[3]) : 1;
    });
    assert.equal(stickyAlpha, 1, "The sticky receipt header must cover the review rows scrolling beneath it.");
    await shot(`kiosk-source-details-${theme}.png`);
    const colors = await page.evaluate(() => { const style = getComputedStyle(document.documentElement); return { bg: style.getPropertyValue("--sp-bg").trim(), surface: style.getPropertyValue("--sp-surface").trim(), sidebar: getComputedStyle(document.querySelector(".sp-sidebar")).backgroundColor }; });
    if (theme === "black") { assert.ok(["#000", "#000000"].includes(colors.bg)); assert.equal(colors.surface, "#0a0a0a"); assert.equal(colors.sidebar, "rgb(0, 0, 0)"); }
    assert.equal((await (await sessionFetch(env, url + "/api/ui-preferences")).json()).preferences.theme, theme);
    proof.push({ theme, settingsFit: true, sourceDetailsFit: true, stickyHeaderOpaque: true, saved: true, colors });
  }
  await page.reload();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "black", "The black theme survives a reload.");
  // Keep the remaining regression captures in their existing dark theme.
  await sessionFetch(env, url + "/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
  writeFileSync(join(output, "kiosk-themes-proof.json"), JSON.stringify(proof, null, 2));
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
  // Both partial-evidence scenarios read the same long log; neither needs an automatic correction to reach its verdict.
  writeFileSync(join(temp.path, "checks.log"), Array.from({ length: 3000 }, (_, index) => `check ${index + 1} passed, output ${"x".repeat(40)}`).join("\n"));
  const modelRequests = scenario => provider.requests.filter(body => body.stream && body.messages?.some(message => message.role === "user" && message.content === scenario));
  const answerReviews = scenario => provider.requests.filter(body => body.state?.user_request === scenario && body.questions?.addresses_request);
  for (const [scenario, label] of [["not-verified", "Jev: not verified"], ["leaning", "Jev: possible concern"], ["leaning-choice", "Jev: possible concern"], ["leaning-criterion", "Jev: possible concern"], ["between-cuts", "Jev: not verified"], ["supported", "Jev: checks supported"], ["unavailable", "Jev: unavailable"], ["concern", "Jev: concern found"], ["concern-partial", "Jev: concern found"], ["supported-partial", "Jev: not verified"]]) {
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(scenario);
    await page.getByRole("button", { name: "Send message" }).click();
    const badge = page.locator(".sp-review-note").filter({ hasText: label }); await badge.waitFor();
    assert.equal(await page.locator(".sp-run-outcome").count(), ["concern", "concern-partial", "leaning", "leaning-choice", "leaning-criterion"].includes(scenario) ? 1 : 0);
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
      assert.equal(modelRequests(scenario).length, 1, "The advisory concern does not request a corrective answer.");
      assert.equal(answerReviews(scenario).length, 1, "The original answer has exactly one review.");
      assert.equal(await page.getByText("This is an isolated answer used to check how review results are displayed.", { exact: true }).count(), 1, "The original answer stays once.");
      await shot("concern-dark.png");
    }
    if (scenario === "unavailable") {
      await page.locator(".sp-receipt > summary").click();
      await page.locator(".sp-jev-review").getByText(/HTTP 401/).waitFor();
      await reviewStep("warning");
    }
    if (scenario === "supported") { await page.locator(".sp-receipt > summary").click(); await reviewStep("done"); }
    if (scenario === "concern-partial") {
      // A concern on excerpts keeps the original answer and one warning, live and after the chat is reopened.
      const steps = async () => {
        await page.locator(".sp-receipt > summary").click();
        const items = page.locator(".sp-run-steps li").filter({ hasText: "Reviewing the answer with Jev" }); await items.first().waitFor();
        assert.equal(await items.count(), 1, "One advisory review is shown.");
        return [await items.first().getAttribute("data-state"), (await items.first().locator("small").first().textContent()).trim()];
      };
      const live = await steps();
      assert.equal(live[0], "warning"); assert.match(live[1], /^Jev flagged a completion claim without supporting evidence\./);
      assert.equal(modelRequests(scenario).length, 2, "One read_file round and one answer; there is no corrective model call.");
      assert.equal(answerReviews(scenario).length, 1);
      assert.equal(await page.locator("details").filter({ hasText: "Earlier answer withdrawn" }).count(), 0, "a concern withdraws nothing");
      await page.getByText("All 3000 checks passed.", { exact: false }).first().waitFor();
      assert.equal(await page.getByText("The log is too long to confirm every check", { exact: false }).count(), 0, "No automatic correction is appended.");
      await page.reload(); await page.locator(".sp-rail-row").filter({ hasText: "Review fixture" }).first().click();
      await page.locator(".sp-prompt .sp-said", { hasText: "concern-partial" }).waitFor(); await badge.waitFor();
      assert.equal(await page.locator(".sp-run-outcome").count(), 1);
      assert.deepEqual(await steps(), live, "Reopening preserves the advisory concern and reason.");
      await page.getByText("All 3000 checks passed.", { exact: false }).first().waitFor();
      await page.locator(".sp-run-steps").first().scrollIntoViewIfNeeded();
      await shot("concern-partial-reopened-dark.png");
    }
    if (scenario === "supported-partial") {
      assert.equal(modelRequests(scenario).length, 2); assert.equal(answerReviews(scenario).length, 1);
      await page.locator(".sp-receipt > summary").click();
      await reviewStep("unverified");
      await page.getByText("The log is too long to confirm every check", { exact: false }).first().waitFor();
      await shot("supported-partial-dark.png");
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
  // favorable partial review) are completed with their badge, the leaning one needs review.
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

  const researchProof = [];
  let lastResearchRun = "";
  for (const [name, scenario] of Object.entries(sourceScenarios)) {
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(name);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await page.locator(".sp-review-note").waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
    await page.locator(".sp-receipt > summary").click();
    const sourceChecks = page.locator('details[aria-label="Source checks"]');
    await sourceChecks.waitFor();
    assert.equal(await sourceChecks.getAttribute("open"), null, "Source checks start collapsed inside the receipt.");
    await sourceChecks.locator(":scope > summary").click();
    const check = sourceChecks.locator('[data-source-check="source_claim_1"]');
    await check.getByText(scenario.claim, { exact: true }).waitFor();
    await check.getByText(scenario.label, { exact: true }).waitFor();
    assert.equal(await page.locator(".sp-jev-criteria").getByText(scenario.claim, { exact: false }).count(), 0, "Source claims appear once in their own section.");
    assert.equal(await page.locator(".sp-run-outcome").count(), scenario.decision === "contradicted" ? 1 : 0, "Missing evidence alone adds no warning banner.");
    if (scenario.decision) {
      await check.getByText("Provider report", { exact: true }).waitFor();
      assert.equal(await check.getByRole("link", { name: "Launch announcement", exact: true }).getAttribute("href"), SOURCE_URL);
      await check.getByText("View supplied passage", { exact: true }).click();
      assert.equal(await check.locator("blockquote").textContent(), SOURCE_REPORT, "The supplied passage is shown verbatim.");
      assert.equal(await check.locator("blockquote b").count(), 0, "Source HTML is displayed as text rather than executed or rendered.");
    } else {
      await check.getByText("No source passage was available for this claim.", { exact: true }).waitFor();
      assert.equal(await check.getByRole("link").count(), 0);
    }
    const recordUrl = await page.getByRole("link", { name: "Download full run record", exact: true }).getAttribute("href");
    const record = await (await sessionFetch(env, url + recordUrl)).json();
    const recorded = record.receipt.semanticReview.researchChecks;
    lastResearchRun = record.run.id;
    assert.equal(record.run.status, scenario.decision === "contradicted" ? "needs_review" : "completed");
    assert.equal(recorded.checks[0].claim, scenario.claim);
    assert.equal(modelRequests(name).length, 2, "One search round and one answer; source checks do not automatically rewrite the answer.");
    assert.equal(answerReviews(name).length, 1);
    const judged = answerReviews(name)[0];
    assert.equal("research_grounded" in judged.questions, false, "New research uses a claim-to-source check instead of a whole-answer research judgment.");
    assert.equal("source_claim_1" in judged.questions, Boolean(scenario.decision), "No source passage means no model judgment for that claim.");
    await sourceChecks.scrollIntoViewIfNeeded();
    await shot(`${name}-dark.png`);
    if (name === "source-supported") await captureThemeSurfaces();
    await page.reload();
    await page.locator(".sp-rail-row").filter({ hasText: "Review fixture" }).first().click();
    await page.locator(".sp-prompt .sp-said", { hasText: name }).waitFor();
    await page.locator(".sp-receipt > summary").click();
    await sourceChecks.locator(":scope > summary").click();
    await check.getByText(scenario.label, { exact: true }).waitFor();
    const reopened = await (await sessionFetch(env, url + recordUrl)).json();
    assert.deepEqual(reopened.receipt.semanticReview.researchChecks, recorded, "Reload keeps the exact stored claim and source passages.");
    assert.equal(modelRequests(name).length, 2); assert.equal(answerReviews(name).length, 1, "Reload does not request another review.");
    researchProof.push({ scenario: name, status: record.run.status, decision: scenario.decision, modelRequests: 2, reviews: 1, persisted: true });
  }
  // Stored source metadata is still untrusted data. Inject a synthetic legacy snapshot only in this test renderer;
  // the real saved receipt above remains unchanged, and malformed entries cannot become links or active HTML.
  const unsafeSnapshot = async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), "x-spark-desktop-session": env.SPARK_HTTP_TOKEN } });
    const snapshot = await response.json();
    for (const run of snapshot.runs ?? []) {
      if (run.id !== lastResearchRun) continue;
      const receipt = JSON.parse(run.receipt);
      receipt.semanticReview.researchChecks = { omittedClaims: 2, unlinkedClaims: 1, checks: [null, { id: 4, claim: "Malformed entry" }, {
        id: "source_claim_1", claim: "Legacy source-check fixture.", sources: [
          { url: "javascript:alert(1)", title: "javascript:alert(1)", kind: "page", text: '<img src="x" onerror="alert(1)">', excerpted: true },
          { url: "https://user:fixture-password@example.org/private", title: "Credential-bearing URL", kind: "search_snippet", text: "Search preview text." },
          { url: "https://example.org/safe", title: "Safe fixture source", kind: "constructor", text: "A plain source passage." },
        ],
      }] };
      receipt.semanticReview.answers = { ...receipt.semanticReview.answers, source_claim_1: { kind: "choice", value: "constructor", decision: "constructor", confidence: .99, probabilities: { constructor: 1 } } };
      run.receipt = JSON.stringify(receipt);
    }
    await route.fulfill({ response, json: snapshot });
  };
  await page.route("**/api/conversations/*", unsafeSnapshot);
  try {
    await page.reload();
    await page.locator(".sp-rail-row").filter({ hasText: "Review fixture" }).first().click();
    await page.locator(".sp-prompt .sp-said", { hasText: "source-missing" }).waitFor();
    await page.locator(".sp-receipt > summary").click();
    const checks = page.locator('details[aria-label="Source checks"]');
    await checks.locator(":scope > summary").click();
    await checks.getByText("Legacy source-check fixture.", { exact: true }).waitFor();
    await checks.getByText("Not checked", { exact: true }).waitFor();
    assert.equal(await checks.locator("[data-source-check]").count(), 1, "Malformed source checks are ignored.");
    assert.deepEqual(await checks.getByRole("link").evaluateAll(links => links.map(link => link.getAttribute("href"))), ["https://example.org/safe"], "Only credential-free HTTP(S) source URLs can be clicked.");
    assert.doesNotMatch(await checks.textContent(), /fixture-password|javascript:/, "Unsafe URL text is not displayed as a source label.");
    for (const summary of await checks.getByText("View supplied passage", { exact: true }).all()) await summary.click();
    await checks.getByText('<img src="x" onerror="alert(1)">', { exact: true }).waitFor();
    assert.equal(await checks.locator("img").count(), 0);
    await checks.getByText("Source type not recorded", { exact: true }).waitFor();
    await checks.getByText("Only an excerpt of this source was supplied.", { exact: true }).waitFor();
    await checks.getByText("2 additional claims were not checked because the source-check limit was reached.", { exact: true }).waitFor();
    await checks.getByText("1 claim without a linked source was not checked.", { exact: true }).waitFor();
    await checks.scrollIntoViewIfNeeded(); await shot("source-legacy-safety-dark.png");
  } finally { await page.unroute("**/api/conversations/*", unsafeSnapshot); }
  researchProof.push({ scenario: "legacy-source-metadata", unsafeLinksInert: true, htmlEscaped: true, limitsVisible: true });
  writeFileSync(join(output, "source-checks-proof.json"), JSON.stringify(researchProof, null, 2));
  assert.deepEqual(errors, []);
  console.log("PASS: Jev review states remain distinct and advisory; source checks distinguish supported, contradicted, not shown and missing-source claims, show escaped verbatim provider passages, and persist without another review. Diagnostics, Tasks, light/dark/black chat and settings, opaque sticky receipts and deterministic recovery checked.");
} catch (error) { if (app) await shot("failure.png").catch(() => {}); throw error; }
finally {
  if (app) await app.close(); if (server?.exitCode === null) { const stopped = once(server, "exit"); server.kill(); await stopped; } await provider.close(); temp.cleanup();
}
