# Local HTTP session and native HTML verification

The desktop app authenticates all pages, static resources and API requests through
the root `proxy.ts`. `lib/security/httpPerimeter.ts` owns the route/method/body inventory,
Host/Origin checks and session validation. Adding an API also requires adding its
central policy; `tests/http-perimeter.test.mjs` detects missing methods/routes.

## Desktop

`electron/main.js` creates a new 256-bit random token before importing Next's
standalone server. The secret and exact loopback origin live only in main-process
memory (`globalThis.__sparkChatHttpSession`), shared with the Node proxy. There is
no token in a URL, config file, renderer preload or environment inherited by tools.

`electron/http-session.js` registers the app's webContents in its own session. A
native request hook strips any supplied `x-spark-desktop-session` header and adds
the real value only for the exact app origin and an authorized app frame. Requests
to other origins lose that header, including redirected requests. Hidden page
readers and verifiers use independent sessions. So does the agent's built-in
browser ([BROWSER.md](BROWSER.md)): each of its sessions is a separate in-memory
partition whose webContents are never registered, so no request from it carries
the header, and its request policy refuses the app origin outright, in every
scheme and on every loopback name for the app's port. The model reaches it only
through the `browser` tool; `/api/capabilities` only says whether it exists. The
live view's routes, `/api/browser` (`READ_POST`: a session's page as origin and
path, the agent's activity line and console errors; POST ends the session) and
`/api/browser/frame` (`READ`: the newest JPEG frame, `no-store`), need the app
session like every API and never act on the page. The renderer uses ordinary fetch,
multipart uploads, images, downloads and fetch-based SSE; it does not read the
token. A compromised app renderer can still invoke app APIs, so this boundary is
not a claim to solve XSS or a privileged same-user process attack.

The main window refuses cross-origin navigation/redirects and webviews. External
links are limited to HTTP(S) without embedded credentials. The app session only
grants sanitized clipboard writes for Copy, and only allows its own content to
download app-origin/blob exports. No clipboard read or clipboard write is required
by the HTTP verification fixture.

The central guard checks exact Host, any supplied Origin and cross-site fetch
metadata before dispatch. Production requests require the session header. JSON
actions, multipart upload and bodyless Stop/DELETE have separate policies. GET is
also authenticated. OAuth is not exempted by a path on the app server:
`lib/integrations/googleWorkspace.ts` owns a separate ephemeral loopback callback listener
with its own exact Host/path, one-use state and PKCE validation, and MCP server
sign-in (`lib/integrations/mcpOAuth.ts`) has its own listener built the same way.

## Development and standalone automation

`next dev` (`NODE_ENV=development`) permits local browser development without a
desktop token. Host must still be loopback, supplied Origin must match, and every
mutation requires the exact Origin and appropriate body type. This is explicitly
the development mode, not a production fallback. `SPARK_CHAT_DEV_URL` must also
be a loopback HTTP address.

Those checks read headers a client chooses, so `npm run dev` listens on
`127.0.0.1` only (`next dev -H 127.0.0.1`): on any other interface, a LAN client
sending a loopback Host and the matching Origin, on shared Wi-Fi for instance,
could read conversations and start runs. Do not start `next dev` without
`-H 127.0.0.1` or with another host.

A standalone production server launched outside Electron must supply both:

- `SPARK_HTTP_TOKEN`: a freshly generated 64-character hexadecimal secret;
- `SPARK_HTTP_ORIGIN`: the exact bound loopback HTTP origin, including port.

