import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getSetting, listConversations, listMessages, setSetting } from "../lib/db.ts";
import { bots, getBot, saveBot } from "../lib/bots.ts";
import { automaticTaskRoute } from "../lib/taskRouting.ts";
import { automaticCodingConfig } from "../lib/codingRouting.ts";
import { pinCodingConfig, prepareCodingConfig } from "../lib/codingOrchestrationState.ts";
import { beginRun } from "../lib/runs.ts";
import { recordTaskContract } from "../lib/taskCoordinator.ts";

import { startSharedScreen, updateSharedScreen, stopSharedScreen } from "../lib/sharedScreen.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopSharedScreen(); delete globalThis.__sparkScreenPicker;
  delete globalThis.__sparkChromeTabs; delete globalThis.__sparkChromeRequestTab;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const source = { botId: "analyst", message: "make a aplication" };
const description = { code: "Builds and debugs software applications.", art: "Creates illustrations and generates artwork.", research: "Researches news and verifies primary sources.", science: "Explains mathematics and physics.", writing: "Writes reports and edits prose." };
const existingPair = { orchestratorBotId: "spark", workerBotId: "writer" };
const researchProfiles = {
  news: "Find current news and X.com trends. Return a short digest of three to seven bullets with dates and source links. Deep technical comparisons and evidence reports belong to a different specialist.",
  deep: "Research technical and scientific questions in depth. Compare official documentation and primary sources, distinguish native support from compatibility layers, and write detailed evidence reports with limitations. Quick news digests belong to a different specialist.",
};
function installResearchProfiles({ reversed = false, renamed = false } = {}) {
  const base = getBot("spark"), roles = [
    { ...base, id: "spark", name: "Coordinator", description: "Coordinates specialist work.", instructions: "Choose the specialist whose scope and deliverable best fit the request." },
    // These names and legacy IDs deliberately suggest the opposite of the supplied responsibilities.
    { ...base, id: renamed ? "role-z" : "researcher", name: renamed ? "Brief" : "Elon", description: "Web research and source checking.", instructions: researchProfiles.deep },
    { ...base, id: renamed ? "role-a" : "reviewer", name: renamed ? "Thorough" : "Einstein", description: "Web research and source checking.", instructions: researchProfiles.news },
  ];
  if (reversed) roles.reverse();
  const profiles = roles.map(bot => ({ ...bot, tools: ["web_search", "fetch_page", "read_file"], teammates: roles.filter(other => other.id !== bot.id).map(other => other.id) }));
  setSetting("bot_profiles", JSON.stringify(profiles));
  return { deep: profiles.find(bot => bot.instructions === researchProfiles.deep), news: profiles.find(bot => bot.instructions === researchProfiles.news) };
}
function codingChat(temp, contract) {
  const conversation = createConversation("Coding task", "writer");
  const input = { botId: "writer", conversationId: conversation.id, message: "Make that button red." };
  const entry = beginRun(conversation.id, temp.path, "test", "test-model", undefined, { botId: "spark" });
  pinCodingConfig(entry.run.id, prepareCodingConfig(automaticCodingConfig(input, "writer")));
  if (contract) recordTaskContract(entry.run.id, contract);
  addMessage(conversation.id, "user", "Build a calculator app", { runId: entry.run.id }); finishRun(entry.run.id, "completed"); entry.dispose();
  return { conversation, input };
}
function optionFor(body, role, kind = "job") {
  const row = body.state.bots.find(bot => bot.description === description[role]);
  assert.ok(row, `Candidate description for ${role}`); return row[`${kind}_option`];
}
async function setup(custom) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const judge = { select: body => optionFor(body, "code", "code"), model: () => "unusable routing response", mutate: () => {}, status: 0 };
  const server = await fakeProvider(async (body, response, count, request) => {
    if (custom) return custom(body, response, count, request);
    if (!body.questions) { response.end(JSON.stringify({ choices: [{ message: { content: judge.model(body) }, finish_reason: "stop" }] })); return; }
    if (judge.status) { response.writeHead(judge.status); response.end("{}"); return; }
    const value = judge.select(body); judge.mutate(); response.end(JSON.stringify(jevAnswers(body, { task_route: value })));
  });
  cleanups.push(() => server.close());
  useProvider(server.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: join(temp.path, "logs") });
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "task-routing-fixture-key", TYPESAFE_BASE_URL: server.url });
  // Names/IDs deliberately disagree with roles. These are mock labels, not evidence of live Jev accuracy.
  const roles = [
    { id: "spark", name: "Coordinator", description: "Coordinates specialists and reviews software.", tools: ["read_file", "verify_task", "set_task_contract", "run_command"] },
    { id: "writer", name: "Sky", description: description.code, tools: ["read_file", "verify_task", "write_file", "run_command"] },
    { id: "coder", name: "Mia", description: description.art, tools: ["generate_image"] },
    { id: "analyst", name: "Picaso", description: description.science, tools: ["read_file"] },
    { id: "archive", name: "Investigator", description: description.research, tools: ["web_search"] },
    { id: "editor", name: "Writer", description: description.writing, tools: ["write_file"] },
  ];
  setSetting("bot_profiles", JSON.stringify(roles.map(bot => ({ ...bot, avatar: "B", color: "#123456", endpoint: "test", model: "test-model", instructions: bot.description,
    handoffs: true, teammates: roles.filter(other => other.id !== bot.id).map(other => other.id) }))));
  return { temp, judge, server };
}

