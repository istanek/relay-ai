# Jev quality measurement — 13 October 2026

This checkpoint adds a reproducible quality smoke test for the production routing
and citation-review paths. It does not tune a threshold, change bot permissions,
or make Jev a mandatory reviewer. Tailscale has separately been confirmed working
by the user on their actual connection.

## What is measured

The new `tests/fixtures/jev-quality-2026-10-13.json` was authored before live
measurement and does not reuse prompts from the older Jev tuning fixtures.
Labels and their rationales remain local; they are never sent to the model.

- Twelve routing cases, six Czech and six English: software implementation,
  deep technical research versus short news, explicit stay requests, quoted
  programming instructions, and follow-ups whose brief is missing.
- Eight source cases, four in each language: direct support, explicit
  contradiction, a missing fact/scope in an available passage, and a citation
  with no fetched passage.

`automaticTaskRoute()` supplies the real production instructions, eligible
candidate options and gates. The evaluation installs a small public fixture team
(Spark, Mia, Elon, Einstein) into its own memory database. It does not inspect or
modify the user's bots, history or settings. `reviewAnswer()` receives recorded
tool results via the same scenario builder used by the regression tests, and
uses the actual source pairing, passage preparation and decision code.

Fictional `.example` pages are supplied passages, not fetched websites. No chat
model is called and no software task is executed. The source score concerns the
relationship between a claim and its supplied evidence, not world truth.

## Reading the numbers

Routing and source decisions are reported separately, also split by language.
Agreement among decided cases always appears beside decision coverage. Expected
abstentions are checked separately: an outage or a low-confidence result cannot
inflate accuracy by being called a correct negative answer. Missing source
passages are a deterministic coverage result, not a Jev contradiction or pass.
Source-preparation mismatches have their own category. False contradictions and
unsupported passes are listed explicitly in the JSON summary.
The evaluation's own request cap is reported separately as `budget_limited`,
not as a service outage; a one-request mock run confirms no later dispatch.

Each transport attempt, including a failed response or retry, records duration,
HTTP status when available, request hash, state size, question count, sanitized
typed judgments and provider-reported input/output tokens. Headers, credentials,
provider error bodies and arbitrary response fields are not retained. Missing
usage stays unknown, not zero. USD cost stays unavailable because this runner
does not assume a billing rate. Case latency includes local preparation and any
retry; it is distinct from provider processing time.

The report records fixture and relevant source-file hashes and the served model.
There is one pass, normally 20 HTTP requests, with a hard total cap of 24 attempts
including retries. The cap can be lowered with `--max-calls`; blocked attempts
cannot dispatch. There is no automatic threshold sweep or repeated tuning loop.

## Running it

```powershell
node scripts/test.mjs jev-quality
node scripts/jev-quality.mjs --dry --out tests/.tmp/jev-quality-preflight
node scripts/jev-quality.mjs --live --max-calls 24 --out tests/.tmp/jev-quality-live-20261013
```

The default is a mock preflight. Its favorable judgments are fixture responses,
so **preflight agreement is not model-quality evidence**. A live run requires
`TYPESAFE_API_KEY` in the process environment or a plaintext key in an explicitly
selected `SPARK_CHAT_CONFIG_FILE`. The script does not discover a personal
profile or decrypt/migrate its secret store; encrypted markers are rejected.
Only the selected TypeSafe configuration is retained before the isolated profile
and memory database are initialized. Do not put keys on a command line or in a
report. The requested model defaults to the application's `jev-1.13.0` unless
explicit configuration selects another model.

## Validation and limits

One live pass on 13 October 2026 completed against `jev-1.13.0`, with the same
served model reported on every response. All 20 HTTP requests returned 200;
there were no retries, outages, low-confidence wrong routes or preparation
mismatches in this sample. The fixture SHA-256 was
`09092422fcb45444f45c28188b67772af1170bd5fc9427758f0970f8c4d72fd8`.

| Measure | Observed result |
| --- | --- |
| Routing decisions | 10/10 agreed with labels; 10/12 decision coverage |
| Deliberate routing abstentions | 2/2 context-dependent requests retained safely |
| Czech routing | 5/5 decided correct + 1 expected abstention |
| English routing | 5/5 decided correct + 1 expected abstention |
| Source judgments with passages | 6/6 agreed: 2 supported, 2 contradicted, 2 not shown |
| Missing source passages | 2/2 reported as missing coverage; no invented claim judgment |
| False contradictions / unsupported passes | 0 / 0 |
| Routing case latency | median 284 ms; p95/max 627 ms |
| Source case latency | median 306 ms; p95/max 366 ms |
| Provider usage | 36,492 input + 1,962 output tokens across 20 requests / 48 questions |
| Usage completeness | provider usage present on all 20 requests; USD billing not measured |

The detailed local records are
`tests/.tmp/jev-quality-live-20261013/results.json` and `report.md`. They retain
the sanitized distributions and per-case results. The current installed
profile's configured key was read through a one-time isolated Electron bridge,
kept in memory and forwarded only through the evaluation child's environment.
The original `config.env`, encrypted store and `Local State` hashes were
identical before and after. No profile/database migration or modification ran.
Source hashes identify the measured code snapshot. A subsequent telemetry-only
guard makes recording failures best-effort; it does not change the measured
prompts, thresholds or decision policy, and no second paid pass was run.

These results support retaining the current policy while gathering more
representative cases; they do not justify lowering thresholds. The next useful
set should add long technical reports with mixed good/missing citations,
overlapping personal bot descriptions, relevant-versus-irrelevant search
results and real failed routes, with labels fixed before inference.

Four deterministic regressions pass: fixture-label separation, honest outcome
accounting, bounded and sanitized transport observations, and the complete
production paths under mocked decisions, low confidence and HTTP 401. The mock
preflight builds 20 requests; six source decisions have paired passages and two
missing-passage cases do not invent a source judgment.

This is a small balanced, author-labelled development smoke set, not held-out
user traffic, a benchmark of broad multilingual ability, or confidence
calibration. It does not measure search ranking, retrieval completeness,
long/multi-source reports, personal team variations, or coding review quality.
New real failures should become a separate labelled evaluation set; do not
quietly turn this report into a claimed general accuracy score.

## Documentation used

The [TypeSafe API reference](https://docs.typesafe.ai/api) documents the typed
answers and token usage fields. Its [confidence guidance](https://docs.typesafe.ai/confidence)
distinguishes distribution confidence from a guarantee of correctness and calls
for domain-specific validation. The [citation cookbook](https://docs.typesafe.ai/cookbooks/citation_check)
motivates checking claims against the supplied passage; the [intent-routing
pattern](https://docs.typesafe.ai/patterns/intent-routing) keeps execution policy
in code. These are adapted mechanisms. The observations in this checkpoint are
local measurements, not performance claims from those pages.
