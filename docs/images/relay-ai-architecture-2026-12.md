# Relay AI architecture diagram

Snapshot: **19 December 2026**, release 3.3.0. The labels were checked against the code at commit `a33f9c9`. The
commits after it, up to `a83ed5f2`, repair parts of the redesigned interface, reword texts that name places in it,
narrow which notice of a scheduled task is kept from Jev and reword one refusal of the Calendar tool; each was read
against the labels, and none changes what a label names. The rest change the documents, the guide generated from
them and the version.

![Relay AI agent system architecture](relay-ai-architecture-2026-12.svg)

## Reading guide

- Boxes inside the dashed desktop boundary are logical components of the app. The Electron main process hosts the
  backend; this is not a separate-backend design. The boundary reaches around **Experience** at the lower right,
  which is part of the app.
- **Green boxes** mark what was added since release 3.2.0 (the diagram of 17 December 2026, `main` at `3466fe2`).
  They are the larger additions, not a complete list of changes.
- **Desktop.** The interface was redesigned for this release. The Team view is a map of the task's runs, grouped by
  task or by agent, that follows each handoff of a task's ownership. It stays closed until the user opens it or
  turns on the choice at its foot, and **Session** stands beside the chat while the side panel is closed. A chat
  opened again shows the picture or document its last run left on **Files** in that place, until it is closed.
- **Inference admission** is a harness mechanism. Connections to one server on this computer share one active
  model request unless the connection is set to serve more, and each model of a llama.cpp router has a lane of its
  own. Cloud connections are not limited by this default. A chat's request goes before a waiting request of
  scheduled work.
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
- **While teammates work** the owner can answer the user and is told how each teammate stands, and one teammate
  can be stopped, by the user or by the owner, while the others go on. A specialist, a consultation or one of
  their readers that gives no sign of life is stopped by the app itself, after fifteen minutes of silence between
  steps or forty-five inside one, and its task goes back to the owner as stalled; a coding worker is not watched
  this way. Nothing is given to another teammate by itself.
- **Implement, inspect, verify, deliver** is the coding path. Verification requires a current inspection of the
  source, failed checks feed the repair, and Stop, approvals, budgets and the no-progress guard stay in force. The
  contract's requirements are fixed; its checks can be revised with a stated reason. The diagram does not promise
  that every task completes.
- **Work without the user** has a pause, **Stop everything** and an hourly limit of model requests. One channel
  says that something waits for the user. A scheduled run that stopped continues once by itself only where the
  user turned that on.
- **Scheduled tasks** run without the user. Calls to an MCP server do not wait for an answer in Auto mode;
  commands do not wait either where the user turned that on for the task. A task can have one condition: it runs
  only when a folder of its workspace changed, only when the text of a public web page changed, or only when new
  mail arrived that matches a Gmail search. For the last one the scheduler asks Gmail itself, without a model and
  without a run, and reads message identifiers only. Every run starts in a chat of its own, unless the task
  continues in one chat; such a task can tell the user that its goal is reached. A bot can open a new chat that
  starts at once and can schedule a follow-up into its own chat, each once the user confirms it on a card. A
  repeating task can tell each run the beginning of what its last run reported, as data and not as
  instructions. A scheduled run that has read outside content waits before commands and installs; the user can
  allow single commands for one task, each bound to the files it names, and the list is held once such a run
  writes a script.
- **Reasoning control** bounds thinking at Low and Medium on a server that cannot cap it itself. It bounds time,
  not difficulty. The app lowers a model's depth by one step when that model keeps spending whole answers on
  thinking (see Experience). A model that thinks although asked not to is asked for the least thinking from then
  on, so that the app's own short requests get their answer.
- **Experience** is what the app counts about its own runs and what it changes by them. The experience book counts
  how runs ended and which guards they met, by model, bot and tool. Two things change by themselves: a model's
  thinking depth, apart for its own tasks and for its work as a teammate, and the agent's notes, of which those
  that repeat another or that no run was given are set aside. Every such change is reported, can be undone, and
  one switch in Settings turns all of them off. A note that a run's evidence retires is set aside too, and a task
  with a team may leave one lesson about staffing. The change of thinking counts only the runs since the app
  became its present version. New in this release: while that switch is on, the request at which a guard acted on
  the response (a response that spent its limit on thinking or was cut off at it, an answer given while the task
  was not finished) is kept as a file in the profile: the newest forty, thirty days at most, gone with its chat,
  and none for a chat with Google sources. A lesson is kept with the situation it applies to, and
  the lesson check is not shown what a fetched page, a search or an MCP server returned, nor a recall of it; a
  page read with the built-in browser is still kept as an observation. Where the user turned it on, the daily
  upkeep asks the bot's own model whether two notes say the same and makes one note of them: the one request the
  app sends to a model by itself, with no run and nobody asking, counted toward the hourly limit of work without
  the user. Nothing here
  changes permissions, approvals or limits.
