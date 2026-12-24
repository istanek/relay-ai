import type { ExperienceRow } from "./jevOutcomeEvaluation";

/**
 * The experience book: what the recorded runs say about each bot on each model, and about Relay itself. One reading
 * (experienceRows in lib/review/jevOutcomeEvaluation.ts) for the report script, the Diagnostics page and, later, the
 * app's own decisions about who gets a task. Pure: rows in, counts out. It counts and compares; it never says why, and
 * it holds bot and model names, tool names, guard names and numbers, no text of any task (docs/EXPERIENCE-BOOK.md).
 */

/** How a coding worker hands a batch back, by design: counted, never read as trouble. */
export const ROUTINE_GUARDS: readonly string[] = ["worker-scheduling-checkpoint", "worker-verification-boundary"];
/** An observation is made of a group with at least this many runs (tasks, calls) and at least this share of them. */
export const OBSERVE_FROM = 5, OBSERVE_SHARE = 0.3;
/** A bot is said to call a tool it is not given from this many such calls. */
export const OBSERVE_UNKNOWN_CALLS = 3;

/** What a guard did, as a clause that completes "… in 4 of 12 runs". A guard missing here is named by its key. */
const GUARD_WORDS: Record<string, string> = {
  "output-recovery:reasoning": "a response spent its whole limit on thinking",
  "output-recovery:prose": "an answer was cut off at the response limit",
  "output-recovery:tool": "a tool call was cut off at the response limit",
  "output-recovery:thinking-limit": "thinking was ended at the app's thinking limit",
  "output-recovery:thinking-off": "the model went on thinking with thinking switched off",
  "stream-recovery:dropped": "a response broke off before it was complete",
  "stream-recovery:idle": "a response stopped arriving",
  "stream-recovery:empty": "a response came back with no answer and no call",
  "stream-recovery:text_call": "a tool call was written as text",
  "stream-recovery:discarded": "the server dropped what the model generated after its text",
  "stream-recovery:tool_batch": "a response asked for more than 32 calls",
  "stream-recovery:source_batch": "a batch of reads would not fit the window",
  "unusable-response": "the run was closed after responses it could not use",
  "context-retry": "the server refused a request as too long for its window",
  "stagnation": "the run was closed for going on without new evidence",
  "completion-blocked": "an answer was held back because the task was not finished",
  "completion-stopped": "the run ended unfinished after reporting the same state again",
  "handoff-repair": "a reply repeated a transfer that was already approved",
  "stated-limit": "the prompt stated a larger response limit than the request had",
  "repeated-write": "one file was written whole for the third time or more",
  "stalled-teammate": "the run was stopped as a teammate that gave no sign of life",
  "missing-runtime:node": "a command needed Node.js, which is not set up",
  "missing-runtime:python": "a command needed Python, which is not set up",
  "missing-runtime:python3": "a command asked for `python` where Python is called `python3`",
  "worker-scheduling-checkpoint": "a coding worker handed its batch back at its turn limit",
  "worker-verification-boundary": "a coding worker handed back after its verification",
};
export const guardWords = (guard: string): string => GUARD_WORDS[guard] ?? GUARD_WORDS[guard.split(":")[0]] ?? guard;
const routine = (guard: string) => ROUTINE_GUARDS.includes(guard.split(":")[0]);

const CLASS_WORDS: Record<string, string> = {
  invalid_arguments: "arguments the tool could not use", environment_changed: "a file or state that was not as expected", policy: "a boundary that refused it",
  transient: "a service that did not answer", verification: "a check that failed", tool_error: "an error of the tool", workspace_busy: "a busy working folder",
  configuration: "a setting only the user can change", budget: "a time or size limit",
};
const ROLE_WORDS: Record<ExperienceRow["role"], string> = {
  owner: "own tasks", implementation: "coding worker", specialist: "teammate that writes files", consultation: "teammate that reads", worker: "worker",
};
export const roleWords = (role: ExperienceRow["role"]): string => ROLE_WORDS[role] ?? role;

