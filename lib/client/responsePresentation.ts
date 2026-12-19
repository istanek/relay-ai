import type { BotHandoff, BotIdentity } from "../team/botTypes";
import type { Attachment, ToolStageState } from "../types";
import { reviewRevisionLabel, type ReviewCorrection, type ReviewRevision } from "../agent/answerRevision";

/** One tool call as the transcript shows it. lib/client/chatTurns.ts builds Stage from this; defined here so the round
 *  that made the call can carry it without the two modules importing each other. */
export type ResponseStep = { id: string; label: string; detail?: string; icon?: string; state: ToolStageState; attachments?: Attachment[] };

/**
 * `steps` are the tool calls this round made, kept with the round that made them. The turn also collects every step
 * in one list for the run record; this pairing is what lets the transcript read in the order things happened —
 * what the agent said, what it then did, what it said next.
 */
/**
 * `withdrawn` is set when a round's answer was taken back mid-run - a failed check, or a reviewer's concern. The text
 * is kept rather than deleted: it was on screen being read, and making it vanish without a word is what the deletion
 * used to do. It folds away under its reason and stays there - through the end of the turn and through a reload, as
 * lib/client/chatTurns.ts rebuilds rejected rows the same way - so nothing a reader saw ever leaves without saying why.
 */
export type ResponsePart = { id: string; bot: BotIdentity; content: string; thinking: string; handoff?: BotHandoff; steps?: ResponseStep[]; withdrawn?: string; corrected?: string;
  reviewCorrection?: ReviewCorrection; reviewRevision?: ReviewRevision };
export type PresentedResponse = ResponsePart & { earlierVersion?: "superseded" | "pending" | "unfinished"; revisionLabel?: string };

/** Characters of prose from which a finished turn keeps an earlier round on screen instead of folding it away. */
export const SUBSTANTIAL_PROSE = 400;

/** A live transcript must not mount hours of finished tool rows on every update.
 * Keep recent results and every pending action visible; older results remain in
 * a disclosure with their original round and bot. This never changes run data. */
export const RECENT_LIVE_STEPS = 32;
export function presentLiveSteps(parts: readonly PresentedResponse[]) {
  const retained = new Set<ResponseStep>();
  let completed = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const steps = parts[i].steps ?? [];
    for (let j = steps.length - 1; j >= 0; j--) {
      const step = steps[j];
      if (step.state === "active" || step.state === "queued" || completed++ < RECENT_LIVE_STEPS) retained.add(step);
    }
  }
  const current = new Map<string, ResponseStep[]>();
  const earlier: { id: string; bot: BotIdentity; steps: ResponseStep[] }[] = [];
  let count = 0, failed = 0;
  for (const part of parts) {
    const recent: ResponseStep[] = [], older: ResponseStep[] = [];
    for (const step of part.steps ?? []) (retained.has(step) ? recent : older).push(step);
    current.set(part.id, recent);
    if (older.length) {
      earlier.push({ id: part.id, bot: part.bot, steps: older });
      count += older.length; failed += older.filter(step => step.state === "error").length;
    }
  }
  return { current, earlier, count, failed };
}

/**
 * Keep conversation output separate from the agent's intermediate rounds.
 * A newly started empty round must not replace the latest meaningful update.
 * The original bot identity and all non-empty history remain available.
 *
 * While the run is still working, every round it has written stays on screen in the order it was written: watching
 * a long task meant reading one sentence with everything the agent had said folded away behind "Run activity", and
 * the sentence changed each round so there was nothing to follow. A finished turn folds back to its answer, with
 * the rounds that led there in the history, because by then they are history - except a round of SUBSTANTIAL_PROSE
 * or more, which was an answer in its own right and stays where it was read.
 */
