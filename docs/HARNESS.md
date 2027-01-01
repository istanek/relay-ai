# The agent harness

How Relay AI turns a model that proposes text and tool calls into a task that ends in a known state. This is a living
document: a change to a rule described here updates it in the same merge request. The system around the harness
(desktop shell, request path, tools, models, persistence) is in [ARCHITECTURE.md](ARCHITECTURE.md) and is not
repeated. Every rule names the file and symbol that holds it; numbers come with their constant where one exists.

## 1. What the harness is, and its design rules

The harness decides three things for every run: which tools the model may use, whether the run goes on, and whether an
answer may end the task. **The pure rules** are the modules in `lib/harness/`: no database, no Electron, no run loop.
Storage, file hashing and check execution are passed in by the caller, so another harness can use them as they are.

| Module | Holds | Entry points |
|---|---|---|
| `lib/harness/checks.ts` | The check vocabulary: the kinds, whether a check is well formed, which kind of requirement it can prove | `CHECK_KINDS`, `checkProblems`, `checkProves`, `normalizeCheck` |
| `lib/harness/contract.ts` | The task contract: requirements, the check ledger, review obligations, and the status of each requirement given check results | `defineContract`, `reviseChecks`, `KIND_CORRECTION`, `contractStatus`, `correctedKinds`, `activeChecks`, `contractDigest`, `contractForModel`, `readContract` |
| `lib/harness/requestedSpans.ts` | What the user wrote in backticks and the contract does not say word for word | `unquotedSpans`, `codeSpans`, `spansHint` |
| `lib/harness/requestedOutputs.ts` | Literal output paths in direct user requests and amendments | `requestedOutputs` |
| `lib/harness/deliveryRequirements.ts` | Declared input files and behavioral evidence for requested outputs | `deliveryRequirements`, `behavioralEvidence` |
| `lib/harness/czech.ts` | The Czech wording of requests, sources, tests and success claims, for the rules above and `completion.ts` | `czechDirective`, `czechDelivery`, `czechProof` |
| `lib/harness/inputUse.ts` | Whether a recorded command or tool call worked with a declared input file | `callUsesInput`, `namesFile` |
| `lib/harness/completion.ts` | The one decision about a final answer | `evaluateCompletion(snapshot)` |
| `lib/harness/codingDeadEnd.ts` | The same checks failing again and again: across the batches of a coding task, and inside one batch | `detectCodingDeadEnd`, `DEAD_END_WARNING_STREAK`, `DEAD_END_STOP_STREAK`, `failureStreak`, `failedChecks`, `BATCH_REPEATED_FAILURE_LIMIT` |
| `lib/harness/tokenBudget.ts` | Token counting, per-model calibration, the input budget of a request, compaction thresholds | `countMessages`, `TokenCalibration`, `contextBudget`, `shouldCompact` |
| `lib/harness/arguments.ts` | Checking a tool call's arguments against the tool's schema | `validate`, `structured` |

The browser part of the check vocabulary is `electron/browser-acceptance-contract.js`, a plain module that `checks.ts`
and the Electron verifier both import, so a check that saves is a check that can run. **The application layer**
connects the rules to storage, tools and the model:

| Concern | Modules |
|---|---|
| Contract tools | `lib/review/taskContractTools.ts` (`runContractTool`); contract versions in `lib/team/taskCoordinator.ts` (`recordTaskContract`) |
| Verification and reviews | `lib/review/verification.ts` (`prepareVerificationPlan`, `verifyTask`, `verificationForModel`), `lib/review/artifactVerification.ts` (deliverables, currency, independent artifact checks), `lib/review/projectChecks.ts`, `electron/html-verifier.js` with `electron/html-verifier-probe.js`; teammate reviews in `lib/review/finalReviewEvidence.ts` |
| Roles and delegation | `lib/team/workerPolicy.ts`, `lib/team/delegation.ts`, `lib/team/codingCapabilities.ts`; enforced in `lib/tools/tools.ts` (`availableTools`, `executeTool`) |
| The run loop and budgets | `lib/agent/runs.ts` (`beginRun`), `lib/agent/execution.ts` (`executeRun`), `lib/agent/llm.ts` (`runChat`), `lib/agent/runLoopTurn.ts`, `runLoopDispatch.ts`, `runLoopCompletion.ts`, `runLoopState.ts`, `runBudget.ts`, `runProgress.ts`, `runRecoveryEpisode.ts`, `steering.ts`; tasks and the shared budget in `lib/team/taskCoordinator.ts`, `lib/team/taskUsageContext.ts` |
| Coding orchestration | `lib/team/codingOrchestration.ts`, `codingOrchestrationState.ts`, `codingAssignment.ts`, `codingWorkerEvidence.ts`, `codingReviewBudget.ts`; `lib/review/codingVerification.ts` |
| Jev | `lib/review/typesafe.ts`, `reviewEvidence.ts`, `reviewPresentation.ts`, `reviewApplicability.ts`, `reviewRecovery.ts`, `jevAssistance.ts`, `jevRunContext.ts` |

Design rules that the rest of this document applies:

1. **One definition per rule.** A rule two places need is one function both call: the task's deliverables are
   `artifactPaths`, read by verification, the worker handback and the coding review gate.
2. **Decisions are made in code from recorded evidence.** A check passes when running it says so (`verifyTask`),
   progress is measured from tool results (`RunProgress`), and a teammate's review is read from its recorded run
   (`finalReviewEvidence`). What the model claims in an answer decides nothing.
3. **Every refusal says what to change.** `validate` names the bound and what arrived, `checkProblems` the field and
   the fix, and a `blocked` completion always lists actions.
4. **A stuck state ends, with its reason.** The same unfinished state is pointed out `SAME_BLOCK_LIMIT` times; then
   the run ends as `needs_review` with the reason the agent saw.
5. **A limit closes a run; it does not discard it.** At a limit the run gets one closing turn judged on recorded
   evidence, so verified work still completes.

## 2. Vocabulary

| Term | Meaning | In the code |
|---|---|---|
| Run | One execution of one bot in one conversation, from `beginRun` to a terminal status and a receipt. Every delegated worker is its own run in its own conversation | `runs` rows; `lib/agent/runs.ts` |
| Round | One model request and the tool calls of its response: one iteration of the loop. `CODING_WORKER_BATCH_TURNS` calls it a turn. A **request** is any model call charged to the task (a round, its retry, a compaction summary, a Jev review), so a task spends at least as many requests as rounds | the loop in `runChatWithAccounts` |
| Task, attempt | A **task** is what the user asked for, across runs: it carries the owner, the versioned contract, the shared request allowance and whether work has started. An **attempt** is a run bound to a task: in the owner's conversation the first run and each Continue after it; a child run is an attempt of the same task with a parent run | `agent_tasks`, `task_attempts`; `TaskContext` and `bindRunToTask` in `lib/team/taskCoordinator.ts` |
| Owner | The bot responsible for the task; only it may change the contract or complete the task. In a coding task the owner is the **coordinator**; code and prompts also say orchestrator, main bot and parent | role `owner`; `orchestratorBotId` |
| Coding worker | A child run that implements one batch for the coordinator. What it returns is a **handback**; a **handoff** is something else: passing the whole task to another bot after the user agrees | role `implementation`; `asCodingWorker`; `dispatchCodingWorker` |
| Consultant | A delegated teammate that reads, researches and advises, and changes no file. Prompts say delegated worker; the act is a consultation | role `consultation`; `asWorker` |
| Specialist | A delegated teammate that creates exactly the files assigned to it | role `specialist`; `asSpecialist` |
| Contract | The task as the agent recorded it: objective, requirements, check ledger, review obligations | `TaskContract` |
| Requirement | One thing the user asked for, of kind `artifact`, `behavior` or `source`. Older names in types and stored data: acceptance, acceptance criterion | `Requirement`, ids `r1`, `r2`, … |
| Check | One machine-run test of one requirement. Older name: acceptance check | `ContractCheck`, ids `c1`, `c2`, … |
| Verification | One execution of every active check and of the harness's own checks, and its saved result. It is **current** (the code also says fresh) while it passed and its contract, files and inputs have not changed since | `verify_task`; `verifyTask`; `verificationWithSourcesIsCurrent` |
| Deliverable | A file the task produced or an active check names. The code says artifact | `artifactPaths` |
| Closing turn | The last request of a run that reached a limit or stopped making progress: no tools, one answer, judged on recorded evidence. Also closing answer, closing summary | `prepareClosing`; `recordedOnly` |
| Receipt | The stored summary of a finished run | `buildReceipt` in `lib/storage/receipts.ts` |

## 3. The task contract

### Delivery before an external action

Each requirement can carry a `delivery` quote saying what to send and where. The contract accepts only a
verbatim passage from a user turn in this task. The quote is part of the requirement and its digest. It
freezes with that requirement. A quote helps locate the request and grants no permissions. Service work
without files needs no extra planning call. The review reads the original task turns and later corrections
through `taskMessages`, so it survives context compression and Continue. A worker sees its own assignment.

The registry marks MCP calls and shell commands for inspection. Before model review, a discovered MCP
schema checks top-level required fields and choices from scalar enumerations. Other constraints remain
the server's responsibility. Discovery hints can exclude read-only MCP tools from model review and
identify optional fields. Inspection uses visible text, including quoted prose in scripts.
For shell commands it requires a visible HTTP destination. This is a limited review of proposed text.
It cannot establish all effects of a program, detect every dynamically computed value or replace approval.

For candidates, the active model gets a separate question without tools or the agent's previous reasoning.
Only a verdict identifying both an external destination and a matching excerpt of an extra report can
defer the original call. A first uncertain opinion leaves normal approval in place. The review skips
oversized inputs and preserves the closing budget. Each model request counts against the task allowance.
Two ceilings govern the same running count of opinions. Short labels inside programs can spend at
most one per ten completed work rounds. Direct text and sentence-like literals can use up to one per
work round, including unused rounds. A batch earns no extra allowance. A changed proposal after a
dispute may borrow one priority opinion. Failed opinions count too. With fewer than four usable requests
or four seconds of work time left, no opinion is requested, even on a correction. Each opinion can use
at most a quarter of remaining work time, capped at 25 seconds. Skipping an opinion is inconclusive,
never evidence for a new refusal or clearance of a disputed text. Schema and replay checks still run.

An unresolved dispute gets one correction. An identical retry stops without a new model request. Another
conflict or an inconclusive recheck closes for review. During a correction, the last successful call on
the same channel cannot be replayed unchanged or with only optional fields removed. A successful action
clears the dispute for that tool. No proposed arguments are rewritten or automatically resubmitted.

Even outside a correction, a service call containing direct text cannot repeat the last successful
input to the same server and tool within this task. Object key order is irrelevant. Changed arguments,
quoted literals alone and tools advertised as read-only do not trigger this check. On a match the model
gets one opportunity to continue from the confirmed result. A repeated replay stops for review.
Continue restores the last successful service inputs by matching saved calls and results by attempt,
call ID and tool name. Earlier attempts cannot supply missing optional-field metadata. Disputes and
advisory counters remain local to the run.

### Requirements and verification

A contract (`TaskContract` in `lib/harness/contract.ts`) has an `objective`, `requirements` (`r1`, `r2`, …: what the
user asked for, each an artifact, a behavior or a source), `checks` (`c1`, `c2`, …: the agent's tests, each for one
requirement) and `reviews` (teammates the user asked to review, and the files they read). Its integrity rules:

1. Requirements are the user's request in the agent's words. Once work has started, their text does not change.
   Only a new task changes what is asked. The contract, the plan and the saved verification are kept with the
   conversation and read by it, so a new task in a conversation that exists begins without those of the task before
   it (`beginTaskInChat` in `lib/team/taskCoordinator.ts`); the messages stay. Two places start one, each in the
   transaction that starts its run: `POST` in `app/api/chat/route.ts` for a message that is not a continuation, and
   the scheduler's claim of an occurrence (`claimTask` in `lib/team/scheduledTasks.ts`), which runs in a conversation
   that exists when the task keeps to one chat ([AUTONOMY.md](AUTONOMY.md), section 6). A continuation keeps the
   contract and the plan (section 7, **Continue**). A requirement's kind says how it is proven, and one correction
   of it exists: from behavior to artifact, with a reason and a check that reads the file (`kinds` of
   `revise_checks`, below). The kind it had stays on the requirement. A repeated definition during planning cannot
   downgrade a behavior, and keeps a correction that was made.
2. Checks are a ledger: added at any time, replaced with a stated reason, never deleted. Every decision reads active
   checks only (`activeChecks`), and whether a check passes is computed by running it.
3. A requirement is **covered** only when at least one active check can prove it (section 4) and every active check
   and linked project check for it passed (`contractStatus`). Otherwise it is `failed` or `unverified`.

Only the task's owner writes the contract. `recordTaskContract` (`lib/team/taskCoordinator.ts`) accepts it from the
task's root run, in the task's chat, when the bot that acts in that run owns the task. That need not be the bot the
chat belongs to: a coordinator owns its coding task in the chat of the bot the user addressed (`pinCodingConfig`), and
an approved handoff makes the recipient the owner (`recordTaskHandoff`). A child run is refused, and the worker roles
are not offered the tools. Each change is a new version in `task_contracts`; saving the same content again is not a
version, so a retry never looks like progress. A coding coordinator gets the two tools without command checks
(`contractToolDefinitions(false)`, `CheckPolicy.allowCommands`), because it may not author shell commands. A contract
stored in an older format is converted when read (`readContract`), which never throws.

**`set_task_contract`** (`defineContract`) takes the objective, 1 to 64 requirements with distinct texts, each with
its kind and optionally `checks` and `projectChecks`, and optional `reviews`. Ids follow the order given and check ids
are never reused. Before work starts, a call defines or fully redefines the contract.

**When requirements become fixed.** Work has started (`workStarted` in `lib/review/taskContractTools.ts`, passed as
`ContractContext.frozen`) once `markTaskAction` has run for the task: when a tool whose policy has
`invalidatesVerification` is admitted (its `execution` in `lib/tools/toolRegistry.ts`: file writes, commands, MCP calls, image
generation, window control) or a coding worker is dispatched. From then on `set_task_contract` with the same objective
and requirements keeps everything and adds the checks that are new (`redefineFrozen`); with different requirements it
is refused with a pointer to `revise_checks`. A requirement whose kind was corrected is the same requirement under
the kind it has and under the kind it had. A replacement made after that point is marked `revisedAfterFreeze` and
is always shown with the result (`ContractStatus.revisions`).

**`revise_checks`** (`reviseChecks`) takes four lists. For a check the model first chooses a saved
`ref` and gives a `reason`, then supplies the check fields. This keeps the choice between adding and
replacing explicit even when a provider generates only required fields. The model sees one check schema
throughout the run. The available ids come from the saved contract in the conversation.

The execution schema also accepts the earlier `requirement` and `check` fields. Combining either one
with `ref` is refused. Each reference is resolved in order against the ledger. A missing or invalid
reference leaves that item unsaved, while valid siblings can still be saved. A file name or similar
check never determines which entry to replace. The ledger, history and verification rules are shared.

