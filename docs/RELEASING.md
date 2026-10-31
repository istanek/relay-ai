# Release procedure

Run `npm ci`, `npm run lint`, `npm test`, `npm run typecheck`, then the platform's `dist` command
from the README. Do not package a copied developer profile or distribute the entire
working directory. The checked release staging pipeline includes only runtime files.
Do not remove the private-data/credential audit to make a build pass.

Keep development changes synchronized on both GitHub and GitLab. Push the same
tested source and documentation commits to the matching branch on both servers,
including preview fixes, and verify that the two remote branch tips agree.
Synchronizing a feature branch does not imply merging it into `main` or publishing
a new release. Local profiles, secrets and ignored build artifacts remain local.

After changing the version or its release notes, run
`node scripts/bundle-feature-guide.mjs` before testing/building. This updates the
notes embedded in Settings > About; the feature-guide tests enforce that they match.
Re-run it after the *last* edit to the notes: the tagged 2.1.0 notes gained a
"Final checks" line after bundling, so About shipped different text from the tag.
Results that should not ship belong in a file the bundler does not read. Line
endings do not count as a change: the bundler and the test read both documents as
LF, and `.gitattributes` checks text out as LF (batch files as CRLF).

## From a commit to dist/<version>

The release scripts used to live in `.release`, which is gitignored, one copy per
version with this computer's path written in; nobody else could reproduce a
release and no installer named its commit. The versioned flow, for a release:

1. Commit everything, then `node scripts/prepare-release-stage.mjs`. It copies the
   tracked files into a fresh `.release/relay-ai-<version>-build`, hard-links
   `node_modules`, isolates the Next tracing root and writes `release-source.json`
   (commit, file hashes). It refuses uncommitted runtime changes; a preview of
   work in progress uses `--name=<stage> --allow-dirty`.
2. In the stage: `npm run dist`, then `node scripts/audit-release-architecture.mjs`.
   `scripts/release.mjs` writes `.next-release/relay-build.json` (version, commit,
   source digest, BUILD_ID) after building, and puts commit, BUILD_ID and whether
   the tree was dirty into every `manifest-*.json`.
3. In the checkout: `node scripts/deliver-release.mjs`. It copies the installers to
   `dist/<version>` only when every manifest names the stage's commit, BUILD_ID and
   source digest and says the build was not dirty (a stage edited after it was
   prepared is refused), the checksums match and the architecture audit passed,
   and never overwrites.
4. `node scripts/publish-gitlab-release.mjs` publishes `dist/<version>`, and only
   while it holds the files step 3's `.release/release-<version>-delivery-proof.json`
   lists, byte for byte; `dist/` itself is what a checkout's own `npm run dist`
   leaves. It refuses installers whose manifests name a commit other than the tag's,
   or a dirty tree, and downloads every upload again to compare its SHA-256.
   `SPARK_RELEASE_OUT=<folder>` publishes another folder, which no proof covers.

`--skip-build` repackages an existing `.next-release` only when its stamp matches:
same version, same BUILD_ID, and the same runtime sources (`app`, `lib`, `electron`,
`extensions`, `public`, `build`, the root config files and the scripts that build
and package the installer, such as `release.mjs`, `bundle.mjs` and the Fixer's
`portable-*.ps1`, compared by content, so a docs-only commit does not force a
rebuild). The same list decides whether a tree is dirty. A build without a stamp,
such as any made before this, is refused.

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

### Separate macOS release on GitHub

The manual **Build macOS release** GitHub Actions workflow checks the requested
package version and builds the selected commit on native Apple Silicon and Intel
hosts. Each job runs the unit suite, lint, type checks, packaging audits, signature
and executable-architecture checks, and isolated desktop regressions. Its artifacts
include DMG/ZIP files, SHA-256 checksums, payload manifests and the repository README.
The workflow does not publish a release. Verify both jobs and both source manifests
before publishing a separate `v<version>-macos` GitHub release. Its tag must resolve
to the same commit as the Windows `v<version>` tag; attach the identical README.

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
