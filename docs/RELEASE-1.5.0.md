# RTX SPARK AI 1.5.0

Everything since [1.4.2](RELEASE-1.4.2.md). 1.4.2 made the cost of an attachment visible; this one
reduces it — a document or a picture in an earlier turn is now shortened instead of the whole turn
being dropped. ComfyUI is in the MCP list without anyone configuring it, the file picker finally
offers everything the app can read, and the 49 Playwright UI checks turn out never to have been read
at all.

---

## An attachment no longer takes its turn down with it

A document attachment is re-inlined in full into every request of the conversation, and the
excerpting that shrinks a large tool result has never applied to it. Compaction's only lever on a
turn carrying a 126,000-token page was to drop the whole turn — the user's question with it.

A user message can now be packed. When the window runs short, an earlier attachment becomes a head
and a tail with the middle marked, and an earlier picture becomes the line that names it:

```
--- attached: page.html ---
PAGE-OPENING
…about 2 kB…
[… excerpt; middle omitted …]
…about 2 kB…
[This attachment is shown as an excerpt to make room. history_recall has this message in full.]
```

Measured on two 15,000-token pages in a 32k window: the earlier page goes from 900 lines to 23, the
newer one stays whole, and the earlier question survives. Pictures are the larger saving — one
screenshot is charged a flat 4,096 tokens and a generated image is tens of megabytes of base64 on the
wire — and a packed turn sends the name instead: *"Image attachment: hero.png (attachment_id: …, saved
as attachments/hero.png). Its pixels were left out to make room; view_image can open it again."*
Nothing is lost: `history_recall` has the message as it was, and `view_image` reads the file back.

**The request being answered is never shortened.** That needed a correction while writing it: being
indispensable does *not* protect a unit from packing, because `planContext` has a forced pass that
packs kept units when the window is otherwise impossible (`lib/context.ts`). So the newest user
message is withheld from packing explicitly. An attachment you just sent reaches the model whole, or
the request fails loudly. `tests/final-context-budget.test.mjs` caught the first version, which
would have shortened it silently.

`lib/context.ts`, `tests/attachment-packing.test.mjs`.

## The file picker offers what the app can actually read

Clicking **+** in the composer showed a handful of types, and attaching a web page or a source file
meant switching the dialog to "All files" first. The reader had taken `.html`, `.ts`, `.tsx`, `.js`,
`.jsx`, `.py`, `.sql`, `.sh`, `.css`, `.ini`, `.cfg`, `.toml`, `.tsv` and `.markdown` all along — the
picker's list and the reader's list had simply drifted apart.

One list now (`lib/attachmentTypes.ts`), read by both, plus `text/*` so a file the dialog cannot
classify by name is still offered when the system knows it is text.
`tests/attachment-types.test.mjs` fails if either side grows without the other, and checks in both
directions: everything readable is offered, and everything offered is readable.

`lib/attachmentTypes.ts`, `lib/extract.ts`, `app/page.tsx`.

## ComfyUI is already in the MCP list

ComfyUI runs on the same machine and answers on a fixed address, so there was nothing to discover and
a form to fill in anyway. The list now starts with it: **Settings → Accounts and MCP → ComfyUI**,
`uvx hh-mcp-comfyui@latest` against `http://127.0.0.1:8188`, enabled.

Enabled means the agent is told it exists, so the first connection installs uv and the package into
that server's own folder — the way any `uvx` server here does. That first connection is **Connect** in
Settings, or the agent reaching for the server inside a task you asked for; it is not something that
happens on its own, and nothing is downloaded before it. Agent → Ask for approval pauses every MCP
call, including that one. If you would rather it never start by itself, turn it off in the same place
and Connect by hand.

`hh-mcp-comfyui` is a community server and the entry pins it, twice:

```
uvx --with mcp[cli]==1.9.4 hh-mcp-comfyui==2025.7.1.1
```

That is a correction to this release, made after it was first published, and the reason is worth
reading before anyone copies the original line. The first version followed the project's own
documentation and asked for `@latest`. The package asks for `mcp[cli]>=1.6.0` with no upper bound and
has not been released since 1 July 2025, so uv resolved the current SDK — `mcp` 2.3.0, where `FastMCP`
became `MCPServer`. The server died on its first import, before it could say anything over the
protocol, and every Connect ended in *"MCP error -32000: Connection closed"*.

On Windows ARM64 there was a second wall in front of that one. `mcp` 2.x pulls `pyjwt[crypto]`, and
`cryptography` ships its last `win_arm64` wheel at 46.0.3 — 47 and later are x64 only — so uv fell
back to building it from source and wanted Rust and OpenSSL. `mcp` 1.9.4 does not pull it at all, so
the single pin clears both.

