import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { deepEqual, keepIfEqual } from "../lib/platform/deepEqual.ts";
import { newTurn, reconcileTurns } from "../lib/client/chatTurns.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";
import { botConversationTurns } from "../lib/team/botConversationView.ts";
import { markdownCache, renderMarkdown } from "../lib/client/markdownRender.ts";

/*
 * A long chat stays smooth only if unchanged data keeps its identity: the memoised turns in app/page.tsx skip a
 * render when their props are the same objects, and one render of 40 long markdown turns costs about 0.4 s.
 */
const spark = { id: "spark", name: "Spark", avatar: "S", color: "#000" }, coder = { id: "coder", name: "Mia", avatar: "M", color: "#111" };
const conversation = { id: "c1", bot_id: "spark", title: "Chat", model: "m", endpoint: "test", created: 1, updated: 2 };
const run = (id, status = "completed", receipt = "") => ({ id, conversation_id: "c1", status, workspace: "C:\\ws", endpoint: "test", model: "m", started: 1, ended: status === "running" ? null : 2, error: "", stats: "", receipt });
const snapshot = (runs = []) => ({ conversation: { ...conversation }, messages: [], runs, plan: [{ step: "Read", status: "completed" }], contract: null });
const turn = (id, question, reply, extra = {}) => ({ ...newTurn(id, question, []), reply, responses: [{ id: `${id}-a`, bot: spark, content: reply, thinking: "" }], done: true, ...extra });
// A fresh parse of the same data: equal, but no object is shared.
const copy = value => JSON.parse(JSON.stringify(value));

test("deepEqual compares JSON-shaped data by value and treats a missing key like undefined", () => {
  assert.ok(deepEqual({ a: [1, { b: "x" }], c: undefined }, { a: [1, { b: "x" }] }));
  assert.ok(!deepEqual({ a: [1, 2] }, { a: [1, 2, 3] }));
  assert.ok(!deepEqual({ a: { b: 1 } }, { a: { b: 2 } }));
  assert.ok(!deepEqual([], {}));
  assert.ok(!deepEqual(null, {}));
  const previous = [{ id: "1", title: "Chat" }];
  assert.equal(keepIfEqual(previous, copy(previous)), previous, "An identical poll keeps the previous array, so React sees no change.");
  const changed = [{ id: "1", title: "Renamed" }];
  assert.equal(keepIfEqual(previous, changed), changed);
});

test("reconcileTurns shares every unchanged turn, keeps ids at the same position and returns the same array when nothing changed", () => {
  const previous = [turn("turn-0", "First", "One"), turn("turn-live", "Second", "Two", { run: run("r1") })];
  const fromServer = copy(previous); fromServer[1].id = "turn-1";
  assert.equal(reconcileTurns(previous, fromServer), previous, "Same content, new ids from the server: nothing to render.");

  const receiptChanged = copy(fromServer); receiptChanged[1].run.receipt = "{\"changes\":[]}";
  const reconciled = reconcileTurns(previous, receiptChanged);
  assert.notEqual(reconciled, previous);
  assert.equal(reconciled[0], previous[0], "The untouched turn keeps its object.");
  assert.notEqual(reconciled[1], previous[1], "A changed receipt still produces a new object.");
  assert.equal(reconciled[1].id, "turn-live", "The live turn keeps its key, so it does not remount when the run ends.");
  assert.equal(reconciled[1].run.receipt, "{\"changes\":[]}");

  const grown = [...copy(fromServer), turn("turn-2", "Third", "Three")];
  const withNew = reconcileTurns(previous, grown);
  assert.deepEqual(withNew.slice(0, 2), previous); assert.equal(withNew[0], previous[0]); assert.equal(withNew[1], previous[1]);
  assert.equal(withNew[2].id, "turn-2");

  const replaced = [turn("turn-0", "Another question", "One"), ...copy(fromServer).slice(1)];
  assert.equal(reconcileTurns(previous, replaced)[0].id, "turn-0");
  assert.notEqual(reconcileTurns(previous, replaced)[0], previous[0], "A different question at the same position is a different turn.");
});

test("an unchanged poll returns the same state, and recovery after a run keeps the live turn's id", () => {
  const live = { ...EMPTY_CHAT_VIEW, panel: { ...EMPTY_CHAT_VIEW.panel, open: true, runId: "r1" }, running: true, runId: "r1", openedConversation: conversation, plan: [{ step: "Read", status: "completed" }], turns: [turn("turn-0", "First", "One"), turn("turn-99", "Second", "Two")] };
  const same = copy(live.turns); same[1].id = "turn-1";
  assert.equal(chatViewReducer(live, { type: "polled", snapshot: snapshot([run("r1", "running")]), turns: same }), live, "Nothing new: the page does not render.");
  const moved = copy(same); moved[1].reply = "Two, continued"; moved[1].responses[0].content = "Two, continued";
  const polled = chatViewReducer(live, { type: "polled", snapshot: snapshot([run("r1", "running")]), turns: moved });
  assert.equal(polled.turns[0], live.turns[0]); assert.equal(polled.turns[1].reply, "Two, continued"); assert.equal(polled.turns[1].id, "turn-99");
  assert.equal(polled.openedConversation, live.openedConversation, "An equal conversation keeps its object.");
  const recovered = chatViewReducer(live, { type: "recovered", snapshot: snapshot([run("r1")]), turns: same });
  assert.equal(recovered.turns, live.turns, "Recovery with the same content shares the whole list.");
  assert.equal(recovered.running, false);
});

