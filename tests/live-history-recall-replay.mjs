// Replay an actual captured local-model transcript against the fixed history tool.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempWorkspace } from './helpers.mjs';

const [snapshot, inputQuery] = process.argv.slice(2), query = inputQuery === '--empty' ? '' : inputQuery;
if (!snapshot || query === undefined) throw new Error('Expected the captured SQLite snapshot and search query (which may be empty).');
const temp = tempWorkspace(), path = join(temp.path, 'replay.db'); copyFileSync(snapshot, path);
process.env.SPARK_CHAT_DB = path; process.env.SPARK_DEFAULT_TEAM = 'presets'; process.env.SPARK_MCP_HIDDEN = '*';
let closeDb;
try {
  const database = await import('../lib/storage/db.ts'); closeDb = database.closeDb;
  const { addMessage, db } = database;
  const { executeTool } = await import('../lib/tools/tools.ts');
  const run = db().prepare('SELECT id,conversation_id FROM runs ORDER BY started DESC LIMIT 1').get();
  assert.ok(run);
  // The copied attempt is intentionally interrupted after the real crash;
  // this read-only replay must not pretend that attempt is still running.
  const context = { conversationId: run.conversation_id, workspace: temp.path };
  const recallArgs = page => query ? { query, page } : { page };
  const initial = await executeTool('history_recall', recallArgs(1), context);
  assert.ok(initial.result.pages > 1 && initial.result.matches > 1);
  for (let page = 1; page <= Math.min(initial.result.pages, 10); page++) {
    const result = await executeTool('history_recall', recallArgs(page), context);
    assert.equal(result.result.pages, initial.result.pages); assert.equal(result.result.matches, initial.result.matches);
    const id = `replay-${page}`;
    addMessage(run.conversation_id, 'assistant', '', { runId: run.id,
      toolCalls: JSON.stringify([{ id, type: 'function', function: { name: 'history_recall', arguments: JSON.stringify(recallArgs(page)) } }]) });
    addMessage(run.conversation_id, 'tool', JSON.stringify(result.result), { runId: run.id, name: 'history_recall', toolCallId: id, state: 'done' });
  }
  const final = await executeTool('history_recall', recallArgs(1), context);
  assert.deepEqual(final.result, initial.result);
  console.log(JSON.stringify({ passed: true, realCapturedTranscript: true, originalMatches: initial.result.matches,
    originalPages: initial.result.pages, pagesAfterReplay: final.result.pages }));
} finally { closeDb?.(); temp.cleanup(); }
