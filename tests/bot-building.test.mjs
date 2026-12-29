import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { wantsBotBuilding } from "../lib/team/botBuilding.ts";
import { availableTools } from "../lib/tools/tools.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { addMessage, closeDb, createConversation } from "../lib/storage/db.ts";
import { bots, getBot, saveBot } from "../lib/team/bots.ts";
import bundled from "../lib/team/defaultBots.ts";
import { withOutputFolders } from "../lib/prompt/outputConventions.ts";

afterEach(() => closeDb());

test("editing a named teammate reads only its instructions and refuses stale or unrelated replacements", async () => {
  const { id } = createConversation("Translate instructions");
  const context = { conversationId: id, bot: getBot() };
  const target = getBot("coder");
  const request = "Please translate the instructions of bot Forge into English.";
  addMessage(id, "user", request);
  const tools = availableTools(context.bot, id).map(tool => tool.function.name);
  assert.ok(tools.includes("read_bot_instructions") && tools.includes("update_bot"));
  const args = { id: target.id, instructions: "Help with implementation and debugging." };
  const read = () => executeTool("read_bot_instructions", { id: target.id }, context);
  await assert.rejects(executeTool("update_bot", args, context), /read_bot_instructions/);
  await assert.rejects(executeTool("read_bot_instructions", { id: "reviewer" }, context), /named/);
  await assert.rejects(executeTool("read_bot_instructions", { id: target.id },
    { ...context, bot: { ...context.bot, teammates: [] } }), /named/);
  const receipt = async () => {
    const { result } = await read();
    assert.deepEqual(result, { id: target.id, instructions: getBot(target.id).instructions });
    addMessage(id, "tool", JSON.stringify(result), { name: "read_bot_instructions", state: "done" });
  };
  await receipt();
  saveBot({ ...target, instructions: "Edited from settings." });
  await assert.rejects(executeTool("update_bot", args, context), /read_bot_instructions/);
  await receipt();
  await executeTool("update_bot", args, context);
  const after = getBot(target.id);
  assert.ok(after.instructions.startsWith(args.instructions));
  assert.deepEqual({ ...after, instructions: target.instructions }, target);
  addMessage(id, "user", "Translate a file about a bot.");
  await assert.rejects(read(), /Ask the user/);
});
const names = (conversationId) => availableTools(undefined, conversationId).map(tool => tool.function.name);

test("asking for a bot is recognised in either language; describing a need is not", () => {
  for (const asked of ["vytvoř cestovního bota", "vytvor mi bota na cestovani", "udělej nového agenta na rešerše",
    "create a travel bot", "can you make me an agent for research", "add a new bot"]) {
    assert.ok(wantsBotBuilding(asked), asked);
  }
  // Both halves are required, so ordinary talk about a bot does not drag the tool into every chat.
  for (const not of ["potřebuju někoho na cestování", "co ten bot umí?", "ask the research bot about it",
    "create a file called notes.md", "make a plan"]) {
    assert.ok(!wantsBotBuilding(not), not);
  }
});

test("the catalog carries create_bot only for a conversation that asked, and keeps it afterwards", () => {
  const plain = createConversation("Ordinary chat");
  addMessage(plain.id, "user", "Read big.txt and tell me what it holds.");
  assert.ok(!names(plain.id).includes("create_bot"), "an ordinary chat pays nothing for a tool it will not use");
  assert.ok(!names(undefined).includes("create_bot"), "neither does a catalog built without a conversation");

  const asked = createConversation("New bot");
  addMessage(asked.id, "user", "vytvoř cestovního bota");
  assert.ok(names(asked.id).includes("create_bot"));
  // The answer to the bot's first question says nothing about bots, and the tool has to survive it: otherwise the
  // conversation could never get past asking. It also keeps the request prefix stable, which the caches rely on.
  addMessage(asked.id, "user", "spíš plánovat cesty");
  assert.ok(names(asked.id).includes("create_bot"));
});

