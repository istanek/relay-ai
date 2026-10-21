# Coding orchestration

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
section in Agent settings. One bounded Jev decision chooses a coding workflow,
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

1. The main bot inspects the workspace and records a task contract containing at
   least one actual command check and explicit `file_exists` or `file_contains`
   output targets. Implementation and repairs belong to the worker; the main
   bot's coding catalog excludes `write_file` and `edit_file`, and direct
   calls are refused. This role constraint is not an OS sandbox for shell tools.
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
4. The parent must read every recorded write/edit path and explicit contract file
   target after the worker ends. Path aliases normalize to workspace identities;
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
   fresh command checks and unchanged artifact hashes are required for completion.
   Worker prose and the worker's own verification cannot satisfy this gate. A
   parent `verify_task` after a worker is refused before approval or command
   execution if required reads are missing. Missing delegation and missing source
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
and transport retries. The server preserves three requests for parent inspection
and the final response. Dispatch requires at least five remaining requests. Each
worker is capped at twelve tool rounds and 300 seconds, also bounded by the main
run's time/cancellation. Shared exhaustion remains explicit; Continue does not
replenish it.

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

`lib/taskRouting.ts` asks one TypeSafe Choice named `task_route`. Its options are `stay`,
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
The leading [technical handoff](TECHNICAL-HANDOFF.md) records counts, proof paths and
the limits of these checks; they do not measure live Jev routing accuracy.
