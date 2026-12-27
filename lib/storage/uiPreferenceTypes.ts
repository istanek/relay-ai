import type { ModelReasoningChoice } from "../models/reasoning";
export type ModelReference = { endpoint: string; model: string };
export const THEMES = ["light", "dark", "black", "gradient", "system"] as const;
export type Theme = typeof THEMES[number];
export const SIDEBAR_WIDTH = { default: 222, min: 222, max: 360 } as const;
/** A model's own Reasoning choice from the model menu; a model without one uses its connection's (lib/models/modelReasoning.ts). */
export type ModelReasoning = ModelReference & { reasoning: ModelReasoningChoice };
/** Remembered per-model choices; a newer choice for another model pushes out the oldest. */
export const MODEL_REASONING_LIMIT = 200;
/** teamViewOnTask is the effective preference for opening Team with a chat or task. */
export type UiPreferences = { theme: Theme; pinnedModels: ModelReference[]; sidebarWidth: number; modelReasoning: ModelReasoning[]; teamViewOnTask: boolean };
export const sameModel = (a: ModelReference, b: ModelReference) => a.endpoint === b.endpoint && a.model === b.model;
/** The model's own choice, if it has one. */
export const modelReasoningFor = (choices: readonly ModelReasoning[], model: ModelReference): ModelReasoningChoice | undefined =>
  choices.find(item => sameModel(item, model))?.reasoning;
/** Display only; exact IDs are retained for requests, search and tooltips. */
export const modelDisplayName = (id: string) => id.split("/").at(-1)!.replace(/:latest$/, "");
