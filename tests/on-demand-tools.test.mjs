import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, addMessage } from "../lib/storage/db.ts";
import { ON_DEMAND_NAMES, ON_DEMAND_TOOLS, onDemandToolsFor } from "../lib/tools/onDemandTools.ts";
import { availableTools, tools } from "../lib/tools/tools.ts";
import { minimumLocalWindow } from "../lib/models/localWindowMinimum.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function chat(...said) {
  const temp = tempWorkspace();
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "db.sqlite"), SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("On-demand", "spark");
  for (const text of said) addMessage(conversation.id, "user", text);
  return conversation.id;
}

test("every name held back is a tool that exists", () => {
  // A typo here would remove a tool from every catalog for ever, and nothing else would notice: the gate would
  // simply never match a name nothing is called.
  // Reading teammate instructions has its own narrower trigger than creating a bot.
  const request = "Create a bot, rewrite agent Scout's instructions, install an MCP server, add a skill and remind me every morning.";
  const real = new Set(availableTools(undefined, chat(request)).map(tool => tool.function.name));
  for (const name of ON_DEMAND_NAMES) assert.equal(real.has(name), true, `${name} is a real tool`);
  assert.ok(ON_DEMAND_TOOLS.every(entry => entry.names.length && entry.why.length > 10));
});

test("a conversation that asked for none of them carries none of them", () => {
  const id = chat("Summarise this file and tell me what changed.");
  assert.deepEqual([...onDemandToolsFor(id)], []);
  const names = availableTools(undefined, id).map(tool => tool.function.name);
  for (const held of ON_DEMAND_NAMES) assert.equal(names.includes(held), false, held);
  // And a catalog built for no conversation at all is the same one, which is what the window floor is measured on.
  assert.deepEqual([...onDemandToolsFor()], []);
  assert.deepEqual([...onDemandToolsFor("no-such-conversation")], []);
});

test("asking brings the tool, in either language", () => {
  assert.deepEqual([...onDemandToolsFor(chat("Make me a travel bot."))].sort(), ["create_bot", "update_bot"]);
  assert.deepEqual([...onDemandToolsFor(chat("uprav bota Miu ať odpovídá anglicky"))].sort(), ["create_bot", "update_bot"]);
  assert.deepEqual([...onDemandToolsFor(chat("Connect ComfyUI so you can use it."))].sort(), ["install_mcp_server", "install_skill", "mcp_list_servers"]);
  assert.deepEqual([...onDemandToolsFor(chat("připoj mi Obsidian"))].sort(), ["install_mcp_server", "install_skill", "mcp_list_servers"]);
  assert.deepEqual([...onDemandToolsFor(chat("Add the pdf skill."))], ["install_skill"]);
  assert.deepEqual([...onDemandToolsFor(chat("Send me a news digest every morning."))], ["schedule_task"]);
  assert.deepEqual([...onDemandToolsFor(chat("každý den v osm mi pošli souhrn zpráv"))], ["schedule_task"]);
  // Czech typed without accents, and a one-off time, count the same.
  assert.deepEqual([...onDemandToolsFor(chat("pripoj mi Obsidian"))].sort(), ["install_mcp_server", "install_skill", "mcp_list_servers"]);
  assert.deepEqual([...onDemandToolsFor(chat("kazdy den mi to pripomen"))], ["schedule_task"]);
  assert.deepEqual([...onDemandToolsFor(chat("Remind me tomorrow at 9am to check the build."))], ["schedule_task"]);
  // A new chat is a task that starts now, so asking for one brings the tool that opens it (2026-12-17: a bot asked to
  // make a new chat had no tool that could, and said so).
  assert.deepEqual([...onDemandToolsFor(chat("Udělej nový chat a shrň v něm dnešní zprávy."))], ["schedule_task"]);
  assert.deepEqual([...onDemandToolsFor(chat("zaloz novou konverzaci na ten plan"))], ["schedule_task"]);
  assert.deepEqual([...onDemandToolsFor(chat("Open a new chat for the release checklist."))], ["schedule_task"]);
  assert.deepEqual([...onDemandToolsFor(chat("Do that in a separate conversation, please."))], ["schedule_task"]);
});

test("a time from now or a named day brings the scheduling tool", () => {
  // The trial of 2026-12-18 with two real models: asked to come back to the chat in two minutes, the bot was not
  // offered schedule_task and slept in a command instead. Only a calendar word or a word for repeating had counted.
  for (const asked of ["Za dvě minuty se vrať do tohoto chatu a napiš mi, kolik je hodin.", "za 10 minut to zkus znovu", "Za hodinu se podívej, jestli už odpověděli.",
    "za pul hodiny mi dej vedet", "Pozítří mi pošli souhrn.", "V pondělí mi připrav přehled.", "Podívej se na to později.", "Příští týden to zkontroluj znovu.",
    "v 15:30 mi napiš stav", "Check again in two hours whether the build passed.", "In 15 minutes, tell me the status.", "Look at it again next week.",
    "Do the rest later today.", "Come back to this on Friday.", "Try again later."])
    assert.deepEqual([...onDemandToolsFor(chat(asked))], ["schedule_task"], asked);
  // A length of time that is not a time from now, and going back to something, bring nothing.
  for (const said of ["The build takes 10 minutes.", "Trvá to dvě minuty.", "Vrať se k původní verzi.", "What changed in later versions?", "Kolik je hodin?",
    "The file has 15 lines and 30 words."])
    assert.deepEqual([...onDemandToolsFor(chat(said))], [], said);
});

