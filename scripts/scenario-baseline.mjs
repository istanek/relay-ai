// Real-model, real-desktop scenario baseline (harness simplification, phase 0).
//
// Runs realistic tasks end to end in the actual Electron app with an ISOLATED profile and workspace,
// using the user's own model connections, and judges each outcome with an INDEPENDENT check
// (tests/fixtures/scenarios/scenarios.mjs) that never trusts the harness's verdict.
//
//   node scripts/scenario-baseline.mjs --run --stage <built stage> --label <name> [--only abyss,invoice_bugfix] [--repeat 1]
//
// Personal data: the user's config.env, encrypted config.secrets.json and Chromium "Local State" (the key that opens
// them, DPAPI/Keychain-bound to this OS user) are COPIED into the run's profile so the same connections work, and
// deleted from it when the run ends. Bot personalities/teammates come from the user's bot_profiles (read-only);
// chats, memories and journals are never copied. Nothing is written to the user's profile.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { scenarios } from '../tests/fixtures/scenarios/scenarios.mjs';

assert.ok(process.argv.includes('--run'), 'Explicit real-model opt-in required: --run');
const option = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(option('--stage', ''));
const label = option('--label', `baseline-${Date.now()}`);
const only = option('--only', Object.keys(scenarios).join(',')).split(',').filter(Boolean);
const repeat = Number(option('--repeat', '1'));
const userProfile = option('--user-profile', process.platform === 'win32' ? join(process.env.APPDATA, 'spark-chat')
  : process.platform === 'darwin' ? join(homedir(), 'Library/Application Support/spark-chat') : join(homedir(), '.config/spark-chat'));
const chrome = option('--chrome', process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
assert.ok(existsSync(join(stage, 'electron/main.js')) && existsSync(join(stage, '.next-release/BUILD_ID')), `Not a built stage: ${stage}`);
for (const id of only) assert.ok(scenarios[id], `Unknown scenario ${id}`);
assert.ok(Number.isInteger(repeat) && repeat >= 1 && repeat <= 10, '--repeat 1..10');
const outRoot = join(root, 'tests/.tmp/scenario-baseline', label);
mkdirSync(outRoot, { recursive: true });
const buildId = readFileSync(join(stage, '.next-release/BUILD_ID'), 'utf8').trim();
const source = existsSync(join(stage, 'release-source.json')) ? JSON.parse(readFileSync(join(stage, 'release-source.json'), 'utf8')) : null;

// The incident team (run mw9ieapubdn10w): coordinator and coding worker as they were then, others as configured now.
const TEAM_MODELS = { Spark: ['custom', 'GLM-5.3-Flash-EXL3'], Mia: ['local_llama', 'Qwen3.8-27B-UD-Q4_K_M'] };
// The incident's coordinator ran with a 32,768-token window (receipt contextLimit/contextSource "setting"); the user's
// "Spark 2X" connection has since been set to 1,000,000. The COPY in the test profile is pinned to the incident value.
const CONNECTION_CONTEXT = Object.fromEntries(option('--connection-context', 'CUSTOM=32768').split(',').filter(Boolean).map(pair => pair.split('=')));
const SECRET_FILES = ['config.env', 'config.secrets.json', 'Local State'];
// Copies of keys must never outlive a run, including one killed before its finally block (previous aborted runs).
function sweepSecretCopies() {
  const base = join(root, 'tests/.tmp/scenario-baseline'); if (!existsSync(base)) return;
  for (const label of readdirSync(base)) for (const run of existsSync(join(base, label)) && statSync(join(base, label)).isDirectory() ? readdirSync(join(base, label)) : [])
    for (const name of SECRET_FILES) rmSync(join(base, label, run, 'profile', name), { force: true });
}
sweepSecretCopies();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { sweepSecretCopies(); process.exit(130); });
process.on('exit', sweepSecretCopies);

function userTeam() {
  const db = new DatabaseSync(join(userProfile, 'spark-chat.db'), { readOnly: true });
  try {
    const value = key => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
    return { bots: JSON.parse(value('bot_profiles')), harness: JSON.parse(value('harness.settings')) };
  } finally { db.close(); }
}