test("one descriptor-driven Choice routes short multilingual requests without saved coding configuration", async () => {
  const { judge, server } = await setup(); assert.equal(getSetting("coding.orchestration"), null);
  for (const [message, role, kind] of [
    ["make a aplication", "code", "code"], ["code me app", "code", "code"], ["vytvor mi aplikaci", "code", "code"],
    ["Erstelle eine Taschenrechner-App", "code", "code"], ["请制作一个计算器应用", "code", "code"], ["Crea una aplicación de notas", "code", "code"],
    ["Dessine un coucher de soleil", "art", "job"], ["Najdi nejnovější zprávy o vesmíru", "research", "job"], ["Write a report about solar power", "writing", "job"],
  ]) {
    judge.select = body => optionFor(body, role, kind);
    const before = server.requests.length, result = await automaticTaskRoute({ ...source, message });
    assert.equal(result.automatic, true); assert.equal(server.requests.length, before + 1); assert.equal(server.requests.at(-1).state.user_request, message);
    assert.deepEqual(Object.keys(server.requests.at(-1).questions), ["task_route"]);
    if (kind === "code") { assert.deepEqual(result.coding, { orchestratorBotId: "spark", workerBotId: "writer" }); assert.equal(result.suggestion, null); }
    else { assert.equal(result.coding, null); assert.equal(result.suggestion.bot.id, { art: "coder", research: "archive", writing: "editor" }[role]); }
  }
  assert.equal(server.requests[0].state.bots.find(bot => bot.name === "Coordinator").code_option, undefined);
  assert.equal(server.requests[0].state.bots.find(bot => bot.name === "Mia").code_option, undefined); assert.equal(listConversations().length, 0);
});

test("paired browser page and form requests stay with their bot before research routing, without opening a tab", async () => {
  const { judge, server } = await setup();
  judge.select = body => optionFor(body, "research");
  const conversation = createConversation("Paired browser routing", "spark");
  let tabReads = 0;
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = () => { tabReads++; };
  for (const message of ["Projdi web banky a popis nabizene pujcky.", "Spocitej ve formulari fiktivni pujcku 600000 Kc."]) {
    addMessage(conversation.id, "user", message);
    const result = await automaticTaskRoute({ botId: "spark", conversationId: conversation.id, message });
    assert.equal(result.suggestion, null); assert.equal(result.coding, null);
    assert.match(result.notice, /Chrome/);
  }
  assert.equal(server.requests.length, 0, "scope preservation does not depend on another judgment");
  assert.equal(tabReads, 0, "routing only preserves ownership; the scoped read performs access later");
  const research = await automaticTaskRoute({ botId: "spark", conversationId: conversation.id, message: "Najdi srovnani pujcek od ceskych bank." });
  assert.equal(research.suggestion.bot.id, "archive", "ordinary research still uses normal specialist routing");
  globalThis.__sparkChromeTabs.hasRemembered = () => false;
  const unpaired = await automaticTaskRoute({ botId: "spark", conversationId: conversation.id, message: "Projdi web banky." });
  assert.equal(unpaired.suggestion.bot.id, "archive", "wording alone never creates browser permission");
});

test("current specialist can enter reviewed coding; renamed main and disabled legacy auto setting remain supported", async () => {
  const { judge } = await setup();
  assert.deepEqual((await automaticTaskRoute({ botId: "writer", message: "Build a clock app" })).coding, { orchestratorBotId: "spark", workerBotId: "writer" });
  setSetting("bot_profiles", JSON.stringify(bots().map(bot => ({ ...bot, id: bot.id === "spark" ? "leader-17" : bot.id, teammates: bot.teammates.map(id => id === "spark" ? "leader-17" : id) }))));
  setSetting("coding.orchestration", JSON.stringify({ orchestratorBotId: "leader-17", workerBotId: "editor", maxRepairs: 0, autoRouting: false }));
  assert.deepEqual((await automaticTaskRoute(source)).coding, { orchestratorBotId: "leader-17", workerBotId: "writer" });
  judge.select = body => optionFor(body, "science");
  assert.deepEqual(await automaticTaskRoute({ ...source, message: "Explain physics" }), { automatic: true, coding: null, suggestion: null });
});

test("both classifiers distinguish retaining the coordinator with a worker from explicit no-delegation", async () => {
  const { judge, server } = await setup();
  // Fixed provider decisions verify the supplied policy/role evidence and route handling,
  // not a live model's understanding of these English and Czech requests.
  for (const jev of [true, false]) {
    process.env.TYPESAFE_ENABLED = String(jev);
    for (const [message, coding] of [
      ["Coordinator, remain coordinator; Sky should implement the app as a coding worker. Do not transfer leadership to Sky.", true],
      ["Zůstaň koordinátorem, implementaci aplikace deleguj Sky jako coding worker. Nepředávej mu vedení.", true],
      ["Build the app yourself. Do not delegate; keep all work with the current bot.", false],
    ]) {
      const choose = body => {
        const state = body.questions ? body.state : JSON.parse(body.messages.at(-1).content);
        const policy = body.questions
          ? body.questions.task_route.instructions + body.questions.task_route.criteria.stay
          : body.messages[0].content;
        assert.equal(state.user_request, message);
        assert.match(policy, /Explicit no-delegation or work-alone requests require stay/);
        assert.match(policy, /Keeping the current bot as coordinator while explicitly assigning/);
        assert.match(policy, /coding_coordinator and worker match the requested roles/);
        assert.doesNotMatch(policy, /Explicit requests to stay with the current bot or not delegate require stay/);
        const worker = state.bots.find(bot => bot.description === description.code);
        assert.equal(worker.name, "Sky"); assert.equal(worker.coding_coordinator, "Coordinator");
        return coding ? worker.code_option : "stay";
      };
      judge.select = choose;
      judge.model = body => JSON.stringify({ choice: choose(body), clear: true });
      const before = server.requests.length;
      const result = await automaticTaskRoute({ botId: "spark", message });
      assert.deepEqual(result.coding, coding ? existingPair : null);
      assert.equal(result.suggestion, null, "Keeping leadership does not become a specialist transfer.");
      assert.equal(server.requests.length, before + 1);
      assert.equal(Boolean(server.requests.at(-1).questions), jev);
    }
  }
  assert.equal(listConversations().length, 0, "Classification alone does not start a worker or transfer a chat.");
});

