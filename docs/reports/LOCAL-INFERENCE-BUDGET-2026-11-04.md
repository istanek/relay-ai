# Local inference admission and agent comparison

Status: admission implementation, full regression, actual-model UI validation,
and the six-trial coding comparison are complete. The comparison exposed remaining
completion defects; this is not a claim that every coding task is reliable.
This is a local preview, not a published release.

Follow-up: the temporary-artifact and contract-binding fixes, final same-case
comparison and promoted v44 preview are documented in
[HARNESS-CONTRACTS-2026-11-04.md](HARNESS-CONTRACTS-2026-11-04.md). The measurements
below remain the unchanged original baseline.

## What the budget controls

Logical bots share the configured inference server. They do not each load a copy
of its weights. Separate active sequences still consume context/KV capacity;
specialization does not make that capacity free.

Relay now admits one model HTTP request at a time to a loopback server by default.
The lane is keyed by protocol, canonical loopback host and port, so connection
aliases, model names and OpenAI/native API paths share it. Queue entries are FIFO.
The permit is held through response body consumption, not just response headers,
and is released on EOF, cancellation or transport failure. Tool execution and
waiting for children do not retain an inference permit. Auxiliary model calls
use the same transport admission.

Stop removes a queued request without sending it or charging its task request
allowance. Waiting suspends the model's semantic inactivity timer; the user's
Stop and task deadline remain effective. Chat activity shows “Waiting for model
slot”. Queue duration and count are separate from first-token/decode timing in
stored run statistics and Settings diagnostics.

The default does not change cloud concurrency. An explicit
`LLM_<CONNECTION_ID>_MAX_CONCURRENT_REQUESTS=1..8` opts a connection into a limit
or overrides the local default. Normalize connection IDs to uppercase with
non-alphanumeric characters replaced by underscores, like other endpoint
environment settings. For remote servers, configure every alias that should
participate; an unconfigured remote connection is unmanaged.

Admission is shared by Relay server chunks in **one Node process**. Other Relay
instances and third-party clients can still use the same GPU. This is not an
OS-wide lock, a guaranteed memory-fit predictor or a replacement for the model
server's own allocation controls. It does not reclaim preallocated server KV
pools, change quantization or silently shrink the user's context.

## Measurement design

`scripts/local-agent-ablation.mjs` runs actual local inference through production
`executeRun`, tools, delegation and verification. It uses disposable profiles and
workspaces, without the installed credentials, conversations or personal memory.
No provider responses are scripted. Jev and automatic learning are off equally
in all arms to isolate the architecture comparison.

The three arms are:

1. Single agent: implements and reviews its own result.
2. Generic team: coordinator, coding worker and read-only reviewer with generic
   persona instructions.
3. Specialized team: the same coordinator/worker/reviewer workflow and tools,
   with role-specific instructions.

All arms use the same loaded model, quantization, context, temperature, reasoning
setting, per-response output ceiling, shared request ceiling and wall-clock
ceiling. The order rotates across cases and repetitions. Equal ceilings are not
equal consumed compute: report actual requests, reported input/output tokens,
wall time and sampled resource use, including every worker and auxiliary call.
Reported prompt totals count repeated/cached prompts; they are not peak resident
context or an estimate of KV bytes.

Two authored repairs cover exact cart arithmetic/input validation and immutable
interval merging. Public checks are supplied to the agent. A separate process
then runs held-out assertions and checks preservation of the supplied files.
Code correctness, scope preservation, application completion and actual use of
the required participants are distinct outcomes. A successful final answer is
not the grader. A team that skipped its reviewer is not a valid team success.

The sampler records whole GPU devices and whole-host RAM. Its baseline and
sampled maximum include the server's existing allocation, display use and other
applications. They cannot be attributed to an individual bot. One-second
sampling can miss brief peaks. Driver failures remain explicit missing data,
never zero memory. Server caches are not flushed and hardware is not isolated;
pilot timing cannot establish a statistically significant improvement.

Run with the repository's Node 22+ runtime, from the repository directory:

