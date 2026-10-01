// Live thinking-budget probe for a local llama-server (run by hand; never by the app or the test suite).
// Starts the given llama-server binary with one model on an ephemeral loopback port, or attaches to a running
// server with --url, then:
//   detect:  which request field caps thinking per request (a small budget against the same request without it),
//   measure: time to the first answer token and thinking length at Off, each budget and High for one fixed prompt,
//   app:     the same for the app's own Off, Low, Medium and High as lib/reasoning.ts sends them to the served model and
//            its chat template (efforts included); run it with --experimental-strip-types --import ./tests/register.mjs.
// It stops only the server it started, by that child's own PID, and never touches another process. No key is
// read or sent. Results: tests/.tmp/reasoning-budget/probe-<time>.json, with the server's log beside it.
//
//   node scripts/probe-reasoning-budget.mjs --model=C:/models/Laguna-XS-2.1-Q4_K_M.gguf [--server=C:/llama/llama-server.exe]
//   node scripts/probe-reasoning-budget.mjs --url=http://127.0.0.1:8080/v1          # a server that already runs
//   options: --phase=detect|measure|all|app (all)  --ctx=16384  --repeat=2  --budgets=512,1024,2048,4096
//            --max=12000 (max_tokens)  --temperature=0.3  --field=reasoning_budget_tokens
//            --message[="…"]  also measure each budget with this closing message (reasoning_budget_message)
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, "").split(/=(.*)/s)).map(([k, v]) => [k, v ?? true]));
const PHASE = String(args.phase ?? "all"), REPEAT = Number(args.repeat ?? 2), MAX = Number(args.max ?? 12000), CTX = Number(args.ctx ?? 16384);
const TEMPERATURE = Number(args.temperature ?? 0.3), BUDGETS = String(args.budgets ?? "512,1024,2048,4096").split(",").map(Number).filter(n => n > 0);
const folder = join(fileURLToPath(new URL("../", import.meta.url)), "tests", ".tmp", "reasoning-budget"), stamp = Date.now();
mkdirSync(folder, { recursive: true });

// One fixed prompt with a checkable answer (153), long enough to think about for thousands of tokens.
const ANSWER = /\b153\b/;
const PROMPT = [
  { role: "system", content: "You are a careful assistant. Think the problem through, then give a short final answer." },
  { role: "user", content: "In how many different ways can a 3 by 8 rectangle be tiled with 1 by 2 dominoes? Give the number and one sentence on how you got it." },
];
// Request fields that might carry a per-request budget: the names llama-server's binary contains, a template kwarg
// and Anthropic's shape on the OpenAI-compatible route.
const CANDIDATES = {
  thinking_budget_tokens: n => ({ thinking_budget_tokens: n }),
  reasoning_budget_tokens: n => ({ reasoning_budget_tokens: n }),
  reasoning_budget: n => ({ reasoning_budget: n }),
  "chat_template_kwargs.reasoning_budget": n => ({ chat_template_kwargs: { enable_thinking: true, reasoning_budget: n } }),
  "thinking.budget_tokens": n => ({ thinking: { type: "enabled", budget_tokens: n } }),
};
const ON = { chat_template_kwargs: { enable_thinking: true } }, OFF = { chat_template_kwargs: { enable_thinking: false } };
// What llama-server appends to the thinking when the budget runs out, before it ends the thinking (the app's own text).
const MESSAGE = typeof args.message === "string" ? args.message : "\n\nI have reached my thinking budget, so I will stop here and act on what I have.\n";

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer(); probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

let child = null;
async function startServer() {
  const server = String(args.server ?? "C:/llama/llama-server.exe"), model = String(args.model ?? "");
  if (!model) throw new Error("Give --model=<file.gguf> or --url=<running server>.");
  const port = await freePort(), log = createWriteStream(join(folder, `server-${stamp}.log`));
  // The app's own launch (lib/localModels.ts) with a small window; checkpoints as the app sets them for SWA/hybrid models.
  const flags = ["--model", model, "--alias", basename(model, ".gguf"), "--host", "127.0.0.1", "--port", String(port), "--n-gpu-layers", "99",
    "--ctx-size", String(CTX), "--jinja", "--checkpoint-min-step", "1024", "--ctx-checkpoints", "8", "--cache-ram", "0", ...(args.extra ? String(args.extra).split(/\s+/) : [])];
  child = spawn(server, flags, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  child.stderr.pipe(log);
  writeFileSync(join(folder, "server.pid"), String(child.pid));
  console.log(`started ${basename(server)} pid ${child.pid} on port ${port}: ${basename(model)}`);
  const exited = new Promise(resolve => child.once("exit", code => resolve(code)));
  const base = `http://127.0.0.1:${port}`, deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    const status = await Promise.race([exited.then(code => `exit ${code}`), fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) }).then(r => r.status, () => 0)]);
    if (typeof status === "string") throw new Error(`llama-server ${status}; see ${join(folder, `server-${stamp}.log`)}`);
    if (status === 200) return `${base}/v1`;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("llama-server did not become healthy in 15 minutes.");
}
async function stopServer() {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.kill();
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 15000))]);
  console.log(child.exitCode === null && child.signalCode === null ? `pid ${child.pid} did not exit yet` : `stopped pid ${child.pid}`);
}

async function tokenCount(base, text) {
  if (!text) return 0;
  try {
    const response = await fetch(`${base.replace(/\/v1$/, "")}/tokenize`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text, add_special: false }) });
    return (await response.json()).tokens?.length ?? null;
  } catch { return null; }
}

