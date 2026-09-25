// Live reasoning probe (run by the owner, not by the app): one short streamed
// request per (model, reasoning variant). Measures what each reasoning field
// really does: status, time to first token, reasoning vs answer size, tokens/s,
// and whether a 32k max_tokens is accepted.
// Keys come ONLY from env vars set in your own terminal; they are never printed
// and are redacted from any echoed error text. Nothing here reads config.env or
// the app profile. Results go to tests/.tmp/speed-design/probe-results-<time>.json.
//
//   $env:PROBE_OLLAMA_KEY = "<ollama.com key>"      # optional; skips Ollama Cloud when unset
//   $env:PROBE_NVIDIA_KEY = "<inference-api key>"   # optional; skips NVIDIA when unset
//   $env:PROBE_GROK_MODEL / PROBE_GPT_MODEL          # optional NVIDIA model ids
//   $env:PROBE_LLAMA_URL / PROBE_LLAMA_MODEL         # optional local llama.cpp (default http://127.0.0.1:8080/v1)
//   node scripts/probe-reasoning.mjs                  # all reachable targets
//   node scripts/probe-reasoning.mjs --only=glm       # filter by label substring
//   node scripts/probe-reasoning.mjs --max=2048       # max_tokens per request (default 4096)
//   node scripts/probe-reasoning.mjs --self-test      # offline check against a loopback fake
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, "").split("=")).map(([k, v]) => [k, v ?? true]));
const MAX = Number(args.max ?? 4096);
const TOOL = [{ type: "function", function: { name: "note", description: "Record a short note.", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } }];
const PROMPT = [
  { role: "system", content: "You are a careful assistant. Do not call tools unless asked." },
  { role: "user", content: "A shop sells pens at 3 for $2 and notebooks at $1.75 each. I buy 14 pens and 5 notebooks and pay with a $20 bill. How much change? Reply with just the amount." },
];

const ollama = key => ({ base: "https://ollama.com/v1", key });
const nvidia = key => ({ base: "https://inference-api.nvidia.com/v1", key });
const local = { base: process.env.PROBE_LLAMA_URL || "http://127.0.0.1:8080/v1", key: "" };
const O = process.env.PROBE_OLLAMA_KEY, N = process.env.PROBE_NVIDIA_KEY;

// Each variant is the exact extra body the app would send for that setting.
const targets = [
  ...(O ? [
    { label: "ollama glm-5.3-flash", ...ollama(O), model: "glm-5.3-flash", variants: { "default(no field)": {}, "none (today's Off/titles)": { reasoning_effort: "none" }, low: { reasoning_effort: "low" }, "medium (unsupported name)": { reasoning_effort: "medium" }, high: { reasoning_effort: "high" }, max: { reasoning_effort: "max" } } },
    { label: "ollama kimi-k3", ...ollama(O), model: "kimi-k3", variants: { "default(no field)": {}, none: { reasoning_effort: "none" }, low: { reasoning_effort: "low" }, high: { reasoning_effort: "high" } } },
    { label: "ollama deepseek-v4.1-flash", ...ollama(O), model: "deepseek-v4.1-flash", variants: { "default(no field)": {}, none: { reasoning_effort: "none" }, low: { reasoning_effort: "low" }, high: { reasoning_effort: "high" } } },
  ] : []),
  ...(N ? [
    { label: "nvidia grok-4.6", ...nvidia(N), model: process.env.PROBE_GROK_MODEL || "xai/xai/grok-4.6", variants: { "today (template kwargs)": { chat_template_kwargs: { enable_thinking: true }, think: true }, "default(no field)": {}, low: { reasoning_effort: "low" }, high: { reasoning_effort: "high" }, xhigh: { reasoning_effort: "xhigh" } } },
    { label: "nvidia gpt-5.6-sol", ...nvidia(N), model: process.env.PROBE_GPT_MODEL || "openai/openai/gpt-5.6-sol", variants: { "today (template kwargs)": { chat_template_kwargs: { enable_thinking: true }, think: true }, "default(no field)": {}, none: { reasoning_effort: "none" }, low: { reasoning_effort: "low" }, high: { reasoning_effort: "high" } } },
  ] : []),
  { label: "local llama.cpp", ...local, model: process.env.PROBE_LLAMA_MODEL || "", optional: true, variants: { "today (enable_thinking true)": { chat_template_kwargs: { enable_thinking: true }, think: true }, "reasoning_effort none": { reasoning_effort: "none", chat_template_kwargs: { enable_thinking: false } } } },
];

// Every key this process knows is masked, whatever its length, in any text that may be echoed.
const redact = (text, ...keys) => [O, N, ...keys].filter(Boolean).reduce((value, key) => value.replaceAll(key, "[redacted]"), String(text));

