# Linux desktop preview: validation records of 8 and 9 November 2026

Moved unchanged from `docs/LINUX-PREVIEW.md` on 12 November 2026, when that file was reduced to the living
[Linux guide](../LINUX-PREVIEW.md); only home-directory paths were replaced by `<home>` and one link was repointed.
These sections record builds, hosts, measurements and package identities of those days. They do not describe the
current build.

## Current 2.5.0 replacement — 9 November 2026

This Linux ARM64 package uses runtime commit `25d0930d6c21ce094a07be136755770dba132c3e`,
build `PQ8nhlDTmgG5oOL-A1ZaE`. Its 18,190 runtime files and nine native ELF
binaries passed the integrity/ARM64 architecture audit. Linux x64 was not built
or tested. The original 2.5.0 tag remains unchanged; use the exact commit above
or updated main for the repaired source.

Actual final-package checks on Omarchy/Hyprland and RTX Spark passed: native
modules, desktop/browser UI, encrypted credential restart, saved connections,
and two window-control cycles with settled native/API/UI state. Saved compiler
and parser settings and failure logs also persisted across a real restart.

The final AppImage loaded NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4 through
vLLM in **360.065 seconds**, showed actual shard/compilation progress, answered
a real text request and produced an automatic structured tool call. UI Stop
released the model and port. The focused trial took **444.27 seconds** including
preservation/cleanup checks; original checkpoint bytes were unchanged and no
owned process remained. It was not a multi-hour coding test.

The tested host required complete GCC 14.3 C/C++ tools with matching headers and
a user-local CUDA SDK layout/overlay exposing the existing CUDA 13.2 runtime
and driver libraries. GCC 16 was rejected by CUDA;
installing Clang 20 alone still picked incompatible GCC 16 C++ headers. Select
the compatible compiler pair and CUDA location in Advanced. This app package
does not install CUDA, Python, vLLM or a compiler, and does not bypass CUDA's
compiler compatibility checks. Cold startup can spend several minutes on the
first shard before the counter advances.

Earlier diagnostic failures are retained: an observer queried a closed app,
a screenshot timed out after readiness, and an immediate Hyprland fullscreen
retry timed out during the transition. Separate settled window cycles and the
focused final inference test passed; this does not rule out every compositor
race or establish correctness for arbitrary agent tasks.

SHA-256:

```text
b91f7f24e732e2511292179f6735d04eac4b3b7036e324c418251d20e7322345  Relay-AI-2.5.0-linux-arm64.AppImage
350bca99a792b5eddb2d0a3fca35328fff5caca0bceffdb5f328a63ee37a8582  Relay-AI-2.5.0-linux-arm64.tar.gz
```

## Historical validation — 8 November 2026

The following builds, paths and measured results are historical. They do not
identify the replacement package described above.

## Initial target and evidence

The first native target is Omarchy 4.5.0, aarch64, Hyprland, NVIDIA RTX Spark N1X
(5120-core GPU, compute capability 12.1), driver 615.78.08 and approximately
57 GiB system memory. This is not the Ubuntu-based DGX Spark target in the older
[remote/backend roadmap](REMOTE-LINUX-ROADMAP-2026-10-30.md).

The initial 8 November 2026 build completed, and the actual packaged app opened.
Its first desktop test correctly failed on `basic_text` credential storage;
the isolated test profile was cleaned up. A Python environment placed inside
the first build directory subsequently caused a Turbopack symlink-tracing
failure. Both diagnostics are retained. The corrected candidate is built in
a fresh source-only directory. Native checks on 8 November passed:

- Actual ARM64 SQLite, Canvas and Sharp loading.
- ELF architecture and SHA256 audit: 18,162 payload files, nine ELF binaries.
- Packaged desktop with a fresh profile: authenticated API, About/version,
  Chrome extension download, image decoding, static and animated WebGL,
  `gnome_libsecret` encryption. Zero renderer errors; owned profile removed.
- Actual AppImage launch, close and restart: chat/bot settings persisted,
  previously encrypted synthetic credentials decrypted, owned profile removed.

The first hidden-window Wayland test timed out while capturing a screenshot.
The test driver now keeps Linux surfaces mapped and bounds screenshot waits;
the corrected desktop test passed. This was a driver diagnostic, not a model
trial. It is retained alongside the initial keyring/build diagnostics.

Candidate build: `1uBs3OWFvisy3TNP11jv0`, base commit `2832235` with Linux
changes (dirty preview), source digest
`865c91172465e80b6526d69e5a61124bf9360f2587992ad32b28e688cbcd6213`.
AppImage SHA256:
`9d29300e937a26c4813aa5a6cd40c6d02860f0c4e93282565dd1eb12ba0500e8`.
Local copies and proofs are in `.release/linux-arm64-preview-20261108/`.
Remote build is `<home>/relay-linux-build-20261108`.