test("long routing briefs reach only the selected model whole, including final delegation limits", async () => {
  const { judge, server, temp } = await setup();
  // Mock decisions test complete request transport, policy and selected routes;
  // they do not establish live classifier accuracy for long assignments.
  for (const [length, tail, coding] of [
    [5739, "Coordinator stays in charge; Sky implements as the coding worker. Do not transfer leadership.", true],
    [5739, "Do not delegate. Work alone and keep all work with the current bot.", false],
    [12000, "Coordinator stays in charge; Sky implements as the coding worker.", true],
  ]) {
    const message = "Create an app. LONG_ROUTING_PRIVATE_START\n".padEnd(length - tail.length, " ") + tail;
    judge.model = body => {
      assert.equal(body.questions, undefined);
      const state = JSON.parse(body.messages.at(-1).content);
      assert.equal(state.user_request, message, "Neither the beginning nor final restrictions are excerpted.");
      assert.match(body.messages[0].content, /Explicit no-delegation or work-alone requests require stay/);
      assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 8000 + Buffer.byteLength(JSON.stringify(message)));
      const worker = state.bots.find(bot => bot.description === description.code);
      assert.equal(worker.coding_coordinator, "Coordinator");
      return JSON.stringify({ choice: coding ? worker.code_option : "stay", clear: true });
    };
    const before = server.requests.length;
    const result = await automaticTaskRoute({ botId: "spark", message });
    assert.deepEqual(result.coding, coding ? existingPair : null);
    assert.equal(result.suggestion, null); assert.equal(server.requests.length, before + 1);
  }
  assert.ok(server.requests.every(body => !body.questions), "Long briefs never enter Jev's truncating request path.");
  const before = server.requests.length;
  const oversized = await automaticTaskRoute({ botId: "spark", message: "x".repeat(12001) });
  assert.equal(oversized.coding, null); assert.match(oversized.notice, /12,000/);
  const cancelled = new AbortController(); cancelled.abort();
  assert.equal((await automaticTaskRoute({ botId: "spark", message: "x".repeat(5739) }, cancelled.signal)).coding, null);
  assert.equal(server.requests.length, before, "Oversized and cancelled requests do not call either classifier.");
  const log = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8");
  assert.doesNotMatch(log, /LONG_ROUTING_PRIVATE_START|Do not transfer leadership/);
  const decisions = log.trim().split("\n").map(line => JSON.parse(line)).filter(event => event.event === "routing.task_decision");
  assert.ok(decisions.slice(0, 3).every(event => event.source === "current_model" && event.jevStatus === "skipped_prompt_size" && event.jevMs === 0));
});

test("long selected-model routing keeps full trailing scope after masking known secrets", async () => {
  const { judge, server } = await setup();
  const secret = "ROUTING_PRIVATE_SECRET_" + "q".repeat(80);
  process.env.ROUTING_FIXTURE_SECRET = secret;
  const tail = "Do not delegate; this is a question only.";
  const message = (`Compare the code. ${secret}\n` + "Context only. ".repeat(300)) + tail;
  judge.model = body => {
    const state = JSON.parse(body.messages.at(-1).content);
    assert.equal(state.user_request, message.replace(secret, "[REDACTED]"));
    assert.ok(state.user_request.endsWith(tail));
    assert.doesNotMatch(JSON.stringify(body), /ROUTING_PRIVATE_SECRET_/);
    return JSON.stringify({ choice: "stay", clear: true });
  };
  assert.equal((await automaticTaskRoute({ botId: "spark", message })).coding, null);
  assert.equal(server.requests.length, 1); assert.equal(server.requests[0].questions, undefined);
});

test("overlapping research roles expose depth and output evidence without depending on names, legacy IDs or order", async () => {
  const { judge, server } = await setup();
  // The fixture supplies each decision. It checks transport and execution of the decision, not live Jev accuracy.
  const prompts = [
    ["Vyhledej a porovnej podporu llama.cpp, Ollama a vLLM na Windows 11 ARM64. Rozliš nativní provoz a WSL, použij oficiální zdroje a přidej odkazy.", "deep"],
    ["Compare native Windows ARM64 support and WSL requirements in detail using official documentation.", "deep"],
    ["Vergleiche die technischen Einschränkungen mit Primärquellen und erstelle einen ausführlichen Bericht.", "deep"],
    ["Shrň stručně dnešní novinky o AI na X.com do pěti bodů.", "news"],
    ["Give me a quick digest of today's AI announcements with source links.", "news"],
    ["Résume brièvement les nouvelles de la semaine sur X.com en cinq points.", "news"],
  ];
  for (const variant of [{}, { reversed: true, renamed: true }]) {
    const profiles = installResearchProfiles(variant);
    for (const [message, expected] of prompts) {
      judge.select = body => body.state.bots.find(bot => bot.role_instructions === researchProfiles[expected]).job_option;
      const before = server.requests.length, result = await automaticTaskRoute({ botId: "spark", message });
      assert.equal(server.requests.length, before + 1);
      const body = server.requests.at(-1);
      assert.deepEqual(Object.keys(body.questions), ["task_route"]);
      assert.equal(body.state.user_request, message);
      assert.equal(body.state.current_bot_index, 0);
      assert.equal(Object.hasOwn(body.state, "current_bot_id"), false);
      assert.ok(body.state.bots.every(bot => !Object.hasOwn(bot, "id")), "Legacy IDs must not bias semantic role selection.");
      for (const role of ["news", "deep"]) {
        const row = body.state.bots.find(bot => bot.role_instructions === researchProfiles[role]);
        assert.equal(row.name, profiles[role].name);
        assert.equal(row.role_instructions, researchProfiles[role]);
        assert.notEqual(row.instructions_excerpted, true);
      }
      assert.equal(result.suggestion?.bot.id, profiles[expected].id);
      assert.equal(result.coding, null, "Researching software support does not itself become an implementation run.");
    }
  }
  assert.equal(listConversations().length, 0, "Checking a route must not start a task or mutate chats.");
});

