# Trying Relay AI 3.8.0

Choose the unsigned **x64** installer for Intel or AMD, or **arm64** for Windows on ARM.
Check the installer against SHA256SUMS.txt. Close Relay and install into your usual folder.
Windows may show a warning about the publisher. Confirm **3.8.0** in **Settings → About**.
Use a test folder and invented data. Record the model and connection you choose.

## Talk to Spark from Telegram

1. Follow the [pairing guide](../TELEGRAM.md) with a dedicated bot. Leave Relay open on an awake computer.
2. Send a short private text message and a follow-up. Check the conversation on the desktop.
   Use `/new` and check that the earlier conversation is still available.
3. Check `/status` during a task. Try `/stop` and confirm that a separate desktop chat is unaffected.
   Check the desktop for any approvals. Disconnect when you finish.

## Try a second opinion

1. On a new profile, open **Settings → Agent**. Hybrid agents should be off.
2. If you have another connection you are happy to share test data with, enable **Hybrid agents**,
   select a model on that connection and save. Requests may incur charges.
3. Start a local chat. Ask the agent to consult a read-only copy of itself. Check which model
   answered in the team view. A named teammate should still use its own settings.
4. Turn on **Use this model for independent checks**. Ask for a short text file derived from
   a named input and request a comparison against that input. When Relay needs an independent
   check, look for it in the run details. Check the actual file separately.
5. Turn both options off, save and start a fresh task. Check that no new hybrid consultation starts.

## Check files and agent settings

- Ask for two named files from one input. Inspect both files and the checks in the run details.
  If a check was replaced, look for the old check and a reason. A late check that only repeats
  the draft cannot prove the result.
- Ask for a preview of a translation of a test teammate’s instructions. Check the saved profile
  before and after the preview. Then request a saved change and reopen the profile.
- Reopen a long conversation and check that the previous decisions are still available.
  Ask about the project in that workspace and check that unrelated project notes stay separate.

Report the app version, Windows architecture, steps and expected result. Remove personal data,
tokens and pairing codes before sharing details.