export type ExperienceGroup = {
  botId: string; botName: string; endpoint: string; model: string; role: ExperienceRow["role"];
  runs: number; statuses: Record<string, number>;
  /** An owner's runs whose saved checks passed; null for a teammate. */
  verified: number | null;
  /** A teammate's runs that came back with a result (completed, or handed to its parent for review); null for an owner. */
  handedBack: number | null;
  /** An owner's tasks, and those of them that took more than one attempt (Continue); null for a teammate. */
  tasks: number | null; continued: number | null;
  /** Runs whose answer Jev had a concern about. */
  concerns: number;
  requests: number; medianMs: number | null;
  /** Runs whose guards were counted, and those of them in which a guard other than a routine one acted. */
  guardedRuns: number; troubledRuns: number;
  toolFailures: number; unrecoveredFailures: number; unknownToolCalls: number;
};
/** models: where the guard acted, with the counted runs of that model (`of`). */
export type GuardCount = { guard: string; words: string; routine: boolean; hits: number; runs: number;
  models: { endpoint: string; model: string; runs: number; of: number }[] };
export type ToolCount = { tool: string; failed: number; unrecovered: number; runs: number; classes: Record<string, number> };
export type UnknownToolCount = { tool: string; calls: number; runs: number; bots: { botId: string; botName: string; calls: number; runs: number }[] };
export type Observation = { about: "model" | "bot" | "tool"; subject: string; part: number; of: number; text: string };
export type ExperienceBook = {
  schema: "experience-book-v1"; since: number; guardsSince: number | null;
  /** keptRuns: runs of deleted chats that have their outcome only, kept before what a run met was. guardedRuns: runs whose
   * guards were counted. */
  runs: number; tasks: number; keptRuns: number; guardedRuns: number;
  groups: ExperienceGroup[]; guards: GuardCount[]; tools: ToolCount[]; unknownTools: UnknownToolCount[];
  observations: Observation[]; limits: string[];
};

export const EXPERIENCE_LIMITS = [
  "Counts of what was recorded, not causes: tasks are not handed out at random, and a bot that gets the hard ones looks worse.",
  "A guard that acted is the app correcting course. It says where runs needed help, not that the model was at fault.",
  "Guards are counted for runs that started after counting began. Older runs, and runs of chats deleted before what a run met was kept, have outcomes only.",
  "Of a deleted chat's run the app keeps which of its own tools failed and how many calls went to tools the run was not given, without their names.",
  "A failed tool call that was not made good is one that no later call of the same run repeated with success. A call the user stopped is not counted.",
  `An observation needs ${OBSERVE_FROM} runs and a share of ${Math.round(OBSERVE_SHARE * 100)} %. Both numbers are choices, not tests of significance.`,
];

const median = (values: number[]): number | null => {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return !sorted.length ? null : sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};
const add = (target: Record<string, number>, key: string, by = 1) => { target[key] = (target[key] ?? 0) + by; };
const times = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const handedBack = (row: ExperienceRow) => row.status === "completed" || row.status === "needs_review";
/** Of a run's guards, the ones that are not routine and acted. */
const trouble = (row: ExperienceRow) => Object.entries(row.difficulties?.guards ?? {}).filter(([guard, hits]) => hits > 0 && !routine(guard));