```powershell
node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/local-inference-smoke.mjs
node scripts/local-agent-ablation.mjs --repeat 2 --seconds 600 --requests 80
```

The default endpoint is `http://127.0.0.1:8080/v1`; `RELAY_LOCAL_TEST_URL`
can select another loopback server. Trials refuse a busy server at admission.
Results are local under `tests/.tmp/local-agent-ablation-*`. Supply a new `--out`
directory to keep a named experiment. These limits belong to the benchmark;
they do not alter installed task settings.

## Observations so far

- User-supplied AFTERHOURS run `mw1rgif7504a6l`: completed in 464.33 seconds,
  23/23 verification results, two Mia implementation attempts. Its provider was
  GLM-5.3-flash on GB300, so it is not a local Qwen memory measurement.
- Local server: Qwen3.8-27B-UD-Q4_K_M, llama.cpp b12057-cd8427d01, four server
  slots, reported context 32,768. RTX 5090 reported 32,607 MiB total VRAM.
- Initial actual-model admission smoke passed: one active request, a second
  waiting request, and a cancelled queued request with zero dispatches. This is
  a transport/cancellation observation, not a coding-quality benchmark.
- The initial pilot exposed a measurement-script error and a missing GPU probe
  in its restricted child environment. Keep those attempts as diagnostics;
  do not use their missing GPU samples to claim memory savings.

## Validation of admission

- Final full suite: **3,154 passed, zero failed/cancelled, four skipped**, 3,158
  tests in 303.25 seconds. `tests/.tmp/local-budget-final-suite/proof.json` and
  `output.log`. Earlier failures came from fixtures expecting parallel requests
  to a shared loopback cloud stub; those cases now explicitly declare capacity.
  A separate production delegation test retains default capacity one and checks
  Stop of both the active and queued child. No global test bypass was added.
- TypeScript and scoped ESLint passed:
  `tests/.tmp/local-budget-final-static/proof.json`.
- Frozen preview v43 built successfully, BUILD_ID `uY-8VBc04ZDd8mChjJf6B`.
  All 513 files under `lib`, `app`, and `electron` match the tested checkout:
  `tests/.tmp/local-budget-v43-build/source-proof.json`.
- Actual Qwen transport: one active and one queued request; cancelling the
  middle request caused zero HTTP dispatches. The next request started after
  release and recorded 691 ms queue time. Proof:
  `tests/.tmp/local-inference-smoke-1793782130614/proof.json`.
- Actual Electron + Qwen UI: two chats established by real model responses,
  then simultaneous follow-ups. Waiting appeared in chat and Team; Stop
  cancelled the waiting follow-up before any model dispatch, leaving the other
  chat active. Stored diagnostics and their rendered queue column passed, with
  no page errors. Proof and screenshot:
  `tests/.tmp/ui-local-inference-1793782073492/`.
  Earlier failed UI attempts are retained: ambiguous selector, counting a
  completed routing request as the queued reply, and a hidden-window screenshot
  timeout. They are not represented as product passes.
- Actual detached launcher opened a visible Relay desktop window with an
  isolated profile: `tests/.tmp/preview-launcher-1793781969330/proof.json`.
- Both public CMD launchers now select v43. Their `--check` runs selected the
  expected BUILD_ID, and the actual `Spustit-Relay-AI-Aktualni.cmd` opened the
  visible desktop window in an isolated profile:
  `tests/.tmp/preview-cmd-launcher-1793783495325/proof.json`.
  `tests/.tmp/local-budget-v43-promotion/proof.json` records the unchanged
  benchmark source fingerprint and idle model slots after all trials. v41 is
  preserved; no installer, publication, version bump or push was performed.

Native validation is Windows x64. The admission implementation has no Windows
dependency, but native ARM64/macOS and multi-hour workload success were not tested
in this validation. These tests do not establish a particular reduction in VRAM.

## Measured comparison

