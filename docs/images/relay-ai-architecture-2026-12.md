# Relay AI architecture diagram

Snapshot: **15 December 2026**, release 3.1.0. The labels were checked against `main` at commit `fdc092e`, the
last commit before the version was set; the commits after it change the version and the documents only.

![Relay AI agent system architecture](relay-ai-architecture-2026-12.svg)

## Reading guide

- Boxes inside the dashed desktop boundary are logical components of the app. The Electron main process hosts the
  backend; this is not a separate-backend design. The boundary reaches around **Experience** at the lower right,
  which is part of the app.
- **Green boxes** mark what was added since the diagram of 11 December 2026 (`main` at `8749152`, before release
  3.0.0). They are the larger additions, not a complete list of changes.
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
  can be stopped, by the user or by the owner, while the others go on. Nothing is given to another teammate by
  itself.
- **Implement, inspect, verify, deliver** is the coding path. Verification requires a current inspection of the
  source, failed checks feed the repair, and Stop, approvals, budgets and the no-progress guard stay in force. The
  contract's requirements are fixed; its checks can be revised with a stated reason. The diagram does not promise
  that every task completes.
- **Work without the user** has a pause, **Stop everything** and an hourly limit of model requests. One channel
  says that something waits for the user. A scheduled run that stopped continues once by itself only where the
  user turned that on.
- **Scheduled tasks** run without the user. Calls to an MCP server do not wait for an answer in Auto mode;
  commands do not wait either where the user turned that on for the task. A task can have one condition: it runs
  only when a folder of its workspace changed, or only when the text of a public web page changed.
- **Reasoning control** bounds thinking at Low and Medium on a server that cannot cap it itself. It bounds time,
  not difficulty. The app lowers a model's depth by one step when that model keeps spending whole answers on
  thinking (see Experience).
- **Experience** is what the app counts about its own runs and what it changes by them. The experience book counts
  how runs ended and which guards they met, by model, bot and tool. Two things change by themselves: a model's
  thinking depth, apart for its own tasks and for its work as a teammate, and the agent's notes, of which those
  that repeat another or that no run was given are set aside. Every such change is reported, can be undone, and
  one switch in Settings turns all of them off. A note that a run's evidence retires is set aside too, and a task
  with a team may leave one lesson about staffing. Nothing here changes permissions, approvals or limits.
- **State** includes persisted task evidence and bot memory. Exact input has a bounded share of the context; long
  history stays available through recall. Of a deleted chat only counts of how its runs went are kept. Every
  change of a bot's settings leaves a version that can be brought back, and a note set aside can be restored.
- **Model layer.** The app sets up llama.cpp by itself on Windows; on macOS it runs a `llama-server` the user
  installed, and on Linux it manages a vLLM server. A model its connection does not list is refused before
  anything is sent. In the library a model in a subfolder loads, a model split into parts goes by one name, GPU
  memory set aside beside RAM counts in the fit check, and a drafter beside the weights is not a second model.
- **Spectre** reads bounded run metadata and exchanges heartbeats with the desktop. The app restarts a failed
  observer, not failed tasks. A diagnosis does not prove progress, and a warning cannot be shown while the desktop
  is frozen.
- **Jev** supplies optional assessments; it does not own tasks or grant permissions. An answer Jev could not
  decide on holds no run, and an answer that rests on pictures alone is not sent to the text-only reviewer.
- **Measurement** is scripts outside the app: the agent benchmark with its team suite and with thinking switched
  on, a comparison of two benchmark reports, cases made from the owner's own runs, requests recorded between the
  app and its server and replayed, the report of how each bot and model did, and the experience report.

Not shown, although the release has them: the count of how a teammate's delegated tasks ended, which the bot that
delegates reads with its team card; the team view's cards for subagents and for the second level; a project's own
checks after a coding task; and the bound on what a web search result hands on.

Details: [ARCHITECTURE.md](../ARCHITECTURE.md), [HARNESS.md](../HARNESS.md), [AUTONOMY.md](../AUTONOMY.md),
[the experience book](../EXPERIENCE-BOOK.md), [self-adjustment](../SELF-ADJUSTMENT.md),
[the team panel](../TEAM-ACTIVITY-PANEL.md), [run health](../RUN-HEALTH.md),
[the agent benchmark](../AGENT-BENCHMARK.md), [team outcomes](../TEAM-OUTCOMES.md), [Linux](../LINUX-PREVIEW.md)
and [macOS](../MACOS-PREVIEW.md).

## Source and checks

The SVG is the source: text that is edited by hand, with no image generation. This version replaced the diagram
of 11 December 2026 in the same file; that one is in the history:
`git show aaac822:docs/images/relay-ai-architecture-2026-12.svg`. What changed with this version:

- The green boxes of the earlier diagram became ordinary ones, and the new green boxes are the additions named in
  the reading guide.
- The harness grew by the second level of delegation and by two rows of additions, so the picture is taller
  (1600 by 1514). Experience stands at the lower right inside the app's boundary, Measurement moved to the lower
  left, and Spectre moved down beside the state it observes.
- The text in green boxes is now light green as intended. The earlier file set that colour, and several font
  sizes, as attributes, which a style sheet overrides, so they never took effect; the sizes stay as they were
  rendered.
- Every label was checked against the code and the documents of the commit above. The picture was rendered in
  Chromium on Windows (Arial) and read there; a script measured every label: none overlaps another and none runs
  out of its box. The only overlap it reports is the title's bounding box with its subtitle, as before.

The diagram of 5 November 2026 was a generated PNG. It is in the history:
`git show bb3d280:docs/images/relay-ai-architecture-spectre-en.png`. The
[architecture overview of 1.0.6](architecture-overview-1.0.6.svg) is kept as history.
