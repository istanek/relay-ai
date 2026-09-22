# Local Gmail and chat activity fix

This is a local source build after 1.0.4-rc.1, not a new installer or published
release. The user explicitly requested local execution only.

## Report and cause

The supplied run `mucawdlglpb8mv` used DeepSeek v4.1 Flash on Ollama Cloud. It
recorded 21 model rounds, 35 tool calls and two invalid Gmail limit arguments.
It stopped at 20 action rounds although the shared task allowance still had
59 of 80 requests remaining. Gmail tools were available and returned evidence.
Repeated searches and observation recalls consumed the attempt allowance.

Generic context packing could turn an oversized Gmail JSON result into a
1 KiB prefix, losing later message identities and the pagination cursor.
Transport metadata also allowed changed queries or archive handles to look
like new evidence. Each reasoning-only model round created another empty bot
response in the main chat.

## Changes

- A single collapsed **Run activity** retains reasoning and intermediate updates
  for each user turn. The latest meaningful response and handoff cards remain
  visible with their original bot identity. Earlier images and code remain
  accessible inside activity history.
- Gmail context projection preserves every returned message ID, thread ID,
  source link and pagination state. Shortened fields are explicitly identified;
  body excerpts never become a claim that full bodies were read.
- Search results explain the exact query, page coverage and approximate count.
  Exact windows use `time_min`/`time_max` RFC3339 timestamps with time zones; the
  server converts them to Gmail's whole-second boundaries. It rejects conflicting
  date operators and fractional-second boundaries rather than silently shifting
  the requested window.
  Existing Gmail category labels are returned as metadata. A new read-only
  `gmail_read_messages` tool reads 1–10 selected messages, up to 3,000 characters
  each. It uses the same account/bot permission checks and cancellation as the
  existing Gmail tools; it never marks mail read or downloads attachments.
- Progress tracking compares source identities and content across Google
  searches, reads and archived pages. New bodies, pages and changed source
  content still count as progress. Repeating queries without new evidence does
  not reset the guard. A stopped loop receives one evidence-based closing turn.
- **Auto (0)** derives up to 40 action rounds from the remaining shared request
  allowance. Positive saved limits remain explicit limits. The last shared
  request is reserved for the parent's closing answer, including across retries,
  auxiliary requests and workers. UI labels distinguish an attempt limit from
  the shared task allowance.

Jev remains an optional final-answer semantic reviewer, not a mail categorizer
or tool router. Google-derived conversations do not go to Jev, auxiliary
reducers or persistent learning. The selected chat provider still receives the
Google evidence; this fix does not make a cloud-selected conversation local.
The genuine runtime validation below deliberately selects a loopback model.

## Start locally

1. Close the installed Spark application, including an active window. Otherwise
   the existing single-instance lock can simply focus the old application.
2. Run `Start-Local-Fix.cmd` in this worktree, or run
   `node scripts/start-local-fix.mjs` from this directory.

The launcher uses the prepared `.next-mailfix` production build and the existing
Spark settings and history. It does not install files or replace the installed
executable. Open the local launcher again on subsequent starts to use this fix.
To opt in to Auto for an existing explicit limit, use Settings → Agent →
Advanced settings → Tool rounds per attempt = 0 → Save settings.

Build ID: `kCk9oLlzTmxYyGgnsdP5h`. Source version remains 1.0.4-rc.1 because no new
installer/release was requested. All product changes are shared TypeScript/UI;
no architecture-specific native runtime was changed. Native ARM64 execution
is not claimed by the x64 checks.

## Validation

- Production Next build and standalone bundling passed; launcher `--check` passed.
- Native Electron UI check passed with an explicitly synthetic 40-round history:
  one collapsed activity section, no empty avatars, correct final bot, actual
  image artifact loading, code review opening, persisted explicit/Auto settings,
  and correct 21-used / 59-remaining display. This is UI evidence, not a model test.
  Proof: `tests/.tmp/run-activity-ui-1790060215763/proof.json`.
- Full regression suite: **469/469 passed**. The final whole-second/negative-date
  validation refinement additionally passed all 24 Google tool/projection checks,
  TypeScript and a fresh production build.
- Genuine multi-message Gmail + Qwen validation passed on the RFC3339 build:
  **11/11** independently verified overnight messages, **4** selected bodies,
  **4 model requests / 3 tools / 30 seconds**, completed with an actual Gmail
  source link, no repeated searches or Jev calls. The real restored chat had one
  collapsed activity section and one final response. Proof:
  `tests/.tmp/live-mail-summary/proof-1790060789098.json`.
- Final build `kCk9oLlzTmxYyGgnsdP5h`: production `executeTool` pagination over
  actual Gmail passed **5 + 5 + 1 messages**, two real cursors, 11 unique messages,
  no duplicates, exact independent reference match. Actual provider labels were
  5 promotions, 5 updates and 1 personal. This is direct production-tool paging;
  it does not claim that the model itself chose to page this small cohort.
- The final natural agent run retrieved **11/11** correct-window messages and
  **4 bodies**, completed in **31 seconds / 3 model requests / 2 tools**, with no
  repeated searches and no exhausted limit. It used Gmail categories and the
  active local model, not Jev. However, it omitted source URLs in its final prose,
  so the **strict end-to-end test failed its citation assertion**. Do not report
  that final proof as an unconditional PASS. The earlier run did cite a source;
  model-generated citations remain nondeterministic. Proof:
  `tests/.tmp/live-mail-summary/proof-1790061043329.json`.
- Regressions additionally exercise complete Gmail identity/cursor preservation
  under forced context packing, body truncation, authorization, cancellation,
  changed-query duplicates, real HTTP transport retries and final-slot accounting.

The live script copies encrypted account settings into an isolated temporary
profile, uses real Google APIs and a loopback model, compares the agent's retrieved
message IDs against an independent reference query, checks actual source links
and UI history collapse, then removes the private profile. Saved proof contains
salted IDs/counts, not message bodies or credentials. It does not independently
score the semantic accuracy of the mail prioritization.

The initial genuine runs failed and were not counted as passes. One found zero
messages; diagnostic repetition showed the model calculating Unix seconds for
2025 instead of the explicitly requested 2026 window. This motivated the typed
timestamp tool parameters. The final script checks exact reference identities,
so efficient completion on the wrong year cannot pass. The successful natural
agent run above fit on one search page; model-driven multi-page behavior is not
claimed from that run alone.

After validation the owned Electron profiles and copied credentials were removed,
the original installed settings/key remained unchanged, and the owned test model
on port 18345 was stopped. No installer was built or published for this fix.