test("a chosen detailed researcher stays while a quick-news role can transfer a self-contained comparison", async () => {
  const { judge, server } = await setup(), profiles = installResearchProfiles();
  const message = "Compare native Windows ARM64 and WSL support using primary documentation and write a detailed report.";
  judge.select = body => body.state.bots.find(bot => bot.role_instructions === researchProfiles.deep).job_option;
  const before = JSON.stringify(bots());
  const kept = await automaticTaskRoute({ botId: profiles.deep.id, message });
  assert.deepEqual(kept, { automatic: true, coding: null, suggestion: null });
  assert.equal(server.requests[0].state.bots[0].name, profiles.deep.name);
  assert.equal(server.requests[0].state.current_bot_index, 0);
  assert.equal(server.requests[0].state.bots[0].job_option, "stay");
  const transferred = await automaticTaskRoute({ botId: profiles.news.id, message });
  assert.equal(transferred.suggestion?.bot.id, profiles.deep.id);
  assert.equal(transferred.coding, null);
  assert.equal(JSON.stringify(bots()), before, "Routing preserves user-authored profiles and model assignments.");
  judge.select = () => "stay";
  const explicitStay = await automaticTaskRoute({ botId: profiles.news.id, message: "Stay with this bot and do not delegate. Compare native support in detail." });
  assert.equal(explicitStay.suggestion, null);
});

test("long role instructions retain both responsibility and ending exclusions with labelled Unicode-safe excerpts", async () => {
  const { judge, server } = await setup(), profiles = installResearchProfiles();
  const head = "Deep technical research responsibilities. ", tail = "Not for quick news digests; those belong to another specialist.";
  const instructions = head + "věda 🔬 evidence ".repeat(180) + tail;
  saveBot({ ...profiles.deep, instructions });
  judge.select = () => "stay";
  await automaticTaskRoute({ botId: "spark", message: "Compare the evidence in depth." });
  const row = server.requests[0].state.bots.find(bot => bot.name === profiles.deep.name);
  assert.ok(row.role_instructions.startsWith(head));
  assert.ok(row.role_instructions.endsWith(tail));
  assert.equal(row.instructions_excerpted, true);
  assert.ok(Buffer.byteLength(row.role_instructions) <= 900);
  assert.equal(Buffer.from(row.role_instructions).toString("utf8"), row.role_instructions, "No incomplete Unicode character may survive excerpting.");
  assert.notEqual(row.role_instructions, instructions);
});

test("known profile secrets are removed before description and instruction boundaries can expose fragments", async () => {
  const { judge, server } = await setup(), profiles = installResearchProfiles();
  const secret = "PRIVATE_FIXTURE_START_" + "q".repeat(1000) + "_PRIVATE_FIXTURE_END";
  process.env.ROUTING_FIXTURE_SECRET = secret;
  // The ordinary fixture key straddles the old 600-byte description boundary. The long secret spans both
  // instruction excerpt edges, so masking only the finished request cannot remove the remaining fragments.
  saveBot({ ...profiles.deep, description: "界".repeat(195) + "task-routing-fixture-key",
    instructions: "d".repeat(430) + secret + "m".repeat(700) + secret + " Not for brief news." });
  judge.select = () => "stay";
  await automaticTaskRoute({ botId: "spark", message: "Compare technical support from original sources." });
  assert.equal(server.requests.length, 1);
  const body = server.requests[0], row = body.state.bots.find(bot => bot.name === profiles.deep.name);
  assert.doesNotMatch(JSON.stringify(body), /task-routing|PRIVATE_FIXTURE_START|PRIVATE_FIXTURE_END/);
  assert.match(row.description, /\[REDACTED\]/);
  assert.match(row.role_instructions, /\[REDACTED\]/);
  assert.equal(row.instructions_excerpted, true);
});

test("twenty long overlapping profiles preserve a routable roster by explicitly omitting optional instruction text", async () => {
  const { judge, server } = await setup(); judge.select = () => "stay";
  const base = getBot("spark"), roles = Array.from({ length: 20 }, (_, index) => ({ ...base, id: index ? `long-role-${index}` : "spark",
    name: `Research ${index}`, description: "界".repeat(200), instructions: `Responsibility ${index}: ` + "Long detailed research profile. ".repeat(100) + " Excludes quick news.",
    tools: ["web_search", "fetch_page", "read_file"] }));
  setSetting("bot_profiles", JSON.stringify(roles.map(bot => ({ ...bot, teammates: roles.filter(other => other.id !== bot.id).map(other => other.id) }))));
  const message = "Compare the documented platform requirements and explain any remaining evidence gaps.", result = await automaticTaskRoute({ botId: "spark", message });
  assert.equal(result.coding, null); assert.equal(result.suggestion, null);
  assert.equal(server.requests.length, 1, "Optional persona text must not prevent an otherwise bounded full roster from being considered.");
  const body = server.requests[0];
  assert.ok(Buffer.byteLength(JSON.stringify(body.state)) <= 8000);
  assert.equal(body.state.user_request, message);
  assert.equal(body.state.bots.length, 20);
  assert.deepEqual(new Set(body.state.bots.map(bot => bot.name)), new Set(roles.map(bot => bot.name)));
  assert.ok(body.state.bots.every(bot => !Object.hasOwn(bot, "id")));
  assert.ok(body.state.bots.every(bot => bot.instructions_excerpted === true));
  assert.ok(body.state.bots.every(bot => bot.role_instructions === ""), "An omitted instruction excerpt stays visibly marked rather than removing its candidate.");
  assert.ok(body.state.bots.some(bot => bot.description_excerpted === true));
  const oversized = await automaticTaskRoute({ botId: "spark", message: "界".repeat(2800) });
  assert.equal(oversized.coding, null); assert.equal(oversized.suggestion, null);
  assert.match(oversized.notice, /size limit|exceed/i, "A prompt that exceeds the byte budget on its own still falls back safely.");
  assert.equal(server.requests.length, 1, "An oversized request must not trigger an inference call or drop candidates to fit.");
});

