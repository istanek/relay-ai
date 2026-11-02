# Team repair: validation and boundaries

Date: 3 November 2026. Source baseline: `e2f71bb` plus the local incident fixes.
This record separates production-function regressions, a recorded-run UI replay,
native browser behavior, and actual multi-model execution. It does not certify
multi-hour reliability or native ARM64/macOS compatibility.

## Scope

The reported failure is exported root `mvzukv63s1dyiv` in `run2.json`:
Einstein reviewed the original site, Mia implemented a copy, and Spark then got
stuck trying controls in a closed cart and repeating productive scrolls. A second
Einstein consultation also inherited a forbidden parent verification obligation.
Team rendered the two assignments as two bots.

The local changes group assignments by bot ID without erasing their individual
results; fix native closed-panel geometry; compare actual scroll progress;
keep distinct control observations and consultation receipts through compaction;
separate read-only consultation completion from parent artifact acceptance;
remove the hidden eight-round/300-second consultation caps; and require an
explicit consultation recipient in the public tool schema.

The last change was discovered by the real test, not inferred from a mock: a
model omitted `bot_id`, and the previous default ran the consultation as Spark.
An omitted or empty recipient now fails argument validation before any worker
is created. Explicit intentional self-consultation remains supported. A valid
but wrong explicit recipient is still a model/task-quality failure, so the real
test checks the participant's identity separately.

## Focused regressions

- 230/230 tests passed across run dispatch/completion, context/recovery/evidence,
  team/coding orchestration, browser tools and verification before the final
  consultation changes. Log: `tests/.tmp/team-repair-regressions.log`.
- 41/41 delegation and related regressions passed after removing the hidden
  consultation caps: `tests/.tmp/team-repair-v2-delegation.log`.
- 52/52 focused delegation, autonomy, image and model-reasoning tests passed after
  requiring the recipient. This overlaps the previous suites; these counts must
  not be added as distinct tests.
- TypeScript, browser JavaScript checks and the production preview build passed.

`tests/delegation-budget.test.mjs` uses a deterministic loopback model fixture
with real tool dispatch. It covers more than eight turns, configured finite
limits, Stop during an open stream, and rejection of a true no-progress loop.
Those tests are not evidence of a remote model completing the user's task.

## Real native browser

`scripts/native-browser-geometry.mjs` exercised actual Electron on Windows x64:

1. A closed translated fixed drawer excludes its controls; an already-held ref
   is refused with open-panel guidance and works after the drawer opens.
2. Hidden, inert and covered targets remain refused.
3. A scrollable fixed panel still scrolls correctly.
4. Ordinary below-fold controls remain discoverable and usable.
5. A fixed child inside a transformed containing block is not mistaken for a
   viewport-fixed closed panel.

All five passed. Proof:
`tests/.tmp/native-browser-geometry-1793660541192/proof.json`.
The actual user-produced HTML was also copied and tested without modifying its
source: opening the cart made the same `e37` ref work and changed quantity/total
to $69. Proof: `tests/.tmp/native-closed-drawer-1793660513852/proof.json`.

## Actual Team UI replay of the reported run

`scripts/ui-team-assignment-replay.mjs` opened the real Electron app with the
recorded failed family in an isolated profile. This is explicitly a recorded
state replay, not a new model run. It showed one Einstein card containing both
original assignment IDs and their different completed/needs-review results.
Collapse, reload, assignment errors and worker-chat navigation passed.

Proof: `tests/.tmp/team-assignment-replay-1793660854290/proof.json`.
Screenshots were inspected. This used build `CDZDCok7mrEedAR-DOXEs`; the Team
implementation is unchanged in the final preview candidate.

## Real model task attempts

All attempts use the original prompt and HTML captured in the failed run, copied
existing PNG assets, real configured GB300 `glm-5.3-flash` for Spark/Mia and
Ollama Cloud `deepseek-v4.1-flash:1017` for Einstein. Credentials are temporarily
copied to an isolated profile, removed on exit, and never included in the proof.
Original user configuration and source file hashes are checked afterwards.

### Attempt 1: setup mismatch and hidden limit exposed

Root `mvzva4d0krxuaw`, proof
`tests/.tmp/live-team-repair-1793660692961/proof.json`.
The fresh profile lacked the user's selected coding-team configuration, so its
intake path differed from the reported task. The actual Einstein consultation
also hit the hardcoded eight-round cap. The test was stopped through the real
Stop button when the root waited for a handoff approval. This is a failed test,
not a successful repair claim.

### Attempt 2: completed artifact, wrong reviewer

Root `mvzvqrs53fvnwp`, build `naP3ObNtNYs9rujBxUlK5`, proof
`tests/.tmp/live-team-repair-1793661474832/proof.json`.
The corrected setup uses the normal `/api/chat` entrypoint with an explicitly
selected coding team, followed in actual Electron UI. It does not test the
global intake classifier. The harness completed and Mia produced the separate
site, but the model omitted the consultation recipient and the old default
ran Spark instead of Einstein. The participant assertion correctly failed.

