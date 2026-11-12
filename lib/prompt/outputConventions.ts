/**
 * Where a bot's own output belongs inside the one shared workspace.
 *
 * The workspace stays shared on purpose: a handoff inside a conversation and every review depend on one bot reading
 * what another just wrote. What was missing was tidiness, not separation - a research write-up landing beside the
 * application someone else is building.
 *
 * This lives in each bot's own instructions rather than in the prompt every bot shares, because that prompt has no
 * room left: at a 16k window with a long workspace path, a single extra line there fails the run. In a bot's own
 * instructions it travels only with that bot.
 *
 * It cannot cover everything. Generated pictures and attachments are filed by the app (images/, attachments/) and
 * need no rule. A file written by a script the bot ran is beyond any rule: that is an ordinary command writing an
 * ordinary file, and nothing in the app sees it coming.
 */
export const OUTPUT_FOLDERS =
  "Where your output goes: reports and write-ups in reports/. Work in the folder the user names; when they name none, make one for the task rather than leaving files at the top of the workspace.";

/** Enough of it to recognise, so applying this twice does not say it twice. */
const MARK = "Where your output goes";

/** The 4000-character limit saveBot enforces; instructions that would cross it are left alone. */
const MAX_INSTRUCTIONS = 4000;

export function withOutputFolders(instructions: string, canWriteFiles: boolean): string {
  if (!canWriteFiles || instructions.includes(MARK)) return instructions;
  const combined = `${instructions.trimEnd()}\n\n${OUTPUT_FOLDERS}`;
  return combined.length > MAX_INSTRUCTIONS ? instructions : combined;
}
