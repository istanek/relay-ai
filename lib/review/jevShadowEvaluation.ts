import type { RoutingCandidate } from "./jevDecisionTelemetry";

export type ShadowCandidate = RoutingCandidate & { id: string };
export type ShadowDecisionSet = { id: string; revision: string; created: number; expires: number; cancelled: boolean;
  candidates: ShadowCandidate[]; baselineCandidateId: string };
export type ShadowProposal = { decisionId: string; revision: string; candidateId: string; reason: "workflow_fit" | "measured_quality" | "measured_latency" | "measured_tokens" | "insufficient_evidence" };
export type ShadowMeasurement = { caseId: string; variant: "baseline" | "shadow"; candidateId: string;
  provenance: "development_fixture" | "observed_runtime" | "held_out_runtime";
  comparisonProtocol: string; verificationProtocol: string; verifiedCompletion: boolean | null;
  latencyMs: number | null; inputTokens: number | null; outputTokens: number | null };
const validNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const label = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 160;

/** Advisory only: the caller supplies a server-produced permission snapshot. No provider, tools or writes are imported. */
export function evaluateShadowProposal(set: ShadowDecisionSet, proposal: ShadowProposal, measurements: ShadowMeasurement[] = [], now = Date.now()) {
  const rejected = (reason: string) => ({ schema: "jev-shadow-v1" as const, status: "rejected" as const, reason,
    executionAllowed: false as const, automaticModelChange: false as const, calibration: false as const });
  if (!set || !proposal || !label(set.id) || !label(set.revision) || !Array.isArray(set.candidates) || set.candidates.length > 64
    || typeof set.cancelled !== "boolean" || !validNumber(set.created) || !validNumber(set.expires) || !validNumber(now) || set.expires <= set.created) return rejected("invalid_decision_set");
  if (set.cancelled) return rejected("cancelled");
  if (proposal.decisionId !== set.id || proposal.revision !== set.revision || now < set.created || now >= set.expires) return rejected("stale_decision");
  if (set.candidates.some(item => !item || typeof item !== "object" || !label(item.id) || !label(item.choice) || !label(item.botId) || !["stay", "coding", "specialist"].includes(item.workflow))) return rejected("invalid_candidates");
  if (new Set(set.candidates.map(item => item.id)).size !== set.candidates.length) return rejected("ambiguous_candidates");
  const baseline = set.candidates.find(candidate => candidate.id === set.baselineCandidateId), proposed = set.candidates.find(candidate => candidate.id === proposal.candidateId);
  if (!baseline || !proposed) return rejected("candidate_not_permitted");
  if (!["workflow_fit", "measured_quality", "measured_latency", "measured_tokens", "insufficient_evidence"].includes(proposal.reason)) return rejected("invalid_reason");
  if (!Array.isArray(measurements) || measurements.length > 20000) return rejected("invalid_measurements");
  const groups = new Map<string, ShadowMeasurement[]>();
  let rejectedMeasurements = 0;
  for (const row of measurements) {
    if (!row || !label(row.caseId) || !["baseline", "shadow"].includes(row.variant)
      || row.candidateId !== (row.variant === "baseline" ? baseline.id : proposed.id)
      || !["development_fixture", "observed_runtime", "held_out_runtime"].includes(row.provenance)
      || !label(row.comparisonProtocol) || !label(row.verificationProtocol)
      || ![true, false, null].includes(row.verifiedCompletion)
      || [row.latencyMs, row.inputTokens, row.outputTokens].some(value => value !== null && !validNumber(value))) { rejectedMeasurements++; continue; }
    groups.set(row.caseId, [...(groups.get(row.caseId) ?? []), row]);
  }
  const pairs: { baseline: ShadowMeasurement; shadow: ShadowMeasurement }[] = [];
  let unmatched = 0, ambiguous = 0;
  for (const rows of groups.values()) {
    const a = rows.filter(row => row.variant === "baseline"), b = rows.filter(row => row.variant === "shadow");
    if (a.length > 1 || b.length > 1) { ambiguous++; continue; }
    if (a.length !== 1 || b.length !== 1 || a[0].provenance !== b[0].provenance || a[0].comparisonProtocol !== b[0].comparisonProtocol || a[0].verificationProtocol !== b[0].verificationProtocol) { unmatched++; continue; }
    pairs.push({ baseline: a[0], shadow: b[0] });
  }
  const cohorts = (["development_fixture", "observed_runtime", "held_out_runtime"] as const).map(provenance => {
    const rows = pairs.filter(pair => pair.baseline.provenance === provenance), scored = rows.filter(pair => pair.baseline.verifiedCompletion !== null && pair.shadow.verifiedCompletion !== null);
    const delta = (key: "latencyMs" | "inputTokens" | "outputTokens") => {
      const measured = rows.filter(pair => pair.baseline[key] !== null && pair.shadow[key] !== null);
      return { paired: measured.length, meanShadowMinusBaseline: measured.length ? measured.reduce((sum, pair) => sum + pair.shadow[key]! - pair.baseline[key]!, 0) / measured.length : null };
    };
    return { provenance, pairedCases: rows.length, outcomeCoverage: rows.length ? scored.length / rows.length : null,
      verifiedBaseline: scored.filter(pair => pair.baseline.verifiedCompletion).length,
      verifiedShadow: scored.filter(pair => pair.shadow.verifiedCompletion).length,
      regressions: scored.filter(pair => pair.baseline.verifiedCompletion && !pair.shadow.verifiedCompletion).length,
      improvements: scored.filter(pair => !pair.baseline.verifiedCompletion && pair.shadow.verifiedCompletion).length,
      latencyMs: delta("latencyMs"), inputTokens: delta("inputTokens"), outputTokens: delta("outputTokens") };
  });
  const held = cohorts.find(cohort => cohort.provenance === "held_out_runtime")!;
  // This is an explicit review gate, not a significance test or an authorization to switch.
  const enough = held.pairedCases >= 20 && held.outcomeCoverage === 1 && held.regressions === 0;
  const observedBenefit = enough && (held.improvements > 0 || (held.latencyMs.paired === held.pairedCases && held.latencyMs.meanShadowMinusBaseline! < 0)
    || (held.inputTokens.paired === held.pairedCases && held.outputTokens.paired === held.pairedCases
      && held.inputTokens.meanShadowMinusBaseline! + held.outputTokens.meanShadowMinusBaseline! < 0));
  return { schema: "jev-shadow-v1" as const, status: "record_only" as const, reason: proposal.reason, decisionId: set.id, revision: set.revision,
    baseline, proposed, sameCandidate: baseline.id === proposed.id, cohorts, rejectedMeasurements, unmatchedCases: unmatched, ambiguousCases: ambiguous,
    recommendation: observedBenefit && baseline.id !== proposed.id ? "eligible_for_human_review" : "insufficient_measured_benefit",
    executionAllowed: false as const, automaticModelChange: false as const, calibration: false as const, causalBenefitEstablished: false as const,
    limits: ["Development fixtures are not calibration data and do not justify a model switch.", "Observed runtime associations are not counterfactual outcomes.",
      "Held-out paired inputs and protocol labels are supplied by the evaluator; this tool does not authenticate or run them.",
      "Twenty complete pairs with no measured regression is a review gate, not statistical significance.",
      "Token counts are not prices. A paid or stronger model still requires explicit permission and an independently reviewed benefit.",
      "The coordinator must revalidate current permissions and cancellation at execution; this result grants no authority."] };
}
