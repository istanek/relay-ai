# Relay AI architecture diagram

This diagram shows the **4.0.0** Windows refresh of 2 January 2027.

![Relay AI agent system architecture](relay-ai-architecture-2027-01.svg)

## What changed in 4.0.0

- The desktop and Telegram share team selection and progress reporting. Paired chats can
  receive questions, approval requests, rich replies and generated files.
- Agents can edit existing schedules. A task created through Telegram keeps its approval
  channel on later runs. [Workspace permissions](../GOOGLE-WORKSPACE.md) separate reading,
  writing and deletion. Only saved, bounded cleanup rules allow unattended deletions.
- An agent can read public posts through the X API. Each agent has independent switches for
  routing, assistance and final answer checks under the shared Jev configuration.

- [3D scenes](../SCENE-WORKFLOW.md) connect references, editor actions and measured previews.
  The bundled helpers support Blender, Unreal Engine and optional RealityScan workflows.
- [Service delivery checks](../HARNESS.md) compare outgoing text with the task before dispatch.
  The run keeps a reserve for completion. Continue can recover successful service inputs from
  matched calls and results in earlier attempts of the same task.

## Reading guide

- Boxes inside the dashed desktop boundary are logical components of the app. The Electron main process hosts the
  backend; this is not a separate-backend design. The boundary reaches around **Experience** at the lower right,
  which is part of the app.
- **Green boxes** mark what was added since release 3.7.0 (26 December 2026). They are the larger
  additions, not a complete list of changes.
- **[Telegram](../TELEGRAM.md).** Each saved agent can pair a private bot in its editor. Relay keeps each
  account, cursor, conversation and model choice separate. A local model can start on the next prompt.
  The normal chat route admits a confirmed choice. A team card tracks the coordinator,
  worker and other participants. Only the paired account can answer a one-time approval
  for its own request or an associated scheduled run. Standing permissions stay on the desktop.
- **Questions.** An interactive agent can pause and offer choices. The desktop and paired Telegram chat
  share a single pending question for that task. The first answer resumes the task and its clock.
- **Hybrid agents.** A local owner can request read-only advice from a second model on another connection.
  A separate option allows independent checks on that connection. Both choices start off.
- **Teammate instructions.** A preview leaves the profile alone. An edit checks the saved version
  against the earlier read before updating the profile.
- **Desktop.** Since 3.7.0 the model picker groups results by connection, the agent cards are searchable and the
  sidebar highlights the active chat. The interface is that of release 3.3.0, which redesigned it; since 3.5.0 the work of a bot is one line
  in the chat that can be opened, and since 3.6.0 **Agents** opens a page of all agents with their settings. The Team
  view is a map of the task's runs, grouped by task or by agent, that follows each handoff of a task's ownership. It
  stays closed until the user opens it or turns on the choice at its foot, and **Session** stands beside the chat
  while the side panel is closed. A chat opened again shows the picture or document its last run left on **Files** in
  that place, until it is closed.
- **Inference admission** is a harness mechanism. Connections to one server on this computer share one active model
  request unless the connection is set to serve more, and each model of a llama.cpp router has a lane of its own.
  Cloud connections are not limited by this default. A chat's request goes before a waiting request of scheduled
  work.
