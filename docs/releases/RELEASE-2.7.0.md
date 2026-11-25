# Relay AI 2.7.0

This release follows the live test of 2.6.0. A browser check can now press the keys a keyboard user moves through a
page with, the agent's tool for correcting checks is simpler and smaller, and a request that a broken connection
cut off says so. Underneath, the rules of the harness are each defined once: every tool's permissions in one table,
how a run ends in one place, and every limit of a task contract beside the rule that enforces it.

## Checks and runs

- **Checks press the navigation keys.** A browser check's `press` step takes the arrow keys, Home, End, PageUp and
  PageDown, besides Escape, Enter, Tab, Shift+Tab and Space. A slider, a radio group, a list or a game can now be
  checked the way a keyboard user works it; before, the agent had to add other controls to the page to test them.
  A check still cannot type characters (that is `fill`) or press a shortcut with Ctrl, Alt or Meta. `fill` types
  into a text or number field, and the description of a check's steps now says that a slider moves with focus and
  press: in a test of this release, a model filled a slider and had to correct two checks.
- **A reload alone does not prove a behavior.** A check whose only step reloads the page reads what the page shows
  when it opens, so it no longer proves that something works; after a click or a key press, a reload still shows
  that the result stays. In a test of this release, "Total: 100", written in the page's HTML, covered "raising one
  slider lowers the others", and the run completed without a check that one slider lowered another.
- **One list for correcting checks.** The agent's `revise_checks` tool takes one list: each item is either a new
  check for a requirement, or a replacement for a wrong check with the reason. The tool's description is shorter, so
  every request of a coordinator is about 520 tokens smaller, which matters most for local models with small
  context windows.
- **A call saved in part says so.** When the agent sends several checks and one is refused, the answer opens with
  "Saved in part" and asks for the refused change again; before, it read "Saved" and named the verification as the
  next step. A check sent as the second replacement of one wrong check is told both ways on: correct the first
  replacement, or add the check to the requirement. In a test of this release, the check that read a second slider
  was refused this way, and the run completed with "raising one lowers the others" covered only by the slider the
  keys moved.
- **"Request did not arrive".** When the model's server receives only part of a request twice in a row, as a VPN or
  an unstable network can cause, the chat says that the connection broke off while the request was being sent and
  that Continue sends it again. Before, it read like an error of the model.
- **Running out of time while a tool runs.** A run whose time reserve is reached while its tools run now ends the
  same way as one whose reserve is reached between two rounds: with a closing answer and, unless the work is
  verified, the status "budget exhausted". A coding worker's batch could end "Review needed" in the first case and
  "budget exhausted" in the second.

## Linux

- The vLLM context-size selector of the Linux ARM64 build of 2.6.0 (presets from 8k to 256k, or a custom size) is
  part of the release source from this version on.

## For developers

- **Tool registry.** `lib/tools/toolRegistry.ts` has one entry per tool with its answer to every rule: approval,
  worker roles, the coding coordinator, computer access, outside text, running code, taking a turn back, and its
  execution policy. A property an entry leaves out, and every property of a name without an entry, has the most
  restrictive value; before, two hand-kept lists let a forgotten tool through. Hand-written lists of tool names fell
  from 50 to 12.
- **How a run ends.** `closeRun`, `closeForLimit` and `endRun` in `lib/agent/runLoopState.ts` replace about twenty-five
  places that set a run's ending by hand, and the room left for another round is asked one of two named ways.
- **`executeTool` in steps.** The function that runs a tool call is 48 lines instead of 605: arguments, admission,
  the tools outside the operation journal, approval, then the tool's own work.
- **Limits defined once.** `CONTRACT_LIMITS`, `CHECK_LIMITS` and `BROWSER_LIMITS` are defined where they are
  enforced, and the contract tools' schemas read them; the schemas a model reads are byte for byte unchanged.
- The architecture metric for broken documentation links counts only files of the repository, so it measures the
  same on every checkout.

## Models and platforms

Model quality still matters: these rules make the outcome of a run honest, they do not make every model able to
finish every long task. Spectre observes runs and records stalls; it does not restart or replay work.

This release provides Windows installers for x64 (Intel/AMD) and ARM64. The ARM64 installer is cross-built and
checked for its architecture on the x64 build machine; running it on a Windows ARM computer remains the test that
counts. macOS and Linux ARM64 packages are built separately and are added to the release once they have been
checked on their own platforms; until then the latest packages for those platforms are 2.6.0. Windows installers
are unsigned.

Added after publication, as the GitHub release records: the macOS Apple Silicon package on 2026-11-20, built from the
unchanged `v2.7.0` source. It has its checksums among the release's assets.

## Installation and feedback

Close Relay AI, choose x64 for Intel/AMD Windows or ARM64 for Windows on ARM, and keep the existing installation
folder. The installer does not remove the application profile, chats, bot settings or workspace. Verify **2.7.0**
in Settings > About after launching.

Use the [tester guide](TESTING-2.7.0.md). When reporting a failure, include the full exported run record from Run
details, the model and provider of each bot, the Windows architecture and the expected versus actual result.