export function presentResponses(parts: ResponsePart[], live = false, working = live) {
  let latest = -1;
  parts.forEach((part, index) => { if (part.content.trim() && !part.withdrawn) latest = index; });
  // A round long enough to have been read as an answer stays an answer. Folding it at the end of the turn was the
  // disappearing answer once more: a long reply, a tool call, then "Hotovo", and the reply went into Run activity
  // while it was being read (audit 2026-10-21). A one-line preamble ("Let me check the files.") still folds.
  const substantial = (part: ResponsePart) => part.content.trim().length >= SUBSTANTIAL_PROSE;
  // A round that only called a tool wrote nothing, and its steps hang on that wordless round: judging a round by its
  // prose alone dropped it, and the steps with it. Live, a round counts if it said something or did something.
  const shows = (part: ResponsePart, index: number) => live
    ? Boolean(part.content.trim() || part.steps?.length)
    // A withdrawn round outlives the turn it was written in. It used to vanish twice - once into its fold while the
    // run was still working, and again when the turn finished - which is the disappearing answer read as a bug.
    // Review revisions have their own visible cards, with the earlier full text inside a named disclosure.
    : index === latest || Boolean(part.withdrawn) || Boolean(part.corrected) || Boolean(part.reviewRevision) || substantial(part);
  const replaced = new Set(parts.filter(part => part.content.trim() && !part.withdrawn && part.reviewRevision).map(part => part.reviewRevision!.previousMessageId));
  const visible: PresentedResponse[] = parts.flatMap((part, index) => shows(part, index) || part.handoff
    ? [{ ...part, content: live || index === latest || part.withdrawn || part.corrected || part.reviewRevision || substantial(part) ? part.content : "", thinking: part.reviewCorrection ? part.thinking : "",
      ...(part.reviewCorrection ? { earlierVersion: replaced.has(part.id) ? "superseded" as const : working ? "pending" as const : "unfinished" as const } : {}),
      ...(part.reviewRevision ? { revisionLabel: reviewRevisionLabel(part.reviewRevision) } : {}) }]
    : []);
  const history = parts.flatMap((part, index) => {
    // Nothing is in both places: while live the rounds are on screen, so only the reasoning behind them is left here.
    if (part.withdrawn || part.corrected) return [];
    const content = live || index === latest || part.reviewRevision || substantial(part) ? "" : part.content;
    return content.trim() || part.thinking.trim() ? [{ id: part.id, bot: part.bot, content, thinking: part.thinking }] : [];
  });
  return { visible, history, activeMessageId: parts.at(-1)?.id };
}

/**
 * The turn's answer among the parts on screen: the last one with words that was neither withdrawn nor replaced by a
 * review's revision. The time the run completed stands beside its author, and its Stop covers the folded rounds that
 * may still be being read aloud (app/TurnResponses.tsx).
 */
export function answerPart(visible: readonly PresentedResponse[]): PresentedResponse | undefined {
  return [...visible].reverse().find(part => part.content.trim() && !part.withdrawn && part.earlierVersion !== "superseded");
}

/**
 * The part whose row of actions also carries the turn's own (Regenerate): the answer, when it is shown as an ordinary
 * reply. Undefined when no part can carry them: the turn has no answer - its run failed or was stopped before the
 * first words, wrote only reasoning, or took back everything it said - or the answer stands as the earlier version a
 * review did not get to replace. The turn then shows them in a row of its own, so that its exchange can still be sent
 * again in one step.
 */
export function turnActionsPartId(visible: readonly PresentedResponse[]): string | undefined {
  const answer = answerPart(visible);
  return answer && !answer.earlierVersion ? answer.id : undefined;
}

/**
 * What a finished round did, in one line. A run's steps used to disappear the moment it stopped - they were on screen
 * while it worked and then only a count inside a closed "Run details", which is three clicks from the answer they
 * explain. They stay now, folded into this; the list itself is one click, in place.
 *
 * Distinct labels in the order they happened, because "Read file · Read file · Read file" says less than "Read file"
 * and a number does the counting.
 */
export function stepSummary(steps: readonly ResponseStep[], limit = 3): string {
  if (!steps.length) return "";
  const labels: string[] = [];
  for (const step of steps) if (step.label && !labels.includes(step.label)) labels.push(step.label);
  const failed = steps.filter(step => step.state === "error").length;
  const shown = labels.slice(0, limit).join(" · ") + (labels.length > limit ? " · …" : "");
  return `${steps.length} step${steps.length === 1 ? "" : "s"}${shown ? ` · ${shown}` : ""}${failed ? ` · ${failed} failed` : ""}`;
}
