import { DEFAULT_BOT, type BotIdentity } from "@/lib/botTypes";
export default function BotAvatar({ bot = DEFAULT_BOT }: { bot?: BotIdentity }) {
  return <span className="sp-bot-avatar" style={{ color: bot.color, borderColor: bot.color }} aria-hidden="true">{bot.avatar}</span>;
}
