import { uiPreferences } from "../storage/uiPreferences";
import { modelReasoningFor, type ModelReasoning } from "../storage/uiPreferenceTypes";
import type { Endpoint } from "./provider";
import type { ModelReasoningChoice, ReasoningSource } from "./reasoning";

/**
 * Which Reasoning choice a run uses, in one place for every run that builds a TurnConfig: chat and its continuations,
 * bots, delegated workers and scheduled runs (all through runChat), and a handoff recipient. The model's own choice
 * from the model menu wins over its connection's; reasoningFor (lib/models/reasoning.ts) then applies the legacy
 * LLM_ENABLE_THINKING rule and the floors of output recovery and closing answers, unchanged.
 */
export type RunReasoning = { reasoningChoice: ModelReasoningChoice | undefined; reasoningSource: ReasoningSource };

/** The per-model choices as a run starts. The run keeps them for a handoff recipient and hands them to its delegated
 * workers, so a change made while a task runs applies from the next message. */
export const modelReasoningSnapshot = (): readonly ModelReasoning[] => uiPreferences().modelReasoning;

export function runReasoning(endpoint: Endpoint, model: string, choices: readonly ModelReasoning[]): RunReasoning {
  const own = modelReasoningFor(choices, { endpoint: endpoint.id, model });
  return own ? { reasoningChoice: own, reasoningSource: "model" } : { reasoningChoice: endpoint.reasoning, reasoningSource: "connection" };
}
