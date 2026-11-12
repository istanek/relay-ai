# Harness audit, 11 November 2026

> English translation of [HARNESS-AUDIT-2026-11-11.md](HARNESS-AUDIT-2026-11-11.md) (Czech original). Where the two
> differ, the original is the record. Module paths are those of the day; the modules have since moved into folders
> under `lib/` (see [docs/ARCHITECTURE.md](../ARCHITECTURE.md)).

Four parallel audits (read-only) of the branch `night/audit-20261111`: contract and verification (A), the round loop
and the end of a run (B), delegation and tool gates (C), and efficiency, from the four live ABYSS runs of 10 November
(D). "Executed" means the auditor demonstrated the finding with a script against the real modules; "by reading" means
it follows from the code.

Status: **fixed** (commit), **open**, **decision** (changes behavior, or is a matter of the owner's judgment).
The status is filled in as work proceeds; the latest version of this file is the one that holds.

## D. Efficiency (measured)

| Run | Coordinator / worker | Status | Time | Rounds | Prompt tokens (cache) | Compactions |
|---|---|---|---|---|---|---|
| 1 (14:39) | GLM / Qwen 32k | needs_review | 2,328 s | 219 | 4.21 M (73%) | 35 |
| 2 (16:26) | Qwen 65k / Qwen 65k | completed | 687 s | 62 | 1.39 M (88%) | 0 |
| 3 (19:08) | GLM / Qwen 65k | completed | 1,695 s | 221 | 5.33 M (89%) | 0 |
| 4 (21:21) | GLM / Qwen 65k | completed | 1,857 s | 230 | 6.01 M (93%) | 0 |

Where the time and the tokens go:
- 425 of 732 rounds (58%) are a single browser action. For the coding worker it is 62% of rounds, for the reviewer 81%.
- 11 of the worker's 13 verifications failed; 47 of the 56 checks that did not pass failed in the check's own steps
  (ambiguous selector 17, hidden or disabled target 13, selector matched nothing 8, `wait_for` timed out 8), not in the
  application. A failure ends the worker's batch.
- In run 4, 12 of the coordinator's 27 rounds went to reading and to refusals by the review gate (it learns the lines
  only from the refusal).
- The local worker: 52% of output tokens are reasoning; four writes of the whole page took 113–193 s.
- Closing rounds (without the tool catalog) are always a full cache miss: 14 rounds, 322k tokens.

| # | Proposal | Estimated benefit | Nature | Status |
|---|---|---|---|---|
| D1 | `browser` accepts a list of steps in the same vocabulary as checks (selectors as well as refs) | −300 rounds, 10–15% of time, 35–45% of prompt tokens | simplification | **fixed** `a2b61c0` (structure), `0a1915b` (`untrustedContent`), `bcc953c`: a call is a list of actions, `steps` up to 12, `selector` on click/type/scroll; the benefit on a live run is not measured yet |
| D2 | A failed `verify_task` does not end the worker's batch (it ends on: success, an answer, 64 rounds) | 5–10% of time | removal of a rule | decision |
| D3 | Compaction: a step that follows a step which did not reach its target is supposed to wait for the full budget; but the budget moved by a few tokens and the wait never applied | ~200 s in run 1; decides whether 32k is usable | bug | **fixed** `25b9c08` |
| D4 | The result of `dispatch_coding_worker` contains the changed passages directly (they count as read) | ~10 rounds per run | simplification | partly `51d6676` (structure), `8974ba8`: the handback names exactly what the gate will require (`sourceToRead` as `read_file` arguments), so the `verify_task` refusal goes away; the gate does not change. "Count as read" remains a decision: seven tests explicitly guard that the task owner reads the source itself |
| D5 | A check's steps run once as soon as the check is saved, when the page exists | ~1 repair cycle per run | added validation | decision |
| D11 | Strength of checks (from the run of 11 November: 3 of 16 checks would pass on a broken page too) | correctness, not time | measurement | **fixed** `66d2f51`: a check with steps that already holds on a fresh page passes and says so about itself in the result (a note only, never a failure). Measured by the verifier, not judged by a model; it does not catch checks without steps (for example `file_contains` for visible text) |
| D6 | A lower reasoning budget for worker rounds (1024 → 512) | up to 7% of time | setting | decision, measure first |
| D7 | Slim down the handback and the echo of the contract (`workerError` repeats the failures; `revise_checks` returns the whole contract) | 8–10k coordinator tokens per run | simplification | open |
| D8 | A closing request with the same prefix (catalog + `tool_choice: none`) | 6–8 s per batch | simplification | decision, not verified on llama.cpp |
| D9 | Reuse a verification receipt with the same `evidenceVersion` | 24–39 s per handback | added rule | decision |
| D10 | The validator accepts a JSON string where the schema wants an array or object | one round (32 s in run 4) | general | **fixed** |