test("create_bot saves a usable teammate and reports what it got", async () => {
  const conversation = createConversation("New bot");
  addMessage(conversation.id, "user", "vytvoř cestovního bota");
  const before = bots().length;
  const outcome = await executeTool("create_bot", {
    name: "Cestovatel", description: "Plánování cest a hlídání cen.", instructions: "Jsi cestovní asistent. Odpovídej česky.",
    avatar: "🧭", color: "#2f7d8f", teammates: [], tool_groups: ["research", "workspace"],
  }, { conversationId: conversation.id });
  assert.equal(outcome.detail, "Created Cestovatel");
  assert.equal(outcome.result.pictureAvatar, false);
  const saved = bots().find(bot => bot.name === "Cestovatel");
  assert.ok(saved, "the bot is in the roster");
  assert.equal(bots().length, before + 1);
  // Named groups become a real toolset, so the new bot is not quietly given everything.
  assert.ok(saved.tools.includes("web_search") && saved.tools.includes("read_file"));
  assert.ok(!saved.tools.includes("run_command"));
});

test("a bot the roster would reject is reported, not half-created", async () => {
  const conversation = createConversation("New bot");
  addMessage(conversation.id, "user", "create a bot");
  const before = bots().length;
  await assert.rejects(() => executeTool("create_bot", { name: "Bad", description: "x", instructions: "y", avatar: "🙂", color: "blue", teammates: [] },
    { conversationId: conversation.id }), /colou?r/i);
  assert.equal(bots().length, before, "a rejected bot leaves the roster alone");
});

