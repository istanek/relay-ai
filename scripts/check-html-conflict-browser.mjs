// Finish the independent browser assertions on a preserved genuine run. This
// never calls a model or edits the generated HTML/DB; initial failures remain.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = resolve(process.env.SPARK_HTML_CONFLICT_PROOF || '');
assert.match(source.replaceAll('\\', '/'), /\/tests\/\.tmp\/live-html-conflict-[0-9]+\/proof\.json$/);
const original = JSON.parse(readFileSync(source, 'utf8'));
assert.equal(original.actualElectron, true); assert.equal(original.providerMocks, false);
assert.equal(original.run.status, 'completed'); assert.equal(original.checks.originalPreserved, true);
assert.equal(original.checks.siblingVisibleInActualUI, true);
assert.equal(original.checks.structuredAcceptancePassed.length, 4);
assert.ok(original.checks.structuredAcceptancePassed.every(check => check.passed));
const output = dirname(source), file = join(original.workspace, original.checks.actualSibling.path);
const hash = () => createHash('sha256').update(readFileSync(file)).digest('hex');
assert.equal(hash(), original.checks.actualSibling.sha256);
const profile = join(root, 'tests/.tmp', `html-conflict-browser-${Date.now()}`); mkdirSync(profile, { recursive: true });
const { _electron } = process.env.SPARK_PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href) : await import('playwright');
const env = { ...process.env, SPARK_UI_PROFILE: profile, SPARK_UI_URL: 'about:blank' };
delete env.ELECTRON_RUN_AS_NODE;
const proof = { originalProof: source, originalDriverPassed: original.passed, buildId: original.buildId,
  actualElectron: true, modelCalls: 0, artifactModified: false, artifact: file, sha256: hash(), checks: {}, passed: false };
let app;
try {
  app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron.exe'), args: [join(root, 'scripts/ui-shell.cjs')], cwd: profile, env, timeout: 60000 });
  const page = await app.firstWindow(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('heading', { name: 'Night Desk v2', exact: true }).waitFor();
  assert.equal((await page.locator('#count').innerText()).trim(), '0');
  await page.locator('#increment').click(); await page.locator('#increment').click();
  assert.equal((await page.locator('#count').innerText()).trim(), '2');
  assert.deepEqual(errors, []); assert.equal(hash(), proof.sha256);
  proof.checks = { actualBrowserCounter: true, noBrowserErrors: true, artifactBytesUnchanged: true };
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); throw error; }
finally {
  writeFileSync(join(output, 'browser-proof.json'), JSON.stringify(proof, null, 2));
  await app?.close(); console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'browser-proof.json') }));
}