test("contextual, uncertain and explicit stay choices retain source history without a fallback", async () => {
  const { judge, server } = await setup(), conversation = createConversation("Earlier assignment", source.botId);
  addMessage(conversation.id, "user", "An earlier task which is never copied into another chat.");
  for (const select of [() => "unclear", () => "stay", body => ({ choice: optionFor(body, "code", "code"), p: .7 })]) {
    judge.select = select; const before = server.requests.length, result = await automaticTaskRoute({ ...source, message: "Yes, build it.", conversationId: conversation.id });
    assert.equal(result.coding, null); assert.equal(result.suggestion, null); assert.equal(server.requests.length, before + 1);
  }
  assert.match(server.requests[0].questions.task_route.criteria.unclear, /Earlier conversation is not forwarded/);
  assert.equal(server.requests[0].questions.task_route.criteria.continue_code, undefined);
  assert.equal(listConversations().length, 1); assert.equal(listMessages(conversation.id).length, 1);
});

test("code candidates require source/main/worker permissions and write tools before inference", async () => {
  const { judge, server } = await setup(); judge.select = () => "unclear";
  const original = getBot(source.botId); saveBot({ ...original, teammates: ["writer"] });
  await automaticTaskRoute(source); assert.ok(server.requests.at(-1).state.bots.every(bot => !bot.code_option));
  saveBot(original); saveBot({ ...getBot("writer"), tools: ["read_file", "write_file"] });
  await automaticTaskRoute(source); assert.equal(server.requests.at(-1).state.bots.find(bot => bot.name === "Sky").code_option, undefined, "A restricted worker without verify_task cannot own implementation checks.");
  saveBot({ ...getBot("writer"), tools: ["read_file", "verify_task"] });
  await automaticTaskRoute(source); assert.equal(server.requests.at(-1).state.bots.find(bot => bot.name === "Sky").code_option, undefined);
  const count = server.requests.length, wrong = createConversation("Wrong owner", "writer");
  assert.equal((await automaticTaskRoute({ ...source, conversationId: wrong.id })).coding, null); assert.equal(server.requests.length, count);
});

test("profile, teammate and source grants changed in flight discard a formerly valid route", async () => {
  const { judge, server } = await setup(), profiles = bots(), conversation = createConversation("Task", source.botId);
  for (const mutation of [
    () => saveBot({ ...getBot(source.botId), teammates: [] }),
    () => saveBot({ ...getBot("writer"), description: "Creates paintings instead." }),
    () => saveBot({ ...getBot("writer"), instructions: "Only explain code; do not implement software." }),
    () => saveBot({ ...getBot("writer"), tools: ["read_file"] }),
    () => setSetting(`google.sources.${conversation.id}`, JSON.stringify([{ accountId: "not-granted", service: "gmail" }])),
  ]) {
    setSetting("bot_profiles", JSON.stringify(profiles)); setSetting(`google.sources.${conversation.id}`, "[]"); judge.mutate = mutation;
    const before = server.requests.length, result = await automaticTaskRoute({ ...source, conversationId: conversation.id });
    assert.equal(result.coding, null); assert.equal(result.suggestion, null); assert.match(result.notice, /changed/); assert.equal(server.requests.length, before + 1);
  }
});

test("same-chat coding edits retain review while questions stay current", async () => {
  const { temp, judge, server } = await setup(), { conversation, input } = codingChat(temp);
  judge.select = () => "continue_code";
  assert.deepEqual((await automaticTaskRoute(input)).coding, { orchestratorBotId: "spark", workerBotId: "writer" });
  assert.deepEqual(server.requests[0].state.current_coding_task, { orchestratorBotId: "spark", workerBotId: "writer" });
  assert.match(server.requests[0].questions.task_route.criteria.continue_code, /No chat transfer occurs/);
  assert.equal(server.requests[0].state.bots[0].job_option, "stay");
  assert.equal(server.requests[0].state.bots[0].code_option, "continue_code");
  assert.equal(server.requests[0].questions.task_route.criteria.job_0, undefined, "Current non-coding role has only one choice.");
  assert.equal(server.requests[0].questions.task_route.criteria.code_0, undefined, "Existing worker has only one coding choice.");
  judge.select = () => "stay"; assert.equal((await automaticTaskRoute({ ...input, message: "Why that algorithm?" })).coding, null);
  const explanation = beginRun(conversation.id, temp.path, "test", "test-model", undefined, { botId: "writer" });
  addMessage(conversation.id, "user", "Why that algorithm?", { runId: explanation.run.id });
  addMessage(conversation.id, "assistant", "An explanation without code changes.", { runId: explanation.run.id });
  finishRun(explanation.run.id, "completed"); explanation.dispose();
  judge.select = () => "continue_code";
  assert.deepEqual((await automaticTaskRoute({ ...input, message: "Now change that button to blue." })).coding, { orchestratorBotId: "spark", workerBotId: "writer" });
  assert.deepEqual(server.requests.at(-1).state.current_coding_task, { orchestratorBotId: "spark", workerBotId: "writer" });
  assert.equal(listMessages(conversation.id).length, 3); assert.equal(listConversations().length, 1);
});

