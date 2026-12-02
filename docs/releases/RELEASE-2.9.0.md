# Relay AI 2.9.0

Relay AI 2.9.0 is about two things. Scheduled tasks run without you: a task that works through an MCP server or
through commands no longer stops and waits for an answer nobody is there to give, and a task has one entry in the
chat list instead of one per run. Model connections say what they offer: a model its connection does not serve is
refused before anything is sent, Continue lets you pick one that is served, and a router that serves its models on
several ports, such as NVIDIA PAIR, is one connection whose models answer at the same time. A coding request now
also asks who leads it in the chat of the bot that is to write the code.

## Scheduled tasks

- **A scheduled task calls its MCP server without waiting for you.** In Auto mode a scheduled run no longer pauses
  before a call to an MCP server because it has already read a result. In 2.8.0 a task that works through an MCP
  server stopped at its second call on every run, waited 15 minutes for an answer, and the schedule paused itself
  after three such runs. Commands and installs in a scheduled run still ask after it has read the web or an MCP
  result, and a chat that holds Gmail, Drive or Calendar content still asks before every MCP call.
- **A scheduled task can run its commands without waiting for you.** A task whose work is commands, such as one that
  rebuilds a site and pushes it, stopped on every run once it had read the web or an MCP result. Its editor now has
  **Run commands without waiting for me**: with it the task's runs follow your approval mode as a chat you start
  yourself does. It is off by default, only you can turn it on (not a bot, and not an imported file), and the editor
  says what it gives up. Commands that always ask, and chats with Gmail, Drive or Calendar content, still ask.
- **A scheduled task has one entry in the chat list.** Every run of a task still opens a chat of its own, and the
  list shows only the chat of the task's last run, so a daily task no longer adds an entry each day. The chats of
  earlier runs are kept: **Recent runs** on the task's card in **Tasks** opens the last 20, and **Search chats**
  finds any of them. After the update, the earlier chats of tasks you already have leave the list the same way.

## Model connections

- **A model its connection does not offer is said so, before anything is sent.** A server on this computer or
  network is asked what it offers before a run and before **Continue task**. When the model is not in its list,
  nothing is sent and the message names the model, the connection and what it does offer. In 2.8.0 a router
  answered such a request with HTTP 502 at once, the app retried twice and said to continue once the server was
  available again. A model ID you typed into the connection is never refused, nor is a server whose list cannot be
  read, a hosted service, or a llama.cpp server with a single model.
- **Continue offers a model the connection does serve.** After that refusal, Continue lets you pick one of the
  connection's models or another connection that offers the model. The choice applies to that run: the task's
  criteria, usage and history stay, and the bot's own setting is not changed.
- **A rejection that says the model is unknown is not retried,** on any connection. Other 502 and 503 answers and
  timeouts are retried as before.
- **One connection for a router with several ports.** NVIDIA PAIR serves each engine on a port of its own, so its
  models needed one connection per port, or a changed Base URL each time. A connection now takes **Further server
  URLs** (Settings > Connections > Advanced options): the model menu lists the models of every address together,
  and each request goes to the address that lists its model. An address that does not answer is skipped, and
  **Test connection** names it. **Add connection** has an **NVIDIA PAIR** entry with its TensorFold and llama.cpp
  ports filled in. A saved API key is sent to every address of its connection, so adding an address on another
  server asks for the key again.
- **The models of a llama.cpp router answer at the same time.** A model server on this computer answers one request
  at a time, and every other request waits for its slot. That was also true of a llama.cpp router (llama-server with
  several models, the llama.cpp port of NVIDIA PAIR), where each model runs in a server of its own, on this computer
  or another one: a chat on one model could wait minutes for another chat's answer from a different model. Each
  model of such a router now has its own slot, so bots, tasks and chats on different models no longer wait for each
  other. One model still answers one request at a time, and every other local server works as before.
- **A router's model is known before its first request.** The app asks a llama.cpp router for the model's own chat
  template, window and image input, which a sleeping model answers without loading. A model whose template wants its
  system messages first, such as Qwen3.8 and ThinkingCap, no longer has its first request after every start of the
  app rejected with HTTP 500 and sent again, and it gets the thinking levels its template takes.
- **A connection test warns about models the server no longer offers.** After **Test connection**, and after you
  leave a changed address, the result names the default model and the bots set to that connection whose model is
  missing from the server's list, and shows the context each listed model really gets: the smallest of the Agent
  setting, the connection's **Server context cap** and the window the server loaded the model with.
