# Relay AI 1.9.0

The main application is now **Relay AI**. This version adds a complete standalone
**Fixer** export, including a password-protected model connection, local Windows
installation and uninstall support. It also adds chat search and makes local
model loading manual by default.

Changes since [1.8.0](RELEASE-1.8.0.md).

## Relay AI and your existing profile

The app, installer, startup window and notifications use the Relay AI name.
The existing profile, conversations, saved settings and encrypted credentials
keep their internal identity; the rename does not require exporting and
reimporting your data. The Spark bot keeps its name. The standalone application
uses **Fixer**, including its window title, executable and icon.

## Export a complete Fixer app

Open **Settings > Connections > Portable Fixer**, choose a saved connection and
model, set an export password, select a destination folder, then choose
**Export Fixer app**. The export contains Fixer, its runtime and icon, plus that
connection's saved URL, model and encrypted API key. Node.js does not need to be
installed on the destination computer.

- An ARM64 Relay AI exports ARM64 Fixer; an x64 Relay AI exports x64 Fixer.
- Model search filters the selected server's available models. A matching
  single-model endpoint shows its model without an unnecessary selector.
  Refresh and manual model entry remain available.
- The compact application archive avoids copying thousands of individual
  dependency files. Progress includes files and bytes, and an unfinished export
  can be cancelled. Reopening Settings shows an export already in progress.
- Each export gets a separate folder. Main-app chats, other connection keys,
  models, skills, MCP servers and computer-access grants are not included.
- **Export connection only** remains available for updating an existing Fixer.

Keep the exported folder together. Fixer uses an inference server; the export
does not include an offline model or create a bootable recovery drive.

## Start, find and uninstall Fixer

Run **Start Fixer.cmd** from the export. It verifies and prepares a local copy
before opening Fixer, avoiding direct application startup from a slow USB drive.
Repeat launches reuse the local copy and keep its history and workspace.

The launcher adds **Fixer** to Start, Windows Search and Installed apps for the
current user. The Start shortcut then opens the local copy without the USB
drive. No administrator access is required for this registration.

To remove it, close Fixer and choose **Windows Settings > Apps > Installed apps
> Fixer > Uninstall**. The confirmation keeps local chats, settings and workspace
files by default; an additional checkbox removes those too. The original USB
export and the main Relay AI installation are left untouched. Starting the same
export after a keep-data uninstall restores the runtime and reuses the retained
data. It does not restore a previously forgotten API key.

## Passwords, connection recovery and access

- An exported connection must be unlocked with its password after each restart.
  Closing Fixer locks its key and resets computer-access grants. **Lock
  connection** locks the current session while keeping the encrypted vault.
- **Test connection** sends a short request using the saved model and key and
  distinguishes success, rejected credentials, unavailable models, connection
  failures and timeouts. It may use a small amount of provider quota.
- A complete export includes **Fixer connection.json** for password-protected
  recovery. After **Forget saved key**, import this file again. The application
  manifest is not a connection backup and is rejected before password entry.
  Forget removes the key from that local copy; it does not revoke the provider's
  key or erase other encrypted backups.
- Fixer starts with read-only diagnostics and its own workspace. Additional
  folders, including a local drive root such as `C:\`, can be granted through
  the folder picker. Repair commands start disabled; each enabled command or
  runtime installation still requires individual confirmation.
- The compact chat list supports deletion, while protecting a running chat and
  preserving an unrelated draft.

Approved commands run with the Windows account's permissions; folder grants do
not sandbox a shell. Local history and workspace files are not encrypted by the
connection password. See the [Fixer guide](../PORTABLE-FIXER.md) for export,
connection recovery and computer-access details.

## Find chats and simplify startup

The sidebar magnifier or **Ctrl+K** opens local search across chat titles and
visible messages from all bots. Selecting a result opens the correct bot's chat
and focuses the matching message, including a folded update. Search uses local
history without a model request and preserves unsent drafts and editor guards.

Local models now wait for **Load** by default. **Settings > Local models > Load
the last local model when Relay AI starts** restores the previous automatic
behavior when wanted. This changes future startups and does not stop a running
model. The startup window also waits for its local assets to paint before
appearing.

Google account setup links follow the theme for readable contrast. Coding
approvals remain under the prompt; the duplicate selector in Agent settings has
been removed.

## Windows build and verification

This build targets Windows ARM64 and x64. ARM64 is the primary native test host;
x64 desktop checks run under Windows ARM emulation, rather than on a physical
Intel/AMD computer. Windows installers are unsigned. A fresh complete export is
needed for the new Fixer launcher and Windows integration; an older USB folder
does not update itself.

Checks cover regression tests, TypeScript, lint, production build/bundle,
architecture and private-file audits, plus isolated Electron workflows for
export, unlocking, connection recovery, local launch, uninstall and reinstall.
The user also confirmed Lock/Unlock and install/uninstall/reinstall on their
computer. Mock-provider checks establish application behavior, not the quality
or availability of a live model. Copy timings recorded during development use
local test folders and are not USB throughput guarantees.

Final package checks and remaining platform limits are recorded in the
[technical handoff](../reports/TECHNICAL-HANDOFF-LOG.md).
