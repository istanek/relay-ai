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

/**
 * How an uncaught error is logged: `{ level, event, fields }` for desktopLog. A client that closes its connection while
 * Next has not read the request's body yet is not an error of the app. After the proxy (proxy.ts) has seen a request
 * with a body, Next 16.4 replaces the request's stream state (replaceRequestBody in next/dist/server/body-streams.js),
 * which leaves it without an error listener, so Node's HTTP server raises "aborted" (ECONNRESET) with nobody to hear
 * it; Next's own handler catches it and the app goes on. The log says what it was. Every other error is
 * app.uncaught_error.
 */
export function uncaughtRecord(error) {
  const stack = String(error?.stack ?? error).slice(0, 800);
  if (error?.message === "aborted" && error?.code === "ECONNRESET" && /\babortIncoming\b/.test(stack)) {
    return { level: "warn", event: "http.client_aborted",
      fields: { note: "A client closed its connection before the request body was read; Next 16.4 leaves such a request without an error listener." } };
  }
  return { level: "error", event: "app.uncaught_error", fields: { error: stack } };
}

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
