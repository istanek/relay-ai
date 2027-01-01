# Release procedure

A release is built from a committed tree in a stage of its own, and no installer is
packaged until everything is green on that commit and on the stage's build (below).
Do not package a copied developer profile or distribute the entire working
directory. The checked release staging pipeline includes only runtime files. Do not
remove the private-data/credential audit to make a build pass.

Release notes live in `docs/releases/RELEASE-<version>.md`, next to the version's tester guide
(`docs/releases/TESTING-<version>.md`); validation reports go to `docs/reports/`.
After changing `docs/FEATURES.md`, the version or its release notes, run
`node scripts/bundle-feature-guide.mjs` before testing or building. It writes the
feature guide and this version's notes into `lib/client/featureGuide.ts`, which
Settings > About shows; `tests/feature-guide.test.mjs` fails when they differ.
Re-run it after the *last* edit to the notes, or About shows text that differs from
the tag. Results that should not ship belong in a file the bundler does not read. Line
endings do not count as a change: the bundler and the test read both documents as
LF, and `.gitattributes` checks text out as LF (batch files as CRLF).

## From a commit to dist/<version>

The stage makes a release reproducible by anyone, and every installer names its
commit. For a release:

1. Commit everything. On that commit `npm test`, `npm run typecheck`,
   `npm run lint`, `npm run test:harness` and the native verifier
   (`node scripts/native-browser-scenarios.mjs`) pass. Then
   `node scripts/prepare-release-stage.mjs`. It copies the
   tracked files into a fresh `.release/relay-ai-<version>-build`, hard-links
   `node_modules`, isolates the Next tracing root and writes `release-source.json`
   (commit, file hashes). It refuses uncommitted runtime changes; a preview of
   work in progress uses `--name=<stage> --allow-dirty`.
2. In the stage, build without installers: `node scripts/release.mjs --win
   --arch=x64 --dir` writes the build `.next-release` and the unpacked program
   `dist/win-unpacked`. The build ends by reading the built server for a name
   that nothing binds (`scripts/check-built-references.mjs`, run by `bundle.mjs`): 2.9.0 and 3.0.0
   shipped one, a call that had lost its import in the build while the source was
   right. A build with one gets no stamp, so nothing is packaged from it. On that
   build the whole UI suite passes
   (`node scripts/ui-checks.mjs --build-dir=.next-release`), and so do the (s)
   checks that take a release stage ([../scripts/README.md](../scripts/README.md);
   each one's header gives its command). Then the smoke test of the unpacked
   program passes: `node --experimental-strip-types --import ./tests/register.mjs
   scripts/ui-packaged.mjs "dist/win-unpacked/Relay AI.exe"`, with
   `SPARK_PLAYWRIGHT_MODULE` naming the stage's `node_modules/playwright/index.mjs`.
   A failure here is fixed in a new commit and checked on a new stage.
3. Only then the installers, in the stage: `npm run dist -- --skip-build`, which
   packages the build the checks ran on, then
   `node scripts/audit-release-architecture.mjs`. `scripts/release.mjs` writes
   `.next-release/relay-build.json` (version, commit, source digest, BUILD_ID) after
   building, and puts commit, BUILD_ID and whether the tree was dirty into every
   `manifest-*.json`.
4. In the checkout: `node scripts/deliver-release.mjs`. It copies the installers to
   `dist/<version>` only when every manifest names the stage's commit, BUILD_ID and
   source digest and says the build was not dirty (a stage edited after it was
   prepared is refused), the checksums match and the architecture audit passed,
   and never overwrites.
5. `node scripts/publish-gitlab-release.mjs` publishes `dist/<version>`, and only
   while it holds the files step 4's `.release/release-<version>-delivery-proof.json`
   lists, byte for byte; `dist/` itself is what a checkout's own `npm run dist`
   leaves. It refuses installers whose manifests name a commit other than the tag's,
   or a dirty tree, and downloads every upload again to compare its SHA-256.
   `SPARK_RELEASE_OUT=<folder>` publishes another folder, which no proof covers.

`--skip-build` repackages an existing `.next-release` only when its stamp matches:
same version, same BUILD_ID, and the same runtime sources (`app`, `lib`, `electron`,
`extensions`, `public`, `build`, the root config files and the scripts that build
and package the installer, such as `release.mjs`, `bundle.mjs` and the Fixer's
`portable-*.ps1`, compared by content, so a docs-only commit does not force a
rebuild). The same list decides whether a tree is dirty. A build without a stamp is
refused.

`scripts/release.mjs` creates separate architecture-specific artifacts and verifies
the native canvas/sharp dependencies against `package-lock.json` integrity values.
The Fixer export uses the same scene helper list as the Windows installer.
Each helper must match the path and SHA-256 recorded during staging. Missing,
modified or additional files in the standalone skills directory stop packaging.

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
branch, merge-request and tag pipelines. It runs by itself once a runner is
registered and the CI/CD variable `WINDOWS_RUNNER_READY` is `true`, and is a manual
job before that. Duplicate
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

## GitHub Actions: the macOS release

The manual **Build macOS release** GitHub Actions workflow checks the requested
package version and builds the selected commit on native Apple Silicon and Intel
hosts. Each job runs the unit suite, lint, type checks, packaging audits, signature
and executable-architecture checks, and isolated desktop regressions. Its artifacts
include DMG/ZIP files, SHA-256 checksums, payload manifests and the repository README.
The workflow does not publish a release. Verify both jobs and both source manifests
before publishing a separate `v<version>-macos` GitHub release. Its tag must resolve
to the same commit as the Windows `v<version>` tag; attach the identical README.

## Before sharing

Windows packaging pins a legacy-compatible 7-Zip filter and tests the actual
NSIS decoder before compiling the installer. The registry-free probe extracts
into an isolated folder and compares every file with the unpacked application,
including the EXE and DLLs outside `resources/app`. Do not bypass this check:
modern 7-Zip archive integrity alone missed the
[1.0.4 ARM64 extraction failure](reports/ARM64-INSTALLER-FIX-2026-09-22.md).

- Confirm the payload audit passed (the tests, UI checks and smoke test are steps 1
  and 2 above).
- Verify first launch with empty, isolated configuration and a fresh database.
- Verify the target native binary architecture and canvas/PDF dependency loading.
- Keep the tester guide next to the download, including unsigned-build limitations.
- Never claim an unbuilt or untested macOS artifact is ready.

Official references: [electron-builder v26 Windows options](https://www.electron.build/v26/docs/win/)
and [multi-platform builds](https://www.electron.build/v26/docs/features/multi-platform-build/).
