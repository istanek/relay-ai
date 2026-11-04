// Test-only participant evidence. The mutable run_artifacts projection is not a mutation journal.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const parse = text => { try { return JSON.parse(text.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, '')); } catch { return null; } };
export function recordedFileMutations(query, runId) {
  const tools = query("SELECT id,name,state,content,created FROM messages WHERE run_id=? AND role='tool' ORDER BY created", runId);
  return query("SELECT id,path,created,metadata FROM file_changes WHERE run_id=? AND state='completed' ORDER BY created", runId).flatMap(row => {
    const entry = parse(row.metadata);
    if (!entry || !['write_file','edit_file'].includes(entry.operation) || !entry.after?.sha256
      || entry.before?.sha256 === entry.after.sha256) return [];
    // Tool result creation is after mutation settlement. A verification error may
    // follow a successful edit, so state alone must not erase that actual write.
    const result = tools.find(message => {
      const value = parse(message.content);
      return message.name === entry.operation && value?.changeId === row.id
        && value.verified === true && value.sha256 === entry.after.sha256
        && value.path?.replaceAll('\\','/') === row.path.replaceAll('\\','/');
    });
    if (!result) throw new Error(`Completed mutation ${row.id} lacks its exact persisted tool result; final review freshness cannot be proven`);
    return [{ path: row.path.replaceAll('\\','/'), sha256: entry.after.sha256, recorded: result.created,
      changeId: row.id, messageId: result.id, operation: entry.operation, beforeSha256: entry.before?.sha256 ?? null }];
  });
}
export function recordedCommandBoundaries(query, runId) {
  // Commands have no before/after file_changes journal. Their persisted output
  // results require newer review, including failed commands that may have
  // written before exiting. They do not by themselves prove implementation.
  return query("SELECT id,state,content,created FROM messages WHERE run_id=? AND role='tool' AND name='run_command' ORDER BY created", runId).flatMap(row => {
    const value = parse(row.content);
    if (!['done', 'error'].includes(row.state) || typeof value?.command !== 'string') return [];
    const outputs = (Array.isArray(value.artifacts) ? value.artifacts : []).flatMap(artifact =>
      artifact?.producer === 'run_command' && artifact.runId === runId && typeof artifact.path === 'string' && artifact.sha256
        ? [{ path: artifact.path.replaceAll('\\','/'), sha256: artifact.sha256 }] : []);
    return [{ runId, messageId: row.id, recorded: row.created, exitCode: value.exitCode, outputs }];
  });
}

