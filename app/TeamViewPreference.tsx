"use client";
import { useUiPreferences } from "./UiPreferences";

/** Keep automatic opening independent of closing the panel for just this task. */
export default function TeamViewPreference() {
  const { preferences, saving, update } = useUiPreferences();
  return <label className="sp-team-preference">
    <input type="checkbox" checked={preferences.teamViewOnTask === true} disabled={saving} onChange={event => void update({ teamViewOnTask: event.target.checked })} />
    Open Team with chats and new tasks
  </label>;
}
