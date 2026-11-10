# Memory and routing evaluation — 2 November 2026

This separates observable memory behavior from claims of better agent quality.
Automatic extraction, project knowledge retrieval, routing and whole-task quality
are different measurements. No automatic model switching or confidence-threshold
change follows from the small checks described here.

## Real shared-project-memory evaluation

`scripts/live-project-memory.mjs` launches an actual production Electron stage
and uses the configured `glm-5.3-flash` model service. It does not replace the
provider, intercept application routes or seed conversations, runs, tool outcomes
or verification rows. It starts an isolated profile without personal chats;
only the existing encrypted connection configuration is temporarily copied.
Temporary credential files are removed on exit, and installed configuration
hashes are checked before and after. Generated files and proof records stay in
the ignored `tests/.tmp/live-project-memory-*` directory.

Run on the Windows test machine with a fresh, isolated production stage:

```powershell
$env:SPARK_LIVE_MEMORY = '1'
$env:SPARK_BUILD_DIR = '.next-memory'
node scripts/live-project-memory.mjs C:/path/to/isolated-stage
```

The driver is deliberately bounded. It uses no-tool questions for retrieval,
and allows only file/contract/verification tools for two small HTML tasks.
Automatic learning is off in this particular comparison so that earlier test
answers cannot silently become new bot notes. The separate existing
`scripts/live-memory-learning.mjs` covers actual per-bot extraction and procedure
learning; disabling extraction here is not evidence that learning is unavailable.

The checks exercise:

- A baseline question with no saved project convention.
- A real HTML creation with explicitly requested neutral defaults when no
  convention is saved.
- Creating shared knowledge through the real bot-settings UI.
- Keeping an unsaved project-note draft while switching memory sections, and
  rejecting a stale revision while preserving the draft for explicit conflict
  resolution. The concurrent edit uses the real application API, not a mocked
  response.
- Independent Mia and Spark chats retrieving the exact saved name/color without
  file or history tools, with project context visible in the Memory footer.
- The same HTML request using the shared convention, with saved file content
  independently checked and recorded `verify_task` results required.
- A new chat in another workspace receiving neither the note nor its values.
- Editing the note in the UI and using the new value in an existing chat.
- Persistence after restarting the app.
- Deleting the note in the UI and removing its reference from subsequent recall
  and the frozen prompt head. Earlier chat replies remain history; this is not a
  claim to erase information already present in those replies.
- Explicitly sharing a private workspace note through the UI, then forgetting
  that source note and confirming its shared copy disappears as well.

The proof records actual run IDs, statuses, elapsed time, model token statistics,
usage rows with their reported/estimated/unknown quality, tool calls and declared
acceptance results. Both HTML files are also rendered in isolated Chromium
windows; the exact DOM heading and computed accent color are checked, and
external requests are blocked and counted. Missing usage remains missing. The two HTML outcomes show
that remembered conventions can affect real file output. They do not establish
a general speed, token-cost or correctness improvement: the inputs intentionally
differ by whether a convention is saved, and the model is not deterministic.

Execution results must be read from the generated proof file. Merely adding this
driver or passing syntax checks is not a successful live evaluation. This
Windows-specific driver does not establish native macOS or ARM64 compatibility.

## Executed result

The complete driver passed on Windows x64 on 2 November 2026 against the
final production build `aQQrM38FuQWi5u7q7Bp2A`, using the actual configured
`glm-5.3-flash` service.
Proof: `tests/.tmp/live-project-memory-1793575779261/proof.json`.
All eight model-backed runs completed, and all thirteen named check groups
passed. The installed configuration hashes remained unchanged, and temporary
credential copies were removed. No run row, provider response or API result was
simulated.

An earlier build, `zR4R9Ij4cOV4pBGqntZSw`, also passed the complete driver
(`tests/.tmp/live-project-memory-1793575411836/proof.json`). The final rerun above
followed the additional frozen-procedure-reference eligibility fix; the earlier
proof is retained as historical evidence, not relabelled as a final-build test.

Both Mia and Spark returned the exact saved name **Prism Otter 614** and color
**#51C7AE** in separate chats with zero tool calls. A new chat in another
workspace received no project context or matching values. The actual UI
preserved an unsaved draft across section switches and rejected an edit based
on revision 1 after a second edit created revision 2; choosing the retained
draft explicitly created revision 3. Mia then used the revised **#D6A15B** in
the original chat. The note and revision survived restart. UI deletion removed
the saved reference from subsequent recall and the frozen head while keeping
historical replies. Explicit sharing and forgetting a personal workspace note
also worked through the UI, including removal of its shared copy.

The small HTML pair produced these observed results:

| Variant | Saved heading / color | Declared checks | Tool calls | Recorded run time | Chat input / output tokens |
| --- | --- | --- | --- | --- | --- |
| No project knowledge | Untitled Renderer / #777777 | 4/4 passed | 4 | 7.440 s | 32,424 / 998 |
| Shared project knowledge | Prism Otter 614 / #51C7AE | 4/4 passed | 4 | 7.891 s | 35,325 / 1,077 |

Each variant made five chat-model requests plus one recorded initial routing
request. Token columns above cover the chat requests, not routing; the proof
retains each usage row separately. Run time is the recorded attempt duration,
not the whole user interaction including initial routing and UI operations.
Both actual Chromium renders had the expected DOM heading and computed accent,
zero captured console errors and zero external requests. The saved files have
different hashes, as expected from their different project conventions.

This establishes functional use of shared knowledge in real generated files.
It does **not** establish a speed or cost improvement: the remembered run used
more input tokens, both used the same number of tool/model calls, and a single
latency pair cannot separate memory effects from service variability. No
Hermes comparison or generalized quality ranking was performed.

## Final extraction, procedure UI and regression checks

The existing real-learning driver also passed on the same final build
`aQQrM38FuQWi5u7q7Bp2A`: actual Mia implementation followed by Spark review,
saved per-bot notes in the Memory footer, an explicit memory-tool write, recall
in a new chat and persistence after restart. Spark saved one note and Mia two
in the coding run. Optional semantic selection took 263 ms in the recall run.
Installed configuration hashes remained unchanged. Proof:
`tests/.tmp/live-memory-1793575783232/proof.json`.

That final extraction did not propose a procedure, which is a valid outcome.
An earlier real run produced a checked procedure in
`tests/.tmp/live-memory-1793575444856`. Its existing isolated profile was then
opened in the final build, without seeded records or new model calls. Actual UI
Archive/Restore and persistence of both states after restart passed:
`tests/.tmp/live-procedure-ui-1793575890758/proof.json`.

The complete regression run passed 2,802 tests with zero failures and four
platform skips (`tests/.tmp/overnight-memory-2026-11-02/full-regression.log`).
After the final cached-procedure source-protection fix, the affected 51 tests
passed on Electron's bundled Node, including the new regression and automatic
retirement protection. These counts overlap and are not a unique-test total.
TypeScript, desktop JavaScript checking and changed-file ESLint passed.
The final production build and standalone bundling passed.

The actual detached launcher check passed: its launcher exited and the isolated
desktop application remained running. Both the public `.cmd` shortcut's
`--check` and the runtime launch identify the final build. A source-hash audit
matched all 510 staged application/runtime inputs against the checkout, with
zero mismatches. Proof files are under
`tests/.tmp/overnight-memory-2026-11-02/` and are local, ignored artifacts.

Windows x64 is the available live machine. Native macOS and Windows ARM64
execution of these changes remains unverified; no x64 test is presented as a
substitute for those platform checks.

## Observed Jev outcomes

A read-only report of the installed profile on 2 November found four routing
decisions bound to four distinct tasks. Three tasks reached terminal completion;
two met the report's narrower `recordedVerifiedCompletion` definition. No routing
decision was unbound, and the report was not truncated. The private report is
local at `tests/.tmp/overnight-memory-2026-11-02/jev-observed.json`; it is not
published with application source.

These four observations are not representative independently labelled outcomes.
Recorded completion does not prove satisfaction of undeclared user requirements,
and it says nothing about how an unchosen workflow would have performed. The
report explicitly leaves calibration and causal benefit unestablished. Routing
thresholds and automatic model selection remain unchanged.

## Next quality evaluation

Collect a separate set of real coding, research and mixed-team tasks, including
short/long tasks and Czech/English prompts. Freeze the intended deliverables and
acceptance checks before running each comparison. Keep original execution
records, distinguish failed/incomplete/unknown outcomes, and have a person assess
whether the delivered result actually satisfies the request.

For memory, compare a clean profile with a profile containing a documented lesson
from a preceding real task. Keep the model, task, files and tools the same, and
vary order or repeat cases so one provider's transient latency is not mistaken for
a memory benefit. Measure successful deliverables, repeated mistakes, user
interventions, tool/model requests, reported token usage and wall time. Do not
reward a bot merely for mentioning its memory.

For Jev, retain the existing outcome report and shadow-comparison boundary in
[JEV-OUTCOME-MEASUREMENT.md](../JEV-OUTCOME-MEASUREMENT.md). Its minimum of 20 fully
measured paired cases only makes a result eligible for human review; it is not
statistical calibration, a proof of causality or permission to change models.
The next step is representative execution and independent labels, not raising a
confidence threshold based on four observations.
