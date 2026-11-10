# RTX SPARK AI 1.2.0

Everything since [1.1.0](RELEASE-1.1.0.md). Five things you will notice, three you will not,
and one dependency upgrade that had to happen before this shipped.

---

## A window appears while the app starts

Starting the app meant several seconds of nothing: the local server has to answer before there is
any page to show, and until then the desktop stayed empty. There is now a splash window, up
immediately, carrying the app's own mark and gradient.

Its progress is partly real. The main process reports the two milestones it actually knows — the
server answered, the first page is ready — and the bar creeps between them so a slow start still
looks alive. It stops short of the end on its own, because only the main process knows it has
arrived.

`electron/splash.html` and `electron/splash.js`. No font, image or script is fetched from
anywhere: it has to render before the thing that would serve them exists.

## Chats get the name they were always meant to get

A chat was supposed to be titled by a short extra request to the model. Often it was not, and the
sidebar filled with the opening words of each question instead.

The title request was capped at 400 tokens. A model whose deliberation cannot be switched off —
and the app already knows some cannot — spent that budget before writing any of the title, so the
reply came back empty, the request was treated as failed, and the fallback was used. The budget is
now 1500, and a title that arrives cut off is used rather than discarded.

`lib/llm.ts`, `lib/provider.ts`. The budget is a ceiling, not a cost: a model that answers straight
away still spends a handful of tokens.

## Exports are filed by bot, and named by what they are

An export used to land in a folder named after its kind, under the name of the source file plus a
timestamp and a random code:

```text
Markdowns/notes.md 2026-10-05T19-23-45-123Z 1a2b3c4d.md
```

It now goes under the bot that produced it, dated, so a folder sorts itself:

```text
Agents/Einstein/Markdowns/2026-10-05 notes.md
Agents/Einstein/Reports/2026-10-05 Plague in Siberia.md
Agents/Mia/Code reviews/2026-10-05 server.ts.md
```

Exporting the same thing twice in a day gives `(2)`; nothing is ever overwritten, as before. Automatic
history snapshots moved to the same folder — they used the bot's id where exports use its name, which
made two folders for one bot. The vault is no longer seeded with six empty folders either: only the
ones an export actually used are created.

`lib/obsidian.ts`.

## Bots know where their output belongs

The workspace stays shared — a handoff inside a conversation and every review depend on one bot
reading what another just wrote. What was missing was tidiness: a research write-up landing beside
the application someone else is building.

The bots that can write files are now told that reports and write-ups go in `reports/`, and that work
belongs in the folder the user named — or in one made for it, rather than at the top of the workspace.
Generated pictures and attachments were already filed by the app (`images/`, `attachments/`).

It cannot cover everything. A file written by a script a bot ran is beyond any rule: that is an
ordinary command writing an ordinary file.

`lib/outputConventions.ts`, applied by `scripts/bundle-bots.mjs` so it survives the next regeneration.

## Spark can build a teammate

Ask for a bot and Spark will ask what it is for, how it should work, what it may do and who it works
with, then show you the result and wait before creating it. With an image service configured it
proposes a generated avatar; without one, the emoji stands and it says so.

The new teammate appears in the bot bar as soon as it is made. The roster is read once when the window
opens, so without a word from the run the bot was saved and invisible until the next start; the run now
says the roster changed and the window reads it again.

The tool joins the catalog **only in a conversation that has asked for a bot**, and then stays for the
rest of it. A tool definition travels with every single request, and this one is 282 tokens: carried
everywhere it would be a tax on every message of every chat for something used once a month. The test
that checks the smallest local window an agent can work in was the thing that caught it.

`lib/botBuilding.ts`, `lib/tools.ts`. It is a word match decided before the model sees anything — "make
me a travel bot" is caught, "I need someone for travel" is not. In Ask mode it pauses for approval like
installing an MCP server.

---

## Choosing a bot's model works

A bot's model was a text box with suggestions behind it. On Windows nothing appears until you start
typing, so the list looked broken; choosing a connection filled in that connection's first model,
which read as the app picking one by itself; and because it took free text, a name the provider does
not have was accepted and failed at the first request instead of at the dialog.

It is a list of what the connection offers. Choosing a connection now clears the model rather than
guessing one, and a model saved earlier that the provider no longer lists stays selectable and says
`(not listed now)` — the same courtesy the connection list already extended to a missing endpoint.

`app/BotSettings.tsx`.

## Continue, on a run the reviewer held back, says what to fix

A run Jev did not pass has always offered **Continue task**, and it sent the same sentence every other
run got: inspect the last action, finish the work, verify. Nothing about what Jev was unhappy with. The
agent resumed blind and could miss the same point again.

The button now reads **Continue and address the review** when there is something to address, and carries
the reviewer's own words: the questions it leans against and where each leans, the criteria the evidence
never showed, and a concern's own reason. It asks for each point to be either done or evidenced — a file,
a command's output, a source — and not restated as proof of itself.