test("a bot that writes files is told where output belongs, once, and a reader is not", () => {
  const spark = bundled.find(bot => bot.id === "spark");
  assert.match(spark.instructions, /reports\//);
  // scripts/bundle-bots.mjs applies it on every regeneration; twice must not say it twice.
  assert.equal(spark.instructions.split("Where your output goes").length - 1, 1);
  assert.equal(withOutputFolders("Just read things.", false), "Just read things.", "a bot with no write tools gets no rule it cannot follow");
});

test("create_bot gives the new teammate the same rule", async () => {
  const conversation = createConversation("New bot");
  addMessage(conversation.id, "user", "vytvoř cestovního bota");
  await executeTool("create_bot", { name: "Poutník", description: "Cesty.", instructions: "Jsi cestovní asistent.",
    avatar: "🧳", color: "#334455", teammates: [], tool_groups: ["editing"] }, { conversationId: conversation.id });
  assert.match(bots().find(bot => bot.name === "Poutník").instructions, /reports\//);
});

test("creating a bot tells the window to read the roster again", async () => {
  // Without this the bot is saved and invisible until the next start: the roster is fetched once on open.
  const conversation = createConversation("New bot");
  addMessage(conversation.id, "user", "vytvoř cestovního bota");
  const seen = [];
  await executeTool("create_bot", { name: "Kompas", description: "Cesty.", instructions: "Jsi průvodce.",
    avatar: "🧭", color: "#445566", teammates: [] }, { conversationId: conversation.id, emit: event => seen.push(event.type) });
  assert.ok(seen.includes("bots"), `expected a roster event, saw ${JSON.stringify(seen)}`);
});

test("no bundled bot pins a fallback language", () => {
  // "user's language, default Czech" in three bots answered an English request in Czech until the final answer:
  // the app's own rule says the language of the request, and a personality must not quietly outvote it for the
  // short progress lines, where the text being written does not yet reveal which language was used.
  for (const bot of bundled) {
    assert.doesNotMatch(bot.instructions, /\bdefault(?:s? to)?\s+(czech|english|slovak|german|french|spanish|polish)\b/i, bot.name);
  }
});

test("asking to change a bot reaches the tools too", () => {
  // create_bot without a counterpart meant Spark could make a teammate and then not touch it again. The catalog
  // is decided before the model sees anything, so the words for changing one have to be recognised as well.
  for (const asked of ["can you change Emil bot instructions to English?", "uprav toho bota ať odpovídá anglicky",
    "rename the research bot", "edit this bot's description", "přejmenuj bota Emil"]) {
    assert.ok(wantsBotBuilding(asked), asked);
  }
  // Naming a bot and nothing else is out of reach: the catalog is decided before the model sees the message, and a
  // Czech name arrives inflected ("Miu", "Emila"). Saying "bot" once is what makes the tools available.
  assert.ok(!wantsBotBuilding("uprav Miu ať odpovídá anglicky"));
  for (const not of ["change the file to English", "edit index.html", "rename this chat"]) {
    assert.ok(!wantsBotBuilding(not), not);
  }
});

test("update_bot changes only what it was given and keeps the rest", async () => {
  const conversation = createConversation("Change a bot");
  addMessage(conversation.id, "user", "can you change Emil bot instructions to English?");
  await executeTool("create_bot", { name: "Emil", description: "Plánování cest.", instructions: "Jsi cestovní plánovač.",
    avatar: "🧳", color: "#223344", teammates: [] }, { conversationId: conversation.id });
  const before = bots().find(bot => bot.name === "Emil");

  const seen = [];
  const outcome = await executeTool("update_bot", { id: before.id, instructions: "You are a travel planner. Reply in the user's language." },
    { conversationId: conversation.id, emit: event => seen.push(event.type) });
  const after = bots().find(bot => bot.id === before.id);
  assert.match(after.instructions, /You are a travel planner/);
  assert.equal(after.description, before.description, "what was not named is kept, not invented");
  assert.equal(after.avatar, before.avatar);
  assert.match(outcome.detail, /^Updated Emil \(instructions\)/);
  assert.ok(seen.includes("bots"), "the window reads the roster again");
});

test("changing a bot that is gone says so instead of creating one", async () => {
  const conversation = createConversation("Change a bot");
  addMessage(conversation.id, "user", "rename the travel bot");
  const before = bots().length;
  await assert.rejects(() => executeTool("update_bot", { id: "no-such-bot", name: "Ghost" }, { conversationId: conversation.id }), /no longer exists/i);
  assert.equal(bots().length, before);
});

test("asking to change a teammate's specialty reaches the tools without the word bot", () => {
  // The bot's settings call the field Specialty, so that is the word a user reaches for. On 2026-12-10 a user asked
  // the first of these; the catalog had no update_bot, the bot answered that the roster cannot be changed from a chat
  // and saved a note saying so.
  for (const asked of ["Muzes zmenit Elonovi specializaci na celkovy research?", "změň Elonovi specializaci na obecný výzkum",
    "uprav specializaci Picasa", "change Elon's specialty to general research", "set up new specialties for the team",
    // The Czech imperative of "change" ends in a letter the word list did not have: "změň" was not a word of changing.
    "změň tomu botovi jméno"]) {
    assert.ok(wantsBotBuilding(asked), asked);
  }
  // The word alone asks for nothing, a request to delegate does not become one about bots, and neither does a word
  // that only begins like "bot".
  for (const not of ["jaká je specializace toho lékaře?", "his specialty is cardiology", "add a button at the bottom", "change both files",
    "Zadej jednomu spoluhráči, ať příčinu najde a popíše, co je potřeba změnit.", "give a teammate the new task"]) {
    assert.ok(!wantsBotBuilding(not), not);
  }
  const conversation = createConversation("Change what a teammate is for");
  addMessage(conversation.id, "user", "Muzes zmenit Elonovi specializaci na celkovy research?");
  assert.ok(names(conversation.id).includes("update_bot"), "the conversation is offered the tool that changes a bot");
});

test("a request for a preview can read the original but cannot save an edit", async () => {
  const { id } = createConversation("Preview");
  const context = { conversationId: id, bot: getBot() }, target = getBot("coder");
  addMessage(id, "user", "Translate the instructions of bot Forge. Show a preview without saving.");
  const { result } = await executeTool("read_bot_instructions", { id: target.id }, context);
  addMessage(id, "tool", JSON.stringify(result), { name: "read_bot_instructions", state: "done" });
  await assert.rejects(executeTool("update_bot", { id: target.id, instructions: "Draft" }, context), /preview/);
  assert.equal(getBot(target.id).instructions, target.instructions);
});

test("the instruction receipt distinguishes a text change from an identical submission", async () => {
  const { id } = createConversation("Instruction receipt");
  const context = { conversationId: id, bot: getBot() };
  addMessage(id, "user", "Rewrite the instructions of bot Forge.");
  for (const expected of [true, false]) {
    const { result } = await executeTool("read_bot_instructions", { id: "coder" }, context);
    addMessage(id, "tool", JSON.stringify(result), { name: "read_bot_instructions", state: "done" });
    const saved = await executeTool("update_bot", { id: "coder", instructions: "Review changes carefully." }, context);
    assert.deepEqual(saved.result.changed, expected ? ["instructions"] : []);
    assert.match(saved.result.instructionEdit, expected ? /were saved/ : /already matches/);
  }
});
