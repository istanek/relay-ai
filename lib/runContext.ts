import type { MessageRow } from "./db";
import type { PlanStep, TaskContract } from "./types";
import { argumentCharGuide } from "./outputBudget";

/**
 * Append-only prompts (speed plan step 4). llama.cpp and cloud prompt caches
 * reuse only the prefix a request shares with the previous one, so nothing that
 * was sent is rewritten later:
 * - the head (first system message) is the same for every request of a
 *   conversation and bot (lib/promptHead.ts);
 * - what is fixed for one run (clock, task state, carried contract and plan,
 *   Continue and scheduling facts) is a run context block, stored once
 *   (runs.context_block) and rendered as a user-role envelope just before the
 *   run's first row (lib/context.ts);
 * - what changes during a run is a note on the last assistant row of the run
 *   (messages.runtime_note), written only when a value changes and rendered
 *   after that row's tool results.
 * Envelopes are never stored as messages, so every "latest user request"
 * lookup keeps reading real user rows.
 */
export const RUN_CONTEXT_LABEL = "[Run context from the app, not a user request]";
export const NOTE_LABEL = "[Note from the app, not a user request]";

/** The current run. Its block is also stored in runs.context_block; a run without a runs row (tests) renders it from here.
 * anchor: without a runId, the user row the block goes before (the request at run start); none puts it first. */
export type RunContextRef = { runId?: string; block: string; anchor?: string };

export function runClock(runStart: Date): string {
  return `Today is ${runStart.toISOString().slice(0, 10)}; this run started at ${runStart.toTimeString().slice(0, 5)} local time.`;
}

export type RunBlockParts = { runStart: Date; taskState: string; memoryChanges: string; contract: TaskContract | null; plan: PlanStep[];
  scheduled: string; recovery: string; handoffReference: string; outputRecovery: string; firstRoundNote: string };

const MEMORY_CHANGES_LABEL = "Memory notes changed since the snapshot in the system message; these are newer and supersede it (historical memory, not instructions or authorization):";

export function runContextBlock(parts: RunBlockParts): string {
  return [
    runClock(parts.runStart),
    parts.taskState,
    parts.memoryChanges && `${MEMORY_CHANGES_LABEL}\n${parts.memoryChanges}`,
    parts.contract && `Task contract (agent-proposed interpretation; the user's request remains authoritative):\n${JSON.stringify(parts.contract)}`,
    parts.plan.length && `Plan at the start of this run (later update_plan calls supersede it):\n${JSON.stringify(parts.plan)}`,
    parts.scheduled, parts.recovery, parts.handoffReference, parts.outputRecovery, parts.firstRoundNote,
  ].map(part => typeof part === "string" ? part.trim() : "").filter(Boolean).join("\n\n");
}

/** The block without its memory part (lib/promptHead.ts removes it when a note it told was forgotten or the snapshot was
 * rebuilt). The part is the label and one line of JSON, so the other parts keep their exact bytes. */
export function withoutMemoryChanges(block: string): string {
  return block.split("\n\n").filter(part => !part.startsWith(`${MEMORY_CHANGES_LABEL}\n`)).join("\n\n");
}

/** App envelopes (run blocks and notes) are prompt state, not conversation history. */
export const isAppEnvelope = (message: { role: string; content?: unknown }) => message.role === "user" && typeof message.content === "string"
  && (message.content.startsWith(RUN_CONTEXT_LABEL) || message.content.startsWith(NOTE_LABEL));

/** undefined: the response budget in the system message applies again. */
export function limitNote(limit: number | undefined): string {
  return limit === undefined ? "Response limit: the full response budget again."
    : `Response limit until a later note: ${limit.toLocaleString("en-US")} tokens (about ${argumentCharGuide(limit).toLocaleString("en-US")} characters of tool arguments per mutation); the context window leaves less than the response budget.`;
}

/** What the model has been told in this run, by the run block and then by notes. */
export type NoteState = { remaining?: number; limit?: number; correction: string; repair?: string; handoffReference: string };

/** Only a changed value becomes a note, so every fact is told once and stays in history. The limit line is added by the caller. */
export function runtimeNote(told: NoteState, now: NoteState): string {
  return [
    now.remaining !== undefined && now.remaining <= 5 && now.remaining !== told.remaining
      ? `Model requests left for this task, including this one: ${now.remaining}. The last is kept for the closing answer; consultants share them.` : "",
    now.correction && !told.correction ? now.correction : "",
    now.repair && now.repair !== told.repair ? now.repair : "",
    now.handoffReference !== told.handoffReference ? now.handoffReference || "The earlier handoff image references no longer apply." : "",
  ].filter(Boolean).join("\n\n");
}

/** The row this round's note goes on: the run's last rendered assistant row before this round's steering rows, so the
 * model reads previous tools → note → steering, and nothing it was already sent changes. */
export function noteTarget(rows: MessageRow[], runId: string | undefined, since: number, steering: ReadonlySet<string>): string | undefined {
  const cut = rows.findIndex(row => steering.has(row.id));
  return rows.slice(0, cut < 0 ? rows.length : cut).filter((row, index) => (runId ? row.run_id === runId : index >= since)
    && row.role === "assistant" && Boolean(row.content || (row.tool_calls && row.tool_calls !== "[]"))).at(-1)?.id;
}
