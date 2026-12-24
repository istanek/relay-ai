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

/** One round's reasoning and tool calls, as an opened line of work lists them. */
export type WorkRound = { id: string; bot: BotIdentity; thinking: string; steps: ResponseStep[] };
/** The work between two things the transcript says. It stands at the round `at`, above that round's words or below them. */
export type WorkStretch = { at: string; place: "before" | "after"; bot: BotIdentity; rounds: WorkRound[]; steps: ResponseStep[] };

/**
 * What the agent does while it works, as one line per stretch of work instead of a list that grows with every command:
 * a long task filled the screen with them (owner, 2026-12-24). A stretch ends where the transcript says something - an
 * answer, a handoff, another bot, a worker's panel (`panelAfter`) - so every line stands where its work happened.
 * Nothing is left out: the rounds of a stretch are its content, in order, for whoever opens it (WorkLine in
 * app/TurnResponses.tsx). `tail` is the stretch the run is in now, null while it writes its words.
 */
export function presentWork(parts: readonly ResponsePart[], panelAfter: (id: string) => boolean = () => false):
  { stretches: WorkStretch[]; tail: WorkStretch | null } {
  const stretches: WorkStretch[] = [];
  let open: WorkStretch | null = null;
  const add = (part: ResponsePart, place: WorkStretch["place"], work: Partial<WorkRound>) => {
    if (open?.bot.id !== part.bot.id) stretches.push(open = { at: part.id, place, bot: part.bot, rounds: [], steps: [] });
    const last = open.rounds.at(-1), thinking = work.thinking ?? "", steps = work.steps ?? [];
    if (last?.id === part.id) last.steps = steps;
    else if (thinking || steps.length) open.rounds.push({ id: part.id, bot: part.bot, thinking, steps });
    open.steps.push(...steps);
  };
  parts.forEach((part, index) => {
    const speaks = Boolean(part.content.trim() || part.withdrawn || part.reviewCorrection);
    // The reasoning of an answer that was taken back or corrected stays with that answer's own disclosure.
    const own = !part.withdrawn && !part.corrected && !part.reviewCorrection;
    if (own && part.thinking.trim()) add(part, "before", { thinking: part.thinking });
    if (speaks) open = null;
    if (part.steps?.length) add(part, "after", { steps: part.steps });
    // A round that has only begun belongs to the work before it, or begins a line of its own.
    else if (!speaks && !part.handoff && !part.thinking.trim() && index === parts.length - 1) add(part, "after", {});
    if (part.handoff || panelAfter(part.id)) open = null;
  });
  return { stretches, tail: open };
}

/** How a call at work says that it stands still until something else is done (waitForWorkspaceWriter, lib/tools/toolOperations.ts). */
const WAITS = /^Waiting for /;

/**
 * What a line of work says it is doing now: the calls at work, else the model's own state. Null when nothing is. Where
 * all of those calls wait, it says for what: "Writing a file" for a minute, with another chat holding the folder, looked
 * like a run that hangs, and only the opened line had the reason (ui-tool-robustness on the first 3.5.0 build).
 */
export function workStatus(stretch: WorkStretch, current: ResponsePart | null, idle: string): string | null {
  const active = stretch.steps.filter(step => step.state === "active");
  if (active.length && active.every(step => WAITS.test(step.detail ?? ""))) return active.at(-1)!.detail!;
  if (active.length) return `${active.at(-1)!.label}${active.length > 1 ? ` and ${active.length - 1} more` : ""}`;
  if (!current) return null;
  return current.thinking.trim() && !current.steps?.length ? "Thinking" : idle;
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
