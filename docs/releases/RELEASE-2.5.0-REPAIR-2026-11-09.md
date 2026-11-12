# Relay AI 2.5.0 — repair update, 9 November 2026

This updates the 2.5.0 packages without changing the version number. The existing
release tag remains unchanged. This repair also adds validated macOS ARM64
packages for Apple Silicon. Package manifests identify the
source commit, build and SHA-256 hashes of each replacement.

## Task continuation and local coding

- Follow-up work retains the user's original instructions and later corrections
  across compaction and delegation. Earlier assistant proposals are not promoted
  to user instructions. Large source attachments remain available through exact
  history recall without being duplicated in the instruction reminder.
- The retained context stays stable between ordinary tool steps. Its actual
  size and the tool catalog are included in the model's output budget.
- A coding worker can recover a stalled implementation and return its evidence
  to the orchestrator. Passing a build or finding a file does not by itself
  establish that the requested behavior works.
- Local development servers use managed background commands. The owning worker
  verifies and stops them; Relay records command cleanup. Recognizable attempts
  to create OS scheduled tasks or services require individual approval, including
  in Auto mode. This check is not a sandbox for arbitrary executable code.
- Preview launch verifies the expected build and a visible application window.

## Linux local models

- Advanced accepts a compatible C/C++ compiler pair for vLLM without changing
  the system compiler. CUDA's compatibility checks remain enabled.
- Model startup shows actual loading and compilation progress. Bounded server
  logs and the last failure remain available after restarting Relay.
- The Nemotron 3.5 Lightning 30B A3B NVFP4 library entry supplies its tool and
  reasoning parsers. Existing entries with empty parser settings offer a repair
  action that preserves explicit values.
- The Linux app continues to use the persistent encrypted profile, including
  saved connections, and its desktop window controls.

The Omarchy investigation found an installed-toolchain incompatibility: CUDA
13.2 rejected GCC 16, and Clang 20 alone still selected incompatible GCC 16 C++
headers. The complete compiler and CUDA library setup is specific to that host;
an app update does not install or replace CUDA, Python, vLLM or a system compiler.

## Verification and limits

Final package identities and native validation are recorded with the release
artifacts. Unit/regression checks, actual desktop checks and actual model runs
are separate evidence. A successful bounded model run does not establish an
hour-long reliability result or guarantee success on every project.

The final runtime commit is `25d0930d6c21ce094a07be136755770dba132c3e`.
Windows build `vViY7qi-qstsX_oVaIbqJ` and Linux ARM64 build
`PQ8nhlDTmgG5oOL-A1ZaE` passed their documented package gates. The complete
regression suite passed 3,397 tests with zero failures and seven skips. The
actual final Windows x64 Qwen coding test completed in 319.190 seconds with
four public and five independent HTTP checks; the Linux AppImage loaded
Nemotron in 360.065 seconds and passed real text, tool, UI Stop and restart
checks. See [the complete measured report](../reports/REPAIR-VALIDATION-2026-11-09.md)
for preserved failures, exact scope and evidence.

macOS ARM64 build `y-RsKMCdXV9ydp7Soc2nk` passed actual UI/native modules,
Keychain persistence across restart, an eight-check real-model coding task and
Stop followed by a successful new task. Qwen inference ran on the Windows host
over a loopback SSH tunnel. DMG/ZIP contents, ARM64 binaries and ad-hoc signatures
were checked; the packages are not notarized by Apple. These are bounded
platform tests, not an endurance result or native Mac GPU benchmark.

Windows ARM64 native execution is deferred to the user's ARM machine. Linux x64
and macOS Intel are not built/tested in this update. StavSpis has no configured
Supabase project, so real backend upload, download and archive behavior remains
unverified; source/build checks are not presented as that verification.

## Also in this release

- **Downloads.** The replacement packages are published on the project's GitLab release and on the
  [GitHub release](https://github.com/istanek/relay-ai/releases/tag/v2.5.0) of tag `v2.5.0`: Windows ARM64 and x64
  installers with checksums and payload manifests, the Linux ARM64 AppImage and tar.gz, and the macOS ARM64 DMG and
  ZIP. They still report 2.5.0; installing the dated replacement is what delivers the repairs.
- **Source.** The automatic source archive of the unchanged `v2.5.0` tag predates the repairs. The repaired source
  is the runtime commit named above, or current `main`.
- **macOS.** The earlier macOS 2.4.0 release stays available separately and does not contain these repairs. Saving
  encrypted keys needs the normal macOS Keychain permission.
- **Linux.** Local models on Linux includes Hugging Face search and download. Advanced also takes the CUDA
  location, and the package carries the Relay desktop icon.
- **Windows coding test.** The final Windows coding test ran Spark → Mia → Spark without a Continue click and
  covered the repair, the HTTP checks and the cleanup of the development server.
