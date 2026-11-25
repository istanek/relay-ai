# Testing Relay AI 2.8.0

Check that Settings > About shows **2.8.0**. Use a separate workspace folder, and keep the run record if something
goes wrong: **Download diagnostic run record** in Run details. Note the model each bot uses. Start one task at a
time: tasks that run together share the models, and their times say little.

## Windows ARM64: native validation still required

Use the ARM64 installer on an actual Windows ARM computer. Architecture checks from the x64 build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 2.8.0 and diagnostics report ARM64.
4. A short chat with a cloud model works, then one of the tasks below completes.
5. Stop settles an active task, and it stays stopped until you continue it.

## A new page: a to-do list

Send to Spark in a new chat, with a coding worker on its team:

> Build a single page, todo.html, with no libraries and no network requests.
>
> 1. A text input and an Add button. Add puts the trimmed text at the end of the list as a new item and empties the
>    input; Enter in the input does the same. Empty text or only spaces adds nothing.
> 2. Each item has a checkbox that marks it done, and a Delete button that removes it. A done item's text is struck
>    through.
> 3. A line "N left" shows how many items are not done.
> 4. Three filter buttons, All, Active and Done, show only the matching items. The chosen one has
>    aria-pressed="true"; All is chosen at the start.
> 5. A "Clear done" button removes every done item.
> 6. The items and which of them are done survive a page reload.
>
> Verify every requirement in the browser before you answer. In the answer, state only what a check actually read.

What to look for:

- **When the checks appear.** The coordinator records the requirements, sends the work to the worker, reads the
  page and only then writes its browser checks. A coordinator that writes twenty checks before the page exists has
  not followed its instruction; the task should still complete, and the run record is worth sending.
- **The worker's batch.** The worker builds the page, tries it in the browser and hands back. A worker that spends
  its batch on failing checks, and whose batch ends because "the same checks failed again", is worth reporting.
- **The page itself.** Open it: only the items you marked done are struck through. Every check can pass on a page
  that is wrong in a way no check reads.

## Sliders: a check that sets a value, and a corrected kind

Send to Spark in a new chat:

> Build a single page, index.html, with no libraries and no network requests. It is a planner that splits 100
> points of team time between three activities.
>
> 1. Three range sliders labelled Design, Build and Test, each 0 to 100 in steps of 1. They start at 50, 30 and 20.
>    Each slider shows its current value as a number next to it.
> 2. The three values always add up to 100. When one slider moves, the other two take the change in equal halves;
>    an odd point goes to the one listed first. A slider never goes below 0 or above 100: what one cannot give or
>    take, the other one does.
> 3. A line "Total: N" is computed from the three current values, not written as a constant.
> 4. The sliders work from the keyboard: the arrow keys change the focused slider by 1, Home sets it to 0 and End
>    sets it to 100.
> 5. A coloured bar under the sliders has three segments whose widths match the three values.
> 6. A Reset button returns the sliders to 50, 30 and 20.
> 7. The values survive a page reload.
>
> Verify every requirement in the browser before you answer. In the answer, state only what a check actually read.

What to look for:

- **Checks that set a slider.** Run details shows checks whose steps fill a slider with a value, besides checks
  that press keys. A check that was refused for filling a slider is worth reporting.
- **Requirement 3.** The total is 100 in every state, so nothing done with the page can show that it is computed.
  Run details should list the requirement under "Corrected requirement kinds", from behavior to artifact, with a
  reason, and a check of the file. A run that changes the page instead (a total line that shows its inputs, an
  added attribute) is worth reporting with the run record.
- **Reset.** One check that changes a slider, clicks Reset and reads the starting value is enough; no chain of
  extra steps is needed.
- **The end.** A completed run has every requirement covered, and the sliders in the preview behave as the request
  says, also when dragged with the mouse.

## A change to a page that exists

In a new chat, in the same workspace as the to-do list:

> In todo.html in the workspace, add a "Mark all done" button. It marks every item done, and it is disabled while
> the list is empty. Everything the page did before still works.

The coordinator should read the page before it records the contract; its checks may then come before the worker
starts. Afterwards the page does what it did before, and nothing else on it has changed.

## When the same checks keep failing

This is rare and cannot be produced on demand. If a task's worker runs end three times in a row with the same
checks failing, no further worker should start: the coordinator tells you what blocks the task, or corrects a check
that is itself wrong. A task that keeps starting workers on the same failure, or one that stops although each run
fixed something, is worth reporting with the run record.

## Limits and Continue

Set **Time per attempt** in Settings to a short time and start a coding task that cannot finish within it. The run
should end with a closing answer that says what was done and what was not, not with an error. Press Continue: the
task goes on from the recorded state. Set the limit back afterwards.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys and unrelated
private data out of the report.
