export const BOT_ICON_SIZE = 96;
export const BOT_ICON_MAX_CHARS = 65536;
/** Keep UI avatar data out of textual evidence and recalled history. */
export function botToolText(name: string, content: string): string {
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
