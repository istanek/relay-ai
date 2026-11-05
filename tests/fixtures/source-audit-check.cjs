// Authored acceptance check for the opt-in real source audit. Reads inputs and
// output, never creates the analysis or repairs the agent's result.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const sources = fs.readdirSync(path.join(root, 'records')).filter(file => file.endsWith('.txt'));
const [header, ...lines] = fs.readFileSync(path.join(root, 'audit.csv'), 'utf8').trim().split(/\r?\n/);
assert.equal(header, 'service,region,latency,error_rate,classification', 'CSV columns');
assert.equal(lines.length, sources.length, 'One output row per input');
const actual = new Map();
for (const line of lines) {
  const row = line.split(',');
  assert.equal(row.length, 5, 'Five fields per row');
  assert.ok(!actual.has(row[0]), `Duplicate ${row[0]}`);
  assert.ok(row[2].trim() && row[3].trim(), `Missing numeric value ${row[0]}`);
  actual.set(row[0], [row[0], row[1], Number(row[2]), Number(row[3]), row[4]]);
}
for (const file of sources) {
  const fields = Object.fromEntries(fs.readFileSync(path.join(root, 'records', file), 'utf8').split(/\r?\n/).filter(line => line.includes(': ')).map(line => {
    const at = line.indexOf(': '); return [line.slice(0, at), line.slice(at + 2)];
  }));
  const latency = Number(fields['P95 latency ms']), errors = Number(fields['Error rate percent']);
  assert.ok(Number.isFinite(latency) && Number.isFinite(errors), `Invalid source ${file}`);
  assert.deepEqual(actual.get(fields.Service), [fields.Service, fields.Region, latency, errors, latency > 500 || errors > 5 ? 'critical' : 'normal'], `Source mismatch for ${fields.Service}`);
}
console.log(`All ${sources.length} source rows match: IDs, regions, measurements and threshold classifications.`);
