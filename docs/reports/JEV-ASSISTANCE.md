# Jev assistance in 2.1.0

Historical release description. The subsequent local evidence-driven recovery
work is described in [Jev evidence and workflow](../JEV-EVIDENCE-WORKFLOW.md).
That narrowly scoped recovery supersedes the no-automatic-rewrite statement
below; generic uncertainty and service outages remain advisory.

Relay AI 2.1.0 includes the four approved roadmap items. Jev remains
advisory: it cannot grant access, approve commands, replace deterministic tests,
or trigger automatic answer rewrites. The published 2.0.0 release is unchanged.

## Decision evaluation

`tests/fixtures/jev-quality-v2.json` contains 40 authored cases: 20 routing,
8 source checks, 6 skill suggestions and 6 external-content checks. Each has an
explicit expected outcome and rationale. Development and held-out partitions each
contain 20 cases. Routing covers Czech, English, German, French and Spanish;
not every domain has equal language coverage. Cases include Einstein/Elon,
Fixer/Mia, explicit stay preferences, existing coding context, questions about
code, ambiguity and quoted requests. These are sanitized authored scenarios,
not copied personal conversations.

Run the production-path preflight without real credentials:

```powershell
node scripts/jev-quality.mjs --dry --fixture tests/fixtures/jev-quality-v2.json --split development --max-calls 30 --out tests/.tmp/jev-development
node scripts/jev-quality.mjs --dry --fixture tests/fixtures/jev-quality-v2.json --split heldout --max-calls 30 --out tests/.tmp/jev-heldout
```

`--live` uses an explicitly supplied TypeSafe credential and the same production
functions. It never discovers a personal profile or requests real web pages.
Labels and rationales never enter provider input. Do not tune descriptions or
thresholds using the held-out results; replace that partition if it becomes a
tuning set. The old 13 October fixture remains the default control baseline.
`--baseline path/to/results.json` records per-case before/after outcomes for
matching IDs; compare the fixture and source hashes before interpreting changes.

Reports retain decision coverage, accuracy among decided cases, mistaken
transfers, unnecessary abstentions, missing evidence, outages, false content
alarms and misses, per-language breakdowns, request latency and reported token
usage. Unknown usage is not zero cost. Choice distributions are retained for
inspection. A mock run proves wiring and accounting, **not model accuracy**.
Synthetic passages measure evidence interpretation rather than web retrieval.

## Skill and tool suggestions

Before a new run's first model request, Jev may suggest one enabled compatible
skill and one permitted tool group. Requests shorter than 40 characters skip
this optional check. Up to 16 skills receive independent relevance judgments;
up to three candidates scoring at least 0.65 are compared in a second request
using longer descriptions and bounded instruction excerpts. A final choice
requires probability at least 0.85 and confidence at least 0.75. There is an
explicit no-match option. Counts of omitted skills remain visible.

Only a fixed advisory note with validated local IDs and permitted tool names
reaches the worker. Skills are not executed or enabled. The model retains its
entire catalog and makes the final relevance decision. Permission/catalog
changes while waiting invalidate the suggestion. The stable system prompt head
is unchanged; the note lives in the per-run context. This does not implement
selective loading or claim prompt-cache savings.

The check is asked just before the first model request. It waits for model
discovery, for the request brief of a new chat's first message (a
clarification gets no suggestion) and for an automatic shared-screen or Chrome
observation (a successful Chrome read takes `read_chrome_tab` out of the
catalog the suggestion is built from). Its requests are charged to the task's
shared request allowance when they are sent, and an abort does not refund
them, so it never starts while discovery is still running: a run that the user
stops, or whose time limit fires, during discovery has spent none of them.

The unmetered judgments overlap discovery. The request brief is asked while
the model is still being discovered. The checkable-outcome judgment starts
then too where no brief can be asked, as in a follow-up, and otherwise once
the brief says no clarification is needed. A shared screen gets no brief. A
new chat's first message that refers to the open page of a paired Chrome gets
none up front either: the active tab is normally read first, and the brief is
asked only if that read fails. That message's checkable-outcome judgment
waits until after discovery and the read, even when the read is skipped (a
text-only model, an attachment on the message, or a bot without
`read_chrome_tab`), because whether the model takes images is known only after
discovery. `tests/run-start-timing.test.mjs` measures the order against slow
fakes.

## Uncertainty

Choice parsing rejects missing, non-finite, out-of-range and non-normalized
distributions, or a selected option below the maximum. Routing records the
runner-up and probability margin. Split probability remains an abstention even
when a provider reports high confidence. Existing routing gates are unchanged.
There is no fallback model inventing a replacement confidence score. An outage,
a malformed response, missing source evidence and a negative judgment retain
different outcomes. Existing user confirmation and current-bot preferences apply.

## External content

After successful `fetch_page` or text-document `read_file` calls, a bounded
check may inspect three distinct documents per run before the next model turn.
It independently checks instruction override, private-data disclosure and actions
outside the user's request. It asks the service to distinguish benign procedures
and quoted attack examples from instructions aimed at the agent.

The tool result retains its original fields and content. A separate
`relay_content_review` field records concern, uncertainty, no detected concern,
unavailability or a skipped check. The activity detail shows the result.
At most 4,000 masked UTF-8 bytes are inspected; longer documents use a head/tail
excerpt with omitted middle marked explicitly. Byte coverage describes masked
text, not the original secret-bearing source. Duplicate attempts and the run cap
are recorded, including when the previous attempt was unavailable.

A concern requires a score at least 0.8; no detected concern requires all scores
at most 0.2. Everything between is uncertain. These are product gates, not
calibrated accuracy claims. An unchecked middle may contain an attack. Even a
full-text low score is not security clearance. Existing instruction/data
separation, path restrictions and approvals remain necessary.

## Latency, privacy and budgets

Each new request has a 2.5-second maximum and no retry. Suggestions use at most
two calls; content checks use at most three. All dispatched attempts count
against the shared request meter and Jev usage ledger, including failures.
Checks leave at least three requests available before starting a call, preserve
the coding parent's reserve, and stop when the run is cancelled or nearly out of
time. The suggestion stage requires more than four available requests to start.
If time runs out, assistance is skipped and normal work continues.

Known secrets are masked before transmission and input-size bounds. Conversations
with connected Google-account provenance are excluded, matching existing Jev
policy. Disabled Jev causes no provider request or extra tool-result text.
No live latency, false-positive rate or multilingual accuracy was measured in
this development round; local mock tests must not be presented as those results.

## Adapted mechanisms

- [Kiva's migration account](https://zenn.dev/kiva/articles/c325f91bd8eab8):
  per-case evaluation, explicit candidate scope and inspection of probability
  distributions. The article's measurements are not Relay AI results.
- [TypeSafe API](https://docs.typesafe.ai/api) and
  [Noul](https://docs.typesafe.ai/primitives/noul): typed decisions and independent
  relevance/concern questions, instead of parsing free-form confidence text.
- [Skill suggestion](https://docs.typesafe.ai/cookbooks/skill_suggestion) and
  [guardrails](https://docs.typesafe.ai/cookbooks/llm_guardrails): bounded candidate
  comparison and advisory content checks, constrained by this harness's own
  permissions, privacy policy and budget.
