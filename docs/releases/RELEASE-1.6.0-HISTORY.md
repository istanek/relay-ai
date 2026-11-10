# RTX SPARK AI 1.6.0 — earlier changes on main

This companion covers notable changes already on `main` between `v1.5.0` and
`1813322`, before the final 1.6.0 work. Read [RELEASE-1.6.0.md](RELEASE-1.6.0.md)
for the subsequent streaming-speech, advisory Jev, source-check and interface
changes, and for release validation. Commit references below identify the local
history used for this account; historical measurements are not new release tests.

## Dictation and speech providers

- **Local dictation:** Settings > Voice installs whisper.cpp and a multilingual
  base, small or large-v3-turbo model into the application profile, with verified
  downloads and an optional CUDA build. Recording adds text to the existing draft.
  The microphone control shows elapsed time and input level; Escape discards a
  recording. The shortcuts are **C outside text fields** and **Ctrl+Shift+M**,
  including while typing. F4 was an intermediate binding, superseded before release.
- **Pause detection:** optional automatic stopping follows a pause after speech.
  Installed Silero VAD helps whisper.cpp filter non-speech audio. Transcription
  recordings are temporary and deleted after processing; the app's microphone
  permission does not grant camera access.
- **Read aloud:** replies gained manual playback and an optional automatic mode,
  off by default. The final provider choices are OpenAI, ElevenLabs, Windows speech,
  or a configured local program. The briefly added managed Piper installer was
  removed; Piper can still be supplied through the local-program option. Cloud
  providers receive the spoken text and may charge for it. Their keys use the
  existing profile secret storage and are not returned to the browser.
- **Voice settings:** each provider retains its own model, voice and address.
  OpenAI's voice dropdown follows the selected model immediately, and incompatible
  model/voice pairs are rejected for its official service. ElevenLabs voices come
  from the account. Test saves the current form first; provider failures show a
  short message. Local-program argument lists can be edited before they form valid
  JSON, and programs that consume text on standard input are supported.

Sources: `24b7da3`, `432d0bb`, `273669b`, `bb78504`, `e7ea847`, `0ccd665`,
`2d13543`, `2a7e0cd`, `080a31c`, `03ffec5`, `64aac0a`.
The synthetic Czech transcription comparisons recorded in this history are small
local experiments, not a guarantee of accuracy with a person's microphone or room.

## Local model monitoring and engine updates

The scheduler probes the local model server about every 30 seconds, including when
Settings is closed. A scheduled task targeting that server waits when a recent
probe confirms it is down; the pending occurrence is retained. Missing or stale
probe data alone does not declare the server unavailable.

Diagnostics gained the managed engine's installed build, installation age and
available newer build. The background update check skips profiles without a managed
engine. Installing an update cleans up superseded managed runtime directories,
while preserving a build whose executable is in use. This is monitoring and
cleanup around an explicit install, not automatic replacement of a running engine.
Sources: `51fd074`, `a52c629`, `4a03c2f`.

## Transcript, memory and interface

Finished turns retain an expandable step summary directly below the answer, so
tool activity remains accessible after the run ends. Deleting a chat that produced
saved memories lists its linked notes and offers to forget those too, including
notes from its delegated chats. Keeping those memories remains the default.

Flagged answers gained persistent presentation instead of disappearing during a
Jev repair. The later 1.6.0 work then removed automatic semantic repair altogether.
Hover-only details moved onto the relevant controls or expanded panels, including
review explanations and attachment-save failures. Voice controls also received
theme styling and corrected keyboard focus. Sources: `552e565`, `080a31c`, `1813322`.

## Regression checks and their limits

UI scripts now reject builds older than the application source. Fixtures isolate
model folders and built-in MCP services, wait for asynchronous navigation and
updates, and test the current locations of model selection, task creation and
review controls. Temporary-directory cleanup retries Windows locks without
replacing a successful assertion result with a cleanup failure.

These include repairs to obsolete or racy tests; they should not all be counted as
product fixes. The historical report of 46/49 UI checks is a checkpoint with its
own exclusions, not the final 1.6.0 validation result. Sources: `f2d24ee`, `270a183`,
`f8f727a`, `b54ff89`, `af0ff16`, `b33c2ac`, `6c9e1f5`.
