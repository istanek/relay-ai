# RTX SPARK AI 1.0.4

Windows release combining task recovery, Google Workspace and Gmail fixes,
local image support, and the latest Mia/Picaso handoff correction. It includes
the changes previously tested locally as 1.0.4-rc.1 and their follow-up fixes.

## What changed

- **Mia uses the supplied picture.** Handoffs retain explicitly named image
  references independently of compacted chat history. Continue restores them
  for the same task, including older saved handoffs. Workspace listings do not
  make unrelated renders additional task requirements. Explicit comparisons
  remain supported.
- **Context preparation recovers correctly.** Optional historical summaries
  no longer reject a request whose required input fits. Current requests and
  complete image/tool evidence remain intact, with space reserved for a useful
  response. Truly oversized input is still reported accurately.
- **Local image components can be prepared.** Managed visual GGUF models can
  download a verified matching projector from the pinned model revision. A
  model that is already running must be reloaded after preparation. Runtime
  capabilities are checked before image requests and handoffs; a text-only
  model does not acquire vision merely by downloading an arbitrary projector.
- **Image evidence is readable.** Preview captions remain below images rather
  than wrapping filenames into a narrow vertical column.
- **Tasks survive handoff and Continue.** Persistent task identity, approved
  owner, acceptance criteria and shared model-request usage follow the task
  across attempts. Tool evidence and actual checks determine completion.
- **Recovery is bounded.** No-progress detection, shared closing-request
  reservation and targeted repair guidance reduce repeated reading without
  changes. Failed or uncertain work remains visibly unfinished.
- **Google Workspace and Gmail are clearer.** Account grants, disabled API
  errors, Gmail evidence/batch reads and date-window handling are improved.
  Chat activity and Thinking sections remain compact while work is running.
- **Desktop execution is more robust.** Workspace ownership, action records,
  Windows process cleanup, local API access controls and isolated HTML checks
  protect task execution. The local launcher shows its window and restores it
  correctly on a second launch.

## Downloads and continuing on another computer

The [GitLab release](https://gitlab-master.nvidia.com/istanek/sparkai/-/releases/v1.0.4)
contains separate unsigned Windows installers:

- `RTX-Spark-AI-1.0.4-windows-x64-setup.exe` — Intel/AMD Windows.
- `RTX-Spark-AI-1.0.4-windows-arm64-setup.exe` — Windows on ARM.
- `SHA256SUMS.txt` and payload manifests for both architectures.

Close Spark before installing. Existing profile data is preserved by the
installer. Installation on another computer requires that computer's model
connection and account setup; credentials, chat history and model weights are
not part of the source repository or installer.

Start development from the [technical handoff](../reports/TECHNICAL-HANDOFF-LOG.md). It includes
fresh-clone commands, architecture and runtime requirements, the implementation
map, evidence from live tests, and prioritized follow-up work.

## Verification and limits

All **511 regression tests** passed on native Windows x64, including eleven
handoff-reference cases and ten context-memory boundary cases. TypeScript,
production build and the actual local CMD launcher were checked. The recorded
Mia failure was reproduced on an isolated database copy; corrected preparation
fits its 32,768-token context and selects exactly the supplied source image.

The final packaged x64 application passed outside the checkout with an empty
profile: protected local HTTP access, native encrypted Google storage, account
API, PDF rendering, DOCX/text uploads and chat against an isolated mock provider.
Its UI capture was inspected. No installed user profile was used.

Both packaged payloads match their manifests exactly: **17,438 x64 files** and
**17,437 ARM64 files**, including ten architecture-matching native libraries
each. Canvas/sharp match their locked archives. Both NSIS installers passed
7-Zip integrity checks and the final SHA-256 checksums. A reviewed shared x86
NSIS helper is an explicit packaging exception; it is not a loaded ARM64 library.

All five release assets were downloaded again from GitLab and matched their
local SHA-256 hashes. The release record and tag commit were independently read
back through the GitLab API.

Release source: `e25d87af11c51e28c6ad29927d4e5df81db819e7`, tag `v1.0.4`.
The installer build ID is `Bw4sCuOL3rVrlhGV3Cv-i`. Later handoff/documentation
updates on `main` do not change the tagged installer payload.

```text
1e68029381880a8646cec226eb331df211ae74d450e89bc0b2923c11721c81c3  RTX-Spark-AI-1.0.4-windows-x64-setup.exe
732ff86be9eb731318a437375b45a217949b8bc5d3856705b1a82fe003878a8d  RTX-Spark-AI-1.0.4-windows-arm64-setup.exe
```

These checks do not establish that every model task now finishes. Live Gmail
retrieval succeeded, but one strict final-answer citation check failed because
the model omitted message URLs. Recovery of the previously damaged music
visualizer also remained incomplete. Their evidence and follow-up priorities
are retained in the handoff.

The Qwen model was verified with actual local vision inference after preparing
its matching image component. This does not certify all Qwen variants or every
provider configuration. No new paid X/image-service calls were used for this
release. Native ARM64 execution and interactive installer/uninstaller behavior
still need testing on the target device; no macOS binaries are included.

See the detailed [Mia correction](../reports/MIA-CONTEXT-FIX-2026-09-22.md),
[Gmail/activity validation](../reports/MAIL-AND-ACTIVITY-FIX-2026-09-22.md), and
[orchestrator implementation status](../reports/ORCHESTRATOR-IMPLEMENTATION-2026-09-22.md).
