/**
 * Recorded model requests, replayed with one thing changed.
 *
 * Whether a change of wording, of a field or of a thinking level makes a model decide differently cannot be read from
 * one run: the same request gives different answers. What works is to take the exact request the app sent, send it
 * again several times as it was and several times with the one change, and count what came back. That was done by hand
 * on 2026-12-06 and 2026-12-07 (which fields make a thinking model answer after a cut thought; whether a line about a
 * teammate's record moves the owner's choice of teammate, eight replays each way). This module is that method as code:
 * the transforms that make a variant, the reading of a streamed answer, and the count.
 *
 * It holds no network code and imports nothing from lib/, so the tests run it as it is. A recording is one request
 * body as it went on the wire (scripts/request-recorder.mjs writes them); it holds a whole conversation and belongs
 * outside the repository. A result keeps what was decided and how long it took, never the text of an answer.
 */
export const RECORDING_SCHEMA = "recorded-request-v1";
const clone = value => structuredClone(value);
const isObject = value => value && typeof value === "object" && !Array.isArray(value);

function setPath(target, path, value, remove = false) {
  const keys = path.split(".");
  let at = target;
  for (const key of keys.slice(0, -1)) {
    if (!isObject(at[key]) && !Array.isArray(at[key])) { if (remove) return; at[key] = {}; }
    at = at[key];
  }
  if (remove) delete at[keys.at(-1)]; else at[keys.at(-1)] = value;
}

/**
 * A variant is a list of transforms applied in order to a copy of the recorded body:
 *   { set: { "reasoning_effort": "low", "chat_template_kwargs.enable_thinking": false } }   fields by dotted path
 *   { unset: ["reasoning_effort"] }
 *   { appendSystem: "text" }             to the first system message, or as one when the request has none
 *   { replaceText: { from, to } }        in every message's text; a `from` that occurs nowhere is an error
 *   { dropTool: "update_plan" }          a tool the request offers; one it does not offer is an error
 * A transform that changes nothing would give a variant that silently equals the recording, so it throws.
 */
export function applyTransforms(body, transforms) {
  const next = clone(body);
  if (!Array.isArray(transforms)) throw new Error("A variant is a list of transforms.");
  for (const transform of transforms) {
    const kinds = Object.keys(transform ?? {});
    if (kinds.length !== 1) throw new Error("A transform has exactly one of set, unset, appendSystem, replaceText, dropTool.");
    const [kind] = kinds, value = transform[kind];
    if (kind === "set" && isObject(value)) for (const [path, item] of Object.entries(value)) setPath(next, path, item);
    else if (kind === "unset" && Array.isArray(value)) for (const path of value) setPath(next, path, undefined, true);
    else if (kind === "appendSystem" && typeof value === "string" && value) {
      const system = (next.messages ?? []).find(message => message.role === "system" && typeof message.content === "string");
      if (system) system.content += value;
      else next.messages = [{ role: "system", content: value }, ...(next.messages ?? [])];
    } else if (kind === "replaceText" && typeof value?.from === "string" && value.from && typeof value.to === "string") {
      let found = 0;
      const swap = text => { found += text.split(value.from).length - 1; return text.replaceAll(value.from, value.to); };
      for (const message of next.messages ?? []) {
        if (typeof message.content === "string") message.content = swap(message.content);
        else if (Array.isArray(message.content)) for (const part of message.content) if (typeof part?.text === "string") part.text = swap(part.text);
      }
      if (!found) throw new Error(`replaceText: ${JSON.stringify(value.from.slice(0, 60))} occurs in no message of the recording.`);
    } else if (kind === "dropTool" && typeof value === "string") {
      const before = next.tools?.length ?? 0;
      next.tools = (next.tools ?? []).filter(tool => tool?.function?.name !== value);
      if (next.tools.length === before) throw new Error(`dropTool: the recording does not offer ${value}.`);
    } else throw new Error(`Unknown or malformed transform: ${JSON.stringify(transform).slice(0, 120)}`);
  }
  return next;
}

/** The variants of a file, each a list of transforms; with no file, the recording as it was. */
export function readVariants(value) {
  if (value === undefined) return { recorded: [] };
  if (!isObject(value) || !Object.keys(value).length || !Object.values(value).every(Array.isArray)) throw new Error("A variants file is an object of name: [transforms].");
  return value;
}

