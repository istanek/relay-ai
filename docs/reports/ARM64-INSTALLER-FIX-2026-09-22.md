# Windows ARM64 installer failure in 1.0.4

The published ARM64 installer could finish and create a shortcut while leaving
`RTX SPARK AI.exe` and eight DLLs missing. This was reproduced on native Windows
ARM64 on 2026-09-22. The installer SHA-256 matched the published value:
`732ff86be9eb731318a437375b45a217949b8bc5d3856705b1a82fe003878a8d`.

## Cause and local recovery

The embedded `app-arm64.7z` uses the newer ARM64 executable compression filter.
Modern 7-Zip reads it, but the bundled NSIS decoder cannot extract those entries.
Comparing all 17,509 payload files with the installed directory found exactly
nine missing files and zero modified files. An older independent 7-Zip decoder
reported `Unsupported Method` for those same nine files. The actual NSIS plugin
also produced an incomplete extraction with exactly the same missing files.
The plugin from the installer matches the cached release plugin byte for byte.

Only the nine missing application binaries were restored from the verified
installer using a compatible decoder, and their hashes were checked. No existing
files, application profile, credentials, chats or model weights were replaced.
The repaired installed application opens through its original Start Menu shortcut.

A copy of the repaired package passed `scripts/ui-packaged.mjs` on native ARM64
with an isolated empty profile: protected HTTP, native Google encryption bridge,
PDF rendering, DOCX/text imports and mock chat. Its own-window capture was
inspected. This does not certify the published installer or real model quality.

## Packaging correction and validation

Windows releases now explicitly select the legacy-compatible BCJ compression
filter. This affects archive compression, not the architecture of the executable.
The release pipeline also runs a registry-free extraction probe using the actual
NSIS plugin before building the final installer and compares every output file
against the unpacked application, including Electron binaries outside `app/`.
Missing, changed or extra files, and a failed/timed-out probe, block packaging.

The two focused extraction regressions and two existing release tests pass.
A real compression/extraction test using the ARM64 application EXE and ffmpeg
DLL passed byte-for-byte with the pinned filter and actual NSIS decoder.
The original incompatible probe left nine missing files and did not terminate
normally; the timeout rejected it. Its extracted files were compared separately.
The original release audit checked unpacked architecture/manifests and outer
archive integrity; those checks alone did not prove NSIS extraction worked.

The local packaging correction is not a republished release. The existing
`v1.0.4` tag and GitLab downloads remain unchanged. A full corrected installer
has not been built or installed in this fix. Publish corrected installers under
a new version after validating the full extraction and installation path.
