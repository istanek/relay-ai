import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { createConversation, closeDb, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { partialStrings, codeProgressReporter, codeProgress, endCodeProgress } from "../lib/agent/codeProgress.ts";
import { GET, PATCH } from "../app/api/workspace/route.ts";
const cleanups = [], initial = { ...process.env };
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb(); delete globalThis.sparkCodeProgress;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
function setup() { const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1"); process.env.AGENT_WORKSPACE = temp.path; return temp.path; }
const request = body => new Request("http://localhost/api/workspace", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("Partial JSON previews decode escaped code without guessing incomplete escapes or nested keys", () => {
  const raw = JSON.stringify({ path: "src/hello.py", content: 'print("Hello")\n# Žluťoučký\n\\end', verify_timeout_seconds: 5 });
  assert.deepEqual(partialStrings(raw), { path: "src/hello.py", content: 'print("Hello")\n# Žluťoučký\n\\end' });
  assert.deepEqual(partialStrings('{"path":"a.py","content":"first\\nsecond\\u01'), { path: "a.py", content: "first\nsecond" });
  assert.deepEqual(partialStrings('{"path":"a.py","content":"first\\nsecond\\u010d'), { path: "a.py", content: "first\nsecondč" });
  assert.deepEqual(partialStrings('{"outer":{"path":"fake","content":"no"}}'), {});
  const injected = JSON.stringify({ path: "real.txt", content: '\"path\":\"fake\",\"content\":\"not a field' });
  assert.equal(partialStrings(injected).path, "real.txt");
});

test("Code previews stay informational; an interrupted partial action is never saved", () => {
  const root = setup(), events = [], report = codeProgressReporter("run", root, "turn", event => events.push(event));
  report(0, "write_file", '{"path":"partial.py","content":"print(', true);
  assert.equal(codeProgress("run").content, "print("); assert.equal(codeProgress("run").phase, "generating");
  assert.equal(existsSync(join(root, "partial.py")), false); endCodeProgress("run", event => events.push(event));
  assert.equal(events.at(-1).preview.phase, "not-saved");
  report(1, "run_command", '{"path":"not-code","content":"ignored"}', true);
  assert.equal(events.length, 2);
});

test("The editor saves full files with hash checking and rejects stale edits, traversal and foreign requests", async () => {
  const root = setup(), path = join(root, "edit.py"); writeFileSync(path, "# start\n" + "print(1)\n".repeat(1300));
  const file = await (await GET(new Request("http://localhost/api/workspace?file=edit.py&edit=1"))).json();
  assert.equal(file.truncated, false); assert.equal(file.totalLines, 1302);
  const body = { root, file: "edit.py", content: "print(2)\n", expectedHash: file.sha256 };
  assert.equal((await PATCH(new Request(request(body), { headers: { origin: "https://foreign.example", "content-type": "application/json" } }))).status, 403);
  assert.equal((await PATCH(request({ ...body, file: "../outside.py" }))).status, 400);
  assert.equal((await PATCH(request({ ...body, expectedHash: "" }))).status, 400);
  assert.equal((await PATCH(request(body))).status, 200); assert.equal(readFileSync(path, "utf8"), "print(2)\n");
  assert.equal((await PATCH(request({ ...body, content: "stale" }))).status, 409); assert.equal(readFileSync(path, "utf8"), "print(2)\n");
});

test("removed preview files have a distinct result; invalid paths and binary reads stay errors", async () => {
  const root = setup(), file = join(root, "helper.cjs");
  writeFileSync(file, "console.log('temporary');");
  const read = () => GET(new Request("http://localhost/api/workspace?file=helper.cjs"));
  assert.equal((await read()).status, 200);
  unlinkSync(file);
  const missing = await read();
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { code: "file_missing", error: "This file is no longer in the workspace.", root });
  assert.equal((await GET(new Request("http://localhost/api/workspace?file=../absent.cjs"))).status, 400);
  assert.equal((await GET(new Request("http://localhost/api/workspace?file=helper.cjs&runId=absent"))).status, 404);
  writeFileSync(file, Buffer.from([0, 1, 2]));
  assert.equal((await read()).status, 400);
  writeFileSync(file, "restored");
  const restored = await read();
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).content, "restored");
});

test("Editing uses the run's pinned workspace and refuses to race a live coding run", async () => {
  const root = setup(), conv = createConversation("Editor"), entry = beginRun(conv.id, root, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  writeFileSync(join(root, "main.py"), "print(1)");
  const file = await (await GET(new Request(`http://localhost/api/workspace?file=main.py&edit=1&runId=${entry.run.id}`))).json();
  const body = { root, file: "main.py", content: "print(2)", expectedHash: file.sha256, runId: entry.run.id };
  assert.equal((await PATCH(request(body))).status, 409); assert.equal(readFileSync(join(root, "main.py"), "utf8"), "print(1)");
  finishRun(entry.run.id, "completed"); entry.dispose(); process.env.AGENT_WORKSPACE = join(root, "new-workspace");
  assert.equal((await PATCH(request(body))).status, 200); assert.equal(readFileSync(join(root, "main.py"), "utf8"), "print(2)");
  assert.equal((await PATCH(request({ ...body, runId: "missing" }))).status, 404);
});

// Live ABYSS run, 2026-11-10: the coding worker wrote a 25 kB page in one call for 113 s and its step in the chat said nothing.
test("a child's file draft shows on its step in the parent's chat, at most once a second, and clears when the draft ends", async () => {
  const { childWriteProgress } = await import("../lib/agent/codeProgress.ts");
  const events = [], step = { id: "child-run", label: "Mia: Build the page", icon: "draft" };
  const report = childWriteProgress(event => events.push(event), step, "Coding worker 1");
  const preview = (content, phase = "generating") => ({ type: "code_preview", preview: { id: "t_0", runId: "child-run", root: "/w", path: "abyss-demo/index.html", content, phase, operation: "write" } });
  report(preview("<html>"));
  report(preview("<html><body>"));
  assert.equal(events.length, 1, "a second update inside one second is skipped");
  assert.deepEqual(events[0], { type: "stage", ...step, state: "active", detail: "Writing abyss-demo/index.html · 6 B" });
  report(preview("x".repeat(18 * 1024), "saved"));
  assert.equal(events.at(-1).detail, "Coding worker 1", "the usual detail returns once the file is saved");
  report(preview("y".repeat(18 * 1024)));
  assert.equal(events.at(-1).detail, "Writing abyss-demo/index.html · 18 kB", "the next draft reports at once");
  report({ type: "delta", text: "ignored" });
  assert.equal(events.length, 3);
  assert.doesNotThrow(() => childWriteProgress(undefined, step, "x")(preview("a")), "a parent without a live chat is fine");
});
