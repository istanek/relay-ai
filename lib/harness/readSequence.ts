import { requestedReadMarker } from "./requestLimits";

type Read = { path: string; content: string; complete: boolean };
export type ReadProgress = { marker: string; reached: boolean; count: number; last?: string };

/** A checkpoint records exposure, never instructions or a derived answer. Repeated reads
 * of the same path cannot buy another recovery attempt. A newer version supersedes it. */
export function readProgress(request: string, reads: Iterable<Read>): ReadProgress | undefined {
  const marker = requestedReadMarker(request);
  if (!marker) return;
  const observed = new Map<string, boolean>();
  let last: string | undefined;
  for (const read of reads) {
    if (!read.complete) continue;
    observed.set(read.path, read.content.split(/\s+/).includes(marker));
    last = read.path;
  }
  return { marker, reached: [...observed.values()].some(Boolean), count: observed.size, last };
}