test("same-chat visual follow-ups retain a masked coding artifact brief and nonempty context before optional personas", async () => {
  const { temp, judge, server } = await setup();
  const secret = "PRIVATE_ROUTING_ARTIFACT_SECRET_92"; process.env.ROUTING_ARTIFACT_SECRET = secret;
  const contract = { objective: `Implement the coffee brand website with WebGL. ${secret}`, scope: ["index.html"], constraints: [], decisions: [], risks: [], acceptance: ["The website works"],
    checks: [{ kind: "file_exists", target: "index.html", description: "Website exists" }, { kind: "command", target: "node private-check.cjs", description: "Original test" }] };
  const { conversation, input } = codingChat(temp, contract);
  for (const bot of bots()) saveBot({ ...bot, instructions: bot.description + " Detailed responsibility and boundary. ".repeat(90) });
  for (let n = 0; n < 4; n++) addMessage(conversation.id, "assistant", `Current website verification ${n}. ` + "The existing index.html was read and checked. ".repeat(30));
  for (let n = 0; n < 4; n++) addMessage(conversation.id, "assistant", "");
  judge.select = () => "continue_code";
  const result = await automaticTaskRoute({ ...input, message: "Change the design to a quiet editorial style." });
  assert.deepEqual(result.coding, existingPair);
  const body = server.requests.at(-1);
  assert.match(body.state.current_coding_artifact.objective, /coffee brand website/);
  assert.deepEqual(body.state.current_coding_artifact.artifacts, ["index.html"]);
  assert.equal(body.state.recent_conversation_context.length, 4);
  assert.ok(body.state.recent_conversation_context.every(row => row.text.trim()));
  assert.ok(Buffer.byteLength(JSON.stringify(body.state)) <= 8000);
  assert.ok(body.state.bots.some(bot => bot.instructions_excerpted));
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE_ROUTING_ARTIFACT_SECRET_92|private-check/);
  assert.match(body.questions.task_route.criteria.continue_code, /visual style/);
  // The preserved artifact is context, never an instruction to force delegation or override a valid negative answer.
  judge.select = () => "stay";
  assert.equal((await automaticTaskRoute({ ...input, message: "Explain that design; do not make changes or delegate." })).coding, null);
  const ordinary = createConversation("Unrelated chat", "writer");
  await automaticTaskRoute({ ...input, conversationId: ordinary.id, message: "Explain this design concept." });
  assert.equal(server.requests.at(-1).state.current_coding_artifact, undefined);
});

