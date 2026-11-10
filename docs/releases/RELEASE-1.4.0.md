# RTX SPARK AI 1.4.0

Everything since [1.3.0](RELEASE-1.3.0.md). A round of things that were half-built: a backup with no
way back, a reviewer blamed for what it was not shown, an error message that sent an agent in
circles, and an inference engine that was installed once and never looked at again.

---

## The backups can be restored

1.3.0 added a daily copy of the conversations and stopped there. `listBackups()` was exported and
called by nothing: seven good copies could sit in `<profile>\backups\` beside a database the app
refused to open, with nothing in the interface mentioning them. That is a hope, not a safety net.

**Settings → Diagnostics → Backups** now lists them with their dates and sizes, takes one on demand,
and restores one. Restoring asks first, refuses while a run is working — that run is writing into the
file being replaced — and keeps the database it replaced beside the new one, so restoring the wrong
day is itself undoable. Nothing is ever deleted.

And when the database will not open, the error says so in terms that lead somewhere: *"The
conversation database could not be opened (file is not a database). 3 backups are available, the
newest from 2026-10-05. Open Settings → Diagnostics to restore one; nothing is deleted."* Finding
that out needed a correction on the way: SQLite does not read the file when it opens it, so a damaged
database opens fine and fails on the first statement. The check is the first statement now.

`lib/dbBackup.ts`, `lib/db.ts`, `app/api/backups/route.ts`, `app/DiagnosticsSettings.tsx`.

## The engine can be updated

llama.cpp is downloaded and verified on first use and then — until now — never looked at again.
`ensureLlamaRuntime` returned the executable if the file existed, full stop. No version check, no
comparison, nothing. The record of which build it was got written beside the binary and read by
nothing, so the app could not say from its own files what it was running.

That matters here, not in the abstract: reasoning budgets need **b10360 or newer**, so a machine set
up before that worked worse with nothing to explain why.

**Settings → Local models → Runtime** now says which build is installed and whether a newer one is
out, and offers **Update the engine**. The update takes the same path as the first install — download,
SHA-256, PE architecture, `--version`, and a CUDA device check on CUDA builds — into its own folder,
and moves the setting only once all of that passed. A failed update leaves the working engine exactly
where it was. A llama-server already running keeps its own executable until it is restarted.

It is a button, never automatic. A new llama.cpp build can change how a model answers, and that is
the owner's decision. The build on offer is chosen by the same code the installer uses, so "newer
available" never names something this machine cannot run.

`lib/nativeRuntime.ts`, `app/ModelLibrary.tsx`.

## A failed edit says what is actually wrong

`old_text was not found. Read the file again and copy its exact text.` is true and useless. It was
watched sending an agent to re-read a 174 kB file three times in one run, failing identically each
time, because nothing told it *what* differed.

The file is right there, so the mismatch is located instead of guessed at:

> old_text was not found, but the same text is at line 412 with different whitespace. Copy it exactly
> as the file has it: `"  const index = randInt(list.length);"`

> old_text was not found. Its first 3 lines match at line 88; line 4 differs. The file has `"…"`,
> old_text has `"…"`.

> old_text was not found, and none of it is in the file: its first line `"function shuffle(deck) {"`
> does not appear. Check the path, or read the file to see what is there.

An ambiguous match names both line numbers instead of asking for "more surrounding text" without
saying where. Nothing is edited on a looser basis — the match itself is still exact, because
whitespace is not noise in every language and this code cannot tell which.

`lib/workspace.ts`.

## Reading the same file twice stops costing twice

The same run read that 174 kB file four times, and each read was archived as its own observation and
sent in full until a compaction step packed it. A second read of an unchanged file now returns a
pointer at the first — which is in the run's own history, and in `obs_recall` when it was large enough
to be archived. Nothing is withheld; a file that changed between the reads is read again in full, and
a different range is a different read.

Mostly this is a consequence of the message above: the agent re-read because the error told it to.

`lib/tools.ts`.

## Jev is no longer blamed for what it was not shown

A review given 17.7 kB of 180 kB answered "unclear" on whether a completion claim was supported, and
the run came back **Jev: not verified**. That reads as a judgment on the answer. It is not one: the
reviewer was asked whether the evidence supports a claim and shown a tenth of the evidence.

When that happens the badge now says **Jev: not enough evidence**, with the measurement:

> The review read 10 % of this run's tool results (17.3 kB of 175.4 kB) and did not reach a clear
> judgment on that. This says nothing about the answer; it says the evidence did not fit.

The run's outcome is unchanged — it still completes as not verified and is still counted there in the
weekly summary. Only the sentence changes, and only when the evidence was genuinely thin: a tenth of
eight kilobytes is not a coverage problem, and a review that saw the evidence and still could not
decide stays "not verified".

`lib/reviewPresentation.ts`.

## A paused schedule tells you

Three failures in a row pause a schedule. The Tasks panel has always said "Paused" — but the point of
an unattended task is that you are not looking at the Tasks panel. Windows now gets a notification
naming the task and why it stopped. Nothing else changed: the scheduler behaves exactly as before,
and outside the desktop app this is still only a line in the log.

`lib/scheduledTasks.ts`, `electron/main.js`.

## Approvals switch both ways, from where the work is

"Approve and stop asking" could only turn the pauses off, and only while a card was on screen.
Turning them back on meant opening Settings, and a run already waiting could not be switched at all —
which is exactly when someone wants to. The composer now shows **Approvals: auto** or **Approvals:
ask** at all times and switches either way in one click. It takes effect on the next tool call,
including the one being waited on.

`app/ApprovalMode.tsx`, `app/api/tool-approvals/route.ts`.

## A local model needs a smaller window than it was told

The smallest local context window the agent can work in was computed from the **whole** tool catalog,
so an installation with no Google account and no MCP server was told it needed a window able to hold
schemas it never sends. It is read from the catalog this installation actually sends now: measured
here, **16,000 tokens became 13,000** — the difference between needing a 16k local model and a 13k
one. Connecting an account raises it again, honestly, because from then on the requests do carry it.

Two tests pinned `16000` as a literal; they read the floor from the code now, so they do not rot every
time the catalog moves.

`lib/localWindowMinimum.ts`.

## Settings → About says what is new

The guide to what the app does arrived in 1.3.0 and this version's release notes join it, bundled the
same way. After an update the app said nothing about what had changed, and About — the one place that
knows the version — was two lines long.

`scripts/bundle-feature-guide.mjs`, `app/AboutSettings.tsx`.

---

## A correction

The feature guide said *"ARM64 has not been run natively"*. That was wrong, and it came from reading
`arm64NativeExecution: false` in the release audit as a measurement. It is not one: it is a hardcoded
description of that audit's scope — "Static package integrity; no application or model execution" —
and it says the same on x64. The app is developed and used on Windows ARM64 daily. What genuinely has
no check is the **installed** build starting from its own installer rather than from a development
one, and the guide now says that instead.

## Verified

Windows 11 ARM64. Production build, `eslint` (0 errors), `tsc --noEmit`, and the full suite with four
files running at a time.
