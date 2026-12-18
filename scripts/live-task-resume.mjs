// Resume the SAME isolated live task on a newer stage. No state seeding or
// artifact edits. Existing failure proofs remain untouched.
// SPARK_LIVE_TEAM_REPAIR=1 SPARK_BUILD_DIR=.next-consolidation node
// scripts/live-task-resume.mjs <stage> <prior-live-team-output> <failed-run-id> [independent-proof.json]
// To continue a prior repair (without recreating its fixtures), also set
// SPARK_LIVE_REPAIR_CONTINUATION_PROOF=<prior repair proof.json>.
// Repair runs may set SPARK_LIVE_TEST_STOP=0 to finish without an injected Stop;
// the proof then explicitly makes no Stop/restart coverage claim.
// A separate, explicit model comparison may set SPARK_LIVE_COORDINATOR_COMPARISON=1,
// SPARK_LIVE_COORDINATOR_MODEL=<listed model>, and optionally
// SPARK_LIVE_COORDINATOR_ENDPOINT=<configured ID> (otherwise discover NVIDIA).
// This temporarily changes only the isolated profile's coordinator model through
// the normal API and restores it afterward. Pinned worker settings never change.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';
import { browserJsonApi } from './browser-json-api.mjs';
import { coffeeRepairContract } from './coffee-repair-checks.mjs';
import { prepareCoffeeAcceptance } from './coffee-repair-fixture.mjs';
import { repairParticipantEvidence, assertRepairParticipantEvidence } from './repair-participant-evidence.mjs';

assert.equal(process.env.SPARK_LIVE_TEAM_REPAIR, '1', 'Explicit authorized live-service opt-in is required');
assert.equal(process.platform, 'win32');
assert.ok(process.argv[2] && process.argv[3] && process.argv[4], 'Pass stage, isolated prior output and original failed run ID');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]), prior = resolve(process.argv[3]);
const newRepair = process.env.SPARK_LIVE_NEW_SCOPE_REPAIR === '1';
const repairProofPath = process.env.SPARK_LIVE_REPAIR_CONTINUATION_PROOF
  ? resolve(process.env.SPARK_LIVE_REPAIR_CONTINUATION_PROOF) : null;
assert.ok(!(newRepair && repairProofPath), 'New repair and repair continuation are distinct admissions');
const repairHistory = repairProofPath ? JSON.parse(readFileSync(repairProofPath, 'utf8')) : null;
const repairMode = newRepair || Boolean(repairHistory);
// Replay the actual directory-declaration regression without injecting unrelated
// historical feature requests or claiming new Stop/restart coverage.
const declarationRecovery = process.env.SPARK_LIVE_DECLARATION_RECOVERY === '1';
assert.ok(!declarationRecovery || !repairMode, 'Declaration recovery continues its original task');
const compareModel = process.env.SPARK_LIVE_COORDINATOR_COMPARISON === '1';
const discoverModelOnly = process.env.SPARK_LIVE_COORDINATOR_DISCOVERY_ONLY === '1';
class ComparisonDiscoveryComplete extends Error {}
const requestedCoordinatorModel = process.env.SPARK_LIVE_COORDINATOR_MODEL || '';
const requestedCoordinatorEndpoint = process.env.SPARK_LIVE_COORDINATOR_ENDPOINT || '';
assert.ok(compareModel || (!requestedCoordinatorModel && !requestedCoordinatorEndpoint), 'Coordinator overrides require explicit comparison opt-in');
assert.ok(!compareModel || (repairHistory && requestedCoordinatorModel), 'Model comparison requires a preserved repair continuation and explicit model');
assert.ok(!discoverModelOnly || compareModel, 'Read-only model discovery requires comparison opt-in');
const exerciseStop = process.env.SPARK_LIVE_TEST_STOP !== '0';
assert.ok(exerciseStop || repairMode || declarationRecovery, 'Only explicit repair validation may opt out of the planned Stop');
assert.ok(prior.startsWith(join(root, 'tests', '.tmp') + sep), 'Only an existing isolated test profile can be resumed');
const sourceRunId = process.argv[4], profile = join(prior, 'profile'), workspace = join(prior, 'workspace');
const build = process.env.SPARK_BUILD_DIR || '.next-consolidation', databasePath = join(profile, 'spark-chat.db');
assert.ok(existsSync(databasePath) && existsSync(workspace));
const query = (sql, ...args) => {
  const handle = new DatabaseSync(databasePath, { readOnly: true });
  // node:sqlite rows have a null prototype; persisted JSON proof objects do not.
  // Compare their field values without treating that transport detail as a change.
  try { return handle.prepare(sql).all(...args).map(row => ({ ...row })); } finally { handle.close(); }
};
const source = query('SELECT * FROM runs WHERE id=?', sourceRunId)[0];
assert.ok(source && (newRepair ? source.status === 'completed' : ['needs_review', 'stopped', 'failed', 'interrupted', 'budget_exhausted'].includes(source.status)),
  newRepair ? 'A normal new-scope repair requires a completed predecessor' : 'Source is a real unfinished terminal run');
