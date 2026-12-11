# Relay AI architecture diagram

Snapshot: **11 December 2026**, `main` at commit `8749152`, after release 2.9.0. The picture describes development
source, not a published installer or release readiness.

![Relay AI agent system architecture](relay-ai-architecture-2026-12.svg)

## Reading guide

- Boxes inside the dashed desktop boundary are logical components of the app. The Electron main process hosts the
  backend; this is not a separate-backend design.
- **Green boxes** mark what was added since the diagram of 5 November 2026. They are the larger additions, not a
  complete list of changes.
- **Inference admission** is a harness mechanism. Connections to one server on this computer share one active
  model request unless the connection is set to serve more, and each model of a llama.cpp router has a lane of its
  own. Cloud connections are not limited by this default.
- **Run context** is what a run is told about itself and its team before its first request: its model, window and
  time, and for the bot that delegates its teammates' models and which of them wait for the same model. The app's
  own records of a run (recovery, Jev's review, what was learned) reach the model as notes, not as calls it made.
- **Delegation.** A coding worker implements and hands back; a specialist writes only its assigned files; a
  consultation reads and reports. Three work at once, more only on a connection set to serve them. Teammates of
  one task read each other's notes on the team board. The names are roles, not participants of every task, and the
  original request stays authoritative through delegation.
- **Implement, inspect, verify, deliver** is the coding path. Verification requires a current inspection of the
  source, failed checks feed the repair, and Stop, approvals, budgets and the no-progress guard stay in force. The
  contract's requirements are fixed; its checks can be revised with a stated reason. The diagram does not promise
  that every task completes.
- **Scheduled tasks** run without the user. Calls to an MCP server no longer wait for an answer in Auto mode;
  commands do not wait either where the user turned that on for the task.
- **Reasoning control** bounds thinking at Low and Medium on a server that cannot cap it itself. It bounds time,
  not difficulty.
- **State** includes persisted task evidence and bot memory. Exact input has a bounded share of the context; long
  history stays available through recall. Of a deleted chat only counts of how its runs went are kept.
- **Model layer.** The app sets up llama.cpp by itself on Windows; on macOS it runs a `llama-server` the user
  installed, and on Linux it manages a vLLM server. A model its connection does not list is refused before
  anything is sent.
- **Spectre** reads bounded run metadata and exchanges heartbeats with the desktop. The app restarts a failed
  observer, not failed tasks. A diagnosis does not prove progress, and a warning cannot be shown while the desktop
  is frozen.
- **Jev** supplies optional assessments; it does not own tasks or grant permissions.
- **Measurement** is scripts outside the app: the agent benchmark with its team suite, and the report of how each
  bot and model did.

Not shown, although `main` has them: the count of how a teammate's delegated tasks ended, which the bot that
delegates reads with its team card, and the kept versions of a bot's settings with Restore.

Details: [ARCHITECTURE.md](../ARCHITECTURE.md), [HARNESS.md](../HARNESS.md), [AUTONOMY.md](../AUTONOMY.md),
[run health](../RUN-HEALTH.md), [the agent benchmark](../AGENT-BENCHMARK.md),
[team outcomes](../TEAM-OUTCOMES.md), [Linux](../LINUX-PREVIEW.md) and [macOS](../MACOS-PREVIEW.md).

## Source and checks

The SVG is the source: text that is edited by hand, with no image generation. It began as a draft of 8 December
2026 that described `main` at `ec90bda` together with the branch `feat/vllm-engine-update`, which is not merged.
Before it replaced the earlier picture, every label was checked against the code and the documents of the commit
above, and these were changed:

- The vLLM box said release and nightly builds, engine updates and a model support hint, which are that branch's.
  It now says what `main` has: context presets, loading progress, and a tool and a reasoning parser per model.
- Scheduled tasks: calls to an MCP server stopped waiting for everyone; only commands are the task's own switch.
- Jev: reviews and learning are stored as before; what changed is that the model reads them as notes.
- Managed local runtime: on macOS the app does not install llama.cpp.
- Screen sharing is not only Wayland; the portal is how it works there.
- Spectre's "unchanged" became "same role": its files moved when the source was organized into folders.
- The badge names the commit the labels were checked against.
- Layout: the harness subtitle and two small labels no longer run into their neighbours, and the font list names
  Arial and Helvetica for computers without Noto Sans or Liberation Sans. No two labels overlap when rendered in
  Chromium on Windows.

The diagram of 5 November 2026 was a generated PNG. It is in the history:
`git show bb3d280:docs/images/relay-ai-architecture-spectre-en.png`. The
[architecture overview of 1.0.6](architecture-overview-1.0.6.svg) is kept as history.