Bind the standalone/Next server to `127.0.0.1` and the corresponding port. Its
authorized native/automation client supplies `x-spark-desktop-session` on every
request, including the initial page. Never place it in query parameters, source,
logs or committed config. An unset/invalid production session fails closed with
503. A normal browser cannot open that production server without an authorized
header-capable client; use the desktop launcher or `next dev` for an interactive
window. Standalone test launchers adopt this bootstrap through
`scripts/ui-standalone-session.mjs` (`standaloneSession` for the environment,
`sessionFetch` for the fixture's own Node requests). A Playwright `route.fetch()`
re-issues the request from Node rather than through the window, so a route
handler that fetches must add the header itself.

For actual-main UI fixtures, use `page.evaluate(() => fetch(...))`: the native
session automatically authenticates it. A bare Node fetch from the fixture is
intentionally unauthenticated. `session.fetch()` without a registered renderer
is likewise not an app-frame request; privileged tests can explicitly use the
in-memory main secret for direct negative boundary checks, without logging it.

## Environment of model-run processes

Every process a model controls (run_command and background commands, the
development runtimes, and stdio MCP servers, which add only their own configured
env) starts from `commandEnvironment()` in `lib/security/commandEnvironment.ts`: the
environment the app was launched with, without any name defined in config.env or
.env.local or held in the encrypted key store, the app's internal and session
variables (`SPARK_HTTP_TOKEN`, `ELECTRON_RUN_AS_NODE`, `NODE_ENV`, Next.js
internals), a key from the app's own settings, or anything the app set while
running. PATH, proxies and the user's own variables stay because the shell is
the user's shell, not a sandbox.

`electron/main.js` records the launch environment once, before it loads
config.env. When the app restarts itself (**Try again** in the window that
reports a failed start), the next process is started with that recorded
environment, not with what this process has added to its own since
(`electron/launch-environment.js`): it would otherwise record the loaded
config, the server's port and the decrypted keys as the user's launch.

In the desktop app config.env holds no key, only `saved-encrypted:NAME`
markers: saved keys are in `config.secrets.json`, encrypted with `safeStorage`
(DPAPI on Windows), so a command that prints config.env or copies the profile
finds none. A key typed into an MCP server's address or arguments instead of
its token or env is kept encrypted too, in
`config.secrets.mcp.json`, with a `saved-secret-<id>` placeholder left in
`config.env` (docs/reports/ARCHITECTURE-DATA.md, "Keys at rest");
one in a bare URL argument that no credential flag names is not recognised and
stays plain text. A command still runs as the user, and DPAPI decrypts for any process
of that user, so the store is not a boundary against it. `lib/security/commandSafety.ts`
pauses for the owner even in Auto mode when a command, a stdio server
`install_mcp_server` would start (or a folder it would be given that holds the
profile), or a script `write_file`/`edit_file` would save reaches for the
profile folder (however the path reaches it: `..\Roaming`, 8.3 names, cmd
carets), its key files or `Local State`, or calls DPAPI/Keychain decryption,
and when a command is encoded (a literal `-EncodedCommand` body whatever the
program is called, or one read from a variable or a file) or decodes base64
and runs it. A recursive search for the key files (by name, or by a wildcard
such as `*.env` that matches them) pauses only when it may start at a folder
that holds the profile, not in a project folder given by its absolute path.
That is a text heuristic, not a sandbox:
names built at run time, other encodings, base64 decoded into a file a later
command runs, a fetched script, a script saved under a non-script extension, a
search of the whole home folder and `mcp_call` arguments (never judged) pass it
(docs/reports/ARCHITECTURE-DATA.md, "Keys at rest", lists them).

Processes only the user starts keep their own environment: the app's local
llama-server, the hardware probes, and measurement scripts run by hand such as
`scripts/probe-reasoning-budget.mjs`, which starts a llama-server on an ephemeral
loopback port from the shell it was started in and stops only that child. No model
can start them.

## Native HTML verifier

The main process installs `__sparkChatVerifyHtml` (`electron/html-verifier.js`).
The server calls it to load a workspace page in Chromium, for the page-load
check of an HTML deliverable and for the contract's `browser` checks
(`lib/review/artifactVerification.ts`, `lib/review/verification.ts`):

```ts
__sparkChatVerifyHtml(
  input: {
    file: string; root: string;
    selectors?: string[];
    assertions?: { assertion: string; selector?: string; expected?: string;
                   minCount?: number; animated?: boolean }[];
    steps?: { action: string; selector?: string; value?: string; key?: string;
              width?: number; height?: number; ms?: number }[];
    timeoutMs?: number;
  },
  signal?: AbortSignal,
): Promise<{
  passed: boolean;        // nothing in `errors`
  pagePassed: boolean;    // the page alone: no page error, no missing selector
  pageErrors: string[];   // console errors, failed and blocked loads, a failed
                          // step, a timeout
  errors: string[];       // every reason `passed` is false
  selectors: { selector: string; found: boolean; error?: string }[];
  assertions: { assertion: object; passed: boolean; matched: number;
                detail: string; elements: object[]; heldBeforeSteps?: true }[];
  blockedRequests: number;
  externalRequests: string[];
  completedSteps: number;
  cancelled?: true;       // with `terminationProof`, see Cancellation
}>
```

Assertions and steps are data, validated by one module for both sides
(`electron/browser-acceptance-contract.js`): the contract refuses a check the
verifier could not run, and the verifier validates its input again. Input
outside these limits is rejected before a window is created:

| Input | Limit |
|---|---|
| `file` | a regular `.html` or `.htm` file inside `root`, at most 2 MiB |
| `selectors` | at most 32, each 1 to 300 characters |
| `assertions` | at most `MAX_ASSERTIONS_PER_LOAD` (8), each a name from `BROWSER_ASSERTIONS`; a plain CSS selector of at most 300 characters; `expected` at most 1,000 characters; `minCount` 1 to 32 |
| `steps` | at most 24, each an action from `BROWSER_STEP_ACTIONS` (`click`, `fill`, `select`, `focus`, `press`, `reload`, `viewport`, `wait`, `wait_for`); `press` takes only the keys in `PRESS_KEYS` (Escape, Enter, Tab, Shift+Tab, Space, the four arrows, Home, End, PageUp, PageDown; no character and no shortcut); a `fill` or `select` value has at most 2,000 characters; a `viewport` is 240 to 2560 by 240 to 1600 pixels; a wait lasts 1 to `MAX_STEP_WAIT_MS` (10,000) ms |
| `timeoutMs` | clamped to the range from 250 ms to `PAGE_BUDGET_MS` (90,000 ms) |

Without `timeoutMs`, which the app's own callers do not pass, the time for one
call is `browserCheckTimeoutMs(steps)`: 5 seconds for a page without steps, and
with steps 15 seconds plus every `wait` and `wait_for`, never more than
`PAGE_BUDGET_MS`. Steps whose waits add up to more than that budget are
refused. A check with more than eight assertions on one page is split into
several loads by the caller (`browserCheckBatches`). The meaning of every
assertion and step is listed in [HARNESS.md](HARNESS.md), section 4.

**Isolation.** The verifier resolves the file under the canonical root and
creates, for every call, a new in-memory session and a hidden, sandboxed
BrowserWindow rendered offscreen. That session is never the app's: it carries
no app authentication, has no preload, denies every permission check and
request, and cancels downloads. Its storage exists only for the call; a
`reload` step keeps it, and teardown clears it. The request rule lives in
`electron/browser-policy.js` (`subresourceAllowed`), shared with the agent
browser and unit-tested in `tests/browser-electron-policy.test.mjs`:

- Local assets: files under the same root with a web-asset extension (scripts,
  styles, data, images, fonts, media, WebAssembly, 3D models and textures), at
  most 8 MiB each, and `data:` and `blob:` URLs. `..`, junction/symlink escapes,
  UNC and device paths and NTFS alternate streams are refused.
- Public GET subresources are allowed: scripts, module imports, stylesheets,
  fonts, images, media and fetch/XHR to a host that is not loopback or private,
  for example `three` from `cdn.jsdelivr.net` through an import map. Each is
  listed (origin and path, at most 20) in `externalRequests`, and a passing
  `verify_task` detail names their origins.
- Blocked: subframes, navigation away from the file, redirects, popups,
  downloads, methods other than GET, WebSockets, plugin objects, pings and CSP
  reports, URLs with embedded credentials, loopback and private addresses
  (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, IPv6 loopback,
  unique-local and link-local, IPv4 inside IPv6) and the app origin.

**What the caller can make the page do.** Nothing in the input is code. The
verifier never evaluates JavaScript that a model supplied: selectors are plain
CSS (Playwright and jQuery dialects are refused), and observations are made by
an application-owned probe (`electron/html-verifier-probe.js`) that is
installed before the page's scripts and keeps its own references to the native
DOM accessors. Steps are carried out as input to that one hidden renderer,
through the DevTools protocol: a `click` is a mouse press and release at the
element's centre, `fill` inserts text into a focused text field (the value of
a slider, a date or a colour field is set by the probe, with `input` and
`change` events), `press` sends
one of the five keys, `select` chooses an option of a native `<select>`,
`reload` loads the same file again, `viewport` sets the viewport size. The
operating system's pointer and keyboard are never used, and no step can
navigate elsewhere, run a script or reach the desktop. A step whose element is
missing, ambiguous, hidden, disabled or covered fails the check; it is not
forced.

