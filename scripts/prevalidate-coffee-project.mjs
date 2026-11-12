// Real production project planner and command runner, without model/API calls.
// node --experimental-strip-types --import ./tests/register.mjs
// scripts/prevalidate-coffee-project.mjs <isolated workspace>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareCoffeeAcceptance } from './coffee-repair-fixture.mjs';
import { coffeeRepairContract } from './coffee-repair-checks.mjs';
import { planProjectChecks, runProjectChecks } from '../lib/review/projectChecks.ts';
import { contractCoverage } from '../lib/contractCoverage.ts';
import { closeDb, setSetting } from '../lib/storage/db.ts';

const root = dirname(dirname(fileURLToPath(import.meta.url))), workspace = resolve(process.argv[2]);
assert.ok(workspace.startsWith(join(root, 'tests', '.tmp')));
const output = join(root, 'tests', '.tmp', `coffee-project-preflight-${Date.now()}`); mkdirSync(output, { recursive: true });
process.env.SPARK_CHAT_DB = ':memory:'; process.env.SPARK_AGENT_HOME = join(output, 'agent');
const proof = { actualProductionPlanner: true, actualCommandRunner: true, actualChrome: true, actualModel: false, sourceEdited: false, passed: false };
try {
  const fixture = prepareCoffeeAcceptance(root, join(workspace, 'relay-test')); Object.assign(proof, { fixture });
  // This ephemeral in-memory setting is only for the standalone preflight.
  // The real app will use its own persisted runtime; the driver does not alter it.
  setSetting('development.node', process.execPath);
  const plan = planProjectChecks(['relay-test/index.html'], workspace); proof.plan = plan;
  assert.ok(plan.checks.some(item => item.kind === 'project' && item.check.description === 'Existing project test: relay-test'));
  const contract = coffeeRepairContract('Existing project test: relay-test', JSON.parse(readFileSync(join(dirname(workspace), 'proof.json'), 'utf8')).endurance.prompt);
  const declared = contractCoverage(contract); assert.deepEqual(declared.errors, [], 'The declared mapping is valid; runtime evidence is still required');
  const started = Date.now(); const actual = await runProjectChecks(plan, workspace); proof.durationMs = Date.now() - started; proof.actual = actual;
  assert.equal(actual.results.length, 1); assert.equal(actual.results[0].passed, false, 'The known defective product must be rejected');
  assert.equal(actual.results[0].evidence.exitCode, 1, 'The full actual suite ran and returned its failures');
  assert.equal(actual.results[0].evidence.timedOut, false, 'The existing project-test time allowance was sufficient');
  assert.equal(contractCoverage(contract, [], actual.results).complete, false, 'A failing pinned project test leaves requirements unverified');
  for (const [file, expected] of Object.entries(fixture.pinned)) assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), expected);
  assert.equal(createHash('sha256').update(readFileSync(join(workspace, 'relay-test/index.html'))).digest('hex'), fixture.productHash);
  proof.passed = true;
} catch (error) { proof.error = error.stack; process.exitCode = 1; }
finally { closeDb(); writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); }
console.log(JSON.stringify({ proof: join(output, 'proof.json'), passed: proof.passed, error: proof.error }));
