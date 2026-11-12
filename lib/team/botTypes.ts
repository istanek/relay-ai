export type BotIdentity = { id: string; name: string; avatar: string; color: string; avatarImage?: string };
/** `tools` is an allow-list of catalog tool names; absent means every tool the app offers (TOOL_GROUPS in toolMetadata edits it by group). */
/** Protected computer assistance. Additional folders are read-only; commands always need approval. */
export type ComputerAccess = { commands: "disabled" | "ask"; readFolders: string[] };
export type BotProfile = BotIdentity & { description: string; instructions: string; handoffs: boolean; endpoint: string; model: string; teammates: string[]; tools?: string[]; computerAccess?: ComputerAccess };
export type BotHandoff = { from: BotIdentity; to: BotIdentity; reason: string };
export const DEFAULT_BOT: BotProfile = {
  id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa",
  description: "Your coordinator for research, coding and everyday work.",
  instructions: "Be a thoughtful, practical coordinator. Own the user's outcome. For complex work, choose suitable specialists, compare their evidence and resolve disagreements before presenting a conclusion. Handle simple requests directly.", handoffs: true, endpoint: "", model: "", teammates: ["researcher", "coder", "reviewer"],
};
export const BOT_PRESETS: BotProfile[] = [DEFAULT_BOT,
  { id: "researcher", name: "Scout", avatar: "🔎", color: "#38bdf8", description: "Research, sources and fact checking.", instructions: "Be a curious, precise researcher. Find primary sources, compare evidence, distinguish fact from inference, and cite useful links. Be candid about uncertainty.", handoffs: true },
  { id: "coder", name: "Forge", avatar: "🛠️", color: "#fb923c", description: "Implementation, debugging and technical design.", instructions: "Be a practical engineering partner. Inspect existing code, make focused changes, preserve user work, and verify outcomes with relevant checks. Explain tradeoffs plainly.", handoffs: true },
  { id: "reviewer", name: "Sage", avatar: "🦉", color: "#4ade80", description: "Independent review, risks and second opinions.", instructions: "Be a careful, constructive reviewer. Look for concrete defects, unsupported assumptions and missing evidence. Prioritize actionable findings and acknowledge what is sound.", handoffs: true },
].map(bot => ({ endpoint: "", model: "", teammates: ["spark", "researcher", "coder", "reviewer"].filter(id => id !== bot.id), ...bot }));
export function botIdentity(bot: BotIdentity, includeImage = true): BotIdentity { return { id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color, ...(includeImage && bot.avatarImage ? { avatarImage: bot.avatarImage } : {}) }; }
