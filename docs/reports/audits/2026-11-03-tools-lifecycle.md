# Tool lifecycle and workspace ownership audit

Date: 2026-11-03. Scope: tool operation journal, cancellation, workspace writer ownership, process/browser resources, effect evidence and crash recovery. Read-only architectural audit after the narrowly scoped native browser geometry fix. No provider configuration, installed application, user workspace, installer or remote repository was changed.

## Conclusion

The harness has useful foundations: durable cancellation, run admission in SQLite transactions, a unique running attempt per chat, file hashes, real process containment on Windows, native browser hit testing, and explicit preservation of unknown external effects. The recurring lock/Stop/recovery failures are not a reason to remove these foundations.

The main design problem is that **one workspace reservation is doing three jobs**: excluding live writers, preventing replay of uncertain remote operations, and preserving old evidence for review. Those are different resources and lifetimes. The implementation then repairs the mismatch with tool-name special cases and special recovery routines. A transport/parser error can become an indefinite local workspace lock; conversely, some adapters can lose evidence of a remote effect without entering that same journal.

The smallest coherent redesign is one operation envelope with separate local execution, remote dispatch, semantic outcome and replay fields, plus a resource supervisor whose leases cover actual resources. Keep one run/task authority. Derive UI status from it; do not add another model-based supervisor to compensate for missing state.

## Findings

### P1 — A pre-dispatch MCP argument error becomes an unknown effect and blocks other chats

- `lib/mcpServers.ts:314`: malformed JSON throws an ordinary Error before `connection()` and before any network dispatch.
- `lib/toolOperations.ts:242`: the wrapper marks `invoked=true` when entering the adapter, rather than when an effect is dispatched.
- `lib/toolOperations.ts:268`: definitive errors are inferred from `ActionNotStarted`, image-specific stages, or the file tool's name. The MCP parser's ordinary Error falls through to `outcome_unknown` at line 270.
- `lib/toolOperations.ts:169`: the reservation cannot be released while that row remains unknown.

**Actually reproduced:** called the real operation wrapper and real MCP parser with `arguments: "{"`, an isolated in-memory DB and a new temp workspace. No mock provider or remote call. The parser returned `MCP arguments must be valid JSON.`, the operation became `outcome_unknown`, and an independent subsequent writer was denied with “another chat … unknown outcome”. Proof: `tests/.tmp/mcp-preflight-audit-1793660785918/proof.json`; reproducible script `tests/.tmp/audit-mcp-preflight-lock.mjs`.

This is the same class of failure as earlier false verification/image locks, which already have bespoke recovery functions at `toolOperations.ts:47` and `:59`. Fixing only this parser would leave the systemic classification problem intact.

**Recommendation:** preflight/argument validation occurs before operation admission; adapters return/throw typed `not_dispatched` evidence when admission happened first. Treat “adapter entered” and “effect dispatched” as different states. Never infer unknown local execution from a generic exception alone. Apply this adapter contract to runtime setup, skill installation and MCP setup too.

### P1 — MCP image persistence can write after cancellation was already accepted

- `lib/mcpServers.ts:321`: awaits the MCP response, then passes content to `savePictures` with no intervening cancellation check at line 322.
- `lib/mcpImages.ts:69`: the common save closure calls `saveImageArtifact` with no cancellation check.
- `lib/mcpImages.ts:80`: the inline base64 branch has no signal check at all. The URL branch checks before fetching at line 93, but not at the final file commit after awaiting a response.
- `lib/mcpImages.ts:81` and `:95`: broad catches convert all failures into picture warnings. A future cancellation check placed inside these catches alone would be swallowed unless cancellation is rethrown.

**Actually reproduced:** called the real `savePictures` with a valid PNG and an already-aborted signal. It created a PNG file successfully and returned no failure. All output was under a new temporary workspace. Proof: `tests/.tmp/mcp-abort-audit-1793660697413/proof.json`; script `tests/.tmp/audit-mcp-abort-write.mjs`.

This does not show that a live MCP server always returns after abort. It demonstrates that the local commit boundary fails its own cancellation contract, so the response/abort race is not fenced.

**Recommendation:** common cancellation/attempt-generation fence immediately before every local commit, and after each asynchronous boundary before a commit. Preserve abort identity through adapters; do not wrap it as an ordinary Error or absorb it as a partial-picture warning. Generalize the good cancellation/effect reporting already implemented by `generate_image`.

### P1 — Full Stop drops browser dispatch evidence that Send now preserves

- `electron/browser-sessions.js:812`: for `keepSession` the native browser captures `this.acted(this.acting)` and attaches sent/decided requests to the interruption error.
- `electron/browser-sessions.js:826`: full Stop instead closes the browser and throws the stop reason without the same effect evidence.
- `lib/browserTool.ts:304`: `withActed` is called only for an interrupted step, not a full run cancellation.
- `lib/toolExecutionPolicy.ts:35`: browser operations do not use the durable operation journal.

