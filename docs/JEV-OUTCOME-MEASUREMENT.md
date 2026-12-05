# Jev decision and outcome measurement

The coordinator remains the only execution authority. This measurement layer records
what happened; it neither retries an uncertain Jev answer nor chooses a more expensive
model. When the Jev service is unavailable, routing falls back to the current model.

## Runtime evidence

`lib/team/taskRouting.ts` writes one best-effort `jev_route_decisions` record when the decision returns
(`recordRoutingDecision`, `lib/review/jevDecisionTelemetry.ts`). It records the offered workflow choices, explicit
bot model overrides, selected choice/source, fixed reason category, timings and numerical input coverage. The total
time includes any wait for a local inference slot; only the `routing.task_decision` log line gives that wait, as
`queuedMs`.
It stores no prompt, persona description, provider URL, response body or credential.
Model fields absent from a bot profile stay absent: they are not guessed from defaults.
Policy exits before state preparation have unknown coverage, not complete coverage.
The exact-message, one-use routing batch binder correlates the decision to the actual
run. Recording failure never changes admission, usage attribution or the decision.

Coverage counts describe the supplied routing state, not semantic adequacy. Images
are recorded as present, never claimed to have been visually inspected by the router.
Selected probability and confidence are model-reported signals, not calibrated success
probabilities. An unbound decision has no measured downstream task outcome.

## Read-only outcomes

Run against an explicitly selected database; the tool never searches a personal profile:

```powershell
node scripts/jev-outcomes-report.mjs --db C:/test/profile/spark-chat.db --out C:/test/jev-outcomes.json
```

Optional `--since` is a Unix timestamp in milliseconds; `--limit` bounds decisions
(default 1,000, maximum 10,000). The report uses a SQLite read transaction and writes
only the requested output file. No model or service request is made. Old databases
without decision metadata return `measurementAvailable:false` without migration.

`terminalCompleted` is only lifecycle status. `recordedVerifiedCompletion` additionally
requires saved nonempty declared checks, a result for every one of them, all results
passing, a verification saved for the saved contract, and a verification timestamp
inside that run. The declared checks are the active ones: a replaced check stays in the
ledger as superseded and is not run. A verification belongs to the saved contract when
the digest it was saved with equals `contractDigest` of that contract (objective,
requirements, the check ledger and reviews; run IDs do not count); for a receipt from
before the check ledger, the hash of the whole saved contract. Unsupported completion, semantic concern, unrecovered failures or
unsettled local operations exclude it. Executing and unknown local operations remain
unsettled; a settled remote image cancellation is separately labelled remote uncertainty.
Current operation settlement is projected without rebuilding historical verification.

This metric proves only **recorded declared checks**, never whole-task correctness,
human acceptance, the quality of undeclared requirements or unchanged files today.
Semantic support, uncertainty, unavailable/not-measured/not-applicable review and
partial review coverage are separate fields. A conversational reply with no checkable
contract is unverified, not automatically unsuccessful. No current provider/model
is recommended from these observational associations.

Tasks are deduplicated across routing decisions. All root Continue attempts and coding
workers are included; the latest root outcome remains distinct from worker outcomes.
Task wall duration includes waiting between attempts and is not the sum of parallel
worker durations. Task usage is read once from `task_usage`, which already includes
bound current-model routing. The separate Jev meter may overlap metered task requests
and is explicitly **not added**. Missing/partial usage remains unknown/partial; zero
reported tokens stays zero. Token counts are not money, and no total cost is fabricated.

Recorded `review_answer` recovery plans are counted by action and distinct finding
fingerprint. These counts establish that a plan was recorded, not that its repair ran
or improved the result. Free-text reasons, claims and criteria are not exported.

## Advisory shadow evaluation

```powershell
node scripts/jev-outcomes-report.mjs --shadow C:/test/shadow-input.json --out C:/test/shadow-report.json
```

Input is explicit JSON with `decisionSet`, `proposal` and optional `measurements`:

```json
{
  "decisionSet": {
    "id": "server-decision-id", "revision": "permissions-revision",
    "created": 1792700000000, "expires": 1792700060000, "cancelled": false,
    "baselineCandidateId": "current",
    "candidates": [
      { "id": "current", "choice": "stay", "workflow": "stay", "botId": "spark", "endpoint": "configured-local", "model": "configured-model" },
      { "id": "coding", "choice": "code_1", "workflow": "coding", "botId": "coder", "workerBotId": "coder", "orchestratorBotId": "spark" }
    ]
  },
  "proposal": { "decisionId": "server-decision-id", "revision": "permissions-revision", "candidateId": "coding", "reason": "workflow_fit" },
  "measurements": []
}
```

Use actual current timestamps and a coordinator-produced permission snapshot; the
example timestamps deliberately expire and do not grant ongoing permission. Unknown
candidates, mismatched revision, expired/future snapshots, cancelled decisions and
malformed records are rejected. There is no production shadow-provider dispatch yet.
This is a usable offline comparison interface, not an automatic model selector.

Each paired measurement supplies `caseId`, `variant` (`baseline` or `shadow`),
`candidateId`, `provenance` (`development_fixture`, `observed_runtime` or
`held_out_runtime`), `comparisonProtocol`, `verificationProtocol`,
`verifiedCompletion` (boolean or null), `latencyMs`, `inputTokens`, `outputTokens`
(numbers or null). Pair IDs and protocols must match, and duplicate/ambiguous cases
are excluded. Unknown outcomes are not counted as success. The tool does not
authenticate external measurement provenance; retain independent raw execution proof.

Development fixtures measure implementation behavior only. Observational task records
do not reveal what an unchosen workflow would have achieved. A held-out pair must be
executed separately under the stated comparison and verification protocols with
representative language/task/size strata and no evaluation-label leakage. Only after
at least 20 fully measured pairs with no observed completion regression and a measured
quality/latency/token benefit does the report say `eligible_for_human_review`.
That is an explicit review gate, not statistical significance, calibrated confidence,
causal proof, permission to spend or permission to switch models. Every result keeps
`executionAllowed:false`, `automaticModelChange:false` and `calibration:false`;
accepted comparisons also explicitly report `causalBenefitEstablished:false`.
Paid or stronger candidates still require independent
authorization and evidence of benefit. Live candidate execution and human-labelled
calibration remain separate future work.
