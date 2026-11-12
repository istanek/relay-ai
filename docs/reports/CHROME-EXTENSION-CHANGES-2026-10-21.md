# Relay Tab extension: changes in 0.3.2 and 0.3.5 to 0.3.8

Moved from [docs/CHROME-TAB-CONTROL.md](../CHROME-TAB-CONTROL.md) on 2026-11-12; that document now describes only how
pairing and tab control work.

This is the extension's changelog as that document carried it. The latest date the text names is 2026-10-21; the
entry for 0.3.8 names none. When the changelog was moved the document began "Extension 0.3.8 ships with Relay AI
2.3.0", and `extensions/relay-tab/manifest.json` still says 0.3.8.

The entries for 0.3.5, 0.3.6 and 0.3.7 each had a Czech summary followed by English notes. The English notes are
unchanged, apart from the language labels. The Czech summaries repeated them in plainer words and are not kept; what
only the Czech text said is given in English at the head of each entry, under "From the Czech summary". File paths
are the ones the text had on the day it was moved. Where this report and the living document disagree, the living
document and the code are current.

## Changes in 0.3.8

Forgetting a paired browser can overlap creation of a new pairing invitation.
If that restart closes the proof request's connection, the extension retries
the proof fetch once within the original two-second deadline. The server must
still authenticate its response before the extension sends a forgetting proof.
HTTP refusals and invalid proofs are not retried; the one-use forgetting request
is never replayed. Local pairing is removed even when Relay cannot confirm it,
and the existing unconfirmed-forgetting message remains available.

## Changes in 0.3.7 (2026-10-21 audit)

From the Czech summary:

- Why frames are scaled: on a high-DPI display a frame was over 2 MB, Relay rejected it as unreadable and paused
  sharing. With a frame that is too large even after scaling, sharing pauses and the tab stays connected.
- Versions 0.3.0 to 0.3.4 report no version. The notice beside the Chrome controls reads "Reload Relay Tab in
  chrome://extensions (expected X, running Y)". Replacing the files alone is not enough: Chrome runs the old code
  until **Reload**.
- A short gap in Chrome's frames no longer takes away the permission to control the tab. On 20 October sharing
  paused seven times in 50 seconds and the user had to enable control again seven times. A pause still drops the old
  image, so nothing is sent until Relay has read the page again. After a pause that cancelled an approved action the
  agent has to read the page again. **Stop control** can be used during a pause.
- **Forget pairing** in the extension reaches Relay only while Relay is waiting for a page read; otherwise the popup
  says that Relay did not confirm it. Relay has **Chrome > Forget paired browsers**, which forgets every paired
  browser on Relay's side. When no tab answers a page request, Relay no longer claims that the pairing is saved: it
  says whether the extension did not answer at all, or answered with a pairing Relay does not know (it was removed,
  or Chrome is paired with another Relay or Fixer), and that the browser has to be paired again.
- A blinking caret or a small spinner elsewhere in the window no longer cancels the approval of a single action.

The English notes:

- Capture: a frame whose longest side exceeds 1600 px is scaled whole (OffscreenCanvas in the
  worker; never clipped, so normalized coordinates keep their meaning). A frame still over 2 MB is
  not captured again within the same read; it is posted as `read_unavailable` with detail
  `capture:image_too_large`, so an older Relay pauses as before and this one logs
  `screen.sharing.paused` with reason `chrome_image_too_large`.
- Watcher: a probe that Relay did not answer at all (`tryAutomaticConnect` returns
  `unreachable: true`) doubles the next wait, 4 s then 8 s at most; any answer, including a
  refused proof or a live session, restores 2 s. About 10,800 instead of 43,000 refused loopback
  connections a day; a page request is still picked up within 8 s of its 40 s window.
- Outdated extension: `electron/main.js` reads the bundled `extensions/relay-tab/manifest.json`
  version (`bundledExtensionVersion`) and passes it to the bridge. Each new session compares the
  reported version numerically (no version counts as older). An older one logs
  `chrome.extension.outdated` `{ expected, running }`, and the page shows the Reload banner from
  the `relay-chrome-extension` event and from `/api/screen` capabilities (`chromeExtension`), so
  it stays visible after that tab disconnects. Reading and input are not refused; the banner only
  names the cause before old extension code can look like a new Relay bug.
