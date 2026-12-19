import { DEFAULT_BOT, type BotIdentity } from "@/lib/team/botTypes";
import { validBotImage } from "@/lib/team/botImage";

// Identify only the shipped PNGs by their final pixel data and checksum. Importing the
// whole default team here would also send all its instructions to every chat client.
const portraits: Record<string, string> = {
  spark: "u99l1uP/AN2bg8QYWFMdAAAAAElFTkSuQmCC",
  researcher: "zfO0LcT/A2Qq+jb44PiZAAAAAElFTkSuQmCC",
  coder: "l36fW/8PbkEochsp52gAAAAASUVORK5CYII=",
  reviewer: "XtvPnv//A4hZEtRqTmPlAAAAAElFTkSuQmCC",
  mucrkrotswy69u: "PvL5vwF//TrXA0jpZQAAAABJRU5ErkJggg==",
};

const roles: Record<string, [string, string]> = {
  spark: ["✦", "M4 5h8l6 7-6 7H4l6-7zM16 5l6 7-6 7"],
  researcher: ["🔎", "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6"],
  coder: ["🛠️", "m7 6-5 6 5 6m10-12 5 6-5 6m-3-15-4 18"],
  reviewer: ["🦉", "M20 11v9H4V4h10M8 11l4 4 9-10"],
  fixer: ["🔧", "M12 3 4 6v5c0 5 5 9 8 10 3-1 8-5 8-10V6zM8 12l3 3 5-6"],
};

export default function BotAvatar({ bot = DEFAULT_BOT }: { bot?: BotIdentity }) {
  const image = validBotImage(bot.avatarImage) ? bot.avatarImage : null;
  const stock = Boolean(image && Object.hasOwn(portraits, bot.id) && image.endsWith(portraits[bot.id]));
  const role = Object.hasOwn(roles, bot.id) ? roles[bot.id] : undefined;
  const glyph = !image && role?.[0] === bot.avatar ? role[1] : null;
  const style = stock || glyph ? { borderColor: "var(--sp-line)", color: "var(--sp-ink)" }
    : { color: bot.color, borderColor: image ? "transparent" : bot.color };
  return <span className="sp-bot-avatar" style={style} aria-hidden="true">
    {image ? <img src={image} width={96} height={96} alt="" draggable={false}
      style={stock ? { filter: "grayscale(1) sepia(.2) contrast(.94)" } : undefined} />
      : glyph ? <svg viewBox="0 0 24 24" width="68%" height="68%" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={glyph} /></svg>
        : bot.avatar}
  </span>;
}
