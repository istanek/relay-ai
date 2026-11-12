# Built-in browser: validation log and measurements, 2026-09-30 to 2026-10-02

Moved from [docs/BROWSER.md](../BROWSER.md) on 2026-11-12, text unchanged; that document now describes only what the
built-in browser does.

This report holds what was a record of particular days: the status of the work on 2026-10-02, the validation log
(tests, UI scripts and probes with what each covered), the replay measurements of what the tool costs on small
context windows, and the passages of the design text that carried dated measurements or history. Only the targets of
links that pointed inside the old document were changed: they now point to the living document. File paths are the
ones the text had on the day it was moved. Where this report and the living document disagree, the living document
and the code are current.

## Status on 2026-10-02

Status 2026-10-02, branch `feature/agent-browser`: steps B1–B10 of the browser
plan are in. That is the shared request policy (`electron/browser-policy.js`),
the HTML verifier built on it, the main-process sessions
(`electron/browser-sessions.js`, bridge `globalThis.__sparkChatBrowser`), the
server policy (`lib/integrations/browserPolicy.ts`), the model-facing `browser` tool
(`lib/integrations/browserTool.ts`), its wiring and its approval card, the agent guidance
(the skills note and the `run_command` hint), the bots' toolsets with their
one-time migration, the capabilities line (see [Agent guidance, bots and
the capabilities line](../BROWSER.md#agent-guidance-bots-and-the-capabilities-line)), and
the live view in the review panel (see [Live view](../BROWSER.md#live-view)). The optional
Jev escalation (B11) is not built.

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

## Measurements and history taken out of the design text

Each passage below stood in the section of `docs/BROWSER.md` named above it. The living document keeps the mechanism
each one explains and leaves out the figures, dates and earlier states.

### Introduction: how the approval boundary was decided, and why the browser exists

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
sites](../BROWSER.md#requests-that-leave-for-external-sites).

Why it exists: agents drove Chrome through the agent-browser CLI skill, which
starts PowerShell and an x64-emulated CLI for every step. One `| Out-String` on
open hung until the 120 s command timeout. The built-in browser runs on the
Chromium already inside Electron, with no child process.

### Sessions: closing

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

### Sessions: timeouts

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

### Input: first paint, wheel scrolls, where a key goes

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

### Input: what Enter sends

- **What Enter sends.** Chromium submits a form implicitly on Enter from any
  input that is not a button and from a list box
  (`HTMLFormElement::SubmitImplicitly`). It clicks a submit button of the form,
  so that button's `formmethod` and `formaction` apply. Main reports this for
  the field in `submits` and `form`, and the fingerprint covers it. The facts
  only word the approval card now: what is sent is held at the network. Measured
  in Electron 44 for every input type, a list box and a drop-down select, in
  nine form layouts (171 cases), all of them matching:

The three rules that followed this sentence are still in the living document, under "What Enter sends".

### Requests that leave for external sites: what was measured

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

### Live view: differences from the specification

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

  The spec's status had no `runId`, `errors` or `failedCount`, and its routes
  no `runId`. The panel needs the run for its key, and the badges need the
  lines and the second count.

### Bots: release notes

- **Release notes.** The migration changes what Picaso, Einstein and every
  stored bot with `run_command` send in the desktop app: the tool's schema in
  every request (see [What it costs](#what-it-costs-on-small-windows)).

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

### What runs, what asks, what is refused: the decision of 2026-10-01

The owner's decision of 2026-10-01: in Auto mode the browser does not ask; Ask
mode asks as before. Everything else is the same in both modes. A screened
request is one that can change something on an external site (see [Requests
that leave for external sites](../BROWSER.md#requests-that-leave-for-external-sites)).

### What this is not: platforms

- **Platforms.** Offscreen rendering, capture and trusted input were measured
  only on this machine, an NVIDIA RTX Spark N1X laptop (Windows on ARM, arm64;
  Electron 44.4.1). x64 and macOS are unverified.
