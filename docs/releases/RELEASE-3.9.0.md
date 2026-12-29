# Relay AI 3.9.0

You can now talk to any of your Relay agents from Telegram. And when an agent needs a decision
from you, it can pause, offer a few choices and carry on as soon as you answer.

## Give each agent a private chat

Open **Agents**, choose **Settings** on an agent and open **Telegram**. Pair a different bot from
@BotFather with each agent you want to reach. Then just open the chat you want on your phone.

You can plan a trip with Spark, ask another agent to look up train times, then return to Spark
and pick up where you left off. Send `/new` to start fresh in just that chat.

If you already paired Telegram, your bot stays with Spark. You’ll still find your earlier
conversations on your computer.

## Choose a model from your phone

Send `/model` and tap the model you want. If the list is long, type part of a name, like `/model qwen`.
Check the connection before you choose. It will receive the chat context with your next message.

Local models appear even when they aren’t running. Pick one and send a message. Relay lets you
know while it loads. If another task needs the current model, Relay asks you to try again later.

Choose **Thinking level** in `/model` or send `/thinking` to choose between a quicker reply and more time to think, where the model supports it.
Each agent remembers your Telegram choices. Your usual desktop settings stay the same.

## See when your agent is working

A quiet update shows who took your request and which model they’re using. If they bring in
a teammate or ask a second model for advice, the same message updates with the new names.

Telegram shows a typing indicator while your agent works. Relay sends the answer as soon as the task
finishes. A travel plan can arrive with headings and a packing list, a comparison as a table,
and a code sample in its own block.

## Answer a question and keep going

Ask for an invitation and your agent might ask whether it should sound friendly, playful or formal.
Pick an option or write your own answer, like “Keep it short and mention that kids are welcome.”

- **On your computer**, click an answer or use the up and down arrows and press Enter.
- **In Telegram**, tap a button or type a reply. Send `/status` to see the question again.

The time you spend deciding doesn’t count against the task’s time limit. You can answer a Telegram
task on your computer too. Relay accepts the first answer and continues the same task.

Keep Relay open and your computer awake and online. Files and permission requests stay on your
computer. Don’t send passwords or other secrets in a reply.

## After you update

Close Relay and run the Windows installer for your computer. Choose **x64** for Intel or AMD and
**arm64** for Windows on ARM. Keep your usual installation folder. Open **Settings → About** to
check for **3.9.0**. Both installers are unsigned, so Windows may show a warning.

See the [Telegram setup guide](../TELEGRAM.md), [tester guide](TESTING-3.9.0.md) and
[architecture diagram](../images/relay-ai-architecture-2026-12.md).
