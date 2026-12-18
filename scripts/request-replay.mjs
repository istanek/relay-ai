#!/usr/bin/env node
/**
 * Sends one recorded model request again, several times as it was and several times per variant, and counts what
 * came back.
 *
 *   node scripts/request-replay.mjs <recording.json> --to <provider base URL> [--repeat 8] [--variants variants.json]
 *     [--extract tasks.*.bot_id] [--extract-from delegate_tasks] [--model id] [--seconds 300] [--out folder]
 *
 * The recording is a file of scripts/request-recorder.mjs, a recorded moment the app kept by itself
 * (lib/review/recordedMoments.ts), or a bare request body. --variants names a JSON file of
 * { "name": [transforms] } (scripts/request-replay-core.mjs lists the transforms); without it the recording is sent as
 * it was. --extract reads a path from the arguments of the first tool call (or of the call named by --extract-from), so
 * that a decision such as "which teammate got the task" is counted and not just "it called delegate_tasks".
 *
 * This sends real requests to the server you name: every one costs what a request costs there, and a local model is
 * loaded by the first. The key, if the server needs one, comes from SPARK_REPLAY_KEY in the environment and is never
 * an argument. Only OpenAI-compatible chat completions are replayed. The report holds what was decided, sizes and
 * times, never the text of a request or of an answer.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { applyTransforms, readAnswer, readVariants, replayMarkdown, signature, summarizeReplays } from "./request-replay-core.mjs";

/** The request body and the path it was sent to, from a recorder's file or from a bare body. */
export function readRecording(value) {
  const body = value?.body && Array.isArray(value.body.messages) ? value.body : value;
  if (!body || !Array.isArray(body.messages)) throw new Error("This is neither a recorded request nor a request body with messages.");
  const path = typeof value?.path === "string" && value.body ? value.path : null;
  if (path && !/\/chat\/completions$/.test(path.split("?")[0])) throw new Error(`Only chat completions are replayed; this recording went to ${path}.`);
  return { body, path };
}

/** One request: what it decided and how long it took. A failure is an outcome, not an exception. */
async function send(url, body, { key, seconds }) {
  const started = performance.now();
  try {
    const response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(seconds * 1000),
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) });
    if (!response.ok) { await response.body?.cancel(); return { error: String(response.status), ms: Math.round(performance.now() - started), firstMs: null }; }
    let text = "", firstMs = null;
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      firstMs ??= Math.round(performance.now() - started);
      text += decoder.decode(chunk, { stream: true });
    }
    return { answer: readAnswer(text + decoder.decode(), body.stream === true), ms: Math.round(performance.now() - started), firstMs };
  } catch (error) {
    return { error: error?.name === "TimeoutError" ? "timeout" : "no answer", ms: Math.round(performance.now() - started), firstMs: null };
  }
}

/**
 * Replays a recording. to: the provider's base URL; the recorded path is used on its origin when the recording has one,
 * otherwise <to>/chat/completions. Returns the rows and their summary; nothing is written here.
 */
export async function replayRecording({ recording, to, variants, repeat = 8, extract, extractFrom, model, key, seconds = 300, onRow }) {
  const { body, path } = readRecording(recording), base = new URL(to);
  const url = path ? new URL(path, base.origin).href : `${to.replace(/\/$/, "")}/chat/completions`;
  // Every variant is built before anything is sent: a mistake in the last one must not cost the requests of the first.
  const bodies = Object.entries(readVariants(variants)).map(([name, transforms]) => [name, applyTransforms(model ? { ...body, model } : body, transforms)]);
  const rows = [];
  for (let attempt = 1; attempt <= repeat; attempt++) for (const [variant, variantBody] of bodies) {
    const outcome = await send(url, variantBody, { key, seconds });
    const row = { variant, attempt, signature: signature(outcome, { extract, extractFrom }), ms: outcome.ms, firstMs: outcome.firstMs,
      thoughtChars: outcome.answer?.reasoning.length ?? 0, answerChars: outcome.answer?.content.length ?? 0, calls: outcome.answer?.calls.map(call => call.name) ?? [],
      finish: outcome.answer?.finish ?? null, promptTokens: outcome.answer?.promptTokens ?? null, completionTokens: outcome.answer?.completionTokens ?? null };
    rows.push(row); onRow?.(row);
  }
  return { rows, summary: summarizeReplays(rows), model: model ?? body.model ?? null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), named = new Set(["--to", "--repeat", "--variants", "--extract", "--extract-from", "--model", "--seconds", "--out"]);
  const usage = "node scripts/request-replay.mjs <recording.json> --to <provider base URL> [--repeat 1..50] [--variants variants.json] "
    + "[--extract path] [--extract-from tool] [--model id] [--seconds 10..900] [--out folder]";
  const fail = message => { console.error(message); process.exit(2); };
  const files = [], options = {};
  for (let index = 0; index < args.length; index++) {
    if (!args[index].startsWith("--")) files.push(args[index]);
    else if (!named.has(args[index]) || !args[index + 1] || args[index + 1].startsWith("--")) fail(`Unknown option or missing value: ${args[index]}\n${usage}`);
    else options[args[index].slice(2)] = args[++index];
  }
  if (files.length !== 1 || !options.to) fail(usage);
  const number = (name, fallback, min, max) => { const value = Number(options[name] ?? fallback); if (!Number.isInteger(value) || value < min || value > max) fail(`--${name} must be ${min}..${max}.`); return value; };
  const repeat = number("repeat", 8, 1, 50), seconds = number("seconds", 300, 10, 900);
  let to; try { to = new URL(options.to); } catch { fail("--to is not a URL."); }
  if (!["http:", "https:"].includes(to.protocol) || to.username || to.password) fail("Use an HTTP(S) URL without credentials in it; a key comes from SPARK_REPLAY_KEY.");
  try {
    const read = file => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { throw new Error(`Cannot read ${file} as JSON.`); } };
    const result = await replayRecording({ recording: read(files[0]), to: options.to, variants: options.variants ? read(options.variants) : undefined, repeat, seconds,
      extract: options.extract, extractFrom: options["extract-from"], model: options.model, key: process.env.SPARK_REPLAY_KEY,
      onRow: row => console.error(`${row.variant} #${row.attempt}: ${row.signature} (${row.ms} ms)`) });
    const markdown = replayMarkdown(result.summary, { recording: basename(files[0]), model: result.model, repeat });
    if (options.out) {
      mkdirSync(options.out, { recursive: true });
      writeFileSync(join(options.out, "results.json"), JSON.stringify({ schema: "request-replay-v1", created: new Date().toISOString(), recording: basename(files[0]),
        model: result.model, repeat, extract: options.extract ?? null, summary: result.summary, rows: result.rows }, null, 2) + "\n");
      writeFileSync(join(options.out, "report.md"), markdown);
    }
    console.log(markdown);
    // Nothing but failures is not a measurement.
    process.exitCode = result.rows.every(row => row.signature.startsWith("error")) ? 1 : 0;
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