The original external-server launcher is retained for diagnostics. Do not run
it at the same time as Relay's managed model on port 8000:

```bash
bash <home>/relay-linux-preview-20261108/.release/run-vllm-preview.sh
```

```bash
<home>/relay-linux-build-20261108/Start-Relay-Preview.sh
```

The desktop app launcher uses `.release/interactive-profile` and
`.release/interactive-workspace` under the clean build directory. It starts
with the connections saved in that profile; cloud accounts and the Windows
chat history are not imported. Its site-specific wrapper invokes
`scripts/start-linux-preview.sh APPIMAGE PROFILE DEFAULT_WORKSPACE`. The helper
sets profile paths only, with a workspace fallback when no saved workspace
exists. Never put `LLM_ENDPOINTS`, model, discovery or TypeSafe settings in the
wrapper's exports: launch environment wins over `config.env` and hides later
saved changes. Initial defaults belong in the profile, not in every launch.
The server uses `--disable-flashinfer-autotune`: the initial
default autotuning exceeded ten minutes before any inference request. Its
startup was stopped and the logs retained; this is not a failed coding trial.
The final setup pins CUDA nvcc/crt/nvvm to 13.2.78 alongside Torch's cu132
runtime and installs official FlashInfer precompiled kernels.

On this host, the preview is also registered as **Relay AI** in the application
launcher using `~/.local/share/applications/relay-ai.desktop`. Its `Exec` and
`TryExec` point to `Start-Relay-Preview.sh`; `StartupWMClass=relay-ai` matches
the running native Wayland window. The icon is copied from `build/icon.png`
to `~/.local/share/icons/relay-ai.png`, with that persistent absolute path in
the desktop entry (not an ephemeral AppImage mount path). Desktop entry
validation passed, and a real Quickshell/Qt check found the entry and decoded
the 1024 x 1024 icon. Relay and vLLM remained running throughout registration.
This is per-user integration of the current preview, not automatic AppImage
installation. Update the launcher path if the preview directory is moved.

Real inference and lifecycle checks passed on the final setup:

- Coding run `mw7lu9sna1qe8w`: completed in 113.573 seconds (120-second UI
  driver), eight independently executed assertions passed, both protected
  fixtures unchanged. Eight charged requests, six chat rounds, zero
  compactions, 1,346 output tokens, measured 11.9 tokens/s overall.
- The initial HTTP 400 from Qwen's chat template (system message placement)
  recovered through Relay's existing compatibility retry. The model also
  corrected one rejected task-contract call. These events remain in the proof;
  a passing final result does not mean every initial request succeeded.
- Normal Linux GPU acceleration stayed enabled. Actual working/completed bot
  indicators and live oversight were observed, with zero renderer errors.
  The bundled bot selected by ID `coder` currently has the display name Picaso;
  this check establishes coding execution, not specialist routing quality.
- AppImage Stop test observed an actual active vLLM request, recorded `stopped`
  in 117 ms, confirmed the provider became idle, then completed a new request
  with the actual assistant answer `LINUX_READY`. vLLM stayed healthy.
- Sixty resource samples during the coding trial: at least 14.01 GiB system
  memory available, GPU utilization peaked at 96%, temperature at 79 C. Swap
  usage reached 1.38 GiB; swap was already in use before inference. The unified
  memory GPU does not expose a conventional dedicated-VRAM total here.

Evidence: `coding-proof.json`, `stop-proof.json`,
`linux-coding-resources.json` and the two evidence archives in the local
preview folder. The native desktop and model screenshots were visually
inspected. The final server became ready at 09:03:06 UTC after about four
minutes of initialization; this startup time is separate from the coding run.
Initial nvcc/compiler mismatch and autotuning logs are retained as setup
diagnostics. Linux x64, portal screen sharing, multi-agent delegation and
long-duration model runs have not been validated on this host.
Startup logs also contain vendor warnings about Fontconfig cache versions,
Wayland/Vulkan compatibility and Sharp/Electron Linux binaries; the actual
image decode and WebGL checks passed despite these warnings.

The Windows publisher/delivery scripts remain Windows-specific. Do not publish
a Linux package using those scripts or label this preview a validated release.

## Managed vLLM update — 8 November 2026

