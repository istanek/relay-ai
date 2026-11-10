# Coding assignment provenance and controlled replay — 5 November 2026

## Finding

The failed 124/125 coding trial described in CODING-REPAIR-2026-11-05.md
contains a requirement error **in the first coordinator assignment**, before
the implementation worker's compaction. SPEC.md defines
`paginate(orders, offset, limit)` with a nonnegative offset. Spark instead
instructed the worker to implement `paginate(rows, page, pageSize)` with
`page >= 1`. The next repair assignment asserted that the sort comparator
was wrong and included a long unsuccessful analysis based on page numbers.

Other discrepancies in that first assignment include quote's default zone
(`US` instead of the specified `EU`), positive rather than nonnegative
creation timestamps, and omission of delivered orders from refundable states.
The recorded contract also says 34 checks, while the actual runner executes
125 cases, including 100 parameterized quote examples. These are examples of
an agent's interpretation drifting from the original project specification.

The old dispatch stored that interpretation as the worker's user message.
It carried an immutable **agent-proposed** contract, but did not separately
carry the actual user's request. Thus preserving the contract did not preserve
all requirement semantics. The original spec was still readable and the workers
did read it; the failure cannot honestly be attributed solely to lost context.
The archive retains tool reads, assignments and the last compaction state,
but not every original wire request, so it cannot establish the exact contents
of every earlier model invocation.

## Change

Coding dispatch now explicitly separates:

- The original user request, taken from the durable task, and the latest user
  instruction for the current attempt when different.
- The coordinator's assigned batch and proposed diagnosis, identified as an
  interpretation that must be reconciled with the specification and assertion.
- On repair, the previous actual worker's recorded command failure and failed
  verification results, marked historical and potentially stale.

Original requests longer than the inline allowance are explicitly excerpted.
Their full text remains in a scoped observation in the recipient's conversation
and can be read with the existing `obs_recall` tool. This does not grant access
to unrelated chats. Repair evidence comes from recorded tool results, not the
coordinator's paraphrase. Source files and original tests still need inspection;
no prompt wrapper guarantees model correctness.

This changes the existing dispatch boundary. It adds no model call, scheduler,
automatic retry, relaxed completion check or cloud fallback. Serial writing,
Stop, shared budgets, immutable acceptance and parent review remain in effect.

## Real tests and interpretation

All model trials use the loaded local Qwen3.8-27B-UD-Q4_K_M,
isolated profiles/workspaces, and the previously failed project's actual source.
The five immutable input files are compared with the checked-in original fixture.
Requests are captured by an opt-in test-only loopback relay; production logging
does not collect message bodies. The capture forwards only the local llama
server's specific endpoints and never forwards credentials.

1. **Fresh whole-task conversation, previous build, thinking Off:** failed before dispatch.
   The coordinator repeated source reads, then ended `needs_review` after
   47.632 seconds and 15 requests. Independent checks remained 124/125.
   A new conversation alone did not make this protocol reliable. This first
   capture omitted `/apply-template` passthrough (added for subsequent trials);
   thinking was off, but the run is not a strictly identical transport control.
2. **Narrow direct coding request, previous build, thinking Off:** model completed in
   38.334 seconds, nine requests, one compaction. Independent execution passed
   125/125, all five original input hashes matched and progress.md existed.
   Eight of nine recorded requests included the exact offset requirement from
   a SPEC.md tool read. The desktop test driver failed to select Forge's chat
   after reload and was corrected; this is a verified code outcome with a
   failed UI driver, not an end-to-end UI pass.

The direct request asks the agent to reproduce the remaining failure and read
its relevant specification and source; it does **not** tell it to change page
numbers into offsets. It is narrower than the whole-task prompt, so these two
observations do not isolate the effect of specialization or prove a general
single-agent advantage.

The controlled assignment replay uses the actual dispatch, worker loop and
local model, with the exact saved mistaken repair proposal, original user
request, contract, source and tests. It deliberately does not run a coordinator
model or a desktop UI. Results are recorded separately from complete-task
desktop runs. No successful short repair is evidence of reliable hours-long
execution.

The controlled before/after replay produced:

| Actual worker trial | Outcome | Duration | Model requests | Compactions | Original suite |
| --- | --- | --- | --- | --- | --- |
| Previous dispatch, exact recorded incorrect repair assignment, Off | needs_review | 134.555 s | 25 | 2 | 124/125 |
| New provenance wrapper, same incorrect assignment, Off | completed | 232.205 s | 43 | 9 | 125/125 |

