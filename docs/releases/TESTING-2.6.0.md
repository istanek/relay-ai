# Testing Relay AI 2.6.0

Check that Settings > About shows **2.6.0**. Use a separate workspace folder, and keep the run record if something
goes wrong: **Download diagnostic run record** in Run details. Note the model each bot uses.

## Windows ARM64: native validation still required

Use the ARM64 installer on an actual Windows ARM computer. Architecture checks from the x64 build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 2.6.0 and diagnostics report ARM64.
4. A short chat with a cloud model works, then the team task below completes.
5. The web preview and image output links open.
6. Stop settles an active task, and it stays stopped until you continue it.

If you test local inference, record the llama.cpp architecture, the model and the context size. A local model that
fails to start and an application that fails to start are different results; include the matching logs.

## Team task with a contract

Send to Spark in a new chat:

> Build a polished local demo called Night Shift Studio in night-shift/index.html.
> Ask Mia to implement it and Picaso to create one hero image, night-shift/images/hero.png.
> Include three coffee products priced at $18, $20 and $19, filtering, quantity
> controls, removal, a persistent cart and a clearly labelled demo checkout.
> Test exact totals ($18, $36, back to $18, and $57 for one of each product),
> persistence after reload and no horizontal overflow at 360px. Use real browser
> checks, fix failures, and give me a clickable preview.

What to look for:

- **The contract.** Run details shows the requirements as the agent recorded them and how many checks passed. The
  totals and the persistence are behavior: their checks click, fill or reload. A check that only looks at the
  opened page should not be the only proof of a behavior.
- **The specialist.** Picaso's run writes `night-shift/images/hero.png` and no other file. Mia's batches return to
  Spark.
- **The review.** After a batch returns, Spark reads the changed source before it verifies: after a repair, the
  lines around what changed and not the whole file. If a run stops at this point, its notice says "Code review
  incomplete" and names the missing step.
- **A review you asked for.** If your prompt also asks a teammate to review the result, every repair after a
  review is followed by one more review of the repaired files. That takes time but needs no Continue from you: a run
  that ends while it is doing this is a failure to report.
- **A corrected check.** If the agent replaces a check, Run details lists it under "Replaced checks" with the
  reason.
- **Text on the page.** A check for text compares what the page shows, capitals from CSS included. A worker that
  rewrites a page's wording or styling only to make a text check pass is worth reporting, with the check.
- **Weak checks.** A passing check whose result says it "was already true before the steps ran" proves nothing
  about the controls, and a behavior whose checks all say so stays unproven ("needs a check whose steps make it
  true"). A run that completes with such a behavior counted as covered is a failure to report, with the run record.
- **The end.** A completed run has every requirement covered by passing checks, and the preview opens and behaves
  as the answer says. A run that ends "Review needed" or at a limit says why; Continue resumes the same task with
  the same requirements.

A teammate's intermediate finding is not a failed task. Judge the final state.

## Limits and Continue

For one test, set **Tool rounds per attempt** in Settings to a small number (or **Time per attempt** to a short
time) and start a task that cannot finish within it. The run should end with a closing answer that says what was
done and what was not, not with an error. Press Continue: the task goes on from the recorded state and does not
start over. Set the limit back afterwards.

## Stop, close and continue

Ask for another feature. After a worker saves a change, press Stop. Confirm that the task stops, close and reopen
Relay AI, then ask it to continue. Files and requirements survive, and nothing restarts by itself while the task is
stopped.

## Built-in browser

Ask a bot to open the preview, add one of each product and report the total. In Run details a browser call should
list several actions (a click-through done one action a call is worth reporting, with the model's name); the
reported total must match what the page shows.

The browser tool and a task's browser checks use the same steps (`click`, `fill`, `select`, `focus`, `press`,
`reload`, `viewport`, `wait`, `wait_for`). A browser call refused because of an unknown action, for example `type`
from a chat that began in an earlier version, should be corrected by the agent in its next step; if it keeps being
refused, report it with the model's name.

## macOS and Linux ARM64

When packages for these platforms are added to the release, use the [macOS guide](../MACOS-PREVIEW.md) or the
[Linux guide](../LINUX-PREVIEW.md), check About, a short chat, and the team task above. On Linux, Local models
should show **Linux · vLLM**.

## Settings

Open Settings, type a new API key into a connection without saving, switch to Accounts and MCP, add or remove an MCP
server there, then press Save settings. The save should go through and keep the key you typed. Settings should ask
you to "Reload saved values (discard this draft)" only when the same settings were really changed elsewhere, for
example in a second window.

## A coding task from another bot's chat

In a new chat with a bot that is not the coordinator, ask for a small page with a test, and in the dialog "Choose
who writes the code" pick the option where the coding worker writes it and the coordinator reviews. The worker
should start; a run that ends at once with "No coding worker has run" is a failure to report.

## Jev and the reviewer

In the team task, the reviewer usually tests the page one action after another. Its review in Run details should not
read "Jev: not enough evidence" or "Partial review" only because the reviewer worked carefully; if it does, report it
with the run record, since this is the first release that sends Jev every result that fits.

## Two chats on one local model

With a local model, start a long answer in one chat and, while it is generating, send a request in a new chat that
another bot should handle. The new chat waits until the model is free and is then routed as usual; ending up with the
current bot only because the model was busy is a failure to report.

## Small things in the chat

- In a new chat, type a second message while the agent works: its chip above the composer leaves as soon as the
  message appears in the chat.
- Right after starting Relay AI, press Share screen: the picker opens.
- A run that ends with "Review needed" says why in the banner itself.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys and unrelated
private data out of the report.