function groupsOf(rows: readonly ExperienceRow[]): ExperienceGroup[] {
  const attempts = new Map<string, number>(), members = new Map<string, ExperienceRow[]>();
  for (const row of rows) {
    if (row.role === "owner") attempts.set(row.taskId, (attempts.get(row.taskId) ?? 0) + 1);
    const key = [row.botId, row.endpoint, row.model, row.role].join("\0");
    members.set(key, [...members.get(key) ?? [], row]);
  }
  return [...members.values()].map((group): ExperienceGroup => {
    const first = group[0], owner = first.role === "owner", statuses: Record<string, number> = {};
    for (const row of group) add(statuses, row.status);
    const tasks = new Set(group.map(row => row.taskId)), known = group.filter(row => row.difficulties);
    const failures = known.flatMap(row => row.difficulties!.toolFailures);
    return { botId: first.botId, botName: [...group].reverse().find(row => row.botName)?.botName ?? "", endpoint: first.endpoint, model: first.model,
      role: first.role,
      runs: group.length, statuses, verified: owner ? group.filter(row => row.verified === true).length : null,
      handedBack: owner ? null : group.filter(handedBack).length,
      tasks: owner ? tasks.size : null, continued: owner ? [...tasks].filter(task => (attempts.get(task) ?? 0) > 1).length : null,
      concerns: group.filter(row => row.semantic === "concern").length, requests: group.reduce((sum, row) => sum + row.usage.requests, 0),
      medianMs: median(group.map(row => row.elapsedMs).filter((value): value is number => value !== null)),
      guardedRuns: group.filter(row => row.difficulties?.guards).length, troubledRuns: group.filter(row => trouble(row).length).length,
      toolFailures: failures.reduce((sum, failure) => sum + failure.failed, 0),
      unrecoveredFailures: failures.reduce((sum, failure) => sum + failure.unrecovered, 0),
      unknownToolCalls: known.reduce((sum, row) => sum + Object.values(row.difficulties!.unknownTools).reduce((calls, count) => calls + count, 0), 0) };
  }).sort((a, b) => b.runs - a.runs || a.botId.localeCompare(b.botId) || a.role.localeCompare(b.role) || a.model.localeCompare(b.model));
}

function guardsOf(rows: readonly ExperienceRow[]): GuardCount[] {
  const guarded = rows.filter(row => row.difficulties?.guards), perModel = new Map<string, number>();
  const model = (row: ExperienceRow) => `${row.endpoint}\0${row.model}`;
  for (const row of guarded) perModel.set(model(row), (perModel.get(model(row)) ?? 0) + 1);
  const counts = new Map<string, { hits: number; runs: number; models: Map<string, number> }>();
  for (const row of guarded) for (const [guard, hits] of Object.entries(row.difficulties!.guards!)) {
    if (hits <= 0) continue;
    const entry = counts.get(guard) ?? { hits: 0, runs: 0, models: new Map<string, number>() };
    entry.hits += hits; entry.runs++; entry.models.set(model(row), (entry.models.get(model(row)) ?? 0) + 1);
    counts.set(guard, entry);
  }
  return [...counts].map(([guard, entry]): GuardCount => ({ guard, words: guardWords(guard), routine: routine(guard), hits: entry.hits, runs: entry.runs,
    models: [...entry.models].map(([key, runs]) => ({ endpoint: key.split("\0")[0], model: key.split("\0")[1], runs, of: perModel.get(key)! }))
      .sort((a, b) => b.runs / b.of - a.runs / a.of || b.runs - a.runs || a.model.localeCompare(b.model)) }))
    .sort((a, b) => Number(a.routine) - Number(b.routine) || b.runs - a.runs || a.guard.localeCompare(b.guard));
}

function toolsOf(rows: readonly ExperienceRow[]): { tools: ToolCount[]; unknownTools: UnknownToolCount[] } {
  const tools = new Map<string, ToolCount>(), unknown = new Map<string, UnknownToolCount>();
  for (const row of rows) {
    if (!row.difficulties) continue;
    const seen = new Set<string>();
    for (const failure of row.difficulties.toolFailures) {
      const entry = tools.get(failure.tool) ?? { tool: failure.tool, failed: 0, unrecovered: 0, runs: 0, classes: {} };
      entry.failed += failure.failed; entry.unrecovered += failure.unrecovered; add(entry.classes, failure.class, failure.failed);
      if (!seen.has(failure.tool)) { seen.add(failure.tool); entry.runs++; }
      tools.set(failure.tool, entry);
    }
    for (const [tool, calls] of Object.entries(row.difficulties.unknownTools)) {
      const entry = unknown.get(tool) ?? { tool, calls: 0, runs: 0, bots: [] };
      let bot = entry.bots.find(item => item.botId === row.botId);
      if (!bot) entry.bots.push(bot = { botId: row.botId, botName: row.botName, calls: 0, runs: 0 });
      entry.calls += calls; entry.runs++; bot.calls += calls; bot.runs++; bot.botName ||= row.botName;
      unknown.set(tool, entry);
    }
  }
  return { tools: [...tools.values()].sort((a, b) => b.unrecovered - a.unrecovered || b.failed - a.failed || a.tool.localeCompare(b.tool)),
    unknownTools: [...unknown.values()].map(entry => ({ ...entry, bots: entry.bots.sort((a, b) => b.calls - a.calls || a.botId.localeCompare(b.botId)) }))
      .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool)) };
}

