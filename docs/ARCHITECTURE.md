# Relay AI architecture

How the system is built, where things live and how to change them safely. This is a living document: a change that
moves code or changes a flow described here updates it in the same merge request. For setup, commands and engineering
rules see [DEVELOPMENT.md](DEVELOPMENT.md); for what the product does, [FEATURES.md](FEATURES.md).

## 1. What the system is

Relay AI is a desktop agent app. One Electron process hosts everything:

```
Electron main (electron/main.js)
  └─ Next.js standalone server, in the same process, on 127.0.0.1 (app/, app/api/*)
       └─ the agent runtime (lib/): runs, tools, bots, models, harness
            └─ SQLite profile database (node:sqlite, lib/storage/db.ts)
```

- **Electron main** (`electron/main.js`) sets the profile folder, starts the Next.js standalone server by importing
  its `server.js`, opens the window on the loopback URL, and owns native features: the built-in browser
  (`electron/browser-sessions.js`), the HTML verifier (`electron/html-verifier.js`), screen sharing, the Chrome tab
  bridge and the Spectre observer (`electron/spectre-supervisor.js`).
- **The UI** is a Next.js App Router client (`app/page.tsx` and the components in `app/`). It talks to the server
  only through `app/api/*` routes.
- **The runtime** (`lib/`) is plain TypeScript run by the server: no framework, no global state outside the database
  and a few process-wide registries.
- **The profile** lives in Electron's user data folder (`%APPDATA%\spark-chat` on Windows): `spark-chat.db`,
  `config.env` (connections), `config.secrets.json` (keys, encrypted by `lib/security/secretStore.ts`), `logs/`, and
  `agent/` with local models and runtimes.

### Desktop workspace

`app/page.tsx` retains the conversation state and editor guards. `ChatHistory` owns the history rows and their
keyboard actions. `ResizableChatLayout` presents the history as a drawer below 900px. Settings occupies the
whole window. Its navigation retains visited sections, scroll position and in-memory drafts until the owner
saves or discards them. Independent section saves can succeed or fail separately. A retained section is not
mounted again when the user comes back to it, so one that reads its own data takes an `active` prop from
`AgentSettings` and reads each time it is shown: MCP servers, Skills and Identity & memory, whose read never
touches a draft, and Google Workspace, Voice and Obsidian through `app/useReadWhenShown.ts`. For those three a
read puts what is saved on the page and leaves what the user changed and has not saved (`followRead` in
`lib/client/settingsDraft.ts`), and the answer to a read asked before a save of the section is dropped, being
older than the save. Local models is built by `app/page.tsx`, which hands `AgentSettings` a function of `active`
for it; on every return the page reads the server context window facts (`/api/local-models/window`), the serving
model's measured speed and the engine line, none of which fills a field being typed. Its startup preference is
read again only until a read has succeeded, and the recommendations are not read on a return: they read when
**Get models** first opens, when the server context window changes and on **Refresh recommendations**.

**[Telegram](TELEGRAM.md)** is optional in each saved agent's editor. Only the visible pane polls status.
The same-origin integrations route starts a five-minute, single-use challenge or revokes the named agent's
link. After key recovery, `desktopServices` restores one long poller per bot. The process registry reserves
each bot identity before contacting Telegram. The portable profile stays disconnected. The OS storage
bridge seals the private links and update cursors together in the desktop profile, outside database backups.
Each checkpoint replaces only that agent's entry in the encrypted collection. Without secure storage
a new link lives in memory. A shared v1 link restores Spark's own conversation and preferences. Pending work
for any other agent stays on the desktop.
Before admission, `telegramRouting` uses the desktop's `automaticTaskRoute` and routing usage batch with
the paired model selection. The original prompt and proposed identities wait in memory for up to ten
minutes. The choice cannot authorize a tool. After confirmation Relay rechecks the source and grants,
binds a fresh coding chat or adds the worker to an existing coordinator chat. A one-request specialist
transfer gets an isolated conversation. The sealed link records a different execution owner and
conversation only for that command, preserving the pairing and its history.
An incoming private text goes through `sendToChat` with its own conversation and a command ID derived from
the link and original update. The normal chat route owns admission and approvals. `telegramMenus` keeps single-use
button keys in memory and checks the bot session, paired account and message ID before accepting a choice. A removed agent cannot redirect a message to another agent.
`telegramModels` lists configured providers through `listModels` and uses the desktop's `reasoningMenu`.
`telegramLocalModels` includes the managed chat inventory, checks the selected file again on the next prompt
and uses the desktop runtime and model lock for a cold start. A pending prompt can be withdrawn before
admission. Telegram receives the display name and opaque buttons. File paths stay on the desktop.
The sealed link stores a model selection per agent and a reasoning choice per agent and model. The gateway
passes this selection on an in-process `InternalChatRequest`. The chat route validates the owner, checks
model availability and gives `executeRun` a reasoning snapshot. Ordinary HTTP request bodies cannot supply
this override. Bot profiles and desktop preferences stay unchanged.
The internal caller can observe typed participant and loading events after detaching from the text stream.
Delegation marks the actual hybrid route, coding workers report their pinned model and the source checker
reports the selected reviewer. `telegramTeam` updates the choice card or one silent message per run.
It combines participant events with the same `codingActivities` phases as the desktop, including waiting
and never-started workers. Ordinary single-agent requests suppress the owner announcement.
The agent loop never waits for a progress message.
Only the matching interactive command can be stopped or answer a question through the chat.
`telegramApprovals` routes pending cards for this command, its live delegated runs and active runs
of schedules created by this pairing. The sealed link remembers a schedule ID and owner only from
a successful scheduling tool receipt on a command from this agent and pairing with consumed consent.
HTTP clients cannot choose the reserved Telegram command prefix. A new pairing starts without these links.
Each card has separate random buttons. Callbacks recheck the account, message, live run and request before
calling the desktop's `decideApproval` without any standing grants. Typed text cannot reach that path.
`telegramActivity` renews the typing indicator
while Relay works. When the run closes, the gateway reads the committed answer with `runAnswer` and sends it
without waiting for the open poll. The same poll still supplies the next batch of incoming updates.
`telegramDigest` lays out long labelled lists as sections, with initially open details for titled
items and detached source links on their own lines. Both delivery formats share the resulting tree.
`telegramFormat` renders a masked Markdown tree as safe Telegram rich HTML and as text with formatting
ranges local to each part. Only generated tags and HTTP(S) links can become markup. If Telegram rejects
a rich message, the gateway sends the formatted parts. A rejected formatting range can fall back to plain
text. The desktop conversation keeps its original Markdown.
`telegramFiles` selects visual outputs from the linked run's artifact registry, including files
handed back by specialists. It checks workspace containment, byte count, hash and known secrets before
uploading each file. A standalone HTML or SVG answer can supply its own bytes. Answer links never
select local files. The encrypted link records progress through the text and files independently.
`telegramApi` keeps separate HTTPS pools for two Bot API IPv4 addresses and system DNS.
The hostname, SNI and certificate checks always use `api.telegram.org`. The most recent responding
route goes first. A connection failure can switch routes only before the TLS handshake completes.

`ResizableReviewLayout` shows either the conversation or the active panel when a split would leave too little
room. A pending `ToolApproval` takes precedence in this layout. Screen sharing controls live above both panes.
The desktop shows `SessionPanel` beside the chat whenever the task panel is closed, until the user hides it for
that chat (`sessionShown` and `closeTaskPanel` in `lib/client/taskPanelState.ts`). `TaskPanel` opens on Team when the user asks for it, and by
itself for new tasks and existing runs only once the profile's preference `teamViewOnTask` is on; it is off
until chosen. With the preference off, a saved chat whose last run has ended opens `TaskPanel` on Files for the
picture or document that run left (`observeTaskPanel`, `previewTaskPanel`); that panel closes with the next
attempt unless the user made it theirs (`leftOpen`). Narrow screens wait for an explicit panel choice, and an
edit started in such a panel counts as one. The per-task dismissal is separate from that
preference. Earlier builds saved a default even for unrelated changes, so a stored off counts as a choice only
with the `teamViewChosen` marker. The Team map uses the grouped
run snapshot. TaskPanel keeps the grouping for the active run across tabs. The default groups by assignment
level. By agent groups across levels by bot id and retains individual assignments and source chats.
Changing the grouping resets the motion baseline. `teamMapLayout` places agents by assignment depth.
For ownership changes, the snapshot follows the parent run's `task_owner_transferred` events in order.
The map reuses previous owners' portraits and keys each handoff by run and event sequence, even when
the task returns to its first owner. Older speaker changes without an event have no replay timestamp.
The map measures its available width and height after reserving the legend and detail.
Only recorded deliveries draw result arrows. Grouped edges retain the ids and timestamps of their child
runs and delivered messages. TeamMotion tracks these per connection across polls, including the final
snapshot. Recorded playback is local and opt-in. The timeline uses ungrouped runs.
Folder browsing and links in replies share the Files viewer. The schedule editor uses a native modal dialog with a dirty guard.

The frame uses the theme values in `app/interface.css`. `relay.css` styles navigation and the conversation,
`workDesign.css` covers activity and files, and `settingsDesign.css` covers the settings workspace.

## 2. Request lifecycle

