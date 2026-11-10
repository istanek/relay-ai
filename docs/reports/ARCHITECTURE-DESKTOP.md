# Technical appendix: desktop, UI and local inference

Companion to the [architecture review](ARCHITECTURE-REVIEW.md). The detailed
module and runtime audit below is in English; the main overview and proposed
orchestration design are in Czech.

Source review date: 2026-09-21. Scope: the working tree on
`fix/handoff-continuation` in `sparkai-handoff-fix`, including its uncommitted
changes. The package manifest is still version **1.0.3**; that version alone does
not identify this source snapshot or imply that an installed 1.0.3 contains these
fixes. No installer, installation, provider request or new test was run to write
this document.

This document describes the desktop, UI and local-inference boundaries. See
[HARNESS-REVIEW.md](HARNESS-REVIEW.md) for agent-loop/handoff/context corrections
and [LIVE-VALIDATION-2026-09-21.md](LIVE-VALIDATION-2026-09-21.md) for the combined
validation record. Source-level behavior, automated regression coverage and real
service execution are deliberately distinguished below.

> Status note, 2026-09-22: this appendix is a dated snapshot. The "Local HTTP
> trust boundary" row in section 7 predates `proxy.ts` and `lib/httpPerimeter.ts`,
> which now require the desktop session token and a per-route method/body
> policy on every request; see [HTTP-PERIMETER.md](../HTTP-PERIMETER.md). Tool
> definitions no longer flow from `tools.ts` into the provider adapters; see
> `lib/toolTypes.ts`. Diagnostics now also have a log file (`lib/log.ts`).

## 1. Process topology and persistence

```mermaid
flowchart TD
  UI[Electron renderer: React / app/page.tsx]
  Main[Electron main process]
  Next[Next standalone HTTP server: loopback, ephemeral port]
  Native[Main-process native bridges]
  DB[(SQLite: profile/spark-chat.db)]
  Config[Profile/config.env]
  Files[Run-pinned workspace files]
  Llama[Owned llama-server child: loopback, default port 8080]
  APIs[Configured model / image / integration services]
  UI -->|HTTP JSON and chat SSE| Next
  Main -->|imports server.js into same process| Next
  Main --> Native
  Next -->|globalThis functions, no renderer IPC API| Native
  Next --> DB
  Next --> Config
  Next --> Files
  Next -->|spawn / readiness / stop| Llama
  Next -->|HTTP| APIs
```

The Electron renderer and Electron main process are separate processes. The
Next Node server and Electron main share **one process and its `globalThis`**.
There is no separate production Next child process and no preload/
`ipcRenderer`/`ipcMain` API for the page. Native operations are requested by HTTP
routes and performed through functions installed in that shared main process.

| Source | Responsibility and contract |
| --- | --- |
| `electron/main.js` | Desktop entry point, profile selection, single-instance lock, config load, native bridges, standalone server, windows and shutdown. |
| `next.config.ts` | `output: "standalone"`; build directory from `SPARK_BUILD_DIR` or `.next`; selected native/document packages remain external. Trace excludes tests, data, release staging and env files. |
| `scripts/bundle.mjs` | Completes standalone output with `.next/static` and `public`. |
| `instrumentation.ts::register` | Outside a production build, in the Node runtime, starts the scheduler and asynchronously calls `restoreLocalModel()` once through its own guard. UI startup does not wait for model restoration. |
| `lib/db.ts::db` | One `node:sqlite` `DatabaseSync` handle cached on `globalThis`, WAL journal mode and foreign keys enabled. Performs schema migration and interrupted-run recovery. |
| `lib/credentials.ts::saveConfigValues` | Replaces supplied config entries using a unique temporary file and rename, then updates `process.env`. It is not an encrypted vault for ordinary model API keys. |
| `lib/workspace.ts` | Current workspace selection, path containment, reads, atomic text writes and search. Each run stores the workspace it began with. |

### Startup sequence

1. Apply `SPARK_CHAT_PROFILE` to Electron's `userData` path if explicitly supplied;
   acquire the single-instance lock. A second instance focuses an existing
   visible window.
2. On ready, default `SPARK_CHAT_CONFIG_FILE` to `<userData>/config.env` and load
   `<userData>/config.env`. Only unpackaged development also considers the
   repository `.env.local`. An already-set process environment variable wins;
   otherwise the first candidate file providing a key wins. The config-file
   environment variable controls the write destination; `loadConfig()` itself
   reads the profile path, not an arbitrary override path. It records that path
   as `__sparkChatProfileConfigFile`: only that file gives its keys to the
   encrypted store. The server's `instrumentation.ts` then moves any plain key
   from it into `<userData>/config.secrets.json`, leaving a
   `saved-encrypted:NAME` marker in its line, and decrypts the store into
   `process.env`, above `.env.local` and below the launch environment
   (`lib/secretStore.ts`, docs/reports/ARCHITECTURE-DATA.md "Keys at rest").
3. Except when `SPARK_CHAT_DEV_URL` is used, default `SPARK_CHAT_DB` to
   `<userData>/spark-chat.db`. The DB module's fallback outside this shell is
   `<cwd>/data/spark-chat.db`.
4. Install native bridges before importing the server.
5. `startServer()` probes a free loopback port, closes that probe, sets
   `HOSTNAME=127.0.0.1` and `PORT`, changes cwd to the standalone directory and
   imports its `server.js`. It waits up to 30 seconds for HTTP success or 404,
   with two-second individual requests. This checks that HTTP answers, not that
   every integration/model is ready.
6. Create the main window at 1180 × 820, with minimum 720 × 520, and show it after
   `ready-to-show`. `nodeIntegration` is false and `contextIsolation` is true.
   There is no renderer preload. Development can instead load
   `SPARK_CHAT_DEV_URL`, whose server is started separately.

