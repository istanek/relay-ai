# Testing Relay AI 2.7.0

Check that Settings > About shows **2.7.0**. Use a separate workspace folder, and keep the run record if something
goes wrong: **Download diagnostic run record** in Run details. Note the model each bot uses.

## Windows ARM64: native validation still required

Use the ARM64 installer on an actual Windows ARM computer. Architecture checks from the x64 build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 2.7.0 and diagnostics report ARM64.
4. A short chat with a cloud model works, then the task below completes.
5. Stop settles an active task, and it stays stopped until you continue it.

## A task whose checks press keys

Send to Spark in a new chat:

> Build a local power-allocation panel in power/index.html: three sliders (shields, engines, weapons) that share
> 100 points, so raising one lowers the others, and a total that always reads 100. Prove with real browser checks
> that the arrow keys, Home and End move a slider and that the total stays at 100. Give me a clickable preview.

What to look for:

- **The checks.** Run details shows checks that focus a slider and press ArrowUp, ArrowDown, Home or End. A run
  that adds number inputs or buttons to the page only so that it can test it, that fills a slider in a check, or
  that says a check cannot press these keys, is worth reporting with the run record.
- **Raising one lowers the others.** That requirement needs a check that reads another slider after the keys. One
  covered only by the total, or by the slider the keys moved, is worth reporting with the run record.
- **A corrected check.** If the agent replaces a check, Run details lists it under "Replaced checks" with the
  reason, and the replacement belongs to the same requirement as the check it replaced.
- **The end.** A completed run has every requirement covered by passing checks, and the sliders in the preview
  behave as the answer says.

## The team task from 2.6.0

Repeat the team task of the [2.6.0 tester guide](TESTING-2.6.0.md) (Night Shift Studio with Mia and Picaso) on a
model you used then. The outcome should be at least as good; with a local model of a 16k to 32k window, note
whether the coordinator's requests fit better than before.

## A connection that breaks off

If you use a model through a VPN or another unstable connection, a request the server received only in part
should end with the banner **Request did not arrive**, saying that the connection broke off while the request was
being sent; Continue sends it again. A banner that blames the model for this is worth reporting with the app log.

## Limits and Continue

Set **Time per attempt** in Settings to a short time and start a coding task that cannot finish within it. The run
should end with a closing answer that says what was done and what was not, not with an error, and the status should
be the same whether the time ran out between two steps or while a command was running. Press Continue: the task
goes on from the recorded state. Set the limit back afterwards.

## Linux ARM64

When the Linux package is added to the release, open Local models: **Linux · vLLM** shows the context presets (8k
to 256k, or a custom size) beside each installed model, and a saved size applies to the next Load. Use the
[Linux guide](../LINUX-PREVIEW.md) for the rest.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys and unrelated
private data out of the report.