```mermaid
sequenceDiagram
  participant UI as UI (app/)
  participant P as proxy.ts + lib/security/httpPerimeter.ts
  participant R as app/api/chat/route.ts
  participant E as lib/agent/execution.ts executeRun
  participant L as lib/agent/llm.ts round loop
  participant M as lib/models/provider.ts streamTurn
  participant T as lib/tools/tools.ts executeTool
  UI->>P: POST /api/chat (lib/client/conversationClient.ts)
  P->>R: loopback, authenticated session only
  R->>R: beginRun (lib/agent/runs.ts), addMessage, open SSE
  R->>E: executeRun(entry, emit)
  E->>L: runChat
  loop each round
    L->>L: prepareMessages (lib/prompt/assembly.ts) from SQLite
    L->>M: streamTurn(messages, catalog)
    M-->>L: text and tool calls
    alt tool calls
      L->>T: dispatchToolCall (lib/agent/runLoopDispatch.ts)
      T-->>L: result; dispatchToolCall saves the tool row
    else final answer
      L->>L: evaluateFinalAnswer (lib/agent/runLoopCompletion.ts)
    end
  end
  E->>E: settle processes, freshness fence, receipt, lessons
  E-->>UI: SSE events throughout
```

1. **In the UI**, `send` in `app/page.tsx` first routes a new task: `POST /api/bots/suggest` runs
   `automaticTaskRoute` (`lib/team/taskRouting.ts`), the user confirms a proposed bot, and `POST /api/conversations` binds
   the chat and its coding route. Then `submitChatCommand` (`lib/client/conversationClient.ts`) posts to `/api/chat`, reads
   the SSE stream with `sseData` (`lib/platform/sse.ts`) and feeds each event to `chatViewReducer` (`lib/client/chatView.ts`). A
   dropped stream does not stop the run: the client recovers it by the command id.
2. `proxy.ts` runs `checkHttpRequest` (`lib/security/httpPerimeter.ts`) on every request, pages and APIs alike.
3. `POST` in `app/api/chat/route.ts` validates the request (each command id runs once), applies the coding route
   bound earlier, calls `beginRun` (`lib/agent/runs.ts`), begins a new task in the chat unless the message continues
   one (`beginTaskInChat`, `lib/team/taskCoordinator.ts`) and stores the user message, all in one transaction, and
   streams events (SSE) while `executeRun` works.
4. `executeRun` (`lib/agent/execution.ts`) is the one lifecycle for interactive, scheduled and delegated runs. Around
   `runChat` it settles processes the run started (`quiesceRunResources`), applies the final verification freshness
   check, writes the receipt (`lib/storage/receipts.ts`) and starts background learning (`lib/memory/runLearning.ts`).
   The learning step starts at once, with one exception: when its lesson is asked of a model on this computer and
   Jev's decision model answers on this computer too, it waits until no run of its task is at work, and such steps
   then go one at a time, so that what the task still asks Jev is not read beside them on the same GPU.

## 3. The agent loop

`runChat` → `runChatWithAccounts` (`lib/agent/llm.ts`) runs one run as a sequence of **rounds**:

- **Run setup.** Build the prompt head (`lib/prompt/prompts.ts`, `lib/prompt/promptHead.ts`, `lib/prompt/runContext.ts`), discover the
  model's capacity once, set budgets (`lib/agent/runBudget.ts`, `lib/team/taskCoordinator.ts`).
- **Round preparation.** `prepareMessages` (`lib/prompt/assembly.ts`) rebuilds the conversation from SQLite, including tool
  rows, fits it into the token budget (`lib/harness/tokenBudget.ts`, `lib/prompt/contextPolicy.ts`) and compacts old history
  when needed. A checkpoint precedes the last one or two consecutive file reads so their results stay
  together at the end of the conversation history.
  If a near-full compaction overflows again, the token budget limits older optional source retention to leave
  space for subsequent turns. Named inputs and immediate working exchanges keep their existing priority.
  Among optional sources, short observations containing uncommon terms from the user's request receive
  preference. Admission keeps the original tool roles, chronological order and file revision checks.
- **Model turn.** `streamTurn` (`lib/models/provider.ts`) sends the request (section 8) and streams text, reasoning and tool
  calls back.
- **Tool calls.** `dispatchToolCall` (`lib/agent/runLoopDispatch.ts`) → `executeTool` (`lib/tools/tools.ts`). The result is saved
  as a tool row. The next round reads it back from the database. The same progress guard tracks repeated
  unsuccessful contract revisions and ordinary inspection stalls. It checks for a repair across the whole batch
  before requesting a closing answer.
  When a comparison is requested, the first successful file read reminds the owner to plan the checks.
  The model-facing schema for `revise_checks` requires one saved reference and a reason per check.
  `lib/harness/contract.ts` resolves that reference against the ledger before adding or replacing a check.
  The execution schema also accepts earlier calls with separate requirement and check fields.
  For owners with contract tools, `executeTool` calls `comparisonPlanNeeded` before the first write to
  each requested destination, including declared command and MCP outputs. Missing checks defer the
  action before approval or registration. The agent can save or amend the plan and issue a new call.
  File formats and task wording cannot trigger implicit writes or supply a computed answer.
  At the same boundary, tools marked for delivery review in the registry can ask the active speaker to
  check outgoing text. `lib/harness/actionDelivery.ts` selects candidates and checks the evidence in a
  verdict. `lib/review/actionReview.ts` tracks a disputed action for the run. `runLoopDispatch` supplies
  the task's user turns and a separate, tool-free request to the same model under `action_review`.
  `runBudget` paces advisory requests by completed model rounds and protects the closing reserve.
  `ActionReview` spends that allowance across all tools in the run, prioritizing direct messages and
  corrections. Schema, replay and dispute checks remain active without a model request.
  On Continue, only matching successful tool results in the same task's earlier attempts restore
  service receipts. A duplicate delivery returns the existing success to the agent before dispatch.
  A confirmed conflict defers the call and the rest of that batch before approval, journaling or dispatch.
  The model can propose a correction. The normal tool admission and approval rules apply again.
- **Final answer.** With no tool calls, `evaluateFinalAnswer` (`lib/agent/runLoopCompletion.ts`) collects a snapshot of the
  evidence and asks `evaluateCompletion` (`lib/harness/completion.ts`) whether the run may end (section 6).
  The owner checks named outputs against artifact records and live files. The pure rules in
  `lib/harness/deliveryRequirements.ts` identify named sources and behavioral tests from user instructions, in English and
  through `lib/harness/czech.ts` in Czech.
  `completionFailures` reuses the task's `sourceReadEvidence` receipts and current verification, and counts an input that
  a command, a script or another tool of the task opened (`lib/harness/inputUse.ts`). A fresh
  write alone cannot certify behavior. The owner checks these obligations again after asynchronous cleanup
  in `execution.ts`. On an unfinished task, the regular and closing answers share the same rule for withdrawing
  a contradicted success claim. The audit trail retains the original draft and the reason. A result that no check
  here can test completes with a note under the answer instead.
  For explicit stop markers, `recordedReads` in `lib/review/reviewEvidence.ts` feeds successful
  observations to `lib/harness/readSequence.ts`. The checkpoint records progress across compaction.
  The model decides how to navigate and interpret the records. After discovery alone, the provider
  can request a direct read of a user-named source. After all direct reads it can request a missing
  new text deliverable. The model supplies the arguments under ordinary tool policy.
  `comparisonCoverage` in `lib/harness/deliveryRequirements.ts` checks active criteria during planning
  and passing checks at completion. `completionFailures` in `lib/review/artifactVerification.ts` also
  checks the recorded plan and current file versions. For each requested output, the task history
  fixes the plan at its first proposed write, including a deferred attempt. A full-text expectation
  can establish agreement only if the plan already covered the inputs and that expectation.
  The text check and the delivery digest share the whole-file rule in `lib/harness/fileText.ts`.
  A single final LF or CRLF is optional. The recorded file hash still covers the actual bytes.
  Later criteria require a fresh comparison command against the original inputs or the test the
  user specified. When only agent-authored comparisons pass, the owner's completion rule requests a
  blind reconstruction. The run loop uses the owner model or the selected hybrid reviewer in a separate,
  tool-free call with the original user messages, requested paths and verified source texts from
  `lib/review/sourceReadEvidence.ts`. Compatible providers use the reviewer's configured reasoning
  level. The reviewer specifies any permitted layout variation before seeing any delivered bytes.
  `lib/review/sourceComparison.ts` freezes the reference digests across repairs. It first compares
  whole-file hashes, then checks permitted line endings or JSON spacing locally against the verified
  file version. Agreement is bound to the current verification and checked again at final delivery. Disagreement
  enters the bounded recovery loop. An unavailable comparison leaves the result for review.
  The request comes from `taskMessages` in `lib/team/taskCoordinator.ts`. It follows explicit attempts in one chat, excluding
  the app's Continue prompts. Contract feedback, recovery checkpoints, final review and recall share that scope.
- **Closing.** At a limit (rounds, time, shared requests) or on stagnation the run gets one closing answer without
  tools, judged on recorded evidence.

**The prompt head is load-bearing.** llama.cpp and cloud prompt caches reuse only an unchanged prefix. The head
(system prompt, persona, catalog) must stay byte-identical across a run's requests, and a change to prompt or tool
text changes every cached prefix. Treat `lib/prompt/prompts.ts`, tool descriptions and personas as stable bytes.

`systemPrompt` separates the content sent to a service from the reply in chat. When tools are available, the
same instruction applies to direct tool arguments and API calls in generated code. It asks the model to omit
optional reply fields by default, even when a sample call fills them. The user's request determines what to share
with the service. Requested content keeps its required type and format. The delivery review described
above checks proposals after generation. The file declaration reminder in `lib/review/artifactRegistry.ts` keeps the
destinations separate after a command or MCP call. Relay needs the local file list for verification. A
completion summary belongs in chat unless the user asked to send it elsewhere. Dispatch and approval
use the actual arguments without rewriting them.

