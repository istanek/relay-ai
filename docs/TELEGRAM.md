# Chat with Relay from Telegram

Leave the computer awake with Relay running and online. Each agent has a dedicated Telegram bot. Each agent uses its own model and tools with your usual workspace and approval settings.
Choose an approval mode you are comfortable with before pairing. Anyone with access to the paired Telegram
account can send tasks and approve actions. Telegram handles the replies and approval details, including
task instructions, command lines, file paths and proposed edits. These may contain private information.

## Connect a phone

1. In Telegram, open the official [@BotFather](https://core.telegram.org/bots/tutorial#obtain-your-bot-token)
   and send `/newbot`. Create a dedicated bot. Keep its token private.
2. On the computer, open **Agents**, choose **Settings** for a saved agent, then open **Telegram**. Paste the token in **Bot token** and choose **Start pairing**.
3. Check the bot username shown by Relay. Send the **entire** one-time command to that bot in a private chat within five minutes.
   Keep the code private until the bot confirms the connection.
4. Send a short question. Follow-ups stay in the same conversation, which is also available on the desktop.

While the agent works, look for the typing indicator in your chat. It pauses when the agent asks
you a question. Relay sends the final answer when the task finishes. Long replies may arrive in
several messages. Relay sends formatted answers as [Telegram rich messages](https://core.telegram.org/bots/api#sendrichmessage)
with headings, lists, quotations, tables and code. If Telegram rejects the rich format, Relay tries
a simpler layout. Short plain replies and menu buttons work as before.

Long summaries with labelled entries use full-width sections. Tap a title to fold or reopen its
details. Entries start open. A source at the end of a sentence gets its own link line. Numbered
instructions, checklists and short lists keep their original structure.

## Pictures and pages

Ask the paired bot to create a picture or page. Relay sends the result to that private chat automatically,
including work delegated to another agent. PNG, JPEG and WebP images appear as photos when possible.
GIFs arrive as animations. Relay sends HTML, SVG, PDF and other supported graphics as downloadable files.
Ask for a self-contained HTML page if you want to open it on your phone without separate assets.
Relay also sends a complete HTML or SVG document returned directly in the answer as a file.

Files over 50 MB, changed files and files containing known keys stay on the desktop.
If delivery cannot be confirmed, check the original in Relay. A link in a reply cannot request a local upload.

## Talk to another agent

Create a separate bot in @BotFather for each agent and pair it in that agent’s settings. Open the private
chat with the person you want to work with. You can keep both chats open. Each has its own history,
model and thinking preferences. If you already had a shared bot, it now belongs to Spark. The earlier
conversations remain on your desktop.

## Choose who handles a request

Relay checks the same team options as the desktop. When it suggests a coding team, the card names
the coordinator who plans and reviews the work, the agent who would implement it and their proposed models
and connections. Tap **Použít tým**
to use the team, **Pouze** followed by the current agent’s name to keep the request with that agent,
or **Zrušit** to cancel. A specialist suggestion offers **Předat** for just that request. The specialist
gets a separate chat with the new request. Your next message goes back to the paired agent.

The task waits for your choice. Use `/status` to replace the buttons, or `/stop` to cancel.
The choice expires after ten minutes or when Relay restarts. Send the request again if it expires.
New messages sent while a choice is pending are discarded. An approved coding team stays attached
to the chat for follow-up edits. Explanations stay with the coordinator. Use `/new` to start fresh.

The card updates as the team works. It distinguishes a worker waiting for an assignment from one
who has started coding. It also shows the coordinator's review and the models and connections in use.
When there is no choice card, a quiet message shows any teammates, hybrid advisors or independent
reviewers who join. Ordinary replies skip the recurring lead announcement. Tool approvals remain separate.

## Choose a model and thinking level

Finish the current task or use `/stop` first. Send `/model` and tap a model from a configured connection.
The menu includes models installed on the computer. Use the page buttons to browse, or send `/model qwen`
to search by model or connection name. Check the connection on the button. Your next message will send
the conversation context to that provider. Use `/new` before sending it if you want to start fresh.

**Installed** means Relay can load the model when you next send a request. **Loaded** means the model is
already running. You’ll see a notice during a cold start. A local switch can change which model is in
memory for other chats on the computer. Relay won’t replace a model that another task is using. Send
`/stop` to withdraw a waiting prompt. The model itself may finish loading.

Tap **Thinking level** in `/model` or send `/thinking` and tap a level. The choices depend on the model and its server. Some models offer
only On and Off, or have no adjustable thinking. Use `/status` between tasks to check the selection.

The pairing remembers a model for each agent and a thinking choice for each agent and model.
Starting a new chat preserves those choices. Choose **Use agent default** in
`/model` or **Use Relay setting** in `/thinking` to follow the desktop again. These choices do not
edit the desktop settings. Disconnecting removes the pairing and its choices.

## Answer a question

When the agent needs your input it can offer choices. Tap one or send your own text while the question
is open. You can also answer on the desktop. Only the first reply is accepted for the question.
Use `/status` to show current choices again. Never provide passwords or other secrets in a reply.

## Approve an action

Relay sends approval cards for tasks started through this pairing, including delegated steps and later
runs of schedules created by those tasks. A task started on the desktop stays there, even in the same chat.
Each card has its own buttons. Review every part of the action, then tap a button or decide on the desktop.
The first decision wins. A text message or an answer to a question cannot approve an action.

- **Create task** confirms the displayed schedule. It grants no standing command permissions.
- **Approve once** applies to the displayed action. Use the desktop for standing permissions and Auto mode.
- **Reject and stop** stops the action. Declining a schedule, transfer or browser request lets the agent continue without it.
- If a preview is too large or Relay detects sensitive details, the phone offers rejection and directs you to the desktop to allow it.

Scheduled runs have 15 minutes to receive approval. Other requests expire after 24 hours. Use `/status` to
replace open cards with fresh buttons. A new pairing does not inherit the previous pairing's schedules.

## Controls

| In Telegram | What happens |
|---|---|
| `/status` | Show current progress, questions and pending approvals, including scheduled runs. |
| `/stop` | Request cancellation of that task. Other chats are unaffected. |
| `/model` | Choose a model. Add a name to filter the list. |
| `/thinking` | Choose how much the selected model should think. |
| `/new` | Start a new conversation with your next message. The previous chat remains on the desktop. |
| `/help` | Show the controls. |

Send one text request at a time. While a task is running, new requests are declined. Wait for the reply or use `/stop`.
Relay ignores incoming attachments, group posts, forwarded messages, edits and messages over ten minutes old.
Open Relay to see all files, activity and approval prompts.

## Disconnect or troubleshoot

**Disconnect** stops polling and removes only this agent’s link. An admitted task can still finish on the desktop.
Use `/stop` first to cancel it. If the token may have leaked, revoke it in @BotFather and pair with a new one.
The desktop saves the link using the operating system's key store. Without secure storage it lasts for this session only.

Relay uses outbound HTTPS [long polling](https://core.telegram.org/bots/api#getupdates). No public port or webhook is required.
Relay tries two Telegram Bot API IPv4 addresses and system DNS, remembering the last working route
while the app is open. Each connection verifies the certificate for `api.telegram.org`.
If pairing fails, check whether your network or VPN allows access to `api.telegram.org`.
If Relay cannot verify the certificate, ask your network administrator to check the connection to that host.
Token validation requires a trusted connection.
If another service uses this bot, create a separate bot. When the computer has been asleep, check `/status` and the desktop
conversation before resending a task. An action may be waiting for approval.
