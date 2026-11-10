# RTX SPARK AI 1.4.2

Everything since [1.4.1](RELEASE-1.4.1.md). One evening of using the app surfaced all of it: a prompt
that took minutes with nothing on screen but the word "Thinking", an attachment whose cost nobody
mentioned, and an engine the app had already replaced but still described by its old name.

---

## It says what it is actually doing

A 350 kB page was attached and the screen read **Thinking · Preparing the next step…** for six
minutes. Nothing was wrong: the model was reading a 126,000-token prompt. But "Thinking" was a guess
the app made whenever no step had started yet, and with reasoning switched off in the model menu it
was simply false.

The activity line now says what is happening and what it costs:

> **Reading the prompt · 127k tokens · about 5 min at this model's measured speed**
> Nothing is wrong; a large prompt takes this long to read.

The size comes from the estimate `prepareMessages` already computed before sending anything. The
time comes from the median prompt-reading rate of this model's own finished runs on this connection —
not an average across models, and not a guess. Where the provider reports no prompt/eval split
(every cloud connection), it says the size and claims no time rather than inventing one. Under 20,000
tokens it says nothing at all: most requests are ordinary and a line about each would be noise.

When a step does start, the step is the more useful thing to show, so this gives way to it. For a
small request the fallback is now "Waiting for the model", which is at least always true.

`lib/promptCost.ts`, `lib/context.ts`, `app/ActivityBar.tsx`.

## An expensive attachment says so before you send it

The cost is not a one-off. `lib/context.ts` re-inlines an attachment in full into **every** request of
the conversation, so the second question in that chat cost the same six minutes as the first. The
packing that excerpts a large tool result does not apply to attachments at all — 2 MB arriving from a
tool shrinks to about 1 kB after one compaction step, the same 2 MB arriving as an attachment never
shrinks.

The attachment chip now says so while it is still a chip:

> draw_generator.html · *about 118k tokens, re-sent with every message in this chat*

That is the sentence that would have saved the evening. It uses the same bytes/3 rule as the estimate
above, so the two figures agree instead of contradicting each other.

**It understates images.** `estimateTokens` counts a flat 4,096 tokens per image whatever its
resolution, so an image attachment's warning is weaker than it should be. Recorded in
[NEXT-ROUND.md](../reports/NEXT-ROUND.md) rather than guessed at.

`lib/extract.ts`.

## A restarted server is not assumed to be the same program

During the engine update the app's own log said `build: b10360` while `/props` on the running server
said `b11461`. The build is remembered per endpoint URL and the local server keeps its URL across a
restart, so the memory was never refreshed.

Not only a wrong line in a log: `knownBudget()` decides from that value whether the server accepts a
per-request thinking budget, so a stale answer sends the wrong request shape until something happens
to refresh it.

Starting the local server now forgets what was known about it. And the two separate caches of the
same fact — one in `lib/reasoning.ts`, one in `lib/runTelemetry.ts` — are one cache, because having
two is exactly how they came to disagree.

`lib/localModels.ts`, `lib/reasoning.ts`, `lib/runTelemetry.ts`.

## The engine says dates, not a verdict

"Up to date" was reported as wrong the morning after an install that was current when it ran. It was
not wrong when it was written: b11457 was the newest build at 21:23, and b11459, b11460 and b11461
were published over the following nine hours. Upstream ships several builds a day, so a binary
up-to-date/outdated claim has a shelf life measured in hours.

> Engine b11457 · installed 6 Oct · **newest is b11461, 7 Oct** · *Update the engine*
> Upstream publishes several builds a day, so a gap of a few is normal and not a reason on its own.

The reader can judge the gap. Four builds overnight is not a reason to do anything; a thousand builds
over two months is.

`lib/nativeRuntime.ts`, `app/ModelLibrary.tsx`.

## Two things that were unusable

**Restore in Settings → Diagnostics → Backups** rendered as unstyled white rectangles on the dark
panel — the buttons were added inside a `<dd>` with no class. The restore path worked; it just could
not be read, which for a safety net is the same as not working.

**The engine line did not refresh after an install.** The strip above it said "Ready" while the line
still named the old build and the path field still held the old path — and saving that field would
have switched back.

`app/interface.css`, `app/ModelLibrary.tsx`.

---

## Measured: three llama.cpp builds

Same model, same window, same 56,606-token prompt, cold cache each time, three runs per engine,
medians:

| build | prompt reading | generation |
|---|---|---|
| b10360 | 335.7 tok/s | 17.8 tok/s |
| b11457 | 358.8 tok/s | 18.6 tok/s |
| **b11461** | **443.3 tok/s** | 18.7 tok/s |

**This refuted a claim made earlier the same evening.** Two single samples from the application log
had suggested the newer engine was about a third slower at reading prompts — 635 against 414 tok/s.
They were not comparable: the slower sample was taken while the GPU was simultaneously prefilling
another large request, so it measured contention, not the engine. The controlled run shows b11461 is
32 % *faster* than b10360, and generation is unchanged across all three.

Worth stating plainly because the mistake is easy to repeat: a rate taken at 13,000 tokens does not
predict one at 131,000, and a sample taken under load does not describe the thing being sampled.

## Caught by the build, not by the tests

The first attempt at the activity line imported its formatter from the module that reads the database,
into `app/ActivityBar.tsx` - a client component. That pulled `node:fs` into the browser bundle and the
production build failed with *"the chunking context does not support external modules"*.

All 1,059 tests passed, `eslint` passed and `tsc` passed, because in Node `node:fs` is simply there.
Only `next build` knows the difference between what runs on the server and what is shipped to the page.
The formatter now lives beside the view type it formats (`lib/chatView.ts`); the query stays server-side.

Worth recording because the same mistake was made and caught once already in 1.3.0, with `reviewWeek`.
The lesson is about the gate, not the import: a release gate without `npm run build` cannot see this
class of error at all.

## Verified

Windows 11 ARM64. Production build, `eslint` (0 errors), `tsc --noEmit`, and the full suite with four
files running at a time.