Steering (`lib/agent/steering.ts`) delivers messages the user types during a run at the start of the next round, or
interrupts the round ("Send now"). A batch of delegated teammates is not stopped by that, and a message written while
the owner waits for the batch ends the wait by itself: the batch goes on, and the run collects it once the owner has answered (`lib/team/detachedBatch.ts`; [AUTONOMY.md](AUTONOMY.md), section 3). Turn rewind (`lib/agent/turnRewind.ts`) takes back the latest exchange so it can be
edited or regenerated. Continue resumes an unfinished task from its recorded evidence (`lib/agent/continuePrompt.ts`,
`lib/agent/runRecovery.ts`).

### Interactive questions

The owner of an interactive chat can call `ask_user` alone. A scheduled task, worker or headless run cannot
pause for a question. `lib/agent/userQuestions.ts` holds the live question by run and conversation, using the
same clock pause as approval waits. The desktop reads it with the existing polling request to
`/api/tool-approvals`. Its distinct `answerQuestion` operation and the paired Telegram chat resolve the same
single-use question. Neither calls the approval decision handler. Stop and step interruption clear the wait.
The answer returns in the tool result and the agent continues in the same run.

## 4. Tools

**Google Workspace changes.** The owner-only Gmail, Drive and Calendar change tools capture a single action
for approval, even in Auto. A desktop task cleanup rule can preapprove a matching deletion only.
The account and bot must each grant the relevant action as well as read access.
Google OAuth scopes can cover multiple actions, so each action has its own check. The original Drive write
grant remains restricted to private Relay uploads. Editing older private files requires an additional grant.
The read helper stays GET-only. `googleChanges` and `googleDriveWrite` construct fixed payloads. `googleWorkspace`
rechecks the selected item or passes the event version, validates access again and never retries a write.
`googleCleanup` validates metadata against the saved rule. `reserveCleanup` in `db.ts` ties a slot to the live run,
account, owner, service and item before dispatch. See [Google Workspace](GOOGLE-WORKSPACE.md).

- **Catalog.** `tools[]` in `lib/tools/tools.ts` holds the definitions (`define(name, description, parameters)`), plus
  `lib/integrations/googleWorkspaceTools.ts`, `lib/integrations/browserSchema.ts` and the contract tools in `lib/review/taskContractTools.ts`.
  `availableTools(bot)` filters them for the bot, the role and what is configured (an absent integration offers no
  tool). On-demand groups (`lib/tools/onDemandTools.ts`) keep rarely used tools out of the catalog until asked for.
- **Execution.** `executeTool` runs a call in steps: `normalizeArguments` (validated against the definition),
  `admitCall` (browser target, computer access, the role through `workerToolAllowed` in `lib/team/workerPolicy.ts`,
  the coordinator, the bot's toolset, Google access), `runWithoutOperation` (Google reads, handoff, scheduling,
  delegation, a coding worker, a background command's stop or poll), `controlSharedWindow`, `prepareVerifyTask`,
  approval (`approveCodingAction` in `lib/tools/toolApprovals.ts` with `approvalArguments`), and `performTool`, the
  tool's own work, inside `runToolOperation` (`lib/tools/toolOperations.ts`: one writer at a time, an operation
  journal for outcomes that may be unknown). From the third time a run writes one file whole, the result of that
  `write_file` carries a hint (`lib/tools/repeatedWrites.ts`, counted from the run's rows in
  `lib/tools/fileChanges.ts`); the write is never refused. A `run_command` whose shell could not find Node.js or
  Python carries what to do about it (`lib/tools/missingRuntime.ts`): `ensure_runtime` for a run that has it, a
  sentence for its answer for one that has not, and the name `python3` where only `python` or `pip` is missing.
  Nothing is installed by it, and the run counts it as a guard.
- **Registry.** `lib/tools/toolRegistry.ts` has one entry per tool with its answer to every question a rule asks:
  its group, stage label and icon (presented by `lib/tools/toolMetadata.ts`), its execution policy (an effect, `read`,
  `write`, `mixed`, `control` or `unknown`, and whether it tracks workspace operations or invalidates verification;
  `lib/tools/toolExecutionPolicy.ts`), whether Ask mode asks first, which worker roles and whether a coding
  coordinator may call it, what a bot with computer access may do with it, whether its result is outside text,
  whether it runs code, and whether a turn that called it can be taken back. The rules read the registry; a property
  an entry leaves out has its most restrictive value, and a name with no entry has the most restrictive value of
  every property (`RESTRICTIVE`).
- **Untrusted content.** Text someone else wrote (an e-mail, a document, a web page, an MCP result) may carry
  instructions the model could follow, so some later actions ask for approval in Ask and Auto mode alike
  (`lib/tools/untrustedContent.ts`). In a chat that holds Gmail, Drive or Calendar content: `fetch_page` or a browser
  `open` of an address whose host the user's own message does not name, every `mcp_call`, and every call that runs a
  command. In a scheduled run that has read outside text (the `UNTRUSTED_RESULT_TOOLS`): every call that runs a
  command, unless the user exempted its task in the task editor. An interactive run that only read the web is not
  paused; the destructive-command checks still apply to it. [AUTONOMY.md](AUTONOMY.md) has the full rule.
- **Approvals.** `approveCodingAction` (`lib/tools/toolApprovals.ts`) asks in Ask mode for the tools whose entry says
  `asksFirst` (file writes, commands, MCP calls, installs, bot changes); Auto mode runs them but still asks for
  anything beyond the task (`lib/security/commandSafety.ts`, `lib/tools/toolApprovalPolicy.ts`). Where the
  server was started with `AGENT_NOBODY_ANSWERS=1`, what would ask is refused at once and the run goes on
  (`nobodyAnswers`); an action that outside content holds ends the run instead (`stopAfterOutsideContent`).

Known debt: some evidence rules still name the tools whose results they read (see section 13).

## 5. Bots and teams

- **Bots** (`lib/team/bots.ts`, defaults generated into `lib/team/defaultBots.ts`) have a persona, a model connection, an
  allowed tool list and teammates. `personaInstruction` renders the team, one line per teammate; the teammates' models
  are a part of the owner's run context (`lib/team/teamCard.ts`). The roster is one stored value, and every change of
  it goes through `writeBotProfiles`, which keeps a version of each bot it changed (`bot_profile_versions`: who changed
  it, in which run, and the profile after the change; the newest 50 of a bot). `restoreBotVersion` brings a version
  back through the same checks as a save and as a new version; it never changes a bot's computer access.
  When the user asks to translate or rewrite a named teammate's instructions, the on-demand catalog offers
  `read_bot_instructions`. It returns only the target ID and text, checks teammate scope and refuses protected
  profiles and known secrets. `update_bot` checks this run's read against the saved wording before replacing it.
  Both operations use the existing roster and history. Completion checks for the read and write receipts and can
  request the missing tool through the existing bounded recovery path. Preview requests must leave the profile unchanged.
- **Routing** (`lib/team/botRouting.ts`, `lib/team/taskRouting.ts`) picks the bot for a new task; **handoff**
  (`lib/agent/runLoopHandoff.ts`, `lib/team/handoffContext.ts`) passes the whole task to a teammate after the user agrees.
- **Hybrid agents** (`lib/team/hybridAgents.ts`) are off by default. In Settings → Agent the user can
  select a connection and model for a local owner's read-only self-delegations. The team note advertises
  that route once per speaker. Admission and child creation use the same destination. A separate switch
  routes independent source checks there. These calls use the shared task allowance and usage ledger.
  The selection never changes a named teammate's model or a worker's permissions.
- **Delegation** (`delegate_tasks`, `lib/team/delegation.ts`) runs teammates as child runs under one role each
  (`lib/team/workerPolicy.ts`):
  - a **consultant** (no `outputs`) reads, researches and tries pages in the browser, and changes no file;
    consultations run in parallel;
  - a **specialist** (with `outputs`) creates exactly those files in its field (an image, a text) and nothing else;
    specialists take turns, because the workspace writer lease covers the whole workspace. In a coding task code is
    never a specialist output (`isCodeArtifact`): it goes to the coding worker.

  Both can read the **team board** (`team_board`, `lib/team/teamBoard.ts`): what the other delegated runs of the task
  noted, read and answered, read from the rows the app already keeps. [AUTONOMY.md](AUTONOMY.md), section 3, says what
  it shows and what it withholds. A teammate that gives no sign of life is stopped and its task handed back to the
  owner as stalled (`lib/team/stalledTeammate.ts`; [AUTONOMY.md](AUTONOMY.md), section 3).
- **Coding orchestration.** With coding enabled, a coordinator bot plans, defines the contract and reviews, and a
  coding worker implements (`dispatch_coding_worker`, `lib/team/codingOrchestration.ts`, child runs under
  `asCodingWorker`). Ownership:

  | Concern | Modules |
  |---|---|
  | Route selection | `automaticTaskRoute` (`lib/team/taskRouting.ts`) through `/api/bots/suggest`; candidates checked by `automaticCodingConfig` and bound by `bindCodingRoute` (`lib/team/codingRouting.ts`); read back with `lib/team/codingRouteContext.ts`. `lib/team/codingIntent.ts` answers only explicit `checkCoding` requests. |
  | Applying the route to a message | `app/api/chat/route.ts` with `lib/team/codingRequest.ts`; the pinned team in `lib/team/codingOrchestrationState.ts` |
  | The coordinator's instruction | `codingInstruction` in `lib/team/codingOrchestrationState.ts`: the one place that says when the parts of the contract are written (requirements before dispatch, a page's browser checks once the page exists) |
  | Worker dispatch and evidence | `lib/team/codingOrchestration.ts`, `lib/team/codingAssignment.ts`, `lib/team/codingWorkerEvidence.ts` |
  | Repeated failure | `lib/harness/codingDeadEnd.ts`: across batches through `codingDeadEndState` (`lib/team/codingOrchestration.ts`), inside one batch through `closeVerifiedWorkerBatch` (`lib/agent/runLoopCompletion.ts`) |
  | Roles and limits | `lib/team/workerPolicy.ts` (what each role may call), `lib/team/codingCapabilities.ts` (what the coordinator may call), both from each tool's entry in `lib/tools/toolRegistry.ts` |
  | Contract and checks | `lib/harness/contract.ts`, `lib/harness/checks.ts`, through `lib/review/taskContractTools.ts`; no command checks for a coordinator |
  | Verification | `lib/review/verification.ts`; project checks pinned at worker handback (`pinWorkerProjectChecks`) and the coordinator's result of each batch saved with its contract digest (`recordCoordinatorVerification`, table `coding_batch_verifications`), both in `lib/review/codingVerification.ts` |
  | Review gate before verification | `codingReviewState` in `lib/team/codingOrchestration.ts` |
  | Completion | `lib/agent/runLoopCompletion.ts` and `lib/harness/completion.ts`; a worker hands back, only the coordinator completes |
  | Shared request budget | `lib/team/taskCoordinator.ts` |

