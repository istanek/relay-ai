// Re-judges stored scenario runs with the current independent checks (e.g. after a checker false negative
// was fixed). The run itself is never repeated: only result.json's verdict is recomputed from the saved
// workspace, and the first verdict is kept as independentFirst so every change stays visible.
//   node scripts/scenario-recheck.mjs --label <label> [--only abyss,...] [--dry]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempWorkspace } from '../tests/helpers.mjs';
import { scenarios } from '../tests/fixtures/scenarios/scenarios.mjs';

const option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const label = option('--label'); if (!label) throw new Error('--label is required');
const only = option('--only')?.split(',').map(id => id.trim()).filter(Boolean);
const dry = process.argv.includes('--dry');
const chrome = option('--chrome') ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined);
const dir = join(root, 'tests/.tmp/scenario-baseline', label);
const classify = (completed, passed) => completed ? passed ? 'true_complete' : 'false_complete' : passed ? 'false_failure' : 'true_failure';

for (const name of readdirSync(dir).sort()) {
  const file = join(dir, name, 'result.json');
  if (!existsSync(file)) continue;
  const result = JSON.parse(readFileSync(file, 'utf8'));
  if (only && !only.includes(result.scenario)) continue;
  const scenario = scenarios[result.scenario], workspace = join(dir, name, 'workspace');
  // Fixtures are deterministic, so preparing a scratch copy reproduces the run's baseline hashes.
  const scratch = tempWorkspace();
  let prepared;
  try { prepared = scenario.prepare(scratch.path) ?? {}; } finally { scratch.cleanup(); }
  const outDir = dry ? join(dir, name, 'recheck-dry') : join(dir, name);
  mkdirSync(outDir, { recursive: true });
  const delegatedBots = result.harness?.children?.map(child => child.bot).filter(Boolean) ?? [];
  let independent;
  try {
    const criteria = await scenario.check(workspace, { prepared, chrome, outDir, finalAnswer: result.harness?.finalAnswer ?? '', delegatedBots, node: process.execPath });
    independent = { passed: criteria.every(item => item.passed), criteria };
  } catch (error) { independent = { passed: false, error: String(error.stack || error), criteria: [] }; }
  const before = result.independent, classification = classify(result.harness?.status === 'completed', independent.passed);
  const changed = (before?.criteria ?? []).filter(c => independent.criteria.find(n => n.id === c.id)?.passed !== c.passed).map(c => `${c.id}:${c.passed}->${!c.passed}`);
  console.log(`${name}: ${result.classification} -> ${classification}${changed.length ? ` (${changed.join(', ')})` : ''}`);
  for (const c of independent.criteria.filter(c => !c.passed)) console.log(`   FAIL ${c.id} ${c.detail.slice(0, 160)}`);
  if (dry) continue;
  result.independentFirst ??= before;
  result.independent = { ...independent, recheckedAt: new Date().toISOString() };
  result.classificationFirst ??= result.classification;
  result.classification = classification;
  writeFileSync(file, JSON.stringify(result, null, 2));
}