- Read pauses keep the control grant (`lib/integrations/sharedScreen.ts`): `chrome_read_unavailable`,
  `chrome_capture_gap` and `chrome_image_too_large` drop the image, the observation and any
  post-input barrier, but not `share.control`. While paused, `control_shared_window` answers with
  the paused message without counting a stale attempt. The grant still ends with input in flight
  (`inputInFlight`, only around the bridge's `execute`; `busy` also spans the approval wait and the
  result frame read, and a pause there keeps the grant - the approved action is canceled by the
  `frameGeneration` check, not counted as `read_replaced`), a pause over 30 s (`screen.control.revoked` `pause_too_long`, checked on the next
  access), the fourth read pause each within two minutes of the last without a successful action,
  or any other pause reason. Native windows always lose control on a pause.
- Pairing truth: the bridge records, per automatic invitation, whether the extension asked for a
  proof (`invitation()`: `none`, `rejected` for a credential this Relay does not know, `accepted`),
  kept after the invitation ends. `lib/integrations/chromeAuto.ts` words a read that no tab answered from it
  (`no_contact`, `pairing_unknown` in `lib/integrations/chromeReadEnd.ts`), only for the invitation that request
  began (`chromeInvitationProof`). `/api/screen` `chromeForget` stops a Chrome share and calls
  `forgetBrowsers()` (trust store `forgetAll`, port kept). The extension's `forget()` reports
  `forget_unconfirmed` when `/forget` did not answer OK.
- Approval tolerance (`lib/integrations/sharedScreen.ts`): each frame gets a 400 x 400 RGB copy when it
  arrives (sharp, about 10-20 ms). Where an approved action used to need a byte-identical JPEG, a
  click or fill now needs at most 2% of the pixels changed (by more than 24 levels in any colour
  channel; greyscale let a same-brightness red button replace a green one) within 5%
  of the frame around its point, and a native type or key at most 0.1% across the frame. A copy
  that is not ready or a frame that cannot be decoded counts as changed; after approval the copies
  are awaited first. A Chrome type or key with a scroll-bound binding is not compared at all: the
  extension re-checks document, viewport and scroll before input, as in session mode.

## Changes in 0.3.6 (Relay in front of Chrome)

From the Czech summary:

- Relay can stay in front while Chrome is covered or minimized. Before, Windows reported a covered Chrome window as
  hidden, Chrome stopped rendering the page, a scroll waited for a rendering that never came
  (`execute:operation_timeout`), and frames stalled.
- The extension keeps the shared tab "visible" through focus emulation in the debugger, as Playwright does.

The English notes:

- On attach, and again after each top-level navigation, the extension sends
  `Emulation.setFocusEmulationEnabled {enabled:true}` to the shared tab. Chromium then holds a
  visible capturer on the tab (`content/browser/devtools/protocol/emulation_handler.cc`), so the
  page stays visible and rendering while its window is covered or minimized. Detaching releases it.
- Only while the shared tab is the active tab of its window: Chrome can hang a screenshot of a
  focus-emulated background tab (crbug.com/377715191). On any tab switch (`tabs.onActivated`), a
  tab moved between windows (`tabs.onAttached`) and when connecting, the extension asks Chrome
  whether the shared tab is active now. Calls are serialized and only the latest wish is sent; a
  navigation re-assert never overrides a newer "off"; after a failed call Chrome's state counts as
  unknown and the next wish is always sent.
- Whether a scroll is a wheel or an isolated-world scroll is decided only after authorization and
  the binding check, immediately before the input: a wheel is sent only while rendering is both
  wanted and confirmed.
- Without rendering (background tab, or focus emulation refused) a `scroll` is performed from an
  isolated world: the innermost element under the point that can move that way, else the page,
  `scrollBy({behavior:'instant'})`. It goes through the same authorization and binding checks as
  any input; no wheel is sent, because Chrome would wait for a frame before sending it.