- **Per-agent Jev settings** (`lib/storage/harnessSettings.ts`) use each bot profile's three switches, falling
  back to the saved defaults for older profiles. Only users can change these switches in the bot editor.
  Routing uses the source agent before a chat exists. Each run has its own asynchronous agent context, updated on
  approved handoff. Nested workers use their own settings. The global Jev switch still takes precedence.
- **Scheduled tasks** (`lib/team/scheduledTasks.ts`, `lib/team/cronSchedule.ts`) start runs through the same `executeRun`.
  `schedule_task` lists and reads schedules of the selected owner in the current workspace. Updates use the existing
  consent flow and compare the approved snapshot inside a transaction. Only the name, instructions and timing can
  change. Deletion records chats opened by the scheduler in `archived_task_chats` before removing the run links.
  Earlier deletions can be recovered from matching first-run scheduler log records. These chats stay searchable.
  The sidebar always includes chats with running work.
- **Memory** (`lib/memory/agentMemory.ts`, `lib/memory/memoryRecall.ts`) and lessons learned after runs (`lib/memory/learning.ts`,
  `lib/memory/learnedProcedures.ts`) feed later prompts; shared project knowledge is user-managed (`lib/memory/projectKnowledge.ts`).
  Recall combines the original task with recent user changes. Within one workspace, `lib/memory/projectRecall.ts`
  resolves explicit project labels and known project names from the user's task. A label is a quoted name, a capitalised word
  after "project" or a linked one (`project_aspen`). An everyday word there ("the project README", `project_deploy_steps`) is
  no name, and a known name counts when the request writes it as a name or beside "project". A note that names no project is
  left out only when the project asked for has notes of its own and the workspace knows another one. `taskMemories` uses
  note keys, values and linked user messages for attribution. Local ranking, optional semantic selection, snapshots, later
  changes, automatic lesson extraction and the memory, learned procedure and session tools apply the same boundary.
  A change of named projects invalidates the cached memory snapshot between tasks.
  General global preferences remain available. Mixed records require all recognized projects to be requested.
  Multi-project prompts include the recognized names on individual notes, even when a note has a generic key.
  Current project notes take precedence over journal excerpts
  unless the user asks for history. Explicitly shared project knowledge retains its existing workspace and user controls.
  This retrieval rule depends on recognizable names. It leaves the visible chat, identity documents and stored records intact.
  Requests without a recognized project keep normal workspace recall. Workspace and bot access checks remain separate.
  Local ranking considers the whole candidate and exact
  identifiers. A long journal excerpt retains its header and a relevant passage within the existing size bound.
  Explicit recall of multiple named subjects first selects distinct eligible requests in the same workspace.
  The selected journal excerpts share a 2,000-character allowance. If the answer still contains unknowns, the
  completion decision can request a scoped session search. Explicit durable saves are checked against active
  notes linked to the requesting user message. The memory tool remains responsible for all writes and conflicts.
  The initial evidence guidance in `lib/prompt/runContext.ts` explains applicable tool and verification requirements
  in the run block. It leaves the cached persona and system message intact.
  An identical candidate procedure learned again on the same platform from another run with matching successful
  checks can gain a checked revision. Archiving takes precedence and restoring retains the last active revision's
  evidence. A checked procedure still requires verification on each new task.
  A lesson about how to work is kept with the situation it applies to, and gives way to a
  procedure that says the same. A lesson that a note already says is not kept again, while one that corrects a note's
  value is, in the place of the note its answer retires (`lib/memory/lessonShape.ts`; [SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md)).
  Text from outside the conversation is no evidence of a lesson, whether a tool returned it or a recall returned it
  again (`lib/memory/learningEvidence.ts`); how `history_recall` lists a chat and what a recall's result says it
  returned are beside the tools (`lib/tools/recalledResults.ts`).

## 6. The harness core

The rules that decide when work is finished live in pure modules in `lib/harness/`: no database, Electron or run
loop, a small API, and a header that explains every outcome. Another harness can reuse them as they are.

- **`checks.ts`: the check vocabulary.** Kinds: `file_exists`, `file_absent`, `file_contains`, `file_not_contains`,
  `file_unchanged`, `command`, `browser` (steps, then one assertion), `source_url`, `source_read`. `checkProblems`
  validates a check; error messages say what to change. `checkProves` decides which requirement a check can prove: a
  **behavior** only by a check that uses it (a browser check with a click, fill, select, focus or press step, a
  command, a project test, or a page-runtime assertion), never by what a page shows when it opens, also after a
  reload. The steps that use a page are one list (`PAGE_INTERACTIONS` in `electron/browser-acceptance-contract.js`),
  shared with the verifier, which looks at the page before each of them to tell whether a step made an assertion true.
  The fields a `fill` step takes are one list as well (`FILL_INPUT_TYPES` in the same module), handed to the verifier
  and to the browser tool, so a check fills what the tool fills. Source checks establish only source coverage.
- **`contract.ts`: requirements and a check ledger.** `set_task_contract` records the user's request as requirements
  (artifact, behavior, source), each with checks. Once work starts the requirements are fixed. Checks are never
  deleted: `revise_checks` adds checks or replaces a wrong one with a stated reason, and the old one stays visible as
  superseded. It also corrects a requirement's kind in the one direction there is, from behavior to artifact, with a
  reason that stays on the requirement and a check that reads the file. Decisions read only active checks
  (`activeChecks`). Requested teammate reviews go in `reviews` and must be current before the task ends.
- **`completion.ts`: one decision per final answer.** `evaluateCompletion(snapshot)` returns `completed`, `verify`
  (run verification now), `blocked` with concrete actions, or `stop` (nothing the agent does can change the outcome;
  the run ends as needs-review). Roles: owner, coding worker (its answer is a handback; what its own `verify_task`
  finds it repairs with its tools before it answers), consultant, specialist (finished when its files exist).
  `completionFailures` in `lib/review/artifactVerification.ts` gathers missing writes and unresolved verification
  attempts for the snapshot. The pure completion decision asks the owner to repair them before finishing.
- **`codingDeadEnd.ts`: the same checks failing again and again.** `failureStreak` counts how many of the latest
  verification outcomes in a row failed the exact same set of checks under the same contract. `detectCodingDeadEnd`
  applies it to the work batches of a coding task: it warns after two and stops further coding worker dispatches
  after three. Inside one batch the run loop applies it to the worker's own `verify_task` results: the second
  identical failure ends the batch.
- **`tokenBudget.ts`: token budgets.** Calibrates token estimates and splits the window between head, history and
  output.
- **`arguments.ts`: tool-call arguments.** `validate` checks a call's arguments against the tool's JSON schema and
  says what to change, so every tool refuses a malformed call the same way.

The app side: `lib/review/taskContractTools.ts` connects the tools to the contract; `lib/review/verification.ts` runs checks
(browser checks in the Electron HTML verifier, batched per page); `lib/review/artifactVerification.ts` defines the task's
**deliverables** (`artifactPaths`), the one list verification, worker handback and the coding review gate share;
`lib/agent/runLoopCompletion.ts` builds the completion snapshot and turns a decision into the next step.

**Jev** (`lib/review/typesafe.ts` and `lib/review/jev*.ts`) is an optional external reviewer. It routes tasks, checks content and
reviews the final answer against recorded evidence. It is advisory: on verified work an uncertain Jev is a warning,
and only a confirmed concern blocks. It does not review coding-orchestration runs; their code is checked by the
coordinator and tests. Its questions are answered by TypeSafe or, when the user chooses this computer, by a decision
model behind a local llama-server's `/v1/systemone`, with TypeSafe answering when that server does not;
`lib/review/jevService.ts` is the one place that decides which, and everything else about Jev is the same for both.
That server is the user's own, at an address they give, or one the app runs itself for a decision model among the
local files (`lib/review/jevLocalServer.ts`, a process apart from the chat model's server; the modules that ask Jev
reach it through `lib/review/jevManaged.ts`, which imports nothing). TypeSafe is waited for a fixed time; a decision
model on this computer is waited for by the size of the question (`lib/review/jevLocalLimit.ts`). The app's own
server is started by the GPU's memory: beside the chat model whenever both have room, with the largest context the
free memory `nvidia-smi` reports has room for (32,768, 16,384 or 8,192 tokens). Where that is less than the smallest
needs, the app starts nothing by itself, and Run starts the model all the same, for that one start. A server that
runs with less than 32,768 tokens is not sent a request with a question larger than its context. After a start that
failed, questions begin no new one for five minutes. A final review is waited for no longer than its run, and the
runs that delegated it, have left.

