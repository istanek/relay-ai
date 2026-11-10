# Testing Relay AI 2.5.0

Check Settings > About shows **2.5.0**. Use a separate workspace and keep the
failed run record if something goes wrong. Record the model used by each bot.

## Windows ARM64: native validation still required

Use the ARM64 installer on an actual Windows ARM machine. Architecture checks
from the x64 build machine do not establish native execution. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and workspace selection survive an upgrade.
3. Settings > About reports 2.5.0 and diagnostics report ARM64.
4. A short cloud-model chat works, then the team task below completes.
5. The web preview and image/PDF output links open correctly.
6. Stop settles an active task; it stays stopped until you explicitly continue.

If testing local inference, record the llama.cpp architecture, model and context
size. A local model startup failure and an application startup failure are
different results; include the corresponding logs.

## Team task for both architectures

Send to Spark in a new chat:

> Build a polished local demo called Night Shift Studio in night-shift/index.html.
> Ask Mia to implement it and Einstein to review the final source independently.
> Include three coffee products priced at $18, $20 and $19, filtering, quantity
> controls, removal, a persistent cart and a clearly labelled demo checkout.
> Preserve unrelated files. Test exact totals ($18, $36, back to $18, and $57
> for one of each product), persistence after reload, keyboard focus when changing
> quantities and no horizontal overflow at 360px. Use real browser checks, fix
> failures, and give me a clickable preview. Save a short progress.md with the
> final checks and remaining issues, if any. Keep working through the batches
> without asking me to continue unless you need information only I can supply.

Expected: Mia's batches return to Spark, final review corresponds to the last
edit, the preview opens, and the reported totals and persistence really work.
The completed plan, final answer and progress.md should agree. An intermediate
worker finding is not automatically a failed overall task.

## Stop, reload and continue

Ask for another feature. After a worker saves a change, press Stop. Confirm the
task stops, close/reopen Relay, then explicitly ask it to continue. Existing
files and requirements should survive; the agent should inspect and finish the
remaining work. No automatic restart should happen while the task is stopped.

## Planning, team selection and typed continuation

First discuss a small website with Spark and explicitly ask it to wait before
implementing. In the same chat, ask it to choose a team and build the prototype.
Confirm the proposed coding team. The existing chat and requirements should
remain, and the implementation worker should appear. Stop during implementation,
then type `ok, muzes pokracovat`. The original task and acceptance checks should
remain and the coding worker should finish the remaining work.

For the StavSpis prototype, ask the browser to create a project and open its
detail by clicking its title. Its checklist controls should be discoverable.

## Linux ARM64

Use the AppImage or extracted tar.gz on the supported test platform described
in [Linux preview](../LINUX-PREVIEW.md). Local models should show **Linux · vLLM**.
Register a compatible checkpoint and runtime, then check Load, a real local
chat, Stop, settings persistence and optional model restoration after restart.
Do not run a separate server on the same port while testing managed loading.

## Reporting a failure

Send the prompt, approximate duration, OS/architecture, About version, bot
models and the full run export from Run details. Include a screenshot for UI
problems. Keep API keys and unrelated private data out of the report.