async function once(target, name, extra, maxTokens = MAX, withTools = true) {
  const started = performance.now(); let first = 0, reasoning = 0, content = 0, usage = null, finish = "", timings = null, served = "", calls = 0;
  const headers = { "content-type": "application/json", ...(target.key ? { authorization: `Bearer ${target.key}` } : {}) };
  const body = { model: target.model, messages: PROMPT, stream: true, stream_options: { include_usage: true }, max_tokens: maxTokens, temperature: 0.3, ...(withTools ? { tools: TOOL } : {}), ...extra };
  let response;
  try { response = await fetch(`${target.base}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(180000) }); }
  catch (error) { return { label: target.label, variant: name, status: "fetch-failed", error: redact(error.message, target.key).slice(0, 160) }; }
  if (!response.ok) return { label: target.label, variant: name, status: response.status, error: redact(await response.text(), target.key).replace(/\s+/g, " ").slice(0, 220) };
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = "";
  for (;;) {
    const part = await reader.read(); if (part.done) break;
    buffer += decoder.decode(part.value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim(); if (data === "[DONE]") continue;
      let parsed; try { parsed = JSON.parse(data); } catch { continue; }
      if (parsed.usage) usage = parsed.usage; if (parsed.timings) timings = parsed.timings; if (parsed.model) served = parsed.model;
      const choice = parsed.choices?.[0]; if (choice?.finish_reason) finish = choice.finish_reason;
      const delta = choice?.delta ?? {};
      const thought = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
      if ((typeof thought === "string" && thought) || delta.content || delta.tool_calls) first ||= performance.now();
      if (typeof thought === "string") reasoning += thought.length;
      if (typeof delta.content === "string") content += delta.content.length;
      if (delta.tool_calls) calls += 1;
    }
  }
  // Generation rate counts from the first streamed token, so prefill time is excluded.
  const ended = performance.now(), ms = ended - started, genMs = Math.max(1, first ? ended - first : ms);
  const completion = usage?.completion_tokens ?? timings?.predicted_n ?? null;
  return { label: target.label, variant: name, status: 200, finish, served, ttftMs: first ? Math.round(first - started) : null, totalMs: Math.round(ms),
    promptTokens: usage?.prompt_tokens ?? timings?.prompt_n ?? null, completionTokens: completion,
    reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? null, reasoningChars: reasoning, contentChars: content, toolCallDeltas: calls,
    tokPerSec: completion ? Number((completion / (genMs / 1000)).toFixed(1)) : null,
    llamaTimings: timings ? { prompt_n: timings.prompt_n, prompt_ms: Math.round(timings.prompt_ms), cache_n: timings.cache_n, predicted_n: timings.predicted_n, predicted_ms: Math.round(timings.predicted_ms) } : null };
}

// /api/show is public model metadata; no key is sent.
async function showThinking(model) {
  try {
    const response = await fetch("https://ollama.com/api/show", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }), signal: AbortSignal.timeout(10000) });
    const data = await response.json(); return data.thinking ?? null;
  } catch { return null; }
}

// Offline: a loopback fake that streams reasoning, content, usage and llama.cpp
// timings, and rejects one variant with an error that echoes the Authorization header.
async function selfTest() {
  const server = createServer((request, response) => {
    let text = ""; request.on("data", c => text += c); request.on("end", () => {
      const body = JSON.parse(text);
      if (body.reasoning_effort === "bogus") { response.writeHead(400); response.end(`bad reasoning_effort for key ${request.headers.authorization}`); return; }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ model: "fake", choices: [{ delta: { reasoning_content: "think think" } }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "$6.00" } }] })}\n\n`);
      response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 12, completion_tokens_details: { reasoning_tokens: 8 } }, timings: { prompt_n: 50, prompt_ms: 20.4, cache_n: 30, predicted_n: 12, predicted_ms: 99.1 } })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const key = "secret-key-12345";
  const target = { label: "fake", base: `http://127.0.0.1:${server.address().port}/v1`, key, model: "fake" };
  const ok = await once(target, "ok", {}), bad = await once(target, "bad", { reasoning_effort: "bogus" });
  server.close();
  const output = JSON.stringify({ ok, bad }, null, 1);
  const pass = ok.status === 200 && ok.reasoningChars === 11 && ok.contentChars === 5 && ok.reasoningTokens === 8 && ok.llamaTimings.cache_n === 30
    && ok.tokPerSec > 0 && ok.ttftMs <= ok.totalMs && bad.status === 400 && bad.error.includes("[redacted]") && !output.includes(key);
  console.log(output); console.log(pass ? "SELF-TEST PASS" : "SELF-TEST FAIL"); process.exit(pass ? 0 : 1);
}

if (args["self-test"]) await selfTest();
const results = [];
for (const target of targets.filter(t => !args.only || t.label.includes(args.only))) {
  if (target.optional) {
    try { const models = await (await fetch(`${target.base}/models`, { signal: AbortSignal.timeout(2000) })).json(); target.model ||= models.data?.[0]?.id; }
    catch { console.log(`skip ${target.label}: not reachable`); continue; }
  }
  if (target.base.includes("ollama.com")) console.log(`${target.label} api/show thinking =`, JSON.stringify(await showThinking(target.model)));
  for (const [name, extra] of Object.entries(target.variants)) {
    const result = await once(target, name, extra); results.push(result);
    console.log([result.label.padEnd(26), String(result.variant).padEnd(28), String(result.status).padEnd(4), (result.finish || "").padEnd(10),
      `ttft=${result.ttftMs ?? "-"}ms`, `total=${result.totalMs ?? "-"}ms`, `out=${result.completionTokens ?? "-"}`, `reason=${result.reasoningTokens ?? "-"}tok/${result.reasoningChars ?? "-"}ch`,
      `answer=${result.contentChars ?? "-"}ch`, `${result.tokPerSec ?? "-"}tok/s`, result.error ? `ERR ${result.error}` : ""].join("  "));
  }
  // Does the provider accept a 32k per-response cap with tools? One tiny request.
  const cap = await once(target, "cap 32768", {}, 32768); results.push(cap);
  console.log(`${target.label.padEnd(26)} max_tokens=32768 accepted: ${cap.status === 200 ? "yes" : `NO (${cap.status} ${cap.error ?? ""})`}`);
}
const repo = fileURLToPath(new URL("../", import.meta.url)), folder = join(repo, "tests", ".tmp", "speed-design");
mkdirSync(folder, { recursive: true });
const file = join(folder, `probe-results-${Date.now()}.json`);
writeFileSync(file, redact(JSON.stringify(results, null, 1))); console.log(`saved ${relative(process.cwd(), file) || file}`);