| List | Effect |
|---|---|
| `checks`, a requirement id such as `ref: "r2"` | A new check for that requirement. A check equal in every field to an active one (`sameSpec`) is a no-op. One that asserts the same thing as an active check after different steps (`sameSubject`) is added, and the answer says that both stay active and the older one should be replaced if it is outdated |
| `checks`, a check id such as `ref: "c3"` | Replaces that check: a reason of at least 10 characters, and the new check. The old check must be active and the new one must differ. A superseded one answers with the check now in force for it (`inForce`: the active end of its replacements) and both ways on: replace that check, or add a check to the requirement. One wrong check is often corrected into two, both sent as its replacement, and the second is the one refused. It stays with the old check's requirement; naming another requirement as well is refused. The old check becomes `superseded` with `supersededBy`; the new one records `replaces` and `reason`. When an identical active check already exists for that requirement, it becomes the replacement, so no scenario runs twice. A new reference must match an id exactly |
| `kinds` | Corrects a requirement's kind: `requirement`, `kind` and a `reason` of at least 10 characters. One correction exists (`KIND_CORRECTION`): a requirement recorded as a **behavior** becomes an **artifact**. The schema offers `artifact` only; the other direction and a source requirement are refused, and correcting an artifact is a no-op. The requirement keeps its text and gains `corrected: { from, reason }`; the contract gets a new version and the task an event (`kinds_corrected`). It is for a requirement that is about a file or its content, which nothing done with the page or program could show: "the total is computed, not written as a constant" is 100 in every state, so a browser check of it is true before its steps, and a check of the source proves an artifact only. In three live runs the model got around that: it changed the page's visible text (2026-11-20), covered the requirement with a check that read another element (2026-11-24), and had a worker add an attribute nobody asked for, after two extra batches (2026-11-25). Beside the reason it needs an active check of what the file says, `file_contains` or `file_not_contains` (`readsContent`), which can come in the same call, and only such a check proves the requirement afterwards: "this app is difficult to run" with a check that `app.js` exists is refused. The harness records the reason and does not judge it; the correction is always shown with the result (below) |
| `projectChecks` | Links project checks the harness discovered (section 9) to a requirement by name. A name the workspace does not have is refused with the list of available ones. Only a project *test* proves a behavior requirement; a build or typecheck proves an artifact only (`projectCheckRunsBehavior`) |
| `reviews` | Adds review obligations. A reviewer must be a teammate of the owner, the owner must have `delegate_tasks`, and the paths must be exact files inside the workspace (`mergeReviews`, `dropInvalidReviews`) |

**`file_unchanged` baselines.** The baseline is the path's digest when the check is added (`pathDigest` in
`lib/review/pathDigest.ts`; for a folder, every file under it, up to 5,000). A later check for the same path, however
spelled, inherits the first baseline, so replacing a check after an edit cannot make the edited file the original.

**Limits.** 64 requirements of up to 300 characters; 200 active checks (`MAX_CHECKS`; a replacement keeps the
number, so a full contract can still be corrected); 2,000 ledger entries including superseded ones (`MAX_LEDGER`);
12 reviewers with 1 to 32 paths each. One call carries up to 32 checks per requirement, or 32 checks in a
`revise_checks` call. Each bound is defined once, where it is enforced: `CONTRACT_LIMITS` (`lib/harness/contract.ts`),
`CHECK_LIMITS` (`lib/harness/checks.ts`) and `BROWSER_LIMITS` (`electron/browser-acceptance-contract.js`); the tool
schemas (`contractToolDefinitions`) read them, and the argument validator enforces the schema.

**What the tools answer.** A call is saved in part: valid items are saved, and each refused item comes back in
`notSaved` as `{ at, problems }`, where `at` names the item (`requirements[1].checks[0]`, `checks[0]`) and `problems`
say what to change. The result also has `saved`, the new `version`, `contract` (`contractForModel`: the ids later
calls use) and a `note` that says what to do next, one case each: saved and ready for `verify_task`; saved, but the
named requirements still need a check that can prove them; "Saved in part", with the number of refused changes;
"Nothing changed: the contract already says this."; and "Nothing was saved: every change in this call was refused".
The two notes with refused changes share one sentence (correct them and send them again), and "Saved in part" does
not name `verify_task`: the next step is the correction. An input that saves nothing (`ContractError`: for instance
changed requirements after work started, or a limit exceeded) fails the call with its message and "Nothing was saved."

**Words of the request that got lost.** Requirements are the request in the agent's words, so a word can go missing, and
then the checks prove the wrong thing: in a Terminal-Bench run of 2026-12-23 `async run_tasks(...)` became
`run_tasks(...)`. When `set_task_contract` saves, `unquotedSpans` (`lib/harness/requestedSpans.ts`) compares the inline
code of the user's messages in this task (text in backticks; fenced blocks do not count) with the requirements, the
active checks and the review files, and the note names each span that is not there in full, up to eight. Spacing and the
direction of slashes do not count as a difference, and a path inside the workspace may be written from there. It is a
hint: the contract is saved, an example needs nothing, and a span the saved contract already lacked is not named again. Before
work starts the note asks for the contract again, afterwards for a check through `revise_checks`.

**When to request the plan.** For a requested comparison, the owner's first successful file read carries
a reminder to finish inspecting the inputs and record the checks before writing. Otherwise the ordinary
reminder comes with the third action of a task still missing its contract (`ASK_FOR_CONTRACT_AT` in
`lib/review/taskContractTools.ts`). Both use the `recordRequirements` field of a tool result. The
agent must have `set_task_contract`. The reminder comes from `withContractReminder` in
`lib/agent/runLoopDispatch.ts` once per run and leaves the prompt head intact. The progress guard
excludes this field when comparing results. Read-only work and ordinary saves can proceed without a plan.

**A contract that comes late.** A contract written after the work tends to describe what was done: in a Terminal-Bench run
of 2026-12-23 it came at message 64 of 72, its checks named only files the run had already copied, and the folder the
request asked for was missing. A contract first set after actions of the task keeps their number (`TaskContract.afterActions`:
calls whose policy has `invalidatesVerification`, so every command counts, also one that only read). From
`LATE_CONTRACT_FROM` (5) on, a completed run says so in its notes, Run details under the requirements and the Obsidian
report ("The requirements were written down only after 63 actions, ...", `lateContractNote` in
`lib/harness/contract.ts`). It is said to the user and refuses nothing: a late contract is not always wrong. What the
model reads is unchanged (`statusForModel` leaves the number out).

**Where a corrected kind is shown.** The contract listing marks the requirement (`r3 [artifact, was behavior]`). The
requirement's row of a saved status carries `corrected` (`RequirementStatus`), which a completed run turns into a note
beside the replaced checks ("Requirement kinds corrected during the task: r3 from behavior to artifact (reason)",
`completionNotes` in `lib/harness/completion.ts`), Run details lists under the requirements, and the Obsidian report
repeats (`correctedKinds`, one reader for all three). The status a model reads leaves the field out
(`statusForModel`): the model gave the reason itself, and it is not sent back with every verification.

## 4. The check vocabulary

A check is a flat object (`CheckSpec` in `lib/harness/checks.ts`). `checkProblems` refuses a check for one of two
reasons only: it could never produce a meaningful result, or it would let a weaker check stand in for the requirement.
There are no style rules. A path target must be inside the workspace and must not be a URL.

| Kind | `target` | Passes when (`verifyTask`) |
|---|---|---|
| `file_exists` | a file | the path exists and is a file |
| `file_absent` | a file or folder | nothing exists at the path |
| `file_contains` | a file | literal, case-sensitive substring, with one optional final newline for a whole-file match |
| `file_not_contains` | a file | the file's text does not contain `expected` |
| `file_unchanged` | a file or folder | its digest equals the baseline taken when the check was added |
| `command` | a shell command | it exits with `exitCode` (default 0) within 120 s and, when `expected` is given, stdout contains it |
| `browser` | a workspace `.html` or `.htm` page | after `steps` on a fresh isolated page, the one `assertion` holds |
| `source_url` | an http(s) URL | a `fetch_page` result of this conversation returned usable text for that URL, or for the same document at another address (`sameSourceDocument`) |
| `source_read` | a file or folder | every current file under it was returned in full by `read_file` in this task; `expected` is the exact file count (`sourceReadEvidence`) |

**Browser checks** open the page in the verifier (section 9), carry out up to 24 `steps`, then observe one
`assertion`. The target of `click`, `fill` and `focus` must match exactly one element that is visible, enabled, not
covered and at rest; otherwise the step, and with it the check, fails with the reason. The steps
(`normalizeBrowserSteps` in `electron/browser-acceptance-contract.js`):

| Action | Fields | Meaning |
|---|---|---|
| `click` | `selector` | A mouse press and release on the one matching element |
| `fill` | `selector`, `value` | Puts `value` (up to 2,000 characters) into a field, as the browser tool's `fill` does (`FILL_INPUT_TYPES` in `electron/browser-acceptance-contract.js`, handed to both). An editable input that takes typing (text, search, email, url, tel, password, number) or a textarea has its content selected and `value` typed. A field with no typed form (range, date, datetime-local, month, week, time, color) has its value set at once and receives one `input` and one `change` event, as when a visitor clicks a slider's track; a value in a form the field does not take fails the step with the cause. Anything else is refused. In 2.7.0 a slider was refused too and moved only with `focus` and `press`: a check that filled one had to be rewritten into key presses, and kept the values of a single move (live run of 2026-11-24) |
| `select` | `selector`, `value` | Chooses the option of a native `<select>` by value or label and fires `input` and `change` |
| `focus` | `selector` | Gives the element keyboard focus |
| `press` | `key` | One key a keyboard user moves through a page with: `Escape`, `Enter`, `Tab`, `Shift+Tab`, `Space`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `PageUp` or `PageDown` (`PRESS_KEY_EVENTS`), so a slider, a radio group, a list or a game is tested with its own keys. The names are those the browser tool's `press` takes. No character and no shortcut: typing is `fill` |
| `reload` | none | Loads the page again in the same session; its storage is kept |
| `viewport` | `width`, `height` | Sets the viewport size: 240 to 2560 by 240 to 1600 |
| `wait` | `ms` | Waits 1 to 10,000 ms (`MAX_STEP_WAIT_MS`) |
| `wait_for` | `selector`, `ms` | Waits until a match is visible; default 5,000 ms |

These nine steps are also actions of the `browser` tool, under the same names and with the same fields (section 11;
`BROWSER_TOOL_ACTIONS` in `lib/integrations/browserTypes.ts`, `tests/browser-steps-vocabulary.test.mjs`): an agent can
try a check's steps in the tool as written, and write the steps it tried into a check. The verifier still carries them
out itself, on a fresh page with its own input, because a check must not depend on the session an agent worked in.

| Assertion | Holds when |
|---|---|
| `visible` | every match has layout and is not hidden by CSS |
| `in_view` | every match is fully inside the viewport and not covered |
| `hidden` | at least one element matches and none is visible |
| `absent` | no element matches |
| `count` | exactly `expected` elements match |
| `text_contains` | every match's readable text contains `expected` |
| `text_not_contains` | no match's readable text contains `expected` |
| `text_equals` | every match's readable text is exactly `expected` |
| `focused` | the match has keyboard focus |
| `no_horizontal_overflow` | neither the match nor the page scrolls horizontally |
| `value` | a native input, textarea or select has exactly `expected` as its value |
| `images_loaded` | every match is a decoded `<img>` |
| `webgl_rendered` | a WebGL canvas drew visible pixels; with `animated: true` its pixels also change between two observations |
| `no_console_errors` | the page logged no console error, threw no uncaught exception and no load failed |
| `no_external_requests` | the page requested nothing outside the workspace |

The last two are **page-level assertions** (`PAGE_ASSERTIONS`): they take no selector and are judged from what the
page session recorded, not from the DOM.

**Readable text** is one definition for the three text assertions (`readableText` in
`electron/html-verifier-probe.js`): the text of the element as the page shows it, which is the browser's `innerText`
and the text an agent sees in a snapshot of the browser tool. Text in scripts and styles and in anything CSS hides
does not count, an element that is not displayed has no text, and CSS `text-transform` is applied: a heading written
"Mission" and shown in capitals reads "MISSION". Text is compared the way it is read, with a run of spaces and line
breaks as one space, so words in neighbouring boxes read as one line. When a text check fails although the page shows
the words in another letter case, the failure says how the page shows them: the check is what needs to change, not
the page.

**Selector rules and the time budget** (`cssSelectorProblem`, `normalizeBrowserAssertion`). A selector is plain CSS of
up to 300 characters, evaluated with `querySelectorAll`. Playwright and jQuery dialects are refused when the check is
saved: `text=` and similar prefixes, `>>`, `:has-text()`, `:contains()`, `:visible`, `:first`, `:eq()`. Without a
selector, `text_contains`, `text_not_contains` and `no_horizontal_overflow` read `<body>`; the other element
assertions need one. Apart from `absent` and `count`, an assertion fails when its selector matches more than 32
elements. One page has 5 s without steps, or 15 s plus every explicit wait with steps, at most 90 s
(`browserCheckTimeoutMs`, `PAGE_BUDGET_MS`); steps whose waits add up to more are refused when the check is saved.

**What can prove a requirement** (`checkProves`). Only **source** requirements can be proven by
`source_url` or `source_read`. These checks establish access to a source. An **artifact** needs a check
other than those two. A **behavior** needs a `command`, a
linked project test, or a browser check that exercises the page (`exercisesPage`): one with a step that uses the
page's controls (`PAGE_INTERACTIONS`: `click`, `fill`, `select`, `focus`, `press`), a page-level assertion,
`no_horizontal_overflow` after a `viewport` step, or `webgl_rendered` with `animated: true`. The reason: behavior means
that something happens when the thing is used, and a file's text, or what a page shows when it opens, cannot show
that. A `reload` alone loads the page again and shows what it shows when it opens; after a click or a key press, it
shows that the result stays. The contract tools and the "needs a check" detail say this in one sentence
(`behaviorProofInWords` in `lib/harness/checks.ts`): it names the steps from the same list, and leaves the command
out for a contract that takes none. That is a coding task's contract (`contractTakesCommands` in
`lib/team/codingOrchestrationState.ts`), whether its coordinator or one of its workers reads the status. Told "a
command or a project test", a coordinator wrote a command check and was refused (live run of 2026-11-25).

**Already true before the steps.** When a check has a step that uses the page's controls (`usesPageControls`, the
same list) and its assertion reads the page (`comparableBeforeSteps`), the verifier also looks at the page before
each such step: at the fresh page, and between the steps for as long as one that uses the controls still follows. A
step made the assertion true when it was false at one of those looks. So a round trip counts: "press End, click
Reset, read 50" is true on the fresh page and false before the Reset click. A state that only the verifier's own
reload or wait brings back does not: after the last step that uses the controls nothing is looked at. If the
assertion held at every look and passes after the steps, the result stays a pass and its detail adds
`HELD_BEFORE_STEPS` (`lib/review/browserAcceptance.ts`): a page whose controls do nothing would pass too. Such a
check does not prove a **behavior** requirement (`requirementStatus`): when every check that could prove one held
before its steps, the requirement stays unverified and "needs a check whose steps make it true", naming the checks to
replace. For any other requirement it is a fact for the task owner, not a gate. A value that no step changes (a total
that is the same in every state) is true at every look, so it cannot be proven this way. When such a requirement is
about how a file is written, its owner corrects its kind to artifact with a reason (`kinds` of `revise_checks`,
section 3), and a check of what the file says proves it. The "needs a check" sentences do not point there: the tool's
description does, so that a behavior that is merely hard to prove is not invited to become an artifact.

