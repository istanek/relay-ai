# Coding orchestration

> The current module ownership and completion rules are in [ARCHITECTURE.md](ARCHITECTURE.md), sections 5 and 6:
> route selection, dispatch, roles, contract, verification, the review gate and completion. The dated sections below
> record how the design got there; where they disagree with ARCHITECTURE.md (for example on how often a blocked
> answer is reminded), ARCHITECTURE.md and the code are right.

## Audit changes, 22 October 2026

The coordinator now has a restricted tool capability: direct file edits, arbitrary
shell, MCP calls and setup tools belong to the worker. Runtime dispatch enforces
the same rule as the advertised catalog. A parent cannot regain shell execution
by putting a command string into `set_task_contract`: coding contracts accept
structured file/source checks, and legacy executable parent criteria are refused
without rewriting their frozen contents.

`verify_task` combines those original criteria with independent artifact checks
and project checks pinned when the completed worker hands back its receipt.
Selected configuration, directly named test entries and tracked sources are
hashed. Changed inputs refuse execution; source/configuration or artifact changes
during checks invalidate success. The project runner remains trusted executable
project code with the user's privileges. This is not an OS sandbox, a transitive
dependency audit or proof that arbitrary test code cannot have side effects.

Commands and MCP actions declare file deliverables through `outputs`; `[]`
explicitly declares none. Temporary helpers are excluded; including one rejects
the entire list before execution or registration, with correction guidance.
Changing a helper into a deliverable requires an explicit `write_file` purpose
change with the current hash. A missing declaration blocks automatic verification
claims and can be reconciled once via `verify_task(outputs: [...])` or `[]`, without
rerunning the action or changing acceptance criteria. The registry records only
explicit paths and actual returned file evidence; it does not infer filenames
from stdout or scan the whole disk. Files from commands/MCP appear as Outputs,
separate from tracked write/edit authorship. Hash-checked HTML delivery and preview
work for worker and command outputs after reload. Browser screenshots remain
reviewable evidence and do not replace the delivered document automatically.

Receipt failures retain their tool-call identity and canonical input fingerprint.
Only a later successful result for the same tool and arguments marks the earlier
failure recovered; success on an unrelated action no longer hides it. Uploaded
images keep their original server-owned file metadata while their model-facing
pixels are decoded and bounded; scan/source notes remain attached.

Focused checks use actual Electron Node, SQLite, PowerShell, project processes,
stdio MCP and disk artifacts. Scripted providers are regression fixtures, not
evidence of model quality. The older live runs below predate these capability
changes; a combined-build UI/model replay is a separate validation step.

### Compound requests and optional Jev (21 October follow-up)

A brief combining a brand, graphics and an implemented website uses one coordinated
coding workflow. Spark keeps the whole brief and the creative work; the selected
implementation specialist builds the website, and Spark reviews the result. Worker
selection still follows the available role descriptions and permissions. A concept-only
or explicit no-delegation request must not activate that workflow.

For later changes in the same coding chat, routing receives a bounded, masked brief
of the existing contract objective and artifact paths, plus the latest nonempty
conversation excerpts. Optional persona descriptions shrink before that context.
Changing an existing website's layout, typography or visual style remains an
implementation request for the existing coordinator/worker pair, even when the
latest message does not repeat the word "website". This is context for the classifier;
it does not override a negative decision, explicit no-delegation or access checks.

Jev is optional. When its start classifier is disabled or unavailable, the current
client asks the chat's already selected model for one bounded JSON routing decision.
An uncertain or negative Jev judgment is not overridden by a second classifier.
The model fallback has a 25-second deadline and at most two actual HTTP dispatches,
including transport/protocol retries; the UI cancels the routing request after 30 seconds
or navigation. Invalid/uncertain answers keep the request in the original chat. The
same role/access rechecks and explicit transfer confirmation still apply.

The fallback does not invent Jev probabilities. Its request metadata and reported usage
are recorded separately, then attributed once to the actual task through the existing
exact-prompt routing ticket. Those actual requests consume the task's shared allowance;
unsubmitted decisions never attach to an unrelated run. No prompt, response body or
credential is copied into this ledger.