assert.equal(query('SELECT id FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1', source.conversation_id)[0].id, sourceRunId, 'Explicit source is still the latest attempt in this conversation');
assert.equal(query("SELECT id FROM runs WHERE status='running'").length, 0, 'Do not reuse a profile with active work');
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const binding = runId => {
  const row = query(`SELECT a.task_id,a.previous_run_id,t.owner_bot_id,t.contract_version,r.bot_snapshot,c.config
    FROM task_attempts a JOIN agent_tasks t ON t.id=a.task_id JOIN runs r ON r.id=a.run_id
    LEFT JOIN coding_tasks c ON c.task_id=a.task_id WHERE a.run_id=?`, runId)[0];
  assert.ok(row); const config = row.config ? JSON.parse(row.config) : null;
  return { taskId: row.task_id, previousRunId: row.previous_run_id, ownerBotId: row.owner_bot_id,
    actingBotId: JSON.parse(row.bot_snapshot).id, contractVersion: row.contract_version,
    codingPair: config ? { orchestratorBotId: config.orchestratorBotId, workerBotId: config.workerBotId } : null,
    contracts: query('SELECT version,digest FROM task_contracts WHERE task_id=? ORDER BY version', row.task_id) };
};
const originalBinding = binding(sourceRunId); assert.ok(originalBinding.contracts.length && originalBinding.codingPair);
const pinnedCodingConfig = query('SELECT config FROM coding_tasks WHERE task_id=?', originalBinding.taskId)[0].config;
const assertPinnedWorker = () => assert.equal(query('SELECT config FROM coding_tasks WHERE task_id=?', originalBinding.taskId)[0].config,
  pinnedCodingConfig, 'The full pinned implementation-worker configuration must remain unchanged');
if (repairHistory) {
  assert.ok(repairProofPath.startsWith(join(root, 'tests', '.tmp') + sep), 'Use a preserved isolated repair proof');
  assert.equal(resolve(repairHistory.prior), prior);
  assert.equal(repairHistory.actualModel, true); assert.equal(repairHistory.seededRunStates, false);
  assert.equal(repairHistory.productSourceEditedByDriver, false);
  const priorAttempt = repairHistory.attempts.find(attempt => attempt.runId === sourceRunId);
  assert.ok(priorAttempt, 'Continue an actual attempt recorded by the supplied repair proof');
  assert.equal(priorAttempt.bindingAtAdmission.taskId, originalBinding.taskId);
  assert.ok(repairHistory.requiredContract && repairHistory.pinnedTesters);
}
const completedPredecessorId = repairHistory?.completedPredecessorId || repairHistory?.sourceRunId || (newRepair ? sourceRunId : null);
const completedPredecessorBinding = completedPredecessorId ? binding(completedPredecessorId) : null;
if (repairHistory) assert.deepEqual(completedPredecessorBinding, repairHistory.completedPredecessorBinding || repairHistory.originalBinding,
  'The prior completed task and its immutable contract versions are unchanged');
const completedPredecessorRecord = completedPredecessorId ? query('SELECT * FROM runs WHERE id=?', completedPredecessorId)[0] : null;
if (completedPredecessorRecord) assert.equal(completedPredecessorRecord.status, 'completed');
const sourceRecordHash = hashValue(source);
function hashValue(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
let activeTaskId = newRepair ? null : originalBinding.taskId, activeContractSnapshot = newRepair ? null : originalBinding.contracts;
const pinnedTesterFiles = newRepair ? ['scripts/independent-coffee-artifact.mjs', 'scripts/coffee-repair-checks.mjs', 'scripts/coffee-repair-fixture.mjs'] : [];
const pinnedTesters = repairHistory ? { ...repairHistory.pinnedTesters }
  : Object.fromEntries(pinnedTesterFiles.map(path => [join(root, path), hash(join(root, path))]));
const assertTesters = () => { for (const [file, expected] of Object.entries(pinnedTesters)) assert.equal(hash(file), expected, `Host-supplied tester changed: ${file}`); };
if (repairHistory) {
  for (const path of ['scripts/independent-coffee-artifact.mjs', 'scripts/coffee-repair-checks.mjs', 'scripts/coffee-repair-fixture.mjs',
    relative(root, join(workspace, 'relay-test/package.json')), relative(root, join(workspace, 'relay-test/relay-acceptance.cjs'))]) {
    assert.match(pinnedTesters[join(root, path)] || '', /^[a-f0-9]{64}$/, `Prior repair must pin ${path}`);
  }
  assertTesters(); // Before copying credentials, launching, or admitting work.
}
const projectCheck = 'Existing project test: relay-test';
const requiredContract = repairHistory?.requiredContract || (newRepair ? coffeeRepairContract(projectCheck, JSON.parse(readFileSync(join(prior, 'proof.json'), 'utf8')).endurance.prompt) : null);
const previousContract = repairHistory?.previousContract || JSON.parse(query('SELECT payload FROM task_contracts WHERE task_id=? ORDER BY version DESC LIMIT 1', originalBinding.taskId)[0].payload);
const feedbackPath = process.argv[5] ? resolve(process.argv[5]) : repairHistory?.feedbackEvidence?.path ? resolve(repairHistory.feedbackEvidence.path) : null;
let currentFeedback = null;
if (feedbackPath) {
  const value = JSON.parse(readFileSync(feedbackPath, 'utf8'));
  assert.ok(value.actualChrome && value.sourceEdited === false && value.artifactUnchanged === true && Array.isArray(value.failures), 'Feedback must be a real independent browser proof for unchanged source');
  assert.equal(resolve(value.file), join(workspace, 'relay-test', 'index.html'));
  assert.equal(hash(value.file), value.beforeHash, 'Only feedback about the current artifact may be described as current');
  currentFeedback = { path: feedbackPath, artifactSha256: value.beforeHash,
    passedChecks: value.checks.filter(check => check.passed).map(check => check.name),
    failures: value.failures.map(item => ({ name: item.name, error: String(item.error).slice(0, 1200) })) };
}
const output = join(root, 'tests', '.tmp', `${compareModel ? 'live-coordinator-model-comparison' : repairHistory ? 'live-task-repair-continuation' : newRepair ? 'live-task-repair' : 'live-task-resume'}-${Date.now()}`); mkdirSync(output, { recursive: true });
const proof = { scope: repairHistory ? 'Continue the same unfinished repair through normal resume admission; retain predecessor, contracts and pinned testers without recreating fixtures' : newRepair ? 'New normal repair task following independent rejection of a completed task; prior scope remains immutable' : 'Resume the same unfinished live task, preserving its contract and workspace', actualElectron: true, actualModel: true,
  providerMocks: false, routeMocks: false, seededRunStates: false, productSourceEditedByDriver: false,
  prior, sourceRunId, originalBinding, endpoint: source.endpoint, model: source.model,
  buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), attempts: [], errors: [], passed: false,
  exerciseStop, stopRestartVerified: false,
  ...(!exerciseStop ? { stopNotExercised: 'Planned Stop/restart explicitly disabled with SPARK_LIVE_TEST_STOP=0. This repair attempt does not claim Stop/restart validation.' } : {}),
  ...(repairMode ? { pinnedTesters, requiredContract, previousContract, completedPredecessorId, completedPredecessorBinding } : {}),
  ...(repairHistory ? { repairProofPath, repairProofSha256: hash(repairProofPath), sourceRecordHash,
    suppliedTestFixtures: repairHistory.suppliedTestFixtures, projectCheckName: projectCheck, fixturesRecreated: false } : {}) };