test("a bot's view of a handoff chat returns the same turn objects on every call until a source turn changes", () => {
  const handoff = { from: spark, to: coder, reason: "Code" };
  const turns = [
    { ...newTurn("t0", "Plan it", []), stages: [], responses: [{ id: "a", bot: spark, content: "Handing over", thinking: "", handoff }, { id: "b", bot: coder, content: "On it", thinking: "" }] },
    { ...newTurn("t1", "Next", []), stages: [{ id: "s", botId: "coder", label: "Write", state: "done" }], responses: [{ id: "c", bot: coder, content: "Done", thinking: "" }] },
  ];
  const first = botConversationTurns(turns, "coder", "coder"), again = botConversationTurns(turns, "coder", "coder");
  assert.equal(first.length, 2); assert.equal(first[0], again[0]); assert.equal(first[1], again[1]);
  assert.deepEqual(first[0].responses.map(part => part.id), ["b"], "The takeover turn still starts after the handoff.");
  assert.notEqual(botConversationTurns(turns, "spark", "coder")[0], first[0], "Another bot gets its own view.");
  const changed = [turns[0], { ...turns[1], responses: [{ id: "c", bot: coder, content: "Done and tested", thinking: "" }] }];
  const next = botConversationTurns(changed, "coder", "coder");
  assert.equal(next[0], first[0]); assert.notEqual(next[1], first[1]); assert.equal(next[1].reply, "Done and tested");
});

const SAMPLE = `# Plan

Some **bold** text, a [link](https://example.com) and \`inline code\`.

| Step | State |
| --- | --- |
| Read | done |

\`\`\`ts
export const answer: number = 42;
function hello(name: string) { return \`hi \${name}\`; }
\`\`\`

\`\`\`python
def main():
    print("ok")
\`\`\`

\`\`\`
plain untagged block
\`\`\`

\`\`\`nosuchlanguage
kept as text
\`\`\`
`;

test("the shared markdown pipeline renders exactly what react-markdown with remark-gfm and rehype-highlight renders", () => {
  const stock = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeHighlight], children: SAMPLE }));
  const shared = renderToStaticMarkup(renderMarkdown(SAMPLE, {}));
  assert.equal(shared, stock);
  assert.match(shared, /class="hljs language-ts"/); assert.match(shared, /<table>/);
  assert.equal(renderToStaticMarkup(renderMarkdown(SAMPLE, {})), stock, "Reusing the one highlight.js instance gives the same result again.");
});

test("the finished-reply cache returns the same tree for the same text and stays within its character limit", () => {
  const cache = markdownCache({}, 100);
  const tree = cache.get("Hello **there**");
  assert.equal(cache.get("Hello **there**"), tree, "A remounted reply is not parsed again.");
  for (let index = 0; index < 20; index++) cache.get(`Reply number ${index} with some words`);
  assert.ok(cache.chars <= 100, `cached ${cache.chars} characters`);
  assert.notEqual(cache.get("Hello **there**"), tree, "The least recently used entry was evicted.");
  const long = "x".repeat(150);
  cache.get(long);
  assert.ok(cache.chars <= 100, "Text longer than the whole limit is rendered but not cached.");
});

// Live ABYSS run, 2026-11-10: a local worker's closing turn (no tools offered) wrote "<tool_call> <function=update_plan>
// ..." as text, and the chat showed the raw markup as if it were the answer. It ran nothing: the view folds it away.
test("a tool call written as text is folded out of the reply and labelled as not run; the stored text is unchanged", async () => {
  const { foldTextToolCalls, TEXT_TOOL_CALL_LANGUAGE } = await import("../lib/client/markdownRender.ts");
  const reply = "Let me update the plan and hand back.\n\n<tool_call> <function=update_plan> <parameter=notes> Fixed ```x``` </parameter> </function> </tool_call>";
  const folded = foldTextToolCalls(reply);
  assert.match(folded, /^Let me update the plan and hand back\./);
  assert.match(folded, new RegExp("\n````" + TEXT_TOOL_CALL_LANGUAGE + "\n<tool_call>"), "the fence is longer than any backtick run inside the call");
  const html = renderToStaticMarkup(renderMarkdown(reply, { pre: ({ children }) => createElement("details", null, children) }));
  assert.match(html, /<details><code class="[^"]*language-text-tool-call">/);
  assert.doesNotMatch(html.split("<details>")[0], /tool_call/, "the prose before it no longer shows the markup");
  assert.equal(foldTextToolCalls("Plain answer with no call."), "Plain answer with no call.");
  assert.match(foldTextToolCalls("Done.\n<tool_call>\n{\"name\": \"update_plan\""), /```text-tool-call\n<tool_call>\n\{"name": "update_plan"\n```/, "an unclosed call is folded too");
});
