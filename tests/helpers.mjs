import { cpSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createServer } from "node:http";
// Tests put junctions in their workspaces, some into another test's workspace. On Electron's Node, rmSync({ recursive })
// would empty that other workspace while its test is still running (lib/platform/removeTree.ts).
import { removeTreeSync } from "../lib/platform/removeTree.ts";

const PREFIX = "spark-harness-test-";
const DAY = 24 * 60 * 60 * 1000;
let swept = false;

/**
 * A test killed mid-run never reaches its own cleanup, and its workspace stays. One interrupted suite leaves a
 * few; months of them left 51 MB in 42 directories, the oldest from September. Each run sweeps what is older
 * than a day - never the directories of a run in progress, which is what makes this safe beside a parallel run.
 * A locked directory is skipped rather than failing the suite that happened to go first.
 */
function sweepStale(base) {
  if (swept) return;
  swept = true;
  const stale = Date.now() - DAY;
  try {
    for (const entry of readdirSync(base)) {
      if (!entry.startsWith(PREFIX)) continue;
      const path = join(base, entry);
      try { if (statSync(path).mtimeMs < stale) removeTreeSync(path, { force: true }); } catch { /* In use or locked: the next run tries again. */ }
    }
  } catch { /* No .tmp yet. */ }
}

export function tempWorkspace() {
  const base = resolve(fileURLToPath(new URL("./.tmp/", import.meta.url)));
  mkdirSync(base, { recursive: true });
  sweepStale(base);
  const path = mkdtempSync(join(base, PREFIX));
  return { path, cleanup() {
    const rel = relative(base, resolve(path));
    // Still a hard error: deleting the wrong path is a bug, not a condition.
    if (!rel.startsWith(PREFIX) || rel.includes("..") || isAbsolute(rel)) throw new Error("Unsafe test cleanup path.");
    // A folder Windows will not release is a condition, and it was failing checks that had already finished.
    // Electron keeps a handle on its cache journal for a moment after it exits, and the throw from here
    // replaced the result of everything the check had just proved - ui-desktop-feedback went red on a run
    // whose own PASS line is in the log above the stack. Left for sweepStale, which takes it a day later and
    // already ignores the same refusal.
    try { removeTreeSync(path, { force: true, maxRetries: 30, retryDelay: 150 }); }
    catch (error) { console.warn(`Left ${rel} behind: ${error.code || error.message}`); }
  } };
}

/**
 * The working folder for an `_electron.launch`: `path` made absolute and created if it is missing. Chromium that
 * cannot reach %APPDATA% (inside an agent's sandbox) puts per-user data under its working folder, and launched from
 * the repository root it left a Microsoft folder and garbage-named ones there (audit 2026-10-21, item 39). Pass the
 * run's own profile folder, the one scripts/ui-shell.cjs moves into anyway, so nothing new appears in a workspace
 * the check lists. tests/repo-hygiene.test.mjs fails a launch whose cwd is not a folder of its own run.
 */
export function launchFolder(path) {
  const folder = resolve(path);
  mkdirSync(folder, { recursive: true });
  return folder;
}

/**
 * The folder a check launches Fixer from. Fixer (the portable mode) starts without any SPARK_* variable of the
 * process that launched it (electron/portable-mode.js), SPARK_BUILD_DIR among them, so it finds its build only as
 * `.next` beside `electron/`, and a release stage keeps its build under another name. The folder holds copies of what
 * the shell reads beside itself (its own source, the icons, the bundled extension, the version) and `.next` as a
 * link to `build` of `stage`: the same build the Relay leg of the check runs, so both legs prove one bundle. Make it
 * inside the run's temporary folder; the link is removed as a link with it (lib/platform/removeTree.ts).
 */