if (compareModel) proof.modelComparison = { kind: 'sequential continuation, not exact A/B', harnessFixClaim: false,
  caveat: 'The previous failed attempt remains in history. Provider/model sensitivity can be measured; this does not isolate every cause or prove a harness fix.',
  previous: { endpoint: source.endpoint, model: source.model }, requestedModel: requestedCoordinatorModel,
  pinnedWorkerConfigSha256: hashValue(pinnedCodingConfig), workerChanged: false };
const installed = join(process.env.APPDATA, 'spark-chat'), credentialNames = ['config.env', 'config.secrets.json', 'Local State'];
const installedBefore = Object.fromEntries(credentialNames.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const copiedCredentials = [];
const originalProofHash = existsSync(join(prior, 'proof.json')) ? hash(join(prior, 'proof.json')) : null;
const originalProject = join(workspace, 'nocturne-demo', 'index.html'), originalProjectHash = hash(originalProject);
const deadline = Date.now() + 180 * 60_000;
let app, page, phase = 'prepare', comparisonBotBefore;
let coordinator = { endpoint: source.endpoint, model: source.model };
const wait = ms => new Promise(done => setTimeout(done, ms));
const persist = () => writeFileSync(join(output, 'proof-in-progress.json'), JSON.stringify(proof, null, 2));
const api = (path, body, method) => browserJsonApi(page, path, body, method);
const until = async (read, label, end = deadline) => {
  while (Date.now() < Math.min(end, deadline)) { const result = await read(); if (result) return result; await wait(400); }
  throw new Error(`Timed out: ${label}; this is a test deadline, not an app task limit`);
};
const snapshotFiles = () => {
  const files = {};
  const walk = directory => { for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (entry.isFile()) files[relative(workspace, file).replaceAll('\\', '/')] = hash(file);
  } };
  walk(workspace); return files;
};
const changedArtifact = (started, baseline) => {
  const items = query(`SELECT a.run_id,a.path,a.producer,a.sha256 FROM run_artifacts a JOIN task_attempts t ON t.run_id=a.run_id
    WHERE t.task_id=? AND a.recorded>=? AND a.sha256 IS NOT NULL AND a.producer<>'browser' ORDER BY a.recorded DESC`, activeTaskId, started);
  for (const item of items) {
    const path = item.path.replaceAll('\\', '/'), file = resolve(workspace, path);
    if (!file.startsWith(resolve(workspace) + sep) || baseline[path] === item.sha256) continue;
    try { if (hash(file) === item.sha256) return { ...item, path }; } catch { /* Wait for settled, recorded bytes. */ }
  }
  return null;
};
const family = runId => query(`WITH RECURSIVE f(id) AS (SELECT ?
  UNION SELECT a.run_id FROM task_attempts a JOIN f ON a.parent_run_id=f.id
  UNION SELECT d.run_id FROM delegated_runs d JOIN f ON d.parent_run_id=f.id)
  SELECT r.id,r.status,r.cancel_requested FROM f JOIN runs r ON r.id=f.id`, runId);
