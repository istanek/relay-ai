import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, openSync, closeSync, ftruncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { MAX_PDF_BYTES, openableArtifactPath, readPdfArtifact } from "../lib/tools/artifacts.ts";
import { GET, POST } from "../app/api/artifacts/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const originalEnv = { ...process.env }, cleanups = [];
const pdf = Buffer.from("%PDF-1.3\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.__sparkChatOpenFile;
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), NODE_ENV: "test" });
  const conversation = createConversation("PDF"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  mkdirSync(join(temp.path, "print"));
  return { root: temp.path, runId: entry.run.id };
}
const request = params => new Request(`http://localhost/api/artifacts?${new URLSearchParams(params)}`);
const openRequest = body => new Request("http://localhost/api/artifacts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("PDF downloads preserve binary bytes, filename, type and run workspace", async () => {
  const target = { ...setup(), file: "print/plakát A4.PDF" };
  writeFileSync(join(target.root, target.file), pdf);
  const other = join(target.root, "other"); mkdirSync(other); process.env.AGENT_WORKSPACE = other;
  const response = await GET(request(target));
  assert.equal(response.status, 200); assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.match(response.headers.get("content-disposition"), /^attachment;/);
  assert.match(response.headers.get("content-disposition"), /filename\*=UTF-8''plak%C3%A1t%20A4.PDF/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-length"), String(pdf.length));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
  const info = await (await GET(request({ ...target, info: "1" }))).json();
  assert.equal(info.name, "plakát A4.PDF"); assert.equal(info.bytes, pdf.length);
  assert.equal(info.sha256, readPdfArtifact(target.file, target.root).sha256);
  assert.equal((await GET(request({ ...target, sha256: info.sha256 }))).status, 200);
  writeFileSync(join(target.root, target.file), Buffer.concat([pdf, Buffer.from("\nchanged")]));
  assert.equal((await GET(request({ ...target, sha256: info.sha256 }))).status, 400);
});

test("PDF routes reject missing runs, mismatched workspaces, traversal, fake PDFs and large files", async () => {
  const target = { ...setup(), file: "print/file.pdf" };
  writeFileSync(join(target.root, target.file), pdf);
  for (const params of [{ ...target, runId: "missing" }, { ...target, root: join(target.root, "other") }, { ...target, file: "../file.pdf" }]) assert.equal((await GET(request(params))).status, 400);
  writeFileSync(join(target.root, "print/fake.pdf"), "<html>Not a PDF</html>");
  assert.equal((await GET(request({ ...target, file: "print/fake.pdf" }))).status, 400);
  assert.throws(() => openableArtifactPath("print/fake.pdf", target.root), /valid PDF header/);
  const large = join(target.root, "print/large.pdf"), handle = openSync(large, "w");
  try { ftruncateSync(handle, MAX_PDF_BYTES + 1); } finally { closeSync(handle); }
  assert.equal((await GET(request({ ...target, file: "print/large.pdf" }))).status, 400);
  mkdirSync(join(target.root, "print/folder.pdf"));
  assert.equal((await GET(request({ ...target, file: "print/folder.pdf" }))).status, 400);
});

test("PDF reader opening remains an explicit same-origin action with content-hash checks", async () => {
  const target = { ...setup(), file: "print/file.pdf" };
  writeFileSync(join(target.root, target.file), pdf);
  const sha256 = readPdfArtifact(target.file, target.root).sha256;
  let opened = ""; globalThis.__sparkChatOpenFile = async path => { opened = path; return ""; };
  assert.equal((await POST(openRequest({ ...target, sha256 }))).status, 200);
  assert.equal(opened, join(target.root, target.file)); opened = "";
  const foreign = new Request(openRequest(target), { headers: { origin: "https://foreign.example", "content-type": "application/json" } });
  assert.equal((await POST(foreign)).status, 403);
  assert.equal((await POST(openRequest({ ...target, sha256: "0".repeat(64) }))).status, 400);
  writeFileSync(join(target.root, "program.exe"), pdf);
  assert.equal((await POST(openRequest({ ...target, file: "program.exe" }))).status, 400);
  assert.equal(opened, "");
});
