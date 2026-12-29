# Chat with Relay from Telegram

Leave the computer awake with Relay running and online. Each agent has a dedicated Telegram bot. Each agent uses its own model and tools with your usual workspace and approval settings.
Choose an approval mode you are comfortable with before pairing. Requests for approval appear on the desktop.
Anyone who can send messages from your paired Telegram account can send tasks to your agents. Telegram handles the text you send
and the replies, which may contain private information from your workspace.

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

## Talk to another agent

Create a separate bot in @BotFather for each agent and pair it in that agent’s settings. Open the private
chat with the person you want to work with. You can keep both chats open. Each has its own history,
model and thinking preferences. If you already had a shared bot, it now belongs to Spark. The earlier
conversations remain on your desktop.

After you send a request, a quiet message shows the lead agent and model. The same message updates when
a teammate, coding agent, hybrid advisor or independent hybrid reviewer joins. It shows the model and
connection. Enabling hybrid agents alone does not mean that another model was used.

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
Use `/status` to show the current choices again. An answer never approves an action. Review permission
requests on the desktop. Never provide passwords or other secrets in a reply.

## Controls

| In Telegram | What happens |
|---|---|
| `/status` | Show the current agent, progress or an open question. |
| `/stop` | Request cancellation of that task. Other chats are unaffected. |
| `/model` | Choose a model. Add a name to filter the list. |
| `/thinking` | Choose how much the selected model should think. |
| `/new` | Start a new conversation with your next message. The previous chat remains on the desktop. |
| `/help` | Show the controls. |

Send one text request at a time. While a task is running, new requests are declined. Wait for the reply or use `/stop`.
Group posts, forwarded messages, edits, attachments and messages over ten minutes old are ignored. Relay sends team updates, questions, task status and final answer to your phone. Open Relay to see files, activity and approval prompts.

## Disconnect or troubleshoot

**Disconnect** stops polling and removes only this agent’s link. An admitted task can still finish on the desktop.
Use `/stop` first to cancel it. If the token may have leaked, revoke it in @BotFather and pair with a new one.
The desktop saves the link using the operating system's key store. Without secure storage it lasts for this session only.

Relay uses outbound HTTPS [long polling](https://core.telegram.org/bots/api#getupdates). No public port or webhook is required.
If pairing fails, check whether your network or VPN allows access to `api.telegram.org`.
If another service uses this bot, create a separate bot. When the computer has been asleep, check `/status` and the desktop
conversation before resending a task. A model or tool that needs local approval may be waiting for you.
