# Relay AI architecture diagram

Snapshot: **5 November 2026**, `feat/spectre-supervision` at application commit
`5c72e5508f5c43d8cff1137ace6c034e2e84269c`.
The picture describes development source, not the published installer or release readiness.

![Relay AI development architecture](relay-ai-architecture-spectre-en.png)

## Scope and reading guide

- Boxes inside the dashed desktop boundary are logical components of the app.
  The Electron main process still hosts the backend; this is not a separate-backend design.
- The inference queue is a harness mechanism. Loopback connections to the same
  server share one active model request by default. Configuration may override
  the limit; cloud and LAN connections are not limited by this local default.
  Shared weights and serialization do not guarantee that a model fits in VRAM.
- Specialist names are examples of configured roles, not mandatory participants
  in every task. Original human requirements remain authoritative through delegation.
- The implementation/inspection/verification loop shows the coding path.
  Automatic verification requires current source inspection. Failed checks feed
  the existing repair logic; Stop, approvals, configured budgets and the
  no-progress guard remain effective. The diagram does not promise that every
  task completes, or authorize unlimited retries of unchanged checks.
- State includes persisted task evidence and bot memory. Exact input retention
  has a bounded context share; long history remains available through recall.
- Spectre reads bounded run metadata and exchanges heartbeats with the desktop.
  The app restarts a failed observer, not failed tasks. Diagnosis cannot itself
  prove successful progress, and warnings cannot render while the desktop is frozen.
- Jev supplies optional assessments; it does not own tasks or grant permissions.

Implementation details: [run health](../RUN-HEALTH.md),
[recovery boundary](../reports/SPECTRE-RECOVERY-BOUNDARY-2026-11-05.md),
[model admission](../reports/LOCAL-INFERENCE-BUDGET-2026-11-04.md),
[context and completion](../reports/CODING-INPUT-RETENTION-2026-11-05.md).
The separate `../architecture-overview.svg` is a historical 1.0.6 diagram;
it is not the editable source of this PNG.

## Image generation and review

Edited with the built-in `image_gen` tool using the previous PNG from commit
`83c1c43` as the visual reference. The editing brief was to preserve its dark
style and English labels, mark the development date/branch, show the desktop
process boundary, local inference admission, the coding verification/repair
loop, bounded context evidence, and the independent read-only Spectre process.
Visual review corrected queue placement and who restarts the observer. The final
PNG is copied byte-for-byte from the generated output; no runtime code is changed.

Final correction prompt applied to the first draft:

```text
Edit this exact Relay AI technical architecture diagram. Preserve its dark style, colors, content, development badge, and overall visual quality. Correct only these two architectural inaccuracies, reflowing the central content enough to keep all labels legible:
1. The LOCAL INFERENCE QUEUE is implemented INSIDE the desktop application's harness, not inside the external model layer. Remove the queue from the left MODEL LAYER box. That left box should contain only Local model, LAN model, Cloud APIs. Put LOCAL INFERENCE QUEUE as a compact distinct box INSIDE the HARNESS and inside the dashed DESKTOP APP boundary, with exactly "One active request per local server by default" and "Bots share loaded model weights". Route the Local model connector through that queue into the coordinator. LAN and cloud should connect directly to the harness, bypassing this local-default queue. It is fine to enlarge the diagram vertically or increase canvas resolution to avoid crowding; prioritize clean aligned arrows and readable text.
2. In SPECTRE replace "Observer can restart itself" with exactly "App restarts the observer only". Keep "No automatic task restart" unchanged. The observer's parent shell restarts its observer process; Spectre does not resume tasks or restart the application.
Retain all other important content: original request + current source evidence, bounded retention + exact recall, recorded failures + review checkpoints, fixed acceptance checks, Implement → Inspect → Verify → Deliver with failed-check repair return, Jev as advisor, independent Spectre process, Electron main process hosting the backend. Do not add any additional architecture claims. Check spelling and no clipped or overlapping labels.
```
