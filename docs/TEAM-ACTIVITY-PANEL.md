# Team activity panel

The resizable side panel beside the chat has three tabs: **Team**, **Browser** and **Code & files**
(`app/TaskPanel.tsx`, state in `lib/client/taskPanelState.ts`). Starting a task opens it on **Team**, which shows who
is working on the task and how the runs relate. The activity overview in the header, which covers all chats, and the
chat's own Stop and approval controls are separate from this panel.

## Interaction

- Starting a new attempt, Continue included, opens the panel on Team once. When the server's run ID arrives, a tab
  the user chose or a close made in the meantime is kept (`observeTaskPanel`).
- While the panel is open, an automatic browser or file preview is stored for its tab without switching to it. After
  the user closes the panel, previews are still stored but do not reopen it during that attempt.
- The **Team** button in the header reopens the panel. A file or browser link the user clicks selects the matching
  tab. The tabs support the arrow keys, Home and End; Escape closes the panel and returns focus to the control that
  opened it, or to the message box.
- A file with unsaved edits blocks changing tabs, closing the panel and sending another message until the edit is
  saved or cancelled. A run that starts in the background keeps the open editor. A save is refused while an agent is
  working in that folder or when the file changed on disk (`PATCH /api/workspace`).
- Leaving the conversation clears the panel state.
- The Team tab asks for fresh data every two seconds while any run of the task is still working. It does not ask
  while another tab, Settings or Tasks is shown or the window is hidden, and it cancels a pending request when it is
  left. After a failed read it keeps the last data, says that updates are unavailable and offers **Retry**.
- In a narrow window the chat and the panel are stacked instead of side by side. The collaboration map becomes one
  column when the panel is narrow, and reduced-motion preferences are respected.

## Recorded relationships

`GET /api/runs/:id/activity` (`teamActivitySnapshot`, `lib/team/teamActivitySnapshot.ts`) is a read-only endpoint
behind the app's local session. It returns identities and activity metadata for the selected attempt and the runs
actually started below it. It runs no tool and calls no model. A run without workers has one card, **Task owner**;
with workers the root card is the **Orchestrator**. No card is created for a worker that might start later.

**Assignments (solid arrows)** come from the recorded parent and child runs. A worker's status, a pending approval and
an accepted Stop are read from the database. A completed worker does not complete its parent. A coding worker's card
has the role **Implementation**; every other delegated run, a specialist included, is labelled **Consultation**.
Selecting a card shows its task, its current status and the sources of its context, and **Open worker chat** opens
the worker's recorded conversation.

**One card per bot.** The map groups all runs of one bot in the task into a single card
(`teamActivityPresentation`, `lib/client/teamActivityPresentation.ts`). The card shows the number of assignments and
how many are active, completed, stopped or need attention; a pending approval or active work decides its status. The
details list every assignment with its task, status, role, who assigned it, its error if any, its start and end, and
**Open assignment chat**. The task's own run keeps its root card when the same bot also receives worker assignments.
Cards of retrieved sources are never merged into a bot's card. The grouping is display only: the endpoint and the
recorded runs are unchanged, and it does not claim that a later run resumed an earlier one.

**Context (dashed lines)** is stored in `run_context_events` after a tool result has been saved successfully
(`recordRunContext`, `lib/agent/runContextEvents.ts`):

- `session_search`: the source messages of the permission-filtered result, labelled **Context retrieved**. This
  records that an excerpt was delivered, not that the recipient used it. A source card does not mean that its agent
  is running.
- `delegate_tasks` and `dispatch_coding_worker`: the returned run IDs, checked against the recorded parent relation,
  labelled **Result delivered**. A child that completed without its result being delivered creates no such line.
- `team_board`: the teammates whose entries the board showed to a delegated run, each checked against the recorded
  task, labelled **Notes read**. It is the one line that does not pass through the owner. A worker of an earlier
  attempt whose entry was read appears as a source card, **Earlier in this task**. As with a retrieved excerpt, the
  line says that the entry was delivered, not that the reader used it.

The table stores identifiers and timestamps, not prompts, answers or source text, and its foreign keys remove a
record when the run or message it points to is deleted. Runs recorded before these events existed show their
assignments only. Context that reached a worker through the parent's own wording is not attributed to a source.

The snapshot holds at most 64 run cards and the 64 latest context records, and says when it is cut. An index on
messages by run and time lets it find the speaking bot without scanning the history. Continue shows the new
attempt and its workers; workers of the earlier attempt are not shown as current.

Under the map, a footer shows the stage of the whole task: Intake, Assign, Work, Review or Done.

## Tests

- `tests/team-collaboration.test.mjs`: the snapshot, its edges, stages, approval and Stop, and context records.
- `tests/team-activity-presentation.test.mjs`: the grouping into one card per bot.
- `tests/team-board.test.mjs`: the line for notes read from the team board.
- `tests/chat-view.test.mjs`: the panel state (opening on Team, binding the run ID, previews, the editor lock).
- `tests/run-loop-dispatch.test.mjs`: a real `session_search` call records only the permitted, delivered source.

Run them with `npm test team-collaboration team-activity-presentation chat-view run-loop-dispatch`; add
`-- --electron-node` to run them on the Node inside Electron. Screenshots, logs and fixture profiles of UI scripts
belong under the ignored `tests/.tmp`, never in an installed profile.
