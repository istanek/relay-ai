# Thinking budgets for local llama.cpp models

Living document (2026-10-01). How Low and Medium cap the thinking of a local
llama.cpp model, how that was found out on the app's own `llama-server`, and the
measurement the budgets were chosen from.

## What the app does

- A llama-server whose `/props` `build_info` is b10360 or newer caps thinking per
  request (`capsThinking` in `lib/reasoning.ts`). For such a server and a chat
  template that thinks, Reasoning levels mean:

  | Level | Request fields | Qwen3.8 / ThinkingCap | Laguna-XS-2.1 |
  | --- | --- | --- | --- |
  | Off | `enable_thinking: false` | no thinking | no thinking |
  | Low | `enable_thinking: true`, `reasoning_budget_tokens: 1024`, closing message | + `reasoning_effort: low` | budget only |
  | Medium | as Low with 2048 | + `reasoning_effort: medium` | budget only |
  | High | `enable_thinking: true`, no budget | template default (xhigh), like On | thinks without a cap |
  | Auto | as before: the template's own default | thinks at xhigh | thinking off |

  An effort is sent only to a template that reads one; High sends one only where the
  template names `high` (gpt-oss) or takes any value. Max (a saved older choice) is
  unchanged. Recovery after an output limit and closing answers still switch thinking
  off, titles and summaries too.
- When the budget runs out llama-server appends `reasoning_budget_message`
  ("I have reached my thinking budget, so I will stop here and act on what I have.")
  and ends the thinking; the model then answers or calls a tool. The message counts
  as thinking (about 21 tokens on Laguna) and shows in the thinking panel.
- The model menu offers Connection setting / Off / Low / Medium / High for the app's
  llama-server while it serves a thinking model and caps thinking; otherwise the
  previous On / Off. The collapsed menu names the level ("· low reasoning"), and the
  note under the choice says where the thinking stops. Settings > Connections >
  Reasoning on the Local connection offers Auto / Off / Low / Medium / High under
  the same condition (a saved Max stays visible). Older builds keep everything as before.
- A server that rejects `reasoning_budget_tokens` (HTTP 400/422 naming it) gets the
  request again without it, remembered per server (`provider.fallback` kind
  `thinkingBudget`).