Normal Windows profile data lives below the user's roaming `spark-chat` folder.
Model files and managed runtimes live under the agent home, distinct from both
the installed application and the task workspace. The tests described below
used explicit separate profiles/databases/workspaces.

### Native bridge inventory

| Main-process function | Caller-facing behavior |
| --- | --- |
| `__sparkChatPickFolder(current)` | `dialog.showOpenDialog`; folder selection or `null` on cancel. `app/api/workspace/route.ts` exposes `canBrowse`; browser-only operation falls back to entering a path. |
| `__sparkChatOpenFile(path)` | `shell.openPath`. `/api/artifacts` POST only reaches it after resolving an existing HTML file inside the run/current workspace. |
| `__sparkChatRenderPage(url, timeoutMs, signal)` | `electron/page-renderer.js`. Hidden, sandboxed Chromium window, no Node integration, its own in-memory session per call (`spark-render-<uuid>`, no cache, cleared afterwards), images disabled, dialogs disabled, audio muted; loads a page, allows a short JS settle period and returns DOM markup. Like the HTML verifier and the agent browser (2026-10-21): every permission and device request is refused (`openExternal` included), downloads and pop-ups are dropped, navigation and redirects stay on http(s), and no request goes to a loopback or private address, nor a page or frame whose host name resolves to one; on a direct connection a response that came from such an address anyway is cancelled and the render discarded. At most 5 MiB of markup (`MAX_RENDERED_CHARS`) comes back, read in an isolated world, with `truncated` when cut. Cancellation destroys that window. The server checks the address before it calls this (`lib/pageFetch.ts`). |
| `__sparkChatSecureStorage` (also `__sparkChatGoogleSecureStorage`) | One frozen bridge: OS-backed `safeStorage` encrypt/decrypt in main only, base64 ciphertext storage, for Google credentials and the app's saved keys (`config.secrets.json`). Refuses unavailable encryption and Linux `basic_text`/`unknown` backends. No token/decrypt function is exposed to the renderer. DPAPI decrypts for any process of the same Windows user, so it guards copies, not other processes. |
| `__sparkChatOpenGoogleAuthorization(url)` | Accepts only `https://accounts.google.com/o/oauth2/v2/auth` without embedded credentials, then opens the system browser. |
| `__sparkChatBrowser.act(request, signal)`, `.close(session, reason)`, `.closeAll()`, `.hold(session)`, `.view(session)`, `.frame(session, after)` | The agent's built-in browser (2026-09-30): offscreen sessions on in-memory partitions, at most three, with the request policy of `electron/browser-policy.js`, isolated-world snapshots, trusted input and captures. Returns raw, bounded data (`lib/browserTypes.ts`). Every request that can change something on an external site is screened in main (a redirect hop of one is decided at once: on to an external site it is refused unless it continues an approved request within its site). One the agent's action caused goes at once in Auto mode, where the server passes `allowRequests` with the action, and the reply lists it in `sent` (the rest of its burst too; the action ends as the reply is built), also when the action then fails or times out, and an interrupting abort (`keepSession`) rejects with it as `acted`. In Ask mode it, or one the page sends while the user decides, comes back as `held` and goes only on the server's `act({ action: "decide" })`. In both modes a password to an external site is refused and what the page sends on its own is cancelled; `hold` keeps a session and what it holds from being closed or cancelled while the user decides; `__sparkChatStopBrowser` closes every session and refuses new ones. The server offers the `browser` tool, the browser-skill note and the `run_command` hint only while the bridge exists, and main installs it before the server starts, so a process never changes its catalog or prompt head. `/api/capabilities` only reports the bridge; the live view (2026-10-01) reads a session through `view` and `frame` (`/api/browser`, `/api/browser/frame`) and closes it, never acting on the page. Main keeps a frame (960 px JPEG, at most 4 a second) only while a viewer polled within 3 s. See [BROWSER.md](../BROWSER.md). |

These globals are internal capabilities, not an authenticated RPC protocol.
The web app still reaches them indirectly through local HTTP routes; review of
the route boundary is therefore important even though renderer Node is disabled.

### Shutdown and interrupted runs

`before-quit` prevents the first quit while shutdown hooks run. It invokes the
run/scheduler, model-download, runtime-install, MCP, development-runtime,
local-model, Google and agent-browser cleanup hooks. It then quits again,
checkpoints SQLite with `wal_checkpoint(TRUNCATE)` and closes the handle.
Closing all windows quits the app, including on macOS. The agent browser's
offscreen windows count as windows, so closing the main window also closes every
browser session, and no new one opens after that; `activate` and the folder
picker look for the main window itself, not the first window in the list. Main
also gives no page a TLS client certificate or integrated Windows sign-in
(`select-client-certificate`, `auth-server-whitelist`; see BROWSER.md).

`lib/runs.ts` stores active `AbortController`s in a process-global map; the run
row and messages are persisted. `shutdown()` aborts active runs, stops downloads,
waits up to ten seconds for active-run disposal and disconnects MCP. On later DB
opening, `recoverInterruptedRuns()` marks a stored running run as `interrupted`
only if its recorded `owner_pid` is no longer alive. It does not resume executing
that run automatically. A unique partial DB index enforces one running run per
conversation.

The lifetime contract is therefore: **a run survives UI navigation or observer
disconnect while the owning process is alive; it does not survive process exit
as an executing job.** A stored interrupted task can be continued explicitly.

## 2. Chat/UI ownership, stream protocol and reset

### Authoritative and transient state