export function repairParticipantEvidence({ query, family, activeTaskId, originalBinding, workspace, finalRunId, receipt }) {
  // The Chrome suite proves functional behavior, not who performed the work.
  // Participant requirements need actual same-task recorded work and findings.
  const ids = [...new Set(query('SELECT run_id FROM task_attempts WHERE task_id=?', activeTaskId)
    .flatMap(attempt => family(attempt.run_id).map(row => row.id)))];
  const messages = id => query('SELECT id,name,state,content,created FROM messages WHERE run_id=? AND role=? ORDER BY created', id, 'tool');
  const parse = text => { try { return JSON.parse(text.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, '')); } catch { return null; } };
  const runs = ids.map(id => query('SELECT id,status,bot_snapshot,ended FROM runs WHERE id=?', id)[0]);
  const implementations = runs.flatMap(run => {
    const bot = JSON.parse(run.bot_snapshot);
    if (bot.id !== originalBinding.codingPair.workerBotId || !query('SELECT 1 FROM coding_workers WHERE run_id=?', run.id).length) return [];
    const writes = recordedFileMutations(query, run.id);
    return writes.length ? [{ runId: run.id, botId: bot.id, name: bot.name, status: run.status, writes }] : [];
  });
  const commandBoundaries = runs.flatMap(run => recordedCommandBoundaries(query, run.id));
  const lastWrite = Math.max(0, ...implementations.flatMap(worker => worker.writes.map(item => item.recorded)));
  const reviewAfter = Math.max(lastWrite, ...commandBoundaries.map(item => item.recorded));
  const productHash = hash(join(workspace, 'relay-test/index.html'));
  const reviews = runs.flatMap(run => {
    const bot = JSON.parse(run.bot_snapshot);
    const assignment = query('SELECT title FROM delegated_runs WHERE run_id=?', run.id)[0];
    if (!/^Einstein$/i.test(bot.name) || !assignment || query('SELECT 1 FROM coding_workers WHERE run_id=?', run.id).length) return [];
    const tools = messages(run.id).filter(row => row.state === 'done');
    // A previous same-task review may precede later implementation changes.
    // Search calls or screenshot hashes cannot establish which HTML was read.
    const currentSourceReads = tools.filter(row => row.name === 'read_file').flatMap(row => {
      const value = parse(row.content);
      return !value?.error && value?.path?.replaceAll('\\', '/') === 'relay-test/index.html'
        && value.sha256 === productHash && row.created >= reviewAfter
        ? [{ messageId: row.id, created: row.created, sha256: value.sha256, startLine: value.startLine, totalLines: value.totalLines }] : [];
    });
    const inspectedAt = currentSourceReads.length ? Math.min(...currentSourceReads.map(row => row.created)) : Infinity;
    const findingMessages = query('SELECT id,content,created FROM messages WHERE run_id=? AND role=? ORDER BY created', run.id, 'assistant')
      .filter(row => row.created >= inspectedAt && row.content.trim());
    const findings = findingMessages.map(row => row.content).join('\n').trim();
    const mutation = tools.filter(row => ['write_file','edit_file','run_command','generate_image','mcp_call','ensure_runtime','install_skill','install_mcp_server'].includes(row.name));
    const changes = query("SELECT path FROM run_artifacts WHERE run_id=? AND producer IN ('write_file','edit_file','run_command','generate_image')", run.id);
    return [{ runId: run.id, botId: bot.id, name: bot.name, status: run.status, title: assignment.title,
      readTools: tools.filter(row => ['read_file','search_files','browser','view_image'].includes(row.name)).map(row => row.name),
      actualCurrentSourceReads: currentSourceReads, findingsMessageIds: findingMessages.map(row => row.id),
      readOnly: !mutation.length && !changes.length, findingsBytes: Buffer.byteLength(findings),
      findingsSha256: createHash('sha256').update(findings).digest('hex'), findings: findings.slice(0, 6000) }];
  });
  const parentTools = messages(finalRunId).filter(row => row.state === 'done');
  const reads = parentTools.filter(row => row.name === 'read_file').flatMap(row => {
    const value = parse(row.content);
    return value?.path?.replaceAll('\\','/') === 'relay-test/index.html' && value.sha256 === productHash && row.created >= reviewAfter
      ? [{ messageId: row.id, created: row.created, sha256: value.sha256, startLine: value.startLine, totalLines: value.totalLines }] : [];
  });
  const verification = parentTools.filter(row => row.name === 'verify_task' && parse(row.content)?.passed === true && row.created >= reviewAfter);
  const evidence = { functionalSuiteDoesNotProveParticipants: true, mutationSource: "completed file_changes and original tool messages", commandOutputsAreNotMutationProof: true,
    taskId: activeTaskId, lastWrite, reviewAfter, commandBoundaries, implementations, reviews,
    spark: { runId: finalRunId, actualCurrentSourceReads: reads, passedVerificationMessages: verification.map(row => row.id),
      verificationCheckedAt: receipt.verification?.checkedAt, coverageComplete: receipt.verification?.acceptanceCoverage?.complete === true } };
  return evidence;
}

export function assertRepairParticipantEvidence(evidence, { query, finalRunId, originalBinding, receipt }) {
  const { implementations, reviews } = evidence;
  const reads = evidence.spark.actualCurrentSourceReads;
  const verification = evidence.spark.passedVerificationMessages;
  const reviewAfter = evidence.reviewAfter;
  assert.ok(implementations.length, 'The real selected Mia worker must have saved implementation changes in this repair task');
  assert.ok(reviews.some(review => review.status === 'completed' && review.readOnly && review.actualCurrentSourceReads.length && review.findingsBytes > 40),
    'Einstein must complete a read-only review of the final current HTML after the last implementation write and then return findings');
  assert.equal(JSON.parse(query('SELECT bot_snapshot FROM runs WHERE id=?', finalRunId)[0].bot_snapshot).id, originalBinding.codingPair.orchestratorBotId);
  assert.ok(reads.length, 'Spark must personally read the final current source after Mia changes');
  assert.ok(verification.length && receipt.verification?.passed && receipt.verification.checkedAt >= reviewAfter,
    'Spark must personally pass fresh checks on the final implementation');
  assert.equal(evidence.spark.coverageComplete, true, 'The final repair verification must cover every original requirement');
  evidence.passed = true;
}
