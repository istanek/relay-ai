import { db, getSetting, setSetting } from "../storage/db";

export type ModelChoice = { endpoint: string; model: string };
const key = "ui.model-choice";
export function validModelChoice(value: unknown): value is ModelChoice {
  if (!value || typeof value !== "object") return false;
  const choice = value as ModelChoice;
  return typeof choice.endpoint === "string" && choice.endpoint.length > 0 && choice.endpoint.length <= 100
    && typeof choice.model === "string" && choice.model.trim().length > 0 && choice.model.length <= 1024
    && !/[\r\n\0]/.test(choice.endpoint + choice.model);
}
export function savedModelChoice(): ModelChoice | null {
  try { const value = JSON.parse(getSetting(key) || "null"); if (validModelChoice(value)) return { endpoint: value.endpoint, model: value.model }; }
  catch { /* Older or malformed state can fall back to the last actual run. */ }
  const previous = db().prepare("SELECT endpoint, model FROM runs ORDER BY started DESC, rowid DESC LIMIT 1").get();
  return validModelChoice(previous) ? { endpoint: previous.endpoint, model: previous.model } : null;
}
export function saveModelChoice(value: unknown): ModelChoice {
  if (!validModelChoice(value)) throw new Error("Choose a valid model and connection.");
  const choice = { endpoint: value.endpoint, model: value.model };
  setSetting(key, JSON.stringify(choice));
  return choice;
}
