# Desktop validation — 1.0.4-rc.1

Executed on Windows x64 on 2026-09-22 against the final `.next-release` build.
All application instances used isolated profiles and hidden test-owned windows.
No installed application profile was changed. Screenshots use the test app's
`webContents.capturePage`, never a desktop capture.

| Scenario | Result | Evidence |
| --- | --- | --- |
| Actual Electron/main + Next HTTP perimeter | PASS: unauthenticated app/API reads and mutations rejected; wrong token 401, wrong Host/Origin 403; authorized create/read/delete and multipart upload work; isolated session denied; session header removed off-origin. | `tests/.tmp/native-http-perimeter-1790030129572/proof.json` |
| Native isolated HTML verifier | PASS: valid canvas/selectors, actual script error, blocked local network requests, timeout, cancellation, workspace boundary, destroyed verification windows. This verifies runtime/syntax/selectors, not functional user controls. | Same perimeter proof |
| Actual local UI, genuine earlier model history | PASS: review of the actual generated `visualizer.html` (7,839 characters), delete a conversation containing a real model-produced plan, no residual plan/activity/preview/turns, source history database hash unchanged. No new model call was made by this test. | `tests/.tmp/real-local-ui-1790030216164/proof.json` |
| Composer handler and actual upload API | PASS: synthetic `ClipboardEvent` with a generated fixture PNG reaches the real upload API; unsent draft preserved; text-only paste handler does not prevent default. | Same local UI proof |
| Native existing OS clipboard image → `webContents.paste` | **SKIPPED**: read-only MIME check found no current image. The clipboard was not written or replaced. Neither native image paste nor physical Ctrl+V is established by the synthetic event test. | Same local UI proof, `nativeClipboardPaste` |
| Bot settings Save at 800×480 logical pixels | PASS: Save stays inside the window while the body scrolls, actual API save succeeds. | Same local UI proof, `actual-small-save-footer.png` |
| About and configuration transfer | PASS: About shows exactly `1.0.4-rc.1`; keyboard file chooser, actual export download, invalid JSON recovery, explicitly confirmed copy import, imported tasks paused, narrow layout with long filename. Metadata comes from a local fixture provider; no model inference. | `tests/.tmp/ui-settings-transfer/proof.json` |
| Final unpacked Windows x64 package | PASS: actual packaged `1.0.4-rc.1`, copied outside checkout; fresh profile, unauthorized HTTP denied, native encrypted Google vault and private bridge, real PDF rasterization, DOCX/text upload, chat with an explicitly isolated mock provider. No Google sign-in or external inference. | `tests/.tmp/ui-packaged/x64-proof.json`, `x64.png` |

The Save footer, clean post-delete chat, About version, narrow transfer and packaged chat
screenshots were visually inspected. At 150% display scale, an 800×480 logical
window produces a 1200×720 image; the test asserts the logical viewport bounds.

The native clipboard preflight uses asynchronous `clipboard.has()` supported by
Electron 44. It checks availability only and never reads/logs clipboard payloads
when no image is present. Clipboard writes and physical keyboard paste are not
used by these tests.

The separate Windows command lifetime checks and architecture limitations are
recorded in [COMMAND-LIFETIME.md](../COMMAND-LIFETIME.md). This desktop run does not
establish native ARM64 compatibility, paid image generation, or live Google
access; those require their own evidence.