Actual production execution on the loaded Qwen3.8-27B-UD-Q4_K_M, Windows x64,
Node 22.22.3, RTX 5090. One repetition of each of two cases in three modes;
all other build/test workloads had finished. All bots used this same model,
32,768 context, 4,096 maximum output, temperature zero, reasoning off, and one
active request per backend. Each trial had the same 600-second / 80-request
ceiling, which does not change the installed application's task settings.

| Case | Mode | Independent checks | App outcome | Time | Model requests | Reported prompt / output tokens | Whole-GPU peak MiB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Exact cart | Single | 33/33 | Needs review | 5:04 | 20 | 287,469 / 18,602 | 24,400 |
| Exact cart | Generic team | 33/33 | Completed | 2:51 | 27 | 268,922 / 10,206 | 23,389 |
| Exact cart | Specialized team | 14/33 | Needs review; no worker dispatched | 2:19 | 10 | 97,586 / 9,183 | 23,386 |
| Intervals | Generic team | 24/24 | Needs review | 3:19 | 40 | 399,977 / 10,397 | 24,079 |
| Intervals | Specialized team | 24/24 | Completed | 2:11 | 26 | 222,665 / 7,703 | 24,164 |
| Intervals | Single | 24/24 | Needs review | 2:34 | 20 | 256,301 / 8,695 | 24,458 |

Five of six final code artifacts passed the independent checks, including scope
and original-file preservation. Only two tasks were completed by the harness;
both included an actual coding worker and independent reviewer. The failed
specialized cart run is an orchestration failure, not a valid successful team
sample. The generic intervals trial included a second implementation attempt.

All trials recorded at most one active inference request and ended with no
retained permits. These team tasks ran their stages sequentially; their queue
counts were zero. The separate actual concurrency smoke and two-chat UI tests
prove queue behavior. The resource sampler recorded **1,058 samples, zero GPU
probe errors**. Sampled whole-GPU maxima were **22.84–23.88 GiB**, with a total
reported device capacity of 32,607 MiB. Whole-host RAM peaks were 45.56–49.19 GiB;
these include the OS and unrelated applications and are not Relay/model RSS.

This does not establish VRAM savings over parallel inference: there is no
parallel-capacity control arm. The server still exposes four slots, was not
restarted, and retains its own allocations/caches. Reported per-request prompt
maxima were 14,142–23,509 tokens; cumulative prompt totals count reuse and are
not resident KV size. Do not call this a multi-hour endurance test or claim a
statistically significant quality gain from two cases with one repetition.

Evidence, including raw run databases, untouched workspaces, independent grades,
and GPU samples: `tests/.tmp/local-ablation-final-2026-11-04/`. `summary.json`
contains trial outcomes; `analysis.json` adds cache/context/resource summaries;
`results.csv` is the compact comparison. `runner-proof.json` records all six
trials finishing in 1,119.12 seconds. Source fingerprint:
`eb275f47237b1a20e36b88133c8eb748b40f9463e151c1e152c1a56cd6d0b46d`.

### Remaining completion defects observed in this pilot

- Single cart: the implementation was correct, but the model repeatedly expected
  the wrong value in a self-authored discount assertion. Stagnation handling
  ended the attempt without a completion claim.
- Specialized cart: repeated invalid `coverage.acceptanceIndex` values prevented
  the contract from being saved. No worker was launched. The tool schema/error
  feedback needs to be easier for the model to repair without weakening checks.
- Generic intervals: the worker wrote, executed and then removed `tmp_edge.cjs`.
  Artifact discovery retained that temporary file as a mandatory resulting
  artifact and generated a syntax check against the now-absent file. The final
  requested module passed all independent tests. This is an artifact-lifecycle
  defect, not a GPU failure. Do not fix it by silently accepting every missing
  output: required deliverables and unexpected disappearance must still fail.
- Single intervals: independently correct code, but a self-authored command
  assertion and incomplete contract coverage prevented completion.

The memory-admission change is validated. The measured evidence does **not**
justify enabling more concurrent local inference or claiming specialization is
universally better. Priority follow-up is separating temporary work files from
required deliverables and simplifying contract bindings/error feedback, followed
by a fresh comparison on the changed harness. Keep this baseline immutable.
