import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { addAttachment, addMessage, closeDb, createConversation, listMessages, listRuns } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { estimateTokens } from "../lib/prompt/assembly.ts";
import { tokenCounter } from "../lib/prompt/contextPolicy.ts";
import { CONTEXT_MARGIN_TOKENS as MARGIN } from "../lib/harness/tokenBudget.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { runChat } from "../lib/agent/llm.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { sseData } from "../lib/platform/sse.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { fakeProvider, recoveryNote, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { X_SEARCH_ENDPOINT: "test", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "4096", LLM_ENABLE_THINKING: "true", LLM_CHAT_TEMPLATE_KWARGS: "1", LLM_THINK_FIELD: "1", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  return { root: temp.path, provider };
}
function fixtureConversation() {
  const conversation = createConversation("Output recovery fixture");
  addMessage(conversation.id, "user", "Create a single HTML file with CSS and a working button. Inspect and verify the file.");
  return conversation;
}
const systemText = body => body.messages.filter(message => message.role === "system").map(message => message.content).join("\n");
const blockText = body => body.messages.filter(message => message.role === "user" && typeof message.content === "string" && message.content.startsWith("[Run context from the app")).map(message => message.content).join("\n");
const inputTokens = body => estimateTokens(body.messages) + tokenCounter().tools(body.tools ?? []);
const request = body => new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body) });
async function drain(response) { for await (const _ of sseData(response.body)) { /* Wait for the durable run. */ } }
// Large enough to count the flat 4,096 tokens: an image now counts what its size costs (lib/prompt/assembly.ts imageTokens).
const imageData = `data:image/png;base64,${(await sharp({ create: { width: 2048, height: 2048, channels: 3, background: { r: 51, g: 102, b: 153 } } }).png().toBuffer()).toString("base64")}`;
function attachImages(messageId, count) {
  for (let index = 0; index < count; index++) addAttachment(messageId, { id: `image-${index}`, kind: "image", name: `image-${index}.png`, mime: "image/png", text: "", data: imageData, note: "" });
}

test("saved 16k output uses 16k in a 32k context and carries small-write guidance from the first request", async () => {
  const { root, provider } = await setup((body, response) => reply(response, { content: "Ready to build in complete steps." }));
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 16384, contextTokens: 32768 });
  const result = await runChat(fixtureConversation().id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(result.status, "completed");
  const body = provider.requests[0];
  assert.equal(body.max_tokens, 16384, "The former context/8 cap silently reduced this to 4096");
  assert.ok(inputTokens(body) + body.max_tokens + MARGIN <= 32768, "Tool schemas, actual prompt, output and safety margin fit together");
  assert.match(systemText(body), /Response budget: 16,384 tokens/);
  assert.match(systemText(body), /serialized JSON arguments per mutation/);
  assert.match(systemText(body), /single HTML file/);
  assert.equal(harnessSettings().maxOutputTokens, 16384);
});

// In a 36k window one image leaves the full saved output and four require a reduction.
// Two images sit near the boundary: use the actual catalog/prompt size, which changes as descriptions improve.
for (const imageCount of [1, 2, 4]) test(`${imageCount} image attachment(s) reserve their actual input without changing the saved 16k output limit`, async () => {
  const { root, provider } = await setup((body, response) => {
    const images = body.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === "image_url") : []);
    assert.equal(images.length, imageCount, "All requested visual evidence reaches the model");
    const actualInput = inputTokens(body);
    assert.ok(actualInput + body.max_tokens + MARGIN <= 36864, "Actual input, output and safety margin fit");
    assert.ok(body.max_tokens <= 16384, "The effective output never exceeds the saved 16k ceiling");
    if (imageCount === 1) assert.equal(body.max_tokens, 16384, "One image leaves the full saved output");
    else if (imageCount === 4) assert.ok(body.max_tokens < 16384, "Four images require an output reduction");
    else assert.equal(body.max_tokens === 16384, actualInput + 16384 + MARGIN <= 36864,
      "Two images keep the full saved output exactly when actual input leaves room for it");
    assert.ok(body.max_tokens >= 128);
    // The head states the run's ceiling, so it stays the same for every request; a smaller limit is told in the run
    // block, rounded down to 1 KiB and never above max_tokens.
    assert.match(systemText(body), /Response budget: 16,384 tokens/);
    const limit = blockText(body).match(/Response limit: ([\d,]+) tokens/);
    assert.equal(Boolean(limit), body.max_tokens < 16384, `max_tokens ${body.max_tokens}`);
    if (limit) { const stated = Number(limit[1].replace(/,/g, "")); assert.ok(stated <= body.max_tokens && (stated % 1024 === 0 || stated < 1024)); }
    reply(response, { content: "The supplied images are visible." });
  });
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 16384, contextTokens: 36864 });
  const conversation = createConversation("Visual input budget");
  const message = addMessage(conversation.id, "user", "Compare the supplied images.");
  attachImages(message.id, imageCount);
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed"); assert.equal(provider.requests.length, 1);
  assert.equal(harnessSettings().maxOutputTokens, 16384);
});

