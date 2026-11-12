# Thinking budgets for local llama.cpp models

Living document (2026-10-01). How Low and Medium cap the thinking of a local
llama.cpp model, how that was found out on the app's own `llama-server`, and the
measurements the budgets and the closing message were chosen from.

## What the app does

- A llama-server whose `/props` `build_info` is b10360 or newer caps thinking per
  request (`capsThinking` in `lib/models/reasoning.ts`). For such a server and a chat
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
  (`rememberBuild` / `knownBudget` in `lib/models/reasoning.ts`, process memory). A run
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
  have." (21 tokens). Neither makes Laguna act at once: after a cut it still writes
  out a solution in its visible reply before the call, as it does without a cap.
  Compared on the same cut thought the two messages were right equally often; see
  "The closing message in a round with a tool".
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
  thinking count. A thought the budget cut (its thinking ends with the closing
  message) counts as the budget: llama-server cuts it at exactly that many tokens
  (`/tokenize` of every cut thought on b10360 gave 1,024 or 2,048), and the message
  is the server's, not the model's thinking (`/tokenize` of the panel's text gives
  1,049). Any other thought counts its streamed deltas, about one per token: 6,331
  deltas were 6,331 tokens by the server's own `/tokenize`, but a delta can carry
  more than one token (the independent check saw a thought cut at 1,024 tokens
  arrive in 1,015 deltas), so that count is approximate and can be a little low.
  b10360 names its build in every chunk (`system_fingerprint`), so a request cut
  short (Stop, Send now, a dropped stream) counts the thinking it streamed, without
  the final timings. The run's `stats.speed` keeps `reasoningLevel`, `reasoningBudget`,
  `reasoningPerRequest` (median) and `reasoningMax`; Diagnostics > Speed shows one row
  per model and level with the budget and the thinking per request. The level is the
  run's own before any floor (`recordedLevel` in `lib/models/reasoning.ts`): `default` under
  Auto and `on` under On, which differ on a template that thinks only when asked.
  The running model's card in Settings > Local models (`GET /api/local-models/speed`,
  `modelSpeed` in `lib/agent/diagnostics.ts`) reads the same medians at the level the
  model's next run starts at (its model-menu choice, else the connection's, under
  LLM_ENABLE_THINKING); while none ran at it, all its recent runs, and the card says
  which ("median of 5 runs across Reasoning levels · none yet at Low reasoning").

## How per-request support was established

`C:/llama/llama-server.exe` (version 10360, 48d22e295, Windows arm64) is the
legacy path `lib/models/nativeRuntime.ts` falls back to when no runtime is saved; this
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
call). `scripts/probe-reasoning-budget.mjs --phase=tool` measures that round:
Laguna-XS-2.1-Q4_K_M, b10360, `--ctx-size 16384`, temperature 0.3, the app's Low
(1,024 tokens and the closing message), one tool `record_answer`, the 3 by 10 domino
count (571) asked as "Work it out, then call record_answer with the number" (the
check's prompt) and as "Call record_answer with the number". Text is the reply's
tokens before the call.

Two messages can only be compared on the same thought before the cut, and with the
same seed that thought still depends on the prompt cache the request finds. The
first measurement sent the previous message first in each (seed, prompt) group,
against a colder cache than the messages after it, so its thoughts differed from
theirs; its result (previous message 3 of 6 right, the new one 6 of 6) compared
different thoughts and does not hold. The tool phase now sends every request with
`cache_prompt: false`, rotates the order with the seed, keeps a hash of the thought
before the message and compares only rounds whose thoughts match (`pairs` in its
JSON).

Local measurement, 2026-10-01 on the shared machine (decode 54-73 tok/s),
`--phase=tool --repeat=10 --messages=previous,app`, seeds 1-10, both prompts: all 20
pairs were cut at 1,024 tokens with the same thought for both messages.

| Closing message | Right number | Text before the call, median (range) | Median text: work it out / call only | Time to the call, median (range) |
| --- | --- | --- | --- | --- |
| before: "I have reached my thinking budget, so I will stop here and act on what I have." | 14 of 20 | 781 (259-1,158) | 909 / 556 | 27.9 s (20.7-36.1) |
| now: "Thinking budget reached. My reply is now only the tool call or the final answer, without showing any more work." | 14 of 20 | 629 (244-1,654) | 946 / 518 | 26.5 s (21.9-42.0) |

Pair by pair both were right 11 times, only the new message 3 times, only the
previous one 3 times, neither 3 times; the new message's reply was the shorter in 11
of 20 pairs. Both replies begin alike ("I need to find the number of ways to tile a
3×10 rectangle with 1×2 dominoes. … Let me set up …"). Without a tool both answers
after the cut were short and right (seed 1).

The independent check's own controlled comparison (a 1-token warm-up of the same
request before each group, alternating order, thought hashes; seeds 1-6, both
prompts) had 9 pairs with the same thought: 8 of 9 right with either message (the new
one recorded 1,211 on seed 2 "call only", the previous one 116 on seed 6 "work it
out"); text before the call median 570 (423-843) with the previous message against
446 (301-973) with the new one; time to the call 24.6 s against 23.3 s. Through the
app's own wire
(`lib/models/provider.ts` `streamTurn` against b10360, random seeds) it measured 581, 1,661,
520 and 664 tokens of text before the call at Low, all right, and 943 tokens and a
wrong number (1,275) at Medium. In two whole app runs (`executeRun`, 25 tools, ctx
16384, Low) the first round was cut at 1,024 tokens, the text after it was 152 and 27
tokens, and then the model called a tool (a Python command that computes the count).

Without a cut (seed 1, earlier sessions): High thought 2,189 and 3,084 tokens, then
wrote 462 and 610 tokens before a right call, after 41 and 61 s. Off wrote 1,053 and
1,013 tokens and recorded 614 and 615 (in the check's session 2,982 tokens and 571
for "work it out"). Other wordings were tried only in the first, uncontrolled design
("I won't reason any further, here or in my reply …", "… using my best result so far,
with no restating, calculating or explaining", "Reply now with the tool call alone …,
using my best result so far"); none removed the write-up, and one asking for the best
result so far recorded 0 after 32 tokens. Their right counts are not comparable, for
the reason above.

Reading:

- No closing message makes Laguna act at once after a cut. It writes out a solution
  in its visible reply before the call, as it does without a cap, and does not follow
  "without showing any more work". Wording alone does not get there on this model;
  whether to do more is the owner's decision.
- The wording does not change how often the number is right: 14 of 20 with either
  message on the same thoughts here, 8 of 9 with either in the check's comparison.
  Where the 1,024-token cut falls in the model's working decides it.
- The new message stays. Its reply before the call was shorter on the median (629
  against 781 tokens here, 446 against 570 in the check's comparison) and the call
  came 1.3-1.4 s sooner, but not consistently (shorter in 11 of 20 pairs, longer on
  the median for "work it out"), so this is a tendency, not a measured gain.
- Low reached the call after 21-42 s, against 41-61 s for High.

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
  does not always cut (the first check's run on Laguna thought 536 tokens in its first
  round; the second check's two runs on the domino count were cut at 1,024).
- The build memory lives in the app process: after a restart the first run on a server
  other than the app's own reads `/props` again (the app's own one is read when its
  model is restored).
- `reasoning_control` with `/v1/chat/completions/control` (ending the thinking of a
  running request) exists in b10360 but is not used.
