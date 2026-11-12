# Jev evidence and workflow: design note of 22 October 2026

> Moved unchanged from [JEV-EVIDENCE-WORKFLOW.md](../JEV-EVIDENCE-WORKFLOW.md) on 12 November 2026; that document now describes the current code and is right wherever the two disagree.

Local development after 2.2.0, approved on 22 October 2026. This extends the
existing coordinator rather than introducing a second owner of a task. It is
not a published release or a claim that model selection has been calibrated.

## Ownership and decisions

The runtime owns permissions, cancellation, task identity, artifact freshness
and state transitions. Spark's coding coordinator owns implementation handback
and independent review. Jev supplies scoped judgments from recorded evidence.
It cannot grant access, authorize an external action or choose to resume Stop.

The startup router's Jev Choice branch still requires selected probability >=
0.85 and confidence >= 0.75. These are product thresholds, not measured accuracy.
A valid uncertain judgment keeps the current role; it does not request a second
model judgment. A missing Jev response can use the already selected model within
the existing shared routing deadline; that fallback validates its own `choice`
and `clear` fields, rather than the Jev scores. This change does not lower thresholds or
introduce additional startup inference.

## Evidence-driven recovery

The final review retains the original request, acceptance criteria, candidate
answer, paired tool requests/results and explicit evidence coverage. Recovery
uses a specific confident unmet criterion or a contradicted source claim with
actual recorded evidence. A cited source with no usable matching recorded read
can request evidence gathering. Generic concern, uncertainty and service
outage alone do not request a repair.

Recovery remains within the same task and coordinator. The original answer,
judgment and reason remain in history. The next answer must be a complete
revision of the requested outcome; the reviewer sees the original candidate as
revision context as well as the full replacement. An isolated amendment must
not silently stand in for the whole deliverable.

Recorded recovery findings have fingerprints. The same finding with unchanged
evidence cannot produce an endless correction loop, including after Continue.
New user instructions supersede old recovery intent. Stop is checked again
after an in-flight review, before it can schedule more work. There is no new
fixed maximum number of requests for useful work.

The recovery tool scope allows evidence reads and local corrections under the
original permissions. It does not permit arbitrary shell commands, publishing,
image generation, messages, handoff, a new model or changes to frozen acceptance
criteria. Indirect command paths through edit verification and verification
plans are checked too. Unresolved issues remain visible instead of being
silently accepted or sent back through the same action.

Existing privacy and applicability exclusions remain: connected Google source
content is not sent to this auxiliary reviewer; text-only review cannot certify
omitted image content. Coding completion remains controlled by actual checks
and the coding coordinator, not a semantic Jev pass.

## Browser acceptance

Structured `browser` checks supplement existing file, source and command checks.
They execute the actual HTML in the desktop's isolated Chromium verifier. The
model supplies an assertion and selector, not JavaScript to execute as a test.

```json
{
  "kind": "browser",
  "target": "index.html",
  "assertion": "images_loaded",
  "selector": ".product-card img",
  "minCount": 3,
  "description": "Three product images load and have visible layout"
}
```

```json
{
  "kind": "browser",
  "target": "index.html",
  "assertion": "webgl_rendered",
  "selector": "#bg-canvas",
  "animated": true,
  "description": "WebGL draws and changes its framebuffer"
}
```

`visible` checks rendered layout. `images_loaded` additionally checks that the
selected image elements loaded with nonzero natural dimensions. `webgl_rendered`
observes actual WebGL draws and readable framebuffer samples. `animated` also
requires changing framebuffer samples between timed observations; CSS movement
of a static canvas does not establish WebGL animation.

These checks prove their stated scope. They do not establish design quality,
visual similarity to a brief, every animation frame or all browser behavior.
The selector must target the intended content. A missing desktop browser runtime
cannot substitute a syntax check for these assertions. Ordinary HTML does not
automatically require WebGL. Receipts bind the checks to current artifact bytes;
Windows separator/case aliases do not count as separate delivered files.

## Context retention

Small-context validation also exposed historical notes and task journals being
trapped in the mandatory prompt head. On actual overflow, the app can defer only
those historical excerpts and provide an explicit recall instruction. It retains
the full stored snapshot, current user input, identity and permissions. The
projection is stable for the same snapshot/capacity; a later run with a larger
window may restore the full snapshot if it fits comfortably.
Redundant tool descriptions were also shortened without changing their schemas
or permissions. The desktop regression includes browser/account instructions
and the tool response after an 8 KiB current request, not just the first request
in an empty workspace. This does not remove the model's physical context limit.

## Measurement before model switching

Routing metadata records the permitted candidate set, decision, reason, evidence
coverage and measured phase times without copying prompts or credentials. Its
existing correlation token links the actual accepted run to the routing request.
An unbound decision has no inferred task result.

The local outcome report separates:

- terminal completion from passed, recorded acceptance checks;
- historical check evidence from the current contents of a file;
- partial or missing semantic coverage from support;
- parent attempts, workers and their shared task usage;
- reported usage from estimates and missing values;
- Jev request usage from the task ledger, without adding overlapping counts.

Use an explicit database path; the command does not discover personal profiles
and opens the selected database read-only:

```powershell
node scripts/jev-outcomes-report.mjs --db "path/to/spark-chat.db" --out "outcomes.json"
```

Shadow comparison accepts explicit permitted candidates and paired measurements.
It validates decision identity, revision, expiry and cancellation. Development,
observed-runtime and held-out-runtime cohorts remain separate. Missing outcomes,
ambiguous pairs and unmatched protocols do not become successes. Any suggested
benefit remains a review candidate; this evaluator never invokes a model or
switches the active workflow. Token counts are not monetary prices.

```powershell
node scripts/jev-outcomes-report.mjs --shadow "decision-and-measurements.json" --out "comparison.json"
```

Dynamic production model selection remains gated on representative measurements.
This local work supplies the evidence and comparison mechanism; it does not
claim measured benefits from automatically using smaller or stronger models.

## Validation

The opt-in `scripts/live-jev-evidence.mjs` uses the real desktop, configured Jev
service and configured chat model in an isolated profile. It exercises routing,
worker handback, native browser verification, artifact delivery, an ordinary
evidence-based answer and the read-only outcome report. No provider response is
replaced. Installed configuration is checked for unintended changes and copied
encrypted key files are removed at the end.

Focused regression tests separately cover unavailable/missing evidence, repeated
findings, cancellation, forbidden recovery actions and malformed measurements.
Their controlled failure cases are not measurements of model accuracy. Genuine
service evaluations on prepared candidates are labelled separately from
autonomous user-task runs. See [the validation record](JEV-EVIDENCE-VALIDATION-2026-10-22.md) for executed
commands, source/build identity, failures and limitations.
