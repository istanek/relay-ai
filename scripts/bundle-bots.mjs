#!/usr/bin/env node
/**
 * Turn a "spark-bot-config" export (Settings > Bots & tasks transfer > Export)
 * into lib/defaultBots.ts, the team a fresh profile starts with.
 *
 *   node scripts/bundle-bots.mjs <export.json>
 *
 * Keeps personalities, avatars (PNG data URLs up to 64 KiB), handoff flags and
 * teammate links. Drops tasks, connections, model choices and the endpoint and
 * model of every bot, so bundled bots inherit the app's default connection on
 * any computer. Refuses text that still looks like a credential.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = process.argv[2];
if (!source) { console.error("Usage: node scripts/bundle-bots.mjs <export.json>"); process.exit(2); }
const bundle = JSON.parse(readFileSync(source, "utf8"));
if (bundle.format !== "spark-bot-config" || !Array.isArray(bundle.bots)) { console.error("Not a spark-bot-config export."); process.exit(2); }

const text = (value, max) => typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
const bots = bundle.bots.map(bot => {
  const profile = { id: text(bot.id, 100), name: text(bot.name, 40), avatar: text(bot.avatar, 16), color: text(bot.color, 7), description: text(bot.description, 240), instructions: text(bot.instructions, 4000),
    handoffs: bot.handoffs === true, endpoint: "", model: "", teammates: Array.isArray(bot.teammates) ? bot.teammates.filter(id => typeof id === "string") : [] };
  if (typeof bot.avatarImage === "string" && bot.avatarImage.startsWith("data:image/png;base64,") && bot.avatarImage.length <= 90_000) profile.avatarImage = bot.avatarImage;
  for (const [key, value] of Object.entries(profile)) if (value === null) throw new Error(`Bot ${bot.id ?? "?"}: invalid ${key}`);
  return profile;
});
const ids = new Set(bots.map(bot => bot.id));
if (!ids.has("spark")) throw new Error("The bundle must contain the coordinator bot with id 'spark'.");
if (ids.size !== bots.length) throw new Error("Duplicate bot ids.");
for (const bot of bots) bot.teammates = bot.teammates.filter(id => ids.has(id) && id !== bot.id);
// Anything that looks like a key or a token in a personality is a reason to stop, not to ship.
const suspicious = /(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S{8,}|\b(?:sk|xai|nvapi|ghp|glpat)-[A-Za-z0-9_-]{12,}|\[redacted\]/i;
for (const bot of bots) for (const field of ["name", "description", "instructions"]) if (suspicious.test(bot[field])) throw new Error(`Bot ${bot.name}: ${field} contains credential-like text; edit the bot before bundling.`);

writeFileSync(join(root, "lib/defaultBots.json"), JSON.stringify(bots, null, 2) + "\n");
console.log(`Bundled ${bots.length} bots into lib/defaultBots.json:`);
for (const bot of bots) console.log(`  ${bot.id.padEnd(16)} ${bot.name.padEnd(12)} ${bot.avatarImage ? `${Math.round(bot.avatarImage.length * 3 / 4 / 1024)} KiB image` : `avatar ${bot.avatar}`}  handoffs=${bot.handoffs}  teammates=${bot.teammates.join(",")}`);
console.log(`Dropped: ${bundle.tasks?.length ?? 0} tasks, ${bundle.connections?.length ?? 0} connection references, every endpoint/model choice.`);
