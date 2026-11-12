"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { createComposerDraftStore, EMPTY_COMPOSER_DRAFTS } from "@/lib/client/composerDraft";

/** Hydration reads the saved snapshot; it never writes an empty React initial state over a draft. */
export function useComposerDrafts(surface: "main" | "fixer") {
  const [warning, setWarning] = useState<string | null>(null);
  const store = useMemo(() => createComposerDraftStore(`spark.composer-drafts.${surface}.v1`), [surface]);
  const drafts = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_COMPOSER_DRAFTS);
  const actions = useMemo(() => ({
    update: (...args: Parameters<typeof store.update>) => { try { store.update(...args); setWarning(null); } catch (error) { setWarning((error as Error).message); } },
    restoreCommand: (...args: Parameters<typeof store.restoreCommand>) => {
      try { if (store.restoreCommand(...args)) setWarning(null); } catch (error) { setWarning((error as Error).message); throw error; }
    },
  }), [store]);
  return [drafts, actions.update, actions.restoreCommand, warning] as const;
}