function assertRepairParticipants(finalRunId, receipt) {
  const options = { query, family, activeTaskId, originalBinding, workspace, finalRunId, receipt };
  const evidence = repairParticipantEvidence(options);
  proof.participantEvidence = evidence; persist();
  assertRepairParticipantEvidence(evidence, options);
}
const assertBinding = (runId, previous) => {
  const actual = binding(runId);
  if (newRepair && activeTaskId === null) {
    assert.notEqual(actual.taskId, originalBinding.taskId, 'A normal repair opens a new task, not a rewrite of the completed predecessor');
    assert.equal(actual.previousRunId, null, 'The repair begins through normal admission rather than Continue');
    activeTaskId = actual.taskId;
  } else {
    assert.equal(actual.taskId, activeTaskId, 'Continue must retain the active task ID');
    assert.equal(actual.previousRunId, previous, 'Continue records its actual predecessor');
  }
  assert.equal(actual.actingBotId, originalBinding.actingBotId);
  assert.deepEqual(actual.codingPair, originalBinding.codingPair);
  if (declarationRecovery) {
    assert.deepEqual(actual.contracts.slice(0, originalBinding.contracts.length), originalBinding.contracts, 'Original contract versions remain unchanged');
    const contract = JSON.parse(query('SELECT payload FROM task_contracts WHERE task_id=? ORDER BY version DESC LIMIT 1', activeTaskId)[0].payload);
    for (const key of ['objective', 'scope', 'constraints', 'acceptance', 'decisions', 'risks']) assert.deepEqual(contract[key], previousContract[key], `Recovery retains original ${key}`);
    assertPinnedWorker();
  } else if (!repairMode) {
    assert.deepEqual(actual.contracts, originalBinding.contracts, 'The full immutable original contract survives');
    assert.equal(actual.contractVersion, originalBinding.contractVersion);
  } else {
    assert.deepEqual(binding(completedPredecessorId), completedPredecessorBinding, 'Repair leaves all completed-task contract versions and digests unchanged');
    assert.deepEqual(query('SELECT * FROM runs WHERE id=?', completedPredecessorId)[0], completedPredecessorRecord,
      'Repair leaves the historical completed run unchanged');
    if (activeContractSnapshot) assert.deepEqual(actual.contracts.slice(0, activeContractSnapshot.length), activeContractSnapshot, 'Continue preserves the frozen check prefix; append-only strengthening remains allowed');
    if (actual.contracts.length) {
      const contract = JSON.parse(query('SELECT payload FROM task_contracts WHERE task_id=? ORDER BY version DESC LIMIT 1', activeTaskId)[0].payload);
      for (const key of ['objective', 'scope', 'constraints', 'acceptance', 'decisions', 'risks']) assert.deepEqual(contract[key], requiredContract[key], `Repair contract retains supplied ${key}`);
      assert.deepEqual(contract.checks.slice(0, requiredContract.checks.length), requiredContract.checks, 'Actual frozen contract includes every exact supplied behavioral check');
      assert.equal(contract.coverageVersion, 1);
      for (const entry of requiredContract.coverage) {
        const actualEntry = contract.coverage.find(item => item.acceptanceIndex === entry.acceptanceIndex);
        assert.equal(actualEntry?.kind, entry.kind); for (const index of entry.checkIndexes) assert.ok(actualEntry.checkIndexes.includes(index));
        for (const name of entry.projectChecks) assert.ok(actualEntry.projectChecks?.includes(name));
      }
      activeContractSnapshot ||= actual.contracts;
    }
  }
  return actual;
};
const capture = async name => {
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http'))
    .webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
  writeFileSync(join(output, `${name}.png`), Buffer.from(png, 'base64'));
};
let start;
async function resume(previous, message, stopAfterProgress) {
  const firstRepair = newRepair && proof.attempts.length === 0;
  const priorIds = new Set(query('SELECT id FROM runs').map(row => row.id)), baseline = snapshotFiles();
  await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Chat admission ${response.status}: ${await response.text()}`);
    await response.body?.cancel();
  }, { conversationId: source.conversation_id, resume: !firstRepair, ...coordinator, message: { content: message, attachments: [] } });
  const admitted = await until(() => query('SELECT id,started,endpoint,model FROM runs WHERE conversation_id=? ORDER BY rowid DESC', source.conversation_id).find(row => !priorIds.has(row.id)), 'new real continuation is admitted', Date.now() + 30000);
  if (compareModel) { assert.equal(admitted.endpoint, coordinator.endpoint); assert.equal(admitted.model, coordinator.model); assertPinnedWorker(); }
  const result = { runId: admitted.id, previousRunId: previous, bindingAtAdmission: assertBinding(admitted.id, previous), activities: [], samples: [] };
  proof.attempts.push(result); persist(); console.log(`continued ${admitted.id}`);
  await page.reload(); await selectBot(page, JSON.parse(source.bot_snapshot).name);
  const chat = page.locator(`[data-conversation-id="${source.conversation_id}"] .sp-rail-item`); await chat.click();
  let previousActivity = '', lastSample = 0;
  const terminal = await until(async () => {
    const current = query('SELECT id,status,error,stats FROM runs WHERE id=?', admitted.id)[0];
    assertTesters();
    if (compareModel) {
      assertPinnedWorker();
      const firstWorker = query('SELECT r.id,r.started,r.endpoint,r.model FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? ORDER BY r.started LIMIT 1', admitted.id)[0];
      if (firstWorker && !result.firstDispatch) {
        const counts = query("SELECT name,count(*) count FROM messages WHERE run_id=? AND role='tool' AND created<? GROUP BY name", admitted.id, firstWorker.started);
        result.firstDispatch = { ...firstWorker, elapsedMs: firstWorker.started - admitted.started,
          inspectionsBeforeDispatch: Object.fromEntries(counts.filter(row => ['read_file','search_files','list_files','history_recall','obs_recall'].includes(row.name)).map(row => [row.name,row.count])) };
        console.log(`model comparison: dispatched worker ${firstWorker.id} after ${result.firstDispatch.elapsedMs}ms`); persist();
      }
    }
    const activity = query('SELECT phase,task_phase,step_label,stalled_steps FROM run_activity WHERE run_id=?', admitted.id)[0];
    if (JSON.stringify(activity) !== previousActivity) {
      previousActivity = JSON.stringify(activity); result.activities.push({ elapsedMs: Date.now() - admitted.started, ...activity });
      console.log(`${admitted.id}: ${activity?.step_label || activity?.phase || current.status}`); persist();
    }
    if (Date.now() - lastSample >= 10000) {
      lastSample = Date.now(); const before = Date.now();
      let timer;
      try {
        await Promise.race([page.evaluate(() => new Promise(done => requestAnimationFrame(done))),
          new Promise((_done, reject) => { timer = setTimeout(() => reject(new Error('Actual renderer did not respond within 15 seconds')), 15000); })]);
      } finally { clearTimeout(timer); }
      result.samples.push({ elapsedMs: Date.now() - admitted.started, rendererRoundTripMs: Date.now() - before,
        processes: await app.evaluate(({ app }) => app.getAppMetrics().map(item => ({ pid: item.pid, type: item.type,
          cpu: item.cpu.percentCPUUsage, workingSetKiB: item.memory.workingSetSize }))) });
    }
    if (current.status !== 'running') return current;
    if (stopAfterProgress && !result.stopPerformed) {
      const activeWorker = query("SELECT r.id FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? AND r.status='running'", admitted.id).length;
      const changed = activeWorker && changedArtifact(admitted.started, baseline);
      if (changed) {
        result.progressBeforeStop = changed; result.bindingBeforeStop = assertBinding(admitted.id, firstRepair ? null : previous);
        const sent = Date.now(); await api(`/api/runs/${admitted.id}/stop`, undefined, 'POST');
        result.stopAckMs = Date.now() - sent; result.stopPerformed = true; persist();
      }
    }
    return false;
  }, 'the actual continued task reaches a terminal state');
  result.status = terminal.status; result.error = terminal.error; result.stats = JSON.parse(terminal.stats || '{}');
  if (compareModel) {
    result.toolCounts = Object.fromEntries(query("SELECT name,count(*) count FROM messages WHERE run_id=? AND role='tool' GROUP BY name", admitted.id).map(row => [row.name,row.count]));
    assertPinnedWorker();
    if (result.stats.rounds) assert.equal(result.stats.contextLimit, 32768, 'Comparison must retain the actual 32k context limit');
  }
  result.finalBinding = assertBinding(admitted.id, firstRepair ? null : previous);
  const receipt = await api(`/api/runs/${admitted.id}/receipt`);
  writeFileSync(join(output, `${admitted.id}.json`), JSON.stringify(receipt, null, 2));
  result.verificationPassed = receipt.receipt.verification?.passed === true;
  if (result.stopPerformed) {
    assert.equal(terminal.status, 'stopped', terminal.error);
    await until(async () => {
      result.stoppedFamily = family(admitted.id);
      const activity = await api(`/api/runs/${admitted.id}/activity`); result.stopActivity = activity.activity;
      return result.stoppedFamily.every(row => row.status !== 'running') && activity.activity.activeRuns === 0;
    }, 'Stop settles its whole current attempt before app restart', Date.now() + 30000);
    result.savedArtifact = { path: result.progressBeforeStop.path, sha256: hash(join(workspace, result.progressBeforeStop.path)) };
  } else if (stopAfterProgress) result.stopNotExercised = `The attempt ended ${terminal.status} before a persisted-change/active-worker Stop opportunity.`;
  persist(); return result;
}
try {
  if (newRepair) {
    // Authorized test scaffolding is supplied before ordinary task admission.
    // The product HTML remains unchanged; neither the model nor its workspace
    // edits can replace the host tester. The normal planner pins both manifest
    // and direct entry; this driver additionally pins the external tester.
    const fixture = prepareCoffeeAcceptance(root, join(workspace, 'relay-test'));
    Object.assign(pinnedTesters, fixture.pinned);
    proof.suppliedTestFixtures = fixture.files;
    proof.productHashBeforeAdmission = fixture.productHash;
    proof.projectCheckName = projectCheck;
    persist();
  }
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) assert.equal(existsSync(join(stage, name)), false);
  for (const name of credentialNames) assert.equal(existsSync(join(profile, name)), false, `Refuse to replace existing isolated credentials: ${name}`);
  for (const name of credentialNames.filter(name => name !== 'Local State')) if (installedBefore[name]) {
    copyFileSync(join(installed, name), join(profile, name)); copiedCredentials.push(name);
  }
  const encryptedKey = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, 'string'); writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } })); copiedCredentials.push('Local State');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: databasePath,
    SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(output, 'logs'), AGENT_WORKSPACE: workspace,
    SPARK_TEAM_VIEW_ON_TASK: 'open', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '',
    REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models') });
  const launcher = join(output, 'launch.cjs');
  writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
  start = async () => {
    app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
    page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => proof.errors.push(error.message));
    await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  };
  phase = repairHistory ? 'continue unfinished repair task' : 'resume original unfinished task'; await start();
  const settings = await api('/api/agent-settings');
  const connection = settings.connections.endpoints.find(item => item.id === source.endpoint);
  assert.ok(connection && (compareModel || /GB300/i.test(connection.label)),
    'Default continuations keep GB300; explicit comparisons validate their exact configured endpoint and model below');
  proof.connection = { id: connection.id, label: connection.label, type: connection.type };
  assert.equal(settings.settings.maxRunSeconds, 0, 'The persisted original task has no app time cap');
  if (compareModel) {
    phase = 'discover actual configured comparison model';
    assert.equal(settings.settings.contextTokens, 32768, 'Keep the existing 32k context setting');
    assert.equal(settings.settings.maxOutputTokens, 16384, 'Keep the existing output ceiling');
    const listed = await api('/api/models');
    const candidates = settings.connections.endpoints.filter(item => requestedCoordinatorEndpoint ? item.id === requestedCoordinatorEndpoint : /NVIDIA/i.test(item.label));
    const matches = candidates.flatMap(item => (listed.endpoints.find(row => row.id === item.id)?.models || [])
      .filter(model => model === requestedCoordinatorModel || model.endsWith(`/${requestedCoordinatorModel}`)).map(model => ({ item, model })));
    const exact = matches.filter(match => match.model === requestedCoordinatorModel), preferred = exact.length ? exact : matches;
    proof.modelComparison.availableMatches = matches.map(({ item, model }) => ({ endpoint: item.id, label: item.label, model, destinationHost: new URL(item.baseUrl).hostname }));
    console.log(JSON.stringify({ modelDiscovery: proof.modelComparison.availableMatches }));
    assert.equal(preferred.length, 1, 'Exactly one configured connection must actually list the requested comparison model');
    const chosen = preferred[0];
    assert.ok(!chosen.item.contextTokens || chosen.item.contextTokens >= 32768, 'Comparison connection must not lower the original context window');
    coordinator = { endpoint: chosen.item.id, model: chosen.model };
    const botList = (await api('/api/bots')).bots;
    comparisonBotBefore = botList.find(bot => bot.id === originalBinding.ownerBotId);
    assert.ok(comparisonBotBefore && comparisonBotBefore.id !== originalBinding.codingPair.workerBotId);
    proof.modelComparison.selected = { ...coordinator, label: chosen.item.label, type: chosen.item.type };
    proof.modelComparison.destinationHost = new URL(chosen.item.baseUrl).hostname;
    proof.modelComparison.limits = { contextTokens: settings.settings.contextTokens, maxOutputTokens: settings.settings.maxOutputTokens };
    proof.modelComparison.coordinatorBefore = { id: comparisonBotBefore.id, endpoint: comparisonBotBefore.endpoint, model: comparisonBotBefore.model };
    if (discoverModelOnly) {
      comparisonBotBefore = undefined;
      proof.modelComparison.discoveryOnly = true;
      proof.modelComparison.noTaskAdmitted = proof.attempts.length === 0;
      console.log(JSON.stringify({ discovered: proof.modelComparison.selected, destinationHost: proof.modelComparison.destinationHost,
        limits: proof.modelComparison.limits, noTaskAdmitted: true }));
      throw new ComparisonDiscoveryComplete();
    }
    await api('/api/bots', { action: 'model', id: comparisonBotBefore.id, ...coordinator }, 'POST');
    assertPinnedWorker(); persist();
    console.log(`model comparison: coordinator ${chosen.item.label} / ${coordinator.model}; pinned Mia unchanged`);
    phase = 'model comparison continuation';
  }
  const findings = currentFeedback
    ? `Independent real-Chrome checks of the CURRENT artifact (SHA256 ${currentFeedback.artifactSha256}) passed: ${currentFeedback.passedChecks.join(', ') || 'none'}. The following checks failed; inspect the actual behavior and repair the implementation, distinguishing any selector mismatch from a product defect:\n${currentFeedback.failures.map(item => `- ${item.name}: ${item.error}`).join('\n')}`
    : 'Historical independent checks of an EARLIER 25,939-byte version reported nonfunctional search, sort, browse persistence and Details controls, typed quantity reverting after reload, Tab escaping the cart, and missing later-checklist features. The artifact has since been edited; those findings are NOT claims about its current state. Inspect and test the actual current files before deciding which defects remain.';
  const repairInstructions = `The existing relay-test/package.json test script and relay-acceptance.cjs entry and all host testers remain immutable. Ordinary verify_task selects the existing pinned project test named ${projectCheck}; require all eighteen real Chrome scenarios to pass. Do not replace the test, add arbitrary command acceptance checks, fabricate evidence, or change product behavior to special-case the tester. Preserve real number inputs; the project test exercises their typing and invalid values. Have Mia implement. After the last implementation change, have Einstein read the final current relay-test/index.html and inspect actual behavior before returning a read-only review; an earlier review is stale. Have Spark personally read current source after the last change and execute verification. Preserve every original requirement, existing frozen check and coverage reference; only permitted append-only strengthening may add evidence. No publication, purchases, external services or native print dialogs.`;
  const prompt = declarationRecovery
    ? 'Continue this SAME unfinished task with its current requirements and saved work. Earlier attempts mislabeled relay-test/images as a file and the unchanged nocturne-demo reference as a produced output. Supply verify_task outputs with the actual individual delivered files only. The harness can reconcile proven declaration mistakes while retaining their historical evidence, original acceptance checks and hash-bound inputs; it still requires current source review and executed checks. Inspect the actual files and finish the existing task. Do not reset the contract, weaken requirements, or rewrite supplied tests. If behavior needs repair, use Mia and obtain a fresh Einstein review after the last change. Spark must inspect current source and execute verification. Preserve nocturne-demo and return a working clickable preview link with honest verification. No publication, purchases, payment services or native print dialogs.'
    : repairHistory
    ? `Continue the SAME unfinished repair task after its previous incomplete attempt. This is normal Continue, not a new task. Preserve its task identity, all saved work and existing contract versions. The original completed predecessor remains historical evidence and must not be rewritten. Do not recreate or replace the supplied test fixtures.\n\n${findings}\n\n${repairInstructions}\n\nUse the existing current contract as the authoritative complete scope; do not reset it or remove any later strengthening. Continue until every requirement has passing executed evidence. Return the working preview link with exact verification.`
    : newRepair
    ? `Start a NEW repair task in this existing Spark/Mia conversation. The preceding task was marked completed but independent real-browser tests rejected the deliverable. Do not reopen, mutate, or relabel that historical completed task or its frozen contract. Preserve nocturne-demo.\n\n${findings}\n\nRepair the complete original feature scope below through Mia. After the last implementation change, have Einstein read the final current relay-test/index.html and inspect actual behavior before returning a read-only review; an earlier review is stale. Have Spark execute the supplied checks on current bytes. Use set_task_contract with this exact JSON before actions; preserve all acceptance requirements and checks. The existing relay-test/package.json test script and relay-acceptance.cjs entry are explicitly supplied by the user/tester. Ordinary verify_task automatically selects the pinned project check named ${projectCheck}; its real Chrome suite covers all eighteen scenarios. Do not add an arbitrary command acceptance check. This test launches isolated real Chrome with network blocked and no native print dialog, writes evidence outside the editable workspace, and must exit 0 with all scenarios passing. The manifest, entry and host tester are immutable: do not edit, replace, copy, suppress, or special-case them. Source substrings or successful page load are not substitutes. If a test fails, repair actual behavior and rerun verification. Native setup fill supports text inputs/textarea only; preserve real number inputs and let the existing project test exercise their typing and invalid values. No publication, purchases, external services or native print dialogs.\n\n${JSON.stringify(requiredContract)}\n\nDo not claim completion until every supplied behavior has passing executed evidence. Return a clickable preview link and honest exact verification.`
    : `Continue the SAME unfinished task and its full original feature checklist and acceptance contract. Do not replace or narrow that contract. Previous attempts left the implementation incomplete.\n\n${findings}\n\nThis is evidence and feedback on the existing requested scope, not a new task or a replacement checklist. The work remains incomplete. Have Mia implement and repair the actual current files, have Einstein review the implemented behavior, and have Spark inspect changed source and execute concrete interactive checks. Continue through ALL features of the ORIGINAL checklist until complete. Preserve nocturne-demo. Return a clickable preview and honest executed verification. No publication, payment service, purchases or native print dialogs.`;
  proof.feedbackEvidence = declarationRecovery ? { sourceRunId, kind: 'actual directory and unchanged-input declaration regressions' } : currentFeedback || { historicalOnly: true, path: 'tests/.tmp/independent-coffee-1793692135241/proof.json' };
  proof.prompt = prompt;
  const first = await resume(sourceRunId, prompt, exerciseStop); let final = first;
  if (first.stopPerformed) {
    phase = 'restart after real persisted progress'; await app.close(); await start();
    assert.equal(hash(join(workspace, first.savedArtifact.path)), first.savedArtifact.sha256, 'Actual saved work survives app restart unchanged');
    if (repairMode) assert.deepEqual(binding(first.runId).contracts.slice(0, activeContractSnapshot.length), activeContractSnapshot);
    else assert.deepEqual(binding(first.runId).contracts, originalBinding.contracts);
    proof.progressSurvivedRestart = true;
    phase = 'finish original task after explicit Continue';
    final = await resume(first.runId, 'Continue the task I stopped. Preserve the complete original checklist and acceptance contract. Inspect saved progress, finish the missing implementation through Mia, review and test the actual UI until the original task is complete.', false);
  }
  proof.finalRunId = final.runId; proof.taskCompleted = final.status === 'completed';
  assert.equal(final.status, 'completed', final.error);
  assert.equal(final.verificationPassed, true, 'The original immutable contract passes after the actual repair');
  if (declarationRecovery) {
    const events = query("SELECT payload FROM task_events WHERE task_id=? AND type='artifact_directory_declaration_corrected'", activeTaskId).map(row => JSON.parse(row.payload));
    proof.directoryCorrectionEvents = events;
    assert.ok(events.some(event => event.path.replaceAll('\\', '/') === 'relay-test/images' && event.files.length > 0 && event.acceptanceUnchanged && event.requiresVerification));
    assert.equal(hashValue(query('SELECT * FROM runs WHERE id=?', sourceRunId)[0]), sourceRecordHash, 'Historical failed attempt remains unchanged');
  }
  if (repairMode) assertRepairParticipants(final.runId, (await api(`/api/runs/${final.runId}/receipt`)).receipt);
  const activity = await api(`/api/runs/${final.runId}/activity`); proof.finalActivity = activity.activity;
  assert.equal(activity.phase, 'done'); assert.equal(activity.running, false);
  const team = page.getByRole('tab', { name: 'Team', exact: true });
  if (!await team.isVisible()) await page.getByRole('button', { name: 'Team', exact: true }).click(); await team.click();
  await until(async () => await page.locator('.sp-team-footer [aria-current="step"]').textContent().catch(() => null) === 'Done', 'Team displays the completed current attempt', Date.now() + 20000);
  await capture('same-task-completed');
  assert.equal(hash(originalProject), originalProjectHash, 'Original nocturne-demo is unchanged');
  assert.deepEqual(proof.errors, []);
  proof.stopRestartVerified = Boolean(first.stopPerformed && proof.progressSurvivedRestart);
  if (!repairMode && !declarationRecovery) assert.ok(proof.stopRestartVerified, 'Task completed, but new-build Stop/restart coverage was not exercised; this validation remains incomplete');
  // A new repair that finishes before the Stop opportunity is still a valid
  // repair. Report Stop as unexercised; existing separate same-task restart
  // proofs supply that coverage. Never delay useful completion to pad duration.
  proof.passed = true;
} catch (error) {
  if (error instanceof ComparisonDiscoveryComplete) proof.modelComparison.discoverySucceeded = true;
  else { proof.failure = { phase, message: error.message }; process.exitCode = 1; }
  if (!(error instanceof ComparisonDiscoveryComplete) && page && !page.isClosed()) {
    for (const attempt of proof.attempts) try { writeFileSync(join(output, `${attempt.runId}.json`), JSON.stringify(await api(`/api/runs/${attempt.runId}/receipt`), null, 2)); } catch {}
    await capture('failure').catch(() => {});
  }
} finally {
  if (page && !page.isClosed()) {
    for (const run of activeTaskId ? query("SELECT r.id FROM runs r JOIN task_attempts a ON a.run_id=r.id WHERE a.task_id=? AND r.status='running'", activeTaskId) : []) {
      try { await api(`/api/runs/${run.id}/stop`, undefined, 'POST'); } catch {}
    }
    if (comparisonBotBefore) {
      try {
        await api('/api/bots', { action: 'model', id: comparisonBotBefore.id, endpoint: comparisonBotBefore.endpoint, model: comparisonBotBefore.model }, 'POST');
        const restored = (await api('/api/bots')).bots.find(bot => bot.id === comparisonBotBefore.id);
        proof.modelComparison.coordinatorRestored = restored.endpoint === comparisonBotBefore.endpoint && restored.model === comparisonBotBefore.model;
        assert.equal(proof.modelComparison.coordinatorRestored, true);
      } catch (error) { proof.passed = false; process.exitCode = 1; proof.errors.push(`Isolated coordinator restoration failed: ${error.message}`); }
    }
  }
  await app?.close().catch(() => {});
  for (const name of copiedCredentials) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = credentialNames.every(name => installedBefore[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  proof.originalFailureProofUnchanged = originalProofHash === (existsSync(join(prior, 'proof.json')) ? hash(join(prior, 'proof.json')) : null);
  proof.originalProjectUnchanged = hash(originalProject) === originalProjectHash;
  if (repairMode) {
    proof.hostTestersUnchanged = Object.entries(pinnedTesters).every(([file, expected]) => hash(file) === expected);
    proof.completedPredecessorUnchanged = JSON.stringify(binding(completedPredecessorId)) === JSON.stringify(completedPredecessorBinding)
      && JSON.stringify(query('SELECT * FROM runs WHERE id=?', completedPredecessorId)[0]) === JSON.stringify(completedPredecessorRecord);
    if (!proof.hostTestersUnchanged || !proof.completedPredecessorUnchanged) { proof.passed = false; process.exitCode = 1; }
  }
  if (repairHistory) {
    proof.priorRepairProofUnchanged = hash(repairProofPath) === proof.repairProofSha256;
    proof.sourceAttemptUnchanged = hashValue(query('SELECT * FROM runs WHERE id=?', sourceRunId)[0]) === sourceRecordHash;
    proof.sourceContractPrefixUnchanged = JSON.stringify(binding(sourceRunId).contracts.slice(0, originalBinding.contracts.length)) === JSON.stringify(originalBinding.contracts);
    if (!proof.priorRepairProofUnchanged || !proof.sourceAttemptUnchanged || !proof.sourceContractPrefixUnchanged) { proof.passed = false; process.exitCode = 1; }
  }
  if (compareModel) {
    proof.modelComparison.pinnedWorkerUnchanged = query('SELECT config FROM coding_tasks WHERE task_id=?', originalBinding.taskId)[0].config === pinnedCodingConfig;
    if (!proof.modelComparison.pinnedWorkerUnchanged || comparisonBotBefore && !proof.modelComparison.coordinatorRestored) { proof.passed = false; process.exitCode = 1; }
  }
  if (!proof.installedConfigurationUnchanged || !proof.originalFailureProofUnchanged || !proof.originalProjectUnchanged) {
    proof.passed = false; process.exitCode = 1; proof.failure ||= { phase: 'isolation', message: 'An original input or installed credential configuration changed' };
  }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, proof: join(output, 'proof.json') }));
