# Chrome browser pairing and tab control

Relay AI can read, and with separate permission control, the active tab of the user's own Chrome: the page as the
user sees it, with its sign-in. This goes through a small Chrome extension, Relay Tab, that is paired with the app
once. There is no per-page Share or Connect button: after pairing, a request about a page connects the active tab by
itself.

This is not the built-in browser ([BROWSER.md](BROWSER.md)), which is a private Chromium of the agent's own, without
accounts. While a user turn works on a Chrome tab, the built-in browser is withheld.

This document covers installing and pairing the extension, what happens on a page request, viewing, control, what
ends sharing, updating and forgetting, and where the parts are in the code. The user's view of the same feature is in
[FEATURES.md](FEATURES.md). The history of the extension's versions up to 0.3.8 is in
[reports/CHROME-EXTENSION-CHANGES-2026-10-21.md](reports/CHROME-EXTENSION-CHANGES-2026-10-21.md); what 0.3.9 changed
is under "Updating the extension" below.

## The parts

| Part | Where | What it does |
|---|---|---|
| The extension | `extensions/relay-tab/` | Manifest V3, Chrome 120 or newer. `popup.html` and `popup.js` are the pairing popup; `background.js` is the service worker; `watcher.js` waits for a page request; `client.js` pairs, attaches Chrome's debugger to the tab, captures frames and sends input. Its version is in `manifest.json` |
| The download | `electron/chrome-extension-package.js`, `app/api/chrome-extension/route.ts` | Builds `Relay-Chrome-Tab.zip` from a fixed list of the extension's files |
| The bridge | `electron/chrome-tab-bridge.js` | A loopback HTTP server in the app's main process that the extension talks to |
| Remembered browsers | `electron/chrome-tab-trust.js` | The file `chrome-tab-trust.json` in the app's profile folder: the bridge's port and, for each paired browser, the extension's origin and a hash |
| Page requests | `lib/integrations/chromeAuto.ts`, `lib/integrations/chromeTab.ts`, `lib/integrations/chromeReadEnd.ts` | The `read_chrome_tab` tool, pairing state, and the wording of every way a read can end |
| Frames, control and approvals | `lib/integrations/sharedScreen.ts`, `lib/integrations/screenRoute.ts` | Shared with native window sharing: the tools `view_shared_screen` and `control_shared_window` |
| The pin | `lib/integrations/browserTarget.ts` | Keeps other browsers out of a turn that works on the user's tab |
| The controls | `app/ScreenShare.tsx`, `app/SourceMenu.tsx`, `lib/client/chromePairing.ts` | **Chrome** in the **Add source** menu, the pairing dialog, the sentence the app says after a pairing and when it stands, and the sharing and control buttons |

## Install and pair

Chrome 120 or newer, and the desktop app. Pairing needs no model. Asking about a page needs a model that takes
images.

1. In the app choose **Add source** (the **+** in the message box), then **Chrome**. It sits beside **Screenshot**
   and **Share screen** in that menu. **Chrome** only opens
   the browser connection: it lists no windows and captures nothing. Other applications and the desktop are shared
   through **Share screen**, and a single **Screenshot** is an attachment of its own.
2. In the dialog choose **Pair Chrome browser**. It shows a pairing code with a copy button, and the time the code
   expires. A code is valid once, for two minutes.
3. In the same dialog choose **Download extension** and unzip `Relay-Chrome-Tab.zip` into a folder that will stay
   where it is. Chrome loads an unpacked extension from its folder every time.
4. In Chrome open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the unzipped
   folder. The extension asks for the permissions `debugger`, `activeTab`, `storage`, `tabs` and `alarms`, and for
   the host `http://127.0.0.1/*`.
5. Open the extension's popup (**Relay AI**, with "Chrome" beside it), paste the code into **Pairing code from
   Relay** and choose **Pair browser**. Any tab will do, `chrome://extensions` included: pairing reads no page. Leave
   **Connect the active tab when I ask Relay to read a page** ticked, as it is by default. Without it the browser is
   paired, but no page request connects a tab.
6. The app's dialog closes and the app says by itself "Chrome paired. Ask about your current page in chat." in the
   sharing bar above the chat (in Fixer, above the message box). The sentence has no timer. It stays until the next
   thing is done with a source or the chat: a source dialog is opened, a tab connects, the model is changed, the
   task is stopped, or the chat or the bot is left. **Chrome** in the **Add source** menu now says "Paired · idle".
   The popup now offers **Forget pairing** instead of the code field. Close it. No later page request needs the
   extension to be opened.

