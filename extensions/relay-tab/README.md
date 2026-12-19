# Relay AI Chrome tab preview

Requires Chrome 120 or newer. In `chrome://extensions`, enable Developer mode,
choose **Load unpacked**, and select this `relay-tab` folder. Chrome explains the
debugger and tab permissions during installation. For an update, replace these
files and choose **Reload** for the extension.

Pair once: in Relay choose **Add source > Chrome > Pair Chrome browser**, copy its
short-lived code and choose **Pair browser** in this extension. Pairing works on
any tab, including `chrome://extensions`, without reading or controlling it.
The code is valid once for two minutes. Browser pairing is confirmed after the
extension has stored the credential. Your page, login and form remain in Chrome.

Leave automatic reading enabled, close this popup and ask Relay about your page.
There is no per-page Share/Connect button. Existing browser credentials remain
valid after an update. A previously disabled automatic preference stays off;
enable it once if you want automatic page reading.

Only a request from Relay can start automatic sharing. While waiting, the
extension checks its saved local Relay endpoint but does not look up tabs, attach
a debugger, capture images or send input. The tab is selected from the most
recently focused Chrome window when the request arrives, and remains the source
for that request even if you select another tab. A new user turn in a Chrome chat
checks the active tab again. The same tab keeps its existing control grant;
a different tab starts read-only. No exact current-page wording is required.
Each new connection starts
read-only; enable control separately in Relay when needed. **Stop sharing** ends
access. Restarting Chrome or Relay does not restore a shared tab or input grant.

The extension saves only its local endpoint, protocol version, automatic
connection preference and browser pairing credential. It does not save temporary
session tokens, page addresses, titles, images or login cookies. **Forget
pairing** removes the saved connection. To pair this browser with another Relay
installation, forget the old pairing first. There is no manual per-tab sharing action.

Chrome must remain running. Normal navigation, including another website, keeps the
selected tab connected, but earlier images cannot authorize input on the new
page: Relay must inspect it again. A protected/local page,
closing the tab, opening DevTools, connection loss, Stop sharing or changing Relay
chat can end access. No input operation is automatically retried, and an action
already delivered cannot be undone by stopping. After input, Relay must read a
new image before reporting its result.

Version 0.3.3 separates connection lifetime from image freshness. Temporary
capture failures and canceled reads do not disconnect Chrome. A prolonged image
gap clears stale pixels and input permission and waits up to five minutes for a
new image; viewing resumes automatically. Pairing is not removed by Stop,
navigation or restarting Chrome/Relay. No input is replayed during recovery.

Version 0.3.6 lets Relay stay in front of Chrome. While a tab is shared and is the
active tab of its window, the extension asks Chrome to keep rendering it even when
its window is covered or minimized (focus emulation through the debugger), so the
page sees itself as visible and focused until sharing ends. Without rendering, a
scroll moves the content directly instead of sending a wheel, and a screenshot that
stalls is requested once more.

Version 0.3.9 has the redesigned popup. While a tab is shared the popup names it
and offers **Stop sharing**, which ends that tab's access from Chrome and keeps
the pairing. The popup follows a share that Relay starts or ends while it is
open. Stop sharing needs this version's background code: after replacing the
files choose **Reload** in `chrome://extensions`, otherwise the popup answers
that the extension could not respond and the tab stays shared.

Version 0.3.8 recovers once from a closed proof-request connection when Forget
overlaps a new pairing invitation. It keeps the original deadline and server
authentication, and never replays the forgetting request. Reload the updated
extension in chrome://extensions to use this fix.

Version 0.3.7 scales a captured page image so its longest side is at most 1600
pixels, the size Relay uses for window sharing. A high-DPI screen no longer
produces frames too large to send; a frame still too large after scaling is
reported as `image_too_large` and pauses viewing without disconnecting the tab.
While Relay is closed or not waiting for a page request, the extension checks at
growing intervals up to every 8 seconds instead of every 2 seconds. Relay hears
**Forget pairing** only while it waits for a page request; when it did not
confirm the forget, the popup says so. Use **Chrome > Forget paired browsers** in
Relay to remove the browser there too. Older app versions placed it in Share
screen; the extension's 0.3.7 reminder still uses that older location.
Relay compares the version this
extension reports with the one it bundles and asks you to choose **Reload** in
`chrome://extensions` when an older one is still running.

The preview supports the page viewport: scroll, left click, text and a small set
of keys. It cannot operate Chrome's address bar, OS/file dialogs or other tabs.
Pinch zoom is unsupported; normal browser zoom and scrolling are supported.
Internal browser pages and literal loopback/localhost addresses are excluded.
Enterprise and screenshot protection are not bypassed. There is no fallback
that activates Chrome or sends native desktop input.

The bridge listens only on `127.0.0.1` during a Relay connection request or active
share. Its local port is remembered across app restarts. Initial pairing exchanges
a one-use code for an origin-bound credential. Subsequent connections use mutual
HMAC proofs bound to extension origin, local port, purpose and a one-use server
nonce; the saved credential is never sent back over the network. Automatic
requests have a separate proof purpose and cannot consume a manual invitation.
If the address is occupied by another service or Relay no longer remembers this
browser, use a fresh pairing code. Install this code only from your Relay build.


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