The exact offset specification reached 18/25 old and 31/43 new requests; it
was not simply absent. The original-user wrapper reached all 43 new requests.
Both runs preserved all five immutable inputs. The latter saved progress.md.
The parent is deliberately stopped by this diagnostic script because no
coordinator model is executed. This is one observation per condition, not a
statistical quality comparison, and the passing repair used **more** requests
and time. It does not establish a latency benefit.

Two actual Electron runs then used the new production build and the same narrow
team request, starting with the same failed source:

| Team reasoning mode | Parent outcome | Duration | Requests (parent + worker) | Original suite |
| --- | --- | --- | --- | --- |
| Off | needs_review before dispatch | 36.885 s | 15 + 0 | 124/125 |
| Low | completed after worker and review | 187.954 s | 16 + 10 | 125/125 |

In Off, dispatch_coding_worker, set_task_contract and verify_task were offered
on the first actual model request; the agent kept reading instead. In Low, all
26 requests carried enable_thinking=true. One worker completed in 76.896 s;
parent/worker compactions were 3/1. The model recovered from invalid contract
arguments and premature dispatch attempts. Active-window reload, independent
Spectre terminal state, usable final composer, actual worker command receipt
comparison, immutable inputs and progress artifact all passed. No manual
Continue or provider fallback was used. Regression tests ran concurrently with
these short desktop trials, so durations are not clean performance benchmarks.
Reasoning mode was selected explicitly **only in the isolated test profile**;
the application does not silently change the user's preference.

## Independent semantic audit

Passing the 125 original cases does not prove every requirement. The direct
single-agent, controlled repaired assignment and Low team outputs all still
accept unsafe pagination offsets/limits. A broader post-run audit of the Low
team output executes 32 specification-derived groups across the modules:
**28 pass and 4 fail**. The additional failures are creation timestamp zero
incorrectly rejected and delivered orders incorrectly excluded from refunds.
Those two defects match semantic errors in the original first assignment and
were already present in the source copied into the narrow repair trial.

The audit is tests/order-engine-spec-audit.mjs, executed against the actual
generated modules outside the agent workspace. It checks explicit specification
requirements, arithmetic/rounding invariants, validation boundaries, the full
order transition matrix, prototype-shaped SKUs, isolation and CSV escaping.
It does not edit, replace, relax or retroactively enlarge the original 125-case
suite. Its results are reported separately. The narrow prompt asked to repair
the remaining failed acceptance case, so this is evidence of broader residual
defects, not proof that the worker ignored four supplied failing tests.

The live desktop driver now runs that external audit after original-suite
verification, reports both separately, and requires both for its final benchmark
pass. It does not put the extra tests into the model's workspace. Earlier runs'
original success records are retained and explicitly qualified by the later
audit; they are not rewritten to claim the stronger criterion was tested then.

## Fresh complete-project trial

A separate actual Electron team run started with the original broken eleven-module
fixture (0/125 original cases pass), rather than the nearly repaired project.
Both Spark and its worker used the same local Qwen in Low, with no cloud fallback,
manual Continue, model hints or concurrent automated suite.

This trial **failed** after 900.988 seconds: parent and worker both ended
needs_review on the repeated-inspection/no-progress guard. Independent execution
passed **109/125 original cases** and **12/32 additional audit groups**.
All five original inputs were unchanged, but progress.md was absent. The parent
used 24 requests/10 compactions; its one worker used 45 requests/14 compactions
over 671.403 seconds. No second implementation worker was started.

The coordinator's first assignment claimed to quote the full SPEC.md but supplied
a different specification: paid instead of draft initial orders, altered lifecycle
transitions/refund states, netCents in normalized cart lines, incorrect tax rounding
and delivery rules. The exact original full spec was no longer inline in the
captured parent request immediately before dispatch (chat request 9, first worker
chat request 11). Its original file remained accessible. This shows a limitation
of carrying the original user's request separately: references to a specification
are not the specification itself, and labelling a coordinator proposal unverified
does not guarantee that the model will reject an invented quotation. The wrapper
was present in all 45 worker requests, yet the full task remained unsuccessful.

