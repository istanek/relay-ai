# Relay AI 2.2.0

Changes since [2.1.0](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v2.1.0),
including the 2.2.0 preview and the subsequent reliability fixes. This release
improves work in your Chrome tab, coordinated coding, website delivery, long
tasks, Stop, settings and recovery after a lost connection. Existing bots,
settings, chats and workspace files are retained.

## Install or upgrade on Windows

Download the installer for your computer from the
[2.2.0 release](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v2.2.0):

- **Intel or AMD Windows PC:** `Relay-AI-2.2.0-windows-x64-setup.exe`.
- **Windows on ARM:** `Relay-AI-2.2.0-windows-arm64-setup.exe`.
- `SHA256SUMS.txt` and the per-architecture manifests accompany the installers
  so you can check the downloaded files.

Close Relay AI before upgrading. Run the matching installer and retain the
existing installation folder. You do not need to uninstall the app or delete
its profile. The installer includes the desktop runtime; Node.js is not needed
to launch it. Installers are unsigned. A macOS installer is not included in this
release; macOS builds require a Mac or a macOS runner.

New installations require your own model connection and any optional service
credentials. Developer credentials, personal chats, learned memory, downloaded
models and external user skills are not included. An upgrade keeps your own
profile and workspace; it does not reset saved preferences or download models.

To update a standalone Fixer, create a **new complete Fixer export** after
upgrading Relay AI. Importing connection settings alone does not update the
runtime in an existing Fixer export.

See the [tester guide](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/TESTING.md)
and [feature guide](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/FEATURES.md)
for setup and everyday use.

## Longer tasks without repeated Continue clicks

- **Auto** attempt rounds now use the task's available request allowance instead
  of stopping at a separate fixed attempt ceiling. Explicit positive limits
  still apply.
- Task requests and run time can each be set to **0 — unlimited**. Attempt rounds
  use **0 — Auto**. These settings remove those fixed ceilings; Stop, permissions,
  model context capacity and checks for repeated work remain active.
- Existing saved limits are deliberately retained. In **Settings → Agent →
  Advanced settings**, choose **Remove request and time limits** and save to select all
  three zero values. Review **Apply the request limit to unfinished tasks too**
  if you also want the new request allowance applied to eligible unfinished
  tasks. This preserves their request usage and history and does not restart
  them. Completed and stopped tasks are not changed by that option.
- New installations retain the normal defaults unless you change them. Removing
  these limits does not remove separate timeouts for network calls, approvals
  or deliberately bounded helper work.
- Large batches of tool images are fitted into the model's context in pages.
  The model is told which images have not yet been shown and can recall their
  saved pixels. Original attachments remain in history. A single input that
  exceeds the model's usable context can still require a larger context window.

## Work in your own Chrome tab

- **Chrome** opens browser setup directly, without listing your desktop windows
  or requiring a model call. **Screenshot** still attaches one image; the
  **Share screen** icon opens window or display sharing. The same controls are
  available in Fixer.
- Relay Tab 0.3.7 keeps a shared tab rendering while Relay covers Chrome. During
  sharing the page sees itself as visible, so videos and animations can continue.
- After replacing the extension files in their existing folder, choose
  **Reload** in `chrome://extensions`. Relay reports an older running extension.
  You can retain the existing browser pairing; pairing alone does not grant
  keyboard or mouse control.
- Chrome read failures explain whether the tab closed, the extension disconnected
  or pairing is missing. They offer the relevant recovery action. The agent does
  not silently switch to a different browser when your shared tab fails.
- Brief frame delays no longer immediately discard an existing control grant.
  Longer or repeated loss still stops access. Sharing and input remain bound to
  the selected source; a new tab does not silently inherit control permission.
- Older screen frames take less space in chat context. Image-only answers are
  not sent to Jev for a review it cannot substantiate from those pixels.

The [Chrome tab guide](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/CHROME-TAB-CONTROL.md)
explains installation, pairing, reading and input permissions.

## Coding, design and usable website results

- Compound requests such as a brand, graphics and a website can keep Spark as
  coordinator while Mia implements the website, followed by Spark's review.
  Follow-up redesigns retain the relevant task and artifact context. Explicit
  requests to stay with the current bot and confirmation requirements still apply.
- Routing shows its progress and can be cancelled. When Jev start checks are off
  or unavailable, a bounded classification can use the selected model. An
  uncertain result does not authorize a transfer.
- Coding work requires a usable contract before the first mutation. The parent
  reviews the worker's current files, including actual image pixels where needed,
  and runs the saved checks before claiming completion. Invalid acceptance
  commands are rejected before they can freeze a task around an unusable check.
- A verified HTML deliverable receives a **Website / Open** action even when the
  model's answer only names `index.html`. Review is available from the receipt.
  Opening a recorded deliverable checks its current hash so a changed file is not
  presented as the previously verified version.
- If a complete HTML replacement encounters a changed original, the app can save
  a sibling version, such as `index-v2.html`, while keeping the original. The new
  file must be reviewed and verified. An active or unresolved workspace writer
  is not bypassed by this fallback.
