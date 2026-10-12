/** Evaluation only: keep silence and undecided probabilities out of yes/no accuracy. */
export function frontDecision(probability, thresholds) {
  if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1) return "unavailable";
  return probability >= thresholds.noulYes ? "yes" : probability <= thresholds.noulNo ? "no" : "abstained";
}

export function summarizeFront(rows) {
  const decided = rows.filter(row => row.decision === "yes" || row.decision === "no");
  const wrongYes = decided.filter(row => row.decision === "yes" && !row.expected);
  const wrongNo = decided.filter(row => row.decision === "no" && row.expected);
  return { total: rows.length, decided: decided.length, correct: decided.length - wrongYes.length - wrongNo.length,
    abstained: rows.filter(row => row.decision === "abstained").length, unavailable: rows.filter(row => row.decision === "unavailable").length,
    coverage: rows.length ? decided.length / rows.length : null, agreement: decided.length ? (decided.length - wrongYes.length - wrongNo.length) / decided.length : null,
    wrongYes: wrongYes.map(row => row.id), wrongNo: wrongNo.map(row => row.id), penalty: wrongYes.length * 3 + wrongNo.length };
}

export async function evaluateFront(scenarios, judge, thresholds, repeat = 1) {
  const rows = [];
  for (const scenario of scenarios) for (let attempt = 1; attempt <= repeat; attempt++) {
    if (typeof scenario.expectedCheckable !== "boolean" || !scenario.rationale) throw new Error(`Missing explicit front label: ${scenario.id}`);
    const started = performance.now();
    let probability = null;
    try { probability = await judge({ request: scenario.request, context: scenario.context ?? [] }); } catch { /* No provider error text in results: it can contain credentials. */ }
    rows.push({ id: scenario.id, lang: scenario.lang, attempt, expected: scenario.expectedCheckable,
      probability, decision: frontDecision(probability, thresholds), ms: Math.round(performance.now() - started) });
  }
  return { rows, summary: summarizeFront(rows) };
}
