# Built-in browser

Status 2026-09-30, branch `feature/agent-browser`: steps B1–B3 of the browser
plan are in. That is the shared request policy (`electron/browser-policy.js`),
the HTML verifier built on it, the main-process sessions
(`electron/browser-sessions.js`, bridge `globalThis.__sparkChatBrowser`) and the
server policy (`lib/browserPolicy.ts`). The model-facing `browser` tool, its
approval card, the bot toolsets and the live view are later steps. Until they
land, nothing in the app calls the bridge, so no model sees the browser yet.

Why it exists: agents drove Chrome through the agent-browser CLI skill, which
starts PowerShell and an x64-emulated CLI for every step. One `| Out-String` on
open hung until the 120 s command timeout. The built-in browser runs on the
Chromium already inside Electron, with no child process.

## Architecture

- **Main process (`electron/browser-sessions.js`)** owns the Chromium mechanics:
  sessions, windows, the request policy, page scripts, input, console and
  network buffers, and captures. It returns raw, bounded data. The contract is
  in `lib/browserTypes.ts`.
- **Server (`lib/`)** owns validation, policy, approvals, formatting, files and
  logs. `lib/browserPolicy.ts` resolves targets, classifies actions and applies
  the approval matrix.
- They share one process. There is no IPC and no preload, the same pattern as
  the page renderer and the HTML verifier. Without Electron (`npm run dev`,
  `npm run app:dev`, node tests) the bridge does not exist.

```ts
globalThis.__sparkChatBrowser = Object.freeze({
  version: 1,
  act(request: BrowserRequest, signal?: AbortSignal): Promise<BrowserReply>,
  close(session: string): Promise<void>,
  closeAll(): Promise<void>,
});
globalThis.__sparkChatStopBrowser = closeAll; // before-quit, main window closed
```

## Sessions

- **Key and lifetime.** The key is the run id, or `conv:<conversationId>`
  without a run. A session is created by the first `open` and holds one page (no
  tabs). At most 3 sessions live; opening a fourth closes the least recently
  used one. Actions on one session run one at a time.
- **Window.** An offscreen (OSR) window of 1280×800 CSS pixels: sandboxed,
  context-isolated, no Node, web security on, dialogs disabled, audio muted,
  spellcheck off. It never takes focus on navigation.
- **Session storage.** Each session has its own in-memory partition
  (`spark-browser-<uuid>`, no cache). It holds no cookies, sign-ins or app
  session token, and it is cleared when the session closes. The user agent is
  plain Chrome of the same version, without the Electron or app tokens.
- **Closing.** A session closes on the `close` action, on the bridge's `close`
  and `closeAll`, and after 10 minutes idle. It also closes on a renderer crash
  (the next action says `page crashed (<reason>)`), on a timeout of a page that
  no longer answers, on Stop (abort), when the main window closes, and on quit.
  Cleanup destroys the window first, synchronously, so `window-all-closed` still
  fires. Then it closes the partition's connections and clears its storage.
- **Timeouts.** `open` 20 s, `wait` its `ms` plus 1 s, every other action 10 s.
  The ceiling is 30 s, and a request may ask for less (`timeoutMs`). Waiting
  behind an earlier action is bounded too.
  - On a timeout, a page that still answers keeps its session: loading stops
    and the reply says so.
  - A hung page loses its window, and the next `open` starts a fresh session.
  - An abort destroys the window at once and rejects with the stop reason.
- **Settling.** After `open`: the load, then the DOM quiet for 150 ms (at most
  1.5 s). After click, type, press and scroll: the navigation they started, or
  150 ms of DOM and scroll quiet (at most 1 s).
- **Frame rate.** 60 fps while an action runs, 1 fps after 2 s idle.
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

- **Clicks.** A click scrolls the element to the centre and checks with
  `elementFromPoint` that the click lands on it. Then it sends trusted mouse
  events (`sendInputEvent`). Refused, with the reason in the reply:
  - a disabled element;
  - an element covered by another (the reply names what covers it);
  - file inputs and download links;
  - `<select>` (use `type`) and colour pickers.
