# Built-in browser

Status 2026-10-02, branch `feature/agent-browser`: steps B1–B10 of the browser
plan are in. That is the shared request policy (`electron/browser-policy.js`),
the HTML verifier built on it, the main-process sessions
(`electron/browser-sessions.js`, bridge `globalThis.__sparkChatBrowser`), the
server policy (`lib/integrations/browserPolicy.ts`), the model-facing `browser` tool
(`lib/integrations/browserTool.ts`), its wiring and its approval card, the agent guidance
(the skills note and the `run_command` hint), the bots' toolsets with their
one-time migration, the capabilities line (see [Agent guidance, bots and
the capabilities line](#agent-guidance-bots-and-the-capabilities-line)), and
the live view in the review panel (see [Live view](#live-view)). The optional
Jev escalation (B11) is not built.

The approval boundary is the network, not the element (decided after four
verifications each found another element the classifier misread: controls a
page made editable, a carriage return, Enter on a checkbox, radio, date or
range, a default button's `formaction`, keys into a same-origin frame or a
closed shadow root, a `<label>` for a submit button). Main screens every
request that can change something on an external site. In Ask mode it holds
each one the agent's action caused and the server asks the user about it. In
Auto mode the browser does not ask (the owner's decision of 2026-10-01: a
browser that asks in Auto mode makes no sense): such a request goes at once
and the reply names it. In both modes a request that carries a password is
refused, what a page sends on its own (beacons, analytics) is cancelled, and
the private-network, app and model-server blocks, downloads and the other hard
refusals stay. See [Requests that leave for external
sites](#requests-that-leave-for-external-sites).

Why it exists: agents drove Chrome through the agent-browser CLI skill, which
starts PowerShell and an x64-emulated CLI for every step. One `| Out-String` on
open hung until the 120 s command timeout. The built-in browser runs on the
Chromium already inside Electron, with no child process.

## Architecture

- **Main process (`electron/browser-sessions.js`)** owns the Chromium mechanics:
  sessions, windows, the request policy, page scripts, input, console and
  network buffers, and captures. It returns raw, bounded data. The contract is
  in `lib/integrations/browserTypes.ts`.
- **Server (`lib/`)** owns validation, policy, approvals, formatting, files and
  logs. `lib/integrations/browserPolicy.ts` resolves targets, classifies actions and applies
  the approval matrix.
- They share one process. There is no IPC and no preload, the same pattern as
  the page renderer and the HTML verifier. Without Electron (`npm run dev`,
  `npm run app:dev`, node tests) the bridge does not exist.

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
- **Window.** An offscreen (OSR) window, initially about 1280×800 CSS pixels: sandboxed,
  context-isolated, no Node, web security on, dialogs disabled, audio muted,
  spellcheck off. It never takes focus on navigation.
- **Responsive checks.** After opening a page, `browser {"action":"viewport",
  "width":360,"height":800}` sets exact CSS dimensions for that private session
  and returns a fresh snapshot. Width is bounded to 240–2560 and height to
  240–1600; it preserves the page, URL and session storage across resize and
  reload. Old element refs are invalidated. Use fresh refs to exercise controls,
  take a screenshot, and restore a desktop width afterwards. This tests CSS
  layout, not a mobile device, touch input or mobile browser engine. Resizing
  never changes the user's screen or Chrome, and does not authorize external
  writes from resize handlers. `scripts/check-browser-viewport.mjs` verifies
  this in real isolated Electron, optionally against a copy of a recorded page.
- **Session storage.** Each session has its own in-memory partition
  (`spark-browser-<uuid>`, no cache). It holds no cookies, sign-ins or app
  session token, and it is cleared when the session closes. The user agent is
  plain Chrome of the same version, without the Electron or app tokens.
- **Persistence evidence.** Full browser replies identify the temporary session
  and state that its localStorage is separate from other runs and the user's
  browser. A new session is not evidence that an update preserved existing data.
  To check persistence, change non-default data and reopen the same URL in the
  same session. For an update, establish the data before editing and check it
  afterwards. Default samples and an unchanged storage key alone prove neither.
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
  (the next action says `page crashed (<reason>)`), on a timeout or an
  interrupt of a page that no longer answers, on Stop (abort), when the main
  window closes, and on quit. Cleanup first replaces the partition's request
  filters with ones that cancel every request, and keeps them for good (no
  partition name is used twice). A page's service worker lives in the
  partition, not the window, and runs on for a second or two while the
  storage clears; when cleanup simply removed the filters, one of its POSTs
  (to the loopback receiver, which the request policy blocks from an external
  page) went out unscreened in each of two bare probe runs, and with the
  cancelling filters none did (two runs, 2026-10-02; `ui-browser` checks it
  too). Then it destroys the window,
  synchronously, so `window-all-closed` still fires, closes the partition's
  connections and clears its storage.
- **One session per key.** Creating a session never waits, so two `open`s on
  one new key share a session, and every window stays reachable for `close` and
  `closeAll`. A session's idle timer and its window's `closed` event close that
  session only, never a newer one under the same key.
- **After the main window closes or quit starts** (`__sparkChatStopBrowser`),
  no new session opens. Without this, a run still working while the HTML
  verifier's hidden window delays `window-all-closed` would create offscreen
  windows that keep the app alive.
- **Timeouts.** `open` 20 s, `wait` its `ms` plus 1 s, every other action 10 s.
  The ceiling is 30 s, and a request may ask for less (`timeoutMs`). Waiting
  behind an earlier action is bounded too.
  - On a timeout, a page that still answers keeps its session: loading stops
    and the reply says so.
  - Except when the page is still loading the answer to a request main let go
    for that action (a form whose order takes 12 s, sent at once in Auto mode
    or approved in Ask mode): then it keeps loading, and the reply says to take
    a snapshot, which shows the answer once it is in. Stopping would throw away
    the answer to a request that already went.
  - Every reply that ends an action, a timeout or a failure too, still lists
    what main let go (`sent`, `sentMore`), refused and decided for it. Before
    this, a 12 s answer to a form POST in Auto mode ran past the click's 10 s,
    the reply carried only "the page stopped responding, ... Open it again",
    and the POST had arrived: a model that clicked again would have ordered
    twice (2026-10-02, a bare probe and `ui-browser`). The server's result then
    begins "Already sent after clicking 'Pay now': POST
    https://shop.example.com/checkout. Do not repeat the action." and lists the
    request in `sent`.
  - Whether a page answers: an isolated-world ping of 500 ms. While the main
    frame loads, Electron runs no isolated-world script and DevTools holds its
    commands to the page until the navigation commits (Runtime.evaluate timed
    out in 3 of 3 tries), so a page waiting for a slow answer looked hung and
    was closed. Then the frame itself evaluates the literal `1` in its main
    world, which runs none of the page's code: the old document answered in 3
    of 3 tries, also under a `default-src 'none'` CSP, and a page busy in a
    loop while it loaded did not (bare probe, 2026-10-02).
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
    https://shop.example.com/checkout. Do not repeat the action." Before
    this, the model learned only that the step was interrupted (BA
    verification, 2026-10-02).
  - Work an abort or a timeout leaves behind sends no further input to the
    page: every action checks before it clicks, types, presses or scrolls.
- **Settling.** After `open`: the load, then the DOM quiet for 150 ms (at most
  1.5 s). After click, type, press and scroll: the navigation they started, or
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
  canvases and videos, open shadow roots included. Viewport elements come first,
  then document order; at most 200. The visible text is at most 20,000
  characters. A `filter` applies before the caps.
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
  document before its first paint is presented. Measured offscreen in
  Electron 44 (a bare probe, 2026-10-02, five trials each): a click sent the
  moment a same-origin or cross-site navigation finished loading was lost in
  5 of 10 tries (after a first navigation from a blank page in none of 5);
  sent once the page's first `paint` performance entry existed, 15 of 15
  arrived, 12 to 34 ms after the load. So `click`, `type`, `press` and a wheel
  `scroll` wait for that entry once per document (at most 2 s; a document
  that paints nothing gets its input then). It is the likely cause of the
  unexplained `ui-agent-browser` failure the review found (one run in four,
  2026-10-01); that run could not be reproduced, so the cause is not proven.
- **Wheel scrolls, one event at a time.** One wheel event moves a page at most
  one screen (measured: a single event of 1200 px scrolled 800, every time),
  so `scroll` sends 600 px at most per event, at the viewport's centre. Sent
  back to back, two of them now and then reached the page as one:
  `ui-browser`, whose Playwright attaches DevTools to every page, scrolled
  800 of 1200 in 3 of its last 6 runs, and a bridge probe under Playwright in
  1 of 58 tries (never without Playwright, also under CPU load or with a busy
  page). So each next event waits until the one before moved the page (the
  scroll offsets along the chain under the centre change), at most 300 ms
  for a page that does not scroll; then 30 of 30 probe tries under Playwright
  scrolled 1200, about 45 ms slower, and `ui-browser` passed four runs in a
  row (2026-10-02).
- **Clicks.** A click scrolls the element to the centre and checks with
  `elementFromPoint` that the click lands on it. Then it sends trusted mouse
  events (`sendInputEvent`). Refused, with the reason in the reply:
  - a disabled element;
  - an element covered by another (the reply names what covers it);
  - file inputs and download links;
  - `<select>` (use `type`) and colour inputs. `press` Space or Enter on a
    focused colour input and `type` into one with Enter or Space are refused
    too.
- **Typing.** `type` focuses the field, selects its value and inserts the text
  with `insertText`, which replaces the value without the clipboard. Selects,
  date and colour inputs get their value set directly with `input` and `change`
  events, because offscreen pages cannot open native popups.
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
    field's own as secrets. Measured in 2 to 12 ms through a closed root, a
    same-origin frame, a same-site frame of another origin and a cross-site
    one. When DevTools cannot tell, the target is `opaque`, and a character
    typed there counts as typing a secret.
- **Refused keys.** Copy, cut and paste shortcuts, because they would read or
  overwrite this computer's clipboard.
- **Checks before typing.** `phase: "inspect"` describes the target without
  acting. It also returns main's refusals as `error`, the same ones acting would
  give (`actionRefusal` in `electron/browser-page.js`): covered, disabled, a
  select, a file or colour input, a download, a field that does not take text,
  a line break typed into a single-line field, a clipboard shortcut. The server
  inspects before `type` and `press` only, to refuse a secret typed on an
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
  the field in `submits` and `form`, and the fingerprint covers it. The facts
  only word the approval card now: what is sent is held at the network. Measured
  in Electron 44 for every input type, a list box and a drop-down select, in
  nine form layouts (171 cases), all of them matching:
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
  The agent sets colours with `type`.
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
| Caused by the agent's `click`, `type` or `press` in **Auto mode**: sent while that action runs (the rest of its burst too) | Sent at once, unasked. The server allows the action's requests (`allowRequests: true`, from `decideRequest`), main lets each go as if approved (its redirects within its site too) and lists it in the reply's `sent` (method, origin and path, how it was sent; at most 20, then `sentMore`). The model reads `sent: ["POST https://shop.example.com/order"]` and a summary `Clicked e1 (button: Place order) · sent POST https://shop.example.com/order · ...` |
| Caused by the agent's `click`, `type` or `press` in **Ask mode**: sent while that action runs (the rest of its burst too), while its decision continues it, or while its requests wait for the user's decision | Held. The action's reply carries it as `held` (method, origin and path, how it was sent, a digest) instead of a page; the server asks the user and answers with `decide`. One sent while the user decides comes back in that decision's reply and is asked about next. Auto mode holds too when the user declined a request earlier in the run (in Ask mode, before switching): the declined one is cancelled unasked, the rest go |
| Its body or URL carries a password typed into this browser, or one a page's password field held when the agent acted | Refused outright, never asked, in both modes: `it carries a password to an external site` |
| Sent while no agent action runs and nothing waits for a decision: on load, from a timer, during `open`, `scroll`, `wait` or `back`, or later than the action | Cancelled and counted, never asked, in both modes: `sent while no agent action was running` |
| A beacon or browser report (`navigator.sendBeacon`, `<a ping>`, CSP reports), also during an action | Cancelled and counted, never asked, in both modes |
| Still held when the next action starts, or 30 s after nobody holds the session for a decision | Cancelled and counted |
| A redirect hop of any request with an external effect (a 307 or 308 keeps the method and body) | Decided at once, never held, in both modes. An approved request (in Auto mode: one sent at once) goes on while it stays on its approved site (its origin, or the same host upgraded to https). Any other hop to an external site is cancelled and comes back with the action as `refused` (`the server redirected it to <origin>; ...`), or is counted when nobody acted: the user's own server relaying a POST to an external site, an approved POST sent on to another site |

- **Measured** in Electron 44 on this machine: fetch, XHR and fetch with
  `keepalive` arrive as `xhr`, `sendBeacon` as `ping`, a form as `mainFrame`
  and a form into a named frame as `subFrame`. Bodies come as bytes or, for a
  Blob, as an id read back with `session.getBlobData`; a streamed body is not
  exposed. A held first hop is sent exactly once when released: a form POST and
  a fetch POST held for 661 s (11 minutes, longer than a session's idle close)
  both arrived once, and the form's result page loaded, in two runs on
  2026-10-01 (`scripts/browser-hold-probe.mjs`, a bare Electron probe;
  `HOLD_MS` shortens it). A fetch the page aborts while it is held reports
  `net::ERR_ABORTED` at once; the decision then finds it gone.
- **A redirect hop is never held.** For a script's request Chromium follows a
  redirect while the hop still waits in `onBeforeRequest`: it already asks for
  the hop's headers. Measured three times in Electron 44 (twice with this
  probe): hops of fetch and XHR POSTs (307 and 308) answered synchronously
  were stopped (0 of 50 arrived each time); answered a `setTimeout(0)` later,
  18 to 20 of 20 arrived, and 500 ms later all of them. So main decides every
  hop at once (`redirectHop`), navigations too.
- **The gate.** A request with an external effect leaves only for the URL main
  released (a held one approved, one sent at once in Auto mode, an approved
  one's hop within its site).
  `onBeforeSendHeaders`, where Chromium waits before sending, cancels anything
  else; in the probe, hops answered 500 ms late in `onBeforeRequest` were all
  stopped there (0 of 10 arrived, three times).
- **Bursts and follow-ups.** One input often sends several requests: a PUT and
  a DELETE at once, a second POST moments later. In Auto mode each goes as it
  comes, and after the first one main let go the reply waits for the answers
  and the rest of the burst, until none is under way for 150 ms and none came
  for 200 ms, at most 3 s, then for the page to settle. `sent` is read as the
  reply is built, and the action ends in that same turn: a request the page
  sends after it is cancelled as `sent while no agent action was running`,
  never sent and left out of `sent`. Measured with the bridge on 2026-10-02:
  a second POST 150 ms after one answered at once was missing from 2 of 8
  replies (they came after about 170 ms, the POST went out during the
  snapshot) before; after the change it was listed in 12 of 12, the reply
  coming after about 540 ms, and with the second POST swept from 100 to
  800 ms after the first (38 tries, 24 of them within 35 ms of the reply) it
  was either listed and arrived once, or cancelled and never arrived. In Ask
  mode, after the first held one the reply waits until none came for 200 ms,
  at most 1 s after the first, so they are asked about in one round. One the
  page sends later, while the user decides, is held with them and asked
  about in the next round: a decision cancels only what a reply showed the
  server.
- **A held page form keeps the page loading**, and Electron runs no
  isolated-world script until loading stops (measured: the call waits for
  `did-stop-loading`). So the reply that carries `held` has no page; the reply
  after the decision has one.
- **Secrets.** Main remembers, for the session only, a value typed into a
  password field or into one the server calls secret (card, CVV, PIN,
  one-time code: `secret: true` on `type`), and the values of password and
  `autocomplete` secret fields in the page, its open shadow roots and
  same-origin frames whenever the agent clicks, types or presses; on a key, also
  those of the document the focus is in behind a closed shadow root or a frame,
  and the focused field's own (see Where a key goes). A request with an
  external effect, or any request's URL, to an external site that holds one of
  them (4 characters or more) as typed, form-encoded, URI-encoded,
  JSON-escaped or in base64 is refused. Headers are never searched, and a
  WebSocket message is no request at all (see What this is not). Typing a
  secret on an external site is refused before anything is typed.

The server's side (`interact` and `settleHeld` in `lib/integrations/browserTool.ts`):

- **Auto mode.** `decideRequest` allows what the agent's action causes, with or
  without a run, so the server sends `allowRequests: true` with the `click`,
  `type` or `press` (and with a `decide` that continues one). Nothing is held
  and nobody is asked; the reply's `sent` is reported as such, without "after
  the user's approval". Only after the user declined a request in this run
  (possible only in Ask mode, before a switch) does Auto mode let main hold
  again, so that the decline is never overridden: `decideRequest` cancels the
  declined request unasked and lets the rest go.
- **Ask mode**, for each held batch:

1. It holds the session (`hold`): no idle close and no decision time while the
   user decides, however long that takes. The run's time budget pauses too.
2. For each address in the batch (method, origin and path; the card counts the
   requests to it and says whether their queries or bodies differ, from main's
   digests), `decideRequest` in `lib/integrations/browserPolicy.ts`: one the user declined
   in this run, from the same control, is cancelled again without asking;
   without a run nobody can answer, so it is cancelled; otherwise the user is
   asked once for all of them.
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

`lib/integrations/browserTool.ts` turns the bridge into one model tool. It checks the
arguments, resolves targets, applies the approval rules, asks the user where
they say so and formats each reply. It never formats in main and never acts
without main.

- **Availability.** The tool is in the catalog right after `fetch_page`
  (2,194 bytes of schema since 2026-11-11, when `steps` and `selector` came;
  1,433 bytes and about 478 estimated tokens before; one tool with an `action`
  enum). A first version repeated every field's bounds inside `steps` and took
  2,553 bytes: a 14,336-token window with an 8 KiB request then had 291 tokens
  left for its answer, under the 384 that `tests/head-memory-budget.test.mjs`
  holds. The schema is at that edge now, so the next field added to this tool
  has to take its bytes from somewhere. The schema is `lib/integrations/browserSchema.ts`, which imports nothing that
  reaches back to the catalog; `lib/tools/tools.ts` loads the runner on the first
  call, because `lib/integrations/browserTool.ts` reaches the local model modules and they
  reach the catalog (`lib/models/localWindowMinimum.ts`).
  `availableTools` offers it only when the bridge is version 1, so it is
  absent under `npm run dev`, `app:dev` and in node tests, and the catalog is
  the same there as before. Main installs the bridge before the server starts,
  so availability never changes within a process. A direct call without the
  bridge fails with "The built-in browser runs only inside the RTX SPARK AI
  desktop app…". Its own tool group, **Browser**, keeps the existing groups
  unchanged. The stage label is "Using the browser" with a globe icon.
- **Who may use it.** Every role: the owner, serial coding workers, and delegated consultants and
  specialists, who try pages without changing workspace files (`lib/team/workerPolicy.ts`). A bot's allow-list applies as for every tool, and a
  list with `run_command` includes it (see [Bots](#bots)).
- **Sessions.** The key is the run id, so handoffs inside a run share one
  session; without a run it is `conv:<conversationId>`. `lib/agent/execution.ts`
  closes the run's session when the run ends, however it ends (completed,
  failed, stopped), before it releases the workspace.
- **Arguments.** Each action names what it lacks: `click` needs `ref`, `type`
  needs `ref` and `text` (an empty text clears the field), `press` needs `key`,
  `wait` needs `text` or `ms`. Refs must look like `e3`; keys are parsed as main
  parses them. Targets go through `normalizeTarget` before anything reaches main.
  Thrown messages never carry a query string.
- **Naming an element.** `click`, `type` and `scroll` take `ref` from a
  snapshot, or `selector`: plain CSS that matches exactly one element, the rule
  a check's step follows (`electron/browser-acceptance-contract.js`,
  `cssSelectorProblem`). Main turns the selector into a ref first
  (`perform` in `electron/browser-sessions.js`, the page script's `locate`), so
  everything after that, the typing checks and the approval boundary included,
  works on refs as before. A selector that matches nothing, several elements or
  is not CSS comes back as the action's error. An element the page made in an
  earlier step has no ref the model has seen; a selector names it.
- **Several actions in one call.** A call is a list of actions, and a call with
  one `action` is the list of one. `steps` holds up to 12 actions, each with
  the fields a single action takes (`lib/integrations/browserSchema.ts` builds both from one
  list). In the catalog a step's fields carry their names and types only; what
  each means and its bounds are said once, on the call's own fields, and the
  runner holds every step to them with the validator every tool call goes
  through (`lib/harness/arguments.ts`). Every step is checked before any runs. They run in order through the
  same path as a single action, so policy, approvals and the log line
  (`browser.action`, with `step` and `of`) are per action. The sequence ends at
  the first step that fails, and at a step after which the model has to look
  first: text that did not appear, a request that went to an external site or
  was held back. `screenshot` and `close` can only be the last step. The reply
  is one: `steps` with a line per step, `notRun` when it ended early, and the
  last step's reply put into words against the page the model saw before the
  call (each action returns a finding; `render` words it once, `sequence` folds
  a call's findings into one). So three clicks report the net change of all
  three, and a call that loaded a page reports the whole page. A failed step's
  error says which step it was and that the steps before it ran. Measured on
  four ABYSS runs of 2026-11-10: 425 of 732 rounds were a single browser action
  (docs/reports/HARNESS-AUDIT-2026-11-11.md, D1). Everything that reads a
  recorded call asks `browserCallSteps` (`lib/integrations/browserTypes.ts`) what it did:
  the run's evidence, the worker's handback, learning, and the untrusted-content
  pause, which looks at every `open` of a call.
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
  - `open`, `snapshot` and any action that navigated: `url` (workspace files
    relative to the workspace, web pages as origin and path), `title`,
    `status`, `ms`, `page` and the buffers. `page` is one string without double
    quotes: a `viewport 1280x800 · scroll y/height` line, up to 40 element lines
    of at most 120 characters (in view first, then `(outside the viewport:)`),
    a `(+N more; scroll or use text to filter)` line, and `text:` with up to
    2,000 characters of visible text.
  - `click`, `type`, `press`, `scroll`, `wait` and `back` on the same page: a
    delta against the last reply: the new visible lines (`changed`), how many
    lines went (`removedLines`), and the new or changed elements, or for
    `scroll` the elements that came into view. A URL change counts as a
    navigation and returns the whole page.
  - Buffers: console errors as `source:line message` (identical ones once, with
    a count), failed and blocked requests, popups. Every reply shows what is new
    since the previous reply; a `snapshot` shows the current page's last 10
    errors and 5 failed and blocked requests. Main's notes (dialogs, a
    cancelled login, a crash) and the `file://` fidelity note go into `note`.
  - Passwords are shown as `(n characters hidden)` even if main sent a value.
  - The summary carries no timing, so the run's progress guard (which ignores
    `ms`) sees seven identical snapshots as no new evidence and stops the
    loop. The stage detail is the summary with the time after its first part,
    at most 120 characters.
- **Screenshots.** The PNG of the viewport is saved as
  `screenshots/browser-<first 10 hex of its SHA-256>.png`: the same picture is
  the same file and the same result. A different file already under that name
  is never overwritten; a longer name is used. The file opens in the side panel
  like a generated image. Its pixels go to the model, as WebP of at most 1,536
  pixels, only for `screenshot` and only when the speaking model takes images:
  the run asks `modelContext` once per model, unknown counts as yes, as for
  `view_image`, and an explicit no keeps them back with the reason in the
  reply. `open` and `snapshot` never attach pixels: every tool image is sent
  again in every later round. The result carries the file's `sha256` and
  `verified` (read back after writing), so the run receipt lists the
  screenshot among its file changes, once per picture, and its chip opens it.
- **Timeouts, Stop and Send now.** Main bounds every action (open 20 s, wait
  its `ms` plus 1 s, others 10 s). If main itself does not answer within that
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
- **Log.** One `browser.action` line per call: run id, action, scope, ms,
  navigated, counts of new errors, failed and blocked requests, and the
  outcome (`ok`, `error`, `refused`, `declined`, `stopped`, `failed`). No URL,
  no typed text, no page content. A call that throws (a refused target, bad
  arguments) also gets the run loop's `tool.failed` line, which for the
  browser, as for `run_command`, carries no `detail`: the message names the
  URL or file that was refused. The tool row keeps it for the model.

### Approvals in practice

`click`, `type` and `press` go through these steps:

1. For `type` and `press` only, main describes the target without acting
   (`phase: "inspect"`): element facts, the page URL and a fingerprint, or
   main's refusal (disabled, a line break into a one-line field, ...), which
   ends the action. For `press` the target is where the key really goes,
   behind a closed shadow root or in a frame too (Where a key goes).
   `classifyAction` and `decide` refuse writing a password, card number, PIN
   or one-time code on an external site before anything is typed, and a
   character typed where main could not look; on the user's own pages it runs
   (a dummy login), marked `secret` so main keeps the value from ever reaching
   an external site.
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
- **A decline is an answer, not a stop** (Ask mode; `decideApproval` stops the run only
  for other tools). The request is cancelled; the click or key itself already
  happened. The result is `{ declined: true, notSent: ["POST
  https://shop.example.com/order (declined by the user)"], error: "The user
  declined POST https://shop.example.com/order after clicking 'Place order';
  the page did not send it. Do not retry it; continue without it or ask the
  user." }`, with the page as it is now. The same request (method, origin and
  path) from the same control is not asked about again in that run: it is
  cancelled again, also after a switch to Auto mode. Another control that
  posts to the same endpoint asks. An allowed request asks again the next
  time.
- **Sent** requests are listed in `sent`, counted when one address got several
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
    more than one it says "2 POST requests", the request line adds "2 requests
    with different contents" (or "all the same", from main's digests of method,
    full URL and body), and declining "cancels them".
  - "Why this pauses: …" (`requestReason`: who sends what where, and what a
    consequential name such as "Place order" or "Odeslat" suggests), the page
    (origin and path) and the request (method, origin and path, never a
    query). Typed text is shown, at most 200 characters; a secret typed on the
    user's own page shows as `(n characters hidden)`.
  - The buttons are "Don't allow" and "Allow once". "Nothing has been sent
    yet" tells the user the request waits.
  - The site is shown as its host for https, and with its scheme otherwise.
- **Binding.** The approval is bound like every other one (`lib/tools/toolApprovals.ts`):
  a changed bot, model or connection before the decision invalidates it, stops
  the run, and the held request is cancelled.

## Live view

The review panel shows the agent's page while a run browses (spec B10). It is
view only: nothing in it clicks or types into the page, and taking over is out
of scope.

- **When it opens.** Every `open` of a run sends the stream event
  `{ type: "browser_view", conversationId, runId }`, nothing else. The chat
  shows the run's view through `showAutomaticReview`, as it shows file
  previews:
  - never while the user edits a file in the panel;
  - never again in a run whose panel the user closed (×,
    `closedPreviewRunId`);
  - the same view again changes nothing, so the panel does not remount.

  A file the run writes replaces the view, as a draft does, and the run's next
  `open` brings it back. The run's own browser screenshots do not replace it:
  the view already shows that page. Without a run nothing is sent.
  - The spec said the run's first `open`. Every `open` sends it, so the
    write-then-open loop of an HTML task returns to the page each time.
  - The event is not part of the conversation snapshot. A chat opened while
    its run browses (after a reload, or back from another chat) observes the
    run instead of streaming it. Its snapshot poll asks GET `/api/browser`
    with the run's id until the run's session is live, then shows the view
    once per opening of the chat, as the event would.
  - While the shown run has browsed and its view is not in the panel, the top
    bar has an "Agent browser" button that opens it again (an explicit open,
    like a file chip). This is the only way back after × during the run.
    (The UX design had this as a chip; spec B10 did not list it.)
- **What it shows** (`app/BrowserView.tsx`):
  - "Agent browser · View only" and the page title;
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
  - "Frames are not saved" and "End browser session". × closes the panel only;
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
- **Routes** (`lib/integrations/browserView.ts`; policies in `lib/security/httpPerimeter.ts`). They
  take the app session like every API, read the session the conversation used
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

  The spec's status had no `runId`, `errors` or `failedCount`, and its routes
  no `runId`. The panel needs the run for its key, and the badges need the
  lines and the second count.

## Agent guidance, bots and the capabilities line

Agents kept reaching for the agent-browser CLI skill and Edge or Chrome command
lines, and nothing told them the app had a faster path. The guidance below is
fixed text (`lib/integrations/browserGuidance.ts`), and none of it blocks anything: the
skill stays registered and enabled, and the command runs. There is no change to
`lib/prompt/prompts.ts` or to bot instructions.

- **The tool description** already says to use it instead of browser CLIs,
  browser skills or Edge/Chrome commands.
- **A note on browser skills.** In the prompt's list of enabled skills, every
  skill whose name or description says `browser`, `chrome`, `chromium`,
  `playwright`, `puppeteer`, `selenium` or `headless` carries `"note": "If you
  have the browser tool, use it to view, test and click pages instead of this
  skill, unless the user asks for this skill."` Only when the bridge exists, so
  `npm run dev` and node tests send exactly what they did. Availability never
  changes within a process and the text is fixed, so the prompt's head stays
  byte-identical for prompt caches. The wording holds for a bot whose list lacks
  the tool (the skill list is shared by all bots) and for a skill that only
  mentions a browser: it puts the tool in the skill's place for pages only.
- **The skill itself.** `skills/agent-browser/SKILL.md` says in its description
  and first paragraph to use it only when the user asks for agent-browser or
  their installed Chrome. The registry may point to another copy of the skill;
  the note covers that one.
- **One hint per run.** The first `run_command` in a run whose command line
  drives or opens a browser (`agent-browser`, Edge or Chrome with `--headless`,
  `--screenshot` or `--dump-dom`, Playwright, Puppeteer, Selenium, or an `.html`
  file or a browser opened with `Start-Process`, `start`, `Invoke-Item`, `ii`,
  `explorer` or `open`) gets a `hint` field after the command's own fields: "The
  built-in browser tool does this in one call: browser
  {"action":"open","url":"<file>.html"} returns console errors, failed requests
  and a canvas check; use action screenshot for an image." Only when the speaker
  has the tool (`availableTools`), and once per run (keyed by the run's progress
  tracker), however the command ended. The command has already run when the
  hint is added (`lib/agent/runLoopDispatch.ts`). Each hint writes a `browser.hint`
  log line with the run id only, never the command line (it can carry
  credentials), so the log shows how often a model still reached for one.

### Bots

A bot's tool list is an allow-list; a bot without one sees every tool.

- **The rule.** A bot whose list has `run_command` could already drive any
  browser through the shell, as the agent-browser skill does, so it gets
  `browser` too: the faster channel for the same thing, whose requests to
  external sites always ask. A list without `run_command` is left as it is.
- **The bundled team.** `lib/team/defaultBots.ts` is generated from an export and not
  edited by hand; `bundledBots()` applies the rule when the team loads. Picaso
  and Einstein get the browser, Elon (no `run_command`) does not, and Spark and
  Mia, without a list, see it anyway. The presets the tests use have no lists.
- **Stored profiles.** `bots()` applies the rule once, at this version's first
  read of a profile, under the settings flag `bot_tools_browser_v1`, whose value
  lists the bots that got it (`[]` when none did, a fresh profile included). It
  only adds: no other field and no other list changes. The lists and the flag
  are written in one statement, so they land together, also inside the import
  transaction of `lib/team/botTransfer.ts`. From then on the lists are the user's: a
  bot the user takes the Browser group from keeps that choice. The log line
  `bots.migrated` counts the bots that got it.
- **Release notes.** The migration changes what Picaso, Einstein and every
  stored bot with `run_command` send in the desktop app: the tool's schema in
  every request (see [What it costs](#what-it-costs-on-small-windows)).

### Capabilities

`/api/capabilities` lists **Browser**: "built-in · private session" with the
bridge, "desktop app only" without (`ready` follows).

### What it costs on small windows

Measured on 2026-10-01 with `scripts/prefix-replay.mjs` (its scripted two-run
coding conversation: 14 requests by Spark, who sees every tool), once as node
runs it and once with a stand-in bridge preloaded, so that the catalog is the
desktop app's. These are replay figures, not live runs:

| | 16k window | 32k window |
|---|---|---|
| Tool catalog in every request | +1,434 bytes for cloud providers, +1,368 on llama.cpp (projected schema); the app budgets 478 estimated tokens for it on both | the same |
| Response limit (`max_tokens`) | 3,766 → 3,288 on the first request; 2,756 → 2,597 once history is compacted | 478 to 531 lower on every request below the 16,384 ceiling, e.g. 12,087 → 11,609 |
| History kept by each compaction step | 5,514 → 5,195 estimated tokens; still 10 steps | budget 16,462 → 16,118; still 1 step |
| Prompt re-processed over the conversation | 60.4 → 59.2 KB on llama.cpp (less history), reuse 94% → 95% | 78.6 → 80.1 KB, reuse 93% |
| Runs | all completed | all completed |

- So a bot that sees the tool gives about 3% of a 16k window to its schema:
  two thirds from the history it keeps and one third from its response limit
  once compaction runs, all from the response limit before that. Spark and
  Mia have paid this since the tool came (B4); the bot migration adds Picaso,
  Einstein and stored bots with `run_command`.
- The note adds 136 bytes (about 46 estimated tokens) to the head per enabled
  browser-like skill, in the desktop app only. The agent-browser skill's
  longer description adds 109 bytes (about 37) wherever it is enabled. The hint
  adds 207 bytes, once per run, after a browser-like command only.
- Without a bridge the replay's figures did not change: the default, 16k and
  32k runs match the previous commit's, except for the ±1-token differences in
  compaction sizes that two runs of the same commit also show.

Measured again on the merge into main (2026-10-02, the same replay, llama.cpp
rendering unless named; main's speed work had changed the 16k figures):

| | 16k window | 32k window |
|---|---|---|
| Tool catalog in every request | 20.0 → 21.4 KB on llama.cpp, 20.8 → 22.2 KB for cloud providers (the same schema bytes as above) | the same |
| Response limit (`max_tokens`) | 3,770 → 3,292 on the first request; 2,757–3,224 → mostly 2,597 once history is compacted | 478 to 530 lower below the 16,384 ceiling, e.g. 12,093 → 11,615 |
| Compaction | 7 → 10 steps; each keeps about 4,900–5,150 instead of 5,050–5,330 estimated tokens | unchanged: 1 step (#7, 15,755 → 8,346) |
| Prompt re-processed over the conversation | 51.1 → 52.8 KB on llama.cpp, 59.1 → 60.9 KB for cloud, reuse 96% and 95% both ways | 76.8 → 78.0 KB on llama.cpp, reuse 93% |
| All prompts together | 485.4 → 497.0 KB on llama.cpp | 662.6 → 681.8 KB |
| Runs | all completed | all completed |

- Main had brought the 16k replay down from 10 compaction steps to 7; a bot
  that sees the browser is back at 10, since the schema takes the room that
  history had. Without a bridge (node, `npm run dev`) the merge's replay is
  byte-identical to main's at the default windows, 16k and 32k (both trees
  extracted to paths of equal length: the workspace path is in the prompt).
- The local window floor (`minimumLocalWindow`, 16,000) leaves the schema
  out on purpose (`lib/models/localWindowMinimum.ts`), so a 16,384-token window still
  saves; the replay above is what such a window gives a bot with the tool.

## Request policy

The same code decides in main (`browserRequestAllowed`) and on the server
(`normalizeTarget`, `scopeOf`); `tests/browser-electron-policy.test.mjs` pins it.

| Request | Decision |
|---|---|
| `file://` inside the workspace, after junctions and symlinks | Allowed: the page, frames, subresources (up to 64 MiB; a folder only as the page) |
| `file://` outside the workspace, UNC, device names, NTFS streams | Blocked (`outside workspace`, `UNC path`, `invalid path`) |
| http(s) and ws(s) to public hosts | Allowed |
| The app origin; every model connection except a cloud API (https on a public host name with an API key), named by address or by host name (`dgx-spark`, `gpu.local`); and the model servers the app knows without a connection: the llama-server it started, while it runs (`LLAMA_PORT`), Ollama's port on this computer (`127.0.0.1:11434`) and every Ollama server LAN discovery found (`knownModelServers` in `lib/integrations/browserTool.ts`) | Blocked for its host and port in every scheme, and on every loopback name for a loopback port (`app or model server`) |
| Loopback (127/8, 0/8, ::1, localhost, *.localhost) or private (10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10) from an external page or redirect hop | Blocked (`private-network`); a LAN page may still load from its own host |
| URLs with a user name or password | Blocked |
| Page-level `data:`, `javascript:`, `chrome:`, `devtools:`, `view-source:`, `about:` other than blank | Blocked; `data:` and `blob:` below the page are allowed |

- **Scope** comes from the page's URL: `workspace` is a file inside the root,
  `loopback` is a loopback host, and `external` is everything else, private LAN
  addresses included.
- **Who asked.** A request is judged from its initiator. For a redirect, that is
  the previous hop, so an external site that redirects to `127.0.0.1` is refused
  even when the server itself opened it.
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

The HTML verifier (`verify_task`) uses a stricter rule from the same module; see
[HTTP-PERIMETER.md](HTTP-PERIMETER.md).

## What runs, what asks, what is refused

The owner's decision of 2026-10-01: in Auto mode the browser does not ask; Ask
mode asks as before. Everything else is the same in both modes. A screened
request is one that can change something on an external site (see [Requests
that leave for external sites](#requests-that-leave-for-external-sites)).

| What | Auto mode | Ask mode |
|---|---|---|
| Reading, following links, scrolling, waiting, screenshots; clicking, typing and keys that send nothing with an external effect, on any page | Runs | Runs |
| A screened request the agent's click, typing or key caused (in Ask mode also one the page sent while its requests waited for the user), from any page (the user's own pages included) | Sent at once, unasked; the reply lists it in `sent` | Asks every time (one card per address in a batch, counting the requests); declined, it is cancelled, and the same request from the same control is not asked about again in the run, not even after a switch to Auto mode |
| A screened request that carries a password typed into this browser or held in a page's password field | Refused outright | Refused outright |
| A redirect that would carry a request with an external effect on to an external site, except an approved (or in Auto mode, sent) one within its own site | Refused at once; the reply says it was not sent there | Refused at once, never asked |
| A screened request the page sends while no action runs and nothing waits (analytics, autosave), a beacon or report, one left undecided | Cancelled and counted | Cancelled and counted, never asked |
| Typing a password, card number, CVV, IBAN, PIN, one-time code or rodné číslo on an external site, with `type` or key by key with `press` (behind a closed shadow root or in a frame too), and a character typed where main cannot look | Refused before anything is typed: "login and payment on external sites are out of scope; this browser has no accounts" | The same |
| Loopback and private addresses from an external page, the app origin and model servers, files outside the workspace | Blocked (Request policy) | Blocked |
| File and colour inputs, downloads, clipboard shortcuts, a key main does not press | Refused | Refused |

In Ask mode without a run nobody can answer, so a held request is cancelled and
the reply says why; Auto mode needs nobody to answer. A Jev judgment may only
escalate; it never authorizes anything.

`classifyAction` in `lib/integrations/browserPolicy.ts` still names what an action amounts
to, but only to word the approval card and to refuse secret typing (`decide`):

- **read:** open, snapshot, scroll, wait, screenshot, back, close; following a
  link to another document; Enter in a GET form (as the button Enter clicks
  sends it: a GET search whose button posts is a POST form).
- **input:** clicking into a text field; typing into an ordinary field, with
  `type` or key by key with `press`; choosing an option. A control stays a
  control when the page makes it editable (a `contenteditable` button or
  `role=button`, a control inside an editable region or a `designMode` page,
  an editable span inside a submit button).
- **interact:** clicking a control; Enter outside a form; Space on a control;
  a character typed outside a field.
- **submit:** a POST form or one with a password field, by a click on its
  submit button or by Enter in any field it submits from; a control or a link
  named with a consequential verb, English or Czech (buy, order, pay, send,
  post, delete, confirm, subscribe, book, sign up, accept, save changes,
  koupit, objednat, zaplatit, odeslat, smazat, potvrdit, přihlásit,
  registrovat, rezervovat, sdílet, uložit and the rest in the code); any click
  on a checkout, cart, payment, billing or account-deletion page.
- **credential:** writing into a password, card, CVV, IBAN, PIN,
  one-time-code, `cc-*` or rodné číslo field, with `type` or key by key (the
  field main found behind a closed shadow root or in a frame too); a character
  typed into a frame or closed component main could not look into.
- **blocked:** file and colour inputs, downloads, clipboard shortcuts, a key
  main does not press.

Keys are classified as main presses them: a carriage return or a line feed is
Enter. `decide` fails closed: a page that is neither the user's own nor a
website (`scopeOf` returns `blocked` for a file outside the workspace or one
that is gone) and an unknown class are refused. `tests/browser-policy.test.mjs`
pins the classes and both decisions.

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
  account, sign-in or cookie, so a site sees an anonymous visitor; passwords
  never leave; an external page reaches no loopback or LAN address, the app or
  a model server; downloads and uploads are refused. A user who wants to
  confirm each such request uses Ask mode.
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
- **Secrets are found by value, in what is held.** A typed password in the
  body or URL of a request with an external effect, and in the URL of any
  request, as typed or in the usual encodings, is found; one the page hashes or
  encrypts first, or sends in a streamed body, is not, and such a request is
  treated like any other (asked about in Ask mode, sent in Auto mode). Headers are not searched, and a
  GET or a WebSocket message is not held: a page script on the user's own page
  can send a typed password to an external site in a GET's header or over a
  WebSocket unasked (measured: both arrived). On an external site the password
  is never typed in the first place.
- **Implicit submission follows Chromium as measured.** What Enter sends is
  modelled on Electron 44 on Windows (see What Enter sends); it only words the
  card now.
- **New windows follow the agent's input, not the element.** A window opened
  while the agent's click, key or typing is under way loads in the page. A
  page that opens one from a timer during that moment gets it followed too, as
  if it had navigated itself; the request policy still applies.
- **Intranet pages are external.** An intranet name such as `wiki` is
  `external`: reading and clicking there run, and what it sends with a method
  other than GET asks in Ask mode and goes in Auto mode. The page gets no sign-in from this browser.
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
  any other request. A frame in another process (a cross-site one) takes even less
  offscreen: measured in `ui-browser`, the agent's click on it gave the frame
  the focus but not the field under the click, and a key pressed after the
  frame's own script had focused its field did not reach the field. Main still
  follows the focus there, so the classes see the field.
- **Screenshots cost context.** Every attached screenshot is sent again in each
  later round of the run (about 4,096 estimated tokens each, `lib/prompt/assembly.ts`).
  Only `screenshot` attaches pixels; on a small window, `snapshot` and the
  canvas figures are the cheaper evidence.
- **Platforms.** Offscreen rendering, capture and trusted input were measured
  only on this machine, an NVIDIA RTX Spark N1X laptop (Windows on ARM, arm64;
  Electron 44.4.1). x64 and macOS are unverified.

## Validation

- **Unit tests.**
  - `tests/browser-electron-policy.test.mjs`: containment (junction, UNC, streams,
    devices), host kinds, blocked origins (LAN names in every scheme), both
    request rules, the document sandbox header, the `verify_task` detail, key
    events (a carriage return or line feed pressed as Enter, invisible
    characters refused), main's refusals of click, type and press (a line break
    into a single-line field), canvas statistics, fingerprints, and the idle
    close with its hold (fake timers), which requests are held (every method
    but GET, HEAD and OPTIONS to an external host, never loopback, files,
    `blob:` or `data:`), how main names what sent them, a typed password
    found in a body or URL in every usual encoding, the reason a redirect is
    not followed, request digests, and the DevTools scripts that follow the
    focus.
  - `tests/browser-policy.test.mjs`: target normalization, blocked model
    connections and the model servers the app knows without one (the local
    llama-server's port, Ollama here and on the LAN, every loopback name),
    classes including the Czech verbs, consequential links, keys typed into
    secret fields (behind a closed shadow root or in a frame, and a character
    where main could not look), keys classified as main presses them, colour inputs, clicks
    into text fields and into controls a page made editable, Enter in any field
    and through the form's default button, `decide` (only secret typing on an
    external site and blocked actions are refused, and it fails closed),
    `decideRequest` and the card's `requestReason`.
  - `tests/browser-tool.test.mjs`, against a fake bridge
    (`tests/fakeBrowser.mjs`) that keeps sessions, sequence numbers and
    fingerprints like main:
    - no bridge, no tool;
    - refused targets never reach the bridge;
    - per-action argument errors;
    - replies, deltas and navigations, errors once and per page;
    - the 6 KB cap with viewport-first elements, no double quotes and no
      password; control characters and lone surrogates cleaned; the last
      resort when even the smallest caps do not fit;
    - one session per run, closed on completed, failed and stopped runs;
    - content-addressed screenshots in the side panel, the vision gate, and
      the screenshot in the run receipt once per picture;
    - the progress and loop guards;
    - Stop and a bridge that stops answering; "Send now" through
      `lib/agent/steering.ts` keeps the session, Stop closes it;
    - log lines without URLs or typed text, including `tool.failed` for a
      refused target dispatched by the run loop;
    - every model server the app knows refused before the bridge and blocked in
      the session; the llama-server's port (8080 by default) opens while no
      local model runs and no connection names it.
  - `tests/approvals-browser.test.mjs`: requests the agent's actions cause,
    through `executeTool` and the approvals API, against the fake bridge, which
    applies main's request rules through the same code:
    - Auto mode: an order, a script's POST after a plain click, every bypass
      below, the user's own page's form to an external site, and a PUT and a
      DELETE from one click each go exactly once without a card, also outside
      a run; the server sends `allowRequests`, main holds nothing and
      is never asked to `decide`; the reply lists them in `sent` (counted per
      address) and the summary does not say "after the user's approval";
    - in both modes, an action that runs past its time limit after its
      request went (a click in Auto mode, the decision in Ask mode): the
      result lists it in `sent`, never as lost, and its error begins "Already
      sent after clicking 'Pay now': ... Do not repeat the action."; it was
      sent once;
    - in both modes, "Send now" while that action still waits for the answer
      (the click in Auto mode, the decision in Ask mode): the interrupted
      result begins the same way, ends with the interruption's text, and the
      session stays; it was sent once;
    - Ask mode: the preview on the card (request, action, reason, no query
      string, no mode); nothing sent before the decision; a decline that
      cancels, continues the run and is not asked again, nor sent after a
      switch to Auto mode; an approval sent exactly once; a changed model
      before the decision sends nothing and stops the run;
    - in both modes reading, typing and controls that send nothing never ask,
      and a beacon is cancelled and counted; in Ask mode a script's POST after
      a plain click asks;
    - every bypass verify4 found, with the facts main reported for it: a
      contenteditable submit button, a contenteditable `role=button` whose
      script posts, an editable span inside a submit button, a carriage return
      (alone, with Shift, after typing), Enter on a checkbox or a radio button,
      a date or a range typed with Enter, a GET search whose default button
      posts, Enter in a same-origin frame or a closed shadow root, a label for
      a submit button: in Ask mode each asks before the POST leaves;
    - in Ask mode the user's own page asks before its form leaves for an
      external site; its own server does not;
    - in both modes a password typed on the user's own page, sent in a form or
      by a script in base64, and one a page holds, are refused without asking;
      typing one on an external site is refused before anything is typed;
    - in both modes requests the page sends by itself are cancelled and
      counted, and one left undecided is cancelled at the next action;
    - Ask mode: an approval after main's idle close (the fake runs it on
      demand) is still sent, and one whose request the page gave up, or whose
      session closed, sends nothing and says so;
    - Ask mode: Stop or "Send now" while the user decides cancels what is held;
    - Ask mode: without a run a held request is cancelled; requests to one
      address are asked once, and the card counts them and says whether they
      differ; a page that keeps posting is cut off after five rounds with a
      final decision;
    - the log records declined and refused outcomes, never a URL or body;
    - B2n verification, in both modes: a redirect on to an external site (the
      user's own server relaying a POST, an approved or sent POST sent on to
      another site) is refused at once and the reply says nothing was sent
      there, while an approved or sent one's hop within its site goes; a key
      typed into a password or card field behind a closed shadow root or in a
      frame, and a character typed where main could not look, is refused on an
      external site and runs on the user's own page. In Ask mode a PUT and a
      DELETE from one click are both asked, in one decision, and a POST the
      page sends while the user decides is asked in the next round, never
      cancelled as the page's own.
  - `tests/chat-turns.test.mjs`: a finished run opens its own document in the
    review panel, never the screenshot it took last.
  - The live view:
    - `tests/browser-electron-policy.test.mjs` (fake timers): main's frame
      lease keeps nothing without a poll, encodes at most one frame per
      250 ms and never loses the last paint of a burst, keeps the frame
      before a paint that does not encode, drops it 3 s after the last poll,
      numbers frames across sessions and leaves no timer after a close;
    - `tests/browser-view.test.mjs`, against the fake bridge and the routes
      themselves: each `open` of a run sends `browser_view` (none without a
      run); the status reports page, scope, title, line and the current page's
      errors, never a query or typed text, and "Waiting for your approval"
      while a card waits; End browser session ends it (JSON only, `close`
      only), the agent's next action is told, a waiting card is declined and
      nothing is sent, and a new `open` brings the view back; frames are 204
      until main keeps one, then `image/jpeg`, `no-store` and only newer ones;
      with a `runId`, another run's status, frame and End see nothing of this
      run's session, and a run's view stays ended when a later run of the chat
      browses; a run whose view polls frames sends none to the model and
      stores none;
    - `tests/chat-view.test.mjs`: the view opens once per run, not after the
      user closed it, stays for the run's own screenshots and gives way to a
      file the run writes;
    - `tests/http-perimeter.test.mjs`: both routes need the session and the
      same origin, POST is JSON only, frames are read-only.
  - `tests/browser-guidance.test.mjs` (agent guidance, bots, capabilities):
    - the repository's agent-browser skill and a Playwright one carry the note,
      a plain skill does not, only with a bridge; the skill list and the
      prompt's head are byte-identical across calls and differ from the
      bridgeless ones by the note alone;
    - through the run loop's dispatcher, with real commands that only print
      themselves: the first browser-like command of a run carries the hint
      after its own fields and ran (exit 0, its output), a second one in the
      same run and an ordinary one carry none, a new run gets it again, and
      each hint's log line holds the run id only; no hint without a bridge or
      for a bot whose list lacks the browser;
    - the bundled team: Picaso and Einstein get the browser, Elon does not,
      Spark and Mia keep no list, the generated file is unchanged, and the
      catalog still needs the bridge;
    - a stored profile: only lists with `run_command` get it, nothing else
      changes, the flag names them, a second read changes nothing, and a list
      the user saves without it keeps it out; a fresh profile is marked on its
      first read; inside a caller's transaction the migration rolls back with
      it and runs again on the next read;
    - `/api/capabilities` with and without the bridge.
- **`scripts/ui-browser.mjs`** runs against the actual `electron/main.js` and the
  built standalone server. It uses an isolated profile and workspace, loopback
  fixtures only, and fixture CDN and external host names mapped to loopback with
  `--host-resolver-rules`. It covers:
  - refs, typing with Enter, options, a masked password, clicks, inspect and
    fingerprints, and inspect refusing a button under a cookie banner and a
    disabled one;
  - controls a page made editable: main's facts (`editingHost`, `inControl`,
    the form of the submit button around an editable span) through the
    server's classes, and a click on that span sending the form;
  - requests held at the network, on an external order form, a GET search
    whose button posts and the user's own contact form and draft: a carriage
    return and Shift with one in a text field, "3" typed with one, Enter on a
    checkbox and a radio button, a date, a range and a list box typed with
    Enter, the search, and both of the user's forms. Each POST comes back as
    `held` with no page and nothing reaches the site before `decide`;
    approved, exactly that post arrives, declined, nothing does and the page
    stays (no error page). A line feed typed into the field is refused, and
    Enter on a drop-down select sends nothing on Windows;
  - verify4's bypasses on one external page, through the real bridge: a
    contenteditable submit button, a label for a submit button, a
    contenteditable `role=button` whose script posts, Enter in a same-origin
    frame (held as a frame's form), a carriage return in a closed shadow root,
    a script's POST after a plain click; each held, the approved ones arriving
    once and the declined ones never. A beacon after a click and the page's
    own POST on load are cancelled and counted; a fetch the page gives up
    while held is gone at the decision; one left undecided is cancelled at the
    next action;
  - B2n verification, through the real bridge: the user's own server
    answering a fetch, an XHR and a form with 307 or 308 to an external site
    (three rounds each): never held, refused with the reply saying where it
    led, the page kept, nothing arriving there; the page's own such POST on
    load counted; an approved external POST its server sends on to another
    site sent once, its hop never; one sent on within its own site arriving;
    a PUT and a DELETE from one click held together, two POSTs 150 ms apart in
    one batch with different digests, and a POST 1.5 s after the click, while
    the decision waited 2 s, carried into that decision's reply; password
    fields behind a closed shadow root, in a same-origin frame and in a
    cross-site frame (focused by the agent's click) found by main and refused
    by the server's classes on an external site; on the user's own page a
    dummy password typed key by key into the closed root never leaves with
    its form;
  - passwords: one typed into the user's own login page and sent to an
    external form service, and one a page holds that its script sends, both
    refused outright, nothing asked and nothing arriving;
  - Auto mode's `allowRequests`, through the real bridge: a script's POST, a
    label for a submit button and Enter in a same-origin frame each sent at
    once and listed in `sent`, nothing held, each arriving once; a POST whose
    answer takes 700 ms and the POST that answer starts both sent, the reply
    showing the page after them; a PUT and a DELETE from one click sent with
    it; two POSTs 150 ms apart, the first answered at once, both listed in five
    tries in a row, and what reached the server exactly what the reply listed;
    still refused or cancelled as in
    Ask mode: a beacon, the page's own POST on load, a password typed on the
    user's own login page or held by a page, a redirect on to another site
    (one within the site goes on), and an external page's POST to loopback
    (private-network, the receiver stays at 0); an order whose answer takes
    12 s: the click times out at 10 s with the order in `sent` and the page
    still loading it, the next snapshot shows the answer, and the order
    arrived once; in Ask mode the decision that sends one with a 4 s answer
    times out at 2 s with `decided: sent`, and the snapshot shows the answer;
  - a page's service worker on a mapped external host that posts every 20 ms
    to that host and to the loopback receiver: while the session lives its
    POSTs are cancelled as the page's own and blocked as private-network;
    during and 3 s after the session's close nothing arrives at either;
  - a held request kept 32 s while the session is held (past the action's
    30 s ceiling and main's 30 s decision time) arrives exactly once when
    approved; one in a session nobody holds is cancelled after 30 s; one whose
    session closes while the user decides goes nowhere;
  - the file chooser, `alert`, `mailto:`, `print` and clipboard shortcuts;
  - new windows: a page's own popup refused and recorded without its query; a
    `target=_blank` link, `window.open` in a click handler and a form sent to a
    new tab followed in the page with the full URL (the post arrives once); an
    external page's new tab to loopback refused as private-network;
  - a stale ref, back, a WebGL page importing `three` from the mapped CDN (drawn
    and animating), a screenshot, console source and line;
  - outside files and a junction, the app origin, private-network requests and
    redirects, and an external frame's sandboxed, `data:` and worker requests
    on a workspace page (the loopback receiver stays at 0);
  - guards in frames of other processes: a cross-site iframe, a frame inside it,
    a sandboxed `srcdoc` frame and a `data:` frame all have the replaced
    `print`, read-only (from its source text and descriptor, never called).
    Recorded from the session's own DevTools traffic, each frame target
    acknowledged the file-chooser interception, the guard script, WebAuthn and
    auto-attach before it was let go. The sandboxed frame's `confirm()` is
    refused by the document sandbox;
  - colour inputs: the agent's click, Space, Enter and type with a key are
    refused, the page's own activation is cancelled (without a user gesture,
    so nothing could open), and type sets the value;
  - a passkey request on a localhost page served by a virtual authenticator,
    added through the session's own DevTools client, which answers only when
    the guard enabled the virtual environment;
  - an intranet name mapped to a fixture that asks for NTLM: status 401, the
    login cancelled, no `Authorization` header; and the client-certificate
    handler answering a synthetic request with no certificate;
  - scroll, wait, the fidelity flag, an interrupt during wait that keeps the
    page and its typed value, Stop during wait, a hung page, the session limit
    (a held session stays while another makes room), two opens on one key at
    once, and the folder picker's parent;
  - closing the main window with a live session while a hidden helper window
    keeps the app alive (sessions gone, a later `open` refused, exit 0 once the
    helper goes), and quitting with a live session (exit 0).
- **`scripts/ui-agent-browser.mjs`** runs the tool through the actual app with
  a scripted mock model, loopback fixtures and an "external" shop mapped with
  `--host-resolver-rules`. It covers:
  - on a loopback app in Auto mode: open, type with Enter, click, a filtered
    snapshot, a screenshot, a `target=_blank` link with a query and a page with
    a console error and a missing image;
  - the model receives the delta "Saved: Spark check", the new tab's page
    (the site got the query once, the reply shows none) and the error with its
    source and line;
  - seven "Using the browser" stages with their details;
  - the screenshot as image evidence and in the receipt ("2 file changes"
    with the run's notes; its chip opens it in the side panel); at the run's
    end the panel shows the run's own notes, not the screenshot it took last;
  - no browser window after the run;
  - the live view, through a run whose model waits while each state is
    checked: the run's `open` shows it with the address, the "Localhost"
    badge, the line and a decoded 960×600 frame of the page; main encodes at
    most 4 frames a second of the animating page; behind settings the panel
    asks for no frame; the line shows "Waiting 4.0 s…" during a `wait`; on a
    broken page the error badge lists the error with source and line and a
    failed request is counted; an external page shows its badge and address
    without a query; End browser session removes the window at once while the
    run goes on, the agent's next action is told, and its next `open` brings
    the view back; after × the run's next `open` leaves the panel closed, no
    frame is asked for, and main keeps none 3.5 s later; the top bar's "Agent
    browser" opens it again with a frame main painted for the new lease; in
    another chat and back, the observed run shows its view by itself; no JPEG
    reached the model or a file. Captures in light and dark;
  - "Send now" during a browser `wait`: the row says it was interrupted, and
    the next round's snapshot finds the same page with the typed value;
  - in Auto mode, verify4's bypasses on an external page through the run: a
    label for a submit button, Enter in a same-origin frame, a carriage return
    in a closed shadow root, Enter in an order form's field, a script's POST
    after a plain click and one click's two POSTs to one address each go once
    with no approval card ever shown (a DOM observer counts any), the results
    list them in `sent` without "approval", and the receipt's stage names
    them;
  - in Ask mode, the same bypasses each show the card ("Allow this browser
    request?") before anything leaves, with the field behind the frame and the
    closed shadow root named on it; the four declined never arrive, the
    allowed one arrives once; one click's two different POSTs to one address
    show one card that counts them;
  - in Ask mode on the shop: the card with Allow once and Don't allow (light
    and dark, surviving a reload), a decline the run continues from, controls
    that send nothing running without a card, and the allowed order sent
    exactly once while the declined one never reached the server;
  - the guidance, bots and capabilities line on a profile seeded as an older
    version stored it: Forge, whose list has `run_command`, has the browser
    at the first start (`/api/bots`, and its Browser group ticked in Bot
    settings) while Scout's list is unchanged; `/api/capabilities` says
    "built-in · private session"; with the repository's agent-browser skill
    and a plain one added through the integrations API, the head the model
    receives notes the browser skill only, and of two browser-like command
    lines in one Auto-mode run the first result carries the hint while both
    run and end done.
- **`scripts/browser-hold-probe.mjs`**, a bare Electron probe of the
  `webRequest` mechanics the boundary rests on (loopback only; run it with
  `node_modules/electron/dist/electron.exe`, `HOLD_MS` shortens the hold): a
  form and a fetch POST held 11 minutes in `onBeforeRequest` arrive once when
  released, and a script's redirect hop is stopped by a synchronous answer or
  in `onBeforeSendHeaders`, not by a late answer in `onBeforeRequest`.
- **Integrated sign-in, measured** with a standalone Electron probe and an
  NTLM fixture that refuses any `Authorization` header, recording only its
  scheme. Without an allowlist, the dotless intranet name received `NTLM` with no
  `login` event. With the app's allowlist, it received nothing and `login`
  fired.
- **Window selection in UI scripts.** Select the app window by
  `!webContents.isOffscreen()`, never `getAllWindows()[0]`. With a live session,
  the first window was the offscreen one.
- **Local measurements** on this shared, loaded machine (an NVIDIA RTX Spark
  N1X laptop, Windows on ARM) on 2026-09-30 and 2026-10-01. These are not
  claims about other hardware:

  | Action | Time |
  |---|---|
  | open of a file fixture, including window creation | 256–387 ms |
  | snapshot | 1–3 ms |
  | screenshot | 16–35 ms |
  | open of the WebGL page, including the 300 ms canvas check | 531–552 ms |
  | open of an external page with three frames in other processes, each held until guarded | 344–1,389 ms |

  The last row has two modes, about 0.35–0.4 s and about 1.1–1.4 s. The slow
  one came up just as often with frame attachment switched off (a bare DevTools
  probe: 1,115–1,125 ms against 137–145 ms either way), so it is process
  start-up on this machine, not the guard. Sending a frame's guard commands
  together or one by one made no measurable difference.

  Through the tool, in `ui-agent-browser` on 2026-10-01 (two runs, the same
  loaded machine), main's `ms` per action:

  | Action | Time |
  |---|---|
  | open of the loopback app, the first in a run (session start, canvas check) | 596–610 ms |
  | type with Enter, click | 164–172 ms |
  | snapshot of a page with a canvas (two captures 300 ms apart) | 330–343 ms |
  | screenshot | 34–44 ms |
  | open of a second page in the same session | 185–189 ms |
