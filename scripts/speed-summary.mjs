// Per-round speed summary of an app log (spark-chat.log, JSON lines). The owner
// runs it on his own log; scripts/live-small-code.mjs runs it on its temp log.
// Reads only run.started / run.capacity / run.round / run.finished lines, which
// carry numbers and ids, never prompt or reply text. run.capacity and run.round
// come with the speed telemetry; older logs show run totals only.
//
//   node scripts/speed-summary.mjs <path to spark-chat.log> [runId]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const EVENTS = new Set(["run.started", "run.capacity", "run.round", "run.finished"]);
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : "-";
const s = ms => ms === undefined || ms === null ? "-" : `${(ms / 1000).toFixed(1)}s`;

/** One block of text lines per run, in log order; `runId` limits it to one run. */
export function speedSummary(logText, runId) {
  const runs = new Map();
  for (const line of String(logText).split(/\r?\n/)) {
    let row; try { row = JSON.parse(line); } catch { continue; }
    if (!row?.runId || !EVENTS.has(row.event) || (runId && row.runId !== runId)) continue;
    const run = runs.get(row.runId) ?? { started: null, capacity: [], rounds: [], finished: null };
    runs.set(row.runId, run);
    if (row.event === "run.round") run.rounds.push(row);
    else if (row.event === "run.capacity") run.capacity.push(row);
    else if (row.event === "run.started") run.started = row;
    else run.finished = row;
  }
  const out = [];
  for (const [id, run] of runs) {
    const cap = run.capacity[0] ?? {}, first = run.rounds[0] ?? {}, done = run.finished;
    const model = cap.model ?? first.model ?? run.started?.model ?? "", source = cap.src ?? first.src ?? cap.endpoint ?? run.started?.endpoint ?? "?";
    out.push("", `${id}  ${model} (${source})${run.started?.worker ? " worker" : ""}  ctx ${cap.ctx ?? "?"} [${cap.ctxSource ?? "?"}]  out ${cap.outputCeiling ?? "?"}  status ${done?.status ?? "running"}`);
    if (done?.ms !== undefined) out.push(`  total ${s(done.ms)}  rounds ${done.rounds ?? "-"}  tool calls ${done.toolCalls ?? "-"}  prompt ${done.promptTokens ?? "-"}  completion ${done.completionTokens ?? "-"}`);
    if (!run.rounds.length) { out.push("  (no run.round lines; this build does not log per-round speed)"); continue; }
    // think: thinking tokens of the round, and after a slash the thinking budget it sent (Low and Medium on llama.cpp).
    out.push("round kind      maxTok  prompt  cached  hit   prefix front  prefillMs ttft   1stText stream  out    think%  think       finish");
    for (const r of run.rounds) {
      const chars = (r.thinkChars ?? 0) + (r.textChars ?? 0) + (r.argChars ?? 0);
      out.push([String(r.round).padEnd(5), String(r.kind ?? r.outcome).padEnd(9), String(r.maxTokens ?? "").padStart(6), String(r.promptTokens ?? "-").padStart(7), String(r.cachedTokens ?? "-").padStart(7),
        pct(r.cachedTokens ?? 0, r.cachedTokens === undefined ? 0 : r.promptTokens).padStart(5), pct(r.prefixChars ?? 0, r.prefixChars === undefined ? 0 : r.wireChars).padStart(6),
        (r.prefixChars !== undefined && r.sysChars !== undefined && r.prefixChars < r.sysChars ? "YES" : "").padStart(5),
        String(r.prefillMs ?? "-").padStart(9), s(r.ttftMs).padStart(6), s(r.firstContentMs).padStart(7), s(r.streamMs).padStart(6), String(r.outputTokens ?? "-").padStart(6),
        pct(r.thinkChars ?? 0, chars).padStart(7), `${r.reasoningTokens ?? "-"}${r.reasoningBudget ? `/${r.reasoningBudget}` : ""}`.padStart(11), r.finish ?? r.outcome ?? ""].join(" "));
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [file, only] = process.argv.slice(2);
  if (!file) { console.error("usage: node scripts/speed-summary.mjs <path to spark-chat.log> [runId]"); process.exit(2); }
  const lines = speedSummary(readFileSync(file, "utf8"), only);
  console.log(lines.length ? lines.join("\n") : "No run lines in this log.");
}
