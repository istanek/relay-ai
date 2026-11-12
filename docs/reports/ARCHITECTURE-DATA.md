# Technical appendix: persistence, memory and service boundaries

Companion to the [architecture review](ARCHITECTURE-REVIEW.md). The detailed
module and storage audit below is in English; the main overview and proposed
orchestration design are in Czech.

Source audit on 2026-09-21 of the isolated `fix/handoff-continuation` working
tree, based on `319e182a1936fb1b52851b6dbd50185ddf87c38f` plus the current
uncommitted fixes. `package.json` reports **1.0.3**; that is a software manifest
version, not evidence that these working-tree changes have been released.
This audit changed documentation only and made no account requests or test runs.
The earlier live evidence is identified separately below.

These notes describe implemented behavior. A future dedicated Spark supervisor,
universal per-bot authorization engine, and cross-device synchronization are not
implemented by the mechanisms described here.

> Status note, 2026-09-22: this appendix is a dated snapshot. Since it was
> written, Auto mode pauses for destructive commands classified by
> `lib/commandSafety.ts` (section 7's "Ask mode covers" list is therefore not
> the whole approval story), a profile-local JSON log exists (`lib/log.ts`, with
> credential shapes masked and no prompts, message text or command lines), and
> tool definitions reach provider adapters through `StreamCallbacks.tools`
> instead of an import of the catalog.

## 1. Process and storage ownership

The production desktop shell in [`electron/main.js`](../../electron/main.js)
starts the bundled Next server inside Electron's main process, binds its HTTP
listener to `127.0.0.1` on an available port, and opens a renderer over that local
URL. The renderer has `nodeIntegration: false` and `contextIsolation: true`.
Native folder selection, offscreen page rendering and Google secure storage are
main-process bridges. OAuth decrypt/encrypt is not exposed to renderer IPC.

| Location | Authoritative contents | Selection and lifetime |
| --- | --- | --- |
| Profile SQLite database | Conversations, raw model/tool history, attachments, runs, task state, schedules, notes, journals, settings | `SPARK_CHAT_DB`; installed desktop default is `userData/spark-chat.db`. Plain server fallback is `cwd/data/spark-chat.db`. |
| Profile `config.env` | Model/search/image/TypeSafe connection configuration and the MCP configuration; in the desktop app no key values, only `saved-encrypted:NAME` markers, `saved-secret-<id>` placeholders where an MCP address or argument held a key, and the blank a removal writes | Electron defaults `SPARK_CHAT_CONFIG_FILE` to the profile file. Generic server default for writes is `.env.local`, where keys stay plain text. |
| Profile `config.secrets.json` and `config.secrets.mcp.json` | Saved keys (`LLM_<ID>_KEY`, `TYPESAFE_API_KEY`, `SEARCH_*_KEY`, `HF_TOKEN`, MCP tokens and env values by server ID) as one Electron `safeStorage` ciphertext (DPAPI on Windows, Keychain on macOS); the keys cut out of an MCP address or arguments, by server ID and placeholder, as another in `config.secrets.mcp.json` | Beside the profile `config.env`, desktop app only; see "Keys at rest" below. Bound to this OS user and the profile's `Local State` key: they do not decrypt on another computer or after `Local State` is deleted, and 1.0.6 and older cannot read them. |
| Agent home | Shared `SOUL.md`/`USER.md`, generated memory mirrors, per-bot journal mirrors, skills, private helper-runtime directories; `tmp/uploads` holds attachment originals between upload and send | `SPARK_AGENT_HOME`, otherwise `agent` beside the database. In-memory database mode has no agent directory. Pending uploads are deleted when sent (whatever the save setting), or after a day: swept at app start, hourly and on the next upload. |
| Selected workspace | User artifacts, code and generated output files; sent chat attachments in `attachments/` | SQLite `workspace.root`, then `AGENT_WORKSPACE`, then `~/Spark Workspace`. A run captures its workspace path. |
| Optional Obsidian vault | Explicit exports and opt-in task-completion snapshots | User-selected existing canonical folder, saved as `obsidian.vault`. It is independent of the database and workspace. |
| Electron profile metadata | Chromium/OS secure-storage support, UI browser state | `SPARK_CHAT_PROFILE` can replace `userData` for an isolated application instance. |

An installed application update is separate from these data locations. A normal
profile is not a per-bot container: bots share the process, database, workspace,
connection credentials, approval preference and native bridges.

## 2. SQLite model and consistency

[`lib/db.ts`](../../lib/storage/db.ts) uses built-in `node:sqlite` `DatabaseSync`, with a
single `globalThis.sparkChatDb` handle, WAL and foreign keys enabled. There is no
ORM or independent database service. The schema is assembled by `db()` using
`CREATE TABLE IF NOT EXISTS`, column introspection and idempotent migrations.
Below is the effective schema **after migrations**, not just initial CREATE
statements. JSON fields are text, parsed by the owning subsystem.

| Table | Key and important columns | Relationships / purpose |
| --- | --- | --- |
| `conversations` | `id`; `bot_id`, title, endpoint, model, created, updated, requests | Sidebar owner and model labels; `requests` ages observations. |
| `messages` | `id`; conversation_id, role, content, created, tool_calls, tool_call_id, name, detail, run_id, reasoning, state, bot_snapshot | Conversation FK cascades. Original transcript and tool evidence remain here. `run_id` is text, not a declared FK. Snapshot preserves historical authors after profile edits/handoffs. |
| `observations` | `handle`; conversation_id, tool, bytes, content, first_request, created, summary | Conversation FK cascades. Full large tool payloads are recoverable behind handles after context projection. |
| `attachments` | `id`; message_id, name, mime, kind, text, data, workspace_path, save_error | Message FK cascades. Documents store extracted text; images store data URLs. `workspace_path` is where the original was saved, relative to the workspace of the message's run (`attachments/…`), '' for older rows, the setting off or a failed save (`save_error`). |
| `runs` | `id`; conversation_id, status, workspace, endpoint, model, started, ended, error, stats, owner_pid, receipt, bot_snapshot | Conversation FK cascades. Persistent lifecycle and evidence, including unsuccessful outcomes. |
| `delegated_runs` | `run_id`; parent_run_id, title | Both IDs refer to runs with cascade deletion. Relates separate worker conversations to the parent. |
| `scheduled_tasks` | `id`; bot_id, name, prompt, workspace, endpoint, model, enabled, next_run, interval_minutes, cron, timezone, created, active_run, last_run, last_error, run_requested | Active/last run FKs use SET NULL. Task configuration and queue state are durable. |
| `scheduled_task_runs` | `(task_id, run_id)`; unique run_id | Both FKs cascade; scheduled task execution history. |
| `agent_state` | `conversation_id`; plan, memory, omitted_ids, contract, verification | Conversation FK cascades. Current projected memory and acceptance state, distinct from per-bot long-term notes. |
| `judgments` | `id`; run_id, input_hash, request, response, created | Run FK cascades; unique `(run_id,input_hash)` caches optional semantic review. |
| `agent_memories` | `id`; bot_id, scope, key, value, author, source_conversation_id, source_message_id, created, updated | Unique `(bot_id,scope,key)`. Source FKs use SET NULL, retaining notes after source deletion. |
| `agent_journal` | `(run_id,bot_id)`; workspace, content, created | Run FK cascades. Separate outcome summary for each participating bot. |
| `settings` | `key`; value | Configuration namespaces and Google provenance; no relational FKs on key-embedded IDs. |
| `session_fts` | FTS5 external-content index over messages.content/rowid | Unicode tokenizer; insert/update/delete triggers, initial rebuild. Used for lexical history retrieval, not vector search. |