In the 21 October implementation, before the main bot's first mutation a coordinated
task required a saved command check and explicit file scope. The 22 October rule
above replaces executable parent criteria with structured checks. An incomplete contract is
rejected before approval, freezing or side effects, so it can still be corrected.
After the worker returns, the main reads current text sources with `read_file` and
inspects images with `view_image`. Image review requires the canonical path, current
hash and retained pixels after the latest worker; a filename, hash command, metadata
or the worker's own report does not substitute for inspection.

The 21 October live regression used the original Czech coffee-brand/graphics/WebGL
brief, actual Electron, Jev, the configured GB300 model and image service. Both Jev
and the selected-model fallback chose Spark plus Mia. Mia actually wrote the website
and ran browser/check tools. That first attempt correctly stopped at `needs_review`
when the old gate demanded text reads of PNGs. After the image-aware fix, actual UI
Continue on the same preserved task read the HTML, viewed both images and passed
`verify_task`, completing in 16.5 seconds. It kept the original task/criteria and
shared allowance (31 to 36 requests out of 96), without another image request or
artifact change. This is a repaired continuation, not an uninterrupted first-attempt
pass. Continue build: `Dm9vtDL7I8t__kHW00LIP`, version `2.2.0-preview.1`.

The subsequent exact request, `Predel design na japonsky minimalismus.`, was also
tested through the real UI on the preserved completed coffee chat. Without the
artifact brief, Jev chose an uncertain graphics job and the request stayed with Mia
alone. With the brief, the actual service selected `continue_code` at probability
and confidence 0.98, preserving Spark's coordination and Mia's implementation.

That replay exposed a separate model-authored acceptance error: a Windows PowerShell
`Get-Content ... | Select-String ... -Quiet` check expected literal `False`, although
its no-match result was empty stdout. The generated redesign rendered correctly,
but this frozen check truthfully left the run at `needs_review` (11 of 12 checks
passed). An AST-only preflight now refuses this proven, literal pipeline shape
before the contract is saved. Its guidance preserves the absence condition with
an explicit Boolean conversion or a failing exit code on a match. It does not
rewrite legacy frozen checks, execute proposed commands, or reject correctly
wrapped expressions. Thirteen native PowerShell tests cover the actual no-match
behavior, positive matches, refusal before freezing and preserved legacy criteria.

After preserving that failed attempt's DB, logs and generated files, a controlled
replay from the original completed fixture on build `M--Zwc1wi6Mz79wdx4syC` finished
in 87.1 seconds: Mia implemented, Spark read the current source and images, and all
11 checks passed. Both receipts retained identical checks and the task had one
contract version, using 24 of 96 shared requests. The worker recovered one output
cutoff; no false workspace lock occurred. A fresh real browser capture showed the
changed ivory/ink/red layout, the existing brand and products, a WebGL canvas and
no JavaScript errors. The initial post-run screenshot helper timed out before
navigating its blank window; its failed proof is retained. A separate browser-only
capture verified the same completed run and unchanged output without another model
call (`japanese-redesign-visual-1792599504684.json` and `.png`).

The live harness is `scripts/live-compound-handoff.mjs`; its explicit
`SPARK_LIVE_COMPOUND=1` opt-in uses only an isolated profile, workspace and copied
encrypted configuration, removing those credential copies on exit. Set
`SPARK_LIVE_RESUME_PROOF` to its earlier failed proof to archive the original
DB/artifacts and exercise actual Continue. The installed profile is not modified.
`SPARK_LIVE_FOLLOWUP_PROOF` instead sends the exact redesign as a new user message
in that same chat. Controlled restores are explicitly recorded and failed attempts
are archived before restoring the isolated fixture; no acceptance result is edited.
The complementary direct-model cases cover explicit no-delegation, concept-only
requests and a different compound brief. The focused routing/usage suite passed
46 checks; these fixtures complement, rather than replace, the live evidence.

The visible conversation follows execution order: the main bot's dispatch message,
the coding worker's implementation, then the main bot's review. Repair attempts
append another worker/review sequence. Worker blocks are bound to their exact
parent dispatch round, including after reload; they are not grouped above all
parent responses. A returned implementation is explicitly pending main review.