A browser that is already paired does not pair again: **Forget pairing** first. In the app, **Pair another browser**
gives a code for one more browser. Another Chrome profile, and another Relay or Fixer installation, pair
separately. The app remembers up to eight browsers.

### What pairing exchanges

- **The code** is `<port>.<32 hex digits>`. The extension takes the port from it and talks to
  `http://127.0.0.1:<port>` from then on (`parsePairCode` in `extensions/relay-tab/client.js`).
- **The exchange.** The extension posts the code to `/pair-browser` and receives a random credential and a receipt.
  It stores the credential, then posts the receipt to `/pair-browser-ack`. Only then does the app count the browser
  as paired. The popup gives the exchange 20 seconds. Twelve wrong codes end the invitation.
- **What the extension keeps** (`relayPairing` in `chrome.storage.local`): the address, the credential and the
  automatic-reading preference. It keeps no session token, page address, title, image or cookie.
- **What the app keeps** (`chrome-tab-trust.json`): its port and, for each browser, the extension's origin with a
  hash of the credential. The file stays out of exports.
- **Later connections** prove the pairing in both directions without sending the credential again: an HMAC over the
  extension's origin, the port, the purpose (`connect`, `automatic_connect` or `forget`) and two one-use random
  values (`/proof`, then `/reconnect` or `/forget`).

### The port and the bridge

The bridge listens on `127.0.0.1` only, and only while a pairing dialog is open, a page request waits or a tab is
shared. The first time it takes a free port from the operating system and remembers it; afterwards it binds the
remembered port, so the address the extension saved stays valid across restarts. If another program holds that port,
the bridge takes a new one. The extension still knows the old address, so the next page request fails as
`not_paired` and the browser has to be paired again with a new code. The bridge never scans ports.

A request is answered only when it comes from `127.0.0.1`, names `127.0.0.1:<port>` as its host, carries a
`chrome-extension://` origin and is a JSON `POST` to one of the bridge's fixed paths. Once a tab is connected, only
the origin that connected is served, and its requests for commands and their results (`/poll`, `/result`,
`/authorize`, `/disconnect`) must carry that session's token.

## A page request

Who can ask: the bot of an interactive chat, with a model that takes images. Scheduled runs, delegated workers and
coding workers cannot (`canReadChromeTab`).

1. **What starts it.** At the start of a user turn the app reads the tab itself when the chat already uses a Chrome
   tab, or when the message refers to the current page (`shouldSelectCurrentChromeTab`). Otherwise the model may call
   `read_chrome_tab`; it chooses the tool from the meaning of the request, and no particular phrase is required.
   The active tab is selected once for each user message.
2. **The invitation.** The app opens the bridge for this one request. The request waits 40 seconds.
3. **The extension answers.** While it is paired and automatic reading is on, the watcher asks the saved address
   for an invitation every 2 seconds. After a refused connection it waits 4 and then 8 seconds, and any answer brings
   it back to 2. Until both sides have proved the pairing, the extension looks at no tab and attaches no debugger.
   Starting Chrome alone never captures a page.
4. **The tab** is the active tab of the Chrome window that had the focus last. It must be an ordinary web page
   (`allowedPage`): http or https, without a user name or password in its address, and not `localhost`, a
   `.localhost` name or a loopback address. Chrome's own pages, the extensions page, new tabs and local files cannot
   be read. A page on a private LAN address is an ordinary page to this rule.
5. **The first frame** arrives and the tab becomes the chat's shared source, read-only.

Within a chat that already uses Chrome, a new user turn checks the active tab once before it reads the page. The
same tab keeps its share and its control grant. A different tab replaces it and starts read-only. During a turn the
target stays fixed, also when the user switches tabs, so that a click or typing under way never lands in another
tab. A natively shared window or screen, and the source of another chat or bot, are never replaced.

**When the read fails,** the model is told the real cause from a fixed table (`chromeReadFailure` in
`lib/integrations/chromeReadEnd.ts`) and that nothing replaces the page. A read that no tab answered says whether
the extension never contacted the app (`no_contact`) or answered with a pairing the app does not know
(`pairing_unknown`: it was removed, or that Chrome is paired with another Relay or Fixer).

