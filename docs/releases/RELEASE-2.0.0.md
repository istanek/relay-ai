# Relay AI 2.0.0

Relay AI 2.0.0 introduces the **Focused chat** interface across the main app and
standalone Fixer. This release includes all design work and feedback fixes since
1.9.0, while preserving existing generated bot avatars, chats, connections and
access controls.

## A focused workspace

- A compact header replaces the permanent row of bots. Choose the active bot
  from its avatar/name menu, or open **Your team** from the sidebar.
- **Bot settings** is a sliders icon beside the active bot. The chat title is
  centered, with a separate title row when the window is narrower. Model selection
  remains on the right.
- The sidebar labels **New chat**, **Search chats**, **Tasks**, and **Your team**.
  Workspace and settings remain accessible at the bottom. Narrow windows use a
  navigation drawer.
- The new-chat greeting and composer form one group. Starter suggestions fill a
  draft; they do not send a request automatically.
- Shared typography, anthracite surfaces, violet accents, simpler controls and
  quieter borders give the app a consistent appearance. Light, Dark, Black and
  System preferences are retained; updating does not force a different theme.
- Drafts, long-history scrolling, streaming, Stop, approval prompts and file
  panels remain available through the new layout.

## See what the team is doing

The header's activity overview shows working tasks, new results and tasks needing
attention, including approvals and unsuccessful or incomplete runs. Select a row
to open the existing chat with the correct bot. The active bot also shows its
task state beside its name.

New-result indicators clear when the chat is viewed; pending approvals stay until
answered. First use does not mark all historical results as new. A coding worker's
approval is shown on its visible parent task, without counting hidden worker
chats twice. These indicators use recorded run state and add no Jev requests.

## Clearer settings

- Connections are compact, expandable entries. The selected connection is
  distinguished from its health: Available, Offline, Not checked or Needs attention.
- Editing a connection invalidates its test result. An older test finishing later
  cannot mark the changed connection as available.
- Server/cloud SVG icons replace the square and diamond symbols that looked like
  unusual checkboxes. Tailscale and network discovery remain available.
- Local models use grouped rows with a clearer running/idle summary. Runtime
  details are collapsed until needed. Startup loading still requires opting in;
  models otherwise wait for **Load**.
- Bot settings have **Profile**, **Instructions**, **Model**, **Collaboration**
  and **Tools & access** tabs sharing one draft. Validation opens the relevant
  tab; Cancel discards changes. **Change avatar** explicitly opens generation,
  and opening settings never replaces an existing avatar.

## Standalone Fixer

Fixer now shares Relay AI's anthracite/violet appearance, typography and controls.
Its compact header centers the title/model and uses a settings icon. Settings,
chat, code blocks, approvals and narrow-window layouts follow the same design;
the generated Fixer avatar is preserved.

The complete export contains the required runtime dependencies, including files
loaded dynamically by Next.js. ARM64 exports ARM64 Fixer; x64 exports x64 Fixer.
Create a **fresh complete export** to obtain this version: existing USB folders
and previously installed standalone copies do not update themselves.

Password unlock on each launch, Test connection, encrypted connection recovery,
read-only folder grants, individually approved repair commands, chat deletion,
local installation and Windows uninstall remain as introduced in
[1.9.0](RELEASE-1.9.0.md). The redesign does not expand computer access.

## Fixes from preview feedback

- **Sidebar resizing:** width is limited to 224–360 CSS pixels and, where possible,
  one third of the desktop window. Previously saved extreme widths are clamped.
  **Search chats / Ctrl+K** stays on one line.
- **Header layout:** bot settings sits beside the bot; centered titles and model
  controls stay separate in narrow windows. The duplicate settings entry was removed.
- **Export feedback:** a compact **Exported** or **Export failed** disclosure opens
  the full path or error. Long filenames no longer stretch the header or overlap
  the conversation below it.
- **Focus borders:** settings fields reserve space for their full focus outline,
  fixing the missing left border on export passwords. Bot editor scrolling also
  reserves enough space above and below fields. Verified in Light, Dark and Black,
  including a narrow window.
- **Ordinary follow-ups after coding:** an uncertain routing decision no longer
  activates a coding team merely because the chat previously used one. This fixes
  non-coding questions receiving a misleading “No coding worker has run” warning.
  A valid coding continuation can still retain its team; explicit Continue and
  independent code review remain intact.

## Installation and validation

Windows ARM64 and x64 installers, SHA-256 checksums and payload manifests accompany
this release. Existing settings and generated avatars are preserved. Export Fixer
again after updating if you also want its new design.

Validation includes regression tests, TypeScript, lint, production build/bundle,
architecture/private-file audits and isolated Electron checks of the focused UI
and packaged applications. Tests use disposable profiles and mock providers.
ARM64 is tested natively; x64 desktop checks use Windows ARM emulation rather than
a physical Intel/AMD PC. Installers are unsigned. These checks verify application
behavior, not live-provider availability or model/Jev judgment accuracy.

See the [technical handoff](../reports/TECHNICAL-HANDOFF-LOG.md) for final verification results.