test("the latest visual tool group fits with old history compacted and output space reserved", async () => {
  const { root, provider } = await setup((body, response) => {
    assert.ok(inputTokens(body) + body.max_tokens + MARGIN <= 32768);
    const pixels = body.messages.filter(message => Array.isArray(message.content) && message.content.some(part => part.type === "image_url"));
    assert.equal(pixels.length, 1);
    assert.equal(pixels[0].content.filter(part => part.type === "image_url").length, 4);
    assert.equal(body.messages[body.messages.indexOf(pixels[0]) - 1].role, "tool", "Visual evidence stays after its complete call/result group");
    assert.ok(body.max_tokens < 16384 && body.max_tokens >= 128);
    reply(response, { content: "Reviewed the four supplied tool images." });
  });
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 16384, contextTokens: 32768 });
  const conversation = createConversation("Visual tool budget");
  addMessage(conversation.id, "user", "Earlier discussion " + "long history ".repeat(4000));
  addMessage(conversation.id, "assistant", "The earlier discussion is complete.");
  addMessage(conversation.id, "user", "Compare these four screenshots.");
  addMessage(conversation.id, "assistant", "", { toolCalls: JSON.stringify([{ id: "visual-call", type: "function", function: { name: "view_image", arguments: "{}" } }]) });
  const result = addMessage(conversation.id, "tool", JSON.stringify({ evidence: "Four image views" }), { toolCallId: "visual-call", name: "view_image", state: "done" });
  attachImages(result.id, 4);
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed"); assert.equal(provider.requests.length, 1);
  assert.equal(harnessSettings().maxOutputTokens, 16384);
});

// Terminal-Bench, 2026-12-20: GLM-5.3-Flash behind vLLM on the owner's server. Measured there (the brief's table): the
// switch alone and reasoning_effort "none" are ignored, and "low" gives no thinking tokens. Three runs spent a whole
// response on reasoning, the one recovery switched thinking off, the server thought another whole response, and the run
// ended budget_exhausted after two requests and no tool call. This server answers as that one was measured.
const thinksUnlessLow = (body, response) => body.reasoning_effort === "low"
  ? reply(response, { content: "The function is written." }) : reply(response, { thinking: "Considering the task at length. ".repeat(30), finish: "length" });
const thinkingSent = body => [body.chat_template_kwargs?.enable_thinking, body.think, body.reasoning_effort];

test("on an OpenAI-compatible connection the recovery reaches a server that goes on thinking with the switch off", async () => {
  const { root, provider } = await setup(thinksUnlessLow);
  const conversation = createConversation("Recovery on a server that ignores the switch");
  addMessage(conversation.id, "user", "Write a Python function that checks whether a number is prime.");
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "glm-5.3-flash", workspace: root });
  // The first request thinks as the connection is set (Auto); the recovery switches thinking off; the server thinks all
  // the same, so that request is ended at its first thought and asked once more with the lowest effort beside the switch.
  assert.deepEqual(provider.requests.map(thinkingSent), [[true, true, undefined], [false, false, undefined], [false, false, "low"]]);
  assert.equal(outcome.status, "completed", outcome.reason);
  assert.equal(listMessages(conversation.id).filter(message => message.name === "recover_output").length, 1, "one recovery, as before");
  assert.equal(listMessages(conversation.id).at(-1).content, "The function is written.");
});

