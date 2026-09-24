export type ModelReference = { endpoint: string; model: string };
export type Theme = "light" | "dark" | "black" | "system";
export const SIDEBAR_WIDTH = { default: 224, min: 180, max: 560 } as const;
export type UiPreferences = { theme: Theme; pinnedModels: ModelReference[]; sidebarWidth: number };
export const sameModel = (a: ModelReference, b: ModelReference) => a.endpoint === b.endpoint && a.model === b.model;
/** Display only; exact IDs are retained for requests, search and tooltips. */
export const modelDisplayName = (id: string) => id.split("/").at(-1)!.replace(/:latest$/, "");
