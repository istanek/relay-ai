# Chat with Relay from Telegram

Leave the computer awake with Relay running and online. Spark is the initial agent. Each agent uses its own model and tools with your usual workspace and approval settings.
Choose an approval mode you are comfortable with before pairing. Requests for approval appear on the desktop.
Anyone who can send messages from your paired Telegram account can send tasks to your agents. Telegram handles the text you send
and the replies, which may contain private information from your workspace.

## Connect a phone

1. In Telegram, open the official [@BotFather](https://core.telegram.org/bots/tutorial#obtain-your-bot-token)
   and send `/newbot`. Create a dedicated bot. Keep its token private.
2. On the computer, open **Settings → Telegram**. Paste the token in **Bot token** and choose **Start pairing**.
3. Check the bot username shown by Relay. Send the **entire** one-time command to that bot in a private chat within five minutes.
   Keep the code private until the bot confirms the connection.
4. Send a short question. Follow-ups stay in the same conversation, which is also available on the desktop.

While the agent works, look for the typing indicator in your chat. It pauses when the agent asks
you a question. Relay sends the final answer when the task finishes. Long replies may arrive in
several messages. Bold text, code samples and links use Telegram’s own formatting.

## Choose an agent

Send `/agent` in the paired private chat. Tap a name to switch. The check mark shows the current agent.
The list comes from Relay, including your own agents. Wait for the current task to finish or send `/stop`
before switching. Each agent keeps its own Telegram conversation. Returning to an agent continues that
conversation. `/new` starts over only for the selected agent. The old chat remains on the desktop.

If you remove the selected agent in Relay, choose another before sending more work. Open a fresh menu
if the buttons have expired. A saved pairing remembers your selection after a restart.

## Answer a question

When the agent needs your input it can offer choices. Tap one or send your own text while the question
is open. You can also answer on the desktop. Only the first reply is accepted for the question.
Use `/status` to show the current choices again. An answer never approves an action. Review permission
requests on the desktop. Never provide passwords or other secrets in a reply.

## Controls

| In Telegram | What happens |
|---|---|
| `/agent` | Choose a Relay agent from the list. |
| `/status` | Show the current agent, progress or an open question. |
| `/stop` | Request cancellation of that task. Other chats are unaffected. |
| `/new` | Start a new conversation with your next message. The previous chat remains on the desktop. |
| `/help` | Show the controls. |

Send one text request at a time. While a task is running, new requests are declined. Wait for the reply or use `/stop`.
Group posts, forwarded messages, edits, attachments and messages over ten minutes old are ignored. Relay sends the agent menu, questions, task status and final answer to your phone. Open Relay to see files, activity and approval prompts.

## Disconnect or troubleshoot

**Disconnect** stops polling and removes the local link. An admitted task can still finish on the desktop.
Use `/stop` first to cancel it. If the token may have leaked, revoke it in @BotFather and pair with a new one.
The desktop saves the link using the operating system's key store. Without secure storage it lasts for this session only.

Relay uses outbound HTTPS [long polling](https://core.telegram.org/bots/api#getupdates). No public port or webhook is required.
If pairing fails, check whether your network or VPN allows access to `api.telegram.org`.
If another service uses this bot, create a separate bot. When the computer has been asleep, check `/status` and the desktop
conversation before resending a task. A model or tool that needs local approval may be waiting for you.