- A screenshot not back within 700 ms is requested a second time; the first image to arrive is
  used (a minimized window can hold a screenshot until the next request).
- Measured on Chrome 155 (ARM64) with a hidden window: without these, wheel never completed and
  screenshots alternated between timeouts; with them, wheel 15-45 ms and screenshots 60-90 ms.
- Side effect: while shared, the page sees itself as visible and focused, so its videos and
  animations keep running even when Chrome is covered.

## Changes in 0.3.5 (2026-10-20 incident)

From the Czech summary:

- An older extension that is left enabled now shows in the log as `legacy_extension_disconnected` instead of a
  generic disconnect, and Relay says that it has to be reloaded.
- The model and the banner receive the real cause of the end of sharing (for example "the extension disconnected",
  "the tab was closed", "the saved pairing cannot be used") instead of the single sentence "the chat, bot or model
  changed".

The English notes:

Reload the extension in `chrome://extensions` after replacing its files.

- A turn that called `read_chrome_tab`, even unsuccessfully, withholds the private browser and
  `handoff_to_bot` until the next user message, in the catalog and at execution
  (`lib/integrations/browserTarget.ts`). It was previously prompt text only. Continue task does not open a new
  turn: the first user message of a run started with resume is skipped. While `read_chrome_tab` can
  still start (no read was really attempted, or after Continue) the note allows one plain retry;
  after a real attempt it says not to retry.
- A read that does not complete reports its real cause (`lib/integrations/chromeReadEnd.ts`); the bridge
  settles a pending read with its own end code before the page reports anything. `electron/main.js`
  queues the page's disconnect event before settling the read, so the cause banner is shown even
  when a read was pending — also when the tab ended before the page's status poll had seen it
  connect. An unusable saved pairing is reported as `not_paired`.
- The extension binds `pageX`/`pageY` into the snapshot, up to the first input event of an action
  only (its own keyDown or focus may scroll the page). The bridge marks such bindings
  `scrollBound: true` — a fixed flag, the snapshot stays private. In session mode a scroll-bound
  observation may be up to 60 s old for `type` and `key`, and for `click` and `fill` only while the
  newest frame has exactly the observed pixels: the binding covers the root scroll position, not a
  panel scrolled inside the page. Otherwise, and for native windows and 0.3.4, 15 s. `expired` no
  longer counts toward the two-strike pause for a changing window; three `expired` refusals without
  a successful action between them pause control with their own message. A capture that sees only
  a scroll between its before and after snapshots is reported as `frame_changed`, which Relay
  retries without pausing the share (a page that never stops scrolling for 15 s still pauses as any
  capture gap does). A fill refused before input (`field_not_editable`) keeps its
  observation.
- The extension reports its version on `/pair` and `/reconnect`, posts `protected_target` and
  `transport_error` instead of collapsing them into `operation_failed`, and adds a fixed `op:step`
  detail. `chrome.sharing.started` and `chrome.sharing.ended` log `extensionVersion`, `ageMs`, `op`
  and `detail` — fixed codes only, never a URL, title or pixels.

## Connected form workflow (0.3.2)

Update both Relay and the extension, then reload the existing extension at
`chrome://extensions`. Pairing remains saved; fresh Fixer exports include the
updated runtime. A selected Chrome tab remains the target for the current user
turn, including after a disconnect. The agent cannot silently substitute the
private browser; Stop sharing followed by a new request releases that choice.

For a visible text/number input or textarea, including accessible child frames,
`fill` clicks the field
and replaces its entire value with trusted Chrome input. It uses the same exact
approval or explicit session input grant as typing. `type` still inserts into the
focused field. Fill rejects overlays, password/readonly/disabled fields and
inaccessible or transformed frames and shadow targets before input.
The captured document binding includes child-frame navigation; iframe owners,
positions and focus are checked before every input event. It never edits page values
through JavaScript. Tab/blur and form submission remain separate actions; inspect
a fresh frame after recalculation before claiming the result.
