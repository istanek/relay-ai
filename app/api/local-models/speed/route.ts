import { modelSpeed } from "@/lib/agent/diagnostics";
import { localServerConnection } from "@/lib/models/localModelConnection";
import { modelReasoningSnapshot, runReasoning } from "@/lib/models/modelReasoning";
import { readConfig } from "@/lib/models/provider";
import { reasoningFamily, recordedLevel } from "@/lib/models/reasoning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The running local model's measured speed for Settings > Local models: the medians Diagnostics shows for its recent
 * runs through the Local · llama.cpp connection (runs record that connection's label), at the Reasoning level its next
 * run starts at, or all its runs while none ran at that level, saying which (lib/agent/diagnostics.ts modelSpeed). null: none
 * measured yet.
 */
export async function GET(request: Request) {
  const model = new URL(request.url).searchParams.get("model") ?? "", config = readConfig(), connection = localServerConnection(config.endpoints);
  if (!model || !connection) return Response.json({ speed: null }, { headers: { "cache-control": "no-store" } });
  // The level as run telemetry records it (lib/agent/runTelemetry.ts): the model's own choice from the model menu, else the
  // connection's, under LLM_ENABLE_THINKING. On llama.cpp it does not depend on what /props reported.
  const { reasoningChoice } = runReasoning(connection, model, modelReasoningSnapshot());
  const level = recordedLevel({ choice: reasoningChoice, legacyEnable: config.enableThinking, family: reasoningFamily(connection, model), model });
  return Response.json({ speed: modelSpeed(model, connection.label, level) }, { headers: { "cache-control": "no-store" } });
}
