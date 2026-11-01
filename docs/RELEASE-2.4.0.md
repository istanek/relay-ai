# Relay AI 2.4.0

Relay AI 2.4.0 adds a tabbed team workspace, recorded collaboration maps and
Spectre run diagnostics. It also improves connection editing, dark-theme controls,
web read retries, model publication and Windows process cleanup. All platform
packages use the same source revision and README, including the macOS fixes
already delivered in 2.3.0.

## Team workspace

- **Team**, **Browser** and **Code & files** share one resizable panel. A new task
  opens Team; background browser and file updates preserve the tab you selected.
- The map shows actual assignments, worker states, delivered results and retrieved
  context. Selecting an agent shows its task and related source chats. Deep maps
  keep selected-agent details visible, and narrow screens retain usable controls.
- Sequential work after a worker reaches its limit reuses the original card when
  the recorded bot, parent, role and timing identify one unambiguous predecessor.
  **Previous attempts** keeps links to earlier chats. Concurrent or ambiguous work
  stays separate. Grouping the display does not reset or merge execution history.
- Unsaved file edits are protected when changing tabs or closing the panel. Stop,
  file saving after Stop and returning to an existing preview remain available.

## Spectre: run diagnostics

Spectre is the passive diagnostic view in **Run details**. It distinguishes model
waiting/output, tools and review, pending approval, worker activity and terminal
states. It can flag no recent updates, repeated steps without new evidence and
operations whose outcomes need review. A quiet model is not automatically failed,
and model output alone does not prove successful progress.

Opening the details reads recorded state; closing them stops polling. Spectre
does not make background model calls, restart agents, reset budgets, repeat actions
or bypass approvals. A coordinator can decide to assign a new worker after a
failed attempt, subject to the existing permissions and limits. See
[the Spectre guide](RUN-HEALTH.md).

## Connection and appearance fixes

- The macOS application menu retains **Relay AI** after the embedded server starts,
  instead of displaying the internal `next-server` process name.
- **Advanced options** remains open while typing or pasting a server URL, clearing
  it and editing the model. Focus, manual toggles and unsaved drafts are retained.
- Conflict recovery in Settings and **Cancel routing** use readable theme-aware
  buttons instead of light native controls on a dark background. The conflict
  action has its own compact size instead of stretching across the page.
- Connections identify their service and mark loopback addresses as **This
  computer**. Local Ollama uses a server icon. Ollama on port 11434 and the app's
  llama.cpp server on port 8080 are separate services, not duplicate model entries.
- Fixer's computer-repair controls explain their individual approval requirements.

## Reliability

- Web reads use bounded retries for transient responses, honor Retry-After and
  remain interruptible. Retries retain DNS, deadline and task-admission checks.
- Windows model publication retries transient file-sharing conflicts, verifies
  bytes and responds to Stop without overwriting an unrelated destination.
- Process cleanup, tool execution policy, run dispatch and mock reliability
  scenarios have expanded regression coverage. Mock reports are not live-model
  quality measurements.
- Existing Jev review recovery, revised-answer history, Chrome pairing, context
  handling and macOS dependency/signing fixes remain included.

## Downloads and upgrades

- **Windows ARM64 and Intel/AMD x64:** installers and checksums on the
  [GitLab 2.4.0 release](https://gitlab-master.nvidia.com/istanek/relay-ai/-/releases/v2.4.0).
- **macOS Apple Silicon and Intel:** a separate
  [GitHub macOS 2.4.0 release](https://github.com/istanek/relay-ai/releases/tag/v2.4.0-macos),
  with DMG/ZIP files, checksums and the same README.

Quit Relay AI before installing. Windows setup retains the existing profile and
workspace. On macOS replace the app in Applications; the profile is separate.
Windows builds are unsigned. macOS builds use an ad-hoc signature and are not
Apple-notarized. Native macOS sharing remains read-only; Chrome control uses the
separate paired extension.

Configured limits are preserved during an upgrade. **0** removes the selected
main-task request/time limit; delegated consultation workers currently have a
separate five-minute limit. A new worker attempt is distinct from resuming the old
run and does not reset the parent task's allowance. Saving settings does not restart
a stopped task. Review unfinished work before continuing it.
