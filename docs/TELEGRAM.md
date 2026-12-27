# Chat with Relay from Telegram

Leave the computer awake with Relay running and online. Spark uses your usual model, workspace, tools and approval settings.
Choose an approval mode you are comfortable with before pairing. Requests for approval appear on the desktop.
Anyone who can send messages from your paired Telegram account can give Spark tasks. Telegram handles the text you send
and the replies, which may contain private information from your workspace.

## Connect a phone

1. In Telegram, open the official [@BotFather](https://core.telegram.org/bots/tutorial#obtain-your-bot-token)
   and send `/newbot`. Create a dedicated bot. Keep its token private.
2. On the computer, open **Settings → Integrations → Telegram**. Paste the token in **Bot token** and choose **Start pairing**.
3. Check the bot username shown by Relay. Send the **entire** one-time command to that bot in a private chat within five minutes.
   Keep the code private until the bot confirms the connection.
4. Send a short question. Follow-ups stay in the same conversation, which is also available on the desktop.

## Controls

| In Telegram | What happens |
|---|---|
| `/status` | Check whether your Telegram task is running. |
| `/stop` | Request cancellation of that task. Other chats are unaffected. |
| `/new` | Start a new conversation with your next message. The previous chat remains on the desktop. |
| `/help` | Show the controls. |

Send one text request at a time. While a task is running, new requests are declined. Wait for the reply or use `/stop`.
Group posts, forwarded messages, edits, attachments and messages over ten minutes old are ignored. Only the final
answer or task status goes back to your phone. Open Relay to see files, activity and approval prompts.

## Disconnect or troubleshoot

**Disconnect** stops polling and removes the local link. An admitted task can still finish on the desktop.
Use `/stop` first to cancel it. If the token may have leaked, revoke it in @BotFather and pair with a new one.
The desktop saves the link using the operating system's key store. Without secure storage it lasts for this session only.

Relay uses outbound HTTPS [long polling](https://core.telegram.org/bots/api#getupdates). No public port or webhook is required.
If another service uses this bot, create a separate bot. When the computer has been asleep, check `/status` and the desktop
conversation before resending a task. A model or tool that needs local approval may be waiting for you.
