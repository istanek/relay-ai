import { getSetting, setSetting } from "./db";
import { validModelChoice } from "../models/modelChoice";
import { isModelReasoningChoice } from "../models/reasoning";
import { MODEL_REASONING_LIMIT, sameModel, SIDEBAR_WIDTH, type ModelReasoning, type Theme, type UiPreferences } from "./uiPreferenceTypes";
const key = "ui.preferences";
const themes = ["light", "dark", "black", "system"];
function validSidebarWidth(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= SIDEBAR_WIDTH.min && value <= SIDEBAR_WIDTH.max;
}
function pins(value: unknown): UiPreferences["pinnedModels"] {
  if (!Array.isArray(value) || value.length > 100 || !value.every(validModelChoice)) throw new Error("Choose up to 100 valid pinned models.");
  return value.map(({ endpoint, model }) => ({ endpoint, model })).filter((item, index, all) => all.findIndex(other => sameModel(item, other)) === index);
}
const validReasoning = (value: unknown): value is ModelReasoning => validModelChoice(value) && isModelReasoningChoice((value as ModelReasoning).reasoning);
/**
 * One choice per connection and model; a later entry for the same model wins. A save must be valid as a whole; a
 * stored list keeps its valid entries and the newest MODEL_REASONING_LIMIT, so a damaged entry costs only itself.
 */
function reasoningChoices(value: unknown, save: boolean): ModelReasoning[] {
  if (save && (!Array.isArray(value) || value.length > MODEL_REASONING_LIMIT || !value.every(validReasoning))) {
    throw new Error(`Choose up to ${MODEL_REASONING_LIMIT} valid reasoning choices, each for a connection and model.`);
  }
  const latest = new Map<string, ModelReasoning>();
  for (const { endpoint, model, reasoning } of Array.isArray(value) ? value.filter(validReasoning) : []) {
    const id = JSON.stringify([endpoint, model]);
    latest.delete(id); latest.set(id, { endpoint, model, reasoning });
  }
  return [...latest.values()].slice(-MODEL_REASONING_LIMIT);
}
export function uiPreferences(): UiPreferences {
  const preferences: UiPreferences = { theme: "light", pinnedModels: [], sidebarWidth: SIDEBAR_WIDTH.default, modelReasoning: [] };
  // A malformed optional preference must not prevent opening the app, nor cost the others.
  let stored: Record<string, unknown>;
  try {
    const value = JSON.parse(getSetting(key) || "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return preferences;
    stored = value;
  } catch { return preferences; }
  if (typeof stored.theme === "string" && themes.includes(stored.theme)) preferences.theme = stored.theme as Theme;
  // Clamp widths saved by earlier layouts without discarding other preferences.
  if (typeof stored.sidebarWidth === "number" && Number.isInteger(stored.sidebarWidth) && stored.sidebarWidth > 0) {
    preferences.sidebarWidth = Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, stored.sidebarWidth));
  }
  try { if (stored.pinnedModels) preferences.pinnedModels = pins(stored.pinnedModels); } catch { /* Invalid pins start empty. */ }
  preferences.modelReasoning = reasoningChoices(stored.modelReasoning, false);
  return preferences;
}
export function saveUiPreferences(value: unknown): UiPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected appearance or model preferences.");
  const patch = value as Record<string, unknown>;
  if (!Object.keys(patch).length || Object.keys(patch).some(name => !["theme", "pinnedModels", "sidebarWidth", "modelReasoning"].includes(name))) throw new Error("Unknown preference.");
  const next = uiPreferences();
  if ("theme" in patch) {
    if (typeof patch.theme !== "string" || !themes.includes(patch.theme)) throw new Error("Choose light, dark, black or system appearance.");
    next.theme = patch.theme as UiPreferences["theme"];
  }
  if ("pinnedModels" in patch) next.pinnedModels = pins(patch.pinnedModels);
  if ("sidebarWidth" in patch) {
    if (!validSidebarWidth(patch.sidebarWidth)) throw new Error(`Choose a sidebar width from ${SIDEBAR_WIDTH.min} to ${SIDEBAR_WIDTH.max} pixels.`);
    next.sidebarWidth = patch.sidebarWidth;
  }
  if ("modelReasoning" in patch) next.modelReasoning = reasoningChoices(patch.modelReasoning, true);
  setSetting(key, JSON.stringify(next));
  return next;
}
