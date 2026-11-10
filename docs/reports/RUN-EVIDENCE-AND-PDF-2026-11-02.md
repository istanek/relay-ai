# Run evidence, chat ownership and PDF delivery — 2 November 2026

This local preview follows the recorded coding run `mvzlpk03ot78o3` and the PDF
delivery incident `mvzmb3prpix7wn`. It is based on synchronized main
`f26fb8b7ae4ef41915fc95d0b264610413389b7b`, on branch
`fix/run-evidence-review`. It does not build or publish an installer.

## Behavior

- A new coding chat belongs to the bot the user addressed. Spark can coordinate
  a Mia worker without moving the chat to Mia's sidebar. Direct Mia chats stay
  with Mia. Existing worker-owned coding chats keep their location and remain
  eligible for Continue; their history is not migrated.
- When compaction omits history, the optional memory envelope can retain a
  deterministic snapshot of project-note lookup, file sources, worker handbacks,
  browser session/action metadata and verification. It names the recorded run
  and original message IDs. Later changes supersede the snapshot. It remains
  byte-stable until a later compaction, stays out of the system prompt, and yields
  to the existing context/output budget. `history_recall` accepts exact message IDs.
- Browser action counts are not functional acceptance checks. New learned notes
  derived from browser results, file reads or verification retain their quoted
  evidence and scope. A loaded page does not establish clicks, persistence or
  responsive layout. File guidance is not relabelled as saved shared knowledge.
  Existing notes are retained with retrieval guidance to recheck their scope.
- Diagnostic run exports retain the parent/worker timelines, visible final
  answers, tool calls/results and recorded memory outcomes. Observation handles
  resolve only in the same conversation. Exports have bounded payloads and
  explicit omission metadata, mask credentials, and omit hidden reasoning/media.
- `browser` supports a bounded CSS viewport operation. This changes the actual
  private Chromium viewport; it does not emulate mobile hardware or touch input.
  Session storage remains separate for the coordinator and each worker.
- Chat PDF links download the document. PDF entries in Workspace and the right
  panel show document actions instead of a text/code editor. Files are confined
  to the run/workspace, size-bounded and checked for a PDF header; downloads use
  PDF MIME/disposition and optional expected hashes. No arbitrary file type was
  added to external opening.

## Local build and validation

Production preview: `.release/relay-evidence-preview-v3`, `.next-evidence`,
build ID `KSohpKKCUO-BGbSI1jlYb`. Source identity and file hashes are recorded in
`.release/relay-evidence-preview-v3-source-proof.json`. Later validation-script
edits are in this checkout; runtime source is unchanged from the built stage.

Real PDF validation on that build is recorded in
`tests/.tmp/pdf-download-1793646975190/proof.json`. The isolated profile uses only
the reported run's actual prompt/final answer and a byte-identical copy of its PDF.
Native Electron downloads from the chat, after reload, and from the document
panel all match the original SHA-256
`f9472b4e460f44a034104368b2be58f04f2302d24f46c937de0ff3bd3641a8e5`.
PDF.js parsed and rendered one A4 landscape page. No renderer errors, text reads,
new model calls or changes to the original PDF/profile occurred. Launching the
external default PDF reader was not exercised.

The private-browser probe used the previously produced HTML, real Chromium
clicks, reloads and separate sessions: 360×800 CSS pixels produced one column,
1280×800 produced three, cart/theme persisted, invalid bounds and stale refs
were refused, and resize-triggered external writes remained blocked. Proof:
`tests/.tmp/browser-viewport-1793645774499/proof.json`.

Production UI routing checks are in
`tests/.tmp/ui-routing-confirmation/proof.json`: Spark ownership after acceptance
and reopening, direct Mia ownership, unchanged-team continuation, cancellation,
double-click and stale-navigation guards. These isolate routing responses with
fixtures; they are UI policy checks, not evidence of model routing accuracy.
The companion native UI / real local API check also passed worker writes,
independent reviewer tests, source-owned ordinary/contextual follow-ups, Stop
and reopening/Continue for an older worker-owned chat with its original pinned
team. Proof:
`.release/relay-evidence-preview-v3/tests/.tmp/ui-coding-orchestration/proof.json`.
Its provider responses are fixtures; model inference is covered separately below.

Real Jev + NVIDIA model run: `mvzn7kq3k4ipzr`, worker
`mvzn87u3qfxgv9`, proof
`tests/.tmp/live-run-evidence-1793647158779/proof.json`. The production UI accepted
the coding team, retained Spark as chat owner, executed Mia separately, and ran
Spark's own browser clicks, reload, 360×740 and 1280×800 viewports and screenshots.
The parent completed in about 138 seconds, 14 rounds, with one compaction and
zero system-head changes. Its final answer correctly distinguished the empty
shared-note lookup from `brand-guide.md` and named its own review. The export
includes both bots, final answers and actual memory activity. Mia saved two
source-scoped notes; Spark saved a reusable procedure. A fresh real query then
read a newly shared brand note and correctly distinguished that source too.
Installed configuration hashes were unchanged; copied test credentials were
removed when the app closed.

Coverage limits from that real run: the generated page persisted theme, but its
cart reset on reload; the model interpreted the persistence wording as applying
only to the theme and said so. This run is not evidence that arbitrary user
requirements are always interpreted or verified correctly. The separate recorded
HTML browser probe above did verify cart persistence. In an earlier probe with
Jev disabled, the selected model's routing fallback returned unavailable and the
normal same-run handoff ran instead of a coding worker. That probe did not pass
the independent-worker assertion; it is retained at
`tests/.tmp/live-run-evidence-1793646963762/proof.json`, not counted as a successful
coding-orchestration test.

The real launcher check started an isolated app and verified it stayed alive
after its launcher exited. No installer or installed application files changed.
Both `C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd` and the repository's
`Spustit-Relay-AI-Nahled.cmd` select this build. Close the currently running Relay
first; the preview uses existing settings/history. The installed shortcut still
launches the previously installed application.

Final regression suite: 2,837 passed, 0 failed, 4 skipped
(`tests/.tmp/evidence-confirmed-tests.log`). TypeScript, desktop JavaScript and
scoped lint checks passed. The suite includes prefix-cache stability, tight 16k
windows, malformed stored metadata, ambiguous call IDs, export redaction/bounds,
source/main/worker account permissions and PDF path/hash/type checks. Two stale
fixtures were repaired: a non-GGUF zero buffer and fixed context padding that no
longer represented its intended sub-1k retry boundary after catalog growth.

Native runtime checks here use Windows x64. Native ARM64 and macOS execution
remain unverified. These repairs improve provenance and delivery; they do not
guarantee that a model will always route, interpret evidence or finish correctly.
