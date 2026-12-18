"use client";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import type { UiPreferences } from "@/lib/storage/uiPreferenceTypes";
import { teamView } from "@/lib/client/taskPanelState";
type Context = { preferences: UiPreferences; saving: boolean; error: string; update: (patch: Partial<UiPreferences>) => Promise<void> };
const PreferenceContext = createContext<Context | null>(null);
export const useUiPreferences = () => {
  const context = useContext(PreferenceContext);
  if (!context) throw new Error("Missing UI preferences provider.");
  return context;
};
export default function UiPreferencesProvider({ initial, children }: { initial: UiPreferences; children: ReactNode }) {
  // The task panel's reducer reads this preference where it decides whether a new task opens it (lib/client/taskPanelState.ts).
  const shown = (value: UiPreferences) => { teamView.opensOnTask = value.teamViewOnTask === true; return value; };
  const [preferences, setPreferences] = useState(() => shown(initial)), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const busy = useRef(false);
  const update = async (patch: Partial<UiPreferences>) => {
    if (busy.current) return;
    busy.current = true; setSaving(true); setError("");
    const previous = preferences, next = { ...preferences, ...patch };
    setPreferences(shown(next)); document.documentElement.dataset.theme = next.theme;
    try {
      const response = await fetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch), keepalive: true });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not save preferences.");
      setPreferences(shown(data.preferences)); document.documentElement.dataset.theme = data.preferences.theme;
    } catch {
      setPreferences(shown(previous)); document.documentElement.dataset.theme = previous.theme;
      setError("Could not save this change. Your previous preference was restored; please try again.");
    } finally { busy.current = false; setSaving(false); }
  };
  return <PreferenceContext.Provider value={{ preferences, saving, error, update }}>{children}</PreferenceContext.Provider>;
}
