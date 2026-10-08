# What 1.2.0 deliberately left alone

Found while building 1.2.0, verified, and not done — each is its own round. Ordered by what it
would cost to be wrong about it.

> **1.3.0 closed items 1, 2, 3 and the dependency warning in 6.** The backup runs daily, the
> auxiliary budgets have room and say when they were cut off, the suite runs four files at a time
> (and item 3's stated cause - fixed ports - turned out to be wrong; see
> [RELEASE-1.3.0.md](RELEASE-1.3.0.md)), and the React warnings are gone. Item 4 (the tool catalog
> setting the hardware requirement) and the rest of item 6 are still open, and item 5 is what the
> 1.3.0 transcript work did. A new finding from 1.3.0 is at the end of this file.

---

## 1. The conversations have no backup, and the database has already corrupted once

`AppData\Roaming\spark-chat\corrupt-20260919-112028\` is still there, and `lib/db.ts:388` records
why: the app was killed hard, repeatedly, mid-write. Closing the database on the way out narrowed
that window, which is what was done at the time.

**The gap:** the only automatic backup is the opt-in Obsidian one, and it saves each bot's *history
and notes*, not the conversations. If the file goes again, the chats go with it.

**The cheap answer:** SQLite's `VACUUM INTO` makes a consistent copy while the app runs. Once a day
into `userData\backups\`, keep the last seven, drop the oldest. A few lines, and it covers the only
loss in this app that cannot be undone.

Worth doing first because everything else here is comfort.

## 2. Auxiliary model calls assume a model that answers immediately

The chat-title bug fixed in 1.2.0 had a cause that is not unique to titles: a budget that a
deliberating model spends before writing anything, and a truncated reply treated as a failure.
Four other calls go through the same helper:

```text
lib/context.ts:53    summarising a tool result         800 tokens, asks for "under 300 words"
lib/context.ts:491   working memory during compaction  800 tokens, asks for "under 300 words"
lib/evidenceReducer.ts:29                             1500
lib/learning.ts:54                                    1200
lib/taskReview.ts:63                                  4096
```

Three hundred words is about four hundred tokens of output. A model that spends four hundred on
deliberation first leaves nothing, and `lib/context.ts:495` then sets `memory = ""` and falls back
to an extractive summary without saying so.

**Why it matters more than the title did:** a wrong title was visible in the sidebar. This is
invisible — long conversations simply work less well, and on a model whose deliberation cannot be
switched off it would happen every time, not sometimes.

**How to check:** run a long conversation on such a model and watch for `source: "extractive"`
where `"reducer"` was expected.

## 3. The tests cannot run in parallel, and the reason is smaller than it looks

987 tests, one after another, about twenty minutes. The blocker is not the database — each process
gets its own, in memory. It is fixed ports:

```text
9x 4321,  3x 1280,  2x 8080,  2x 3210
```

Replacing them with a free port per file is mechanical work in a handful of files, and it changes
the development loop more than anything else on this page.

## 4. The tool catalog decides the hardware requirement

`lib/localWindowMinimum.ts` computes the smallest local window an agent can work in from the
**whole** catalog. Every tool added raises what every local model must have, whether or not anyone
uses it — `create_bot` raised it by a thousand tokens before being excluded, and `browser` was
excluded before that.

The catalog grows on its own: MCP servers, skills, Google tools. `create_bot` is now the working
example of a tool that joins the catalog only when a conversation needs it
(`lib/botBuilding.ts`); the same shape generalises, and it is what other harnesses do once their
catalogs outgrow the window.

## 5. While it codes, the screen shows one sentence and five boxes

Watching a coding run means reading one line of prose with everything that matters folded away behind
**Run activity**, **Run details**, **Plan**, **Tool history** and **Action details**. Each is a separate
thing to open, and the one you want is never the one you opened.

The material is already there and already streamed: every step arrives as a stage event with a label, a
one-line detail and a state, and `app/RunReceiptView.tsx` already renders exactly that list — inside a
`<details>` that is closed. What is wrong is where it is rendered, not whether it exists.

**The shape to copy** is the one the user named: while the run is working, the steps print into the
transcript as they happen, one line each, with the prose interleaved — nothing to open, you scroll and
read. When the run finishes, that list folds into the single summary line it is today, because by then
it is history.

That removes `Run details` and `Tool history` from the live view entirely and leaves `Plan` as the only
thing worth a box. It is a day's work on the transcript and worth doing before more is added to it.

1.2.0 fixed only the sharpest edge of this: an opened block could not be closed from the bottom, because
its summary had scrolled out of reach. The summary is sticky now.

## 6. Smaller things

- **Nothing cleans the workspace.** A 128 MB PNG from September sits beside files from mid-September;
  `images/` grows without limit and a generated image may be 24 MB. The workspace browser shows
  what is there, not what it costs.
- **Two databases.** The development run uses `data/spark-chat.db`, the installed app uses
  `userData`. That is correct, but someone who tries something in one and looks for it in the other
  sees lost history. The development run could say which one it is on.
- **Eight React dependency warnings**, surfaced by the lint added in 1.2.0. Not known bugs, but the
  only place a tool is currently pointing.

---

# The Playwright UI checks: 31 of 49, and why that was reported as 49

**Corrected 2026-10-07, the same day it was written.** This section opened with *"All 49 pass. They
are a gate."* No run ever said that. The loop that produced it printed

```bash
timeout 900 node "$f" > "$S/$n.log" 2>&1; echo "$(printf '%-34s' "$n") exit=$?"
```

and bash expands that line left to right: the command substitution runs `printf`, which sets `$?` to
0, and `$?` is read after it. Forty-nine lines reporting `printf`. One line is enough to see it:

```bash
$ bash -c 'false; echo "$(printf x) exit=$?"'
x exit=0
```

A loop that uses the status (`if timeout 900 node "$f" …; then pass=…; else failed=…; fi`) gives
**31 of 49** against a build of 1.5.0, after the repairs below.

## What had to be repaired before a run meant anything

1. **The splash window, since 1.3.0.** `createSplash` in `electron/main.js` (commit e63fa02) opens
   before the server starts, and 21 scripts launch the real `electron/main.js` and then take
   `app.firstWindow()`. That is the splash. It closes the moment the app window is ready, so the
   script waits for a control on a page being torn down and fails with *"Target page, context or
   browser has been closed"*. `tests/helpers.mjs` now exports `appWindow()`, which returns the window
   on `http`, and those 21 scripts call it. Nothing about this is flaky: it failed every time, and
   three releases reported it green.
2. **TypeScript resolution.** Run them the way `scripts/test.mjs` runs the node tests:
   `node --experimental-strip-types --import ./tests/register.mjs scripts/ui-*.mjs`. Without the
   loader `lib/db.ts` cannot be imported at all — Node will not resolve `./taskSchema` to a `.ts`
   file — so `ui-diagnostics-tools` dies before it starts.
3. **A tree without a developer `.env.local`.** `ui-agent-browser`, `ui-browser`, `ui-http-perimeter`
   and `ui-run-activity` assert its absence on purpose. The others do not, and silently run the app
   against the author's own endpoints and model folder: `ui-smoke` then finds the folder it was told
   would be missing, `ui-model-picker` counts 7 models where it wants 0. `TECHNICAL-HANDOFF.md`
   already said to run them from a copy of the tree; this is what that line is for.
4. **`SPARK_BUILD_DIR=.next-check`**, as every script's own usage line says. `ui-diagnostics-tools`
   asserts the build the app reports, and `.next-handoff` is not one of the names it accepts.

## What is still red

- **Drift, already recorded in `TECHNICAL-HANDOFF.md`:** `ui-autonomy` (expects the task editor open
  before "New task"), `ui-model-picker` (keyboard selection of a searched cloud model),
  `ui-output-budget` (two advanced sections in Agent settings now), `ui-code-review`, `ui-session`,
  `ui-run-activity`.
- **Needs something this machine does not hand them:** `ui-real-services` (an authorized
  `SPARK_REAL_CONFIG`; it is documented as never executed), `ui-packaged` (a packaged executable),
  `ui-local-launcher` (a real `llama-server`).
- **Not yet diagnosed:** `ui-artifacts`, `ui-bot-transfer`, `ui-delegated-routing`, `ui-design`,
  `ui-diagnostics-tools` ("Team is on for Elon"), `ui-jev-review`, `ui-settings-transfer` ("invalid
  file must leave stored bots unchanged", 5 against 4), `ui-smoke`. Several of these count bots or
  name them, which is the shape of drift against the bundled team that replaced the presets
  (`lib/defaultBots.ts`, 2026-09-23) — worth checking first, as one cause for several.

**None of this is 1.5.0's doing, and that was measured rather than assumed.** The same 49 scripts, the
same repairs, against a build of 1.4.2: **30 of 49**. The two failure lists differ by three.
`ui-keys-at-rest` and `ui-mcp-setup` fail only on 1.4.2; 1.5.0 fixes both — the first because a
built-in MCP server is merged into the list rather than written into `config.env` at startup, the
second because its "no server is configured yet" now names the server under approval instead of
counting. `ui-local-models-page` fails only on 1.5.0, in one run of the suite and not the other, and
one pass to one failure in two runs on its own: the 1.1.0 notes already list it among the scripts that
can fail on a loaded machine, and it is the clearest candidate for the twenty-run treatment that would
settle whether a flake is a flake.

Along the way the comparison caught the one thing that *was* this release's doing.
`ui-attachment-files` failed on 1.5.0 and passed on 1.4.2: its mock answered the picture question to
any request whose history held a tool result, which only now survives compaction. Fixed, and the
detail is in [RELEASE-1.5.0.md](RELEASE-1.5.0.md) — including the one assertion that had to be
weakened for it.

## The one assertion that really was wrong

`scripts/ui-conversation-reset.mjs` line 147 read:

```js
await bot("Mia").click(); await bot("Elon").click(); await clean();
```

Clicking a bot is not "clear the view". `selectBot` (app/page.tsx) opens that bot's last chat, or the
first conversation in the sidebar that the bot owns. In this fixture **every conversation has
`bot_id: "spark"`, and `bot("Elon")` is the bot with id `"spark"`** — so Mia owns none and is
genuinely empty, while Elon owns them all. Switching back to Elon opens one of them.

`clean()` was therefore asserting that the chat is empty while the app was correctly loading another
conversation: a coin flip, measured at 11 passes and 9 failures over twenty runs. The script already
had the correct pattern ten lines above — `clean()` after the Mia click, `waitFor` the content after
the Elon click — and it now uses it. That script passes.

## Four wrong conclusions, in order

1. **"The suite is unreliable."** From three runs, one pass and two failures. Recorded in the 1.3.0
   release notes as the reason the UI checks were not a gate.
2. **"It is a race in the app."** From twenty runs correctly measured, but without asking whether the
   assertion was warranted. Recorded in 1.4.1 and used to choose what to work on next.
3. **"All 49 pass; they are a gate."** From a run whose exit status was never read. Written into this
   section, into the 1.5.0 notes, and into corrections added to 1.3.0 and 1.4.1 — four documents
   wrong from one unread number.
4. Only the fourth pass ran them in a way that could report a failure, and 18 did.

Two lessons, and the second is the expensive one: an assertion that fails half the time is evidence
about the assertion first and the code second — and **a green number nobody read is worse than a red
one**, because the conclusions drawn from it have to be withdrawn too.

## Running them

```bash
# From a copy of the tree without .env.local; node_modules may be a junction, but Turbopack
# refuses to build through one, so build .next-check in the real tree and copy it in.
SPARK_BUILD_DIR=.next-check npm run build

