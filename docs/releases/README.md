# Releases

Release notes and per-version tester guides, newest first. A note describes one release as it was published and is
not edited afterwards, except to add a fact that was recorded elsewhere at the time. For how the application works
now, read the living documents listed in [the documentation map](../README.md).

The product was called "RTX Spark AI" up to 1.8.0 and is "Relay AI" from 1.9.0, so the notes of 1.0.0 to 1.8.0 use
the old name. All notes are in English except the 1.0.4-rc.1 note, which is in Czech.

## Unreleased

The source is ahead of 2.8.0 by the changes below. A change made after a release is listed here until the next one.

- **A model its connection does not offer is said so, before anything is sent.** A connection to a router that
  serves each model on a port of its own, such as NVIDIA PAIR, answered a task whose model lives on another port with
  HTTP 502 at once; the app retried twice and said to continue once the server was available again. Now a server on
  this computer or network is asked what it offers before a run and before **Continue task**: when the model is not in
  its list, nothing is sent, the message names the model, the connection and what it does offer, and Continue lets
  you pick one of those models or another connection that offers the model. The task's criteria, usage and history
  stay, and the bot's own setting is not changed. A rejection that says the model is unknown is no longer retried on
  any connection. A model ID you typed into the connection is never refused, nor is a server whose list cannot be
  read, a hosted service, or a llama.cpp server with a single model.
- **A connection test warns about models the server no longer offers.** After **Test connection**, and after you
  leave a changed **Base URL**, the result names the default model and the bots set to that connection whose model
  is missing from the server's list, and shows the context each listed model really gets: the smallest of the Agent
  setting, the connection's **Server context cap** and the window the server loaded the model with.
- **A model's own window limits the run.** A llama.cpp model's loaded window (`meta.n_ctx` in the server's model
  list) now counts, so a model loaded with 65,536 tokens is no longer run with the 1,000,000 of the Agent setting.
- **A model that is waking up is waited for.** A router that puts a model to sleep after idle time needs 45 to 80
  seconds for the next request. The task shows **Loading the model…** meanwhile, the wait for a first byte is at
  least 180 seconds (`LLM_FIRST_BYTE_SECONDS`), and it counts neither as a failure nor as a retry.
- **One connection for a router with several ports.** NVIDIA PAIR serves each engine on a port of its own, so its
  models needed one connection per port, or a changed Base URL each time. A connection now takes **Further server
  URLs** (Settings > Connections > Advanced options): the model menu lists the models of every address together,
  and each request goes to the address that lists its model. An address that does not answer is skipped, and
  **Test connection** names it. **Add connection** has an **NVIDIA PAIR** entry with its TensorFold and llama.cpp
  ports filled in. A saved API key is sent to every address of its connection, so adding an address on another
  server asks for the key again.

- **A scheduled task calls its MCP server without waiting for you.** In Auto mode a scheduled run no longer pauses
  before a call to an MCP server because it has already read a result. Before, a task that works through an MCP
  server stopped at its second call on every run, waited 15 minutes for an answer nobody was there to give, and the
  schedule paused itself after three such runs. Commands and installs in a scheduled run still ask after it has
  read the web or an MCP result, and a chat that holds Gmail, Drive or Calendar content still asks before every
  MCP call ([AUTONOMY.md](../AUTONOMY.md), section 5).
- **A scheduled task can run its commands without waiting for you.** A scheduled run that has read the web or an MCP
  result asks before every command and installation, in Auto mode too, and stops after 15 minutes without an
  answer. A task whose work is commands, such as one that rebuilds a site and pushes it, therefore stopped on every
  run. Its editor now has **Run commands without waiting for me**: with it the task's runs follow your approval mode
  as a chat you start yourself does. It is off by default, only you can turn it on (not a bot, and not an imported
  file), and the editor says what it gives up. Commands that always ask and chats with Gmail, Drive or Calendar
  content still ask ([AUTONOMY.md](../AUTONOMY.md), section 5).
- **A scheduled task has one entry in the chat list.** Every run of a task still opens a chat of its own, and the
  list now shows only the chat of the task's last run, so a daily task no longer adds an entry each day. The chats
  of earlier runs are kept: **Recent runs** on the task's card in **Tasks** opens the last 20, and **Search chats**
  finds any of them. An earlier run's chat is listed again while something is running in it, and all of a task's
  chats are when you delete the task. After an update, the earlier chats of tasks you already have leave the list
  the same way ([AUTONOMY.md](../AUTONOMY.md), section 6).
