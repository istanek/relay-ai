import type { ModelRecommendations } from "../models/modelRecommendationTypes";

/**
 * The model that Settings > Local models > Get models marks in its shortlist, and the words of the mark
 * (app/ModelRecommendations.tsx). One model at most is marked: it stands first in the list, its card has the accent
 * edge and its Review download is the primary button.
 *
 * A model whose check is a complete fit is "Recommended": the one the server names when that is such a model
 * (suggestedStarter in lib/models/modelRecommendations.ts), the first of them otherwise.
 *
 * While no check is a complete fit, the model the server names is the provisional starter pick, "Starter pick ·
 * verify fit": a model to begin with whose context memory could not be estimated, which the server names only when
 * the budget is known, the disk has room and current free memory leaves headroom beyond the weights, and not at all
 * otherwise. `confirmed` tells the two apart: the list goes on saying that no fit is confirmed above a provisional
 * pick. Up to 3.2.0 the list marked whatever the server named, with these two wordings; the redesign of 3.3.0
 * marked a complete fit only, and the owner asked for the provisional pick back.
 *
 * Its only import is a type, so that the tests can ask it what the list marks without a browser.
 */
export type StarterPick = { id: string; confirmed: boolean; label: "Recommended" | "Starter pick · verify fit" };
export function starterPick(data: Pick<ModelRecommendations, "models" | "suggestedId"> | null): StarterPick | null {
  if (!data) return null;
  const fits = data.models.filter(model => model.assessment?.status === "fits" && model.manifest);
  const fit = fits.find(model => model.id === data.suggestedId) ?? fits[0];
  if (fit) return { id: fit.id, confirmed: true, label: "Recommended" };
  return data.suggestedId ? { id: data.suggestedId, confirmed: false, label: "Starter pick · verify fit" } : null;
}
