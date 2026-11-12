import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempWorkspace } from './helpers.mjs';
import { db, closeDb, getSetting, setSetting } from '../lib/storage/db.ts';
import { harnessSettings, saveHarnessSettings } from '../lib/storage/harnessSettings.ts';
import { saveConfigValues } from '../lib/security/credentials.ts';
import { recoverConfigTransaction } from '../lib/storage/configTransaction.ts';
import { mergeSettingsDraft } from '../lib/client/settingsDraft.ts';
import { GET, POST } from '../app/api/agent-settings/route.ts';
import { GET as accountsGet, POST as accountsPost } from '../app/api/accounts/route.ts';
import { googleAccessRevision } from '../lib/integrations/googleWorkspace.ts';
import { GOOGLE_SERVICE_SCOPES } from '../lib/integrations/googleWorkspaceTypes.ts';

const original = { ...process.env }, cleanup = [];
afterEach(() => { closeDb(); for (const fn of cleanup.splice(0).reverse()) fn(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
function setup() {
  const tmp = tempWorkspace(); cleanup.push(tmp.cleanup);
  process.env.SPARK_CHAT_DB = join(tmp.path, 'settings.db'); process.env.SPARK_CHAT_CONFIG_FILE = join(tmp.path, 'config.env');
  process.env.SPARK_AGENT_HOME = join(tmp.path, 'agent'); process.env.AGENT_WORKSPACE = tmp.path;
  process.env.LLM_ENDPOINTS = 'test'; process.env.LLM_TEST_URL = 'http://127.0.0.1:9/v1'; process.env.LLM_TEST_TYPE = 'openai'; process.env.TYPESAFE_ENABLED = 'false';
  saveHarnessSettings({ ...harnessSettings(), maxOutputTokens: 512 });
  return tmp;
}
const request = body => new Request('http://localhost/api/agent-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('full settings replacements require an observed revision and reject stale editors before any file or DB change', async () => {
  const tmp = setup(), first = await (await GET()).json();
  const missing = await POST(request({ ...first.settings, maxRounds: 12 })); assert.equal(missing.status, 428);
  const winner = await POST(request({ ...first.settings, maxRounds: 13, revision: first.revision })); assert.equal(winner.status, 200);
  const before = getSetting('harness.settings');
  const stale = await POST(request({ ...first.settings, maxRounds: 15, typeSafeApiKey: 'stale-key', revision: first.revision })); assert.equal(stale.status, 409);
  assert.equal(getSetting('harness.settings'), before); assert.equal(existsSync(join(tmp.path, 'config.env')), false);
  assert.notEqual(process.env.TYPESAFE_API_KEY, 'stale-key');
});

test('independent settings edits merge by connection identity; overlapping edits and deleted edited connections conflict', () => {
  const base = { settings: { approvalMode: 'auto', maxRounds: 20 }, connections: { endpoints: [{ id: 'local', label: 'Local', contextTokens: 16000 }] } };
  const mine = structuredClone(base); mine.connections.endpoints[0].label = 'Renamed'; mine.settings.maxRounds = 25;
  const remote = structuredClone(base); remote.settings.approvalMode = 'ask'; remote.connections.endpoints[0].contextTokens = 32000;
  const merged = mergeSettingsDraft(base, mine, remote);
  assert.deepEqual(merged.conflicts, []); assert.equal(merged.value.settings.approvalMode, 'ask'); assert.equal(merged.value.settings.maxRounds, 25);
  assert.deepEqual(merged.value.connections.endpoints, [{ id: 'local', label: 'Renamed', contextTokens: 32000 }]);
  remote.connections.endpoints[0].label = 'Other'; assert.deepEqual(mergeSettingsDraft(base, mine, remote).conflicts, ['connections.endpoints.local.label']);
  remote.connections.endpoints = []; assert.deepEqual(mergeSettingsDraft(base, mine, remote).conflicts, ['connections.endpoints.local']);
});

test('Google access CAS ignores token/status refresh but refuses an old grant draft', async () => {
  setup();
  const account = { id: 'account', subject: 'fixture', email: 'fixture@example.com', enabledServices: ['gmail'], grants: [], grantedScopes: [...GOOGLE_SERVICE_SCOPES.gmail], calendarIds: ['primary'], status: 'connected', connectedAt: 1, updatedAt: 1 };
  const state = { clientId: 'fixture.apps.googleusercontent.com', accounts: [account] };
  setSetting('google_workspace.v1', JSON.stringify(state)); const first = await (await accountsGet()).json();
  account.updatedAt = 999; account.status = 'needs_reauth'; setSetting('google_workspace.v1', JSON.stringify(state));
  assert.equal(googleAccessRevision(), first.revision);
  const save = body => accountsPost(new Request('http://localhost/api/accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  const body = { action: 'update-access', id: 'account', enabledServices: ['gmail'], grants: [{ botId: 'spark', services: ['gmail'] }], revision: first.revision };
  assert.equal((await save(body)).status, 200);
  const stale = await save({ ...body, grants: [] }); assert.equal(stale.status, 409);
  assert.deepEqual(JSON.parse(getSetting('google_workspace.v1')).accounts[0].grants, body.grants);
  const { revision, ...blind } = body; assert.equal((await save(blind)).status, 428);
});

test('a failed settings DB write restores config bytes, runtime values and DB settings together', () => {
  const tmp = setup(), file = join(tmp.path, 'config.env'); writeFileSync(file, 'LLM_TEST_URL=http://before.invalid/v1\n');
  process.env.LLM_TEST_URL = 'http://before.invalid/v1'; const before = getSetting('harness.settings');
  assert.throws(() => saveConfigValues({ LLM_TEST_URL: 'http://after.invalid/v1' }, [], () => { setSetting('harness.settings', '{}'); throw new Error('simulated DB commit failure'); }), /simulated DB/);
  assert.equal(readFileSync(file, 'utf8'), 'LLM_TEST_URL=http://before.invalid/v1\n'); assert.equal(process.env.LLM_TEST_URL, 'http://before.invalid/v1');
  assert.equal(getSetting('harness.settings'), before); assert.equal(existsSync(join(tmp.path, 'config.transaction.json')), false);
});

test('real process interruption recovers uncommitted files, while a committed journal preserves new settings', () => {
  const tmp = setup(), file = join(tmp.path, 'config.env'), database = process.env.SPARK_CHAT_DB;
  writeFileSync(file, 'LLM_TEST_URL=http://before.invalid/v1\nexport LLM_INERT_KEY=do-not-activate\n'); const before = getSetting('harness.settings'); closeDb();
  const root = process.cwd().replaceAll('\\', '/');
  const script = join(tmp.path, 'crash-settings.mjs');
  for (const committed of [false, true]) {
    writeFileSync(script, `import { db, setSetting } from ${JSON.stringify(`file:///${root}/lib/storage/db.ts`)};\nimport { saveConfigValues } from ${JSON.stringify(`file:///${root}/lib/security/credentials.ts`)};\n${committed ? "const handle=db(), exec=handle.exec; handle.exec=function(sql){ const result=exec.call(this,sql); if(sql==='COMMIT') process.exit(43); return result; };" : ''}\nsaveConfigValues({LLM_TEST_URL:'http://after.invalid/v1',LLM_INERT_KEY:'temporary'},[],()=>{setSetting('harness.settings','{\\"maxRounds\\":31}');${committed ? '' : 'process.exit(42);'}});`);
    const child = spawnSync(process.execPath, ['--experimental-strip-types', '--import', './tests/register.mjs', script], { cwd: process.cwd(), env: { ...process.env, SPARK_CHAT_DB: database }, windowsHide: true, encoding: 'utf8' });
    assert.equal(child.status, committed ? 43 : 42, child.stderr);
    assert.equal(existsSync(join(tmp.path, 'config.transaction.json')), true);
    assert.match(readFileSync(file, 'utf8'), /after.invalid/);
    recoverConfigTransaction();
    assert.equal(existsSync(join(tmp.path, 'config.transaction.json')), false);
    if (committed) { assert.match(readFileSync(file, 'utf8'), /after.invalid/); assert.equal(harnessSettings().maxRounds, 31); }
    else { assert.equal(readFileSync(file, 'utf8'), 'LLM_TEST_URL=http://before.invalid/v1\nexport LLM_INERT_KEY=do-not-activate\n'); assert.equal(getSetting('harness.settings'), before); assert.equal(process.env.LLM_INERT_KEY, undefined, 'Recovery must not activate an inert export line'); }
    closeDb();
  }
});
