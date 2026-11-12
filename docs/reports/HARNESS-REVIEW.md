# Harness integration review

Reviewed against the September 2026 source and the user's reported desktop runs.
This is an implementation review, not a claim of feature parity or a benchmark
of live external models. Private exports and installed-profile records are not
part of the source tree.

The requested reference is [How to Build Your Own Grok Bot](https://www.aibuilderclub.com/blog/how-to-build-your-own-grok-bot).
Its useful integration criteria are durable work state, explicit handoff context,
artifact/evidence references, executable checks and permission gates. Product
details were also checked against the [official Grok Bot FAQ](https://docs.x.ai/grok-bot/faq).
The article is design input, not authority to change user permissions or install
another service.

## Concrete failures and corrections

| Boundary | Finding | Correction and verification |
| --- | --- | --- |
| Approved handoff → recipient | The recipient could repeat a pending-transfer acknowledgement; any nonempty answer was accepted as completion. | Explicit completed/approved result, runtime-owned recipient instruction and at most one narrow acknowledgement repair. Repeated failure ends as `needs_review`. Valid text answers, Stop, limits and action approvals remain valid. |
| Handoff → task context | The transfer carried a reason and identities but no compact work packet. | Persist original request, artifact/attachment references, recorded evidence, task status, unassessed blockers, remaining plan and acceptance criteria with the tool result. Historical hashes are not described as a fresh filesystem verification. |
| Delegated research → X | The read-only worker allowlist omitted X research. | Allow `x_search` with the existing shared research budget and cancellation. Workers still cannot write, run commands or delegate recursively. |
| Long coding task → next model turn | Compaction's fixed memory reservation could underestimate the serialized memory envelope and fail inside a 32k context. A subsequent real stress test also caught the model copying a historical excerpt into a live file edit. | Fit actual serialized memory and preserve original arguments behind scoped recall references. The follow-up removes inline argument previews and rejects copied internal projection markers before file mutation. Live continuation and independent file/browser checks are recorded in the validation report. |
| File recovery → search | Searching one file attempted to enumerate it as a directory. | Search accepts files and folders, preserves line numbers and still enforces workspace boundaries. |
| MCP action → completion check | An MCP mutation could reuse a previously passing verification and then replace the acceptance contract. | Invalidate verification before generic MCP calls and freeze the contract after their recorded execution, as with built-in mutations. A local MCP regression changes a previously verified file and confirms the new check fails. |
| Deleted chat → empty view | Delete bypassed the view reset and left the plan visible. | Shared reset clears task presentation; stale delete responses, snapshots and stream events cannot restore another chat's state. |
| Generated image → artifact view | The saved image was returned to the model without the event used to open the artifact panel. | Publish the saved artifact to the panel, recover recorded artifacts on reopen and ignore late events for another chat. |
| Settings → app identity and transfer | No visible build version; transfer form used inconsistent spacing and a native file control. | About reads package version and credits the requested owner; export/import have distinct responsive sections and retain compatibility review and confirmation. |
| Google connection → bot access | A connected account had no bot grants; the model interpreted missing Google tools as missing MCP. Testing the connection could also remount the account card and discard unsaved access changes. | Keep the access draft during metadata refresh, show saved versus unsaved access, and explain built-in Google access to the model without disclosing inaccessible account identifiers. Explicit grants and all existing restrictions remain required; disk persistence is tested across database reopen. |

## Existing mechanisms and practical limits

| Mechanism | Current implementation | Limit |
| --- | --- | --- |
| Durable task state | SQLite runs, plans, contracts, tool results, receipts and per-bot journals. Files remain in the selected workspace. | A `completed` model answer is not a universal semantic proof. Deterministic checks enforce the recorded acceptance criteria, whose quality still matters. |
| Coordination | Named profiles/models, confirmed serial handoff and bounded parallel read-only workers. | A handoff continues in its home conversation. Bots are not separate operating-system accounts or sandboxes. |
| Shared outputs | Workspace artifacts and source-linked handoff packets; hashes for file changes. | Referenced files can later change or disappear. Recipients must inspect them before relying on historical state. Arbitrary shell commands are not filesystem-sandboxed. |
| Memory | Per-bot notes and task history, shared personal documents, optional Obsidian snapshots. | Learning creates retrievable notes; it does not train model weights. Protected account tasks retain metadata-only automatic journal/backup entries. |
| Routines | Durable schedules with cron/timezone and missed-occurrence handling. | The local app/server must be running and the computer awake; no cloud worker or OS wake service is provided. |
| Permissions | Existing Ask/Auto action controls, named handoff confirmation, read-only workers and account-specific grants. | No complete risk-tier policy engine or universal per-bot tool isolation. This review does not silently change approval preferences. |
| Browser/computer work | File/command tools, connector reads, generated-image and code artifact panels. | No managed per-bot browser/VM, interactive login takeover, cross-device cloud session or demonstration recorder. These remain separate larger features. |
| Windows portability | Common TypeScript/Node implementation and architecture-aware native packaging. | This change is developed on x64. Native ARM64 execution needs an ARM64 host; simulated architecture selection is not equivalent. |

The focused regressions use temporary profiles/workspaces and mock providers.
They test orchestration and observable effects, not a scripted assertion that a
model is generally reliable. Neither unrelated user files nor the installed app
are rewritten by these checks. Installer/release state is recorded separately
in `TECHNICAL-HANDOFF.md`.

The user subsequently required actual runtime validation. Results from real
models, Google/X services, a native MCP process and the running Electron app
are recorded separately in [the live validation report](LIVE-VALIDATION-2026-09-21.md),
including incomplete checks and failures discovered during that work.

The subsequent source-grounded [architecture package](ARCHITECTURE-REVIEW.md)
expands the runtime, data and desktop boundaries and separates them from the
[future Spark coordinator proposal](SPARK-ORCHESTRATOR-PROPOSAL-2026-09-21.md). The user
requested independent review before a new installer; the package includes a
[review brief](REVIEW-BRIEF.md) with focused questions and an evidence format.
