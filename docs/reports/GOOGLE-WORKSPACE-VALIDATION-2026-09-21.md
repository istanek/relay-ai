# Google Workspace accounts: release note and validation of 21 September 2026

Moved unchanged from `docs/GOOGLE-WORKSPACE.md` on 12 November 2026; the living description of the feature is
[GOOGLE-WORKSPACE.md](../GOOGLE-WORKSPACE.md). The product was then named RTX Spark AI; it is now Relay AI.

## Opening status of the document

Available in RTX Spark AI **1.0.2**, released for internal Windows testing on
2026-09-21. This is the first read-only implementation. Update an older desktop
installation to 1.0.2; existing 1.0.1 executables do not gain the feature automatically.

## Validation

Validation for this implementation: the OAuth, API-adapter, route and permission
tests passed; the release's full suite passed 311 tests. TypeScript and an isolated
production build passed. Native Windows Electron verified real OS encryption,
encrypted credential persistence and account API access. UI tests covered setup,
sign-in states, grant changes, errors, reconnect and disconnect, with light/dark
and narrow-window captures. Google services were mocked; no real mailbox was
read or modified. No new architecture-specific native dependency was added;
native Windows ARM64 execution still requires an ARM64 host.
