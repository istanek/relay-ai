import { renameSync } from "node:fs";
import { assertOperationMayCommit } from "../tools/operationEffects";

/**
 * Replace a file by renaming a complete temporary copy over it - the write either happened or it did not, with no
 * half-written file in between.
 *
 * On Windows that rename fails with EPERM while anything else still has the target open, and something usually
 * does: Defender scans a file the moment it is written, editors and backup agents hold handles, and the busier
 * the machine the wider the window. It was found by running the test suite four files at a time, where one write
 * in about a thousand lost the race; on a user's machine the same loss shows up as "the file changed immediately
 * after writing" on an edit that was in fact fine. The handle is released within milliseconds, so a few short
 * waits turn a spurious failure into an ordinary write. Everywhere else the first attempt always wins.
 */
const RETRY_MS = [20, 40, 60, 80, 100];
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);

export function replaceFile(temp: string, target: string) {
  for (let attempt = 0; ; attempt++) {
    assertOperationMayCommit();
    try { return renameSync(temp, target); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= RETRY_MS.length || !BUSY.has(code)) throw error;
      // Synchronous by necessity: every caller is a synchronous write whose atomicity is the point.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS[attempt]);
    }
  }
}
