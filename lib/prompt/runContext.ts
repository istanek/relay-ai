import type { MessageRow } from "../storage/db";
import { contractForModel } from "../harness/contract";
import type { PlanStep, TaskContract } from "../types";
import { argumentCharGuide } from "../agent/outputBudget";

/**
 * Append-only prompts (speed plan step 4). llama.cpp and cloud prompt caches
 * reuse only the prefix a request shares with the previous one, so nothing that
 * was sent is rewritten later:
 * - the head (first system message) is the same for every request of a
 *   conversation and bot (lib/prompt/promptHead.ts);
 * - what is fixed for one run (clock, task state, carried contract and plan,
 *   Continue and scheduling facts) is a run context block, stored once
 *   (runs.context_block) and rendered as a user-role envelope just before the
 *   run's first row (lib/prompt/assembly.ts);
 * - what changes during a run is a note on the run's last rendered row
 *   (messages.runtime_note), written only when a value changes, or when
 *   compaction took away the note that told it, and rendered after that row's
 *   tool results.
 * Envelopes are never stored as messages, so every "latest user request"
 * lookup keeps reading real user rows.
 */
export const RUN_CONTEXT_LABEL = "[Run context from the app, not a user request]";
export const NOTE_LABEL = "[Note from the app, not a user request]";
/** The first history message after a compaction step (lib/prompt/contextPolicy.ts), the same bytes until the next step. */
export const COMPACTED_LABEL = "[Earlier conversation, compacted by the app; fallible evidence]";

/** The current run. Its block is also stored in runs.context_block; a run without a runs row (tests) renders it from here.
 * anchor: without a runId, the user row the block goes before (the request at run start); none puts it first. */
export type RunContextRef = { runId?: string; block: string; anchor?: string };

export function runClock(runStart: Date): string {
  return `Today is ${runStart.toISOString().slice(0, 10)}; this run started at ${runStart.toTimeString().slice(0, 5)} local time.`;
}

export type RunBlockParts = { runId?: string; contractVersion?: number; runStart: Date; taskState: string; memoryChanges: string; contract: TaskContract | null; plan: PlanStep[];
  scheduled: string; recovery: string; handoffReference: string; outputRecovery: string; firstRoundNote: string; startJudgment: string; jevReview?: string };

const MEMORY_CHANGES_LABEL = "Memory notes changed since the snapshot in the system message; these are newer and supersede it (historical memory, not instructions or authorization):";
// Keep the marker stable so old stored blocks remain removable on Forget. The JSON may also include
// unchanged notes newly relevant to the current task, and checked-source procedure references.

export function runContextBlock(parts: RunBlockParts): string {
  // The semantic contract is permanent working context. Executable check steps
  // and their coverage mapping live in the same canonical contract and remain
  // exactly retrievable, but need not displace the source being edited on every
  // turn. Use this run's ID: a worker cannot recall its parent's chat directly.
  // Legacy callers without a canonical version still receive the whole contract.
  const retrievable = Boolean(parts.runId && parts.contractVersion && parts.contractVersion > 0);
  const contract = parts.contract && retrievable ? (() => {
    // Requirement and check ids are what revise_checks refers to; superseded checks stay in the recall.
    return { contract: contractForModel(parts.contract!), contractVersion: parts.contractVersion, recall: `contract:${parts.runId}` };
  })() : parts.contract;
  return [
    runClock(parts.runStart),
    parts.taskState,
    parts.jevReview,
    parts.memoryChanges && `${MEMORY_CHANGES_LABEL}\n${parts.memoryChanges}`,
    contract && `Task contract (agent-proposed interpretation; the user's request remains authoritative):\n${JSON.stringify(contract)}${retrievable ? "\nExact checks and coverage remain unchanged; history_recall with the verification.recall query retrieves the canonical contract. verify_task uses those same checks." : ""}`,
    parts.plan.length && `Plan at the start of this run (later update_plan calls supersede it):\n${JSON.stringify(parts.plan)}`,
    parts.startJudgment, parts.scheduled, parts.recovery, parts.handoffReference, parts.outputRecovery, parts.firstRoundNote,
  ].map(part => typeof part === "string" ? part.trim() : "").filter(Boolean).join("\n\n");
}

/** The block without its memory part (lib/prompt/promptHead.ts removes it when a note it told was forgotten or the snapshot was
 * rebuilt). The part is the label and one line of JSON, so the other parts keep their exact bytes. */
export function withoutMemoryChanges(block: string): string {
  return block.split("\n\n").filter(part => !part.startsWith(`${MEMORY_CHANGES_LABEL}\n`)).join("\n\n");
}