test("on an Ollama-type connection the recovery lowers the effort, which that server honours", async () => {
  // The owner's app has the same server as an "ollama" connection with the address ending in /v1 and no Ollama behind
  // it: /api/show answers 404 (the fake provider's metadata), so the levels are the built-in ones of glm-5.3-flash.
  const { root, provider } = await setup(thinksUnlessLow);
  process.env.LLM_TEST_TYPE = "ollama";
  const conversation = createConversation("Recovery on an Ollama-type connection");
  addMessage(conversation.id, "user", "Write a Python function that checks whether a number is prime.");
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "glm-5.3-flash", workspace: root });
  assert.deepEqual(provider.requests.map(thinkingSent), [[undefined, undefined, "high"], [undefined, undefined, "low"]]);
  assert.equal(outcome.status, "completed", outcome.reason);
});

test("local llama.cpp recovery disables thinking and finishes a single HTML file through complete small edits", async () => {
  const skeleton = '<!doctype html>\n<title>Counter</title>\n<style>/* styles */</style>\n<button id="counter">0</button>\n<script>/* behavior */</script>\n';
  const css = 'button { padding: 1rem; color: navy; }';
  const script = 'const button = document.getElementById("counter"); button.onclick = () => { button.textContent = String(Number(button.textContent) + 1); };';
  let file;
  const { root, provider } = await setup((body, response, count) => {
    assert.equal(body.max_tokens, 4096);
    assert.match(systemText(body), /Response budget: 4,096 tokens/);
    assert.equal(body.chat_template_kwargs.enable_thinking, count === 1);
    assert.equal(body.think, count === 1);
    if (count === 1) return reply(response, { thinking: "Planning the application without writing it.", finish: "length" });
    if (count === 2) return reply(response, { calls: [{ name: "list_files", args: { path: ".", depth: 1 } }] });
    if (count === 3) return reply(response, { calls: [{ name: "write_file", args: { path: "counter.html", content: skeleton, expected_hash: "" } }] });
    const last = body.messages.filter(message => message.role === "tool").at(-1);
    const saved = JSON.parse(last.content);
    if (count === 4 || count === 5) {
      assert.equal(saved.verified, true);
      assert.match(saved.sha256, /^[a-f0-9]{64}$/);
      assert.ok(existsSync(file), "Each complete mutation has reached disk before the next request");
      return reply(response, { calls: [{ name: "edit_file", args: { path: "counter.html", expected_hash: saved.sha256,
        old_text: count === 4 ? "/* styles */" : "/* behavior */", new_text: count === 4 ? css : script } }] });
    }
    if (count === 6) return reply(response, { calls: [{ name: "read_file", args: { path: "counter.html" } }] });
    assert.match(saved.content, /button.onclick/); assert.match(saved.content, /color: navy/);
    reply(response, { content: "Created and read back counter.html with inline CSS and its button handler." });
  });
  file = join(root, "counter.html");
  const conversation = fixtureConversation();
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed");
  assert.equal(readFileSync(file, "utf8"), skeleton.replace("/* styles */", css).replace("/* behavior */", script));
  assert.equal(provider.requests.length, 7);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_output").length, 1);
  assert.equal(outcome.stats.completionTokens, 140, "The exhausted attempt remains in the usage total");
  assert.equal(harnessSettings().maxOutputTokens, 4096);
  assert.equal(process.env.LLM_ENABLE_THINKING, "true", "Recovery never changes saved or environment preferences");
});

test("a second cutoff stays bounded and discards even valid-looking file arguments", async () => {
  const { root, provider } = await setup((body, response, count) => {
    if (count === 1) return reply(response, { thinking: "Too much planning.", finish: "length" });
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    reply(response, { calls: [{ name: "write_file", args: { path: "unsafe.html", content: "Apparently complete but cut off by the provider", expected_hash: "" } }], finish: "length" });
  });
  const conversation = fixtureConversation();
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "budget_exhausted");
  assert.match(outcome.reason, /No partial tool call was executed/);
  assert.match(outcome.reason, /One automatic recovery/);
  assert.equal(provider.requests.length, 2);
  assert.equal(existsSync(join(root, "unsafe.html")), false);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_output").length, 1);
  assert.equal(listMessages(conversation.id).some(row => row.name === "write_file"), false);
});