## 5. Roles

A run has one of four roles (`ExecutionRole` in `lib/team/workerPolicy.ts`). It is carried by `AsyncLocalStorage`
(`asWorker`, `asCodingWorker`, `asSpecialist`), so it follows the child run's work and cannot leak into another chat.

| Role | Tools | Must verify files | Delivers | Told when it reaches for another tool (`workerToolRefusal`) |
|---|---|---|---|---|
| `owner` | everything its bot is allowed | yes, except a bot with computer access (`requiresArtifactVerification`) | the task's result | not applicable |
| `implementation` (coding worker) | `list_files`, `read_file`, `view_image`, `search_files`, `obs_recall`, `read_skill`, `history_recall`, `update_plan`, `write_file`, `edit_file`, `run_command`, `browser`, `verify_task` | yes, but does not repair outside its batch | changed paths, actual results, criteria still open | "A coding worker may read, write and edit files, run commands, use the browser and run verify_task. Hand anything else back to the parent; no action was executed." |
| `consultation` | the read tools (files, search, `fetch_page`, recall, `update_plan`, Google read tools) and `browser` | no | findings with evidence and uncertainty | "Delegated workers may only read and search, pages in the browser included. Return findings to the parent; no action was executed." |
| `specialist` | the consultant's tools plus `generate_image`, `write_file`, `edit_file` | no | exactly its assigned files and a short answer | "A specialist may read, use the browser, generate images and write its assigned files only. No action was executed." |

The policy is applied twice in `lib/tools/tools.ts`: `availableTools` leaves other tools out of the catalog, and
`executeTool` refuses a call that arrives anyway. Three more limits apply: the bot's own tool list; a specialist's
writes are accepted only for its assigned paths (`assertSpecialistWrite`); and in a coding task the owner is a
coordinator that may not use `write_file`, `edit_file`, `run_command`, `mcp_call`, the install tools or
`handoff_to_bot` (`codingCoordinatorToolAllowed` in `lib/team/codingCapabilities.ts`). What a role must deliver is its
standing instruction (`workerInstruction`), a system message after the history on every request of a child run.

**Hybrid agents.** The setting defaults to off, including on upgrade. When enabled in Settings → Agent,
a local owner may ask the selected model for a second opinion by giving its own bot ID to `delegate_tasks`.
All owner addresses must be loopback. Only direct text consultations take this route. Named teammates,
images, command checks, file assignments, further delegation and conversations with Google sources keep
their existing routing. The chosen provider may see the consultation, agent instructions, relevant memory
and files read by the worker. The usual permission checks, concurrency limits and shared task budget apply.
Disabling the setting stops new assignments. An already dispatched run retains its model.

**Delegation** (the `delegate_tasks` tool; `delegateTasks` in `lib/team/delegation.ts`). The owner hands one to three
tasks to itself or to teammates and waits for the whole batch; a child cannot delegate further. Each child gets its
own conversation and run, bound to the parent's task, so it spends the same shared allowance. A consultant is finished
when it answers, a specialist when this run has written every assigned file (`missingSpecialistOutputs`). Neither
verifies: the owner verifies what they delivered.

- A task without `outputs` is a consultation. Consultations run in parallel; at most three delegated workers of one
  parent run at a time. A connection the user set to serve two or more requests at once
  (`LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS`) lets more than three work at once when each of them has a place of
  its own on such a connection, eight at most (`widthProblem` in `lib/team/delegationWidth.ts`); the owner's team card names the teammates it serves
  (`widthLine`). With nothing set the limit and its two messages are unchanged, and so is the definition of
  `delegate_tasks`: only where some connection is so set does an owner read one that takes up to eight tasks
  (`delegationTool` in `lib/tools/tools.ts`).
- A task with `outputs` (up to 8 exact files, `MAX_OUTPUTS`) is a specialist assignment. No file has two authors, and
  in a coding task code is never a specialist output (`isCodeArtifact`): it goes to the coding worker, whose work is
  reviewed and verified. Specialists take turns, because the writer lease covers the whole workspace; before the first
  one starts, the parent's processes are settled and its lease is released.
- The result per worker is its answer, cut to `answerAllowance` (a quarter of the parent's window shared among the
  batch, between 2,000 and 18,000 characters each), its status, and for a specialist a report per file (`created`, or
  `existedUnchanged` for an older file it did not touch). Files a specialist wrote become the parent's deliverables
  and clear the parent's saved verification.

## 6. The run loop

```mermaid
flowchart TD
  setup["executeRun, run setup"] --> closing{"closing reason set?<br/>limit, stagnation, worker boundary,<br/>unusable response"}
  closing -- no --> request["deliver queued user messages,<br/>prepare the messages, streamTurn"]
  request -- "context rejected" --> retry["prepare again, smaller"] --> request
  request -- "unusable response" --> stream{"stream recovery left<br/>in this progress episode?"}
  stream -- yes --> rs["recover_stream pair"] --> closing
  stream -- no --> setreason["set closing reason"] --> closing
  request -- "cut off at output limit" --> output{"output recovery allowed?"}
  output -- yes --> ro["recover_output pair"] --> closing
  output -- "no: budget_exhausted" --> status
  request -- "tool calls" --> tools["dispatchToolCall for each call,<br/>then stagnation check"] --> closing
  request -- "answer" --> judge["evaluateFinalAnswer"]
  judge -- continue --> closing
  judge -- "break" --> status["run status, then: settle processes,<br/>freshness fence, finishRun, receipt"]
  closing -- yes --> last["closing turn: no tools,<br/>judged on recorded evidence"] --> status
```

