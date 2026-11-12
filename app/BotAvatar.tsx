import { DEFAULT_BOT, type BotIdentity } from "@/lib/team/botTypes";
import { validBotImage } from "@/lib/team/botImage";
export default function BotAvatar({ bot = DEFAULT_BOT }: { bot?: BotIdentity }) {
  return <span className="sp-bot-avatar" style={{ color: bot.color, borderColor: bot.color }} aria-hidden="true">{validBotImage(bot.avatarImage) ? <img src={bot.avatarImage} width={96} height={96} alt="" draggable={false} /> : bot.avatar}</span>;
}