- Declared command and MCP outputs can appear as artifacts without being falsely
  described as tracked file edits. Recovered failures remain in run history;
  unrelated later tool success does not erase them.

## Stop, reconnect and saved work

- Stop is recorded by the server and reaches the run independently of stopping
  screen sharing. A lost response or a page reload cannot silently turn that
  cancellation into a fresh task. Local operations are stopped and their cleanup
  is tracked before a terminal result is published.
- A cancelled image request that has settled locally no longer locks the
  workspace or prevents ordinary chat deletion. Its provider may still finish
  or charge for the remote request; Relay does not retry it automatically.
  Unresolved operations that could still change local files remain protected.
- Queued text is returned to the composer after Stop instead of automatically
  starting another run. Sending a new message is an explicit new action.
- Stable command IDs prevent a lost HTTP response from creating a duplicate
  message or run. Reconnection observes the server's actual run state.
- Main chat and Fixer share the same send, cancellation and recovery behavior.
  Drafts are isolated per chat and survive reload in the same window. This is
  session draft storage, not a promise to restore drafts after closing the app.
- Optional learning happens after the completed task has released its active-run
  resources, so it does not block the next message. Learning failures do not
  rewrite the task's completed outcome.
- The terminal activity panel is labelled **Run history**, preserving the actual
  steps and repaired failures without appearing to still check completion.

## Settings, history and integrations

- Settings saves detect stale versions. Independent changes can merge; an
  overlapping conflict preserves the draft for review instead of silently
  overwriting newer values. Config-file and database changes have recovery for
  an interrupted save. Settings also warns about unsaved changes.
- Google access selections are separate from token refresh, so a refreshed
  connection does not reset unsaved bot grants. Connecting an account does not
  automatically grant its services to every bot.
- Deleting history records its cleanup work durably. Journal, memory-export and
  selected backup cleanup can retry after interruption. The UI distinguishes
  pending or failed cleanup from completion; workspace files remain on disk.
  Pending deletion cleanup prevents a backup restore from reintroducing that
  history before cleanup is resolved.
- Drive can read PDF, DOCX, Sheets and Slides, and Gmail can read attachments.
  Images are checked against the selected model's capabilities. Google services
  and individual bot grants remain under your control.
- MCP servers can use OAuth 2.1 browser sign-in and encrypted refreshed tokens.
  Credentials in supported MCP address and argument fields are also stored
  separately from their ordinary configuration. Built-in ComfyUI remains off
  until explicitly enabled.
- Jev has separate controls for start checks, assistance and answer review. It
  remains optional external advice, not approval or a correctness guarantee.
- Public-page fetches check address and redirect policy. After account content
  has been read, outbound page fetches, MCP calls and commands retain additional
  approval requirements, including in Auto mode.

## Other desktop improvements

- Continue preserves the conversation language and is available in Fixer.
  Errors distinguish unavailable models, rejected credentials and connection
  failures; futile Continue actions are not offered for those failures.
- Edit and resend the latest message, or regenerate the latest answer.
- Read-aloud handles spoken preambles and Czech dates and abbreviations more
  consistently. The dictation shortcut no longer starts recording inside
  settings and dialogs.
- Chat switching and completed turns preserve the reading position more reliably.
  Dialog focus, keyboard navigation, narrow layouts and accessible controls have
  been improved.
- Claude on the NVIDIA gateway handles an unsupported temperature parameter with
  a targeted retry. Search connection failures are visible, with a public-search
  fallback where available.

## Validation scope and remaining limits

Native desktop and real model validation for this release were performed on
**Windows x64**, using isolated test profiles and workspaces. They include
coordinated website creation and redesign, actual artifact opening, HTML conflict
recovery, cancellation, immediate follow-up messages, settings persistence,
Chrome integration and long-task/context behavior. Controlled regression tests
also cover failure and recovery paths; they are not presented as live provider
results.

**Windows ARM64 is cross-built and structurally checked. This release has not
been run on a native ARM64 host.** Architecture, dependency and installer checks
do not establish ARM64 runtime behavior or performance. Availability, speed and
correctness of individual external models, image services and integrations are
not guaranteed by application tests.

Removing request and time limits does not make model context unlimited or make
every task solvable. Approvals, Stop, file ownership checks, context checks and
bounded recovery remain in effect. Changes to saved limits require an explicit
save; upgrading alone does not alter them.

For the implementation and evidence boundaries, see the
[architecture implementation](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/ARCHITECTURE-IMPLEMENTATION-2026-10-22.md),
[architecture validation](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/ARCHITECTURE-VALIDATION-2026-10-22.md),
[workspace and routing validation](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/WORKSPACE-ROUTING-VALIDATION-2026-10-21.md),
[limits and context validation](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/LIMITS-CONTEXT-VALIDATION-2026-10-22.md)
and [technical handoff](https://gitlab-master.nvidia.com/istanek/sparkai/-/blob/v2.2.0/docs/TECHNICAL-HANDOFF.md).