- Telemetry: each `run.round` log line carries `reasoningBudget` (what that request
  sent) and `reasoningTokens` (thinking tokens it produced). llama.cpp reports no
  thinking count, but streams one delta per token, so the app counts the deltas
  (6,331 deltas = 6,331 tokens by the server's own `/tokenize` on b10360). The run's
  `stats.speed` keeps `reasoningLevel`, `reasoningBudget`, `reasoningPerRequest`
  (median) and `reasoningMax`; Diagnostics > Speed shows one row per model and
  level with the budget and the thinking per request.

## How per-request support was established

`C:/llama/llama-server.exe` (version 10360, 48d22e295, Windows arm64) is the
legacy path `lib/nativeRuntime.ts` falls back to when no runtime is saved; this
machine has no managed runtime in the agent home.
Its `--help` documents only the server-wide `--reasoning-budget N` and
`--reasoning-budget-message`. The strings of `llama-server-impl.dll` also name
`reasoning_budget_tokens`, `thinking_budget_tokens`, `budget_tokens`,
`reasoning_budget_message`, `reasoning_control` and `/v1/chat/completions/control`.

`scripts/probe-reasoning-budget.mjs --phase=detect` started that binary with
Laguna-XS-2.1-Q4_K_M on an ephemeral loopback port (ctx 16384, the app's flags) and
sent the same streamed request with thinking on and a budget of 64 in each candidate
field:

| Field | Thinking tokens | Honored |
| --- | --- | --- |
| none (baseline) | 6,331 | — |
| `thinking_budget_tokens: 64` | 64 | yes |
| `reasoning_budget_tokens: 64` | 64 | yes |
| `reasoning_budget: 64` | 5,046 | no |
| `chat_template_kwargs.reasoning_budget: 64` | 5,046 | no |
| `thinking: {type: "enabled", budget_tokens: 64}` | 5,046 | no |
| `reasoning_budget_tokens: 64` + `reasoning_budget_message` | 77 (64 + message) | yes, message appended |

So the budget is per request; no server restart is needed and the launch is unchanged.
The app sends the native name `reasoning_budget_tokens`.

## Measurement

`scripts/probe-reasoning-budget.mjs --phase=measure --repeat=2 --message`, local
measurement on this N1X machine (shared, other jobs running): Laguna-XS-2.1-Q4_K_M,
b10360, `--ctx-size 16384`, temperature 0.3, seeds 1 and 2, one fixed prompt ("In how
many different ways can a 3 by 8 rectangle be tiled with 1 by 2 dominoes?", answer
153). Times are from dispatch; two values are the two seeds.

| Level | First answer token (s) | Thinking tokens | Thinking chars | Total (s) | Answer tokens | Decode tok/s | Correct |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Off | 0.4 / 0.1 | 0 / 0 | 0 / 0 | 2.2 / 1.7 | 135 / 123 | 76 / 79 | yes |
| 512 | 6.6 / 7.1 | 512 / 512 | 1,921 / 2,132 | 7.8 / 8.5 | 97 / 104 | 79 / 73 | yes |
| 512 + message | 6.8 / 7.2 | 533 / 533 | 2,002 / 2,213 | 7.5 / 8.1 | 60 / 68 | 80 / 75 | yes |
| 1024 | 13.2 / 14.0 | 1,024 / 1,024 | 3,741 / 3,990 | 16.6 / 15.7 | 254 / 118 | 77 / 73 | yes |
| **Low: 1024 + message** | 14.0 / 14.1 | 1,045 / 1,045 | 3,822 / 4,071 | 15.0 / 15.0 | 71 / 68 | 75 / 75 | yes |
| 2048 | 28.9 / 30.6 | 2,048 / 2,048 | 7,363 / 7,846 | 34.0 / 35.2 | 347 / 293 | 71 / 67 | yes |
| **Medium: 2048 + message** | 29.2 / 30.1 | 2,069 / 2,069 | 7,444 / 7,927 | 30.3 / 31.0 | 68 / 64 | 71 / 69 | yes |
| 4096 | 62.0 / 58.1 | 4,096 / 3,798 | 14,486 / 13,187 | 64.1 / 65.8 | 127 / 378 | 66 / 64 | yes |
| 4096 + message | 62.2 / 61.4 | 4,117 / 3,798 | 14,567 / 13,187 | 63.6 / 67.9 | 92 / 378 | 66 / 62 | yes |
| **High: no budget** | 77.6 / 61.8 | 5,046 / 3,798 | 17,136 / 13,187 | 83.9 / 68.3 | 383 / 378 | 65 / 61 | yes |

The detection baseline of the same request thought 6,331 tokens and answered after
100.4 s. Thinking length without a budget varied from 3,798 to 6,331 tokens between
runs of one prompt.

Reading:

- Time to the answer is almost exactly the budget over the decode rate; the budget
  is exact (512, 1,024, 2,048), plus the message.
- 4,096 capped only the longest unbounded runs (seed 2 ended at 3,798 by itself), so
  it is hardly different from High; 2,048 sits between Low and High. Hence Low 1,024
  and Medium 2,048 instead of the suggested 4,096.
- The closing message shortened the answer after the cut (68-71 instead of 118-254
  tokens at 1,024) and the totals by up to 4 s; every answer was right with and without it.
- This prompt does not show a quality loss: Off was right too (Laguna knows the
  result). Quality under a budget on agent rounds is not measured here.

## Limits and open points

- Not measured on ThinkingCap-Qwen3.8-27B (10-14 tok/s): there Low caps a round's
  thinking at about 75-100 s and Medium at 2.5-3.5 min, and the template's own
  `reasoning_effort` low/medium shortens it before the cap. The owner can measure the
  app's exact Off / Low / Medium / High requests against his loaded server (it then
  starts nothing): `node --experimental-strip-types --no-warnings --import
  ./tests/register.mjs scripts/probe-reasoning-budget.mjs --url=http://127.0.0.1:8080/v1 --phase=app`.
- Qwen3.8's template writes the effort at the start of its system block, so switching
  between levels re-processes the whole prompt once (as switching thinking on and
  off always did). On Laguna, Low, Medium and High render the same prompt.
- b10360 is the oldest build known to work; an older build that also supports the
  field keeps On and Off. A server-wide `--reasoning-budget` in `LLAMA_EXTRA_ARGS`
  still applies to requests without a budget (High, Auto); whether the per-request
  field overrides it was not tested.
- `reasoning_control` with `/v1/chat/completions/control` (ending the thinking of a
  running request) exists in b10360 but is not used.
