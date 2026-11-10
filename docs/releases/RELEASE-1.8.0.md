# RTX SPARK AI 1.8.0

Fixer joins the default team for computer troubleshooting. Suggested transfers
now let you keep the current bot and model, and remote model connections over
Tailscale are available directly in Settings.

Changes since [1.7.0](RELEASE-1.7.0.md).

## Fixer: diagnose first, approve repairs

- Fresh profiles include Spark, Elon, Einstein, Picaso, Mia and **Fixer**. Existing
  profiles receive Fixer once without replacing customized bots. Deleting Fixer
  keeps it deleted.
- Fixer starts with read-only system diagnostics and workspace reading. It can
  inspect OS/architecture, CPU, memory and known executable locations. Finding an
  executable does not establish its version or prove that it works.
- **Bot settings > Computer access > Add folder** opens the desktop folder picker
  for up to eight additional read-only folders. Cancel adds nothing; **Save bot**
  applies the selected folders. Browser-only sessions retain manual path entry.
- **Allow repair commands** enables shell commands and managed Python/Node runtime
  setup. Each command or installation requires confirmation, even with global
  approvals set to Auto. Declining prevents that action.
- Troubleshooting profiles retain their restrictions and cannot delegate actions
  or use alternative mutation tools. Turn off repair commands or remove folders
  to reduce access. Imported profiles reset machine-specific folder grants and
  repair permission.

Approved commands run with your normal Windows permissions, which can extend
beyond the workspace and read-only folders. These folder settings are not an OS
sandbox, and enabling commands does not grant administrator access.

## Choose whether to transfer a task

Jev still recommends a permitted specialist from the bots' descriptions and role
instructions. Before moving to another bot, a compact dialog shows the current
and suggested bots, their models and connections, plus the reviewer for coding.

- **Transfer** starts with the suggested specialist.
- **Stay** uses the selected bot and its model for this request.
- Close or Escape preserves the draft and attachments without starting work.
- A request suited to the already selected bot proceeds without the dialog.
  Coding in the coder's own chat retains its independent review.

The dialog uses a plain close X. A routing suggestion grants no tool permissions;
normal action approvals and shared task limits still apply.

## Remote model connections over Tailscale

**Settings > Connections > Tailscale** shows devices visible to the installed
Tailscale client. Choose Ollama, llama.cpp, vLLM, LM Studio or another
OpenAI-compatible server, adjust its URL/port, and test its model list.

**Save settings** saves the filled form directly. **Add connection** lets you
prepare several servers before saving; switching Settings sections retains the
draft. Saved models appear in the model picker without restarting. Manual server
URLs remain available when local device discovery is unavailable.

Tailscale and the remote inference service must already be configured and
reachable. The helper does not install Tailscale, sign in, change firewall rules
or expose the harness remotely. See [setup and troubleshooting](../TAILSCALE.md).

## Clearer Jev evidence and usage

- **Run details > Jev usage** groups actual requests by purpose across the task,
  workers and Continue attempts. It includes routing, retries, provider-reported
  token counts and measured request time. **Settings > Diagnostics** adds a
  seven-day summary, including routing calls that did not start a task.
- Missing token counts stay unknown. Summed request time can overlap and is not
  task elapsed time; local usage records are not a provider invoice.
- Citation review pairs a trailing source list with the adjacent factual text.
  Comparison tables retain row and column labels while separating individual
  claims, so Jev evaluates assertions rather than a list of URLs or an entire table.
- A small repeatable CZ/EN evaluation checks routing, intended abstentions and
  source judgments. Its observed results and limitations are recorded in the
  [Jev quality report](../reports/JEV-QUALITY-2026-10-13.md); it is not a general accuracy score.

Jev remains advisory and does not rewrite answers. Research review is bounded:
missing or omitted evidence stays incomplete, and a received response is not a
correctness pass. The coding orchestrator and actual tests own code validation.

## Windows release checks

The release targets Windows ARM64 and x64, with ARM64 as the primary native test
host. Windows installers are unsigned; no macOS installer is included. Packaged
apps must exclude developer credentials, conversations, downloaded models and
test data, and retain the user's existing profile on update.

Validation covers regression tests, TypeScript, lint, production build/bundle
and isolated Electron workflows. Automated folder-picker checks exercise the
desktop bridge with a mocked Windows dialog result; they do not establish that
the Windows dialog itself was visually tested.

Final test counts, package audits, installer extraction/startup results and any
platform limits are recorded in the [technical handoff](../reports/TECHNICAL-HANDOFF-LOG.md).
An x64 test under Windows ARM emulation does not establish native Intel/AMD
behavior. Mock-provider tests verify harness behavior, not live-model accuracy.
