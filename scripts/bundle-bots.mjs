#!/usr/bin/env node
/**
 * Turn a "spark-bot-config" export (Settings > Bots & tasks transfer > Export)
 * into lib/team/defaultBots.ts, the team a fresh profile starts with.
 *
 *   node scripts/bundle-bots.mjs <export.json>
 *
 * Keeps personalities, avatars (PNG data URLs up to 64 KiB), handoff flags and
 * teammate links. Drops tasks, connections, model choices and the endpoint and
 * model of every bot, so bundled bots inherit the app's default connection on
 * any computer. Refuses text that still looks like a credential.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { withOutputFolders } from "../lib/prompt/outputConventions.ts";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// The tool groups live in TypeScript; run under the type-stripping loader like the other scripts.
if (!process.execArgv.some(flag => flag.includes("strip-types"))) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit", cwd: root });
  process.exit(result.status ?? 1);
}
const { toolsInGroups, ALL_TOOL_NAMES } = await import("../lib/tools/toolMetadata.ts");
const { FIXER_BOT } = await import("../lib/team/fixerBot.ts");
const { parseComputerAccess } = await import("../lib/security/computerAccessPolicy.ts");
/**
 * Tool groups per bundled bot. Specialists see a subset: shorter requests, and a
 * research bot that cannot start editing files. The coordinator and the coder
 * keep every tool. Bots not listed here keep every tool as well.
 */
const TOOLSETS = {
  researcher: ["research", "workspace", "team", "memory", "planning"],
  reviewer: ["research", "workspace", "editing", "team", "memory", "planning"],
  coder: ["images", "workspace", "editing", "team", "memory", "planning"],
};
const source = process.argv[2];
if (!source) { console.error("Usage: node scripts/bundle-bots.mjs <export.json>"); process.exit(2); }
const bundle = JSON.parse(readFileSync(source, "utf8"));
if (bundle.format !== "spark-bot-config" || !Array.isArray(bundle.bots)) { console.error("Not a spark-bot-config export."); process.exit(2); }

const text = (value, max) => typeof value === "string" && value.trim() && value.length <= max ? value.trim() : null;
const bots = bundle.bots.map(bot => {
  const profile = { id: text(bot.id, 100), name: text(bot.name, 40), avatar: text(bot.avatar, 16), color: text(bot.color, 7), description: text(bot.description, 240), instructions: text(bot.instructions, 4000),
    handoffs: bot.handoffs === true, endpoint: "", model: "", teammates: Array.isArray(bot.teammates) ? bot.teammates.filter(id => typeof id === "string") : [] };
  if (typeof bot.avatarImage === "string" && bot.avatarImage.startsWith("data:image/png;base64,") && bot.avatarImage.length <= 90_000) profile.avatarImage = bot.avatarImage;
  if (bot.tools !== undefined) {
    if (!Array.isArray(bot.tools) || bot.tools.some(name => typeof name !== "string" || !ALL_TOOL_NAMES.has(name))) throw new Error(`Bot ${bot.id}: invalid tools`);
    profile.tools = [...new Set(bot.tools)];
  } else if (TOOLSETS[bot.id]) profile.tools = toolsInGroups(TOOLSETS[bot.id]);
  if (bot.computerAccess !== undefined || bot.id === FIXER_BOT.id) {
    if (bot.computerAccess !== undefined) parseComputerAccess(bot.computerAccess);
    // Profiles are portable, local folder grants and command approvals are not.
    profile.computerAccess = { commands: "disabled", readFolders: [] };
    profile.handoffs = false;
    profile.teammates = [];
  }
  for (const [key, value] of Object.entries(profile)) if (value === null) throw new Error(`Bot ${bot.id ?? "?"}: invalid ${key}`);
  return profile;
});
if (!bots.some(bot => bot.id === FIXER_BOT.id)) bots.push(structuredClone(FIXER_BOT));
if (bots.length > 20) throw new Error("The default team, including Fixer, must contain at most 20 bots.");
const ids = new Set(bots.map(bot => bot.id));
if (!ids.has("spark")) throw new Error("The bundle must contain the coordinator bot with id 'spark'.");
if (ids.size !== bots.length) throw new Error("Duplicate bot ids.");
for (const bot of bots) bot.teammates = bot.teammates.filter(id => ids.has(id) && id !== bot.id);
// The coordinator reaches the whole team: a bot added later ("+ Bot") is easy to leave off Spark's list, and every gate
// (suggestion, handoff, delegation, scheduling) reads teammates.includes. Other bots keep their own lists, but a personality
// that names a teammate it cannot reach is a defect, not a preference.
const coordinator = bots.find(bot => bot.id === "spark");
coordinator.teammates = bots.filter(bot => bot.id !== "spark").map(bot => bot.id);
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
for (const bot of bots) for (const other of bots) {
  if (other.id === bot.id || bot.teammates.includes(other.id)) continue;
  if (new RegExp(`\\b${escape(other.name)}\\b`).test(bot.instructions)) throw new Error(`Bot ${bot.name} names ${other.name} in its instructions but does not list it as a teammate.`);
}
// Anything that looks like a key or a token in a personality is a reason to stop, not to ship.
const suspicious = /(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S{8,}|\b(?:sk|xai|nvapi|ghp|glpat)-[A-Za-z0-9_-]{12,}|\[redacted\]/i;
for (const bot of bots) for (const field of ["name", "description", "instructions"]) if (suspicious.test(bot[field])) throw new Error(`Bot ${bot.name}: ${field} contains credential-like text; edit the bot before bundling.`);

// A personality that names a fallback language fights the app's own response-language rule and wins where the rule is
// hardest to apply: a short progress line, before the text being written reveals which language the request was in.
// "default Czech" in three bots was why an English request was answered in Czech until the final answer.
const PINNED_LANGUAGE = /\bdefault(?:s? to)?\s+(czech|english|slovak|german|french|spanish|polish)\b/i;
for (const bot of bots) {
  const pinned = bot.instructions.match(PINNED_LANGUAGE);
  if (pinned) throw new Error(`Bot ${bot.name}: instructions pin a fallback language ("${pinned[0]}"). The app already answers in the language of the request; remove it from the bot before bundling.`);
}

// Where output belongs is the app's business, not the author's personality, so it is added here rather than being
// written into every bot by hand and lost at the next export. Only bots that can write files; see lib/prompt/outputConventions.ts.
for (const bot of bots) bot.instructions = withOutputFolders(bot.instructions, !bot.computerAccess && (!bot.tools || bot.tools.includes("write_file")));

writeFileSync(join(root, "lib/team/defaultBots.ts"), `// Generated by scripts/bundle-bots.mjs on ${new Date().toISOString().slice(0, 10)} from an export of the author's bots. Do not edit by hand.
import type { BotProfile } from "./botTypes";
const bundled: BotProfile[] = ${JSON.stringify(bots, null, 2)};
export default bundled;
`);
console.log(`Bundled ${bots.length} bots into lib/team/defaultBots.ts:`);
for (const bot of bots) console.log(`  ${bot.id.padEnd(16)} ${bot.name.padEnd(12)} ${bot.avatarImage ? `${Math.round(bot.avatarImage.length * 3 / 4 / 1024)} KiB image` : `avatar ${bot.avatar}`}  handoffs=${bot.handoffs}  tools=${bot.tools ? bot.tools.length : "all"}  teammates=${bot.teammates.join(",")}`);
console.log(`Dropped: ${bundle.tasks?.length ?? 0} tasks, ${bundle.connections?.length ?? 0} connection references, every endpoint/model choice.`);
