/**
 * The shape of a lesson the app keeps after a run (lib/memory/learning.ts), beyond the quote it must rest on. Pure
 * text rules with no imports, so that every reader of a note can use them.
 *
 * Two rules, taken from how Harness² writes its experience library (github.com/google-research/harness2), in the
 * first tier of what the app may change by itself: memory and procedures, at once, with a way back.
 *
 * - **A cue.** A lesson about how to work names the shape of situation it applies to: a pattern that can occur in
 *   another task, not this task's facts. Requests describe situations, so recall finds such a note by its cue. A
 *   method lesson without a cue is not kept: nobody could tell when it applies.
 * - **A procedure before a note.** A way of working of several steps is kept as the run's one procedure, which a later
 *   run reads only when its situation arises, while a note is carried in later prompts. A method lesson that says
 *   what a recallable procedure of the same answer already says is not kept beside it.
 *
 * What the app does not check: whether a cue is a good one. That is not tried by running a task again. A note stays a
 * hypothesis to recheck, as its first words say.
 *
 * A third rule was tried and taken out on 2026-12-18: the model's word for how sure a lesson is, written into the
 * note. In a trial with a real model it said "high" in 24 of 31 lessons, and nothing in the app read the word.
 */
/** A cue's length: long enough to name a situation, short enough to stay one line of a note. */
export const CUE_MIN = 12, CUE_MAX = 160;
/** What a note and its cue may take together, so that the note fits memory (800 characters) with its two other lines. */
export const LESSON_CHARS = 600;
/** The line of a note that holds its cue. */
export const CUE_LINE = "Applies when: ";
/** The share of a lesson's words that a procedure must hold to stand for it. A choice, not a finding. */
export const PROCEDURE_COVERS = 0.6;
/** The share of a lesson's longer words that an existing note must hold for the lesson to be known already. A choice too. */
export const NOTE_COVERS = 0.8;
/**
 * The same share for a method lesson against a method note the bot has. Lower, because a way of working comes back
 * reworded and not copied: in the trial of 2026-12-18 the one method that was kept twice in one language shared 0.62
 * of its longer words with its first note, and no two different methods of those runs shared 0.45.
 */
export const METHOD_COVERS = 0.6;
/** How every lesson's note begins, and a method lesson's: lessonValue writes it. */
const METHOD_NOTE = "Agent-derived method lesson";

export const SHAPE_PROMPT = 'Give every method lesson a "cue": the shape of situation in which it applies, as a pattern that can occur again '
  + 'in another task and not this task\'s own facts ("after a build script was changed", not "when fixing build.mjs today"). '
  + 'A method lesson without a cue is not saved. A note and its cue together take at most 600 characters. '
  + 'Write a workspace lesson as the fact itself, anchored to this workspace ("In this workspace the tests run through ..."), '
  + 'not as a way to find the fact out. Write a method lesson as an operation that can be applied and checked in any task of '
  + 'that kind here, without this task\'s one-off facts. Too general changes nothing ("be thorough"); too specific never '
  + 'applies again: leave both out. ';
/** After the trial with a real model of 2026-12-18: a failure called a method was lost, and a lesson came back in other words. */
export const EVIDENCE_PROMPT = 'A method lesson quotes evidence of what worked. What a failed call printed supports only a failure lesson: '
  + 'the app keeps that quote and nothing else. Do not repeat what an existing note already says, in any wording or language. ';
export const PROCEDURE_FIRST_PROMPT = 'A way of working that takes several steps belongs in that one procedure and not in a method lesson: '
  + 'a procedure is read only when its situation arises, while every saved lesson is carried in later prompts. '
  + 'Do not repeat the procedure as a lesson. ';
export const NOTHING_PROMPT = ' An empty answer is a valid and expected outcome: most runs teach nothing durable.';

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** The cue the model gave, or null: one line of CUE_MIN to CUE_MAX characters that does not just repeat the topic or the note. */
export function lessonCue(cue: unknown, lesson: { topic: string; note: string }): string | null {
  if (typeof cue !== "string") return null;
  const text = cue.trim();
  if (text.length < CUE_MIN || text.length > CUE_MAX || /[\r\n\0]/.test(text)) return null;
  return [lesson.topic, lesson.note].some(other => plain(other) === plain(text)) ? null : text;
}

/** The note as memory keeps it: what it is, the lesson, its cue when it has one, and the message it rests on. */
export function lessonValue(lesson: { kind: string; content: string; sourceId: string; cue?: string | null }): string {
  return `Agent-derived ${lesson.kind} lesson (recheck before reuse): ${lesson.content}`
    + (lesson.cue ? `\n${CUE_LINE}${lesson.cue}` : "") + `\nEvidence message: ${lesson.sourceId}`;
}

/** A note's text for recall, its cue first: a reader that is given only the start of a note sees what it is for. */
export function recallText(key: string, value: string): string {
  const lines = value.split("\n"), cue = lines.find(line => line.startsWith(CUE_LINE));
  return cue ? `${cue.slice(CUE_LINE.length)}\n${key}\n${lines.filter(line => line !== cue).join("\n")}` : `${key}\n${value}`;
}

const wordsOf = (text: string, letters: number): Set<string> =>
  new Set((text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => word.length >= letters));
/** The share of a lesson's words, of at least `letters` letters, that a text also has; 0 for a lesson of fewer than `few`. */
function shareIn(note: string, text: string, letters: number, few: number): number {
  const own = wordsOf(note, letters), said = wordsOf(text, letters);
  if (own.size < few) return 0;
  let both = 0;
  for (const word of own) if (said.has(word)) both++;
  return both / own.size;
}
/** Whether a procedure already says what a lesson says: PROCEDURE_COVERS of the lesson's words are in the procedure. */
export function coveredByProcedure(note: string, procedure: { title: string; when: string; steps: readonly string[]; checks: readonly string[] }): boolean {
  return shareIn(note, [procedure.title, procedure.when, ...procedure.steps, ...procedure.checks].join("\n"), 3, 4) >= PROCEDURE_COVERS;
}
/**
 * Whether a note the bot already has says what a lesson says: NOTE_COVERS of the lesson's longer words are in that
 * note. Stricter than for a procedure, and by longer words, because short notes of one workspace share their small
 * words ("In this workspace the build runs through ..." and "... the tests run through ..." are two facts). It finds
 * the same lesson written again in the same language; the same lesson in another language it cannot see.
 */
export function coveredByNote(note: string, existing: string): boolean {
  return shareIn(note, existing, 4, 6) >= NOTE_COVERS;
}
/** The same for a method lesson: also a method note of the bot that holds METHOD_COVERS of the lesson's longer words. */
export function coveredByMethodNote(note: string, existing: string): boolean {
  return coveredByNote(note, existing) || (existing.startsWith(METHOD_NOTE) && shareIn(note, existing, 4, 6) >= METHOD_COVERS);
}
