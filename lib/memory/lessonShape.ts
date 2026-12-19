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
 * One more rule is the app's own, of the trial with a real model of 2026-12-18 and of a review of the code after it:
 *
 * - **Once, and a correction is not a repeat.** A lesson that a note of the bot already says is not kept again: the
 *   note holds the lesson's text (holdsLesson), or most of the lesson's longer words are in that note (aboutTheSame).
 *   A lesson about the same thing that says something else is kept: one that names a value the note does not name
 *   at all, or that denies more often or less often than the note (saysOtherwise, which also says what such a rule
 *   of words cannot see). Before the review "the server listens on port 3211" was left out as a repeat of the note
 *   with port 3210, which that same answer retired, and memory was left with neither. A note is read by what it says,
 *   never by its name.
 *
 * What the app does not check: whether a cue is a good one. That is not tried by running a task again. A note stays a
 * hypothesis to recheck, as its first words say.
 *
 * A third rule of Harness² was tried and taken out on 2026-12-18: the model's word for how sure a lesson is, written
 * into the note. In a trial with a real model it said "high" in 24 of 31 lessons, and nothing in the app read the word.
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
const METHOD_NOTE = "Agent-derived method lesson", LESSON_NOTE = /^Agent-derived [a-z]+ lesson \([^)\n]*\): /;
/** The line of a note that names the message it rests on: lessonValue writes it. */
const EVIDENCE_LINE = "Evidence message: ";
/**
 * Words that deny a sentence, in the two languages the app reads a user's correction in (lib/memory/learning.ts):
 * English and Czech. A choice, not a finding: the common ones, so that "does not need" and "needs" are two lessons.
 */
const DENIALS = new Set(["no", "not", "never", "none", "nothing", "neither", "nor", "cannot", "without", "non",
  "ne", "není", "nejsou", "nemá", "nelze", "nikdy", "nic", "žádný", "žádná", "žádné", "bez", "ani"]);
/**
 * Beginnings that deny the word they stand before: "unavailable", "nonexistent", and the Czech verb ("neběží"). Read
 * only where the rest is a word of the other text, of DENIED_LETTERS letters or more, so that "need" denies nothing
 * and "under" does not deny "der". Left out on purpose: "in", "im" and "dis", whose rest is too often another word
 * ("input", "import", "display").
 */
const DENYING_STARTS = ["un", "non", "ne"], DENIED_LETTERS = 3;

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

/**
 * A text as it is compared: without case and spacing. One reading for whether a note holds a lesson (holdsLesson,
 * isLesson) and for the digest in the name the lesson check gives a lesson's note (lib/memory/learning.ts). The two
 * have to agree: a note the check wrote under a lesson's first name then holds that lesson, and makes it known.
 */
export const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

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
    + (lesson.cue ? `\n${CUE_LINE}${lesson.cue}` : "") + `\n${EVIDENCE_LINE}${lesson.sourceId}`;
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
 * Whether a lesson and a note are about the same thing: NOTE_COVERS of the lesson's longer words are in the note.
 * Stricter than for a procedure, and by longer words, because short notes of one workspace share their small words
 * ("In this workspace the build runs through ..." and "... the tests run through ..." are two facts). It finds the same
 * lesson written again in the same language; the same lesson in another language it cannot see.
 *
 * method: for a method lesson, also a method note of the bot that holds METHOD_COVERS of the lesson's longer words.
 */
function aboutTheSame(note: string, existing: string, method = false): boolean {
  const share = shareIn(note, existing, 4, 6);
  return share >= NOTE_COVERS || (method && existing.startsWith(METHOD_NOTE) && share >= METHOD_COVERS);
}
/**
 * What a note says, without what lessonValue wrote around it: its first words, the line of its cue and the line of its
 * evidence. A note that is not a lesson's is read whole.
 */
function saidBy(value: string): string {
  const begins = value.match(LESSON_NOTE);
  if (!begins) return value;
  return value.slice(begins[0].length).split("\n").filter(line => !line.startsWith(CUE_LINE) && !line.startsWith(EVIDENCE_LINE)).join("\n");
}
/**
 * Whether a note holds a lesson's text: the same words again, without case and spacing, with or without more around
 * them. By what the note says, never by its name. The lesson check names a note after its text
 * (lib/memory/learning.ts), and the name stays when the bot rewrites the note with its memory tool: until 2026-12-19 a
 * lesson was known by a note of its name alone, also when that note had come to say something else.
 */
