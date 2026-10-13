# Tester guide

This is an internal preview of RTX Spark AI. Use your own test folder and model
connection. Start with the **Ask** approval mode in Settings while evaluating tool actions.

## Install and start

- **Windows Intel/AMD:** use the file ending in `windows-x64-setup.exe`.
- **Windows ARM:** use `windows-arm64-setup.exe`.
- **Mac Apple Silicon:** use `macos-arm64.dmg` when provided by the macOS build.
- **Mac Intel:** use `macos-x64.dmg` when provided by the macOS build.

Windows setup is per user and supports choosing the installation folder. It does
not need a separate Node.js installation. On macOS, copy the app from the disk
image into Applications. Windows previews are unsigned; Mac previews use ad-hoc
signing without notarization. Windows/macOS
or company policy may prevent opening it. Follow your organization's approved
test-app process; do not disable system protections. Report a signing block to
the project owner.

On first launch:

1. Open **Settings → Connections** and add your model service and your own key.
2. Test the connection and choose a model that supports tool use.
3. Select a dedicated test workspace using the folder control in the sidebar.
4. Choose **Ask** for tool approvals and try a short chat.

The installer does not contain shared API access, developer chats, saved passwords,
personal profiles, downloaded models or external skills. Optional tools and services
need their own setup. Native automatic model/runtime installation currently supports
Windows; on Mac use an existing inference service and your separately installed
development tools. Data is stored under the current user's application profile;
the workspace is stored separately. Uninstalling preserves saved app data.

## Suggested checks

1. Send prompts in English and another language; check reply/title language.
2. Ask the agent to create a small text file in the test workspace; approve it and
   inspect the file. Try rejecting an action and stopping a running request.
3. Ask for three independent reviews via `delegate_tasks`. Check **Run details →
   Delegated workers**, each result and its usage. Open a receiving bot's worker
   chat while it is running, then return through its parent link. Workers should
   not edit files. Pass an image and check that its pixels, not just metadata,
   appear as evidence in the worker's run details.
4. In **Tasks**, create a one-time task and inspect its history. For a repeating
   task, pause it and use **Run now**; recurrence should remain paused afterward.
5. Reopen the app and verify saved chats, connection selection and paused tasks.
6. Preview a test image and upload a small PDF/DOCX to check packaged native dependencies.
7. Configure teammates with clear specialties. Ask a researcher to generate an
   image; verify the suggested specialist's icon and confirm or decline. Accept
   should start a new chat with the same draft/attachments. Decline should keep
   the current bot, and Cancel should retain the draft without starting work.
8. Test a broad X news request. Inspect cited sources, request duration and
   provider search counts. An exhausted allowance should lead to a useful answer
   with gaps identified rather than an endless series of research requests.
9. With a 32k local context and 16k generation setting, ask for a single-file HTML
   artifact. Verify complete incremental file writes, useful recovery if needed,
   and honest acceptance results. Model quality and speed remain provider-specific.

Scheduled tasks require the app to remain open and the computer awake. Every model
request uses the tester's provider account, including requests made by workers.

## Checks for 1.8.0

Use a disposable workspace and harmless fixture files. The Windows ARM64 package
is the primary native target; record whether an x64 check runs on Intel/AMD or
under Windows ARM emulation. This release does not include a macOS installer.

### Fixer and folder access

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

### Transfers and remote models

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
  [Tailscale guide](TAILSCALE.md) for service/network setup.

### Jev visibility

Run a cited research request and inspect **Run details > Jev usage**. Check that
the grouped request totals include routing and any retries, unknown usage stays
unknown, and the seven-day Diagnostics summary is available. In Source checks,
review a comparison-table claim: its row/column meaning should be readable and
paired with a passage, rather than displaying only citation labels. Missing
passages or inconclusive judgments must not be presented as verified facts.

## Report a defect

Include app version, OS and architecture, provider/model, steps to reproduce,
expected/actual behavior and the relevant run status. Attach an app-only screenshot
or redacted run receipt if useful. Remove API keys, personal documents and sensitive
chat content before sharing. Record whether the issue happens on a fresh test profile.
