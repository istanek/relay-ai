# Built-in browser

The built-in browser lets an agent open a workspace page, a local server or a
website, read it, click, type, press keys and take screenshots, all through one
model tool named `browser`. It runs on the Chromium that is already inside
Electron: each session is an offscreen window on its own in-memory partition,
with no cookies, sign-ins or accounts. It exists only in the desktop app.
Without it an agent drives a browser through a command-line skill, which
starts a shell and a CLI process for every step.

It is not the user's Chrome. A page in the user's own browser, with its
sign-in, is reached through the paired Chrome tab
([CHROME-TAB-CONTROL.md](CHROME-TAB-CONTROL.md)), and while a user turn works
on such a tab, a shared window or a shared screen, the built-in browser is
withheld (see "Not beside the user's own browser" under [The `browser`
tool](#the-browser-tool-server)).

This document covers:

| Part | Where |
|---|---|
| The bridge between the main process and the server | [Architecture](#architecture) |
| Sessions, snapshots, input, and the guards that keep native dialogs off the desktop | [Sessions](#sessions) |
| Screening of requests that can change something on an external site | [Requests that leave for external sites](#requests-that-leave-for-external-sites) |
| The model tool: arguments, sequences, replies, screenshots, approvals | [The `browser` tool (server)](#the-browser-tool-server) |
| The view-only picture of the agent's page in the side panel's Browser tab | [Live view](#live-view) |
| What points agents to the tool, and which bots have it | [Agent guidance, bots and the capabilities line](#agent-guidance-bots-and-the-capabilities-line) |
| What may be loaded at all | [Request policy](#request-policy) |
| The decisions in one table, and the two functions that make them | [What runs, what asks, what is refused](#what-runs-what-asks-what-is-refused) |
| The limits of all of the above | [What this is not](#what-this-is-not) |

The code:

| File | What it holds |
|---|---|
| `electron/browser-policy.js` | The request policy, host classification and file containment. The HTML verifier and the server use the same module. |
| `electron/browser-sessions.js` | Sessions, offscreen windows, request screening, input, buffers, captures; the bridge `globalThis.__sparkChatBrowser`. |
| `electron/browser-page.js` | The page script, key parsing, main's refusals, canvas statistics, fingerprints, the idle clock and the frame lease. |
| `lib/integrations/browserPolicy.ts` | The server's policy: targets, blocked origins, action classes, `decide` and `decideRequest`. |
| `lib/integrations/browserTool.ts` | The `browser` tool: arguments, sequences, approvals, replies, screenshots. |
| `lib/integrations/browserSchema.ts`, `lib/integrations/browserTypes.ts` | The tool's schema; the tool's and the bridge's action lists (`BROWSER_TOOL_ACTIONS`, `BROWSER_ACTIONS`), the bridge contract and how a recorded call is read. |
| `lib/integrations/browserGuidance.ts` | The bridge lookup and the fixed guidance text. |
| `lib/integrations/browserView.ts`, `app/BrowserView.tsx` | The live view. |
| `lib/integrations/browserTarget.ts` | Withholds this browser while the user's own Chrome tab, window or screen is the turn's source. |

The approval boundary is the network, not the element. What an element looks
like does not say what a page sends: a control a page made editable, a carriage
return, Enter on a checkbox, radio, date or range, a default button's
`formaction`, keys into a same-origin frame or a closed shadow root, and a
`<label>` for a submit button all send forms. So main screens every request
that can change something on an external site. In Ask mode it holds each one
the agent's action caused and the server asks the user about it. In Auto mode
the browser does not ask: such a request goes at once and the reply names it.
In both modes a screened request that carries a password, or another secret
value main remembers, is refused; one a page sends on its own (a beacon, an
analytics POST) is cancelled; and the private-network, app and model-server
blocks, downloads and the other hard refusals stay. See [Requests that leave for external
sites](#requests-that-leave-for-external-sites) and [What runs, what asks,
what is refused](#what-runs-what-asks-what-is-refused).

## Architecture

- **Main process (`electron/browser-sessions.js`)** owns the Chromium mechanics:
  sessions, windows, the request policy, page scripts, input, console and
  network buffers, and captures. It returns raw, bounded data. The contract is
  in `lib/integrations/browserTypes.ts`.
- **Server (`lib/`)** owns validation, policy, approvals, formatting, files and
  logs. `lib/integrations/browserPolicy.ts` resolves targets, classifies
  actions and decides what is refused, what is sent and what is asked.
- They share one process. There is no IPC and no preload, the same pattern as
  the page renderer and the HTML verifier. `installAgentBrowser` puts the
  bridge on `globalThis` in `electron/main.js` before the server starts. The
  bridge is absent wherever the server does not run inside that process:
  under `npm run dev`, under `npm run app:dev` (the desktop window over a
  separate dev server) and in node tests. Portable mode does not install it
  either.

```ts
globalThis.__sparkChatBrowser = Object.freeze({
  version: 1,
  act(request: BrowserRequest, signal?: AbortSignal): Promise<BrowserReply>,
  close(session: string, reason?: string): Promise<void>, // the reason is what the agent's next action is told
  closeAll(): Promise<void>,
  hold(session: string): () => void, // no idle close while the user decides; the returned function lets go
  view(session: string): BrowserViewFacts, // the live view: page, loading, console errors; reads only
  frame(session: string, after: number): BrowserFrame | null, // the live view's newest JPEG; renews the viewer's lease
});
globalThis.__sparkChatStopBrowser = stop; // before-quit, main window closed: closeAll, then no new session
```

## Sessions

- **Key and lifetime.** The key is the run id, or `conv:<conversationId>`
  without a run. A session is created by the first `open` and holds one page (no
  tabs). At most 3 sessions live; opening a fourth closes the least recently
  used one. Actions on one session run one at a time.
- **Window.** An offscreen (OSR) window, initially 1280×800 CSS pixels:
  sandboxed, context-isolated, no Node, web security on, dialogs disabled,
  audio muted, spellcheck off. It never takes focus on navigation.
- **Viewport.** The `viewport` action sets the session's exact CSS dimensions
  (`Emulation.setDeviceMetricsOverride` with scale factor 1, not mobile) and
  returns a fresh snapshot: `{"action":"viewport","width":360,"height":800}`.
  Width is 240–2560 and height 240–1600. The page, its URL and its storage
  stay; element refs from before the resize no longer resolve. This changes
  layout dimensions only: there is no mobile user agent, touch input or
  mobile browser engine, and nothing on the user's screen or in the user's
  Chrome changes. Resizing is not an agent action for the request screening,
  so a screened request that a resize handler sends is cancelled like any
  other the page sends on its own. `scripts/check-browser-viewport.mjs`
  exercises this in an isolated Electron, optionally against a copy of a
  recorded page.
- **Session storage.** Each session has its own in-memory partition
  (`spark-browser-<uuid>`, no cache). It holds no cookies, sign-ins or app
  session token, and it is cleared when the session closes. The user agent is
  plain Chrome of the same version, without the Electron or app tokens.
- **Persistence evidence.** A reply that carries a whole page names its
  session (`browserSession` in `fullReply`, `lib/integrations/browserTool.ts`)
  and says that its localStorage is temporary and shared with neither other
  runs nor the user's browser. A new session is therefore no evidence that an
  update preserved existing data. The reply tells the model what is evidence:
  changing non-default data and reopening the same URL in the same session,
  and for an update, establishing the data before the edit and checking it
  afterwards. Default samples and an unchanged storage key prove neither.
- **No ambient identity.** `electron/main.js` sets this for every page the app
  loads (the agent browser, the HTML verifier, the page renderer):
  - A site that asks for a TLS client certificate gets none. Without the
    `select-client-certificate` handler, Electron answers with the first
    certificate in the user's store.
  - Integrated Windows sign-in (NTLM, Negotiate) answers no server. Without an
    allowlist, Chromium signs in silently to hosts in the Local intranet zone,
    such as a dotless intranet name, and no `login` event fires. The allowlist
    `auth-server-whitelist=no-integrated-sign-in.invalid` matches no host, so
    Chromium asks instead, and the session cancels the login. Proxies still get
    integrated sign-in. A launch that passes its own `--auth-server-whitelist`
    keeps it.
- **Closing.** A session closes on the `close` action, on the bridge's `close`
  and `closeAll`, and after 10 minutes idle. The idle time does not run while
  the server holds the session (`hold`) for the user's decision on a held
  request, however long that takes; it starts again from the answer. A held
  session is also the last to make room for a fourth. Closing cancels every
  request it holds. It also closes on a renderer crash
  (the next action says `page crashed (<reason>)`), when its page guard
  fails, when the page closes its own window, on a timeout or an interrupt of
  a page that no longer answers, on Stop (abort), when the main window
  closes, and on quit. Cleanup (`destroy`) first replaces the partition's
  request filters with ones that cancel every request, and keeps them for
  good (no partition name is used twice): a page's service worker lives in
  the partition, not the window, and runs on briefly while the storage
  clears, so with the filters merely removed one of its requests can leave
  unscreened. Then it destroys the window, synchronously, so
  `window-all-closed` still fires, closes the partition's connections and
  clears its storage.
- **One session per key.** Creating a session never waits, so two `open`s on
  one new key share a session, and every window stays reachable for `close` and
  `closeAll`. A session's idle timer and its window's `closed` event close that
  session only, never a newer one under the same key.
- **After the main window closes or quit starts** (`__sparkChatStopBrowser`),
  no new session opens. Without this, a run still working while the HTML
  verifier's hidden window delays `window-all-closed` would create offscreen
  windows that keep the app alive.
- **Timeouts.** `open` 20 s, `wait` its `ms` (5 s without one) plus 1 s, every
  other action 10 s; the tool's `reload` reaches main as an `open` and its
  `wait_for` as a `wait`. The ceiling is 30 s, and a request may ask for less
  (`timeoutMs`). Waiting behind an earlier action is bounded too.
  - On a timeout, a page that still answers keeps its session: loading stops
    and the reply says so.
  - Except when the page is still loading the answer to a request main let go
    for that action (a form whose order takes 12 s, sent at once in Auto mode
    or approved in Ask mode): then it keeps loading, and the reply says to take
    a snapshot, which shows the answer once it is in. Stopping would throw away
    the answer to a request that already went.
  - Every reply that ends an action, a timeout or a failure too, still lists
    what main let go (`sent`, `sentMore`), refused and decided for it
    (`acted`). A model told only that a click timed out, while the order it
    sent had arrived, would click again and order twice. The server's result
    then begins "Already sent after clicking 'Pay now': POST
    https://shop.example.com/checkout. Do not repeat the action." and lists the
    request in `sent`.
  - Whether a page answers (`answers`): an isolated-world ping of 500 ms.
    While the main frame loads, Electron runs no isolated-world script and
    DevTools holds its commands to the page until the navigation commits, so
    a page waiting for a slow answer would look hung. In that case the frame
    itself evaluates the literal `1` in its main world, which runs none of
    the page's code: the old document still answers, and a page busy in a
    loop does not.
  - A hung page loses its window, and the next `open` starts a fresh session.
  - An abort rejects at once with its reason. Stop destroys the window at
    once. An abort whose reason has `keepSession: true` ("Send now" in the
    chat, which ends the step and not the run) keeps the session when the page
    answers that ping within 500 ms, with its typed fields and state; a page
    that does not answer loses its window. The next action waits for that ping.
    The abort returns no reply: the run's result for an interrupted step says
    to check its effects before repeating it. When the action had already
    sent, refused or decided something (an Auto-mode click whose order waits
    for its answer, an approval main carried out), main rejects with an
    `AbortError` of the same message whose `acted` lists it; when something
    went, the result begins "Already sent after clicking 'Pay now': POST
    https://shop.example.com/checkout. Do not repeat the action."
  - Work an abort or a timeout leaves behind sends no further input to the
    page: every action checks before it clicks, types, presses or scrolls.
- **Settling.** After `open`: the load, then the DOM quiet for 150 ms (at most
  1.5 s). After click, fill, select, focus, press and scroll: the navigation they started, or
  150 ms of DOM and scroll quiet (at most 1 s).
- **Frame rate.** 60 fps while an action runs, 1 fps after 2 s idle, 4 fps
  after 2 s idle while the live view watches.
  `setFrameRate` throttles `requestAnimationFrame`; `stopPainting` does not.

### Page snapshot and refs

- **Where the scripts run.** The page scripts (`electron/browser-page.js`,
  `pageAgent`) run in isolated world 1001. Page scripts can neither see nor
  tamper with their state or DOM prototypes.
- **What is collected.** Visible links, buttons, inputs, selects, textareas,
  summaries, ARIA widgets, contenteditable, `[onclick]`, `[tabindex>=0]`,
  canvases and videos, open shadow roots included. An element whose computed
  cursor is `pointer` is collected too when its parent's is not and it sits
  in none of the above: a handler set from script is invisible to attribute
  selectors. Hidden and inert elements are left out, and so is anything in a
  fixed-position panel that lies outside the viewport, which scrolling cannot
  reveal. Viewport elements come first, then document order; at most 200. The
  visible text is at most 20,000 characters. A `filter` applies before the
  caps.
- **Refs.** Refs such as `e12` come from a per-session counter kept in main. A
  ref is never reused for another element within a session, so a stale ref fails
  (`ref e12 is not on the current page; take a snapshot`) instead of hitting a
  different element.
- **Values.** Password values come back as `(n characters hidden)`. `javascript:`
  links come back as the scheme only.
- **Canvas figures.** On `open` and `snapshot`, visible canvases are sampled in
  two captures 300 ms apart, every 4th pixel. `blank` means a luminance standard
  deviation under 3; `changed` means a mean absolute difference over 1. The
  screenshot uses its own single capture. Only figures are returned, never an
  image, except the PNG of `screenshot`.

### Input

- **After a navigation, input waits for the first paint.** Chromium drops
  trusted input, clicks and keys alike, that reaches a newly committed
  document before its first paint is presented (measured offscreen in
  Electron 44). So `click`, `fill`, `select`, `focus`, `press` and a wheel `scroll` wait until
  the document has a `paint` performance entry, once per document (`firstPaint`;
  at most 2 s, and a document that paints nothing gets its input then).
- **Wheel scrolls, one event at a time.** One wheel event moves a page at most
  one screen, so `scroll` sends 600 px at most per event, at the viewport's
  centre. Two events sent back to back can reach the page as one. So each
  next event waits until the one before moved the page (the scroll offsets
  along the chain under the centre change, `scrollMark`), at most 300 ms for
  a page that does not scroll. The mark before the first wheel and after the
  page has settled says whether anything moved (`scrolled`); when nothing did,
  at the end of the page or over something that does not scroll, the tool
  answers "Did not scroll" instead of "Scrolled". A `scroll` that names an
  element sends no wheel: the page script scrolls the element into the centre.
- **Clicks.** A click scrolls the element to the centre and checks with
  `elementFromPoint` that the click lands on it. Then it sends trusted mouse
  events (`sendInputEvent`). Refused, with the reason in the reply:
  - a disabled element;
  - a hidden or inert element, one still outside the viewport after
    scrolling, and one in a fixed-position panel that lies outside the
    viewport;
  - an element covered by another (the reply names what covers it; a
    `<label>` over its own control does not count);
  - file inputs and download links;
  - `<select>` (use `select`) and colour inputs (use `fill` with a value).
    `press` Space or Enter on a focused colour input and `fill` into one with
    Enter or Space are refused too.
- **Typing.** `fill` focuses the field, selects its value and inserts the text
  with `insertText`, which replaces the value without the clipboard. `select`
  chooses an option of a `<select>` by its value or its label; `fill` on a
  `<select>` and `select` on anything else are refused, each naming the other,
  as in a browser check. Selects and date, time, month, week, colour and range
  inputs get their value set directly with `input` and `change` events,
  because offscreen pages cannot open native popups. The reply's first words
  say which of the two happened (`actedHead` in
  `lib/integrations/browserTool.ts`): `Typed 3 characters into e3 (textbox:
  Owner)`, or `Set e1 (slider: Design) to '60'` for a date, time, month, week,
  colour or range input (`FILL_INPUT_TYPES.set`). A slider answered with
  "Typed 2 characters" read as a tool that had not moved it (live run of
  2026-11-25).
  - Typing never sends a form; only a key does. A line break typed into a
    single-line input (text, search, email, URL, phone, password, number) is
    refused: a line feed inserted there submits the form as Enter does
    (measured), and any other line break is dropped from the value. Text with
    line breaks goes into a textarea or an editor; Enter is the `key`.
- **Keys.** `press` sends keyDown, the character and keyUp, as Chromium receives
  a real key press; Enter submits forms through its character.
  - A carriage return or a line feed is pressed as Enter, alone or with
    modifiers, and a tab character as Tab. Sent raw, Chromium took a carriage
    return for Return and submitted forms (measured).
  - Other control, format and separator characters (escape, backspace, a
    no-break space, a zero-width space) are refused; the error escapes them.
  - The server classifies keys through the same parse (`parseKey`), so main
    and the approval rules never read a key differently. The card and the
    summaries name such keys as pressed: "Enter", "Shift+Enter".
  - **Where a key goes.** The page script sees the focused element through
    open shadow roots only. When the focus may be beyond that (on a frame, or
    on an element that can host a closed shadow root and has none open), main
    follows it with DevTools from a DevTools isolated world the page cannot
    tamper with (`focusInside`): through closed shadow roots
    (`DOM.describeNode` with `pierce` sees them), same-process frames and
    frames in their own process (through their own target). The facts are
    then the field itself, without a ref, marked `inside`; when it presses,
    main also takes the values of that document's password fields and the
    field's own as secrets. This reaches a closed root, a same-origin frame, a
    same-site frame of another origin and a cross-site one, at most eight
    frames deep and eight nested closed roots in each document. When DevTools
    cannot tell, or does not within 3 s, the target is `opaque`, and a
    character typed there counts as typing a secret.
- **Refused keys.** Copy, cut and paste shortcuts, because they would read or
  overwrite this computer's clipboard.
- **Checks before typing.** `phase: "inspect"` describes the target without
  acting. It also returns main's refusals as `error`, the same ones acting would
  give (`actionRefusal` in `electron/browser-page.js`): covered, disabled, a
  select, a file or colour input, a download, a field that does not take text,
  a line break typed into a single-line field, a clipboard shortcut. The server
  inspects before `fill`, `select` and `press` only, to refuse a secret typed on an
  external site before anything is typed. `expect` acts only when the target's
  fingerprint still matches (identity, name, link target and form, not
  position or a field's value); on an external site the server sends it, so a
  page cannot swap a search box for a password field between the check and the
  typing. Otherwise the reply says `the field changed after it was checked;
  nothing was typed`.
- **What Enter sends.** Chromium submits a form implicitly on Enter from any
  input that is not a button and from a list box
  (`HTMLFormElement::SubmitImplicitly`). It clicks a submit button of the form,
  so that button's `formmethod` and `formaction` apply. Main reports this for
  the field in `submits` and `form`, and the fingerprint covers it. These
  facts feed the action class and the fingerprint only; no decision about a
  request rests on them, because what is sent is held at the network. The rules
  (`enterSubmitter` in `electron/browser-page.js`) were measured in
  Electron 44 for every input type, a list box and a drop-down select:
  - From a text input (text, search, email, URL, phone, password, number), the
    form's first submit button in tree order is clicked, including an image
    button or one tied to the form with `form=`. If that button is disabled,
    nothing is sent. Without a submit button, the form's only text input sends
    the form itself.
  - From a checkbox, a radio button, a date or time input, a range or a list
    box, the first enabled submit button is clicked. Without one, nothing is
    sent.
  - On a drop-down select, Enter opens the list on Windows and Linux and
    sends nothing; on macOS it submits like a list box (Blink's
    `LayoutTheme`).
- **New windows.** A window that the agent's own click, key or typing opens (a
  link with `target=_blank`, `window.open` in a click handler, a form sent to a
  new tab) loads in the session's page instead, with its full URL, like
  following a link. The request policy applies, judged from the page's frames:
  an external page cannot open a loopback or private address this way. A plain
  form post is sent once; one with files is not. The reply carries the note
  `the page opened a new window; this browser keeps one page, so it opened
  here`. Windows a page opens on its own, on load or from a timer, stay
  refused and are recorded as `popup`, without their query string.

### Nothing native reaches the desktop

The guards below go through the session's own DevTools client. A frame that
runs in another process (a cross-site iframe, a sandboxed iframe or a frame
inside either) is a DevTools target of its own, which the page's guards do not
reach. Each one is therefore attached automatically (`Target.setAutoAttach`),
held, given the same guards and only then let go. A frame that cannot get them
stays held, so none of its scripts run.

- **File chooser.** Intercepted (`Page.setInterceptFileChooserDialog`) in the
  page and in every frame target. A page's `input.click()` is recorded as `file
  chooser` and nothing opens.
- **Print and pickers.** `print()` and the File System Access pickers are
  replaced before page scripts run in every document of the page and of every
  frame target. That includes `about:blank`, `srcdoc` and `data:` frames.
  The Blink features `FileSystemAccessLocal`, `EyeDropperAPI` and `WebShare` are
  switched off.
- **Frames Chromium cannot hold.** A sandboxed `srcdoc` frame, which Chromium
  puts in its own process, starts before its target can be attached (measured:
  `waitingForDebugger` false, its first script still saw the native `print`).
  Its guard runs as soon as it attaches (`runImmediately`).
- **Document sandbox.** Every web document (http and https, page and frames)
  gets a CSP `sandbox` on top of its own policy, with every allowance except
  `allow-modals` (`DOCUMENT_SANDBOX` in `electron/browser-policy.js`). Chromium
  then refuses `print()`, `alert()`, `confirm()` and `prompt()` in that document
  and in every frame below it, whatever process it runs in and however early.
  That closes the gap above for frames inside web pages.
  - The reply notes `the page called confirm(); dialogs do not open here`
    instead of a console error.
  - Measured side effects: `document.domain` cannot be set, and cross-origin
    isolation (`crossOriginIsolated`, `SharedArrayBuffer`) still works.
- **Colour inputs.** The picker is cancelled however the page activates it: a
  click, its label, Space or Enter, `click()`, `dispatchEvent` or `showPicker()`.
  The agent sets colours with `fill`.
- **Passkeys and security keys.** WebAuthn requests go to an empty virtual
  authenticator (`WebAuthn.enable` in the page and every frame target), so the
  Windows Security dialog never opens. They fail when they time out.
- **Permissions.** Every permission check and request is denied; requests are
  recorded. That includes `openExternal`, so `mailto:` and `ms-settings:` links
  never reach the OS. Device choosers (HID, serial, USB, Bluetooth) get no
  device.
- **Other refusals.** Popups a page opens on its own, webviews and downloads
  are refused and recorded; a new window from the agent's own click loads in
  the page (see New windows). HTTP logins are cancelled, certificate errors keep
  Chromium's default reject, and `beforeunload` cannot hold a page.

### Buffers

- **Console.** 100 entries with level, source (workspace-relative) and line.
  When the buffer is full, the oldest entry that is not an error goes first.
  Electron's own warnings are dropped.
- **Failed requests.** 30 entries: `net::ERR_…`, `HTTP 4xx/5xx`, missing
  workspace files.
- **Blocked requests.** 30 entries: refused requests, popups, downloads, the
  file chooser and permissions.
- **Replies.** Every reply carries the buffers with sequence numbers; the server
  remembers what it has already shown. URLs are origin and path, never a query
  string.
- **Fidelity flag.** A workspace page that loads a module script or fetches a
  file carries `fidelity`. Electron allows that from `file://`; Chrome and Edge
  refuse it when the file is double-clicked.
- **Cancelled requests.** 30 entries: requests with an external effect that
  main cancelled without asking (below), with method, origin and path and why.

## Requests that leave for external sites

Main screens every request that can change something on an external site: a
method other than GET, HEAD or OPTIONS (POST, PUT, PATCH, DELETE and the rest)
to an http(s) or ws(s) host that is not loopback (`externalEffect` in
`electron/browser-policy.js`). What sends it does not matter: a form or
navigation of the page, a form into a frame, a page script's fetch or XHR, a
beacon. Workspace files and loopback servers are the user's own and are not
screened; a form the user's own page sends to an external site is. Private
LAN addresses count as external.

What happens to it (`screen` in `electron/browser-sessions.js`):

| Request | What happens |
|---|---|
| Caused by the agent's `click`, `fill`, `select`, `focus` or `press` in **Auto mode**: sent while that action runs (the rest of its burst too) | Sent at once, unasked. The server allows the action's requests (`allowRequests: true`, passed when the mode is Auto and the run has no decline), main lets each go as if approved (its redirects within its site too) and lists it in the reply's `sent` (method, origin and path, how it was sent; at most 20, then `sentMore`). The model reads `sent: ["POST https://shop.example.com/order"]` and a summary `Clicked e1 (button: Place order) · sent POST https://shop.example.com/order · ...` |
| Caused by the agent's `click`, `fill`, `select`, `focus` or `press` in **Ask mode**: sent while that action runs (the rest of its burst too), while its decision continues it, or while its requests wait for the user's decision | Held. The action's reply carries it as `held` (method, origin and path, how it was sent, a digest) instead of a page; the server asks the user and answers with `decide`. One sent while the user decides comes back in that decision's reply and is asked about next. Auto mode holds too when the user declined a request earlier in the run (in Ask mode, before switching): the declined one is cancelled unasked, the rest go |
| Its body or URL carries a secret main remembers: a password or other secret value typed into this browser, or one a page's password field held when the agent acted (see Secrets below). The same holds for any other request to an external site, a GET included, whose URL carries one | Refused outright, never asked, in both modes: `it carries a password to an external site` |
| Sent while no `click`, `fill`, `select`, `focus` or `press` runs and nothing waits for a decision: on load, from a timer, during `open`, `reload`, `snapshot`, `viewport`, `scroll`, `wait`, `wait_for`, `screenshot` or `back`, or later than the action | Cancelled and counted, never asked, in both modes: `sent while no agent action was running` |
| A beacon or browser report (`navigator.sendBeacon`, `<a ping>`, CSP reports), also during an action | Cancelled and counted, never asked, in both modes |
| Still held when the next action starts, or 30 s after nobody holds the session for a decision | Cancelled and counted |
| A redirect hop of any request with an external effect (a 307 or 308 keeps the method and body) | Decided at once, never held, in both modes. An approved request (in Auto mode: one sent at once) goes on while it stays on its approved site (its origin, or the same host upgraded to https). Any other hop to an external site is cancelled and comes back with the action as `refused` (`the server redirected it to <origin>; ...`), or is counted when nobody acted: the user's own server relaying a POST to an external site, an approved POST sent on to another site |

- **How requests arrive** (`requestVia` in `electron/browser-policy.js`; the
  resource types were measured in Electron 44): fetch, XHR and fetch with
  `keepalive` arrive as `xhr`, `sendBeacon` as `ping`, a form as `mainFrame`
  and a form into a named frame as `subFrame`. Bodies come as bytes or, for a
  Blob, as an id read back with `session.getBlobData`; a streamed body is not
  exposed. A first hop waits safely while it is held: Chromium starts nothing
  before `onBeforeRequest` answers, and a held request is sent exactly once
  when released (`scripts/browser-hold-probe.mjs` is a bare Electron probe of
  this). A fetch the page aborts while it is held reports `net::ERR_ABORTED`
  at once; the decision then finds it gone.
- **How many wait.** At most 20 requests are held in a session at once. One
  more is cancelled and counted (`too many requests were waiting for a
  decision`).
- **A redirect hop is never held.** For a script's request Chromium follows a
  redirect while the hop still waits in `onBeforeRequest`: it already asks for
  the hop's headers, and a hop answered even one timer tick late can reach
  its server. So main decides every hop at once (`redirectHop`), navigations
  too. A hop of a released request goes on only while it stays on the
  released origin, or on the same host upgraded from http to https, and only
  if its URL carries none of the remembered secrets.
- **The gate.** A request with an external effect leaves only for the URL main
  released (a held one approved, one sent at once in Auto mode, an approved
  one's hop within its site). `onBeforeSendHeaders`, where Chromium waits
  before sending, cancels anything else.
- **Bursts and follow-ups.** One input often sends several requests: a PUT and
  a DELETE at once, a second POST moments later. In Auto mode each goes as it
  comes, and after the first one main let go the reply waits for the answers
  and the rest of the burst, until none is under way for 150 ms and none came
  for 200 ms, at most 3 s, then for the page to settle. `sent` is read as the
  reply is built, and the action ends in that same turn: a request the page
  sends after it is cancelled as `sent while no agent action was running`,
  never sent and left out of `sent`. In Ask mode, after the first held one
  the reply waits until none came for 200 ms, at most 1 s after the first, so
  they are asked about in one round. One the page sends later, while the user
  decides, is held with them and asked about in the next round: a decision
  cancels only what a reply showed the server.
- **A held page form keeps the page loading**, and Electron runs no
  isolated-world script until loading stops (measured: the call waits for
  `did-stop-loading`). So the reply that carries `held` has no page; the reply
  after the decision has one.
- **Secrets.** Main remembers, for the session only (`addSecrets`):
  - a value typed with `fill` into a password field, or into one the server
    calls secret (`secret: true`: a field `classifyAction` classes as
    `credential`, such as a card number, CVV, PIN or one-time code);
  - the values of password fields and of fields whose `autocomplete` is
    `current-password`, `new-password`, `one-time-code` or `cc-*`, in the
    page, its open shadow roots and its same-origin frames (three frames
    deep, at most 20 values a time), read whenever the agent clicks, fills,
    selects, focuses or presses;
  - on a key, also those of the document the focus is in behind a closed
    shadow root or a frame, and the focused field's own (see Where a key
    goes).

  Only values of 4 to 500 characters are remembered, the latest 64 of them. A
  request with an external effect whose body or URL holds one of them, and
  any other request to an external site whose URL holds one, is refused
  (`carriesSecret`): the value is looked for as typed, form-encoded,
  URI-encoded, JSON-escaped and in base64, in the URL and in the first 4 MiB
  of the body read as UTF-8 and as Latin-1. A Blob part that cannot be read
  back within 1 s is not searched. Headers are never searched, and a
  WebSocket message is no request at all (see [What this is
  not](#what-this-is-not)). Typing a secret on an external site is refused
  before anything is typed.

The server's side (`interact` and `settleHeld` in `lib/integrations/browserTool.ts`):

- **Auto mode.** Nothing the agent's action causes has to be asked about,
  with or without a run (`sendsWithoutAsking`), so the server sends
  `allowRequests: true` with the `click`, `fill`, `select`, `focus` or `press` (and with a
  `decide` that continues one). Nothing is held and nobody is asked; the
  reply's `sent` is reported as such, without "after the user's approval".
  Only after the user declined a request in this run (possible only in Ask
  mode, before a switch) does Auto mode let main hold again, so that the
  decline is never overridden: `decideRequest` cancels the declined request
  unasked and lets the rest go.
- **Ask mode**, for each held batch:

1. It holds the session (`hold`): no idle close and no decision time while the
   user decides, however long that takes. The run's time budget pauses too.
2. For each address in the batch (method, origin and path; the card counts the
   requests to it and says whether their queries or bodies differ, from main's
   digests), `decideRequest` in `lib/integrations/browserPolicy.ts` answers:
   one the user declined in this run, from the same control, is cancelled
   again without asking; without a run nobody can answer, so it is cancelled;
   otherwise the user is asked once for all of them. Where the app was started
   with `AGENT_NOBODY_ANSWERS=1` ([AUTONOMY.md](AUTONOMY.md), section 4) the
   question is answered no at once and no card is raised: the request is
   cancelled as a declined one is, and it is not asked about again in that run.
3. It tells main (`decide`): approved ones go, the rest are cancelled. The
   agent's action goes on: what the page sends next, and what it sent while
   the user decided, is held and asked about in turn, for at most five
   rounds; the sixth is cancelled unasked with a `final` decision, which also
   cancels whatever the page sends while it runs.
4. An approval whose request is gone (the page gave it up, or the session
   closed while the user decided) sends nothing, and the reply says so. Stop,
   "Send now" or any failure while asking tells main to cancel what still
   waits (a `final` decision).

## The `browser` tool (server)

`lib/integrations/browserTool.ts` turns the bridge into one model tool. It
checks the arguments, resolves targets, applies the approval rules, asks the
user where they say so and formats each reply. Main never formats, and the
server never acts on a page except through main.

- **Availability.** The tool is in the catalog right after `fetch_page`: one
  tool with an `action` enum, whose definition is 2,209 bytes of JSON. The
  schema is `lib/integrations/browserSchema.ts`, which imports nothing that
  reaches back to the catalog; `lib/tools/tools.ts` loads the runner on the
  first call, because `lib/integrations/browserTool.ts` reaches the local
  model modules and they reach the catalog
  (`lib/models/localWindowMinimum.ts`). `availableTools` offers it only when
  the bridge is version 1 (`browserAvailable`), so under `npm run dev`,
  `npm run app:dev` and in node tests the catalog does not contain it. Main
  installs the bridge before the server starts, so availability never changes
  within a process. A direct call without the bridge fails with "The built-in
  browser runs only inside the Relay AI desktop app; this server was started
  without it. Use fetch_page for page text, or start the app with npm run
  app." Its own tool group, **Browser**, leaves the other groups as they
  are. The stage label is "Using the browser" with a globe icon
  (its entry in `lib/tools/toolRegistry.ts`).
- **The schema's size is budgeted.** A tool's definition travels with every
  request. `tests/head-memory-budget.test.mjs` holds a 14,336-token window
  with an 8 KiB request to at least 384 tokens for the answer, with this
  schema counted. Repeating each field's description inside `steps`, or
  stating bounds (lengths, ranges) at all, does not fit that, so a step's
  fields carry names and types only and the catalog states no bounds (see
  Several actions in one call), and every byte added to this schema is taken
  from that answer. The sizes of earlier versions are in
  [reports/BROWSER-TOOL-SCHEMA-2026-11-11.md](reports/BROWSER-TOOL-SCHEMA-2026-11-11.md).
- **Who may use it.** Every role: the owner, coding workers, and delegated
  consultants and specialists (`lib/team/workerPolicy.ts`). The browser
  itself writes nothing into the workspace except screenshots. A bot's
  allow-list applies as for every tool, and a list with `run_command`
  includes it (see [Bots](#bots)). A bot with computer access has only the
  tools `computerToolAllowed` names (`lib/security/computerAccessPolicy.ts`),
  and the browser is not one of them.
- **Not beside the user's own browser.** While a user turn has a paired Chrome
  tab, a shared window or a shared screen as its source, or has called
  `read_chrome_tab` at all, the tool is left out of the catalog and a call to
  it is refused (`hasSelectedBrowserTarget` and `assertBrowserTarget` in
  `lib/integrations/browserTarget.ts`): the private browser is never a
  substitute for the page the user is looking at. The same pin refuses a
  `run_command`, a command check or an MCP server that would open another
  browser, and a worker inherits the pin of its parent's turn. The next user
  message releases it.
- **Sessions.** The key is the run id, so handoffs inside a run share one
  session; without a run it is `conv:<conversationId>`. `lib/agent/execution.ts`
  closes the run's session when the run ends, however it ends (completed,
  failed, stopped), before the run is marked finished and its workspace
  writer is released.
- **Arguments.** Each action names what it lacks, so the model can fix it in
  one round (`browserArguments`): `open` needs `url`; `click` and `focus`
  need an element, named by `ref` or by `selector`; `fill` needs an element
  and `value` (an empty value clears the field); `select` needs an element
  and `value`, the option's value or label; `press` needs `key`; `wait`
  needs `text` or `ms`; `wait_for` needs `selector`; `viewport` needs
  `width` and `height`; `reload` needs an open page. `scroll` takes an
  element, or `amount`, or nothing (one screen down). `ref` and `selector`
  never come together, and no other action takes `selector`. Refs must look
  like `e3`; keys are parsed as main parses them. The runner checks every
  action against the bounds (lengths, ranges), a single one and each step
  alike, and names the bound it refuses (`browserStepSchema`). Targets go
  through `normalizeTarget` before anything reaches main. Thrown messages never carry
  a query string.
- **Naming an element.** `click`, `fill`, `select`, `focus` and `scroll` take `ref` from a
  snapshot, or `selector`: plain CSS that matches exactly one element, the rule
  a check's step follows (`electron/browser-acceptance-contract.js`,
  `cssSelectorProblem`). Main turns the selector into a ref first
  (`perform` in `electron/browser-sessions.js`, the page script's `locate`), so
  everything after that, the typing checks and the approval boundary included,
  works on refs alone. A selector that matches nothing, several elements or
  is not CSS comes back as the action's error. An element the page made in an
  earlier step has no ref the model has seen; a selector names it.
- **One vocabulary with a browser check.** Every step a browser check can
  take (`BROWSER_STEP_ACTIONS` in `electron/browser-acceptance-contract.js`:
  `click`, `fill`, `select`, `focus`, `press`, `reload`, `viewport`,
  `wait`, `wait_for`) is an action of this tool under the same name and with
  the same fields, so the steps an agent tried here are the steps it writes
  into a check, and a check's steps run here as written
  (`tests/browser-steps-vocabulary.test.mjs`). The tool adds what a check has
  no use for: `open`, `snapshot`, `scroll`, `screenshot`, `back` and
  `close`, a `ref` beside a selector, more keys for `press`, more kinds of
  field for `fill`, and a `key` after `fill` or `select`. Two of the steps
  are made of what the bridge already does: `reload` opens the page's own
  address again in the same session, so its storage stays and the address
  passes the policy of any `open`; `wait_for` is the bridge's `wait` with a
  selector, until any element that matches is visible. `focus` is main's own
  action: the keyboard focus goes to the element and nothing is clicked or
  typed; what a page sends in answer is screened like the effect of any
  action.
- **Several actions in one call.** A call is a list of actions, and a call with
  one `action` is the list of one. `steps` holds up to 12 actions, each with
  the fields a single action takes (`lib/integrations/browserSchema.ts`
  builds both from one list). A call has one action or `steps`, never both;
  the action `steps` names the sequence and is the same call as `steps`
  alone, because models write a sequence that way. In the catalog a step's
  fields carry their names and types only; what each means is said once, on
  the call's own fields, and the runner holds every step to the same fields
  and bounds with the validator every tool call goes through
  (`lib/harness/arguments.ts`). Every step is checked before any
  runs. They run in order through the same path as a single action, so
  policy, approvals and the log line (`browser.action`, with `step` and `of`)
  are per action. The sequence ends at the first step that fails, and at a
  step after which the model has to look first: text that did not appear, a
  request that went to an external site or was held back. `screenshot` and `close` can only be the last step. The reply
  is one: `steps` with a line per step, `notRun` when it ended early, and the
  last step's reply put into words against the page the model saw before the
  call (each action returns a finding; `render` words it once, `sequence` folds
  a call's findings into one). So three clicks report the net change of all
  three, and a call that loaded a page reports the whole page. A failed step's
  error says which step it was and that the steps before it ran. The reason
  for sequences is the cost of a model round for every single action, measured
  in finding D1 of
  [reports/HARNESS-AUDIT-2026-11-11.md](reports/HARNESS-AUDIT-2026-11-11.md).
  Everything that reads a recorded call asks `lib/integrations/browserTypes.ts`
  what it did, in today's action names: `browserCallSteps` for its steps,
  `browserCallActions` and `browserCallLabel` for their names, so a call
  recorded as `type` reads as the `fill` it was. The readers are the run's
  evidence (`lib/prompt/runEvidenceContext.ts`), the worker's handback
  (`lib/team/codingWorkerEvidence.ts`), learning
  (`lib/memory/learningEvidence.ts`), and the untrusted-content pause
  (`lib/tools/untrustedContent.ts`), which looks at every `open` of a call.
- **Replies.** At most 6 KB of JSON, summary first, so a reply is never
  archived (10 KB). Caps step down until the reply fits. If even the smallest
  caps do not fit (a page whose script takes three bytes a character, long
  titles and request paths), the page keeps its header line and a note to
  filter, every list keeps its first entry, and then the longest string is
  halved until it fits; the summary and the error go last, a screenshot's path
  and hash never. Before any of this, control characters other than tab and
  line breaks become a space (none at either end of a string) and lone
  surrogates U+FFFD: Chromium keeps them in names and console text, and JSON
  would spend six bytes on each.
  - `open`, `reload`, `snapshot`, `viewport` and any action that navigated: `url`
    (workspace files relative to the workspace, web pages as origin and
    path), `title`, `status`, `ms`, `browserSession` (see Persistence
    evidence), `page` and the buffers. `page` is one string without double
    quotes: a `viewport 1280x800 · scroll y/height` line, up to 40 element lines
    of at most 120 characters (in view first, then `(outside the viewport:)`),
    a `(+N more; scroll or use text to filter)` line, and `text:` with up to
    2,000 characters of visible text.
  - `click`, `fill`, `select`, `focus`, `press`, `scroll`, `wait`, `wait_for` and `back` on the same page: a
    delta against the last reply: the new visible lines (`changed`), how many
    lines went (`removedLines`), and the new or changed elements, or for
    `scroll` the elements that came into view. A URL change counts as a
    navigation and returns the whole page.
  - Buffers: console errors as `source:line message` (identical ones once, with
    a count), failed and blocked requests, popups, and the requests main
    cancelled without asking (`cancelledCount`, `cancelledRequests`). Every
    reply shows what is new since the previous reply; a `snapshot` shows the
    current page's last 10 errors and 5 failed and blocked requests. Main's
    notes (dialogs, a cancelled login, a crash) and the `file://` fidelity
    note go into `note`.
  - Passwords are shown as `(n characters hidden)` even if main sent a value.
  - The summary carries no timing, and the run's progress guard
    (`lib/agent/runProgress.ts`) ignores `ms` and the session id, so a
    snapshot identical to an earlier one is no new evidence: the guard warns
    after four results without any and stops the loop three results after
    its correction. The stage detail is the summary with the time after its
    first part, at most 120 characters.
- **Screenshots.** The PNG of the viewport is saved as
  `screenshots/browser-<first 10 hex of its SHA-256>.png`: the same picture is
  the same file and the same result. A different file already under that name
  is never overwritten; a longer name is used. The file opens in the side panel
  like a generated image. Its pixels go to the model, as WebP of at most 1,536
  pixels, only for `screenshot` and only when the speaking model takes images:
  the run asks `modelContext` once per model, unknown counts as yes, as for
  `view_image`, and an explicit no keeps them back with the reason in the
  reply. `open` and `snapshot` never attach pixels: a tool image stays in
  the prompt of later rounds until prompt assembly leaves its pixels out to
  make room. The result carries the file's `sha256` and
  `verified` (read back after writing), so the run receipt lists the
  screenshot among its file changes, once per picture, and its chip opens it.
- **Timeouts, Stop and Send now.** Main bounds every action (`open` and
  `reload` 20 s, `wait` and `wait_for` their `ms`, or 5 s without one, plus
  1 s, others 10 s). If main itself does not answer within that
  plus 15 s, the server closes the session and returns a plain error. Stop
  rejects the call at once; main destroys the window. "Send now" (a message
  typed while the agent works, `lib/agent/steering.ts`) ends the round's step with
  `interrupted: true`: the call rejects at once and the row says it was
  interrupted, but the server tells main `keepSession`, so the next round finds
  the same page, with what was typed into it, unless the page stopped
  answering. The server waits at most 500 ms for main's own answer to that
  abort (it comes within the same turn): when it carries `acted`, or main
  finished with a reply just then, the row's error begins with what was
  already sent (from the replies of earlier rounds too, and only the
  approvals main says it carried out).
- **Log.** One `browser.action` line per action: run id, action, its `step`
  and `of` in a sequence, scope, ms, navigated, counts of new errors, failed
  and blocked requests, and the outcome (`ok`, `error`, `refused`,
  `declined`, `stopped`, `failed`). No URL, no typed text, no page content. A
  call that throws (a refused target, bad arguments) gets the run loop's
  `tool.failed` line (`lib/agent/runLoopDispatch.ts`), which for the browser,
  as for `run_command`, carries no `detail`: the message names the URL or
  file that was refused. The tool row keeps it for the model.

### Approvals in practice

`click`, `fill`, `select`, `focus` and `press` go through these steps:

1. For `fill`, `select` and `press` only, main describes the target without acting
   (`phase: "inspect"`): element facts, the page URL and a fingerprint, or
   main's refusal (disabled, a line break into a one-line field, ...), which
   ends the action. For `press` the target is where the key really goes,
   behind a closed shadow root or in a frame too (Where a key goes).
   `classifyAction` and `decide` refuse writing into a field classed as
   secret (a password, card number, PIN or one-time code; see [Action
   classes](#action-classes)) on an external site before anything is typed,
   and a character typed where main could not look; on the user's own pages
   it runs (a dummy login), marked `secret` so main keeps the value from
   reaching an external site.
2. Main acts. Whatever the page sends that can change something on an
   external site is screened at the network (see [Requests that leave for
   external sites](#requests-that-leave-for-external-sites)), whatever the
   element looked like: a contenteditable control, a label for a submit
   button, Enter in a same-origin frame or a closed shadow root, a carriage
   return, Enter on a checkbox or a date, a default button's `formaction`, a
   script's fetch. In Auto mode it goes at once and the result lists it in
   `sent`; steps 3 and 4 are Ask mode only.
3. In Ask mode each held request pauses the run (its time budget too) and
   shows the approval card; see below. Main holds the session and the request
   meanwhile, however long the user takes; the answer, a Stop or the run's end
   lets go.
4. Main sends the approved requests and cancels the rest, and the action's
   result follows: the page after it, which requests went and which did not.

- **Refusals** come back as the result's `error`: a secret typed on an external
  site, a request that carries a password, a redirect that would carry a
  request on to an external site ("After clicking 'Save',
  http://127.0.0.1:5173/save redirected the page's POST on to
  https://forms.example.com/collect; ... nothing was sent there"), and in Ask
  mode a held request when there is no run to ask in. Nothing is sent there,
  and `notSent` lists each with its reason. These are the same in Auto mode.
- **A decline is an answer, not a stop** (Ask mode; `decideApproval` stops
  the run only for other tools). The request is cancelled; the click or key itself already
  happened. The result is `{ declined: true, notSent: ["POST
  https://shop.example.com/order (declined by the user)"], error: "The user
  declined POST https://shop.example.com/order after clicking 'Place order';
  the page did not send it. Do not retry it; continue without it or ask the
  user." }`, with the page as it is now. The same request (method, origin and
  path) from the same control is not asked about again in that run: it is
  cancelled again, also after a switch to Auto mode. Another control that
  posts to the same endpoint asks. An allowed request asks again the next
  time. Where nobody will answer (`AGENT_NOBODY_ANSWERS=1`) the result has the
  same shape and says what happened: `notSent: ["POST
  https://shop.example.com/order (nobody is there to approve it)"]` and
  `error: "Nobody is there to approve POST https://shop.example.com/order
  after clicking 'Place order' in this run; the page did not send it. Do not
  retry it; continue without it and say so in your answer."`. The same request
  again is reported as not approved earlier in this run, not as declined by
  the user.
- **Sent** requests are listed in `sent`, at most five addresses, counted
  when one address got several
  (`POST https://shop.example.com/api (2 requests)`). The summary says `sent
  POST https://shop.example.com/order after the user's approval` when the user
  approved it, and `sent POST https://shop.example.com/order` in Auto mode.
  When the action then fails or runs past its time limit (an answer slower
  than 10 s), the result still lists them in `sent`, and its error begins
  `Already sent after clicking 'Pay now': POST
  https://shop.example.com/checkout. Do not repeat the action.`, followed by
  main's reason; for a decision that timed out the reason names the agent's
  action, not `decide`.
- **The card** (`app/ToolApproval.tsx`, `ToolApprovalRequest.browser`), Ask
  mode only:
  - The title is "Allow this browser request?". Auto mode shows no card.
  - "{Bot} clicked 'Place order'. The page now wants to send a form (POST) to
    {site} (external site)." For a script's request it says "a POST request".
    One answer covers every request of the batch to that address, so with
    more than one it says "2 forms (POST)" or "2 POST requests", the request
    line adds "2 requests with different contents" (or "all the same", from
    main's digests of method, full URL and body), and declining "cancels
    them".
  - "Why this pauses: …" (`requestReason`: who sends what where, and what a
    consequential name such as "Place order" or "Odeslat" suggests), the page
    (origin and path) and the request (method, origin and path, never a
    query). Typed text is shown, at most 200 characters; a secret typed on the
    user's own page shows as `(n characters hidden)`.
  - The buttons are "Don't allow" and "Allow once". "Nothing has been sent
    yet" tells the user the request waits.
  - The site is shown as its host for https, and with its scheme otherwise.
- **Binding.** The approval is bound like every other one
  (`lib/tools/toolApprovals.ts`): a changed bot, model or connection before
  the decision invalidates it, stops the run, and the held request is
  cancelled.

## Live view

The side panel shows the agent's page while a run browses, in its **Browser**
tab. It is view only: nothing in it clicks or types into the page, and the
user cannot take the page over. The panel and its three tabs (Team, Browser,
Files) are described in [TEAM-ACTIVITY-PANEL.md](TEAM-ACTIVITY-PANEL.md).

- **When it is there.** Every `open` and `reload` of a run, not only the
  first, sends the stream event
  `{ type: "browser_view", conversationId, runId }`, nothing else. The chat
  hands the run's view to the panel through `showAutomaticReview`, as it hands
  over file previews, and the panel stores it for the Browser tab
  (`previewTaskPanel` in `lib/client/taskPanelState.ts`):
  - an automatic view does not open the panel and does not switch its tab:
    the Browser tab gets a "Content available" mark and shows the view when
    the user selects it. A run opens the panel on Team only where the user
    turned that on (docs/TEAM-ACTIVITY-PANEL.md);
  - while the panel is closed, by the user (×) or because the run did not
    open it, views are still stored but do not open it during that attempt;
  - never while the user edits a file in the panel;
  - the same view again changes nothing, so the view does not remount.

  A file the run writes is stored for the Files tab in the same way and
  does not replace the view. The run's own browser screenshots do not replace
  it either: the view already shows that page. Without a run nothing is sent.
  - The event is not part of the conversation snapshot. A chat opened while
    its run browses (after a reload, or back from another chat) observes the
    run instead of streaming it. Its snapshot poll asks GET `/api/browser`
    with the run's id until the run's session is live, then stores the view
    for the Browser tab once per opening of the chat, as the event would;
    the panel stays as it was, or opens on Team where the user turned that
    on (`observeTaskPanel`).
  - While the shown run has browsed and its view is not in the panel, the top
    bar has an "Agent browser" button that opens the panel on the Browser tab
    (an explicit open, like a file chip). This is the way back after × during
    the run.
- **What it shows** (`app/BrowserView.tsx`):
  - "Agent browser · View only" ("Session ended" once the session is over) and
    the page title;
  - a read-only address bar with origin and path (a workspace file relative to
    the workspace, never a query) and a badge: "Workspace file", "Localhost" or
    "External site";
  - an `aria-live` activity line: what the agent does now ("Clicking button
    'Save'…", "Typing into textbox 'Name' and pressing Enter…", "Waiting for
    your approval: POST http://shop.example/order") or what its last action
    did (the stage detail). Element names and request lines only, never typed
    text;
  - the frame;
  - a badge with the current page's console errors, which expands to the last
    five as "source:line message" (URLs in them without query or fragment),
    and one for failed requests;
  - "Closing the view keeps the session open" ("Frames are not saved" once the
    session is over) and "End browser session". × closes the panel only;
    the agent keeps its session.
- **Frames, in main.** Main keeps a frame only while a viewer holds a lease;
  each frame request renews it for 3 s.
  - While the lease is fresh, the session listens to the offscreen window's
    `paint` events. It encodes the newest paint at most every 250 ms (4 frames
    a second), and the last paint of a burst always gets encoded. Each frame
    is scaled to 960 px wide, JPEG quality 60, and numbered on one counter for
    all sessions, so a viewer's `after` never hides a new session's frames.
  - Without a lease, paints are not listened to and nothing is encoded. When
    the lease lapses, the kept frame goes too.
  - A new lease asks the window for a full paint (`invalidate`), so a static
    page shows at once. An idle page with a viewer runs at 4 fps instead of 1,
    so an animation still moves.
  - Frames live in main's memory only. Nothing writes them to disk, the
    database, the conversation or a log, and the model never receives one: its
    evidence is the `screenshot` action.
- **Polling, in the panel.** It asks for the status every second and for a
  frame every 400 ms with `after` set to the frame it shows (204 when there is
  nothing newer). Both stop while the panel is not visible: a hidden document,
  or the chat hidden behind settings or tasks. Frames become object URLs,
  decoded before they replace the shown one and released after. When the
  session ends, frame polling stops and the last frame stays, greyed, under
  the last page's title and address. Once the run has ended, its session
  cannot come back, so the status polling stops too.
- **End browser session.** Main closes the session at once with the reason
  "the user ended it in the live view". The agent's next action reads "The
  user ended this browser session in the live view. Open a page again only if
  the task still needs the browser." The tool says this instead of main's
  usual "open the page again", because the user chose to end the session. An
  action under way ends the same way. A request of that session that waits for
  the user's approval is declined with it, so no card is left for a page that
  is gone. The run's declines stay. The agent may still open again, and the
  view follows the new session.
- **Routes** (`lib/integrations/browserView.ts`; policies in
  `lib/security/httpPerimeter.ts`). They take the app session like every API,
  read the session the conversation used
  last (its run's, or `conv:<id>` without a run), and never act on the page.
  With `runId`, they read only that run's session. The panel always sends it,
  so a run's view never shows, renews a lease on or ends a later run's
  session in the same chat. When the run has ended, the status has no `runId`,
  and the panel stops asking.

  | Route | Policy | Answer (all `no-store`) |
  |---|---|---|
  | GET `/api/browser?conversationId=&runId=` | `READ_POST` | `{ active, runId?, page, title, scope, status, activity, errorCount, errors, failedCount, seq }`; `status` is idle, loading, acting, waiting (for the user's approval) or closed |
  | POST `/api/browser` `{ conversationId, runId?, action: "close" }` | `READ_POST`, same-origin JSON | `{ closed }`: whether a live session was ended |
  | GET `/api/browser/frame?conversationId=&runId=&after=` | `READ` | `image/jpeg` with `x-spark-frame-seq` and `x-spark-frame-size`, or 204 |

  The status carries `runId` because the panel is keyed by the run, and
  `errors` and `failedCount` because its two badges show them.

## Agent guidance, bots and the capabilities line

Models reach for a browser CLI skill, or for an Edge or Chrome command line,
unless something tells them the app has a faster path. The guidance below is
fixed text (`lib/integrations/browserGuidance.ts`), and none of it blocks
anything: the skill stays registered and enabled, and the command runs. The
system prompt (`lib/prompt/prompts.ts`) and the bots' instructions do not
mention the browser.

- **The tool description** (`lib/integrations/browserSchema.ts`) calls it a
  private browser for the run, to be preferred to CLIs, and says that it is
  not the user's Chrome and has none of its sign-ins.
- **A note on browser skills.** In the prompt's list of enabled skills
  (`lib/tools/skills.ts`), every skill whose name or description says
  `browser`, `chrome`, `chromium`, `playwright`, `puppeteer`, `selenium` or
  `headless` carries `"note": "If a Chrome tab or window is shared, use its
  shared-screen tools; never replace it with a private browser or browser CLI.
  Otherwise, if you have the browser tool, prefer it to this skill for
  viewing, testing and clicking pages, unless the user asks for this skill."`
  Only when the bridge exists, so `npm run dev` and node tests send the list
  without it. Availability never changes within a process and the text is
  fixed, so the prompt's head stays byte-identical for prompt caches. The
  wording holds for a bot whose list lacks the tool (the skill list is shared
  by all bots) and for a skill that only mentions a browser: it puts the tool
  in the skill's place for pages only.
- **The skill itself.** `skills/agent-browser/SKILL.md` says in its description
  and first paragraph to use it only when the user asks for agent-browser or
  their installed Chrome. The registry may point to another copy of the skill;
  the note covers that one.
- **One hint per run.** The first `run_command` in a run whose command line
  drives or opens a browser gets a `hint` field after the command's own
  fields: "The built-in browser tool does this in one call: browser
  {"action":"open","url":"<file>.html"} returns console errors, failed requests
  and a canvas check; use action screenshot for an image." Such a command line
  (`isBrowserCommand`) names `agent-browser`; Edge, Chrome or Chromium with
  `--headless`, `--screenshot` or `--dump-dom`; Playwright, Puppeteer or
  Selenium; an `.html` file opened with `Start-Process`, `saps`, `start`,
  `Invoke-Item`, `ii`, `explorer`, `open` or `xdg-open`; or Edge, Chrome or
  Firefox started with `Start-Process`, `saps` or `start`. The hint comes
  only when the speaker has the tool (`availableTools`), and once per run
  (keyed by the run's progress tracker), however the command ended. The
  command has already run when the hint is added
  (`lib/agent/runLoopDispatch.ts`). Each hint writes a `browser.hint` log line
  with the run id only, never the command line (it can carry credentials), so
  the log shows how often a model still reaches for one.

### Bots

A bot's tool list is an allow-list; a bot without one sees every tool. The
rule and its migration are in `lib/team/bots.ts`.

- **The rule.** A bot whose list has `run_command` could already drive any
  browser through the shell, as the agent-browser skill does, so it gets
  `browser` too (`withBrowser`): the faster channel for the same thing. What
  the browser may send is the same for every bot and follows the approval
  mode: a request that can change something on an external site goes unasked
  in Auto mode and asks the user in Ask mode (see [What runs, what asks, what
  is refused](#what-runs-what-asks-what-is-refused)). A list without
  `run_command` is left as it is.
- **The bundled team.** `lib/team/defaultBots.ts` is generated from an export
  and not edited by hand; `bundledBots()` applies the rule when the team
  loads. Picaso and Einstein get the browser, Elon (no `run_command`) does
  not, and Spark and Mia, without a list, see it anyway. The presets the
  tests use have no lists.
- **Stored profiles.** `bots()` applies the rule once, at the first read of a
  profile that has no `bot_tools_browser_v1` setting, and then writes that
  setting, whose value lists the bots that got the tool (`[]` when none did,
  a fresh profile included). It only adds: no other field and no other list
  changes. The lists and the flag are written in one statement, so they land
  together, also inside the import transaction of `lib/team/botTransfer.ts`.
  From then on the lists are the user's: a bot the user takes the Browser
  group from keeps that choice. The log line `bots.migrated` counts the bots
  that got it.

### Capabilities

`/api/capabilities` lists **Browser**: "built-in · private session" with the
bridge, "desktop app only" without (`ready` follows).

### What it costs

A bot that has the tool sends its schema in every request (see The schema's
size is budgeted). The note is added to the head once per enabled browser-like
skill, in the desktop app only, and the hint to one command result per run.
The floor for a local model's context window (`minimumLocalWindow` in
`lib/models/localWindowMinimum.ts`) leaves the browser's schema out on
purpose, so the tool does not raise the smallest window the app accepts; on
such a window the schema takes its room from the history a bot keeps and from
its response limit. Replay measurements of this on 16k and 32k windows are in
[reports/BROWSER-VALIDATION-2026-10-02.md](reports/BROWSER-VALIDATION-2026-10-02.md#what-it-costs-on-small-windows).

## Request policy

What may be loaded at all. The same module, `electron/browser-policy.js`,
decides in main (`browserRequestAllowed`, for every request of a session) and
on the server (`normalizeTarget` and `scopeOf` in
`lib/integrations/browserPolicy.ts`, which call its `inside`, `hostKind`,
`matchesBlockedOrigin` and `urlScope`), so the two cannot disagree;
`tests/browser-electron-policy.test.mjs` pins it.

**What `open` accepts** (`normalizeTarget`): a workspace path such as
`index.html` (it may carry `?query` or `#hash`), a `file://` URL, or an
http(s) URL; `localhost:5173` and `127.0.0.1:8080` without a scheme are taken
as `http://`. A file must be a regular file of at most 64 MiB inside the
workspace, after junctions and symlinks. Every other scheme, a `file://` URL
with a host (a UNC share), a URL with a user name or password, and a blocked
origin are refused before anything reaches main.

**What a session may request** (`browserRequestAllowed`), in the order the
function decides:

| Request | Decision |
|---|---|
| `about:blank`, `about:srcdoc` | Allowed. Any other `about:` URL is blocked (`about: page`) |
| `data:` | Allowed below the page; blocked as the page itself (`data: page`) |
| `blob:` | Allowed |
| `file://` inside the workspace, after junctions and symlinks | Allowed up to 64 MiB as the page, a frame or a subresource; a folder only as the page |
| Any other `file://` | Blocked: a host in the URL (`UNC path`); outside the workspace, also through a junction or symlink (`outside workspace`); UNC and device paths, NTFS alternate data streams and Windows device names (`invalid path`); not a regular file (`not a regular file`); larger than 64 MiB. A file that is not there is recorded as a failed request, not a blocked one |
| http(s) or ws(s) with a user name or password in the URL | Blocked (`credentials in URL`) |
| http(s) or ws(s) to the app's own origin or a model server (below) | Blocked (`app or model server`) |
| http(s) or ws(s) to a loopback or private host, asked for by an external page or by a redirect hop from one, unless both have the same host name | Blocked (`private-network`) |
| Any other http(s) or ws(s) | Allowed |
| Any other scheme (`javascript:`, `chrome:`, `devtools:`, `view-source:` and the rest) | Blocked |

- **Host kinds** (`hostKind`). Loopback: 127/8, 0/8, `::1`, `::`, `localhost`
  and `*.localhost`. Private: 10/8, 172.16/12, 192.168/16, 169.254/16,
  100.64/10, fc00::/7, fe80::/10 and fec0::/10. An IPv4 address carried inside
  an IPv6 one (`::ffff:a.b.c.d`, `::a.b.c.d`, `64:ff9b::a.b.c.d`) counts as
  that IPv4 address. Everything else is public, every other host name
  included: names are not resolved.
- **Scope** comes from the page's URL (`urlScope`): `workspace` is a file
  inside the root, `loopback` is a loopback host, and `external` is everything
  else, private LAN addresses included. A file outside the root is `blocked`.
- **The app and the model servers.** The server builds the list on every
  `open` (`blockedOriginsFor` in `lib/integrations/browserPolicy.ts`,
  `knownModelServers` in `lib/integrations/browserTool.ts`), and main matches
  every request against it (`matchesBlockedOrigin`). Never loaded:
  - the app's own origin, which main adds to the list itself as well;
  - every configured model connection, unless it is a cloud API. A cloud API
    is https, on a public host name that is not a LAN-only name (a single
    label such as `dgx-spark`, or a name ending in `.local`, `.lan`, `.home`,
    `.home.arpa`, `.internal`, `.intranet`, `.corp` or `.localdomain`), with
    an API key. Anything else is taken for a server on this machine or the
    LAN whose API answers without a key;
  - the model servers the app knows without a connection: the llama-server
    it started, while it runs (`LLAMA_PORT`); Ollama's port on this computer
    (`127.0.0.1:11434`); and every Ollama server LAN discovery found, saved or
    in its latest scan.

  An entry covers its host and port in http, https, ws and wss, with or
  without a trailing dot, and a loopback entry covers every loopback name on
  its port.
- **Who asked.** A request is judged from its initiator. For a redirect, that is
  the previous hop, so an external site that redirects to `127.0.0.1` is refused
  even when the server itself opened it. "External" here is any http(s) or
  ws(s) origin that is not loopback, so a page on a LAN address cannot reach
  loopback or another LAN host either, only its own host name.
- **Frames speak for the frames above them.** A frame counts as external when it
  or any frame above it is external. An opaque initiator (a sandboxed or `data:`
  frame, `null`) says nothing, so its frame chain decides. A request nothing
  traces, such as a worker an opaque frame started or a navigation whose
  starting frame is gone, counts as external while the page holds any external
  frame. So an external iframe on a workspace page cannot reach loopback through
  its sandboxed or `data:` children either.
- **Model servers by name.** Host names are not resolved: a LAN model server
  reached under its IP address, or under another name than the configured one,
  is not matched. External pages still cannot reach its private address.
- **The llama-server's port.** `LLAMA_PORT` is 8080 by default, a port many dev
  servers use. It is blocked only while the app's own llama-server runs (from
  its start, loading included, until it stops) or while a connection names it;
  otherwise a page there opens. Main gets the list on every `open`: a server the
  app starts while a page is open counts from the next `open`, and until then
  only the user's own pages could reach it (external pages cannot reach
  loopback at all).
- **The server's own `open` and `back`** are exempt from the private-network
  rule. They are not exempt from the blocked origins or file containment, which
  main checks again before loading anything.

The HTML verifier (`verify_task`) uses a stricter rule from the same module
(`subresourceAllowed`); see [HTTP-PERIMETER.md](HTTP-PERIMETER.md).

## What runs, what asks, what is refused

In Auto mode the browser does not ask; in Ask mode it asks about every
screened request an agent action causes. Everything else is the same in both
modes. A screened request is one that can change something on an external
site: a method other than GET, HEAD or OPTIONS to an http(s) or ws(s) host
that is not loopback (see [Requests that leave for external
sites](#requests-that-leave-for-external-sites)).

The mode is the harness setting `approvalMode`. The tool reads `ask` as Ask
mode and every other value as Auto mode (`approvalMode` in
`lib/integrations/browserTool.ts`).

| What | Auto mode | Ask mode |
|---|---|---|
| Reading, following links, scrolling, waiting, resizing, screenshots; clicking, typing and keys that send nothing with an external effect, on any page | Runs | Runs |
| A screened request the agent's click, typing or key caused (in Ask mode also one the page sent while its requests waited for the user), from any page (the user's own pages included) | Sent at once, unasked; the reply lists it in `sent`. Once the user has declined a request in this run (in Ask mode, before a switch), that request from that control is cancelled unasked and the rest go | Asks every time (one card per address in a batch, counting the requests); declined, it is cancelled, and the same request from the same control is not asked about again in the run, not even after a switch to Auto mode. Without a run nobody can be asked, so it is cancelled |
| A screened request whose body or URL carries a secret main remembers (a password or other secret value typed into this browser, or held in a page's password field), and any other request to an external site whose URL carries one | Refused outright | Refused outright |
| A redirect that would carry a request with an external effect on to an external site, except an approved (or in Auto mode, sent) one within its own site | Refused at once; the reply says it was not sent there | Refused at once, never asked |
| A screened request the page sends while no action runs and nothing waits (analytics, autosave), a beacon or report, one left undecided | Cancelled and counted | Cancelled and counted, never asked |
| Typing into a field the server classes as secret (a password, card number, CVV, IBAN, PIN, one-time code or Czech birth number) on an external site, with `fill` or key by key with `press` (behind a closed shadow root or in a frame too), and a character typed where main cannot look | Refused before anything is typed: "login and payment on external sites are out of scope; this browser has no accounts" | The same |
| Loopback and private addresses from an external page, the app origin and model servers, files outside the workspace | Blocked ([Request policy](#request-policy)) | Blocked |
| File and colour inputs, downloads, clipboard shortcuts, a key main does not press | Refused | Refused |

### The two decisions

Both are pure functions in `lib/integrations/browserPolicy.ts`, and
`tests/browser-policy.test.mjs` pins them.

**`decideRequest`** says what happens to a screened request that an agent
action caused. Main cancels or refuses the others before the server sees them:
those a page sends on its own, beacons and reports, redirects on to another
site, and requests that carry a secret.

```ts
export const sendsWithoutAsking = (mode: string) => mode === "auto";

export function decideRequest({ mode, canAsk, declined }: { mode: string; canAsk: boolean; declined: boolean }): RequestDecision {
  if (declined) return { verdict: "refuse", declined: true, reason: "the user declined it earlier in this run" };
  if (sendsWithoutAsking(mode)) return { verdict: "allow" };
  if (!canAsk) return { verdict: "refuse", reason: "it needs the user's approval, which is only possible during an agent run" };
  return { verdict: "ask" };
}
```

- `declined`: the user declined this request earlier in this run. The tool
  remembers a decline by the request's method, origin and path together with
  the control that caused it (the action and the element's fingerprint), so
  the same button sending it again is not asked about, and another control
  that posts to the same address is. A decline wins in either mode. A request
  that nobody was there to approve (`AGENT_NOBODY_ANSWERS=1`) is remembered
  the same way, and the result names it so in place of "declined by the user".
- `mode`: only `auto` sends without asking. Any other mode asks, so the
  function fails closed.
- `canAsk`: whether the call belongs to a run. Without one nobody can answer
  an approval card.

How the tool applies it (`interact` and `settleHeld`): in Auto mode with no
decline in the run, the server passes `allowRequests: true` with the action
and main sends what the action causes at once, without a `decideRequest` call
for each request. In Ask mode, and in Auto mode once the run has a decline,
main holds the requests and the server calls `decideRequest` for each address
in the batch. Jev takes no part: neither module asks it.

**`decide`** says, before `fill`, `select` or `press` acts, what must never happen
there. It is the same in both modes.

```ts
export function decide(scope: BrowserScope | "blocked", action: ActionClass): Decision {
  if (action === "blocked") return { verdict: "refuse", reason: "this action is out of scope for the built-in browser" };
  if (!Object.hasOwn(RANK, action)) return { verdict: "refuse", reason: "the action could not be classified" };
  if (scope === "workspace" || scope === "loopback") return { verdict: "allow" };
  if (scope !== "external") return { verdict: "refuse", reason: "the page is not a workspace file, a local server or a website; open it again" };
  if (action === "credential") return { verdict: "refuse", reason: "login and payment on external sites are out of scope; this browser has no accounts" };
  return { verdict: "allow" };
}
```

- A `blocked` action is refused on every page.
- On the user's own pages (workspace files and loopback servers) every other
  class runs, typing a secret included, for dummy logins; main then keeps
  the typed value from reaching an external site.
- On an external page only `credential` is refused. Whether what the page
  then sends may leave is `decideRequest`'s question, not this one's.
- It fails closed: an unknown class, and a page that is neither the user's
  own nor a website (`scopeOf` returns `blocked` for a file outside the
  workspace or one that is gone), are refused.

The server calls `decide` only for `fill`, `select` and `press`, after main has
described the target (`phase: "inspect"`). A `click` or a `focus` is not classified
before it happens: main refuses the clicks it never performs (a file or
colour input, a download link, a `<select>`, a disabled or covered element),
and what a click makes the page send is screened at the network.

### Action classes

`classifyAction` names what an action amounts to. The server calls it in one
place, before `fill`, `select` and `press`: the class goes to `decide`, and the reason
into the refusal message. Only `credential` and `blocked` change what
happens; `decide` allows the other four alike. The classes never decide
whether a request leaves. They are a heuristic over the element and cannot
see a page's script handlers, which is why the boundary is the network. The
approval card's reason is worded separately, by `requestReason`: who sends
what to which site, and what a consequential name on the element suggests,
from the same list of verbs as the `submit` class.

- **read:** open, reload, snapshot, viewport, scroll, wait, wait_for, screenshot, back, close;
  moving the keyboard focus to an element with `focus`;
  following a link to another document; Enter in a GET form (as the button
  Enter clicks sends it: a GET search whose button posts is a POST form).
- **input:** clicking into a text field; typing into an ordinary field, with
  `fill` or key by key with `press`; choosing an option with `select`. A control stays a
  control when the page makes it editable (a `contenteditable` button or
  `role=button`, a control inside an editable region or a `designMode` page,
  an editable span inside a submit button).
- **interact:** clicking a control; Enter outside a form; Space on a control;
  a character typed outside a field.
- **submit:** a POST form or one with a password field, by a click on its
  submit button or by Enter in any field it submits from; a control or a link
  whose name, value or title holds a consequential verb, English or Czech
  (buy, order, pay, send, post, delete, confirm, subscribe, book, sign up,
  accept, save changes and others; the Czech ones are matched without
  diacritics, such as `koupit`, `objedn…`, `zaplat…`, `odesl…`, `smaz…`,
  `potvrd…`, `registr…`, `rezerv…`; the full list is `CONSEQUENTIAL`); any
  click on a page whose path names a checkout, cart, basket, payment,
  billing, delete or close-account step (`SENSITIVE_PAGE`).
- **credential:** writing into a secret field, with `fill` or key by key
  (the field main found behind a closed shadow root or in a frame too); a
  character typed into a frame or closed component main could not look into.
  A field is secret (`secretField`) when its type is `password`, when its
  `autocomplete` is `current-password`, `new-password`, `one-time-code` or
  `cc-*`, or when its name, id, label, accessible name or placeholder holds
  one of the words in `SECRET_WORDS` (password, PIN, CVV, IBAN, OTP, card and
  their variants, and the Czech `heslo`, `karta` and `rodne cislo`, a birth
  number, matched without diacritics).
- **blocked:** file and colour inputs, downloads, clipboard shortcuts, a key
  main does not press.

Keys are classified as main presses them (`parseKey`): a carriage return or a
line feed is Enter.

## What this is not

This is a policy over URLs, paths, elements and request methods. It is not an
OS or network sandbox, in the same sense as `lib/security/commandSafety.ts` for commands.

- **Other local services.** Workspace and loopback pages can reach loopback
  services other than the app and the model servers (a dev server, a local
  dashboard). That is deliberate: they are the user's own pages.
- **Host names are not resolved.** A public host name that resolves to
  127.0.0.1 or a LAN address (DNS rebinding) passes the address rule.
- **What is screened is decided by the method.** A GET can have an effect too
  (a link that unsubscribes, a script that reports with an image or a GET
  fetch), and it is not screened. Nor is anything sent over a channel that is
  no request: messages over an open WebSocket, WebRTC peer connections and
  data channels, and WebTransport sessions never pass `webRequest` once open
  (WebRTC and WebTransport were not measured here). The approval names the
  request, not its effect: the browser cannot tell a "Next" button's POST from
  a purchase, so Ask mode asks about both and Auto mode sends both. The real
  anchor is the empty, account-less session that presents no identity (no
  cookies, no client certificate, no integrated sign-in).
- **In Auto mode the agent's actions reach external sites unasked.** A click
  that places an order, posts a comment or deletes something on a site sends
  it, as a person's click would. What still holds: the session has no
  account, sign-in or cookie, so a site sees an anonymous visitor; a request
  that carries a remembered secret in its body or URL is refused (within the
  limits under Secrets are found by value, below); an external page reaches
  no loopback or private address other than its own host, and neither the
  app nor a model server; downloads and file inputs are refused. A user who
  wants to confirm each such request uses Ask mode.
- **Only an agent action lets a request through.** A request counts as the
  action's while main still waits for the page after the input (the
  navigation, or 150 ms of DOM quiet, at most 1 s; after a held request, the
  rest of its burst, 200 ms quiet, at most 1 s; in Auto mode, after a request
  it sent, until none is under way for 150 ms and none came for 200 ms, at
  most 3 s more, and the page's settling until the reply is built), while its
  decision continues it, and while its requests wait for the user.
  Main cannot see what caused a request, so in Auto mode a page's own timer
  POST that fires inside that window is sent with the action (in Ask mode it
  is asked about). A page that posts later, when nothing waits (after a timer
  or a slow validation that outlasts the action), has it cancelled as `sent
  while no agent action was running`, in both modes; the reply counts it.
  Pages that load their content with POST (a GraphQL client, for example)
  lose those requests on external sites, also when the user's own app on
  localhost calls an external API with POST on load.
- **A redirect on to an external site is refused, in both modes.** Its hop cannot
  be held (see Requests that leave for external sites), so a flow in which a
  server sends a POST on with 307 or 308 (the user's own server relaying to an
  external service, a payment hand-off to another site) stops there; the reply
  says where it was redirected. An approved request may still be redirected
  within its own site.
- **Secrets are found by value, in what is screened.** A remembered secret in
  the body or URL of a request with an external effect, and in the URL of any
  request to an external site, as typed or in the encodings listed under
  Secrets, is found. Not found: one the page hashes or encrypts first, one in
  a streamed body, one past the first 4 MiB of a body, a value shorter than 4
  or longer than 500 characters, and one that is no longer among the 64 the
  session remembers. Such a request is treated like any other (asked about in
  Ask mode, sent in Auto mode). Headers are not searched, and a GET or a
  WebSocket message is not held: a page script on the user's own page can
  send a typed password to an external site in a GET's header or over a
  WebSocket unasked (measured: both arrived). On an external site a field
  the server classes as secret is never typed into in the first place; that
  class is a heuristic over the field's type, `autocomplete` and names (see
  [Action classes](#action-classes)), so a secret field that none of them
  marks is typed into like any other.
- **Implicit submission follows Chromium as measured.** What Enter sends is
  modelled on Electron 44 (see What Enter sends). It feeds the action class
  and the fingerprint only; no decision about a request rests on it.
- **New windows follow the agent's input, not the element.** A window opened
  while the agent's click, key or typing is under way loads in the page. A
  page that opens one from a timer during that moment gets it followed too, as
  if it had navigated itself; the request policy still applies.
- **Intranet pages are external.** An intranet name such as `wiki` is
  `external`: reading and clicking there run, and what it sends with a method
  other than GET, HEAD or OPTIONS asks in Ask mode and goes in Auto mode. The
  page gets no sign-in from this browser.
- **Workspace files' own sandboxed frames.** The document sandbox needs an HTTP
  header, so it does not reach `file://` pages. A sandboxed `srcdoc` frame with
  `allow-modals` that a workspace file creates itself starts in its own process
  before its guard. A `print()` in its very first script would then not be
  stopped. Frames from the web inside such a page are sandboxed.
- **Colour pickers inside closed shadow roots.** The page-level guard sees a
  label or input in a closed shadow root only through `click()`,
  `dispatchEvent` and `showPicker()`, not through a trusted click on its label.
  The agent's own clicks on colour inputs are refused in main regardless.
- **Page clipboard writes.** A page can still write the clipboard from a click
  handler with `execCommand("copy")`; the agent's own copy and paste shortcuts
  are refused.
- **Electron's `file://` is more permissive than Chrome's.** The fidelity flag
  covers only the cases it can detect.
- **Frames are not listed element by element.** An external frame inside a
  workspace page can be clicked or typed into only through the frame itself
  (when it is listed, `tabindex`) or keys; what it then sends is screened like
  any other request. A frame in another process (a cross-site one) takes even
  less offscreen: measured in `ui-browser`, the agent's click on it gave the frame
  the focus but not the field under the click, and a key pressed after the
  frame's own script had focused its field did not reach the field. Main still
  follows the focus there, so the classes see the field.
- **Screenshots cost context.** An attached screenshot stays in the prompt of
  later rounds until prompt assembly leaves its pixels out to make room
  (`lib/prompt/assembly.ts`). It counts by its size, about one estimated
  token per 750 pixels and at most 4,096 (`imageTokens` in
  `lib/harness/tokenBudget.ts`). Only `screenshot` attaches pixels; on a
  small window, `snapshot` and the canvas figures are the cheaper evidence.
- **Platforms.** The Chromium behavior this design rests on (offscreen
  rendering, capture, trusted input, what `webRequest` can hold) was measured
  with Electron 44 on Windows on ARM; the measurements are in the validation
  report (see [Validation](#validation)). Nothing in this document records a
  measurement on another platform. The code itself differs by platform in two places: Enter on a
  drop-down select (see What Enter sends), and the Windows rules of file
  containment (drive letters and device names, `pathProblem` in
  `electron/browser-policy.js`).

## Validation

The validation log (what each unit test, UI script and probe covers) and the
measurements this design rests on are in
[reports/BROWSER-VALIDATION-2026-10-02.md](reports/BROWSER-VALIDATION-2026-10-02.md).

The tests that pin what this document says:

| Test or script | What it covers |
|---|---|
| `tests/browser-electron-policy.test.mjs` | Main's side: file containment, host kinds, blocked origins, both request rules, the document sandbox, keys, refusals, which requests are screened, secrets, the idle clock and the frame lease |
| `tests/browser-policy.test.mjs` | The server's side: targets, blocked model servers, action classes, `decide` and `decideRequest` |
| `tests/browser-tool.test.mjs`, `tests/approvals-browser.test.mjs` | The tool and its approvals in both modes, against a fake bridge (`tests/fakeBrowser.mjs`) that applies main's request rules through the same code |
| `tests/browser-view.test.mjs` | The live view and its routes |
| `tests/browser-guidance.test.mjs` | The skill note, the hint, the bots' lists and the capabilities line |
| `scripts/ui-browser.mjs`, `scripts/ui-agent-browser.mjs` | The real `electron/main.js` with the built server: the bridge itself, and the tool through the app with a scripted model |
| `scripts/browser-hold-probe.mjs` | A bare Electron probe of the `webRequest` mechanics the boundary rests on |
