# Release procedure

Run `npm ci`, `npm run lint`, `npm test`, `npm run typecheck`, then the platform's `dist` command
from the README. Do not package a copied developer profile or distribute the entire
working directory. The checked release staging pipeline includes only runtime files.
Do not remove the private-data/credential audit to make a build pass.

After changing the version or its release notes, run
`node scripts/bundle-feature-guide.mjs` before testing/building. This updates the
notes embedded in Settings > About; the feature-guide tests enforce that they match.
Re-run it after the *last* edit to the notes: the tagged 2.1.0 notes gained a
"Final checks" line after bundling, so About shipped different text from the tag.
Results that should not ship belong in a file the bundler does not read. Line
endings do not count as a change: the bundler and the test read both documents as
LF, and `.gitattributes` checks text out as LF (batch files as CRLF).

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

The pipeline defaults to one native Windows ARM64 runner tagged `windows-arm64`.
`verify` checks host/native-module architecture, lint, tests and TypeScript on
branch, merge-request and tag pipelines. No runner is registered yet, so `verify`
is manual until the CI/CD variable `WINDOWS_RUNNER_READY` is `true`; until then a
pipeline waits for someone to start it instead of staying pending. Duplicate
branch/MR push pipelines are suppressed. Node.js 22.13+ and Windows PowerShell are required; Electron's binary
is not downloaded for verification. See [Windows ARM64 runner setup](WINDOWS-ARM64-RUNNER.md)
for account isolation, prerequisites, registration and the first-run checklist.
No runner or service is provisioned by committing the pipeline.

Manual packaging requires a successful `verify` for the same pipeline. Both
Windows architectures can be built by this one ARM host; x64 is a cross-build
and still needs separate native x64 testing. macOS packaging remains optional
and needs a Mac tagged `macos`, native ARM64 Node by default, and Apple build
tools. Runner tags and expected architectures are CI/CD variables. No job
invokes paid inference or publishes a release automatically.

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