It stays the ordinary Continue when the review is not the thing to address: supported, unavailable, an
abstention that leans nowhere, or an explained blocker, which the answer already states.

`lib/reviewPresentation.ts`, `app/RunReceiptView.tsx`. The gaps were already structured data in the
receipt and resuming a run already existed; this is the wire between them.

## An English question gets an English answer, from the first line

Asking Mia in English produced Czech progress lines — "Jdu na to…" — and only the final answer switched
to English. Elon and Einstein did the same.

The app's rule was never in doubt: answer in the language of the latest request, progress included, and
it is repeated to the model every round. Three bundled personalities carried `Language: user's language,
default Czech`, and a short "I'm on it" is exactly where that fallback wins: the line being written does
not yet reveal which language the request was in, so the model reaches for what its own character says.
By the final answer the request's language is unmistakable and it switched.

The fallback is gone from all three. `scripts/bundle-bots.mjs` now refuses to bundle a bot whose
instructions name a default language, so re-exporting the team cannot bring it back.

**If you keep your own copy of these bots**, the same line is in your export; the app's rule covers it,
but the bot will keep arguing with it until you remove it there too.

## Approvals answer where they are asked, and say so when the window is away

Two things made Ask mode heavier than it is.

**The mode could only be changed somewhere else.** A run paused on the approval card, and turning the
pauses off meant leaving it for Settings → Agent — a different window from the one holding up the work.
The card now offers **Approve and stop asking** beside **Approve once**: it approves this action and
switches to Auto, and says what that means. Not for a handoff, a schedule or a browser request, which
are consents to one action rather than a standing mode; and not for an action flagged as risky, which
pauses in Auto as well, so the button would be promising something it cannot deliver. A rejection never
changes the setting.

Settings → Agent keeps the control, because the card only goes one way: back to Ask is there.

**A paused run was silent.** With the window behind something else or minimised, the agent waited and
nothing said so. Windows now gets a notification naming what is being asked for — "The agent asks to
edit a file" — and the taskbar button flashes; clicking the notification brings the window forward onto
the card. Nothing is sent while the window is the one being looked at. A notification that cannot be
shown is swallowed: the shell must never be able to hold up a run, and a test asserts that by installing
a shell that throws.

`app/ToolApproval.tsx`, `app/api/tool-approvals/route.ts`, `lib/toolApprovals.ts`, `electron/main.js`.

A bot's own settings page named approvals without offering them, right beside "changes apply to new
runs", which together read as "not now". It now says where they live.

## The chat and the side panel have an edge again

With a file open for review beside the chat, the two panes ran into each other, and the transcript's last
line was cut off mid-sentence above the plan with nothing to end it — it read as text sliding underneath.

Both borders were there and both were the faint shade. The plan's own top border, which `spark.css` gives
it, had been overridden away by a later restyle; the panel divider used `--sp-line` while the stacked
layout for a narrow window already used `--sp-line-strong` for the same job. Both now use the strong one.

`app/interface.css`.

## An edit that is right to the character no longer fails on bytes nobody can see

A multi-line `edit_file` against a Windows file failed with "old_text was not found" — and failed the same
way on the retry, and the one after that. The file holds `\r\n`; a model writing a multi-line `old_text`
into a tool call sends `\n`. The text matched to the character and not to the byte.

An edit that does not match is now retried once with the line endings the file uses, and the replacement is
written in them too, so an edit does not leave one block in the other convention. This is not fuzzy
matching: text that is genuinely absent still fails, and an ambiguous one still says it matched twice.

`lib/workspace.ts`.

The other way the same loop ended — `old_text` and a line range sent together — is a real ambiguity and is
still refused, but the refusal now names the repair instead of leaving it to be guessed. A run spent its
last rounds re-sending the same pair until the loop guard stopped it with the file half-edited.

## Three you will not notice

**A chat says when it is pinned to a folder you have moved away from.** A conversation keeps the
workspace its first run used, so changing the working folder leaves open chats where they were. The
sidebar already showed the right path; it now also says that the two have parted company.

**Running one test instead of 1001.** `npm test obsidian` runs the files whose names match;
`npm test -- --name "CLIXML"` runs one test across all of them. They still run one after another
because they share a database.

**A lint that is worth reading.** `npm run lint`, with four rules rather than a recommended set that
would answer with hundreds of findings. It reported no unawaited promises anywhere in the app, which
is the mistake it was mainly added to catch. Three dead imports went; about thirty unused bindings in
tests are warnings, to clear as those files are touched.

## The upgrade

**Next.js 16.3.5 → 16.3.8.** 16.3.5 carries a critical remote-code-execution advisory in `next/og`.
The app does not use `next/og`, so the path was not open, but the library ships inside the installer.
The production dependency audit is now clean.

---

## Verified

1001 tests and the typecheck pass. `npm run lint` reports no errors. Installers for x64 and ARM64 built
and audited from this source.
