# Shared screen and window control preview

Implemented after 2.1.0; not a published release. Relay AI and standalone Fixer
use the same capture component, route and tools. Generated bot icons are unchanged.

## User checks on Windows

Use a model that accepts images. Export a fresh Fixer from the updated Relay AI
preview; an older exported runtime will not acquire these changes automatically.

1. In Spark, Einstein and another bot, choose **Screenshot**, select a harmless
   window and send the attachment. Check the preview and the bot's description.
2. Choose **More options > Share screen** for Notepad or a terminal showing test logs. Ask what
   is visible, change the contents, and ask again. The bot should read a fresh
   frame. Cancelling the picker must not start sharing.
   **Allow window control** / **Stop control** should sit beside **Stop sharing**,
   with a larger preview spanning the composer width underneath. Check both
   permission modes and narrow widths for overlap or horizontal overflow.
   In a new chat sharing an article, ask "Summarize the article" without an
   attachment: the first model request should already receive the shared image.
   The bot must describe the visible material, not ask you to attach it or pretend
   it has read portions not shown. Repeat with an attachment to check its priority.
3. Choose **Allow window control**, then ask to scroll down two notches. Repeat:
   both scrolls should run without an extra approval prompt, in Ask and Auto.
   Choose **Stop control**: further scrolling must be blocked while viewing remains
   available. Share a window, not an entire monitor, for control.
4. With **Allow clicks, typing and keys without asking** unchecked, in an empty
   Notepad document, approve a click, typing `Relay test`, then an
   Enter key action. Each action needs its own approval. Inspect the resulting
   text; the agent must inspect again before claiming the action worked. Reject a
   click or typing action and verify nothing is sent, including in Auto mode.
   Enable that optional checkbox and repeat the click, text and Enter sequence:
   it should execute without individual prompts in both Ask and Auto. The agent
   must still inspect the result. Turn it off: the next click must ask again.
   Change it while an earlier action is awaiting approval: that old action must
   be cancelled rather than inheriting the new permission. Stop control and enable
   it again: the checkbox must start unchecked. Repeat in a freshly exported Fixer.
5. While a click/typing/key approval is pending, use **Stop control**. The old action must not run;
   viewing remains available. **Stop sharing** also removes the frame. Moving or
   resizing the target, or changing the observed contents, may require reading
   again or enabling a new grant; this is intentional.
6. Switch chat or bot, start a new chat, then restart the application. Sharing and
   input permission must not silently carry over. Repeat in a freshly exported
   Fixer and confirm restart also requires its connection password again.
7. Select a known text-only model: the screen picker should offer choosing a
   vision model, without changing models by itself.

8. While sharing a normal browser window with Spark, ask "Can you review this page?".
   Spark must keep the task and read the shared frame; no automatic research transfer.
   Stop sharing and verify ordinary self-contained research can route again.
9. Minimize Notepad, open the picker and use its **Restore Notepad** action.
   It must only restore the chosen window, not start sharing. Select the now-visible
   Notepad source to share. Check browser application names alongside page titles.
   Browser names can be page titles. A window hidden only on a banking page may be
   protected by browser/security software; this preview does not override exclusion.
   With the picker still open, restore/maximize the window outside Relay and return.
   The list should refresh without clearing the search or starting capture. A window
   already in the selectable list must not also appear in the Restore section.
   With an available Chrome and an unrelated minimized Notepad, search for Chrome:
   the Minimized windows section and its warning must disappear. Clear the search
   to show the Notepad restore option again.

10. Select a monitor for a screenshot and live sharing. On Windows 11 the Relay
    chat window should be absent, showing the content beneath it. End sharing and
    check that ordinary window capture is restored.
11. Scroll a terminal with a blinking caret. After enabling control once,
    pixel updates must not cause repeated approvals. Click/type/key
    with individual approval still reject changed contents. Two stale attempts must pause control, keep
    viewing and show **Allow window control** again. A native input error must
    pause control immediately and ask you to inspect possible partial input.
