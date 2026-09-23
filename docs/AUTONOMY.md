# Autonomous tasks and delegated agents

Updated for 1.0.3, 2026-09-21.

## Bots and collaboration

The bot row above the chat switches between independent conversation lists.
Spark (coordinator), Scout (research), Forge (engineering) and Sage (review) are
editable starting profiles. Up to 20 profiles can be created in **+ Bot**. Each has
a name, emoji/initials or generated avatar, color, specialty, personality instructions, optional
model connection/model and a list of allowed teammates. The model picker saves
the selection for the current bot. Profiles without a fixed model use the app
default in direct chats and inherit the current model when called by a teammate.
Changing a profile applies to new runs; stored author snapshots preserve the
name/avatar of earlier replies. Existing conversations and schedules migrate to
Spark without deleting or moving their data.

**Bot settings → Collaboration** controls outgoing handoffs and which teammates
may receive work. `handoff_to_bot` transfers the next model round to the named
teammate, with the shared conversation context, its own model and personality.
Transfers are serial, limited to four per run and must be the only call in their
round. The recipient can transfer again only within its own configured roster.
Each model-requested takeover requires confirmation showing the recipient; this
is independent of coding auto-approval. Declining keeps the original bot working.
The visible transfer includes sender, recipient and reason; both live and reopened
replies show their authors. The chat stays in its original bot's sidebar, and the
next user turn starts with that bot. Switching bot tabs never stops running work.

`delegate_tasks` accepts an optional `bot_id` for each bounded subtask. Allowed
teammates use their own models and return structured findings, status and usage
to the caller, which compares evidence and arbitrates disagreements. These are
read-only parallel workers; a serial handoff retains the normal interactive tool
policy. Worker and handoff limits are enforced by code, independent of model
instructions. Stop and existing Ask approvals continue across a handoff. There is
no separate bot messaging inbox or independent background conversation loop.

Before a new request starts, local specialty matching can suggest an allowed
teammate with its icon. Accept opens a new chat containing the draft and its
attachments; old messages stay in the original conversation. Decline keeps the
selected bot and disables further takeover attempts for that run. This optional
matching uses no additional model request and skips ambiguous tasks and
history-dependent follow-ups. Source-account grants are still enforced.

Every delegated consultation appears under its receiving bot, with live work,
an Open chat link and a link back to the parent. It is read-only: continue or stop
the parent. Workers may receive up to four explicitly selected images and use
`view_image` to read bounded workspace images. Actual pixels reach the selected
model; merely checking a filename or image hash is not a visual review.

Workspace, personal memory, tools and approval settings are shared between bots;
bot profiles are not separate accounts or security sandboxes. The local model
chooses collaborators through tools; optional Jev remains a result reviewer, not
an authorization authority. The TypeSafe skill was applied. Live docs were
unreachable during this change, so its API was not changed or extended.

## Generated bot icons

**Bot settings > Generated icon** uses the saved **Settings > Image generator**
connection, model and image API settings. Describe an appearance or leave the
description empty to use the bot's name and specialty. Generation produces a
preview; **Use this icon** selects it in the draft, and **Save bot** persists it.
Discarding the preview or cancelling bot settings preserves the saved avatar.
**Use emoji instead** restores the emoji/initials alternative when saved.

The provider may generate its usual larger image. The server decodes it, crops it
to a square, removes metadata and stores only a 96 x 96 RGBA PNG, bounded to 64 KiB
of encoded text. Existing 22-56 CSS-pixel avatar slots keep their sizes. Originals
are not written to the workspace. Sharp limits decoded input to 16 megapixels;
the existing image service response limit is retained. Portable avatars accept
bounded PNG data rather than remote image URLs or SVG. Stored reply/handoff
snapshots keep their icons; image bytes are omitted from model text context.

Only an explicit Generate action calls the configured provider. Requests are not
automatically retried, and one icon generation can be active at a time. Cancel
stops local waiting and requests cancellation; a provider may already have
generated/billed the image. No extra image service or separate API key is needed.

## Moving bot and task configuration

Open **Settings > Bots & tasks transfer** and choose **Export bots and tasks**.
The versioned JSON file contains all bot personalities, avatars, model choices,
handoff permissions and teammate links, plus task instructions, captured model
and workspace, one-time/interval/cron settings, time zones and enabled state.
It includes names of shared dependencies for compatibility checking. API keys,
connection URLs, MCP commands, conversation/run history, personal memory, model
weights, workspace files and skill files are not included. Known credentials
embedded in text are redacted, but instructions can still contain private facts:
review the file before sharing it.

