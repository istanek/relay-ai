# Relay Remote and Linux ARM64 roadmap

Agreed direction, 30 October 2026. These are follow-on milestones, not features
already shipped. The user has manually validated the previous harness and
compact activity changes on both macOS and Windows.

## 1. Passive Spectre — current implementation

See [RUN-HEALTH.md](../RUN-HEALTH.md). Establish trustworthy activity/evidence
diagnostics before adding recovery or sending remote notifications.

## 2. Independent backend and Linux ARM64 host

Run the harness in a process separate from Electron. Preserve one owner of the
database, task/approval lifecycle, cancellation and workspace reservations. A
supervisor may restart a dead process with bounded backoff; it must not replay an
interrupted action or start a replacement before the previous owner has stopped.
Native desktop capabilities should sit behind explicit capability adapters so a
headless server cannot offer unavailable screen, keychain or desktop operations.

Target DGX Spark's ARM64 Ubuntu-based DGX OS first for headless operation, with
Linux x64 as a useful second target. Validate Node, SQLite, Sharp/canvas/PDF
packages, process-group cleanup, browser tooling, credential storage and file
operations on the actual architectures. Add Linux CI and a service/install/update
path with explicit profile/workspace ownership. Headless credential storage must
not silently claim desktop keychain protection when no keychain is available.

Initially connect to a separately managed, compatible model API on the DGX.
Automatic model-engine installation and a Linux desktop installer are additional
milestones. Today's release script builds Windows/macOS only; automatic native
llama.cpp setup is Windows-only. Linux/DGX is not yet validated or supported by
an installer. Electron itself publishes Linux ARM64 binaries.

Acceptance: real tasks, Stop, approval, restart/interruption recovery and unknown
operation locks work on the DGX without a desktop window. Restarting the service
must not repeat writes or lose approvals' binding to the exact attempt/action.

## 3. Mobile web / PWA through a private connection

Create a small mobile interface: overview of tasks and findings, task transcript
and results, new instructions, Stop/Continue, and exact-action approval details.
Reuse harness behavior through a dedicated remote access boundary. The existing
desktop session token and loopback origin checks must not simply be disabled or
exposed. Pair devices explicitly, use revocable scoped sessions, authenticate
stream reconnections, and deduplicate submitted commands. A reconnect must fetch
current task state before offering a stale approval or Continue action.

For initial personal use, use Tailscale Serve/private networking plus application
authentication. Current Relay Tailscale support connects model endpoints; it is
not remote control of Relay. Later, desktop clients could connect to the same
remote backend without maintaining a second copy of its task database.

## 4. Optional messaging adapters

Telegram is the first proposed adapter: allowlisted paired user/chat, long
polling without an inbound public port, task creation/status, completion and
attention notifications, and buttons bound to an expiring action ID. Persist
update/command deduplication so reconnects cannot duplicate tasks or approvals.
An ambiguous natural-language reply must not approve an unrelated action.
Slack Socket Mode is a later alternative for teams. Messages sent through either
service pass through that service even when inference stays local.

The computer hosting the harness and model must remain on and awake. A standalone
mobile app can follow once the remote API and mobile workflow are proven.

## References

- [DGX Spark system overview](https://docs.nvidia.com/dgx/dgx-spark/system-overview.html)
- [DGX OS](https://docs.nvidia.com/dgx/dgx-spark/os-and-component-update.html)
- [Electron platform support](https://github.com/electron/electron#platform-support)
- [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)
- [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
- [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/)
