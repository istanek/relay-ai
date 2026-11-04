# Spectre: boundary for independent task recovery

Status: design and audit, not an implemented independent backend. The desktop
shell still imports the standalone Next server in its main process. Spectre is
a separate, read-only observer; it does not resume a task after a crash.

An isolated real Electron/Qwen test killed the desktop while an actual task was
running. Opening the same profile again produced the original `interrupted` run
and no new attempt. This establishes interruption recovery, not autonomous
continuation, restoration of in-flight model requests, or recovery of unknown
external effects. Forced parent termination under some process managers can
also terminate the observer before its disconnect record is written.

Moving the backend out of Electron is a compatibility boundary, not just a
change from `import()` to `fork()`. These dependencies must be migrated with
their existing behavior and tested on each supported desktop platform:

| Boundary | Current coupling | Required behavior |
| --- | --- | --- |
| OS credential store | Synchronous `safeStorage` functions installed on `globalThis`; Google and MCP use the same vault. | An authenticated, scoped desktop capability with failure semantics that never exports plaintext to the renderer or silently degrades storage. Preserve existing encrypted profiles. |
| HTTP perimeter | Desktop session token and trusted Electron session share main-process state. | A private backend transport; preserve origin/session validation across restart and revoke old credentials. Do not expose loopback routes or turn off checks. |
| Browser and screen | Browser sessions, Chrome bridge, capture and window control use Electron objects and callbacks. | Explicit desktop-owned capabilities, cancellation and session identity. A headless backend must report missing capabilities accurately. |
| Notifications and pickers | Approval alerts, native dialogs and file opening call the shell directly. | Route requests to the current desktop instance and handle disconnect without granting approval or inventing a result. |
| Lifecycle and ownership | SQLite, scheduler, model restores, run controllers and writer journals share one process. | One fenced backend owner per profile; no replacement until the old owner is known dead. A restart reconciles committed Stop, approvals, process groups and unknown operations before new writes. |
| Oversight transport | The current independent snapshot is delivered into the main process over IPC. | Preserve independent reporting across backend restart with authenticated, bounded messages and explicit unavailable/stale states. |

Before enabling automatic task continuation, persist a recoverable task and
attempt checkpoint, distinguish idempotent reads from writes or paid external
effects, and reconcile uncertain operations without replaying them. A committed
Stop always wins; a supervisor restart must never turn Stop into Continue.
The user must be able to see an interrupted or uncertain state even if recovery
cannot prove what happened.

Acceptance requires real process kills at startup, during a model stream,
before/after a file commit, during MCP or image calls, at approval and during
Stop; no duplicate side effects, orphan writers, stale approvals or second
database owner. Test both native Windows architectures and macOS, including
existing credential stores and desktop capabilities. The headless Linux/DGX
milestone additionally needs real native-package and service validation on the
target host. Do not describe this milestone as complete based on process-unit
tests or an isolated successful desktop restart.