On the destination, import the file, review the instructions, map connections,
model names and workspace folders, then **Check compatibility**. Checks report
missing connections, unavailable models, downloaded-but-unloaded matching GGUFs,
inaccessible folders, invalid cron/time zones, and missing/disabled shared skills,
integrations, search or image configuration, with suggested fixes. Only saved
destination connections are contacted, using model catalog requests; imported
URLs are never used and no inference or tasks run during the check. Foreign or
network paths must be mapped to a local absolute folder before import.

**Create copies** is the default and gives bots/tasks new IDs while preserving
their teammate and ownership links. **Update matching IDs** updates matching
configuration without deleting other bots, tasks, chats or history. Updates are
blocked while an agent is running or a matching task is active/queued. The report
lists replacements and requires explicit acceptance. Any mapping/configuration
change invalidates the preview; confirmation rechecks compatibility. The write
is transactional and a preview can be confirmed only once.

All imported tasks are **paused**, including previously enabled tasks. Review
their setup before enabling them in Tasks. One-time and interval start times are
preserved; enabling an overdue task can start it immediately. Resuming a cron
schedule computes its next future occurrence. The app retains its own approval
mode and shared service settings. Bots using the app default inherit the target
computer's default, with a warning if it differs from the export.

Compatibility is a configuration check, not a live task rehearsal. Catalog
presence does not verify hardware capacity, tool support, runtime behavior or
account quota. Copy local files and install skills separately, and review paths
embedded inside instructions; folder mappings do not rewrite those texts. Missing
models/services may be imported for later setup with warnings, while malformed
configuration and invalid schedules block import.

Validation for portability/icons: the 200-test isolated regression suite passed,
followed by 42 focused harness/service/portability checks and 17 memory/learning
checks after tightening avatar omission from text consumers (202 tests now in the
suite). Fourteen new cases cover schema validation, compatibility drift, atomic
rollback, duplicate confirmation, active/queued-task protection, model/folder
mappings, credential redaction, icon dimensions, preview-only generation,
cancellation and overlapping requests. TypeScript passed. The production preview
build/bundle and `scripts/ui-bot-transfer.mjs` passed with isolated storage and a
mock image service: preview/discard/save/reload, native Electron export, import
fixes, explicit approval, paused tasks and portable icons. Light/dark captures use
only webContents.capturePage. No live inference or user schedules were used.

## Calendar schedules and editing

