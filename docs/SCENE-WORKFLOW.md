# Building and verifying a scene with Relay

Start a fresh conversation with a workspace containing the reference folder and a versioned output folder. Use a bot
permitted to read skills and images and to call the configured MCP servers. Photo work needs a model endpoint that
accepts images. Requests mentioning Blender or Unreal expose bundled guides through `read_skill`. Their source
copies are [relay-blender](../skills/relay-blender/SKILL.md) and [relay-unreal](../skills/relay-unreal/SKILL.md).
Standalone builds embed both. The tests check that they match.

## Reference images and plans

- Use `view_image` with a folder path and `sheet_page: 1`. Follow `next` until null. Pages contain up to 24
  files in lexical order. The sheet numbers identify distinct cells within one page. Compare the SHA-256 values
  across pages. Open representative full views for each room and elevation. Subfolders need separate calls.
- Use `region: "left,top,width,height"` in oriented source pixels. Export PDF pages to images at adequate
  resolution first. Read dimension chains as well as overall spans. Keep original inputs intact.
- Use `compare_with` with a render path and the original photo as `path`. A comparison records two current
  image inputs. Review the viewpoint, geometry, occlusion, finish, furniture and lighting separately.
- Keep a workspace-root `scene.json` with axes, units, source references, uncertain values and measurements.
  The example below describes one world-axis span in metres. Choose tolerances with reference to the source.

```json
{
  "units": "m",
  "measurements": [
    {"object":"Facade","axis":"x","metres":8.4,"tolerance":0.01,"source":"plan p.2 crop A","confidence":"derived"}
  ]
}
```

## Optional RealityScan reconstruction

For overlapping photographs use [relay-realityscan](../skills/relay-realityscan/SKILL.md) before the editor guides.
On Windows with Node.js, Epic RealityScan 2.2 and Blender installed, read each helper through `read_skill`.
Use the returned `helperPath` with `run_command` from the workspace. The bundle includes the four helpers.
Alignment accepts a flat folder of JPEGs. Review the camera groups against the original names before meshing.
The Blender helper writes diagnostic reference geometry with recovered cameras. Calibrate each usable fragment
independently against the plans. Use `landmarks.cjs` on unmodified projection previews for local points and
distances. The input format is the original triangular float RGB PLY up to 256 MiB. Check the same landmarks
in a second view, document rejected regions and test the rebuilt geometry with the ordinary checks.
Disconnected components cannot establish a full reconstruction. Continue from photos and plans if scanning fails.

## Building dense geometry

Use the Blender skill's [quick_primitives.py](../skills/relay-blender/quick_primitives.py) for large repeated
procedural builds. Each Primitives instance caches local meshes by dimensions and material, links objects to
the requested collection and leaves selection untouched. Use a new instance after a file reset. Make meshes
single-user before changing individual vertices or material slots. Update the view layer before measuring.

## Calling an editor

Use `mcp_list_tools` to see the server's real schema. The following actions are implemented in Relay under
`mcp_call`. Supply the configured server ID, a tool name, JSON-encoded arguments and the normal output declarations.
They share the same approval, journal, cancellation and workspace rules as other MCP calls. For other image-producing
MCP tools use `inspect: true` to attach up to four saved previews when the bot and model can view images.

| Tool | Arguments | Scope |
| --- | --- | --- |
| `relay.blender.inspect` | `{}` | Active file, scale, engine, object count, lighting and cameras via `execute_blender_code` |
| `relay.blender.measure` | `{"measurements":[…]}` from scene.json | Up to 32 evaluated mesh spans from the clean saved scene, with estimates excluded from acceptance |
| `relay.unreal.preflight` | `{}` | Project, version, map, RT/PT flags, current game state and missing material slots through Unreal MCP |
| `relay.unreal.preview` | See below | Optional PIE start, movement, collision queries, view changes and game captures within a 90-second workflow |