- **A repository with extra GGUF files downloads again.** A model repository that ships a file the image pairing
  did not know, such as the DSpark drafter of `unsloth/Inkling-2-Mini-GGUF`, ended its compatibility check with
  "different model families" and could not be downloaded at all. A DSpark drafter is now known as a companion
  file, like an MTP drafter, and is no longer offered as a model. For any other repository whose image component
  cannot be paired with certainty, the model downloads for text and the review says why under **No image component
  selected** ([MODEL-COMPATIBILITY.md](../MODEL-COMPATIBILITY.md)).
- **Editing an MCP server shows less.** The editor of a saved server shows its name, the **Enabled for agent**
  switch and the keys it needs. Transport, executable, arguments, working directory and the complete environment
  are under **Connection details**, folded until you open them; a server you are adding starts with them open.
  Nothing about what is saved or how a server connects changed.
- **Linux, Settings > Local models > Advanced:** the page shows the context window, the GPU memory fraction,
  concurrent sequences and the startup choice. The Python executable, the CUDA directory, the compilers, the model
  cache directory, the port, batch tokens and the FlashInfer switch are folded into **Environment and server
  details**, which opens by itself when the Python executable is not set or one of its settings is rejected. What
  is stored and how vLLM is started did not change.

## Published releases

The date is that of the tagged commit (`git log -1 --format=%ad --date=short v<version>`). A row without a tag has
a date only when its note states one.

