import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, closeDb, createConversation } from "../lib/storage/db.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  return { root: temp.path, cfg: { endpoint: resolveEndpoint("test"), model: "fixture", maxTokens: 1024, contextTokens: 32768, temperature: 0, enableThinking: false } };
}

/** A user turn carrying a document big enough that the window cannot hold two of them. */
function attached(conversationId, text, question) {
  const message = addMessage(conversationId, "user", question);
  addAttachment(message.id, { id: `doc-${message.id}`, name: "page.html", mime: "text/plain", kind: "document", text, data: "", note: "" });
  addMessage(conversationId, "assistant", "Looked at it.");
  return message;
}

/** Lines per page: enough that a 32k window cannot hold two of them beside the head and the tools. */
const PAGE_LINES = 1200;
const page = marker => `${marker}-OPENING\n${`${marker} detailed page content that costs tokens to read. `.repeat(PAGE_LINES)}\n${marker}-CLOSING`;

test("an older attachment is excerpted to make room instead of taking its turn with it", async () => {
  // Reported: a 350 kB page became about 126,000 tokens and was re-inlined in full into every later request of the
  // conversation. Compaction's only lever on that turn was to drop it whole - the user's question with it.
  const { root, cfg } = setup();
  const conversation = createConversation("Two attachments");
  attached(conversation.id, page("FIRST"), "Check this first page.");
  attached(conversation.id, page("SECOND"), "Now check this second page.");
  const prepared = await prepareMessages(conversation.id, 1, cfg, root);
  const wire = JSON.stringify(prepared.messages);

  // The newest turn's attachment is whole: that is the request being answered.
  assert.match(wire, /SECOND-OPENING/);
  assert.match(wire, /SECOND-CLOSING/);
  // The earlier one survives as an excerpt with its question, rather than vanishing.
  assert.match(wire, /Check this first page\./, "the earlier question is still there");
  assert.match(wire, /shown as an excerpt to make room/);
  assert.match(wire, /history_recall has this message in full/);
  // Each page's body names itself, so the two can be told apart in one wire. The excerpt keeps a head and a tail;
  // the whole page is PAGE_LINES lines.
  const lines = marker => wire.split(`${marker} detailed page content`).length - 1;
  assert.equal(lines("SECOND"), PAGE_LINES, "the newest page is carried whole");
  assert.ok(lines("FIRST") > 0 && lines("FIRST") < 120, `the earlier page is an excerpt, not all ${PAGE_LINES} lines: ${lines("FIRST")}`);
  const reminders = prepared.messages.filter(message => typeof message.content === "string" && message.content.startsWith("Human conversation instructions"));
  assert.ok(reminders.length > 0, "The compacted-out human question survives independently of its old document");
  for (const reminder of reminders) {
    assert.match(reminder.content, /Check this first page\./);
    assert.match(reminder.content, /attached document source: page.html/);
    assert.match(reminder.content, /history_recall query/);
    assert.doesNotMatch(reminder.content, /FIRST detailed page content|SECOND detailed page content/,
      "Instruction preservation must not duplicate packed old document evidence or the current document");
  }
});

test("the request being answered is never shortened, even when the window is impossible", async () => {
  // A kept unit is still packed by the forced pass when nothing else fits, so withholding pack from the newest
  // user message is what keeps this true. Caught by tests/final-context-budget.test.mjs when it was not.
  const { root, cfg } = setup();
  const conversation = createConversation("One huge attachment");
  attached(conversation.id, page("ONLY"), "Summarize this.");
  const prepared = await prepareMessages(conversation.id, 1, cfg, root);
  const wire = JSON.stringify(prepared.messages);
  assert.match(wire, /ONLY-OPENING/);
  assert.match(wire, /ONLY-CLOSING/);
  assert.doesNotMatch(wire, /shown as an excerpt to make room/, "the newest attachment is whole or the request fails");
});

test("a small attachment is left exactly as it was", async () => {
  // Most attachments are ordinary; nothing about them should change, and an existing prompt prefix must not move.
  const { root, cfg } = setup();
  const conversation = createConversation("Small attachments");
  attached(conversation.id, "a short note\nwith two lines", "Look at this.");
  attached(conversation.id, "another short note", "And this.");
  const wire = JSON.stringify((await prepareMessages(conversation.id, 1, cfg, root)).messages);
  assert.match(wire, /a short note/);
  assert.match(wire, /another short note/);
  assert.doesNotMatch(wire, /shown as an excerpt to make room/);
});

test("an older turn names its pictures instead of carrying them", async () => {
  // One generated image is tens of megabytes of base64, re-sent on every request of the conversation. The
  // alternative was never "keep the picture": it was dropping the turn, question and all.
  const { root, cfg } = setup();
  const conversation = createConversation("Pictures");
  const first = addMessage(conversation.id, "user", "Look at this picture.");
  addAttachment(first.id, { id: "pic-first", name: "first.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${"A".repeat(60_000)}`, note: "" });
  addMessage(conversation.id, "assistant", "Seen it.");
  attached(conversation.id, page("LATER"), "Now read this page.");

  const wire = JSON.stringify((await prepareMessages(conversation.id, 1, cfg, root)).messages);
  assert.match(wire, /Look at this picture\./, "the earlier question survives");
  assert.match(wire, /first\.png/, "and its picture is still named");
  assert.match(wire, /pixels were left out to make room/);
  assert.ok(!wire.includes("A".repeat(1000)), "but the pixels are not carried");
  assert.match(wire, /view_image can open it again/, "and there is a way back to it");
});

test("the newest turn keeps its picture", async () => {
  const { root, cfg } = setup();
  const conversation = createConversation("One picture");
  const only = addMessage(conversation.id, "user", "What is in this picture?");
  addAttachment(only.id, { id: "pic-only", name: "only.png", mime: "image/png", kind: "image", text: "", data: `data:image/png;base64,${"B".repeat(60_000)}`, note: "" });
  const wire = JSON.stringify((await prepareMessages(conversation.id, 1, cfg, root)).messages);
  assert.ok(wire.includes("B".repeat(1000)), "the request being answered keeps its pixels");
  assert.doesNotMatch(wire, /pixels were left out/);
});

test("a packed turn stays packed through a compaction step", async () => {
  // The whole of it. compact() rebuilds the selection from stored rows, and the plan's packing is not in those
  // rows - a tool unit survives only because its packing is recorded in the database. Without carrying the plan's
  // packs across that rebuild, the step quietly returned the attachment in full and the request stopped fitting:
  // "Compacted context still exceeds its budget", three images' worth of 4,096 tokens over.
  const { root, cfg } = setup();
  const conversation = createConversation("Compaction");
  for (const marker of ["ONE", "TWO", "THREE"]) attached(conversation.id, page(marker), `Read ${marker}.`);
  const prepared = await prepareMessages(conversation.id, 1, cfg, root);
  const wire = JSON.stringify(prepared.messages);
  assert.match(wire, /THREE-OPENING/, "the newest is whole");
  assert.match(wire, /shown as an excerpt to make room/, "and an earlier one is packed, after the step as before it");
  assert.ok(prepared.estimatedTokens < 32768, `and the result fits: ${prepared.estimatedTokens}`);
});
