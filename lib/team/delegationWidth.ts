/**
 * How many delegated workers of one parent may be active at once.
 *
 * Three, as before: they may share one model and take turns at it. More only where the user has said that a connection
 * serves several requests at once (LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS of two or more,
 * lib/models/inferenceAdmission.ts), and then only when every one of them has a place of its own on such a connection,
 * so that none of the wider batch waits for another. Eight in all, the most a connection can be set to serve.
 *
 * The app never widens this by what it measures or guesses about a server. On one local model more workers only wait
 * longer, and two large local models loaded together have taken a machine down (2026-12-02), so the width is what the
 * user stated and nothing else. With nothing stated the limit and its wording are the ones delegation always had, and
 * a connection set to serve three still has three workers at most.
 */
export const BASE_WIDTH = 3, MAX_WIDTH = 8;

/** One worker's place in line: its connection, and how many requests that connection is set to serve at once
 * (null: nothing set, or one, which gives a turn and no place). */
export type WorkerSeat = { connection: string; label: string; serves: number | null };

/** The places a setting gives: two or more, or none. */
export const placesServed = (stated: number | null): number | null => stated !== null && stated >= 2 ? stated : null;

/** Workers without a place of their own: every one on a connection with nothing set, and those beyond what a
 * connection serves. */
export function withoutPlace(seats: WorkerSeat[]): number {
  const connections = new Map<string, { count: number; serves: number }>();
  let unplaced = 0;
  for (const seat of seats) {
    if (seat.serves === null) { unplaced++; continue; }
    const entry = connections.get(seat.connection) ?? { count: 0, serves: seat.serves };
    entry.count++;
    connections.set(seat.connection, entry);
  }
  for (const { count, serves } of connections.values()) unplaced += Math.max(0, count - serves);
  return unplaced;
}

/** Why `added` may not start beside `active`; "" when it may. */
export function widthProblem(active: WorkerSeat[], added: WorkerSeat[]): string {
  const all = [...active, ...added], stated = all.filter(seat => seat.serves !== null);
  if (!stated.length) {
    if (!added.length || added.length > BASE_WIDTH) return "Delegate one to three independent tasks per batch.";
    return all.length > BASE_WIDTH ? "At most three delegated workers may run concurrently. Wait for the active batch before assigning another." : "";
  }
  if (!added.length) return "Delegate at least one task.";
  const unplaced = withoutPlace(all);
  if (all.length <= BASE_WIDTH || all.length <= MAX_WIDTH && !unplaced) return "";
  const places = [...new Map(stated.map(seat => [seat.connection, `"${seat.label}" serves ${seat.serves}`])).values()].join(", ");
  return "At most three delegated workers may run concurrently, unless each has a place of its own on a connection "
    + `set to serve several requests at once (${places}), ${MAX_WIDTH} at most. `
    + `This would make ${all.length}${active.length ? `, ${active.length} of them still active` : ""}${unplaced ? `, ${unplaced} without a place` : ""}. `
    + "Delegate fewer tasks now and the rest when these return.";
}

/** Whether any connection is set to serve two or more requests at once. Only then can a batch be wider than three, and
 * only then does an owner read a delegate_tasks that takes more (lib/tools/tools.ts). */
export function widthStated(env: Record<string, string | undefined> = process.env): boolean {
  return Object.entries(env).some(([key, value]) => /^LLM_[A-Z0-9_]+_MAX_CONCURRENT_REQUESTS$/.test(key) && /^[2-8]$/.test(String(value ?? "").trim()));
}

/** How delegate_tasks opens for every owner, and how it opens where a wider batch is possible. */
export const DELEGATE_OPENING = "Await 1–3 teammates working on parts of the task;";
export const DELEGATE_OPENING_WIDE = "Await teammates working on parts of the task: 1–3 per batch, "
  + "or as many as your run context says a connection serves at once;";

const listed = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What an owner is told about a connection that serves several requests at once. `names`: who answers on it. */
export function widthLine(label: string, serves: number, names: string[]): string {
  return `"${label}" serves ${serves} requests at once: up to ${serves} tasks given together to ${listed(names)} run at the same time. `
    + `A delegate_tasks batch may hold more than three tasks only when each of them has such a place, ${MAX_WIDTH} at most.`;
}