| State | Owner / persistence |
| --- | --- |
| Conversation, message, tool-result, run, bot snapshot, plan, contract, receipt | Server SQLite. `listRuns()` is chronological by `rowid` ascending. |
| In-flight agent execution, cancellation and approval waits | Server process (`lib/runs.ts`, `lib/execution.ts`, approval manager). |
| Per-conversation view: opened conversation, loading flag, turns, running/stopping/run ID, plan, contract, context, elapsed, preview target/notice/closed run, routing check/offer | One `useReducer(chatViewReducer, EMPTY_CHAT_VIEW)` in `app/page.tsx`; the pure reducer and the state type live in `lib/chatView.ts`, the turn mapping in `lib/chatTurns.ts`. |
| Selected conversation/bot id, sidebar list, composer drafts, app-wide notice (`uploadError`) | React state/refs in `app/page.tsx`; selected preferences also have DB/localStorage mechanisms. Composer drafts are keyed per chat/new-chat context. |
| Streaming partial code | Bounded process-global `lib/codeProgress.ts` map; not a durable event log. |
| Artifact contents | Files in the run-pinned workspace. Receipts record paths/hashes; they do not embed every file version. |

`Home` in `app/page.tsx` coordinates these states. It remains a large component
with lifecycle logic, model management, settings entry points, conversation
rendering and composer handling together; since 2026-09-22 the per-conversation
view is one reducer and the turn mapping is a pure module, while correctness of
late events still depends on the navigation/observer guards described below.
The refactor was verified with `tests/chat-view.test.mjs`,
`tests/chat-turns.test.mjs` and the mocked Electron scripts
`ui-conversation-reset`, `ui-delegated-routing`, `ui-desktop-feedback` and
`ui-handoff-views` on `.next-preview`, not with a live model run.

### Run creation and observer contract

`app/api/chat/route.ts::POST` resolves an existing conversation and bot, rejects
an already-running conversation, validates message/attachment size, resolves the
bot model or request/default choice and rejects a changing local model. It then
calls `beginRun()` with an immutable run workspace. A resumed task uses the last
run's workspace. A fresh task clears the old plan and contract; every new run
clears prior verification before storing its user message.

Chat attachments are also workspace files (`lib/attachmentFiles.ts`). The
upload route keeps each original byte for byte under the agent home's
`tmp/uploads` and gives its attachments an `upload` id; the chat route, before
storing the user message, copies each sent original into `attachments/` at the
root of the run's workspace through `resolveInside` (the file tools'
confinement), then deletes the pending copy. A removed attachment is never sent,
so it is never written; unsent originals are swept after a day, at app start
(`instrumentation.ts`), every hour and on the next upload. Names are basenames
with Windows-invalid characters, invisible direction and zero-width marks and
device names replaced, trailing dots/spaces removed and a 100-character cap; a
different file is never overwritten (`-2`, `-3` …). A file in `attachments/`
that already holds the same bytes (sha256) is reused under its own name, so a
screenshot pasted twice, with two clipboard names, is one file. The attachment
row stores `workspace_path` (or `save_error`), and the model reads it on the
line it already gets: `Image attachment: hero.png (attachment_id: …, saved as
attachments/hero.png)` or `--- attached: brief.pdf (saved as
attachments/brief.pdf) ---`. The path is relative to the workspace of the run
that saved it; a request in another workspace (the default workspace changed)
gets the full path there instead. Rows without a path render exactly as
before. A failed save does not stop the message. Settings > Agent > Save chat
attachments into the workspace turns this off (`harness.settings.saveAttachments`);
the setting when the message is sent decides, so the upload keeps the original
either way, and a message sent with it off drops the original. With it on, an
attachment that came without a kept original says so on its chip.

The response is `text/event-stream`. `executeRun()` owns the execution; request
abort/cancel only prevents further enqueues to that observer. **Closing a panel,
switching bots or aborting the fetch is not a Stop operation.** Stop uses
`POST /api/runs/[id]/stop`; a process cannot stop a running row owned by another
app process through its own controller map.

`lib/types.ts::StreamEvent` is the shared discriminated union:

- `run`, `plan`, `contract`, `context`, `stats`, `title`, `error`, `done` describe
  execution and task presentation.
- `speaker { messageId, bot }` creates a response segment with explicit bot
  identity. `delta`, `thinking` append to the current segment;
  `replace_reply` can remove a rejected segment.
- `handoff { messageId, handoff }` decorates that specific response segment.
- `stage` updates a tool step by its ID and state.
- `code_preview { preview }` carries the typed preview described in section 3.
- `attachment_files { files }`, the first frame when attachments were sent, puts
  each saved path (or the reason it was not saved) on the new turn's chips by the
  ids the composer sent.

`toTurns()` reconstructs the same presentation from persisted messages/runs.
`GET /api/conversations/[id]` returns the conversation, non-tool messages with
bot snapshots and attached tool summaries, runs, current plan/contract and the
current code preview. It derives a completed handoff from the persisted
`handoff_to_bot` tool result, not from assistant wording alone.

Response attribution is based on `speaker`/message `bot_snapshot`, not simply
the selected bot tab. Handoff continues in the same chat; conversation/sidebar
ownership is a separate concern and this fix does not redesign it. An assistant
sentence saying “waiting for approval” is not evidence that the approval manager
is actually pending. The reported Picaso-to-Mia failure was traced to real
recipient behavior after a completed handoff, not merely a stale displayed name;
the execution-side correction is covered in the harness review.

### Pending approval UI

`app/ToolApproval.tsx` is keyed by conversation/run and mounted only for a
running displayed task. It polls `/api/tool-approvals?conversationId=…` once a
second, selects a request matching the run ID and aborts on unmount. A handoff
shows sender, recipient, reason and `Transfer to …` / `Keep …` actions. A normal
tool approval shows its arguments and approval/rejection actions.

The decision POST requires same-origin JSON plus `{ id, runId, approved }` and
returns a conflict for an invalid/stale decision. The run's execution timeout is
paused while waiting for user review through `pauseRunForApproval()`; this is
separate from UI polling.

### Reset and race invariants

