# Relay AI 2.6.0

This release rebuilds the part of Relay AI that decides when a task is finished. A task is recorded as a contract
of requirements with checks, the checks are run by the app and not taken from what a model says, and a run that
reaches a limit closes with what was actually verified. Delegation gains a second role, the built-in browser does
more per call, and the source is reorganized and documented for people who want to read it.

## Finishing a task

- **Requirements stay, checks can be corrected.** The agent records what you asked for as requirements. Once work
  has started they no longer change; only a new message from you changes what is asked. The checks that test them
  are a ledger: a check can be added at any time, and a wrong check can be replaced only with a stated reason. The
  replaced check stays visible in Run details, so a task cannot be made to pass by quietly weakening its test.
- **A behavior needs a check that uses it.** "Clicking Add puts the item in the cart" is proved by a browser check
  that clicks, a command or a project test, never by what a page shows when it opens or by text in a file. A
  browser check that was already true before its steps ran says so, and does not prove a behavior: the task is not
  finished until a check shows what only the click, the typing or the key press makes true.
- **One decision per final answer.** When the agent says it is done, the app decides from recorded evidence:
  complete, verify now, not finished (with what can still be done), or stop for your review. An unfinished answer is
  sent back with its reason; when the same unfinished state comes back a third time, the run ends with that reason
  instead of looping. An agent that did what it was told in between, such as getting a new review after each
  repair, is not in the same state and goes on.
- **A limit closes a run instead of discarding it.** At the round, time or request limit, when progress stops, or
  when a model keeps returning an unusable response, the run gets one closing answer without tools. If the work was
  already verified, the task still completes; otherwise the answer says what is recorded and what is not.
- **Clearer verification results.** A failed check is named by its number in the contract, a browser check whose
  page never answered says which phase timed out, and a requirement that no check can prove is listed as such.
- **Text checks read the page as it is shown.** A check that looks for text compares what a visitor reads: a
  heading that CSS shows in capitals counts in capitals, and words in neighbouring boxes read as one line. When a
  check fails only over letter case, the result says how the page shows the text, so the check is corrected and the
  page is left alone.
- **A run that stops for your review says why.** The chat shows "Review needed" with the reason the run stopped,
  such as the same unfinished state coming back. Before, it said only that the result could not be fully verified,
  or showed Continue alone, and the reason was hidden inside Run details.
- **Jev reads a careful review whole.** A reviewer that tests a page one click at a time makes dozens of tool calls.
  Jev used to see only the newest 24 of them and called such a review uncertain; it now gets every result that fits
  its budget, and a page snapshot that repeats an earlier one is sent as what changed.

## Team

- **Specialists.** A teammate can now be asked to produce files: Spark can have Picaso create an image or a
  teammate write a text, and that teammate may write exactly the files it was given and nothing else. A teammate
  asked without files is a consultant, as before: it reads, researches and can try a page in the browser, and
  changes no file. Code in a coding task always goes to the coding worker, whose work is reviewed and verified.
- **A teammate's approval request appears in your chat**, the one that delegated the work, and the chat shows what
  a teammate is writing while it works.
- **Coding review.** After the coding worker returns, the coordinator is told exactly which lines and images it
  still has to look at before it may verify: the lines a repair changed, not the whole file again, and after
  Continue nothing that is still as it last saw it. An edit that failed no longer widens that list. A run that ends
  at this step says "Code review incomplete" and which step is missing.
- **A review you ask for.** When your request has a teammate review the result, the task finishes only once that
  teammate has reviewed the files as they are. The coordinator is told so with each review: what it repairs
  afterwards is reviewed once more, and a finding it leaves as it is belongs in its answer.
- **A coding task started in any bot's chat.** When you ask a bot other than the coordinator for code and choose
  that the worker writes it and the coordinator reviews, the task now runs. Before, the coordinator could not record
  the task in a chat that was not its own, no worker started and the run ended as needing review.

## Built-in browser

- **Several actions in one call.** The agent can open a page, fill a form, click and take a snapshot in a single
  step, which makes page testing faster and cheaper on small local models.
- **Elements by CSS selector.** A control can be addressed by a selector that matches exactly one element, without
  taking a snapshot first.
