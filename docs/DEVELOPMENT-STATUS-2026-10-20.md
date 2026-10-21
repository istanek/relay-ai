# Development handoff — 20 October 2026

## Status and latest user report

This is an unfinished development snapshot after release `v2.1.0`
(`b7ef9a983d4ee82f3841a31e1d307e31cb5d01c6`), not a new release or a claim of
working browser automation. The main package version remains 2.1.0; the current
unpacked Chrome extension was 0.3.4 at handoff and is 0.3.5 after the follow-up below.

The latest user report, after the latest pairing changes:

- Chrome was paired.
- The user asked the agent to summarize the page.
- The agent did not follow that request and screen sharing ended.
- The agent opened another window and ran animations from an HTML project
  created earlier, rather than summarizing the current page.
- An earlier failure to click a loan-calculator field and replace its numeric
  value also remains unresolved in the user's actual workflow.

These are user-reported failures. The exact failing request/response sequence
and root cause of the latest incident have not been established. Successful
fixtures below do not invalidate the report. Do not claim this workflow is fixed.

The user explicitly requested stopping further fixes and synchronizing the
current source to GitLab so another agent can take over. This handoff adds no
further functional repair.

## Intended behavior

The user wants to pair the Chrome browser once, preserve its existing login and
page state, and ask Relay about the active page without opening the extension or
clicking Share/Connect for every tab. Work should be visible in Relay's preview
without repeatedly bringing Chrome to the front.

The implementation removes the manual Share/Connect tab button. The extension
stores browser pairing, an automatic-reading preference and its local endpoint.
Pairing itself should not read a page or enable input. An interactive request
can connect the active tab in the last-focused Chrome window. A selected Chrome
chat checks the active tab on a new user turn; the same tab retains its grant,
while a different tab starts read-only. A running task should keep its selected
target. Stop, bot/chat changes and uncertain input must not silently retarget or
resume actions.

The user also authorized optional session permission for clicks, typing and
keys, separately from viewing. Previously delivered input cannot be undone by
revoking a grant. These controls do not change shell-command permissions.

## Source map for investigation

- `app/ScreenShare.tsx`, `app/screenFrames.ts`, `app/screenShare.css`: shared Relay
  and Fixer UI, pairing requests, capture lifecycle, preview and input controls.
  The portable component reuses the shared implementation.
- `lib/screenRoute.ts`, `lib/chromeTab.ts`, `lib/chromeAuto.ts`: scoped routes,
  remembered-browser requests, active-tab selection, cancellation and replacement.
- `electron/chrome-tab-bridge.js`, `electron/chrome-tab-trust.js`,
  `electron/screen-transports.js`: loopback bridge, pairing persistence, receipts
  and native/Chrome transport selection.
- `extensions/relay-tab/`: MV3 client, service worker, watcher and pairing popup.
- `lib/llm.ts`, `lib/context.ts`, `lib/tools.ts`: model context, initial screen
  observation, missing-target handling and tool availability/dispatch.
- `lib/browserTarget.ts`, `lib/runLoopDispatch.ts`, `lib/taskRouting.ts`,
  `lib/runLoopHandoff.ts`: selected-target boundaries and routing/handoffs.
- `lib/sharedScreen.ts`, `lib/runs.ts`, `lib/db.ts`: frame/control ownership,
  run state and context persistence. Inspect these alongside the previous group
  when investigating old-project context or a substitute browser after failure.

The current missing-target path allows only `read_chrome_tab` until actual image
evidence establishes the target. That is intended behavior covered by fixtures,
not proof that the latest live failure takes that path.

The snapshot also includes earlier post-2.1.0 work on shared screen capabilities
for all bots, native Windows input, UI changes and macOS preparation. Review the
diff against `v2.1.0` for the complete source change set.

## Validation evidence and limits

The latest targeted command was:

```text
node scripts/test.mjs chrome shared-screen browser-target shared-window-control screen-sharing task-routing request-brief run-start-judgment
```

