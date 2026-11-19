import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOT_PRESETS } from "../lib/team/botTypes.ts";
import { FIXER_BOT } from "../lib/team/fixerBot.ts";
import { tempWorkspace } from "./helpers.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("the bot bundler adds Fixer and strips machine grants without widening exported tool lists", () => {
  const temp = tempWorkspace();
  try {
    for (const file of ["scripts/bundle-bots.mjs", "lib/prompt/outputConventions.ts", "lib/tools/toolMetadata.ts", "lib/tools/toolRegistry.ts", "lib/tools/toolExecutionPolicy.ts", "lib/team/fixerBot.ts", "lib/security/computerAccessPolicy.ts", "tests/register.mjs", "tests/resolve.mjs"]) {
      const target = join(temp.path, file); mkdirSync(dirname(target), { recursive: true }); copyFileSync(join(root, file), target);
    }
    const source = join(temp.path, "source.json"), target = join(temp.path, "lib/team/defaultBots.ts");
    const run = bots => {
      writeFileSync(source, JSON.stringify({ format: "spark-bot-config", bots }));
      return spawnSync(process.execPath, [join(temp.path, "scripts/bundle-bots.mjs"), source], { cwd: temp.path, encoding: "utf8", windowsHide: true, timeout: 20000 });
    };
    const output = () => JSON.parse(readFileSync(target, "utf8").split("const bundled: BotProfile[] = ")[1].split(";\nexport default bundled;")[0]);
    const before = structuredClone(BOT_PRESETS);
    before.find(bot => bot.id === "researcher").tools = ["read_file"];
    let result = run(before);
    assert.equal(result.status, 0, result.stderr);
    let bundled = output(), fixer = bundled.find(bot => bot.id === "fixer");
    assert.deepEqual(fixer, FIXER_BOT);
    assert.deepEqual(bundled.find(bot => bot.id === "researcher").tools, ["read_file"]);
    assert.ok(bundled.find(bot => bot.id === "spark").teammates.includes("fixer"));

    fixer.computerAccess = { commands: "ask", readFolders: ["C:\\ExportingMachine\\Private"] };
    fixer.handoffs = true; fixer.teammates = ["spark"];
    result = run(bundled);
    assert.equal(result.status, 0, result.stderr);
    bundled = output(); fixer = bundled.find(bot => bot.id === "fixer");
    assert.deepEqual(fixer.computerAccess, { commands: "disabled", readFolders: [] });
    assert.equal(fixer.handoffs, false); assert.deepEqual(fixer.teammates, []);
    assert.equal(bundled.filter(bot => bot.id === "fixer").length, 1);
    assert.doesNotMatch(readFileSync(target, "utf8"), /ExportingMachine/);
    assert.equal(fixer.instructions, FIXER_BOT.instructions, "Protected profiles receive no file-writing instructions");

    bundled.find(bot => bot.id === "reviewer").name = "Review+Bot";
    const researcher = bundled.find(bot => bot.id === "researcher");
    researcher.teammates = []; researcher.instructions = "Ask Review+Bot for a second opinion.";
    result = run(bundled);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /names Review\+Bot in its instructions but does not list it as a teammate/);
  } finally { temp.cleanup(); }
});