**No substitute browser.** A turn that called `read_chrome_tab`, even without success, or that has a Chrome tab as
its source, is pinned to it until the next user message (`lib/integrations/browserTarget.ts`). For that turn the
built-in browser and `handoff_to_bot` are left out of the tool catalog and refused when called, and so are a
`run_command`, a command check and an MCP server that would open another browser, a web address or an HTML file. A
worker inherits the pin of its parent's turn. **Continue task** continues the turn and does not release the pin.
While `read_chrome_tab` can still start (its earlier call never reached Chrome, or the user pressed Continue) the
model may try it once more; after a real attempt it may not. No native input is substituted either.

## Viewing

- **Frames.** A frame is a JPEG of the page's viewport, scaled whole so that its longer side is at most 1,600
  pixels; nothing is clipped, so the coordinates 0 to 1000 keep their meaning. A frame that is still over 2 MB
  after scaling is not sent: viewing pauses (`image_too_large`) and the tab stays connected. The app asks for a
  frame about every 3 seconds. `view_shared_screen` gives the model the latest one.
- **Chrome may be covered or minimized.** While the shared tab is the active tab of its window, the extension asks
  Chrome to keep rendering it (`Emulation.setFocusEmulationEnabled`), so the app can stay in front. A side effect:
  for as long as it is shared, the page sees itself as visible and focused, and its videos and animations keep
  running. When the user switches to another tab in that window, rendering is released; a scroll then moves the
  content from an isolated world instead of sending a wheel event. A screenshot that is not back within 700 ms is
  requested a second time.
- **Navigation.** Ordinary navigation, to another site too, keeps the tab connected. A frame from before the
  navigation cannot authorize input in the new document: the page has to be read again first. Navigation to a page
  that may not be read ends sharing.
- **Pauses.** A failed or late capture does not disconnect the tab. When no frame has arrived for 15 seconds,
  viewing pauses: the stale image and the observation are dropped, and the app waits up to five minutes for a
  fresh frame, after which viewing resumes by itself. After five minutes without one, sharing ends.
- **After input** the app reads a new frame before it reports a result; it waits up to 8 seconds for one.

## Control

Viewing and control are separate. A new connection is always read-only.

- **Allow tab control**, under **Details** in the sharing bar above the chat, permits scrolling. Clicks, typing and
  keys then ask for approval one by one, unless **Allow
  clicks, typing and keys without asking** is ticked there; that covers this tab until control is stopped.
- **The actions** (`control_shared_window`) are `scroll`, `click`, `fill`, `type` and `key`. Coordinates are 0 to
  1000 across the frame; a scroll is 1 to 10 steps either way; text is at most 2,000 characters without control
  characters; the keys are Enter, Tab, Escape, Backspace, Delete, the four arrows, PageUp, PageDown, Home and End.
  The bridge sends these fixed operations only, never an arbitrary debugger command.
- **Every action names the frame it was aimed from.** With that frame the extension recorded the page's document,
  viewport and scroll position, and it checks them again before the first input event of the action. Any difference
  cancels the action before anything is sent.
- **How old the frame may be.** For a scroll and for an action that is approved individually, 60 seconds. For input
  allowed for the session, 15 seconds; or 60 seconds when the frame carries the scroll position, for `type` and
  `key` always, and for `click` and `fill` only while the newest frame still shows the same pixels around the
  point. The record of the scroll position covers the page itself, not a panel scrolled inside it, which only the
  pixels show.
- **What may change during an approval.** A blinking caret or a spinner elsewhere on the page does not cancel an
  approved action: a click or a fill needs the area around its point unchanged (at most 2% of its pixels, compared
  on small colour copies of the frames). Typing and keys in Chrome are not compared by pixels: the extension's
  check of document, viewport and scroll guards them.
- **`fill`** is for a visible text field: an input of type text, number, tel, email, search or url, or a textarea,
  also inside a child frame the extension can reach. It clicks the field, selects its whole value and replaces it
  with trusted Chrome input, under the same approval as typing. It never sets a value through JavaScript. It
  refuses, before any input, a field under an overlay, a password, read-only or disabled field, a field in a shadow
  root, and a frame that is transformed or cannot be reached. `type` inserts into the focused field instead. Leaving
  the field and submitting the form are separate actions.
- **A read pause keeps the grant.** While viewing is paused nothing is sent, and the grant stays for up to 30
  seconds. It ends when the pause lasts longer, when input was on its way as the pause began, and at the fourth
  such pause in a row, each within two minutes of the last, without a successful action between them. A pause
  during an approval cancels the approved action and keeps the grant: the agent reads the page again and asks
  anew. **Stop control** works during a pause.
- **Stale actions.** An action whose frame is too old is refused; three such refusals without a successful action
  between them pause control. Two refusals for any other stale reason (the pixels changed, there is no current
  frame, the frame named is not the last one read) pause control too. Only the user can allow control again.
