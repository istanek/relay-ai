// Prompt-prefix stability replay.
//
// llama.cpp reuses its KV cache only for the longest common token prefix with
// the previous request in the same slot, and cloud prompt caches work the same
// way. This script drives a scripted multi-round agent run through the real
// chat route (app/api/chat/route.ts -> executeRun -> runChat) against an
// in-process fake provider, captures every chat request body exactly as sent,
// renders it the way a chat template would, and reports per request how much
// of it equals the previous request and what broke the prefix first.
//
// "llama" serves /props with a chat_template, so the app merges every system
// message into the first one (lib/models/messageOrder.ts) and the rendering follows
// the Qwen3-Coder-Next template: system text, then the tool block, then the
// history. "cloud" hides that metadata; its requests are rendered three ways
// (tools first like GLM/Kimi, system->tools->messages in place like OpenAI
// harmony, and all system messages hoisted like DeepSeek). Two layouts are
// simulated from the same captured requests: Tier 1 (per-round values frozen
// per run, step 2 of the speed plan) and the append-only design. Since step 4
// the app itself is append-only (a head per conversation, a run block before
// each request, notes appended to the history), so both simulations should
// equal "current" at large windows; a gap means a new volatile value in the
// head. The follow-up line shows how much of the previous run's last request
// the next run's first request reuses. Add --ctx=16384 for a small window.
// --switch-reasoning saves Off for the model in the model menu between the runs (lib/models/modelReasoning.ts) and reports
// each run's enable_thinking and whether the follow-up's head is byte-identical; the rendering here does not model
// what a chat template itself does with enable_thinking (its generation prompt).
//
// --thinking adds a thinking model on llama.cpp: every scripted reply streams reasoning, and a slot replay puts the
// previous prompt and the generated text in the server's cache, rendered by three kinds of thinking template (every turn
// shows its reasoning while the request thinks, like Laguna; every turn always, like Qwen3.8; only the turns after the
// last user message, like Qwen3). Each is run with reasoning_content not sent back (the app's default), sent back for the
// current run only (SPARK_REASONING_ECHO=run) and for every run the template keeps, earlier runs' within a bound ("all";
// lib/prompt/reasoningEcho.ts), for a full-attention model and for a hybrid model that resumes only from context checkpoints
// (--checkpoint-min-step 1024, which the app sets for hybrid and sliding-window models, and the default 8192). llama-server
// b10360 also saves a checkpoint a few tokens before the end of every prompt, so for a turn left out once the attention
// figure is the closer one. Warm: one slot keeps the conversation from request to request; every request after the first.
// Cold: the same requests, but each follow-up run starts on an empty slot the app does not see (another task cleared it
// and the RAM prompt cache did not keep its state, over --cache-ram; a server it did not start restarting), so its first
// request is processed from scratch. Seen: the same, but the
// app sees it (its own local server restarted with the app or reloaded before every follow-up) and sends no earlier run's
// reasoning then (lib/prompt/reasoningEcho.ts); only a variant that sends earlier reasoning changes. Prompts: the size of every
// request's prompt together, what a server without a prompt cache would process.
// --followups=N plays N follow-up runs instead of one (the later ones each read the script, run it and write a report),
// --reasoning-scale=X multiplies every reply's reasoning (0.4-1.8 KB at 1), --styles= picks the templates.
// --bounds=8,none,prev adds variants of "all" with another bound on earlier runs' reasoning: N KB, none (every earlier
// turn until the horizon moves), or the what-if that only the previous run's turns keep theirs where a follow-up starts
// (prev; the horizon moves then, which the app does not do). scripts/reasoning-long-run.mjs measures one long run.
//
//   node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/prefix-replay.mjs
//     [--endpoint=llama,cloud] [--ctx=32768,262144] [--clock=fixed,tick61] [--thinking] [--followups=1] [--reasoning-scale=1]
//     [--styles=preserve,all,turn] [--bounds=16,none,prev] [--no-cutoff] [--no-steer] [--no-followup] [--switch-reasoning] [--quiet]
//     [--snippets] [--json=<file under tests/.tmp/speed-design>]
//
// Nothing here touches a real profile: SPARK_CHAT_DB is :memory:, logging is
// off, the workspace and agent home are fresh folders under
// tests/.tmp/speed-design/ and are removed at the end.
//
// The scripted conversation, the fake provider, the clock, the template
// rendering and its MARKERS live in tests/prefixReplayKit.mjs, shared with tests.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, NOTES, STEER_MESSAGE, commonPrefix, firstRunSteps, installReplayClock, isCompactedMemory, laterFollowUp, render, scriptedProvider, slotReplay, text, withReasoning } from "../tests/prefixReplayKit.mjs";

// ---------------------------------------------------------------- fake clock
// Installed before any app module is imported. "fixed" runs at real speed from
// a fixed local time; "tick61" additionally jumps 61 s after every model
// response, as a slow model would, so a per-request clock would change every round.
const clock = installReplayClock();

