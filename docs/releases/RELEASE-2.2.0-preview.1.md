# Relay AI 2.2.0-preview.1

A preview of the next release, built from branch `codex/chrome-handoff-2026-10-20`.
Changes since [2.1.0](RELEASE-2.1.0.md): working in your own Chrome tab while Relay
stays in front, a full audit of the app with its findings fixed, and safer handling
of web pages, mail and MCP servers. Existing bots, settings and chats are retained.
This is not a release: there are no installers, and Fixer exports made from it are
previews too.

## Your Chrome tab, with Relay in front

- Relay can stay in front of Chrome while the agent reads and controls your tab. A
  covered or minimized Chrome window used to stop rendering the page, so scrolling
  never finished and sharing paused. The Relay Tab extension (now 0.3.7) keeps the
  shared tab rendering until sharing ends; the page then sees itself as visible, so
  its videos and animations keep running meanwhile.
- When the extension in Chrome is older than the one Relay brings, Relay says so and
  tells you to choose Reload in `chrome://extensions`.
- A failed Chrome read says what really happened (the tab was closed, the extension
  disconnected, the pairing is gone) instead of "the chat, bot or model changed".
- The agent never switches to another browser when your tab fails: not the private
  browser, not a browser opened from a command, an acceptance check, an MCP browser
  server or a coding worker. Continue keeps that rule; a new message of yours can
  ask for another browser.
- A short pause in the tab's images no longer takes away the control you allowed;
  a long or repeated one still does. Slow models get more time to act on a page that
  has not changed. Keys that scroll the page (PageDown, Tab) no longer end sharing.
- Share screen can forget paired browsers. In a terminal window, typing and Enter
  still ask each time, even with session control.

## Answers, Continue and voice

- Continue no longer switches a Czech chat to English, and shows a small
  "Continued" marker instead of the app's own sentence. Fixer has Continue too.
- A failed run says what broke - a refused key, a missing model, an unreachable
  server - and hides Continue where it would only fail again.
- Edit and resend your latest message, or regenerate the latest answer.
- Read-aloud keeps reading the answer after a spoken preamble, and Czech dates and
  abbreviations no longer split sentences.
- Finished turns keep the text you were reading on screen; switching chats no
  longer flashes the empty greeting.
- Claude models on the NVIDIA gateway work: a rejected temperature is retried
  without it, and only for that model.
- Screen-sharing chats stay smaller: older frames are packed out of the context.
  Jev no longer reviews answers that rest only on screen images it cannot see.

## Safety

- `fetch_page` reaches only public addresses, unless your own message names the
  host; redirects are checked at every hop and pages are capped at 5 MB. Pages that
  need a browser run in a locked-down hidden window.
- After the chat has read Gmail, Drive or Calendar content, page fetches, MCP calls
  and commands ask first, also in Auto mode; scheduled runs that read the web ask
  before commands.
- A search key the provider rejects is shown in Settings and no longer offered to
  the model; search falls back to DuckDuckGo where possible.
- The built-in ComfyUI server ships switched off: nothing is installed until you
  enable it, and its Python packages resolve as of a fixed date. MCP keys typed into
  a server address or a credential argument are kept encrypted like tokens, in a file
  older releases leave alone.
- Deleting a chat erases it from the database file and can be undone for 10 seconds.
  You can also remove it from the daily backups; otherwise the dialog says how long
  they keep it.
- `npm run dev` listens on 127.0.0.1 only.

## Settings and accessibility

- Settings warns before discarding unsaved changes. Approvals has its own choice in
  Settings > Agent, and switching to Auto asks first.
- Jev has separate switches for start checks, assistance and answer review.
- The C dictation shortcut no longer records inside Settings, Tasks or dialogs.
- Dialogs take focus, trap Tab and close with Escape; approval cards are announced;
  the page language follows the chat; tooltips are gone.

## Google and MCP

- Drive reads PDF, DOCX, Sheets and Slides; Gmail reads attachments. Pictures reach
  only a model that takes images, checked and resized like other images.
- MCP servers that sign in with OAuth 2.1 can be connected: Sign in opens the
  server's page, and the tokens are kept encrypted and renewed.

## For developers

- The feature guide test passes on any checkout (one line ending everywhere).
- `npm run test:ui` runs the UI checks; Playwright is a declared dependency.
- Release and preview builds are stamped with their commit and refuse a stale build.
- `npm run clean:builds` lists old build folders and only deletes with `--delete`.
- GitLab verify runs automatically once a Windows ARM64 runner is registered.
- On Electron's Node 24 a recursive delete follows directory junctions. The app's own
  deletes now go through lib/removeTree.ts, which never enters a link; remove a
  junction to shared `node_modules` before deleting a folder that holds one.
- UI checks launch the app from their own run folder; the bridge and the extension are
  type-checked; runs start sooner because model discovery overlaps the start checks.

See docs/reports/DEVELOPMENT-STATUS-2026-10-21.md for what was verified, what is partial and
what needs the owner.
