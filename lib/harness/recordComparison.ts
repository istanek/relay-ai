/** Small, deterministic projections over complete observations. No file access or tool authority. */
export function directInputs(request: string) {
  const clause = /^(?:please )?read ([^\n]{1,512}?)\.(?=\s|$)/i.exec(request)?.[1];
  if (!clause) return;
  const paths = clause.split(/,\s*(?:and\s+)?|\s+and\s+/i);
  if (paths.length <= 8 && paths.every(path => /^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+$/.test(path))) return paths;
}

type Read = (path: string) => string | undefined;
type Projection = { text: string; method: string; acceptsDraft: (draft: string) => boolean; equivalent?: (draft: string) => boolean };
export type RecordRule = { target: string; project: (read: Read) => Projection | undefined };

/** A conflict at the greatest key is ambiguous. An older conflict cannot affect the result. */
function latest<T>(rows: Iterable<{ key: number; value: T }>) {
  let best = -Infinity, result: T | undefined;
  for (const { key, value } of rows) {
    if (key > best) { best = key; result = value; }
    else if (key === best && result !== value) result = undefined;
  }
  return result;
}

function logWindow(text: string) {
  const range = /\bfrom (\d\d:\d\d:\d\d) inclusive (?:until|to) (\d\d:\d\d:\d\d) exclusive on ([a-z]+ \d{1,2}, \d{4}|\d{4}-\d\d-\d\d)\b/i.exec(text);
  if (!range) return;
  const day = Date.parse(range[3] + " 00:00:00 UTC");
  if (!Number.isFinite(day)) return;
  const date = new Date(day).toISOString().slice(0, 10);
  const named = new Date(day).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
  if (date !== range[3] && named.toLowerCase() !== range[3].toLowerCase()) return;
  const [start, end] = [range[1], range[2]].map(time => Date.parse(date + "T" + time + "Z"));
  if (start < end && end <= day + 86400000) return { start, end };
}

function logRule(request: string, target: string, paths: string[]): RecordRule | undefined {
  const window = logWindow(request);
  const threshold = /\bfinal status (?:is )?([1-5]\d\d) or higher\b/i.exec(request)?.[1];
  if (!window || !threshold || !/\bUTC timestamp, request ID and HTTP status\b/i.test(request)
    || !/\blatest event within\b/i.test(request) || !/\bsorted alphabetically\b/i.test(request)
    || !/\bone per line\b/i.test(request) || !/\bwithout headings\b/i.test(request)) return;
  return { target, project(read) {
    const groups = new Map<string, { key: number; value: number }[]>();
    for (const path of paths) {
      const content = read(path);
      if (content === undefined) return;
      for (const line of content.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const event = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\s+([\w-]+)\s+([1-5]\d\d)$/.exec(line);
        if (!event) return;
        const key = Date.parse(event[1]);
        if (!Number.isFinite(key) || new Date(key).toISOString().replace(".000Z", "Z") !== event[1]) return;
        if (key < window.start || key >= window.end) continue;
        const rows = groups.get(event[2]) ?? [];
        rows.push({ key, value: Number(event[3]) });
        groups.set(event[2], rows);
      }
    }
    const ids: string[] = [];
    for (const [id, rows] of groups) {
      const status = latest(rows);
      if (status === undefined) return;
      if (status >= Number(threshold)) ids.push(id);
    }
    return { text: ids.sort().join("\n"), method: "I applied the UTC window before comparing each request’s latest status.",
      acceptsDraft: draft => draft.trim().split(/\r?\n/).every(id => /^[\w-]+$/.test(id)) };
  } };
}

/** Interpret only an explicit list of mandatory checks. Unknown policy clauses require review. */
function requiredChecks(policy: string) {
  let required: string[] | undefined, paths: string[] | undefined, allPass = false;
  for (const clause of policy.trim().split(/\.\s+|\n+/)) {
    const line = clause.trim().replace(/\.$/, "");
    const names = /^(?:(?:the )?(?:only )?required checks are|required checks:) (.+)$/i.exec(line);
    if (/^release only if all required checks pass$/i.test(line)) allPass = true;
    else if (/^a skipped or pending required check blocks release$/i.test(line)) continue;
    else if (!required && names) required = names[1].toLowerCase().split(/,\s*(?:and )?| and /);
    else if (!paths && /^read /i.test(line)) paths = directInputs(line + ".");
    else return;
  }
  if (!allPass || !required || !paths || new Set(required).size !== paths.length || required.length !== paths.length) return;
  const checks = new Map<string, string>();
  for (const path of paths) {
    const name = path.split("/").at(-1)?.toLowerCase().replace(/\.txt$/, "");
    if (!name || !required.includes(name) || checks.has(name)) return;
    checks.set(name, path);
  }
  return checks;
}

function releaseRule(request: string, target: string, policy: string): RecordRule | undefined {
  if (!/\blatest attempt by number\b/i.test(request) || !/\brelease \(boolean\)/i.test(request)
    || !/\bblockers \(alphabetically sorted array\b/i.test(request) || !/\blowercase\b/i.test(request)) return;
  return { target, project(read) {
    const checks = requiredChecks(read(policy) ?? "");
    if (!checks) return;
    const blockers: string[] = [];
    for (const [name, path] of checks) {
      const lines = read(path)?.trim().split(/\r?\n/);
      if (!lines) return;
      const attempts = [];
      for (const line of lines) {
        const attempt = /^attempt (\d+) (PASS|FAIL|SKIPPED|PENDING)$/.exec(line);
        if (!attempt || !Number.isSafeInteger(Number(attempt[1]))) return;
        attempts.push({ key: Number(attempt[1]), value: attempt[2] });
      }
      const state = latest(attempts);
      if (!state) return;
      if (state !== "PASS") blockers.push(name);
    }
    const decision = { release: blockers.length === 0, blockers: blockers.sort() };
    return { text: JSON.stringify(decision, null, 2),
      equivalent(draft) {
        if (!this.acceptsDraft(draft)) return false;
        const value = JSON.parse(draft);
        return value.release === decision.release && JSON.stringify(value.blockers) === JSON.stringify(decision.blockers);
      },
      method: "I used the highest numbered attempt for every required check.",
      acceptsDraft(draft) {
        try {
          const value = JSON.parse(draft);
          return Object.keys(value).length === 2 && typeof value.release === "boolean" && Array.isArray(value.blockers)
            && value.blockers.every((item: unknown) => typeof item === "string");
        } catch { return false; }
      } };
  } };
}

export function recordRule(request: string, targets: string[]): RecordRule | undefined {
  if (targets.length !== 1 || request.length > 4096 || !/\bverify\b/i.test(request) || !/\bcreate\b/i.test(request)
    || !/\b(?:leave|keep) (?:all )?input files unchanged\b/i.test(request)
    || /\b(?:skip|except|exclude|instead|unless|omit|limit|override|append|reverse|descending|ignore|additional|extra|prefix|suffix)\b/i.test(request)) return;
  const target = targets[0], paths = directInputs(request);
  if (paths?.every(path => /\.log$/i.test(path)) && /\.txt$/i.test(target)) return logRule(request, target, paths);
  const policy = /^(?:please )?read ((?:[\w-]+\/)*[\w-]+\.(?:txt|md)) and (?:the )?(?:\w+ )?checks it names\./i.exec(request)?.[1];
  if (policy && /\.json$/i.test(target)) return releaseRule(request, target, policy);
}
