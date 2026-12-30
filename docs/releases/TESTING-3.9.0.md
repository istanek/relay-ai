# Trying Relay AI 3.9.0

Choose the unsigned **x64** installer for Intel or AMD, or **arm64** for Windows on ARM.
Check the installer against SHA256SUMS.txt. Close Relay and install into your usual folder.
Windows may show a warning about the publisher. Confirm **3.9.0** in **Settings → About**.
Use a test folder and invented data. Record the model and connection you choose.

## Check two private chats

1. Keep Relay running. In **Agents → Settings → Telegram**, follow the [Telegram guide](../TELEGRAM.md)
   for Spark and a second agent. Use different bots. Keep tokens and pairing codes private.
2. Check that the same bot cannot be paired twice. A previously shared bot should connect to Spark.
3. Discuss a trip with Spark and a picnic with the other agent. Check the lead and model on each
   request. Restart Relay and continue each conversation. Use `/new` with Spark only.
4. Ask for help from a teammate. With hybrid advice enabled and a local model, request a second
   opinion. Compare the updated team message to the assignments in Relay. Check that enabling
   hybrid agents alone never produces a notice about an advisor.
5. Disconnect one agent and confirm the other chat still works.

## Change models in Telegram

1. Send `/model`, try filtering by part of a name and choose a model on a test connection.
2. Send `/thinking`, choose a supported setting, then ask a question. Check the actual model
   in Relay and use `/status` after completion. Check that the desktop's defaults have not changed.
3. Open the other chat, return and restart Relay. Check that the selection follows only that agent.
   Restore the defaults using the two menus. A stale button should never change the selection.

4. Choose an installed, unloaded model. Confirm the next prompt shows a loading notice,
   then runs with that model. Try `/stop` during loading. The withdrawn prompt must never run.

## Check a reply on your phone

Ask for a short travel guide with a bold heading, an emoji, a name with accents and a filename
in inline code. Watch for the typing indicator while the agent works. Compare the reply with the
finished desktop answer. Check the formatting, accents and emoji. The filename should appear as code.
Request a table, a quote and a code block. Check a long reply for missing text or repeated sections.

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
