import { uiPreferences } from "../storage/uiPreferences";
import { modelReasoningFor, sameModel, type ModelReasoning } from "../storage/uiPreferenceTypes";
import { harnessSettings, selfAdjustments } from "../storage/harnessSettings";
import { adjustmentFor, appliesNow, type AdjustmentRole, type SelfAdjustment } from "../storage/selfAdjustments";
import type { Endpoint } from "./provider";
import type { ModelReasoningChoice, ReasoningSource } from "./reasoning";

/**
 * Which Reasoning choice a run uses, in one place for every run that builds a TurnConfig: chat and its continuations,
 * bots, delegated workers and scheduled runs (all through runChat), and a handoff recipient. The model's own choice
 * from the model menu wins over its connection's; reasoningFor (lib/models/reasoning.ts) then applies the legacy
 * LLM_ENABLE_THINKING rule and the floors of output recovery and closing answers, unchanged.
 *
 * Over the user's choice lies a change the app made by itself from the experience book, where there is one
 * (lib/review/selfAdjust.ts): the run then uses that level, and its source is "experience". Such a change is about a
 * model's own tasks or about its work as a teammate, so the caller says which the run is.
 */
export type RunReasoning = { reasoningChoice: ModelReasoningChoice | undefined; reasoningSource: ReasoningSource };

/** The per-model choices as a run starts. The run keeps them for a handoff recipient and hands them to its delegated
 * workers, so a change made while a task runs applies from the next message. */
export function modelReasoningSnapshot(override?: ModelReasoning): readonly ModelReasoning[] {
  const saved = uiPreferences().modelReasoning;
  return override ? [...saved.filter(item => !sameModel(item, override)), override] : saved;
}

/** The user's own choice: the model's from the model menu, else its connection's. */
export function ownReasoning(endpoint: Endpoint, model: string, choices: readonly ModelReasoning[]): RunReasoning {
  const own = modelReasoningFor(choices, { endpoint: endpoint.id, model });
  return own ? { reasoningChoice: own, reasoningSource: "model" } : { reasoningChoice: endpoint.reasoning, reasoningSource: "connection" };
}
/** A choice as a record of a change names it: a connection without one is at Auto. */
export const choiceName = (own: RunReasoning): string => own.reasoningChoice ?? "auto";
/** Whether a record is laid over this choice: it applies, and the user's setting is still the one it was made over. */
export const laidOver = (item: SelfAdjustment, own: RunReasoning): boolean =>
  appliesNow(item) && item.from === choiceName(own) && item.source === own.reasoningSource;

export function runReasoning(endpoint: Endpoint, model: string, choices: readonly ModelReasoning[], role: AdjustmentRole = "own"): RunReasoning {
  const own = ownReasoning(endpoint, model, choices);
  if (!harnessSettings().adjustFromExperience) return own;
  const adjusted = adjustmentFor(selfAdjustments(), "reasoning", endpoint.id, model, role);
  return adjusted && laidOver(adjusted, own) ? { reasoningChoice: adjusted.to as ModelReasoningChoice, reasoningSource: "experience" } : own;
}
