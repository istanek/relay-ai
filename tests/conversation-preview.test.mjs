import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { publishCodeProgress } from "../lib/agent/codeProgress.ts";
import { GET } from "../app/api/conversations/[id]/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, entries = [];
let workspace;
afterEach(() => {
  for (const entry of entries.splice(0)) entry.dispose();
  closeDb(); delete globalThis.sparkCodeProgress;
  workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function fixture() {
  useProvider("http://127.0.0.1:1/v1"); workspace = tempWorkspace();
  Object.assign(process.env, { AGENT_WORKSPACE: workspace.path, SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "absent.env") });
  return createConversation("Generate successive pictures", "spark");
}
const start = id => { const entry = beginRun(id, workspace.path, "test", "test-model"); entries.push(entry); return entry; };
const preview = (entry, path) => ({ id: `${entry.run.id}:${path}`, runId: entry.run.id, root: workspace.path, path, content: "", phase: "saved", operation: "write", sha256: "fixture-sha" });
const snapshot = async id => (await GET(new Request(`http://localhost/api/conversations/${id}`), { params: Promise.resolve({ id }) })).json();

test("conversation preview follows the active/latest run, not the first historical image", async () => {
  const conversation = fixture(), first = start(conversation.id), oldImage = preview(first, "images\\old.png");
  publishCodeProgress(oldImage, () => {});
  finishRun(first.run.id, "completed"); first.dispose();
  const second = start(conversation.id), currentImage = preview(second, "images\\new.png");
  assert.equal((await snapshot(conversation.id)).codePreview, null, "An active run without a preview must not inherit the first run's image");
  publishCodeProgress(currentImage, () => {});
  const running = await snapshot(conversation.id);
  assert.deepEqual(running.runs.map(run => run.id), [first.run.id, second.run.id], "The API retains chronological run order");
  assert.deepEqual(running.codePreview, currentImage);
  finishRun(second.run.id, "completed"); second.dispose();
  assert.deepEqual((await snapshot(conversation.id)).codePreview, currentImage, "Finished chat retains its latest preview");
  const third = start(conversation.id); finishRun(third.run.id, "completed"); third.dispose();
  assert.equal((await snapshot(conversation.id)).codePreview, null, "A later task with no generated artifact must not revive an older image");
});

test("new conversations have no artifact preview", async () => {
  const conversation = fixture();
  assert.equal((await snapshot(conversation.id)).codePreview, null);
});
