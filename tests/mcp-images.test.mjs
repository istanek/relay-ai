import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { tempWorkspace } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { callMcpTool, disconnectMcp, saveMcpServer } from "../lib/integrations/mcpServers.ts";
import { loopbackImageUrl } from "../lib/integrations/mcpImages.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  await disconnectMcp(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of ["sparkMcpSessions", "sparkMcpConnecting", "sparkMcpOpening", "sparkMcpErrors", "sparkMcpGenerations", "sparkMcpControllers"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
async function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); cleanups.push(() => closeDb());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", SPARK_MCP_HIDDEN: "*" });
  await saveMcpServer({ id: "content", name: "Content", enabled: true, transport: "stdio", command: "node",
    args: [resolve("tests/fixtures/mcp-content-server.mjs")], cwd: temp.path }, true);
  return temp.path;
}
const emit = (content, root) => callMcpTool("content", "emit", JSON.stringify({ content }), undefined, root);
const png = async (colour = "#1144cc") => sharp({ create: { width: 4, height: 4, channels: 3, background: colour } }).png().toBuffer();

/** A local server standing in for ComfyUI's /view, and for anything else a result might point at. */
async function serve(handler) {
  const server = createServer(handler);
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => new Promise(done => { server.closeAllConnections(); server.close(done); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test("an image block becomes a file in the workspace, and no base64 reaches the model", async () => {
  const root = await setup();
  const bytes = await png();
  const { output, pictures } = await emit([{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }], root);
  assert.equal(pictures.length, 1);
  assert.match(pictures[0].path, /^images[\/\\]generated-[0-9a-f-]+\.png$/, pictures[0].path);
  assert.deepEqual(readFileSync(join(root, pictures[0].path)), bytes, "byte for byte");
  assert.equal(output.content[0].path, pictures[0].path, "the model is told where it is");
  assert.ok(!JSON.stringify(output).includes(bytes.toString("base64")), "and not what is in it");
  assert.equal(output.pictures[0].sha256, pictures[0].sha256);
});

test("a loopback address in the text is fetched and saved", async () => {
  const root = await setup();
  const bytes = await png("#cc4411");
  // What hh-mcp-comfyui returns: a line with ComfyUI's /view address and nothing else.
  const base = await serve((request, response) => {
    if (!request.url.startsWith("/view")) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": "image/png" }).end(bytes);
  });
  const { output, pictures } = await emit([{ type: "text", text: `${base}/view?filename=tesla_00001_.png&type=output` }], root);
  assert.equal(pictures.length, 1);
  assert.deepEqual(readFileSync(join(root, pictures[0].path)), bytes);
  assert.equal(output.pictures[0].path, pictures[0].path);
  assert.match(output.content[0].text, /\/view\?filename=/, "the address stays in the text it came in");
});

test("an address off this machine is left alone", async () => {
  const root = await setup();
  const { output, pictures } = await emit([{ type: "text", text: "https://example.org/render.png" }], root);
  assert.deepEqual(pictures, []);
  assert.ok(!output.pictures, "nothing claimed");
  assert.ok(!output.pictureFailures, "and nothing attempted, so nothing failed");
});

test("a loopback address that is not an image is reported, not saved", async () => {
  const root = await setup();
  const base = await serve((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<html>queue</html>"));
  const { output, pictures } = await emit([{ type: "text", text: `${base}/queue` }], root);
  assert.deepEqual(pictures, []);
  assert.match(output.pictureFailures[0], /answered with text\/html/);
});

test("a result with no workspace keeps the old behaviour", async () => {
  await setup();
  const bytes = await png();
  const { output, pictures } = await emit([{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }], undefined);
  assert.deepEqual(pictures, []);
  assert.equal(output.content[0].note, "Binary content omitted from text context.");
  assert.ok(!output.content[0].path);
});

test("one result cannot fill the workspace", async () => {
  const root = await setup();
  const bytes = await png();
  const base = await serve((_request, response) => response.writeHead(200, { "content-type": "image/png" }).end(bytes));
  const links = Array.from({ length: 7 }, (_, i) => ({ type: "text", text: `${base}/view?filename=${i}.png` }));
  const { pictures } = await emit(links, root);
  assert.equal(pictures.length, 4, "at most four from one call");
});

test("loopbackImageUrl admits this machine and nothing else", () => {
  for (const good of ["http://127.0.0.1:8188/view?x=1", "http://localhost:3000/a.png", "https://127.0.0.5/a.png", "http://[::1]:8188/a.png"])
    assert.ok(loopbackImageUrl(good), good);
  for (const bad of ["https://example.org/a.png", "http://10.0.0.5:8188/a.png", "http://user:pass@127.0.0.1/a.png", "file:///C:/a.png", "not a url", "http://127.0.0.1.example.org/a.png"])
    assert.equal(loopbackImageUrl(bad), null, bad);
});

test("the saved file is a real image, whatever the server's header said", async () => {
  const root = await setup();
  const base = await serve((_request, response) => response.writeHead(200, { "content-type": "image/png" }).end("not a png at all"));
  const { output, pictures } = await emit([{ type: "text", text: `${base}/view?filename=lie.png` }], root);
  assert.deepEqual(pictures, []);
  assert.ok(output.pictureFailures.length === 1, JSON.stringify(output.pictureFailures));
  assert.ok(!existsSync(join(root, "images")), "nothing is written for bytes that are not an image");
});

test("the run receipt lists an MCP picture among the file changes, once each", async () => {
  const root = await setup();
  const bytes = await png("#22aa66");
  const conversation = createConversation("ComfyUI"), entry = beginRun(conversation.id, root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "completed"); entry.dispose(); });
  const { output } = await emit([{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }], root);
  // The same result recorded twice is the same file: a run that polled does not list it twice.
  for (const _ of [0, 1]) addMessage(conversation.id, "tool", JSON.stringify(output), { name: "mcp_call", runId: entry.run.id, toolCallId: "call" });
  assert.deepEqual(buildReceipt(entry.run.id).changes,
    [{ path: output.pictures[0].path, sha256: output.pictures[0].sha256, operation: "mcp_call" }]);
});

test("a picture the run only looked at is recorded as viewed, not as a change", async () => {
  const root = await setup();
  const conversation = createConversation("Wallpaper"), entry = beginRun(conversation.id, root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "completed"); entry.dispose(); });
  const viewed = { path: "images/rtx-spark-4k-wallpaper.png", name: "rtx-spark-4k-wallpaper.png", mime: "image/png",
    imageMime: "image/webp", width: 3840, height: 2160, sha256: "a".repeat(64), evidence: "Image pixels attached separately to this tool result." };
  for (const _ of [0, 1]) addMessage(conversation.id, "tool", JSON.stringify(viewed), { name: "view_image", runId: entry.run.id, toolCallId: "call" });
  const receipt = buildReceipt(entry.run.id);
  assert.deepEqual(receipt.changes, [], "looking at a file changes nothing");
  assert.deepEqual(receipt.viewed, [{ path: viewed.path, sha256: viewed.sha256 }], "and is listed once");
});
