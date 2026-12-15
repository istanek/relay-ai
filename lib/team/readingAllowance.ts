/**
 * How many pages a teammate's own teammate may open (the owner's word of 2026-12-15: "zaved strop pro ctenare").
 *
 * A teammate that delegates gives reading tasks to teammates of its own and waits for all of them. In the owner's
 * trial of that day each such reader opened 25 to 38 pages; every later request of a run carries what it read, so the
 * slowest took 15 rounds and 22 minutes while the teammate above it and the owner waited. A reader is told the
 * allowance in its assignment (READING_NOTE), and fetch_page refuses the read after it (takePageRead).
 *
 * Only fetch_page counts: a web search returns short snippets, and the built-in browser is for trying a page. The
 * owner's own teammates, and a teammate that delegates, read without an allowance.
 *
 * Kept in memory for the run's life, as the batch it belongs to is: an app that restarts ends the run with it.
 */
export const READER_PAGES = 10;

type Allowance = { limit: number; read: number };
const shared = globalThis as typeof globalThis & { sparkReadingAllowances?: Map<string, Allowance> };
const allowances = () => shared.sparkReadingAllowances ??= new Map<string, Allowance>();

/** Gives a run its page allowance; called when a teammate's own teammate starts (lib/team/delegation.ts). */
export function grantReadingAllowance(runId: string, limit = READER_PAGES): void { allowances().set(runId, { limit, read: 0 }); }
export function endReadingAllowance(runId: string): void { allowances().delete(runId); }
/** Pages the run has opened and may open; undefined for a run that reads without an allowance. */
export const readingAllowance = (runId: string | undefined): Readonly<Allowance> | undefined => runId ? allowances().get(runId) : undefined;

/** What a reader is told at the end of its assignment. */
export const readingNote = (limit = READER_PAGES) => `\n\nReading allowance: you may open at most ${limit} pages with fetch_page for this part. `
  + "Choose them, then report what you found and what you could not check.";
/** What fetch_page answers once the allowance is spent. "budget" is how lib/tools/failures.ts classes it. */
export const readingSpent = (limit: number) => `The page budget of this reading task is spent: it may open at most ${limit} pages with fetch_page `
  + `and ${limit} are read. No page was read. Report your findings from what you have read and name what you could not check.`;

/**
 * Takes one page of the run's allowance before the page is read, so reads asked for side by side cannot pass the
 * limit together. Throws when it is spent. Returns how to give the page back: a read that failed opened nothing.
 */
export function takePageRead(runId: string | undefined): () => void {
  const allowance = runId ? allowances().get(runId) : undefined;
  if (!allowance) return () => {};
  if (allowance.read >= allowance.limit) throw new Error(readingSpent(allowance.limit));
  allowance.read++;
  let returned = false;
  return () => { if (!returned) { returned = true; allowance.read--; } };
}
