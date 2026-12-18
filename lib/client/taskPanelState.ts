import type { BrowserViewTarget, ReviewTarget } from "../types";

export type TaskPanelTab = "team" | "browser" | "code";
export type TaskPanelState = {
  open: boolean; locked: boolean; tab: TaskPanelTab; runId: string | null; pending: boolean; dismissed: boolean;
  browser: BrowserViewTarget | null; code: Exclude<ReviewTarget, BrowserViewTarget> | null;
};
export const EMPTY_TASK_PANEL: TaskPanelState = Object.freeze({ open: false, locked: false, tab: "team", runId: null, pending: false, dismissed: false, browser: null, code: null });
/**
 * Whether a task that starts opens the panel on Team: the user's preference (teamViewOnTask, lib/storage/uiPreferences.ts),
 * kept here by the preferences provider (app/UiPreferences.tsx) so that the reducer needs no argument for it. Off
 * unless turned on (owner's decision, 2026-12-18: "nechal bych team view v aplikaci po zadani promptu zavrene ... na
 * default view bych to chtel mit vypnute"); until then every prompt opened the panel.
 */
export const teamView = { opensOnTask: false };
/**
 * The panel of a new attempt. With the preference on it opens on Team. Otherwise it stays as the user left it: open on
 * Team when it was open, closed when it was closed. A closed one stores automatic previews without opening for them,
 * as after the user's own close; the header's Team button, a tab or a clicked file or page opens it.
 */
const fresh = (panel: TaskPanelState) => teamView.opensOnTask ? { ...EMPTY_TASK_PANEL, open: true }
  : { ...EMPTY_TASK_PANEL, open: panel.open, dismissed: !panel.open };
export function startTaskPanel(previous: TaskPanelState = EMPTY_TASK_PANEL): TaskPanelState { return { ...fresh(previous), pending: true }; }
/** Bind the first server id without undoing a close or a tab choice made during startup. */
export function observeTaskPanel(panel: TaskPanelState, runId: string, active: boolean): TaskPanelState {
  if (panel.runId === runId) return panel;
  if (panel.pending) return { ...panel, pending: false, runId };
  // A server continuation can finish between polls. The Team tab follows the
  // latest observed attempt even if the renderer never saw its active state.
  // File/browser inspection and unsaved editor work keep their own target.
  if (!active && panel.tab === "team" && !panel.locked) return { ...panel, runId };
  if (active && panel.locked) return { ...panel, runId };
  // A run the renderer did not start (a reload, a chat opened while it works, a task that runs here): as above.
  return active ? { ...fresh(panel), runId } : panel;
}
export function previewTaskPanel(panel: TaskPanelState, target: ReviewTarget, explicit: boolean): TaskPanelState {
  const tab = target.kind === "browser" ? "browser" : "code";
  const cached = { ...panel, [tab]: target };
  return explicit ? { ...cached, open: true, tab, dismissed: false }
    : { ...cached, open: panel.open || !panel.dismissed, tab: panel.open || panel.dismissed ? panel.tab : tab };
}