// ---------------------------------------------------------------- arguments
const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const hit = argv.find(arg => arg === `--${name}` || arg.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : true;
};
const list = (value) => String(value).split(",").map(item => item.trim()).filter(Boolean);
const ENDPOINTS = list(option("endpoint", "llama,cloud"));
const CONTEXTS = list(option("ctx", "32768,262144")).map(Number);
const CLOCKS = list(option("clock", "fixed,tick61"));
const WITH_CUTOFF = !option("no-cutoff", false), WITH_STEER = !option("no-steer", false), WITH_FOLLOWUP = !option("no-followup", false);
const SWITCH_REASONING = Boolean(option("switch-reasoning", false));
const QUIET = Boolean(option("quiet", false)), SNIPPETS = Boolean(option("snippets", false)), THINKING = Boolean(option("thinking", false));
const FOLLOWUPS = WITH_FOLLOWUP ? Math.max(1, Math.floor(Number(option("followups", 1))) || 1) : 0;
const REASONING_SCALE = Math.max(0.1, Number(option("reasoning-scale", 1)) || 1);
const STYLES = list(option("styles", "preserve,all,turn")).filter(style => ["preserve", "all", "turn"].includes(style));
const BOUNDS = option("bounds", false) ? list(option("bounds", "")).filter(bound => bound === "prev" || bound === "none" || Number(bound) >= 0) : [];
const JSON_OUT = option("json", "");

const repo = resolve(fileURLToPath(new URL("../", import.meta.url)));
const scratch = join(repo, "tests", ".tmp", "speed-design");
mkdirSync(scratch, { recursive: true });
const insideScratch = (path) => { const rel = relative(scratch, resolve(path)); return rel && !rel.startsWith("..") && !isAbsolute(rel); };
if (JSON_OUT && !insideScratch(JSON_OUT)) throw new Error("--json must point inside tests/.tmp/speed-design/.");

// ---------------------------------------------------------------- isolation
for (const key of Object.keys(process.env)) if (/^LLM_|^REDUCER_|^TYPESAFE_|^X_SEARCH_|^SPARK_MCP_SERVERS$|^IMAGE_GENERATOR_|^SPARK_CHAT_CONFIG_FILE$/.test(key)) delete process.env[key];
Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", SPARK_LOG_DIR: "", SPARK_DEFAULT_TEAM: "presets", AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false", OLLAMA_LAN_DISCOVERY: "false" });

const { useProvider } = await import("../tests/helpers.mjs");
const { closeDb, createConversation, getAgentState, listMessages, listRuns, saveReasoningFrom } = await import("../lib/storage/db.ts");
const { activeRun } = await import("../lib/agent/runs.ts");
const { queueMessage } = await import("../lib/agent/steering.ts");
const { systemMessagesFirst } = await import("../lib/models/messageOrder.ts");
const { sseData } = await import("../lib/platform/sse.ts");
const { saveUiPreferences } = await import("../lib/storage/uiPreferences.ts");
const { POST: chat } = await import("../app/api/chat/route.ts");

// ---------------------------------------------------------------- divergence analysis
const keyOf = (message) => message.tool_call_id ? `tool:${message.tool_call_id}` : message.tool_calls ? `call:${message.tool_calls.map(item => item.id).join(",")}` : `${message.role}:${text(message.content).slice(0, 300)}`;
function cause(current, previous, position) {
  if (!previous) return "first request (cold)";
  if (position >= previous.buffer.length) return "append-only (whole previous prompt reused)";
  const segment = current.segments.find(item => position >= item.start && position < item.start + item.bytes) ?? current.segments.at(-1);
  const before = previous.segments.find(item => position >= item.start && position < item.start + item.bytes);
  if (segment.tools) return current.segments.some(item => item.tools && item.bytes > 20) ? "tool catalog changed" : "tool catalog withheld (closing turn)";
  if (segment.system) return segment.label;
  const index = segment.index, now = current.messages[index], then = previous.messages[index];
  if (!then) return "append (new messages)";
  if (isCompactedMemory(now) || isCompactedMemory(then)) return `compaction step: compacted memory at msg[${index}]`;
  if ((then.role === "system" && now.role !== "system") || (before && isNote(previous.messages[before.index]))) return "append (previous trailing note replaced by new messages)";
  if (keyOf(now) !== keyOf(then)) {
    const later = previous.messages.findIndex((message, k) => k > index && keyOf(message) === keyOf(now));
    if (later > index) return `dropped history (${later - index} message(s) compacted away at msg[${index}])`;
    return `history changed at msg[${index}] (${now.role})`;
  }
  if (now.role === "tool") {
    const a = text(now.content), b = text(then.content);
    if (a.startsWith("[observation ") && !b.startsWith("[observation ")) return `packed observation at msg[${index}] (${now.name})`;
    return `tool result re-projected at msg[${index}] (${now.name})`;
  }
  if (now.role === "assistant" && JSON.stringify(now.tool_calls) !== JSON.stringify(then.tool_calls)) return `historical arguments projected at msg[${index}] (${now.tool_calls?.map(item => item.function.name).join(",")})`;
  return `${segment.label} changed`;
}
const isNote = (message) => Boolean(message) && (message.role === "system" || text(message.content).startsWith("[runtime note"));
/** Every source of change, not only the first: a changed or newly added system
 * region, the tool catalog, a rewritten history message, or dropped history.
 * `invalidates` is what that change alone would force the server to re-process
 * (all bytes from its position to the end of the request). */
