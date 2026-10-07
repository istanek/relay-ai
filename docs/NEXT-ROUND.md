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

# Found while building 1.3.0

## The Playwright UI checks are not a gate on this machine

While rebuilding the transcript, `scripts/ui-conversation-reset.mjs` was run three times against
**unchanged 1.2.0 code**, before any edit: one pass, two failures. The first failure was read as
evidence that the new transcript had broken something; it had not, and the baseline runs are what
disproved it.

**Why it matters:** a check that fails on code it has already passed cannot tell a regression from
noise. Worse, it argues for the wrong fix — the first instinct was to revert a correct change.
Every UI conclusion in 1.3.0 therefore rests on the 1000-odd node tests, `tsc` and `eslint`; the
Playwright scripts were kept current with the markup but are not evidence either way.

**Measured, 2026-10-06.** Twenty runs of `scripts/ui-conversation-reset.mjs` against unchanged 1.4.0
code: **11 passed, 9 failed**. It is not Electron start-up timing, and it is not spread across the
script. Every one of the nine failed inside `clean()`, called from **one line — 147**:

```js
await bot("Mia").click(); await bot("Elon").click(); await clean();
```

Three symptoms, one cause:

| | |
|---|---|
| 5× | line 116: the empty chat still holds a plan, context note, activity, review or response |
| 3× | line 115: the "What shall we work on?" heading never appeared, 15 s |
| 1× | line 120: `Context ≈` still in the composer, from the previous run |

All three say the same thing: after switching bots, the previous conversation's state is still on
screen. `selectBot` (app/page.tsx) does not detach first — it switches `activeBotId` and then either
opens that bot's last chat or starts a new one, and `openConversation` is asynchronous. Two switches
in a row is one click arriving while the other's load is still in flight.

**This looks like a race in the app, not a defect in the test.** The assertion is deliberate —
"Empty chat must not retain a plan, task, activity, review, or response" — and 45 % is not noise. It
should be reproduced against the running app before anything is changed, because the fix belongs in
whichever state survives the switch, not in a longer wait in the script.

The first attempt at this measurement failed for a reason worth recording: `SPARK_PLAYWRIGHT_MODULE`
must point at `node_modules/playwright/index.mjs`. The CommonJS `index.js` gives `_electron ===
undefined` through `import()`, and all twenty runs die identically at launch — which looks exactly
like a broken suite and is not one.

Until the race is fixed these scripts are a development aid, not a gate, and nothing should be
reverted on their word alone.

---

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
