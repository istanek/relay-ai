# Trying Relay AI 3.9.0

Choose the unsigned **x64** installer for Intel or AMD, or **arm64** for Windows on ARM.
Check the installer against SHA256SUMS.txt. Close Relay and install into your usual folder.
Windows may show a warning about the publisher. Confirm **3.9.0** in **Settings → About**.
Use a test folder and invented data. Record the model and connection you choose.

## Switch agents on your phone

1. Use an existing pairing or follow the [Telegram guide](../TELEGRAM.md) with a dedicated bot.
   Leave Relay open and your computer awake. Keep tokens, codes and private data out of test reports.
2. Send `/agent`. Compare the names with **Agents** on the desktop. Create a test agent in Relay
   and check that the next menu includes it. The check mark should identify the current agent.
3. Choose Spark and discuss a fictional trip. Switch to the test agent and ask about a picnic.
   Return to Spark. Check both conversations in Relay. Each should contain its own messages.
4. Once the task finishes, restart Relay with a saved pairing. Send `/status` and check the agent.
   Use `/new` and send a message. The other agent’s chat should be unchanged.
5. Remove the test agent while it is selected. The next message should ask you to choose again.
   Check that it never starts a task with another agent.

## Check a reply on your phone

Ask for a short travel guide with a bold heading, an emoji, a name with accents and a filename
in inline code. Watch for the typing indicator while the agent works. Compare the reply with the
finished desktop answer. Check the formatting, accents and emoji. The filename should appear as code.
Try a longer answer and check the text at the end of one message and the start of the next.

## Answer questions

1. Use an interactive agent with **Planning and checks**. Ask for a one-sentence invitation
   and ask the agent to offer a choice of tones before drafting it.
2. On the desktop, move down and up, press Enter and check the wording of the invitation.
   Repeat with your own answer. Check that the agent continues the same task.
3. Try the request from Telegram. Send `/status` to repeat the options, then choose a button
   on the latest message. An older button should have no effect. Try typing an answer too.
4. Answer a Telegram question on the desktop. A second tap on the phone must have no effect.
   Stop a separate task with `/stop` while it waits. Check that it no longer accepts replies.
5. Check that a question cannot grant permission to perform an action. Approvals belong on the desktop.

Disconnect a temporary pairing when finished. Report the app version, Windows architecture, steps,
expected outcome and what happened.
