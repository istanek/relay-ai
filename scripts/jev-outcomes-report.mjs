#!/usr/bin/env node
// Local read-only evaluation. No default personal-profile lookup, provider calls or model switching.
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
if (!process.execArgv.some(value => value.includes('strip-types'))) {
  const child = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', pathToFileURL(join(root, 'tests/register.mjs')).href, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', cwd: root, windowsHide: true });
  process.exit(child.status ?? 1);
}
const args = process.argv.slice(2);
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const database = option('--db'), shadow = option('--shadow'), output = option('--out');
if (Boolean(database) === Boolean(shadow)) throw new Error('Choose exactly one: --db explicit-history.db or --shadow decision-and-measurements.json; optional --out report.json.');
let report;
if (database) {
  const { readJevOutcomeReport } = await import('../lib/review/jevOutcomeEvaluation.ts');
  const handle = new DatabaseSync(database, { readOnly: true });
  try { handle.exec('BEGIN'); report = readJevOutcomeReport(handle, { since: Number(option('--since') ?? 0), limit: Number(option('--limit') ?? 1000) }); }
  finally { handle.close(); }
} else {
  const { evaluateShadowProposal } = await import('../lib/review/jevShadowEvaluation.ts');
  const input = JSON.parse(readFileSync(shadow, 'utf8'));
  report = evaluateShadowProposal(input.decisionSet, input.proposal, input.measurements ?? []);
}
const text = JSON.stringify(report, null, 2) + '\n';
if (output) { writeFileSync(output, text); console.log(`Local report: ${output}`); } else process.stdout.write(text);