test("Continue disables local thinking after a truncated write but an unrelated fresh run restores the preference", async () => {
  let mode = "cutoff";
  const { root, provider } = await setup((body, response) => {
    assert.equal(body.max_tokens, 4096);
    if (mode === "cutoff") return reply(response, { calls: [{ name: "write_file", args: '{"path":"resume.html","content":"truncated' }], finish: "length" });
    assert.equal(body.chat_template_kwargs.enable_thinking, mode === "fresh");
    assert.equal(body.think, mode === "fresh");
    if (mode === "resume" && !body.messages.some(message => message.role === "tool" && message.name === "write_file")) {
      // A Continue after a cutoff gets the recovery hint in its run block, not in the head or a system message.
      assert.match(blockText(body), /No incomplete tool call was executed/);
      assert.doesNotMatch(systemText(body), /No incomplete tool call was executed/);
      return reply(response, { calls: [{ name: "write_file", args: { path: "resume.html", content: "<!doctype html><title>Resumed</title>", expected_hash: "" } }] });
    }
    reply(response, { content: "Done." });
  });
  const conversation = createConversation("Continue fixture");
  const input = { conversationId: conversation.id, endpoint: "test", model: "test-model", message: { content: "Create the HTML file." } };
  await drain(await chat(request(input)));
  assert.equal(listRuns(conversation.id).at(-1).status, "budget_exhausted");
  assert.equal(existsSync(join(root, "resume.html")), false);
  mode = "resume";
  await drain(await chat(request({ ...input, resume: true, message: { content: "Continue." } })));
  assert.equal(listRuns(conversation.id).at(-1).status, "completed");
  assert.equal(readFileSync(join(root, "resume.html"), "utf8"), "<!doctype html><title>Resumed</title>");
  mode = "fresh";
  await runChat(fixtureConversation().id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(provider.requests.length, 6, "the first run uses two distinct recoveries, then stops after another cutoff");
  assert.equal(harnessSettings().maxOutputTokens, 4096);
});

// In a 26k window the half-window rule binds at 13,312; this fixture's actual input leaves room for that output.
test("a provider-reported smaller context recomputes the effective budget and matching prompt without changing settings", async () => {
  const { root, provider } = await setup((body, response, count) => {
    if (count === 1) { response.writeHead(400); return response.end("maximum context length is 26624 tokens"); }
    assert.equal(body.max_tokens, 13312);
    assert.match(systemText(body), /Response budget: 13,312 tokens/);
    assert.doesNotMatch(systemText(body), /Response budget: 16,384 tokens/);
    assert.ok(inputTokens(body) + body.max_tokens + MARGIN <= 26624);
    reply(response, { content: "Fits the server's actual context window." });
  });
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 16384, contextTokens: 32768 });
  const outcome = await runChat(fixtureConversation().id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed");
  assert.deepEqual(provider.requests.map(body => body.max_tokens), [16384, 13312]);
  assert.equal(harnessSettings().maxOutputTokens, 16384);
});