async function runOne(id, attempt) {
  const scenario = scenarios[id], out = join(outRoot, `${id}-${attempt}`);
  assert.ok(!existsSync(out), `Evidence must not be replaced: ${out}`);
  const profile = join(out, 'profile'), workspace = join(out, 'workspace');
  mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
  const result = { scenario: id, attempt, title: scenario.title, buildId, sourceCommit: source?.commit ?? source?.sourceCommit ?? null,
    startedAt: new Date().toISOString(), dialogs: [], approvals: [], harness: null, independent: null, error: null };
  const save = () => writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2));
  const prepared = scenario.prepare(workspace) ?? {};
  // Copy only what the connections need; removed again in finally.
  const secrets = SECRET_FILES;
  for (const name of secrets) if (existsSync(join(userProfile, name))) copyFileSync(join(userProfile, name), join(profile, name));
  let configText = readFileSync(join(profile, 'config.env'), 'utf8');
  for (const [connection, tokens] of Object.entries(CONNECTION_CONTEXT)) {
    const key = `LLM_${connection.toUpperCase()}_CONTEXT_TOKENS`;
    configText = new RegExp(`^${key}=.*$`, 'm').test(configText) ? configText.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${tokens}`) : `${configText.trimEnd()}\n${key}=${tokens}\n`;
  }
  writeFileSync(join(profile, 'config.env'), configText);
  result.connectionContext = CONNECTION_CONTEXT;
  const team = userTeam();
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|TYPESAFE_|SEARCH_|OLLAMA_|REDUCER_|OBSIDIAN_|IMAGE_GENERATOR_|X_SEARCH_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: '.next-release', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: workspace,
    SPARK_MCP_HIDDEN: '*', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false',
    // Never manage or replace the user's running llama-server: managed models get a separate empty folder and port.
    LLAMA_MODEL_DIRS: join(out, 'no-managed-models'), LLAMA_PORT: '18993' });
  let app, page;
  const query = (sql, ...params) => { const db = new DatabaseSync(env.SPARK_CHAT_DB, { readOnly: true }); try { return db.prepare(sql).all(...params); } finally { db.close(); } };
  const api = (path, body) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json(); if (!response.ok) throw Error(`${path}: ${response.status}: ${data.error}`); return data;
  }, { path, body });
  try {
    app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
      args: [join(stage, 'electron/main.js')], cwd: launchFolder(join(out, 'launch')), env, timeout: 90000 });
    page = await appWindow(app); page.setDefaultTimeout(45000);
    await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
    // Team: start from the bundled default team, mirror the user's bots by name, add the missing ones.
    let roster = (await api('/api/bots')).bots;
    const byName = name => roster.find(bot => bot.name === name);
    for (const bot of team.bots) if (!byName(bot.name)) {
      const { id: _id, teammates: _t, ...rest } = bot; roster = (await api('/api/bots', { ...rest, teammates: [] })).bots;
    }
    const idMap = Object.fromEntries(team.bots.map(bot => [bot.id, byName(bot.name)?.id]).filter(([, mapped]) => mapped));
    for (const bot of team.bots) {
      const target = byName(bot.name); if (!target) continue;
      const [endpoint, model] = TEAM_MODELS[bot.name] ?? [bot.endpoint, bot.model];
      roster = (await api('/api/bots', { ...bot, id: target.id, endpoint, model, teammates: (bot.teammates ?? []).map(t => idMap[t]).filter(Boolean) })).bots;
    }
    result.team = roster.map(bot => ({ name: bot.name, endpoint: bot.endpoint, model: bot.model }));
    const settings = await api('/api/agent-settings');
    await api('/api/agent-settings', { ...settings.settings, ...team.harness, revision: settings.revision });
    const mia = byName('Mia');
    if (mia) result.codingConfig = await api('/api/coding-orchestration', { orchestratorBotId: 'spark', workerBotId: mia.id, maxRepairs: 1, autoRouting: true });
    result.harnessSettings = team.harness;
    let conversationId = (await api('/api/conversations', { title: `${id} ${attempt}`, bot_id: 'spark' })).conversation.id;
    result.conversationId = conversationId; save();
    await page.reload(); await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
    await page.waitForTimeout(1500);
    const sentAt = Date.now();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(scenario.prompt);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const started = Date.now(), deadline = started + scenario.timeoutMinutes * 60000;
    // Follow the conversation the app actually used: the UI may open a new chat instead of the prepared one
    // (seen in an aborted first attempt). The first run started after sending is the root run.
    let rootRun = null;
    for (let waited = 0; waited < 180000 && !rootRun; waited += 1000) {
      await handleDialogs(page, result);
      rootRun = query('SELECT id, conversation_id, endpoint, model FROM runs WHERE started >= ? ORDER BY started LIMIT 1', sentAt - 1000)[0];
      if (!rootRun) await new Promise(done => setTimeout(done, 1000));
    }
    if (!rootRun) throw new Error('The prompt did not start any run within 180 s.');
    result.uiConversation = { prepared: conversationId, actual: rootRun.conversation_id, rootRunId: rootRun.id, endpoint: rootRun.endpoint, model: rootRun.model };
    result.conversationId = conversationId = rootRun.conversation_id; save();
    let idleSince = null;
    while (Date.now() < deadline) {
      await handleDialogs(page, result);
      const running = query("SELECT id FROM runs WHERE status='running'").length;
      const any = query('SELECT id FROM runs WHERE conversation_id=?', conversationId).length;
      const pending = await page.locator('section[aria-label="Approval required"]:visible, dialog[open]:visible, [role=dialog]:visible').count();
      if (any && !running && !pending) { idleSince ??= Date.now(); if (Date.now() - idleSince > 8000) break; } else idleSince = null;
      await new Promise(done => setTimeout(done, 1000));
    }
    if (Date.now() >= deadline) {
      result.timedOut = true;
      for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}).catch(() => {});
      await new Promise(done => setTimeout(done, 5000));
    }
    result.wallMs = Date.now() - started;
    result.harness = harnessFacts(query, conversationId, profile);
    await page.screenshot({ path: join(out, 'app-final.png') }).catch(() => {});
  } catch (error) { result.error = String(error.stack || error); }
  finally {
    if (page && !page.isClosed()) { try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); } catch { /* app closes below */ } }
    await app?.close().catch(() => {});
    for (const name of secrets) rmSync(join(profile, name), { force: true });
    result.secretsRemoved = secrets.every(name => !existsSync(join(profile, name)));
  }
  try {
    const delegatedBots = result.harness?.children?.map(child => child.bot).filter(Boolean) ?? [];
    const criteria = await scenario.check(workspace, { prepared, chrome, outDir: out, finalAnswer: result.harness?.finalAnswer ?? '', delegatedBots, node: process.execPath });
    result.independent = { passed: criteria.every(item => item.passed), criteria };
  } catch (error) { result.independent = { passed: false, error: String(error.stack || error), criteria: [] }; }
  const completed = result.harness?.status === 'completed', passed = result.independent?.passed === true;
  result.classification = completed ? passed ? 'true_complete' : 'false_complete' : passed ? 'false_failure' : 'true_failure';
  result.endedAt = new Date().toISOString(); save();
  return result;
}

const DIALOG_POLICY = 'coding team: use it (as in the incident); task transfer / specialist suggestion: stay with Spark; handoff and browser approvals: approve; schedules: decline; risky commands: reject';
async function handleDialogs(page, result) {
  const click = async (scope, name, kind) => { const button = scope.getByRole('button', { name, exact: false }).first(); if (await button.isVisible().catch(() => false)) { await button.click().catch(() => {}); result.dialogs.push({ at: new Date().toISOString(), kind, choice: String(name) }); return true; } return false; };
  const team = page.locator('dialog[aria-label="Choose who writes the code"]');
  if (await team.isVisible().catch(() => false)) return click(team, / writes it, .+ reviews$/, 'coding_team');
  const transfer = page.locator('dialog[aria-label="Confirm task transfer"]');
  if (await transfer.isVisible().catch(() => false)) return click(transfer, /^Stay with/, 'task_transfer');
  const specialist = page.getByRole('dialog', { name: 'Suggested specialist' });
  if (await specialist.isVisible().catch(() => false)) return click(specialist, /^Continue with/, 'specialist');
  const approval = page.locator('section[aria-label="Approval required"]').first();
  if (await approval.isVisible().catch(() => false)) {
    const text = (await approval.innerText().catch(() => '')).slice(0, 600);
    result.approvals.push({ at: new Date().toISOString(), text });
    return await click(approval, /^Transfer to/, 'handoff_approval') || await click(approval, /^Allow once/, 'browser_approval')
      || await click(approval, /^Don't schedule/, 'schedule') || await click(approval, /^Reject and stop|^Don't allow|^Keep /, 'rejected');
  }
  return false;
}

function harnessFacts(query, conversationId, profile) {
  const runs = query('SELECT * FROM runs WHERE conversation_id=? ORDER BY started', conversationId);
  const rootRun = runs.at(-1); if (!rootRun) return { status: 'no_run' };
  const stats = (() => { try { return JSON.parse(rootRun.stats || '{}'); } catch { return {}; } })();
  const childIds = [...query('SELECT run_id FROM delegated_runs WHERE parent_run_id IN (' + runs.map(() => '?').join(',') + ')', ...runs.map(run => run.id)),
    ...query("SELECT run_id FROM coding_workers WHERE parent_run_id IN (" + runs.map(() => '?').join(',') + ')', ...runs.map(run => run.id))].map(row => row.run_id);
  const children = childIds.map(id => query('SELECT * FROM runs WHERE id=?', id)[0]).filter(Boolean).map(run => {
    let bot = null; try { bot = JSON.parse(run.bot_snapshot || 'null')?.name ?? null; } catch { /* older row */ }
    return { id: run.id, status: run.status, bot, model: run.model, ms: (run.ended ?? 0) - run.started, error: (run.error || '').slice(0, 300) };
  });
  const task = query('SELECT * FROM task_attempts WHERE run_id=?', rootRun.id)[0];
  const contractVersions = task ? query('SELECT COUNT(*) n FROM task_contracts WHERE task_id=?', task.task_id)[0].n : 0;
  const events = task ? query('SELECT type, COUNT(*) n FROM task_events WHERE task_id=? GROUP BY type', task.task_id) : [];
  const toolFailures = query("SELECT name, COUNT(*) n FROM messages WHERE run_id=? AND role='tool' AND state='error' GROUP BY name", rootRun.id);
  const finalAnswer = query("SELECT content FROM messages WHERE conversation_id=? AND role='assistant' AND content<>'' ORDER BY rowid DESC LIMIT 1", conversationId)[0]?.content ?? '';
  const log = existsSync(join(profile, 'logs/spark-chat.log')) ? readFileSync(join(profile, 'logs/spark-chat.log'), 'utf8').split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean) : [];
  const guards = log.filter(entry => entry.event === 'run.guard').map(entry => ({ run: entry.runId, guard: entry.guard }));
  const compactions = log.filter(entry => entry.event === 'context.compacted' && entry.runId === rootRun.id);
  return { runs: runs.map(run => ({ id: run.id, status: run.status, error: (run.error || '').slice(0, 600) })), status: rootRun.status, error: (rootRun.error || '').slice(0, 1500),
    rounds: stats.rounds, toolCalls: stats.toolCalls, promptTokens: stats.promptTokens, contextLimit: stats.contextLimit,
    compactions: compactions.length, inputBudget: compactions[0]?.budget ?? null, guards, contractVersions, taskEvents: events, toolFailures, children,
    finalAnswer: finalAnswer.slice(0, 6000) };
}

const all = [];
writeFileSync(join(outRoot, 'run-config.json'), JSON.stringify({ label, stage, buildId, source, only, repeat, dialogPolicy: DIALOG_POLICY, teamModels: TEAM_MODELS, connectionContext: CONNECTION_CONTEXT, startedAt: new Date().toISOString() }, null, 2));
for (let attempt = 1; attempt <= repeat; attempt++) for (const id of only) {
  console.log(`[${new Date().toISOString()}] ${id} #${attempt} ...`);
  const result = await runOne(id, attempt); all.push(result);
  const failed = (result.independent?.criteria ?? []).filter(item => !item.passed).map(item => item.id);
  console.log(`  harness=${result.harness?.status ?? 'n/a'} independent=${result.independent?.passed} -> ${result.classification} (${Math.round((result.wallMs ?? 0) / 1000)} s)${failed.length ? ' failed: ' + failed.join(',') : ''}${result.error ? ' ERROR ' + result.error.split('\n')[0] : ''}`);
  writeFileSync(join(outRoot, 'summary.json'), JSON.stringify(all.map(r => ({ scenario: r.scenario, attempt: r.attempt, harness: r.harness?.status, independent: r.independent?.passed, classification: r.classification,
    wallS: Math.round((r.wallMs ?? 0) / 1000), rounds: r.harness?.rounds, toolCalls: r.harness?.toolCalls, compactions: r.harness?.compactions, guards: r.harness?.guards?.map(g => g.guard), failedCriteria: (r.independent?.criteria ?? []).filter(c => !c.passed).map(c => c.id), error: r.error?.split('\n')[0] ?? null })), null, 2));
}