New workers keep a durable parent review reserve of one third of the remaining
shared allowance, bounded to 3–24 requests, plus one available worker closing
request. This allocation also covers auxiliary requests and retries. Legacy
workers retain their three-request parent reserve. No attempt limit, timeout or
total task allowance is increased. The main bot receives bounded recorded browser
observations and check results, not only worker prose. Omitted/excerpted/stale
evidence remains explicit; it does not substitute for independent source review
and fresh verification.

Automatic task routing selects a permitted worker from its role description. For
software implementation, the main orchestrator plans, delegates, reads the actual
source and runs its own checks. Work opens in the coder's chat, with live worker
prose/code and the main bot's review. A worker can use a local model. This describes
execution behavior, not evidence that two models outperform one.

## Selection, models and context

There is no routing-mode selector in the composer or coding-team configuration
section in Agent settings. One bounded routing decision (Jev when available,
otherwise the selected chat model as described above) chooses a coding workflow,
a non-coding specialist, or staying with the current bot. The saved main
orchestrator is used, or Spark when no main has been saved. The worker is selected
from permitted bot descriptions, rather than a fixed Mia ID. Routing preserves
each profile's model, connection, tools and personality; it does not reconfigure bots.

A code candidate needs editing/command capabilities plus `read_file` and `verify_task`.
The main needs planning, source-reading and verification tools. Both must be allowed
by the originating bot, and the worker must be a permitted teammate of the main.
Team, tool and account-grant checks repeat at creation and send, so a stale judgment
cannot bypass changed permissions. Read-only delegates never acquire write permissions.

The current API calls `POST /api/bots/suggest` without an explicit legacy mode. It
returns `automatic:true` with a coding pair, a non-code suggestion, or neither.
Coding creation/send uses `codingTask:true` and `codingMode:"automatic"`; creation
includes `codingWorkerBotId` and source provenance. Earlier explicit-mode clients
and `GET/POST /api/coding-orchestration` remain compatible. Their saved main is
respected, but their old auto flag/fixed worker do not define the current automatic UI.

Only the newly submitted message and explicit attachments enter a new chat. Earlier
messages, files and attachments are not copied. `coding_routes` stores identities,
source/target provenance and policy; existing Google provenance still restricts
recipients. Each bot's existing scoped memory and workspace journal continue to
apply to that bot; routing does not merge transcripts or disable its own memory.
Navigation or draft changes during selection discard stale decisions.

A contextual follow-up about coding already in the current chat keeps the latest
coding team and its own context, including after an explanatory turn. A dependent
request in an unrelated chat stays there because its earlier brief is not forwarded.
A normal explanation does not activate coding cooperation. A request to stay with
the current bot is classified accordingly. Ordinary chats retain their normal tools.

The root run executes as the main bot and pins the worker profile/model/connection.
New automatic tasks pin `repairPolicy:"budget"`: the main decides whether another
repair is needed, bounded by shared request/time limits rather than a fixed count.
Continue retains the same owner, original criteria, policy and consumed allowance;
older tasks keep their original repair cap. Changed worker settings cannot silently
replace an existing task's worker. Recovery does not automatically replay a worker.

## Workflow and evidence

1. The main bot inspects the workspace and records a task contract containing
   structured checks and explicit `file_exists` or `file_contains`
   output targets. Implementation and repairs belong to the worker; the main
   bot's coding catalog excludes file edits, arbitrary shell, MCP calls and setup,
   and direct calls are refused. The project runner's trust boundary is stated above.
2. `dispatch_coding_worker({title,prompt})` starts a separate serial child run,
   with a self-contained assignment and the frozen acceptance contract. The
   configured worker may read/write/edit files, run commands, verify and use the
   desktop's built-in browser when permitted by its bot profile. Browser actions
   use the child's own session and existing approval policy. The standalone
   `agent-browser` CLI is not required; a simulated copy of application logic
   is not evidence that the actual page's controls work. It cannot
   change the contract, delegate, hand off, change memory or use contact tools.
3. The parent waits. Its workspace writer is released only if no earlier operation
   is running or uncertain. The child acquires that writer before executing. On
   return the parent reacquires it before reviewing. An uncertain child operation
   retains its lock and blocks automatic repair.
