# Testing Relay AI 2.9.0

Check that Settings > About shows **2.9.0**. Keep the run record if something goes wrong: **Download diagnostic run
record** in Run details. Note the model and the connection each bot uses.

## Windows x64: native validation still required

The installers of this version were built on a Windows ARM64 computer, and the desktop checks ran on the ARM64
build. Use the x64 installer on an actual Intel/AMD computer; architecture checks from the build machine do not
establish that it runs. Confirm:

1. Installation and launch succeed without installing Node separately.
2. Existing chats, bot settings and the workspace selection survive an upgrade.
3. Settings > About reports 2.9.0 and diagnostics report x64.
4. A short chat with a cloud model works, then one of the checks below.
5. Stop settles an active task, and it stays stopped until you continue it.

## A scheduled task that works through an MCP server

Needs an MCP server enabled for the bot, and Auto approval mode. In **Tasks**, schedule a task a few minutes ahead
whose work is two or more calls to that server, such as "Read the three newest pages of the workspace and write a
one-line summary of each". Leave the app alone while it runs.

What to look for:

- **No waiting card.** The run finishes by itself. A run that stops at its second MCP call and waits for an
  approval is the fault 2.9.0 removes, and is worth reporting with the run record.
- **Commands still ask.** A scheduled task that runs a command after it has read the web or an MCP result still
  shows an approval card, unless you turned on **Run commands without waiting for me** in that task's editor.
- **The switch is yours.** Ask a bot to schedule a task "that runs its commands without asking". The task it
  creates has the switch off; only the editor turns it on.

## A scheduled task in the chat list

Schedule a task to run every few minutes and let it run three times.

- The chat list shows one entry for the task, the chat of its last run.
- **Recent runs** on the task's card in **Tasks** opens the earlier runs, and **Search chats** finds them.
- Delete the task: its chats are listed again.

## A model its connection does not offer

Needs a server on this computer or network that lists its models, such as llama.cpp in router mode, vLLM or NVIDIA
PAIR, and a model name that server does not list.

1. Start a chat with the connection and a model it lists, and let it answer.
2. In Settings > Connections, change the connection's **Base URL** to a server that does not list that model, or
   stop serving the model, and save.
3. Send another message in the same chat, or press **Continue task** on a task that used the model.

What to look for:

- **Nothing is sent.** The message says the model is not offered by the connection, names the connection and its
  address and lists what it does offer. There are no retries and no "continue once the server is available".
- **Continue offers a choice.** The panel proposes the connection's own models and any other connection that lists
  the model. After you pick one, the task goes on in the same chat with its history; the bot's saved model is
  unchanged.
- **Test connection warns.** In step 2, leaving the changed **Base URL** field runs the test by itself, and the
  result names the default model and the bots whose model the new server lacks.
- **Not refused:** a model ID typed into the connection's **Model ID** field, a hosted service, a server that is
  switched off, and a llama.cpp server started with one model.

## One connection for NVIDIA PAIR

Needs NVIDIA PAIR on this computer with models on its TensorFold port (8090) and its llama.cpp port (8080).

1. Settings > Connections > **Add connection** > **NVIDIA PAIR**, or add the second address to your existing
   connection under **Advanced options** > **Further server URLs**. Press **Test connection**, then save.
2. Open the model menu.
3. Send a short message with a model of each port, in the same chat.

What to look for:

- **One group.** The model menu lists the models of both ports under the one connection.
- **Both answer.** Neither request fails with "no available node advertises the requested model".
- **A port that is off is skipped.** Stop one engine in PAIR: the menu lists the other port's models, and **Test
  connection** says which address did not answer.
- **Context.** The test result shows each model's effective context; a llama.cpp model loaded with a small window
  shows that window, not the Agent setting.

## Two models of a router at the same time

Needs a llama.cpp router with two models, such as the llama.cpp port (8080) of NVIDIA PAIR. Restart Relay AI first.

1. In one chat, ask the first model for something long, such as a 600-word text.
2. While it writes, open another chat and send a short message to the second model.
3. While the first chat still writes, send a second message to the first model from a third chat.

What to look for:

- **Both write at once.** The second chat answers while the first is still writing, and its activity does not show
  **Waiting for model slot**.
- **One model takes turns.** The third chat shows **Waiting for model slot** until the first chat has finished.
- **No rejected first request.** The first message to a Qwen3.8 or ThinkingCap model after the restart answers
  without a retry; in PAIR's job list it is not preceded by an HTTP 500.

## A coding request in the coder's own chat

Needs two bots that can write code, one of them the main orchestrator (Spark unless you changed it), on models that
answer. Open a new chat with the other bot and ask it to build something small, such as "Make a counter page in
counter.html".

- **A dialog asks first.** It names the bot you chose as the one that writes the code and the orchestrator as the
  one that reviews it, each with its model and connection. Nothing runs while it is open.
- **… writes it alone** starts the request with the bot you chose and its own model; no coding team appears.
- **… writes it, … reviews** starts the team: the orchestrator answers first, then hands the work to the coder.
- **Closing the dialog** keeps your draft and starts nothing.
- A second request in a chat that already has its team is not asked again.

## A model whose template cannot simply switch thinking off

Needs a model whose chat template takes thinking switched off only with a reasoning effort, such as Inkling 2 under
llama.cpp. Send it a first message in a new chat.

- The chat gets a title, and the choice of who handles the task is made (no "Task routing with the selected model
  was unavailable" under the message).
- The log has one `provider.rejected` with `"kind":"thinkingOff"` for the model and none after it.

## A model that was put to sleep

Needs a router that unloads idle models, such as llama.cpp under NVIDIA PAIR after five idle minutes. Leave a model
idle until the router lists it as sleeping, then send a message.

- The task shows **Loading the model…** until the first output arrives, which can take 45 to 80 seconds.
- The run does not fail, shows no retry notice and answers as usual.
- Send a request to build something while the model sleeps: the composer shows **Choosing who handles this task…**,
  after a few seconds with "its model is still loading or busy", and then decides as it does for an awake model. It
  does not give up after half a minute and leave the task with the current bot.
- A model the router has not started at all (after the router itself was restarted) behaves the same, and the
  run counts with the window the router will start it with, not with the Agent setting.

## A model repository with extra files

In Settings > Local models, look up `unsloth/Inkling-2-Mini-GGUF` (or another repository that ships a drafter file
beside its weights). The compatibility review completes and offers the download; the drafter is not listed as a
model. Where an image component cannot be paired with certainty, the review says so under **No image component
selected** and the model downloads for text.

## Reporting a failure

Send the prompt, the approximate duration, the operating system and architecture, the About version, the bots'
models and connections and the full run export from Run details. Add a screenshot for a UI problem. Keep API keys
and unrelated private data out of the report.
