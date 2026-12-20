# Team activity panel

The resizable side panel beside the chat has three tabs: **Team**, **Browser** and **Files**
(`app/TaskPanel.tsx`, state in `lib/client/taskPanelState.ts`). Its **Team** tab shows who is working on the task
and how the runs relate. A task that starts does not open the panel (owner's decision, 2026-12-18; until then every
prompt opened it on Team): the header's **Team** button does. The chat's own Stop and approval controls are separate from this
panel; only in a narrow window, where the panel takes the chat's place, does the panel's header, and the session
panel's, carry the chat's Stop, and while an approval card waits, the chat, with its conversation, the card and the
message box, is shown in the panel's place. Two views carry no such Stop at any width (`stopOffered` in
`lib/client/runStop.ts`): a delegated session, whose task is stopped in the parent chat, and a handoff's history,
whose task is stopped in the recipient's chat (owner's decision, 2026-12-19: as before the redesign). The header
has no activity overview of all chats any more (removed 2026-12-11 on the owner's
decision: for the open chat it repeated what this panel and the session panel say). An action that waits for the
user's approval has its card in the task's chat, a teammate's action included, so it needs no second sign; while it
waits, the card stands between the conversation and the message box, which both stay in use (`app/relay.css`). Other
chats show a dot in the chat list while they work and a dot of another colour while one waits for the user's approval
or review (`app/ChatHistory.tsx`), and the bot menu gives each bot's state.

## Interaction

- A new attempt, Continue included, leaves the panel as the user left it: open, it stays open and shows Team for the
  new attempt; closed, it stays closed. A panel that only a reopened chat's picture or document opened (below) is
  not the user's and closes with the new attempt, unless the user picked a tab, a file or a page in it or edited the
  document (`leftOpen` in `lib/client/taskPanelState.ts`). The same holds for a run the window did not start itself
  (a reload, a chat opened while it works, a task that runs in the open chat). When the server's run ID arrives, a
  tab the user chose or a close made in the meantime is kept (`observeTaskPanel`). In a narrow window, where the
  open panel takes the chat's place, a new attempt shows the chat and the panel waits to be asked for
  (`panelShown`).
- **Open Team with chats and new tasks**, at the foot of the Team view, opens the panel on Team by itself where the
  window has room for it beside the chat: once for
  every new attempt, and for a chat opened with an earlier run. It is a stored preference, off unless turned on
  (`teamViewOnTask`, `lib/storage/uiPreferences.ts`; a stored off counts as a choice only with the
  `teamViewChosen` marker). The desktop checks that look at the panel set it for their own profile
  (`SPARK_TEAM_VIEW_ON_TASK=open`, which counts only while nothing is chosen);
  `scripts/ui-team-view-default.mjs` checks the app as a user gets it.
- While the panel is open, an automatic browser or file preview is stored for its tab without switching to it. While
  it is closed, by the user or because the task did not open it, previews are still stored but do not open it during
  that attempt.
- A chat opened with its last run ended opens the panel on **Files** by itself, for what that run left: its verified
  website, else its last picture or Markdown file, else an output it declared, else a picture it looked at
  (`snapshotPreview` and `artifactFromRun` in `lib/client/chatTurns.ts`; `observeTaskPanel` leaves the panel closed
  without dismissing it and `previewTaskPanel` then opens it). A run that left nothing to show leaves the panel
  closed. A close lasts for that visit of the chat. With **Open Team with chats and new tasks** on, the chat opens
  on Team and the file is kept for Files. In a narrow window this panel waits to be asked for, as a new attempt's
  does, and comes when the window has room; starting an edit in it counts as asking (`editorLock` in
  `lib/client/chatView.ts`), so an unsaved edit is not taken off the screen when the window gets small.
