# RTX SPARK AI 1.0.6

Windows release following 1.0.5 by a few hours, with the two improvements
picked from the 1.0.5 review that pay off immediately for local models and for
support, and two small fixes that keep an hourly digest alive.

## What changed

- **Bots see only the tools they need.** A bot can be limited to tool groups in
  Bot settings (Research, Workspace reading, Files and commands, Image
  generation, Team, Memory and history, Planning and checks, Setup and
  integrations, Google accounts). The list narrows the catalog the model
  receives on every request, the output budget the app reserves, and what the
  bot is allowed to execute; a bot that cannot hand off no longer receives the
  transfer tool next to a persona text that forbids it. The bundled specialists
  ship limited: Elon researches (18 tools), Picaso draws and edits files (19),
  Einstein researches and writes reports (22); Spark and Mia keep every tool.
  On a research bot this removes roughly 40% of the catalog from each request,
  which on a 16k-context local model is the difference between about 4k and
  about 7k tokens left for the answer. Existing bots keep every tool until you
  limit them.
- **Diagnostics in Settings.** A read-only tab shows the version and build,
  the database, configuration and log paths, connection hosts with whether a
  key is configured, counts of conversations, runs, bots, tasks, Jev judgments
  and memory notes, the scheduler state and the last warnings and errors from
  the log. Copy report puts it on the clipboard for a support chat; the report
  passes through the log scrubber and every known credential value is removed.
- **Recurring schedules survive a bad hour.** A recurring task now pauses only
  after three runs in a row that did not deliver an answer; a `needs_review`
  verdict from Jev counts as delivered. The task card says how many failures
  remain before the pause; Resume schedule resets the count. One-time tasks
  still pause on their first failure. Previously one inconclusive review, one
  sleeping laptop or one failed model request silenced an hourly digest for
  good.
- **Scheduled runs know they are unattended.** Each scheduled run receives one
  system line naming the task, its repeat, when it started and when the
  previous run started, and telling the model that nobody will answer a
  question or approve an action: decide, state assumptions, cover the period
  since the previous run, and say so briefly when nothing new happened.
  Recurring runs skip the automatic lesson extraction so digests do not fill a
  bot's memory with research trivia.
- **Packaging.** The release script extracts native packages with the Windows
  system tar; GNU tar from Git for Windows misread the archive path as a remote
  host when it was first on PATH.

## Downloads and continuing on another computer

The [GitLab release](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.6)
contains separate unsigned Windows installers:

- `RTX-Spark-AI-1.0.6-windows-x64-setup.exe` — Intel/AMD Windows.
- `RTX-Spark-AI-1.0.6-windows-arm64-setup.exe` — Windows on ARM.
- `SHA256SUMS.txt` and payload manifests for both architectures.

Close Spark before installing. Existing profile data is preserved, including
bots configured earlier; their tool lists are unlimited until edited. A fresh
profile starts with the bundled team described in the 1.0.5 notes.

## Verification and limits

All **603 regression tests** passed on native Windows ARM64 and TypeScript passed.
In the packaged check build, the Diagnostics tab showed version 1.0.6 and the connection host without its key.
Elon opened with 18 of 37 tools, and editing a group saved 22 (`scripts/ui-diagnostics-tools.mjs`).
A fresh profile still started with the five bundled bots and their avatars (`scripts/ui-default-team.mjs`).

Release source: tag `v1.0.6` on `main` (`73fbc90`). The isolated `.next-release` build ID is **`cu4LYnIv4q_5tKjXO2JKR`**.
Payload audits passed for **17,444 x64 files** and **17,443 ARM64 files**.
The NSIS decoder extracted and SHA-256-verified 17,516 and 17,515 files before the installers were accepted.

```text
c087b34e01bea3465c5f37334e9992b05e9e10fdae5ad9a4a49b1d354c8e3438  RTX-Spark-AI-1.0.6-windows-x64-setup.exe
26282b3e30a6da47db6ff688b3d4d6e79f97c4ab8032e9bb8dbb71cfcd09cce5  RTX-Spark-AI-1.0.6-windows-arm64-setup.exe
```

Packaging note: a file left in `distwin-unpacked` by the previous build stayed locked (most likely by the virus scanner).
Every build that reused `dist` stalled while deleting it.
`SPARK_RELEASE_OUT` now selects a fresh output folder for both `scripts/release.mjs` and `scripts/publish-gitlab-release.mjs`.
These installers were built into `.release/out-1.0.6`.

Known limits carried forward from 1.0.5: unsigned Windows packages, no macOS
binaries, Jev thresholds measured on a synthetic set (the author's own stored
judgments are still to be labelled), and an honest report of two disagreeing
research sources still landing in "inconclusive". Not yet addressed from the
1.0.5 review: digest memory across runs and one thread per recurring task, the
first-run experience without a configured model (including the LAN Ollama scan
that can pick a colleague's server), and the specialist-suggestion heuristic
tying Elon and Einstein on research requests.
