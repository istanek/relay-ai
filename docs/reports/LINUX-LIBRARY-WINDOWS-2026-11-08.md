# Linux library and window controls — 8 November 2026

Linux now shares the existing Hugging Face search, download review, progress,
cancellation and integrity-checked publication workflow. Its Get models tab
selects Safetensors for managed vLLM. A completed checkpoint appears in Installed
and Load registers its pinned local snapshot. Partial downloads never become
installed models. Existing manual configuration remains available in a collapsed
section. Windows' GGUF/llama.cpp workflow is unchanged.

Linux has a native-app title bar with close, fullscreen/maximize and minimize.
On Hyprland, minimizing hides the window; the Relay launcher and tray restore
it. Fullscreen uses the compositor-supported fullscreen operation. Windows and
macOS retain their native frames. The HTTP bridge is protected by the normal
application authentication and same-origin checks, and exposes a fixed action
enumeration rather than arbitrary Electron operations.

## Actual native validation

On the user's ARM64 Omarchy/Hyprland RTX Spark, the packaged Electron app passed:

- Unauthenticated window-operation request rejected with HTTP 401.
- Fullscreen/restore, hide and restoration through the second-instance launcher.
- Public `Qwen/Qwen3-0.6B` search, download review and cancellation. No partial
  checkpoint appeared in Installed.
- Complete 1,519,196,330-byte checkpoint download at pinned revision
  `c1899de289a0…`, with independent Hugging Face LFS SHA-256 comparison.
- Installed → Load → actual managed vLLM response: “Hello! How can I assist you today?”
- Close button exited the actual app and released its owned server on 8001.
- Zero renderer errors; screenshots were visually inspected.

This successful test lasted 156.628 seconds, 20:28:20–20:30:56 UTC. No services
were mocked. Local evidence is under
`tests/.tmp/linux-library-window-evidence/library-window-live-3/`.

Retained failures: the first model-load attempt could not reserve 6.85 GiB while
the user's 27B model occupied the device; captured diagnostics later showed only
2.7 GiB free. The idle user app was backed up and gracefully closed before the
successful isolated test. A second driver attempt assumed a non-fullscreen
initial window; Hyprland had restored fullscreen. The driver now records and
normalizes the initial state. Neither diagnostic is counted as a passing test.

The first tested UI/runtime commit was `628fdbf`. Final packaging includes the
direct-owner source-retention correction `bf1a463`. The same complete native
test then passed again on that final package in **154.567 seconds**,
20:39:22.143–20:41:56.710 UTC, including a fresh download/hash comparison and
actual vLLM inference. Final build: `6t0hWvOU6wwtSBQQ8qsRY`; source digest:
`bb29af08db87a625114e40fa246e7b232462b80c13547eb85798c269d459797f`.
Evidence: `tests/.tmp/linux-library-window-evidence/library-window-final/`.

The existing Linux launcher now points to the final AppImage at
`/home/istanek/relay-library-window-build-20261108/dist-final/`.
Its original interactive profile, workspace and icon are preserved; a SQLite
backup and original launcher were saved before deployment. The application was
reopened; its original Qwen3.8-27B-NVFP4 restored at port 8000 with 32k context,
returned HTTP 200 health, and answered “Relay ready” in a real inference request.
Launch-to-successful-check was 286.410 seconds (a polling/check interval, not an
exact model-load measurement). The app and model are left running. Proof:
`tests/.tmp/linux-library-window-evidence/library-deployment.json`.

Native Windows ARM64, other Linux compositors and arbitrary model architecture
support are not claimed by this test. Public 2.5.0 assets have not been replaced
by this new preview checkpoint.
