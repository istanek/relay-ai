// Independently validate the synthetic service audit after the real run ends.
import { readFileSync } from 'node:fs';

const [file, countText] = process.argv.slice(2), expectedCount = Number(countText);
if (!file || !Number.isSafeInteger(expectedCount) || expectedCount < 1) throw new Error('Expected CSV path and positive record count.');
const text = readFileSync(file, 'utf8');
const records = []; let row = [], field = '', quoted = false;
for (let i = 0; i < text.length; i++) {
  const ch = text[i];
  if (quoted) {
    if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
    else if (ch === '"') quoted = false; else field += ch;
  } else if (ch === '"' && !field) quoted = true;
  else if (ch === ',') { row.push(field); field = ''; }
  else if (ch === '\n') { row.push(field.replace(/\r$/, '')); records.push(row); row = []; field = ''; }
  else field += ch;
}
if (quoted) throw new Error('CSV contains an unterminated quoted field.');
if (field || row.length) { row.push(field.replace(/\r$/, '')); records.push(row); }
const header = records.shift()?.map(value => value.trim().toLowerCase()) || [];
const fields = ['service', 'region', 'latency', 'error_rate', 'classification'], columns = fields.map(name => header.indexOf(name));
if (columns.some(index => index < 0)) throw new Error('The CSV is missing a required column.');
const seen = new Set(); let incorrect = 0, invalid = 0, duplicate = 0;
for (const record of records.filter(values => values.some(Boolean))) {
  const [service, region, latency, errorRate, classification] = columns.map(index => (record[index] || '').trim());
  const match = /^service-(\d+)$/.exec(service), id = Number(match?.[1]);
  if (!match || id < 1 || id > expectedCount || service !== `service-${String(id).padStart(3, '0')}`) { invalid++; continue; }
  if (seen.has(id)) { duplicate++; continue; } seen.add(id);
  const expectedLatency = id % 7 === 0 ? 620 : 120 + id % 50, expectedErrors = id % 11 === 0 ? 8 : id % 3;
  const expectedClass = expectedLatency > 500 || expectedErrors > 5 ? 'critical' : 'normal';
  if (region !== ['north', 'south', 'east', 'west'][id % 4] || !/^\d+$/.test(latency) || !/^\d+$/.test(errorRate)
    || Number(latency) !== expectedLatency || Number(errorRate) !== expectedErrors || classification.toLowerCase() !== expectedClass) incorrect++;
}
const result = { expectedCount, unique: seen.size, missing: expectedCount - seen.size, duplicate, invalid, incorrect };
console.log(JSON.stringify(result));
if (result.missing || duplicate || invalid || incorrect) process.exitCode = 1;