4. After handback, the parent must have inspected the current version of every
   existing recorded write/edit path and explicit contract file target. Its own
   same-run source reads remain valid across handbacks when hashes and exact
   content still match; unchanged inputs do not need another read merely because
   a worker returned. Current parent image pixels are likewise version-bound;
   metadata alone or another bot's view does not count. Path aliases normalize to workspace identities;
   partial reads count only when their combined line ranges cover the required
   lines and all hashes match. A hash returned with one line is insufficient.
   The required lines are the whole current file, except for a file over 300
   lines whose differences from a version the parent had already seen whole are
   all explained by recorded edits: then they are the changed lines with 30
   lines on either side, and none for such a file that is still that version.
   Seen whole means every line read at that hash before the worker started,
   written whole by the parent, or the parent's edit of such a version; a partial
   read does not count. The edits are those of every worker of this attempt and
   of the parent, so a repair worker's change does not hide an earlier worker's
   unreviewed one. A new file, a change made by a command, or an edit whose
   snapshot was not kept requires the whole file again (2026-10-21: full re-reads
   of large single-file demos cost 50k+ tokens per review cycle).
5. The parent runs its own `verify_task`, or the completion gate runs it. Passing
   fresh structured and harness-owned checks plus unchanged artifact hashes are required for completion.
   Worker prose and the worker's own verification cannot satisfy this gate. A
   parent `verify_task` after a worker is refused before approval or command
   execution if required reads of existing files are missing. Absent required
   outputs are unfinished implementation, not unread source: after inspecting
   existing files, partial verification records the actual failed criteria and
   the parent can assign the next bounded batch. Missing outputs still prevent
   completion. Missing delegation and missing source
   review receive separate bounded reminders, under the existing run/request
   limits. An unresolved review ends `needs_review` with a specific coding-review
   reason and retains the final candidate text; it is not a Jev judgment. Failed
   automatic verification also retains prose and allows one recovery per unchanged
   input set before reporting the exact blocker. A genuinely changed tracked file
   or check input allows new verification; frozen criteria stay unchanged.
6. A further worker dispatch carries concrete repair feedback. New automatic tasks
   have no separate fixed repair count: the main decides from source and test results
   whether to continue within the shared budget or report a blocker. Legacy tasks
   retain their pinned maximum of one initial worker plus their saved repair count.

Children share the root task's existing request ledger, including auxiliary calls
and transport retries. Dispatch reserves three to twenty-four requests for parent
inspection and the final response, according to the remaining shared allowance;
legacy children retain their saved three-request reserve. Dispatch requires at
least five remaining requests. Workers use the normal configured/Auto attempt
limit and root deadline/cancellation; there is no separate twelve-round or
300-second coding cap. Shared exhaustion remains explicit; Continue does not
replenish it.

The implementation worker's explicit `verify_task` ends its action phase once a
non-cancelled result is recorded on unchanged inputs. Debugging checks and repairs
use `run_command` beforehand. One non-action handback reports changed paths,
actual check results and remaining work. Existing completion gates still retain
failed checks, missing coverage, stale evidence and unfinished plans. The parent
must review the returned evidence and choose the next batch or repair; no worker
handback grants whole-task completion. Automatic/resume checks do not trigger
this boundary, and Stop, steering and shared limits retain precedence.

## Approvals, Stop and persistence

Child actions use the existing Ask/Auto and destructive-command approval rules.
The parent approval list includes a server-derived `parentRunId` while retaining
the original child approval id, run id and conversation id. The decision is posted
against that child run. Both execution timers pause during a child approval.
Rejection stops the parent as well, preventing a repair from bypassing the denied
action. Parent Stop propagates to the child; navigation only detaches the observer.
Only child code preview events join the parent stream; worker prose is read through
the workers endpoint and shown with its actual bot identity. This excludes reasoning
and tool payloads. Public prose, including incomplete/rejected/stopped responses,
stays visible with the original worker identity and explicit unconfirmed status;
rejected or interrupted responses have no Read aloud control. The child's transcript and normal durable run/usage/operation
records remain in its separate worker chat.

The parent's receipt lists its own changes separately from recorded worker
changes. `codingWorkers` identifies direct children of this particular attempt,
so Continue does not count earlier attempts again. Missing or corrupt worker
receipts have an unknown count; they are not reported as zero. These counts
represent recorded write/edit operations, not all filesystem changes or unique
files. Run details links to each worker's chat and its own file review.