An independent real Chrome check of that delivered HTML passed ten main
behavior groups: assets including the CSS hero, CTA, filters, add, quantity
increase/decrease, removal, theme colors, and same-session reload persistence.
No page, console or network errors occurred. It also found a genuine defect:
the empty cart badge displayed `0` initially and stale `2` after removal because
CSS overrode the `hidden` attribute; the empty notice was blank. Its overall
`passed` deliberately remains false. No HTML was edited by the verifier.

Independent proof:
`tests/.tmp/live-team-artifact-independent-1793661474832/proof.json`.
This distinguishes artifact quality from orchestration success and from the
runtime/browser fixes. A database `completed` status alone is insufficient.

### Attempt 3: final candidate

Candidate `.release/relay-team-repair-preview-v3`, build
`kZaWA5HzjuwUR-RA6_FNM`. Root `mvzw0pqjwbx7jh`.

**Actual orchestration and rendered Team assertions passed.** The same prompt
completed in 245.3 seconds, with 48 root model rounds, 52 tool calls and 12
compactions. No provider/route mocks or preseeded run states were used.

- Einstein `mvzw10a2fmemhk` returned a completed usability consultation after
  13 model rounds and two compactions. This also exercises removal of the old
  eight-round cap against the actual remote provider.
- Mia `mvzw2m9j2x3lel` returned a completed implementation handback after 48
  model rounds and six compactions.
- Spark's final executable verification passed 20/20 checks. The parent also
  exercised the live page and returned `[Open the test copy](relay-test/index.html)`.
- Actual Team displayed Spark, Einstein and Mia once each, recorded Done as the
  current stage, and reported no running work. The screenshot was inspected.
- The installed configuration and original user workspace hashes were unchanged;
  temporary copied credentials were removed. No renderer exceptions occurred.

Proof: `tests/.tmp/live-team-repair-1793661939682/proof.json` and the root receipt
in that directory. The entrypoint was explicit coding-team `/api/chat`; this
does not prove global intake routing. The 20/20 executable checks also do not
prove every stateful UI behavior: the independent output check is separate.

The independent real Chrome artifact check also **passed**, with no findings:
initially closed cart; all four images and CSS hero decode; CTA; filters; adding
twice; quantity increase/decrease ($48 → $72 → $48); removal resets the badge and
total and shows the empty message; rendered light theme; same-context reload
preserves light theme and First Draft quantity 2 / $42 while the drawer is
closed; and the demo checkout. There were zero console, page or network errors.
The verifier did not edit the HTML, and its SHA256 stayed unchanged.

Proof: `tests/.tmp/live-team-artifact-independent-1793661939682/proof.json`;
`persistent-light-cart.png` was visually inspected. The prior attempt's empty
badge issue is absent in this independently generated final output. That is an
artifact observation, not a promise that every future generated page is correct.

The actual recorded-result Electron UI delivery replay also **passed**:
`tests/.tmp/live-team-delivery-replay-1793662441499/proof.json`. Clicking the
actual final message's "Open the test copy" button loaded the correct HTML
through HTTP 200, with matching SHA256 and workspace, into Code review. The
separate Open/default-app control was present. No message or link was fabricated;
the replay used the completed test's actual SQLite state and no provider calls.
The native screenshot was visually inspected.

**Delivery UX limitation:** the model called this a clickable preview, but the
first click opens source, not a rendered website. The test did not activate the
OS default-browser action; the independent isolated Chrome test above validates
the actual HTML separately. The earlier replay
`live-team-delivery-replay-1793662388267` failed only while capturing a hidden
window screenshot, after the file assertions passed. It remains preserved;
the final replay uses native `webContents.capturePage` for the hidden window.

This four-minute run is not a multi-hour endurance test.

## Local preview delivery

`scripts/ui-preview-launcher.mjs` actually started the final stage in an isolated
profile. The launcher exited successfully while Relay stayed running; the test
then terminated only its own app process. Log:
`tests/.tmp/team-repair-v3-launcher.log`.

All 13 changed runtime source files matched the staged sources byte for byte:
`tests/.tmp/team-repair-v3-source-match.json`. The two local launchers now select
that build:

- `C:\Claude\Spark_Chat\Spustit-Relay-AI-Aktualni.cmd`
- `C:\Claude\Spark_Chat\sparkai\Spustit-Relay-AI-Nahled.cmd`

The installed executable is not replaced. Close an existing preview before
launching this one. Documentation and test-driver edits after staging do not
change the staged app implementation.

## Architecture audit

The detailed [harness reliability audit](HARNESS-RELIABILITY-AUDIT-2026-11-03.md)
identifies additional open design flaws. They are not declared fixed by this
patch. The highest priorities are typed preflight/dispatch/settlement and Stop
commit boundaries, one progress/recovery policy, separating process lifetime
from workspace write ownership, and authoritative task evidence/state.

The current work produces a local preview, not an installer or remote release.
It does not establish several hours of successful model work or native macOS /
Windows ARM64 execution.
