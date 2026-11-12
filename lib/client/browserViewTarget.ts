import type { BrowserViewTarget } from "../types";

/** Accept server-owned browser targets only for the exact run currently shown, never a previous run or other chat. */
export function browserTargetForRun(view: Omit<BrowserViewTarget, "kind"> | null | undefined, conversationId: string | null, runId: string | null): BrowserViewTarget | null {
  if (!view || !conversationId || !runId || typeof view.conversationId !== "string" || !view.conversationId || typeof view.runId !== "string" || !view.runId) return null;
  const owner = view.parent ?? view;
  if (owner.conversationId !== conversationId || owner.runId !== runId) return null;
  return { kind: "browser", conversationId: view.conversationId, runId: view.runId, ...(view.parent ? { parent: { ...view.parent } } : {}) };
}
