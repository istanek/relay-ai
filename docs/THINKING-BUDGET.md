# Thinking budgets for local llama.cpp models

Living document (2026-10-01). How Low and Medium cap the thinking of a local
llama.cpp model, how that was found out on the app's own `llama-server`, and the
measurements the budgets and the closing message were chosen from.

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
- The app keeps the build each server's `/props` last named, by address
  (`rememberBuild` / `knownBudget` in `lib/reasoning.ts`, process memory). A run
  whose `/props` probe gets no answer within 2 s, and the model menu, use the last
  build known instead of running Low and Medium without a cap; the next answer
  replaces it, also with an older build at the same address. Whenever the app reads
  its own server's `/props` (when a model it loads is ready, and on each check of the
  local server) it reads the build again. While nothing is known yet, the app's own
  llama-server (the local connection's address) gets the budget anyway: an older
  build ignores the field, and one that rejects it gets the request again without it.
- When the budget runs out llama-server appends `reasoning_budget_message` and ends
  the thinking; the model then answers or calls a tool. The message is "Thinking
  budget reached. My reply is now only the tool call or the final answer, without
  showing any more work." (25 tokens on Laguna) and shows in the thinking panel. It
  replaced "I have reached my thinking budget, so I will stop here and act on what I
  have." (21 tokens), after which Laguna, asked for its working, derived a cut problem
  again in its reply and called the tool with a wrong number (see "The closing
  message in a round with a tool").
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
  (6,331 deltas = 6,331 tokens by the server's own `/tokenize` on b10360). The
  closing message is the server's, not the model's thinking: when the thinking ends
  with it, its deltas are not counted, so a thought cut at the budget counts exactly
  the budget (1,024, where `/tokenize` of the panel's text gives 1,049). b10360 names
  its build in every chunk (`system_fingerprint`), so a request cut short (Stop,
  Send now, a dropped stream) counts the thinking it streamed, without the final
  timings. The run's `stats.speed` keeps `reasoningLevel`, `reasoningBudget`,
  `reasoningPerRequest` (median) and `reasoningMax`; Diagnostics > Speed shows one row
  per model and level with the budget and the thinking per request.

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
153). Times are from dispatch; two values are the two seeds. "+ message" is the first
closing message; thinking tokens are `/tokenize` counts of the thinking text, message
included.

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

## The closing message in a round with a tool

The independent check found that after the cut in a round that should call a tool,
Laguna went on working the problem out in its visible reply (563 tokens, then the
call). `scripts/probe-reasoning-budget.mjs --phase=tool --repeat=3` (plus `--refs`
and `--message` for the candidates), local measurement in two sessions on the shared
machine (decode 50-83 tok/s): Laguna-XS-2.1-Q4_K_M, b10360, `--ctx-size 16384`,
temperature 0.3, seeds 1-3, the app's Low (1,024 tokens and the message), one tool
`record_answer`, the 3 by 10 domino count (571) asked as "Work it out, then call
record_answer with the number" (the check's prompt) and as "Call record_answer with
the number". Text is the reply's tokens before the call; three values are the seeds.

| Closing message | Work it out: text | Call only: text | Right number | Time to the call (s) |
| --- | --- | --- | --- | --- |
| before: "I have reached my thinking budget, so I will stop here and act on what I have." | 877 / 259 / 967 | 477 / 444 / 507 | 3 of 6 (895, 0, 614 when asked for the working) | 21.0-35.5 |
| **after: "Thinking budget reached. My reply is now only the tool call or the final answer, without showing any more work."** | 364 / 325 / 1,159 | 360 / 463 / 456 | 6 of 6 | 19.6-37.3 |
| "Thinking budget reached. I won't reason any further, here or in my reply: I'll make the tool call or give the final answer right away." | 426 / 348 / 1,192 | 478 / 479 / 397 | 6 of 6 | 21.8-36.5 |
| "Thinking budget reached. My reply starts directly with the tool call or the final answer, using my best result so far, with no restating, calculating or explaining." | 590 / 32 / 515 | 415 / 406 / 779 | 5 of 6 (0 after 32 tokens) | 18.0-27.9 |
| "Thinking budget reached. Reply now with the tool call alone, or the final answer alone, using my best result so far." | 416 / 504 / 666 | 488 / 420 / 459 | 5 of 6 (125,811) | 22.8-26.0 |
| none, High without a budget (thought 2,189 and 3,084 tokens), seed 1 | 462 | 610 | 2 of 2 | 40.9 / 60.5 |
| none, Off, seed 1 | 1,053 | 1,013 | 0 of 2 (614, 615) | 13.6 / 13.6 |

The first three rows are one session, the rest the other. Without a tool the answer
after the cut stayed short and right with every message (64-114 answer tokens, seed 1).

Reading:

- Laguna writes out a solution before the call even when nothing cut its thinking
  (High: 462 and 610 tokens). That part of the reply is its answer style, and no
  closing message removed it; the check's 563 tokens are close to what High writes.
- What changes is what it writes: after the first message it derived the problem
  again from the start, as with thinking off (877 and 967 tokens), and the number was
  wrong in all three rounds that asked for the working. After the new message the
  reply was the write-up High gives, and the number right in all six rounds.
- Telling it to go on with its best result so far made it commit to a wrong number
  twice, once at once (`record_answer(0)` after 32 tokens): a round cut before the
  model has its result cannot both act at once and be right.
- Low still reached the call after 20-37 s, against 41-61 s for High.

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
  field keeps On and Off, except on the app's own server while its build is not known
  yet, which gets the budget. A server-wide `--reasoning-budget` in `LLAMA_EXTRA_ARGS`
  still applies to requests without a budget (High, Auto). The independent check
  found that the per-request field overrides it both ways (server 128: field 64 gave
  64, 256 gave 256, -1 the server's 128).
- The closing message was measured on one problem with one tool, on Laguna only; how
  Qwen3.8 answers after a cut is not measured. In the app's own agent rounds Low's cap
  rarely cuts at all (the check's run on Laguna thought 536 tokens in its first round).
- The build memory lives in the app process: after a restart the first run on a server
  other than the app's own reads `/props` again (the app's own one is read when its
  model is restored).
- `reasoning_control` with `/v1/chat/completions/control` (ending the thinking of a
  running request) exists in b10360 but is not used.
