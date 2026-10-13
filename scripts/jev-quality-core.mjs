import { createHash } from "node:crypto";

// Fixed, public evaluation roles: no personal bot settings, history or endpoints are read.
export function qualityRoster() {
  const roles = [
    { id: "spark", name: "Spark", description: "General coordinator and independent software reviewer.", instructions: "Handle simple explanations, translations and everyday requests. Coordinate specialist work and independently review implementation.", tools: ["read_file", "verify_task", "set_task_contract", "run_command"] },
    { id: "coder", name: "Mia", description: "Software developer for implementation, debugging and tests.", instructions: "Build and edit working applications. Fix bugs, implement features and test the resulting code. Research-only comparisons and translation alone are not implementation.", tools: ["read_file", "verify_task", "write_file", "edit_file", "run_command"] },
    { id: "news", name: "Elon", description: "News scout and brief digest writer.", instructions: "Find current headlines and trends. Produce short dated bullet digests with links. Detailed technical compatibility comparisons and scientific investigations belong to the deep researcher.", tools: ["web_search", "fetch_page", "read_file"] },
    { id: "research", name: "Einstein", description: "Deep technical and scientific researcher.", instructions: "Investigate technical questions using primary and official sources. Compare mechanisms, limitations and evidence in detailed reports and tables. A quick headlines-only news digest belongs to the news scout.", tools: ["web_search", "fetch_page", "read_file"] },
  ];
  return roles.map(bot => ({ ...bot, avatar: "B", color: "#123456", endpoint: "eval", model: "eval-model", handoffs: true, teammates: roles.filter(other => other !== bot).map(other => other.id) }));
}

export function validateQualityFixture(fixture) {
  if (fixture.schema !== "jev-quality-smoke-v1" || !fixture.routing?.length || !fixture.sources?.length) throw new Error("Invalid quality fixture.");
  const ids = new Set();
  for (const row of [...fixture.routing, ...fixture.sources]) {
    if (!/^[a-z0-9-]+$/.test(row.id) || ids.has(row.id) || !["cs", "en"].includes(row.lang) || !row.request || !row.rationale || !row.expected) throw new Error("Every evaluation case needs a unique ID, language, request, label and rationale.");
    ids.add(row.id);
  }
  for (const row of fixture.routing) if (!["stay", "abstained", "coding:coder", "specialist:news", "specialist:research"].includes(row.expected)) throw new Error("Unknown routing label.");
  for (const row of fixture.sources) if (!row.answer || !row.url || !["supported", "contradicted", "not_shown", "evidence_missing"].includes(row.expected) || (row.expected === "evidence_missing") !== (row.passage === null)) throw new Error("Invalid source label or passage.");
  return fixture;
}

/** Derived from the actual production result, never from the model's top option alone. */
export function routingOutcome(result) {
  if (result.notice?.includes("unavailable") || result.notice?.includes("could not be checked")) return "unavailable";
  if (result.notice) return "abstained";
  if (result.coding) return `coding:${result.coding.workerBotId}`;
  if (result.suggestion) return `specialist:${result.suggestion.bot.id}`;
  return "stay";
}

export function sourceOutcome(review) {
  if (review.status === "unavailable") return "unavailable";
  const checks = review.researchChecks?.checks ?? [];
  if (checks.length !== 1) return "preparation_mismatch";
  if (!checks[0].sources?.length) return "evidence_missing";
  const answer = review.answers?.[checks[0].id];
  return answer?.kind === "choice" ? answer.decision === "unclear" ? "abstained" : answer.decision : "unavailable";
}

