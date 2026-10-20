# Development handoff — 20 October 2026

## Status and latest user report

This is an unfinished development snapshot after release `v2.1.0`
(`b7ef9a983d4ee82f3841a31e1d307e31cb5d01c6`), not a new release or a claim of
working browser automation. The main package version remains 2.1.0; the current
unpacked Chrome extension is 0.3.4.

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

The last local ARM64 preview had BUILD_ID `4m1A3P1gHxID4FcVqb5lG`. Packaging
audited 17,970 runtime files and 81 Fixer export entries; 19 helper/extension files
and compiled-source/build identifiers matched the staged and packaged versions.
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
