// Genuine multi-message Gmail + local model validation. No mocked responses,
// mailbox mutations, cloud model, raw mail logs, or installed-profile writes.
// Run only after coordinating the fresh build and exclusive local model use:
// SPARK_LIVE_GOOGLE_READ=1 SPARK_PLAYWRIGHT_MODULE=<.../playwright/index.mjs>
// node scripts/live-mail-summary.mjs --run
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace, appWindow } from "../tests/helpers.mjs";

if (!process.argv.includes("--run")) {
  console.log("Prepared only. Coordinate the fresh build and local runtime before --run.");
  process.exit(0);
}
assert.equal(process.env.SPARK_LIVE_GOOGLE_READ, "1", "Explicit live Google read opt-in is required");
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Use the available bundled Playwright module");
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const endpoint = (process.env.SPARK_LIVE_LOCAL_AGENT_URL || "http://127.0.0.1:8080/v1").replace(/\/$/, "");
const address = new URL(endpoint);
assert.ok(address.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(address.hostname) && !address.username && !address.password, "Only the loopback model is permitted");

const zone = "Europe/Prague";
const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const parts = timestamp => Object.fromEntries(formatter.formatToParts(timestamp).filter(item => item.type !== "literal").map(item => [item.type, Number(item.value)]));
function inPrague(year, month, day, hour) {
  const local = Date.UTC(year, month - 1, day, hour);
  let candidate = local;
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = parts(candidate), shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    candidate += local - shown;
  }
  return candidate;
}
const now = parts(Date.now()), lastMorning = new Date(Date.UTC(now.year, now.month - 1, now.day - (now.hour < 8 ? 1 : 0)));
const precedingDay = new Date(lastMorning.getTime() - 86400000);
const after = Number(process.env.SPARK_LIVE_MAIL_AFTER || Math.floor(inPrague(precedingDay.getUTCFullYear(), precedingDay.getUTCMonth() + 1, precedingDay.getUTCDate(), 20) / 1000));
const before = Number(process.env.SPARK_LIVE_MAIL_BEFORE || Math.floor(inPrague(lastMorning.getUTCFullYear(), lastMorning.getUTCMonth() + 1, lastMorning.getUTCDate(), 8) / 1000));
assert.ok(Number.isInteger(after) && Number.isInteger(before) && after > 0 && before > after && before - after <= 86400, "Choose a fixed overnight window of at most 24 hours");
const cap = 100, minimum = 10, roundCap = 20, secondsCap = 600;
const query = `after:${after} before:${before}`;
const prompt = `Can you check my emails overnight, from ${new Date(after * 1000).toISOString()} to ${new Date(before * 1000).toISOString()} (${zone}), and give me a useful summary?`;
const output = join(root, "tests", ".tmp", "live-mail-summary");
mkdirSync(output, { recursive: true });
const proofFile = join(output, `proof-${Date.now()}.json`);
const proof = { actualElectronMain: false, actualGoogleAPI: false, inferenceStarted: false, mockedResponses: false, loopbackOnly: true, semanticReviewerEnabled: false,
  buildId: readFileSync(join(root, process.env.SPARK_BUILD_DIR || ".next-handoff", "BUILD_ID"), "utf8").trim(),
  window: { after, before, zone }, limits: { messages: cap, minimumMessagesForPass: minimum, rounds: roundCap, seconds: secondsCap },
  semanticAccuracy: "Not independently scored; this check verifies real retrieval coverage, bounded progress, source citations and summary completion." };