12. In Chrome on a harmless long page, share the browser window, enable control and request a
    two-notch scroll over the page body. Check actual page movement, not just the
    accepted-input message. The tool now explicitly moves and verifies the pointer
    in that window before queuing wheel input. First let Relay cover the target
    point: the target should come forward and scroll without another prompt. Repeat up
    and down. Native scrolling waits for DWM composition after activation before
    sending input and rechecks focus/geometry afterwards. The agent must inspect the result;
    if it later attempts a click that is canceled, its report must identify that
    click separately from preceding scrolls. Repeat with a second monitor if used.
    Successful input requests a fresh frame immediately, independently
    of the regular three-second uploads. The result should include that image and
    its new frame ID, avoiding a separate view_shared_screen round. An upload
    already in flight must not satisfy this request. If delivery fails, two later
    serialized uploads remain the fallback. If updates stop, expect an explicit
    unverified result within eight seconds, never an earlier image or automatic
    repeated input. Uncertain partial input keeps the two-upload fallback.
    If Relay was in front before scrolling, clicking, typing or pressing a key,
    it should try to return after capture and read a fresh frame after returning;
    Windows may prevent activation. Switch to a different app during the wait and
    confirm it is not pulled away. Repeated scrolling still needs native foreground
    access; this is not background browser automation. Repeat with session input
    enabled on an empty local test form: click the field, type a test value, and
    check it. Caret/focus changes must not pause session-authorized input. The
    preview should span the composer under the controls in either mode.
13. Minimize an already shared Chrome window. If its live stream stops supplying
    frames, expect **Sharing paused**, no old thumbnail and disabled control.
    Restore Chrome within five minutes and use Alt+Tab to return to Relay. Viewing
    resumes on a fresh frame; control stays off until explicitly enabled.
    If Windows ends the stream entirely, expect a message explaining to restore
    the window and choose **More options > Share screen** again. Stop sharing while paused and
    restore Chrome: sharing must not restart. Repeat in Fixer. A window merely
    covered by Relay should continue sharing; minimize and Alt+Tab are different.
14. Leave a restored shared Chrome or Notepad window completely unchanged for
    thirty seconds after enabling control, including optional session input.
    It must keep its preview and grant without **Sharing paused**. Then request a
    scroll or type into an empty test document and verify a fresh result. Repeat
    in Fixer. Static contents must not be mistaken for minimization.

Repeat on a physical Intel/AMD Windows computer after ARM64. Real browser capture
and input and physical x64 remain manual checks. The default automated fixtures
never capture the user's desktop or send real input. The separate opt-in native
fixture below sends wheel input only to its own verified test window.

## Boundaries

Sharing is scoped to one source, chat and bot. Delegated workers and a different
reviewer do not inherit it. Monitor sharing is read-only. Windows input requires
a separate grant. It covers repeated bounded scrolling in that sharing session;
clicks, typing and keys (including terminal text and Enter) require approval of
each exact action by default. The optional **Allow clicks, typing and keys without
asking** setting explicitly authorizes those inputs for the same window/chat/bot
until stopped. Changing the setting cancels actions under the previous grant;
stopping or restarting never carries it forward. It does not affect shell-tool
approval. The helper checks window identity, position and foreground focus and
rejects this application's own windows. These checks are not an OS sandbox or an
administrator grant. Stop prevents further input; it cannot undo input already sent.

Live frames refresh about every three seconds and expire after fifteen seconds
without updates. A detected live-source interruption clears the image and grant,
retaining only the selected stream for up to five minutes. Repeated pause requests
do not extend this deadline, and resuming viewing never restores control. A
session-authorized click/type/key observation expires after
fifteen seconds; scrolling and individually approved observations after sixty
seconds. Scroll and session-authorized input tolerate changing pixels in the same
window. Individual click/type/key approvals still require the observed contents
to remain unchanged while awaiting approval. A recent frame and unchanged native
window identity/bounds are required in either mode.