It reported 271 tests: 270 passed, zero failed and one expected Windows symlink
skip. TypeScript, touched-file ESLint, an isolated Next build and bundling passed.
This does not establish a clean full-suite run on the final snapshot.

Retained checks include:

- `scripts/ui-chrome-browser-pairing.mjs`: actual Relay/Fixer renderer and server,
  actual Chrome MV3 extension and loopback bridge; browser-only pairing, ordinary
  user turns, same-tab grant retention and new-tab read-only replacement. A mock
  Jev missing-target response is included. Model replies and screenshot pixels
  are synthetic; Chrome input is prohibited in this fixture.
- `scripts/check-chrome-lifecycle.mjs`: disposable Chrome profile, actual
  extension lifecycle and synthetic pixels. Eight corrected cold-browser restart
  cycles passed. An earlier longer run passed 100 reads over 302 seconds and
  46 seconds without image requests, then failed its final restart. Its helper
  had accepted initial `about:blank` as a loaded page; the helper now waits for
  the exact fixture URL and complete readyState before activation. Do not report
  the original longer run as a complete pass.
- `scripts/ui-shared-screen.mjs`: both Relay and Fixer flows, synthetic frames,
  mock provider and input bridge, including cancellation and form-action tests.
- `scripts/ui-chrome-tab.mjs`: separate real CDP input into the application's own
  fixture pages. It does not operate the user's Chrome or loan application.
- `tests/chrome-*.test.mjs`, `tests/shared-screen-*.test.mjs`,
  `tests/shared-window-control.test.mjs`, `tests/browser-target*.test.mjs`,
  `tests/run-start-judgment.test.mjs`: deterministic protocol and scope checks.

Local evidence logs and images are under ignored `tests/.tmp/`; they are not
included in this Git handoff. No private run export, browser profile, pairing
credential, conversation database or provider key is included.

The handoff snapshot's local ARM64 preview had BUILD_ID `4m1A3P1gHxID4FcVqb5lG`.
After the follow-up below the launcher's preview was rebuilt from the follow-up
sources (BUILD_ID `f0pt4_8hbuAwola6XEs9o`, extension 0.3.6); the earlier build is
kept as `.release/chrome-browser-build-bc7b59f`. Packaging audited 17,967 runtime
files and 81 Fixer export entries; 19 helper/extension files and compiled-source/build
identifiers matched the staged and packaged versions.
This is an unpacked preview, not fresh ARM64/x64 installers or a Mac release.
Physical x64 input/capture and the latest Mac build remain unverified.

## Working from a fresh checkout

Build outputs, `node_modules/`, `.release/`, `dist/` and local test evidence are
ignored. `Spustit-Relay-AI-Nahled.cmd` refers to the previous developer's ignored
preview output and will not work in a fresh clone until that output exists.
Use the normal scripts instead, with a Node version supported by `package.json`:

```text
npm ci
npm run build
npm run app
```

`npm run app` builds again before launching Electron. For a development session,
use `npm run app:dev`. Packaging is `npm run dist` on Windows and
`npm run dist:mac` on a Mac; see the existing platform documentation.
The extension can be loaded unpacked from `extensions/relay-tab`. Replacing files
in the same existing extension folder and choosing Reload preserves pairing.
Different app/browser profiles require their own pairing.

Use port 3210 or an ephemeral port; port 3000 belongs to a separate reference
demo. Keep credentials server-side and out of Git. Use isolated configurations,
databases and mock providers for tests. Automated visual checks should capture
only the application's own Electron surface, never the user's desktop.
Jev judgments are advisory evidence, not permission to act.

`HANDOFF.md` and `AGENTS.md` in the original workspace are local ignored context.
This document provides the relevant current handoff in the repository.
Earlier dated sections in `TECHNICAL-HANDOFF.md` and `NEXT-ROUND.md` describe
historical behavior and must not override this latest failure/status record.

## Follow-up: what the owner's log shows (2026-10-20, later the same day)

The handoff above records the latest failure as unexplained. The owner's own app log
(`%APPDATA%\spark-chat\logs\spark-chat.log`) contains the whole run, `mvgehnmw0qiav2`:

