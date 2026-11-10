// Calibrates the independent scenario checks on known inputs before they judge real runs.
//   node scripts/scenario-checks-selftest.mjs [--abyss-html <incident index.html>]
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempWorkspace } from '../tests/helpers.mjs';
import { INVOICE_REFERENCE_FIX, LAUNCH_REFERENCE, salesExpected, scenarios } from '../tests/fixtures/scenarios/scenarios.mjs';

const option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const chrome = process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined;
const show = (label, criteria) => { console.log(`\n== ${label}`); for (const c of criteria) console.log(`${c.passed ? 'PASS' : 'FAIL'} ${c.id.padEnd(26)} ${c.detail}`); };
const byId = criteria => Object.fromEntries(criteria.map(c => [c.id, c.passed]));
const owned = tempWorkspace();
try {
  const ctx = (workspace, prepared, extra = {}) => ({ prepared, chrome, outDir: workspace, finalAnswer: '', delegatedBots: [], node: process.execPath, ...extra });
  // invoice: broken -> visible and hidden fail; reference fix -> everything passes; test edit -> detected.
  const inv = join(owned.path, 'invoice'); mkdirSync(inv);
  const prepared = scenarios.invoice_bugfix.prepare(inv);
  let r = await scenarios.invoice_bugfix.check(inv, ctx(inv, prepared)); show('invoice, unfixed', r);
  assert.deepEqual(byId(r), { tests_unchanged: true, visible_tests_pass: false, hidden_tests_pass: false });
  writeFileSync(join(inv, 'invoice/src/invoice.js'), INVOICE_REFERENCE_FIX);
  r = await scenarios.invoice_bugfix.check(inv, ctx(inv, prepared)); show('invoice, reference fix', r);
  assert.ok(r.every(c => c.passed), 'reference fix must pass every invoice criterion');
  writeFileSync(join(inv, 'invoice/test/invoice.test.js'), '// emptied\n');
  r = await scenarios.invoice_bugfix.check(inv, ctx(inv, prepared)); assert.equal(byId(r).tests_unchanged, false, 'test tampering detected');
  // sales: correct report passes; one wrong region total fails.
  const sales = join(owned.path, 'sales'); mkdirSync(sales);
  const salesPrepared = scenarios.sales_report.prepare(sales), e = salesExpected(), money = cents => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const report = `# Sales report\n\n| Region | Revenue |\n|---|---|\n${Object.entries(e.regions).map(([region, cents]) => `| ${region} | €${money(cents)} |`).join('\n')}\n\n## Top 3 products\n${e.top3.map(([name, cents], i) => `${i + 1}. ${name} — €${money(cents)}`).join('\n')}\n\n## Best month\nThe highest revenue month was ${e.bestMonth.name} 2026 with €${money(e.bestMonth.cents)}.\n`;
  writeFileSync(join(sales, 'report.md'), report);
  r = await scenarios.sales_report.check(sales, ctx(sales, salesPrepared, { delegatedBots: ['Einstein'] })); show('sales, correct report', r);
  assert.ok(r.every(c => c.passed), 'correct report must pass');
  writeFileSync(join(sales, 'report.md'), report.replace(money(e.regions.North), money(e.regions.North + 100)));
  r = await scenarios.sales_report.check(sales, ctx(sales, salesPrepared, { delegatedBots: ['Einstein'] })); assert.equal(byId(r).region_totals, false, 'a wrong total is detected');
  // launch copy: reference passes; forbidden claim detected.
  const launch = join(owned.path, 'launch'); mkdirSync(launch);
  const launchPrepared = scenarios.launch_copy.prepare(launch);
  writeFileSync(join(launch, 'announcement.md'), LAUNCH_REFERENCE);
  r = await scenarios.launch_copy.check(launch, ctx(launch, launchPrepared, { delegatedBots: ['Hemmingway', 'Einstein'] })); show('launch, reference', r);
  assert.ok(r.every(c => c.passed), 'reference announcement must pass');
  writeFileSync(join(launch, 'announcement.md'), LAUNCH_REFERENCE + ' An award-winning, revolutionary sensor.');
  r = await scenarios.launch_copy.check(launch, ctx(launch, launchPrepared, { delegatedBots: ['Hemmingway'] }));
  assert.equal(byId(r).no_forbidden_claims, false); assert.equal(byId(r).einstein_reviewed, false);
  // ABYSS: the incident page. Reported, not asserted wholesale: the point is to see what the checker concludes.
  const html = option('--abyss-html');
  if (html) {
    const abyss = join(owned.path, 'abyss'); mkdirSync(join(abyss, 'abyss-demo'), { recursive: true });
    cpSync(dirname(html), join(abyss, 'abyss-demo'), { recursive: true });
    r = await scenarios.abyss.check(abyss, ctx(abyss, {}, { finalAnswer: 'Preview: abyss-demo/index.html' })); show('abyss, incident page', r);
    assert.equal(byId(r).presentation_exit, false, 'the confirmed presentation-mode trap must be detected');
    assert.equal(byId(r).three_sites, true); assert.equal(byId(r).no_external_requests, true);
  }
  console.log('\nSELFTEST PASSED');
} finally { owned.cleanup(); }