function observe(groups: ExperienceGroup[], guards: GuardCount[], tools: ToolCount[], unknownTools: UnknownToolCount[]): Observation[] {
  const found: Observation[] = [], notable = (part: number, of: number) => of >= OBSERVE_FROM && part / of >= OBSERVE_SHARE;
  const named = (group: { botId: string; botName: string }) => group.botName || group.botId;
  for (const guard of guards) {
    if (guard.routine) continue;
    for (const model of guard.models) if (notable(model.runs, model.of)) found.push({ about: "model", subject: `${model.model} · ${model.endpoint}`,
      part: model.runs, of: model.of, text: `On ${model.model} through ${model.endpoint}, ${guard.words} in ${model.runs} of ${model.of} runs.` });
  }
  for (const group of groups) {
    const who = `${named(group)} on ${group.model}`, subject = `${named(group)} · ${group.model}`;
    if (group.role === "owner") {
      const ended = group.runs - (group.statuses.running ?? 0) - (group.statuses.stopped ?? 0), unfinished = ended - (group.statuses.completed ?? 0);
      if (notable(group.continued!, group.tasks!)) found.push({ about: "bot", subject, part: group.continued!, of: group.tasks!,
        text: `${who}: ${group.continued} of ${group.tasks} own tasks took more than one attempt.` });
      if (notable(unfinished, ended)) found.push({ about: "bot", subject, part: unfinished, of: ended,
        text: `${who}: ${unfinished} of ${ended} own runs ended without completing.` });
    } else {
      const ended = group.runs - (group.statuses.running ?? 0), lost = ended - group.handedBack!;
      if (notable(lost, ended)) found.push({ about: "bot", subject, part: lost, of: ended,
        text: `${who} as a ${roleWords(group.role)}: ${lost} of ${ended} tasks did not come back with a result.` });
    }
  }
  for (const tool of unknownTools) for (const bot of tool.bots) {
    // "other": a name that is not shaped like a tool's, or one of a deleted chat, whose names are not kept.
    const what = tool.tool === "other" ? "called tools it is not given" : `called ${tool.tool}, a tool it is not given,`;
    if (bot.calls >= OBSERVE_UNKNOWN_CALLS) found.push({ about: "bot", subject: named(bot), part: bot.calls, of: bot.calls,
      text: `${named(bot)} ${what} ${times(bot.calls, "time")} in ${times(bot.runs, "run")}.` });
  }
  for (const tool of tools) {
    if (!notable(tool.unrecovered, tool.failed)) continue;
    const [most] = Object.entries(tool.classes).sort(([, a], [, b]) => b - a);
    found.push({ about: "tool", subject: tool.tool, part: tool.unrecovered, of: tool.failed,
      text: `${tool.tool} failed ${times(tool.failed, "time")} in ${times(tool.runs, "run")} and ${tool.unrecovered} of the failures were not made good; `
        + `most often ${CLASS_WORDS[most[0]] ?? most[0]}.` });
  }
  return found.sort((a, b) => b.part / b.of - a.part / a.of || b.of - a.of || a.text.localeCompare(b.text));
}

