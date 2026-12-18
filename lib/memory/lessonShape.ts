/**
 * The shape of a lesson the app keeps after a run (lib/memory/learning.ts), beyond the quote it must rest on. Pure
 * text rules with no imports, so that every reader of a note can use them.
 *
 * Three rules, taken from how Harness² writes its experience library (github.com/google-research/harness2), in the
 * first tier of what the app may change by itself: memory and procedures, at once, with a way back.
 *
 * - **A cue.** A lesson about how to work names the shape of situation it applies to: a pattern that can occur in
 *   another task, not this task's facts. Requests describe situations, so recall finds such a note by its cue. A
 *   method lesson without a cue is not kept: nobody could tell when it applies.
 * - **A confidence.** The model says how sure a lesson is. The app only lowers it: "high" stands for a run whose
 *   acceptance checks passed, and is "medium" for any other.
 * - **A procedure before a note.** A way of working of several steps is kept as the run's one procedure, which a later
 *   run reads only when its situation arises, while a note is carried in later prompts. A method lesson that says
 *   what a recallable procedure of the same answer already says is not kept beside it.
 *
 * What the app does not check: whether a cue is a good one, and whether the model's confidence is earned. Neither is
 * tried by running a task again. A note stays a hypothesis to recheck, as its first words say.
 */
export type LessonConfidence = "high" | "medium" | "low";
/** A cue's length: long enough to name a situation, short enough to stay one line of a note. */
export const CUE_MIN = 12, CUE_MAX = 160;
/** What a note and its cue may take together, so that the note fits memory (800 characters) with its two other lines. */
export const LESSON_CHARS = 600;
/** The line of a note that holds its cue. */
export const CUE_LINE = "Applies when: ";
/** The share of a lesson's words that a procedure must hold to stand for it. A choice, not a finding. */
export const PROCEDURE_COVERS = 0.6;

export const SHAPE_PROMPT = 'Give every method lesson a "cue": the shape of situation in which it applies, as a pattern that can occur again '
  + 'in another task and not this task\'s own facts ("after a build script was changed", not "when fixing build.mjs today"). '
  + 'A method lesson without a cue is not saved. A note and its cue together take at most 600 characters. '
  + 'Write a workspace lesson as the fact itself, anchored to this workspace ("In this workspace the tests run through ..."), '
  + 'not as a way to find the fact out. Write a method lesson as an operation that can be applied and checked in any task of '
  + 'that kind here, without this task\'s one-off facts. Too general changes nothing ("be thorough"); too specific never '
  + 'applies again: leave both out. Give each lesson a "confidence": high only when the evidence shows the same thing more '
  + 'than once or a check of the result passed, low when a single observation is all that stands behind it. ';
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

/** The model's word for how sure a lesson is, lowered by the app: undefined when it gave none of the three. */
export function lessonConfidence(stated: unknown, verified: boolean): LessonConfidence | undefined {
  const word = typeof stated === "string" ? stated.trim().toLowerCase() : "";
  if (word !== "high" && word !== "medium" && word !== "low") return undefined;
  return word === "high" && !verified ? "medium" : word;
}

/** The note as memory keeps it: what it is, the lesson, its cue when it has one, and the message it rests on. */
export function lessonValue(lesson: { kind: string; content: string; sourceId: string; cue?: string | null; confidence?: LessonConfidence }): string {
  const sure = lesson.confidence ? `; confidence ${lesson.confidence}` : "";
  return `Agent-derived ${lesson.kind} lesson (recheck before reuse${sure}): ${lesson.content}`
    + (lesson.cue ? `\n${CUE_LINE}${lesson.cue}` : "") + `\nEvidence message: ${lesson.sourceId}`;
}

/** A note's text for recall, its cue first: a reader that is given only the start of a note sees what it is for. */
export function recallText(key: string, value: string): string {
  const lines = value.split("\n"), cue = lines.find(line => line.startsWith(CUE_LINE));
  return cue ? `${cue.slice(CUE_LINE.length)}\n${key}\n${lines.filter(line => line !== cue).join("\n")}` : `${key}\n${value}`;
}

const wordsOf = (text: string): Set<string> => new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
/** Whether a procedure already says what a lesson says: PROCEDURE_COVERS of the lesson's words are in the procedure. */
export function coveredByProcedure(note: string, procedure: { title: string; when: string; steps: readonly string[]; checks: readonly string[] }): boolean {
  const own = wordsOf(note), said = wordsOf([procedure.title, procedure.when, ...procedure.steps, ...procedure.checks].join("\n"));
  if (own.size < 4) return false;
  let both = 0;
  for (const word of own) if (said.has(word)) both++;
  return both / own.size >= PROCEDURE_COVERS;
}