| time | event |
| --- | --- |
| 08:07:39.757 | `run.started` — the request was to summarize the page open in Chrome |
| 08:07:45.704 | `screen.control.changed enabled=true` — the user's own "Allow tab control" click |
| 08:07:49.013 | `chrome.sharing.ended reason=operation_failed` — 3.3 s later, before any input |
| 08:07:49.020 | `tool.failed read_chrome_tab class=cancelled` — "because the selected chat, bot or model changed", which was untrue |
| rounds 0-10 | `tools:30` every round; ten `browser.action … scope=workspace` (open, snapshot, click…) |
| 08:09:05.774 | `run.finished status=stopped` — stopped by the user after 255,167 prompt tokens |

Three defects, each confirmed in code:

1. **No guard against the substitute browser.** The rule existed only as prompt text. The
   per-turn browser-target pin was created only while a tab was selected, so a read that failed
   before a frame arrived pinned nothing and `browser` stayed in the catalog. **Fixed:** the pin now
   also covers a turn with a recorded `read_chrome_tab` call of any outcome
   (`lib/browserTarget.ts`), which closes the catalog, the executor, handoff, the prompt note and
   Jev's tool suggestions together. Replayed as a test (`tests/browser-target-dispatch.test.mjs`).
2. **An untrue failure reason.** The page's generic `stop()` reported every end as `cancelled`,
   and the server translated that as a chat/bot/model change. **Fixed:** a closed set of causes
   worded from one table (`lib/chromeReadEnd.ts`); Electron settles a pending read with the
   bridge's own end code first.
3. **Clicks could not succeed with this model** (the morning loan-calculator session, 07:20-07:29):
   session-mode input required an observation under 15 s old; the model's rounds took 13-18 s,
   and two `expired` refusals revoked control. **Fixed** for scroll-bound Chrome observations (60 s,
   extension 0.3.5); `expired` no longer counts as a changing window (three in a row pause control
   with their own message), and a refused fill keeps its observation.

**Still unknown: what produced `operation_failed` at 08:07:49.** Extension 0.3.4 reported many
different failures under that one code, and logged nothing itself. The strongest lead is an older
extension still connecting: `extension_disconnected` at 07:29:30 is the signature of extensions
0.3.0-0.3.2, which disconnect with an empty body. 0.3.5 makes the next occurrence name itself
(extension version, failed operation and step, session age). To settle it once, check
`chrome://extensions` for more than one Relay entry or an old version, then reproduce and read the
new `chrome.sharing.ended` line.

**New evidence, same afternoon.** The owner's Chrome had exactly one Relay entry, showing 0.3.4,
but its popup said "Connection ended. Reconnect the tab in Relay; the last operation was not
retried." That sentence exists only in extension code up to 0.3.3 (`Relay-Chrome-Tab-0.3.3.zip`
has it; 0.3.4 and every file in the unpacked folder do not), and the popup's error lives only in
the service worker's memory. The folder's files were replaced with 0.3.4 at 10:06 without a
**Reload**, so Chrome kept running older code — at 08:07 too. A mismatched extension is therefore
the leading explanation; the card in `chrome://extensions` shows the manifest on disk, not the
running code.

### Review before the owner's test

An independent review of these fixes (five areas, each finding re-checked by two skeptics) found
seven real defects in the first version. All are fixed; the tests fail without the fixes, except
the page-side wiring in `app/ScreenShare.tsx` and the event order in `electron/main.js`, which have
no component harness and are pinned by source checks in `tests/chrome-auto.test.mjs`:

- The 60 s window never applied: the server never saw the scroll position. The bridge now exports
  a fixed `scrollBound` flag with the binding; the test drives the real capture route.
- Binding the scroll position on every input subevent ended the session for a key or focus that
  scrolls the page (PageDown, Tab to a field below the fold). It is now checked before the first
  input event only.
- With `expired` no longer counting, a model that is always too slow could loop until a run
  limit. Three consecutive `expired` refusals now pause control with a message that says so.