- **A model's own window limits the run.** A llama.cpp model's loaded window now counts, so a model loaded with
  65,536 tokens is no longer run with the 1,000,000 of the Agent setting. A model its router has not loaded yet
  takes the window from the arguments the router will start it with (`--ctx-size`), or the one it last reported,
  and where a router's list names both the window a model runs with and a larger one it was trained for, the one
  it runs with counts.
- **A model that must load is waited for.** A router that puts a model to sleep after idle time, or has not started
  it yet, needs 45 to 80 seconds for the next request. The task shows **Loading the model…** meanwhile, the wait for
  a first byte is at least 180 seconds, and it counts neither as a failure nor as a retry. Titles, lessons and the
  choice of who handles a task wait for such a model too: before, that choice gave up after 25 seconds and the
  task stayed with the current bot, while the same task in a chat whose model was awake got its coding team.
- **A long prompt is read to the end.** A model reads its whole prompt before it writes. A request that was silent
  for five minutes was cut off and sent again, however long its prompt; on slow hardware, or in a bad moment, a
  prompt of 40,000 tokens takes longer than that. Once the server has taken a request, it is now waited for as long
  as a prompt of its size takes at 150 characters a second, at most half an hour, and the task shows **Reading a
  long prompt…**. A stream that started and then stopped still has five minutes, and Stop ends any wait.
- **Thinking off for a template that needs an effort with it.** Titles, lessons, summaries and the choice of who
  handles a task switch thinking off. A chat template that takes that only together with a reasoning effort it
  names (Inkling 2) answered every such request with HTTP 500. The request is now sent again with the lowest
  effort, and the model is remembered, so the next one is right the first time.

## Coding with a team

- **A coding request asks who leads it, in the coder's own chat too.** A request to build software starts a coding
  team: the main orchestrator plans the work, the chosen bot writes the code and the orchestrator reviews it. In the
  orchestrator's chat, and when another bot was the better coder, a dialog asked first. In the chat of the bot that
  is to write the code it did not, so a task given to one bot started under the orchestrator and its model without a
  question. That chat now asks as well: **… writes it alone** keeps the request with the bot you chose, and
  **… writes it, … reviews** starts the team. A chat that already has its team is not asked again.

## Settings and the model library

- **A repository with extra GGUF files downloads again.** A model repository that ships a file the image pairing
  did not know, such as the DSpark drafter of `unsloth/Inkling-2-Mini-GGUF`, ended its compatibility check with
  "different model families" and could not be downloaded. A DSpark drafter is now known as a companion file, like
  an MTP drafter, and is no longer offered as a model. For any other repository whose image component cannot be
  paired with certainty, the model downloads for text and the review says why under **No image component
  selected**.
- **Editing an MCP server shows less.** The editor of a saved server shows its name, the **Enabled for agent**
  switch and the keys it needs. Transport, executable, arguments, working directory and the complete environment
  are under **Connection details**, folded until you open them; a server you are adding starts with them open.
- **Linux, Settings > Local models > Advanced** shows the context window, the GPU memory fraction, concurrent
  sequences and the startup choice. The Python executable, the CUDA directory, the compilers, the model cache
  directory, the port, batch tokens and the FlashInfer switch are folded into **Environment and server details**,
  which opens by itself when the Python executable is not set or one of its settings is rejected.

## For developers

- **What a connection offers** is one module, `lib/models/modelAvailability.ts`: a connection's `/models` is kept
  for 30 seconds (`connectionModels`), with the window each model was loaded with (`listedContext`) and whether a
  router put it to sleep. `assertLocalModelOffered` is the check before sending, called by `app/api/chat/route.ts`,
  which answers 409 `model_not_offered` with what is available and which other connections offer the model, and by
  `lib/agent/llm.ts`. `modelNotOffered` (`lib/models/modelEndpointError.ts`) recognizes the rejection, and
  `providerRetry` does not retry it.
- **Continue with another model.** `continueModel` and `continueEndpoint` on the chat command apply to one run;
  the panel is `app/ModelChoicePanel.tsx`.