`coding_tasks` and `coding_workers` persist the coding relationship and ordinals.
Normal process recovery marks interrupted attempts and expires their approvals;
the next explicit Continue retains the coding state, policy and consumed budget. No
startup hook automatically restarts a coding worker.

## Intent selection and limits

`lib/team/taskRouting.ts` asks one TypeSafe Choice named `task_route`. Its options are `stay`,
`unclear`, `job_N` for permitted non-code roles, `code_N` for eligible coding roles, and
`continue_code` when a coding team already exists in this chat. Role descriptions
supply the meaning; names, IDs and keyword lists do not choose the specialist.
Equivalent destinations have one option: the current bot uses `stay`, and the
existing coding worker uses `continue_code` instead of a competing `code_N` option.
The question covers multilingual, mixed-language, short and misspelled requests,
and distinguishes implementation from explanations, quoted requests and reviews
without changes. A generic request to make an app may leave design details open;
a new transfer cannot borrow a missing brief from old messages.

Up to four bounded recent messages help identify dependence; existing redaction
and Google-source withholding apply. Requests over 3,000 characters abstain instead
of classifying a partial instruction. State is bounded to 8,000 bytes; optional
excerpts shrink, but the current prompt and candidate list are preserved or the
router abstains. A coherent top choice must have probability >=0.85 and confidence
>=0.75. These are application policy defaults, not calibrated multilingual accuracy.
One attempt has a 2.5-second deadline. Uncertainty, an outage, oversized input or
missing Jev configuration retains the current chat and explains why. For a chat
with an existing coding team, its reviewer remains active after current profile,
tool, teammate and account-grant checks. It must not silently become a solo coding
run. A confidently selected direct answer can still be handled by the current bot.
Cancellation never starts a fallback run; unrelated chats never inherit a team.
`routing.task_decision` logs choice, probability, confidence and resulting policy
without prompt text. Jev never grants tools, account access or permission for actions.

