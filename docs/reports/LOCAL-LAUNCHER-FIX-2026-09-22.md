# Windows local launcher visibility

The actual `Start-Local-Fix.cmd` path started the server and Electron but left
the native main window hidden. `scripts/start-local-fix.mjs` passed
`windowsHide: true` to the GUI child. On this host, that startup flag suppressed
the first native show even though `ready-to-show` called `BrowserWindow.show()`.
The second-instance handler also ignored hidden windows, so launching again did
not recover the application.

The launcher now permits the requested GUI child to display its window. Electron
tracks its main application window and explicitly restores, shows and focuses it
on a second launch. Deliberately hidden renderer/verification windows are never
selected for that recovery. Background helper processes remain unchanged.

The already-running user's main window was identified by its exact executable,
PID, native window handle and RTX SPARK AI title, then shown without restarting
the app or its model. No user process was terminated.

## Actual launch verification

`node scripts/ui-local-launcher.mjs` invokes the real `.cmd → Node → Electron`
chain with an isolated empty profile and disabled model/network discovery. It
does not replace `main.js`, `BrowserWindow.show()`, routes or providers. Native
Win32 enumeration measures visibility and window geometry.

- Before the fix: server started, main window existed at 1180×820 but remained
  invisible after 20 seconds. Expected failing proof:
  `tests/.tmp/local-launcher-1790062607349/proof.json`.
- After the fix: the main window was natively visible and not minimized.
- The test then hid only its own window and invoked the same `.cmd` again.
  The original PID and HWND became visible; the second launcher exited 0.
- Closing only the test-owned window exited the first launcher 0. The user's
  existing application, profile, model and clipboard were not touched by the test.
  Passing proof: `tests/.tmp/local-launcher-1790062746499/proof.json`.
- Syntax checks for the launcher, Electron main and native test passed.

Previous `--check` validation only established that build files existed. Earlier
UI checks launched Electron directly and therefore did not verify this exact
launcher path. The new test covers that gap.

No installer or Next rebuild is necessary: the local launcher and Electron main
are loaded directly on the next start. Use this worktree's `Start-Local-Fix.cmd`.
