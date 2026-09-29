// Shared by scripts/prefix-replay.mjs and prompt-prefix tests: a scripted
// two-run coding conversation, a fake provider that plays it, a controllable
// clock, and a rendering of each request the way a chat template lays it out.
// Not a *.test.mjs file (scripts/test.mjs would run it). It imports no app
// module, so a caller can install the clock before the app is loaded.
import { fakeProvider, reply } from "./helpers.mjs";

// ---------------------------------------------------------------- clock
// Starts at a fixed local time and runs at real speed (a run takes seconds, so
// the minute is stable). advance(61000) after every reply mimics a slow model,
// so a per-request clock line would change every round; the run-start clock
// changes only between runs.
const RealDate = Date;
const START = () => new RealDate(2026, 8, 24, 10, 0, 5).getTime();
let installedClock;
export function installReplayClock() {
  if (installedClock) return installedClock;
  const clock = { base: START(), realStart: RealDate.now(), offset: 0 };
  class ReplayDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(ReplayDate.now()); else super(...args); }
    static now() { return clock.base + (RealDate.now() - clock.realStart) + clock.offset; }
  }
  globalThis.Date = ReplayDate;
  installedClock = {
    reset() { clock.base = START(); clock.realStart = RealDate.now(); clock.offset = 0; },
    advance(ms) { clock.offset += ms; },
  };
  return installedClock;
}

// ---------------------------------------------------------------- fixtures
export const NOTES = Array.from({ length: 250 }, (_, i) => `Line ${String(i + 1).padStart(3, "0")}: prefix caching note - the KV cache is reused only up to the first changed token.`).join("\n") + "\n";
export const LINES_LOG = 'console.log(`lines: ${lines.length}`);';
export const WORDS_LOG = 'console.log(`words: ${text.split(/\\s+/).filter(Boolean).length}`);';
export const SCRIPT_V1 = [
  "// script.mjs - counts the lines in notes.txt (prefix-replay fixture)",
  ...Array.from({ length: 60 }, (_, i) => `// Note ${String(i + 1).padStart(2, "0")}: padding so the write_file arguments exceed 4 KB, like a real generated file.`),
  'import { readFileSync } from "node:fs";',
  'const text = readFileSync("notes.txt", "utf8");',
  "const lines = text.split(/\\r?\\n/).filter(Boolean);",
  LINES_LOG,
].join("\n") + "\n";
export const LONG_ANSWER = [
  "## Hotovo",
  "",
  "Skript `script.mjs` přečte `notes.txt` a vypíše počet řádků a slov. Ověřil jsem ho příkazem `node script.mjs` a kontrolou `verify_task`.",
  "",
  ...Array.from({ length: 24 }, (_, i) => `- Bod ${i + 1}: shrnutí jednoho kroku práce, co bylo změněno, jak se to ověřilo a co zůstává nejisté; text je záměrně delší, aby odpověď měla několik kilobajtů.`),
  "",
  "Výsledek: `lines: 250`, `words: 4500`.",
].join("\n");
export const FIRST_REQUEST = "Projdi workspace, přečti notes.txt, napiš script.mjs, který spočítá řádky, spusť ho a ověř.";
export const FOLLOWUP_REQUEST = "Díky. Jaký je první řádek script.mjs?";
export const STEER_MESSAGE = "Please also print the word count.";

export const call = (name, args) => ({ calls: [{ name, args }] });
/** The first run's replies. `cutoff` adds a write_file cut off at the output
 *  limit; `steer` runs while the write_file round is served (queue steering there). */
