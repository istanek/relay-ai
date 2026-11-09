// Shared by scripts/prefix-replay.mjs and prompt-prefix tests: a scripted
// two-run coding conversation (longer with laterFollowUp), a fake provider that
// plays it, a controllable clock, and a rendering of each request the way a chat
// template lays it out.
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
export function firstRunSteps({ cutoff = true, steer, notes = NOTES } = {}) {
  const expected = `lines: ${notes.split(/\r?\n/).filter(Boolean).length}\nwords: ${notes.split(/\s+/).filter(Boolean).length}`;
  return [
    { label: "list_files", reply: call("list_files", {}) },
    { label: "read_file 20 KB", reply: call("read_file", { path: "notes.txt" }) },
    { label: "set_task_contract", reply: call("set_task_contract", { objective: "Count lines and words in notes.txt with a Node script.", scope: ["notes.txt", "script.mjs"], constraints: ["No dependencies"], requirements: [
      { requirement: "Print exact line and word counts", kind: "behavior", checks: [
        { kind: "command", target: "node script.mjs", expected, description: "Exact counts." },
        { kind: "file_exists", target: "script.mjs", description: "Script exists." },
      ] },
    ], finalReviews: [], decisions: [], risks: [] }) },
    { label: "update_plan", reply: call("update_plan", { steps: [{ step: "Inspect notes.txt", status: "completed" }, { step: "Write script.mjs", status: "in_progress" }, { step: "Run and verify", status: "pending" }] }) },
    ...(cutoff ? [{ label: "write_file CUT OFF (length)", reply: { content: "", calls: [{ name: "write_file", args: '{"path":"script.mjs","content":"// script.mjs - counts' }], finish: "length" } }] : []),
    { label: "write_file 6.5 KB" + (steer ? " (+ steering queued)" : ""), before: steer,
      reply: call("write_file", { path: "script.mjs", content: SCRIPT_V1, expected_hash: "" }) },
    { label: "run_command", reply: call("run_command", { command: "node script.mjs", outputs: [] }) },
    { label: "edit_file", reply: call("edit_file", { path: "script.mjs", old_text: LINES_LOG, new_text: `${LINES_LOG}\n${WORDS_LOG}` }) },
    { label: "run_command", reply: call("run_command", { command: "node script.mjs", outputs: [] }) },
    { label: "update_plan", reply: call("update_plan", { steps: [{ step: "Inspect notes.txt", status: "completed" }, { step: "Write script.mjs", status: "completed" }, { step: "Run and verify", status: "completed" }] }) },
    { label: "verify_task", reply: call("verify_task", {}) },
    { label: "final answer 4 KB", reply: { content: LONG_ANSWER.replace("`lines: 250`, `words: 4500`", expected.split("\n").map(value => `\`${value}\``).join(", ")) } },
  ];
}
export const FOLLOWUP_STEPS = [
  { label: "read_file (follow-up)", reply: call("read_file", { path: "script.mjs", max_lines: 3 }) },
  { label: "final answer", reply: { content: "První řádek je komentář `// script.mjs - counts the lines in notes.txt`." } },
];
/** A later follow-up of a longer conversation (run 3 and on): it reads the whole script, runs it, writes a report of about
 *  2 KB and answers, so every run adds about 10 KB of history. */
export function laterFollowUp(run) {
  const report = [`# Report ${run}`, "", ...Array.from({ length: 14 }, (_, i) => `- Item ${i + 1}: node script.mjs printed the line and word counts of notes.txt; this report of run ${run} records them.`), ""].join("\n");
  return {
    request: `Díky. Spusť skript znovu a zapiš výsledek do report-${run}.md.`,
    steps: [
      { label: `read_file script.mjs (run ${run})`, reply: call("read_file", { path: "script.mjs" }) },
      { label: "run_command", reply: call("run_command", { command: "node script.mjs", outputs: [] }) },
      { label: `write_file report-${run}.md`, reply: call("write_file", { path: `report-${run}.md`, content: report, expected_hash: "" }) },
      { label: "final answer", reply: { content: `Skript vypsal lines: 250 a words: 4500; výsledek je v report-${run}.md.` } },
    ],
  };
}

/** What a thinking model writes before a step: deterministic text of a few hundred bytes to about 2 KB (times `scale`),
 *  longer before a write or an answer, like the reasoning local thinking models stream in reasoning_content. */
export function reasoningFor(label, index, scale = 1) {
  const size = scale * (/write_file|final answer/.test(label) ? 1800 : /read_file|set_task_contract|edit_file/.test(label) ? 900 : 420);
  let text = `Step ${index + 1} (${label}): the user wants notes.txt counted with a small Node script, so I check what the last result showed and decide the next action.`;
  for (let line = 1; Buffer.byteLength(text) < size; line++) text += ` Consideration ${line}: keep the change minimal, verify it with the command output, and report only what the tools showed.`;
  return text;
}
/** The same steps with reasoning before each reply (an options object, so `runs.map(withReasoning)` keeps the default). */
export const withReasoning = (steps, { scale = 1 } = {}) => steps.map((step, index) => ({ ...step, reply: { ...step.reply, thinking: reasoningFor(step.label, index, scale) } }));

