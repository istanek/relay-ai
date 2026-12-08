export const BOT_ICON_SIZE = 96;
export const BOT_ICON_MAX_CHARS = 65536;
/** The field in which builds of 2026-12-06 recorded a thought cut at the thinking limit in a recover_output result. */
const CUT_THOUGHT = "thinkingSoFar";
/** Keep UI avatar data out of textual evidence and recalled history, and a cut thought out of what a model reads back:
 * a recover_output result recorded with one is sent without it, so a chat from those builds does not make the model
 * call recover_output for the rest (THINKING_LIMIT_HINT in lib/agent/outputBudget.ts). Any other result keeps its bytes. */
export function botToolText(name: string, content: string): string {
  if (name === "recover_output") {
    if (!content.includes(`"${CUT_THOUGHT}"`)) return content;
    try {
      const { [CUT_THOUGHT]: thought, ...rest } = JSON.parse(content);
      if (thought === undefined) return content;
      // The instruction of those builds pointed at the field; without it, it reads as the one a run records now.
      const pointed = `What you had thought is in ${CUT_THOUGHT}. Take the next step from it now`;
      if (typeof rest.instruction === "string") rest.instruction = rest.instruction.replace(pointed, "Take the next step now");
      return JSON.stringify(rest);
    } catch { return content; }
  }
  if (name !== "handoff_to_bot") return content;
  try { return JSON.stringify(JSON.parse(content), (key, value) => key === "avatarImage" ? undefined : value); }
  catch { return content; }
}
/** Only bounded, fixed-size PNG data is portable. Never accept remote URLs or SVG. */
export function validBotImage(value: unknown): value is string {
  if (typeof value !== "string" || value.length > BOT_ICON_MAX_CHARS || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    const bytes = atob(value.slice(22));
    if (bytes.length < 57 || bytes.slice(0, 8) !== "\x89PNG\r\n\x1a\n" || bytes.slice(12, 16) !== "IHDR" || bytes.slice(-8, -4) !== "IEND") return false;
    const number = (offset: number) => Array.from(bytes.slice(offset, offset + 4)).reduce((n, c) => n * 256 + c.charCodeAt(0), 0);
    return number(8) === 13 && number(16) === BOT_ICON_SIZE && number(20) === BOT_ICON_SIZE && bytes.charCodeAt(24) === 8 && bytes.charCodeAt(25) === 6;
  } catch { return false; }
}
