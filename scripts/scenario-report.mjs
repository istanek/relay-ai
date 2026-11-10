// Summarizes scenario-baseline runs as Markdown, optionally against another label (phase 0 vs phase 5).
//   node scripts/scenario-report.mjs --label <label> [--compare <label>] [--out file.md]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const root = dirname(dirname(fileURLToPath(import.meta.url))), base = join(root, 'tests/.tmp/scenario-baseline');
const load = label => {
  const dir = join(base, label); if (!existsSync(dir)) throw new Error(`No runs for ${label}`);
  const config = existsSync(join(dir, 'run-config.json')) ? JSON.parse(readFileSync(join(dir, 'run-config.json'), 'utf8')) : {};
  const runs = readdirSync(dir).filter(name => existsSync(join(dir, name, 'result.json'))).map(name => JSON.parse(readFileSync(join(dir, name, 'result.json'), 'utf8')));
  return { label, config, runs };
};
const CLASSES = ['true_complete', 'false_complete', 'false_failure', 'true_failure'];
// A run the model endpoint ended (HTTP error, dropped connection) measured the provider, not the harness.
const infra = run => /Model endpoint .* returned [45]\d\d|fetch failed|ECONNRESET/i.test(run.harness?.error ?? '');
const pct = (n, d) => d ? `${Math.round(100 * n / d)} %` : '–';
function table(set) {
  const ids = [...new Set(set.runs.map(run => run.scenario))];
  const rows = ids.map(id => {
    const runs = set.runs.filter(run => run.scenario === id), count = cls => runs.filter(run => run.classification === cls).length;
    const median = values => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null; };
    return `| ${id} | ${runs.length} | ${runs.filter(infra).length} | ${runs.filter(run => run.harness?.status === 'completed').length} | ${runs.filter(run => run.independent?.passed).length} | ${CLASSES.map(count).join(' / ')} | ${Math.round((median(runs.map(run => run.wallMs)) ?? 0) / 1000)} s |`;
  });
  const all = set.runs, n = all.length, measured = all.filter(run => !infra(run)), m = measured.length;
  return [`| Scénář | Běhů | z toho chyba endpointu | Harness completed | Nezávisle OK | true_complete / false_complete / false_failure / true_failure | Medián času |`, '|---|---|---|---|---|---|---|', ...rows,
    `| **Celkem** | ${n} | ${n - m} | ${all.filter(run => run.harness?.status === 'completed').length} (${pct(all.filter(run => run.harness?.status === 'completed').length, n)}) | ${all.filter(run => run.independent?.passed).length} (${pct(all.filter(run => run.independent?.passed).length, n)}) | ${CLASSES.map(cls => all.filter(run => run.classification === cls).length).join(' / ')} | |`,
    `| **Bez chyb endpointu** | ${m} | – | ${measured.filter(run => run.harness?.status === 'completed').length} (${pct(measured.filter(run => run.harness?.status === 'completed').length, m)}) | ${measured.filter(run => run.independent?.passed).length} (${pct(measured.filter(run => run.independent?.passed).length, m)}) | ${CLASSES.map(cls => measured.filter(run => run.classification === cls).length).join(' / ')} | |`].join('\n');
}
function details(set) {
  return set.runs.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.attempt - b.attempt).map(run => {
    const h = run.harness ?? {}, failed = (run.independent?.criteria ?? []).filter(c => !c.passed);
    const guards = [...new Set((h.guards ?? []).map(g => g.guard))].join(', ') || '–';
    const tools = (h.toolFailures ?? []).map(t => `${t.name}×${t.n}`).join(', ') || '–';
    const children = (h.children ?? []).map(c => `${c.bot ?? '?'}:${c.status}`).join(', ') || '–';
    return [`### ${run.scenario} #${run.attempt} — ${run.classification}${infra(run) ? ' (chyba endpointu)' : ''}${run.classificationFirst && run.classificationFirst !== run.classification ? ` (původně ${run.classificationFirst})` : ''}`,
      run.independentFirst ? `- Přehodnoceno opraveným checkerem ${run.independent?.recheckedAt?.slice(0, 16) ?? ''}; původně selhalo: ${(run.independentFirst.criteria ?? []).filter(c => !c.passed).map(c => c.id).join(', ') || '–'}` : null,
      `- Harness: \`${h.status ?? 'n/a'}\`, ${h.rounds ?? '?'} kol, ${h.toolCalls ?? '?'} volání nástrojů, ${h.compactions ?? 0} kompakcí, verzí kontraktu ${h.contractVersions ?? 0}, čas ${Math.round((run.wallMs ?? 0) / 1000)} s${run.timedOut ? ' (timeout runneru)' : ''}`,
      `- Guardy: ${guards}; neúspěšné nástroje: ${tools}; podřízené běhy: ${children}`,
      h.error ? `- Důvod harnessu: ${h.error.replace(/\s+/g, ' ').slice(0, 400)}` : null,
      `- Nezávislá kontrola: ${run.independent?.passed ? 'OK' : 'NE'}${failed.length ? ` — selhalo: ${failed.map(c => `${c.id} (${c.detail.slice(0, 120)})`).join('; ')}` : ''}${run.independent?.error ? ` — chyba kontroly: ${run.independent.error.split('\n')[0]}` : ''}`,
      run.error ? `- Chyba runneru: ${run.error.split('\n')[0]}` : null, run.dialogs?.length ? `- Dialogy: ${run.dialogs.map(d => `${d.kind}→${d.choice}`).join(', ')}` : null,
      run.approvals?.length ? `- Schválení: ${run.approvals.length}× (${run.approvals.map(a => a.text.replace(/\s+/g, ' ').slice(0, 80)).join(' | ')})` : null].filter(Boolean).join('\n');
  }).join('\n\n');
}
const main = load(option('--label')), other = option('--compare') ? load(option('--compare')) : null;
const md = [`# Scénářová měření: ${main.label}`, '',
  `Build \`${main.runs[0]?.buildId ?? '?'}\`, zdroj \`${main.runs[0]?.sourceCommit ?? '?'}\`. ${main.runs.length} běhů. Klasifikace: *true_complete* = harness \`completed\` a nezávislá kontrola OK; *false_complete* = harness tvrdí hotovo, ale výsledek neprošel; *false_failure* = harness nedokončil, ale výsledek je ve skutečnosti v pořádku; *true_failure* = obojí selhalo.`, '',
  table(main), '', other ? `## Srovnání: ${other.label}\n\n${table(other)}\n` : '', '## Jednotlivé běhy', '', details(main), ''].join('\n');
const out = option('--out');
if (out) writeFileSync(resolve(out), md); else console.log(md);
