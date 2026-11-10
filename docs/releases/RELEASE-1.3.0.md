# RTX SPARK AI 1.3.0

Everything since [1.2.0](RELEASE-1.2.0.md). One change you watch happen, four that keep something
from being lost or wrong, and a development round that paid for itself by finding a real bug.

> **Rebuilt in place.** The installers published first under this tag answered a short English turn
> in Czech. The fix is in the section below, and the artifacts here replace the originals rather than
> becoming a 1.3.1 — if you downloaded this release before the checksums shown in `SHA256SUMS.txt`,
> download it again.

---

## While it works, you can see what it is doing

Watching a coding run meant reading one sentence of prose with everything that mattered folded
away behind **Run activity**, **Run details**, **Plan** and **Tool history**. Each was a separate
thing to open, the one you wanted was never the one you opened, and the sentence changed every
round, so there was nothing to follow.

Now every round the agent writes stays on screen in the order it was written, and the steps it
took print underneath the words that led to them — one line each, nothing to open. When the run
finishes, the rounds fold back into the answer and the full list moves into the run's own record,
because by then it is history.

The step list at the top of the window used to open into a second copy of all of this. It is a
status line now: what is happening, how long it has been going, how many steps. The only list of
steps during a run is the one in the transcript; afterwards, the one in **Run details**.

Pictures a tool produced are visible while the run is still going, too. They were only ever in the
collapsible list that this removed, so they came along to the transcript rather than disappearing
with it.

`lib/responsePresentation.ts`, `lib/chatTurns.ts`, `lib/chatView.ts`, `app/TurnResponses.tsx`,
`app/ActivityBar.tsx`.

## It answers in the language you wrote in

Ask in English, get English. Ask in Czech, get Czech. That is what the prompt always said, and it
held until a turn was short: a long English request was answered in English, then **"yes, go ahead"**
came back in Czech. The downloaded run record of that turn contains no Czech anywhere — not in the
request, not in the objective, not in the acceptance checks. The instruction was right and the model
simply decided otherwise.

So the app no longer asks. It reads the language from the user's own messages in code and names it:
the reminder that closes every request now says **"write all user-facing prose in English"** rather
than "match the language of the latest request". An instruction, not a judgment to be outvoted.

Czech and English are decided this way, because those are the two it is known to get right; anything
else falls back to asking the model, exactly as before. Words that mean something in both languages —
"a", "to", "do", "by", "on", "no", "i", "me" — are deliberately not used as evidence, so one of them
in a short message cannot settle it the wrong way. Code, paths and links are not a language choice.
A message that says nothing either way ("ok") keeps the language you were already speaking.

The language is read once, when the run starts. It is part of the prompt head on a server that
merges system messages, and a head that moves between a run's requests throws away the whole prompt
cache — which is also how the first attempt at this was caught, by eight prefix-stability tests.

`lib/responseLanguage.ts`, `lib/prompts.ts`, `lib/context.ts`, `lib/llm.ts`.

## The conversations are backed up