// ---------------------------------------------------------------- fake provider
/** Plays `runs[run]` one step per streamed chat request and records every body.
 *  `llama` serves /props with a chat_template, so the app treats the server as
 *  llama.cpp (system messages merged into the first one); otherwise metadata is
 *  404 like a hosted API. A request without tools is the closing turn;
 *  non-streamed requests (titles, learning, summaries) get a fixed short answer.
 *  `reject`: the streamed requests (1-based, both runs) answered with a context
 *  rejection, like a server that counts more tokens than the app's estimate; the
 *  app retries them with less input, and the retry plays the step. `style`: a thinking template (THINKING_TEMPLATES),
 *  whose text /props reports and which /apply-template renders, as llama-server does with the loaded model's template.
 *  Every captured entry keeps the reply it got (`reply`), so a slot replay can put the generated text in the cache. */
export async function scriptedProvider({ runs, llama = true, ctx = 262144, afterReply, reject = [], style } = {}) {
  const state = { run: 0, step: 0 }, captured = [];
  let streamed = 0, auxiliary = 0;
  const template = style ? THINKING_TEMPLATES[style] : "{# qwen3-coder-like template #}";
  const json = (response, value, status = 200) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
  const provider = await fakeProvider(async (body, response, _count, request) => {
    const url = request.url ?? "";
    if (url.endsWith("/apply-template")) {
      if (!llama || !style) { response.writeHead(404); response.end("Not found"); return; }
      return json(response, { prompt: renderThinking({ ...body, tools: undefined }, style, { generation: false }) });
    }
    if (request.method === "GET" || /\/(props|models)$/.test(url) || /\/api\/(show|ps)$/.test(url)) {
      if (!llama) { response.writeHead(404); response.end("Metadata unavailable"); return; }
      if (url.endsWith("/props")) return json(response, { chat_template: template, default_generation_settings: { n_ctx: ctx }, modalities: { vision: false }, model_alias: "test-model" });
      if (url.endsWith("/models")) return json(response, { data: [{ id: "test-model", meta: { n_ctx_train: 262144 } }] });
      response.writeHead(404); response.end(); return;
    }
    if (!body.stream) { auxiliary++; return json(response, { choices: [{ message: { content: "Prefix replay" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 3 } }); }
    if (reject.includes(++streamed)) {
      captured.push({ run: state.run + 1, round: state.step + 1, step: "rejected (context)", clock: new Date().toTimeString().slice(0, 5), body });
      return json(response, { error: { message: "This model's maximum context length is exceeded by the request" } }, 400);
    }
    const plan = runs[state.run], item = plan[Math.min(state.step, plan.length - 1)];
    // A thinking model asked not to think (output recovery, a closing answer) writes no reasoning.
    const thinks = (body.chat_template_kwargs?.enable_thinking ?? body.think) !== false;
    const answer = body.tools?.length ? thinks || !item.reply.thinking ? item.reply : { ...item.reply, thinking: undefined } : { content: "Closing summary." };
    captured.push({ run: state.run + 1, round: state.step + 1, step: body.tools?.length ? item.label : "closing (no tools)", clock: new Date().toTimeString().slice(0, 5), body, reply: answer });
    state.step++;
    item.before?.();
    reply(response, answer);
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

// ---------------------------------------------------------------- thinking templates and the server's slot
/** Chat templates of thinking models render a past assistant turn with its reasoning. "all": every turn while the request
 *  thinks, `<think>…</think>`, and only `</think>` while it does not (Laguna). "preserve": every turn whether the request
 *  thinks or not, `<think>\n…\n</think>\n\n`, and the reasoning level first in the system message while it thinks
 *  (Qwen3.8, whose preserve_thinking is on unless a caller turns it off). "turn": only the turns after the last user
 *  message (Qwen3, GLM), so each user-role message, the app's notes and run blocks included, starts a new turn. The /props
 *  texts name the field the way the real templates do; /apply-template renders with the style itself. The "all" text
 *  thinks under Auto (a bare enable_thinking test), so it measures a thinking run; the real Laguna template thinks only
 *  when asked, and Auto keeps it off (lib/templateReasoning.ts). */
export const THINKING_TEMPLATES = {
  all: "{# laguna-like #}{%- if enable_thinking -%}{{- '<think>' + message.reasoning_content + '</think>' -}}{%- endif -%}",
  preserve: "{# qwen3.8-like #}{%- if preserve_thinking is undefined or preserve_thinking or loop.index0 > ns.last_query_index -%}{{- '<think>' + message.reasoning_content + '</think>' -}}{%- endif -%}",
  turn: "{# qwen3-like #}{%- if loop.index0 > ns.last_query_index and message.reasoning_content -%}<think>{%- endif -%}",
};
const thinkingOn = (body) => body.chat_template_kwargs?.enable_thinking ?? body.think ?? true;
function thinkBlock(style, enable, reasoning, afterQuery) {
  if (style === "all") return enable ? `<think>${reasoning}</think>` : "</think>";
  if (style === "preserve") return `<think>\n${reasoning.trim()}\n</think>\n\n`;
  return afterQuery && reasoning ? `<think>\n${reasoning}\n</think>\n\n` : "";
}
const generationPrompt = (style, enable) => `<|im_start|>assistant\n${style === "all" ? enable ? "<think>" : "</think>"
  : style === "preserve" ? enable ? "<think>\n" : "<think>\n\n</think>\n\n" : enable ? "" : "<think>\n\n</think>\n\n"}`;
/** The prompt a thinking template renders from a captured request, generation prompt included unless `generation` is
 *  false. `echo: false` renders it as if no reasoning_content had been sent. */
export function renderThinking(body, style, { echo = true, generation = true } = {}) {
  const enable = thinkingOn(body), messages = body.messages;
  const last = messages.findLastIndex(message => message.role === "user" && typeof message.content === "string");
  const toolBlock = body.tools?.length ? `\n\n# Tools\n${JSON.stringify(body.tools)}` : "";
  const level = style === "preserve" && enable ? "Reasoning effort is set to xhigh.\n\n" : "";
  let prompt = "";
  messages.forEach((message, index) => {
    if (message.role === "system") prompt += `<|im_start|>system\n${index === 0 ? level : ""}${text(message.content)}${index === 0 ? toolBlock : ""}<|im_end|>\n`;
    else if (message.role !== "assistant") prompt += `<|im_start|>${message.role}\n${text(message.content)}<|im_end|>\n`;
    else prompt += `<|im_start|>assistant\n${thinkBlock(style, enable, echo ? message.reasoning_content ?? "" : "", index > last)}${text(message.content)}${renderCalls(message)}<|im_end|>\n`;
  });
  return prompt + (generation ? generationPrompt(style, enable) : "");
}
/** What the model wrote after the generation prompt, without the final end-of-turn token, which the server never evaluates. */
export function generatedText(reply, style, enable) {
  const calls = (reply?.calls ?? []).map(item => ({ function: { name: item.name, arguments: typeof item.args === "string" ? item.args : JSON.stringify(item.args) } }));
  const answer = `${reply?.content ?? ""}${renderCalls({ tool_calls: calls })}`, reasoning = reply?.thinking ?? "";
  if (style === "all") return enable ? `${reasoning}</think>${answer}` : answer;
  if (style === "preserve") return enable ? `${reasoning}\n</think>\n\n${answer}` : answer;
  return enable && reasoning ? `<think>\n${reasoning}\n</think>\n\n${answer}` : answer;
}
/**
 * One llama-server slot serving the captured requests in order; its cache holds the previous prompt and the text the
 * model generated after it. A full-attention model reuses the common prefix. A hybrid model (Qwen3-Next, Qwen3.8) cannot
 * roll back its recurrent layers: it keeps the whole cache only when the new prompt extends it exactly, otherwise it
 * restores the latest context checkpoint at or before the first difference, or re-processes everything. A sliding-window
 * model (Laguna) can also roll back within about one batch of the cache's end, so it falls between the two. llama-server
 * saves a checkpoint where a prompt ends once `minStep` tokens were processed since the previous one
 * (--checkpoint-min-step), at most `maxCheckpoints`. Tokens are estimated at 3 bytes, as in the app. A request the
 * server rejected is skipped. Bytes, not tokens: a model that sampled a non-canonical token sequence would diverge from
 * its re-tokenized reasoning earlier than this shows. `cold`: every run starts on an empty slot (an app restart, a model
 * reload, an evicted slot), so its first request is processed whole.
 */
export function slotReplay(captured, style, { echo = true, minStep = 1024, maxCheckpoints = 32, cold = false } = {}) {
  const rows = []; let cached = null, checkpoints = [], run;
  for (const entry of captured) {
    if (!entry.reply) continue;
    if (cold && entry.run !== run) { cached = null; checkpoints = []; }
    run = entry.run;
    const prompt = Buffer.from(renderThinking(entry.body, style, { echo }));
    const prefix = cached ? commonPrefix(prompt, cached) : 0, exact = Boolean(cached) && prefix === cached.length;
    const kept = exact ? prefix : Math.max(0, ...checkpoints.filter(point => point <= prefix));
    if (!exact) checkpoints = checkpoints.filter(point => point <= kept);
    if (prompt.length - (checkpoints.at(-1) ?? 0) >= minStep * 3) { checkpoints.push(prompt.length); if (checkpoints.length > maxCheckpoints) checkpoints.shift(); }
    rows.push({ run: entry.run, round: entry.round, step: entry.step, bytes: prompt.length, prefix, exact, attention: prompt.length - prefix, hybrid: prompt.length - kept });
    cached = Buffer.concat([prompt, Buffer.from(generatedText(entry.reply, style, thinkingOn(entry.body)))]);
  }
  return rows;
}