- Continue task, stored as a user message, released the pin. The pin now ignores the first user
  message of a run started with resume.
- Any `read_chrome_tab` row pinned the turn with "do not retry", even a call rejected for its
  arguments while the tool was still offered. The note now allows one plain retry while a read can
  still start.
- `main.js` settled the pending read before the page heard about the disconnect, so the read's
  cancel event stopped the page's session silently and the cause banner never appeared.
- An unusable saved pairing was reported to the model as "pairing is remembered"; it is now
  `not_paired`.

A second review of those fixes (three areas, two skeptics per finding) confirmed six more:

- Binding the scroll position made a capture taken while the page scrolled fail as
  `read_unavailable`, which pauses the share and revokes control. A scroll-only mismatch is now
  reported as `frame_changed`, which every Relay version retries without pausing.
- The root scroll position does not cover panels that scroll inside the page (webmail, chat
  apps). The 60 s window now applies to `type` and `key`; `click` and `fill` get it only while the
  newest frame has exactly the observed pixels, the test per-action approval already uses.
- The Continue-aware turn query scanned the whole messages table for each Continue in the chat
  (about 0.1-1.5 s per call on large databases). It is now scoped to the conversation index.
- The retry note could name `read_chrome_tab` in rounds that do not offer it; it now says to retry
  only if the tool is offered.
- A tab that ended before the page's status poll saw it connect still stopped with no banner; the
  page now handles a pending automatic request in that window too.
- The slow-model test matched `[expired]` as a character class; fixed. An overtaken tab
  replacement now reports the neutral `cancelled` instead of `busy`.

Not covered by the guard: `run_command` launching a browser, an MCP browser server, `fetch_page`
of a known URL, and the coding worker. None appeared in this incident.
Covered since 2026-10-21 (audit item 15): a pinned turn refuses `run_command` lines that open a
browser, a web address or an HTML file and `mcp_call` to a browser-driving server, before any
approval (`lib/browserTarget.ts` `browserLaunch`, `browserDriverServer`); delegated and coding workers
inherit their parent turn's pin; `fetch_page` results in a pinned turn carry a "separate, logged-out
copy" note. Detection is a list of launch forms, not a sandbox. Review fixes the same day: launches
inside `{ }` blocks, assignments, `cmd /c "..."`, `-Command`/`-c` and `iex` bodies, a page run as a
command (`.\dist\index.html`, `& "report.html"`), `.url` files and dev-server `--open`/`-o` are
recognised; command acceptance checks are refused in `set_task_contract` and `verify_task`; a browser
executable or `agent-browser` only counts in command position, so `tasklist /FI "IMAGENAME eq
chrome.exe"` or `Test-Path ...\msedge.exe` run.

## The cause of `operation_failed`, found with 0.3.5 (evening)

The owner's first test with extension 0.3.5 named the failing step: `chrome.sharing.ended
reason=operation_failed op=execute detail=execute:operation_timeout`, right after the model's
first `scroll`. With Chrome and Relay side by side the same task worked; with Relay in front,
the new build also logged `screen.sharing.paused reason=chrome_read_unavailable` every ~12 s.

Cause (Chromium research and a measured lab with Chrome 155 ARM64, a separate profile and a
hidden window): Windows native occlusion makes Chrome treat a covered window as hidden. Rendering
stops; `Input.dispatchMouseEvent` waits for a frame before even sending a wheel, so it never
completes; a screenshot of a minimized window can stall until the next one is requested. Clicks,
keys and `insertText` still work. The 08:07 `operation_failed` fits the same cause.

Extension 0.3.6 keeps the shared active tab rendering with `Emulation.setFocusEmulationEnabled`
(what Playwright does), scrolls from an isolated world when the tab is not rendering, and asks
for a stalled screenshot a second time. See docs/CHROME-TAB-CONTROL.md, *Changes in 0.3.6*. In
the lab this turned a never-completing wheel into 15-45 ms and alternating screenshot timeouts
into 60-90 ms captures. Not yet confirmed through the real extension on the owner's machine.