The notes written an hour earlier said pinning was "worth doing for anyone who would rather decide
when third-party code on their machine changes", and then shipped `@latest` anyway. An unmaintained
package with an open-ended dependency is exactly the case that advice was about.

The address is a setting, not a secret, so Settings shows its current value and anyone running ComfyUI
on another machine or port can change it (`publicEnv`, `lib/mcpServers.ts`). The workflows folder is
offered the same way, as an empty field; left blank it is not passed at all, so the server keeps its
own default. Environment values are otherwise never sent to the browser, and a name that looks like a
credential — anything with `KEY`, `TOKEN`, `SECRET` or `PASSWORD` in it — cannot be declared readable,
so the field cannot become a way to read a key back out.

**It is merged into the list, not written into your configuration.** The first attempt seeded it into
`config.env` at startup, and `scripts/ui-keys-at-rest.mjs` caught what that costs: it checks that a
start leaves every byte of `config.env` alone except the key it migrates out of it, and a seeding
start no longer did. That check is worth more than the convenience of storing a default, so the
built-in is now a read-time merge and a profile that has configured nothing has no `config.env` at
all. Editing or disabling ComfyUI stores a full copy, which the merge then leaves alone; removing it
records the ID in `SPARK_MCP_HIDDEN`, so the delete is final. Both of those are the user's own writes,
which is when writing the user's file is right.

## A local MCP server that dies now says why

The same bug took an hour to find for a reason that had nothing to do with ComfyUI: the stdio
transport's stderr was drained and discarded (`transport.stderr?.on("data", () => {})`). A local
server that fails on startup writes its traceback there and nothing at all over the protocol, so the
client reports "Connection closed" and the actual cause — `No module named 'mcp.server.fastmcp'` —
goes in the bin.

The last lines are now kept and carried on the error, through the same redaction that already covers
exception text, so a configured key cannot ride out in a stack trace. Settings shows:

```
MCP error -32000: Connection closed — the server said: ModuleNotFoundError: No module named 'mcp.server.fastmcp'
```

`tests/mcp-errors.test.mjs` covers the three things that matter: the reason reaches the message, only
the tail of a noisy server does, and a secret in its environment never does.

`lib/mcpBuiltIn.ts`, `lib/mcpServers.ts`, `app/IntegrationsSettings.tsx`, `tests/mcp-built-in.test.mjs`,
`tests/mcp-errors.test.mjs`.

## The 49 UI checks: what a run that is actually read says

This section was written, during this release, as **"They are a gate: 49 of 49 pass."** That was
wrong, and the way it was wrong is the point.

The 49 scripts were run in a loop that reported each one like this:

```bash
timeout 900 node "$f" > "$S/$n.log" 2>&1; echo "$(printf '%-34s' "$n") exit=$?"
```

Bash expands the line left to right, so the command substitution runs `printf` **before** `$?` is
read: every line reported `printf`'s status. Forty-nine zeroes, none of them about the scripts.

```bash
$ bash -c 'false; echo "$(printf x) exit=$?"'
x exit=0
```

A loop that reads the status gives **31 of 49**, and getting there needed four repairs.

**The splash window had been breaking 21 of them since 1.3.0.** That release added the first screen
(`createSplash`, `electron/main.js`); 21 scripts launch the real `electron/main.js` and take
`app.firstWindow()`, which is now the splash. It closes as soon as the app window is ready, so the
script waits for a message box on a page that is being torn down — *"Target page, context or browser
has been closed"*. `tests/helpers.mjs` now has `appWindow()`, which takes the window on `http`, and
those scripts use it. Three releases shipped with those checks dead and reported green.

**They need `--import ./tests/register.mjs`,** the way `scripts/test.mjs` runs the node tests.
Without it `lib/db.ts` cannot even be imported: Node does not resolve `./taskSchema` to a `.ts` file.

**They need a tree without a developer `.env.local`.** Several refuse to start beside one, by design,
and the rest quietly pick up the author's real endpoints — `ui-smoke` finds the model folder it was
told would be missing, `ui-model-picker` counts seven models where it expects none. The handoff
already said to run them from a copy; this release found out why that line is there.

**Two assertions are 1.5.0's own doing.** `scripts/ui-attachment-files.mjs`, described below, and
`scripts/ui-mcp-setup.mjs`, which checked that no MCP server is configured while an install waits for
approval. A fresh profile is no longer empty — it lists ComfyUI — so that one now asks about the
server under approval instead of counting.

Both were found by running the whole suite twice: once against this build and once against 1.4.2's,
with the same scripts. 1.4.2 gives **30 of 49**, and the two failure lists differ by three.
`ui-keys-at-rest` and `ui-mcp-setup` fail only there, and this release fixes both.
`ui-local-models-page` fails only here, in one run of the suite and not the other, and one pass to one
failure in two runs of its own — the 1.1.0 notes already list it among the scripts that can fail on a
loaded machine. `ui-attachment-files` is the one this release genuinely broke, which is how the
comparison earned its keep.

