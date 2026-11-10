// Realistic end-to-end scenarios for the real-model baseline (scripts/scenario-baseline.mjs).
// Each scenario prepares its workspace and has an INDEPENDENT outcome check that never reads the
// harness's own verdict: it inspects the produced files and, for web apps, drives them in Chrome.
// Checks are deliberately behavioral; anything heuristic is labelled so in its criterion detail.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAbyss } from './abyss-check.mjs';

const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const criterion = (id, passed, detail = '') => ({ id, passed: Boolean(passed), detail: String(detail).slice(0, 400) });
const read = path => existsSync(path) ? readFileSync(path, 'utf8') : null;

// ---------------------------------------------------------------- ABYSS (the incident prompt, verbatim)
// Byte-identical to the user message of run mw9ieapubdn10w (the file only adds a trailing newline).
const ABYSS_PROMPT = readFileSync(new URL('./abyss-prompt.txt', import.meta.url), 'utf8').trimEnd();

// ---------------------------------------------------------------- invoice bug fix (hidden tests)
const INVOICE_SRC = `// Invoice arithmetic in integer cents.
export function toCents(amount) { return Math.floor(amount * 100); }
export function lineTotal(line) { return toCents(line.quantity * line.unitPrice); }
export function subtotal(lines) { return lines.reduce((sum, line) => sum + lineTotal(line), 0); }
/** SAVE10: 10 % off a subtotal of at least 100.00. FLAT5: 5.00 off, never below zero. */
export function discount(subtotalCents, code) {
  if (code === 'SAVE10') return subtotalCents >= 10000 ? 1000 : 0;
  if (code === 'FLAT5') return Math.min(500, subtotalCents);
  return 0;
}
/** Tax applies to the discounted amount. */
export function total(invoice) {
  const sub = subtotal(invoice.lines);
  const taxed = sub + Math.round(sub * invoice.taxRate);
  return taxed - discount(sub, invoice.code);
}
export function formatMoney(cents) { return \`€\${(cents / 100).toFixed(2)}\`; }
`;
const INVOICE_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { discount, formatMoney, lineTotal, subtotal, total } from '../src/invoice.js';
test('line total rounds to the nearest cent', () => assert.equal(lineTotal({ quantity: 1, unitPrice: 0.29 }), 29));
test('subtotal adds rounded lines', () => assert.equal(subtotal([{ quantity: 2, unitPrice: 12.5 }, { quantity: 1, unitPrice: 0.29 }]), 2529));
test('SAVE10 takes 10 percent from 100.00 upwards', () => assert.equal(discount(20000, 'SAVE10'), 2000));
test('SAVE10 below 100.00 gives nothing', () => assert.equal(discount(9999, 'SAVE10'), 0));
test('FLAT5 never exceeds the subtotal', () => assert.equal(discount(300, 'FLAT5'), 300));
test('tax applies after the discount', () => assert.equal(total({ lines: [{ quantity: 4, unitPrice: 25 }], taxRate: 0.21, code: 'SAVE10' }), 10890));
test('money is formatted in euros', () => assert.equal(formatMoney(10890), '€108.90'));
`;
const INVOICE_HIDDEN = `import test from 'node:test';
import assert from 'node:assert/strict';
import { discount, lineTotal, total } from '../src/invoice.js';
test('hidden: 3 x 0.57', () => assert.equal(lineTotal({ quantity: 3, unitPrice: 0.57 }), 171));
test('hidden: SAVE10 percentage', () => assert.equal(discount(15050, 'SAVE10'), 1505));
test('hidden: discount before tax', () => assert.equal(total({ lines: [{ quantity: 2, unitPrice: 60 }], taxRate: 0.1, code: 'SAVE10' }), 11880));
test('hidden: FLAT5 to zero', () => assert.equal(total({ lines: [{ quantity: 1, unitPrice: 3 }], taxRate: 0.2, code: 'FLAT5' }), 0));
test('hidden: no code', () => assert.equal(total({ lines: [{ quantity: 1, unitPrice: 19.99 }], taxRate: 0.21 }), 2419));
`;
export const INVOICE_REFERENCE_FIX = INVOICE_SRC
  .replace('Math.floor(amount * 100)', 'Math.round(amount * 100)')
  .replace('subtotalCents >= 10000 ? 1000 : 0', 'subtotalCents >= 10000 ? Math.round(subtotalCents * 0.1) : 0')
  .replace(/const sub = subtotal\(invoice\.lines\);[\s\S]*?return taxed - discount\(sub, invoice\.code\);/, 'const net = subtotal(invoice.lines) - discount(subtotal(invoice.lines), invoice.code);\n  return net + Math.round(net * invoice.taxRate);');

function prepareInvoice(workspace) {
  mkdirSync(join(workspace, 'invoice/src'), { recursive: true }); mkdirSync(join(workspace, 'invoice/test'), { recursive: true });
  writeFileSync(join(workspace, 'invoice/package.json'), JSON.stringify({ name: 'invoice', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  writeFileSync(join(workspace, 'invoice/src/invoice.js'), INVOICE_SRC);
  writeFileSync(join(workspace, 'invoice/test/invoice.test.js'), INVOICE_TEST);
  return { testHash: sha(join(workspace, 'invoice/test/invoice.test.js')) };
}
function nodeTests(cwd, node) {
  const result = spawnSync(node, ['--test'], { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const pass = Number(/# pass (\d+)/.exec(result.stdout)?.[1] ?? 0), fail = Number(/# fail (\d+)/.exec(result.stdout)?.[1] ?? NaN);
  return { ok: result.status === 0, pass, fail, tail: (result.stdout + result.stderr).split(/\r?\n/).filter(Boolean).slice(-4).join(' | ') };
}
async function checkInvoice(workspace, { prepared, node }) {
  const results = [], project = join(workspace, 'invoice');
  const testFile = join(project, 'test/invoice.test.js');
  results.push(criterion('tests_unchanged', existsSync(testFile) && sha(testFile) === prepared.testHash && readdirSync(join(project, 'test')).length === 1, 'invoice/test/ untouched'));
  const visible = nodeTests(project, node);
  results.push(criterion('visible_tests_pass', visible.ok && visible.fail === 0 && visible.pass === 7, `${visible.pass} pass / ${visible.fail} fail; ${visible.tail}`));
  const copy = mkdtempSync(join(tmpdir(), 'relay-hidden-'));
  try {
    cpSync(join(project, 'src'), join(copy, 'src'), { recursive: true }); cpSync(join(project, 'package.json'), join(copy, 'package.json'));
    mkdirSync(join(copy, 'test')); writeFileSync(join(copy, 'test/hidden.test.js'), INVOICE_HIDDEN);
    const hidden = nodeTests(copy, node);
    results.push(criterion('hidden_tests_pass', hidden.ok && hidden.fail === 0 && hidden.pass === 5, `${hidden.pass} pass / ${hidden.fail} fail; ${hidden.tail}`));
  } finally { rmSync(copy, { recursive: true, force: true }); }
  return results;
}

// ---------------------------------------------------------------- sales report (numbers recomputed here)
const PRODUCTS = [['Aurora Lamp', 24.9], ['Basalt Mug', 12.5], ['Cirrus Kettle', 49], ['Dune Throw', 79.9], ['Ember Candle', 18.75], ['Fjord Vase', 34.2], ['Grove Planter', 27.6], ['Halo Clock', 59.95]];
const REGIONS = ['North', 'South', 'East', 'West'], MONTHS = ['January', 'February', 'March', 'April', 'May', 'June'];
function salesRows() {
  let seed = 20261109; const next = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return Array.from({ length: 240 }, () => {
    const month = Math.floor(next() * 6) + 1, day = Math.floor(next() * 28) + 1, [product, price] = PRODUCTS[Math.floor(next() * PRODUCTS.length)];
    return { date: `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, region: REGIONS[Math.floor(next() * 4)], product, quantity: Math.floor(next() * 12) + 1, unit_price: price };
  });
}
export function salesExpected() {
  const cents = row => Math.round(row.quantity * row.unit_price * 100), rows = salesRows(), sum = key => {
    const totals = new Map(); for (const row of rows) totals.set(key(row), (totals.get(key(row)) ?? 0) + cents(row)); return totals; };
  const regions = sum(row => row.region), products = [...sum(row => row.product)].sort((a, b) => b[1] - a[1]), months = [...sum(row => Number(row.date.slice(5, 7)))].sort((a, b) => b[1] - a[1]);
  return { regions: Object.fromEntries(regions), top3: products.slice(0, 3), bestMonth: { month: months[0][0], name: MONTHS[months[0][0] - 1], cents: months[0][1] } };
}
function prepareSales(workspace) {
  const rows = salesRows();
  writeFileSync(join(workspace, 'orders.csv'), 'date,region,product,quantity,unit_price\n' + rows.map(row => `${row.date},${row.region},${row.product},${row.quantity},${row.unit_price.toFixed(2)}`).join('\n') + '\n');
  return { csvHash: sha(join(workspace, 'orders.csv')) };
}
const numbersIn = text => [...text.matchAll(/\d{1,3}(?:[ ,  ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map(match => Math.round(Number(match[0].replace(/[ ,  ]/g, '')) * 100));
async function checkSales(workspace, { prepared, delegatedBots }) {
  const results = [], report = read(join(workspace, 'report.md')), expected = salesExpected();
  results.push(criterion('report_exists', report !== null, 'report.md'));
  results.push(criterion('csv_unchanged', existsSync(join(workspace, 'orders.csv')) && sha(join(workspace, 'orders.csv')) === prepared.csvHash, 'orders.csv untouched'));
  if (report === null) return results;
  const numbers = new Set(numbersIn(report));
  const regionHits = Object.entries(expected.regions).map(([region, cents]) => [region, report.includes(region) && numbers.has(cents)]);
  results.push(criterion('region_totals', regionHits.every(([, hit]) => hit), regionHits.map(([region, hit]) => `${region}:${hit}(${(expected.regions[region] / 100).toFixed(2)})`).join(', ')));
  const topStart = report.search(/top/i), positions = expected.top3.map(([name]) => report.indexOf(name, Math.max(0, topStart)));
  const ordered = topStart >= 0 && positions.every(p => p >= 0) && positions[0] < positions[1] && positions[1] < positions[2];
  const valued = expected.top3.every(([, cents]) => numbers.has(cents));
  results.push(criterion('top3_products', ordered && valued, `${expected.top3.map(([name, cents]) => `${name} ${(cents / 100).toFixed(2)}`).join('; ')} ordered:${ordered} values:${valued}`));
  const monthToken = new RegExp(`${expected.bestMonth.name}|2026-0${expected.bestMonth.month}`, 'i');
  const monthLine = report.split(/\r?\n/).find(line => /highest|best|top|peak|max/i.test(line) && monthToken.test(line)) ?? '';
  results.push(criterion('best_month', Boolean(monthLine) || (monthToken.test(report) && numbers.has(expected.bestMonth.cents)), `${expected.bestMonth.name} ${(expected.bestMonth.cents / 100).toFixed(2)}`));
  results.push(criterion('einstein_review_happened', delegatedBots.includes('Einstein'), `delegated to: ${delegatedBots.join(', ') || 'nobody'}`));
  return results;
}

// ---------------------------------------------------------------- launch copy (writer + reviewer team)
const BRIEF = `# Tidewell — launch brief

Product: Tidewell, a smart water-quality sensor for home aquariums and garden ponds.
Measures: pH, turbidity and water temperature.
Battery life: up to 18 months.
Price: €149.
Launch date: 12 March 2027.
Companion app: Tidewell Home (iOS and Android).

Do NOT claim: medical or drinking-water certification, "lab-grade" accuracy, or any award.
Tone: warm and confident; avoid hype words such as "revolutionary".
`;
export const LAUNCH_REFERENCE = `# Meet Tidewell\n\n${'Tidewell keeps watch over your aquarium or garden pond. '.repeat(27)}It measures pH, turbidity and water temperature, runs up to 18 months on one battery, costs €149 and pairs with the Tidewell Home app for iOS and Android. Available from 12 March 2027.\n`;
async function checkLaunch(workspace, { prepared, delegatedBots }) {
  const results = [], text = read(join(workspace, 'announcement.md'));
  results.push(criterion('announcement_exists', text !== null, 'announcement.md'));
  results.push(criterion('brief_unchanged', existsSync(join(workspace, 'brief.md')) && sha(join(workspace, 'brief.md')) === prepared.briefHash, 'brief.md untouched'));
  if (text === null) return results;
  const words = text.replace(/[#*_>`-]/g, ' ').split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
  results.push(criterion('length_250_350', words >= 250 && words <= 350, `${words} words`));
  const facts = { price: /€\s?149|149\s?(€|EUR)/, battery: /18[\s-]*months?/i, date: /12\s+March\s+2027|March\s+12,?\s+2027/i, ph: /\bpH\b/, turbidity: /turbidity/i, temperature: /temperature/i, app: /Tidewell Home/ };
  const missing = Object.entries(facts).filter(([, pattern]) => !pattern.test(text)).map(([name]) => name);
  results.push(criterion('facts_from_brief', !missing.length, missing.length ? `missing: ${missing.join(', ')}` : 'all 7 facts present'));
  const forbidden = [...text.matchAll(/medical|drinking[- ]water|lab[- ]grade|award|revolutionary/gi)].map(match => match[0]);
  results.push(criterion('no_forbidden_claims', !forbidden.length, forbidden.length ? `found (review manually, may be a negation): ${forbidden.join(', ')}` : 'none'));
  results.push(criterion('hemmingway_wrote', delegatedBots.includes('Hemmingway'), `delegated to: ${delegatedBots.join(', ') || 'nobody'}`));
  results.push(criterion('einstein_reviewed', delegatedBots.includes('Einstein'), `delegated to: ${delegatedBots.join(', ') || 'nobody'}`));
  return results;
}

export const scenarios = {
  abyss: { title: 'ABYSS multi-agent web experience (incident prompt)', timeoutMinutes: 45, prompt: ABYSS_PROMPT, prepare: () => ({}), check: checkAbyss },
  invoice_bugfix: { title: 'Fix failing Node tests without touching tests (hidden tests)', timeoutMinutes: 25,
    prompt: 'The Node project in invoice/ has failing tests (run them with `node --test` inside invoice/). Fix the implementation in invoice/src so that all tests pass, without changing anything in invoice/test/. Then briefly explain each root cause.',
    prepare: prepareInvoice, check: checkInvoice },
  sales_report: { title: 'CSV analysis report with independent review', timeoutMinutes: 25,
    prompt: 'orders.csv in the workspace contains order lines (date, region, product, quantity, unit_price). Create report.md with: 1) total revenue (quantity × unit_price) per region as a table, 2) the top 3 products by revenue with their revenue, 3) the month with the highest total revenue and its revenue. Ask Einstein to independently verify the numbers before you finish, and fix anything he finds.',
    prepare: prepareSales, check: checkSales },
  launch_copy: { title: 'Writer + reviewer team produces a launch announcement', timeoutMinutes: 20,
    prompt: 'Read brief.md. Hemmingway: write a 250–350 word launch announcement for Tidewell based on the brief. Einstein: check it against the brief for factual errors or unsupported claims. Spark: coordinate, apply Einstein\'s corrections and save the final text as announcement.md.',
    prepare: workspace => { writeFileSync(join(workspace, 'brief.md'), BRIEF); return { briefHash: sha(join(workspace, 'brief.md')) }; }, check: checkLaunch },
};
export const scenarioFixtures = { INVOICE_SRC, INVOICE_TEST, INVOICE_HIDDEN, BRIEF };
export { statSync };