**Errors.** Every reason a call fails is a line in `errors`, so the
`verify_task` detail is never empty: console errors with their source and line
(at most 20), `blocked: <origin+path> (<reason>)` (at most 10),
`failed to load <origin+path> (net::ERR_… | HTTP 4xx | file not found)` (at
most 10), `selector not found: <selector>`, a step that could not be carried
out with its number and action, a failed assertion with its detail, and
`HTML verification timed out (<phase>)`. `completedSteps` says how far the
steps got. URLs in errors and lists never carry a query string.

**Cancellation.** A signal that is already aborted rejects the call. One that
aborts during the call destroys the window, closes the session's connections
and clears its storage, and the call then resolves with `passed: false`,
`cancelled: true` and a `terminationProof` that names those three facts. If
the teardown cannot be confirmed, the call rejects instead.

**The network.** Because public GET subresources load, a page that takes a
library from a CDN can pass, and the check then depends on the network:
offline, the load fails with a named `net::ERR_…` reason. The CDN sees an
ordinary GET without the user's identity: `electron/main.js` gives no page the
app loads a TLS client certificate or integrated Windows sign-in (see
[BROWSER.md](BROWSER.md)). The address rule looks at the host in the URL, so a
public name that resolves to a loopback address (DNS rebinding) is not caught
by it.

