"use client";

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

/**
 * For a section of Settings that reads its own data. Settings keeps a visited section mounted behind the others
 * (SettingsPane in app/SettingsNavigation.tsx), so that what was typed into it stays; on main the section was mounted
 * again each time it was opened, and read then. With this it reads each time it is shown: when `active` turns true.
 *
 * `read` gets a signal. It is aborted when the section is left, and by the function this returns, which the section
 * calls when a change of its own was saved: an answer asked before that save is older than it. `read` puts what is
 * saved on the page and leaves what the user changed (followRead in lib/client/settingsDraft.ts); it must be the
 * same function from one render to the next, or every render reads.
 *
 * A read that fails puts its message up through `setError`. The next read takes down that message and no other: the
 * message of a save stays, because Save all brings the user to the section to read it, and showing the section reads.
 */
export function useReadWhenShown(active: boolean, read: (signal: AbortSignal) => Promise<unknown>, setError: Dispatch<SetStateAction<string>>) {
  const reading = useRef<AbortController | null>(null), failed = useRef("");
  useEffect(() => {
    if (!active) return;
    const controller = reading.current = new AbortController(), before = failed.current;
    failed.current = ""; setError(current => current === before ? "" : current);
    read(controller.signal).catch(error => {
      if (controller.signal.aborted) return;
      failed.current = (error as Error).message; setError(failed.current);
    });
    return () => controller.abort();
  }, [active, read, setError]);
  return useCallback(() => reading.current?.abort(), []);
}