- **Typing.** `type` focuses the field, selects its value and inserts the text
  with `insertText`, which replaces the value without the clipboard. Selects,
  date and colour inputs get their value set directly with `input` and `change`
  events, because offscreen pages cannot open native popups.
- **Keys.** `press` sends keyDown, the character and keyUp, as Chromium receives
  a real key press; Enter submits forms through its character.
- **Refused keys.** Copy, cut and paste shortcuts, because they would read or
  overwrite this computer's clipboard.
- **Approval support.** `phase: "inspect"` describes the target without acting.
  `expect` acts only when the target's fingerprint still matches (identity,
  name, link target and form, not position or a field's value). Otherwise the
  reply says `the element changed after approval; nothing was clicked`.

### Nothing native reaches the desktop

- **File chooser.** Intercepted through the session's own DevTools client
  (`Page.setInterceptFileChooserDialog`). A page's `input.click()` is recorded as
  `file chooser` and nothing opens.
- **Print and pickers.** `print()` and the File System Access pickers are
  replaced in every document before page scripts run (including `about:blank`
  iframes). The Blink features `FileSystemAccessLocal`, `EyeDropperAPI` and
  `WebShare` are switched off.
- **Permissions.** Every permission check and request is denied; requests are
  recorded. That includes `openExternal`, so `mailto:` and `ms-settings:` links
  never reach the OS. Device choosers (HID, serial, USB, Bluetooth) get no
  device.
- **Other refusals.** Popups, webviews and downloads are refused and recorded.
  HTTP logins are cancelled, certificate errors keep Chromium's default reject,
  and `beforeunload` cannot hold a page.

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

## Request policy

The same code decides in main (`browserRequestAllowed`) and on the server
(`normalizeTarget`, `scopeOf`); `tests/browser-electron-policy.test.mjs` pins it.

| Request | Decision |
|---|---|
| `file://` inside the workspace, after junctions and symlinks | Allowed: the page, frames, subresources (up to 64 MiB; a folder only as the page) |
| `file://` outside the workspace, UNC, device names, NTFS streams | Blocked (`outside workspace`, `UNC path`, `invalid path`) |
| http(s) and ws(s) to public hosts | Allowed |
| The app origin, and loopback or LAN model servers | Blocked on every loopback name and scheme for their port (`app or model server`) |
| Loopback (127/8, 0/8, ::1, localhost, *.localhost) or private (10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10) from an external page or redirect hop | Blocked (`private-network`); a LAN page may still load from its own host |
| URLs with a user name or password | Blocked |
| Page-level `data:`, `javascript:`, `chrome:`, `devtools:`, `view-source:`, `about:` other than blank | Blocked; `data:` and `blob:` below the page are allowed |

- **Scope** comes from the page's URL: `workspace` is a file inside the root,
  `loopback` is a loopback host, and `external` is everything else, private LAN
  addresses included.
- **Who asked.** A request is judged from its initiator. For a redirect, that is
  the previous hop, so an external site that redirects to `127.0.0.1` is refused
  even when the server itself opened it.
- **The server's own `open` and `back`** are exempt from the private-network
  rule. They are not exempt from the blocked origins or file containment, which
  main checks again before loading anything.

The HTML verifier (`verify_task`) uses a stricter rule from the same module; see
[HTTP-PERIMETER.md](HTTP-PERIMETER.md).

## Approval matrix

`classifyAction` in `lib/browserPolicy.ts` decides the class from the action,
the element the main process inspected (`phase: "inspect"`) and the page URL.
`decide` applies the matrix. `tests/browser-policy.test.mjs` pins both.

- **read:** open, snapshot, scroll, wait, screenshot, back, close; following a
  link; Enter in a GET form.
- **input:** typing into an ordinary field; choosing an option.
- **interact:** clicking a control; Enter outside a form (a chat box); Space on a
  control.