**What a result proves.** A call without assertions proves that the page
loaded in Chromium without a console error, a failed load or a blocked
request, and that every listed selector matched. A call with steps and
assertions proves more: that on a fresh page in a fresh session, after exactly
those steps, each asserted observation held within the time allowed. So a
browser check can prove that a control does what the check states, for example
that after a click on one element another shows a given text.

When the steps use the page's controls, the verifier also looks at the page
before each step that uses them, the fresh page included
(`comparableBeforeSteps`). An assertion that passes, and was already true at
every one of those looks, is returned with `heldBeforeSteps: true`, and
`verify_task`
adds to its detail that a page whose controls do nothing would pass too
(`HELD_BEFORE_STEPS` in `lib/review/browserAcceptance.ts`). It stays a pass, but
it does not prove a behavior requirement (`requirementStatus` in
`lib/harness/contract.ts`); for any other requirement whether the check is
strong enough is the task owner's decision.

A result does not prove what the steps and the assertion do not state: other
inputs and other paths through the page, behavior in another browser or at
another viewport size, or the look of the page. `animated` shows only that a
WebGL canvas drew different pixels at two observations, not that the animation
is the right one. It does not prove that the check expresses the user's
requirement, or that the task as a whole is correct. File containment is not
an immutable file snapshot or an OS sandbox for unrelated shell tools; the
orchestrator supplies the intended snapshot/workspace and still owns artifact
evidence.

`scripts/ui-http-perimeter.mjs` launches actual Electron/main/Next with a separate
profile and workspace, no provider configuration and no mocked API responses. It
checks unauthorized/authorized HTTP, cross-origin/Host rejection, header stripping,
multipart upload, separate-session denial and actual HTML execution/failure/
timeout/cancellation. Its only network targets are isolated loopback servers:
Chromium's `--host-resolver-rules` maps the fixture CDN names
`cdn.spark-test.example` and `down.spark-test.example` to a loopback fixture and
a closed loopback port, so the CDN page passes with `externalRequests`, and the
404 and unreachable variants fail with the URL in `errors`.
Proof and app-only screenshot stay under ignored `tests/.tmp/native-http-perimeter-*`.
Steps and assertions are exercised by `tests/browser-acceptance.test.mjs` and,
in a real Chromium, by `scripts/native-browser-scenarios.mjs` and
`scripts/check-browser-acceptance.mjs`.

## fetch_page

`fetch_page` reads a page the model names, so it has its own outbound boundary
(`lib/tools/pageFetch.ts`): without one, text injected into a page or an email
could have the model read a local model server, ComfyUI, a router or an intranet
page and send it on with a second fetch.

- Every hop, the first and each redirect (at most five, followed by hand), is
  resolved first, and every address must be public (`publicAddress` in
  `lib/tools/publicDownload.ts`). The connection is pinned to the checked addresses,
  so a name that answers differently a moment later (DNS rebinding) does not
  reach this machine.
- A loopback or private host is read only when the user's own message in the
  conversation names it (`userNamedHost`; for a delegated or coding worker,
  the conversation that started it). Page text, tool results and the model's
  own words do not count, and a longer name does not name its prefix
  (`example.com.au` is not `example.com`, `localhost.log` not `localhost`).
  Otherwise the error tells the model to ask the user for the address and not
  to reach it another way. The built-in browser tool, outside a chat with Google
  content, opens loopback and LAN pages without this check (that is how the
  agent looks at a local dev server), so it remains a route to such pages for a
  model that tries it unprompted.
- At most 5 MiB of the decompressed body is read (`truncated` says so).
- The window's browser (`electron/page-renderer.js`), used when plain HTTP
  gets a 403 or an unrun script page, is tried only after these checks pass and
  never for a local host the user named. It runs in a sandboxed, throwaway,
  cache-less session that refuses every permission (`openExternal`
  included), device, download and pop-up, keeps navigation on http(s), and
  cancels requests to loopback and private addresses, and pages or frames whose
  host name resolves to one. Chromium resolves names itself there, so that last
  check is not pinned, and a script's request on a host name is not looked up
  at all. Every response is also judged by the address Chromium says it came
  from: on a direct connection, one from a
  loopback or private address (a name that answered differently, DNS
  rebinding) is cancelled before its body reaches the page, and the whole
  render is discarded. Through a proxy that address is the proxy's and is not
  judged. What remains open: the request has already reached the local service
  by then, and a script could have sent something on before its response was
  cancelled. At most 5 MiB of markup comes back from the window, cut in the
  page's process in a world of its own (`truncated` says so).
