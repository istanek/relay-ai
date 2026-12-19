import type { Link } from "./teamMapLayout";

export type Transfer = { key: string; link: Link; at: number | null };

/** A single arrow can carry several deliveries. Its display id can change when newer sources reach the snapshot limit. */
export function teamTransfers(links: Link[]): Transfer[] {
  return links.flatMap(link => {
    const { from, to, kind, label } = link;
    const signals = link.signals?.length ? link.signals : [{ id: link.id, at: null }];
    return signals.map(({ id, at }) => ({
      // On the next handoff the old recipient moves from the root to a previous-owner portrait.
      key: JSON.stringify(kind === "handoff" ? [kind, id] : [from, to, kind, label, id]), link, at,
    }));
  }).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

/** The first snapshot is a baseline. Include the last delivery even if it arrives on the poll that closes the run. */
export function observeTransfers(
  previous: { running: boolean; seen: Set<string> } | null,
  events: Transfer[], running: boolean,
) {
  const seen = new Set(previous?.seen), fresh: Transfer[] = [];
  for (const event of events) {
    if (previous?.running && !seen.has(event.key)) fresh.push(event);
    seen.add(event.key);
  }
  return { fresh, current: { seen, running } };
}