## Automated coverage

`scripts/ui-shared-screen.mjs` runs isolated real Electron surfaces for Relay AI
and Fixer with synthetic screen pixels, a mock provider and a mock input bridge.
It checks focus-return source refresh without capture, overlapping focus/selection,
restore failure/recovery, screenshot attachment, frame tools, control/frame response
races, repeated scrolling under one grant in Ask/Auto, click approval and rejection,
post-input images within the action result, stacked controls and new-chat revocation.
`tests/shared-screen-context.test.mjs` checks first-request pixels, attachment
priority, text-only models and chat/bot/worker isolation. `tests/shared-window-control.test.mjs` also
checks bot scope, denied actions, click/text/key approvals, stale frames and grant
races, tagged captures, queued/stale uploads and timeout without repeated input.
`tests/screen-frames.test.mjs` checks decoded-frame callbacks, fallback and cleanup.
`tests/window-input.test.mjs` tests stdin-only input data, cancellation,
non-overlap across replacement grants, self-window rejection and native interop
compilation without sending input. The production scroll routine is also exercised
with fake Windows APIs for clipped/delayed cursor movement, negative monitor origins,
window coverage/focus/geometry changes, composition failures and partial input.
Focus return uses mocked Win32 calls to check identity, foreground changes,
one-shot receipts and cancellation; actual Windows activation needs the manual check.

`node scripts/ui-native-window-scroll.mjs --allow-own-window-input --iterations=1`
is an explicit Windows integration check outside the default test suite. It opens
isolated fixture windows, verifies their HWND/PID and invokes the production native
helper. This moves the physical pointer and raises only the test target; no desktop
pixels are captured. It checks actual DOM wheel events and scrollY, rather than
SendInput success alone. Native guards abort on focus/coverage failures; no input
fallback or product self-window exception is enabled. This still does not prove
that the user's Chrome page scrolled; that remains an interactive check above.

## Chrome tab extension checks

These checks cover one-time **Chrome > Pair Chrome browser**, independently of
the native **More options > Share screen** path above. Install the matching extension using
[CHROME-TAB-CONTROL.md](../CHROME-TAB-CONTROL.md). Use an image-capable model, a
harmless test page and dummy form values; a freshly exported Fixer is required.

1. The composer shows **Chrome** directly; **Share screen** is hidden until
   **More options** is expanded. Open Chrome and check that no native source-list,
   selection or capture request is made, including after returning focus to the
   app. Browser setup works before choosing a model. Check the same controls in
   portable Fixer after unlocking it, keyboard navigation and narrow windows.
   Download the extension ZIP from this preview, extract it and load its folder
   using Chrome's **Load unpacked**. Generate a code with **Pair Chrome browser**.
   Leave `chrome://extensions` active, open the popup and choose **Pair browser**.
   Pairing must succeed without tab lookup, debugger attachment or a screenshot.
   The Relay dialog closes after credential storage is acknowledged. The paired
   popup must have no Connect/Share tab button. Close it for the remaining checks.
   Expired/canceled codes must not create a connection; malformed or cross-origin
   acknowledgements must not confirm pairing.
2. Open a harmless test website and ask Relay to inspect it. The active tab must
   appear read-only without opening the extension or sharing dialog. Enable control.
   Send a second request while the same tab is active: its grant must remain.
   Choose another tab and send a normal page request without special wording.
   The new tab must appear automatically, with the old control grant revoked.
   Do not open the popup or click any Share button between these requests.
   During an ongoing task, changing tabs must not redirect already pending input.
3. Enable control and request two consecutive scrolls over a long test page.
   Both must move the selected tab and return fresh resulting images. Keep Relay
   in front: neither operation should minimize Relay, activate Chrome or move the
   physical pointer. Ask the bot what changed; it must use the returned images.