test("talking about one without asking for it does not bring it", () => {
  // The cost of missing is that the agent says it cannot, and saying the word again fixes it. The cost of matching
  // too eagerly is the tax this exists to avoid, paid by every chat that mentions the subject in passing.
  assert.deepEqual([...onDemandToolsFor(chat("Which bots are working right now?"))], []);
  assert.deepEqual([...onDemandToolsFor(chat("The server crashed again."))], []);
  assert.deepEqual([...onDemandToolsFor(chat("What is new in chat models this year?"))], []);
  assert.deepEqual([...onDemandToolsFor(chat("Jaké jsou nové funkce chatu?"))], []);
});

test("a tool stays for the rest of the conversation once it has appeared", () => {
  // Otherwise it would vanish the moment the user answered the first question about what they just asked for - and
  // the request prefix, which the model caches, would change every turn.
  const id = chat("Make me a travel bot.", "Yes, that one.", "Thanks.");
  assert.deepEqual([...onDemandToolsFor(id)].sort(), ["create_bot", "update_bot"]);
});

test("what is held back is not counted against the smallest local model", () => {
  const id = chat("Make me a travel bot.");
  const asked = availableTools(undefined, id).map(tool => tool.function.name);
  assert.equal(asked.includes("create_bot"), true, "the conversation that asked carries it");
  const plain = availableTools(undefined, chat("Hello.")).map(tool => tool.function.name);
  assert.equal(plain.includes("create_bot"), false, "the one that did not, does not");
  // The floor is the catalog without them. It is asserted as a range rather than a number: the point is that it
  // tracks what requests actually carry, not that it equals any particular figure on this machine today.
  const floor = minimumLocalWindow();
  assert.ok(floor >= 8_000 && floor <= 13_000, `the floor is ${floor}`);
});

test("x_search ships only where it is configured", () => {
  const id = chat("Hello.");
  delete process.env.X_SEARCH_ENDPOINT;
  assert.equal(availableTools(undefined, id).some(tool => tool.function.name === "x_search"), false);
  process.env.X_SEARCH_ENDPOINT = "xai";
  assert.equal(availableTools(undefined, id).some(tool => tool.function.name === "x_search"), true);
});

test("the floor stays inside a 16k model, with room left for a conversation", async () => {
  const { catalogBreakdown, MODEL_CLASSES } = await import("../lib/models/localWindowMinimum.ts");
  chat("Hello.");
  const floor = catalogBreakdown();
  assert.equal(floor.tools + floor.prompt + floor.envelope, floor.reserved, "the parts add up to the whole");
  assert.ok(floor.largest.length === 5 && floor.largest[0].tokens >= floor.largest[4].tokens);

  // The number on its own says nothing: local models come in a handful of window sizes, so the floor only costs
  // something when it crosses one. This is the crossing that matters. Measured 2026-10-09: 11,628 reserved, a floor
  // of 13,000, and 4,756 tokens of a 16k window left for the conversation.
  assert.equal(floor.fits, 16_384, `the floor needs a ${floor.minimum} window, which is past a 16k model`);
  assert.ok(floor.headroom >= 2_000, `only ${floor.headroom} tokens of a 16k window are left for history`);
  assert.deepEqual([...MODEL_CLASSES], [8192, 16384, 32768, 131072]);
});

test("browser checks in the contract schema fit the existing aggregate small-context budget", async () => {
  const contract = tools.find(tool => tool.function.name === "set_task_contract");
  // The model consumes the whole catalog, not a two-tool byte cap: keep the same 16k / 2,000-history budget.
  const verify = tools.find(tool => tool.function.name === "verify_task");
  assert.ok(verify);
  const { catalogBreakdown } = await import("../lib/models/localWindowMinimum.ts");
  chat("Hello.");
  const floor = catalogBreakdown();
  assert.equal(floor.fits, 16_384);
  assert.ok(floor.headroom >= 2_000, `only ${floor.headroom} tokens remain for history`);
  assert.deepEqual(contract.function.parameters.required, ["objective", "requirements"]);
  const checks = contract.function.parameters.properties.requirements.items.properties.checks.items.properties;
  assert.ok(checks.kind.enum.includes("browser"));
  for (const name of ["assertion", "selector", "minCount", "animated", "steps"]) assert.ok(checks[name], `browser field ${name} remains available`);
});

test("catalog breakdown reconciles its combined reservation for every byte-rounding remainder", async () => {
  const { catalogBreakdown, reservedInputTokens } = await import("../lib/models/localWindowMinimum.ts");
  chat("Hello.");
  const tool = tools.find(tool => tool.function.name === "obs_recall").function, originalDescription = tool.description;
  try {
    for (let bytes = 0; bytes < 3; bytes++) {
      tool.description = originalDescription + " ".repeat(bytes);
      const floor = catalogBreakdown();
      assert.equal(floor.reserved, reservedInputTokens());
      assert.equal(floor.tools + floor.prompt + floor.envelope, floor.reserved);
    }
  } finally { tool.description = originalDescription; }
});
