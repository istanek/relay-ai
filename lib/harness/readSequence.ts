import { requestedReadMarker } from "./requestLimits";
import { outsideFences } from "./requestedSpans";

/** A declared file traversal is evidence to check, never permission to open another file.
 * Only recognize explicit labels and literal relative paths. Plain read-until requests
 * retain their simpler marker check. */
type Read = { path: string; content: string; complete: boolean };
export type ReadProgress = { marker: string; reached: boolean; count: number; last?: string; pending?: string;
  problem?: string; field?: string; values?: string[]; exact?: boolean };

function relativeName(value: string) {
  const name = value.replaceAll("\\", "/").replace(/^\.\//, "");
  return name.length <= 240 && name.split("/").every(part => /^[\w-][\w.-]*$/.test(part)) ? name : undefined;
}

function sequence(request: string) {
  const text = outsideFences(request);
  const first = /^(?:please +)?(?:read|open|start with) +([.\w/\\-]+?)(?=,| +then\b|\.\s)/i.exec(text.trim());
  const link = /\bfollow (?:each |every |the )?([A-Z][A-Z0-9_-]{1,39}) (?:filename|path|link)\b/.exec(text)?.[1];
  const start = first && relativeName(first[1]);
  if (!start || !link) return;
  const field = /\b(?:[Rr]emember|[Cc]ollect|[Rr]ecord) (?:each|every) ([A-Z][A-Z0-9_-]{1,39}) (?:word|value|code)\b/.exec(text)?.[1];
  const format = field && new RegExp(
    "\\b[Rr]eturn only (?:the )?(?:(\\w+) )?" + field + " (?:words|values|codes) in order separated by spaces(?:[.!]|$)"
  ).exec(text);
  const number = format && format[1];
  const count = number && (/^\d+$/.test(number) ? Number(number)
    : ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].indexOf(number));
  return { start, link, field, exact: Boolean(format), count };
}

export function readProgress(request: string, reads: Iterable<Read>): ReadProgress | undefined {
  const marker = requestedReadMarker(request);
  if (!marker) return;
  const pattern = sequence(request);
  const progress: ReadProgress = { marker, reached: false, count: 0 };
  if (!pattern) {
    for (const read of reads) if (read.content.split(/\s+/).includes(marker)) {
      progress.reached = true;
      break;
    }
    return progress;
  }

  const visited = new Map<string, string>();
  progress.pending = pattern.start;
  const values: string[] = [];
  if (pattern.field) Object.assign(progress, { field: pattern.field, values, exact: pattern.exact });
  for (const read of reads) {
    const path = relativeName(read.path);
    if (!path || !read.complete) continue;
    if (visited.has(path) && visited.get(path) !== read.content) {
      progress.problem = "A previously read record changed during traversal.";
      break;
    }
    if (progress.reached || path !== progress.pending) continue;
    const lines = read.content.split(/\r?\n/).map(line => line.trim().split(/\s+/));
    const links = lines.filter(([label]) => label === pattern.link);
    const terminal = lines.some(parts => parts.length === 1 && parts[0] === marker);
    const next = links.length === 1 && links[0].length === 2 ? relativeName(links[0][1]) : undefined;
    if (terminal ? links.length : !next || next === path || visited.has(next)) {
      progress.problem = "The file sequence contains an ambiguous, unsafe, missing or cyclic reference.";
      break;
    }
    if (pattern.field) for (const parts of lines.filter(parts => parts[0] === pattern.field)) {
      if (parts.length !== 2 || !/^[\p{L}\p{N}_.-]{1,64}$/u.test(parts[1]) || values.length >= 64) {
        progress.problem = "The requested field cannot be extracted unambiguously within the evidence limit.";
        return progress;
      }
      values.push(parts[1]);
    }
    visited.set(path, read.content);
    progress.count++;
    progress.last = path;
    progress.pending = next;
    progress.reached = terminal;
    if (terminal && typeof pattern.count === "number" && pattern.count >= 0 && values.length !== pattern.count) {
      progress.problem = "The file sequence ended with a different number of values than requested.";
    }
  }
  return progress;
}