4. With **Allow clicks, typing and keys without asking** unchecked, ask the agent
   to click a test form field, type a dummy amount and move to the next field.
   Approve each proposed click, typing or key action. Check the actual field
   value and the updated preview after each step. Reject one action: no input
   should be delivered, including in Auto mode.
5. Enable the optional session input checkbox and repeat a click followed by
   typing, then a second click followed by typing in another field. All actions
   must stay in the same tab without further approval prompts or focus changes.
   Field focus/caret updates must not silently stop the sequence. The agent must
   inspect the result before reporting success and must not duplicate text after
   an uncertain response. Turn the checkbox off: the next click must ask again.
   Repeat at normal and 125% browser page zoom, including a small target near the
   right edge of a page with a scrollbar. The image location must match the click.
6. While an individual approval is pending, choose **Stop control**. Approving
   the old request must not deliver input. Viewing should remain available.
   Repeat with **Stop sharing** and with changing the session input checkbox;
   old actions must not acquire a replacement grant. Previously delivered input
   is not undone by stopping control.
   Also stop during a queued/in-flight Chrome input operation: input receipts
   must be revoked immediately, old input must not resume, and viewing remains.
   Canceled/timed-out reads must not disconnect the tab or replay an action.
   A prolonged frame gap clears stale pixels/input and can resume read-only
   without pairing when a fresh image arrives.
7. Follow a normal public link, including another origin, and reload: sharing should remain, with
   a fresh result image. Coordinates from the previous document must not execute.
   Navigate to a protected/local page, close the tab or detach Chrome's debugger: sharing
   must end without falling back to desktop input. A later read request connects
   read-only with input consent cleared. Include navigation during approval.
8. Pairing on `chrome://extensions` must work, but trying to READ an internal,
   local or protected page must fail clearly without alternative capture/input.
   Browser trust must remain saved. Open an ordinary website and issue a new
   page request in Relay; no code or extension action is required.
9. Switch chat or bot, create a new chat, and restart Relay. The previous tab must
   not silently become available to the new context. Ask about the current page
   in the new chat and confirm a late response from the previous connection cannot
   replace its preview or execute pending input.
   Pairing should survive an app restart. With the automatic-reading option
   enabled, ask “Summarize this page” without opening Chrome controls or the extension.
   The correct active tab should connect read-only. Startup alone must not share.
10. Repeat pairing, the two consecutive form actions, rejection/revocation and
    navigation in a freshly exported standalone Fixer. Keep Fixer in front while
    acting. Restart it: the connection password is required again. A later read
    request may connect Chrome read-only; control needs a new grant.
    A new Fixer installation/profile may require its own first pairing code.
11. In the extension choose **Forget pairing**. A later connection must require
    a fresh code; no old control permission or screenshot should return. Pair
    again using **Pair another browser** in Relay and **Pair browser** in the
    extension. A separate Chrome profile must also require first pairing.
    Never copy actual pairing credentials or Chrome profiles into test fixtures.
12. Let a new connection request expire after two minutes. The remembered browser
    must not attach until a new page request in Relay. If a real local-port
    collision changes the listener address, use a fresh pairing code; do not stop
    unrelated processes or relax localhost/origin checks to make it connect.

13. In extension 0.3.4 enable **Connect the active tab when I ask Relay to read a
    page**. Stop sharing, select a harmless tab, return to Relay and ask “Shrň
    tuhle stránku”. It must connect without extension clicks or research handoff.
    Repeat in a new chat and freshly exported Fixer after unlocking. Disable the
    option: an automatic request must fail with setup guidance and never capture.
    Stop or switch chats during connection: late images must not appear. Existing
    native screens and other chats must not be replaced. Every new user turn in a
    selected Chrome chat checks the active tab, independent of particular wording.
    The same tab keeps its grant; a different tab starts read-only without a code.
    Tab switches during the running task do not redirect it. An uncertain click must not be replayed
    or automatically reconnected in the same user turn.