- The **Team** button in the header reopens the panel. A file or browser link the user clicks selects the matching
  tab. The tabs support the arrow keys, Home and End; Escape closes the panel and returns focus to the control that
  opened it, or to the message box. On **Files**, while the folder's list stands over an open file, Escape first
  returns to the file.
- A file with unsaved edits blocks changing tabs, closing the panel and sending another message until the edit is
  saved or cancelled. A run that starts in the background keeps the open editor. A save is refused while an agent is
  working in that folder or when the file changed on disk (`PATCH /api/workspace`).
- Leaving the conversation clears the panel state.
- The Team tab asks for fresh data every two seconds while any run of the task is still working. It does not ask
  while another tab, Settings or Tasks is shown or the window is hidden, and it cancels a pending request when it is
  left. After a failed read it keeps the last data, says that updates are unavailable and offers **Retry**.
- In a narrow window a panel the user asked for takes the chat's place instead of standing beside it, and closing it
  returns to the chat (`app/ResizableReviewLayout.tsx`); one that opened by itself waits, as above. The team map
  puts fewer agents in a row as the panel narrows, down to one (`teamMapLayout`, `lib/client/teamMapLayout.ts`), and
  reduced-motion preferences are respected.

## Session panel

While the side panel is closed, a narrow panel beside the chat (`app/SessionPanel.tsx`) says what the chat is working
with: on an empty chat, while a task works and in a chat with earlier runs (`sessionShown`,
`lib/client/taskPanelState.ts`). It is shown only where the window has room for it beside the chat; in a smaller
window **Chat options → Show session panel** puts it in the chat's place. Its arrow hides it for the current chat,
through that chat's next tasks, and another chat starts with it again. Hidden, it reads nothing. A chat whose last
run left a picture or document opens with the side panel on **Files** instead (Interaction, above), and Session
stands there once that panel is closed.

- **Environment**: the model and its connection for the next message, and the chat's working folder, which
  opens the folder's files in the **Files** tab.
- **Context**: how full the model's window was at the last request of this chat, once one has measured it.
- **Team**, once the chat has a task: the owner's count of its subagents, one line per teammate with its status, the
  ones that wait for the user first, and **Open the team view**. It reads the same endpoint as the Team tab, every
  2.5 seconds while the task
  works and the window is visible, and never at the same time as the Team tab.
- **Plan**: the steps of the task's plan, as under the chat.
- **Files**: the files the task wrote or edited, the latest recorded change of each, newest first; a click opens its
  changes in the side panel's **Files** tab. The list comes from the recorded `write_file` and `edit_file` actions
  (`GET /api/file-changes`) of the task's own run and of the delegated runs that may write (a coding worker, a
  teammate with assigned files), six runs at most. What a command changed is not in it.

A section with nothing to show yet is left out. What it shows is computed in `lib/client/sessionPanel.ts`. It starts
nothing and decides nothing.

The working folder is chosen in the chat header (`app/WorkspacePicker.tsx`): one button with the folder's name,
whose menu shows the whole path, opens the folder's files in the **Files** tab (**Show files**), lists the folders recent runs worked in
(`GET /api/workspace?recent=1`, read from the runs; nothing is stored for it) and leads to any other folder. The arrow
keys, Home and End move among its items and Escape closes it. A choice that fails opens the Working folder dialog,
which says why. A chat without a message box, such as a worker's, has the same button, and reaches the folder's files
from the session panel too, or from the **Files** tab, which lists them while no file is open.

## Recorded relationships

`GET /api/runs/:id/activity` (`teamActivitySnapshot`, `lib/team/teamActivitySnapshot.ts`) is a read-only endpoint
behind the app's local session. It returns identities and activity metadata for the selected attempt and the runs
actually started below it. It runs no tool and calls no model. A run without workers has one card, **Task owner**;
with workers the root card is the **Orchestrator**. No card is created for a worker that might start later.