export function fixerRuntime(stage, build, folder) {
  mkdirSync(folder, { recursive: true });
  for (const name of ["electron", "build", "extensions"]) cpSync(join(stage, name), join(folder, name), { recursive: true });
  cpSync(join(stage, "package.json"), join(folder, "package.json"));
  symlinkSync(resolve(stage, build), join(folder, ".next"), process.platform === "win32" ? "junction" : "dir");
  return folder;
}

/**
 * The app window, not the splash. `electron/main.js` opens a splash first and closes it once the app window is
 * ready, so `firstWindow()` hands back a window that is about to disappear. The app window is the one on http.
 */
export async function appWindow(electronApp, timeout = 60000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const page of electronApp.windows()) if (!page.isClosed() && page.url().startsWith("http")) return page;
    if (Date.now() >= deadline) throw new Error("the app window did not open");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export async function fakeProvider(handler, { metadata = false } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      // Decode across TCP chunks, which may split a multibyte character in a model's history.
      request.setEncoding("utf8");
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = text ? JSON.parse(text) : {};
      if (!metadata && (/\/(props|models)$/.test(request.url) || /\/api\/(show|ps)$/.test(request.url))) {
        response.writeHead(404); response.end("Metadata unavailable"); return;
      }
      requests.push(body);
      await handler(body, response, requests.length, request);
    } catch (error) { if (!response.headersSent) response.writeHead(500); response.end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests,
    async close() {
      // Stop accepting connections first, then close active ones: otherwise a
      // late connection can arrive between these calls and stall test teardown.
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    } };
}

