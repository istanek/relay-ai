# Release procedure

Run `npm ci`, `npm run lint`, `npm test`, `npm run typecheck`, then the platform's `dist` command
from the README. Do not package a copied developer profile or distribute the entire
working directory. The checked release staging pipeline includes only runtime files.
Do not remove the private-data/credential audit to make a build pass.

After changing the version or its release notes, run
`node scripts/bundle-feature-guide.mjs` before testing/building. This updates the
notes embedded in Settings > About; the feature-guide tests enforce that they match.

`scripts/release.mjs` creates separate architecture-specific artifacts and verifies
the native canvas/sharp dependencies against `package-lock.json` integrity values.
Windows x64 and ARM64 can both be packaged on a Windows host. macOS DMG/ZIP builds
must run on macOS; they cannot be produced by this project's electron-builder on
Windows. Native macOS testing remains necessary even when Windows tests pass.

The Windows test release disables code signing explicitly but preserves executable
icons/version metadata. Mac previews use ad-hoc signing, including for Apple Silicon,
without notarization. This avoids depending on a developer's signing certificate
or Windows symlink privileges. Production signing and Apple notarization should be
configured separately with CI secrets, never checked into the repository. Signing
is not implied by a successful package build.

## GitLab CI

The pipeline has one automatic job and manual packaging jobs; none invokes paid
inference. `verify` runs `npm test` and `npm run typecheck` on every branch push
and merge request on a Windows runner with Node.js 22.13+ (the suite needs
PowerShell and Job Objects; Electron's binary is not downloaded). The packaging
jobs sit in the following stage, so they can be played only after `verify`
passed; without a Windows runner every branch pipeline waits. Register or
assign Windows and macOS runners with Node.js, npm and Git available. macOS also
needs its normal Apple build tools. Set `WINDOWS_RUNNER_TAG`/`MACOS_RUNNER_TAG` to
the actual runner tags. The default placeholders are `windows` and `macos`.
No runner is provisioned by committing the pipeline.

Each job stores its installer/ZIP, SHA-256 checksums and payload manifest as job
artifacts. Keep installers out of Git history; publish them using GitLab package
storage/release assets. Compare checksums after copying or uploading files. Mark
which host architectures were tested natively versus under emulation.

## Before sharing

Windows packaging pins a legacy-compatible 7-Zip filter and tests the actual
NSIS decoder before compiling the installer. The registry-free probe extracts
into an isolated folder and compares every file with the unpacked application,
including the EXE and DLLs outside `resources/app`. Do not bypass this check:
modern 7-Zip archive integrity alone missed the
[1.0.4 ARM64 extraction failure](ARM64-INSTALLER-FIX-2026-09-22.md).

- Confirm the payload audit, regression tests and packaged-app smoke pass.
- Verify first launch with empty, isolated configuration and a fresh database.
- Verify the target native binary architecture and canvas/PDF dependency loading.
- Keep the tester guide next to the download, including unsigned-build limitations.
- Never claim an unbuilt or untested macOS artifact is ready.

Official references: [electron-builder v26 Windows options](https://www.electron.build/v26/docs/win/)
and [multi-platform builds](https://www.electron.build/v26/docs/features/multi-platform-build/).