**Map and timeline.** The Team tab opens on the **Team map** (`app/TeamMap.tsx`). A card on it is a portrait with
the bot's name, one line (its status or, once it has completed, its role, its task or the number of its assignments,
`mapCaption`) and, where the model of its run is known, a second line that names the model and its connection
(`teamModelLabel`). What else is known of a card is in the details under the map, which show the selected
card and, while none is selected, a working teammate or the first card. Under the map a legend names the kinds of
arrows that are drawn: **Task**, **Handoff**, **Result** and **Context**. A task that was handed over has a
**Handoff** arrow from its earlier owner, drawn as a portrait that is no run (`mapHandoffs`,
`lib/client/teamMapLayout.ts`; **By agent** uses that bot's card where it has one). While the task works, a mark
travels along an arrow for each new transfer; once it has
ended, **Replay** plays the recorded transfers in their order, and with reduced motion **Step through** shows them
one at a time (`app/TeamMotion.tsx`, `lib/client/teamTransfers.ts`). **Show timeline** replaces the map with the
runs in the order they started, one entry for each run, not grouped (`ActivityTimeline` in
`app/TeamActivityView.tsx`); **Show map** returns.

**Assignments (solid arrows, Task in the legend)** come from the recorded parent and child runs. A worker's status, a pending approval and
an accepted Stop are read from the database. A completed worker does not complete its parent. A coding worker's card
has the role **Implementation**, a teammate that writes its assigned files **Specialist**, and every other
delegated run **Consultation** (until 3.0.0 a specialist's card said Consultation too, beside its **Writes files**).
Selecting a card shows its role, its task, its current status and its connections to other cards, the sources of its
context among them, and **Open worker chat** opens
the worker's recorded conversation.

**One card per bot.** The map groups all runs of one bot in the task into a single card
(`teamActivityPresentation`, `lib/client/teamActivityPresentation.ts`). The card's details show the number of assignments and
how many are active, completed, stopped or need attention; a pending approval or active work decides the card's status. The
details list every assignment with its task, status, role, who assigned it, its error if any, its start and end, and
**Open assignment chat**. The task's own run keeps its root card when the same bot also receives worker assignments.
Cards of retrieved sources are not merged into a bot's card; **By agent** (below) lists a bot's earlier chats
in its card's details instead, as **Context sources**, and counts none of them as work on the task. The grouping is display only: the endpoint and the
recorded runs are unchanged, and it does not claim that a later run resumed an earlier one.

**A level for a teammate's own teammates.** The one exception to a card per bot is a teammate that delegates (a
task given with `delegate`, see [AUTONOMY.md](AUTONOMY.md), whether it only reads or also writes its files): the
runs it started have cards of their own, one per
bot, a level below its card, with the lines of assignment from it. So the map is the task's tree, also where one bot
works on both levels: a bot that has a task from the owner and reads for the delegating teammate has two cards, and
the delegating teammate's card is its one coordinating run, whose **Open worker chat** opens the chat in which it is
the task's own run and its readers are its teammates. Without this the readers' runs were merged into the cards of
the first level and the second level could not be seen (found in the owner's trial of 2026-12-15).
This is the grouping **By task**, which every task opens with. **By agent**, beside it above the map, has no such
exception: one card per bot across both levels, with its assignments in its details
(`teamActivityPresentation` with `agents`; `app/TaskPanel.tsx` keeps the choice for the task).
The details of a card of that lower level say whom it reads for where another card's say its role: **Reads for Einstein**, or
**Reads a part for itself** when the delegating teammate gave a part to a second run of its own bot. The same bot
can stand on both levels, and the lines alone did not say which card was whose. The role recorded for each run is
unchanged and is what the card's details list.

**The model of a card.** A card names the model its run was started with and that model's connection, for example
`glm-5.3-flash · GB300`, on the map itself, under its one line (owner's decision, 2026-12-19: the model belongs on
the card, and only the model), so a card that waits for a model says which one without being selected. A name longer
than the card is cut with an ellipsis (`app/teamPanel.css`), and the details of the selected card give it whole, as
**Model: …**. A retrieved source, an earlier owner's portrait and a run recorded without a model have no such line.
Once a card of the map has it, the rows stand that line further apart, and an arrow that leaves or reaches a card
from below passes under it (`teamMapLayout`). The name of the connection is the one in Settings; the connection's ID
stands in once it is no longer configured. A bot with several runs shows the model of the run its card shows, and an
assignment whose model differs says so in the details. The session panel's team lines carry the same line.

**Subagents in a card's details.** The details of a card answer three questions: whether its agent has started
others, how many, and what they are doing. The card itself shows only the portrait, the name, its one line and its
model.

- A bot whose runs started others has a line that counts them, for example `4 subagents · 2 working · 1 waiting for
  approval · 1 done`; the parts that are zero are left out. A copy of the owner counts as one of its subagents.
  **By agent** counts them as delegated tasks.
- A bot that received a delegated run has it in its details: the task, what the run may do in the working folder,
  and how long it has run. With more than one, each is a row under **Assignments** with its own status, its start
  and its end.
- What a run may do is recorded when it is delegated (`delegated_work`, written by `lib/team/delegation.ts`):
  **Read-only** for a consultation, **Runs commands** for one whose task says `commands: true`, **Writes files** for
  a teammate with assigned outputs, and **Writes code** for a coding worker. A run delegated before this was recorded
  has no label. The record is for display: the rules themselves are in `lib/team/workerPolicy.ts`.
- A teammate that runs commands has the working folder to itself; teammates that write files work at the same time.
  A run that has started nothing yet while the one it waits for is still running has the status **Waiting for its
  turn**: a command worker behind any earlier one that writes files or runs commands, a file writer behind an earlier
  command worker.

**Context (dashed lines)** is stored in `run_context_events` after a tool result has been saved successfully
(`recordRunContext`, `lib/agent/runContextEvents.ts`):

- `session_search`: the source messages of the permission-filtered result, labelled **Context retrieved**. This
  records that an excerpt was delivered, not that the recipient used it. A source card does not mean that its agent
  is running.
- `delegate_tasks` and `dispatch_coding_worker`: the returned run IDs, checked against the recorded parent relation,
  labelled **Result delivered**. A child that completed without its result being delivered creates no such line. The
  map draws this one as a solid arrow of its own kind, **Result** in the legend (`teamLinks`,
  `lib/client/teamMapLayout.ts`); the other two are the dashed ones.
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

At the foot of the Team view, a footer shows the stage of the whole task: Intake, Assign, Work, Review or Done.

## Tests

- `tests/team-collaboration.test.mjs`: the snapshot, its edges, stages, approval and Stop, context records, what a
  delegated run may do, its wait for the working folder, and each run's model and connection.
- `tests/team-activity-presentation.test.mjs`: the grouping into one card per bot, the level below a teammate that
  delegates, the rows of delegated runs and the count of subagents.
- `tests/team-map-layout.test.mjs` and `tests/team-transfers.test.mjs`: where the map places its cards and arrows,
  the room it keeps for a card's model line and what that line says, and which transfers it plays.
- `tests/delegation-commands.test.mjs`: a real delegation records what each teammate may do.
- `tests/team-board.test.mjs`: the line for notes read from the team board.
- `tests/chat-view.test.mjs`: the panel state (opening on Team, binding the run ID, previews, the editor lock).
- `tests/session-panel.test.mjs`: what the session panel shows, and the recent folders of the folder menu.
- `tests/run-loop-dispatch.test.mjs`: a real `session_search` call records only the permitted, delivered source.

Run them with `npm test team-collaboration team-activity-presentation chat-view run-loop-dispatch`; add
`-- --electron-node` to run them on the Node inside Electron. Screenshots, logs and fixture profiles of UI scripts
belong under the ignored `tests/.tmp`, never in an installed profile.
