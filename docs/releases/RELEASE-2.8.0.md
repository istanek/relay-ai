# Relay AI 2.8.0

Relay AI 2.8.0 is about coding tasks that a coordinator hands to a coding worker. The worker now repairs what its
own verification finds instead of handing every failure back, a task that keeps failing the same checks stops
instead of starting another worker, and a wrong check is corrected before any code is changed for it. A browser
check can set a slider, a date or a colour, a check that changes something and returns it counts as proof, and a
requirement recorded with the wrong kind can be corrected.

## Coding tasks

- **A coding worker repairs what its own check finds.** A failed `verify_task` no longer ends the worker's batch.
  The worker fixes what belongs to its batch and verifies again; in 2.7.0 every failure went back to the
  coordinator and cost a review and a new batch. The batch ends when the checks pass, when the same checks fail
  twice in a row, or when the worker answers.
- **A coding task that keeps failing the same checks stops.** When two batches in a row end with the same checks
  failing, the coordinator is warned; after three, no further worker starts until a check is corrected or you write
  something new. Continue does not start the count again.
- **A wrong check is corrected before code changes.** A check is the coordinator's work and can be wrong. When a
  check and the assignment or your request disagree, the worker hands both back instead of choosing, and the
  coordinator corrects the check before it sends out the next batch, so that a correct page is not rewritten to
  pass a wrong check.
- **A page's checks are written once the page exists.** The coordinator records what you asked for before it sends
  the work out, and writes its browser checks of a new page after the worker has returned and it has read the page,
  with the selectors that are in it. In 2.7.0 it wrote them first and had to invent the page's ids and structure.
  A page that already exists is read first, and its checks may still come before the work. This is part of the
  coordinator's instructions, not a rule the application enforces: how closely it is followed depends on the model.
- **A failed verification is not repeated on unchanged work.** Each verification is saved with a digest of what it
  ran on, so an answer given after a failed `verify_task` no longer runs the same checks again.

## Checks and proof

- **A round trip proves a behavior.** The verifier looks at the page before each step that uses its controls, not
  only at the fresh page. A check that changes something and returns it ("press End, click Reset, read 50") now
  counts as proof that the last step works; in 2.7.0 it was set aside as already true before its steps. A state
  that only a reload brings back, and a value that no step changes, still do not count.
- **A check fills a slider, a date and a colour.** `fill` in a browser check takes the same fields as the browser
  tool's `fill`: the value of a range, date or colour input is set in one move and the page receives the `input`
  and `change` events. This replaces the rule of 2.7.0 that a slider moves only with focus and key presses, which
  is a different interaction: three presses of an arrow are three moves, not one move of 3.
- **A requirement's kind can be corrected.** A requirement the agent recorded as a behavior, but which is about how
  a file is written ("the total is computed, not written as a constant"), could never be proven: nothing done with
  the page shows it, and a check of the file did not count for a behavior. The agent now corrects such a
  requirement to an artifact with a reason. The requirement's text stays fixed, and Run details lists the
  correction under "Corrected requirement kinds".
- **A coding coordinator is not pointed at a check it cannot write.** What a requirement still needs is said in the
  checks its contract takes: for a coding task the sentence no longer offers a command.
- **The browser tool says when it set a value.** After `fill` on a slider, a date or a colour the reply reads
  "Set e1 (slider: Design) to '60'" instead of "Typed 2 characters into e1".

## For developers

- **Repeated failure is one pure rule.** `lib/harness/codingDeadEnd.ts` (`failureStreak`, `detectCodingDeadEnd`)
  counts how many verification outcomes in a row failed the same checks under the same contract. It is applied
  across a task's batches (`codingDeadEndState`) and inside one batch (`closeVerifiedWorkerBatch`).
- **A batch's outcome is saved, not rebuilt from the chat.** `recordCoordinatorVerification`
  (`lib/review/codingVerification.ts`) stores the coordinator's result of each batch with its contract digest in
  `coding_batch_verifications`; the handback's `deadEnd` field carries the level and the count only.
- **A verification names its inputs.** `Verification.inputs` is a digest of the contract, files, project checks and
  sources it ran on; one comparison says whether running again would repeat a failure.
- **One list of what `fill` takes.** `FILL_INPUT_TYPES` in `electron/browser-acceptance-contract.js` is handed to
  the verifier and to the browser tool's page agent.
- **The verifier carries out one step in one function** (`carryOut` in `electron/html-verifier.js`) and observes
  the assertion before each step that uses the page's controls.
- **The contract.** `KIND_CORRECTION` and `Requirement.corrected` in `lib/harness/contract.ts`; `revise_checks`
  takes a fourth list, `kinds`; `correctedKinds` is the one reader for the completion note, Run details and the
  Obsidian report; the task event is `kinds_corrected`. `behaviorProofInWords` (`lib/harness/checks.ts`) is the one
  sentence the tool description and a requirement's status share.
- **The order of a coding contract** is said in one place, `codingInstruction`
  (`lib/team/codingOrchestrationState.ts`).
- The role flag that said a worker does not repair is gone from `lib/team/workerPolicy.ts`; what each role may call
  is unchanged.
- [HARNESS.md](../HARNESS.md) describes every rule above with the file and symbol that holds it;
  [ARCHITECTURE.md](../ARCHITECTURE.md), sections 5 and 6, has the module map. The runs these changes were measured
  on, and what is left open, are in [the report of the live runs](../reports/LIVE-RUNS-2026-11-25.md).

## Models and platforms

Model quality still matters: these rules make the outcome of a run honest, they do not make every model able to
finish every long task. A passing verification proves the recorded checks. A browser check reads whether an element
is there and visible, its text, a form value or a count; it does not read a style or a size.

This release provides Windows installers for x64 (Intel/AMD) and ARM64. The ARM64 installer is cross-built and
checked for its architecture on the x64 build machine; running it on a Windows ARM computer remains the test that
counts. macOS packages are built separately and are added to the release once they have been checked there; until
then the latest package is 2.7.0 for macOS on Apple Silicon. Windows installers are unsigned.

Linux ARM64 packages (AppImage and tar.gz) are attached, built and checked on Linux ARM64. They contain one fix
that follows the `v2.8.0` tag: on Linux with Wayland, **Screenshot** and **Share screen** stopped with "Listing
windows took too long", because Electron never finishes listing windows and screens together there. The desktop's
own dialog (xdg-desktop-portal) now chooses the screen or window; Relay lists that choice as **Chosen in the system
picker**, and selecting it starts the capture. Checked on Hyprland. Windows, macOS and Linux on X11 are unchanged.
See [Screen sharing in the Linux guide](../LINUX-PREVIEW.md#screen-sharing). Linux packages are unsigned.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **2.8.0**
in Settings > About after launching.

On Linux, close Relay AI, make the AppImage executable and start it in place of the previous one; the profile,
chats, bot settings and workspace stay where they are.

Use the [tester guide](TESTING-2.8.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
