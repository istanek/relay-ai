"use client";
import { useUiPreferences } from "./UiPreferences";

/**
 * The user's choice whether the task panel opens on Team when a task starts, at the foot of the Team view. Off unless
 * turned on (lib/client/taskPanelState.ts); without it the panel opens from the header's Team button.
 */
export default function TeamViewPreference() {
  const { preferences, saving, update } = useUiPreferences();
  return <label className="sp-team-preference">
    <input type="checkbox" checked={preferences.teamViewOnTask === true} disabled={saving} onChange={event => void update({ teamViewOnTask: event.target.checked })} />
    Open this view when a task starts
  </label>;
}