const temp = tempWorkspace(), database = join(temp.path, "live.db"), profile = join(temp.path, "profile");
const installedDb = process.env.SPARK_LIVE_SOURCE_DB || join(process.env.APPDATA, "spark-chat", "spark-chat.db");
const sourceRows = () => {
  const source = new DatabaseSync(installedDb, { readOnly: true });
  try { return source.prepare("SELECT key,value FROM settings WHERE key='google_workspace.v1' OR key LIKE 'google_workspace.v1.credential.%' ORDER BY key").all(); }
  finally { source.close(); }
};
let app, original, encryptedKey, stage = "prepare-isolated-profile", conversationId;
try {
  original = sourceRows();
  const settings = JSON.parse(original.find(row => row.key === "google_workspace.v1")?.value || "{}");
  assert.equal(settings.accounts?.length, 1, "Select a source profile containing one authorized account");
  assert.equal(settings.accounts[0].status, "connected");
  // The copied account starts with no grants; the real UI grants only Spark/Gmail.
  const isolated = structuredClone(settings);
  isolated.accounts[0].grants = [];
  const seeded = new DatabaseSync(database);
  seeded.exec("CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)");
  for (const row of original) seeded.prepare("INSERT INTO settings VALUES (?,?)").run(row.key, row.key === "google_workspace.v1" ? JSON.stringify(isolated) : row.value);
  seeded.close();
  encryptedKey = JSON.parse(readFileSync(join(dirname(installedDb), "Local State"), "utf8")).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, "string", "Native encrypted profile key is required");
  mkdirSync(profile, { recursive: true }); mkdirSync(join(temp.path, "workspace"));
  writeFileSync(join(profile, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  writeFileSync(join(temp.path, "config.env"), "");
  stage = "local-model-metadata";
  const modelResponse = await fetch(`${endpoint}/models`, { signal: AbortSignal.timeout(10000) });
  assert.equal(modelResponse.ok, true, "Local model metadata must be available");
  const model = process.env.SPARK_LIVE_LOCAL_AGENT_MODEL || (await modelResponse.json()).data?.[0]?.id;
  assert.equal(typeof model, "string"); assert.ok(model.length);
  proof.model = model;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || ".next-handoff", SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: database, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: join(temp.path, "workspace"),
    OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(temp.path, "no-models"), AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false", SPARK_MCP_SERVERS: "",
    LLM_ENDPOINTS: "live_local", LLM_LIVE_LOCAL_URL: endpoint, LLM_LIVE_LOCAL_TYPE: "openai", LLM_LIVE_LOCAL_LABEL: "Actual local Gmail summary",
    LLM_LIVE_LOCAL_CONTEXT_TOKENS: "32768", LLM_CONTEXT_TOKENS: "32768", LLM_MODEL: model, LLM_MAX_TOKENS: "4096", LLM_MAX_ROUNDS: String(roundCap),
    LLM_ENABLE_THINKING: "false", AGENT_MAX_RUN_SECONDS: String(secondsCap), SPARK_TASK_MAX_ROUNDS: "24" });
  const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
  stage = "launch-actual-electron";
  app = await _electron.launch({ executablePath: join(root, "node_modules", "electron", "dist", "electron.exe"), args: [join(root, "electron", "main.js")], cwd: profile, env, timeout: 60000 });
  proof.actualElectronMain = true;
  // 2026-12-19: not the redesign. electron/main.js opens a splash before the app window (createSplash, :670, then
  // createWindow, :677) and closes it once the app is shown, so firstWindow() handed back the splash, where no Settings
  // button ever appears. The app window is taken as every other script that starts the real shell takes it
  // (appWindow, tests/helpers.mjs:84). The cleanup below still asks for firstWindow(): by then the splash is closed.
  const page = await appWindow(app); page.setDefaultTimeout(30000);
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor();
  const api = (path, body) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Live app endpoint returned HTTP ${response.status}`);
    return response.json();
  }, { path, body });
  const harness = await api("/api/agent-settings");
  assert.equal(harness.settings.typeSafeEnabled, false); assert.equal(harness.typeSafeKeyConfigured, false);
  assert.equal(harness.settings.reducerEndpoint, "");
  assert.equal(harness.settings.maxRounds, roundCap);
  const summary = await api("/api/accounts");
  assert.equal(summary.configuration.secureStorageAvailable, true);
  stage = "explicit-isolated-gmail-grant";
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // 2026-12-19: the redesign of 3.3.0 split the section "Accounts and MCP" in two (app/SettingsNavigation.tsx:19-20):
  // the accounts are under "Google Workspace" (app/AgentSettings.tsx:399).
  await page.getByRole("button", { name: "Google Workspace", exact: true }).click();
  const accounts = page.getByRole("region", { name: "Google Workspace accounts", exact: true }), account = accounts.locator(".sp-account-card");
  await account.getByText("No bot can use this account yet.", { exact: true }).waitFor();
  await account.locator('input[id$="-spark-gmail"]').check();
  await account.getByRole("button", { name: "Save access", exact: true }).click();
  await accounts.getByRole("status").filter({ hasText: "Account access saved." }).waitFor();
  assert.deepEqual((await api("/api/accounts")).accounts[0].grants, [{ botId: "spark", services: ["gmail"] }]);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  proof.explicitIsolatedGrant = true;

  stage = "independent-real-google-pagination";
  proof.reference = await app.evaluate(async (_electron, options) => {
    const { createRequire, registerHooks } = process.getBuiltinModule("module"), { pathToFileURL } = process.getBuiltinModule("url"), { join } = process.getBuiltinModule("path"), { randomBytes, createHmac } = process.getBuiltinModule("crypto");
    const require = createRequire(join(options.root, "package.json"));
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) specifier = pathToFileURL(join(options.root, specifier.slice(2))).href;
      try { return nextResolve(specifier, context); }
      catch (error) { if (error.code !== "ERR_MODULE_NOT_FOUND" || (!specifier.startsWith(".") && !specifier.startsWith("file:"))) throw error; return nextResolve(specifier + ".ts", context); }
    } });
    const { createConversation } = require(join(options.root, "lib/storage/db.ts"));
    const { getBot } = require(join(options.root, "lib/team/bots.ts"));
    const { executeTool } = require(join(options.root, "lib/tools/tools.ts"));
    const { withGoogleRun, googleAccountsForBot } = require(join(options.root, "lib/integrations/googleWorkspacePolicy.ts"));
    const { googleApiRequest } = require(join(options.root, "lib/integrations/googleWorkspace.ts"));
    const conversation = createConversation("Independent live mailbox reference", "spark");
    const salt = randomBytes(32), hash = value => createHmac("sha256", salt).update(value).digest("hex");
    return withGoogleRun(conversation.id, "spark", async () => {
      const granted = googleAccountsForBot();
      if (granted.length !== 1 || !granted[0].services.includes("gmail")) throw new Error("Explicit Gmail grant is unavailable");
      const rows = [], pages = []; let next = null;
      do {
        const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
        url.searchParams.set("q", options.query); url.searchParams.set("maxResults", String(Math.min(20, options.cap - rows.length)));
        url.searchParams.set("fields", "messages(id,threadId),nextPageToken"); if (next) url.searchParams.set("pageToken", next);
        const response = await googleApiRequest(granted[0].id, url.toString());
        if (!response.ok) throw new Error(`Real Gmail reference returned HTTP ${response.status}`);
        const data = await response.json(), incoming = data.messages || [];
        pages.push({ returned: incoming.length, hasMore: Boolean(data.nextPageToken) });
        rows.push(...incoming); next = data.nextPageToken || null;
        if (pages.length > 5 || (!incoming.length && next)) throw new Error("Reference pagination made no progress");
      } while (next && rows.length < options.cap);
      globalThis.__liveMailReference = { rows, query: options.query, hasMore: Boolean(next), hash };
      let productionPagination = null;
      if (rows.length >= options.minimum && !next) {
        const pageRows = [], pageProof = [], visitedTokens = new Set(), categoryCounts = {};
        let cursor;
        do {
          if (cursor) {
            if (visitedTokens.has(cursor)) throw new Error("Production Gmail pagination repeated a cursor");
            visitedTokens.add(cursor);
          }
          const outcome = await executeTool("gmail_search", { account_id: granted[0].id, time_min: new Date(options.after * 1000).toISOString(),
            time_max: new Date(options.before * 1000).toISOString(), limit: 5, ...(cursor ? { page_token: cursor } : {}) },
            { conversationId: conversation.id, bot: getBot("spark") });
          const result = outcome.result?.data;
          if (!Array.isArray(result?.messages)) throw new Error("Production Gmail search returned no structured metadata");
          const prior = new Set(pageRows.map(row => row.id));
          const incoming = result.messages;
          if (incoming.some(row => prior.has(row.id))) throw new Error("Production Gmail pages repeated a message");
          for (const row of incoming) for (const category of row.categories || []) if (["personal", "social", "promotions", "updates", "forums"].includes(category)) categoryCounts[category] = (categoryCounts[category] || 0) + 1;
          pageRows.push(...incoming);
          pageProof.push({ returned: incoming.length, usedCursor: Boolean(cursor), hasMore: Boolean(result.nextPageToken), searchComplete: result.searchComplete === true });
          cursor = result.nextPageToken || undefined;
          if (pageProof.length > 20 || (!incoming.length && cursor)) throw new Error("Production Gmail pagination made no progress");
        } while (cursor && pageRows.length < options.cap);
        const referenceIds = new Set(rows.map(row => row.id)), actualIds = new Set(pageRows.map(row => row.id));
        productionPagination = { pageSize: 5, pages: pageProof, uniqueMessages: actualIds.size, duplicateMessages: pageRows.length - actualIds.size,
          matchesReference: actualIds.size === referenceIds.size && [...actualIds].every(id => referenceIds.has(id)),
          hasMore: Boolean(cursor), categoryCounts, messageHashes: pageRows.map(row => hash(row.id)) };
        if (!productionPagination.matchesReference || productionPagination.hasMore || productionPagination.duplicateMessages) throw new Error("Production Gmail pagination did not match the independent full cohort");
      }
      return { messages: rows.length, uniqueMessages: new Set(rows.map(row => row.id)).size, threads: new Set(rows.map(row => row.threadId)).size,
        hasMore: Boolean(next), pages, messageHashes: rows.map(row => hash(row.id)), productionPagination };
    });
  }, { root, query, cap, minimum, after, before });
  assert.equal(proof.reference.messages, proof.reference.uniqueMessages);
  if (proof.reference.messages < minimum || proof.reference.hasMore) {
    proof.inconclusive = proof.reference.hasMore ? "Overnight window exceeds the 100-message validation safety limit" : "Fixed overnight window has fewer than ten real messages";
    throw new Error("Live cohort is outside the declared validation bounds");
  }
  assert.equal(proof.reference.productionPagination.matchesReference, true);
  assert.ok(proof.reference.productionPagination.pages.length >= 2, "Production tool pagination must be exercised over multiple actual pages");
  proof.actualGoogleAPI = true;
  const created = await api("/api/conversations", { title: "Actual overnight Gmail summary validation", bot_id: "spark" });
  conversationId = created.conversation.id;
  stage = "real-local-agent-summary";
  proof.inferenceStarted = true;
  console.log(`LIVE_MAIL starting actual local summary; referenceMessages=${proof.reference.messages}; referencePages=${proof.reference.pages.length}`);
  const started = Date.now();
  const status = await page.evaluate(async ({ conversationId, model, prompt, secondsCap }) => {
    const response = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout((secondsCap + 30) * 1000),
      body: JSON.stringify({ conversationId, endpoint: "live_local", model, keepCurrentBot: true, message: { content: prompt } }) });
    // The actual response and private tool payloads remain inside this profile.
    const reader = response.body?.getReader(); if (reader) for (;;) { if ((await reader.read()).done) break; }
    return response.status;
  }, { conversationId, model, prompt, secondsCap });
  proof.elapsedSeconds = Math.round((Date.now() - started) / 1000);
  assert.equal(status, 200);
  stage = "verify-real-tool-evidence";
  proof.agent = await app.evaluate((_electron, id) => {
    const db = globalThis.sparkChatDb, reference = globalThis.__liveMailReference;
    const run = db.prepare("SELECT id,status,stats FROM runs WHERE conversation_id=? ORDER BY started DESC LIMIT 1").get(id);
    const messages = db.prepare("SELECT role,name,state,content,tool_calls,tool_call_id FROM messages WHERE run_id=? ORDER BY rowid").all(run.id);
    const parse = value => { try { return JSON.parse(String(value).replace(/^@@obs:[A-Za-z0-9_]+@@\n/, "")); } catch { return null; } };
    const calls = messages.flatMap(row => parse(row.tool_calls) || []), args = new Map(calls.map(call => [call.id, parse(call.function?.arguments) || {}]));
    const tools = messages.filter(row => row.role === "tool"), successes = tools.filter(row => row.state === "done");
    const searches = successes.filter(row => row.name === "gmail_search"), bodyResults = successes.filter(row => ["gmail_read_messages", "gmail_read_thread"].includes(row.name));
    const data = row => { const result = parse(row.content); return result?.data || result || {}; };
    const observed = new Set(), observedThreads = new Set(), bodyIds = new Set(), batchBodyIds = new Set(), bodyThreads = new Set();
    const searchPages = [], signatures = new Set(); let duplicateSearchCalls = 0, noNewResults = 0;
    for (const row of searches) {
      const parameters = args.get(row.tool_call_id) || {}, signature = JSON.stringify([String(parameters.query || "").trim(), parameters.time_min || "", parameters.time_max || "", parameters.page_token || ""]);
      if (signatures.has(signature)) duplicateSearchCalls++; signatures.add(signature);
      const result = data(row); let added = 0;
      for (const item of result.messages || []) { if (!observed.has(item.id)) added++; observed.add(item.id); observedThreads.add(item.threadId); }
      if (!added && (result.messages || []).length) noNewResults++;
      const dateFilters = [...String(parameters.query || "").matchAll(/\b(after|before|newer_than|older_than):([0-9TZ:+.\/-]+[dhmy]?)/gi)].map(match => ({ kind: match[1].toLowerCase(), value: match[2] }));
      const resolvedDateFilters = [...String(result.query || "").matchAll(/\b(after|before|newer_than|older_than):([0-9TZ:+.\/-]+[dhmy]?)/gi)].map(match => ({ kind: match[1].toLowerCase(), value: match[2] }));
      const safeDate = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : null;
      searchPages.push({ returned: (result.messages || []).length, added, usedCursor: Boolean(parameters.page_token), hasMore: Boolean(result.nextPageToken || result.hasMore), dateFilters,
        resolvedDateFilters, resolvedWindow: { start: safeDate(result.timeWindow?.start), end: safeDate(result.timeWindow?.end) },
        timeMin: safeDate(parameters.time_min), timeMax: safeDate(parameters.time_max),
        inboxOnly: /(?:^|\s)in:inbox(?:\s|$)/i.test(parameters.query || ""), unreadOnly: /(?:^|\s)is:unread(?:\s|$)/i.test(parameters.query || ""),
        parsedMessagesArray: Array.isArray(result.messages), extraQueryFilters: String(parameters.query || "").trim().split(/\s+/).filter(Boolean).length - dateFilters.length });
    }
    for (const row of bodyResults) for (const item of data(row).messages || []) if (typeof item.text === "string" && item.text.length) {
      bodyIds.add(item.id); bodyThreads.add(item.threadId);
      if (row.name === "gmail_read_messages") batchBodyIds.add(item.id);
    }
    const answer = messages.filter(row => row.role === "assistant" && !row.tool_calls && row.content.trim()).at(-1)?.content.trim() || "";
    const referenceIds = new Set(reference.rows.map(row => row.id)), matched = [...observed].filter(item => referenceIds.has(item));
    const citations = [...answer.matchAll(/https:\/\/mail\.google\.com\/[^\s<>\)\]]+/g)].map(match => { try { return decodeURIComponent(new URL(match[0]).hash.split("/").at(-1)); } catch { return ""; } });
    const linkShapes = { canonicalMail: 0, gmailAlias: 0, other: 0, mailFragmentAll: 0, mailFragmentInbox: 0, mailFragmentOther: 0 };
    for (const match of answer.matchAll(/https?:\/\/[^\s<>\)\]]+/g)) try {
      const url = new URL(match[0]);
      if (url.hostname === "mail.google.com") {
        linkShapes.canonicalMail++;
        if (/^#all\//.test(url.hash)) linkShapes.mailFragmentAll++;
        else if (/^#inbox\//.test(url.hash)) linkShapes.mailFragmentInbox++;
        else linkShapes.mailFragmentOther++;
      } else if (["gmail.com", "www.gmail.com"].includes(url.hostname)) linkShapes.gmailAlias++;
      else linkShapes.other++;
    } catch { /* Only structural counts are retained; never raw URLs. */ }
    const usages = db.prepare("SELECT purpose,endpoint,prompt_tokens,completion_tokens FROM task_usage WHERE run_id=?").all(run.id);
    const task = db.prepare("SELECT t.round_limit,t.rounds_used FROM agent_tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.run_id=?").get(run.id);
    const stats = parse(run.stats) || {};
    return { runId: run.id, status: run.status, rounds: stats.rounds, toolCalls: stats.toolCalls, promptTokens: stats.promptTokens, completionTokens: stats.completionTokens,
      tools: tools.map(row => ({ name: row.name, state: row.state })), searchPages, duplicateSearchCalls, repeatedSearchesWithoutNewResults: noNewResults,
      uniqueMessages: observed.size, uniqueThreads: observedThreads.size, matchedReferenceMessages: matched.length,
      unexpectedMessages: [...observed].filter(item => !referenceIds.has(item)).length, messageHashes: [...observed].map(item => reference.hash(item)),
      bodyMessages: bodyIds.size, bodyMessagesWithinSearch: [...bodyIds].every(item => observed.has(item)), bodyToolCalls: bodyResults.length,
      batchBodiesWithinSearch: [...batchBodyIds].every(item => observed.has(item)), bodyThreadsWithinSearch: [...bodyThreads].every(item => observedThreads.has(item)),
      summaryCharacters: answer.length, summaryHash: reference.hash(answer), gmailLinkCount: citations.length, linkShapes, genuineSourceCitations: citations.filter(item => observedThreads.has(item) || observed.has(item)).length,
      claimsNoMailTools: /(?:no|not have|don't have|cannot access|can't access).{0,45}(?:gmail|email|mail).{0,25}(?:tools?|access|connection)|(?:no|not have|don't have).{0,25}MCP/is.test(answer),
      summaryMentionsPartialCoverage: /partial|limited|first\s+20|up to\s+20|more (?:messages|emails)|not all|only.{0,15}(?:review|checked|messages)|not exhaustive/i.test(answer),
      usage: { requests: usages.length, localOnly: usages.length > 0 && usages.every(row => row.endpoint === "live_local"), semanticReviewRequests: usages.filter(row => row.purpose === "semantic_review").length },
      task: { roundLimit: task?.round_limit, roundsUsed: task?.rounds_used }, semanticReviews: db.prepare("SELECT count(*) AS n FROM judgments WHERE run_id=?").get(run.id).n };
  }, conversationId);
  proof.receipt = await page.evaluate(async runId => {
    const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/receipt`);
    if (!response.ok) throw new Error("Actual completed receipt is unavailable");
    const { receipt } = await response.json();
    return { status: receipt.status, rounds: receipt.stats?.rounds, toolCalls: receipt.stats?.toolCalls,
      roundLimit: receipt.task?.roundLimit, roundsUsed: receipt.task?.roundsUsed, roundsRemaining: receipt.task?.roundsRemaining,
      semanticReviewPresent: Boolean(receipt.semanticReview) };
  }, proof.agent.runId);
  stage = "real-run-ui-collapse";
  await page.reload();
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.locator(".sp-turn").waitFor();
  const history = page.locator('details[aria-label="Run activity"]');
  proof.ui = { historySections: await history.count(), visibleFinalResponses: await page.locator(".sp-bot-response > .sp-reply:visible").count() };
  if (proof.ui.historySections) {
    proof.ui.historyCollapsedByDefault = await history.first().evaluate(element => !element.open);
    await history.first().locator("summary").click();
    proof.ui.historyOpensOnRequest = await history.first().evaluate(element => element.open && element.querySelectorAll("li").length > 0);
    await history.first().locator("summary").click();
    assert.equal(proof.ui.historyCollapsedByDefault, true); assert.equal(proof.ui.historyOpensOnRequest, true);
  }
  // Keep private screen/mail content out of screenshots and exported proof.
  stage = "assert-real-summary";
  const checked = proof.agent;
  assert.equal(checked.status, "completed", "Actual agent must finish a summary, not exhaust its rounds or stop at a plan");
  assert.ok(checked.rounds <= roundCap);
  assert.ok(checked.uniqueMessages >= minimum && checked.uniqueMessages <= cap);
  assert.equal(checked.matchedReferenceMessages, proof.reference.messages, "Actual search must cover the independent bounded cohort");
  assert.equal(checked.unexpectedMessages, 0, "Agent must use the fixed time window");
  assert.ok(checked.bodyMessages > 0, "A useful live check must include actual selected message content");
  assert.equal(checked.batchBodiesWithinSearch, true);
  assert.equal(checked.bodyThreadsWithinSearch, true);
  assert.ok(checked.bodyMessages <= proof.reference.messages + 60 && checked.bodyToolCalls <= Math.ceil(proof.reference.messages / 10) + 3, "Body retrieval must stay batched or selective rather than one call per message");
  assert.equal(checked.duplicateSearchCalls, 0);
  assert.equal(checked.repeatedSearchesWithoutNewResults, 0);
  assert.ok(checked.summaryCharacters >= 120 && checked.genuineSourceCitations > 0, "Final response needs a substantive summary supported by actual returned mail links");
  assert.equal(checked.claimsNoMailTools, false);
  if (proof.reference.hasMore) assert.equal(checked.summaryMentionsPartialCoverage, true, "A capped cohort must not be presented as the entire window");
  assert.equal(checked.usage.localOnly, true);
  assert.equal(checked.usage.semanticReviewRequests, 0); assert.equal(checked.semanticReviews, 0);
  assert.ok(checked.task.roundsUsed <= checked.task.roundLimit);
  const allowed = new Set(["google_list_accounts", "gmail_search", "gmail_read_messages", "gmail_read_thread", "update_plan", "set_task_contract", "verify_task", "obs_recall", "obs_search"]);
  assert.ok(checked.tools.every(tool => allowed.has(tool.name)), "The mail task must not run unrelated tools or writes");
  proof.passed = true;
} catch (error) {
  proof.passed = false; proof.failedStage = stage;
  // Error messages can contain a tool result or account identity. Store only type.
  proof.errorType = error instanceof assert.AssertionError ? "AssertionError" : error?.name || "Error";
  console.error(`LIVE_MAIL_FAILED stage=${stage} type=${proof.errorType}`);
  process.exitCode = 1;
} finally {
  if (app) {
    // Abort only a still-running test conversation before closing its own app.
    if (conversationId) try { await app.evaluate((_electron, id) => {
      const rows = globalThis.sparkChatDb?.prepare("SELECT id FROM runs WHERE conversation_id=? AND status='running'").all(id) || [];
      return rows.map(row => row.id);
    }, conversationId).then(async ids => {
      const page = await app.firstWindow();
      for (const id of ids) await page.evaluate(async runId => { await fetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" }); }, id);
    }); } catch { proof.cleanupRunStopUnavailable = true; }
    await app.close().catch(() => { proof.cleanupAppCloseFailed = true; });
  }
  if (original && encryptedKey) try {
    proof.installedProfileUnchanged = JSON.stringify(sourceRows()) === JSON.stringify(original) && JSON.parse(readFileSync(join(dirname(installedDb), "Local State"), "utf8")).os_crypt?.encrypted_key === encryptedKey;
    if (!proof.installedProfileUnchanged) { proof.passed = false; process.exitCode = 1; }
  } catch { proof.installedProfileUnchanged = "unverified"; proof.passed = false; process.exitCode = 1; }
  // This removes only the verified helper-created directory, including copied
  // credentials and private run history. Never revoke/disconnect the real token.
  try { temp.cleanup(); proof.privateTemporaryProfileRemoved = true; }
  catch { proof.privateTemporaryProfileRemoved = false; proof.passed = false; process.exitCode = 1; }
  writeFileSync(proofFile, JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ passed: proof.passed, failedStage: proof.failedStage, referenceMessages: proof.reference?.messages, observedMessages: proof.agent?.uniqueMessages,
    bodyMessages: proof.agent?.bodyMessages, rounds: proof.agent?.rounds, tools: proof.agent?.toolCalls, elapsedSeconds: proof.elapsedSeconds, proofFile }));
}