Further ideas from the auditors: a longer window for positive assertions to "settle" (instead of fixed waits), 2–3
browser scenarios in parallel, rerunning only the new checks after `revise_checks`, smaller receipts with `checkId`,
a `/health` probe of the worker's model while waiting, specialists in parallel (a lock only around saving the image),
dead-end detection across batches (the same set of failed checks three times).

## B. The round loop and the end of a run

| # | Finding | Verification | Status |
|---|---|---|---|
| B1 | The run's time limit stays active after the loop returns (`lib/execution.ts:115-151`, `lib/runs.ts:42`): title generation or cleanup after completion drops a finished run to `budget_exhausted`, or the freshness fence returns "files changed" because of the abort | by reading | **fixed** |
| B2 | An answer inside the time reserve: the harness's own final `verify_task` is refused (`runLoopDispatch.ts:83`), settling the processes gets 1 ms (`runLoopCompletion.ts:177`) | by reading | open: shows only when a time or request limit is set |
| B3 | Tool errors count as new evidence (`runProgress.ts:401`): a `verify_task` refusal with a changing text and a repeatedly failing command with a changing time are not stagnation | executed | **fixed** |
| B4 | After stream recovery is used up, the next empty or interrupted response drops the run to `failed`; the closing round has no recovery at all (`llm.ts:569-610`) | by reading | **fixed** `f054a0d`: one recovery per progress episode remains; after it the run no longer fails but gets one closing round without tools, judged on the recorded evidence (finished, verified work ends `completed`, otherwise `needs_review` with a reason). In the afternoon this entry said that there is no such run in the log; on the evening of 11 November one ended `failed` this way (see the addendum below) |
| B5 | `workerStillRunning` from the wrong phase: "No coding worker has run" gets the action "Wait for the coding worker" (`runLoopCompletion.ts:197`) | executed | **fixed** |
| B6 | A consultant or specialist at the shared request limit cannot send its closing answer (`taskCoordinator.ts:121`) | executed | open: shows only when a time or request limit is set |
| B7 | A round that is only a tool call written as text is accepted as the answer; `withoutTextToolCalls` returns the raw text when nothing else is left | by reading + executed | **fixed** |
| B8 | The counter of the same block lasts the whole run and is keyed by free text; a missing deliverable starts the whole verification again | by reading | kept as is: counting only repetitions without new evidence would loosen the safeguard against endless repetition (file edit → the same failure); a test holds today's behavior. In the log `completion-blocked` fired twice and no run ended wrongly because of it |
| B9 | Interrupted results ("Send now") count as stagnation | executed | **fixed** |
| B10 | A closing round started late can be interrupted, and the interruption path does not check `final` | by reading | open: shows only when a time or request limit is set |
| B11 | Two "continue" decisions ignore the shared request limit (`llm.ts:730`, `runLoopCompletion.ts:378`) | by reading | open: shows only when a time or request limit is set |
| B12 | After a truncated answer is continued, Jev judges only its end | by reading | open |
| B13 | An exception between cleanup and `finishRun` leaves the run "running" (`execution.ts:132-160`) | plausible | **fixed**: reproduced by a test (unreadable conversation state during completion) |

Verified as correct: round limits, the request budget of the task owner and of the coding worker, the 64-round
checkpoint, message row states, one result per tool call, Stop, steering order, `handleBlocked` (two notes), no
"completed" without a valid verification, stagnation, Jev.

## C. Delegation and tool gates