- **Several addresses.** `Endpoint.extraUrls`, saved as `LLM_<ID>_EXTRA_URLS`. `routedEndpoint` returns the
  connection at the address that lists the model and is applied where a run starts, at a handoff, in `completeText`
  and in `modelContext`, so the window, the chat template and the quirks are those of the server that answers.
  X Search, image generation and the checks about the app's own llama-server use the Base URL alone.
- **Waiting for a model.** `firstByteMs` in `lib/models/modelStreamWatchdog.ts`, set by `LLM_FIRST_BYTE_SECONDS`;
  `StreamCallbacks.onModelLoading` carries the stage to the run.
- **Routers.** `lib/models/serverRole.ts` keeps which servers answered `"role":"router"` to `/props`, written where
  `/props` is already read. `inferencePolicy` (`lib/models/inferenceAdmission.ts`) gives each model of a router a
  lane, and `LLM_<ID>_MAX_CONCURRENT_REQUESTS` counts per model there. `modelContext` reads `/props?model=<ID>` at a
  router; a model the router does not answer for keeps what the router and the list say. A router with one model is
  no longer taken for a single llama-server, which serves any model ID.
- **The log of a rejected request.** `provider.rejected` carries `said`, the server's own error message cut to 200
  characters (`rejectionWords` in `lib/models/modelEndpointError.ts`); the body is still not logged.
- **Request shapes learned from rejections** are one function, `learnedShape` in `lib/models/provider.ts`; the new
  case is `thinkingOff` (`offWithEffort` in `lib/models/reasoning.ts`).
- **Models that must load.** `isListedSleeping` counts `sleeping`, `unloaded` and `loading`; `routingAllowance`
  (`lib/team/currentModelRouting.ts`) gives task routing the first-byte allowance for such a model, and the
  composer waits `ROUTING_WAIT_MS` (four minutes) for the answer. `listedContext` reads `--ctx-size` from a
  router's launch arguments, and `modelContext` keeps the window a router's model last reported.
- **Long prompts.** `promptReadingMs` and `promptChars` in `lib/models/modelStreamWatchdog.ts`;
  `StreamCallbacks.onPromptReading` carries the stage. Model requests use `patientDispatcher`
  (`lib/platform/networkReset.ts`), whose header and body limits are 35 minutes instead of undici's five.
- **Scheduled runs and approvals.** `untrustedContentRisk` (`lib/tools/untrustedContent.ts`) decides what a
  scheduled run asks about after outside content; the task's own switch is the column
  `scheduled_tasks.unattended_commands`, added when the database is opened, and only the task editor sets it.
  `unlistedTaskChats` (`lib/team/scheduledTasks.ts`) decides which of a task's chats the list leaves out.
- **Model files.** `COMPANION_FILE` in `lib/models/modelFiles.ts` names drafter files; `selectImageProjector`
  (`lib/models/modelVision.ts`) refuses an image component it cannot pair with certainty, and the download review
  says so.
- **Node.js 26.** The network reset replaces the global dispatcher where undici 8 keeps it, and the suite also
  passes on Node.js 26.
- [ARCHITECTURE.md](../ARCHITECTURE.md) has the module map and the "Model availability" entry;
  [AUTONOMY.md](../AUTONOMY.md), sections 5 and 6, describes approvals in scheduled runs and a task's chats;
  [MODEL-COMPATIBILITY.md](../MODEL-COMPATIBILITY.md) describes the pairing of image components.

## Models and platforms

Model quality still matters: these changes make a connection say what it serves, they do not make every model able
to finish every long task. The check before sending reads the server's own list, so it is as right as that list.

This release provides Windows installers for ARM64 and x64 (Intel/AMD), built on a Windows ARM64 computer. The
desktop checks ran on the ARM64 build. The x64 installer is cross-built and checked for its architecture there;
running it on an Intel/AMD computer remains the test that counts. macOS and Linux packages are built separately, on
those systems, and are added to the release once they have been checked there; until then the latest package is
2.7.0 for macOS on Apple Silicon. Windows installers are unsigned.

Linux ARM64 packages (AppImage and tar.gz) are attached, built from the `v2.9.0` tag and checked on Linux ARM64
(Hyprland, Wayland): package audit, the packaged-app check and the AppImage restart check. Linux packages are
unsigned. On Linux, close Relay AI, make the AppImage executable and start it in place of the previous one; the
profile, chats, bot settings and workspace stay where they are.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **2.9.0**
in Settings > About after launching.

Use the [tester guide](TESTING-2.9.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.