**Code-path finding, not a live external transaction test:** a POST already allowed in Auto mode can reach a service before Stop. Closing the browser cannot undo that request. The native record may disappear with the session, while the cancelled tool row has only a generic stop reason. A later new run then lacks an operation record equivalent to `remote_outcome_unknown` to discourage repeating the same action.

**Recommendation:** persist an operation ID and dispatch metadata before allowing an externally effective request. Stop must close the local executor immediately but preserve the immutable “sent, remote outcome unknown” receipt. The workspace should remain usable once local execution is fenced; only automatic replay of that operation should be blocked. Keep the current user-confirmation policy for actual external actions.

### P1/P2 — A live preview process and serial coding handoff have contradictory ownership rules

- `lib/backgroundCommands.ts:178`: a live background command holds an executing workspace operation until the run ends.
- `lib/toolOperations.ts:169`: any executing operation prevents release of the parent's writer.
- `lib/codingOrchestration.ts:60`: dispatch to the coding worker requires releasing the parent's writer first.
- `lib/execution.ts:55`: background commands are stopped only once `runChat` has ended.

**Code-confirmed scenario:** an orchestrator starts a local development server, tests the site, finds a defect and attempts `dispatch_coding_worker` to repair it. Its own still-running preview server prevents releasing the parent writer, so the handoff is rejected as a running/unknown operation. There is no tool-level stop-by-process handle in the listed background command interface; repeating the command is a poll.

The server may be correctly scoped to the task, but its process liveness is not the same as an exclusive write transaction. Treating arbitrary commands as writers is conservative and sensible; it must be accompanied by an explicit way to quiesce/stop the process before transferring ownership.

**Recommendation:** a resource supervisor owns processes independently of the active writer. Add explicit stop/status by process handle with termination proof. Before handing off, stop or quiesce an unclassified process; do not classify arbitrary servers as harmless from their command string. Later, known managed preview servers can hold a separate serving lease while code changes retain file-level/patch ownership.

### P2 — Stop acceptance, chat usability and cleanup settlement remain coupled

- `lib/runs.ts:86`: Stop durably records cancellation and aborts controllers, which is good.
- `lib/backgroundCommands.ts:168`: the original run signal listener is removed after background startup; later cleanup comes through `stopBackgroundCommands`.
- `lib/execution.ts:55`: process cleanup waits for `runChat` to unwind.
- `lib/backgroundCommands.ts:198`: cleanup may wait 20 seconds; `lib/browserTool.ts:185` allows another five-second close grace.
- `lib/runs.ts:16` / `:23`: the chat rejects a new attempt while the existing run remains active/running.

**Assessment:** these are deliberate safety waits, not proof of deadlock. They conflict with a UI expectation of “Stop immediately returns me to a usable chat”. If an adapter does not unwind promptly, the entire chat retains that coupling.

**Recommendation:** Stop commits cancellation plus an attempt generation fence immediately; live resources are aborted directly by their supervisor, rather than only from the loop's finally block. Expose `stopped / cleanup pending` separately. Allow a new planning/read attempt while only unsafe write scopes remain quarantined. Do not release an actually executing process's write authority just to make the UI responsive.

### P2 — POSIX process settlement is materially weaker than Windows settlement

- `lib/workspace.ts:371`: non-Windows commands use detached process groups.
- `lib/workspace.ts:383`: kill sends SIGKILL to the group, falling back to the direct child, but does not confirm group disappearance.
- `lib/workspace.ts:361` / `:398`: `terminationError` remains an empty string in this path, and a child `close` is returned as settled.
- `lib/db.ts:449`: crash recovery explicitly checks process groups for orphaned background commands on non-Windows; the normal completion path has no equivalent proof.

**Code-path risk; not validated on macOS/Linux here:** a child that creates a separate session/process group and closes inherited stdio can outlive the shell. A shell close is not proof that every descendant capable of writing stopped. The code itself correctly says commands are not an OS sandbox, but the journal then treats absence of a termination error as complete local settlement.

**Recommendation:** define one cross-platform `TerminationProof` contract and document weaker guarantees explicitly. On macOS/Linux, verify the owned group is gone and retain uncertainty when it is not. Detached descendants require containment or a restricted managed-command contract; they cannot be solved by a time limit alone. Run real platform CI including child/grandchild escape and crash tests before claiming ARM64/macOS parity.

### P2 — Workspace locking serializes more than actual mutation

- `lib/toolOperations.ts:98`: the entire canonical root and overlapping ancestor/descendant roots conflict.
- `lib/toolOperations.ts:234`: the run receives this ownership for an operation.
- `lib/toolOperations.ts:252`: a completed operation does not release it; release normally occurs at run completion in `execution.ts:109` or explicit coding handoff.
- `lib/toolExecutionPolicy.ts:31`: every MCP call, including remotely read-oriented work, uses this same lease.

**Consequence:** after a single write/image/MCP call, a long research/model/review phase blocks an unrelated chat working on a different file in the same workspace. A shared folder makes multiple bots appear parallel while writes remain serial for an entire attempt. The one-minute writer wait is mitigation, not a scheduling model.

