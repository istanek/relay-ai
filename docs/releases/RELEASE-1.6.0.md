# RTX SPARK AI 1.6.0

Answers can now speak while they are being written. Jev supplies advisory checks
without automatically rewriting the answer, and research reviews show the cited
claim beside the recorded passage used to check it. The interface also adopts the
quieter typography and panel styling tested with the user.

## Speech starts during the answer

Automatic read-aloud queues complete sentences as model text arrives, holds an
unfinished tail, and prefetches the next audio piece. Reasoning, tool arguments and
fenced code are excluded. Stop, navigation and new requests cancel the automatic
queue; manually starting Read aloud takes precedence, including while voice
settings are still loading. Previously finished chats do not autoplay.

The speech provider still returns a complete audio chunk before it plays, so its
latency remains. Spoken text can include an introduction before a later tool call.

## Jev advises without rewriting

A Jev concern no longer starts an extra model turn to rewrite the answer. The
original answer, review details and evidence stay visible. Deterministic checks of
files and commands can still trigger recovery.

For cited research, the harness pairs claims with passages from recorded search
and page results. Source checks show the claim, source and supplied text, with
supported, contradicted or not-shown judgments. Missing evidence is neutral;
an explicit contradiction can raise a review warning. These are bounded checks
of selected cited passages, not verification of every fact or of the whole web.
Historical receipts remain readable.

See [targeted checks](../reports/JEV-TARGETED-CHECKS.md) and the
[Jev audit](../reports/JEV-AUDIT-2026-10-11.md) for the mechanism and remaining evaluation work.
Mock tests establish application behavior; live Jev accuracy has not been measured.

## Interface and reliability

- System typography, clearer edges and shallow panel depth adapted from Retail
  Kiosk v5.0.2, retaining the harness layout and light, dark and black themes.
- Solid composer background removes the horizontal stripe reported in black mode.
- An opaque sticky run-details header prevents scrolling text from overlapping it.
- Model download/import journals retry transient Windows file locks.
- The local test launcher accepts an explicitly selected build directory.

## Windows downloads

Choose **windows-arm64** for Windows 11 ARM devices or **windows-x64** for Intel/AMD.
Both installers are unsigned. They preserve the existing application profile and
do not include developer conversations, keys, local model weights or test data.
Checksums and per-architecture payload manifests accompany the installers.

No macOS installer is included in this release.

## Validation

Release checks use isolated configuration, databases and local mock providers. They
cover lint, TypeScript, the full regression suite, production build/bundle, streamed
speech in Electron, advisory/source-check behavior, and all three themes.

Windows packaging checks the payload for private files and credentials, verifies
native dependency architecture and validates NSIS extraction by SHA-256. Packaged
smoke checks cover a fresh profile, native PDF rendering, DOCX/text attachments and
a mock chat. ARM64 runs natively on the release host; x64 runs under Windows ARM
emulation and has not been retested on a separate Intel/AMD computer for this release.

These checks do not measure live TTS latency or Jev's semantic accuracy. Final
execution results and retained proof locations are in the technical handoff.
