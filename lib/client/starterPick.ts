import type { ModelRecommendations } from "../models/modelRecommendationTypes";

/**
 * The model that Settings > Local models > Get models marks in its shortlist, and the words of the mark
 * (app/ModelRecommendations.tsx). One model at most is marked: it stands first in the list, its card has the accent
 * edge and its Review download is the primary button.
 *
 * A model whose check is a complete fit is "Recommended": the one the server names when that is such a model
 * (suggestedStarter in lib/models/modelRecommendations.ts), the first of them otherwise.
 *
 * Its only import is a type, so that the tests can ask it what the list marks without a browser.
 */
export type StarterPick = { id: string; label: "Recommended" };
export function starterPick(data: Pick<ModelRecommendations, "models" | "suggestedId"> | null): StarterPick | null {
  if (!data) return null;
  const fits = data.models.filter(model => model.assessment?.status === "fits" && model.manifest);
  const fit = fits.find(model => model.id === data.suggestedId) ?? fits[0];
  return fit ? { id: fit.id, label: "Recommended" } : null;
}
