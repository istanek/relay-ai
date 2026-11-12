import type { BrowserViewTarget, ReviewTarget } from "../types";

export type TaskPanelTab = "team" | "browser" | "code";
export type TaskPanelState = {
  open: boolean; locked: boolean; tab: TaskPanelTab; runId: string | null; pending: boolean; dismissed: boolean;
  browser: BrowserViewTarget | null; code: Exclude<ReviewTarget, BrowserViewTarget> | null;
};
export const EMPTY_TASK_PANEL: TaskPanelState = Object.freeze({ open: false, locked: false, tab: "team", runId: null, pending: false, dismissed: false, browser: null, code: null });
export function startTaskPanel(): TaskPanelState { return { ...EMPTY_TASK_PANEL, open: true, pending: true }; }
/** Bind the first server id without undoing a close or a tab choice made during startup. */
export function observeTaskPanel(panel: TaskPanelState, runId: string, active: boolean): TaskPanelState {
  if (panel.runId === runId) return panel;
  if (panel.pending) return { ...panel, pending: false, runId };
  // A server continuation can finish between polls. The Team tab follows the
  // latest observed attempt even if the renderer never saw its active state.
  // File/browser inspection and unsaved editor work keep their own target.
  if (!active && panel.tab === "team" && !panel.locked) return { ...panel, runId };
  if (active && panel.locked) return { ...panel, runId };
  return active ? { ...EMPTY_TASK_PANEL, open: true, runId } : panel;
}
export function previewTaskPanel(panel: TaskPanelState, target: ReviewTarget, explicit: boolean): TaskPanelState {
  const tab = target.kind === "browser" ? "browser" : "code";
  const cached = { ...panel, [tab]: target };
  return explicit ? { ...cached, open: true, tab, dismissed: false }
    : { ...cached, open: panel.open || !panel.dismissed, tab: panel.open || panel.dismissed ? panel.tab : tab };
}