function segmentKey(segment, messages) {
  if (segment.tools) return "tools";
  const message = messages[segment.index];
  const where = segment.index === 0 ? "head" : isNote(message) ? "tail" : isCompactedMemory(message) ? "memory" : keyOf(message);
  if (segment.system) return `${where}|${segment.label.replace(/^(msg\[\d+\] )?system: /, "")}`;
  return `${where}|${segment.label.replace(/^msg\[\d+\] /, "").replace(/ -> .*/, "")}`;
}
function sources(current, previous) {
  if (!previous) return [];
  const before = new Map(previous.segments.map(segment => [segmentKey(segment, previous.messages), segment]));
  const seen = new Set(), found = [];
  for (const segment of current.segments) {
    const key = segmentKey(segment, current.messages); seen.add(key);
    const old = before.get(key);
    // Region boundaries own the "\n\n" separator in front of the next region, so compare without trailing whitespace.
    if (old && old.text.trimEnd() === segment.text.trimEnd()) continue;
    if (key.startsWith("tail|")) continue; // the trailing note is re-sent at the end on every request by design
    const message = current.messages[segment.index];
    let source;
    if (segment.tools) source = segment.bytes > 40 ? "tool catalog changed" : "tool catalog withheld (closing turn)";
    else if (segment.system) {
      source = `${old ? "" : "added: "}${segment.label.replace(/^msg\[\d+\] /, "")}`;
    } else if (isCompactedMemory(message)) source = old ? "compacted memory rewritten (compaction step)" : "compacted memory added (compaction step)";
    else if (!old) continue; // a new message (append)
    else if (message?.role === "tool") source = text(message.content).startsWith("[observation ") ? `ObservationPack: packed ${message.name} result` : `tool result re-projected (${message.name})`;
    else if (message?.role === "assistant") source = `historical ${message.tool_calls?.map(item => item.function.name).join(",")} arguments projected`;
    else source = `${segment.label.replace(/^msg\[\d+\] /, "")} changed`;
    found.push({ source, at: segment.start, invalidates: current.buffer.length - segment.start });
  }
  const dropped = previous.segments.filter(segment => !segment.system && !segment.tools && segment.index > 0 && !isNote(previous.messages[segment.index]) && !seen.has(segmentKey(segment, previous.messages)));
  if (dropped.length) {
    const at = Math.min(current.buffer.length, Math.min(...dropped.map(segment => segment.start)));
    found.push({ source: `dropped history (${new Set(dropped.map(segment => segment.index)).size} message(s) compacted away)`, at, invalidates: current.buffer.length - at });
  }
  const merged = new Map();
  for (const item of found) { const known = merged.get(item.source); if (!known || item.at < known.at) merged.set(item.source, item); }
  return [...merged.values()].sort((a, b) => a.at - b.at);
}
const snippet = (buffer, position) => JSON.stringify(buffer.subarray(Math.max(0, position - 24), position + 24).toString("utf8")).slice(0, 80);