export function firstRunSteps({ cutoff = true, steer } = {}) {
  return [
    { label: "list_files", reply: call("list_files", {}) },
    { label: "read_file 20 KB", reply: call("read_file", { path: "notes.txt" }) },
    { label: "set_task_contract", reply: call("set_task_contract", { objective: "Count lines and words in notes.txt with a Node script.", scope: ["notes.txt", "script.mjs"], constraints: ["No dependencies"], acceptance: ["node script.mjs prints the line and word counts"], checks: [{ kind: "command", target: "node script.mjs", expected: "lines:", description: "The script runs and prints counts." }, { kind: "file_exists", target: "script.mjs", description: "The script exists." }], decisions: [], risks: [] }) },
    { label: "update_plan", reply: call("update_plan", { steps: [{ step: "Inspect notes.txt", status: "completed" }, { step: "Write script.mjs", status: "in_progress" }, { step: "Run and verify", status: "pending" }] }) },
    ...(cutoff ? [{ label: "write_file CUT OFF (length)", reply: { content: "", calls: [{ name: "write_file", args: '{"path":"script.mjs","content":"// script.mjs - counts' }], finish: "length" } }] : []),
    { label: "write_file 6.5 KB" + (steer ? " (+ steering queued)" : ""), before: steer,
      reply: call("write_file", { path: "script.mjs", content: SCRIPT_V1, expected_hash: "" }) },
    { label: "run_command", reply: call("run_command", { command: "node script.mjs" }) },
    { label: "edit_file", reply: call("edit_file", { path: "script.mjs", old_text: LINES_LOG, new_text: `${LINES_LOG}\n${WORDS_LOG}` }) },
    { label: "run_command", reply: call("run_command", { command: "node script.mjs" }) },
    { label: "update_plan", reply: call("update_plan", { steps: [{ step: "Inspect notes.txt", status: "completed" }, { step: "Write script.mjs", status: "completed" }, { step: "Run and verify", status: "completed" }] }) },
    { label: "verify_task", reply: call("verify_task", {}) },
    { label: "final answer 4 KB", reply: { content: LONG_ANSWER } },
  ];
}
export const FOLLOWUP_STEPS = [
  { label: "read_file (follow-up)", reply: call("read_file", { path: "script.mjs", max_lines: 3 }) },
  { label: "final answer", reply: { content: "První řádek je komentář `// script.mjs - counts the lines in notes.txt`." } },
];

// ---------------------------------------------------------------- fake provider
/** Plays `runs[run]` one step per streamed chat request and records every body.
 *  `llama` serves /props with a chat_template, so the app treats the server as
 *  llama.cpp (system messages merged into the first one); otherwise metadata is
 *  404 like a hosted API. A request without tools is the closing turn;
 *  non-streamed requests (titles, learning, summaries) get a fixed short answer.
 *  `reject`: the streamed requests (1-based, both runs) answered with a context
 *  rejection, like a server that counts more tokens than the app's estimate; the
 *  app retries them with less input, and the retry plays the step. */