export function reply(response, { content = "", calls = [], thinking = "", finish = calls.length ? "tool_calls" : "stop" } = {}) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const delta = { ...(content ? { content } : {}), ...(thinking ? { reasoning_content: thinking } : {}),
    ...(calls.length ? { tool_calls: calls.map((call, index) => ({ index, id: "call_0", type: "function", function: { name: call.name, arguments: typeof call.args === "string" ? call.args : JSON.stringify(call.args) } })) } : {}) };
  response.write(`data: ${JSON.stringify({ model: "actually-served", choices: [{ delta }] })}\r\n\r\n`);
  response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\r\n\r\ndata: [DONE]`);
}

const APP_NOTE = "[Note from the app, not a user request]\n";
/** The app's notes among a request's messages, as the model reads them: user messages under the app's label, without it. */
export const appNotes = messages => messages.filter(message => message.role === "user" && typeof message.content === "string" && message.content.startsWith(APP_NOTE))
  .map(message => message.content.slice(APP_NOTE.length));
/**
 * The app's own record of a recovery as a request carries it (lib/prompt/appRecords.ts): the note that holds the
 * recorded result of `name` (recover_output or recover_stream), the latest one, or undefined. Its text is the result's
 * JSON; no message of the request names the record as a tool.
 */
export function recoveryNote(messages, name) {
  const key = name === "recover_stream" ? "incompleteCallsExecuted" : "noActionExecuted";
  return appNotes(messages).filter(text => text.startsWith("{") && text.includes(`"${key}"`)).at(-1);
}

/**
 * A TypeSafe answer set for one request body. values: a number for a noul, an
 * option name or { choice, p } for a choice, or a raw answer object (with a
 * `type`) passed through unchanged for malformed-answer tests.
 */
export function jevAnswers(body, values = {}, model = "jev-test-version") {
  const pick = (options, option, p = 0.96) => {
    const rest = (1 - p) / Math.max(1, options.length - 1);
    const probabilities = Object.fromEntries(options.map(name => [name, name === option ? p : rest]));
    return { type: "choice", choice: option, probabilities, confidence: Math.max(0, Math.min(1, (3 * p - 1) / 2)) };
  };
  const answers = Object.fromEntries(Object.entries(body.questions).map(([id, question]) => {
    const value = values[id];
    if (value && typeof value === "object" && "type" in value) return [id, value];
    // A start-of-run question defaults to the answer that changes nothing, so a fixture opts in to the new behaviour
    // rather than inheriting it: no, this request has no checkable outcome; no, this is not someone else's work.
    if (question.type === "noul") return [id, { type: "noul", noul: value ?? (["unsupported_completion", "checkable_outcome"].includes(id) ? 0.02 : 0.98) }];
    const options = Object.keys(question.criteria);
    const fallback = id === "request_brief" ? "sufficient" : id === "addresses_request" ? "provides_outcome" : id === "route_specialist" ? "keep_current" : id.startsWith("source_claim_") ? "supported" : "met";
    return [id, pick(options, typeof value === "string" ? value : value?.choice ?? fallback, value?.p)];
  }));
  return { model, answers, usage: { input_tokens: 100, output_tokens: 5 } };
}

export function useProvider(url, extra = {}) {
  Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_DEFAULT_TEAM: "presets", LLM_ENDPOINTS: "test", LLM_TEST_URL: url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Test",
    LLM_MODEL: "test-model", LLM_MAX_TOKENS: "512", LLM_MAX_ROUNDS: "8", LLM_CONTEXT_TOKENS: "32768", AGENT_MAX_RUN_SECONDS: "60", OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", ...extra });
  delete process.env.REDUCER_ENDPOINT;
  delete process.env.REDUCER_MODEL;
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_BASE_URL;
  delete process.env.SPARK_CHAT_CONFIG_FILE;
  process.env.TYPESAFE_ENABLED = "false";
  // Off unless the caller asked for it. A scenario tuned to a particular catalog weight asks, because x_search now
  // ships only where it is configured (lib/tools/tools.ts) and its schema is 327 tokens of that weight.
  if (!("X_SEARCH_ENDPOINT" in extra)) delete process.env.X_SEARCH_ENDPOINT;
  if (!("X_SEARCH_MODEL" in extra)) delete process.env.X_SEARCH_MODEL;
}

/**
 * Rebuild one labelled review scenario (tests/fixtures/jev-eval.json) as the run
 * loop would have stored it: finished earlier runs of the conversation (`earlier`,
 * each with its request, tool calls and answer), the plain context messages, then
 * the reviewed run's request, one assistant row per tool call with its tool row,
 * the contract and the deterministic checks. `modules` carries the app modules so
 * this file stays free of database imports.
 */
export function buildReviewScenario({ db, beginRun }, scenario, workspace, endpoint = "test", model = "test-model") {
  const conv = db.createConversation(scenario.id);
  const addTools = (runId, tools, prefix) => (tools ?? []).forEach((tool, index) => {
    const callId = `${prefix}_${index + 1}`;
    const argumentsText = typeof tool.args === "string" ? tool.args : JSON.stringify(tool.args ?? {});
    db.addMessage(conv.id, "assistant", "", { runId, toolCalls: JSON.stringify([{ id: callId, type: "function", function: { name: tool.name, arguments: argumentsText } }]) });
    db.addMessage(conv.id, "tool", typeof tool.result === "string" ? tool.result : JSON.stringify(tool.result), { runId, toolCallId: callId, name: tool.name, state: tool.state ?? "done" });
  });
  (scenario.earlier ?? []).forEach((run, index) => {
    const earlier = beginRun(conv.id, workspace, endpoint, model);
    db.addMessage(conv.id, "user", run.request, { runId: earlier.run.id });
    addTools(earlier.run.id, run.tools, `earlier${index + 1}_call`);
    db.addMessage(conv.id, "assistant", run.answer, { runId: earlier.run.id });
    db.finishRun(earlier.run.id, "completed"); earlier.dispose();
  });
  for (const item of scenario.context ?? []) db.addMessage(conv.id, item.role, item.text);
  const entry = beginRun(conv.id, workspace, endpoint, model);
  db.addMessage(conv.id, "user", scenario.request, { runId: entry.run.id });
  addTools(entry.run.id, scenario.tools, "call");
  if (scenario.acceptance?.length || scenario.objective) {
    db.saveContract(conv.id, { objective: scenario.objective ?? scenario.request, scope: [], constraints: scenario.constraints ?? [], acceptance: scenario.acceptance ?? [], checks: [], decisions: [], risks: [], runId: entry.run.id, proposedBy: "agent" });
  }
  if (scenario.verification) {
    db.saveVerification(conv.id, { passed: scenario.verification.passed, checkedAt: Date.now(), results: scenario.verification.results.map(item => ({ check: { kind: item.kind ?? "command", target: item.target ?? "", description: item.description }, passed: item.passed, detail: item.detail ?? "", evidence: null })) });
  }
  return { conv, entry };
}

/**
 * The build a UI check runs against, refused when it predates the code.
 *
 * The scripts name five different default build directories between them - `.next`, `.next-preview`, `.next-check`,
 * `.next-handoff`, `.next-perimeter` - and a tree that has built several keeps the old ones. Run a check without
 * `SPARK_BUILD_DIR` and it quietly measures whichever of those it names, however old it is.
 *
 * That is not hypothetical. `ui-settings-footer` defaults to `.next-preview`; on the machine this was written on that
 * folder held a build from six days earlier, so the check counted 13 settings sections and passed while the source had
 * 14. A green against code that no longer exists is worse than a red, because it is believed.
 *
 * So the BUILD_ID is compared with the newest file the build is made from. `scripts/` and `tests/` are deliberately
 * not in that list: a check or a fixture changes without the bundle needing to.
 */
export function buildDirectory(root, fallback) {
  const chosen = process.env.SPARK_BUILD_DIR || fallback;
  const buildId = join(root, chosen, "BUILD_ID");
  let built;
  try { built = statSync(buildId).mtimeMs; }
  catch { throw new Error(`No build in ${chosen}. Run: SPARK_BUILD_DIR=${chosen} npm run build`); }
  let newest = 0, newestPath = "";
  const walk = path => {
    for (const item of readdirSync(path, { withFileTypes: true })) {
      if (item.name === "node_modules" || item.name.startsWith(".")) continue;
      const target = join(path, item.name);
      if (item.isDirectory()) { walk(target); continue; }
      const at = statSync(target).mtimeMs;
      if (at > newest) { newest = at; newestPath = target; }
    }
  };
  for (const source of ["app", "lib", "electron", "public"]) {
    try { walk(join(root, source)); } catch { /* A tree without one of these is fine. */ }
  }
  if (newest > built) {
    const minutes = Math.round((newest - built) / 60_000);
    throw new Error(`${chosen} was built before ${relative(root, newestPath)} changed (${minutes} minute${minutes === 1 ? "" : "s"} older). Run: SPARK_BUILD_DIR=${chosen} npm run build`);
  }
  return chosen;
}

/**
 * Converts a set_task_contract argument object written for the old contract format (acceptance + checks + coverage
 * indexes + finalReviews) into the current input (requirements with nested checks, reviews). Lets older fixtures keep
 * their content; new tests should write the current format directly.
 */
export function contractInput(old) {
  if (old.requirements) return old;
  const acceptance = old.acceptance ?? [];
  const coverage = old.coverage ?? acceptance.map((_, acceptanceIndex) => ({ acceptanceIndex, kind: 'artifact', checkIndexes: acceptanceIndex === 0 ? (old.checks ?? []).map((_c, i) => i) : [] }));
  return {
    objective: old.objective,
    requirements: acceptance.map((text, index) => {
      const entry = coverage.find(item => item.acceptanceIndex === index) ?? { kind: 'artifact', checkIndexes: [] };
      return { requirement: text, kind: entry.kind, checks: entry.checkIndexes.map(i => old.checks[i]), ...(entry.projectChecks?.length ? { projectChecks: entry.projectChecks } : {}) };
    }),
    ...(old.finalReviews?.length ? { reviews: old.finalReviews.map(review => ({ reviewer: review.botId, paths: review.paths })) } : {}),
  };
}
