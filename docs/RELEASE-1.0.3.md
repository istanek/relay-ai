# RTX Spark AI 1.0.3

Windows tester release for research completion, image-aware consultations,
visible delegated chats and confirmed specialist suggestions. Separate unsigned
x64 and ARM64 installers update the existing application and preserve its profile.
Close the application before installing the appropriate architecture.

## Research and response limits

- X research sends xAI's documented `max_turns: 2` request limit, and uses low
  reasoning for the selected Grok 4.6 model. Model IDs and connection settings are
  preserved. A provider turn may contain multiple internal searches; this is not
  a two-search billing cap.
- One run and its delegated consultants share at most four X research passes.
  Two consecutive unsuccessful passes stop further X requests. The agent is
  directed to deliver available evidence and identify gaps instead of restarting
  the same research. A new user run receives a fresh allowance.
- Run details report elapsed X request time and provider search counts when
  supplied. Uncited prose is still rejected; usage counters never establish that
  a claim was retrieved or verified.
- Runs reserve up to their final minute for a closing summary. Queued actions
  are skipped once that reserve is reached, with durable results explaining why.
  X requests also respect this reserve. A provider outage or a slow non-X tool
  can still prevent a closing response before the hard deadline.
- The old context/8 cap silently changed a saved 16,384-token response setting
  to 4,096 in a 32k context. The effective budget now respects the selected value
  where input, tool definitions and model capacity permit it. Large image input
  reduces only the current request's output allowance, not the saved setting.
- Coding guidance favors complete incremental edits. The single reasoning-only
  recovery lowers local thinking where supported; Continue preserves that
  recovery strategy. Partial tool arguments never execute.

## Images and visible consultations

- Read-only workers can use `view_image` for workspace PNG, JPEG, GIF and WebP
  files. The tool validates and bounds decoding, supplies actual pixels to the
  selected model, and reports original/viewed dimensions and source hashes.
  The selected model and endpoint must support image input.
- Delegation accepts explicit workspace image paths or parent attachment IDs.
  Exact attachment names in the task provide a fallback only when no explicit
  image selection was supplied. Each worker receives at most four images.
  Google-derived conversation access is checked before images are copied.
- Tool image evidence stays attached to its original tool result, is visible
  in run details, and is sent after all results in a tool batch. It does not
  create a fabricated persistent user request or expose base64 in text results.
- A consultation automatically appears as a chat under the receiving bot.
  Open chat links show its live work, and a parent link returns to the task.
  Consultation chats are read-only; continue or stop work through the parent.
- Pending sequential tools display **Queued**, while the current tool displays
  **Working**. Generated image metadata reports the actual returned dimensions;
  requesting an aspect ratio in prose does not guarantee that the image service
  will honor it.

## Specialist suggestions

Before sending a recognized task, the app can suggest a configured teammate
whose specialty better matches the request, showing its icon and name. Accepting
opens a new chat with that bot and the current draft/attachments. Keeping the
current bot runs the request there and prevents an automatic takeover for that
run. Existing history remains in its original chat.

Bots receive the team roster and specialty guidance. They can seek targeted,
read-only consultations from allowed teammates when useful, then assess the
returned evidence themselves. Simple work does not require a consultation.
Existing worker, source-access and no-nested-delegation limits remain in force.

## Validation and limits

All **364 regression tests** passed on native Windows x64, along with TypeScript
and the isolated production build/bundle. Tests cover provider request payloads
with mock services, bounded research, response-budget recovery, image decoding
and context ordering, delegation visibility/access and specialist acceptance/decline.

The isolated Electron UI smoke passed for live worker chats, parent navigation,
read-only controls, queued tools, decoded image previews, specialist and handoff
decisions, and retaining the draft/attachments after a rejected chat request.
Light, dark and narrow-window captures were visually inspected.

The packaged x64 application also passed from an isolated copy outside the
checkout, with a fresh profile: empty history/tasks, native PDF rendering,
DOCX/text uploads, mock chat and the encrypted Google credential bridge/API.

Live paid X research and image-model inference are not part of these regression
tests, so no fixed completion-time guarantee is claimed. Native Windows ARM64
execution and interactive installer/uninstaller coverage remain tester work.
No macOS binaries are included. Check installer hashes against `SHA256SUMS.txt`.
No developer settings, credentials, chat history or models are shipped.
