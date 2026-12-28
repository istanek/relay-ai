# Relay AI 3.8.0

Away from your desk and need something from a file on your computer? You can now ask Spark from
Telegram and get the answer on your phone. The conversation is waiting in Relay when you get back.

## Take Spark with you

Open **Settings → Integrations → Telegram** and pair a dedicated bot with your private chat.
Send one text request at a time. Use `/status` to check on it, `/stop` to cancel it and `/new` to
start a fresh conversation. Keep your computer awake and online. Files and approval requests stay
on the desktop. Telegram handles the messages and replies, so keep your bot token and pairing code private.

## Give your local agent a second opinion

You can keep working with your local model and let it ask another model for advice when it needs help.
In **Settings → Agent**, turn on **Hybrid agents**, choose a **Consultation model** and save.
Your named teammates keep their own models.

There is a separate choice for **Use this model for independent checks**. When Relay needs a second
check of a file, the reviewer gets the original request, the output names and the input files.
It works out its own answer without seeing the first draft.

Both options start off. A consultation can share instructions, relevant memory and files the helper
reads with the provider you choose. Its usage may count against your quota or cost money.

## Less back and forth over finished work

- **Checks start earlier.** Ask for a short file based on your data and the agent can plan what the
  whole result should contain before it writes. If a check is wrong, the agent can identify it and
  explain the correction. You can still see what changed.
- **Small formatting differences matter less.** If the layout is up to the agent, a second check can
  accept different line endings or spacing in a JSON file. The values still have to match.
- **Clearer answers.** When Relay cannot try a result here, it can show you the result with a note
  explaining what went untested. If a required check fails, the work can still stay open for review.

## A few everyday improvements

- Ask Spark to translate a teammate’s instructions. Ask for a preview first if you want to read the
  new wording before saving it.
- Relay recognises more ways of asking for files in Czech. It also keeps project notes available
  when you say “the project” without naming a different one.
- Long chats avoid shortening the same history twice in a row.

## After you update

Close Relay and run the Windows installer for your computer. Choose **x64** for Intel or AMD and
**arm64** for Windows on ARM. Keep your usual installation folder. Open **Settings → About** to
check for **3.8.0**. Both installers are unsigned, so Windows may show a warning.

See the [Telegram setup guide](../TELEGRAM.md), [tester guide](TESTING-3.8.0.md) and
[updated architecture diagram](../images/relay-ai-architecture-2026-12.md).