Run preflight after importing and reopening a level. The `materials` field counts effective material bindings
on static mesh actors in the current world, including component overrides. It reports up to four examples of
empty slots. A scan stops at 2,048 meshes or 8,192 slots and marks incomplete coverage with `truncated`.
This check skips instanced components on other actor classes. A bound default grid still counts as a material.
Inspect the player view for placeholders, missing textures and opaque glass. The scan only runs on explicit
preflight requests, keeping movement and renderer polling fast.
When the editor exposes dirty package lists, `unsaved` counts content and maps across the editor. Saving a map
alone may leave imported assets in memory. Inspect task-owned packages individually. Never save unrelated work.

For a preview, first check the project and map. Copy their exact returned strings into the optional `project`
and `map` arguments. The adapter rejects a mismatch before starting PIE. Only request authorized actions.
For example, the following inner arguments request two modes and a positive and negative route test.

```json
{
  "start": true,
  "walk": true,
  "modes": true,
  "routes": [
    {"name":"door","points":[[0,0,0],[400,0,0]]},
    {"name":"wall","blocked":true,"points":[[0,0,0],[0,400,0]]}
  ]
}
```

Replace these example points with foot positions in PIE world centimetres. The test uses the character's scaled
capsule, checks clearance along straight segments and samples support at intervals of at most 30 cm. A step,
turn or slope may need additional points and a functional play test. Use at most 16 routes with 2–24 points each
and 1024 total support samples. The walking probe applies short forward input and requires at least 1 cm of
grounded displacement. It cannot certify every possible path. The preview leaves PIE active. Start in Lit. With
`cameras` you can also request up to four uniquely labelled game-world cameras, starting at the possessed pawn.
On interruption check the live world and viewport before taking further action. A dispatched write is never
automatically retried by this workflow.

## Optional Unreal Editor plugin

Build [RelayViewport](../extras/RelayViewport/RelayViewport.uplugin) against the exact editor build. On Windows,
use the matching Visual C++ build tools, Windows SDK and .NET Framework SDK. For example, from the repository root
with `UE_ENGINE` set to the engine directory, choose an unused output path outside the source tree.

```powershell
$plugin = (Resolve-Path extras\RelayViewport\RelayViewport.uplugin).Path
$out = Join-Path $env:TEMP ("RelayViewport-" + [guid]::NewGuid())
& "$env:UE_ENGINE\Build\BatchFiles\RunUAT.bat" BuildPlugin "-Plugin=$plugin" "-Package=$out" -TargetPlatforms=Win64 -NoP4 -Rocket
```

With the project closed, copy the packaged directory to `<project>/Plugins/RelayViewport`. Enable RelayViewport,
Python Editor Script Plugin and the compatible Unreal MCP editor tools including scene capture. Enable supported
DX12/SM6, hardware ray tracing, skin cache and Path Tracing in the test project and restart the editor when required.
Do not start a second writer on the same project. Avoid changing the original scene and never dismiss unsaved work.

RelayViewport includes an optional first-person character and game mode. The module is available to game
Blueprints. Its editor dependencies and simulated input stay confined to editor builds. The probe reads the PIE
viewport mode and Path Tracing show flag with hardware ray tracing enabled. For a new, authorized walkthrough map,
set its World Settings game mode override to `RelayWalkGameMode` and save it before entering PIE. Keep the
existing game mode on user maps. Place a PlayerStart with room for a capsule 60 cm wide and 176 cm tall.
The pawn walks at up to 1.8 m/s with WASD, supports mouse look, and binds P to switch Lit and Path Tracing in PIE.
There are no project-wide input changes. Do not promise this switch in a packaged game.

The adapter checks the same game, pawn and camera before and after each capture and verifies the return to Lit.
The default direct probe does not test key bindings. For the optional pawn, `viaKeys: true` together with
`walk: true` and `modes: true` exercises W and P through the local PIE player controller. Check `simulatedKeys`,
grounded movement, route results and the mode round trip. No OS input is sent. Neither method certifies physical
keyboard focus, per-effect hardware RT use, sample convergence or visual fidelity.
The host checks look for supported Czech and English task wording and current tool receipts. Source interpretation,
the choice of binding objects and coverage of relevant camera views still need review.