/** One streamed request: the app's wire, plus `extra`. Times count from dispatch. */
async function once(base, label, extra, seed) {
  const body = { model: "local", messages: PROMPT, stream: true, stream_options: { include_usage: true }, max_tokens: MAX, temperature: TEMPERATURE, seed, ...extra };
  const started = performance.now();
  let first = 0, firstAnswer = 0, reasoning = "", content = "", chunks = 0, finish = "", timings = null, usage = null;
  const response = await fetch(`${base}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20 * 60_000) });
  if (!response.ok) return { label, seed, status: response.status, error: (await response.text()).replace(/\s+/g, " ").slice(0, 300) };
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
      if (parsed.timings) timings = parsed.timings; if (parsed.usage) usage = parsed.usage;
      const choice = parsed.choices?.[0]; if (choice?.finish_reason) finish = choice.finish_reason;
      const delta = choice?.delta ?? {}, thought = delta.reasoning_content ?? delta.reasoning;
      if (typeof thought === "string" && thought) { first ||= performance.now(); reasoning += thought; chunks += 1; }
      if ((typeof delta.content === "string" && delta.content) || delta.tool_calls) { first ||= performance.now(); firstAnswer ||= performance.now(); content += delta.content ?? ""; }
    }
  }
  const ms = performance.now() - started;
  return { label, seed, status: 200, finish, ttftMs: first ? Math.round(first - started) : null, firstAnswerMs: firstAnswer ? Math.round(firstAnswer - started) : null, totalMs: Math.round(ms),
    reasoningChars: reasoning.length, reasoningChunks: chunks, reasoningTokens: await tokenCount(base, reasoning), answerChars: content.length,
    correct: ANSWER.test(content), outputTokens: usage?.completion_tokens ?? timings?.predicted_n ?? null, promptTokens: usage?.prompt_tokens ?? null,
    decodeTps: timings?.predicted_per_second ? Number(timings.predicted_per_second.toFixed(1)) : null, reasoningTail: reasoning.slice(-160), answer: content.slice(0, 240) };
}

const show = r => console.log([r.label.padEnd(44), String(r.seed).padStart(2), String(r.status).padEnd(4), (r.finish ?? "").padEnd(7),
  `first=${r.ttftMs ?? "-"}ms`, `answer=${r.firstAnswerMs ?? "-"}ms`, `total=${r.totalMs ?? "-"}ms`, `think=${r.reasoningTokens ?? "-"}tok/${r.reasoningChunks ?? "-"}chunks/${r.reasoningChars ?? "-"}ch`,
  `out=${r.outputTokens ?? "-"}`, `${r.decodeTps ?? "-"}tok/s`, r.correct === undefined ? "" : r.correct ? "correct" : "WRONG", r.error ? `ERR ${r.error}` : ""].join("  "));

const results = { started: new Date(stamp).toISOString(), model: args.model ?? args.url, ctx: CTX, max: MAX, temperature: TEMPERATURE, detect: [], measure: [] };
const out = join(folder, `probe-${stamp}.json`);
const save = () => writeFileSync(out, JSON.stringify(results, null, 1));
try {
  const base = args.url ? String(args.url).replace(/\/$/, "") : await startServer();
  if (PHASE === "detect" || PHASE === "all") {
    const baseline = await once(base, "on, no budget", ON, 1); show(baseline); results.detect.push(baseline);
    for (const [name, field] of Object.entries(CANDIDATES)) {
      const r = await once(base, `on + ${name}=64`, { ...ON, ...field(64) }, 1); show(r); results.detect.push({ ...r, field: name });
    }
    // Whether the budget's closing message can also be set per request.
    const r = await once(base, "on + reasoning_budget_tokens=64 + message", { ...ON, reasoning_budget_tokens: 64, reasoning_budget_message: MESSAGE }, 1); show(r);
    results.detect.push({ ...r, field: "reasoning_budget_message", messageSeen: r.reasoningTail?.includes(MESSAGE.trim().slice(0, 20)) ?? false });
    save();
  }
  if (PHASE === "measure" || PHASE === "all") {
    const field = String(args.field ?? "reasoning_budget_tokens");
    const levels = [["Off", OFF], ...BUDGETS.flatMap(n => [[`budget ${n}`, { ...ON, [field]: n }],
      ...(args.message ? [[`budget ${n} + message`, { ...ON, [field]: n, reasoning_budget_message: MESSAGE }]] : [])]), ["High (no budget)", ON]];
    for (let seed = 1; seed <= REPEAT; seed += 1) for (const [label, extra] of levels) { const r = await once(base, label, extra, seed); show(r); results.measure.push(r); save(); }
  }
  if (PHASE === "app") {
    // The request fields a run sends at each level, from the server's own /props (template and build), as in lib/modelContext.ts.
    const { capsThinking, reasoningFields, reasoningLabel, resolveReasoning } = await import("../lib/reasoning.ts");
    const { templateReasoning } = await import("../lib/templateReasoning.ts");
    const props = await (await fetch(`${base.replace(/\/v1$/, "")}/props`)).json();
    const facts = { family: "llama", model: "local", legacyEnable: true, template: templateReasoning(props.chat_template), budget: capsThinking(props.build_info) };
    for (let seed = 1; seed <= REPEAT; seed += 1) for (const choice of ["off", "low", "medium", "high"]) {
      const wire = resolveReasoning({ ...facts, choice }).wire;
      const r = await once(base, `${choice} (${reasoningLabel(wire)})`, reasoningFields(wire, { chatTemplateKwargs: true, thinkField: true }), seed);
      show(r); results.measure.push(r); save();
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1;
} finally {
  await stopServer(); save(); console.log(`saved ${out}`);
}