/** The book of these rows. since: the time the rows start at; guardsSince: when the app began to count guards. */
export function experienceBook(rows: readonly ExperienceRow[], options: { since?: number; guardsSince?: number | null } = {}): ExperienceBook {
  const groups = groupsOf(rows), guards = guardsOf(rows), { tools, unknownTools } = toolsOf(rows);
  return { schema: "experience-book-v1", since: options.since ?? 0, guardsSince: options.guardsSince ?? null,
    runs: rows.length, tasks: new Set(rows.map(row => row.taskId)).size, keptRuns: rows.filter(row => !row.difficulties).length,
    guardedRuns: rows.filter(row => row.difficulties?.guards).length, groups, guards, tools, unknownTools,
    observations: observe(groups, guards, tools, unknownTools), limits: EXPERIENCE_LIMITS };
}

const cell = (value: unknown) => String(value ?? "").replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
const seconds = (value: number | null) => value === null ? "unknown" : (value / 1000).toFixed(1);
/** What a group's runs came to, in the words of its role. */
export function groupOutcome(group: ExperienceGroup): string {
  return group.role === "owner" ? `${group.statuses.completed ?? 0} completed, ${group.verified} verified` : `${group.handedBack} came back`;
}
/** The book as a page a person reads; the JSON has every field. */
export function experienceMarkdown(book: ExperienceBook): string {
  const ends = (group: ExperienceGroup) => Object.entries(group.statuses).sort(([a], [b]) => a.localeCompare(b))
    .map(([status, runs]) => `${status} ${runs}`).join(", ");
  const where = (guard: GuardCount) => guard.models.slice(0, 3).map(model => `${model.model} ${model.runs}/${model.of}`).join(", ");
  const most = (tool: ToolCount) => Object.entries(tool.classes).sort(([, a], [, b]) => b - a).slice(0, 2)
    .map(([name, count]) => `${name} ${count}`).join(", ");
  return ["# Experience book", "",
    `${times(book.runs, "run")} of ${times(book.tasks, "task")}. Guards were counted in ${book.guardedRuns} of them`
      + `${book.keptRuns ? `; ${book.keptRuns} are kept from deleted chats and have outcomes only` : ""}.`, "",
    "## Observations", "", ...(book.observations.length ? book.observations.map(item => `- ${item.text}`) : ["Nothing crosses the thresholds."]), "",
    "## By bot, model and role", "",
    "| bot | model | role | runs | outcome | ended as | more than one attempt | runs a guard acted in | failed calls | median s |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...book.groups.map(group => `| ${cell(group.botName || group.botId)} | ${cell(group.model)} · ${cell(group.endpoint)} | ${roleWords(group.role)} `
      + `| ${group.runs} | ${groupOutcome(group)} | ${ends(group)} | ${group.tasks === null ? "" : `${group.continued}/${group.tasks} tasks`} `
      + `| ${group.troubledRuns}/${group.guardedRuns} | `
      + `${group.toolFailures}${group.unrecoveredFailures ? ` (${group.unrecoveredFailures} not made good)` : ""} | ${seconds(group.medianMs)} |`),
    "", "## What the runs met", "",
    ...(book.guards.length ? ["| what happened | runs | times | where (runs of that model) |", "| --- | --- | --- | --- |",
      ...book.guards.map(guard => `| ${cell(guard.words)}${guard.routine ? " (routine)" : ""} | ${guard.runs} | ${guard.hits} | ${cell(where(guard))} |`)]
      : ["No guard acted in the counted runs."]),
    "", "## Tools", "",
    ...(book.tools.length ? ["| tool | failed calls | not made good | runs | most often |", "| --- | --- | --- | --- | --- |",
      ...book.tools.map(tool => `| ${cell(tool.tool)} | ${tool.failed} | ${tool.unrecovered} | ${tool.runs} | ${cell(most(tool))} |`)]
      : ["No tool call failed."]),
    ...(book.unknownTools.length ? ["", "Calls to a tool the run was not given: " + book.unknownTools.map(tool =>
      `${tool.tool} ${times(tool.calls, "time")} (${tool.bots.map(bot => `${bot.botName || bot.botId} ${bot.calls}`).join(", ")})`).join("; ") + "."] : []),
    "", ...book.limits.map(limit => `- ${limit}`), ""].join("\n");
}
