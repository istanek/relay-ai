# Remote control validation — 5 November 2026

The transferable feature is one commit above main checkpoint
`15faf3880f50d9f2614a87e3e221053aa4a6ddb3`. It changes no package version,
dependency lock, installer, release notes or Mac-specific startup code. The Mac
release history and separate Spectre development branch are not dependencies.

Native host: macOS ARM64, Node 22.22.3. No personal profile, configured provider
credentials, live inference or Grok Bot account was used.

## Results

- Full regression suite: **3,195 tests, 3,119 passed, zero failures, 76 conditional
  skips**. This ran against the clean main-based feature, including 16 remote
  integration cases.
- Final follow-up closes remote admission before cancellation during application
  shutdown. After this change, the remote-control and lifecycle-admission files
  passed **32 tests, zero failures**, including a 17th remote case exercising real
  app shutdown with a running task and listener.
- TypeScript and desktop JavaScript checks passed. Whole-repository lint passed
  with 55 existing warnings and zero errors; changed-file lint was clean.
- Production Next build passed. Actual Electron UI passed with a fresh profile,
  an isolated local model fixture, and the Mac test keychain. It exercised token
  creation, local profile/project permissions, draft preservation across tabs and
  Escape, unsaved-close handling, listener enablement, a real MCP-submitted task,
  terminal result retrieval, disable and persisted reload. No page errors.

## Integration coverage

Actual MCP Streamable HTTP and stdio clients verified discovery, authorization,
Host/Origin rejection, request-size bounds, token rotation and the forwarding
adapter. A client disconnected while accepted work continued. Duplicate and
parallel deliveries produced one run; different payloads with the same ID were
rejected. Deleted chats retained a minimal request tombstone, preventing replay.

Actual task execution verified per-agent model selection during delegation,
normal Stop cancelling the owner and child, persisted policy on Continue after a
database reopen, and separation from ordinary chat defaults. Unapproved model
targets and redirects were rejected before reaching their destination. Local-only
profiles rejected cloud connections, including a cloud override for a child bot.
Removing a project revoked access to its earlier results. Cross-origin desktop
settings changes were rejected; Portable Fixer did not expose remote settings.

Fixtures establish code/transport/lifecycle behavior, not model quality, native
Windows operation, a real Grok account connection, mobile delivery, public HTTPS
tunnel configuration or multi-hour reliability. Those remain explicit integration
checks for the Windows agent and owner. Remote control stays disabled by default.

Commands, setup and boundaries: [REMOTE-CONTROL.md](REMOTE-CONTROL.md).
Newer Windows branch integration:
[WINDOWS-REMOTE-CONTROL-HANDOFF.md](WINDOWS-REMOTE-CONTROL-HANDOFF.md).