Each bot's schedules appear above its chat. Click one to edit, or open its Tasks
page for run history and controls. One-time dates and elapsed intervals still
work. Cron adds five numeric fields: minute, hour, day of month, month, day of
week. Lists, ranges and steps are supported; seconds, hashed randomness and
special aliases are not. `0 9 * * 1-5` means weekdays at 09:00 in the selected
IANA time zone. The UI previews three upcoming dates before saving. If both day
fields are restricted, standard cron OR semantics apply. `cron-parser` 5.10.1
handles calendar and daylight-saving transitions; see its
[upstream documentation](https://github.com/harrisiirak/cron-parser).

Edits preserve task identity, history, captured workspace and paused/enabled
state. Editing instructions alone preserves the next occurrence. Changing the
schedule computes a new future occurrence. Active/queued tasks must be stopped
or cancelled before editing. Tasks capture their own model/connection at creation;
later bot model changes do not silently redirect existing schedules. Their bot
personality and collaboration settings are loaded when a new occurrence starts.
Run now preserves future cron timing and does not resume a paused schedule.
Resume finds the next calendar occurrence. Missed times while the app was closed
coalesce into one run; claims remain transactional and ordered by due time.

Development validation: 181 isolated regression tests passed, including 13 new
cases for DST, invalid schedules, data migration, profile persistence, model
selection, durable handoffs, team policy, bounded loops, Stop/Ask and cron editing.
No user schedules or paid model requests were used. TypeScript and production
build/bundle passed. `scripts/ui-bots-cron.mjs` passed against the production
preview with isolated storage and mock inference: per-bot model settings and
picker, filtered chat lists, live/reopened handoffs, cron creation/preview/editing,
pause/manual run, profile creation and remembered selection. Light/dark captures
use only Electron webContents.capturePage and were visually inspected. Hidden
window captures first warm the compositor; reduced motion avoids capturing the
dialog midway through its entrance animation. These checks validate harness
behavior, not the quality of a live model's delegation decisions.

## Reviewing task instructions before saving

In the new/edit task form, **Review with [bot]** runs an optional clarity check
with the task's selected connection and model. It sends the draft instructions,
schedule, workspace path and the bot's personality; it does not inspect workspace
files, run tools or create a task. The prompt asks for feedback in the language of
the instructions. Clear tasks need no rewrite. Ambiguities produce an explanation,
focused questions and, when possible without guessing, replacement instructions.

**Use suggestion** changes only the editor's instructions. **Keep original**
discards the proposal. Resolve any open questions in the instructions, then use
the normal **Create task / Save changes** action. Neither reviewing nor accepting
a suggestion saves, starts or grants permissions to a task. Editing any draft
field invalidates the proposal and cancels an in-flight review. Closing the editor
or pressing **Cancel review** also cancels the request. Failures and invalid or
truncated model replies leave the draft intact; requests time out after 60 seconds.

The API validates a bounded typed result, and explicit user interaction controls
the edit. This follows the TypeSafe skill's separation of model judgment from
authorization. No additional Jev call or cloud dependency was added: the selected
model generates the assessment and rewrite together. Live TypeSafe documentation
was inaccessible during this change; existing integration APIs remain unchanged.
Mock tests verify control flow and storage isolation, not real-model clarity or
language quality. Generative suggestions still need the user's review.

Validation: all 188 isolated regression tests passed. Seven new review tests cover
unchanged storage, task-model selection, invalid input/output, truncation, provider
error privacy and cancellation. The expanded UI check passed for acceptance,
rejection, stale drafts and clear/question/error states; TypeScript and production
preview build/bundle passed. No live user schedules or paid inference were used.

## Execution and reliability

The first release adds one-time and repeating local tasks with saved prompts,
workspace/model choices, pause/run-now/stop controls and run history. The server
owns execution; leaving a page does not stop it. The app must remain open and the
computer awake. Missed occurrences coalesce into one run, never a replay storm.
Interrupted or unsuccessful tasks pause for inspection rather than replaying
possibly completed side effects. Existing Ask approvals remain in force.

Auto mode is not unconditional. Before a `run_command`, a fused verification
command or a contract's command check runs, `lib/commandSafety.ts` inspects the
command text. Process termination (`Stop-Process` and its `kill`/`spps`
aliases, `taskkill`, `pkill`, `xargs kill`, `.Kill()`, WMI terminate), power
actions, disk/partition changes, registry writes and deletions, history-rewriting
Git commands (`push --force`, `+refspec`, `reset --hard`, `clean -f`) and
recursive deletion aimed outside the working folder pause for a one-time approval
that names the matched text and the reason. A verb counts only in command
position, so `grep -rn pkill` or a commit message mentioning `reboot` never pause.
Whether a deletion reaches outside is judged over the whole command line,
including a pipeline producer (`Get-ChildItem C:\x | Remove-Item -Recurse`), an
earlier `cd`, or a variable assigned in a previous statement; absolute, MSYS
drive, home, environment and parent-relative paths count as outside. In-workspace
cleanup such as `rd /s /q dist` or `Remove-Item -Recurse node_modules` runs
unattended. This is a review heuristic over the command, not an OS sandbox: a
target that exists only inside a script file, an encoded command or a variable
read from elsewhere is not recognized, and a single-file deletion outside the
workspace is not classified as recursive. The change followed a real Auto-mode
run on 2026-09-22 that stopped the user's Chrome processes while debugging a
browser check.

Delegation uses separate durable conversations/runs, at most three parallel
workers per batch and six workers per parent run. Workers research/read/review;
the parent applies edits and runs commands after gathering their results. This
avoids conflicting edits within a delegated batch. Workers cannot spawn workers,
change memory, run commands or invoke arbitrary MCP tools. Parent Stop/timeout
cancels children. Each worker is limited to eight tool rounds and five minutes,
also bounded by the parent's remaining lifetime. This is a tool policy, not an
OS sandbox. Worker token usage remains visible in separate run records.

X research is limited to four passes shared by a run and its consultations, and
stops after two consecutive failed passes. Provider turns are separately bounded;
one turn can contain multiple searches. Near the deadline, the harness stops
starting new actions and requests a short closing summary with lower reasoning
where supported. A hard timeout can still interrupt an unavailable provider or a
long non-X tool. Partial results and explicit remaining work are retained.

No user schedules or real paid inference are created by development tests.
TypeSafe's live fan-out pattern was consulted; deterministic scheduling,
concurrency and authorization stay in code. Existing Jev result review is
retained, with no new semantic routing API or confidence-based permissions.

Open **Tasks** in the sidebar to create a schedule. Each occurrence creates a
fresh chat, retaining its prompt and actual run status. Repeats can use elapsed
intervals (5 to 525600 minutes) or calendar cron schedules. Run now, pause, resume,
stop and delete are available. Deleting a schedule preserves its completed chats.
History shows the 20 most recent runs; older chats remain stored. At most 100
schedules are kept. Missed work is processed in due-date order, one scheduled
run at a time. Ask approvals have a direct link from the task to its running chat.
Run now queues one occurrence without resuming a paused schedule or moving an
upcoming scheduled time. The request survives an app restart and can be cancelled
before it starts. Use Resume schedule to enable recurring execution again.
Continue from a saved task chat retains that run's workspace, even after the
default workspace changes. A scheduler that is already open also detects a dead
owner process, pauses its interrupted task and lets the next due task proceed.

A bot can create a schedule too. `schedule_task` (name, prompt, `every_minutes`
or `cron` with a time zone, optional `start_at`, optional owner `bot_id`) always
pauses for the user's confirmation, in Ask and Auto mode alike, because the task
outlives the run; the card shows the owner, timing, first run, model and the full
prompt. A decline is returned to the model as an answer and does not stop the run.
The owner defaults to the requesting bot; an allowed teammate may own it instead
and then runs it with its own model, or with the requesting run's connection when
it has none. The task appears in that bot's Tasks panel like one created by hand,
with the same limits (100 tasks, 5 to 525600 minutes). Every bot owns its own
schedules; nothing routes them to Spark. Delegated workers cannot schedule.

The agent discovers `delegate_tasks` in its normal tool catalog. Give it a task
that benefits from independent research/reviews; it provides self-contained
worker instructions and receives a structured list of outcomes. Workers use the
selected bot's model or inherit the parent's, and share its workspace. Expand **Run details → Delegated workers**
to inspect answers, statuses and separate token usage. Worker conversations are
grouped beneath their parent rather than listed as unrelated sidebar chats.
Deleting the parent chat also removes its worker chats and journal files. Long
worker answers have an excerpt in the details panel and a full-chat download.
Saved worker chats cannot be restarted as unrestricted interactive agents;
continue the parent task to use their findings in subsequent work.

Implementation: `lib/execution.ts` shares the run lifecycle with chat;
`lib/scheduledTasks.ts` claims occurrences in SQLite write transactions;
`instrumentation.ts` starts the server timer; `lib/delegation.ts` stores parent
links and waits for all workers; `lib/workerPolicy.ts` confines worker tools in
async execution context and at dispatch. Additive database migration preserves
existing conversations. App shutdown stops the scheduler before cancelling runs.

Validation of the first release: all 153 regression tests passed, including 11
focused autonomy cases in `tests/autonomy.test.mjs`. TypeScript and
production build/bundle passed. `scripts/ui-autonomy.mjs` passed against the
production bundle using an isolated SQLite database, workspace and mock provider:
create/pause/reload/run-now, background execution, two workers and their results,
approval and file-write continuation, chat navigation, deletion, draft preservation
and both themes. Captures use only Electron webContents.capturePage. No live model
or image inference was used. These checks validate harness behavior, not model
decision quality. Existing Obsidian filesystem-tracing build warnings remain.

The overnight follow-up adds isolated regressions for captured-workspace Continue,
manual-run persistence/cancellation without resuming recurrence, recovery in an
already-open scheduler and saved-worker continuation policy. A two-process mock
fixture exercises the same SQLite database: no duplicate starts while the owner
is alive, recovery after it exits, and progress of the next due task without
replaying the interrupted occurrence. The UI checks additionally cover delayed
model discovery without losing a draft, recovery from transient polling errors,
Tasks/Settings navigation and a manual run that leaves recurrence paused.
Final follow-up validation passed: 159 regression tests (16 autonomy cases plus
the two-process case), TypeScript, production build/bundle and the expanded
Electron UI suite against that bundle. Dark-theme Tasks and worker-result
captures were visually inspected. All inference was mocked and storage isolated.

Current boundaries: local scheduling needs the server/app running and an awake
computer; there is no OS wake service or missed-run replay. Schedules
are configured and edited in the Tasks UI, not by a chat tool. Workers have one
level of delegation and cannot modify files. Separate interactive chats can still
use the workspace concurrently; this is not an exclusive workspace lock. There
is no monetary cost cap or aggregate parent-plus-worker token budget; each worker's
model usage is additional and separately recorded. Failed/stopped/interrupted,
budget-exhausted and needs-review occurrences pause recurring schedules.
