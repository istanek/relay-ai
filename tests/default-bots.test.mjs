import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { bots, bundledBots, getBot, saveBot } from "../lib/team/bots.ts";
import { BOT_PRESETS } from "../lib/team/botTypes.ts";
import { validBotImage } from "../lib/team/botImage.ts";
import { closeDb } from "../lib/storage/db.ts";

const original = { ...process.env };
afterEach(() => { closeDb(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
import file from "../lib/team/defaultBots.ts";
import { FIXER_BOT } from "../lib/team/fixerBot.ts";
import { computerToolAllowed } from "../lib/security/computerAccessPolicy.ts";

test("the bundled team is a valid, credential-free default: unique ids, the coordinator, resolvable teammates, empty connections and valid avatars", () => {
  assert.ok(Array.isArray(file) && file.length >= 1 && file.length <= 20);
  assert.ok(file.some(bot => bot.avatarImage), "The shipped team carries generated avatars, not the placeholder presets");
  const ids = new Set(file.map(bot => bot.id));
  assert.equal(ids.size, file.length, "unique ids"); assert.ok(ids.has("spark"), "the coordinator keeps id 'spark'");
  for (const bot of file) {
    for (const key of ["id", "name", "avatar", "color", "description", "instructions"]) assert.ok(typeof bot[key] === "string" && bot[key].trim(), `${bot.id}: ${key}`);
    assert.match(bot.color, /^#[0-9a-f]{6}$/i, `${bot.id}: color`); assert.equal(typeof bot.handoffs, "boolean");
    assert.equal(bot.endpoint, "", `${bot.id}: bundled bots inherit the default connection`); assert.equal(bot.model, "", `${bot.id}: no model pin`);
    assert.ok(bot.teammates.every(id => ids.has(id) && id !== bot.id), `${bot.id}: teammates resolve`);
    if (bot.avatarImage) assert.ok(validBotImage(bot.avatarImage), `${bot.id}: avatar image is a 96 × 96 PNG up to 64 KiB`);
    assert.doesNotMatch(`${bot.name} ${bot.description} ${bot.instructions}`, /(?:api[_-]?key|token|secret|password)\s*[:=]|\bsk-[A-Za-z0-9]{12,}|\[redacted\]/i, `${bot.id}: no credential-like text`);
    // A personality that names a teammate must be able to reach it: every gate reads teammates.includes.
    for (const other of file) if (other.id !== bot.id && new RegExp(`\\b${other.name}\\b`).test(bot.instructions)) assert.ok(bot.teammates.includes(other.id), `${bot.name} names ${other.name} but cannot reach it`);
  }
  const coordinator = file.find(bot => bot.id === "spark");
  assert.deepEqual([...coordinator.teammates].sort(), file.filter(bot => bot.id !== "spark").map(bot => bot.id).sort(), "The coordinator lists the whole team");
  const fixer = file.find(bot => bot.id === "fixer");
  assert.ok(fixer, "Fixer ships in the default team, not only in the legacy-profile migration");
  assert.deepEqual(fixer.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(fixer.handoffs, false); assert.deepEqual(fixer.teammates, []);
  assert.equal(fixer.instructions, FIXER_BOT.instructions, "The fresh-profile and upgrade specialist have the same protected behavior");
  for (const tool of ["run_command", "ensure_runtime", "write_file", "edit_file", "handoff_to_bot", "delegate_tasks", "mcp_call"]) assert.equal(computerToolAllowed(tool, fixer.computerAccess), false, tool);
});

test("a fresh profile starts with the bundled team, saving a bot keeps it, and the presets remain the fallback for a broken bundle", () => {
  process.env.SPARK_CHAT_DB = ":memory:"; process.env.SPARK_DEFAULT_TEAM = "bundled";
  const fresh = bots();
  assert.deepEqual(fresh.map(bot => bot.id), file.map(bot => bot.id));
  assert.equal(getBot().id, "spark");
  assert.deepEqual(bundledBots().map(bot => bot.id), file.map(bot => bot.id), "the generated source includes Fixer without a duplicate migration entry");
  assert.deepEqual(getBot("fixer").computerAccess, { commands: "disabled", readFolders: [] });
  const first = fresh[0];
  const saved = saveBot({ ...first, description: "Edited description" });
  assert.equal(saved.description, "Edited description");
  assert.deepEqual(bots().map(bot => bot.id), fresh.map(bot => bot.id), "Saving retains the whole team including the protected computer specialist");
  assert.deepEqual(bundledBots([{ id: "broken" }]), BOT_PRESETS, "An invalid bundle falls back to the built-in presets");
  assert.deepEqual(bundledBots([]), BOT_PRESETS);
  process.env.SPARK_DEFAULT_TEAM = "presets";
  assert.deepEqual(bundledBots(), BOT_PRESETS, "The test runner's setting keeps the neutral presets");
});

test("a bundled protected profile never grants another computer's folders or command access", () => {
  const source = structuredClone(file), fixer = source.find(bot => bot.id === "fixer");
  fixer.computerAccess = { commands: "ask", readFolders: ["C:\\Author\\Private"] };
  fixer.handoffs = true; fixer.teammates = ["spark"];
  const fresh = bundledBots(source).find(bot => bot.id === "fixer");
  assert.deepEqual(fresh.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(fresh.handoffs, false); assert.deepEqual(fresh.teammates, []);
});
