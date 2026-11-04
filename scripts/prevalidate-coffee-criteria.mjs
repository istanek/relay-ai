// Run proposed real native-browser criteria against the current unchanged
// artifact before asking the model to freeze them for a new repair scope.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { launchFolder } from '../tests/helpers.mjs';
import { coffeeRepairChecks, coffeeRepairUncovered } from './coffee-repair-checks.mjs';

assert.ok(process.argv[2] && process.argv[3], 'Pass a staged app and isolated existing workspace');
const stage = resolve(process.argv[2]), workspace = resolve(process.argv[3]);
const file = join(workspace, 'relay-test', 'index.html'), hash = () => createHash('sha256').update(readFileSync(file)).digest('hex');
const beforeHash = hash(), output = resolve('tests/.tmp', `coffee-criteria-${Date.now()}`), profile = join(output, 'profile');
mkdirSync(profile, { recursive: true });
const proof = { actualElectron: true, actualModel: false, routeMocks: false, sourceEdited: false, file, beforeHash,
  stage, checks: coffeeRepairChecks, uncovered: coffeeRepairUncovered, results: [], prevalidationComplete: false, artifactAccepted: false };
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.verify=(await import(${JSON.stringify(pathToFileURL(join(stage,'electron/html-verifier.js')).href)})).verifyHtml;});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_|OLLAMA_|GOOGLE_)/i.test(key)) delete env[key];
let app;
try {
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(profile), env });
  for (const check of coffeeRepairChecks) {
    const { assertion, selector, expected } = check;
    const value = await app.evaluate(async (_, input) => {
      while (!globalThis.verify) await new Promise(done => setTimeout(done, 10));
      return globalThis.verify(input);
    }, { file, root: workspace, steps: check.steps, assertions: [{ assertion, selector, ...(expected === undefined ? {} : { expected }) }] });
    proof.results.push({ description: check.description, ...value });
  }
  proof.artifactUnchanged = hash() === beforeHash;
  assert.ok(proof.artifactUnchanged); proof.prevalidationComplete = true;
} catch (error) { proof.error = error.message; process.exitCode = 1; }
finally { await app?.close().catch(() => {}); writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); }
console.log(JSON.stringify({ proof: join(output, 'proof.json'), prevalidationComplete: proof.prevalidationComplete,
  passedChecks: proof.results.filter(result => result.passed).length, totalChecks: proof.results.length, artifactAccepted: false }));
