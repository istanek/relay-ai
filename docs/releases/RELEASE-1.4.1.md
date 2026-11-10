# RTX SPARK AI 1.4.1

One fix: the engine section added in [1.4.0](RELEASE-1.4.0.md) was invisible to exactly the people
who needed it most.

---

## The engine build shows for a hand-placed llama.cpp too

1.4.0 began reporting which llama.cpp build is installed and offering to update it. It read that from
`spark-runtime.json`, the record the app's own installer writes beside the binary — and returned
nothing when there was no record, which hid the whole section.

A llama-server someone put in `C:\llama` themselves has no such record. So the person running a
hand-placed engine — the one person with no other way to learn its version, and no update path at
all — saw nothing where the build was supposed to be. Reported within an hour of 1.4.0 shipping, with
a screenshot of an empty Runtime card.

The build now comes from what the running server reports in `/props`, which the app already reads to
work around backend differences. The section says which build it is, which is newest, and that this
app did not install it:

> Engine b10360 · not installed by this app (C:\llama\llama-server.exe) · newest is b11xyz
> Updating this one is yours to do, where you put it. **Install the managed runtime instead**
> downloads a verified build into this app's own folder and switches to it; your folder is left
> alone, and from then on updates are a button here.

An in-place update is deliberately **not** offered for a folder the app did not create. Replacing
what someone put there by hand is not this app's call. The managed install goes into its own folder
and only switches the setting once every check has passed, so the hand-placed engine stays exactly
where it is and switching back is one path in the field above.

When the local model has not started yet the server has reported no build, and the line says that
rather than guessing.

`lib/nativeRuntime.ts`, `lib/reasoning.ts`, `app/ModelLibrary.tsx`.

### One thing to know before switching

A hand-placed CUDA build carries the DLLs its owner chose. The managed install detects the CUDA
version from the driver and downloads the matching official build, so **that choice is made again
rather than carried over**. If the result does not suit, the way back is to put the old path into the
**llama-server executable** field and save.

---

## Also in this round

> **Corrected 2026-10-07, then corrected again the same day.** The measurement below was right and
> the conclusion was not: the assertion was asserting against the app working, and that one line is
> fixed. But "the suite is a gate and all 49 pass", written here a few hours later, was itself
> unmeasured — that run reported `printf`'s exit status rather than the scripts'. A run that is read
> gives 31 of 49. See [RELEASE-1.5.0.md](RELEASE-1.5.0.md).

The Playwright UI checks were measured rather than guessed at. Twenty runs of
`scripts/ui-conversation-reset.mjs` against unchanged code: 11 passed, 9 failed, and every failure
came from one line — a double bot switch — with three symptoms that all say the previous
conversation's state is still on screen. That was read as a race in `selectBot`, not a defect in the
test, and it is written up with the numbers in [NEXT-ROUND.md](../reports/NEXT-ROUND.md) for its own round.

Recorded there too: `SPARK_PLAYWRIGHT_MODULE` must point at `node_modules/playwright/index.mjs`. The
CommonJS entry gives `_electron === undefined` through `import()` and every run dies identically at
launch, which looks exactly like a broken suite and is not one.

## Verified

Windows 11 ARM64. Production build, `eslint` (0 errors), `tsc --noEmit`, and the full suite with four
files running at a time. The engine update itself has still not been exercised against live GitHub;
reading the installed build, comparing versions and choosing an asset are covered by tests, and the
download path is the first install's, unchanged.