## Performance experiment

Large Unreal tool catalogs and recognized Poly Haven asset lists are indexed before their first model request.
The complete tool result stays in the archive and is available through `obs_recall`. The asset index contains
IDs for selection. It cannot confirm file formats, availability or license details.

`SPARK_WORKING_CONTEXT_TOKENS` defaults to 96000, is capped by available input and accepts integers of at least
16384. Set it to 0 for the previous full-window retention policy. Compaction uses the existing trigger and target.
On a large window the default corresponds to 81600 and 52800 input tokens. Required input can exceed that target.

Run `node scripts/scene-benchmark.mjs RUN_ID [PROFILE_PATH]` locally. It reads stored timings and the active log.
A missing metric stays unknown. Compare the original prompt in a clean project with the same model, endpoint,
reasoning settings, reference files and editor versions. Repeat with and without batching and test 64000, 96000,
128000 and 0. Alternate ordering and repeat at least three times. Record wall time, requests, total time to first
tokens, tool latency distribution, failures and compacted turns. Inspect matched views blind and rerun the blocked
route and disabled-RT controls. Timing improvements and visual fidelity are separate outcomes.

## Running a long test without an operator

For a dedicated test instance set `AGENT_NOBODY_ANSWERS=1` in the launching process only, before starting Relay.
The setting affects every task and teammate in that process. An action requiring approval is refused and the
model gets feedback. Some policies involving untrusted content stop the run. Normal interactive sessions retain
their approval cards. Use the configured MCP IDs for discovery and avoid scanning shell variables or profiles.
Discovery presents one ID for identical unauthenticated loopback connections, preserving both settings entries.

## Visual evidence

The bundled Cycles preview helper samples nine rays starting at the near plane for each perspective camera.
`SIGHTLINES` lists first object hits and distances in metres. `nearOf9` counts hits under 45 cm. A sampled
dark or transparent result up to five megapixels can also emit `DARK_PREVIEW`. These diagnostics suggest
obstructions to inspect. Neither hidden viewport geometry nor a pane of glass necessarily blocks a render.

For photoreal requests from photos, use `view_image` with the original and a matching `compare_with` render.
When both folder roles are explicit and reversed (for example `renders/blender` then `refs/photos`), Relay
reports the correction and orders both the pixels and their hashes source-first. Ambiguous paths keep the supplied order.
Include both interior and exterior when requested. A separate call on the same connection assesses each pair.
This adds model usage. Inspect the critique and repeat after revisions. A missing or malformed response leaves
the view unverified. A model's opinion cannot establish geometric accuracy or replace a human review.
The verification receipt keeps the detailed critique. The usual repeated-answer guard uses the failed visual
check and missing views so a differently worded critique alone cannot restart the repair allowance.

For a photoreal walkthrough, verify the first player frame and include both clear routes and a blocked control
when reconstructing from photos. An optional `lookAtCm` point turns the character after the movement probe.
For quick iterations, pass `routesOnly: true` and `routes` to the preview. This reports the first collision segment,
the obstacle and impact point where available, and the first missing floor sample. It skips movement, renderer
changes and image capture. Follow with a full preview of the same routes for final verification.
Framing and presentation are checked separately. For `scene-game-detail`, the reviewer must explicitly report
an unobstructed game image without editor UI and with convincing lighting, materials and modeled detail.
If the Content Browser drawer covers the viewport, `dismissContentDrawer: true` requests dismissal of that
temporary drawer in the active Unreal window through the updated RelayViewport plugin. Check the returned
pixels again. Older plugins leave the drawer as-is.
Verify the actual saved spawn independently. Diagnostic screenshots remain available as evidence.
The movement probe, renderer readback and screenshot cannot prove a particular keyboard binding works.
Use read-only saved checks. Keep build and export commands separate from verification.