SPARK_BUILD_DIR=.next-check SPARK_PLAYWRIGHT_MODULE=node_modules/playwright/index.mjs   node --experimental-strip-types --import ./tests/register.mjs scripts/ui-smoke.mjs
```

`SPARK_PLAYWRIGHT_MODULE` must point at `node_modules/playwright/index.mjs`. The CommonJS `index.js`
gives `_electron === undefined` through `import()` and every run dies identically at launch, which
looks exactly like a broken suite and is not one.

# Found while building 1.4.2

## An attachment is paid for again on every turn, and can never shrink

Verified against the code, not inferred. A user attached a 350 kB page, it became about 126,000
tokens, and the next question in that chat cost the same again.

| | |
|---|---|
| `lib/context.ts:175` | `messageUnits` re-reads the attachments table and re-inlines `file.text` in full on **every** request build. There is no first-turn-only path. |
| `lib/observations.ts:21` | `archiveIfLarge` has exactly two call sites, both tool dispatch. The excerpting that makes a 2 MB tool result cheap after one compaction step **does not exist for attachments**. |
| `lib/context.ts:178` | User-message units are built with no `pack` callback, so compaction's only lever is dropping the whole unit — message and attachment together. There is no intermediate summarised state. |
| `lib/extract.ts:23` | No cap in tokens or characters on an attachment's text. The caps are byte caps on the uploaded file. |
| `lib/context.ts:548` | Over the ceiling, `prepareMessages` **throws** rather than trimming. The user's remedy is to attach something smaller. |

So the cost of an attachment over a conversation is binary: full price every turn, then zero when the
unit is finally evicted — at which point it is reduced to a ~1,600-byte generic excerpt sharing one
memory budget with every other dropped message (`lib/context.ts:491`). A cliff, not a taper.

**Why it was not fixed in 1.4.2:** giving the user-message unit a `pack` means changing how context is
assembled, which is the path every request takes. A wrong version of that is quiet — no test fails, the
model simply receives less than the user gave it and answers worse. 1.4.2 made the cost visible
(`lib/promptCost.ts`, the attachment chip) so the next round can be about reducing it with the problem
already in plain sight.

**Also open, smaller:** `estimateTokens` (`lib/context.ts:21`) counts a flat 4,096 tokens per image
regardless of resolution, so both the chip warning and the activity line understate an image
attachment. The text path is accurate — measured at 126,535 estimated against 353,721 wire characters.

## What a prompt costs, measured

For anyone sizing this work later. Same model (ThinkingCap-Qwen3.8-27B-Q4_K_M), same machine, cold
cache, 56,606-token prompt, three runs per engine:

| build | prompt reading | generation |
|---|---|---|
| b10360 | 335.7 tok/s | 17.8 tok/s |
| b11457 | 358.8 tok/s | 18.6 tok/s |
| b11461 | 443.3 tok/s | 18.7 tok/s |

The rate falls sharply with prompt size: the same machine read 13,000-token prompts at about 635
tok/s. A figure taken on a small prompt does not predict a large one, and a sample taken while the GPU
is busy with another request measures contention rather than the engine — both mistakes were made and
corrected while gathering these numbers.

---

# Found while building 1.5.0

## Images are carried whole on every turn: resolved 2026-10-07

1.5.0 gave a user message a `pack`, so compaction can excerpt an older attachment instead of dropping the
turn. Pictures were left out of the first version: replacing the image parts of a packed turn with a line
naming the file made `tests/attachment-files.test.mjs` fail with

```
Compacted context still exceeds its budget. Choose a larger context window.
```

— the run refusing to assemble *because* data had been removed from it. That is now understood and fixed,
and pictures are packed like documents.

**The cause was not in the image accounting.** `planContext` decided correctly; `compact()` then threw the
decision away. It rebuilds the selection from a fresh `messageUnits()` call and never re-applied
`plan.packs`, so every unit it rebuilt came back unpacked. Tool observations survived this because
`markObservationsPacked` records their packing in the database, and the rebuild reads it back; a user
unit's packing lives only in the plan, so it was lost. The final check then measured a prompt larger than
the one the plan had sized: measured at `base: 13837` against `est: 26115`, a difference of 12,278 —
exactly three images at the flat 4,096 tokens `estimateTokens` charges for one.

`compact()` now re-applies the plan's packs when it rebuilds (`lib/context.ts`), and
`tests/attachment-packing.test.mjs` has "a packed turn stays packed through a compaction step" so the two
paths cannot drift apart again.

**Still open:** a picture costs a flat 4,096 tokens in `estimateTokens` whatever its resolution, so the
budget is wrong in both directions for small thumbnails and for large screenshots.

## A picture a shell command makes: resolved 2026-10-08

The chips and the panel come from the run receipt's file changes (`lib/receipts.ts`), collected from
the tools that write files. `run_command` reports what a command printed, not what it left behind, so
a render fetched from ComfyUI's HTTP API had no chip and opened nothing.

Closed without a new tool and without lying in the receipt: a run now also records the pictures it
*looked at* (`view_image`), under `viewed` rather than `changes`, and both the end-of-run chips and
`artifactFromRun` read it. The three options weighed before that — a `show_image` tool, folding a read
into `changes`, or having `run_command` report its file effects — all cost more than this and the last
two are still worth considering if the receipt ever needs to describe what a command did.

What is still true: nothing surfaces a file a command wrote unless somebody looks at it. A run that
downloads a picture and never calls `view_image` still shows nothing, which is the right default - the
app does not scan the workspace for new files - but it does mean the agent has to look.

## Deleting a chat looks final and leaves what the bot learned from it

Asked by the user, 2026-10-08, after deleting a run and being told its details back by the agent.

The behaviour is right and the impression is wrong. `agent_memories` keeps `source_conversation_id`
and `source_message_id` as `ON DELETE SET NULL`, so a deleted conversation leaves its memories behind
and only forgets where they came from — which is the whole point of a memory that outlives a chat.
`deleteConversation` also calls `exportAgentMemories()`, writing them out to
`agent/MEMORY.md` and `agent/bots/<bot>/MEMORY.md`. The journal (`agent_journal`) does cascade with
the run, and so do the messages and receipts; the workspace files are never touched.

Nothing in the delete dialog says any of this. Someone who deletes a chat to get rid of what was in it
has not got rid of what was learned from it, and finds out when the agent quotes it back.

Worth doing: say it in the confirmation, and offer "also forget what was learned here" as a checkbox.
Settings → Identity & memory can already remove entries one at a time (`forget`), but only if you know
to look, and the entries are keyed by what was learned rather than by the chat they came from — so
the offer has to be made at deletion, while the link still exists.

## Two tests failed once in three full parallel runs

`approvals-browser` ("Ask mode: requests the page sends by itself are cancelled and counted") and
`keys-at-rest` ("a start that cannot read the store never lets a Settings save delete a stored key"),
in the same run. Both passed alone immediately afterwards, and two further full runs were 1062/1062.
So: 2 of 1062, once in three runs, under `--test-concurrency=4`. Not chased; recorded so that a second
sighting is a pattern rather than a surprise.
