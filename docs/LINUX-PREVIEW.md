# Linux desktop preview

This is an unreleased Linux extension of Relay AI 2.5.0. The published Windows
2.5.0 installers have not been replaced. Linux packaging supports glibc x64 and
ARM64 targets; each architecture still requires its own native execution checks.

## Build

Build on Linux with Node.js 22.13 or later, npm, Git and the desktop libraries
required by Electron. Use a clean source checkout. Keep Python virtual
environments, downloaded models and unrelated application data **outside** the
source/build directory: Turbopack can follow their symlinks while tracing files.

```bash
npm ci
npm run dist:linux -- --arch=arm64
# On an x64 Linux host, use --arch=x64 instead.
```

The output directory contains an AppImage, a tar.gz archive, an audited runtime
manifest and SHA256SUMS.txt. Linux defaults to the build host's architecture.
`--dir` produces the unpacked application for diagnostics. The existing
Windows/macOS commands and artifact names are unchanged.

```bash
chmod +x dist/Relay-AI-2.5.0-linux-arm64.AppImage
./dist/Relay-AI-2.5.0-linux-arm64.AppImage
```

AppImage needs the distro's FUSE support. The tar.gz archive provides an
alternative: extract into a new directory and run `relay-ai`. Do not disable
Chromium's sandbox to work around a missing dependency.

## Desktop credentials

Relay requires a working OS secret store for saved credentials. GNOME Keyring
or an appropriate KWallet service must be available in the graphical session.
On Hyprland, Relay explicitly selects `gnome-libsecret` when the user has not
provided a `--password-store` override: Chromium otherwise selects `basic_text`
even when Omarchy's GNOME Keyring is running. Relay continues to reject
`basic_text` and unavailable storage. SSH test launches must use the desktop's
actual D-Bus and Wayland environment; an SSH shell alone is not that session.

## Local inference through vLLM

Settings → Connections → vLLM already supports an independently managed local
server at `http://127.0.0.1:8000/v1`. Check `/v1/models`, select the actual served
model and configure bots to use that connection. The desktop package does not
install vLLM, download a model, or take ownership of an external model server.
The Windows GGUF/llama.cpp model loader is not a vLLM model loader.

Use a separate Python environment and a vLLM/PyTorch/CUDA combination supported
by the GPU. Configure the model's actual tool-call and reasoning parsers;
successful plain-text completion does not establish agent-tool compatibility.
Bound context, batch size and concurrent sequences to the machine's memory.
All bots may share one server/model; their individual contexts still consume
KV cache. Bind a local server to loopback unless remote access is deliberately
configured.

## Native checks

```bash
node scripts/check-ci-host.mjs --expected-platform=linux --expected-arch=arm64 --native-modules
node scripts/check-packaged-app.mjs --exe dist/linux-arm64-unpacked/relay-ai
node scripts/audit-linux-package.mjs --arch=arm64
node scripts/check-linux-appimage.mjs dist/Relay-AI-2.5.0-linux-arm64.AppImage
```

The second check launches a real packaged Electron app with an isolated profile
and workspace. It verifies the authenticated API, UI, OS credential encryption,
native image processing, extension archive and real static/animated WebGL pages.
It does not emulate a model or prove a long coding task. Model runs, Stop,
delegation, restart persistence and screen-sharing portal interaction must be
reported separately with their measured outcomes.

With a real local vLLM running, these opt-in checks use the actual model and
isolated profiles. They do not contact cloud providers:

```bash
export SPARK_PLAYWRIGHT_MODULE="$PWD/node_modules/playwright/index.mjs"
export SPARK_SMOKE_ENDPOINT=http://127.0.0.1:8000/v1
node scripts/ui-packaged-live-code.mjs --run --exe dist/linux-arm64-unpacked/relay-ai
node scripts/check-linux-stop.mjs dist/Relay-AI-2.5.0-linux-arm64.AppImage
```

The coding check preserves its two original fixture files and independently
runs eight assertions. The Stop check waits for a real running provider request,
presses the UI Stop button, verifies provider idleness and completes a new task.
Both Linux checks keep normal desktop GPU acceleration enabled.

## Initial target and evidence

The first native target is Omarchy 4.5.0, aarch64, Hyprland, NVIDIA RTX Spark N1X
(5120-core GPU, compute capability 12.1), driver 615.78.08 and approximately
57 GiB system memory. This is not the Ubuntu-based DGX Spark target in the older
[remote/backend roadmap](REMOTE-LINUX-ROADMAP.md).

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
Remote build is `/home/istanek/relay-linux-build-20261108`.

On the prepared Omarchy host, launch the model in one terminal and the app in
another once `/v1/models` responds:

```bash
bash /home/istanek/relay-linux-preview-20261108/.release/run-vllm-preview.sh
```

```bash
/home/istanek/relay-linux-build-20261108/Start-Relay-Preview.sh
```

The app launcher uses `.release/interactive-profile` and
`.release/interactive-workspace` under the clean build directory. It starts
with the local vLLM connection; cloud accounts and the Windows chat history
are not imported. The server uses `--disable-flashinfer-autotune`: the initial
default autotuning exceeded ten minutes before any inference request. Its
startup was stopped and the logs retained; this is not a failed coding trial.
The final setup pins CUDA nvcc/crt/nvvm to 13.2.78 alongside Torch's cu132
runtime and installs official FlashInfer precompiled kernels.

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

References: [Electron Linux secret stores](https://www.electronjs.org/docs/latest/api/safe-storage),
[electron-builder Linux targets](https://www.electron.build/v26/docs/linux/),
[vLLM GPU installation](https://docs.vllm.ai/en/latest/getting_started/installation/gpu/),
[NVIDIA Qwen3.8-27B NVFP4 model card](https://huggingface.co/nvidia/Qwen3.8-27B-NVFP4).
