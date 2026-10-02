---
name: agent-browser
description: >
  Interact with websites using the installed agent-browser CLI and Chrome:
  read rendered pages, click controls, fill forms, and test web flows. Use only
  when the user asks for agent-browser or their installed Chrome; the app's
  built-in browser tool covers viewing, testing and clicking pages. Ordinary
  web searches and static page reads can use the harness's existing web tools.
---

# Agent browser in Spark

In the RTX SPARK AI desktop app the built-in `browser` tool opens workspace
pages, localhost apps and websites on the app's own Chromium and reports console
errors, failed requests and screenshots, with no CLI or child process. Prefer
it; use this skill only when the user asks for agent-browser or their installed
Chrome.

Use `run_command` to locate and invoke the user's installed CLI. It is an optional
external dependency, not part of the Spark installer. On Windows, check PATH first
and then the existing per-user managed runtime if present:

```powershell
$browser = (Get-Command agent-browser -ErrorAction SilentlyContinue).Source
if (!$browser) { $browser = Join-Path $env:LOCALAPPDATA 'hermes/node/agent-browser.cmd' }
if (!(Test-Path -LiteralPath $browser)) { throw 'agent-browser is not installed; report the missing dependency.' }
& $browser --version
& $browser skills get core
```

Read that version-matched core workflow before browser actions. Load other
workflows through `skills get <name>` only if the task needs them. This is the
installed browser tool, not a request to install another package or skill.
On macOS use `command -v agent-browser`, then invoke that executable's `--version`
and `skills get core`. Do not reuse Windows paths on another system.

## Local compatibility

- Developer validation: agent-browser 0.38.1, official Windows x64 executable,
  running under Windows ARM64 emulation. Its CMD/PowerShell launchers invoke the
  Rust executable directly, so browser operation does not depend on Node's version.
- Chrome was available at `C:/Program Files/Google/Chrome/Application/chrome.exe`
  on the validation host. Check the actual user's installation before passing
  `--executable-path`; do not assume that path or a browser exists on every machine.
- The old 0.27.0 launcher incorrectly selected a nonexistent Windows ARM64 build.
  Do not recreate an ARM64 stub or reinstall an unpinned older package to fix it.
  Future npm upgrades must check package engine requirements and verify the
  resulting version and executable. The current npm package requires Node >=24.

## Task sessions

Choose a unique session name such as `spark-<short-task-id>` and pass the same
`--session` value to each command for that task. Launch a fresh browser session;
use `--profile <new-directory>` when the task needs persistent browser state.
On the first launch, `--args about:blank` starts from a blank page before opening
the requested URL. Keep the normal Windows USERPROFILE/APPDATA/LOCALAPPDATA
environment; isolate browser state with `--profile`, not by changing those OS paths.
Existing personal Chrome profiles, authentication state and `--auto-connect`
are separate choices that require the user's request to use that browser state.

Read a snapshot, act on the relevant current element, then inspect the resulting
page state. Element references may change after navigation. Verify results using
the page title, DOM text or a fresh snapshot; a successful process exit alone
does not establish that the requested website action succeeded.

Prefer headless operation unless the user needs a visible browser. Close only
this task's session with `--session <name> close`, not `close --all`. Browser
actions retain the harness's normal approval policy and the user's task scope.
Do not use the CLI's separate `chat` command: the harness already provides the
model and must retain the tool evidence.

For visual checks of Spark's Electron application, use its own
`webContents.capturePage()` as required by project instructions; never capture
the user's desktop.

## Source

Adapted from the [official discovery skill](https://github.com/vercel-labs/agent-browser/blob/v0.38.1/skills/agent-browser/SKILL.md)
and [Windows launcher](https://github.com/vercel-labs/agent-browser/blob/v0.38.1/scripts/postinstall.js).
Claude-specific scoped `allowed-tools` declarations were replaced with the
harness's existing `run_command` and application approval behavior.