export function holdsLesson(lesson: string, existing: string): boolean {
  return plain(existing).includes(plain(lesson));
}
/**
 * Whether a note is a lesson's text and no more: what the note says (saidBy) is the lesson, without case and spacing.
 * Such a note is the lesson given again. One that says more is another note, which the lesson may correct.
 */
export function isLesson(lesson: string, existing: string): boolean {
  return plain(saidBy(existing)) === plain(lesson);
}
/** The values a text names: its words that hold a digit. A number with its unit and a version are one word ("41s", "26.12.1"). */
const valuesOf = (text: string): Set<string> =>
  new Set((text.toLocaleLowerCase().match(/[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+)*/gu) ?? []).filter(word => /\p{N}/u.test(word)));
/** How often a text denies: its DENIALS, a verb with "n't", and its words that are a word of the other text behind a denying start. */
function denials(text: string, other: string): number {
  const theirs = wordsOf(other, DENIED_LETTERS);
  return (text.toLocaleLowerCase().match(/[\p{L}\p{N}]+(?:['’]t)?/gu) ?? []).filter(word => DENIALS.has(word) || /n['’]t$/.test(word)
    || DENYING_STARTS.some(start => word.startsWith(start) && theirs.has(word.slice(start.length)))).length;
}
/**
 * Whether a lesson says something else than a note that is about the same thing. The smallest difference that makes
 * a correction, where a share of words sees none:
 *
 * - **A value.** The lesson names a value the note does not name (valuesOf): another port, duration or version. A
 *   lesson that names no value says nothing else by this rule: the note that names one says more.
 * - **A denial.** One of the two denies more often than the other (denials). Counted and not just found, so that a
 *   lesson with one more "not" than its note is told apart, and "is not available" is what "is unavailable" says.
 *
 * What it does not see: an opposite said with another word ("enabled" and "disabled", "passes" and "fails"), a value
 * written in words or as a name ("two", "npm" against "pnpm"), and a denial in another language than the two above.
 *
 * Nor does it see where a value or a denial stands. It compares which values the two texts name and how often each
 * denies, so it sees a value or a denial that one of them does not have at all, and none that only stands elsewhere:
 *
 * - a value the note names for another thing: "the development server listens on port 3211" against a note with
 *   port 3210 for the development server and port 3211 for the API server;
 * - two values that changed places, or the two things they are said of;
 * - a denial at another place of the sentence: "not through npm run check; through npm test" against "through npm
 *   run check, not through npm test".
 *
 * To see those a rule would have to know what a value or a denial is said of, and neighbouring words do not say it:
 * the word before the value is "port" for both servers.
 *
 * Every such correction is still kept when the same answer retires the note it corrects (lib/memory/learning.ts).
 * Without a retirement it is left out as known, and the note stays.
 *
 * It can only make a lesson known less often than the share of words alone does. Where it is wrong, a lesson is kept
 * beside a note that says the same, and no correction is lost. One case of that is known: the sentence the app writes
 * around an observation (a file, a browser action, the checks, a failure) denies once, so a lesson that denies
 * nothing is not known by such a note.
 */
function saysOtherwise(note: string, existing: string): boolean {
  const said = saidBy(existing), theirs = valuesOf(said);
  for (const value of valuesOf(note)) if (!theirs.has(value)) return true;
  return denials(note, said) !== denials(said, note);
}
/** Whether a note the bot already has says what a lesson says: they are about the same thing, and the lesson does not say otherwise. */
export function coveredByNote(note: string, existing: string): boolean {
  return aboutTheSame(note, existing) && !saysOtherwise(note, existing);
}
/** The same for a method lesson, which is about the same thing as a method note at the lower share. */
export function coveredByMethodNote(note: string, existing: string): boolean {
  return aboutTheSame(note, existing, true) && !saysOtherwise(note, existing);
}