The central `detachView()` synchronously increments `navigationRef`, aborts the
routing/stream observers, nulls `abortRef`, `routingRequest` and `reviewOpener`,
clears `streamingRef`, dispatches `detach` and clears `uploadError`. `detach`
returns `EMPTY_CHAT_VIEW`: opened conversation, loading flag, turns, running,
stopping, run ID, plan, contract, context, elapsed, preview target, notice,
closed preview run, routing check and routing offer. Clearing turns also clears
the old activity bar's stage.

Rule: any new per-conversation presentation is a field of `ChatViewState` with
a value in `EMPTY_CHAT_VIEW`, never a sibling `useState`; the type checker then
refuses a field without a reset value. App-wide notices (`uploadError`) and all
race refs stay outside by design. The reducer is not a race guard: the
`navigationRef`/`abortRef`/`activeIdRef`/`conversationListRevision` checks stay
at the call sites and decide whether an event may reach `dispatch` at all. The
`streamEvent` switch is exhaustive, so a new `StreamEvent` variant in
`lib/types.ts` fails `npm run typecheck` until `lib/chatView.ts` handles it (a
`return state` case is acceptable). The four site effects of stream events
(preview from `code_preview` and `run`, sidebar and bot tab from `handoff`,
sidebar title from `title`) remain in `apply` next to the dispatch.

New chat, successful deletion of the currently displayed chat, and navigation
to another chat use this reset. Bot switching either opens that bot's remembered
chat or enters a new clean chat through the same path. It preserves drafts for
other chats; deleting a chat removes its own draft and remembered bot-chat link.

Race defenses are intentionally layered:

1. `activeIdRef` updates synchronously alongside the selected ID. If a DELETE
   finishes after navigation, it removes the deleted row/draft but only resets
   the view if that view still shows the deleted ID.
2. `navigationRef` rejects old open/recovery/poll snapshots after navigation.
3. Every streaming `apply()`/turn update checks that its controller is still
   `abortRef.current`. An already-buffered event cannot revive the old plan,
   activity, reply or image preview after detaching.
4. `conversationListRevision` rejects sidebar reads which began before a
   successful create/delete mutation, preventing reappearance of a deleted row.
5. Stop/delete errors are scoped to the navigation which initiated them, except
   a deletion held back for Undo: it is sent when its time is up, whatever is on
   screen by then, and says why it failed wherever the user is.

The server refuses deletion if that conversation or its delegated family still
has an active run. Worker conversations are read-only through the ordinary
rename/delete endpoints. Deletion removes conversation history/journal entries;
it does **not** delete the workspace's generated artifacts.

