import type { CatalogModel } from "./modelCatalog";
import type { HardwareSnapshot, ModelFit } from "./modelFitTypes";
import type { HubManifest } from "./modelLibrary";
export type ModelRecommendation = CatalogModel & { manifest: HubManifest | null; assessment: ModelFit | null; error: string };
export type ModelRecommendations = { hardware: HardwareSnapshot; models: ModelRecommendation[]; suggestedId: string | null; checkedAt: number };