export async function scriptedProvider({ runs, llama = true, ctx = 262144, afterReply, reject = [] } = {}) {
  const state = { run: 0, step: 0 }, captured = [];
  let streamed = 0, auxiliary = 0;
  const json = (response, value, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
  const provider = await fakeProvider(async (body, response, _count, request) => {
    const url = request.url ?? "";
    if (request.method === "GET" || /\/(props|models)$/.test(url) || /\/api\/(show|ps)$/.test(url)) {
      if (!llama) { response.writeHead(404); response.end("Metadata unavailable"); return; }
      if (url.endsWith("/props")) return json(response, { chat_template: "{# qwen3-coder-like template #}", default_generation_settings: { n_ctx: ctx }, modalities: { vision: false }, model_alias: "test-model" });
      if (url.endsWith("/models")) return json(response, { data: [{ id: "test-model", meta: { n_ctx_train: 262144 } }] });
      response.writeHead(404); response.end(); return;
    }
    if (!body.stream) { auxiliary++; return json(response, { choices: [{ message: { content: "Prefix replay" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 3 } }); }
    if (reject.includes(++streamed)) {
      captured.push({ run: state.run + 1, round: state.step + 1, step: "rejected (context)", clock: new Date().toTimeString().slice(0, 5), body });
      return json(response, { error: { message: "This model's maximum context length is exceeded by the request" } }, 400);
    }
    const plan = runs[state.run], item = plan[Math.min(state.step, plan.length - 1)];
    captured.push({ run: state.run + 1, round: state.step + 1, step: body.tools?.length ? item.label : "closing (no tools)", clock: new Date().toTimeString().slice(0, 5), body });
    state.step++;
    item.before?.();
    if (!body.tools?.length) reply(response, { content: "Closing summary." });
    else reply(response, item.reply);
    afterReply?.();
  }, { metadata: true });
  return { ...provider, captured, nextRun() { state.run++; state.step = 0; }, auxiliary: () => auxiliary };
}

// ---------------------------------------------------------------- rendering
export const text = (content) => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => part.type === "text" ? part.text : "[image]").join("") : "";
/** Where each part of a system message starts; the replay attributes a changed prefix to the part it falls in. Since
 *  step 4 the clock, task state, carried contract and plan, Continue packet, handoff references and recovery hint are in
 *  each run's context block, and changing facts in notes: user-role envelopes in the history, not system text. Since
 *  step 5 the compacted memory, with the contract and plan it was built with, is the first history message. */
export const MARKERS = [
  ["static instructions", "Workspace: "],
  ["identity (SOUL/USER)", "\n\nUser-configured identity"],
  ["persona / team", "\n\nActive bot: "],
  ["Google policy", "Google Workspace uses built-in account tools"],
  ["response budget", "Response budget: "],
  ["X research allowance", "X research allowance: "],
  ["memory snapshot", "\n\nHistorical memory snapshot"],
  ["journal excerpts", "Recent workspace journal excerpts:"],
  ["static language rules", "\n\nResponse language:\nWrite all"],
  ["language reminder (trailing)", "Response language for this turn:"],
  ["worker policy", "You are a delegated research/review worker"],
  ["closing instruction", "Tool execution is now disabled for this closing answer"],
];
export function systemRegions(content, where) {
  const found = [];
  for (const [label, marker] of MARKERS) { const index = content.indexOf(marker); if (index >= 0) found.push({ label, index }); }
  found.sort((a, b) => a.index - b.index);
  const regions = []; let position = 0, label = `${where}: instructions`;
  for (const item of found) {
    if (item.index > position) regions.push({ label, text: content.slice(position, item.index) });
    label = `${where}: ${item.label}`; position = item.index;
  }
  regions.push({ label, text: content.slice(position) });
  return regions;
}
const renderCalls = (message) => (message.tool_calls ?? []).map(item => `\n<tool_call>${item.function.name} ${item.function.arguments}</tool_call>`).join("");
export const isCompactedMemory = (message) => message?.role === "user" && text(message.content).startsWith("[Earlier conversation, compacted by the app");
const envelopeLabel = (message) => message.role !== "user" ? "" : text(message.content).startsWith("[Run context from the app") ? " (run block)"
  : text(message.content).startsWith("[Note from the app") ? " (note)" : isCompactedMemory(message) ? " (compacted memory)" : "";
const messageLabel = (message, index) => `msg[${index}] ${message.role}${envelopeLabel(message)}${message.name ? ` ${message.name}` : message.tool_calls ? ` -> ${message.tool_calls.map(item => item.function.name).join(",")}` : ""}`;

/** order "system-tools": first system message, then the tool block, then the rest (Qwen3/Qwen3-Coder, DeepSeek templates).
 *  order "tools-first": the tool block, then every message in place (GLM, Kimi style). */
export function render(messages, tools, order) {
  const segments = [];
  const toolBlock = tools?.length ? `\n\n# Tools\n${JSON.stringify(tools)}` : "";
  const pushSystem = (message, index, withTools) => {
    segments.push({ label: `msg[${index}] system header`, text: "<|im_start|>system\n", index });
    for (const region of systemRegions(text(message.content), index === 0 ? "system" : `msg[${index}] system`)) segments.push({ ...region, index, system: true });
    if (withTools) segments.push({ label: "tool catalog", text: toolBlock, tools: true });
    segments.push({ label: `msg[${index}] end`, text: "<|im_end|>\n", index });
  };
  if (order === "tools-first") segments.push({ label: "tool catalog", text: `<|tools|>${toolBlock}<|end|>\n`, tools: true });
  messages.forEach((message, index) => {
    if (message.role === "system") return pushSystem(message, index, order === "system-tools" && index === 0);
    if (order === "system-tools" && index === 0) segments.push({ label: "tool catalog", text: toolBlock, tools: true });
    segments.push({ label: messageLabel(message, index), text: `<|im_start|>${message.role}\n${text(message.content)}${renderCalls(message)}<|im_end|>\n`, index });
  });
  let offset = 0;
  for (const segment of segments) { segment.start = offset; segment.bytes = Buffer.byteLength(segment.text); offset += segment.bytes; }
  const buffer = Buffer.from(segments.map(segment => segment.text).join(""));
  return { segments, buffer, messages };
}
/** The response limit a request states last, in reading order: the head's "Response budget", then each "Response limit"
 *  line of a run block or note ("the full response budget again" is the head's number). It must never exceed max_tokens. */
export function statedLimit(messages) {
  const count = (digits) => Number(digits.replace(/,/g, ""));
  let budget, stated;
  for (const message of messages) {
    const content = text(message.content);
    const head = message.role === "system" && content.match(/Response budget: ([\d,]+) tokens/);
    if (head) stated = budget = count(head[1]);
    if (message.role === "user" && (content.startsWith("[Run context from the app") || content.startsWith("[Note from the app")))
      for (const line of content.matchAll(/Response limit: ([\d,]+) tokens|Response limit: the full response budget again/g)) stated = line[1] ? count(line[1]) : budget;
  }
  return stated;
}

/** Length of the common prefix of two byte buffers: what a prefix cache could reuse. */
export function commonPrefix(a, b) {
  const n = Math.min(a.length, b.length); let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}
