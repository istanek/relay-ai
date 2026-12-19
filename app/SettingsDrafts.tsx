"use client";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";

type Pending = { section: string; label: string; save: () => Promise<boolean>; show?: () => void };
type Register = (key: string, value: Pending | null) => void;

export const DraftNavigation = createContext<((go: () => void) => void) | null>(null);
export const DraftRegistry = createContext<Register | null>(null);

/** Editors own their fields, including any secrets. The parent only holds in-memory save and reveal callbacks. */
export function useSectionDraft(section: string, label: string, changed: boolean, save: Pending["save"], show?: () => void) {
  const register = useContext(DraftRegistry);
  const latest = useRef({ save, show });
  useLayoutEffect(() => { latest.current = { save, show }; });
  useLayoutEffect(() => {
    if (!register || !changed) return;
    const id = section + "/" + label;
    register(id, { section, label, save: () => latest.current.save(), show: () => latest.current.show?.() });
    return () => register(id, null);
  }, [register, section, label, changed]);
}

export function useDraftRegistry() {
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const register = useCallback<Register>((key, value) => {
    setPending(previous => {
      const next = { ...previous };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  }, []);
  const drafts = Object.values(pending);
  async function saveDrafts(reveal: (section: string) => void) {
    for (const draft of drafts) {
      if (!await draft.save()) {
        reveal(draft.section);
        draft.show?.();
        return false;
      }
    }
    return true;
  }
  return { register, drafts, saveDrafts };
}