- **Nothing is retried.** An action that fails after input may have begun ends control, and the model is told that
  some input may have occurred. Stopping cannot undo input that was already delivered.

**Stop control** ends input. **Stop sharing** ends access to the tab, in the app and, from extension 0.3.9, in the
extension's popup while a tab is shared. Neither forgets the pairing. Restarting Chrome or the app restores neither a
shared tab nor a control grant; the next page request connects the active tab again, read-only.

## What ends sharing

The bridge ends a session with one of these fixed codes (`CHROME_END_CAUSES` in `lib/integrations/chromeReadEnd.ts`).
The app's banner and the model's sentence are worded from the same table. After every one of them except the last,
the pairing is still saved and a new request connects the active tab again.

| Code | What happened |
|---|---|
| `extension_disconnected`, `client_stopped` | The extension closed its connection, for example because it was reloaded, automatic reading was turned off or **Stop sharing** was chosen in its popup |
| `legacy_extension_disconnected` | An older extension disconnected; it has to be reloaded in `chrome://extensions` |
| `debugger_detached` | Chrome detached the extension from the tab, for example because its debugging notice was dismissed |
| `tab_closed` | The shared tab was closed |
| `protected_target` | The tab moved to an internal, local-file or localhost page |
| `browser_dialog` | The page opened a browser dialog or a file chooser |
| `target_changed`, `operation_failed`, `transport_error` | A browser operation failed, or the local connection did |
| `session_expired` | Chrome did not answer the app for 45 seconds |
| `action_timeout` | A click, typing or key action did not finish within 10 seconds, so its effect is uncertain |
| `invalid_capture`, `invalid_inspection`, `invalid_execution` | The extension returned something the app does not accept; update the extension |
| `credential_forgotten` | The pairing was removed in the extension; pair again |

The log lines `chrome.sharing.started` and `chrome.sharing.ended` carry these codes, the extension's version and
fixed step names, never a URL, a title or pixels.

## Updating the extension

Download the extension again, replace the files in the same folder and choose **Reload** for it in
`chrome://extensions`. Do not remove the extension or its pairing: existing pairings stay valid. If automatic
reading was turned off before, it stays off until it is turned on again in the popup.

Replacing the files is not enough. Chrome keeps running the old code until **Reload**. The app therefore compares the
version every new session reports with the version in the `manifest.json` it ships. When the running one is older,
or reports no version at all, the app logs `chrome.extension.outdated` and shows "Reload Relay Tab in
chrome://extensions (expected X, running Y)" in the sharing bar above the chat, with the download link. Reading and input
are not refused; the notice names the cause before old extension code can be taken for a fault in the app.

The version is the only thing the app compares, so a change of the extension's code raises it in `manifest.json`
(`tests/chrome-tab-extension.test.mjs` names the current one). The current version is 0.3.9: the popup has the
redesigned look and, while a tab is shared, a **Stop sharing** button, for which the popup sends the service worker
a `disconnect` message; in a paired browser it also asks the worker for its state once a second while it is open,
to follow a share the app starts or ends. With the new files and no **Reload**, the worker of 0.3.8 does not know
that message: the popup answers "The extension could not respond. Open it again to check browser pairing." and the
tab stays shared. The notice above names that state when the tab connects, because the two versions differ.

## Forgetting a pairing

- **Forget pairing** in the extension's popup removes the pairing from that browser at once. The app hears of it
  only while its bridge is listening, that is, while it waits for a page request or a tab is shared. Otherwise the
  popup says that Relay did not confirm it. Its message points to "Share screen > Forget paired browsers"; in the
  app the button is in the **Chrome** dialog.
- **Chrome > Forget paired browsers** in the app asks for confirmation, ends a Chrome share if there is one, and
  forgets every paired browser on the app's side. The port stays.

After either, pair again with a new code.

## Tests and checks

Unit tests: the `tests/chrome-*.test.mjs` files (the bridge, the trust file, the extension's client, popup and
watcher, pairing, `fill`, the lifecycle, page requests and their routing) and `tests/screen-sharing.test.mjs` for the
control rules. Against a real Chrome: `scripts/check-chrome-lifecycle.mjs`, `scripts/check-chrome-watcher.mjs` and
`scripts/check-chrome-extension-origin.mjs`. Through the app's UI: `scripts/ui-chrome-browser-pairing.mjs`,
`scripts/ui-chrome-primary.mjs` and `scripts/ui-chrome-tab.mjs`.