test("handoff recomputes the target output budget and preserves an active recovery strategy", async () => {
  const { root, provider } = await setup((_body, response, count) => count === 1
    ? reply(response, { thinking: "Planning too long.", finish: "length" })
    : reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "The engineer should finish this." } }] }));
  const teammate = await fakeProvider((body, response) => {
    assert.equal(body.max_tokens, 16384, "The teammate's larger context restores the user's configured output budget");
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.match(systemText(body), /Response budget: 16,384 tokens/);
    reply(response, { content: "The target model can continue with complete small edits." });
  });
  cleanup.push(() => teammate.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,teammate", LLM_TEST_CONTEXT_TOKENS: "26624", LLM_TEAMMATE_URL: teammate.url, LLM_TEAMMATE_TYPE: "openai" });
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 16384, contextTokens: 32768 });
  saveBot({ ...getBot(), teammates: ["coder"], handoffs: true });
  saveBot({ ...getBot("coder"), endpoint: "teammate", model: "coder-model" });
  const conversation = fixtureConversation();
  const entry = beginRun(conversation.id, root, "test", "test-model");
  cleanup.push(() => entry.dispose());
  const work = runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root, runId: entry.run.id, signal: entry.controller.signal });
  const deadline = Date.now() + 5000;
  while (!pendingApprovals(conversation.id).length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  const approval = pendingApprovals(conversation.id)[0];
  assert.ok(approval, "The real model transfer waits for user confirmation");
  decideApproval(approval.id, entry.run.id, true);
  const outcome = await work;
  assert.equal(outcome.status, "completed");
  assert.deepEqual(provider.requests.map(body => body.max_tokens), [13312, 13312], "The source's 26k window binds at half; the teammate's 32k restores 16k.");
  assert.equal(teammate.requests.length, 1);
  assert.equal(harnessSettings().maxOutputTokens, 16384);
});

// 2026-09-24: glm-5.3-flash on Ollama cloud spent a whole 16k response on one large write_file and the run ended after that single request.
test("a cut-off file write is not executed but recovered: the model is told what was cut and builds the file in smaller steps", async () => {
  const { root, provider } = await setup((body, response, count) => {
    if (count === 1) return reply(response, { content: "Writing the whole site now.", calls: [{ name: "write_file", args: '{"path":"site.html","content":"<!doctype html><html><body>' + "x".repeat(900) }], finish: "length" });
    if (count === 2) {
      const recovery = recoveryNote(body.messages, "recover_output");
      assert.equal(body.messages.some(message => message.role === "tool"), false, "the record is a note, not a tool result");
      assert.match(recovery, /The write_file call was cut off at the 4,096-token response limit after [\d,]+ characters and was not executed/);
      assert.match(recovery, /create a small working file first/);
      return reply(response, { calls: [{ name: "write_file", args: { path: "site.html", content: "<!doctype html><title>Site</title>", expected_hash: "" } }] });
    }
    reply(response, { content: "Created site.html as a small working page." });
  });
  const conversation = fixtureConversation();
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed", outcome.reason);
  assert.equal(provider.requests.length, 3);
  assert.equal(readFileSync(join(root, "site.html"), "utf8"), "<!doctype html><title>Site</title>", "only the complete second write reached disk");
  assert.equal(listMessages(conversation.id).filter(row => row.name === "write_file").length, 1);
});

test("a long answer cut off mid-text continues where it stopped, with the partial text kept", async () => {
  const { root, provider } = await setup((body, response, count) => {
    if (count === 1) return reply(response, { content: "Kapitola 1: úvod. Kapitola 2: postup", finish: "length" });
    const history = body.messages.filter(message => message.role !== "system");
    const partial = history.find(message => message.role === "assistant" && message.content === "Kapitola 1: úvod. Kapitola 2: postup");
    assert.ok(partial, "the cut-off text stays in the history");
    assert.match(history.at(-1).content, /Continue exactly where it stopped, without repeating/);
    reply(response, { content: " a závěr." });
  });
  const conversation = fixtureConversation();
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "completed", outcome.reason); assert.equal(provider.requests.length, 2);
  assert.match(listMessages(conversation.id).find(row => row.name === "recover_output").detail, /The answer was cut off at the 4,096-token response limit/);
});

test("a later progress episode gets its own output recovery; repeated unchanged results do not renew it", async () => {
  const { root, provider } = await setup((body, response, count) => {
    if (count === 1 || count === 3 || count === 5 || count === 7) return reply(response, { thinking: "Too much planning.", finish: "length" });
    reply(response, { calls: [{ name: "list_files", args: {} }] });
  });
  const conversation = fixtureConversation();
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: root });
  assert.equal(outcome.status, "budget_exhausted");
  assert.match(outcome.reason, /2 automatic recoveries were already attempted/);
  assert.equal(listMessages(conversation.id).filter(row => row.name === "recover_output").length, 3);
  assert.equal(provider.requests.length, 7);
});