The database had already corrupted once — `AppData\Roaming\spark-chat\corrupt-20260919-112028\`
is still there — and the only automatic backup was the optional Obsidian one, which saves each
bot's notes, not the chats. If the file went, the chats went with it.

SQLite can copy itself consistently while the app runs. It now does, once a day, into
`<profile>\backups\`, keeping the last seven and dropping the oldest. The copy is written under a
`.partial` name and renamed only when it is complete, so an interrupted backup never replaces a
good one.

`lib/dbBackup.ts`, `lib/scheduledTasks.ts`.

## A long conversation keeps its memory

1.2.0 fixed chat titles: a model whose deliberation cannot be switched off spent the whole token
budget before writing anything, and the empty reply was treated as a failure. The same budget sat
under four other calls, and one of them matters more than titles did.

When a conversation grows past the window, the app asks the model to write a short working memory
of what was dropped. That request had the same 800 tokens, and when it came back empty the app
silently fell back to an extractive dump — no error, nothing on screen, just a conversation that
worked less well from then on.

The budget is now 1600, which leaves room to deliberate and still answer. If the answer is *still*
cut off, what arrived is kept and labelled — "this memory was cut off at its budget; history_recall
still has the conversation in full" — rather than thrown away. The summaries of individual tool
results got the same treatment. The two calls that must return valid JSON only got more room; a
truncated JSON object is not half an answer, it is no answer.

`lib/context.ts`, `lib/provider.ts`, `lib/evidenceReducer.ts`, `lib/learning.ts`.

## A file write that could fail for no reason

On Windows, replacing a file means renaming a finished copy over it, and that rename fails with
`EPERM` while anything else still has the target open. Something usually does: Defender scans a
file the moment it is written, editors and backup tools hold handles. The app reported this as
"the file changed immediately after writing" on an edit that was in fact fine.

It was found by running the test suite four files at a time, where about one write in a thousand
lost the race. The handle is released within milliseconds, so the replace now waits briefly and
tries again, up to five times over 300 ms. A failure that is not contention — a missing source,
a bad path — still fails immediately.

`lib/replaceFile.ts`, used by `lib/workspace.ts` and `lib/agentMemory.ts`.

## Diagnostics says what Jev caught this week

The report had a lifetime count of answers Jev could not verify, which tells you whether this has
ever happened and nothing else. The useful question is whether the reviewer is earning its place
now: a week it held nothing back is a week it cost tokens and changed nothing, and a week of
held-back runs all failing the same criterion is a prompt that needs fixing, not a reviewer that
needs tuning.

> 12 runs reviewed in 7 days: 9 verified, 2 held back, 1 not verified.
> Most often: an acceptance criterion was not shown to be met (2).

Counted from the receipts the runs already store, so it needs no log file. Reasons are the
reviewer's own question ids put into English — never a criterion's text, which can quote your own
task, so the line is safe to paste into an issue.

`lib/reviewWeek.ts`, `lib/reviewPresentation.ts`, `app/DiagnosticsSettings.tsx`.

---

## Development

**The test suite takes 100 seconds instead of 320.** The note left by 1.2.0 said the blocker was
fixed ports; it was not — the helpers have used ephemeral ports all along, and each test file
already gets its own process, its own in-memory database and its own temporary workspace. Running
four files at a time simply works. `npm test` does that now; `npm test -- --serial` goes back to
one at a time when a failure is confusing. The one thing parallelism did break was the Windows
rename above, which is a real bug it found rather than a cost it imposed.

**Lint is part of CI.** `npm run lint` runs before the suite in all three jobs — it is the cheapest
of the three checks and the only one that reads every file, so a slip fails in seconds rather than
after twenty minutes.

**The eight React dependency warnings are gone**, none of them silenced blindly: three stable
callbacks were simply named in the lists that depend on them, one empty array was made a constant
so it stops being new on every render, and the two the rule gets wrong — refs holding revision
counters, not DOM nodes — say so where they are.

**Test workspaces clean up after themselves.** A run killed mid-test never reached its own cleanup;
months of that left 42 directories and 51 MB. Each run now sweeps what is older than a day, never
touching a run in progress.

**The workspace browser says what a folder costs**, not only what is in it: a size on every row, a
folder's whole subtree on its own row, and the heaviest files named when a folder passes 50 MB. A
24 MB generated image used to look exactly like a 4 kB note in a list of names. Nothing deletes
anything — the files are yours — so there is an **Open this folder** button and your own file
manager does the removing.

**There is a guide to what the app does**, for someone who is going to use it rather than build it:
[FEATURES.md](../FEATURES.md). `docs/` had 44 files about how things are built and none about what they
do. It is in **Settings → About** as well as the repository: `docs/` is the one folder the release
audit keeps out of the installer, so a guide written for users was the one thing users could not
read. It is bundled as source (`scripts/bundle-feature-guide.mjs`), which needs no exception to that
audit, and a test fails if the two copies drift apart.

## What this release did not do

> **Corrected 2026-10-07, then corrected again the same day.** The first correction read: "this was
> wrong, the suite is sound and all 49 scripts pass." It was not measured — the loop behind it
> reported `printf`'s exit status, not each script's. The one assertion it named was genuinely wrong
> and is fixed, but the paragraph below was closer to the truth than its correction: a run that is
> read gives 31 of 49, and 21 of the scripts had been dead since *this* release added the splash
> window, which is what `app.firstWindow()` returns. See [RELEASE-1.5.0.md](RELEASE-1.5.0.md).

The Playwright UI checks are not a gate on this machine. `scripts/ui-conversation-reset.mjs` was
run three times against unchanged 1.2.0 code, before any edit to it: one pass, two failures. Every
UI conclusion here therefore rests on the 1014 node tests, `tsc` and `eslint`; the Playwright
scripts were kept current with the markup but prove nothing either way until the instability is
diagnosed. [docs/reports/NEXT-ROUND.md](../reports/NEXT-ROUND.md) says what the next person should measure first.

## Verified

Windows 11 ARM64. Production build, `eslint` (0 errors), `tsc --noEmit`, and the full suite with
four files running at a time.
