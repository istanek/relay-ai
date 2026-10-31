# Team activity workspace

The resizable side panel opens on request. Its persistent tabs are **Team**, **Browser**, and **Code & files**. The compact cross-chat activity menu and the chat's Stop/approval controls remain available.

## Interaction

- Starting a new attempt (including Continue) keeps the panel closed until requested. Binding the first server run ID preserves a tab choice or close made during startup.
- Automatic browser/file previews update independent cached targets without selecting their tabs. Closing the workspace suppresses automatic reopening for that attempt; changed file targets can still be cached.
- The header's **Team details** button toggles the Team workspace. Explicit file/browser links select the corresponding tab. Tabs support arrow keys, Home and End; Escape closes the panel and restores the opener or composer.
- The selected agent's detail pane starts collapsed to its heading, giving the diagram more space. **Expand details** and **Collapse details** control its visibility; polling and selecting another agent preserve that choice.
- Long chat records have a **Collapse details** button at their bottom, returning focus and the scroll position to their **Details** heading.
- Unsaved file editing blocks changing tabs, closing the workspace or starting another task. A newly observed background run also preserves the open editor. The existing workspace writer checks still control when edits can be saved.
- Conversation detachment clears the entire panel state. Hidden Team views stop polling. Visible activity refreshes every two seconds while the family is active, aborts requests on leaving, and exposes stale data and Retry after a failed read.
- Narrow windows use the existing stacked layout. The collaboration map becomes one column when necessary; reduced-motion preferences are respected.

## Recorded relationships

`GET /api/runs/:id/activity` is a local authenticated read endpoint. It returns compact identities and activity metadata for the selected attempt and its actual descendants. It does not execute tools or call a model. A single-agent run has one owner card. No hypothetical future workers are created.

Solid edges come from actual parent/child run records. Worker status, pending approval and Stop are read from durable state. A completed worker does not complete its parent. Coding workers use the Implementation role; other delegated workers use Consultation. Selecting a card exposes its task, current status and related context sources. Worker/source chat links use the recorded conversation ID.

The displayed map folds sequential work into the existing agent card when exactly one earlier run has the same bot, recorded parent and role and ended before the new run started. This includes work returned for review, completed assignments, failures and limit recovery. The card keeps its selection and shows the latest task, status and chat link; **Previous work** retains each earlier task, status and chat link. The message list describes the current run; earlier chats retain their own messages. Concurrent work, ambiguous predecessors, missing or inconsistent timing, different roles/parents and context-only source cards stay separate. Grouping does not restart or resume any run, and a worker's completion does not complete its parent. The recorded endpoint, messages and execution history remain unchanged.

Dashed edges are stored in `run_context_events` only after successful tool results are persisted:

- `session_search`: source message IDs from the permission-filtered result, labeled **Context retrieved**. This records retrieval, not a claim that the recipient used the excerpt. A source card does not imply that its agent is running.
- `delegate_tasks` / `dispatch_coding_worker`: returned run IDs verified against the actual parent relation, labeled **Result delivered**. Child completion alone does not create a delivery edge.

The metadata table stores identifiers and timestamps, not copied prompts, answers or source contents. Foreign keys remove provenance with deleted records. Historical runs without these events still show their recorded assignments; they do not gain inferred context links. Context passed indirectly through a parent's prose is not attributed to a specific source. Replay is not implemented.

The snapshot is bounded to 64 run cards and 64 latest context records and explicitly marks truncation. An index on messages by run/time supports actor lookup without a full history scan. Continue uses the new attempt's descendants; old failed workers do not become current workers.

## Verification

- `npm test`: includes reducer state/identity tests, the existing cross-chat activity tests, `team-collaboration.test.mjs`, and actual `session_search` dispatch coverage.
- `npm test -- --electron-node team-collaboration chat-view run-loop-dispatch`: checks the desktop Node runtime.
- `SPARK_BUILD_DIR=.next-team-preview node --experimental-strip-types --import ./tests/register.mjs tests/ui-team-panel.mjs`: isolated actual Electron app with a local fake provider. Exercises real sending, file writing, tab caching, dirty edits, Stop, closing/reopening, the next task and narrow layout. The multi-agent visual fixture and poll errors are synthetic and are identified in its proof file.
- Existing UI scripts now select Browser/Code tabs explicitly where their prior expectations depended on an automatic view switch. `ui-code-review.mjs` also uses the platform's Electron executable.

Screenshots, logs and fixture profiles belong under ignored `tests/.tmp`, never the user's installed profile.
