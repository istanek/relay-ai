/** Local telemetry only. No prompts, keys, model calls or database writes. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const [runId, profile = join(process.env.APPDATA || join(homedir(), ".config"), "spark-chat")] = process.argv.slice(2);
if (!runId) throw new Error("Usage: node scripts/scene-benchmark.mjs RUN_ID [PROFILE_PATH]");
const db = new DatabaseSync(join(profile, "spark-chat.db"), { readOnly: true, timeout: 1000 });
try {
  const run = db.prepare("SELECT status,model,started,ended,stats FROM runs WHERE id=?").get(runId);

  const times = db.prepare("SELECT ended-started AS ms FROM tool_operations WHERE run_id=? AND tool='mcp_call' AND ended IS NOT NULL ORDER BY ms").all(runId);
  const errors = db.prepare("SELECT count(*) AS n FROM messages WHERE run_id=? AND name='mcp_call' AND state='error'").get(runId).n;
  const stats = JSON.parse(run?.stats || "{}");
  let finished;
  const rounds = [];
  try {
    for (const line of readFileSync(join(profile, "logs", "spark-chat.log"), "utf8").split(/\r?\n/)) {
      if (!line.includes(runId)) continue;
      try {
        const x = JSON.parse(line);
        if (x.runId === runId && x.event === "run.round") rounds.push(x);
        if (x.runId === runId && x.event === "run.finished") finished = x;
      } catch { /* A live log may end in a partial line. */ }
    }
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (!run && !finished) throw new Error("Run not found in this profile or active log.");
  const measured = stats.speed?.measured ?? finished?.rounds;
  const percentile = f => times[Math.ceil(times.length*f)-1]?.ms ?? null;
  const seconds = ms => ms == null ? null : Math.round(ms / 100) / 10;
  const complete = rounds.length > 0 && rounds.length === measured && rounds.every(x => Number.isFinite(x.ttftMs));
  const baseline = { wallSeconds: 10078, requests: 259, toFirstTokenSeconds: 7520.2, mcpErrors: 38, mcpMedianMs: 275, mcpP95Ms: 4582, compactions: 0 };
  const actual = { wallSeconds: run?.ended ? seconds(run.ended-run.started) : seconds(finished?.ms), requests: measured ?? null,
    toFirstTokenSeconds: complete ? seconds(rounds.reduce((sum,r) => sum+r.ttftMs,0)) : null, mcpErrors: run ? errors : null,
    mcpMedianMs: percentile(.5), mcpP95Ms: percentile(.95), compactions: stats.speed?.compactions ?? finished?.compactions ?? null };
  console.log({ model:run?.model ?? rounds[0]?.model, status:run?.status ?? finished?.status,
    maxPrompt:stats.speed?.promptTokensMax ?? (complete ? Math.max(...rounds.map(r => r.promptTokens || 0)) : null),
    cacheHitPct:stats.speed?.cacheHitPct ?? finished?.cacheHitPct ?? "unknown", singleCallRounds:complete ? rounds.filter(x=>x.calls===1).length : null });
  console.table({ "Original cottage, GLM 5.3 Flash":baseline, "Selected run":actual });
  console.log("Review the matching photos, floor plan, collision routes and renderer observations separately.");
} finally { db.close(); }
