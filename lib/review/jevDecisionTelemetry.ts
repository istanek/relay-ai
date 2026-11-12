import { db, getRun, newId } from "../storage/db";

export type RoutingCandidate = { choice: string; workflow: "stay" | "specialist" | "coding"; botId: string;
  workerBotId?: string; orchestratorBotId?: string; endpoint?: string; model?: string };
export type RoutingEvidence = { requestBytes: number; stateBytes: number; contextAvailable: number; contextSupplied: number;
  roles: number; rolesExcerpted: number; rolesOmitted: number; descriptionsExcerpted: number;
  hasImages: boolean; artifactBriefSupplied: boolean };
export type RoutingDecisionMetadata = {
  candidates: RoutingCandidate[]; evidence: RoutingEvidence | null;
  source: "jev" | "current_model" | "policy"; choice?: string; decision: "stay" | "specialist" | "coding";
  reason: string; totalMs: number; jevMs: number; currentModelMs: number;
  jevStatus: string; currentModelStatus: string; selectedProbability?: number; confidence?: number;
};

/** Metadata only. This table never contains prompts, persona descriptions, response text or provider URLs. */
export function routingDecisionStore() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS jev_route_decisions (
    id TEXT PRIMARY KEY, batch_id TEXT, source_conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    run_id TEXT REFERENCES runs(id) ON DELETE CASCADE, created INTEGER NOT NULL, metadata TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS jev_route_decisions_batch ON jev_route_decisions(batch_id);
    CREATE INDEX IF NOT EXISTS jev_route_decisions_run ON jev_route_decisions(run_id)`);
  return handle;
}
const id = (value: string) => value.slice(0, 160);
const number = (value: number) => Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
const category = (value: string) => /^[a-z_]{1,64}$/.test(value) ? value : "unknown";

/** Best-effort instrumentation: it cannot change the coordinator's decision or admission. */
export function recordRoutingDecision(batchId: string | undefined, conversationId: string | undefined, input: RoutingDecisionMetadata) {
  try {
    const metadata: RoutingDecisionMetadata = {
      candidates: input.candidates.slice(0, 64).map(row => ({ choice: id(row.choice), workflow: row.workflow, botId: id(row.botId),
        ...(row.workerBotId ? { workerBotId: id(row.workerBotId) } : {}), ...(row.orchestratorBotId ? { orchestratorBotId: id(row.orchestratorBotId) } : {}),
        ...(row.endpoint ? { endpoint: id(row.endpoint) } : {}), ...(row.model ? { model: id(row.model) } : {}) })),
      evidence: input.evidence ? Object.fromEntries(Object.entries(input.evidence).map(([key, value]) => [key, typeof value === "number" ? number(value) : value])) as RoutingEvidence : null,
      source: input.source, ...(input.choice ? { choice: category(input.choice.replace(/\d/g, "")) === "unknown" ? "unknown" : id(input.choice) } : {}),
      decision: input.decision, reason: category(input.reason), totalMs: number(input.totalMs), jevMs: number(input.jevMs), currentModelMs: number(input.currentModelMs),
      jevStatus: category(input.jevStatus), currentModelStatus: category(input.currentModelStatus),
      ...(typeof input.selectedProbability === "number" && Number.isFinite(input.selectedProbability) ? { selectedProbability: input.selectedProbability } : {}),
      ...(typeof input.confidence === "number" && Number.isFinite(input.confidence) ? { confidence: input.confidence } : {}),
    };
    const handle = routingDecisionStore();
    const source = conversationId && handle.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversationId) ? conversationId : null;
    handle.prepare("INSERT INTO jev_route_decisions(id,batch_id,source_conversation_id,created,metadata) VALUES(?,?,?,?,?)")
      .run(newId(), batchId ?? null, source, Date.now(), JSON.stringify(metadata));
  } catch { /* Optional measurement must not affect execution. */ }
}

/** Only the existing validated, exact-prompt, one-use routing binder calls this. No new execution authority. */
export function bindRoutingDecisionBatch(batchId: string, runId: string, conversationId: string) {
  try {
    if (getRun(runId)?.conversation_id !== conversationId) return;
    const handle = db();
    if (handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='jev_route_decisions'").get()) {
      handle.prepare("UPDATE jev_route_decisions SET run_id=? WHERE batch_id=? AND run_id IS NULL").run(runId, batchId);
    }
  } catch { /* Optional metadata must not roll back task usage attribution. */ }
}