The surrounding runtime stayed responsive: 61 probes took 5–42 ms; active reload
took 2.215 seconds; final composer and independent Spectre terminal state matched
needs_review. Two returned failed command receipts matched the original journal.
No page errors or HTTP failures were recorded. Main-process memory ranged
203–282 MiB, renderer 143–209 MiB. Sampling beginning about three minutes after
launch recorded device-wide GPU use 25,684–26,207 MiB, at most one processing
model slot, 32,768 context capacity per configured slot, and maximum observed
prompt size 20,879 tokens. Device memory is not isolated per-agent KV allocation.
The running server was launched with --ctx-size 32768, --checkpoint-min-step
1024 and --ctx-checkpoints 8, with no explicit parallel flag. Its four advertised
slots must not be interpreted as four independently allocated 32k caches.

Evidence: coding-full-low-20261105.jsonl, .analysis.json, .resources.json,
.delegation-audit.json and coding-full-low-20261105.spec-audit.json under
tests/.tmp/.

## Direct full-project comparison

A fresh direct-worker run used the same original broken source, immutable inputs,
loaded Qwen, 32k context, Low reasoning, production build and workspace isolation.
The user prompt changed only the orchestration instruction to direct execution
and removed the instruction about waiting for a worker handback. No previous
diagnosis, repaired code or audit hints were supplied. The new external audit
ran against the completed output and was recorded separately from the old suite.

| Full-project condition | Outcome | Duration | Requests | Compactions | Original cases | Extra audit groups |
| --- | --- | --- | --- | --- | --- | --- |
| Spark + one worker, Low | needs_review | 900.988 s | 69 | 24 | 109/125 | 12/32 |
| Direct worker, Low | needs_review | 631.432 s | 58 | 23 | 115/125 | 23/32 |

The direct run also stopped for repeated inspections without progress. It left
no progress.md; all five immutable inputs matched. Its remaining audit failures
include safe-integer/overflow validation, allocation validation, inherited SKU
names, empty-cart options and report accounting. **Neither full-project run is
a success.** One trial per condition, a changed role instruction and brief
TypeScript/checkJs/lint load during the direct run prevent a general causal
quality or speed conclusion. No full regression suite overlapped either full run.

The direct desktop run passed active reload (6.240 s, including bot selection),
usable final composer and independent Spectre terminal agreement. There were 43
probes at 6–36 ms and no page/HTTP errors. Main-process memory was 209–280 MiB,
renderer 150–210 MiB, sampled device-wide GPU 25,578–26,807 MiB, maximum observed
prompt 20,845 tokens and at most one processing slot. No model-memory exhaustion
was recorded. Evidence: coding-full-single-low-20261105.jsonl and its analysis,
spec-audit, resources, journal, workspace and capture files under tests/.tmp/.

The evidence supports preserving source provenance and improving evaluation;
it does **not** support declaring the long-task problem fixed, silently choosing
a different model/reasoning preference, or further increasing request limits.
The next investigation must address how a small working context keeps exact
requirements and a concrete remaining repair across compaction, including
smaller implementation batches. It should compare those changes with these
recorded outcomes before changing routing defaults. Successful continuous
1–2 hour coding execution remains outstanding; adding short runs together or
allowing a two-hour timeout is not that proof.

## Build and automated verification

Production build `lT4yCnNI6vuZCxzGKAZ5t` lives in
`.release/relay-assignment-origin-20261105` (`.next-assignment`); all 538 runtime
inputs match the checkout. The focused orchestration/evidence suite passes
46/46. TypeScript, checkJs, targeted lint and diff checks pass. Full automated
regressions: **3241 pass, 0 fail, 7 skipped, 3248 total**, 316.530 s.
Automated fixture coverage is distinct from the real-model observations above.

Private evidence is under tests/.tmp/: coding-context-audit.json,
coding-fresh-context-20261105.jsonl, coding-fresh-single-20261105.jsonl,
coding-assignment-before-20261105.jsonl, coding-assignment-after-20261105.jsonl,
coding-assignment-desktop-20261105.jsonl and
coding-assignment-low-desktop-20261105.jsonl, with archived SQLite, source,
captured requests and independent check results. These diagnostic records are
ignored by Git and excluded from builds. This checkpoint is not evidence of a
successful hours-long coding run or native ARM64/macOS validation, and does not
justify a stable release/main merge.