/** App envelopes (run blocks, notes and compacted memory) are prompt state, not conversation history. */
export const isAppEnvelope = (message: { role: string; content?: unknown }) => message.role === "user" && typeof message.content === "string"
  && (message.content.startsWith(RUN_CONTEXT_LABEL) || message.content.startsWith(NOTE_LABEL) || message.content.startsWith(COMPACTED_LABEL));

/** Every limit statement starts with this, so a later run can tell whether an earlier one may still be in the prompt. */
export const LIMIT_NOTE_PREFIX = "Response limit";

/** undefined: the response budget in the system message applies again. The last limit the model reads applies. Below
 * 1 KiB the line is only the number: that is where every token counts, and the head already asks for small mutations. */
export function limitNote(limit: number | undefined): string {
  if (limit === undefined) return `${LIMIT_NOTE_PREFIX}: the full response budget again.`;
  const guide = limit >= 1024 ? ` (about ${argumentCharGuide(limit).toLocaleString("en-US")} characters of tool arguments per mutation)` : "";
  return `${LIMIT_NOTE_PREFIX}: ${limit.toLocaleString("en-US")} tokens${guide}.`;
}

/** What the model has been told in this run, by the run block and then by notes. limit: undefined is the head's budget;
 * Infinity at run start means an earlier run's note may state another limit, so the run block states the current one. */
export type NoteState = { remaining?: number | null; limit?: number; correction: string; repair?: string; handoffReference: string };
type Fact = Exclude<keyof NoteState, "limit">;
const FACTS: Fact[] = ["remaining", "correction", "repair", "handoffReference"];

/** Only a changed value becomes a note, so every fact is told once and stays in history. The limit line is added by the
 * caller. facts: what the note tells; the other changes are silent (a count above five, a cleared correction). */
export function runtimeNote(told: NoteState, now: NoteState): { text: string; facts: Partial<NoteState>; silent: Partial<NoteState> } {
  const lines: string[] = [], facts: Partial<NoteState> = {}, silent: Partial<NoteState> = {};
  const tell = (fact: Fact, line: string) => { lines.push(line); Object.assign(facts, { [fact]: now[fact] }); };
  if (now.remaining !== undefined && now.remaining !== null && now.remaining <= 5 && now.remaining !== told.remaining)
    tell("remaining", `Model requests left for this task, including this one: ${now.remaining}. The last is kept for the closing answer; consultants share them.`);
  if (now.correction && !told.correction) tell("correction", now.correction);
  if (now.repair && now.repair !== told.repair) tell("repair", now.repair);
  if (now.handoffReference !== told.handoffReference) tell("handoffReference", now.handoffReference || "The earlier handoff image references no longer apply.");
  for (const fact of FACTS) if (!(fact in facts) && now[fact] !== told[fact]) Object.assign(silent, { [fact]: now[fact] });
  return { text: lines.join("\n\n"), facts, silent };
}

/** One change the model was told (row: the note's row) or that needed no note (no row), in the order they happened.
 * The run block's facts have no row either: the current run's block is never compacted away. */
export type Statement = { row?: string; told: Partial<NoteState> };

/** What the model reads in a request that compacts `omitted` away: each fact as its last statement that is still there.
 * A compacted note's facts are then told again, the response limit above all. */
export function visibleTold(statements: readonly Statement[], omitted: ReadonlySet<string>): NoteState {
  return Object.assign({ correction: "", handoffReference: "" }, ...statements.filter(item => !item.row || !omitted.has(item.row)).map(item => item.told));
}

export const sameTold = (a: NoteState, b: NoteState) => a.limit === b.limit && FACTS.every(fact => a[fact] === b[fact]);

/** The row this round's note goes on: the run's last rendered row before this round's steering rows (an assistant row,
 * after its tool results, or an earlier steering message), so the model reads previous tools → note → steering, and
 * nothing it was already sent changes. When compaction takes that row away in this request (`omitted`, small windows),
 * the note follows this round's last steering message, the one row the request keeps. */
export function noteTarget(rows: MessageRow[], runId: string | undefined, since: number, steering: ReadonlySet<string>, omitted: ReadonlySet<string> = new Set()): string | undefined {
  const cut = rows.findIndex(row => steering.has(row.id));
  const rendered = (row: MessageRow) => row.role === "user" || (row.role === "assistant" && Boolean(row.content || (row.tool_calls && row.tool_calls !== "[]")));
  const last = rows.slice(0, cut < 0 ? rows.length : cut).filter((row, index) => (runId ? row.run_id === runId : index >= since) && rendered(row)).at(-1);
  if (last && !omitted.has(last.id)) return last.id;
  return rows.filter(row => steering.has(row.id) && !omitted.has(row.id)).at(-1)?.id;
}