/** What one answer was, from its streamed lines or its JSON: text, thought, calls and how it ended. Never kept whole. */
export function readAnswer(text, streamed) {
  const answer = { content: "", reasoning: "", calls: [], finish: null, promptTokens: null, completionTokens: null };
  const take = (choice, usage) => {
    const delta = choice?.delta ?? choice?.message ?? {};
    if (typeof delta.content === "string") answer.content += delta.content;
    for (const field of ["reasoning_content", "reasoning"]) if (typeof delta[field] === "string") answer.reasoning += delta[field];
    for (const call of delta.tool_calls ?? []) {
      const slot = answer.calls[call.index ?? answer.calls.length] ??= { name: "", arguments: "" };
      if (call.function?.name) slot.name += call.function.name;
      if (typeof call.function?.arguments === "string") slot.arguments += call.function.arguments;
    }
    if (choice?.finish_reason) answer.finish = choice.finish_reason;
    if (usage) { answer.promptTokens = usage.prompt_tokens ?? answer.promptTokens; answer.completionTokens = usage.completion_tokens ?? answer.completionTokens; }
  };
  if (!streamed) { const data = JSON.parse(text); take(data.choices?.[0], data.usage); }
  else for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let data; try { data = JSON.parse(payload); } catch { continue; }
    take(data.choices?.[0], data.usage);
  }
  answer.calls = answer.calls.filter(Boolean);
  return answer;
}

/** The values at a path through a call's parsed arguments; `*` goes through every item of an array. */
export function extractPath(value, path) {
  let found = [value];
  for (const key of path.split(".")) found = found.flatMap(item => key === "*" ? (Array.isArray(item) ? item : []) : item !== null && typeof item === "object" && key in item ? [item[key]] : []);
  return found.map(item => typeof item === "string" ? item : JSON.stringify(item));
}

/**
 * One answer as what it decided: "error 502", "empty", "answer", "cut" (ended at the response limit with nothing
 * usable) or "calls a,b", with the extracted values in brackets when a path was asked for. extract is read from the
 * arguments of the first call, or of the first call named extractFrom.
 */
export function signature(outcome, { extract, extractFrom } = {}) {
  if (outcome.error) return `error ${outcome.error}`;
  const answer = outcome.answer;
  if (answer.calls.length) {
    let values = "";
    if (extract) {
      const call = extractFrom ? answer.calls.find(item => item.name === extractFrom) : answer.calls[0];
      let args; try { args = JSON.parse(call?.arguments || "null"); } catch { args = null; }
      values = ` [${args === null ? "unreadable arguments" : extractPath(args, extract).join(", ")}]`;
    }
    return `calls ${answer.calls.map(call => call.name).join(",")}${values}`;
  }
  if (answer.content.trim()) return answer.finish === "length" ? "answer, cut at the limit" : "answer";
  return answer.finish === "length" ? "cut" : "empty";
}

const median = values => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;
/** Per variant: how often each signature came, and the medians of time and thought. */
export function summarizeReplays(rows) {
  const variants = [...new Set(rows.map(row => row.variant))];
  return variants.map(variant => {
    const mine = rows.filter(row => row.variant === variant), counts = new Map();
    for (const row of mine) counts.set(row.signature, (counts.get(row.signature) ?? 0) + 1);
    return { variant, sent: mine.length, outcomes: [...counts].map(([text, count]) => ({ signature: text, count })).sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature)),
      medianMs: median(mine.map(row => row.ms)), medianFirstMs: median(mine.filter(row => row.firstMs !== null).map(row => row.firstMs)),
      medianThoughtChars: median(mine.map(row => row.thoughtChars)), medianAnswerChars: median(mine.map(row => row.answerChars)) };
  });
}

export function replayMarkdown(summary, { recording, model, repeat }) {
  const lines = ["# Request replay", "", `Recording: ${recording}. Model: ${model ?? "as recorded"}. ${repeat} request(s) per variant.`,
    "Each line is how often an answer of that kind came back. A difference between variants over a handful of requests can be chance: repeat before acting on it.", ""];
  for (const item of summary) {
    lines.push(`## ${item.variant}`, "", `Median time ${item.medianMs ?? "unknown"} ms, to the first output ${item.medianFirstMs ?? "unknown"} ms; `
      + `median thought ${item.medianThoughtChars ?? 0} characters, answer ${item.medianAnswerChars ?? 0}.`, "", "| answers | what came back |", "| --- | --- |",
      ...item.outcomes.map(outcome => `| ${outcome.count} of ${item.sent} | ${outcome.signature.replaceAll("|", "\\|")} |`), "");
  }
  return lines.join("\n");
}