- **The same steps as a check.** The browser tool and the browser checks of a task now share one set of steps:
  `click`, `fill`, `select`, `focus`, `press`, `reload`, `viewport`, `wait` and `wait_for` mean the same in both. An
  agent can try the steps of a check in the browser exactly as it wrote them, and write the steps it tried into a
  check. The tool's former `type` action is `fill`; a list is chosen from with `select`.
- **Stop and "Send now" while a page loads or the agent waits.** Interrupting the browser during an open, a
  snapshot, a scroll or a wait ends that step as an interruption, and Stop closes the browser window. Before, such
  an interruption ended in an internal error and Stop could leave the window open.
- **A scroll that moved nothing says so.** At the end of a page, the browser answers "Did not scroll" instead of
  "Scrolled", so the agent stops scrolling a page that has no more to show.

## In the chat

- **Messages typed while the agent works, in a new chat.** A queued message's chip leaves as soon as the agent takes
  the message. In the first task of a new chat it stayed until the next check of the queue or the end of the run.
- **Share screen right after the app starts.** Pressing it while the app was still finding models did nothing. It
  now opens the picker.
- **A request dropped by its window is not an error of the app.** Closing the window during screen sharing no longer
  cuts a request short, and a request dropped any other way is logged as `http.client_aborted` instead of an
  internal error, so the app's log no longer reports errors that were not the app's.
- **The same steps live and afterwards.** A step that runs before the agent first speaks, such as checking the task
  again after Continue, has its row while the run works, and Jev's note that a verified result stands is part of
  the review step, so Run details lists what the chat showed.

## Files and model connections

- **Edits in a row.** An agent can edit the same file several times without reading it again between its own edits.
  A change made by anyone else in between is still noticed and refused.
- **A request that did not arrive.** When a model server answers that it did not receive a request whole, the same
  request is sent once more instead of ending the run.
- **Waiting for a local model is not the model being slow.** A local model server answers one request at a time.
  Choosing which bot takes a new chat, titles, summaries and the other short requests now count only the model's own
  time, not the wait while it answers another chat. Before, a chat started while another was generating gave up
  choosing and stayed with the current bot.
- **How long a large prompt takes.** While a local model reads a very large prompt, the working answer says how big
  it is and about how long reading it takes, instead of only "Working". This line had gone missing in 2.4.

## Settings

- **Save settings keeps your draft.** Save was refused, with only "Reload saved values (discard this draft)" on
  offer, in three situations where nothing you were editing had changed: after an MCP server, a voice key or the
  model library's token was saved in the same Settings window; after a local model was loaded while Settings was
  open; and while another program, such as a backup or a virus scan, held the encrypted key file. The first two now
  save. In the third, Settings says that the file could not be read and that trying again in a moment helps. A
  change made to the same settings somewhere else is still detected and still refused.

## Diagnostics

- **Session record.** Every way the desktop app can end is written to the log, and a session that was killed is
  reported at the next start.
- A tool call that a model writes as plain text is folded away in the chat instead of being shown as the answer.

## For developers

- The runtime under `lib/` is organized into folders by area, with the rules of the harness as pure modules in
  `lib/harness/`.
- New documentation: `docs/HARNESS.md` describes the harness end to end, `docs/ARCHITECTURE.md` has a code map by
  folder, and `tests/README.md` and `scripts/README.md` say what is where.
- An architecture ratchet (`scripts/architecture-metrics.mjs`) measures the structure of the source, and a test
  fails when a metric gets worse.

## Models and platforms

Model quality still matters: these rules make the outcome of a run honest, they do not make every model able to
finish every long task. Spectre observes runs and records stalls; it does not restart or replay work.

This release provides Windows installers for x64 (Intel/AMD) and ARM64. The ARM64 installer is cross-built and
checked for its architecture on the x64 build machine; running it on a Windows ARM computer remains the test that
counts. macOS and Linux ARM64 packages are built separately and are added to the release once they have been
checked on their own platforms; until then the latest packages for those platforms are 2.5.0. Windows installers
are unsigned.

Added after publication, as the GitHub release records: the Linux ARM64 package on 2026-11-13, built from
`eef7514` (2.6.0 with a vLLM context-size selector), and the macOS Apple Silicon package on 2026-11-14, built from the
unchanged `v2.6.0` source. Each has its build guide and checksums among the release's assets.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **2.6.0**
in Settings > About after launching.

Use the [tester guide](TESTING-2.6.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