**Recommendation:** retain task ownership separately from bounded mutation ownership. A robust first step is one isolated output directory/worktree per task, with an explicit integration boundary. Then split leases into process, file/write set and external-operation replay scope. Avoid a naive TTL: elapsed time does not establish that an old writer stopped.

### P2 — Operation “completed” denotes settlement, not success; consumers must reconstruct semantics

- `lib/toolOperations.ts:250`: returned errors/nonzero command results are intentionally recorded as `completed` unless termination is unknown.
- `lib/toolOperations.ts:215`: background `settleOperation` has the same terminology.
- `lib/toolOperations.ts:259`: richer local-versus-remote settlement exists only for image generation.
- `lib/runOperationView.ts:6`: the receipt's operation ledger is projected over immutable historical receipt content; this separation is useful, but the state vocabulary remains ambiguous.

**Consequence:** state readers must interpret the tool row, receipt, operation detail and tool name to distinguish finished failure from success. More status inference means more inconsistent UI, replay and completion logic.

**Recommendation:** store independent fields, e.g. `execution=not_started|running|settled`, `outcome=success|failure|cancelled|unknown`, `remote=not_sent|sent|acknowledged|unknown`, `replay=allowed|requires_user`. An operation can be locally settled and remotely unknown without owning the workspace indefinitely. Keep the human-facing task result distinct from an operation's settlement.

## Browser repair completed in this pass

The user's cart problem was a real native geometry error, not a stale ref or broken cart function. A closed fixed drawer translated the quantity target to x=1632 outside the viewport. Native click clamped that point onto the scrollbar; targeted scroll claimed success despite no movement. The corrective change in `electron/browser-page.js` omits controls inside wholly offscreen viewport-fixed panels, refuses impossible scrolls with “open the panel” guidance, and hit-tests a genuine visible pixel. Ordinary below-fold controls and scrollable fixed panes remain available. It never force-clicks hidden/inert/covered controls.

Real Electron regression: `scripts/native-browser-geometry.mjs`, proof `tests/.tmp/native-browser-geometry-1793660541192/proof.json`. Five cases passed: closed/open drawer same connected ref; hidden/inert/covered refusal; nested fixed scroll; normal below-fold; fixed child in a transformed containing block. Native policy tests 20/20 and check-JS typecheck passed.

Actual user artifact copied read-only into isolated test workspace: `tests/.tmp/native-closed-drawer-1793660513852/proof.json`. Closed target is refused; the same e37 ref works after opening cart, updates quantity and total to $69. Screenshot inspected. User source hash unchanged. This proves the native action repair, not completion of the whole agent task.

## Keep / merge / remove

Keep:
- Durable cancel intent and transaction-based admission (`runLifecycle.ts`), CAS terminal outcomes, run ownership and file hash validation.
- Actual browser hit testing, isolated sessions and request approvals.
- Per-platform process ownership proof; expand to parity instead of deleting it.
- Immutable task evidence and current operation settlement as separate concepts.

Merge:
- Image-specific and generic operation settlement into one typed adapter outcome contract.
- Browser, command and MCP resources under one task-owned supervisor with direct cancellation and recorded release acknowledgement.
- Preflight, admission and commit fences into a common lifecycle with explicitly named stages, rather than inferring them from thrown Error types and tool names.

Remove after migration:
- Unknown *remote* outcome as a reason to retain unrelated *local workspace* ownership.
- Tool-name-specific guesses about whether a failed operation started.
- Background PID/process identity encoded in human-readable `detail` strings (`db.ts:440`, `:456`); use structured columns/resource records.
- Recovery-by-special-message routines once old records have been migrated with bounded evidence. Do not weaken unresolved historical effects blindly.

## Reliability acceptance matrix for multi-hour tasks

1. Cancel at each boundary: before admission, after admission/before dispatch, during remote wait, after response/before file commit, during process termination, during parent handback. Assert no new writes/actions after the cancellation generation fence.
2. Crash at the same boundaries, restart, and verify outcome classification plus whether another unrelated task can proceed. Never auto-repeat a dispatched non-idempotent action.
3. Start a managed preview, fail a UI check, stop/quiesce the preview, hand off repair, reopen and verify with the original acceptance contract.
4. Concurrent chats modifying different task worktrees proceed; integration conflicts require an explicit merge decision. Same-target conflicting writes remain prevented.
5. Browser Stop after a local fixture server records an actual POST: local browser closes immediately, dispatch evidence survives, new attempt does not silently repeat it. Use a loopback fixture for effects, not a live external account.
6. Real Windows x64/ARM64 and macOS ARM64 process trees, cancellation and crash recovery. Current evidence here is Windows x64 only.
7. A multi-hour task with many compactions retains operation IDs, artifact versions and outstanding acceptance obligations; provider/model stalls and tool errors cannot be mistaken for progress or success.

## Limits

The two MCP findings and the native geometry finding were exercised against actual production functions/browser. The remaining findings are code-path analysis with concrete reachable scenarios and explicit platform limitations; no claim of having run a live external transaction, a macOS process tree, or a multi-hour complete model task is made. No additional architectural redesign was implemented in this audit.
