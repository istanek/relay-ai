// Independent read-only post-run validation. Never rewrites the live proof.
// node scripts/check-repair-participants.mjs <isolated profile directory>
//   <workspace> <final run ID> <receipt.json> <separate evidence.json>
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repairParticipantEvidence, assertRepairParticipantEvidence } from './repair-participant-evidence.mjs';

const [profileArg, workspaceArg, finalRunId, receiptArg, outputArg] = process.argv.slice(2);
assert.ok(profileArg && workspaceArg && finalRunId && receiptArg && outputArg, 'Pass profile, workspace, run ID, receipt, and separate output');
const temporary = join(dirname(dirname(fileURLToPath(import.meta.url))), 'tests', '.tmp') + sep;
const [profile, workspace, receiptPath, output] = [profileArg, workspaceArg, receiptArg, outputArg].map(path => resolve(path));
for (const path of [profile, workspace, receiptPath, output]) assert.ok(path.startsWith(temporary), 'Audit only isolated test artifacts');
assert.notEqual(output, receiptPath);
const db = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
const query = (sql, ...args) => db.prepare(sql).all(...args).map(row => ({ ...row }));
try {
  const run = query('SELECT status,workspace FROM runs WHERE id=?', finalRunId)[0];
  assert.ok(run && run.status !== 'running', 'Wait for the actual final run to settle');
  assert.equal(resolve(run.workspace), workspace);
  const activeTaskId = query('SELECT task_id FROM task_attempts WHERE run_id=?', finalRunId)[0]?.task_id;
  assert.ok(activeTaskId);
  const config = JSON.parse(query('SELECT config FROM coding_tasks WHERE task_id=?', activeTaskId)[0].config);
  const originalBinding = { codingPair: { workerBotId: config.workerBotId, orchestratorBotId: config.orchestratorBotId } };
  const family = runId => query(`WITH RECURSIVE f(id) AS (SELECT ?
    UNION SELECT a.run_id FROM task_attempts a JOIN f ON a.parent_run_id=f.id
    UNION SELECT d.run_id FROM delegated_runs d JOIN f ON d.parent_run_id=f.id)
    SELECT r.id,r.status FROM f JOIN runs r ON r.id=f.id`, runId);
  assert.ok(family(finalRunId).every(row => row.status !== 'running'), 'Wait for participant settlement');
  const savedReceipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  const receipt = savedReceipt.receipt ?? savedReceipt;
  const options = { query, family, activeTaskId, originalBinding, workspace, finalRunId, receipt };
  const evidence = repairParticipantEvidence(options);
  evidence.independentPostRunAudit = true;
  evidence.originalLiveProofUnchanged = true;
  writeFileSync(output, JSON.stringify(evidence, null, 2));
  try {
    assertRepairParticipantEvidence(evidence, options);
  } catch (error) {
    evidence.passed = false;
    evidence.error = String(error.message);
    throw error;
  } finally {
    writeFileSync(output, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ passed: evidence.passed, lastWrite: evidence.lastWrite,
      implementationRuns: evidence.implementations.length,
      actualMutations: evidence.implementations.reduce((count, worker) => count + worker.writes.length, 0),
      completedFinalReviews: evidence.reviews.filter(review => review.status === 'completed' && review.readOnly && review.actualCurrentSourceReads.length).length,
      sparkFinalReads: evidence.spark.actualCurrentSourceReads.length, output }));
  }
} finally { db.close(); }