The Local models/Advanced controls described above are included in native build
`8vaSRS9-cfbQiR5MYVq4P`, based on `9307712` with uncommitted changes. All 563
runtime inputs were compared byte-for-byte with the Windows checkout before
the clean native build. Source digest:
`615e3a65429c3d75dadc095bf610852c3924d8f40a67d94774432fa91fea2e90`.
The package audit covers 18,177 files. AppImage SHA256:
`edbb14a7843be4c15c6f692faea6f557a7a69ad9a5055be3141f1b76bcec3f79`.

Native evidence, using the real local Qwen checkpoint and no mocked provider:

- An already-running external vLLM survived a refused Load and a Stop request;
  the UI identified its external ownership and disabled Load.
- Settings and model registration through the actual UI persisted; an invalid
  GPU fraction was rejected without changing the saved settings.
- Cancel during actual process startup released the owned process and port.
- Load reached `/v1/models`, registered/selected the model and completed chat
  run `mw80fy6mlqgwqb` with `VLLM_READY`. Loading took 259.043 seconds.
- Closing the AppImage stopped its server; restarting restored the same model
  with the deliberately changed 24,576-token window and one sequence.
- Reload replaced the owned server; Cancel stopped the replacement. Restart
  after Stop did not load the model again.
- This complete lifecycle trial lasted 530.469 seconds, not a long-run soak.
  It had zero renderer errors. Its build was `DzTnfGOKSsUlaMxB0Zas_`.
- The final build adds themed form borders/backgrounds and makes Cancel visible
  during preflight. Its separate native check passed in both saved light/dark
  themes; immediate Cancel completed in 407 ms with no server left running.
  Backend lifecycle code is unchanged from the complete trial.
- Forty-seven targeted Windows regressions passed (local-model connection and
  lifecycle, vLLM configuration/argv validation, authenticated HTTP perimeter).
  Main TypeScript, native production build and changed-file lint passed.

The initial native test exposed a missing authenticated API inventory entry;
it returned HTTP 404 before model inference. That was fixed and rerun. A final
build attempted beside a running Electron test profile failed when Turbopack
followed its transient SingletonCookie symlink. The final build uses the clean
source-only directory `<home>/relay-vllm-build-20261108-final`; subsequent
test profiles live under `/tmp`, outside the source tree. Both diagnostics and
their original logs are retained.

The existing desktop icon still runs
`<home>/relay-linux-build-20261108/Start-Relay-Preview.sh`, now targeting
the clean final build's `dist/Relay-AI-2.5.0-linux-arm64.AppImage`. It opens even
when the model is stopped. The existing interactive profile/workspace remain
in their original locations. Its new vLLM configuration uses the existing
Python/CUDA/cache/checkpoint, 32,768 tokens, one sequence, GPU fraction 0.55 and
startup restoration. The database and original launcher were backed up first.
The old external server was idle before its verified owned PID was stopped.

Proofs, screenshots and the evidence archive are copied to
`.release/linux-vllm-managed-20261108/`. The native trial verifies an already
cached local checkpoint. First-time Hugging Face downloads, other model
architectures, Linux x64, abrupt OS termination and long agent workloads are
not established by this lifecycle check. No public release was published.

### Previously published package identity

Linux ARM64 is included in the updated Relay AI 2.5.0 packages dated
8 November 2026, together with replacement Windows installers. Linux packaging
supports glibc x64 and ARM64 targets; only ARM64 has been built and tested here.
Each architecture still requires its own native execution checks.

The final package uses commit `156e08235df6135ab01a727551ea04dfa6ff0f92`, build
`l0YfLzzFfqBIwtimWDWQ5`. Its 18,177 runtime files and nine native ELF binaries
passed the payload/architecture audit. Real AppImage launch/restart preserved
the encrypted credential probe, bot settings and conversation. Real local Qwen
coding run `mw81s63dl7ktey` passed eight independent assertions and preserved
both fixtures; the driver took 145 seconds. The following earlier preview
records remain historical evidence, not results of another final-build test.

Final package SHA-256:

```text
80e6ef810cfd8b4abde4cf9aafc1fe719083383cf1293c8962bf9461acade6d7  Relay-AI-2.5.0-linux-arm64.AppImage
9e85838169039b7796739abb0698c53028f230152d2c5bb1b5c5879539a71aac  Relay-AI-2.5.0-linux-arm64.tar.gz
```

## Host-specific sentences removed from the guide's vLLM section

On the tested Omarchy host,
CUDA 13.2 rejected GCC 16 during Nemotron's FlashInfer XQA compilation.
The standard-library headers must also be compatible: installing an older
Clang alone did not fix this host because it still selected GCC 16's headers.

Model card consulted for the validation above:
[NVIDIA Qwen3.8-27B NVFP4](https://huggingface.co/nvidia/Qwen3.8-27B-NVFP4).
