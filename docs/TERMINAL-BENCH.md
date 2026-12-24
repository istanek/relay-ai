# Terminal-Bench

Relay can be run as an agent of [Harbor](https://github.com/harbor-framework/harbor), the harness of
Terminal-Bench 2.0. Every task runs in its own Linux container. Harbor puts Relay into the container, Relay works
the task through its own agent loop, and the task's tests then judge the state of the container.

| File | What it is |
| --- | --- |
| `scripts/terminal-bench/build-agent-bundle.mjs` | Builds what goes into a container, in `.release/terminal-bench/` |
| `scripts/terminal-bench/relay_terminal_bench.py` | The Harbor agent `RelayAgent`: installs the bundle, starts the run, reads its result |
| `scripts/terminal-bench/relay-agent.mjs` | The run inside the container: one task, one run of the app's loop, no window |

The results so far: [reports/TERMINAL-BENCH-2026-12-23.md](reports/TERMINAL-BENCH-2026-12-23.md), 3.4.0 beside 3.3.0,
with what the runs showed about Relay.

## What a run measures

The run is the app's own: `beginRun` and `executeRun`, the database (in memory), the tool dispatch, the contract,
the completion checks, the recoveries and the usage ledger, as in `scripts/agent-benchmark-worker.mjs`. The task's
instruction is the user's message. The workspace is the container's working folder (usually `/app`). The file
tools stay in the workspace, as in the app, and commands run with `/bin/sh` in the container as the agent user.

It is not the installed desktop program: there is no window, no built-in browser, no shared screen, no MCP server,
no learning, no Jev review and no personal memory. With `tools=app` (the default) the bot is the default Spark bot
as the app ships it, with its teammates, whom it can delegate to on the same model. With `tools=core` it has only
the eight file, command and check tools of the small benchmark and no teammates.

Relay's status (`completed`, `needs_review`, `budget_exhausted`, ...) is recorded beside Harbor's reward and is a
separate thing: a run that says `completed` can fail the task's tests, and the other way round.

## Run it

Once per source change, from the repository (it downloads Node for Linux from nodejs.org, checked against its
SHA-256, and installs the dependencies for Linux x64 from npm):

```powershell
node scripts/terminal-bench/build-agent-bundle.mjs
```

The bundle is the working tree as it is; `bundle.json` records the commit and whether the tree had changes, and
Harbor reports that as the agent's version. Harbor itself: `uv tool install harbor`. Docker must be running with
Linux containers.

To measure one version against another, build each into its own folder and name it with `--ak bundle_dir=<folder>`.
Relay's runtime then comes from that commit, and the run inside the container is the working tree's for both:

```powershell
node scripts/terminal-bench/build-agent-bundle.mjs --ref v3.3.0 --out .release/terminal-bench/v3.3.0
```

One attempt per task says little: the same version fails and passes the same task. Repeat with `-k 3`, and run the
versions side by side, so that both meet the same load on the model server.

Check the setup with Harbor's own reference solutions first, then with Relay on a few tasks:

```powershell
harbor run -d terminal-bench@2.0 -a oracle -l 3
$env:PYTHONPATH = "scripts/terminal-bench"
harbor run -d terminal-bench@2.0 --agent-import-path relay_terminal_bench:RelayAgent -m <model> --ak url=http://host.docker.internal:8080/v1 -l 5 -n 1
```

`-m` is the model id as the server lists it (`GET <url>/models`). `host.docker.internal` is this computer as a
container sees it. For a server that needs a key, set `RELAY_TB_KEY` in the shell that starts Harbor; it is never
an option or a command-line argument. `-n` is how many tasks run at once: a local model serves one run well, so
start with `-n 1`.

| Option (`--ak name=value`) | Default | What it sets |
| --- | --- | --- |
| `url` | `http://host.docker.internal:8080/v1` | The model server as the container reaches it |
| `api_type` | `openai` | `openai`, `anthropic` or `ollama`, the app's connection types |
| `tools` | `app` | `app` or `core`, see above |
| `reasoning` | `off` | The connection's Reasoning: `off`, `auto`, `low`, `medium`, `high`, `max` |
| `context_tokens` | 32768 | The context window Relay plans with; set the model's real one |
| `max_tokens` | Relay's default | The response limit |
| `max_rounds` | 100 | Model requests in the run (the app allows at most 100; 0: no limit) |
| `max_requests` | 300 | Model requests of the whole task, teammates included (0: no limit) |
| `seconds` | 3600 | Relay's own time limit (10 to 7200; 0: no limit); Harbor's task timeout applies as well |
| `workspace` | the working folder | Another workspace folder |
| `bundle_dir` | `.release/terminal-bench` | Another built bundle |

## What a trial leaves

In the trial's `agent/` folder: `relay-result.json` (Relay's status, error, answer, run stats, the ledger's token
counts, and `checks`: how many checks ran and passed, 0 where the run verified nothing, with `contractAfterActions` for
a contract that was first set after that many actions), `relay-transcript.json` (the conversation's message rows, long texts cut at 20,000 characters),
`relay-events.jsonl` (the activity steps, each with its time in milliseconds from the start),
`spark-chat.log` (the app's log) and `relay-console.txt`.
The steps and the transcript are written while the run goes on (the transcript every 30 seconds), so a run
that Harbor ends at the task's timeout still leaves them; `relay-result.json` is written only by a run that ends
itself. Harbor's result records the tokens, Relay's status and the number of checks in the agent's metadata.

## Limits

- The container needs glibc and `tar`: the official Node build does not run on Alpine (musl). The install step
  fails at once there, before the run.
- The bundle is for Linux x64 (`--arch arm64` builds one for ARM64 hosts). Terminal-Bench's images are x64.
- About 100 MB is copied into every container (Relay with its dependencies, and Node).
- Commands run as the container's agent user, with the approval mode the app has by default (Auto). As in the
  app, that is not an OS sandbox: the container is.
- Nobody answers an approval card, so the run is started with `AGENT_NOBODY_ANSWERS=1`: what would raise a card is
  refused at once and the run goes on ([AUTONOMY.md](AUTONOMY.md), section 4). `approvalsRefused` in
  `relay-result.json` lists the refusals. In the app the user could have approved them.
  A version before 3.4.0 raises the card instead; the run is then ended after five seconds and the card is in
  `approvalsUnanswered`.