[HARNESS.md](HARNESS.md) describes the harness end to end: the contract and its check ledger, every check kind,
the roles, the run loop and its recoveries, completion, verification, the coding review gate and Jev. The design
record, with measurements and the live runs behind each rule, is
[reports/HARNESS-ARCHITECTURE-2026-11-10.md](reports/HARNESS-ARCHITECTURE-2026-11-10.md) (Czech, with an English
abstract); the audit of the result and its open items is
[reports/HARNESS-AUDIT-EN-2026-11-11.md](reports/HARNESS-AUDIT-EN-2026-11-11.md). The live runs behind the rules
added in 2.8.0, with what each change measured and what was proposed and dropped, are in
[reports/LIVE-RUN-2026-11-20.md](reports/LIVE-RUN-2026-11-20.md) and
[reports/LIVE-RUNS-2026-11-25.md](reports/LIVE-RUNS-2026-11-25.md).

## 7. Data and persistence

- **SQLite** through `node:sqlite` (`lib/storage/db.ts`): conversations, messages (including tool rows), runs, agent state
  (contract, verification), settings, tasks (`lib/storage/taskSchema.ts`), artifacts (`lib/review/artifactRegistry.ts`), the
  operation journal (`lib/tools/toolOperations.ts`) and more. Tests use an in-memory database.
- **Settings.** Agent settings are a JSON row (`harnessSettings`, `lib/storage/harnessSettings.ts`); connections and their
  keys are in `config.env` and the encrypted secret store; UI preferences in `lib/storage/uiPreferences.ts`. The changes
  the app made by itself are records laid over those settings, never rewrites of them (`lib/storage/selfAdjustments.ts`).
  A note its daily upkeep of memory sets aside is moved to `agent_memory_archive`, never deleted (`lib/memory/memoryUpkeep.ts`).
  Where the user turned it on, the upkeep also asks a bot's own model whether two notes say the same and replaces such a pair
  by one note of their own sentences (`lib/memory/memoryMerge.ts`): the one model request the app makes outside a run,
  recorded in `upkeep_requests` and counted in the hour of work without the user. Such a note has every chat it was
  merged from on record (`agent_memory_sources`). What a chat taught, and what "Delete and forget" removes, is read
  and written in one place for the database and for a backup being cleaned (`conversationLessons` and `lessonForgets`
  in `lib/storage/db.ts`): a merged note goes with any of its chats, and the other chats' own notes return from the
  archive while the merged note is as the merge wrote it.
- **Backups and deletion.** `lib/storage/dbBackup.ts`; deletions are recoverable for a while (`lib/storage/undoableDelete.ts`,
  `lib/storage/deletionOutbox.ts`).
- **Receipts and exports.** Every run ends with a receipt (`lib/storage/receipts.ts`); `lib/storage/runExport.ts` produces the JSON
  run summary users share.
