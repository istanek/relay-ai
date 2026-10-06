# What 1.2.0 deliberately left alone

Found while building 1.2.0, verified, and not done — each is its own round. Ordered by what it
would cost to be wrong about it.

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
