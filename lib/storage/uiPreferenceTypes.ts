import type { ModelReasoningChoice } from "../models/reasoning";
export type ModelReference = { endpoint: string; model: string };
export type Theme = "light" | "dark" | "black" | "system";
export const SIDEBAR_WIDTH = { default: 224, min: 224, max: 360 } as const;
/** A model's own Reasoning choice from the model menu; a model without one uses its connection's (lib/models/modelReasoning.ts). */
export type ModelReasoning = ModelReference & { reasoning: ModelReasoningChoice };
/** Remembered per-model choices; a newer choice for another model pushes out the oldest. */
export const MODEL_REASONING_LIMIT = 200;
/** teamViewOnTask: the task panel opens on Team when a task starts; present only when it is on (lib/client/taskPanelState.ts). */
export type UiPreferences = { theme: Theme; pinnedModels: ModelReference[]; sidebarWidth: number; modelReasoning: ModelReasoning[]; teamViewOnTask?: boolean };
export const sameModel = (a: ModelReference, b: ModelReference) => a.endpoint === b.endpoint && a.model === b.model;
/** The model's own choice, if it has one. */
export const modelReasoningFor = (choices: readonly ModelReasoning[], model: ModelReference): ModelReasoningChoice | undefined =>
  choices.find(item => sameModel(item, model))?.reasoning;
/** Display only; exact IDs are retained for requests, search and tooltips. */
export const modelDisplayName = (id: string) => id.split("/").at(-1)!.replace(/:latest$/, "");