A deletion the page holds back for Undo (`lib/undoableDelete.ts`) is also
registered with `POST /api/conversations/[id]/hold` (`DELETE` there is Undo; the
chat's own DELETE ends it too). A window closed within the Undo time cannot be
relied on to send the DELETE: its keepalive request comes from a webContents
being torn down, gets no session header (`electron/http-session.js`) and is
refused. The server's shutdown (`lib/runs.ts`) therefore deletes what is still
held, through the chat's own DELETE and its checks, once the runs have stopped.
Holds live in memory and lapse shortly after their Undo time
(`lib/heldDeletions.ts`).

Reopened active chats use 1.5-second snapshot polling while visible and no direct
stream is attached. The sidebar refreshes every two seconds. When a direct SSE
observer ends, a final guarded fetch reconstructs durable state; if the run is
still active, polling continues. There is no SSE event-ID replay protocol.

### Adjacent desktop UI contracts

- `app/CodeBlock.tsx`: every fenced block has Copy. Only a declared language
  outside `text/txt/plaintext/plain/prose/none/markdown/md` offers Review code.
  This is a language-tag rule, not semantic analysis of the prose.
- Composer image paste in `app/page.tsx`: image file items enter the existing
  upload pipeline. Pure-image paste prevents default; text-containing paste is
  left to the browser, preserving ordinary text behavior and the current draft.
  Pasted uploads are marked `source=clipboard`; Chromium names clipboard
  pictures `image.png`, so those get a readable name such as
  `screenshot-2026-09-29-2315.png`. A sent chip shows its saved workspace path
  (full location in the tooltip) or a short "not saved to workspace" note.
- `app/BotSettings.tsx` (the actual current filename, not `BotEditor.tsx`) and
  `app/bots.css`: scrollable settings body with Save/Cancel outside that scroll
  body; the supplied bot-scoped memory/history content expands inside it.
- Bot status prioritizes any running chat. Otherwise only the most recently
  ended run with `lastRunStatus === "completed"` produces a green completed
  indicator. Failure/stopped states do not get that check. Working pulses in
  CSS and honors reduced-motion preferences.
- `app/interface.css` defines separate light/dark selection background and ink.

## 3. Artifacts, generated images and preview continuity

### Typed path from tool to panel

`lib/types.ts::CodeProgress` has
`{ id, runId, root, path, content, phase, operation, sha256? }`, with phases
`generating | saved | not-saved` and operations `write | edit`.

`lib/codeProgress.ts::codeProgressReporter` observes incomplete top-level
`write_file`/`edit_file` JSON string fields for visual progress only; it does not
execute them. Updates are throttled to 120 ms. `publishCodeProgress()` retains
only the most recent preview for each of at most 12 runs and emits the SSE
event. Unfinished generation is marked `not-saved` when its run ends.

After `generate_image` successfully saves a verified image, `lib/tools.ts`
publishes a `saved` CodeProgress event with the image's path/root/run ID/hash
and empty text content. The image bytes are never encoded into code-progress
text. The tool result also feeds the durable receipt.

In `app/page.tsx`, `previewTarget()` maps saved previews to a `ReviewFile` and
unfinished previews to a draft. `showAutomaticReview()`:

- respects an open editor's edit lock;
- respects the user's explicit close for the same run;
- deduplicates identical saved targets by kind/path/root/run ID/hash, avoiding
  repeated blob requests or flicker from identical polling snapshots.

`app/CodeReview.tsx` chooses a draft text view, file text/Markdown view, image
view or snippet. Image detection is extension-based for panel selection; the
server verifies actual binary type before serving the content.

### Reopen and stale-event protection

`GET /api/conversations/[id]` selects
`runs.find(status === "running") ?? runs.at(-1)` for its in-memory code preview.
This corrects the previous `runs[0]` selection, which returned the oldest run
because DB run ordering is ascending.

The UI independently checks a returned preview's `runId` against the active run
or latest finished run. After completion/restart, `artifactFromRun()` uses the
**last run's** receipt and its last Markdown or image change. It intentionally
does not fall back to an earlier run if the newest run has no such artifact.
It is a single automatic preview, not a persistent multi-artifact gallery. HTML
and other code files remain available through Workspace/code review; the
completed-run auto-open predicate currently includes Markdown and images only.

Late SSE events are blocked by the controller guard and stale snapshots by the
navigation guard. Thus a generated image from a background chat cannot switch
the panel of the chat the user has since selected. Explicitly closing a preview
is remembered only for the current mounted navigation state, not permanently.

### Binary and filesystem contract

| Source/API | Contract |
| --- | --- |
| `lib/imageGeneration.ts::generateImageBytes` | Saved image endpoint/model are independent of the chat model. POST one image (`n: 1`) to a validated relative API path, default `/images/generations`, with a five-minute combined timeout and no automatic retry. Expects Images API JSON containing base64 bytes or a public download URL. |
| `lib/publicDownload.ts` | Public URL downloads use their own destination/redirect restrictions rather than treating arbitrary returned URLs as trusted. |
| `lib/artifacts.ts::saveImageArtifact` | Maximum 24 MiB; accepts PNG/JPEG/WebP/GIF signatures; creates `images/generated-<uuid>.<ext>` with exclusive create, computes SHA-256 and verifies it by reading the saved file. |
| `generateImage` | Sharp metadata validation with a 40-million-input-pixel limit; returns dimensions (accounting for EXIF orientation), model/provider and the saved artifact metadata. Supports new images, not editing an input image. |
| `GET /api/artifacts?file=&root=&runId=` | Resolves the run's stored workspace when a run ID is present, rejects missing run or mismatched expected root, then uses `resolveInside`. Returns binary MIME, no-store, nosniff, restrictive content CSP and `x-artifact-sha256`. |
| `app/ArtifactPreview.tsx::ImagePreview` | Builds the query with `URLSearchParams` (including Windows backslashes), fetches a blob with cancellation, revokes its object URL on cleanup and warns if the current hash differs from the receipt hash. |
| `POST /api/artifacts` | Same-origin JSON; opens only an existing workspace `.html`/`.htm` through the native file bridge. It does not automatically execute every generated artifact. |
| `PATCH /api/workspace` | Explicit text editing: run-pinned root, expected SHA-256, maximum 2 MiB, refusal while an agent is working in an overlapping workspace, atomic write and verification invalidation. |

Markdown preview blocks external image URLs; relative images go through the
artifact route. HTTP(S) links open externally. Artifacts are mutable workspace
files, so a receipt hash is historical evidence; the panel's hash comparison is
what detects later changes. A run-specific path does not mean versioned storage.

## 4. Model catalog, Ollama and local llama.cpp

### Three independent concepts

1. **Downloaded inventory**: files in the managed model library and configured
   external model directories. A file being present does not mean it is serving.
2. **Local runtime state**: an owned child process and an HTTP readiness check.
3. **Connections/catalog**: endpoints and the models they currently advertise,
   used by chat/model selection. Network Ollama is its own connection and does
   not require a local Ollama installation.

`lib/provider.ts::readConfig()` reads named `LLM_ENDPOINTS` and per-ID
`LLM_<ID>_URL/LABEL/TYPE/KEY/MODEL` values. Supported types are `openai`, `ollama`
and `anthropic`. Without named endpoints it supplies the legacy single endpoint,
labelled `Model`, defaulting to local Ollama at `127.0.0.1:11434/v1`. This explains
why a generic **Model — Offline** row can exist independently of a working LAN
Ollama or downloaded GGUF. A removed/default configuration must be examined
separately from llama readiness; deleting an installed Ollama executable does
not itself remove a configured/default endpoint.

`GET /api/models` calls `lib/modelDiscovery.ts::listModels` for configured
connections and merges `lib/ollamaDiscovery.ts::discoverOllama` results. It
deduplicates a discovered origin against configured origins. List requests use
four-second timeouts; Ollama can fall back to `/api/tags`, and Anthropic follows
bounded pagination. An explicitly configured model is inserted even if absent
from discovery; therefore a catalog entry alone is not proof of inference health.

LAN discovery, when enabled, probes loopback plus at most two connected private
IPv4 /24 neighborhoods, narrowed by subnet masks; up to 32 probes concurrently,
450 ms each and a 6.5-second overall deadline. Responses are bounded to 1 MiB
and 500 models per host. The in-process result cache lasts 60 seconds; known IDs
are persisted so a brief outage does not invalidate a selected endpoint. The
discovered connection carries no other provider's API key.

`ensureLocalModelConnection()` in `lib/localModelConnection.ts` runs only after
successful local load/restore. It reuses an OpenAI-compatible connection at the
same normalized URL or appends `local_llama[_N]` labelled `Local · llama.cpp`,
preserving existing configured/default connections and credentials. It enforces
the 16-connection limit and can report “loaded but connection could not be
saved.” No success should be inferred solely from adding that row.

### Local state contract

`lib/localModels.ts::LocalServerState` is:

```ts
{
  running: boolean; occupied: boolean; ours: boolean;
  pid: number | null; port: number; model: string | null; baseUrl: string;
  loading: string | null; error: string | null; restoring: boolean;
}
```

| Field | Meaning |
| --- | --- |
| `running` | `/v1/models` returned a nonempty first model ID and no load is currently pending. Mere HTTP 503, an existing executable or a live child PID is insufficient. |
| `occupied` | Some HTTP response was received from the port, including 503. This is not a raw TCP port-ownership check. |
| `ours` / `pid` | A child PID recorded by this app is alive. Only such a process may be stopped by the manager. A foreign healthy server may be `running: true, ours: false`. |
| `loading` | Model name for a pending load; UI must show Loading/Restoring rather than Serving. |
| `error` | Last manager failure, initialized from persisted `models.lastError`; survives reopening settings and process restart. |
| `restoring` | Startup restoration is in progress; it is not a separate readiness guarantee. |

`GET /api/local-models` returns inventory plus `{ server, connection? }`.
`GET ?status=1` omits disk inventory. It is observational with respect to starting
the model, although detecting an unexpected child exit can persist its error.
`POST { file }` loads an inventoried GGUF and returns updated state/connection;
safetensors receives an explanatory conflict because it needs a different
serving runtime. DELETE stops/cancels an owned load or server. Load and Stop
refuse while **any** DB agent run is active, including background/cloud runs;
the guard is deliberately broader than only local consumers.

### Load, reload, restore and Stop

`changeLocalModel()` serializes transitions. `loadLocalModel()` validates that
the requested model is in inventory, checks runtime availability, waits for any
previous stop, refuses an occupied foreign HTTP server, and fully awaits its own
previous child exit before replacement. Generation counters plus an
AbortController prevent an old preflight/child error/exit callback from changing
the state of a newer load.

The child uses `spawn()` with `windowsHide`, no detached process, ignored
stdin/stdout and captured stderr. Arguments include the absolute model file,
alias equal to the inventory name, loopback host, `LLAMA_PORT` (default 8080),
GPU layers (`LLAMA_NGL`, default 99), `--jinja`, and a context size: the local
connection's Server context window, else `LLAMA_MAX_CTX` while that is empty
(raised to the smallest window the agent's tools and a short reply need,
`minimumLocalWindow()`), else the Agent context window, never above readable
GGUF trained-context metadata (`launchContext()`). The window saves on its own
as soon as it changes (Settings > Local models or the Local · llama.cpp
connection, `app/api/local-models/window/route.ts`), through the same
connection values as Save settings; both write `LLAMA_MAX_CTX` as a copy of the
connection's window (empty when the field is), because older versions of the
app start the model from it alone; this version never lets the copy decide.
Hybrid, sliding-window and recurrent GGUFs
(`full_attention_interval`, `attention.sliding_window` or `ssm.*` keys) also get
`--checkpoint-min-step 1024` and `--ctx-checkpoints 8` (`--swa-checkpoints` on
builds that know only that spelling) when the binary's `--help`, read once per
build, lists them and neither `LLAMA_EXTRA_ARGS` nor llama-server's own
variables set them: each checkpoint copies the state the model cannot roll back
(75 MiB for Qwen3-Coder-Next, 150 MiB for Qwen3.8-27B), and b10360 keeps 32 per
slot by default. `local_model.spawned` logs the window, what limited it and both
flags' values; `local_model.ready` logs the n_ctx and slots the server reports.

Readiness waits for the expected alias plus a live owned PID. The default load
deadline is ten minutes; probes have a 2.5-second timeout and are separated by
250 ms. Only success saves `models.lastLoadedFile`. Bounded stderr complaint
lines become a useful persistent error on early or late process exit. A failed
load does not create a Serving state merely because the process briefly existed.

`stopLocalServer()` aborts loading and invalidates callbacks, kills only the
recorded owned PID and waits for exit (default ten seconds, configurable and
bounded to 30 seconds). If it cannot confirm exit, it reports a failure and does
not start a replacement. Explicit Stop clears the saved startup model and error.
Shutdown/internal reload use `preserveSelection: true` instead.

`restoreLocalModel()` is attempted once per process for the last successful
selection. It neither downloads a missing runtime nor takes over a foreign
server, and has no retry loop. It saves/repairs the local connection only on
readiness. Preflight failures can retain the selection for a future startup;
actual load/child failures pass through `reportFailure()` and normally clear it.
Stopping disables startup restoration. Quitting normally preserves a successful
selection. Startup restoration never silently selects local over a chosen cloud
model; an explicit Load can select it.

### UI freshness

The catalog refresh is separate from local health polling. `refreshModels()`
aborts its older catalog request; settings saves invalidate it before refreshing.
Existing selection takes precedence over remembered/fallback choices, so a
temporarily missing model remains visibly unavailable rather than silently
switching providers.

`watchLocal` watches settings-open, selected loopback OpenAI connection, pending
load or local UI operation. Status polling is every 2.5 seconds while loading or
ten seconds otherwise, avoids hidden-page work, and refreshes the wider model
catalog only on a meaningful readiness transition. A revision/controller guard
prevents an older inventory/status result from overwriting newer operation
state. Wider catalog refresh is also performed every 60 seconds while visible;
the fast health poll does not repeatedly scan the LAN.

`app/ModelPicker.tsx` overlays fresh local health on the possibly older catalog:
loading/offline local connections expose no selectable model, pinned entries
remain visible but disabled with loading/unavailable text, and empty/error
connection rows remain as diagnostic rows. The footer connection count includes
only connections with models, so it may be smaller than the number of rows.

## 5. Windows x64 / ARM64 runtime and packaging

`lib/nativeRuntime.ts::nativeArchitecture()` uses Windows
`PROCESSOR_ARCHITEW6432`, then `PROCESSOR_ARCHITECTURE`, then `process.arch`,
normalizing AMD64/x64 and ARM64/aarch64. This allows OS-native selection even
when the Node/Electron process is emulated. Automatic llama.cpp/“Unsloth GGUF”
setup is implemented for Windows x64 and ARM64; the Unsloth choice uses the GGUF
llama.cpp path, not a Python Unsloth installation. vLLM/SGLang/Ollama/LM Studio
are separately managed services, not automatically installed by that path.

`llamaExecutable()` checks the saved DB path, then `LLAMA_SERVER_EXE`, then a
managed portable location, with legacy `C:\\llama\\llama-server.exe` fallback on
Windows. Per-directory model configuration can select its own executable.

For a fresh managed installation:

1. `cudaVersion()` reads `nvidia-smi`. If unavailable, Windows CIM checks whether
   an NVIDIA GPU exists; detected NVIDIA with unreadable driver is an explicit
   error, not a silent CPU fallback.
2. Fetch the official `ggml-org/llama.cpp` release catalog, at most ten releases.
   `chooseWindowsAssets()` accepts numbered `bNNNN` builds, skips drafts,
   matches the exact Windows architecture and CPU/CUDA naming, and chooses the
   highest compatible available CUDA variant with matching dependency archive.
3. Require official asset URLs, declared sizes and SHA-256 digests. Redirects
   are HTTPS-only through a fixed GitHub asset-host allowlist. Downloads are
   byte-counted and hashed; disk capacity is checked before extraction.
4. Extract with a fixed PowerShell script whose paths are environment values.
   Validate every ZIP entry first: no absolute/traversal/link/device/colliding
   entries, bounded count and expanded size. There must be exactly one server.
5. `assertNativePE()` checks PE machine type (`0x8664` x64 or `0xaa64` ARM64).
   Execute `--version`, and for CUDA require `--list-devices` to expose a CUDA
   device. Activate a uniquely named managed directory and persist its path
   only after these checks and a configuration-race check.

Existing/custom executable paths are reused when present; the fresh-install PE,
version and device checks are **not rerun on every Load**. Presence therefore
does not establish that an already configured ARM64/x64 executable is suitable
for the current machine or model. Old runtimes may also lack a GGUF quantization
or architecture even when their PE architecture is correct. Load stderr is the
current diagnostic path for such failures.

`scripts/release.mjs` supports explicit x64/ARM64 targets, defaults to both, and
uses isolated `.next-release` staging. It copies complete runtime dependency
closures and architecture-specific `@napi-rs/canvas`/Sharp native packages with
lockfile-integrity checks. It audits staged and packaged contents and excludes
private config/env data. Windows output is per-user NSIS with app data retained
on uninstall; the current configuration disables executable signing and
publishing. macOS targets exist but require a Mac and have separate signing/
notarization limitations in the script. A cross-architecture package configuration
or an archive integrity check is not a native execution test.

## 6. Evidence matrix and limits

The evidence below was collected before this documentation-only task. Temporary
proof files are ignored under `tests/.tmp`; they are not a shipped telemetry
feature. Their paths identify local evidence available for review, not portable
artifacts guaranteed in every checkout.

| Boundary | Evidence already obtained | What it does not establish |
| --- | --- | --- |
| Windows x64 llama load and real handoff | Real existing CUDA x64 runtime, Qwen3.8-27B-UD-Q4_K_M at 32k context, separate loopback port; cloud DeepSeek → local Mia/Qwen task completed in 209 s, ten model rounds and 12 tool calls; real HTML rendered/animated with pause/resume. `tests/.tmp/live-handoff-e2e/result.json`. | Not all Qwen sizes/quantizations, fresh upstream installer downloads, ARM64, or every driver combination. |
| Real chat deletion/reset and code review | `scripts/ui-real-local.mjs` ran actual `electron/main.js`, actual Next and APIs, no route stubs. It copied only the genuine completed handoff DB, opened its real plan and `visualizer.html`, deleted through UI, obtained API 404 and clean plan/activity/preview state. Original DB hash stayed unchanged. `tests/.tmp/real-local-ui-1790022508080/proof.json`. | This deletion check made no new model/provider request; it reused genuine prior model output. It is not an OS process-restart durability stress test. |
| Real UI upload and small settings window | Same actual-main fixture uploaded PNG bytes through the real paste handler/upload API, preserved draft, verified ordinary text paste was not intercepted, and saved bot settings at 800 × 480. Actual code review opened the generated HTML. | The fixture dispatched clipboard events; it did not mutate/read the user's OS clipboard or test a physical keyboard paste. Native test sizing can force below the normal main-window minimum height. |
| Native OS clipboard preflight | Read-only Win32 format enumeration found eight formats, including OLE DataObject/private data and native bitmap formats. Clipboard sequence remained 1840 → 1840; no contents were read and nothing was written. `tests/.tmp/native-clipboard-inspection-1790024471953/proof.json`. | Full restoration of every existing native/OLE format through the available clipboard API could not be guaranteed. Per the preservation requirement, no overwrite, `webContents.paste()` or physical Ctrl+V test was attempted. The native OS clipboard → application paste boundary remains unverified. |
| Navigation races and automatic image preview | `scripts/ui-conversation-reset.mjs` uses native Electron with mocked API/SSE fixtures: partial-plan delete, new chat, bot switch, stale sidebar/snapshot/stream, late DELETE, Windows image paths, auto-open, reopen and mismatched-run rejection. `tests/conversation-preview.test.mjs` covers current/latest preview selection. | Strong deterministic regression coverage, but not real image service generation or real model execution. |
| Real MCP mutation boundary | `scripts/verify-real-mcp.mjs` used production tool dispatch/client plus an actual separate SDK stdio server (`tests/fixtures/mcp-mutation-sdk.mjs`) and real file mutation. Old verification cleared, contract weakening rejected, subsequent verification failed. `tests/.tmp/real-mcp-1790022257100/proof.json`. | No LLM participated. This validates process/filesystem/acceptance mechanics, not model judgment or external MCP services. |
| Full context-pressure coding | Combined validation records real compactions and historical-argument recall. The generated app was independently checked in an actual browser. | **The full stress task failed**: invalid JSON/nonworking animation remained, and Continue exhausted more rounds without repair. Current guards and passing regression tests must not be described as a live reliability pass for that task. |
| Real generated-image end-to-end path | `scripts/ui-real-services.mjs` is prepared for actual main/cloud/image execution. | **Not executed.** Automatic approval review blocked the potentially billed request pending explicit user confirmation. No real generated-image-service → bytes → automatic-panel result is claimed. Intended image destination metadata was `inference-api.nvidia.com`, model `openai/openai/gpt-image-2`; no key/payload content is recorded here. |
| Native ARM64 | Source has asset selection, PE verification and packaging branches; automated coverage exercises relevant logic. | No native ARM64 host execution was performed. Compatibility is an implementation intention, not measured live evidence. |

Useful app-only screenshot evidence in the real-main directory above:
`real-model-plan-before-delete.png`, `real-model-artifact-code-review.png`,
`real-model-plan-deleted-clean.png`, `actual-small-save-footer.png`. These were
captured from Electron web contents, not from the user's desktop or running
installed application. The generated-image screenshot under
`tests/.tmp/ui-conversation-reset/generated-image-preview.png` is explicitly
from the mocked fixture.

The combined validation report records a 391/391 supplementary suite,
TypeScript and isolated production build/bundle success. These are supporting
checks; they do not override the failed live context stress task or fill the
pending paid-image and ARM64 gaps. No installer was produced as part of this
review request.

## 7. Review targets and remaining architectural risks

These are source observations or limits to investigate, not assertions of an
exploited vulnerability. No production changes were made to address them while
writing this document.

| Area | Current observation / independent review question |
| --- | --- |
| Local HTTP trust boundary | The server binds loopback, but there is no desktop session nonce/authentication layer in the reviewed routes. `sameOriginJson()` checks JSON content type and supplied Origin against Host; a missing Origin is allowed for native clients. Some mutations (`/api/chat`, conversation PATCH/DELETE, local-model DELETE) do not call that helper. Review route-wide browser-origin/Host consistency and localhost access assumptions rather than assuming loopback makes every request trusted. |
| External navigation | `createWindow()` forwards `setWindowOpenHandler` targets to `shell.openExternal` without a scheme allowlist. There is no explicit `will-navigate` guard in this file. Review allowed protocols and navigation policy; native file opening already has its separate HTML/workspace check. |
| Shared main/server process | Synchronous SQLite, filesystem work, package initialization or a fatal server failure can affect the Electron main event loop. There is no supervisor or independent server crash recovery boundary. |
| Server startup port | `freePort()` releases its reservation before the standalone server binds; there is a small race. No bind-retry loop is present in `startServer()`. |
| Shutdown completion | Main uses `Promise.all(...).catch(...).finally(quit)` with no overall timeout. One rejection can move toward quit while sibling cleanup is still settling; an indefinitely pending hook can delay quit. The run cleanup itself has a ten-second wait. |
| Process ownership | Ownership/liveness uses recorded PIDs and `process.kill(pid, 0)`, not an OS process handle plus executable/start-time identity. Review PID reuse, forced termination and orphan scenarios before strengthening guarantees. |
| Health versus inference readiness | `/models` plus alias/PID verifies serving registration, not a successful token-generation request or available memory under the next long context. A child can still fail after readiness. Current errors/polling report that state; there is no automatic restart/retry loop. |
| Port occupancy | `occupied` detects HTTP responses. A non-HTTP listener or blackholed port may time out and look unoccupied until the child reports bind failure. |
| Existing runtime validation | Automatic install validates PE/device compatibility; already saved/custom executables bypass those install checks. There is no universal model-quantization/build compatibility database or automatic runtime upgrade for an incompatible GGUF. |
| Runtime flags | `LLAMA_EXTRA_ARGS` is split on whitespace; quoted values containing spaces are not parsed as shell-style argument groups. |
| Connection equivalence | Local URL normalizers generally collapse `localhost` to `127.0.0.1` and trim slashes, but do not fully canonicalize equivalent IPv6/host variants. Inspect possible duplicate connections or missed fresh-health overlays for custom loopback URLs. |
| Catalog availability | A configured exact model can remain advertised when discovery fails; pinned unavailable entries and empty rows are intentionally retained. UI “Offline” and aggregate counts are diagnostic conventions, not proof of installed software or authentication health. |
| UI state density | The per-conversation presentation is one reducer state (`lib/chatView.ts`, unit-tested in `tests/chat-view.test.mjs`), so a forgotten reset is now a type error rather than a ghost panel. The remaining density is the orchestration callbacks and refs in `Home`; new asynchronous callbacks must still preserve the navigation/controller ownership checks before dispatching. |
| Preview durability | Live draft previews are in memory with 12-run retention. Completion relies on receipt references to mutable files. There is no persisted draft replay, file-version archive or multiple-preview history; the latest eligible artifact wins. |
| Polling scale | Sidebar polls every two seconds; reopened running chat 1.5 seconds; approvals one second. Some polling pauses when hidden, while sidebar/approval refreshes are not uniformly visibility-gated. This is bounded per UI, not an event-driven multi-window subscription model. |
| Approval status versus prose | Only the approval manager and persisted tool result establish approval state. Model text can be stale or incorrect, as the real handoff incident demonstrated; response labels alone do not diagnose the agent loop. |
| Platform claims | x64 execution was measured here. ARM64, macOS native dependency loading, signing/distribution policy, crash recovery under real process kills and paid image generation remain separate validation work. |

For independent review, follow one concrete path at a time: desktop startup to
its first API call; fresh load to a verified catalog entry; owned reload through
confirmed child exit; a switched/deleted chat receiving a late event; and a saved
artifact reopened after process restart. The contracts above identify the source
and the existing evidence for each boundary without treating unexecuted scenarios
as completed validation.
