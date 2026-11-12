# Testing RTX Spark AI 1.8.0

Moved from the tester guide ([TESTING.md](../TESTING.md)), where it was the
section "Checks for 1.8.0"; the text is as written for
[RTX Spark AI 1.8.0](RELEASE-1.8.0.md). The app is called Relay AI from 1.9.0 on.

Use a disposable workspace and harmless fixture files. The Windows ARM64 package
is the primary native target; record whether an x64 check runs on Intel/AMD or
under Windows ARM emulation. This release does not include a macOS installer.

## Fixer and folder access

1. On a fresh profile, check that the bot row includes **Fixer** alongside Spark,
   Elon, Einstein, Picaso and Mia. Updating an existing profile must preserve its
   custom bots and settings; a previously deleted Fixer should not reappear.
2. Ask Fixer to describe the computer using its diagnostic tool. It should show
   observed system details without inventing executable versions or running a
   shell command. Repair commands start disabled.
3. Create a harmless text file in a test folder outside the workspace. In
   **Fixer > Bot settings > Computer access**, choose **Add folder** and cancel:
   no empty row should appear. Open it again and select the test folder through
   the system dialog. Selecting it again should not duplicate it.
4. Click **Save bot**, reopen the settings and check the saved folder. Ask Fixer
   to read the fixture. Remove that folder, save, and try reading it in a new
   chat: access should be denied. Do not use a workspace file for this revocation
   check, because the workspace remains readable.
5. Enable **Allow repair commands** and save. Ask for the harmless PowerShell
   command `Write-Output 'FIXER_OK'`. Decline its approval and check that it did
   not execute. Submit the request again, approve it, and check the actual output
   and exit code in Run details. Repeat with global Auto: confirmation is still
   required for every Fixer command.
6. Turn repair commands off, save and submit a new command request. Fixer should
   explain that commands are unavailable. Keep the disabled setting after testing.

The read-only folders constrain file tools, not approved shell commands. Commands
run with normal OS permissions; these tests do not grant administrator access.

## Transfers and remote models

- From Spark, request a task for a configured specialist. Check the suggested
  bot's model/connection, then test **Stay**, **Transfer** and Close/Escape in
  separate requests. Stay retains the current bot/model; Cancel keeps the draft
  and attachments. A suitable task in the specialist's own chat should proceed
  without a transfer dialog. A coding task should still end with the main bot's
  independent review.
- With Tailscale already configured on both machines, open **Settings >
  Connections > Tailscale**. Select a reachable model service, test it and use
  **Save settings** directly. Its models should appear without an app restart.
  Check that a draft survives changing Settings sections and that **Add
  connection**, then Save, does not create duplicates. Follow the
  [Tailscale guide](../TAILSCALE.md) for service/network setup.

## Jev visibility

Run a cited research request and inspect **Run details > Jev usage**. Check that
the grouped request totals include routing and any retries, unknown usage stays
unknown, and the seven-day Diagnostics summary is available. In Source checks,
review a comparison-table claim: its row/column meaning should be readable and
paired with a passage, rather than displaying only citation labels. Missing
passages or inconclusive judgments must not be presented as verified facts.