// ---------------------------------------------------------------- design simulation
// Moves volatile facts out of the stable head into a transient note at the very
// end (user role where the server hoists system messages to the front), keeps
// the memory snapshot frozen per conversation, puts compacted memory as the
// first history message, keeps the tool catalog on every request, and at a
// large window keeps observations in full (no ObservationPack rewrite).
// The texts as lib/prompt/prompts.ts, lib/agent/outputBudget.ts, lib/team/taskCoordinator.ts and
// lib/prompt/assembly.ts write them since the run-start snapshot (Tier 1); the X
// allowance is static text now and its count travels in x_search results.
const CLOCK = /Today is (\d{4}-\d{2}-\d{2}); this run started at (\d{2}:\d{2}) local time\./;
const PLAN = /\n\n(?:Plan at the start of this run \(later update_plan calls supersede it\)|Current plan \(stored task state\)):\n(\[[^\n]*\])/;
const VOLATILE = [
  { re: CLOCK, head: "The date and run start time are in the runtime note at the end.", tail: m => `Run started: ${m[1]} ${m[2]}.` },
  { re: /Response budget: ([\d,]+) tokens total(, shared by[\s\S]*?Aim for no more than about )([\d,]+)( characters)/, head: "Response budget: the limit in the runtime note, tokens total$2the character guide in the runtime note$4", tail: m => `This response may use up to ${m[1]} tokens (about ${m[3]} characters of JSON arguments per mutation).` },
  { re: /\n\nServer-owned task state: (\{[^\n]*?\})\. /, head: "\n\nServer-owned task state: see the runtime note. ", tail: m => `Server-owned task state: ${m[1]}.` },
  { re: /\n\nTask contract \(agent-proposed interpretation; the user's request remains authoritative\):\n(\{[^\n]*\})/, head: "", tail: m => `Task contract (agent-proposed interpretation; the user's request remains authoritative): ${m[1]}` },
  { re: PLAN, head: "", tail: m => `Plan: ${m[1]}` },
];
const SNAPSHOT = /\n\nHistorical memory snapshot[\s\S]*?(?=\n\nTask contract \(|\n\nPlan at the start of this run \(|\n\nCurrent plan \(|\n\nResponse language:\nWrite all)/;
const COMPACTED = /\n\nEarlier history has been compacted\.[\s\S]*?<\/conversation_memory>/;
function simulate(body, merged, memo, keepFull) {
  const messages = body.messages.map(message => ({ ...message }));
  let head = text(messages[0].content), tail = [];
  if (merged) {
    const cut = head.indexOf("\n\nResponse language for this turn:");
    if (cut >= 0) { tail.push(head.slice(cut + 2)); head = head.slice(0, cut); }
  } else {
    while (messages.length > 1 && messages.at(-1).role === "system") tail.unshift(text(messages.pop().content));
  }
  const notes = [];
  for (const item of VOLATILE) { const m = head.match(item.re); if (m) { head = head.replace(item.re, item.head); notes.push(item.tail(m)); } }
  const snap = head.match(SNAPSHOT);
  if (snap) { memo.snapshot ??= snap[0]; head = head.replace(SNAPSHOT, () => memo.snapshot); }
  const compacted = head.match(COMPACTED);
  if (compacted) head = head.replace(COMPACTED, "");
  const rest = messages.slice(1).map(message => {
    if (message.role === "tool") {
      if (!text(message.content).startsWith("[observation ")) memo.full.set(message.tool_call_id, message.content);
      else if (keepFull && memo.full.has(message.tool_call_id)) return { ...message, content: memo.full.get(message.tool_call_id) };
    }
    if (message.role === "assistant" && message.tool_calls) {
      return { ...message, tool_calls: message.tool_calls.map(item => {
        if (!/historical_tool_arguments|args_[0-9a-f]{16}/.test(item.function.arguments)) memo.args.set(item.id, item.function.arguments);
        else if (keepFull && memo.args.has(item.id)) return { ...item, function: { ...item.function, arguments: memo.args.get(item.id) } };
        return item;
      }) };
    }
    return message;
  });
  const tools = body.tools ?? memo.tools; if (body.tools) memo.tools = body.tools;
  const note = { role: merged ? "user" : "system", content: `[runtime note, not a user request]\n${[...notes, ...tail].join("\n\n")}` };
  const out = [{ role: "system", content: head }, ...(compacted ? [{ role: "user", content: `[compacted history]${compacted[0]}` }] : []), ...rest, note];
  return { messages: out, tools };
}

// Tier 1, the smallest change: the head keeps its layout, but the per-round
// values are frozen at the run's first request (clock, response budget, task
// state, contract and plan, which the model also sees in history as its own
// update_plan/set_task_contract calls), and the output recovery hint is not
// repeated as a system message (the recover_output tool result already carries it).
const FREEZE = [
  CLOCK,
  /Response budget: [\d,]+ tokens total[\s\S]*?Aim for no more than about [\d,]+ characters/,
  /\n\nServer-owned task state: \{[^\n]*?\}\. /,
  /\n\nTask contract \(agent-proposed interpretation; the user's request remains authoritative\):\n\{[^\n]*\}/,
  PLAN,
];
const RECOVERY_HINT = "The previous response hit its output token limit";
function freezePerRun(body, entry, memo) {
  const messages = body.messages.map(message => ({ ...message }));
  let head = text(messages[0].content);
  if (memo.run !== entry.run) { memo.run = entry.run; memo.values = FREEZE.map(re => head.match(re)?.[0] ?? null); }
  FREEZE.forEach((re, index) => { if (re.test(head)) head = head.replace(re, () => memo.values[index] ?? ""); });
  const hint = head.indexOf(`\n\n${RECOVERY_HINT}`);
  if (hint >= 0) { const end = head.indexOf("\n\n", hint + 2); head = head.slice(0, hint) + (end >= 0 ? head.slice(end) : ""); }
  messages[0] = { ...messages[0], content: head };
  return { messages: messages.filter(message => !(message.role === "system" && text(message.content).startsWith(RECOVERY_HINT))), tools: body.tools };
}

// ---------------------------------------------------------------- one scenario
/** The what-if --bounds=prev, before a follow-up starts: the horizon (lib/prompt/reasoningEcho.ts) moves so that only the previous
 *  run's turns keep their reasoning; never back. */
function previousRunOnly(conversationId) {
  const rows = listMessages(conversationId), from = getAgentState(conversationId).reasoningFrom;
  const stored = from ? rows.findIndex(row => row.id === from) : -1, at = rows.findIndex(row => row.run_id === rows.at(-1)?.run_id) - 1;
  if (at > stored) saveReasoningFrom(conversationId, rows[at].id);
}
/** SPARK_REASONING_ECHO_EARLIER_KB for a --bounds variant: N KB, none or prev without a bound, '' the app's own. */
const earlierKb = (bound) => bound === "none" || bound === "prev" ? "1000000" : bound ? String(Number(bound)) : "";

/** restart: the fake server is the app's own local server, and the app restarts with it before every follow-up.
 *  bound: a --bounds what-if. */
async function scenario(endpoint, ctx, clockMode, thinking, echo = "off", { restart = false, bound = "" } = {}) {
  const temp = mkdtempSync(join(scratch, "replay-"));
  const workspace = join(temp, "workspace"), agentHome = join(temp, "agent");
  mkdirSync(workspace, { recursive: true }); mkdirSync(agentHome, { recursive: true });
  writeFileSync(join(workspace, "notes.txt"), NOTES);
  let convId = "";
  const steer = WITH_STEER ? () => queueMessage(convId, activeRun(convId).id, STEER_MESSAGE) : undefined;
  clock.reset();
  // A thinking model streams reasoning before every reply; /props and /apply-template show its template (tests/prefixReplayKit.mjs).
  const later = Array.from({ length: Math.max(0, FOLLOWUPS - 1) }, (_, index) => laterFollowUp(index + 3));
  const steps = [firstRunSteps({ cutoff: WITH_CUTOFF, steer }), FOLLOWUP_STEPS, ...later.map(run => run.steps)].map(run => thinking ? withReasoning(run, { scale: REASONING_SCALE }) : run);
  const provider = await scriptedProvider({ runs: steps, llama: endpoint === "llama", ctx, style: thinking || undefined,
    afterReply: clockMode === "tick61" ? () => clock.advance(61000) : undefined });
  try {
    // The scenario's own log (numbers and ids only), read for its context.compacted lines and removed with the folder.
    // restart: the app's own local server (lib/models/localModels.ts) is the fake one, on LLAMA_PORT; this process stands in for
    // its pid. A new app process remembers no conversation on it (lib/prompt/reasoningEcho.ts).
    delete process.env.LLAMA_PORT;
    useProvider(provider.url, { LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200", AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: agentHome, SPARK_LOG_DIR: join(temp, "logs"),
      SPARK_REASONING_ECHO: echo, SPARK_REASONING_ECHO_EARLIER_KB: earlierKb(bound), ...(restart ? { LLAMA_PORT: new URL(provider.url).port } : {}) });
    if (restart) globalThis.sparkChatLlama = { pid: process.pid, file: "replay.gguf", loading: null, error: null };
    const restartApp = () => { if (restart) delete globalThis.sparkReasoningServed; };
    const conversation = createConversation("Prefix replay");
    convId = conversation.id;
    const send = async (content) => {
      const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId: conversation.id, endpoint: "test", model: "test-model", message: { content } }) }));
      if (!response.body) throw new Error(`chat route answered ${response.status}: ${await response.text()}`);
      for await (const _ of sseData(response.body)) { /* drain */ }
    };
    const followUp = () => { provider.nextRun(); restartApp(); if (bound === "prev") previousRunOnly(conversation.id); };
    restartApp(); await send(FIRST_REQUEST);
    const runs = [listRuns(conversation.id).at(-1)];
    // The model menu's Reasoning for this model, changed between the runs: the follow-up resolves it when it starts.
    if (WITH_FOLLOWUP && SWITCH_REASONING) saveUiPreferences({ modelReasoning: [{ endpoint: "test", model: "test-model", reasoning: "off" }] });
    if (WITH_FOLLOWUP) { followUp(); await send(FOLLOWUP_REQUEST); runs.push(listRuns(conversation.id).at(-1)); }
    for (const run of later) { followUp(); await send(run.request); runs.push(listRuns(conversation.id).at(-1)); }
    const logFile = join(temp, "logs", "spark-chat.log");
    const compactions = (existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n") : []).filter(Boolean).map(line => JSON.parse(line))
      .filter(line => line.event === "context.compacted").map(({ request, beforeTokens, afterTokens, budget, packed, omittedUnits, reduced }) => ({ request, beforeTokens, afterTokens, budget, packed, omittedUnits, reduced }));
    return { captured: provider.captured, auxiliary: provider.auxiliary(), compactions, runs: runs.map(run => ({ status: run.status, error: run.error.slice(0, 160) })) };
  } finally {
    await provider.close();
    closeDb(); delete globalThis.sparkSteering; delete globalThis.sparkChatLlama; delete globalThis.sparkReasoningServed; delete process.env.LLAMA_PORT;
    const rel = relative(scratch, temp);
    if (rel.startsWith("replay-") && !rel.includes("..")) rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// ---------------------------------------------------------------- analysis
function analyse(captured, order, transform) {
  const rows = []; let previous;
  for (const entry of captured) {
    const view = transform ? transform(entry.body, entry) : { messages: entry.body.messages, tools: entry.body.tools };
    const current = render(view.messages, view.tools, order);
    const prefix = previous ? commonPrefix(current.buffer, previous.buffer) : 0;
    rows.push({ run: entry.run, round: entry.round, step: entry.step, clock: entry.clock, bytes: current.buffer.length, prefix, prefill: current.buffer.length - prefix,
      maxTokens: entry.body.max_tokens ?? entry.body.max_completion_tokens, messages: entry.body.messages.length,
      cause: cause(current, previous, prefix), sources: sources(current, previous), snippet: previous && prefix < previous.buffer.length ? { was: snippet(previous.buffer, prefix), now: snippet(current.buffer, prefix) } : null });
    previous = current;
  }
  return rows;
}
const kb = (bytes) => (bytes / 1024).toFixed(1).padStart(6);
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%`.padStart(4) : "   -";
function totals(rows) {
  const bytes = rows.reduce((n, row) => n + row.bytes, 0), prefill = rows.reduce((n, row) => n + row.prefill, 0);
  const warm = rows.slice(1), warmBytes = warm.reduce((n, row) => n + row.bytes, 0), warmPrefill = warm.reduce((n, row) => n + row.prefill, 0);
  const full = warm.filter(row => row.prefix < 0.5 * row.bytes).length;
  return { requests: rows.length, bytes, prefill, reused: bytes - prefill, warmBytes, warmPrefill, reuse: warmBytes ? (warmBytes - warmPrefill) / warmBytes : 0, fullInvalidations: full };
}
function printRows(title, rows) {
  console.log(`\n${title}`);
  console.log("  req run.rnd  time   step                              max_tok  msgs    KB  prefixKB reuse prefillKB  first divergence");
  rows.forEach((row, index) => {
    console.log(`  ${String(index + 1).padStart(3)} ${`${row.run}.${row.round}`.padEnd(7)} ${row.clock}  ${row.step.slice(0, 32).padEnd(33)} ${String(row.maxTokens).padStart(7)} ${String(row.messages).padStart(5)} ${kb(row.bytes)} ${kb(row.prefix)}  ${pct(row.prefix, row.bytes)} ${kb(row.prefill)}    ${row.cause}`);
    const also = row.sources.filter(item => !row.cause.includes(item.source.replace(/^added: /, "").replace(/^ObservationPack: packed (\S+) result$/, "packed observation")));
    if (also.length) console.log(`${" ".repeat(18)}also changed: ${also.map(item => `${item.source} @${(item.at / 1024).toFixed(1)}KB`).join("; ")}`);
    if (SNIPPETS && row.snippet && !row.cause.startsWith("append")) console.log(`${" ".repeat(18)}was ${row.snippet.was}\n${" ".repeat(18)}now ${row.snippet.now}`);
  });
}

/** How many requests after the first run's 20 KB read_file result still carry it in full (the result as first sent). */
function readFileKept(captured) {
  let result, full = 0, later = 0;
  for (const entry of captured) {
    const message = entry.body.messages.find(item => item.role === "tool" && item.name === "read_file" && Buffer.byteLength(text(item.content)) > 10240);
    if (!result) { if (message) result = message; continue; }
    later++;
    if (entry.body.messages.some(item => item.tool_call_id === result.tool_call_id && item.content === result.content)) full++;
  }
  return { full, later };
}

// ---------------------------------------------------------------- main
const results = [];
for (const endpoint of ENDPOINTS) for (const ctx of CONTEXTS) for (const clockMode of CLOCKS) {
  const { captured, runs, compactions, auxiliary } = await scenario(endpoint, ctx, clockMode);
  const name = `${endpoint} ctx=${ctx} clock=${clockMode}`;
  const order = endpoint === "llama" ? "system-tools" : "tools-first";
  const rows = analyse(captured, order);
  const hoisted = endpoint === "cloud" ? analyse(captured, "system-tools", body => ({ messages: systemMessagesFirst(body.messages), tools: body.tools })) : null;
  const inPlace = endpoint === "cloud" ? analyse(captured, "system-tools") : null;
  const memoInPlace = { full: new Map(), args: new Map(), snapshot: undefined, tools: undefined };
  const designedInPlace = endpoint === "cloud" ? analyse(captured, "system-tools", body => simulate(body, false, memoInPlace, ctx >= 131072)) : null;
  const frozenMemo = {}, frozenInPlaceMemo = {};
  const frozen = analyse(captured, order, (body, entry) => freezePerRun(body, entry, frozenMemo));
  const frozenInPlace = endpoint === "cloud" ? analyse(captured, "system-tools", (body, entry) => freezePerRun(body, entry, frozenInPlaceMemo)) : null;
  const memo = { full: new Map(), args: new Map(), snapshot: undefined, tools: undefined };
  const designed = analyse(captured, order, body => simulate(body, endpoint === "llama", memo, ctx >= 131072));
  const catalog = Buffer.byteLength(JSON.stringify(captured[0]?.body.tools ?? []));
  const head = Buffer.byteLength(text(captured[0]?.body.messages[0]?.content));
  const firstOf = run => captured.find(entry => entry.run === run && entry.body.tools?.length);
  const reasoning = { run1: firstOf(1)?.body.chat_template_kwargs?.enable_thinking ?? null, run2: firstOf(2)?.body.chat_template_kwargs?.enable_thinking ?? null,
    sameHead: Boolean(firstOf(1) && firstOf(2)) && text(firstOf(1).body.messages[0].content) === text(firstOf(2).body.messages[0].content) };
  results.push({ name, endpoint, ctx, clockMode, runs, compactions, auxiliary, readFile: readFileKept(captured), catalogBytes: catalog, firstSystemBytes: head, reasoning, rows, hoisted, designed,
    frozen, totals: totals(rows), hoistedTotals: hoisted && totals(hoisted), inPlaceTotals: inPlace && totals(inPlace), designedTotals: totals(designed),
    frozenTotals: totals(frozen), frozenInPlaceTotals: frozenInPlace && totals(frozenInPlace),
    designedInPlaceTotals: designedInPlace && totals(designedInPlace) });
  if (!QUIET) {
    printRows(`=== ${name} | render: ${order === "system-tools" ? "system -> tools -> history (llama.cpp Qwen3-Coder template; system messages merged to the front)" : "tools -> messages in place (GLM/Kimi-style cloud template)"} | runs: ${runs.map(run => run.status).join(", ")} | catalog ${kb(catalog).trim()} KB, first system message ${kb(head).trim()} KB`, rows);
    if (inPlace && SNIPPETS) printRows(`--- same requests, rendered system -> tools -> messages in place (OpenAI harmony-like)`, inPlace);
    if (designedInPlace && SNIPPETS) printRows(`--- simulated append-only design, rendered system -> tools -> messages in place`, designedInPlace);
    if (hoisted && SNIPPETS) printRows(`--- same requests, rendered by a template that hoists every system message to the front (DeepSeek-style)`, hoisted);
    printRows(`--- same run, Tier 1 simulated: per-round values frozen per run, recovery hint only in its tool result`, frozen);
    printRows(`--- same run, simulated append-only design (volatile facts in a trailing note${ctx >= 131072 ? ", observations kept in full" : ""})`, designed);
  }
}

console.log("\n=== Summary. Warm = every request after the first. Prefill = bytes after the common prefix with the previous request (what the server re-processes).");
console.log("    'full' = warm requests whose reused prefix is under half of the request. Tier 1 = per-round values frozen per run. Append-only = Tier 1 + volatile facts in a trailing note,");
console.log("    memory snapshot frozen per conversation, compacted memory as the first history message, tools kept on every request, observations kept in full at >=128k.");
console.log("  scenario / rendering                      reqs  total KB |   current: prefill KB reuse full |    Tier 1: prefill KB reuse full | append-only: prefill KB reuse full");
const cell = (t) => `${kb(t.prefill)}  ${pct(t.warmBytes - t.warmPrefill, t.warmBytes)}  ${String(t.fullInvalidations).padStart(2)}/${String(t.requests - 1).padEnd(2)}`;
for (const result of results) {
  const line = (label, current, tier1, design) => console.log(`  ${label.padEnd(41)} ${String(current.requests).padStart(4)} ${kb(current.bytes)}   |          ${cell(current)} |          ${tier1 ? cell(tier1) : " ".repeat(20)} |            ${design ? cell(design) : ""}`);
  line(`${result.name}${result.endpoint === "cloud" ? " tools-first" : ""}`, result.totals, result.frozenTotals, result.designedTotals);
  if (result.inPlaceTotals) line("   same, rendered system->tools->msgs", result.inPlaceTotals, result.frozenInPlaceTotals, result.designedInPlaceTotals);
  if (result.hoistedTotals) line("   same, rendered hoisting all system", result.hoistedTotals);
}
// The demo's typical pattern is a follow-up question in the same chat: its first request should start with the whole
// request before it (the end of the previous run), so only the new run block and question are processed.
if (WITH_FOLLOWUP) {
  console.log("\n=== Follow-up run, first request: bytes shared with the request before it (the previous run's last request)");
  for (const result of results) {
    const index = result.rows.findIndex(row => row.run === 2), row = result.rows[index], before = result.rows[index - 1];
    if (!row || !before) continue;
    console.log(`  ${result.name.padEnd(40)} ${kb(row.prefix)} of ${kb(before.bytes)} KB previous = ${pct(row.prefix, before.bytes)} of it; ${pct(row.prefix, row.bytes)} of the new request`);
  }
}
if (WITH_FOLLOWUP && SWITCH_REASONING) {
  console.log("\n=== Reasoning switched to Off between the runs: enable_thinking in each run's first request, and the follow-up's head against the first run's");
  for (const result of results) console.log(`  ${result.name.padEnd(40)} run 1 ${String(result.reasoning.run1).padEnd(5)}  run 2 ${String(result.reasoning.run2).padEnd(5)}  head ${result.reasoning.sameHead ? "byte-identical" : "CHANGED"}`);
}
// Step 5 (compaction with hysteresis): history is rewritten only by a compaction step, so a warm request that re-processes
// more than half of the prompt must be one; at a large window the 20 KB read_file stays in full for the whole run.
// The conversation's request counter starts at 1 and the scenario has no retries, so request k is captured row k.
console.log("\n=== Compaction steps (context.compacted: request, tokens before -> after), warm requests re-processing over half the prompt outside them, the 20 KB read_file");
for (const result of results) {
  const steps = new Set(result.compactions.map(item => item.request));
  const outside = result.rows.slice(1).filter((row, index) => row.prefix < 0.5 * row.bytes && !steps.has(index + 2)).length;
  const list = result.compactions.map(item => `#${item.request} ${item.beforeTokens}->${item.afterTokens}`).join(", ") || "none";
  console.log(`  ${result.name.padEnd(40)} steps: ${String(result.compactions.length).padStart(2)} (${list}); full outside steps: ${outside}; read_file in full in ${result.readFile.full}/${result.readFile.later} later requests; auxiliary requests: ${result.auxiliary}`);
}
const causes = new Map();
for (const result of results) for (const row of result.rows.slice(1)) {
  const key = row.cause.replace(/msg\[\d+\]/g, "msg[n]").replace(/\(\d+ message\(s\)/, "(k message(s)");
  const item = causes.get(key) ?? { count: 0, prefill: 0 }; item.count++; item.prefill += row.prefill; causes.set(key, item);
}
console.log("\n=== First-divergence causes over all scenarios (count, re-processed KB)");
for (const [key, item] of [...causes].sort((a, b) => b[1].prefill - a[1].prefill)) console.log(`  ${String(item.count).padStart(4)}  ${kb(item.prefill)}  ${key}`);
const normalise = (source) => source.replace(/\(\d+ message\(s\)/, "(k message(s)");
for (const result of results) {
  const ranked = new Map(), warm = result.totals.warmBytes;
  for (const row of result.rows.slice(1)) for (const item of row.sources) {
    const key = normalise(item.source), known = ranked.get(key) ?? { count: 0, invalidates: 0 };
    known.count++; known.invalidates += item.invalidates; ranked.set(key, known);
  }
  console.log(`\n=== Every divergence source, ${result.name}: requests where it changed, and what it alone would re-process (KB, share of all warm bytes)`);
  for (const [key, item] of [...ranked].sort((a, b) => b[1].invalidates - a[1].invalidates)) console.log(`  ${String(item.count).padStart(3)}x ${kb(item.invalidates)} ${pct(item.invalidates, warm)}  ${key}`);
}
// ---------------------------------------------------------------- thinking models on llama.cpp
// The slot replay (tests/prefixReplayKit.mjs) keeps the generated text in the cache, so an assistant turn rendered without
// the reasoning the model wrote differs from the cache where the previous prompt ended. Each echo setting is a run of the
// app of its own, so its compaction steps count the reasoning it sends.
const thinking = [];
if (THINKING) {
  const warm = (rows, key) => rows.slice(1).reduce((n, row) => n + row[key], 0);
  const sum = (rows, key) => rows.reduce((n, row) => n + row[key], 0);
  const LABELS = { off: "not sent", run: "this run", all: "all runs" };
  const label = (echo, bound) => `${LABELS[echo]}${bound === "prev" ? "+prev" : bound === "none" ? " no bound" : bound ? ` ${bound}KB` : ""}`;
  console.log(`\n=== Thinking model on llama.cpp: slot replay, the cache holds the previous prompt and the generated text (reasoning ${(0.4 * REASONING_SCALE).toFixed(1)}-${(1.8 * REASONING_SCALE).toFixed(1)} KB per reply; ${FOLLOWUPS + 1} runs)`);
  console.log("    templates: all = every turn while thinking (Laguna), preserve = every turn always (Qwen3.8), turn = after the last user message (Qwen3).");
  console.log("    reasoning_content (SPARK_REASONING_ECHO, lib/prompt/reasoningEcho.ts): not sent (the app's default), this run only (run), every run the template");
  console.log("    keeps with earlier runs' within 16 KB (all; for turn the same as run); all N KB / all no bound: another bound on earlier runs' reasoning;");
  console.log("    all+prev: what-if, only the previous run's turns keep theirs where a follow-up starts (--bounds).");
  console.log("    turns: assistant turns sent with reasoning / all sent. exact: warm requests extending the whole cache. KB processed; hybrid resumes only");
  console.log("    from context checkpoints (--checkpoint-min-step 1024 as the app starts hybrid models, 8192 the server default). warm: one slot keeps");
  console.log("    the conversation, requests after the first. cold: the same requests, each follow-up's first processed from scratch (a cold start the app");
  console.log("    does not see). seen: the same, the app sees it (its own server restarted before every follow-up). prompts: every request's prompt");
  console.log("    together. r0: the first requests of runs 2 and on, warm. steps: compaction steps.");
  console.log("  template ctx     reasoning      turns  exact | warm KB attn / 1024 / 8192 | cold KB attn / 1024 | seen KB attn / 1024 | prompts KB | r0 KB attn / 1024 | steps");
  for (const style of STYLES) for (const ctx of CONTEXTS) for (const [echo, bound] of style === "turn" ? [["off"], ["run"]] : [["off"], ["run"], ["all"], ...BOUNDS.map(bound => ["all", bound])]) {
    const { captured, runs, compactions } = await scenario("llama", ctx, CLOCKS[0], style, echo, { bound });
    const turns = captured.reduce((n, entry) => n + entry.body.messages.filter(message => message.role === "assistant" && message.reasoning_content).length, 0);
    const all = captured.reduce((n, entry) => n + entry.body.messages.filter(message => message.role === "assistant").length, 0);
    const rows = slotReplay(captured, style, { minStep: 1024 }), coarse = slotReplay(captured, style, { minStep: 8192 }), cold = slotReplay(captured, style, { minStep: 1024, cold: true });
    const firsts = rows.filter((row, index) => row.run > 1 && rows[index - 1]?.run !== row.run);
    const follow = { attention: firsts.reduce((n, row) => n + row.attention, 0), hybrid: firsts.reduce((n, row) => n + row.hybrid, 0) };
    // Only a variant that sends an earlier run's reasoning changes when the app sees the restart.
    const earlier = captured.some(entry => entry.run > 1 && entry.body.messages.some(message => message.reasoning_content && !captured.some(other => other.run === entry.run && other.reply?.thinking === message.reasoning_content)));
    const seenRows = earlier ? slotReplay((await scenario("llama", ctx, CLOCKS[0], style, echo, { restart: true, bound })).captured, style, { minStep: 1024, cold: true }) : cold;
    const item = { style, ctx, echo, bound: bound ?? null, runs, turns, assistantTurns: all, exact: rows.slice(1).filter(row => row.exact).length, warm: rows.length - 1,
      attention: warm(rows, "attention"), hybrid: warm(rows, "hybrid"), hybrid8192: warm(coarse, "hybrid"), coldAttention: warm(cold, "attention"), coldHybrid: warm(cold, "hybrid"),
      seenAttention: warm(seenRows, "attention"), seenHybrid: warm(seenRows, "hybrid"), prompts: sum(rows, "bytes"),
      followAttention: follow.attention, followHybrid: follow.hybrid, compactions: compactions.length, rows };
    thinking.push(item);
    console.log(`  ${style.padEnd(8)} ${String(ctx).padEnd(6)} ${label(echo, bound).padEnd(11)} ${`${turns}/${all}`.padStart(8)} ${`${item.exact}/${item.warm}`.padStart(6)} | ${kb(item.attention)} /${kb(item.hybrid)} /${kb(item.hybrid8192)} | ${kb(item.coldAttention)} /${kb(item.coldHybrid)} | ${earlier ? `${kb(item.seenAttention)} /${kb(item.seenHybrid)}` : `${"-".padStart(6)} /${"-".padStart(6)}`} |   ${kb(item.prompts)} | ${kb(item.followAttention)} /${kb(item.followHybrid)} | ${String(item.compactions).padStart(3)}`);
    if (!QUIET && echo !== "off") {
      console.log(`      req run.rnd  step                              KB  exact  attn KB  hybrid KB`);
      rows.forEach((row, index) => console.log(`      ${String(index + 1).padStart(3)} ${`${row.run}.${row.round}`.padEnd(7)} ${row.step.slice(0, 32).padEnd(33)} ${kb(row.bytes)}  ${row.exact ? "yes" : " - "}  ${kb(row.attention)}   ${kb(row.hybrid)}`));
    }
    if (runs.some(run => run.status !== "completed")) console.log(`      runs: ${runs.map(run => `${run.status}${run.error ? ` (${run.error})` : ""}`).join(", ")}`);
  }
}

if (JSON_OUT) { writeFileSync(JSON_OUT, JSON.stringify(THINKING ? { results, thinking } : results, null, 1)); console.log(`\nDetails: ${JSON_OUT}`); }