| # | Finding | Verification | Status |
|---|---|---|---|
| C1 | The review gate requires `read_file` even for files that cannot be read (binary, over 2 MiB, non-UTF-8: text hash ≠ byte hash); `verify_task` stays refused (`codingOrchestration.ts:275-325`) | executed | **fixed** |
| C2 | Approval requests from specialists and consultants do not show in the parent's chat, and the parent's clock keeps running (`toolApprovals.ts:94`, `runs.ts:79`) | executed | **fixed**: changes only where the request is visible and the pause of the parent's clock; what is allowed does not change (security-sensitive module, for the owner to review) |
| C3 | A specialist's new file does not invalidate the parent's earlier verification | executed | **fixed** |
| C4 | A folder can be assigned as a specialist's output and becomes a deliverable that cannot be verified | executed | **fixed** |
| C5 | After six batches with the model unavailable the task can never be started again; the wait ignores the time that has passed (`codingOrchestration.ts:35-57`) | by reading | **fixed** |
| C6 | Batches without work (the model did not answer, "Send now") eat into the repair limit; the wait runs before the refusal | by reading | **fixed**: a batch in which the model did not answer does not count as an attempt; the limit is checked before the wait. "Send now" still counts |
| C7 | `generate_image` checks the path only after the paid generation, reports an untrue reason, and the run then cannot be completed | executed | **fixed** |
| C8 | An existing file counts as created, and the specialist as finished, without a write | executed | **fixed** |
| C9 | A stale hash on a specialist's HTML output writes a sibling file outside the assignment (`tools.ts:766`) | executed | **fixed** |
| C10 | "Code is not a specialist output" covers only 22 extensions (`.ps1`, `.sh`, `.php`, `.json`, `.svg` get through) | executed | decision |
| C11 | Same as B5 | by reading | **fixed** |
| C12 | A specialist's `generate_image` overwrites someone else's file without approval and without a record, and reports `replaced: false` | executed | **fixed** |
| C13 | Three browser sessions for three consultants and the lead: a fourth `open` evicts one that is waiting (`browser-sessions.js:39`) | by reading | decision |
| C14 | `workerModelUnavailable` does not recognize connection timeouts and catches a browser message | executed | **fixed** |
| C15 | Refusal texts that are untrue for the role or the cause (`tools.ts:430`, `delegation.ts:137,153`) | by reading | partly `4883ea7`: a refused tool gets the sentence of its role (a coding worker no longer reads "may only read and search"); the texts in `delegation.ts` were not examined |

Verified as correct: the order of gates in `executeTool`, confinement of a specialist to its paths (`..`, letter case,
symlinks), a consultant without writes, the write lock, concurrency, the budget of child runs, the local model queue,
the scope of review.

## A. Contract and verification

| # | Finding | Verification | Status |
|---|---|---|---|
| A1 | A file that the task wrote and then deleted or renamed remains a required deliverable; verification cannot pass (`artifactVerification.ts:63-89`) | executed | **fixed** |
| A2 | Text assertions without a selector read the body's `textContent`: script source and hidden text (false pass, false failure), a cut at 16,000 characters, a body of zero height "is not visible" (`html-verifier-probe.js:151`) | by reading + DOM in Edge | **fixed** |
| A3 | A linked project check that the verification plan leaves out blocks the requirement forever ("no result yet") | executed | **fixed** |
| A4 | `readContract` throws on an old contract (a Playwright selector in a step, a review without `paths`): the conversation state cannot be loaded (`contract.ts:319`) | executed | **fixed** |
| A5 | MAX_CHECKS 200 counts superseded checks too: at the cap a check can be neither added nor replaced | executed | **fixed** |
| A6 | `checkProblems` accepts targets the verifier cannot handle: outside the workspace (brings down the whole `verify_task`), a URL ending in `.html`, a wait beyond the 90 s budget | executed | **fixed** |
| A7 | `source_read` counts as evidence of behavior and of an artifact (`checks.ts:116`) | executed | decision |
| A8 | `projectCheckRunsBehavior` looks for "test" in the folder name too (`contract.ts:239`) | executed | **fixed** |
| A9 | Replacing `file_unchanged` with a different spelling of the path captures the baseline again (gets around "the tests must not change") | executed | **fixed** |
| A10 | Same as C3 | by reading | **fixed** |
| A11 | Review freshness: an overwrite by a command after the review does not invalidate it; a later run of the same bot as a specialist discards a valid review (`finalReviewEvidence.ts:99-128`) | by reading | open |
| A12 | Responses of the contract tool: "Nothing changed" when everything was refused; an unknown reviewer or a `file_unchanged` outside the workspace discards the whole call; the description for the coordinator talks about commands it does not have | executed / by reading | **fixed** `ad97f35`: a call in which everything was refused no longer reports "Nothing changed", an unknown reviewer is one refused review instead of the loss of the whole contract, a coordinator without command checks does not read about them in the description |
| A13 | An empty `expected` in `text_contains` always passes; an empty selector `""` is refused, in spite of "omit for the whole page" | executed | **fixed** |
| A14 | Feedback without `checkId` (index only) in the limited listing; no reason given for a timeout; one failed assertion reported twice | by reading | **fixed** `0f52191`, `40e27fd`: a failed check carries its contract id, an unanswered check states the reason (the timeout and its phase), the assertion detail goes to the model once |
| A15 | `fill` refuses `<input type="number">` | by reading | **fixed** |

