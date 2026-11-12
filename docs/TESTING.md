# Tester guide

For testers of an installed preview build of Relay AI. Use your own test folder and model
connection. Start in the **Ask** approval mode while you evaluate tool actions: choose it in
**Settings → Agent → Approvals**, or with the **Approvals: ask / auto** button under the message box.

## Install and start

Installer files are named `Relay-AI-<version>-<platform>-<architecture>`:

- **Windows Intel/AMD:** the file ending in `windows-x64-setup.exe`.
- **Windows ARM:** `windows-arm64-setup.exe`.
- **Mac Apple Silicon:** `macos-arm64.dmg`, when the release provides a macOS build.
- **Mac Intel:** `macos-x64.dmg`, when the release provides one.
- **Linux ARM64:** `linux-arm64.AppImage` or `linux-arm64.tar.gz`, when the release provides one; setup is in
  [LINUX-PREVIEW.md](LINUX-PREVIEW.md).

Windows setup is per user and supports choosing the installation folder. It does
not need a separate Node.js installation. On macOS, copy the app from the disk
image into Applications. Windows previews are unsigned; Mac previews use ad-hoc
signing without notarization. Windows, macOS or company policy may prevent opening
the app. Follow your organization's approved test-app process; do not disable system
protections. Report a signing block to the project owner.

On first launch:

1. Open **Settings → Connections** and add your model service and your own key.
2. Use **Test connection** and choose a model that supports tool use.
3. Select a dedicated test workspace with the **Working folder** control at the bottom of the sidebar.
4. Set **Approvals** to **Ask** and try a short chat.

The installer does not contain shared API access, developer chats, saved passwords,
personal profiles, downloaded models or external skills. Optional tools and services
need their own setup. Automatic installation of the local llama.cpp runtime and of
Python or Node.js is available on Windows only; on a Mac use an existing inference
service and your separately installed development tools, and on Linux follow
[LINUX-PREVIEW.md](LINUX-PREVIEW.md). Data is stored under the current user's
application profile; the workspace is stored separately. Uninstalling preserves saved app data.

## Suggested checks

1. Send prompts in English and another language; check reply/title language.
2. Ask the agent to create a small text file in the test workspace; choose **Approve once**
   and inspect the file. Try **Reject and stop** on another action, and stop a running request
   with the Stop button in the message box.
3. Ask the coordinator for three independent reviews from teammates (`delegate_tasks`). Check
   **Run details → Delegated workers**: each result and its token counts. Use **Open worker chat**
   while a worker is running, then return with **← Back to parent chat**. A teammate that was
   asked only for a review or advice must not write or edit files; a browser screenshot under
   `screenshots/` is the one thing it may add. Then ask for a file from a specialist, for
   example a picture from the image bot: it should create exactly the file it was assigned and
   nothing else. Pass an image to a reviewer and check that the image itself,
   not just its name, is attached in the worker's chat.
4. In **Tasks**, create a one-time task and open its **Recent runs**. For a repeating
   task, choose **Pause schedule** and then **Run now**; the schedule should remain paused afterward.
5. Reopen the app and verify saved chats, connection selection and paused tasks.
6. Preview a test image and upload a small PDF/DOCX to check packaged native dependencies.
7. Give teammates clear specialties. In a new chat with the coordinator, send a request that
   fits a specialist, for example ask for an image. A dialog should propose that bot with its
   model and connection. **Transfer to** the bot should open a new chat with the same message and
   attachments; **Stay with** the current bot should keep the request where it is; closing the
   dialog should keep the draft without starting work. A request that already suits the
   selected bot should start without a dialog.
8. With X Search configured in **Settings → Jev, X & search**, test a broad X news request.
   Inspect cited sources, request duration and provider search counts. An exhausted allowance
   should lead to a useful answer with gaps identified rather than an endless series of
   research requests.
9. With a 32k local context and 16k generation setting, ask for a single-file HTML
   artifact. Verify complete incremental file writes, useful recovery if needed,
   and honest acceptance results. Model quality and speed remain provider-specific.

Scheduled tasks require the app to remain open and the computer awake. Every model
request uses the tester's provider account, including requests made by workers.

## Checks for a particular release

Checks written for one release are kept beside its release notes in [releases/](releases/):
[TESTING-2.5.0.md](releases/TESTING-2.5.0.md) and
[TESTING-2.5.0-rc.1.md](releases/TESTING-2.5.0-rc.1.md) for 2.5.0 and its release candidate, and
[TESTING-1.8.0.md](releases/TESTING-1.8.0.md) for 1.8.0 (Fixer and folder access, transfers,
Tailscale connections, Jev usage).

## Report a defect

Include the app version from **Settings → About**, OS and architecture, provider/model, steps to
reproduce, expected/actual behavior and the relevant run status. Attach an app-only screenshot
or the run record from **Run details** (**Download diagnostic run record**) if useful. Remove
API keys, personal documents and sensitive chat content before sharing. Record whether the
issue happens on a fresh test profile.
