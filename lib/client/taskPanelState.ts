import type { BrowserViewTarget, ReviewTarget } from "../types";

export type TaskPanelTab = "team" | "browser" | "code";
export type TaskPanelState = {
  open: boolean; locked: boolean; tab: TaskPanelTab; runId: string | null; pending: boolean; dismissed: boolean;
  /** Only a manual choice may replace the chat when there is no space for a split view. */
  manual?: "panel" | "session";
  /** The user hid Session in this chat. It stays hidden for the chat's next tasks; another chat shows it again. */
  sessionHidden?: true;
  browser: BrowserViewTarget | null; code: Exclude<ReviewTarget, BrowserViewTarget> | null;
};
export const EMPTY_TASK_PANEL: TaskPanelState = Object.freeze({
  open: false, locked: false, tab: "team", runId: null, pending: false, dismissed: false, browser: null, code: null,
});
/**
 * Whether a chat that opens or a task that starts opens the panel on Team: the user's preference (teamViewOnTask,
 * lib/storage/uiPreferences.ts), kept in sync with the current profile by app/UiPreferences.tsx. Off until the
 * profile says otherwise (owner's decision of 2026-12-18, said again for the redesigned interface on 2026-12-19).
 */
export const teamView = { opensOnTask: false };
/**
 * Whether the user has the panel open. One that only a saved chat's picture or document opened by itself
 * (observeTaskPanel) is not theirs: it shows a tab nobody chose. A tab, a file or a page the user picked and an edit
 * mark the panel as asked for, and one kept open from an earlier attempt is on Team.
 */
const leftOpen = (panel: TaskPanelState) => panel.open && (panel.manual === "panel" || panel.tab === "team");
/**
 * The panel of a new attempt. With the preference on it opens on Team. Otherwise it stays as the user left it: open on
 * Team when they had it open, closed when it was closed. A closed one stores automatic previews without opening for
 * them, as after the user's own close; the header's Team button, a tab or a clicked file or page opens it.
 */
const fresh = (panel: TaskPanelState): TaskPanelState => ({
  ...(teamView.opensOnTask ? { ...EMPTY_TASK_PANEL, open: true }
    : { ...EMPTY_TASK_PANEL, open: leftOpen(panel), dismissed: !leftOpen(panel) }),
  ...(panel.sessionHidden ? { sessionHidden: true } : {}),
});
export function startTaskPanel(previous: TaskPanelState = EMPTY_TASK_PANEL): TaskPanelState { return { ...fresh(previous), pending: true }; }
/** Bind the first server id without undoing a close or a tab choice made during startup. */
export function observeTaskPanel(panel: TaskPanelState, runId: string, active: boolean): TaskPanelState {
  if (panel.runId === runId) return panel;
  if (panel.pending) return { ...panel, pending: false, runId };
  // Opening a saved chat follows its last run even if it is finished. A tab or editor the user
  // picked while loading keeps its target when the snapshot arrives.
  if (!panel.runId && !panel.locked && !panel.open && !panel.dismissed) {
    // A run still at work, and any chat while the choice is on, starts as a new attempt does. Otherwise the last run
    // has ended and the panel is closed without being dismissed: the picture or document that run left, which the
    // page hands over next (snapshotPreview), then opens it on Files, as before the redesign. Nothing to show leaves
    // it closed, with Session beside the chat.
    return active || teamView.opensOnTask ? { ...fresh(panel), runId } : { ...panel, runId };
  }
  if (active && (panel.locked || (panel.manual === "panel" && panel.tab !== "team") || (!panel.runId && panel.dismissed))) {
    return { ...panel, runId };
  }
  // A server continuation can finish between polls. The Team tab follows the
  // latest observed attempt even if the renderer never saw its active state.
  // File/browser inspection and unsaved editor work keep their own target.
  if (!active && panel.tab === "team" && !panel.locked) return { ...panel, runId };
  // A run the renderer did not start (a reload, a chat opened while it works, a task that runs here): as above.
  return active ? { ...fresh(panel), runId } : panel;
}
/** Whether the task panel is drawn: it is open, and the window has room beside the chat or the user asked for it. */
export const panelShown = (panel: TaskPanelState, canSplit: boolean) => panel.open && (canSplit || panel.manual === "panel");
/**
 * Whether Session stands beside the chat: whenever the panel is closed and the window has room for both, until the
 * user hides it (owner's word of 2026-12-19: "urcite session nech default at je neco videt, nechci vsechno zavrene").
 * Where there is no room it takes the chat's place only when the user asks for it.
 */
export const sessionShown = (panel: TaskPanelState, canSplit: boolean) =>
  !panel.open && (panel.manual === "session" || (canSplit && !panel.sessionHidden));
/**
 * The panel after a close. Closing the task panel leaves Session as it was, so Session takes the panel's place unless
 * the user hid it; Session's own control says whether it shows (true) or is hidden (false).
 */
export function closeTaskPanel(panel: TaskPanelState, showSession?: boolean): TaskPanelState {
  const { sessionHidden, ...rest } = panel, hidden = showSession === undefined ? sessionHidden : !showSession;
  return { ...rest, open: false, dismissed: true, manual: showSession ? "session" : undefined, ...(hidden ? { sessionHidden: true } : {}) };
}
/**
 * Keeps a preview for its tab. One the user asked for opens the panel on that tab. One that comes by itself opens only
 * a panel that is closed and was not dismissed: that of a saved chat whose last run has ended (observeTaskPanel), or of
 * a chat with no run yet. Otherwise it changes neither whether the panel is open nor its tab.
 */
export function previewTaskPanel(panel: TaskPanelState, target: ReviewTarget, explicit: boolean): TaskPanelState {
  const tab = target.kind === "browser" ? "browser" : "code";
  const cached = { ...panel, [tab]: target };
  return explicit ? { ...cached, open: true, tab, dismissed: false, manual: "panel" }
    : { ...cached, open: panel.open || !panel.dismissed, tab: panel.open || panel.dismissed ? panel.tab : tab };
}