Record actual page movement, field contents and focus behavior separately from a
successful tool result. Synthetic bridge tests do not establish Chrome's real
debugger behavior or page-specific form compatibility; those remain these manual
checks. Do not include credentials, private page contents or typed values in
diagnostic logs.


## Connected form regression (extension 0.3.2)

With the updated Relay preview and extension, connect a harmless test form
containing a prefilled amount. Ask to replace it with 600000, then in the next
message replace it with 450000. Verify replacement rather than concatenation,
blur/Tab recalculation, unchanged Chrome sign-in and no separate browser window.
Test one exact approval first and explicit session input consent for the second
request. Repeat in a fresh Fixer export.

A cookie overlay must be handled before filling. A field that blocks selecting
its full content must not receive appended text. Readonly, password and unsupported
cross-process/transformed iframe or shadow fields must be reported as unavailable, never silently bypassed.
Stop sharing during a task: a stale browser call must not open a substitute
browser. Stop followed by a new request may use the private browser again.

Automated coverage: ui-shared-screen.mjs --chrome-task-only runs both complete
chat turns in Relay and Fixer using synthetic frames and mock input; ui-chrome-tab.mjs
uses real Electron CDP and app-owned form pages for trusted input, repeated text
and number replacement, blocked selection, cookie overlays and delayed calculation.
Neither captures the user desktop nor opens the user bank session.

Repeat the amount replacement in a same-site, cross-origin child iframe,
including iframe borders and browser zoom. Moving, replacing or navigating that
frame after observation must reject stale input. The real CDP fixture covers this
with a tel input and delayed calculation, matching the public RB calculator
structure (www.rb.cz embeds pujcka.rb.cz/embedded-loan-calc).

## Chrome lifecycle regression (extension 0.3.3)

Run `node scripts/check-chrome-lifecycle.mjs --soak-ms=300000` in an environment
that can launch Chrome and bind loopback sockets. It creates a disposable Chrome
profile and real MV3 worker, opens/closes the real extension popup, keeps a tab
hidden for five minutes, waits without any image requests, navigates across
public origins, injects read failure/cancellation and restarts the worker and
browser. Pairing is entered once. Screenshot bytes are synthetic and input is
prohibited; this proves extension/HTTP/debugger lifecycle, not page rendering.
No DevTools session remains attached to the worker to keep it artificially alive.

`ui-shared-screen.mjs <preview> --chrome-only` verifies both Relay and Fixer:
temporary capture failure for over fifteen seconds, old pixels/grant cleared,
automatic read-only recovery, then a new current-tab request in the same chat.
The source changes only on that request and receives no old input grant. Frames,
provider responses and input bridge in this UI test are synthetic. Separately,
`ui-chrome-tab.mjs` checks rendering and trusted input on the app's own form pages.

## Browser-only pairing regression (extension 0.3.4)

`node scripts/ui-chrome-browser-pairing.mjs <preview>` connects the actual Relay
and Fixer renderers and servers to the real MV3 extension in a disposable Chrome
profile. It reads the code from the application's pairing dialog and pairs from
`chrome://extensions`, asserting zero tab lookup, debugger attachment or capture
during setup. After closing the popup, three ordinary chat messages exercise the
first read, same-tab grant retention and active-tab replacement without another
pairing or extension action. A different tab starts read-only; switching tabs
alone never redirects an ongoing task. Provider replies and screenshot pixels
are synthetic, and this fixture prohibits Chrome input. It captures only the
application's own Electron surface for layout evidence.

The unit/runChat tests also exercise an uncertain missing-target judgment:
the first permitted tool is only `read_chrome_tab`. A failed read cannot open a
substitute browser or run writes; a successful image supplies the context for
normal continuation. The original vague-new-chat correction guard remains tested.
