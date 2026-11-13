# Thinking budgets for local llama.cpp models

How Low and Medium cap the thinking of a local llama.cpp model, and why the budgets
have the values they have.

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
  | Auto | the template's own default | thinks at xhigh | thinking off |

  An effort is sent only to a template that reads one; High sends one only where the
  template names `high` (gpt-oss) or takes any value. Max (a saved older choice) turns
  thinking on without a budget. Recovery after an output limit and closing answers
  switch thinking off, titles and summaries too.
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
  does not make Laguna act at once: after a cut it still writes out a solution in its
  visible reply before the call, as it does without a cap.
- The model menu offers Connection setting / Off / Low / Medium / High for the app's
  llama-server while it serves a thinking model and caps thinking; otherwise On / Off.
  The collapsed menu names the level ("· low reasoning"), and the note under the
  choice says where the thinking stops. Settings > Connections > Reasoning on the
  Local connection offers Auto / Off / Low / Medium / High under the same condition (a
  saved Max stays visible). A server that does not cap thinking keeps On and Off.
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
  more than one token (a thought cut at 1,024 tokens can arrive in 1,015 deltas), so
  that count is approximate and can be a little low.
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

## Why these values

`scripts/probe-reasoning-budget.mjs` measures what a llama-server does with a
thinking budget (`--phase=detect`, `measure`, `tool` or `app`). On b10360,
`reasoning_budget_tokens` and `thinking_budget_tokens` cap the thinking of one
request at exactly the budget, and other field names are ignored, so no restart or
launch flag is needed; the app sends the native name `reasoning_budget_tokens`. On
Laguna-XS-2.1 an unbounded thought ran 3,798 to 6,331 tokens, and the time to the
answer is almost exactly the budget over the decode rate. 4,096 capped only the
longest thoughts and was hardly different from High, so Low is 1,024 (an answer after
about 15 s on the measuring machine) and Medium 2,048 (about 30 s). The closing
message shortens the answer after the cut and does not change how often it is right;
in a round with a tool, no wording tried makes Laguna call the tool at once. The
measurements are in
[reports/THINKING-BUDGET-MEASUREMENTS-2026-10-01.md](reports/THINKING-BUDGET-MEASUREMENTS-2026-10-01.md).

## Limits and open points

- Not measured on ThinkingCap-Qwen3.8-27B (10-14 tok/s): there Low caps a round's
  thinking at about 75-100 s and Medium at 2.5-3.5 min, and the template's own
  `reasoning_effort` low/medium shortens it before the cap. The app's exact Off, Low,
  Medium and High requests can be measured against a loaded server, which the script
  then does not start: `node --experimental-strip-types --no-warnings --import
  ./tests/register.mjs scripts/probe-reasoning-budget.mjs --url=http://127.0.0.1:8080/v1 --phase=app`.
- Qwen3.8's template writes the effort at the start of its system block, so switching
  between levels re-processes the whole prompt once (as switching thinking on and
  off always did). On Laguna, Low, Medium and High render the same prompt.
- b10360 is the oldest build known to work; an older build that also supports the
  field keeps On and Off, except on the app's own server while its build is not known
  yet, which gets the budget. A server-wide `--reasoning-budget` in `LLAMA_EXTRA_ARGS`
  still applies to requests without a budget (High, Auto); the per-request field
  overrides it both ways (with a server-wide 128, a field of 64 gives 64, 256 gives
  256, and -1 the server's 128).
- The closing message was measured on one problem with one tool, on Laguna only; how
  Qwen3.8 answers after a cut is not measured. In the app's own agent rounds Low's cap
  does not always cut, because a round can end its thinking below 1,024 tokens.
- The build memory lives in the app process: after a restart the first run on a server
  other than the app's own reads `/props` again (the app's own one is read when its
  model is restored).
- `reasoning_control` with `/v1/chat/completions/control` (ending the thinking of a
  running request) exists in b10360 but is not used.
