import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { GET } from "../app/api/conversations/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env };
let workspace;
afterEach(() => {
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

test("conversation catalog reports latest durable outcome and keeps active work separate", async () => {
  useProvider("http://127.0.0.1:1/v1"); workspace = tempWorkspace();
  const completed = createConversation("Done"), failed = createConversation("Failed"), empty = createConversation("New");
  const finish = (conversation, status) => {
    const entry = beginRun(conversation.id, workspace.path, "test", "test-model");
    finishRun(entry.run.id, status); entry.dispose();
  };
  finish(completed, "completed"); finish(failed, "completed"); finish(failed, "failed");
  let rows = (await (await GET()).json()).conversations;
  assert.equal(rows.find(row => row.id === completed.id).lastRunStatus, "completed");
  assert.ok(rows.find(row => row.id === completed.id).lastRunEnded > 0);
  assert.equal(rows.find(row => row.id === failed.id).lastRunStatus, "failed");
  assert.equal(rows.find(row => row.id === failed.id).running, false);
  assert.equal(rows.find(row => row.id === empty.id).lastRunStatus, undefined);
  const active = beginRun(completed.id, workspace.path, "test", "test-model");
  try {
    rows = (await (await GET()).json()).conversations;
    assert.equal(rows.find(row => row.id === completed.id).running, true);
    assert.equal(rows.find(row => row.id === completed.id).lastRunStatus, "running");
    assert.equal(rows.find(row => row.id === completed.id).lastRunEnded, null);
  } finally { finishRun(active.run.id, "stopped"); active.dispose(); }
  rows = (await (await GET()).json()).conversations;
  assert.equal(rows.find(row => row.id === completed.id).lastRunStatus, "stopped");
});