- **Run context** is what a run is told about itself and its team before its first request: its model, window and
  time, and for the bot that delegates its teammates' models and which of them wait for the same model. The app's
  own records of a run (recovery, Jev's review, what was learned) reach the model as notes, not as calls it made.
- **Delegation.** A coding worker implements and hands back; a specialist writes only its assigned files; a
  consultation reads and reports, and runs commands for one task when the owner of the task allows it. Three work
  at once, more only on a connection set to serve them, and specialists with files of their own write at the same
  time. Teammates of one task read each other's notes on the team board. The names are roles, not participants of
  every task, and the original request stays authoritative through delegation.
- **Readers of a teammate** are the second level. A specialist or a consultation whose task allows it gives parts
  of it to up to three readers of its own. They only read, each opens at most ten pages, and none of them
  delegates, so a task's tree is two levels deep at most. Every run of the tree draws on the task's one request
  allowance.
- **While teammates work** the owner can answer the user and is told how each teammate stands, and one teammate can
  be stopped, by the user or by the owner, while the others go on. A specialist, a consultation or one of their
  readers that gives no sign of life is stopped by the app itself, after fifteen minutes of silence between steps
  or forty-five inside one, and its task goes back to the owner as stalled; a coding worker is not watched this
  way. Nothing is given to another teammate by itself.
- **Implement, inspect, verify, deliver** is the coding path. Verification requires a current inspection of the
  source, failed checks feed the repair, and Stop, approvals, budgets and the no-progress guard stay in force. The
  contract's requirements are fixed; its checks can be revised with a stated reason. The diagram does not promise
  that every task completes.
- **The contract and the request.** For requested file comparisons, the owner plans the checks before
  proposing the output. Each revision names the requirement to cover or the check to replace and gives
  a reason. Where independent evidence is needed, a separate request uses the original user instructions
  and current inputs without the draft. Relay compares the results locally and rechecks file versions.
  A late expectation needs fresh evidence against the inputs. Unsupported claims can be withdrawn.
- **Project memory and long tasks.** A named project limits which stored notes and earlier conversations
  can supply facts. A checkpoint keeps track of requested files and progress through a reading sequence
  when the model context gets shorter. Unchanged evidence limits repeat attempts.
- **Commands in Auto mode.** Auto mode runs commands and still asks before a recursive deletion that reaches
  outside the working folder. Since 3.4.0 it asks in three more cases: a step up (`..`) in the middle or at
  the end of a path, a place outside the folder right after a comma, a semicolon, a pipe, `&`, an opening brace or
  a parameter's colon, and PowerShell's `${env:TEMP}`. A command that is nothing but changes of folder and
  deletions, written in plain words with full paths below the working folder, runs without a card when the disk
  agrees: every place is walked name by name from the working folder's real path, and no link on the way may lead
  out of the folder or back to it. Such a cleanup can also be among the commands allowed for a scheduled task. It
  is the one place where this review was loosened, on the owner's decisions of 2026-12-20 and 2026-12-21. The
  review reads the command's text, with that one look at the disk, and is no containment.
- **Where nobody answers.** Whoever starts the app where nobody will answer a card says so
  with `AGENT_NOBODY_ANSWERS=1` in its environment. What would raise an approval card is then refused at once:
  nothing is executed, the model is told why, with the reason of the rule that asked and what it matched, and the
  run goes on. A schedule and a handoff are answered that nobody is there to confirm them, and a browser request is
  not sent. An action that outside content holds ends the run instead, as a rejected card does; a consultation or a
  specialist that such content alone holds is refused as before, and no run ends. Without the variable every card
  waits as before, 24 hours, in a scheduled run 15 minutes, and with it nothing runs that did not run before.
- **Work without the user** has a pause, **Stop everything** and an hourly limit of model requests. One channel
  says that something waits for the user. A scheduled run that stopped continues once by itself only where the user
  turned that on.
- **A chat the app itself cut off.** Since 3.6.0 a chat whose run ended because the app was closed or died goes
  on by itself at the next start, as if the user had pressed **Continue**: from the saved work, with the permissions of
  the chat, one chat after another, and with a model on this computer only once it is loaded. It does not go on after
  Stop, after a day, after an action whose outcome is unknown, while a message of the user waits undelivered, while
  work without the user is paused, or when the app died a second time in the same task. It is on unless the user
  switches it off. Scheduled tasks keep a switch of their own, which is off by default.
- **Scheduled tasks** run without the user. Calls to an MCP server do not wait for an answer in Auto mode; commands
  do not wait either where the user turned that on for the task. A task can have one condition: it runs only when a
  folder of its workspace changed, only when the text of a public web page changed, or only when new mail arrived
  that matches a Gmail search. For the last one the scheduler asks Gmail itself, without a model and without a run,
  and reads message identifiers only. Every run starts in a chat of its own, unless the task continues in one chat;
  such a task can tell the user that its goal is reached. A bot can open a new chat that starts at once and can
  schedule a follow-up into its own chat, each once the user confirms it on a card. A repeating task can tell each
  run the beginning of what its last run reported, as data and not as instructions. A scheduled run that has read
  outside content waits before commands and installs, or ends at that action where the app was started with
  `AGENT_NOBODY_ANSWERS=1`; the user can allow single commands for one task, each bound to the files it names, and
  the list is held once such a run writes a script.
- **Reasoning control** bounds thinking at Low and Medium on a server that cannot cap it itself. It bounds time, not
  difficulty. The app lowers a model's depth by one step when that model keeps spending whole answers on thinking
  (see Experience). A model that thinks although asked not to is asked for the least thinking from then on. A run's
  own request with thinking switched off is watched too: when the server thinks all the same, the request is ended
  at its first thought and asked once more with the lowest effort beside the switch, as long as the task has three
  requests left. That lowest effort shortens such a thought and does not bound it, so a request
  with thinking switched off is ended once it has thought for 2,048 tokens with nothing said or called, and the
  agent is asked for one small step. A request that has no step after it is read to its end, since it may still
  answer.
- **Experience** is what the app counts about its own runs and what it changes by them. The experience book counts
  how runs ended and which guards they met, by model, bot and tool. Two things change by themselves: a model's
  thinking depth, apart for its own tasks and for its work as a teammate, and the agent's notes, of which those
  that repeat another or that no run was given are set aside. Every such change is reported, can be undone, and one
  switch in Settings turns all of them off. A note that a run's evidence retires is set aside too, and a task with
  a team may leave one lesson about staffing. The change of thinking counts only the runs since the app became its
  present version. While that switch is on, the request at which a guard acted on the response (a response that
  spent its limit on thinking or was cut off at it, an answer given while the task was not finished) is kept as a
  file in the profile: the newest forty, thirty days at most, gone with its chat, and none for a chat with Google
  sources. A lesson is kept with the situation it applies to, and the lesson check is not shown what a fetched
  page, a search or an MCP server returned, nor a recall of it; a page read with the built-in browser is still kept
  as an observation. Where the user turned it on, the daily upkeep asks the bot's own model whether two notes say
  the same and makes one note of them: the one request the app sends to a model by itself, with no run and nobody
  asking, counted toward the hourly limit of work without the user. Nothing here changes permissions, approvals or
  limits.
- **Tools and outside content.** What comes from outside (a web page, search results, an MCP result) is marked
  where it enters. For a scheduled run it also counts when an earlier run of its chat read it, or was handed a
  memory excerpt of a run that had read it; a run nobody watches is itself handed only excerpts that cannot repeat
  outside text. Where the app was started with `AGENT_NOBODY_ANSWERS=1`, a scheduled run ends at the first command
  or install that is held after outside content, also when it was only handed an earlier run's words about such
  content: its task's previous report or an excerpt from the bot's memory.
- **State** includes persisted task evidence and bot memory. Exact input has a bounded share of the context; long
  history stays available through recall. Of a deleted chat only counts are kept: how its runs went and what they
  met on the way, in names the app defines. Every change of a bot's settings leaves a version that can be brought
  back, and a note set aside can be restored.
- **Model layer.** The app sets up llama.cpp by itself on Windows; on macOS it runs a `llama-server` the user
  installed, and on Linux it manages a vLLM server. Beside the chat model's server it runs a second `llama-server`
  for a decision model, where the user chose this computer for Jev and gave no address, or pressed **Run** on the
  model in Local models. With the llama.cpp the app installed for an NVIDIA GPU it asks the GPU's free memory before
  each start and gives the model the largest context that fits, 32,768, 16,384 or 8,192 tokens (a decision model
  whose memory was not measured has the largest only). Where the smallest does not fit, it starts nothing by itself,
  and **Run** starts the model all the same, for that one start. A model its connection does not list is refused
  before anything is sent. In the library a model in a subfolder loads, a model split into parts goes by one name,
  GPU memory set aside beside RAM counts in the fit check, and a drafter beside the weights is not a second model.
  A download has no time limit, and one that is interrupted goes on where it stopped. A lost
  connection is made again by itself for about two minutes. After that, after **Pause** and after a restart of the
  app, what has arrived is kept until the user presses **Continue** or **Remove**; nothing continues by itself after
  a restart. The digest is checked over the whole file in any case.
- **A model server that is away.** Since 3.6.0 a run that has done something waits up to ten minutes for a
  server that dropped the connection, restarts or is overloaded, says so in the chat, and sends the same request
  again. An answer that broke off is asked for again, three times at most. What the model had already said is not kept
  as an answer, and no action is repeated. When the app's own `llama-server` ended by itself, the app loads the model
  again for the run that needs it, at most once in half an hour; a model the user stopped stays stopped, and a server
  the app did not start is left alone.
- **Spectre** reads bounded run metadata and exchanges heartbeats with the desktop. The app restarts a failed
  observer, not failed tasks. A diagnosis does not prove progress, and a warning cannot be shown while the desktop
  is frozen.
- **Jev** supplies optional assessments; it does not own tasks or grant permissions. An answer Jev could not decide
  on holds no run, and an answer that rests on pictures alone is not sent to the text-only reviewer. Its questions
  are answered by TypeSafe or, where the user chose that, by a decision model on this computer: a server the user
  runs, or one Relay starts itself when Jev needs it and the GPU has room for it, and stops after ten minutes
  without a question. With a TypeSafe key set, TypeSafe answers when the local one does not, while the run still has
  time for a second answer. A decision model on this computer is waited for by the size of the question, up to 6
  seconds for a check before or during the work and up to 90 seconds for the review of an answer, where TypeSafe has
  2.5 and 30 seconds, and a review is waited for no longer than its run has left. Where the app's own model runs
  with less than 32,768 tokens, a request with a question larger than that room is not sent to it. After a start
  that failed, a question begins no new one for five minutes. Where Jev is answered on this computer and a lesson is
  asked of a model on this computer too, the lesson check waits until no run of its task is at work, and such checks
  then run one after another, so that they are not read on the GPU beside what the task still asks Jev; a check that
  still waits is not made when the task is stopped, when a new request comes in the chat or when the app is closed.
- **Measurement** is scripts outside the app: the agent benchmark with its team suite and with thinking switched
  on, a comparison of two benchmark reports, cases made from the owner's own runs, requests recorded between the
  app and its server and replayed (a request the app kept itself can be replayed too), the report of how each bot
  and model did, and the experience report. Relay also runs as an agent of Harbor on Terminal-Bench 2.0,
  without its window ([how](../TERMINAL-BENCH.md)).

Not shown, although the release has them: the count of how a teammate's delegated tasks ended, which the bot that
delegates reads with its team card; a project's own checks after a coding task; the bound on what a web search
result hands on; the notice in the chat of a run that stopped because nobody answered its approval, and of one that
stopped after outside content; the rule that answers are written for a person; what a bot learns from a run Jev was
undecided about; the engine line of Local models, which says why the newest build is unknown; a handoff to a bot
made during the run, which is checked against the stored team and not the run's snapshot of it; a quit that asks the
app window to close before it stops anything, so that a page with unsaved text ends the quit with nothing stopped; a
folder that a command made under a name it gave as an output, which is not kept as an output; the plan step of Jev,
which is not shown while Jev is off; the advice beside a refusal where nobody answers; what the development
environment step says where it can download no runtime; a command chain that ends with a quote, rewritten for
Windows PowerShell 5.1; the state of a local server that ended while it was read; the benchmark's workers, which are
told that nobody answers, the reliability suite's excepted; the one line that shows a bot's work in the chat; a web
search that DuckDuckGo refused, which is an error and not an empty result; the name `python3`, which a bot is told
where only `python` is missing; Windows PowerShell, which does not look through the installed modules before a
command; and, since 3.6.0, the empty chat that says a local model is loading; the model types the installed
llama.cpp does not know, which are named before a download and after a failed load; a refusal by a network on the way,
which is not reported as a wrong key; and the default time of a run, which is two hours.

Details: [ARCHITECTURE.md](../ARCHITECTURE.md), [HARNESS.md](../HARNESS.md), [AUTONOMY.md](../AUTONOMY.md), [the
experience book](../EXPERIENCE-BOOK.md), [self-adjustment](../SELF-ADJUSTMENT.md), [the team
panel](../TEAM-ACTIVITY-PANEL.md), [run health](../RUN-HEALTH.md), [the agent benchmark](../AGENT-BENCHMARK.md),
[team outcomes](../TEAM-OUTCOMES.md), [Linux](../LINUX-PREVIEW.md) and [macOS](../MACOS-PREVIEW.md).

## Source and checks

The SVG is the editable source. It keeps the 1600 × 1802 layout of 3.7.0 and highlights Telegram,
hybrid consultations, 3D work and verification. The previous drawing is available with
`git show v3.7.0:docs/images/relay-ai-architecture-2026-12.svg`.

The diagram of 5 November 2026 was a generated PNG. It is in the history: `git show
bb3d280:docs/images/relay-ai-architecture-spectre-en.png`. The [architecture overview of
1.0.6](architecture-overview-1.0.6.svg) is kept as history.
