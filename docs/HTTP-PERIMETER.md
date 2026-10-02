# Local HTTP session and native HTML verification

The desktop app authenticates all pages, static resources and API requests through
the root `proxy.ts`. `lib/httpPerimeter.ts` owns the route/method/body inventory,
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
readers and verifiers use independent sessions. The renderer uses ordinary fetch,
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
`lib/googleWorkspace.ts` owns a separate ephemeral loopback callback listener
with its own exact Host/path, one-use state and PKCE validation.

## Development and standalone automation

`next dev` (`NODE_ENV=development`) permits local browser development without a
desktop token. Host must still be loopback, supplied Origin must match, and every
mutation requires the exact Origin and appropriate body type. This is explicitly
the development mode, not a production fallback. `SPARK_CHAT_DEV_URL` must also
be a loopback HTTP address.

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
env) starts from `commandEnvironment()` in `lib/commandEnvironment.ts`: the
environment the app was launched with, without any name defined in config.env or
.env.local or held in the encrypted key store, the app's internal and session
variables (`SPARK_HTTP_TOKEN`, `ELECTRON_RUN_AS_NODE`, `NODE_ENV`, Next.js
internals), a key from the app's own settings, or anything the app set while
running. PATH, proxies and the user's own variables stay because the shell is
the user's shell, not a sandbox.

In the desktop app config.env holds no key, only `saved-encrypted:NAME`
markers: saved keys are in `config.secrets.json`, encrypted with `safeStorage`
(DPAPI on Windows), so a command that prints config.env or copies the profile
finds none. A command still runs as the user, and DPAPI decrypts for any process
of that user, so the store is not a boundary against it. `lib/commandSafety.ts`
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
(docs/ARCHITECTURE-DATA.md, "Keys at rest", lists them).

Processes only the user starts keep their own environment: the app's local
llama-server, the hardware probes, and measurement scripts run by hand such as
`scripts/probe-reasoning-budget.mjs`, which starts a llama-server on an ephemeral
loopback port from the shell it was started in and stops only that child. No model
can start them.

## Native HTML verifier

The main process installs:

```ts
__sparkChatVerifyHtml(
  input: { file: string; root: string; selectors?: string[]; timeoutMs?: number },
  signal?: AbortSignal,
): Promise<{
  passed: boolean;
  errors: string[];
  selectors: { selector: string; found: boolean; error?: string }[];
  blockedRequests: number;
}>
```

It resolves a regular HTML file under a canonical allowed root (maximum 2 MiB),
creates a fresh sandboxed, hidden BrowserWindow and session, and grants neither
app authentication nor native/permission/storage access. HTTP(S), WebSocket,
subframe and outside-root file requests are blocked; bounded supported local
assets under the same root are allowed. Popups, downloads and navigation are
rejected. Runtime/load errors, blocked requests or missing requested selectors
fail the check. Timeout is bounded to 250–15000 ms, default 5000 ms. Cancellation
rejects; cleanup destroys the window, closes connections and clears storage.

This checks browser execution and selector presence. It does not prove an
animation works, controls behave as specified or the entire task is correct.
Functional checks must be separate. File containment is not an immutable file
snapshot or an OS sandbox for unrelated shell tools; the orchestrator supplies
the intended snapshot/workspace and still owns artifact evidence.

`scripts/ui-http-perimeter.mjs` launches actual Electron/main/Next with a separate
profile and workspace, no provider configuration and no mocked API responses. It
checks unauthorized/authorized HTTP, cross-origin/Host rejection, header stripping,
multipart upload, separate-session denial and actual HTML execution/failure/
timeout/cancellation. Its only network targets are isolated loopback servers.
Proof and app-only screenshot stay under ignored `tests/.tmp/native-http-perimeter-*`.