**A run from start to receipt.** `beginRun` (`lib/agent/runs.ts`) inserts the run, binds it to its task and starts the
clock. `executeRun` (`lib/agent/execution.ts`) is the one lifecycle for interactive, scheduled and delegated runs. It
calls `runChat`, which returns a status and a reason. Then, in this order: the clock stops (`stopClock`: the time
limit is for the agent's work, not for finishing up); the run's processes are settled (`quiesceRunResources`) and its
browser session is closed; the **freshness fence** commits a `completed` result that rests on a passing verification
only if that verification and every requested teammate review are still current, and otherwise ends the run as
`needs_review`; `finalRunOutcome` (`lib/agent/runLifecycle.ts`) decides the terminal status in one transaction, where
a Stop requested meanwhile wins; `finishRun` stores the status and `buildReceipt` the receipt.

**Run setup** (`runChatWithAccounts` in `lib/agent/llm.ts`) happens once: the prompt head is built, the model's window
is discovered, the round limit is set, the start-of-run questions are asked (section 12) and the run context block is
written. A Continue first runs the saved checks again (section 7). Then **one round** does this:

| Step | What happens |
|---|---|
| Closing check | If a closing reason is set, this round is the closing turn (section 8). A reason is set here when the time reserve is reached (`summaryTimeReached`), when the task has one usable request left (`taskRequestAllowance`) or when the round limit is reached; earlier rounds set it for stagnation, a coding worker's boundary or an unusable response |
| Steering | Messages the user queued are delivered, except in a closing turn |
| Preparation | `prepareRound` rebuilds the messages from SQLite (`prepareMessages` in `lib/prompt/assembly.ts`), fits them into the budget of `lib/harness/tokenBudget.ts`, compacts old history when `shouldCompact` says so, and tells the model in one note what changed since its previous request |
| Request | `streamTurn` (`lib/models/provider.ts`). Text and reasoning are streamed into an `active` assistant row |
| Outcome | A failed or unusable response and an output cut-off are handled as in section 7. Tool calls run in order through `dispatchToolCall` (`lib/agent/runLoopDispatch.ts`): every recorded call gets exactly one result row, also when it is refused or stopped, and every result is measured by `RunProgress`. An answer without tool calls goes to `evaluateFinalAnswer` (section 8), which continues the loop or ends it |

**A round is an assistant row.** Every assistant row the run records is written by `recordRoundRow`
(`lib/agent/runLoopDispatch.ts`) under the speaker's bot and announced with a `speaker` event: the model's rounds, and
the calls the run makes for itself (`recordRunCall`: the screen observation before the first round, verification,
Jev's review, the two recoveries). The chat pairs each step with the round that holds its call while the run streams
(`lib/client/chatView.ts`) as it does from the stored rows afterwards (`lib/client/chatTurns.ts`). A step's label is
its tool's (`lib/tools/toolRegistry.ts`) in both, except that the recovery of an unusable response names its cause
while the run streams. The prefix of a run call's id tells it from a model's response
(`isRunRecord`, used by `runAnswer` in `lib/agent/execution.ts`).

**Why the prompt head is byte-stable.** llama.cpp and cloud prompt caches reuse only the prefix a request shares with
the previous one, so prompts are append-only (`lib/prompt/runContext.ts`). The head (system prompt, persona, tool
catalog, a frozen memory snapshot from `lib/prompt/promptHead.ts`) is kept the same for every request of a
conversation and bot. What is fixed for one run (clock, the run's own facts, an owner's teammates' models, for a
delegated run who else works on the task, task state, contract, plan) is a run context block, stored once and rendered before the run's first row. What changes
during the run (requests left, a progress correction, a smaller response limit, the run's model or window, the
teammates after a handoff) is a note appended to the last rendered row, written only when a value changes. Changing prompt text or a tool description therefore changes every cached
prefix.

**What a run is told about itself.** The run's own facts are two sentences of the block
(`runIdentity` and `runTime` in `lib/prompt/runContext.ts`): the model that answers, its connection and the context
window it works in; and the working time of the attempt with the part the loop keeps for the closing answer. A run
without a time limit is told that it has none. With them a bot can say truthfully which model it is, and it knows how long
the attempt may take before the first round, not only when the closing turn arrives. The request allowance is in the
task state beside them; the response budget is in the head. The identity sentence is also a note fact: after an
approved handoff, or when a server reports a smaller window than it listed, one note says that it changed and states
the new one. The time is told once, as it stood when the block was written. Workers get the same two sentences for
their own run.

**What an owner is told about its team.** The head names each teammate and its specialty and keeps its bytes. What
can differ from run to run is a part of the block after the run's own facts (`teamCard` in `lib/team/teamCard.ts`):

- a line for each teammate with a model of its own: the model, its connection and, where the connection's list
  states it, the window; that the model is not loaded and its first answer waits for it; that its connection does not
  offer the model, or is no longer configured, so a task given to it fails;
- one line naming the teammates that answer with the owner's model;
- a sentence for each group of teammates that waits for the same model of a server that answers one request at a
  time: tasks given to them together run one after another;
- last, for each teammate that has a record, how the tasks delegated to it ended (below).

The card states only what the app knows without asking a model: the list of a connection on this machine or network
(`/models`, kept half a minute, which every run reads for its own model). A hosted service is not asked, and no model
is asked about itself, which would make a router load it. Whether a server answers another chat at this moment is
left out: it is stale before the owner reads it, and the request waits for its turn anyway. Two models of one server
are said to share a queue only when they are the same model; whether a server is a router is not known before its
`/props` was read. The card is read once for each speaker, so a model that loads during the run makes no note. After
an approved handoff one note states the recipient's own teammates, or that the listed ones no longer apply. A
delegated run cannot delegate and gets no card; neither does a protected profile.

**How a teammate's delegated tasks ended.** Since 2026-12-10 the card ends with a count for each teammate that has
a record (`withRecord` in `lib/team/teamCard.ts`, read by `delegatedRunEndings` in `lib/storage/db.ts`):

```text
How the tasks delegated to them in the last 30 days ended, each with the model it has now, as the app recorded it (a count of endings, not a judgment of the work):
- coder (Forge): 6 tasks, 5 handed back, 1 ended without a result.
- reviewer (Sage): 6 tasks, 6 handed back.
```

- **What is counted.** The delegated runs that ended in the last 30 days (`TEAM_RECORD_DAYS`) on the model the
  teammate has now: a teammate that was given another model starts a new record. Handed back means the run ended on
  its own, with its answer or for its parent's review. Without a result means it failed or ran out of its time or
  budget. A run that was stopped, or that the app's closing cut off, is no ending of the teammate's and is left out.
- **From how many.** Five such runs (`TEAM_RECORD_FROM`). A teammate with fewer gets no line, and a team without a
  line reads the card as before, the same bytes.
- **Deleted chats.** Their delegated runs count from what the app kept of them
  ([TEAM-OUTCOMES.md](TEAM-OUTCOMES.md)); with that record switched off only the chats that exist count.
- **By id, then name.** A line reads "coder (Forge)", the other way round than the card's own lines (measured, below).
- **What it is not.** A count of endings: a teammate that is given the hard tasks looks worse, and a run that
  handed back is not thereby right. Whether owners choose better with it has not been measured.

Like the rest of the card it is read once for each speaker, so a task that ends during the run makes no note.

**What the record changed, measured.** One recorded request of an owner on GLM (a coder and a reviewer on its model,
"give one teammate the bug in `median`") was sent again with record lines added to its card, on 2026-12-07 and
2026-12-10. The count is how often the fix went to the reviewer instead of the coder; the reviewer's line said 6 of
6 handed back wherever it had one. Without a record the fix went to the coder 8 of 8 times.

| Lines for the coder | 6 of 6 | 5 of 6 | 4 of 6 | 1 of 6 | 1 of 6, no line for the reviewer | 1 of 6, thinking High |
| --- | --- | --- | --- | --- | --- | --- |
| Name first, "Forge (coder)" | 0 of 8 | | | 8 of 8, as `bot_id: "sage"` | | |
| Id alone, "coder" | 1 of 32 | 7 of 32 | | 5 of 32 | 0 of 32 | 1 of 8 |
| Id, then name, "coder (Forge)": what the app writes | 0 of 16 | 0 of 16 | 2 of 16 | 11 of 16 | 1 of 16 | 0 of 12 |
| The same, with "weigh it when you choose whom to give a task" | 2 of 16 | 15 of 16 | 12 of 16 | 15 of 16 | 2 of 16 | 0 of 8 |

- With the name first the model wrote the name where `delegate_tasks` takes the id, which is no bot. With the id
  first, alone or before the name, all 376 calls named a real bot.
- With the id alone the record moved little, and not by how bad it was: one failure moved more than five.
- With the id and the name it moved nothing for a clean record or a single failure, and most of the fixes for a
  teammate that had handed back one task of six.
- A sentence that told the owner to weigh the record made one failure in six count like five. It is not written.
- With thinking at High the model chose by specialty and its thought did not mention the record, whatever the lines
  said. So the record changes a choice only where the owner thinks little; an owner that thinks at length reads it
  and decides by what a teammate is for.

One model, one request, a team of two: how other models and other tasks read the lines is not known.

**What a delegated run is told about the others.** A teammate used to know its own brief and nothing of the runs
beside it. Its block now lists the other delegated runs of the task, one line each: the teammate, the title the
owner gave its task and whether it is working, finished or stopped (`teamRoster` in `lib/team/teamBoard.ts`). Every
teammate of a batch is recorded before the first of them starts, so the list is complete for the batch; workers of
earlier batches and attempts are on it as finished. It carries titles, never another teammate's brief, and at most
the latest nine runs. A run that is offered `team_board` is told in one more line that the board shows what each has
noted and read so far and the answer of one that finished ([AUTONOMY.md](AUTONOMY.md), section 3). The list is told
once: how a teammate stands later is what the board answers. An owner, a coding worker and a run that is alone on
its task get none.

**Budgets** (settings in `lib/storage/harnessSettings.ts`). The shared allowance belongs to the task: every attempt
and every child run draws from it, and Continue does not reset it. A request's input is planned by `contextBudget`:
the window minus the tool catalog when sent, minus an output reserve per role (`OUTPUT_RESERVE_TOKENS`: coordinator
4,096, coding worker 6,144, consultant 4,096, closing 3,072; less below a 32,768-token window), minus a 512-token
margin. Compaction starts above 85 % of that input and packs to 55 % (`COMPACTION`). A step that keeps more than that
counts the envelope of what it omits (`planContextWithMemory`), so that the next request does not compact again by itself.

| Budget | Setting and default | Enforced by | At the limit |
|---|---|---|---|
| Rounds of one attempt | `maxRounds`: 0 (Auto), up to 100 | `attemptToolRounds` (`lib/agent/runBudget.ts`): the setting when positive; in Auto, what the shared allowance leaves minus one, or 20 without a task record; never more than the allowance leaves, nor than the cap a coding worker's dispatch computed | closing turn |
| Time of one run | `maxRunSeconds`: 7,200 (`RECOMMENDED_RUN_SECONDS`); 10 to 7,200; 0 for none | a timer in `beginRun`, paused while the user decides an approval (`pauseRunForApproval`) | closing turn once the remaining time falls to the reserve (`summaryReserveMs`: a fifth of the time left at start, between 1 s and 60 s); at the limit itself the run is aborted and ends `budget_exhausted` |
| Shared requests of a task | `maxTaskRequests`: 160; up to 1,000; 0 for none | `reserveTaskRound` (`lib/team/taskCoordinator.ts`), called for every dispatched model request by `taskModelFetch` (`lib/team/taskUsageContext.ts`) | the last request is kept for the closing answer; beyond it `TaskBudgetError` |
| Output of one response | `maxOutputTokens`: 16,384, capped by the window (`effectiveOutputTokens` in `lib/agent/outputBudget.ts`) | `max_tokens` of each request | output recovery (section 7) |

**Steering** (`lib/agent/steering.ts`). A message typed while the agent works is queued (`queueMessage`; up to 10
messages of 20,000 characters) and delivered at the start of the next round, after the previous round's tool results,
which keeps the order the provider requires. Delivery resets the progress guard. "Send now" (`interruptStep`) aborts
the current step, the model request or the running tool, but not the run: every call of the round still gets a result
that says it was interrupted. A closing turn cannot be interrupted. If the model answers while a message is waiting,
the loop continues instead of judging an answer the user has already extended.

## 7. Recovery inside a run

Recoveries are bounded per **progress episode**: the stretch of work since `RunProgress` last measured new evidence
(`RunRecoveryEpisode`, keyed by `RunProgress.revision()`). New evidence or a user message starts a new episode, so a
long run is not limited by old recoveries and a stuck run cannot recover for ever. The predicates are in
`lib/agent/runLoopTurn.ts`; provider-level retries before streaming are `lib/models/providerRetry.ts`: a rate
limit or a failing gateway (HTTP 429, 502, 503, 504) at most twice, honoring `Retry-After`, and a request the server
says it did not receive whole (HTTP 408, or a 400 whose error is an incomplete request body, `requestNotReceived`
in `lib/models/modelEndpointError.ts`) once. A server that is still away after that is waited for (the next paragraph).
Any other rejection ends the run as `failed` with the server's message, and Continue resumes the task. The chat's banner (`failureNotice` in `lib/review/reviewPresentation.ts`) reads the
same rule: a request that did not arrive twice is "Request did not arrive", a broken connection rather than a
refusal, and a 403 that is a web page is "Model connection blocked", something on the way rather than a refused key
(`refusedOnTheWay`).

**A model server that is away** (`throughOutage` in `lib/models/modelOutage.ts`). A run that has completed a request, that
was continued or that works without the user does not end with the adapter's quick retries. It waits, shows "Waiting
for the model connection" with the reason, and sends the same request again; no response had started, so nothing is
replayed. The wait is ten minutes of waiting (`LLM_CONNECTION_WAIT_SECONDS`, 0 for none), so time a computer sleeps is
not counted. Stop, "Send now" and the run's time limit end it.

| The server | How the wait goes |
|---|---|
| cannot be reached (a lookup without a network, a refused or broken connection, a timeout) | its address is asked with growing pauses, 1 to 30 s, by a request without a key that is not charged to the task; when anything answers, the model request goes out again, six times at most |
| says that its model is loading (llama.cpp, HTTP 503) | the same with its `/health`; the first request of a run waits too |
| answers 502, 503, 504 or 529, or 403 with a web page | the request itself after 2, 10, 30, 60 and three times 120 s |
| answers 429 after the adapter's own waits | the request itself after 60 and three times 120 s |
| answers 500 | the request itself after 2, 10 and 30 s |

When the server that is away is the llama-server the app starts and its process ended by itself, the run has the model
loaded again (`reloadCrashedModel` in `lib/models/localModels.ts`), also when it has done nothing yet, and the wait
looks at `/health` every 5 s at most. One load serves every run that waits, and there is at most one in 30 minutes, so
a model that keeps ending is not loaded for ever. A model the user stopped or never loaded is left alone, nothing is
downloaded, and a load that fails is named in the wait with its reason. A user can also load a model while an agent
works, as long as none runs (`loadingWaitsForAgents`). The vLLM runtime has no such reload.

A refused key, a used-up quota, a model that is not offered, a wrong certificate and a request that is too long are not
waited for. A run's first request waits only when the network itself is down, and 30 s at most: nothing is lost by
asking again, and the user is told at once.

| Situation | Bound | What happens |
|---|---|---|
| The provider rejects the context before any output (`isContextRejection`) | one retry of the round | The round is prepared again and resent. If the error names a smaller window, that window is adopted for the rest of the run (`shrinkToReportedContext`); otherwise the round is prepared against 0.65 of its input budget. No tool of the round has run, so nothing is replayed |
| An unusable response: no executable tool call (`InterruptedModelStreamError` in `lib/models/interruptedStream.ts`) | one per progress episode (`canRecoverStream`), while a round, time and more than one request remain; three, counted apart, for a response that the connection or the server broke off (`brokeOff`: `disconnected`, `error`), with 2 and 10 s before the second and the third | The response is kept as `rejected`, and a `recover_stream` call and result are recorded whose instruction tells the model how to go on (`STREAM_RECOVERY`, the table below) |
| An unusable response with that recovery used (`closesAfterUnusable`) | while a request is left | The run does not fail: it stops asking the model to act and gets a closing turn with `unusableResponseReason`, judged on recorded evidence. A `text_call` is the exception: its text stands as the answer and the completion decision judges it. A parent that receives this run's answer as a handback gets the prose without the written call, and `NO_SUMMARY` when there was nothing else (`runAnswer`). Only without a request left, or in the closing turn itself, does the error end the run as `failed` |
| A closing answer that the connection or the server broke off (`canAskClosingAgain`) | twice in a run, while a request is left | The closing request goes out again. It offers no tools, so nothing can be replayed; without it a run whose work was done ended `failed` |
| A response cut off at the output limit (`OutputLimitError` strips cut-off calls, so nothing runs in part) | two per progress episode (`OUTPUT_RECOVERY_LIMIT`), not two in a row, except that a second consecutive cut-off tool call gets one stricter strategy, and so does a thought ended with thinking switched off (the row after next) (`canRecoverOutput`) | A `recover_output` call and result (`recordOutputRecovery`): reasoning or a tool call asks for smaller complete steps (`OUTPUT_RECOVERY_HINT`: the next file piece of at most 2,000 characters), the stricter one for a single action of at most 500 characters of arguments (`OUTPUT_RECOVERY_STRICT_HINT`), prose for a continuation from where it stopped (`PROSE_CONTINUATION_HINT`; `runAnswer` joins the parts). Reasoning effort is lowered for the rest of the run where the provider allows it; the token limit is not changed. On an OpenAI-compatible connection that is none of the known hosted services (a local server, a remote one, a gateway), for a model the app does not know by name as GPT or Grok, that means thinking switched off, and a server that thinks all the same is found out in that request's own stream: it is ended at its first thought (`OFF_IGNORED_TOKENS`) and asked once more with the lowest effort beside the switch (`streamCompatible` in `lib/models/provider.ts`), which is how every later Off request to that model goes out. Every request sent with the switch alone is watched so, not only this recovery: a closing turn, a run with Reasoning Off, and Auto on a template that thinks only when asked. Asking again can cost two more requests of the task's allowance: the one with the effort and, when the server refuses the effort, one with the switch alone (a refusal of the request's shape that names no field, HTTP 400, 422 or 500, is read as that; a rate limit, a credential or a gateway error is not and stands as the error). So it is done only while the task has both beyond the one request its closing turn needs (`OFF_AGAIN_REQUESTS`); otherwise the response is read to its end, as before the watch, and the model is not remembered, so a later request with room finds it out. The count is read, not reserved: another request of the same task that reserves in between (a parallel worker, the parent, a Jev question) or the hourly limit of unattended work can still refuse the request asked again, and that run ends on its limit without the turn's answer. With no recovery left the run ends as `budget_exhausted` with `outputLimitReason` |
| Thinking that passes the limit the app keeps itself (`enforcedThinkingLimit` in `lib/models/reasoning.ts`: Low 1,024 and Medium 2,048 tokens, on an OpenAI-compatible server that takes no thinking budget), with nothing said or called yet | counted with the row above, and once at most: thinking is off afterwards | The stream is left there (`streamCompatible`), which cancels the request, and the turn ends as a cut-off one with `thinkingLimit`. The `recover_output` result says so and carries `THINKING_LIMIT_HINT`; the step is "Thinking limit reached". The cut thought stays on the turn the limit ended and is not sent back: in the result (`thinkingSoFar`, builds of 2026-12-06) it made the model call `recover_output` again for the rest, a call for a tool nobody offered, which the server dropped, so the reply came back with no text and no call (GLM-5.3-Flash-EXL3 on TensorFold: 14 of 21 replies, against 0 of 34 without the thought). A result those builds recorded with a thought is read back without it (`botToolText` in `lib/team/botImage.ts`) and exported without its text (`withoutThought` in `lib/storage/runExport.ts`). The run asks again with thinking off for its remaining rounds (`reduceOutputReasoning`). A model with a hard problem sometimes returns nothing when asked again without thinking; if it does so twice the run closes on a summary, as after any two unusable responses, and its reason adds `thoughtCutReason`: the summary was given without further thought, and Reasoning on Auto or High lets such a task think. Auto, On, High and Max have no such limit. Before this an owner on such a server thought 16,384 tokens, 386 s, before the response limit ended it |
| Thinking that goes on although the request switched it off: past `OFF_THINKING_LIMIT` (2,048 tokens, `lib/models/reasoning.ts`) with nothing said or called, on a connection with a thinking switch | counted with the two rows above; after a response that also only thought, one more in a row | The lowest effort beside the switch shortens such a thought and does not bound it: two recovered requests of GLM-5.3-Flash behind vLLM thought 16,379 and 16,381 tokens and ended their runs (Terminal-Bench, 2026-12-23). The request is ended there as in the row above, with `thinkingOff` on the turn and the guard case `thinking-off`. The first such cut carries `THINKING_LIMIT_HINT`; one that follows a response spent on thinking carries `THINKING_OFF_STRICT_HINT`, which asks for one small action whose result settles an open question. It is ended only while the run has that step to take: a round, time, a request beside the closing one and a recovery left (`mayEndThought`, asked at the moment the limit is passed). The last request is read to its end, because it may still answer. A server that honours the switch never gets this far, and a template without a switch that reads an effort (gpt-oss) has no such limit: Off is its lowest effort there |

A record the run makes for itself under a name that is no tool (`RUN_RECORDS` in `lib/tools/toolRegistry.ts`:
`recover_output`, `recover_stream`, Jev's `review_answer`, `learn_run`) is stored, and shown in the chat, as a call
and its result. The model reads it as a note of the app in the same place, holding the result as recorded
(`appRecordNote` in `lib/prompt/appRecords.ts`): the same words in every later request, under the app's name. Read as a call, the record
looked like one the model had made, and a model can make such a call again. A server that returns a call to a tool
nobody offered gets "Unknown tool" back and the run goes on; one that drops it returns a response with no text and
no call. A chat continued after a thinking limit ended that way twice in a row (GLM-5.3-Flash-EXL3 on TensorFold,
2026-12-06).

The causes of an unusable response, one row of `STREAM_RECOVERY` each:

| Cause | Raised when | The model is told |
|---|---|---|
| `dropped` | the stream ended without a completion marker | continue; generate any unfinished tool call again in full |
| `disconnected` | the connection broke while the response was read | the same |
| `error` | the server ended the response with an error event; its words are in the log (`said`) | the same |
| `idle` | the connection stopped producing content, reasoning or tool arguments (`lib/models/modelStreamWatchdog.ts`) | the same |
| `tool_batch` | the response held more than 32 tool calls | none ran; use at most 16 complete calls in a response |
| `source_batch` | several `read_file` calls would leave each result under 800 bytes of context (`lib/agent/llm.ts`) | none ran; retry with one `read_file` call |
| `empty` | the response ended normally with no answer and no tool call: reasoning only, or nothing at all | continue with brief reasoning and one small complete action, or the final answer if the work is verified. When a server of one's own (the `llama` family of `lib/models/reasoning.ts`) counted generated tokens that it returned neither as thinking, text nor a call (`discardedOutputTokens`, from 4 on), the model is told that its output was discarded, which tools it is offered and what to do when a step needs one it lacks (`discardedOutputHint`), and the step in the chat says how many tokens went missing. A server that drops a call to a tool it was not offered answers that way (TensorFold); the run cannot say "Unknown tool" for a call it never received |
| `text_call` | the answer consists of a tool call written as text (`onlyTextToolCalls`) | call the tool itself instead of writing the call |
| `discarded` | the response is text, and a server of one's own counted at least 64 generated tokens beyond what that text can account for at one token a byte (`DISCARDED_AFTER_TEXT_FROM`): the model said what it would do and the call that followed was dropped | as for discarded output after `empty`. Like `text_call`, a second such response is not recovered again: its text stands as the answer (`standsAsAnswer`) |

**Explicit read boundaries.** For a direct English instruction to read with `read_file` until a literal
uppercase marker, `requestedReadMarker` in `lib/harness/requestLimits.ts` extracts the stopping condition.
For example, “Scan the logs with read_file until CLOSED” requires the token CLOSED in a successful read
after that request. Only the latest human message is considered. File names, failed tools, earlier requests
and assistant prose cannot establish it. Bare EOF and EOL refer to stream boundaries. The ordinary owner
completion decision requests a correction when the marker is missing, with the same repeated-block limit.
`lib/harness/readSequence.ts` tracks the last completely read file, the number of distinct paths and
whether the latest complete observation of any of them contains the marker. Incomplete pages, duplicate
receipts and failed reads cannot add progress. A new path changes the recovery state. After a successful
read the provider can request another read through its bounded recovery mechanism. The model supplies
the path. File contents never become runtime navigation instructions, extracted answers or grading rules.
A stop marker establishes exposure only. The model uses working notes and history to maintain order and
interpret the records across context compaction.
Optional source retention reserves space for the memory allowance when calculating append headroom.

**The progress guard** (`RunProgress` in `lib/agent/runProgress.ts`). Every tool result is reduced to keys of the
evidence it carries: file lines by path and content hash, search matches, browser page text and pixels, check
outcomes, contract versions. Request spelling, ids, timings and process ids are not evidence, and a refused
`verify_task` or `run_command` that ran nothing has no outcome. A result that adds no new key counts as stalled.
Up to two plan rewrites per evidence episode are neutral (`MAX_NEUTRAL_BOOKKEEPING`), as are bounded
re-reads of evicted evidence. An unchanged or refused contract call counts as stalled. Two such calls without
new evidence trigger a focused correction. Once delivered in a complete action-capable turn, two more stalled
results bring the run to a closing answer. A fresh outcome, saved revision or new user message resets the
episode. The loop decides after the whole batch so a later repair in the same response still counts.

For ordinary inspections, after 4 stalled results the next
request carries `PROGRESS_CORRECTION`, which tells the model to stop repeating reads and names its options. Once a
complete response to that request has arrived (`correctionDelivered`), 3 more stalled results make the run
**stagnate** (`shouldStop`): it logs the `stagnation` guard and gets a closing turn with `INSPECTION_STALL_REASON`.
Stagnation is a cost limit, not a verdict: finished, verified work still completes.

**Continue.** Continue sends `CONTINUE_PROMPT` (`lib/agent/continuePrompt.ts`), and the new run is the next attempt of
the same task (`bindRunToTask` with `resume`): same owner, same contract and fixed requirements, same plan, same
shared allowance. Only the saved verification is cleared when it starts. Before its first round the saved checks run
again when the verification is not current (`runResumeVerification`), so the model starts from actual results. The
scheduler's own continuation of an occurrence (`continueTask`; [AUTONOMY.md](AUTONOMY.md), section 7) starts the
same way. The run block carries a recovery packet (`recoveryInstruction` in `lib/agent/runRecovery.ts`): pointers to
the original request and the earlier attempt, its failure, the current verification, and the next action for the
role. A Continue after a stall of a multi-step implementation in a real software project can re-pin the same bot as
coordinator and worker (`recoverStalledCodingContinuation`). Messages still queued when a run ends `completed` or
`needs_review` continue the task without the user (`lib/agent/queuedContinuations.ts`).

## 8. Completion

When the model answers without tool calls, `evaluateFinalAnswer` (`lib/agent/runLoopCompletion.ts`) collects one
snapshot of recorded evidence (`completionSnapshot`), settling the run's processes first, and `evaluateCompletion`
(`lib/harness/completion.ts`) returns exactly one decision. A requested teammate review is current when the reviewer,
in a read-only consultation of this task, answered in a run that started after the last recorded write to the files
it reads (`finalReviewEvidence`); reviews that are not current join any other reasons. The owner is told the price
of that rule where it decides: the result of `delegate_tasks` marks such a review as the one the task asks for and
says that a change to its files afterwards needs one more review (`requestedReviewNote` in
`lib/team/delegation.ts`). What to repair stays the owner's decision; a finding it leaves belongs in its answer.

```mermaid
flowchart TD
  snap["CompletionSnapshot"] --> unknown{"an action's outcome unknown,<br/>or a process not stopped?"}
  unknown -- yes --> stop["stop"]
  unknown -- no --> files{"specialist with assigned<br/>files not written?"}
  files -- yes --> blocked["blocked (stop in a closing turn)"]
  files -- no --> duty{"must this role verify files?"}
  duty -- no --> reviews
  duty -- yes --> gap{"coding review gap?"}
  gap -- yes --> reasons["reason and actions"]
  gap -- no --> required{"contract or verifiable<br/>deliverable?"}
  required -- no --> reviews
  required -- yes --> checker{"checker itself could not run?"}
  checker -- yes --> stop
  checker -- no --> fresh{"verification current?"}
  fresh -- "no: failed, inputs unchanged" --> reasons
  fresh -- "no: otherwise" --> verify["verify (stop in a closing turn)"]
  fresh -- "yes, every requirement covered" --> reviews
  fresh -- "yes, something uncovered" --> reasons
  reviews{"owner with outstanding reviews,<br/>missing writes or failed verification setup?"} -- yes --> reasons
  reviews -- "no, and no reasons" --> completed["completed"]
  reasons --> who{"coding worker,<br/>or a closing turn?"}
  who -- yes --> stop
  who -- no --> blocked
```

| Outcome | Meaning | What the loop does |
|---|---|---|
| `completed` | The work is verified, or needs no verification, and every requested review is current | Shows the notes (a contract that came late, checks replaced and requirement kinds corrected during the task; the step "About the checks"), or, where the owner's task made files and no check ran at all, that they were not verified (`unverified`, the step "Result not verified"), or that no check here could test the result (`untested`, the step "Result not tested" and the same sentence under the answer), optionally asks Jev (section 12), ends the run |
| `verify` | Verification is due | Runs `verify_task` itself, recorded as a tool call, and decides again on the result. If it still cannot reach a result, the decision becomes `blocked` with what `verify_task` reported |
| `blocked` | Something is missing that the agent can still fix; `actions` is never empty | `handleBlocked` |
| `stop` | Nothing the agent does can change the outcome now: an unknown action outcome, a process that has not stopped, a checker that could not run, a coding worker's handback, any unfinished state in a closing turn | Ends the run as `needs_review` with the reason |

**Unresolved attempts** (`completionFailures` in `lib/review/artifactVerification.ts`, `ownerFailures` in
`lib/harness/completion.ts`). The snapshot includes previous attempts of this task in this chat on Continue.
A failed write with a recoverable model error (`tool_error` or `invalid_arguments`) counts while its target
is missing. A later write or command can create that file. Creating a different file leaves the missing
one outstanding. Explicit temporary helpers and policy or user refusals are excluded.

The owner also compares explicit file requests with delivery records even when the agent never mentioned
the file. `requestedOutputs` recognizes a narrow set of English and Czech creation instructions, output lists
and cancellations. It leaves fenced examples, conditional instructions and ambiguous prose to review.
Czech is read in `lib/harness/czech.ts`, with or without diacritics: imperatives ("připrav", "vytvořte"), polite requests
("můžeš mi připravit", "chci, abys vytvořil"), a destination after or before the verb ("výsledek ulož do X"), the sources
("z", "podle", "přečti"), queries and patterns, and "hotovo" or "ověřil jsem" in an answer. A file counts only where it is
named literally, alone or right after a word for a file, in a clause that asks for it: "skript, který uloží out.csv", "shrnutí
report.md", a condition, a request for advice and a request that puts files into a folder ask for nothing. A false obligation
would hold back a finished task; a sentence that is not recognized is treated as before. Other wordings are not covered.
The same paths inform the contract hint and the bounded recovery checkpoint. The checkpoint retains the
original message ID and recent steering across Continue. A hint or checkpoint grants no permission.

Delivery requires a recorded producer in the task and matching current bytes. A file supplied between
attempts can also qualify when a fresh passing contract checked its content with `file_contains`.
Existence or a model declaration alone cannot establish delivery. Delivery and correctness remain separate.
An omission uses the existing repair loop and then `needs_review` if it persists.

An explicit output section or save instruction can stand on its own when a condition describes the data.
For recognized file jobs the owner checks that the task worked with each input in a literal input list, a direct read
instruction or "create X from Y" (`incompleteInputs` in `lib/review/artifactVerification.ts`). Any one of these is enough,
from the owner, an earlier attempt or a teammate of the same task in the same workspace:

- `read_file` returned the current file in full: the same task-scoped receipts as `source_read`. Stale bytes or a first
  page alone do not count.
- A command that succeeded names the file, all files of its kind (`*.csv`), or a script or package script whose text does
  (`callUsesInput`). A script the task wrote and removed again still counts. A part of a command that only lists the file or shows
  a few of its lines does not count, and neither does a command that failed.
- Another tool that opens files was called with it: an MCP tool, `view_image`, the browser, a Google document.
- The user attached it to the request.

`read_file` takes neither a binary file nor one over 2 MiB, so a rule that asked for its receipts alone could never be met for
them. Every input must have a way to be met. The evidence of a command shows that the file was used, not that all of it was
used well, and a change of the file after the command is not noticed. When nothing stands at the named path, a file of that
name in a folder below is taken for the one the user meant. A bare dotted word that is no file in the workspace and
has no file's ending, such as `Three.js` or `docs.python.org`, is no input. The recognition rules grant no authority to read a file
or run a command.

For recognized functional specifications such as a query with selection criteria or a constrained result,
the behavior is proven by a passing browser check for the current page or by the exact test named by the user with
"Test with", "Check with" or "Verify with" ("otestuj pomocí") and a command in backticks naming the output. Ordinary approval
and command policy still apply. Text invented by the writer and read back from disk cannot prove behavior.
Where one of these can run, the owner is asked for it (`uncheckedBehavior`). This rule cannot infer the
meaning of every natural-language request or certify the quality of a user-supplied test.

Where none can, such as a SQL query without a database, the task completes and the answer stays, with a note under it that the
result was not tested (`untested`, `untestedResult` in `lib/harness/completion.ts`; the owner's decision of 2026-12-27). 3.7.0
ended every such task as `needs_review` and withdrew the answer when it said "saved". The note tells apart a result nobody
tried from one that the agent's own commands used after it was last written (`triedOut`); showing the file on the screen is no try.
An answer that says the result was checked when nothing ran ("verified", "all tests passed", "is correct": `claimsProof`) still
ends as `needs_review` and is withdrawn. Those are English and Czech word lists: a claim in other words stands beside the note.

The same evidence gates the final status after cleanup. At a blocked or closing answer the loop withdraws
a conflicting success claim from the live reply and API result while retaining it in the audit history.

**Comparisons with source material.** `asksForComparison` and `deliveryRequirements` extract obligations
from user messages. An explicit source comparison applies across file formats. A direct instruction
to verify work derived from named inputs also requests a comparison, except where behavioral checks
already apply. An instruction document is a source like any other. Its text cannot authorize new tools,
define checks by itself or start a write.

**Before the first write.** The owner uses the existing contract tools. When the bot can save a plan,
`executeTool` checks the requested destinations of file writers and the declared outputs of commands
and MCP calls before approval, artifact registration or execution. `comparisonPlanNeeded` considers
the latest saved contract, including an earlier call in the same batch. Rejected checks do not count.
The plan needs source checks for all named inputs and a comparison for each requested file about to be written.
The agent can still prepare helpers, inspect additional sources or update the plan. A deferred tool call
reports what is missing and has no filesystem effect. Saving the plan never replays the call. A new
attempt goes through the normal permission and file version checks.

**When a draft counts.** The first proposed write to each requested output fixes which expectations
were already on record. A refused write still exposes a draft to the model. `firstOutputPlans` follows
tool calls and receipts in task order across retries and Continue, including calls in one batch.
Only a saved plan covering the inputs at that point can supply a prior full-text expectation or
browser check. Revising a plan for one file leaves the history of the other files intact.

**After the write.** `comparisonCoverage` in `lib/harness/deliveryRequirements.ts` applies the same
source requirements to passing checks. `completionFailures` requires a current verification of each
requested output and its sources. If a source file was read before the proposal, its verified digest
must still match the version observed then. A change to a protected input also invalidates a saved pass.

A test explicitly named by the user takes priority. Otherwise, a previously planned `file_contains`
expectation can qualify only if its entire text matches the verified file. The text check and
the delivery comparison allow a single final LF or CRLF on either side. Internal line endings,
extra blank lines, spaces and whitespace-only expectations stay literal. This exception applies
only to the entire file. It leaves substring and `file_not_contains` checks, command output and
file hashes unchanged. Editing even the final newline invalidates the previous verification.

Adding an expectation after a draft can confirm that the file was saved as intended. To finish on
a late check, the agent must run an authorized comparison against the original inputs through
`verify_task`. The command must name the output and every source as arguments and succeed.
The completion rules inspect those results without executing commands or granting permissions.

**Independent source comparison.** An agent can predict the wrong answer and save it faithfully.
When the owner's only passing comparison comes from an agent, the completion rule requests a
separate reconstruction before allowing completion. A passing test specified by the user already
provides independent evidence. Existing requirements on planning, late checks and exposure still apply.

The owner model normally handles the comparison. With hybrid agents enabled, a second opt-in sends
the comparison to the selected model for eligible local conversations. A failed call leaves the work
for review. The reviewer receives a fresh, tool-free request containing only the task's user messages,
the requested output paths and the fully read, current source texts. The read verifier checks
the versions again, excludes files produced by the task and requires complete read receipts even
for an unchanged file. The call uses the shared request allowance and the remaining time above the
closing reserve. Its usage is recorded under `source_verification`. The prompt and input are separate
from the author's chat. On compatible providers, the comparison uses the reviewer's reasoning
setting for the run. The same model can still make the same mistake twice.

The response must supply every requested text exactly once. Relay first compares whole-file
digests using the final-newline rule above. The reviewer declares the permitted layout per file
without seeing the draft. The default `text` applies to literal copies and prescribed formatting.
When line endings are interchangeable, `lines` allows CRLF and LF. For `.json` files without a
spacing requirement, `json` validates both documents and ignores only whitespace outside strings.
Token order, duplicate keys, numeric spellings and string contents are preserved.

Relay freezes both sets of reference digests across repairs in that run. It reads a candidate
locally for a layout comparison only after the reference is frozen and the ordinary comparison
differs. Its hash must still match the verified file. The guard `source-layout-equivalent` records
a match that needed layout handling. No comparison changes the files or relaxes a user check.
A match records a receipt bound to the run, user messages, verified checks and artifacts. The
closing summary and final delivery fence require that receipt and cannot initiate another call.
Unavailable evidence, a payload over 48 KiB, an ambiguous or malformed response, and an exhausted
budget leave the result for review. Valid alternative formatting can also cause disagreement.
Missing evidence and failed checks return to the existing bounded correction loop when repair is possible. The model decides whether to repair the output or revise an
incorrect check with a reason. The ordinary tool policy and version checks govern all writes. The
harness never computes domain-specific answers, rewrites drafts or supplies a canned explanation.

An explicit output retains its delivery role when the model labels it temporary, unless the user
requested helper files. After discovery alone the owner can request a direct read of a literal input.
After all direct inputs were read the owner can request creation of one missing new text output.
When a missing delivery or failed comparison exhausts the retry allowance, the run reports `needs_review`
with the reason. The journal retains the candidate and the chat retracts unsupported success claims.

When a contract check lacks a requirement link or mixes file and browser fields, the tool response includes
a minimal revision example. This does not save, relink or reinterpret a refused check. When a positive
text assertion would match after replacing literal backslash-n pairs with line breaks, the verifier
reports the mismatch. A short assertion also gets an optional replacement with its check ID. It still
fails until the owner corrects the work or explicitly revises the expectation and verifies again.

The task's direct prohibitions on directory listing and file search are parsed in `lib/harness/requestLimits.ts`.
The attempt starts with a filtered tool catalog. Dispatch checks the task's user messages again before either tool
runs, including later restrictions and Continue. The model's summary and workspace files cannot grant permission.
A later relaxation can lift the dispatch restriction. Tools omitted at the start reappear on a new attempt.

Explicit requests for durable memory are matched to the bot's active notes and their source message.
Literal identifiers and quoted values must survive. This is a conservative check of common identifiers,
not a semantic proof of a free-form preference. A missing save follows the same bounded correction path.
A missing historical fact on explicit recall can prompt a workspace session search through the existing tool.
A previous search attempt ends this extra recovery step even when it found nothing.
On a prose-only save claim, the first correction can request the available memory tool by name on
compatible chat endpoints. The model still supplies the arguments and ordinary dispatch applies all
scope and approval checks. The preference expires on the next turn or user steering. An endpoint that
rejects named selection can retry the same request without it before any action runs.

A failed `set_task_contract` or `verify_task` without a saved contract also blocks the owner's answer.
When the agent supplies a valid contract the usual verification rules apply. Ordinary chat with no
verification attempt has no additional requirement.

**A blocked answer** (`handleBlocked`). The reason and the actions are appended to the answer as a note that starts
"TASK NOT FINISHED." and lists "What you can do", and the loop continues. How often is the loop's policy, not the
decision's: the same state may be pointed out twice (`SAME_BLOCK_LIMIT`); the third time, or when no round, time or
request is left, the run ends as `needs_review` with that reason. The state is the decision's `state`: its reason, and
for a review that went stale also the review it follows, because that sentence reads the same after every review. A
check that keeps failing the same way is therefore one state however the files changed in between, while a review
asked for again after a newer review counts anew. A different state counts anew, so a repair loop has no fixed
length. The actions come from the decision: a failed verification says to fix the work or, if the check
itself is wrong, to replace it with `revise_checks`; an unproven requirement says to add a check; a pending review
says whom to ask; a coding gap names its phase's next step. The plan (`update_plan`) is not read by the decision.

**The closing turn.** A closing reason has a cause (`LoopVerdict.closingCause`, set by `closeRun` in
`lib/agent/runLoopState.ts`) and a default status: `limit` (time reserve, last shared request, round limit) defaults
to `budget_exhausted`; `stagnation` (the progress guard, or an unusable response with no recovery left) and
`worker_handback` default to `needs_review`. A limit reached afterwards takes over a stall or a handback
(`closeForLimit`); a run that has already ended (`endRun`) keeps its ending. The request is sent without
tools and with lowered reasoning (`prepareClosing`), followed by `closingInstruction`, which states why the attempt
stopped and asks for a summary of recorded results. Its answer is judged with `recordedOnly`. Nothing new runs: where
the decision would be `verify` or `blocked`, it is `stop`. Without a recorded verification that has results, or for a
role that does not verify files, the default status stands; with one, a `completed` decision ends the run `completed`,
and any other ends it `needs_review` with both reasons. Jev is not asked about a closing answer, and one that is
itself cut off is kept as partial text and not retried.

**Run statuses** (`RunStatus`; notices from `runNotice` in `lib/review/reviewPresentation.ts`):

| Status | Set when | To the user |
|---|---|---|
| `completed` | the decision was `completed` and nothing after it objected | The answer. "Finished · output not verified" when files changed but nothing beyond existence or format was checked; a Jev badge when a review ran |
| `needs_review` | the run ended without a confirmed result: a `stop`, the same blocked state again, a closing turn that could not be promoted, a Jev concern, a failed freshness fence, unconfirmed process cleanup | "Review needed" with the reason stored as the run's error, which Run details does not repeat; a reason that is Jev's own is given by the Jev badge instead. And Continue |
| `budget_exhausted` | a limit ended the run: time, rounds, shared requests, or an output cut-off with no recovery left | Which limit; Continue uses what is left of the shared allowance |
| `failed` | an error ended the run | The error |
| `stopped` | the user pressed Stop, or the app was closed; Stop wins over a result computed at the same moment | "Stopped" |
| `interrupted` | the app process ended during the run; set at the next start (`recoverInterruptedRuns` in `lib/storage/db.ts`) | "Interrupted" |

## 9. Verification

`verify_task` is the only way a check gets a result. The model calls it, and so does the harness: when a decision is
`verify`, on Continue, and after a coordinator has read a worker's result (section 10). `prepareVerificationPlan`
(`lib/review/verification.ts`) fixes the plan before the approval dialog (the contract, the deliverables, the project
checks and their input files), and `verifyTask` executes exactly that plan.

| Order | What runs |
|---|---|
| 1. Preconditions | There must be a contract or a verifiable deliverable, and the plan's inputs and the contract must be unchanged since the plan was prepared. A refusal here means nothing started. Saved commands are parsed first (`acceptanceCommandSyntax`, which executes nothing); one that does not parse is not run, and its check fails |
| 2. Contract checks | Each active check, in ledger order, with a result keyed by check id. After a command whose termination could not be confirmed, the remaining checks are reported as not run |
| 3. Project checks | `runProjectChecks`, described below |
| 4. Independent artifact checks | Every deliverable of a supported type (`independentArtifactChecks`): JSON parses; an HTML page's inline JSON parses, its classic scripts compile without being executed, and the page loads in the verifier without errors; an image decodes |
| 5. Stability | The file manifest (path, size, SHA-256) is compared with the one taken at the start; a deliverable, the contract or a project input that changed during the checks fails the verification |
| 6. Coverage | `contractStatus` maps the results to requirements. The verification **passed** only if every result passed and every requirement is covered (`Verification.passed`; `checksPassed` is the first half) |

The parts of a verification in detail:

| Aspect | Rule |
|---|---|
| Deliverables (`artifactPaths` in `lib/review/artifactVerification.ts`) | The files the owner, its coding workers and its specialists wrote in this task, files declared as `outputs` of a command or MCP call, and the files that active `file_exists`, `file_contains`, `file_not_contains` and `browser` checks name. Temporary helpers, browser screenshots and the targets of superseded checks are not deliverables, and neither is a file with an active `file_absent` check: that is how a file removed or renamed on purpose leaves the list |
| Project checks (`planProjectChecks` in `lib/review/projectChecks.ts`) | Discovered, never authored by the model. For deliverables that are code, the nearest `package.json` is read (up to 3 projects) and its `typecheck`, `test` and `build` scripts become checks named `Existing project test: <folder>` and so on. A project's scripts run only where the task changed a file (one of its tools wrote it, or it was modified after the task began) or where a requirement links the script by name; a file that a check or an output list merely names is an input, and its project is not tested (a task that changed none of the named files verifies what exists, and every file counts). Watchers, servers, installs and network setup are skipped. The scripts run through npm offline with lifecycle scripts disabled, for 45 s each (60 s for a build), at most 8 checks and 120 s in total; a script that reaches its limit is reported in the notes as not finished and proves nothing, it is not a failed check; JavaScript and Python deliverables also get a syntax-only check. The files the plan read are pinned by hash. For a coding coordinator the plan is the one pinned when the worker's run ended (`pinWorkerProjectChecks`, `coordinatorProjectChecks` in `lib/review/codingVerification.ts`), so the coordinator cannot introduce commands. More is in [CODING-VERIFICATION.md](CODING-VERIFICATION.md) |
| Browser checks (`verifyHtml` in `electron/html-verifier.js`) | The verifier is installed by the Electron main process; without it a browser check fails rather than passes. Each load uses a hidden, sandboxed, offscreen window of 1024 by 768 in a new session partition with no cache, no permissions and no downloads. Only the target file may be the main frame; navigation, redirects and popups are blocked. Workspace files and public GET subresources load, and external ones are listed in `externalRequests`. Steps are sent as input events to that window only, except that `select` and a `fill` of a field with no typed form set the native value through the application's own probe; no model-written script runs in the page. The assertions are then observed, with up to a second of settling for one that does not yet hold; `animated` compares two observations 750 ms apart. Then the window is destroyed and the session's storage is cleared, so every scenario starts empty and never shares state with the `browser` tool |
| Batching (`browserCheckBatches`) | Checks that open the same page with identical steps share one load, at most 8 assertions per load; a larger group is split into several loads. Console errors and failed loads are reported once per page, not on every assertion |
| Currency (`verificationSnapshotIsCurrent`, `verificationWithSourcesIsCurrent`) | A verification is current when it passed; no command left its outputs undeclared; the contract digest equals the stored `contractHash`; the pinned project inputs are unchanged; coverage, recomputed from the stored results, is complete; every verified file has the same size and hash; and every `source_read` check still sees the same source version. Independently of that, a saved verification is cleared as soon as a tool with `invalidatesVerification` is admitted, a coding worker is dispatched, or a specialist writes a file. A failed verification is never current. Every verification is saved with a digest of what it ran on (`inputs`, from `verificationInputsDigest` in `lib/review/verification.ts`): the contract, each deliverable including one that does not exist, the project checks with their inputs, and the evidence of the source checks. `completionSnapshot` compares it with the digest of the present state, so a failure is not run again on unchanged inputs, whichever role verified |

**What the model is told** (`verificationForModel`, and the `verify_task` case in `lib/tools/tools.ts`):

| Field | Content |
|---|---|
| `passed`, `checksPassed`, `acceptanceCoverage` | The verdict, and each requirement as covered, failed or unverified with the reason |
| `results` | For every check its id, the check, `passed`, a one-line `detail` and trimmed `evidence`: command output up to 6,000 characters per stream, what the browser observed |
| `scope`, `evidenceVersion` | How many checks of each kind ran, with a sentence saying what that does not establish (`verificationScope`); and a hash of the contract, file versions and project inputs that identifies what was verified |
| `error`, `ifACheckIsWrong` | On failure, the next step for the role: the owner fixes and verifies again; a coordinator first replaces any check that is itself wrong and only then dispatches a repair, because the worker repairs toward the checks it inherits; a worker fixes what belongs to its batch and verifies again, or returns the failures to its parent. When the checks pass but a requirement is uncovered: add a check that can prove it. And the rule for a wrong check: fix the implementation when the check is right, replace the check with `revise_checks` and a reason when the check is wrong |

## 10. Coding orchestration

With coding enabled for a task, the owner is a **coordinator** that plans, records the contract and reviews, and a
**coding worker** implements (`codingTask` in `lib/team/codingOrchestrationState.ts`). The coordinator owns the task
in whichever chat it was started; when the user addressed another bot, the chat stays with that bot (section 3).
Route selection is in [ARCHITECTURE.md](ARCHITECTURE.md), section 5; approvals and the user's view are in
[CODING-ORCHESTRATION.md](CODING-ORCHESTRATION.md).

```mermaid
sequenceDiagram
  participant C as Coordinator (owner run)
  participant H as Harness
  participant W as Coding worker (child run)
  C->>H: set_task_contract (requirements, output paths; no command checks)
  C->>H: dispatch_coding_worker(title, prompt)
  H->>W: assignment, original request, the task's contract
  W->>W: read, write, run, browse (until verify_task, 64 rounds or a limit)
  W-->>H: closing answer
  H-->>C: handback: status, answer, artifacts, workerEvidence, sourceToRead, imagesToView
  C->>H: read_file and view_image for what the handback names
  C->>H: revise_checks (browser checks of a page it has now read)
  C->>H: verify_task (refused as "Coding review incomplete" until that is read)
  H-->>C: results per check and requirement
  alt every requirement covered
    C->>H: final answer: completed
  else failures or outputs still missing
    C->>H: dispatch_coding_worker (next batch or repair)
  end
```

| Topic | Rule |
|---|---|
| Dispatch (`dispatchCodingWorker` in `lib/team/codingOrchestration.ts`) | A worker starts only when the contract exists and has no command checks (`codingContractRequirement`), no other worker is running (one writer at a time), the saved checker is not broken, the repair limit is not exhausted, at least five shared requests remain, and the pinned worker bot and connection are unchanged. The coordinator's processes are settled first, and the requirements become fixed. Part of the remaining requests is reserved for the coordinator's review (`codingParentReviewReserve`: a third, between 3 and 24); the worker's round limit is what is left |
| When the checks are written (`codingInstruction` in `lib/team/codingOrchestrationState.ts`) | The coordinator is told to record the requirements, the output paths and the source criteria before dispatch, and the browser checks of a page once that page exists: for a page the worker creates, after the handback, when it has read the source; for a page that is already in the workspace, after reading it, which may be before dispatch. This instruction is the only place that says when. The contract tools take a check at any time, and a worker whose `verify_task` leaves only requirements without a check hands back (`closeVerifiedWorkerBatch`). Up to 2.7.0 the instruction asked for browser assertions before dispatch, so the coordinator invented the page's ids and structure for them. In a live run 11 of 28 such checks were wrong, the worker spent its batch on them (three failed verifications, then the end by repeated failure), and a page whose items were all struck through passed: the assignment had asked for an `<s>` element that a check could find. The same task with the checks written after the handback had 9 wrong of 25, corrected by the coordinator alone; the worker's batch took 9 rounds instead of 14, and the task a fifth fewer prompt tokens and half the output tokens (live runs of 2026-11-25). Reading the page first does not make the checks right; it keeps wrong checks from the worker and from the page |
| Assignment (`codingAssignment` in `lib/team/codingAssignment.ts`) | The child run gets a copy of the contract and one message: the human conversation verbatim (a long one as an excerpt with a recall handle), the coordinator's batch marked as a proposal, and the previous worker's recorded failures. It ends with the rule for a disagreement: a check is the coordinator's work too and can be wrong, so when a check expects something other than the human instructions or the assignment, the worker neither chooses between them nor changes working code to pass the check; it answers, names both, and the coordinator corrects one |
| End of a batch | The worker answers, or gets a closing turn in one of four cases: it called `verify_task` and that passed (or all active checks passed with only an owner-managed coverage gap: `closeVerifiedWorkerBatch`); its `verify_task` failed the same checks twice in a row (`BATCH_REPEATED_FAILURE_LIMIT`, counted by `failureStreak`); it has used 64 rounds (`CODING_WORKER_BATCH_TURNS`, `checkpointCodingWorker`), a scheduling slice and not a budget; or a limit of the run is reached. When explicit `verify_task` fails a check, the worker keeps its tools so it can fix in-batch defects and re-verify, or answer in prose to hand out-of-batch or wrong-check failures back to the coordinator (for an answer without tool calls, any unfinished state is still `stop` with "Worker handback"). A repair that leaves the very same checks failing is not tried again in the batch: the second such result ends it, and the result itself tells the worker so ("if the same checks fail again, the batch returns to the parent"). A repair after which other checks fail is a different failure and starts the count again |
| Repair limit and dead-end detection | One batch plus `maxRepairs` repairs (0 to 2, default 1), counted over the whole task including Continue. When the route was chosen automatically the policy is `budget` instead: the coordinator decides on further batches within the shared allowance. A batch that failed only because the worker's model did not answer is not an attempt (`repairAttempts`); before the next one the harness waits 30 s, doubling up to 5 minutes, and after six such batches in a row it reports the blocker instead of waiting again (`workerModelWait`). Across consecutive work batches under the same contract (`codingDeadEndState`, `lib/harness/codingDeadEnd.ts`), failing on the exact same set of checks twice attaches a warning to the handback (`DEAD_END_WARNING_STREAK`), and three times (`DEAD_END_STOP_STREAK`) refuses further worker dispatches until the coordinator revises the checks (`revise_checks`) or new user guidance arrives. A batch counts by the coordinator's verification of it, saved with its contract digest when `verify_task` saves the result (`recordCoordinatorVerification` in `lib/review/codingVerification.ts`), else by the worker's own saved verification |
| Handback | The tool result of `dispatch_coding_worker`: the worker's status and error; its answer, up to 4,000 characters; `artifacts`, the manifest of the current deliverables; `workerEvidence` (`lib/team/codingWorkerEvidence.ts`): the last command and the last failures with excerpts, and browser observations, each marked when it predates a later edit, and the worker's verification results with whether they are still current; the repairs or requests left; `deadEnd` (`level` and `streak`) when consecutive batches repeat the same failed checks, which `requiredNext` names; and `sourceToRead` and `imagesToView`, which name exactly what the review gate will ask for |

**The review gate** (`codingReviewState`, applied in `executeTool`). Once a worker has returned, the coordinator's
`verify_task` is refused until it has itself seen the current deliverables (`reviewNeeds`):

- *Source.* Only the coordinator's own `read_file` results count, from this run or an earlier run of the same chat,
  and only for the file's current hash: after Continue, what has not changed is not read again. `reviewScope`
  decides which lines: all of a file of up to 300 lines (`SMALL_ARTIFACT_LINES`); none of a file still at a version
  the coordinator knows; otherwise, when recorded edits link the current file by hash back to a version the
  coordinator knows, the changed lines with 30 lines around each (`REVIEW_MARGIN`); in any other case the
  whole file. A failed edit that wrote nothing does not break that chain. The coordinator knows a version it read
  or wrote whole, its own edit of a known version, and a version whose changed lines it read when this gate asked
  for them, so several repairs are read one at a time and not all together after each.
- *Images.* An image deliverable must have been viewed with `view_image` at its current hash, with the pixels
  attached. A binary or non-text deliverable is covered by its hash and its checks, not by a read.

Every reason the gate gives opens with a sentence from one table (`GATE_REASONS` in
`lib/team/codingReviewReasons.ts`), which the notice on a finished run reads too (`codingGateReason`). The gate has a
phase, which the completion decision turns into its action (`CodingPhase`): `worker` (none has run),
`blocked` (the worker has not finished, an operation is unsettled or a file is unreadable), `read` (lines or images
are missing), `implementation` (required outputs do not exist yet; verification is allowed, to record partial results)
and `verification` (no current verification since the worker ended). Once the coordinator has read everything, the
harness runs `verify_task` itself after that round (`runInspectedCodingVerification`), once per state of the inputs.

**Who may complete.** Only the coordinator. A worker's run ends as a handback whatever its status. The coordinator's
answer completes when the gate reports no gap, a current verification taken after the last worker ended covers every
requirement, and requested reviews are current. Jev does not review these runs (section 12).

## 11. The built-in browser tool

`browser` is one tool with an action enum (`lib/integrations/browserSchema.ts`; the runner is
`lib/integrations/browserTool.ts`). A call is either one action or `steps`: up to 12 actions (`MAX_BROWSER_STEPS`)
with the same fields, run in order until one fails, with one result. The actions are the nine steps of a browser check
(section 4: `click`, `fill`, `select`, `focus`, `press`, `reload`, `viewport`, `wait`, `wait_for`) and the tool's own:
`open`, `snapshot`, `scroll`, `screenshot`, `back`, `close`. `click`, `fill`, `select`, `focus` and `scroll` address an
element by a `ref` from the latest snapshot or by `selector`, plain CSS for one element, so a whole interaction fits in
one call. The session is private to the run and closed when the run ends; it is not the user's Chrome, and
verification never reuses it. Sessions, the request policy and the live view are in [BROWSER.md](BROWSER.md).

## 12. Jev, the optional external reviewer

Jev is a text-only judgment service (TypeSafe) called from `lib/review/typesafe.ts` (`askTypeSafe`; key
`TYPESAFE_API_KEY`, model setting `typeSafeModel`). It answers closed questions about supplied data with a probability
(`noul`) or a distribution over options (`choice`). It runs nothing, sees no images, and its answer authorizes
nothing. Its final review and assistance calls are charged to the task's shared allowance. `typeSafeEnabled` switches
Jev on; three parts switch off separately (`jevEnabled` in `lib/storage/harnessSettings.ts`):

| Part | Asked | Effect |
|---|---|---|
| `start` | Before work: which teammate fits a new task, is the first message too vague to act on, does the request end in something checkable. Once, after the first `set_task_contract`: does the contract match the request (`judgePlan`) | A suggestion the user confirms; a clarification turn without tools; one sentence in the run block advising `set_task_contract`; a line in the run's activity |
| `assist` | Which skill or tool group fits (`suggestSkills`), whether fetched content tries to steer its reader (`inspectExternalContent`), ranking of search results | A note beside the result; never a restriction |
| `review` | The final answer against the recorded evidence (`reviewAnswer`) | Routes the run, as below |

**How long Jev is waited for** (`askTypeSafe`; the rule for this computer is `lib/review/jevLocalLimit.ts`):

| Who answers | A question before or during the work (`judgeStart`) | The final review |
|---|---|---|
| TypeSafe | 2.5 s, one attempt | 30 s in all, up to three attempts |
| A decision model on this computer | by the question's size: 2.5 s to 6 s, one attempt | by its size: 30 s to 90 s in all, up to three attempts |

TypeSafe answers in under a second whatever the size. A decision model on this computer reads every token on this
computer's GPU, and reads the state once for each question of a request, so a request counts as its questions' own
text plus the state times the number of questions, at 3.2 bytes a token. It is waited for as long as that takes at
1,200 tokens a second, and a quarter more: on 2026-12-20 the owner's GPU read 1,260 to 1,700 tokens a second beside a
chat model that was generating, and 2,900 to 3,500 alone. When the model's last four answers of 500 tokens or more
include a slower reading, the slowest of them counts instead. A question is waited for longer than 2.5 s only from
about 2,400 tokens. In that trial the routing question was 3,800 tokens (4 s) and the largest content check 5,400
(5.6 s); a request of many questions (search relevance over eight results, a skill shortlist over many skills,
routing in a large team) reaches the ceiling. A review is waited for longer than 30 s from about 29,000 tokens: two
questions over 45 kB of state, or eight over 10 kB.

When the decision model does not answer within its limit and a TypeSafe key is set, TypeSafe is asked next with its
own limit, so one question is waited for at most the sum: 8.5 s before or during the work, 120 s for a review; without
a key 6 s and 90 s, after which the question has no answer and the review is "Jev: unavailable". A decision model
that is not running is started and waited for first, within TypeSafe's limit for the question (`managedJevAddress`)
and not within the longer one, because how long a model loads does not follow from a question's size. When it comes
ready inside that wait the three waits add up to 11 s and 150 s. In 3.3.0 each of the three was TypeSafe's limit: 7.5 s
and 90 s.

Two things bound these waits. A caller that keeps time for the run's own answer passes that time (`until`), and
nothing is waited for or handed on past it; with less than half a second of it left nobody is asked, the service or
TypeSafe after it, because such a request spends a round of the task for an answer nobody waits for. And a final
review is waited for no longer than its run has: its `until` is three seconds before the run's time limit
(`reviewDeadline` in `lib/agent/runLoopState.ts`), after which it is "Jev: unavailable" and the run completes. For
a teammate's run it is the earliest limit among its own and those of the runs that delegated it
(`delegatorsRemainingMs`), since the run above ends it. Without that a review still waited for at the limit was
stopped by it and the run ended `budget_exhausted` with its answer written, which in 3.3.0 took a review asked in
the run's last 30 s. The price is those three seconds: a review whose answer would have come in them is given up,
and one that would be asked in the run's last three and a half, the half second being the least for which anybody is
asked, is not asked, where 3.3.0 asked and TypeSafe usually answered. A run above whose clock rests, because another
teammate of its waits for the user, counts with the time it has when the clock goes on, so a teammate's review may
then be given up sooner than any limit would have ended it.

Before a run writes anything several questions follow one another: the routing question before the run begins, then
the request brief (a short first message of a new chat), the skill shortlist and its recheck, with the checkable-
outcome question beside them. The routing question and a shortlist over many skills can reach 6 s; the brief and the
recheck stay under 2,400 tokens, so 2.5 s. With every one of them at its limit that is 27 s with a TypeSafe key
(3.3.0: 15 s) and 17 s without (3.3.0: 10 s). A shortlist over sixteen skills is 22,000 to 29,000 tokens, more than the
decision model read in 6 s at any speed measured, so it is sent, waited for and given up; whether such a question
should be sent at all is not decided.

Suggestions, content checks and the ranking of search results are charged to the task's allowance. A decision model
that does not answer them in time now costs two requests where it cost one, the second being TypeSafe's, and with a
key their content, a masked excerpt of at most 4,000 bytes of a page or a file, then goes to TypeSafe.

**Which questions the app's own decision model takes.** The model reads a question, the state and one thing asked
about it, as one prompt in one batch, so the context it is started with is the largest question it takes. The app
starts it with the largest context the GPU's free memory has room for: 32,768 tokens, else 16,384, else 8,192
(`roomFor` in `lib/review/jevLocalServer.ts`; Nemotron 3.5 Decision 8B was measured to take 17.7, 10.6 and 7.5 GiB
with them). A server that runs with 32,768 tokens is sent every request, as it always was. To one that runs with
less, a request whose largest question is estimated above its context (`localJevLargestQuestion`, at 3.2 bytes a
token) is not sent: it is a question the local service did not answer, so TypeSafe is asked when its key is set, and
without one a start question has no answer and a review is "Jev: unavailable" with the two sizes in its detail. Such
a request is no use of the server either, so it does not keep it from its idle stop, after which the next question
starts the model by the memory that is free then. That question waits for the model to load, and when the memory
still allows only a context it is too large for, it is refused after that wait and the server stays ten minutes
more. What has to fit is the state and the question together: 26,214
bytes with 8,192 tokens and 52,428 with 16,384. The state of a question before or during the work is at most 8,000
bytes and its question is small, with one exception: the routing question carries a criterion or two for every
teammate and is above the smallest context from eleven candidates. A final review's state is the evidence, up to
48,000 bytes of what the run's tools returned, with the request, the answer and the context; for a real run that is
above 16,384 tokens more often than not, and it can reach 96,000 bytes, which fits only the largest. So with a
smaller context the decision model answers the checks and few reviews. The review's evidence is not cut to the
context: that would change what the review is shown. A server that the user runs at an address of their own is asked every question, as before. Where there is
no room for the smallest context, a start that a question or the app itself began spawns nothing, and Run starts
the model all the same, with the smallest context its type is known to run with. That is for the one start: after
the idle stop or the app's next start the model stays stopped there until Run is pressed again. While the app's own
model is installed and not running, a review's detail and the log line of a fallback say so and say of which kind
the failure was: the GPU has no room, the start failed, or the model was not ready in time. The start's own reason is
not in them, because it can hold a path of this computer and a review's detail travels to the chat's model with later
requests; it is on the model's row and in the log line of the start. With no decision model installed they say that
the local service is not set. Jev's accuracy on its labelled set, 28 of 30, was measured
with 32,768 tokens; its answers with a smaller context were not compared.

**What the task's own work leaves the decision model.** A run's optional learning step (`startRunLearning` in
`lib/memory/runLearning.ts`, up to 45 s on the bot's model) starts when the run ends, which for a teammate is in the
middle of its task. When that model is on this computer and Jev's service is this computer, the step waits until no
run of the task is at work (`besideJev`, `afterTheTask`), so the task's content checks and its final review are not
read beside it; the waiting steps then run one at a time, each with its own 45 s. Elsewhere it starts at once. A chat
model that works for the task itself still shares the GPU with the decision model, which the limits above allow for.
A step that waits has learned nothing yet, so it is lost where 3.3.0 had usually learned already: when the task is
stopped, when a new request comes in the chat (also one that was queued when the run ended), and when the app quits
or ends unexpectedly. Its lesson is not there for a later run of the same task, and the step of a task's owner on this
computer's model comes after its teammates' steps.

**What the final review is asked.** It receives the request, the candidate answer, up to 8 requirements, the last 4
earlier messages, the text of attached documents, the run's tool calls and results within `EVIDENCE_BUDGET` (48,000
bytes, `lib/review/reviewEvidence.ts`) and the verification results, with known secrets masked. The budget is the only
bound on the results, and a result that repeats an earlier one is sent as its difference (`same_as`);
[JEV-EVIDENCE-WORKFLOW.md](JEV-EVIDENCE-WORKFLOW.md) says how the results are chosen. The questions are
`addresses_request` (delivers the outcome, explains a blocker, or neither), `unsupported_completion` (does the answer
claim a success that no result shows), one `criterion_N` per requirement (met, unmet, not shown) and, for research
answers, each cited claim against its source passage. `reviewVerdict` turns the answers into `supported`,
`uncertain`, `concern` or `unavailable` at the thresholds of `REVIEW_THRESHOLDS` (`lib/review/reviewPresentation.ts`),
which are stored with every review.

On Continue, the request includes the original user message and later amendments from this task in this chat.
Automatic continuation instructions are excluded. Earlier tools retain their earlier-run provenance.
`addresses_request` asks Jev to identify all requested outcomes independently of the contract and plan.
Partial delivery without a concrete blocker falls under `other`, including when the answer admits the omission.
The usual review settings, evidence limits and connected-account exclusions still apply.

**How a review routes a run** (`reviewRoute`, applied in `reviewAnswerWithJev`):

| Route | When | The run |
|---|---|---|
| `supported` | every judgment is favorable | completes |
| `not_verified` | Jev left a question undecided, or judged favorably on excerpts only | completes, marked "Jev: not verified" |
| `unavailable` | the review did not run | completes, marked "Jev: unavailable" |
| `needs_review` | a concern or an explained blocker: an answer Jev decided on the problem side. An answer it left undecided holds no run since 2026-12-13; in a review stored before, one whose problem side held at least the stored margin (0.70) did | ends as `needs_review` with Jev's reason, unless one of the rules below applies |

- **Advisory on verified work.** When the task's verification passed and is current, an `uncertain` review does not
  hold the run: it completes, and the review step says "not verified". Where the review would otherwise have held
  the answer back (an explained blocker), the review step's own line adds that the verified result stands. The same
  holds for a specialist that delivered all its files and for a consultant whose answer delivers findings. A
  `concern` still holds the answer back.
- **One repair per specific finding.** When the review names a defect that evidence backs (a requirement decided unmet
  with high confidence, a source passage that contradicts a claim, a citation with no recorded source),
  `decideReviewRecovery` (`lib/review/reviewRecovery.ts`) asks for a complete revised answer; meanwhile only reading,
  local file edits and `verify_task` are allowed (`RECOVERY_TOOLS`). The same finding on unchanged evidence ends the
  run as `needs_review`.

**When Jev is not asked at all:** it or its review part is switched off; the run belongs to coding orchestration (the
coordinator, its workers and a designated code reviewer: `codingReviewApplicability` in
`lib/review/reviewApplicability.ts`), where code is judged by the coordinator's source review and by checks; the
conversation has read content from a connected Google account (`hasGoogleSources`), which is never sent out; the run's
only evidence is screen images, or pictures the user attached or the run opened with `view_image`
(`screenReviewApplicability`); the run did nothing but schedule a task the user confirmed on its card, so its answer
is only the notice of that (`scheduledTaskApplicability`); the answer is the closing turn of verified work; or the
completion decision did not accept the answer, since the review comes after `completed`.

## 13. Finding out what a run did

**The log** is JSON lines in `logs/spark-chat.log` in the profile folder (`lib/platform/log.ts`; the Electron main
process appends to the same file). Lines carry numbers, ids and names: never prompts, message content or credentials.

| Event | Written by | Tells |
|---|---|---|
| `run.started`, `run.finished` | `executeRun` | status, review route, duration, rounds, tool calls, tokens |
| `run.round` | `recordRound` in `lib/agent/runTelemetry.ts` | one line per model request: `kind` (tool, answer, closing, cutoff) or `outcome` (interrupted, stream-recovery, context-retry, outage, stopped, error), the window and `maxTokens`, the estimated prompt size, compaction, timing, characters of text, reasoning and arguments, the finish reason, and `names`: the tools called, repeats folded (`read_file*3,edit_file`) |
| `run.guard`, `run.closing` | the loop | each time a guard acts; `guard` is `context-retry`, `stream-recovery`, `output-recovery`, `unusable-response`, `stagnation`, `completion-blocked`, `completion-stopped`, `worker-scheduling-checkpoint`, `worker-verification-boundary`, `handoff-repair` or `stated-limit`. The run also keeps how often each guard acted, as names and counts (`guardFired` in `lib/storage/db.ts`, table `run_guards`). `run.closing` gives the closing turn's status and reason |
| `tool.failed`, `tool.result` | `dispatchToolCall` | `tool.failed`: a tool call that threw, with the tool, its state and failure class (no detail for commands and the browser). `tool.result`: a call that returned a failure: exit code, timeout, cancellation |
| `browser.action` | `lib/integrations/browserTool.ts` | one line per browser action: the action, its position in a `steps` call, duration, navigation, counts of errors and of failed and blocked requests, outcome; never a URL or typed text |
| `app.exit` | `electron/main.js` | the exit code of the app process. Together with `app.previous_session_not_ended` at the next start it tells an orderly exit from a process that vanished |
| `app.start_cut_short` | `startCutShort` in `electron/main.js` | a quit arrived while the app was starting, or a Dock click opened its window again while a quit was under way, and nothing but the splash is shown for that start. A quit that came before the server answered, or under which the server failed, leaves the app window unmade; one that came while the page was still loading has the window destroyed before it was shown, and no window reports a failed start. `error` when the server or the page load failed under the quit. Only a quit during the page load has `app.started` before this line and `app.exit` after it. The process can also end before this line is written, and that is an orderly exit too: the shell's last line is then `app.quit`, or in the Fixer `app.portable_shutdown_timeout` after a cleanup that stalled (the cleanup may add lines of its own, such as `app.shutdown`), or there is no `app.quit` either when the quit needed no cleanup yet (before the app is ready; in the Fixer, until its server has set one) |
| `app.quit_refused` | `quitWaitsForWindow` in `electron/main.js` | a quit asked the app window to close and its page refused to unload (unsaved text in the code editor or the task editor). The quit ended there and the window was brought to the front. As a rule nothing was stopped and this quit wrote no `app.quit`. `afterCleanup` marks the exception: the window was opened again by a Dock click while the cleanup ran, so `app.quit` stands before this line, the hooks have run, and later quits run none |
| `app.quit_unanswered` | `quitWaitsForWindow` in `electron/main.js` | a quit asked the app window to close and its page gave no answer (a page that hangs). As the app is run, Chromium closes such a page after about a second, the quit goes on and this line is not written. With a debugger attached, as the desktop checks have, the page holds the quit, and Electron usually reports it after five seconds: then this line is written, the window is brought to the front and the quit still waits, since the page may answer later. As a rule nothing was stopped; `afterCleanup` means what it means for `app.quit_refused` |
| `app.uncaught_error`, `http.client_aborted` | `uncaughtRecord` in `electron/session-record.js` | an error nothing handled, with its stack. A client that closed its connection before Next read the request's body is `http.client_aborted` instead: Next 16.4 leaves such a request without an error listener, its own handler catches the error, and the app goes on |

**The receipt** (`buildReceipt` in `lib/storage/receipts.ts`) is stored when the run ends: status and error, the
request and objective, files changed and viewed, commands with exit codes, sources read, tool failures and whether a
later call recovered them, the contract, the last verification, Jev's review or why none applies, usage, the task's
allowance, workspace operations and coding workers. `app/RunReceiptView.tsx` shows it as Run details.

**The run export** (`buildRunExport` in `lib/storage/runExport.ts`, served by `app/api/runs/[id]/receipt/route.ts`) is
a diagnostic JSON download: the saved receipt, the run's messages, tool calls and results, its final answer and memory
activity, and the same for its direct coding workers. It is bounded (`RUN_EXPORT_LIMITS`), lists what it omitted,
masks credentials before cutting text, and leaves out reasoning and image data: saved evidence, not a replay.

## 14. Tests

Tests are `node:test` files in `tests/`; `tests/helpers.mjs` has the scripted provider and temporary workspaces.

| Topic | Files in `tests/` |
|---|---|
| Contract and check ledger | `harness-contract.test.mjs`, `contract-tool-answers.test.mjs`, `acceptance-coverage-verification.test.mjs`, `run-context-contract.test.mjs`; what a new task and a continuation keep of a chat's contract, plan and verification: `task-same-chat-contract.test.mjs` |
| Check vocabulary, browser checks, tool arguments | `browser-acceptance.test.mjs`, `browser-probe-resources.test.mjs`, `acceptance-command-syntax.test.mjs`, `tool-validation.test.mjs` |
| Completion decision and its loop | `harness-completion.test.mjs`, `run-loop-completion.test.mjs`, `stagnation-completion.test.mjs`, `closing-summary.test.mjs`, `run-finish.test.mjs`, `run-finalization.test.mjs` |
| Verification | `verification.test.mjs`, `project-checks.test.mjs`, `source-read-verification.test.mjs`, `verification-progress.test.mjs`, `verification-scope.test.mjs`, `verification-failure.test.mjs`, `html-version-verification.test.mjs`, `task-artifacts.test.mjs`, `completion-resource-freshness.test.mjs` |
| Roles and delegation | `specialist-delegation.test.mjs`, `delegation-budget.test.mjs`, `delegated-conversations.test.mjs`, `consultation-contract-context.test.mjs`, `verification-role-feedback.test.mjs` |
| Run loop, steering, log and export | `harness.test.mjs`, `run-loop-trace.test.mjs`, `run-loop-dispatch.test.mjs`, `run-loop-state.test.mjs`, `steering.test.mjs`, `run-telemetry.test.mjs`, `log.test.mjs`, `run-export.test.mjs` |
| Budgets and token accounting | `harness-context.test.mjs`, `unlimited-task-budget.test.mjs`, `coding-budget.test.mjs`, `output-budget.test.mjs` |
| Recovery and the progress guard | `empty-response-recovery.test.mjs`, `output-recovery.test.mjs`, `run-recovery-progress.test.mjs`, `progress-correction-delivery.test.mjs`, `run-recovery-roles.test.mjs` |
| Coding orchestration | `coding-orchestration.test.mjs`, `coding-handback-progress.test.mjs`, `coding-worker-evidence.test.mjs`, `coding-continuation.test.mjs`, `coding-dead-end.test.mjs` |
| Teammate reviews and Jev | `final-review-evidence.test.mjs`, `final-review-completion.test.mjs`, `designated-review-completion.test.mjs`, `run-outcome.test.mjs`, `review-recovery.test.mjs`, `consultation-advisory-completion.test.mjs`, `coding-final-review-applicability.test.mjs`, `jev-switches.test.mjs` |

**The mock reliability suite.** `npm run test:harness` runs `scripts/agent-benchmark.mjs --suite reliability --mock`:
eight authored scenarios (`tests/fixtures/harness-regression.mjs`), each in its own process with a disposable database
and workspace, through the real `beginRun` and `executeRun` lifecycle with a scripted provider. They cover approval
persistence, the protected computer commands, Stop during a delegated worker, an action whose result was lost,
Continue under the original contract, an inspection loop, a missing input and a false completion claim. Each is graded
by assertions outside the run, so a scenario expected to end `stopped` or `needs_review` passes when it does.
`tests/harness-regression.test.mjs` checks the suite itself; details are in [AGENT-BENCHMARK.md](AGENT-BENCHMARK.md).

**The native browser scenarios.** `node scripts/native-browser-scenarios.mjs` runs the production verifier in real
isolated Chromium windows against local fixture pages, with no model, no mocked bridge and no pointer movement on the
desktop. It starts Electron and is not part of `npm test`; `scripts/check-browser-acceptance.mjs` is a second script
of the same kind, with WebGL and image fixtures.

## 15. Known limits and open questions

The audit of the harness, with every finding and its status, is
[reports/HARNESS-AUDIT-2026-11-11.md](reports/HARNESS-AUDIT-2026-11-11.md) (Czech; in English as
[reports/HARNESS-AUDIT-EN-2026-11-11.md](reports/HARNESS-AUDIT-EN-2026-11-11.md)). The design record with the
measurements behind the rules is
[reports/HARNESS-ARCHITECTURE-2026-11-10.md](reports/HARNESS-ARCHITECTURE-2026-11-10.md) (Czech, with an English
abstract). The live runs behind the rules added in 2.8.0 are in
[reports/LIVE-RUN-2026-11-20.md](reports/LIVE-RUN-2026-11-20.md) and
[reports/LIVE-RUNS-2026-11-25.md](reports/LIVE-RUNS-2026-11-25.md), with what was measured, what was proposed and
dropped, and what is left. Where they differ from the code, the code is right. What a reader of the code should
know today:

| Limit | Detail |
|---|---|
| A corrected kind is not judged | `kinds` of `revise_checks` turns a behavior requirement into an artifact for any reason of 10 characters or more. A behavior that is merely hard to prove can be corrected too, and then passes on a check of what a file says. What limits it: one direction, a check that reads the file's content (since 2026-12-27; that the file exists was enough before), the model is told that a behavior that can be used stays one, and the correction with its reason is shown with every result. In the ten live runs after it was added it was used once, rightly, at the third `revise_checks` of that run, and no behavior was corrected to avoid proving it; that is one model and few tasks, not a rule. The "needs a check" sentences do not mention it |
| Check strength is not judged | A check proves what it asserts and nothing more. The "already true before the steps" note exists only for browser checks with steps that use the page's controls; it keeps such a check from proving a behavior and is advice otherwise. A weak check of another kind passes without comment |
| The dead-end rule counts failed checks, not progress | `failureStreak` compares which checks failed after each batch (and after each `verify_task` inside one), not the files or what the checks saw. A task whose checks can pass only after several batches is warned after the second and stopped after the third although the work moved. The texts therefore say what was counted ("the same checks failed in N consecutive batches"), the warning tells the coordinator that the next batch has to change what fails, and reporting to the user is named before `revise_checks`, which is otherwise the cheapest way to be allowed another batch. Whether the rule should also look at the files or at what a check saw is an open decision |
| The order of a coding contract is an instruction | Nothing refuses a browser check written before its page exists; the coordinator is told when to write it (section 10, "When the checks are written"). A worker's first batch for a new page is therefore checked by the worker's own use of the page and by the page-load check only: a defect that an early check caught and the worker repaired inside that batch (two of ten live runs had one) now costs a repair batch. Checks written with the page in view can also be fitted to what the page does instead of what was asked; the requirements, fixed in the user's words before dispatch, and the proof rule of section 4 stand against that. The order was measured on two tasks with one pair of models; the coordinator followed it in three of the four runs that had it, and where it did not, the run went as before the change |
| What a page shows when it opens is often recorded as a behavior | "Starts at 0.0" or "three cards with these prices" is true on the fresh page, so a check of it proves an artifact and not a behavior, and a model that recorded it as a behavior then adds an interaction the requirement has nothing to do with (a focus, a click on another control). It cost one to three verification rounds in five live runs. The description of the kinds in `set_task_contract` does not say where a page's initial state belongs; whether it should is an open decision |
| A chat holds the state of one task | The plan, the contract and the saved verification are kept by conversation (`agent_state`) and read by the conversation, not by the task. Completion and the receipt read the contract and the saved verification, and verification runs the contract's checks. The plan is read by none of them (section 8): the next run is told it in its context block, beside the contract, and the chat shows it. A new task there begins by clearing the three (section 3), because one that kept them would be held to checks of work it was not asked for and be told the earlier task's plan as its own. So a task left unfinished in the chat cannot be continued once a newer one has started: Continue continues the chat's newest run, and the scheduler does not continue an occurrence once another run has started in its chat ([AUTONOMY.md](AUTONOMY.md), section 7). A scheduled run that is due in a chat starts there although the chat's newest run ended `interrupted` or `needs_review`, which ends that task; whether it should wait is an open decision ([AUTONOMY.md](AUTONOMY.md), section 6). The versioned contract is already kept by task (`task_contracts`); keeping the three by task and reading them through the run is the shape that would lift this, and it is not built |
| The blocked-answer counter | It is keyed by the reason text for the whole run (`handleBlocked`). Kept on purpose: counting only repeats without new evidence would loosen the guard against endless repair loops |
| Review currency reads recorded writes only | A teammate review goes stale when `write_file`, `edit_file` or `generate_image` changed a reviewed file afterwards (`lastChange` in `lib/review/finalReviewEvidence.ts`); a file rewritten by a command does not make it stale |
| Code detection is an extension list | `isCodeArtifact`; a script type that is not on the list can be assigned to a specialist in a coding task |
| Nothing new runs inside the time reserve | With a time limit set, an answer given after the reserve is reached cannot be verified by the harness, because tool dispatch refuses new actions then; the run ends as `needs_review` |
| Jev reads text only | Images are left out of its evidence and it is told so; a claim about what a page looks like cannot be confirmed by it. After a continued cut-off answer it is given only the last part |

## Scene evidence

`lib/harness/sceneRequirements.ts` detects explicit English and Czech scene requirements. During verification,
`sceneChecks` in `lib/review/verification.ts` combines the current request, objective and requirements and checks
current-run receipts. Behavior checks may be proved by the corresponding host probe. A revised command or a
different PNG hash cannot stand in for a missing probe. Images are reopened and checked against their recorded
hashes. Changes after preview can invalidate a result. Completion rechecks recorded scene evidence before using a pass.
An explicit user deferral of the Unreal walkthrough suppresses automatic game probes until the user requests it
again. The original and current run's user messages determine this scope. Tool output and model-authored checks
cannot defer a probe. Explicit checks must still pass. Corrected game-only requirements with passing replacement
checks appear separately as deferred in the receipt. Mixed requirements, measurements and photo comparisons
remain in scope.
`lib/agent/runProgress.ts` advises inspecting the schema and live state after a repeated MCP failure.

The [scene workflow](SCENE-WORKFLOW.md) documents what was measured and which judgments still need a reviewer.
`tests/scene-workflow.test.mjs` includes the disabled-RT case, missing proof, changed evidence, movement, a
doorway blocker and a measured span mismatch.