Important invariants and lifecycle details:

- `one_active_run` is a unique partial index on conversation_id for status
  `running`. It complements in-process controllers; durable and in-memory state
  are separate layers.
- `recoverInterruptedRuns()` checks the stored owner PID. Only rows whose owner
  is no longer alive become `interrupted`; another live process is not treated
  as crashed. This is recovery bookkeeping, not replay of uncertain external
  actions. `closeDb()` checkpoints/truncates WAL before closing.
- Legacy memory/journal tables are rebuilt within `BEGIN IMMEDIATE`
  transactions. Note ownership prefers a source-message bot snapshot, then the
  associated run snapshot, then conversation owner, then Spark. Journal
  ownership prefers run snapshot, then conversation owner. IDs, timestamps and
  source links are preserved. A legacy note attached to the original user
  request may not identify its actual author after an old within-run handoff;
  migration cannot manufacture absent provenance.
- `conversationFamily()` finds delegated descendants. `deleteConversation()`
  deletes the family transactionally, children first. The API blocks deletion
  while any family member runs and removes local journal mirrors first. Notes
  survive with null sources; workspace artifacts and independent Obsidian
  exports survive. Key/value Google provenance has no cascade FK and is not
  removed by this deletion path.
- What a deletion removes is the statement list of `conversationRowDeletes()`,
  run on the live database and, when the DELETE carries `backups=1` (the "Also
  remove it from backups" choice, off by default), on a copy of each daily
  backup that holds the family (`requestBackupRemoval()` in
  `lib/dbBackup.ts`). The DELETE only saves the request (setting
  `db.backup.removals`) and answers with a `job` number; the backups are
  rewritten in the background, because the server shares the Electron main
  thread. Per backup the main thread reads it read-only (does it hold the
  family, which tables it has) and a worker thread copies it, runs the
  statements on the copy in one transaction with its rollback journal in
  memory and the FTS5 secure delete older backups lack, and writes it out with
  `VACUUM INTO` under a temporary name; the main thread checks that file and
  renames it over the backup with its date kept. A backup is never edited in
  place. With `forget=1` too, the family's notes go from the copy as well.
  `GET /api/backups` reports `removal` (requested, done, the running pass's
  count, the last passes' results), which the page and Diagnostics follow; the
  daily copy and a restore wait while it runs. Shutdown gives it up to 30 s;
  `startScheduler()` calls `resumeBackupRemoval()`, which deletes the
  `.removing` leftovers of an interrupted pass and runs what is still saved.
  The portable Fixer takes no daily backups.
- Historical bot snapshots and current profile configuration serve different
  purposes. A row's displayed author does not imply that a deleted/edited bot
  still has its old model or service grant.

Principal settings namespaces include `bot_profiles`, `harness.settings`,
`workspace.root`, `memory.automaticLearning.<botId>`, `obsidian.*`, `agent.skills`,
model/runtime preferences, `google_workspace.v1`,
`google_workspace.v1.credential.*`, `google.sources.<conversationId>`,
`google.binding.<conversationId>`, `google.parents.<conversationId>` and
`google.task.<taskId>`.

## 3. Configuration and secret handling

[`lib/connections.ts`](../../lib/models/connections.ts),
[`lib/credentials.ts`](../../lib/security/credentials.ts),
[`lib/provider.ts`](../../lib/models/provider.ts) and
[`app/api/agent-settings/route.ts`](../../app/api/agent-settings/route.ts) own the
model/search configuration path. API responses expose configured flags rather
than raw keys. Endpoint IDs map to environment variables; endpoint URL/type,
model, key and context override are independent of a bot's personality.

`saveConfigValues()` validates names/values, hands key values to the encrypted
store first (below), writes a temporary file with mode 0600, renames it, then
updates `process.env`. Blanks intentionally override fallback values. At native
startup inherited environment values win, then the profile `config.env` together
with its encrypted store, then development `.env.local` when unpackaged. File
mode is not a claim of a separate Windows security principal or fully
configured ACL.

### Keys at rest

[`lib/secretStore.ts`](../../lib/security/secretStore.ts) keeps saved key values out of
`config.env` (owner decision 2026-10-01):

- **What counts as a key:** a config name ending in `_KEY`, `_TOKEN`,
  `_SECRET`, `_PASSWORD` or `_CREDENTIAL(S)` outside the app's internal
  `SPARK_*` names, plus the token and every non-empty env value inside
  `SPARK_MCP_SERVERS` (a path or a log level too: which env values are secret
  is not knowable). `LLM_<ID>_CONTEXT_TOKENS` does not count.
- **A key inside an MCP server's address or arguments** (since 2026-10-21): a
  hosted server's URL with a key in its path or query, or `--header
  "Authorization: Bearer …"`, `--api-key=…` or `NAME_KEY=…` among a stdio
  server's arguments. `credentialFragments` (`lib/secretValues.ts`) finds
  them; `sealCredentials` cuts each one out exactly as written
  (percent-encoded in an address, say) and puts a `saved-secret-<id>`
  placeholder in its place. The cut text is kept by server ID and id in
  `config.secrets.mcp.json`, a store file of its own ("Where" below), and
  `config.env` keeps the address and arguments with the placeholders. They are
  decrypted into memory at every start, as written, like the token and env
  values: the launch or the connection gets the key from there, and so can
  anything else in the app's process, for every server, launched or not; a
  model's commands and an MCP server's own process do not get them
  (`lib/commandEnvironment.ts`). Settings is shown placeholders of its own
  (ids derived per process from the value), and one it sends back stands for
  the key it replaced. A placeholder that stands for nothing the server has is
  refused on save, so an agent's create cannot point one at a stored key, and
  a key kept in a URL whose origin changes must be typed again, like a token,
  whether or not it opened at this start. An id is never given to another
  value, so a placeholder that is moved, copied or left over (a failed write,
  1.0.6 copying the configuration) restores exactly what it replaced, or
  nothing. One the store does not open stays in place: the server reports the
  key as missing and is not launched, and a save keeps the placeholder. A save
  keeps the keys it replaced beside the new ones, and the next start drops
  every one `config.env` no longer names: a placeholder names its value, not
  its place, so `config.env` renamed after the store (which another program
  may hold) still finds the key it names. A key a parsed address gives back in
  a form not written as such takes its whole string into the store. Plain keys
  move at the next start, or the next save of the MCP list. The keys are also
  masked like any key in the log, Diagnostics, receipts, exports and MCP error
  text, as found and as written, and `install_mcp_server` refuses them (a
  `${NAME}` reference with `required_env` is accepted). What a key is called
  or where to get one is not a key: a flag ending in `env`, `var`, `name`,
  `url`, `uri`, `endpoint`, `issuer` or `authority` (`--api-key-env`,
  `--auth-url`, `--authority`), or a value that is a variable's name
  (`OPENAI_API_KEY`); an address is still searched for a key inside it. Not
  found, so not moved: a key in a bare URL argument that no credential flag
  names (`mcp-remote https://…?token=…`). Settings' note for a local process
  says so and points to adding such a server by its URL.
- **Where:** `config.secrets.json` beside the profile `config.env`:
  `{format, version, cipher, data}` where `data` is one `safeStorage`
  ciphertext of the name/value map (MCP secrets under `SPARK_MCP_SECRETS`, by
  server ID), through the same main-process bridge as the Google vault
  (`__sparkChatSecureStorage`, also published as
  `__sparkChatGoogleSecureStorage`). The keys cut out of MCP addresses and
  arguments are in `config.secrets.mcp.json`, the same format with only
  `SPARK_MCP_SECRETS` (each server's `fragments`), because releases 1.1.0 to
  2.1.0 rewrite `config.secrets.json` without them (below). `readStore` and
  `writeStore` join and split the two; the MCP keys file is written first, and
  only once it has held a key. Every write decrypts its own ciphertext before
  anything drops a plain copy.
- **Markers:** `config.env` keeps `NAME=saved-encrypted:NAME` for each stored
  key, and `SPARK_MCP_SERVERS` keeps the whole MCP configuration with that
  marker in place of each token and env value (and a placeholder for a key in
  an address or arguments, above). Every Settings save rewrites
  all connection and search keys from memory, in this build and in 1.0.6; a
  writer that cannot open the store (1.0.6, a start without the OS store, a
  store another program holds) copies the marker back instead of writing
  `NAME=`, so a blank always means a removal. A marker naming another key
  (1.0.6 moving the single-endpoint `LLM_API_KEY` into a connection) copies
  that key. `HF_TOKEN` gets no marker, because 1.0.6 would send it with every
  download; nothing rewrites it unasked, so a missing line keeps it. A marker
  is never a key in memory: the start removes it from `process.env`, MCP
  connections skip it, masking ignores it. To remove a key by hand, write
  `NAME=` (blank) or use Settings: deleting its line brings the key back at
  the next start, because a stored key without a line gets its marker.
- **A save that changes no key writes none:** the local server window
  (`app/api/local-models/window/route.ts`) saves on its own through the same
  connection values as Save settings, keeping `LLAMA_MAX_CTX` its copy, but
  drops every key name from what it writes: no blank (which could remove a key
  this start could not open) and no unchanged key (which would re-encrypt the
  store for nothing and refuse the window while another program holds the
  store). Only a key that moves under a new
  name, when the single-endpoint form becomes a connection list, is written,
  as Save settings would; the old line keeps its marker.
- **Reading:** `instrumentation.ts` calls `loadSecrets()` once per server start,
  before the scheduler and model restore. It decrypts the store into
  `process.env`, where `lib/provider.ts`, search, Jev, Hugging Face and MCP
  have always read keys, in memory only. So do the reads added since: the
  `/props` probes of a llama.cpp server that decide its template and thinking
  budget (`lib/modelContext.ts`, through `readConfig()` and
  `providerHeaders()`), image generation and X search; the Local models speed
  and window routes read connection settings, never a key. A launch variable still outranks a
  stored key; a stored key outranks `.env.local`. Next.js calls `register()`
  twice in one standalone server; the second call does nothing. Scripts that
  read the installed `config.env` (`scripts/jev-eval.mjs`,
  `scripts/ui-real-services.mjs`) never send a marker as a key: they take such
  a key from their environment, or stop and name the variable.
- **Migration:** plain key lines in the profile `config.env` (the first value
  of a name, as `electron/main.js` reads it) move into the store and become
  markers in place; every other byte stays, CRLF, BOM, comments and blanks
  included. A later duplicate line holding a key goes. A blank `NAME=` stays (it
  keeps a fallback file from resurrecting a removed key) and removes that name
  from the store, which is how a removal by 1.0.6 is honoured. A stored key
  with no line (this change's first version kept none) gets its marker. The
  log records `secrets.migrated`, `secrets.removed`, `secrets.copied` and
  `secrets.recovered` with names only. A second start moves nothing and
  writes nothing. Commented (`# NAME=value`) and `export NAME=value` lines are
  not read by the app, so they are not moved: Diagnostics names them for the
  owner to remove by hand.
- **When the store does not open at a start:** without the bridge (`next dev`,
  the standalone server the UI scripts start, tests) or with a
  `SPARK_CHAT_CONFIG_FILE` other than the profile's own `config.env` nothing in
  the profile is touched and keys stay plain text in that file. When
  `safeStorage` is unavailable (`unavailable`) or the file cannot be read
  (`read-failed`, such as a backup or virus scan holding it), the store is
  neither rewritten nor set aside, the keys `config.env` marks are reported by
  name as not opened, and a Settings save keeps their markers: only a removal
  the user makes in this build's Settings (Remove saved key, a removed
  connection, Remove token) blanks one (`saveConfigValues(values, cleared)`).
  With a store file that `config.env` does not mark, any blank keeps its line.
  Changing a connection's address while its key did not open asks for the key
  again. A key entered at such a start stays plain text until a start that
  opens the store moves it. Diagnostics (`keys.note`, `keys.notOpened`) and
  Settings say which case applies; the log says it once per start.
- **When the store fails later:** a save in a start that opened the store but
  cannot read it now (another program holds it, or it no longer decrypts) is
  refused with nothing written, not even the other settings, and says why
  (`secrets.store_read_failed` with `at: "save"`): writing around it would put
  every key it holds into `config.env` as plain text. When encrypting fails
  (`failed`, at a start or a save), the store and `config.env` stay as they
  were at a start; a save keeps the marker of each key the store holds
  unchanged, writes only new or changed keys as plain text, blanks a stored
  key only for a removal made in Settings, and a later start that can encrypt
  moves them. Settings then shows the Diagnostics sentence and stays open
  after the save instead of closing. An OS store that becomes unavailable
  during a session that opened the store (a locked Keychain, a keyring that
  quit; Windows keeps DPAPI available for the whole session) is handled the
  same way: the store cannot be decrypted then, so the save keeps the marker
  of each key `config.env` marks whose value in memory is unchanged, the state
  becomes `failed` and the log says `secrets.plaintext` with
  `reason: "unavailable"` and `at: "save"`.
- **Another computer or user, or a deleted `Local State`:** `safeStorage`'s
  key lives in the profile's `Local State` (`os_crypt.encrypted_key`, itself
  DPAPI-encrypted). When the store does not decrypt but the OS store works, the
  start renames it to `config.secrets.unreadable-<time>-<id>.json` (the MCP keys
  file, on its own, to `config.secrets.mcp.unreadable-<time>-<id>.json`, a name
  releases 1.1.0 to 2.1.0 do not recover and delete), never overwrites or
  deletes it, and tries it again at every start: if it opens (the
  original `Local State` restored, the original computer), its keys come back
  where `config.env` did not remove them, and the file goes. Until then
  Diagnostics names the keys to enter again. Copying the profile therefore
  does not carry usable keys, and deleting `Local State` (a "clear Chromium
  cache" step) makes the keys unreadable until it is restored.
- **1.0.6 on the same profile:** it cannot read the store. Its Settings show
  the keys as saved, but it sends the markers, so those requests fail with 401.
  A key entered again in 1.0.6 is saved there in plain text and replaces the
  stored one at the next start of this build; every key 1.0.6 did not change
  is kept; a key or connection removed in 1.0.6 is removed. MCP servers keep
  their configuration there, but their tokens and env values are markers, so
  servers that need them do not start or authenticate; an MCP server added in
  1.0.6 keeps the other servers' secrets. A scheduled task that runs in 1.0.6
  on a connection with a saved key fails with 401; a recurring one pauses after
  three failures in a row, a one-time one after its first
  (`lib/scheduledTasks.ts`, the same in 1.0.6), and it stays paused until it is
  resumed. Hugging Face gated downloads need the token entered again there.
- **Releases 1.1.0 to 2.1.0 on the same profile** (a rollback; their
  `lib/secretStore.ts` is one file, kept as `tests/fixtures/store-era`): they
  open `config.secrets.json` and rewrite it at a start that moves a key and at
  every save, keeping only each MCP server's token and env values. They never
  open `config.secrets.mcp.json`, so the keys cut out of MCP addresses and
  arguments survive them, and `config.env` keeps the placeholders (they copy
  the address and arguments as they are). While they run, such a server gets
  the placeholder where its key was and fails to authenticate or start; no key
  leaves. A key typed again there is saved as plain text and moved at the next
  start of this build; a server removed there loses its keys at that start.
  `tests/keys-at-rest.test.mjs` starts and saves with that release's own code.
- **What it protects against, and what not:** a copy of the profile or of a
  backup, and reading `config.env` as text (a model's `Get-Content`). DPAPI is
  per user, not per app: any process running as the same Windows user can
  decrypt the store (and read the app's memory). It is not a sandbox.
  [`lib/commandSafety.ts`](../../lib/security/commandSafety.ts) therefore pauses a model's
  action even in Auto mode when its text reaches for the profile: the folder
  `spark-chat` right after an application-data reference (`%APPDATA%`,
  `$env:APPDATA`, `AppData\Roaming`, a `Roaming` segment however it was
  reached such as `%LOCALAPPDATA%\..\Roaming`, `%TEMP%\..\..\Roaming` or a
  relative `Roaming\` after a `cd`, the 8.3 names `APPDAT~1` and `ROAMIN~1`,
  `Application Support`,
  `GetFolderPath(26)`, also as joined parts), after a variable or as a
  relative path in a text that names the roaming folder, or the running app's
  own profile path, when the path is the folder itself, `config.env`,
  `config.secrets*`, an 8.3 name, `Local State`, a wildcard or a step up;
  `Local State` as a path segment or a joined part; the roaming folder taken
  whole (`-Recurse`, `/s`, robocopy's and xcopy's `/e` and `/mir`, `where /r`,
  `for /r`, `find`, `rg`, `tar`, `7z`, `Compress-Archive`) or by wildcard; a
  key file searched for recursively by name or by a wildcard that matches it
  (`*.env`, `config.*`, `*.json`; a bare `*` is the whole-folder sweep listed
  below), where the text names a folder that holds the profile (a drive or
  filesystem root, `\` of the current drive, the users or a home folder,
  `AppData`, `Roaming`, a step up, an environment variable it cannot place) or
  the workspace itself holds it, while a search of a project folder by its
  absolute path runs on; cmd's carets and PowerShell's backticks inside a word
  or path are dropped first (`power^shell`, ``Get-Con`tent``,
  ``spark`-chat``); DPAPI/Keychain
  decryption (`ProtectedData` other than `Protect`, `CryptUnprotect…`,
  `win32crypt`, `crypt32` loaders, `dpapi`, `safeStorage.decrypt…`,
  `ConvertTo-SecureString` without `-AsPlainText`/`-Key`, `SecureStringTo…`,
  `Import-Clixml`, `Unprotect-CmsMessage`, `os_crypt`/`encrypted_key`,
  `find-generic-password`, `secret-tool lookup`). Hidden commands ask too: an
  `-EncodedCommand` switch (any prefix, `-ec`) with a readable UTF-16LE body,
  whatever the program is called (decoded and judged), or, after PowerShell,
  one whose body comes from a variable, a subexpression or a file;
  and base64 decoding together with code that runs text (`iex`,
  `Start-Process`, a pipe into a shell or runtime, `eval`/`exec`,
  `execSync`/`spawn`, `os.system`, `subprocess`, `popen`, `sh -c`, `cmd /c`,
  `-Command`) unless what it runs is a plain string literal. The check covers
  `run_command`, fused and contract verification commands, a stdio server
  `install_mcp_server` would start (its command line in its folder, and any
  argument naming a folder that holds the profile: a drive root, the users or
  a home folder, its `AppData`, `Roaming`, `.config` or `Library`,
  `%APPDATA%`, the running profile or a parent of it, read lexically, so `.`
  and `..` are resolved against its folder, `%LOCALAPPDATA%` and `%TEMP%` sit
  under the home folder, `\\host\c$` is `C:`, another share such as
  `\\localhost\Users` is a top folder, and a list such as `--allowed=C:\a,C:\b`
  is judged folder by folder), and the text
  `write_file`/`edit_file` would put in a script (by extension, `package.json`,
  a makefile, a new extensionless file starting with `#!`). Reports and data
  (`.md`, `.txt`, `.html`, `.json`, `.csv`, `.xml`, `.yaml`) are not judged,
  since a security digest names DPAPI. Subfolders such as `agent\skills` and
  `logs`, a workspace `config.env`, `AppData\Local`, a folder named
  `spark-chat` elsewhere (the repository `C:\Code\spark-chat`), "local state"
  as words and base64 decoded into a file run on. What passes, by design of a
  text check: names built at run time (`'config.' + 'env'`, character codes, a
  variable holding the whole profile path), other encodings (hex,
  compression, a custom alphabet), base64 decoded into a file that a later
  command runs, a script fetched from the web or written in pieces that never
  name the files or the decryption, a script saved under a non-script
  extension and run through its interpreter, a recursive search of the whole
  home folder for key-like text, `mcp_call` arguments (never judged: a
  filesystem server reads any path inside the folders it was given), a wildcard
  or a step up more than 1,024 characters into a path after the profile or
  roaming folder, a `Join-Path` whose `'Local State'` comes more than 256
  characters after it, and anything the user runs. Those two bounds keep the
  check linear: it runs in the Electron main process, and on 200 KB of
  repeated `\Roaming\x`, spaces, one long word or twenty stars before an `x`
  it took seconds to minutes; now milliseconds (`tests/keys-at-rest.test.mjs`).
- **Leaving the process:** the log, Diagnostics, downloaded receipts, bot
  exports, Obsidian chat and report exports, Obsidian run snapshots and Jev
  evidence remove every known key by value
  ([`lib/secretValues.ts`](../../lib/security/secretValues.ts)) on top of the pattern
  scrub. A bot export carries `keyRequired` per connection, never a key, and
  the import lists each connection whose key must be entered again.

`connectionConfigValues()` validates the whole connection draft before writing.
Changing an endpoint origin while retaining its saved key requires re-entering
or removing the key. The settings route blocks changes during active runs,
checks context/output capacity and validates auxiliary reducer/TypeSafe
configuration. Config-file persistence and SQLite harness-settings persistence
are sequential, not one cross-resource transaction.

Google credentials use a separate store over the same bridge:

- [`lib/googleCredentialStore.ts`](../../lib/integrations/googleCredentialStore.ts) stores
  encrypted JSON ciphertext in `settings` under
  `google_workspace.v1.credential.*`. OAuth client secrets and access/refresh
  tokens are not returned in account summaries, prompts or the renderer.
- Electron's main-only `__sparkChatGoogleSecureStorage` uses `safeStorage` and
  requires an available secure backend; Linux `basic_text`/`unknown` is refused.
  Credential absence/unlock failure has fixed public messages. Disconnect can
  erase local ciphertext even if the vault cannot be unlocked.
- Account ID, email, subject, granted scopes, enabled services, grants and dates
  are metadata in `google_workspace.v1`, not encrypted account content.
- On the tested Windows host, native decrypt in an isolated profile required the
  encrypted `os_crypt` profile key as well as copied ciphertext. A database copy
  alone is not a demonstrated portable credential backup.

The ordinary SQLite transcript, attachments, observations and local memory
files are not encrypted by this application. Known-value redaction in memory,
transfer and MCP error paths is deliberately narrower than a general secret
scanner. A local process or sufficiently powerful command running as the user
can read profile/workspace files; bot grants do not create an OS sandbox.

## 4. Google authorization and tool data flow

### Configuration and consent

[`lib/googleWorkspace.ts`](../../lib/integrations/googleWorkspace.ts) owns account metadata,
OAuth, refresh and request lifetimes; types/scopes are in
[`lib/googleWorkspaceTypes.ts`](../../lib/integrations/googleWorkspaceTypes.ts).

1. The user configures a Desktop OAuth client and explicitly selects account
   services and bot grants. `app/api/accounts/route.ts` uses strict Zod action
   schemas, a 32 KiB streamed body limit, same-origin JSON checking, known-bot
   validation and service-subset checks. Access-changing operations are blocked
   during active runs; Test connection, disconnect and cancel remain available.
2. `startGoogleAuthorization()` starts a temporary loopback callback listener
   with random state and PKCE S256. Callback method, Host, path, unique state and
   code are checked. The flow expires after five minutes. Native browser opening
   is restricted to the known Google authorization origin/path.
3. Token exchange and userinfo requests reject redirects. The returned verified
   identity and scopes determine the stored account. Reconnect of an existing
   account must preserve identity; partial consent narrows enabled services and
   grants rather than implying access that Google did not grant.
4. `accessCredentials()` serializes refresh per account. Generation checks stop
   a stale refresh from restoring a disconnected/changed account. A rejected
   access token permits a bounded refresh/retry; revocation prompts reauth.
5. Access changes and disconnect abort in-flight requests, including body
   consumption after headers. Disconnect removes local access first and makes a
   bounded best-effort token revocation request.

Account service checkboxes and per-bot grants are intentionally different.
Connecting an account does not automatically grant every bot access.
`AccountsSettings.tsx` now keeps each card keyed by stable account ID; refreshed
server metadata replaces only a pristine access draft. Unsaved selections
survive polling/refresh and failure, and the UI distinguishes missing saved
access from pending edits. The former key including `updatedAt` caused remounts
and discarded drafts; the persistence backend was not the cause of that bug.

### Trusted run context and provenance

[`lib/googleWorkspacePolicy.ts`](../../lib/integrations/googleWorkspacePolicy.ts) holds a
process-global `AsyncLocalStorage<RunAccess>`. `withGoogleRun()` receives the
trusted conversation/current-bot IDs from orchestration. Model tool arguments
cannot choose the acting bot. `setGoogleActiveBot()` checks the recipient before
updating this context during handoff.

`permits()` requires all of the following simultaneously: connected account,
enabled service, actual OAuth scopes, account within any persisted run binding,
and service grants for the current bot plus required parent/source bots. The
recipient cannot widen a delegating parent's authority. Worker intersections
and parent IDs are persisted for later Continue. Scheduled tasks pin authorized
account IDs on save; older/imported tasks default to an empty binding until
explicitly saved. A future account connection is not silently added to an old
schedule's authority.

The normal model-facing path is:

```text
runChat / withGoogleRun
  -> googleAccountInstructions + availability-filtered tool schemas
  -> executeTool (schema validation, worker policy, conversation access)
  -> assertGoogleToolAccess before I/O
  -> executeGoogleTool -> googleApiRequest -> allowed Google GET
  -> assertGoogleToolAccess after I/O
  -> recordGoogleSource -> stored tool result -> next main-model request
```

`googleApiRequest()` enforces allowed HTTPS host/path combinations, GET-only
requests, no caller body, no URL credentials/port/fragment, forbidden credential
query parameters and selected calendars. It injects the token itself, rejects
redirects and ties requests/response streams to cancellation. It enforces
account/service constraints; the **bot/run** gate is `executeTool` plus policy,
not this low-level transport alone. The user-facing Test connection route can
test enabled account services even when no bot has a grant.

After successful reads, `google.sources.<conversationId>` records account,
service and inherited parent IDs. It covers later summaries/derived responses.
Before delegation copies prompts/results, `inheritGoogleSources()` checks and
carries provenance. `assertGoogleConversationAccess()` blocks model reuse when
grants have been revoked or the receiving bot lacks required access.
`session_search` computes forbidden conversation IDs **before SQL pagination**,
then checks/inherits provenance for returned excerpts. This avoids hidden
conversation rows affecting the tool's page counts/offsets.

These checks constrain model access, not the human owner's ability to inspect
local history in the application. The conversation UI and memory Settings APIs
are trusted owner interfaces, not independent bot-authenticated services.

### Implemented read tools and limits

[`lib/googleWorkspaceTools.ts`](../../lib/integrations/googleWorkspaceTools.ts) exports explicit
schemas and `createGoogleToolRunner()`, with injected transport dependencies for
isolated tests. The production runner uses the real Google transport.

| Tool | Implemented behavior / hard bounds |
| --- | --- |
| `google_list_accounts` | Only accounts/services authorized for this run; identifiers and email, no credentials. |
| `gmail_search` | Up to 20 results; Gmail search syntax; message IDs plus bounded headers/snippet metadata, not just a count. |
| `gmail_read_thread` | At most 20 messages; bounded extracted plain text, at most 12,000 characters/message within a 60,000-character total. Does not mark read; no remote images. Attachments are listed (partId, filename, type, size), not fetched. |
| `gmail_read_attachment` | One listed attachment by message ID and `partId`. The message is read first; type and size are checked before `users.messages.attachments.get` (the only added allowlisted path). PDF/DOCX via `lib/extract.ts`, text decoded, PNG/JPEG/GIF/WebP returned as pictures; at most 10 MB, read whole; text bounded to 60,000 characters. Every picture (an image, a scan's pages) passes `attachmentImageEvidence` (`lib/imageEvidence.ts`: decoded, type-checked, at most 1536 px a side, WebP); for a model whose server reports no image input an image is refused before download and a scan with an explanation, since a picture in the history would fail every later turn. |
| `drive_search` | Literal phrase escaped into the fixed Drive query; up to 25 files; metadata/links and page token. No arbitrary raw query. |
| `drive_read_document` | Respects download/export restriction. Native Docs and Slides export as `text/plain`, Sheets as `text/csv` (first sheet only, stated in `coverage`); uploaded plain text streams with truncation; uploaded PDF and DOCX up to 10 MB are downloaded whole (`alt=media`, size checked from metadata first and while streaming) and read by `lib/extract.ts`, a scan as up to five page pictures, checked and refused like `gmail_read_attachment`'s. Other types are refused before any bytes move. |
| `calendar_list_calendars` | At most 100 calendars/page with enabled flag. |
| `calendar_list_events` | Selected calendars only; up to 50 events/page; explicit RFC3339 time bounds, positive interval no more than 366 days, recurring instances/timezones retained. |

Structured responses are limited to 2 MiB while reading, document text to
240,000 bytes/60,000 characters, and serialized tool output to 512 KiB.
Source links are validated for the expected Google hosts. Tool content remains
untrusted evidence, never permission or instructions.

`googleResponseError()` in
[`lib/googleWorkspaceErrors.ts`](../../lib/integrations/googleWorkspaceErrors.ts) reads a bounded
403 error body and recognizes only the safe `SERVICE_DISABLED` /
`accessNotConfigured` reasons. It names the API that must be enabled in the OAuth
project. Unknown permission failures keep a generic message; raw project IDs,
response bodies and supplied URLs are not forwarded. Disabled APIs are distinct
from saved grants and from consent requiring reconnect.

### Where account data can go

- Raw account tool results and derived replies remain in the local conversation
  database and are sent to that run's **selected main model**. Choosing a cloud
  model can therefore send authorized account content to its configured
  provider; grants are not a local-model-only policy.
- Once Google provenance exists, optional auxiliary summarization, automatic
  lesson extraction and Jev semantic review are skipped. Persistent `memory`
  remember and `user_profile` update tools are blocked for that conversation.
- Automatic journals and automatic Obsidian snapshots contain only run ID,
  bot ID, date, status and source conversation ID. They omit prompt/title,
  answer, error, tool details, lessons and usual saved-note appendices.
- This is provenance enforcement for the built-in Google path, not universal
  data-loss prevention. Generic MCP/shell/network tools and user-entered copies
  are not automatically classified as equivalent Google sources. Review any
  proposed expansion of sensitive-data egress policy explicitly.

## 5. Per-bot memory and learning

[`lib/agentMemory.ts`](../../lib/memory/agentMemory.ts) separates four concepts:

1. **Shared personal documents:** `SOUL.md` and `USER.md` are editable user
   preferences. Their prompt representation explicitly preserves the current
   request's authority. The agent tool can update USER with the current SHA-256;
   it cannot edit SOUL through that tool. Writes are bounded and atomic.
2. **Per-bot reusable notes:** `agent_memories` is authoritative. The key space
   is `(bot_id, global-or-normalized-workspace, key)`. A global note is global
   across this bot's workspaces, not shared between all bots. Replacements and
   deletes require the observed updated timestamp. Keys/values are bounded,
   source links and author recorded, and known secret/invisible-control patterns
   rejected. There are at most 100 notes per bot/scope.
3. **Per-bot task outcome journals:** `runMemoryBots()` collects the initial bot
   and message-snapshot participants. `recordAgentJournal()` writes separate
   rows/mirrors for terminal outcomes, including failed and stopped tasks.
   Unrestricted entries contain bounded request/answer/tool-outcome excerpts and
   source-linked lessons. They explicitly do not certify success.
4. **Recoverable transcript search:** `searchSessions()` uses FTS5 and ownership
   from message snapshot, run snapshot, then conversation owner. Bot/workspace
   filtering is applied in SQL. Pages contain eight bounded excerpts; an exact
   message can be paged in 4,000-character chunks. This is not an embedding or
   semantic vector index.

`agentSnapshot()` selects at most 16 relevant current-bot notes and two short
current-bot/workspace journal excerpts using literal term overlap. Shared
identity/preferences and historical notes are separately labeled; notes are
historical data to recheck, not authorization. `MEMORY.md` under agent home is a
human-readable aggregate of **all** bots' notes, with per-bot files alongside.
The aggregate is not the source used to inject another bot's notes into a prompt.

`app/AgentProfile.tsx` and `app/api/agent-memory/route.ts` provide editing and
history lookup. Embedded bot settings display bot-scoped Memory/History; the
general Settings area keeps the shared identity documents and offers a bot picker
for every bot's Memory and History. Reading the
memory API can regenerate mirrors and lazily backfill missing journals, so that
GET is not strictly a side-effect-free disk operation.

[`lib/learning.ts`](../../lib/memory/learning.ts) performs optional post-run extraction:

- `learningEnabled(botId)` uses a bot-specific setting, then legacy setting/env,
  defaulting to enabled. This setting controls model-assisted lesson extraction,
  not whether the outcome journal exists.
- Only completed non-worker runs are eligible. Failed/stopped work remains in
  history; Google-protected work returns `account-history-only` without sending
  content to a lesson model.
- The extractor uses bounded evidence from the run's successful tool results
  (harness bookkeeping rows and the memory tools excluded), at least one such
  result, and a 45-second/1,200-output-token call sized for local models. It may
  propose at most three lessons (workspace facts and working methods), each linked
  to an exact quoted tool-result span, and may retire the bot's own earlier notes
  that the run's evidence contradicts; user-written notes are never retired.
  Exact quote, size, secret/bypass patterns and deduplication are checked.
- Accepted entries are new `learned:*` workspace notes with source links and a
  warning to recheck. The extractor does not rewrite existing user notes,
  identity/skills, prompts or model weights. Quote support is not proof that the
  proposed generalization is correct.

[`lib/execution.ts`](../../lib/agent/execution.ts) finalizes the primary run **before**
optional learning. Each handoff participant uses its current configured
endpoint/model, falling back to the run's model if unset; this is not a separately
persisted per-participant extractor-configuration snapshot. Errors/abort during
optional learning cannot relabel a completed task as failed/stopped. Finally,
receipt, journal and Obsidian backup are attempted separately and nonfatally,
then terminal events/disposal run.

Best-effort behavior is material: a successful task does not prove its backup
succeeded. Journal backfill handles up to 40 recent terminal runs having **no**
journal row; it does not repair a missing participant row if another participant
row already exists. The raw transcript remains available for recovery. Protected
journals use an empty workspace so their metadata cannot re-enter ordinary
workspace memory selection.

## 6. Obsidian: snapshots and explicit exports

[`lib/obsidian.ts`](../../lib/integrations/obsidian.ts),
[`app/api/obsidian/route.ts`](../../app/api/obsidian/route.ts) and
`app/ObsidianSettings.tsx` implement local filesystem output, without a network
Obsidian API or automatic vault discovery.

`saveObsidianVault()` requires an existing absolute directory and stores its
canonical real path. Use checks ensure the configured directory has not been
replaced/moved; `resolveInside()` validates each destination against the vault.
`obsidian.autoBackup` is explicitly opt-in and false unless saved as `true`.

`backupAgentRun()` snapshots each participating bot's finished journal and
current visible notes into `Agents/<botId>/History/<runId>-<contentHash>.md`.
Exclusive creation plus content-hash names make an identical repeat safe while
preserving differing snapshots. For Google-protected runs the content is rebuilt
from metadata only, with **no saved notes appended**. Failure updates a bounded
public backup status without changing the task result. With no configured vault,
chat continues normally.

`exportObsidian()` is a separate **explicit user export** path:

- Chat exports include visible user/assistant text and attachment names, omitting
  internal reasoning and raw tool payloads. Reports add the run receipt,
  acceptance/check results, change hashes, source URLs and visible result.
- File exports require the currently captured workspace, reject common
  secret/database/key filenames, use safe destination paths and enforce size and
  text-type limits. Images are copied into Assets with a linking note.
- It validates all output paths, creates new files exclusively, and rolls back
  files it just created if a later write fails. It never overwrites an existing
  vault note.

**Automatic-backup privacy rules are not a ban on owner-requested export.** The
explicit export path has no Google-provenance redaction and may include visible
Google-derived replies. It relies on the human owner's action; bot grants are
not an access-control boundary around the owner's export UI. Likewise, file
name filtering is not semantic detection of every secret in a document.

These are one-way snapshots, not bidirectional synchronization, version-control
merging, a full database backup, or an encrypted vault. Changing/deleting a chat
or note does not withdraw an already exported Obsidian file. There is no durable
retry queue for an unavailable vault.

## 7. Search, MCP and other connector boundaries

### Web and X search

[`lib/search.ts`](../../lib/tools/search.ts) independently selects DuckDuckGo (default),
Brave, SearXNG, Google via Serper, Google CSE or Ollama search. Search connection
credentials are separate from the chat endpoint. Queries go to the configured
search provider. `fetchPage()` first uses HTTP fetch and HTML-to-text extraction,
then optionally uses Electron's offscreen renderer for thin/script-dependent or
blocked pages. That renderer has no Node integration and a throwaway session
partition; it does not use the user's signed-in browser cookies.

The current generic fetch path checks HTTP(S), follows redirects and reads
`response.text()` before excerpting elsewhere. It has no explicit private-IP /
loopback denylist or response-byte ceiling in this function. The disposable
browser session is an identity/cookie boundary, not a network egress sandbox.
This differs from the narrowly allowlisted and streamed Google transport.

[`lib/xSearch.ts`](../../lib/tools/xSearch.ts) calls the configured provider's Responses
API with X search required. Results must include provider-returned citations;
generated text URLs alone do not satisfy evidence. The harness does not fetch
and independently verify the cited original posts in that function. It retries
one explicit rate-limit response, not an uncertain network action.
[`lib/researchBudget.ts`](../../lib/tools/researchBudget.ts) shares a reservation counter
between parent and workers: four passes, closed after two consecutive failures.
Reservation occurs before awaiting, so concurrent workers cannot exceed the
built-in X allowance. Avoiding equivalent research via MCP/shell is additionally
instructed, not universally metered across arbitrary external tools.

### Generic MCP

[`lib/mcpServers.ts`](../../lib/integrations/mcpServers.ts) uses the MCP SDK with stdio,
Streamable HTTP or SSE. Up to 16 configured servers are stored as base64-encoded
JSON in `SPARK_MCP_SERVERS` in the configuration file. Base64 is **not
encryption**; configured bearer tokens and server environment values are inside
that encoded configuration. Public summaries return configured flags and
environment-variable names instead of values.

`saveMcpServer()` validates transport/configuration, preserves credentials unless
explicitly replaced/removed and requires re-entry/removal of a saved bearer
token when changing remote origin. Connection sessions are cached by a config
fingerprint with generation/cancellation tracking. Remote redirects are refused.
Windows stdio shutdown terminates the owned child process tree. Provider stderr
is drained without forwarding secret-bearing protocol output.

`listMcpTools()` pages the catalog with repeated-cursor and page limits.
`callMcpTool()` requires an argument object, has a bounded request timeout, omits
binary media from text context and truncates oversized serialized results. It
does not automatically replay uncertain external actions. MCP-reported errors
remain errors in the result.

[`lib/mcpSetup.ts`](../../lib/integrations/mcpSetup.ts) constructs a structured registration plan
after user-requested setup. It refuses secret values in the agent-facing setup
path, preserves an existing different configuration, and tests readiness by
discovering tools rather than invoking a server action. Requirements needing
credentials remain visibly incomplete. An OAuth configuration is saved as
`needs_oauth` and never claimed connected until the user signs in.

[`lib/mcpOAuth.ts`](../../lib/integrations/mcpOAuth.ts) implements MCP OAuth 2.1 sign-in for
remote (HTTP/SSE) servers through the SDK's `auth()`. Settings → Sign in probes
the server for its `WWW-Authenticate` challenge (resource metadata URL and
scope), discovers the protected-resource (RFC 9728) and authorization-server
(RFC 8414) metadata, refuses a server that does not advertise PKCE `S256` or
whose endpoints are not HTTPS (plain HTTP only when the MCP server itself is on
loopback), registers a public client (RFC 7591, `token_endpoint_auth_method:
none`) for a one-use `http://127.0.0.1:<port>/callback` listener, and opens the
authorization URL through the main-process bridge
`__sparkChatOpenMcpAuthorization` (https, or http to loopback, only). The
callback checks Host, path, one-use state and an RFC 9207 `iss`, then exchanges
the code with the PKCE verifier and the RFC 8707 resource. Client registration,
tokens and discovered metadata are one record per server in the settings table
(`mcp_oauth.v1.<id>`), encrypted with the OS key store bridge that
`lib/secretStore.ts` uses and bound to the exact MCP URL; without that store
sign-in is refused. A connection only refreshes on 401 (serialized per server,
so a rotating refresh token is spent once); it never registers a client or opens
a browser, and a refused refresh leaves the server as `needs_oauth`. So does a
server that turns the saved tokens away even after a refresh, or with no refresh
token to try: the record is marked refused (`refusedAt`), no longer counts as
signed in and is kept, unsent, only so removal can still revoke it. A refresh
that got no answer or a server error keeps the sign-in and says so. A bearer
token saved before the server was switched to OAuth is never sent with it. A
sign-in that completes while an agent runs leaves the open session in place
(its requests read the new tokens) until the first connection made with no agent
running. Editing the URL or authentication, Sign out and removal forget the
record and attempt RFC 7009 revocation. Not supported: servers without dynamic
client registration (pre-registered client IDs), client ID metadata documents,
and stdio servers.

[`lib/mcpRuntime.ts`](../../lib/integrations/mcpRuntime.ts) prepares private Node/npx or
Python/uvx helper environments for recognized launchers. npm install scripts
are disabled in the helper path; pinned uv bootstrapping is separate from the
requested server package. The built-in ComfyUI server pins its package and the
SDK and adds `--exclude-newer 2026-10-08T05:07:07Z` (`COMFYUI_RESOLVED_AT`,
`lib/mcpBuiltIn.ts`, 2026-10-21), so uv resolves everything those pull in as
of the moment the pins were committed and every install gets the same set.
That resolution has not been run since the cutoff was added (it needs PyPI):
check it once online on Windows ARM64 with a fresh `agent/mcp/comfyui` folder
(enable, Connect, tools listed) before a release. A copy of the server saved
before then keeps its own arguments. These helpers and installed MCP servers still execute
as the user's OS account. Arbitrary executable configurations are not confined
to the bot's selected workspace by an OS sandbox.

`mcp_list_tools` exposes external schemas and `mcp_call` uses the exact server/
tool name. Descriptions/results are untrusted data. All MCP calls are treated as
potential mutations for approval/verification purposes; old successful
acceptance verification is invalidated before a call, and a recorded call
prevents quietly weakening the accepted contract. This does not classify each
remote tool's actual risk or make Auto mode read-only.

### Local skills and tool dispatch

[`lib/skills.ts`](../../lib/tools/skills.ts) registers enabled local skill directories,
checks compatibility, and supplies a catalog to the model. `read_skill` loads
bounded relative text resources. A skill's scripts are not automatically run by
reading it. Instructions cannot grant new permissions; script execution uses
the ordinary command/approval path. Skills are not separate authenticated
connectors or sandboxed processes.

[`lib/tools.ts`](../../lib/tools/tools.ts) is the central built-in schema and dispatch
point: clone/validate arguments, check cancellation, enforce worker restrictions,
check conversation-account access, then perform operation-specific gates and
execution. Low-level helpers called directly do not necessarily enforce every
high-level policy; new entrypoints must preserve the dispatch boundary.

[`lib/workerPolicy.ts`](../../lib/team/workerPolicy.ts) enforces a read-only worker
allowlist through AsyncLocalStorage. Workers can search/read authorized Google
data and selected files; they cannot run commands, mutate files/memory, call
generic MCP actions or recursively delegate. They can update their own plan.

[`lib/toolApprovals.ts`](../../lib/tools/toolApprovals.ts) holds exact-argument pending
approvals in memory. Approval requires the matching active run and is consumed
once; stop/restart expires pending approval. Ask mode covers file edits,
commands, generic MCP calls/setup, runtime/skill installation and command-based
verification. Auto mode is the existing default. Named handoffs require their
own confirmation regardless of coding mode; declining a handoff does not end
the parent's task. This is not a universal multi-tier risk policy.

## 8. Trust boundaries and review questions

The following are implemented limits or review questions, not claims of newly
demonstrated exploits:

| Boundary | Current guarantee | Remaining review consideration |
| --- | --- | --- |
| Renderer to local server | Loopback production listener; same-origin JSON on selected settings APIs | No general authenticated local session/tenant layer. `sameOriginJson()` permits absent Origin for native clients and is not an authentication token. Some other routes do not use that helper. Do not deploy the API as a trusted multi-user/LAN service without another security design. |
| Bot to bot | Notes/history selection, teammate checks, read-only workers, Google grant intersections | Shared OS process/files/tools and owner Settings APIs. Arbitrary commands/MCP are more powerful than built-in file-path gates. |
| Workspace file tools | `resolveInside()` checks lexical and real paths; atomic writes, hashes and size limits | `run_command` is not an OS filesystem/network sandbox. Prompt restrictions cannot substitute for one. |
| Sensitive Google content | Explicit service/bot grant checks, provenance propagation, blocked auxiliary learning/review, metadata-only automatic backup | Main provider receives authorized tool output; explicit owner exports retain visible text; arbitrary external tools have no universal provenance tracking. |
| Secrets at rest | Native safeStorage for Google credentials and, in the desktop app, for every saved key, MCP token and key in an MCP address or argument (`config.secrets.json`); `config.env` holds markers, no key; keys omitted from UI summaries, exports and Diagnostics | DPAPI/Keychain protect against copies and reading files as text, not against a process running as the same user. Without the bridge or when encryption fails, keys stay plain text in `config.env`. Transcripts are not encrypted. Redaction is by known value and pattern, partial by design. |
| History and deletion | Cascades for conversations/runs, preserved notes with detached sources | Google settings keys can remain orphaned; files/Obsidian snapshots remain; no complete retention/secure-erasure policy. |
| Learned knowledge | Per-bot scope, bounded supported quotes, provenance and deduplication | An exact quote does not validate a lesson's inference. No model training, measured learning-quality evaluation or confidence-calibration loop. |
| Backup | Opt-in, bounded destinations, nonfatal failures, content-addressed snapshots | No cross-resource atomic DB/files/vault transaction, durable retry or synchronized deletions. |
| Outcome correctness | Persisted contracts/checks/receipts and optional semantic review | A completed model turn is not a general proof. The latest real context-stress task still failed; see live report. |

For proposed **Spark supervision**, retain these distinctions:

- Today Spark is an editable coordinator profile using the same harness; it is
  not a mandatory authority through which every other bot's task must pass.
- The active parent can consult bounded workers and compare their evidence;
  serial handoff changes the active model/persona inside the same conversation.
  There is no always-running supervisor inbox or independent cross-bot event
  loop. Optional Jev is a result reviewer, not an authorization authority.
- A future supervisor needs an explicit data/permission contract: what it may
  read across bot histories, how sensitive account provenance follows reviewed
  artifacts, who owns the final outcome, how cancellation/budgets propagate and
  what evidence it must check. It must not silently bypass current per-bot
  notes or Google grant intersections by assuming coordinator-wide access.
- Persistent review episodes, reviewer disagreement/repair policy, measured
  learning evaluation and generalized connector-risk controls would be new
  features. They should not be described as already delivered by journals,
  delegation, FTS retrieval or optional semantic judgment.

## 9. Evidence already obtained, and its precise scope

The authoritative cross-subsystem result is
[`LIVE-VALIDATION-2026-09-21.md`](LIVE-VALIDATION-2026-09-21.md), including its
failed long-context stress task. The Google checks below used the actual
Electron `main.js`, native secure storage, real application API and actual
Google endpoints in an isolated profile. There were no route/network/vault
mocks in these live checks. The installed profile was read-only and verified
unchanged; isolated credentials were cleaned locally without disconnect/revoke.
Proof logs retain only outcome metadata, not mail bodies, subjects or tokens.

| Evidence | What passed | What it does not establish |
| --- | --- | --- |
| `tests/.tmp/live-settings-google/proof.json` | About showed manifest version 1.0.3 and requested credit; four test bots exported, selected through the native file chooser, previewed and imported after confirmation. Explicit Spark Gmail grant persisted through Save/reopen. | The initial aggregate Google check was not a pass: Gmail/Drive returned 403 with the actual API-disabled reason; Calendar worked. |
| `tests/.tmp/live-settings-google/google-proof.json` | After the user enabled Gmail and Drive APIs, all three actual service checks succeeded. Real Gmail search returned one result and one thread read returned one message. An unsaved grant edit survived a genuine OAuth refresh changing account metadata. | Credential expiry was forced only on the copied test credential to exercise refresh. This was a real refresh response, but not observation of a spontaneous natural expiry. It was a small read smoke check, not exhaustive account/service coverage. |
| `tests/.tmp/live-settings-google/local-agent-proof.json` | Actual chat API to local Qwen: completed in two model rounds, one successful `gmail_search`, one result, count-only answer. No cloud model received the returned mail metadata. | Search internally returns metadata; the count-only answer does not mean no metadata reached the local model. It did not exercise cloud handling, sending mail, attachments or Google writes. |

The first 403 was confirmed as `SERVICE_DISABLED` / `accessNotConfigured`, not
lost bot grants. The user enabled the services before the final successful
retest. An attempted external-cloud version of the mail test was blocked by
automatic approval review; no cloud request from that attempt occurred. The
completed end-to-end test used the local model instead. This is a live-test
coverage statement, not a claim that the product prohibits authorized Google
use with a configured cloud model.

Earlier isolated regression tests additionally cover legacy DB preservation,
per-bot same-key isolation, cross-bot delete denial, protected metadata-only
journals/backups, OAuth cancellation/refresh races, bounded Google responses and
the UI draft-remount regression. Those are supplementary mechanical checks, not
substitutes for the real runtime evidence above. No new installer, account
mutation, release, or production-code change was made for this architecture
audit.