What remains red, with the suite otherwise running: six scripts that
[TECHNICAL-HANDOFF.md](TECHNICAL-HANDOFF.md) already records as drift against features that moved on
(`ui-autonomy`, `ui-model-picker`, `ui-output-budget`, `ui-code-review`, `ui-session`,
`ui-run-activity`); three that need something this machine does not hand them (`ui-real-services`
wants an authorized `SPARK_REAL_CONFIG`, `ui-packaged` a packaged executable, `ui-local-launcher` a
real `llama-server`); and the rest, which are a round's work in themselves and are listed in
[NEXT-ROUND.md](NEXT-ROUND.md).

**The `ui-conversation-reset` finding still stands.** Line 147 asserted an empty chat after two bot
clicks, and clicking a bot is not "clear the view": `selectBot` opens that bot's last chat, or the
first one it owns. In this fixture every conversation belongs to the bot displayed as Elon, so
switching back to him correctly loads one, and the assertion was racing that load — 11 passes and 9
failures over twenty runs. That script passes now. What did not follow from it is the sentence this
section used to open with.

The lesson is not the one recorded a few hours ago. It is: **a green number you did not actually read
is worse than a red one**, because it also costs you the conclusions you drew from it. The 1.3.0 and
1.4.1 notes carry corrections, and both of those have now been corrected a second time.

---

## What the first attempt at pictures got wrong

Packing pictures was written, failed, and was nearly shipped without them. Replacing the image parts of
a packed turn with a line naming the file made `tests/attachment-files.test.mjs` end in

```
Compacted context still exceeds its budget. Choose a larger context window.
```

Removing data from a prompt should not make it impossible to assemble, and the first read of that was
that the image accounting in `planContext` was wrong. It was not. `planContext` decided correctly and
`compact()` threw the decision away: it rebuilds the selection from a fresh `messageUnits()` call and
never re-applied `plan.packs`, so every unit it rebuilt came back unpacked. Tool observations were
immune and hid it for three releases — `markObservationsPacked` writes their packing to the database,
so a rebuild reads it back, while a user unit's packing exists only in the plan.

Instrumented, the two numbers were `base: 13837` in the plan against `est: 26115` at the final check: a
difference of 12,278, which is exactly three images at 4,096 tokens each. `compact()` now re-applies the
plan's packs, and `tests/attachment-packing.test.mjs` asserts that a packed turn stays packed through a
compaction step.

The same fix makes `scripts/ui-attachment-files.mjs` take a different path, and that is worth saying
plainly, because the check had to be changed in two places and neither was free.

Its mock answered "the page follows the screenshot" to *any* request whose history contained a tool
result. Before 1.5.0 the earlier turn was compacted away whole, tool result included, so the rule
never misfired; now that turn survives with its picture packed, and every later question got the wrong
answer. Making the rule ask about the turn being answered rather than the history then failed for a
second reason: `view_image` hands its picture back as a *user* message, and the mock's "what did the
user type" helper was picking that up. The app says so in the message itself — "This is the tool's
visual result, not a new user request" — and the helper now skips it, which is what it always claimed
to do.

The second change is a weakening and is named as one. The check that an older message still points at
the workspace where its file was saved asserted that the text part *ends with* the saved path. A
packed picture names the path and then says why its pixels are gone, so it now asserts the part
*contains* it. The property — the older message names the file where it really is, not under the new
default workspace — is unchanged.

The app's behaviour is the improvement in both cases: the question, the answer and the tool result are
kept, and only the image bytes go.

## Verified

Windows 11 ARM64. Production build, `eslint` (0 errors), `tsc --noEmit`,
`node scripts/audit-source.mjs` (588 staged files, no private paths or credentials), **1,081 of 1,081
tests**, and **31 of 49** Playwright UI checks against a build of this commit, from a copy of the tree
without a developer `.env.local`. An earlier run of the same suite gave 32; the difference is
`ui-local-models-page`, which measured one pass and one failure in two runs of its own. The number
here is the one this build produced, not the better of the two.

The 18 that fail are listed and accounted for above: six are drift the handoff already recorded, three
need something this machine does not hand them, and the rest are in
[NEXT-ROUND.md](NEXT-ROUND.md). The same 49 against 1.4.2's build pass 30; the two failure lists
differ by three, all three accounted for above.

The only change after that run is this document, which `scripts/bundle-feature-guide.mjs` copies into
Settings → About.

**Re-cut 2026-10-07, same version.** The ComfyUI entry as first published could not connect; the fix
is above, and `v1.5.0` and its installers were replaced rather than superseded by a 1.5.1, because
nothing else had changed and the broken artifacts were an hour old. Checksums in the GitLab release
are the ones to trust; the first pair is gone.