- **Recorded moments.** The request a run had sent when a guard acted on the response to it (a lost or cut-off
  response, an answer held back as unfinished) is kept as a
  file in the folder `moments` of the agent's home, not in the database: the newest 40, for 30 days, gone with their
  chat (`lib/review/recordedMoments.ts`, written on the scheduler's tick). The provider and the run loop only hand the
  request over (`lib/models/sentRequest.ts`): the provider only while **Let Relay adjust itself from experience** is
  on as the request goes out, under its caller's record of that one call, and a guard by naming the call whose
  response it acted on. Saving that switch off lets go of what is held (`lib/storage/harnessSettings.ts`).
  [SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md), "Recorded moments".

Known debt: many modules run SQL themselves and some create tables lazily (section 13).

## 8. Models, providers and local runtimes

- **Connections** (`lib/models/connections.ts`, `readConfig` and `resolveEndpoint` in `lib/models/provider.ts`) are endpoints of
  three types: `openai` (any OpenAI-compatible server, including llama.cpp and vLLM), `ollama` and `anthropic`.
- **Requests.** `streamTurn` routes to `lib/models/anthropicChat.ts`, `lib/models/ollamaChat.ts` or the OpenAI-compatible path in
  `lib/models/provider.ts`, with retries (`lib/models/providerRetry.ts`), a stream watchdog and per-server quirk fallbacks (system
  message order, reasoning fields, grammar). The watchdog (`lib/models/modelStreamWatchdog.ts`) ends a stream that
  has been silent for five minutes. Before the first output it waits longer in two cases: for a model that must load,
  the first-byte allowance; and for a request the server has taken (its response headers arrived), as long as a prompt
  of that size takes to read at 150 characters a second, at most half an hour (`promptReadingMs`), with the stage
  "Reading a long prompt…". Model requests go out on a dispatcher whose own header and body limits lie above all of
  that (`patientDispatcher` in `lib/platform/networkReset.ts`); undici's default would end them after five minutes.
- **Model availability** (`lib/models/modelAvailability.ts`). A connection's `/models` is kept for 30 seconds and says
  what the connection offers, the window each model was loaded with and whether a router put it to sleep. Before a run
  and before Continue, a server on this machine or network must list the model (`assertLocalModelOffered`, called by `app/api/chat/route.ts` and `lib/agent/llm.ts`); nothing is sent otherwise,
  and Continue offers the models the connection lists and the other connections that list the model
  (`app/ModelChoicePanel.tsx`). Not judged: the connection's own Model ID, a list that cannot be read, a hosted
  gateway, and a llama.cpp server with one model, which serves it under any name (its `/props` answers and does not
  say `"role":"router"`; a router with one model serves only that one). A rejection that says the model is
  not offered (`modelNotOffered` in `lib/models/modelEndpointError.ts`) is never retried. A model that must load before
  it answers (listed as sleeping, unloaded or loading: `isListedSleeping`) shows "Loading the model…" while its first
  byte is awaited (`firstByteMs` in `lib/models/modelStreamWatchdog.ts`).
  A connection can name further addresses (`extraUrls`, saved as `LLM_<ID>_EXTRA_URLS`) for a router that serves its
  models on several ports, such as NVIDIA PAIR. Its list is what every address lists (`connectionModels`, and
  `listModels` in `lib/models/modelDiscovery.ts` for the model menu; an address that does not answer is left out), and
  each request goes to the address that lists its model: `routedEndpoint` returns the connection at that address, and
  is applied where a run starts (`lib/agent/llm.ts`), at a handoff, in `completeText` and in `modelContext`, so the
  window, the template and the quirks are those of the server that answers. A model no address lists is refused as
  above, unless an address could not be read. The connection's key goes to every address, so a further address on
  another server needs the key entered again, as a changed Base URL does (`lib/models/connections.ts`). Grok X Search,
  image generation and the local-server checks use the Base URL alone.
- **Direct X API** (`lib/tools/xApi.ts`). The selected agent must have `x_search` in its toolset. Catalog and execution
  use the agent ID from the run. Its app-only Bearer Token uses the search secret store and goes only to HTTPS GET
  requests on `api.x.com` for recent search or a single post. Each pass makes one request with redirects disabled.
  Other agents keep the optional Grok connection. Both paths share the research budget and untrusted-content rules.
- **Inference admission** (`lib/models/inferenceAdmission.ts`). A loopback model server answers one request at a time:
  every model request to it waits for a slot (`acquireInference`, called by `taskModelFetch`) and holds it until its
  response has been read to the end or cancelled. A free slot goes to a waiting request of a chat a person started
  before one of work that runs without the user ([AUTONOMY.md](AUTONOMY.md), section 7). A llama.cpp router is the exception: its `/props` says
  `"role":"router"` (llama-server with several models, the llama.cpp port of NVIDIA PAIR), each of its models runs in a
  server of its own behind the one port, and each model has its own lane, so one model still answers one request at a
  time and bots on different models do not wait for each other. `lib/models/serverRole.ts` keeps what a server said it
  is, written by whoever reads its `/props`: discovery before every run (`lib/models/modelContext.ts`), the model menu
  and the check of a server with one model (`lib/models/modelAvailability.ts`); until then its requests share the
  server's lane.
  `LLM_<CONNECTION ID>_MAX_CONCURRENT_REQUESTS` (1 to 8) sets another limit for a connection, a remote one included; at
  a router it counts for each model. A setting of two or more also counts for delegation: more than three workers may be
  active when each has a place of its own on such a connection (`lib/team/delegationWidth.ts`). A wait for a slot is not the model being slow, so nothing that times
  the model counts it: not the stream's idle watchdog, and not an allowance of the model's time, `modelDeadline`, which
  runs only outside such waits. Task routing has 25 s of it (`TASK_ROUTING_TIMEOUT_MS`), every short completion 60 s
  (`completeText` in `lib/models/provider.ts`: titles, summaries, lessons, memory recall, the task review). A model
  that must load first gets the first-byte allowance instead, in both (`routingAllowance` in
  `lib/team/currentModelRouting.ts`), and the composer waits for the routing answer for up to four minutes
  (`ROUTING_WAIT_MS`). A caller's own signal (Stop, a wall-clock deadline) still ends a request while it waits.
- **Capacity.** The context window is the smaller of the agent setting and what the model or server reports
  (`contextLimit` in `lib/models/provider.ts`, `lib/models/localWindow*.ts` for local servers); reasoning levels in
  `lib/models/reasoning*.ts`. Discovery before a run (`modelContext` in `lib/models/modelContext.ts`) reads a llama.cpp
  server's `/props` for the chat template (system messages first, what thinking the template takes), the window and
  image input. A router's `/props` has none of them, so the model's own `/props?model=<ID>` is read, which a sleeping
  model answers without loading; a model the router does not answer for there keeps what the router and the list say,
  and learns the message order from the server's rejection (`leadingSystemEndpoints` in `lib/models/provider.ts`).
  A model the router has not started (listed as unloaded or loading) is not asked: the question would make the router
  load it. Its window is the `--ctx-size` of the launch arguments the list names, else the one it last reported
  (`listedContext` in `lib/models/modelAvailability.ts`, `fromFacts`). Where a list names both the window a model
  runs with and a larger one it was trained for, the one it runs with is the limit.
- **Local models.** `lib/models/localModels.ts` manages the bundled llama.cpp server: model files, launch, the server
  context window (the local connection's setting overrides the agent setting), restore at start.
  `lib/models/serverProcess.ts` says whether a server process the app started still exists, and ends one and
  confirms that it is gone; the chat model's server and the decision model's (`lib/review/jevLocalServer.ts`) both
  stop through it, and neither forgets a process that has not ended. The decision server's state says what a row in
  Local models shows, including why a start or a stop failed and for which model; `lib/client/decisionModelRow.ts`
  turns that state into the row's control and reason. `lib/models/llamaRefusal.ts` picks the cause out of what
  llama-server prints when it refuses a model, and says before a download whether the installed build knows the
  model's type. `lib/models/nativeRuntime.ts` and
  `lib/models/vllm*.ts` cover other local runtimes; `lib/models/modelFit.ts` estimates memory.
  `lib/models/modelLibrary.ts` downloads models from Hugging Face into a staging folder and moves a complete one to
  its place; `lib/models/modelTransfer.ts` transfers one file, continues it after an interruption and checks its digest.

## 9. The security perimeter

Default deny; these modules may be moved, but changing what they allow needs the owner's sign-off:

| Module | Guards |
|---|---|
| `lib/security/httpPerimeter.ts` (via `proxy.ts`) | Only the app's own loopback origin and session reach pages and APIs |
| `lib/security/commandSafety.ts`, `lib/security/powershellChains.ts` | Which commands run without asking, and which always ask |
| `lib/tools/toolApprovals.ts`, `lib/tools/toolApprovalPolicy.ts` | Approval requests and their scope |
| `liesBelow` in `lib/tools/workspace.ts` | The command review's look at the disk: whether a place a cleanup names by its full path lies below the working folder, no name on the way leading out |
| `lib/security/secretStore.ts`, `lib/security/credentials.ts` | Keys encrypted at rest, never shown to models or logs |
| `lib/tools/untrustedContent.ts` | After Google content, or outside text in a scheduled run, calls that run a command or reach a new address ask first |
| `lib/tools/taskCommands.ts` | What is kept with a command the user allowed a scheduled task: the files it names and their fingerprints |
| `lib/integrations/browserPolicy.ts`, `electron/browser-policy.js` | Requests a page may send to external sites; no secrets typed there |
| `lib/team/workerPolicy.ts`, `lib/team/codingCapabilities.ts` | What each delegated role may do |
| `lib/tools/toolRegistry.ts` | Each tool's answers to the rules above; a property an entry leaves out is the most restrictive |
| `lib/security/computerAccessPolicy.ts` | The Fixer bot's diagnostic access to this computer |
| `lib/integrations/googleWorkspacePolicy.ts` | Google account data per conversation |

## 10. Code map

`lib/` is grouped by responsibility, one folder per area; `lib/types.ts`, the shared data types, is the only module
in its root. The modules to open first in each area:

| Folder | What it holds | Open first |
|---|---|---|
| `lib/agent/` | The run loop and the life of a run | `runs.ts`, `execution.ts`, `llm.ts`, `runLoopTurn.ts`, `runLoopDispatch.ts`, `runLoopCompletion.ts`, `runLoopHandoff.ts`, `runLoopState.ts`, `runBudget.ts`, `runProgress.ts`, `steering.ts`, `turnRewind.ts`, `continuePrompt.ts`, `runRecovery.ts` |
| `lib/harness/` | The pure rules of the harness (section 6) | `contract.ts`, `checks.ts`, `completion.ts`, `codingDeadEnd.ts`, `tokenBudget.ts`, `arguments.ts` |
| `lib/review/` | Verification of the contract's checks, and the reviewer Jev | `taskContractTools.ts`, `verification.ts`, `artifactVerification.ts`, `artifactRegistry.ts`, `codingVerification.ts`, `projectChecks.ts`, `browserAcceptance.ts`, `finalReviewEvidence.ts`; `typesafe.ts`, `jev*.ts`, `review*.ts`, `researchChecks.ts`; `experienceBook.ts` (what the recorded runs came to and met, [EXPERIENCE-BOOK.md](EXPERIENCE-BOOK.md)); `selfAdjust.ts` (what the app changes by itself from it, and takes back, [SELF-ADJUSTMENT.md](SELF-ADJUSTMENT.md)) |
| `lib/team/` | Bots, routing, delegation, coding orchestration, the task ledger, schedules | `bots.ts`, `defaultBots.ts` (generated), `teamCard.ts`, `botRouting.ts`, `taskRouting.ts`, `delegation.ts`, `delegationWidth.ts`, `teamBoard.ts`, `workerPolicy.ts`, `handoffContext.ts`, `coding*.ts`, `taskCoordinator.ts`, `scheduledTasks.ts`, `cronSchedule.ts` |
| `lib/tools/` | The tool catalog, execution, approvals and the general tools | `tools.ts`, `toolRegistry.ts`, `toolExecutionPolicy.ts`, `toolMetadata.ts`, `toolApprovals.ts`, `toolApprovalPolicy.ts`, `toolOperations.ts`, `onDemandTools.ts`, `untrustedContent.ts`, `taskCommands.ts`, `workspace.ts`, `backgroundCommands.ts`, `pageFetch.ts`, `search.ts`, `xSearch.ts`, `imageGeneration.ts`, `skills.ts` |
| `lib/prompt/` | What is sent to the model: prompt text, history assembly, attachments | `prompts.ts`, `promptHead.ts`, `runContext.ts`, `assembly.ts` (history assembly, compaction), `contextPolicy.ts`, `runEvidenceContext.ts`, `responseLanguage.ts` |
| `lib/models/` | Model connections, providers and local runtimes | `provider.ts`, `providerProtocol.ts`, `providerRetry.ts`, `anthropicChat.ts`, `ollamaChat.ts`, `connections.ts`, `modelDiscovery.ts`, `modelAvailability.ts`, `modelCatalog.ts`, `localModels.ts`, `localWindow*.ts`, `nativeRuntime.ts`, `vllm*.ts`, `modelFit.ts`, `reasoning*.ts`, `tailscale.ts` |
| `lib/memory/` | What the agent remembers between runs | `agentMemory.ts`, `memoryRecall.ts`, `learning.ts`, `learnedProcedures.ts`, `runLearning.ts`, `projectKnowledge.ts` |
| `lib/integrations/` | The built-in browser, the user's Chrome, Google Workspace, MCP, Telegram, screen sharing, speech, the portable Fixer | `browserTool.ts`, `browserSchema.ts`, `browserPolicy.ts`, `chromeTab.ts`, `googleWorkspace*.ts`, `mcp*.ts`, `telegram*.ts`, `obsidian.ts`, `sharedScreen.ts`, `speech*.ts`, `transcribe.ts`, `portable*.ts` |
| `lib/storage/` | Persistence: the database, schemas, backups, settings, receipts | `db.ts`, `taskSchema.ts`, `dbBackup.ts`, `deletionOutbox.ts`, `undoableDelete.ts`, `harnessSettings.ts`, `uiPreferences.ts`, `receipts.ts`, `runExport.ts` |
| `lib/security/` | The perimeter: what may run, be reached or be read (section 9) | `httpPerimeter.ts` (called by `proxy.ts`), `commandSafety.ts`, `powershellChains.ts`, `commandEnvironment.ts`, `secretStore.ts`, `credentials.ts`, `computerAccessPolicy.ts` |
| `lib/platform/` | Low-level helpers: logging, limits, processes, files | `log.ts`, `limits.ts`, `processOwner.ts`, `windowsJob.ts`, `replaceFile.ts`, `removeTree.ts`, `sse.ts` |
| `lib/client/` | Modules the UI imports: view state, presentation, the client side of the chat protocol | `conversationClient.ts`, `chatView.ts`, `chatTurns.ts`, `settingsDraft.ts`, `featureGuide.ts` (generated) |

Outside `lib/`:

| Area | Modules |
|---|---|
| Desktop shell | `electron/main.js` (startup, server, windows), `browser-sessions.js`, `browser-page.js`, `browser-policy.js` (built-in browser), `html-verifier.js`, `html-verifier-probe.js`, `browser-acceptance-contract.js` (browser checks), `chrome-tab-bridge.js` (the user's Chrome), `screen-sharing.js`, `spectre-supervisor.js`, `portable-*.js` |
| UI | `app/page.tsx` (the chat screen), `app/*Settings.tsx` (Settings sections), `app/LocalModelsPage.tsx` and `RunningModelCard.tsx`, `app/RunReceiptView.tsx` (Run details), `app/ScreenShare.tsx`, `app/portable/` |
| API | `app/api/<name>/route.ts`, one folder per resource (`chat`, `conversations`, `runs`, `bots`, `local-models`, …) |
| Tests and scripts | `tests/*.test.mjs` with `tests/helpers.mjs` (fake provider, temp workspaces); `scripts/test.mjs` (runner), `agent-benchmark.mjs`, `ui-checks.mjs`, `release.mjs`, `architecture-metrics.mjs` |

The folders are a map, not layers: areas import each other, and most of `lib/` is one import cycle when type-only
imports are counted (section 13). Two rules do hold. `lib/harness/` imports no runtime code from another area: its
only imports from outside are one type and the browser-check contract it shares with the Electron verifier
(`electron/browser-acceptance-contract.js`). And a security-sensitive module keeps its rule wherever it lives
(section 9): `workerPolicy` is in `lib/team/`, `toolApprovals`, `toolApprovalPolicy` and `untrustedContent` in
`lib/tools/`, `browserPolicy` and `googleWorkspacePolicy` in `lib/integrations/`. What each tool answers to those rules
is its entry in `lib/tools/toolRegistry.ts`.

## 11. Recipes

**Add a tool**
1. `lib/tools/tools.ts`: a `define()` entry in `tools[]` and a `case` in `performTool`; filter it in `availableTools` if it
   depends on configuration.
2. `lib/tools/toolRegistry.ts`: an entry with its group and stage label, and each less restrictive answer the tool
   earns, with the reason beside it when it is not obvious. What an entry leaves out is the most restrictive answer: an `unknown` effect (tracked as a workspace operation, invalidates
   verification), Ask mode asks first, no "Stop asking", no worker role, not the coding coordinator, refused for a bot
   with computer access, its result is outside text, it runs code, and a turn that called it cannot be taken back.
   Parity tests
   (`tests/tool-execution-policy.test.mjs`, `tests/bot-tools.test.mjs`) fail when a catalog tool has no entry.
3. A rarely used tool belongs in an on-demand group (`lib/tools/onDemandTools.ts`): every definition is part of the prompt
   head, so a new tool changes the cached prefix and costs context on every request. Bots with an explicit tool list
   do not see a new tool until it is added there. Add prompt guidance in `lib/prompt/prompts.ts` only if the description
   cannot carry it.

**Add a provider protocol**
1. Add the type to `EndpointType` in `lib/models/provider.ts`, headers in `lib/models/providerProtocol.ts`.
2. Write `lib/models/<name>Chat.ts` with a streaming function shaped like `streamAnthropic`, and route to it in `streamTurn`
   (and the one-shot completion next to it).
3. Let `lib/models/connections.ts` and the connection editor in `app/AgentSettings.tsx` accept the type.
An OpenAI-compatible server needs none of this: add it as an `openai` connection.

**Add an API route**
1. `app/api/<name>/route.ts` exporting `GET`/`POST`. The perimeter in `proxy.ts` already covers it; never add an
   exception there.
2. Validate input at the route; keep logic in `lib/` so tests can call it directly.
3. Call it from the UI with `fetch` the way neighbouring components do.

**Add a setting**
1. An agent setting: a field in `HarnessSettings` (`lib/storage/harnessSettings.ts`) with its default and bounds, saved
   through `app/api/agent-settings/route.ts`, shown in `app/AgentSettings.tsx`.
2. A connection setting goes in `config.env` through `lib/models/connections.ts`; a key goes in the secret store, never in
   `config.env`.
3. The settings editor's Save carries the revision its draft started from, and the route refuses it when something the
   draft covers changed elsewhere (`requireSettingsRevision`, `lib/storage/settingsRevision.ts`). A section of Settings
   with its own Save that rewrites the saved configuration or a key wraps that save in `settingsStep` and returns the
   step with its answer; the section passes the answer to `reportSettingsStep` (`lib/client/settingsDraft.ts`), and the
   open editor moves its base along the step (`advanceSettingsBase`), so its own draft stays savable.

## 12. Glossary

- **Run**: one execution of a bot on a task, from the user message to the receipt (`lib/agent/runs.ts`).
- **Round**: one model request and the tool calls it makes. **Turn**: the user message and everything the run does
  for it.
- **Bot**: a persona with a model, tools and teammates. **Coordinator**: the bot that owns a task and its contract.
  **Worker**: a child run doing part of it (coding worker, consultant, specialist).
- **Handoff**: passing the whole task to another bot. **Consultation**: a read-only delegated question.
  **Specialist**: a delegated teammate that creates assigned files.
- **Contract**: the user's request as requirements and checks. **Requirement**: one thing the user asked for.
  **Check**: one machine-verifiable test of a requirement. **Verification**: running the active checks
  (`verify_task`). **Deliverable**: a file the task produces or a check names.
- **Receipt**: the recorded summary of a run: changes, checks, failures, usage.
- **Jev**: the optional external reviewer (section 6). **Spectre**: passive run diagnostics in Run details, plus an
  independent observer process that records stalls; it never stops or replays work.
- **Prompt head**: the system prompt, persona and tool catalog at the start of every request; byte-stable.

## 13. Known structural debt

Measured by `scripts/architecture-metrics.mjs`; `tests/architecture-budget.test.mjs` keeps every metric from getting
worse than [`scripts/architecture-baseline.json`](../scripts/architecture-baseline.json).

- **Long functions.** `runChatWithAccounts` (`lib/agent/llm.ts`) runs to hundreds of lines, and so does `performTool`
  (`lib/tools/tools.ts`), one `case` per tool; `app/page.tsx` holds a very large component.
- **Tool names in evidence rules.** The rules that decide what a tool may do read its entry in
  `lib/tools/toolRegistry.ts`. Some modules that read results still name the tools whose results they parse
  (`lib/agent/runProgress.ts`, `lib/review/reviewRecovery.ts`, `lib/memory/learning.ts`, …); the metric counts them.
- **SQL everywhere.** About 85 modules outside `lib/storage/db.ts` run SQL; some create tables lazily.
- **One large import cycle** (about 160 modules counting type-only imports), with dynamic imports used to break
  initialization cycles.
- **Room left is asked two ways.** How a run ends is set by `closeRun`, `closeForLimit` and `endRun`
  (`lib/agent/runLoopState.ts`). Whether it may go on is `roomForAnotherRound` (a round, time, and a request besides
  the closing one) where a blocked answer is reported back, and `roundAndTimeLeft` (no request check) where a
  handoff reply is repaired, a review finding is sent back and a queued message is taken up: those rely on the next
  round becoming the closing turn when the requests are spent. The recovery predicates in `lib/agent/runLoopTurn.ts`
  keep their own gates.
- **Decisions that read a sentence.** A few modules recognise a state by text another module wrote: why the
  previous run ended (`lib/agent/llm.ts`, `lib/team/codingOrchestrationState.ts`, `lib/agent/answerRevision.ts`),
  a worker model that did not answer (`workerModelUnavailable` in `lib/team/codingOrchestration.ts`), parts of a
  browser result (`lib/agent/runProgress.ts`, `lib/prompt/runEvidenceContext.ts`) and replies of the Electron
  main process (`lib/integrations/browserTool.ts`). The plan: a stored cause or a code beside each sentence, as
  `needsCheck` and `lib/team/codingReviewReasons.ts` already do for theirs.
- **Names from before the contract.** One role is called owner, coordinator, orchestrator, main bot and parent;
  "handoff" also names a dispatch to the coding worker and its return (the glossary's word for the return is
  handback); and the older words acceptance and criteria remain in types, stored fields and some text a model reads
  (`AcceptanceCheck`, `acceptanceCoverage`). [HARNESS.md](HARNESS.md) section 2 maps them. Renaming the text a model
  reads is a prompt change and gets its own commits.

The order of work: splitting the two largest functions into pure decisions and thin adapters
(the `lib/harness/` pattern), a data layer, then automatic CI.

## Scene workflows and working context

The [scene workflow](SCENE-WORKFLOW.md) extends `view_image`, `read_skill` and `mcp_call` through the same admission,
workspace and operation journal paths. `lib/tools/onDemandTools.ts` recognizes user requests, `lib/tools/sceneSkills.ts`
contains the packaged guides and `lib/integrations/sceneWorkflow.ts` runs the fixed editor steps. A server schema
cache belongs to a single live MCP client. Listing explicitly bypasses it. Scene measurements come from editor
scripts in `sceneScripts.ts` and `sceneGeometry.ts`. The optional Unreal editor module lives in `extras/RelayViewport`.
For drawing-based measurements, `sceneReference.ts` validates the independent source and computes the scan geometry.
The host retains the first reference lock in tool history, compares observations with the pinned dimensions and
revalidates the saved bytes. The Blender and Unreal guides also expose private Python and Node helpers for
parametric construction, static export, incremental map synchronization and verification after reopening.
They run separately from the live MCP connection under ordinary command authorization.
The [3D Director](../skills/relay-blender/STUDIO.md) accepts a versioned proposal as data. The caller supplies
the editor locations separately. In Blender, `vision.py` registers plan or photo landmarks, `seating.py` and
`placement.py` constrain the layout and `director.py` builds and reopens the editable scene. It reads each
saved camera pose, horizontal field of view and frame size into `measure.json` in export coordinates.
`cycles_preview.py` selects the compute backend per process. `studio.cjs` checks the camera order, first
camera against the static export, source hashes and rendered PNG dimensions. Its `blender.json` maps each
frame to a `view-<camera ID>.json` receipt binding the saved scene and manifest to the camera, render hash
and any fitted photo hash. Unreal sync, readback and game probes are separate optional stages.
The optional Blender helper `projection.py` uses mesh triangles and first ray hits to measure visible
image bounds for selected object prefixes.

The [photo command](../skills/relay-blender/PHOTO.md) runs separately through the regular command
approval path. The launcher selects the bundled Node runtime or the source modules in `scripts/photo-*.mjs`.
A temporary profile resolves a single authorized local connection and reads the saved context and output budgets.
The optional second photo and the selected rasterized PDF sheet go to the planner on that connection.
A bounded PDF.js worker renders the sheet locally. Numeric dimensions are provided separately as validated
chains. Only their IDs, lengths and totals reach the planner. The room builder supports measured spans,
repeated furniture, mounting, support relationships and lighting. It records inferred positions and supplied
chain IDs separately. The primary photo defines the first camera.
The optional [local vision installation](PHOTO-VISION.md) adds two-view measurement. The host chooses
an isolated Python environment. The worker receives bounded, oriented images over stdin, extracts
lines and object contours, estimates relative inverse depth and verifies correspondences geometrically.
The model sees the results as data. A Blender probe measures the actual visible mesh surfaces and mask
overlaps before each render. A robust fit uses the first camera's 3D ray hits and second-image points,
with a separate set of points reserved for validation. A successful registration adds a second camera
to the scene. The model reviews both photo-render pairs. Without registration, review uses two orbits
alongside the primary pair. A verified second view cannot disappear from an accepted revision.
The result records any camera-only wall cutaway and both matched renders separately.
The photo adapter appends one bounded detail sheet to eligible calls on the verified route. During review
the two columns use identical crop coordinates, preserving placement errors. Region selection uses
inventory, contour and pixel evidence, including partially matching objects from earlier rounds.
The inventory comes from `view_image` with `scene_extract`. Photo extraction can use up to 32,768 output tokens
subject to the global setting, available context, reviewer override and provider limits. The same model proposes
data-only surface contours, depth and materials. Fixed Blender modules build and reopen each immutable revision.
A regularized fit adjusts reciprocal depth along compatible shared edges without moving the image contours.
It preserves the proposed planes separately from the geometry receipt. Some occlusions may resemble joints.
The same model receives first-hit bounds, remaining gaps and a local comparison of color and edges.
Only matched views are scored. The revision filter rejects
lost features, worse overall alignment, new residual gaps and large regressions against the original pixels.
Correcting a physical contact can move a box slightly across the overlap threshold. Repeated pieces keep
their shared depth estimates. For isolated floor objects the builder fits the projected mesh extrema to
the observed footprint within travel and collision limits. The reopened scene audit tests intersections
across different furniture types, including table tops and chair backs.

`scripts/photo-proposals.mjs` requests one to three independent drafts from the same authorized
planner. Each receives the same fixed inventory and source inputs. Later calls never receive
earlier answers. Each viable draft has its own immutable build and matched preview. The ranker
prefers a registered alternate view, then a cutaway, then a single view. Within each group it
weights mean color and edge agreement at 50%, projected box overlap at 25%, contour overlap at
15% and visible inventory coverage at 10%. Without three confident masks the box term also
carries the contour weight. Build, contact and remaining seam issues cost up to 25 percentage
points. Equal scores retain the earlier candidate. This heuristic does not certify geometric accuracy.

The winning draft can undergo two guarded trials before review. `photo_room_fit.py` estimates
a level front-facing camera from room lines and independently masked floor contacts when
dimension chains and a registered pair are unavailable. For an unmeasured exterior, two distinct
horizontal line families and separated verticals can support a bounded perspective trial.
The solver assumes perpendicular building axes and rejects ambiguous intersections or a new
horizon that would put ground vertices behind the camera. `photo_preflight.py` projects actual mesh
vertices, solves bounded depth and lateral offsets for isolated floor furniture, and tests
truncation, first hits, support and clearance before rendering the trial. A new render must
pass the existing revision checks to replace the baseline. Accepted flags carry through subsequent
builds, including material balancing. The original model draft stays byte-identical in v0.
The [batch runner](PHOTO-BATCH.md) pins a set of held-out photographs, the software and the
selected local route before launching any trials. Archived runs never request fresh plans.

For [plan-only experiments](SCENE-WORKFLOW.md#design-from-a-floor-plan-alone), `scripts/scene-plan.mjs`
uses the native PDF attachment reader and `executeRun` in a fresh benchmark profile. A single
local model receives the drawing and writes into its workspace. The runner records tool results,
usage and completion status. It does not enter the photograph reconstruction pipeline.

For exterior drafts, `photo_exterior.py` combines the referenced observations with the planner's
surface kinds. One sash and a bank of independent openings have different semantics. The latter
requires an explicit declaration or an unambiguous multi-storey span on a labelled building face.
`photo_glazing.py` builds recessed frames with wall visible between them. The wall behind a
frame remains solid. `photo_envelope.py` creates thatch, brick, masonry and gravel in the local
surface plane. `photo_outdoors.py` supplies atmospheric lighting, mouldings, reflective water
and short supports. `photo_context.py` distinguishes leafy and bare trees and overhanging branches.
The source observations remain read-only. Source photos never enter the Blender shaders.
The geometry receipt records inferred finishes, regularized openings, local contour reversals
and estimated roof contacts under `fit.exterior`. These inferred details are hypotheses.
When fitting upright exterior faces against an explicit ground plane, `photo_fit.py` checks
which side of the projected edge the wall occupies and whether steep edges are consistent
with ground depth. This separates vertical occlusions from supported lower edges. Accepted
ground contacts preserve the upright face's zero vertical depth gradient.

`scripts/photo-revisions.mjs` keeps a separate immutable candidate for each review. A failed
local edit can trigger up to two partial rebuilds that restore changed dependencies along both versions
of the support, attachment and prototype graph. The original checks run again on the resulting
geometry and renders. The probe's first-hit label grid identifies changed objects covering a lost
feature, including room walls. It also checks the previous foreground mesh when a newly visible
surface extends beyond its observed bounds. Mesh labels are resolved separately in each build. This grid stays
local. A response cut off at the output limit is discarded and the next review requests a small
independent set of edits. Eight reviews are allowed by default, up to twelve by configuration. Unchanged
output, stalled progress and the final render reserve can end the loop early. The selected room may
then receive a separate constrained furniture fit that combines visible projected extrema,
shared size estimates, possible cardinal turns and a collision veto. Reliable silhouette profiles can
distinguish opposite fronts. Ambiguous choices are marked. Exterior trials instead test whether a
structural surface obscures a confidently observed child opening. The solver preserves the projected
contours, pinned planes and shared seam depths and the normal assessment evaluates the actual render.
The host chooses trials and
checks the source and draft hashes. The planner cannot select a trial by adding keys to its draft.
The [offline benchmark](PHOTO-BENCHMARK.md) verifies archived runs and keeps held-out inputs
separate from development cases. Offline replays do not count as new model calls.

If time permits, the pipeline also evaluates a new build from the selected draft with a bounded exposure
and constant RGB multipliers per material. The renderer records a first-hit material map in a normalized
256 by 256 grid. The local comparison excludes ambiguous boundaries, deep shadows and saturated highlights.
Only numeric adjustments reach Blender. The candidate must preserve the layout, visibility and physical
checks and improve color error without excessive edge or local regressions. The initial version remains
available. See `balance.json` for the decision and `result.json` for the selected folder.
The room builder can size a shelf from its supported items. It also checks entire chair rows
for cumulative spacing errors and tries bounded alternative positions for lamps that collide
with seats. These are geometric adjustments made before the saved scene is checked.
The offline `rebuildSelected` function is for regression testing. It checks the hashes of a
completed run's selected proposal and inventory, then uses the current builder and the same
source photograph without contacting a model. A replay has a separate receipt and no connection ID.

An optional wall-clock budget reserves time for
final rendering by limiting review calls and candidate builds. It never interrupts the essential first build.
No reference marks or Python generated by the model are required. The report can still flag missing geometry
or a poor match. The temporary input copy is removed when the command exits normally or handles an error.
The optional RealityScan guide and four local helpers are copied by `scripts/bundle.mjs` into the standalone
server's private skills directory. `read_skill` accepts exact filenames and returns the helper path for normal
`run_command` execution. Reading the guide causes no installation, process launch or workspace mutation.

`workingInputBudget` in `lib/prompt/assembly.ts` applies a soft history budget to ordinary planning and restoration.
The model's physical input and reply limits remain in the request window. Indispensable current evidence may
exceed this history target. See [HARNESS.md](HARNESS.md) for proof requirements.

For [photo reconstruction](SCENE-WORKFLOW.md#visual-evidence), `view_image` runs tool-free image calls on the
active image-capable endpoint by default. An operator can select a saved, single-address local reviewer via
`lib/review/sceneReviewer.ts` within the task budget. Extraction returns structured observations. Configured
paired reviews and PIE diagnostics also withhold their images from the planner.

`sceneExtraction.ts` validates up to 48 unverified instances per plan or photograph and assigns IDs.
Only drawings can carry metric dimensions. In `scenePreservation.ts`, `photoHistory` reads completed
`view_image` receipts in this run and keeps the first inventory and latest accepted match per photo hash.
For an inventoried pair, `tools.ts` combines the overall `sceneCritique.ts` verdict with independent matches
in groups of ten from the same reviewer. `sceneLayout.ts` checks ID coverage, relative order, placement,
proportions, finishes and detail loss per instance. On a changed render, `sceneAppearance.ts` compares
local edges and color against the original and the hash-checked accepted render. These checks can flag
regressions but cannot prove the measurements.

For `scene-fidelity`, `verification.ts` requires the latest comparison for every extracted or paired photo,
distinct current renders and a passing preservation result for each inventory. A later extraction reopens
that source. Optional `sceneView.ts` bindings revalidate the camera receipt, Blender file and any manifest.
Linked views of the same scene must agree on revision and file hashes. The first PIE frame has a separate
framing check. A missing verdict leaves the relevant check open.
An explicit user instruction to defer Unreal pauses the automatic game checks. The user can restore them
by requesting a walkthrough again. See [HARNESS.md](HARNESS.md#scene-evidence) for the scope of this change.
`lib/harness/planCadence.ts` asks the owner to refresh a stale plan after successful tool batches. Only an
explicit plan update changes the saved steps. A new gain in plan progress never settles an uncertain operation.

For large Unreal discovery results and recognized Poly Haven asset catalogs, `lib/integrations/sceneCatalog.ts`
projects an index with a recall handle.
The observation archive keeps complete schemas. Ordinary method results, errors and explicit full-history
restoration retain the original data. Use `describe_tools` for selected methods.