| Version | Date | What it was about | Documents |
| --- | --- | --- | --- |
| 2.8.0 | 2026-11-25 | Coding tasks: a coding worker repairs what its own verification finds, a task that keeps failing the same checks stops, a wrong check is corrected before code changes, and the checks of a new page are written once the page exists. Checks: `fill` sets a slider, a date and a colour, a round trip counts as proof, and a requirement's kind can be corrected. | [notes](RELEASE-2.8.0.md), [tester guide](TESTING-2.8.0.md) |
| 2.7.0 | 2026-11-19 | After the live test of 2.6.0: browser checks press the navigation keys, one list for correcting checks, a notice for a request a broken connection cut off, and Linux vLLM context presets. Underneath, one registry of tool permissions, one place for how a run ends, and contract limits defined once. | [notes](RELEASE-2.7.0.md), [tester guide](TESTING-2.7.0.md) |
| 2.6.0 | 2026-11-12 | The harness rebuilt around a contract: fixed requirements, a ledger of checks that can be corrected with a reason, one completion decision, and a closing answer at a limit instead of a failed run. Specialists that write assigned files, several browser actions per call, and the source organized into folders with its documentation. | [notes](RELEASE-2.6.0.md), [tester guide](TESTING-2.6.0.md) |
| 2.5.0, repair update | 2026-11-09 | Replacement packages under the same version: a continued task keeps the user's instructions through compaction and delegation, development servers run as managed background commands, Linux vLLM shows startup progress and keeps diagnostics, and macOS ARM64 packages are added. | [notes](RELEASE-2.5.0-REPAIR-2026-11-09.md) |
| 2.5.0 | 2026-11-08 | Completing longer coding tasks with the coordinator in charge: workers hand back their changes and check results, the coordinator reviews and assigns the next batch. Managed vLLM on Linux ARM64. | [notes](RELEASE-2.5.0.md), [tester guide](TESTING-2.5.0.md) |
| 2.5.0-rc.1 | 2026-11-04 | Windows release candidate: task ownership, completion evidence, recovery, one active request per local model server, and a team view that follows the recorded work. Bot memory and shared project knowledge. | [notes](RELEASE-2.5.0-rc.1.md), [tester guide](TESTING-2.5.0-rc.1.md) |
| 2.4.0 | 2026-10-30 | The tabbed team workspace (Team, Browser, Code & files), the collaboration map and Spectre run diagnostics. | [notes](RELEASE-2.4.0.md) |
| 2.3.0 | 2026-10-23 | Jev review recovery and revised answers, visible coding workers and reviewers, browser-based acceptance checks, and a macOS Apple Silicon installer. | [notes](RELEASE-2.3.0.md) |
| 2.2.0 | 2026-10-22 | Work in the user's own Chrome tab, coordinated coding, longer tasks without repeated Continue, Stop and recovery after a lost connection. | [notes](RELEASE-2.2.0.md) |
| 2.2.0-preview.1 | not tagged | A preview of 2.2.0 without installers: Chrome tab control with Relay in front, audit fixes, safer handling of web pages, mail and MCP servers. | [notes](RELEASE-2.2.0-preview.1.md) |
| 2.1.0 | 2026-10-16 | Screenshots and a shared screen for Fixer, bounded advisory help from Jev, clearer model export and download failures. | [notes](RELEASE-2.1.0.md) |
| 2.0.0 | 2026-10-14 | The Focused chat interface in the main app and the standalone Fixer. | [notes](RELEASE-2.0.0.md) |
| 1.9.0 | 2026-10-14 | The application becomes Relay AI. A complete standalone Fixer export, chat search, and local models that load only when asked. | [notes](RELEASE-1.9.0.md) |
| 1.8.0 | 2026-10-13 | Fixer joins the default team, a suggested transfer lets the user keep the current bot and model, and remote models connect over Tailscale. | [notes](RELEASE-1.8.0.md), [tester checks](TESTING-1.8.0.md) |
| 1.7.0 | 2026-10-12 | Automatic routing of a task to a specialist, and coding as one visible sequence: plan, implement, review. | [notes](RELEASE-1.7.0.md) |
| 1.6.0 | 2026-10-11 | Answers are read aloud while they are written, Jev advises without rewriting the answer, and research reviews show the claim beside its source passage. | [notes](RELEASE-1.6.0.md), [earlier changes on main](RELEASE-1.6.0-HISTORY.md) |
| 1.5.0 | 2026-10-08 | An attachment in an earlier turn is shortened instead of the turn being dropped, ComfyUI is listed among the MCP servers, and the file picker offers every readable type. | [notes](RELEASE-1.5.0.md) |
| 1.4.2 | 2026-10-07 | The status line says what the model is doing, an expensive attachment says so before it is sent, and a restarted model server is not assumed to be the same one. | [notes](RELEASE-1.4.2.md) |
| 1.4.1 | 2026-10-06 | One fix: the engine section also shows for a llama.cpp build placed by hand. | [notes](RELEASE-1.4.1.md) |
| 1.4.0 | 2026-10-06 | Backups can be restored, the llama.cpp engine can be updated, and a failed edit says what is wrong. | [notes](RELEASE-1.4.0.md) |
| 1.3.0 | 2026-10-06 | The transcript shows the work as it happens, replies follow the user's language, conversations are backed up daily, and the summary of a long conversation is kept even when it is cut off. | [notes](RELEASE-1.3.0.md) |
| 1.2.0 | 2026-10-05 | A splash window at start, exports filed by bot, Spark can build a teammate, and approvals are answered where they are asked. | [notes](RELEASE-1.2.0.md) |
| 1.1.0 | 2026-10-02 | Prompt-cache reuse for local models, the server context window and reasoning budgets chosen in the app, messages typed while the agent works, saved keys encrypted at rest, a rebuilt Local models page and the built-in browser. | [notes](RELEASE-1.1.0.md) |
| 1.0.6 | 2026-09-23 | Tool groups per bot, a Diagnostics tab in Settings, and recurring schedules that survive a failed hour. | [notes](RELEASE-1.0.6.md) |
| 1.0.5 | 2026-09-23 | The agent loop split into modules, a measured Jev review, bots that schedule their own tasks, the default team, and commands that ask even in Auto mode. | [notes](RELEASE-1.0.5.md) |
| 1.0.4 | 2026-09-22 | Task recovery across handoff and Continue, Google Workspace and Gmail fixes, and local image support. | [notes](RELEASE-1.0.4.md) |
| 1.0.4-rc.1 | not tagged | The local candidate that preceded 1.0.4: persistent task identity and handoff continuation (Czech). | [notes](RELEASE-1.0.4-rc.1.md) |
| 1.0.3 | 2026-09-21 | Bounded X research, response limits that respect the saved setting, images for delegated workers, visible consultations and specialist suggestions. | [notes](RELEASE-1.0.3.md) |
| 1.0.2 | 2026-09-21 | Google Workspace accounts (Gmail, Drive, Calendar; read and search) and desktop fixes. | [notes](RELEASE-1.0.2.md) |
| 1.0.1 | 2026-09-21 | Bot workspaces with their own chats and models, cron schedules, export and import of bots and tasks, local-model fixes. | [notes](RELEASE-1.0.1.md) |
| 1.0.0 | 2026-09-21 | The first internal tester release. | [notes](RELEASE-1.0.0.md) |

Validation reports of individual releases are in [../reports/](../reports/); the release procedure is in
[RELEASING.md](../RELEASING.md).
