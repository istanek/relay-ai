// Summarize recorded measurements without treating a running task as a pass.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [logPath, stepsPath, gpuPath, reportPath] = process.argv.slice(2);
if (!logPath || !stepsPath || !gpuPath || !reportPath) throw new Error('Expected run log, step log, GPU log and report path.');
const read = path => existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : [];
const entries = read(logPath), steps = read(stepsPath), gpu = read(gpuPath), start = entries.find(entry => entry.event === 'starting');
const finish = entries.findLast(entry => entry.event === 'finished'), samples = entries.filter(entry => entry.event === 'sample');
const current = samples.at(-1), errors = entries.filter(entry => entry.event === 'sample_error');
const numbers = (items, get) => items.map(get).map(Number).filter(Number.isFinite);
const range = values => values.length ? { min: Math.min(...values), max: Math.max(...values) } : null;
const lag = samples.filter(item => item.independent?.checkedAt).map(item => Date.parse(item.at) - item.independent.checkedAt);
const gpuRows = gpu.flatMap(entry => entry.gpus || []);
const report = { model: start?.model, workloadFiles: start?.workloadFiles, plannedDurationMs: start?.durationMs,
  status: finish?.status ?? current?.status ?? 'starting', elapsedMs: finish?.elapsedMs ?? current?.elapsedMs ?? 0,
  completedOneHour: Boolean(finish?.observedOneHour), samples: samples.length, sampleErrors: errors.length,
  independentUnavailable: samples.filter(item => item.independent?.available === false).length,
  independentSampleLagMs: range(lag), appRssKiB: range(numbers(samples, item => item.resources?.memory?.residentSet)),
  gpuMemoryMiB: range(numbers(gpuRows, item => item.memoryUsedMiB)), gpuUtilizationPercent: range(numbers(gpuRows, item => item.utilizationPercent)),
  gpuTemperatureC: range(numbers(gpuRows, item => item.temperatureC)), lastStepCounts: steps.at(-1)?.counts ?? [],
  csvLines: finish?.csvLines ?? null, outputVerified: false,
  note: 'Measurements are from an isolated local-model test. Verify the saved CSV separately; a stopped or unfinished run is not a pass.' };
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`); console.log(JSON.stringify(report));
