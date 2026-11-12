import type { BotHandoff } from "./botTypes";

/** Runtime evidence, supplied only after the approval and model switch succeeded. */
export function approvedHandoffInstruction(handoff: BotHandoff, repair = false): string {
  const from = JSON.stringify({ id: handoff.from.id, name: handoff.from.name });
  const to = JSON.stringify({ id: handoff.to.id, name: handoff.to.name });
  return `\n\nConfirmed handoff state (authoritative runtime state): approved and completed. The user approved the transfer from ${from} to ${to}. You are now the recipient, ${to}, and are responsible for continuing the outstanding user task. Earlier assistant messages from the sending bot are historical context, not your identity or an outstanding approval request. Do the next useful work now, using the shared conversation and existing permissions. Do not request, announce as pending, or wait for another approval of this same transfer. This approval does not authorize unrelated actions; their existing permission checks still apply.${repair ? " Your previous reply only repeated a transfer request or waited for approval that already happened. Correct that misunderstanding and continue the task with useful work or a substantive answer. If a real blocker prevents progress, explain it accurately; do not claim the task is complete." : ""}`;
}

function normalized(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Recognize only short, entire replies that re-request the completed transfer.
 * This is not a general task-completion detector. Quotes, additional substantive
 * sentences, other recipients and unrelated action approvals must pass through.
 */
export function isPendingHandoffReply(content: string, handoff: BotHandoff): boolean {
  if (!content.trim() || content.length > 650 || /["“”„«»`]|(?:^|\n)\s*>/.test(content) || /^\s*'|('\s*$)/.test(content)) return false;
  const text = normalized(content);
  const target = normalized(handoff.to.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!target) return false;
  const subject = `(?:she|he|they|${target})`;
  // A sentence may contain a filename or decimal, but cannot consume another
  // sentence of actual work after the short transfer acknowledgement.
  const sentence = "(?:[^.!?]|\\.(?=\\w))";
  const rationale = `(?:\\s*[-–—]\\s*${subject}(?:'s| is| are) (?:the|a|an|your) ${sentence}{1,200})?`;
  const requested = `i(?:'ve| have)? (?:just )?requested (?:the |a )?(?:transfer|handoff) to ${target}${rationale}`;
  const continuation = `(?:once|after|when) you (?:approve|confirm)(?: (?:it|the (?:transfer|handoff)))?,? ${subject}(?:'ll| will| can) (?:take over|pick up|continue|start|begin|handle)(?: ${sentence}{1,350})?`;
  const english = [
    `${requested}[.!]?(?: ${continuation}[.!]?)?`,
    `(?:please )?(?:approve|confirm) (?:the |this )?(?:transfer|handoff) to ${target}[.!?]?`,
    `(?:the |this )?(?:transfer|handoff) to ${target} (?:is (?:pending|awaiting)|still needs) your (?:approval|confirmation)[.!]?`,
    `i(?:'m| am) (?:still )?waiting for your (?:approval|confirmation) (?:to transfer|to hand off|for the (?:transfer|handoff)) to ${target}[.!]?`,
  ];
  // Keep Czech forms equally narrow; names are matched verbatim, not guessed
  // declensions, so another teammate cannot accidentally match the recipient.
  const czechTarget = `(?:botovi |asistentovi |asistentce )?${target}`;
  const czech = [
    `(?:pozadal(?:a)? jsem|zazadal(?:a)? jsem) o (?:predani|prevedeni) (?:konverzace |ukolu )?(?:botovi |asistentovi |asistentce |na )?${target}[.!]?(?: (?:jakmile|az) (?:to )?schvalite,? ${target} (?:prevezme|bude pokracovat|zacne)(?: ${sentence}{1,250})?[.!]?)?`,
    `(?:prosim[,]? )?(?:schvalte|potvrdte) (?:predani|prevedeni) (?:konverzace |ukolu )?(?:pro |na )?${czechTarget}[.!?]?`,
    `cekam na vase (?:schvaleni|potvrzeni) (?:predani|prevedeni) (?:konverzace |ukolu )?(?:pro |na )?${czechTarget}[.!]?`,
    `(?:predani|prevedeni) (?:konverzace |ukolu )?(?:pro |na )?${czechTarget} ceka na vase (?:schvaleni|potvrzeni)[.!]?`,
  ];
  return [...english, ...czech].some(pattern => new RegExp(`^(?:${pattern})$`, "u").test(text));
}