export function qualitySummary(rows) {
  const unavailable = rows.filter(row => row.actual === "unavailable").length;
  const abstained = rows.filter(row => row.actual === "abstained").length;
  const missing = rows.filter(row => row.actual === "evidence_missing").length;
  const preparation = rows.filter(row => row.actual === "preparation_mismatch").length;
  const budgetLimited = rows.filter(row => row.actual === "budget_limited").length;
  const decided = rows.filter(row => !["unavailable", "abstained", "evidence_missing", "preparation_mismatch", "budget_limited"].includes(row.actual));
  const correct = decided.filter(row => row.actual === row.expected).length;
  return { total: rows.length, decided: decided.length, correct, agreementAmongDecided: decided.length ? correct / decided.length : null,
    decisionCoverage: rows.length ? decided.length / rows.length : null, abstained, unavailable, budgetLimited, evidenceMissing: missing, preparationMismatch: preparation,
    expectedAbstentions: rows.filter(row => row.expected === "abstained").length,
    correctAbstentions: rows.filter(row => row.expected === "abstained" && row.actual === "abstained").length,
    expectedMissingEvidence: rows.filter(row => row.expected === "evidence_missing").length,
    correctMissingEvidence: rows.filter(row => row.expected === "evidence_missing" && row.actual === "evidence_missing").length,
    falseContradictions: rows.filter(row => row.actual === "contradicted" && row.expected !== "contradicted").map(row => row.id),
    unsupportedPasses: rows.filter(row => row.actual === "supported" && row.expected !== "supported").map(row => row.id),
    wrongDecisions: decided.filter(row => row.actual !== row.expected).map(row => row.id) };
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
export function qualityLatency(rows) {
  const times = rows.map(row => row.ms).filter(ms => typeof ms === "number" && Number.isFinite(ms) && ms >= 0).sort((a, b) => a - b);
  const percentile = fraction => times.length ? times[Math.max(0, Math.ceil(times.length * fraction) - 1)] : null;
  return { measured: times.length, medianMs: percentile(.5), p95Ms: percentile(.95), maxMs: times.at(-1) ?? null };
}
export function measuredUsage(calls) {
  const complete = calls.filter(call => call.inputTokens !== null && call.outputTokens !== null);
  return { requests: calls.length, withReportedUsage: complete.length, missingUsage: calls.length - complete.length,
    knownInputTokens: complete.reduce((sum, call) => sum + call.inputTokens, 0), knownOutputTokens: complete.reduce((sum, call) => sum + call.outputTokens, 0), costUsd: null,
    costNote: "No configured billing rates; token observations are not a USD estimate. Requests without usage are unknown, not free." };
}

/** Transport observer stores only approved numeric fields and valid typed options, never keys, headers or error bodies. */
export function qualityTransport({ fetchImpl, endpoint, maxCalls = 24, getCaseId }) {
  if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 60) throw new Error("Evaluation request cap must be 1–60.");
  const calls = [], blockedCases = new Set();
  const fetch = async (input, init) => {
    if (String(input) !== endpoint || init?.method !== "POST") throw new Error("Evaluation blocks unrelated network requests.");
    if (calls.length >= maxCalls) { blockedCases.add(getCaseId()); throw new Error("Evaluation request cap reached."); }
    const request = JSON.parse(init.body), started = performance.now();
    const record = { caseId: getCaseId(), status: null, ms: null, stateBytes: Buffer.byteLength(JSON.stringify(request.state)),
      requestHash: createHash("sha256").update(init.body).digest("hex"), questionCount: Object.keys(request.questions).length, inputTokens: null, outputTokens: null, model: null, answers: {} };
    calls.push(record);
    try {
      const response = await fetchImpl(input, init); record.status = response.status;
      if (response.ok) {
        try {
          const data = await response.clone().json();
          record.inputTokens = count(data.usage?.input_tokens); record.outputTokens = count(data.usage?.output_tokens);
          record.model = typeof data.model === "string" && /^[\w.-]{1,100}$/.test(data.model) ? data.model : null;
          for (const [id, question] of Object.entries(request.questions)) {
            const answer = data.answers?.[id];
            if (question.type === "noul" && typeof answer?.noul === "number" && answer.noul >= 0 && answer.noul <= 1) record.answers[id] = { type: "noul", probability: answer.noul };
            if (question.type === "choice" && Object.hasOwn(question.criteria, answer?.choice)) {
              const probabilities = Object.fromEntries(Object.keys(question.criteria).filter(key => typeof answer.probabilities?.[key] === "number" && answer.probabilities[key] >= 0 && answer.probabilities[key] <= 1).map(key => [key, answer.probabilities[key]]));
              record.answers[id] = { type: "choice", choice: answer.choice, confidence: typeof answer.confidence === "number" && answer.confidence >= 0 && answer.confidence <= 1 ? answer.confidence : null, probabilities };
            }
          }
        } catch { /* Invalid/missing usage is unknown; the production parser handles the response. */ }
      }
      return response;
    } finally { record.ms = Math.round(performance.now() - started); }
  };
  return { fetch, calls, blockedCases };
}

export async function evaluateQuality(fixture, { db, beginRun, automaticTaskRoute, reviewAnswer, buildReviewScenario, workspace, setCase, budgetLimited = () => false }) {
  validateQualityFixture(fixture); db.setSetting("bot_profiles", JSON.stringify(qualityRoster()));
  const routing = [], sources = [];
  for (const scenario of fixture.routing) {
    setCase(scenario, "routing"); const started = performance.now();
    const conv = db.createConversation(scenario.id, scenario.botId);
    let result = null;
    try { result = await automaticTaskRoute({ botId: scenario.botId, message: scenario.request, conversationId: conv.id }); } catch { /* Do not persist arbitrary exception messages. */ }
    routing.push({ id: scenario.id, lang: scenario.lang, expected: scenario.expected, actual: budgetLimited(scenario.id) ? "budget_limited" : result ? routingOutcome(result) : "unavailable", ms: Math.round(performance.now() - started) });
  }
  for (const scenario of fixture.sources) {
    setCase(scenario, "source"); const started = performance.now();
    const tools = scenario.passage === null ? [] : [{ name: "fetch_page", args: { url: scenario.url }, result: { url: scenario.url, title: "Evaluation source", text: scenario.passage } }];
    const { conv, entry } = buildReviewScenario({ db, beginRun }, { ...scenario, tools }, workspace, "eval", "eval-model");
    try {
      const review = await reviewAnswer(conv.id, entry.run.id, scenario.answer);
      sources.push({ id: scenario.id, lang: scenario.lang, expected: scenario.expected, actual: sourceOutcome(review), status: review.status, ms: Math.round(performance.now() - started),
        checks: (review.researchChecks?.checks ?? []).map(check => ({ id: check.id, sourceCount: check.sources?.length ?? 0, reason: check.reason ?? null })),
        answers: Object.fromEntries(Object.entries(review.answers ?? {}).filter(([id]) => id.startsWith("source_claim_"))), thresholds: review.thresholds ?? null });
    } catch { sources.push({ id: scenario.id, lang: scenario.lang, expected: scenario.expected, actual: "unavailable", ms: Math.round(performance.now() - started) }); }
    finally { db.finishRun(entry.run.id, "completed"); entry.dispose(); }
  }
  for (const row of sources) if (budgetLimited(row.id)) row.actual = "budget_limited";
  const summaries = rows => ({ all: qualitySummary(rows), cs: qualitySummary(rows.filter(row => row.lang === "cs")), en: qualitySummary(rows.filter(row => row.lang === "en")) });
  return { routing, sources, summary: { routing: summaries(routing), sources: summaries(sources), latency: { routing: qualityLatency(routing), sources: qualityLatency(sources) } } };
}