The TypeSafe [intent routing](https://docs.typesafe.ai/patterns/intent-routing)
and [Choice](https://docs.typesafe.ai/primitives/choice) mechanisms use the existing
[API transport](https://docs.typesafe.ai/api). We also adapted the typed, finite
choices and explicit uncertainty described in [Pydantic's TypeSafe integration](https://pydantic.dev/docs/ai/models/typesafe/).
That reference recommends testing thresholds on labelled examples from the actual
application. Here the implementation remains TypeScript; no Python/Pydantic dependency
was introduced. Mock fixtures validate transport and policy, not live accuracy.

## Jev applicability to coding

Registered coding roots and coding children do not call Jev for plan review or
end-of-run answer review. Initial routing/checkable-intent classification remains
available. The persisted receipt uses `jevReview` with `applicability:"not_applicable"`
and `reason:"coding_orchestration"`, alongside `semanticReview:null`. Run details,
worker summaries and exports show **Jev: Not applicable** neutrally and explain
that the orchestrator and tests check code. N/A is not a passed test: failures,
missing reads and unfinished work still keep their own notices and outcomes.

Eligibility comes from persisted `coding_tasks`/`coding_workers`, never a keyword,
bot name or a prompt claim. Ordinary chats and read-only research delegates retain
advisory Jev review. Historical stored judgments remain visible and are not rewritten
as N/A. `review_answer` is an internal completion stage, not an exposed model tool.

## Validation

Passing these checks proves the recorded commands exited successfully against the
recorded files. It cannot prove that the proposed tests are sufficient, that the
main model understood every line, or that every semantic requirement is met. The
command strings are frozen; a worker can still edit a test file as part of its
authorized workspace work, so the main bot must inspect such changes. Jev intent
classification cannot authorize actions or replace deterministic checks.

Shell commands are not an OS sandbox. The harness does not discover every file
they may change; expected outputs belong in the contract. Files that cannot be
read with the existing text-file limits cannot pass the complete-text review gate
and must be reported as a limitation. These are deliberate evidence boundaries,
not claims of exhaustive filesystem isolation or independent semantic correctness.

`tests/coding-orchestration.test.mjs` uses isolated profiles and local mock
providers, real temporary file edits and command execution. It covers the full
main-worker-main flow, policy separation, writer/unknown-operation protection,
parent read coverage/freshness, failed checks, immutable criteria, approval
rejection, cancellation, legacy caps, automatic budget-driven repairs across Continue,
Jev N/A separation and the shared parent-request reserve.
This measures harness behavior. The small executable benchmark in
`docs/AGENT-BENCHMARK.md` separately labels offline fixtures and opt-in real-provider
runs; no live provider performance or Jev accuracy follows from mock passes.
The earlier `tests/fixtures/coding-intent.json` contains 41 development cases across
14 language labels for the retained compatibility classifier. Current task-routing
tests cover descriptor selection, contextual continuation, request shape, abstention
and malformed responses;
they do not measure whether live Jev assigns the expected labels. Routing tests also
cover settings/grant races, conversation ownership and per-run UI metadata.

### Reported development regression

An actual local run on 11 October 2026 had the main bot write/edit its HTML before
dispatching a worker. The worker made no changes; the parent then checked the hash
and ran passing tests but never called `read_file`. The source-review gate correctly
remained unsatisfied. However, its single reminder had already been spent on missing
delegation, and the terminal path withdrew the final explanation. The correction
separates review phases, prevents built-in parent file edits, reports missing reads
at verification time and preserves the final explanation. The Electron fixture now
deliberately attempts verification before reading, then recovers through a real read
and successful parent checks. Passing test results alone still do not bypass review.

The workflow follows the installed TypeSafe skill's separation of code-owned
execution from probabilistic evidence. See the live [building guide](https://docs.typesafe.ai/concepts/how-to-build-with-system-one)
and [confidence guidance](https://docs.typesafe.ai/confidence). Automatic task selection
adds one bounded Jev call. Source inspection and tests drive coding repairs, not a
Jev answer judgment. The automatic-team preview passed the full regression suite,
focused recovery checks, TypeScript, lint, production build/bundle and the real-Electron
workflow with local mock providers. That UI workflow includes preserved task/team
identity across Continue, its preflight Ask approval and no repeated routing judgment.
The leading [technical handoff](reports/TECHNICAL-HANDOFF-LOG.md) records counts, proof paths and
the limits of these checks; they do not measure live Jev routing accuracy.


### Large verification results and original requirements

The model-facing view of an archived `verify_task` receipt is bounded to 8 KiB.
It preserves the recorded verdict, coverage gaps, failure counts and failed-check
diagnostics; long text is explicitly excerpted. Repeated error text and verbose
project notes do not crowd out the actual failed command. If more failures fit
only through recall, the omitted count is explicit. A passing subset never
implies that the task's requirements are covered.

This is a deterministic projection of existing evidence, not another reviewer or
acceptance decision. The original complete receipt remains in SQLite; `obs_recall`
pages reconstruct it exactly. The full-history view also retains original bytes.
Original user-named requirements remain available through the normal context
retention policy while subsequent repairs consume the bounded observation.

Keeping an explicitly named input does not permanently keep every other result
returned in its original parallel batch. Once the batch is historical, companion
results may be excerpted while the input remains exact. Results below the normal
10 KiB archive threshold get a stable archive on demand when they must yield;
otherwise small paged reads could collectively pin tens of kilobytes. Original
message records and call/result pairing stay intact, and exact recall is bound
to the conversation. The newest exchange and current working-source policy keep
their existing protections. No extra model, loop controller or acceptance rule is
introduced by this projection.

On-demand archives and evidence recovery share one conversation/message/content
identity. Because packing does not rewrite the original journal row, a missing
inline archive marker cannot establish that the body is still visible. File
reads and recalls check the shared identity before deduplicating a result. A
packed or omitted body is restored exactly; a newly visible copy returns to
normal deduplication. Restoring context is not new work or a verification pass.

Source-review indexing lasts only for one synchronous inspection. It removes
repeated canonical-path resolution within that inspection without caching hashes,
file identities or current source evidence across requests. Changed source still
invalidates old evidence. See the 6 November intake report for measured validation
and live-trial outcomes; neither regression tests nor offline timings establish a
successful long model run.
