// Replay an actual captured local-model transcript against the fixed history tool.
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempWorkspace } from './helpers.mjs';

const [snapshot, query] = process.argv.slice(2);
if (!snapshot || !query) throw new Error('Expected the captured SQLite snapshot and real search query.');
const temp = tempWorkspace(), path = join(temp.path, 'replay.db'); copyFileSync(snapshot, path);
process.env.SPARK_CHAT_DB = path; process.env.SPARK_DEFAULT_TEAM = 'presets'; process.env.SPARK_MCP_HIDDEN = '*';
let closeDb;
try {
  const database = await import('../lib/db.ts'); closeDb = database.closeDb;
  const { addMessage, db } = database;
  const { executeTool } = await import('../lib/tools.ts');
  const run = db().prepare('SELECT id,conversation_id FROM runs ORDER BY started DESC LIMIT 1').get();
  assert.ok(run);
  // The copied attempt is intentionally interrupted after the real crash;
  // this read-only replay must not pretend that attempt is still running.
  const context = { conversationId: run.conversation_id, workspace: temp.path };
  const initial = await executeTool('history_recall', { query, page: 1 }, context);
  assert.ok(initial.result.pages > 1 && initial.result.matches > 1);
  for (let page = 1; page <= initial.result.pages; page++) {
    const result = await executeTool('history_recall', { query, page }, context);
    assert.equal(result.result.pages, initial.result.pages); assert.equal(result.result.matches, initial.result.matches);
    addMessage(run.conversation_id, 'tool', JSON.stringify(result.result), { runId: run.id, name: 'history_recall', state: 'done' });
  }
  const final = await executeTool('history_recall', { query, page: 1 }, context);
  assert.deepEqual(final.result, initial.result);
  console.log(JSON.stringify({ passed: true, realCapturedTranscript: true, originalMatches: initial.result.matches,
    originalPages: initial.result.pages, pagesAfterReplay: final.result.pages }));
} finally { closeDb?.(); temp.cleanup(); }