Duplicated rules (a risk of drifting apart): the set of checks that target a file (4 places), the prefix `"needs "`
as a protocol (3 places), the purpose of a project check (3 places), the text "what proves a behavior", the text "what
to do after a failed verification" (3 different ones), limits written both in the schema and in constants.

Verified as correct: the check ledger (ids, replacement, freezing), reading only active checks, `contractStatus` fails
safe, `completion.ts`, invalidation of verification, batching of assertions, the validation boundary of browser
checks, limits.

## Addendum: the evening runs of 11 November (build `8KwqHCmiccpSKlAgbvuS3`)

Three run records of the same task (ABYSS) after the fourth round of fixes.

| | morning | evening |
|---|---|---|
| Whole run | 26 min | 21 min |
| Worker rounds | 102 | 64 |
| Worker's browser calls | 75 (one action each) | 35 (73 actions) |
| Coordinator's prompt tokens | 1.17 M | 0.72 M |
| `verify_task` refusals by the review gate | 3 | 2 |
| Checks / requirements | 16 / 11 | 26 / 13 |

- **D1 is used**, but not at once: the worker's first batch sent 20 single actions and one sequence, the second and
  third 12 sequences with 47 steps (the second with selectors). Once the model sent `"action":"steps"` and corrected it
  in the next round.
- **D11 measures correctly and is not enough.** The note "already true before the steps ran" appeared on the check
  that alone covered the requirement for an animated descent (`text_contains body "m"`), and on two checks of the
  presentation mode. The coordinator did not react to it. Yet on the screen the submarine was rising: it stood in place
  and the particles around it fell downwards. No kind of check observes the direction of motion, and the reviewer did
  not notice it. For the presentation mode the note is stricter than it should be (the check does tell the button
  apart; it just holds on the opening screen as well), so it cannot become a hard gate.
- **D4:** after the first and the third batch the coordinator read exactly what the handback named, and verification
  passed the first time. After the second it edited checks first, skipped the reading, and the gate refused it twice.

What the runs showed and is fixed:

| Finding | Fix |
|---|---|
| One failed edit by the worker ("No file changed") widened the required reading from three changed places to the whole file (739 lines) | `c4a1254`: a failed operation is skipped in the chain of changes; the continuity of the hashes of the completed changes proves by itself that nothing else changed |
| The coordinator added corrected checks and then replaced the original ones with the same text: six scenarios ran twice in every verification | `1ce63f5`: the check that already exists becomes the replacement |
| The follow-up run ("show the evidence") took two screenshots, the model then returned an empty response twice in a row (six tokens, the whole prompt from cache) and the run ended `failed` | `f054a0d` (B4): a closing round instead of a failure |

What is not fixed: Jev sent the finished animation fix to review (the reservation "claim without evidence", 0.86). The
change that was considered, not to treat the reservation as a finding when Jev was given no screenshots, was **not
made**: `tests/review-tool-images.test.mjs` guards the opposite case (a failed action and a claim of success must
remain a finding even with images), and the agent's answer at the time really did claim more than it had evidence for
("zero console errors", "all other behavior untouched").

## Addendum: the application disappeared in the middle of a run (morning of 11 November)

The application's process ended between two of the coordinator's steps. The log held neither an error nor `app.quit`,
which is written on every ordinary close of the window; the Spectre observer process did not write
`parent_disconnected`. So both processes ended at once and without a record: either the whole process tree was
terminated from outside, or it was a crash that writes nothing. The cause cannot be determined from that.

That is why every exit now leaves a trace (`electron/session-record.js`, `electron/main.js`):

- `app.exit` with the exit code on every termination that the engine itself carries out,
- `app.previous_session_not_ended` at the next start, when the previous session did not record its end,
- `app.child_process_gone`, `app.render_process_gone`, `app.uncaught_error` at the moment they happen (a record only,
  the application's behavior does not change).

Verified in the installed application (11 November, build `8_i695Q3XeLFN_Q0EgIzp`): an ordinary close of the window
wrote `app.quit`, `app.shutdown` and `app.exit` with code 0, and the session marker disappeared; after the process
tree was killed, the next start wrote `app.previous_session_not_ended` with the process id and the start time of the
previous process.

Local crash dumps (`crashReporter`) are not switched on: a memory dump can contain decrypted keys, which makes it the
owner's decision.