test("a leading coding continuation preserves existing review below the new-transfer threshold", async () => {
  const { temp, judge, server } = await setup(), { input } = codingChat(temp);
  const explanation = beginRun(input.conversationId, temp.path, "test", "test-model", undefined, { botId: "writer" });
  addMessage(input.conversationId, "assistant", "An explanation with no implementation.", { runId: explanation.run.id });
  finishRun(explanation.run.id, "completed"); explanation.dispose();
  const message = "Add editing to the existing task while preserving saved data. private-routing-fixture-text";
  judge.select = body => {
    // Reproduce the observed confidence .79 with selected probability under the separate .85 application gate.
    const answer = jevAnswers(body, { task_route: { choice: "continue_code", p: .84 } }).answers.task_route;
    answer.confidence = .79; return answer;
  };
  const result = await automaticTaskRoute({ ...input, message });
  assert.deepEqual(result.coding, existingPair); assert.match(result.notice, /existing coding team and independent review/);
  assert.equal(server.requests.length, 1); assert.equal(listConversations().length, 1);
  const events = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const decision = events.findLast(event => event.event === "routing.task_decision");
  assert.equal(decision.choice, "continue_code"); assert.equal(decision.selectedProbability, .84); assert.equal(decision.confidence, .79);
  assert.equal(decision.decision, "coding"); assert.equal(decision.reason, "existing_team_uncertain");
  assert.equal(decision.conversationId, input.conversationId); assert.equal(decision.orchestratorBotId, "spark");
  assert.doesNotMatch(JSON.stringify(events), /private-routing-fixture-text|Add editing|Build a calculator/);
  for (const select of [() => ({ choice: "continue_code", p: .7 })]) {
    judge.select = select;
    assert.deepEqual((await automaticTaskRoute(input)).coding, existingPair);
  }
  judge.select = () => "stay";
  assert.equal((await automaticTaskRoute({ ...input, message: "Explain the code; do not change it or delegate." })).coding, null);
  const last = JSON.parse(readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").at(-1));
  assert.equal(last.reason, "current_role"); assert.equal(last.selectedProbability, .96);
});

test("unavailable Jev and unusable selected-model routing cannot infer coding from chat history", async () => {
  const { temp, judge, server } = await setup(), { input } = codingChat(temp);
  judge.status = 503;
  assert.equal((await automaticTaskRoute(input)).coding, null);
  delete process.env.TYPESAFE_API_KEY;
  assert.equal((await automaticTaskRoute(input)).coding, null);
  assert.equal((await automaticTaskRoute({ ...input, message: "x".repeat(3001) })).coding, null);
  assert.equal((await automaticTaskRoute({ ...input, message: "界".repeat(2800) })).coding, null);
  assert.equal((await automaticTaskRoute({ botId: "writer", message: input.message })).coding, null);
  const other = createConversation("Unrelated chat", "writer");
  assert.equal((await automaticTaskRoute({ ...input, conversationId: other.id })).coding, null);
  assert.equal(server.requests.filter(body => body.questions).length, 1);
  assert.equal(server.requests.filter(body => body.messages).length, 5); assert.equal(listConversations().length, 2);
});

test("uncertain artifact questions do not require a worker just because this chat used one", async () => {
  const { temp, judge } = await setup(), { input } = codingChat(temp);
  const message = "muzu vzit jen ten html a poslat ho emailem, nebo potrebuji i jine soubory?";
  for (const select of [
    body => { const raw = jevAnswers(body, { task_route: { choice: "stay", p: .54 } }).answers.task_route; raw.confidence = .5; return raw; },
    body => ({ choice: optionFor(body, "writing"), p: .44 }),
    () => "unclear",
  ]) {
    judge.select = select;
    const result = await automaticTaskRoute({ ...input, message });
    assert.equal(result.coding, null); assert.equal(result.suggestion, null);
    assert.match(result.notice, /stays with the current bot/);
    const event = JSON.parse(readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").at(-1));
    assert.equal(event.decision, "stay"); assert.equal(event.reason, "uncertain");
  }
  judge.select = () => "continue_code";
  assert.deepEqual((await automaticTaskRoute({ ...input, message: "Now add an export button." })).coding, existingPair);
  assert.equal(listConversations().length, 1); assert.equal(listMessages(input.conversationId).length, 1);
});

test("existing-team uncertainty cannot bypass permission changes or cancellation", async () => {
  const { temp, judge } = await setup(), { input } = codingChat(temp), profiles = bots();
  judge.select = () => ({ choice: "continue_code", p: .7 });
  for (const mutate of [
    () => saveBot({ ...getBot("writer"), teammates: [] }),
    () => saveBot({ ...getBot("spark"), teammates: [] }),
    () => saveBot({ ...getBot("writer"), tools: ["read_file", "write_file"] }),
    () => saveBot({ ...getBot("spark"), tools: ["read_file"] }),
    () => setSetting(`google.sources.${input.conversationId}`, JSON.stringify([{ accountId: "revoked", service: "gmail" }])),
  ]) {
    setSetting("bot_profiles", JSON.stringify(profiles)); setSetting(`google.sources.${input.conversationId}`, "[]"); judge.mutate = mutate;
    const result = await automaticTaskRoute(input); assert.equal(result.coding, null); assert.match(result.notice, /changed/);
  }
  setSetting("bot_profiles", JSON.stringify(profiles)); setSetting(`google.sources.${input.conversationId}`, "[]");
  const controller = new AbortController(); judge.mutate = () => controller.abort();
  assert.equal((await automaticTaskRoute(input, controller.signal)).coding, null);
  assert.equal((await automaticTaskRoute(input, controller.signal)).coding, null);
});

test("malformed or inconsistent distributions never select a route", async () => {
  const { judge } = await setup();
  for (const alter of [raw => { raw.probabilities.stay = .99; }, raw => { raw.confidence = .74; }, raw => { delete raw.probabilities.unclear; }, raw => { raw.choice = "code_invented"; }]) {
    judge.select = body => { const raw = jevAnswers(body, { task_route: optionFor(body, "code", "code") }).answers.task_route; alter(raw); return raw; };
    const result = await automaticTaskRoute(source); assert.equal(result.coding, null); assert.equal(result.suggestion, null); assert.ok(result.notice);
  }
});

test("Jev errors use one selected-model fallback; oversized prompts cannot classify a partial request", async () => {
  const { judge, server } = await setup();
  for (const status of [401, 422, 429, 500]) {
    judge.status = status; const before = server.requests.length, result = await automaticTaskRoute(source);
    assert.match(result.notice, /unavailable/); assert.equal(result.coding, null); assert.equal(server.requests.length, before + 2);
    assert.ok(server.requests[before].questions); assert.ok(server.requests[before + 1].messages);
  }
  const count = server.requests.length; delete process.env.TYPESAFE_API_KEY;
  assert.equal((await automaticTaskRoute(source)).coding, null); process.env.TYPESAFE_ENABLED = "false";
  assert.equal((await automaticTaskRoute(source)).suggestion, null); process.env.TYPESAFE_ENABLED = "true"; process.env.TYPESAFE_API_KEY = "task-routing-fixture-key";
  assert.match((await automaticTaskRoute({ ...source, message: "x".repeat(12001) })).notice, /12,000/);
  assert.match((await automaticTaskRoute({ ...source, message: "界".repeat(2800) })).notice, /size limit/); assert.equal(server.requests.length, count + 2);
});

test("bounded state labels excerpts, preserves latest prompt, redacts secrets and withholds account sources", async () => {
  const { judge, server } = await setup(); judge.select = () => "stay";
  const original = bots(), many = Array.from({ length: 20 }, (_, index) => ({ ...original[index % original.length], id: index ? `role-${index}` : "spark", description: "界".repeat(200) }));
  setSetting("bot_profiles", JSON.stringify(many.map(bot => ({ ...bot, teammates: many.filter(other => other.id !== bot.id).map(other => other.id) }))));
  const message = "Create a clock app. task-routing-fixture-key"; await automaticTaskRoute({ botId: "spark", message });
  const body = server.requests[0]; assert.ok(Buffer.byteLength(JSON.stringify(body.state)) <= 8000); assert.equal(body.state.bots.length, 20);
  assert.ok(body.state.bots.some(bot => bot.description_excerpted)); assert.equal(body.state.user_request, message.replace("task-routing-fixture-key", "[REDACTED]"));
  assert.doesNotMatch(JSON.stringify(body), /task-routing-fixture-key/);
  const conv = createConversation("Account", "spark"); setSetting(`google.sources.${conv.id}`, JSON.stringify([{ accountId: "unavailable", service: "gmail" }]));
  assert.equal((await automaticTaskRoute({ botId: "spark", message, conversationId: conv.id })).coding, null); assert.equal(server.requests.length, 1);
});

test("bounded Jev and selected-model attempts plus cancellation cannot produce a route", async () => {
  const { server, temp } = await setup(() => {}); const started = Date.now(); const result = await automaticTaskRoute(source);
  assert.equal(result.coding, null); assert.match(result.notice, /time limit/);
  // Real HTTP requests hang through both phases. Jev's 2.5 seconds consume the shared 25-second
  // allowance rather than preceding another full 25 seconds for the selected model.
  const duration = Date.now() - started;
  assert.ok(duration >= 24000 && duration < 26500, `shared routing deadline took ${duration} ms`); assert.equal(server.requests.length, 2);
  const events = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const phase = events.find(event => event.event === "routing.task_phase"), decision = events.findLast(event => event.event === "routing.task_decision");
  assert.equal(phase.source, "current_model"); assert.ok(phase.jevMs >= 2400); assert.ok(phase.remainingMs < 23000);
  assert.equal(decision.reason, "routing_timeout"); assert.equal(decision.currentModelStatus, "timed_out");
  assert.equal(decision.timeoutMs, 25000); assert.ok(decision.totalMs < 26500); assert.ok(decision.currentModelMs < 24000);
  const controller = new AbortController(), pending = automaticTaskRoute(source, controller.signal); setTimeout(() => controller.abort(), 25);
  assert.equal((await pending).coding, null); assert.equal(server.requests.length, 3); await automaticTaskRoute(source, controller.signal); assert.equal(server.requests.length, 3);
});

test("Jev-off slow selected-model classification remains valid beyond eight seconds and records only timing metadata", async () => {
  const { temp, server } = await setup(async (body, response) => {
    assert.equal(body.questions, undefined);
    const state = JSON.parse(body.messages.at(-1).content);
    await new Promise(resolve => setTimeout(resolve, 8500));
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ choice: state.bots.find(bot => bot.description === description.code).code_option, clear: true }) }, finish_reason: "stop" }] }));
  });
  process.env.TYPESAFE_ENABLED = "false";
  const input = { botId: "spark", message: "Create a website. ROUTING_TIMING_PRIVATE_SENTINEL", endpoint: "test", model: "slow-model" };
  const result = await automaticTaskRoute(input);
  assert.deepEqual(result.coding, existingPair); assert.equal(server.requests.length, 1);
  const raw = readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8"), events = raw.trim().split("\n").map(line => JSON.parse(line));
  const started = events.find(event => event.event === "routing.task_started"), decision = events.findLast(event => event.event === "routing.task_decision");
  assert.equal(started.jevEnabled, false); assert.equal(decision.jevStatus, "disabled");
  assert.equal(decision.source, "current_model"); assert.equal(decision.currentModelStatus, "answered");
  assert.ok(decision.currentModelMs >= 8400); assert.ok(decision.totalMs >= decision.currentModelMs);
  assert.doesNotMatch(raw, /ROUTING_TIMING_PRIVATE_SENTINEL|Create a website|task-routing-fixture-key/);
});

