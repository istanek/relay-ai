# Terminal-Bench, 2026-12-23: 3.4.0 beside 3.3.0

The first comparison of two versions of Relay on Terminal-Bench 2.0: what was run, what came out, and five findings
about Relay with a proposed change for each. Until 2026-12-24 the result stood only in the description of
[GitHub PR 10](https://github.com/istanek/relay-ai/pull/10) and the findings only in a comment there. How to run it is in
[TERMINAL-BENCH.md](../TERMINAL-BENCH.md).

## The runs

Nine tasks, three attempts each, with both versions, on the model `glm-5.3-flash` served by vLLM, with the
connection's Reasoning on Auto.

| Version | Passed | Failed |
| --- | --- | --- |
| 3.4.0 | 20 of 27 | 7 |
| 3.3.0 | 15 of 27 | 12 |

The difference is not statistically significant (Fisher's exact test, two-sided: p = 0.25). It does not show that
3.4.0 is better, and 27 runs per version cannot show a small difference.

Of the seven failed runs of 3.4.0, five reported `completed` with a wrong result and two ended at the response limit:

| Task | Failed runs | What happened |
| --- | --- | --- |
| `circuit-fibsqrt` | 2 | The response limit, finding 2 |
| `adaptive-rejection-sampler` | 2 | The hidden test calls a shape the task never states, see "Not a defect of Relay" |
| `cancel-async-tasks` | 1 | The contract lost the word `async`, finding 3 |
| `build-pov-ray` | 1 | The contract was written after the work, finding 4 |
| `chess-best-move` | 1 | The picture was misread and nothing was verified, finding 4 |

The logs of the single runs are not in the repository.

## The findings

Findings 1 to 3 are read from both the logs and the code. The changes are proposals: reproduce each finding with a
failing test first.

| # | Finding | State on 2026-12-25 |
| --- | --- | --- |
| 1 | A blocked web search is reported as "0 results" | Changed in [GitHub PR 12](https://github.com/istanek/relay-ai/pull/12) |
| 2 | The recovery after a thought that used the whole response has no limit of its own | Changed in `2e363a59` |
| 3 | The contract can lose a word of the request, and then the checks prove the wrong thing | Changed in `313a580a` |
| 4 | A contract written after the work describes what was done, not what was asked | Shown with the result since `011fd4d5`; since 3.6.0 the agent is asked for the contract with its third action. Not measured with Terminal-Bench yet |
| 5 | A usable Python is reported as missing | Changed in `6dea4ec8` |

### 1. A blocked web search is reported as "0 results"

- **Seen:** all 17 `web_search` calls, in both versions, returned `"results":[]`. The same request sent from the host
  gets HTTP 202 and a bot-check page ("anomaly", "challenge"), not a result list.
- **Cause:** `searchDuckDuckGo` in `lib/tools/search.ts` checked only `response.ok`, which is true for 202.
  `parseDuckDuckGo` found no result rows and returned an empty list, so the model was told that the web has nothing.
- **Change:** tell "the provider refused or sent a page that is not a result list" from "the search found nothing".
  Return the first as an error that says so and names the way out: another search provider in Settings, or
  `fetch_page` for a known address. Do not try to get around the bot check.
- **Done when:** a test with a saved challenge page (202) gets the error, a real empty result page still gives an empty
  list, and a normal page still parses.
- **State:** changed in [GitHub PR 12](https://github.com/istanek/relay-ai/pull/12). A real empty result page could not be recorded, because DuckDuckGo refused
  that network too; the one in its test is put together from the search box of DuckDuckGo's start page.

### 2. The recovery after a thought that used the whole response has no limit of its own

- **Seen:** `circuit-fibsqrt` failed twice this way. After the recovery the model thought 16,379 and 16,381 tokens
  again, up to the 16,384 limit, and the run ended as `budget_exhausted`. An earlier recovered request thought 15,576
  tokens and just fitted. In all, the model kept thinking with thinking switched off in 14 of the 27 runs.
- **Cause:** `reduceOutputReasoning` (`lib/agent/outputBudget.ts`) sets a floor, and `enforcedThinkingLimit`
  (`lib/models/reasoning.ts`) gives no limit under a floor, "where thinking is off already". `provider.off_ignored` has
  by then shown that it is not off on this server. `reasoning_effort: low` shortens the thinking there but does not
  bound it.
- **Change:** once a model is known to ignore the switch (`offNeedsEffort` in `lib/models/provider.ts`), enforce a
  thinking limit on the requests that asked for thinking off, too. Then decide what the run does when that limit is
  reached as well: `canRecoverOutput` (`lib/agent/runLoopTurn.ts`) refuses a second reasoning cutoff in a row, so a
  limit alone would only end the run sooner.
- **Done when:** a fake server that ignores the switch and thinks without end is cut at the limit, the run takes a
  different next step, and the number of recoveries stays bounded. Servers that honour the switch behave as before.
- **State:** changed in `2e363a59`. The limit is 2,048 tokens, Medium's. No list of servers is needed: a request with thinking
  switched off that thinks this long has shown that the switch is ignored. The next step asks for one small action. The
  last request a run has is read to its end, because one such request did answer after 15,576 tokens. How much this
  helps a real model is not measured.

### 3. The contract can lose a word of the request, and then the checks prove the wrong thing

- **Seen:** `cancel-async-tasks`, one of three attempts. The user asked for `async run_tasks(...)`. The contract
  recorded `run_tasks(...) -> None` without `async`, the model wrote a plain function, its own tests called it as a
  plain function, and every check passed. The official tests failed 5 of 6.
- **Cause:** requirements are the request "in the agent's words" (`lib/harness/contract.ts`), and nothing compares
  them with the user's text.
- **Change:** when `set_task_contract` is saved, compare the code spans of the user's message (text in backticks:
  signatures, paths, commands) with the requirements and checks. Name each span that does not appear in full in the
  tool result, as a hint and not a refusal. This needs no model call.
- **Done when:** the case above returns a hint that names the missing signature, and a contract that quotes it whole
  returns none. Keep it quiet for spans that are only examples; measure how often it fires on the recorded runs.
- **State:** changed in `313a580a`. How often it fires is not measured: the logs of the runs are not in the repository.

### 4. A contract written after the work describes what was done, not what was asked

- **Seen:** in `build-pov-ray` the contract came at message 64 of 72. The request said to extract the archives to
  `/app/povray-2.2`; the run extracted them elsewhere, copied a part, and its checks named only files it had copied.
  `file_id.diz` was missing, and the run reported success. One failed `adaptive-rejection-sampler` run also wrote its
  contract late (66 of 77). A late contract is not always wrong: one `build-cython-ext` run set it at 45 of 143 and
  passed.
- **Change:** record that the contract was first set after work had started, and show it in the completion notes as
  replaced checks are shown. Consider asking for the contract before the first change in tasks that will need one.
  That changes prompt text or tool results, so measure it.
- **Related:** the failed `chess-best-move` run had no contract and no `verify_task` at all, misread the picture, and
  still said that its answer was the only mate. A run that ends without any verification should say so in its result.
- **State:** both are shown with the result since `011fd4d5`: a contract that came after five actions or more, and files no
  check ran on. The benchmark's `relay-result.json` has the number of checks. Since 3.6.0 the result of
  the third action of a run without a contract asks for one (`CONTRACT_REQUEST` in `lib/review/taskContractTools.ts`).
- **Tried on 2026-12-25** with a real model, not with Terminal-Bench: gpt-oss 20B on llama.cpp, two small tasks that ask
  for files with exact names, 20 runs. In four runs the agent worked without a contract until the request came, and all
  four recorded it with the very next call. Of the runs without the request, two recorded it after five and seven
  actions, one of them with its own misspelt file name in a check, and one never did. In the other runs the model wrote
  the contract before its first change or got no further than that, and the request stayed silent.
- **What this does not show:** better results. In the twelve runs with the final wording the right files were there in
  four of six runs with the request available and in six of six without it, while six and three of them ended as
  completed. The request itself came in only one of these runs, so the difference is not its effect; that run had a
  misspelt file name from before the request. The model's output was also noisy on this ARM64 processor, with short
  stretches of garbage, most of all in the first eight runs, which used llama.cpp's weight repacking. Terminal-Bench has
  to tell whether the request helps.
- **What it changed:** the first wording asked for the contract "before the next action". In one run the model then
  expected a value from a file it had not read, and later changed the right file to fit that check. The request now says
  to read what is missing first.

### 5. A usable Python is reported as missing

- **Seen:** the shell has no `python`, but `/usr/bin/python3` works. The guidance tells the model to say that Python has
  to be installed (`missingRuntimeGuidance` in `lib/tools/missingRuntime.ts`). `ensure_runtime` rejected that Python in
  all 5 runs that called it, because `ensurepip` is missing (`PYTHON_CHECK` in `lib/tools/developmentRuntime.ts`). The
  model worked around it each time, at the cost of extra steps.
- **Change:** where `python` is not found but `python3` is, say "use `python3`". Keep the `ensurepip` check for
  preparing an environment, and say that the interpreter itself can run scripts.
- **State:** changed in `6dea4ec8`.

## Not a defect of Relay

- `adaptive-rejection-sampler` failed twice because the hidden test calls `ars(f, c(-5, 5), n = 1000)`, a call shape
  the task never states. Do not tune Relay for it.
- `caffe-cifar-10` runs out of memory in its 2 GB container and was left out of the comparison.

## Suggested order and checks

After 1: 2, 3, 5 and 4. One finding per commit, with a test that fails before the fix. Do not add rules for single
benchmark tasks. Prompt text and tool descriptions are load-bearing, and security-sensitive modules change only with
the owner's sign-off ([AGENTS.md](../../AGENTS.md), rules 2 and 3).

To measure a change, build both versions with `--ref` and run the same tasks side by side with `-k 3`
([TERMINAL-BENCH.md](../TERMINAL-BENCH.md)).
