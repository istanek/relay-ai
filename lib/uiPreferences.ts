import { getSetting, setSetting } from "./db";
import { validModelChoice } from "./modelChoice";
import { sameModel, SIDEBAR_WIDTH, type UiPreferences } from "./uiPreferenceTypes";
const key = "ui.preferences";
const themes = ["light", "dark", "black", "system"];
function validSidebarWidth(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= SIDEBAR_WIDTH.min && value <= SIDEBAR_WIDTH.max;
}
function pins(value: unknown): UiPreferences["pinnedModels"] {
  if (!Array.isArray(value) || value.length > 100 || !value.every(validModelChoice)) throw new Error("Choose up to 100 valid pinned models.");
  return value.map(({ endpoint, model }) => ({ endpoint, model })).filter((item, index, all) => all.findIndex(other => sameModel(item, other)) === index);
}
export function uiPreferences(): UiPreferences {
  const defaults: UiPreferences = { theme: "light", pinnedModels: [], sidebarWidth: SIDEBAR_WIDTH.default };
  try {
    const stored = JSON.parse(getSetting(key) || "null");
    if (stored && themes.includes(stored.theme)) defaults.theme = stored.theme;
    if (validSidebarWidth(stored?.sidebarWidth)) defaults.sidebarWidth = stored.sidebarWidth;
    if (stored?.pinnedModels) defaults.pinnedModels = pins(stored.pinnedModels);
  } catch { /* A malformed optional preference must not prevent opening the app. */ }
  return defaults;
}
export function saveUiPreferences(value: unknown): UiPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected appearance or pinned model preferences.");
  const patch = value as Record<string, unknown>;
  if (!Object.keys(patch).length || Object.keys(patch).some(name => !["theme", "pinnedModels", "sidebarWidth"].includes(name))) throw new Error("Unknown preference.");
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
  setSetting(key, JSON.stringify(next));
  return next;
}