test("Jev off routes compound deliverables through the selected model and preserves actual role selection", async () => {
  const { judge, server, temp } = await setup(); process.env.TYPESAFE_ENABLED = "false";
  const prompt = "Vymysli brand a grafiku pro kavárnu a vytvoř interaktivní web s WebGL.";
  judge.model = body => {
    assert.equal(body.model, "selected-model"); assert.equal(body.tools, undefined);
    const state = JSON.parse(body.messages.at(-1).content);
    assert.equal(state.user_request, prompt);
    assert.match(body.messages[0].content, /compound deliverable/i);
    const row = state.bots.find(bot => bot.description === description.code);
    return JSON.stringify({ choice: row.code_option, clear: true });
  };
  const result = await automaticTaskRoute({ botId: "spark", message: prompt, endpoint: "test", model: "selected-model" });
  assert.deepEqual(result.coding, existingPair); assert.equal(result.suggestion, null); assert.equal(listConversations().length, 0);
  assert.equal(server.requests.length, 1); assert.equal(server.requests[0].questions, undefined);
  const event = JSON.parse(readFileSync(join(temp.path, "logs", "spark-chat.log"), "utf8").trim().split("\n").at(-1));
  assert.equal(event.source, "current_model"); assert.equal(event.selectedProbability, undefined); assert.equal(event.confidence, undefined);
});

test("selected-model uncertainty, explicit stay, invalid options, permission changes and abort cannot transfer", async () => {
  const { judge, server } = await setup(); process.env.TYPESAFE_ENABLED = "false";
  const input = { botId: "spark", message: "Create a website, but do not delegate; keep it with you." };
  for (const value of [{ choice: "stay", clear: true }, { choice: "unclear", clear: false }, { choice: "code_1", clear: false },
    { choice: "code_99", clear: true }, { choice: "code_1", clear: "true" }, { choice: "code_1", clear: true, execute: true }]) {
    judge.model = () => JSON.stringify(value);
    assert.equal((await automaticTaskRoute(input)).coding, null);
  }
  const before = server.requests.length;
  const controller = new AbortController();
  judge.model = body => { controller.abort(); return JSON.stringify({ choice: JSON.parse(body.messages.at(-1).content).bots[1].code_option, clear: true }); };
  assert.equal((await automaticTaskRoute(input, controller.signal)).coding, null);
  await automaticTaskRoute(input, controller.signal); assert.equal(server.requests.length, before + 1);
  judge.model = body => {
    const selected = JSON.parse(body.messages.at(-1).content).bots.find(bot => bot.description === description.code).code_option;
    saveBot({ ...getBot("spark"), teammates: [] }); return JSON.stringify({ choice: selected, clear: true });
  };
  const changed = await automaticTaskRoute(input); assert.equal(changed.coding, null); assert.match(changed.notice, /changed/);
});

function screenFor(chat, botId) {
  globalThis.__sparkScreenPicker = { active: () => true, reset() {} };
  const id = startSharedScreen(chat.id, 'Fixture page', botId);
  updateSharedScreen(id, chat.id, 'data:image/jpeg;base64,AAAA', botId);
}
test('active screen keeps its owner and chat without routing inference; stop restores routing', async () => {
  const {server,judge}=await setup(); const chat=createConversation('Screen',source.botId);
  judge.select=body=>optionFor(body,'research'); screenFor(chat,source.botId);
  const result=await automaticTaskRoute({...source,conversationId:chat.id,message:'Muzes projit tuhle stranku?'});
  assert.equal(result.suggestion,null); assert.equal(result.coding,null); assert.match(result.notice,/Screen sharing/);
  assert.equal(server.requests.length,0);
  const other=createConversation('Other',source.botId);
  assert.equal((await automaticTaskRoute({...source,conversationId:other.id})).suggestion.bot.id,'archive');
  stopSharedScreen();
  assert.equal((await automaticTaskRoute({...source,conversationId:chat.id})).suggestion.bot.id,'archive');
});
test('screen started during routing rejects the pending specialist decision', async () => {
  const {judge}=await setup(); const chat=createConversation('Screen',source.botId);
  judge.select=body=>optionFor(body,'research'); judge.mutate=()=>screenFor(chat,source.botId);
  const result=await automaticTaskRoute({...source,conversationId:chat.id});
  assert.equal(result.suggestion,null); assert.equal(result.coding,null); assert.match(result.notice,/Screen sharing/);
});