- **Tools and outside content.** What comes from outside (a web page, search results, an MCP result) is marked
  where it enters. For a scheduled run it also counts when an earlier run of its chat read it, or was handed a
  memory excerpt of a run that had read it; a run nobody watches is itself handed only excerpts that cannot repeat
  outside text.
- **State** includes persisted task evidence and bot memory. Exact input has a bounded share of the context; long
  history stays available through recall. Of a deleted chat only counts are kept: how its runs went and what
  they met on the way, in names the app defines. Every
  change of a bot's settings leaves a version that can be brought back, and a note set aside can be restored.
- **Model layer.** The app sets up llama.cpp by itself on Windows; on macOS it runs a `llama-server` the user
  installed, and on Linux it manages a vLLM server. Beside the chat model's server it runs a second
  `llama-server` for a decision model, where the user chose this computer for Jev and gave no address, or
  pressed **Run** on the model in Local models. A model
  its connection does not list is refused before anything is sent. In the library a model in a subfolder loads, a
  model split into parts goes by one name, GPU memory set aside beside RAM counts in the fit check, and a drafter
  beside the weights is not a second model.
- **Spectre** reads bounded run metadata and exchanges heartbeats with the desktop. The app restarts a failed
  observer, not failed tasks. A diagnosis does not prove progress, and a warning cannot be shown while the desktop
  is frozen.
- **Jev** supplies optional assessments; it does not own tasks or grant permissions. An answer Jev could not
  decide on holds no run, and an answer that rests on pictures alone is not sent to the text-only reviewer. Its
  questions are answered by TypeSafe or, where the user chose that, by a decision model on this computer: a
  server the user runs, or one Relay starts itself when Jev needs it and stops after ten minutes without a
  question. With a TypeSafe key set, TypeSafe answers when the local one does not.
- **Measurement** is scripts outside the app: the agent benchmark with its team suite and with thinking switched
  on, a comparison of two benchmark reports, cases made from the owner's own runs, requests recorded between the
  app and its server and replayed (a request the app kept itself can be replayed too), the report of how each bot
  and model did, and the experience report.

Not shown, although the release has them: the count of how a teammate's delegated tasks ended, which the bot that
delegates reads with its team card; a project's own checks after a coding task; the bound on what a web search
result hands on; the notice in the chat of a run that stopped because nobody answered its approval; the rule that
answers are written for a person; what a bot learns from a run Jev was undecided about; and the engine line of
Local models, which says why the newest build is unknown.

Details: [ARCHITECTURE.md](../ARCHITECTURE.md), [HARNESS.md](../HARNESS.md), [AUTONOMY.md](../AUTONOMY.md),
[the experience book](../EXPERIENCE-BOOK.md), [self-adjustment](../SELF-ADJUSTMENT.md),
[the team panel](../TEAM-ACTIVITY-PANEL.md), [run health](../RUN-HEALTH.md),
[the agent benchmark](../AGENT-BENCHMARK.md), [team outcomes](../TEAM-OUTCOMES.md), [Linux](../LINUX-PREVIEW.md)
and [macOS](../MACOS-PREVIEW.md).

## Source and checks

The SVG is the source: text that is edited by hand, with no image generation. This version replaced the diagram
of release 3.2.0 (17 December 2026) in the same file; that one is in the history:
`git show v3.2.0:docs/images/relay-ai-architecture-2026-12.svg`, the one of release 3.1.0 before it:
`git show d33a3c1:docs/images/relay-ai-architecture-2026-12.svg`, and the one of 11 December 2026:
`git show aaac822:docs/images/relay-ai-architecture-2026-12.svg`. What changed with this version:

- The green boxes of the 3.2.0 diagram became ordinary text, and there are seven new ones: the team map, a
  teammate stopped by the app, what is new of scheduled tasks, the decision model Relay runs itself (in Jev's
  panel and in the model layer), outside content counted for a scheduled run, and what is new of experience.
- The picture is 40 taller (1600 by 1554). The harness, the model layer, Jev's panel and Experience grew by that
  much; Spectre begins 40 lower and is 40 shorter; tools, state, measurement and the legend moved down.
- The scheduled tasks box no longer says only that each run has a chat of its own, and reasoning control has a
  second line about a model that thinks although asked not to.
- Every label was checked against the code and the documents of the commit above. The picture was rendered in
  Chromium on Windows (Arial) and read there; a script measured every label: none overlaps another and none runs
  out of its box. The only overlap it reports is the title's bounding box with its subtitle, as before.

The diagram of 5 November 2026 was a generated PNG. It is in the history:
`git show bb3d280:docs/images/relay-ai-architecture-spectre-en.png`. The
[architecture overview of 1.0.6](architecture-overview-1.0.6.svg) is kept as history.