- **submit:** any of these:
  - a POST form;
  - a control named with a consequential verb, English or Czech: buy, order, pay,
    send, post, delete, confirm, subscribe, book, sign up, accept, save changes,
    koupit, objednat, zaplatit, odeslat, smazat, potvrdit, přihlásit,
    registrovat, rezervovat, sdílet, uložit and the rest in the code;
  - any click on a checkout, cart, payment, billing or account-deletion page.
- **credential:** typing into a password, card, CVV, IBAN, PIN, one-time-code,
  `cc-*` or rodné číslo field; submitting a form with a password field.
- **blocked:** file inputs, downloads, clipboard shortcuts.

| Scope | Auto mode | Ask mode |
|---|---|---|
| Workspace or loopback | Everything except blocked, no pause (the user's own pages, dummy logins included) | Same |
| External: read, input | Runs | Runs |
| External: interact | Runs | Asks once per site per run |
| External: submit | Asks every time | Asks every time |
| External: credential | Refused: "login and payment on external sites are out of scope; this browser has no accounts" | Same |

Without a run nobody can answer, so an action that would ask is refused. A Jev
judgment may only escalate an external interact to a pause; it never authorizes
anything.

## What this is not

This is a policy over URLs, paths and elements. It is not an OS or network
sandbox, in the same sense as `lib/commandSafety.ts` for commands.

- **Other local services.** Workspace and loopback pages can reach loopback
  services other than the app and the model servers (a dev server, a local
  dashboard). That is deliberate: they are the user's own pages.
- **Host names are not resolved.** A public host name that resolves to
  127.0.0.1 or a LAN address (DNS rebinding) passes the address rule.
- **The classifier cannot see JavaScript handlers.** A button named "Next" on
  an external site may still complete something. The real anchor is the empty,
  account-less session.
- **Page clipboard writes.** A page can still write the clipboard from a click
  handler with `execCommand("copy")`; the agent's own copy and paste shortcuts
  are refused.
- **Electron's `file://` is more permissive than Chrome's.** The fidelity flag
  covers only the cases it can detect.
- **Platforms.** Offscreen rendering, capture and trusted input were measured
  only on this Snapdragon arm64 machine (Electron 44.4.1). x64 and macOS are
  unverified.

## Validation

- **Unit tests.**
  - `tests/browser-electron-policy.test.mjs`: containment (junction, UNC, streams,
    devices), host kinds, blocked origins, both request rules, the `verify_task`
    detail, key events, canvas statistics, fingerprints.
  - `tests/browser-policy.test.mjs`: target normalization, classes including the
    Czech verbs, the full mode × scope × class matrix.
- **`scripts/ui-browser.mjs`** runs against the actual `electron/main.js` and the
  built standalone server. It uses an isolated profile and workspace, loopback
  fixtures only, and fixture CDN and external host names mapped to loopback with
  `--host-resolver-rules`. It covers:
  - refs, typing with Enter, options, a masked password, clicks, inspect and
    fingerprints;
  - the file chooser, popups, `alert`, `mailto:`, `print` and clipboard
    shortcuts;
  - a stale ref, back, a WebGL page importing `three` from the mapped CDN (drawn
    and animating), a screenshot, console source and line;
  - outside files and a junction, the app origin, private-network requests and
    redirects (the loopback receiver stays at 0);
  - scroll, wait, the fidelity flag, Stop during wait, a hung page, the session
    limit, and the folder picker's parent;
  - closing the main window and quitting with live sessions (both exit 0).
- **Window selection in UI scripts.** Select the app window by
  `!webContents.isOffscreen()`, never `getAllWindows()[0]`. With a live session,
  the first window was the offscreen one.
- **Local measurements** on this shared, loaded machine on 2026-09-30. These
  are not claims about other hardware:

  | Action | Time |
  |---|---|
  | open of a file fixture, including window creation | 256–310 ms |
  | snapshot | 1–3 ms |
  | screenshot | 16–35 ms |
  | open of the WebGL page, including the 300 ms canvas check | 531–548 ms |
