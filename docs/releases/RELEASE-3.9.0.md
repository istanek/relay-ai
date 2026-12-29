# Relay AI 3.9.0

You can now talk to any of your Relay agents from Telegram. And when an agent needs a decision
from you, it can pause, offer a few choices and carry on as soon as you answer.

## Switch agents without losing your place

Send `/agent` in your private Telegram chat and tap a name. A check mark shows who you’re talking
to. The list includes agents you’ve created in Relay.

Say you’re planning a trip with Spark. You can switch to another agent to work on a presentation,
then return to Spark and pick up the trip where you left off. Each agent keeps its own Telegram
conversation. If you want a fresh start, `/new` affects only the agent you’ve selected.

Finish the current task or send `/stop` before switching. If you’ve already paired Telegram, you
can keep using the same bot. For a first connection, open **Settings → Telegram** on your computer.

## Choose a model from your phone

Send `/model` and tap the model you want. If the list is long, type part of a name, like `/model qwen`.
Check the connection before you choose. It will receive the chat context with your next message.

Use `/thinking` to choose between a quicker reply and more time to think, where the model supports it.
Each agent remembers your Telegram choices. Your usual desktop settings stay the same.

## See when your agent is working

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
