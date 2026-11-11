/**
 * Every way the app can end leaves a record.
 *
 * A quit and a process.exit are logged as they happen. A killed process tree, a native crash or the engine running out
 * of memory cannot log anything: on 11 November 2026 the app vanished in the middle of a run and the log simply stopped,
 * so nobody could tell a crash from a closed window. For those, the next start says that the previous session never
 * recorded its end: a marker written at start and removed at exit is still there.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "running-session.json";

/** Records this session as running. Returns the previous session if it never recorded its end, otherwise null. */
export function beginSession(directory, session) {
  const file = join(directory, MARKER);
  let previous = null;
  try { previous = JSON.parse(readFileSync(file, "utf8")); } catch { /* No marker: the previous session ended properly, or there was none. */ }
  try { writeFileSync(file, JSON.stringify(session)); } catch { /* A profile that cannot be written still starts. */ }
  return previous && typeof previous === "object" && !Array.isArray(previous) ? previous : null;
}

/** Records the end of this session. Only its own marker: one a later instance wrote is not ours to remove. */
export function endSession(directory, pid) {
  const file = join(directory, MARKER);
  try { if (JSON.parse(readFileSync(file, "utf8")).pid === pid) rmSync(file); } catch { /* Already gone. */ }
}
