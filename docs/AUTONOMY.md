# Autonomous tasks and delegated agents

Updated for bot workspaces and cron scheduling, 2026-09-21 (next release).

## Bots and collaboration

The bot row above the chat switches between independent conversation lists.
Spark (coordinator), Scout (research), Forge (engineering) and Sage (review) are
editable starting profiles. Up to 20 profiles can be created in **+ Bot**. Each has
a name, emoji/initials avatar, color, specialty, personality instructions, optional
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

Workspace, personal memory, tools and approval settings are shared between bots;
bot profiles are not separate accounts or security sandboxes. The local model
chooses collaborators through tools; optional Jev remains a result reviewer, not
an authorization authority. The TypeSafe skill was applied. Live docs were
unreachable during this change, so its API was not changed or extended.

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

Delegation uses separate durable conversations/runs, at most three parallel
workers per batch and six workers per parent run. Workers research/read/review;
the parent applies edits and runs commands after gathering their results. This
avoids conflicting edits within a delegated batch. Workers cannot spawn workers,
change memory, run commands or invoke arbitrary MCP tools. Parent Stop/timeout
cancels children. Each worker is limited to eight tool rounds and five minutes,
also bounded by the parent's remaining lifetime. This is a tool policy, not an
OS sandbox. Worker token usage remains visible in separate run records.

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
