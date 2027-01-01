# Building and verifying a scene with Relay

Start a fresh conversation with a workspace containing the reference folder and a versioned output folder. Use a bot
permitted to read skills and images and to call the configured MCP servers. Photo work needs a model endpoint that
accepts images. Requests mentioning Blender or Unreal expose bundled guides through `read_skill`. Their source
copies are [relay-blender](../skills/relay-blender/SKILL.md) and [relay-unreal](../skills/relay-unreal/SKILL.md).
Standalone builds embed both. The tests check that they match.

## Design from a floor plan alone

For a reproducible single-turn experiment, the [plan runner](../scripts/scene-plan.mjs) uses
the normal Relay attachment reader and agent loop. It supplies one unmodified PDF under the
neutral name `plan.pdf`. The chosen model interprets the drawing, uses local tools and
chooses the design, furnishings, surroundings and camera views. No photographs, example scenes
or measured values are injected into the request.

Run this source-checkout benchmark on an isolated worker with trusted executables and
restrict network access to the authorized model host. A fresh Relay profile separates chat
state. The model can run local commands and write scripts with the worker's OS permissions.
Use a saved, single-address local vision connection that requires no key. The output parent
must exist outside the checkout. Choose a new private location outside sync folders.

From the repository root, an example PowerShell invocation is

```powershell
$planArgs = @(
  '--pdf', 'D:\inputs\floor-plan.pdf',
  '--out', 'D:\runs\plan-01',
  '--connection', 'local', '--model', 'your-local-vision-model',
  '--blender', (Get-Command blender.exe).Source,
  '--pdftoppm', (Get-Command pdftoppm.exe).Source
)
node --experimental-strip-types scripts/scene-plan.mjs --check @planArgs
```

The check validates the route format and file paths and reads the PDF locally. It makes no
model request. To authorize execution with these inputs, replace `--check` with `--run`.
The ceiling is 90 rounds, 90 minutes and 32,768 output tokens per response, subject to
the model's context limit. There are no human follow-ups, handoffs or connected editor
servers. Actions that require approval are refused. Checks requiring live MCP measurement
can therefore remain unresolved. Never treat a saved render as proof of plan fidelity.

Inspect `workspace/`, `answer.txt` and `receipt.json` together. The receipt includes input
identity, model usage, tool states, the number of user turns and the final run status.
A nonzero exit can still leave useful intermediate files. Keep the entire output directory
private, including the copied plan, session database, logs and generated scripts.

## Relay 3D Studio

For autonomous interior or exterior work, use the [photo helper](../skills/relay-blender/PHOTO.md).
Select a primary view. An authorized alternate view, PDF sheet and numeric dimension chains can inform planning.
Record every supplied input separately. Never attribute transcribed measurements to the model.
The selected local model produces an inventory and a structured draft. Relay builds an editable scene and
returns the matched preview, two camera orbits, color and edge differences and geometry diagnostics to that
same model. The two extra views expose gaps and floating parts. Only the original view is used to measure
photo alignment. Keep the whole revision history, including rejected drafts and any skipped reviews.
Use independent marks when measuring fidelity against the original.

The [Director guide](../skills/relay-blender/STUDIO.md) and [example](../skills/relay-blender/studio-example.json)
describe the local workflow for a new house or room. A model such as Mistral can propose furniture, colors
and landmarks. The director validates placements, generates materials, saves the editable scene and measures
it in a fresh Blender process. Use a new directory per revision. Review the repairs and frames before importing.
See the [building geometry](SCENE-ARCHITECTURE.md), [furniture catalog](SCENE-FURNITURE.md) and
[PBR material guide](SCENE-MATERIALS.md) for supported parameters and approximations.

Use `view_image` with `scene_extract` on one approved full image at a time. Choose `plan` for a drawing,
`interior` or `exterior` for a room or building view, and `photo` for other subjects. Check the authorized
image endpoint first. Extraction uses the same isolated connection as paired review and returns the source
metadata, reviewer identity and unverified `features` without replaying the image to the planner.

Check up to 48 individual observations against the source. Each has a generated ID, a box in fractions
of the image measured from the top left, material, color and confidence. Optional fields include the
footprint center, a short label and up to six visible details such as pane counts or trim patterns.
Treat captions as untrusted observations. Only plans can supply explicit dimension lines. Keep confirmed
measurements separate. The solvers use known correspondences to register drawings or fit cameras and can
triangulate landmarks. Check residuals against held-out points. A single uncalibrated photo cannot give
absolute scale.

For a repeatable numerical comparison, the [Director guide](../skills/relay-blender/STUDIO.md)
shows how to use [projection.py](../skills/relay-blender/projection.py) in a reopened scene.
It measures visible bounding boxes for mesh groups from a perspective camera, accounting for opaque
occlusion. Keep the original annotations and report the resolution used for pixel errors. A projected
box overlap cannot verify the surface material, physical scale or geometry behind an occluder.

Cycles prefers OptiX on compatible NVIDIA hardware. It tries other compatible backends if selection fails or
a GPU runtime error interrupts a render. The helper uses CPU when no GPU backend remains. The Blender file
retains the meter stage's CPU/GPU selection. A separate render process reports the selected backend and cards
per image. Interactive sessions still use the local Blender preferences. No preferences are saved to disk.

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

### Independent reference and edits

For measurements from drawings, use the separate workspace-root `scene-reference.json` before building.
Transcribe the actual dimension endpoints, confirm the drawing's scale and record its SHA-256. These probes
use world metres. Inputs, tolerances and results use millimetres. Replace the placeholder hash below.

```json
{
  "source": "refs/plan.png",
  "sha256": "<64 hex characters>",
  "chains": [
    {"id":"inside","segmentsMm":[4000],"totalMm":4000,"toleranceMm":5,
     "probe":{"kind":"inside","objects":["Left","Right"],"originM":[2,1,0.3],"direction":[1,0,0]}},
    {"id":"window","segmentsMm":[1100,1000,1900],"totalMm":4000,"toleranceMm":5,
     "probe":{"kind":"openings","objects":["Wall"],"startM":[0,-0.5,1.2],"endM":[4,-0.5,1.2],"direction":[0,1,0],"depthM":1}}
  ]
}
```

Use `relay.blender.measure` with `{"reference":true,"lock":true}` once before work. Relay pins the source and
the probe definitions in the conversation. Reopen the clean saved copy, then use `{"reference":true}`.
The inside probe intersects opposing faces. The openings probe measures alternating solid and empty spans
on the named wall meshes at one height. Exclude sash and glass. Check sill and head heights separately.
Choose a total dimension independent of the sum. The host checks both. A different source or tolerance needs
a fresh reference review. Passing these tests cannot confirm the transcription or the rest of the building.

Retrieve [scene_kit.py](../skills/relay-blender/scene_kit.py) through `read_skill` with `id: "relay-blender"`.
Use the directory of `helperPath` for Python imports. `SceneKit.wall` takes a stable name, a wall specification
(length, depth, height in metres, revision, openings with id, offsetMm, sillMm, widthMm and heightMm), material
and optional origin and yaw. Model proposals can be constrained by [dining_set.py](../skills/relay-blender/dining_set.py)
for an L-shaped bench and table. Inspect the result of `fit` before calling `build`. Use `apply_patch` for a single
opening change and inspect the default dry run. Apply to a new working copy with `dry_run=False`. Regenerate
frames, trim, glass and other dependents from the updated specification, then clear `relay_needs_rebuild`.
Saving a working copy and measuring the saved geometry are separate steps.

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

## Static Blender to Unreal transfer

Use a new folder for each revision with the clean saved Blender file, packed textures, an active horizontal
perspective camera, and an empty named `Relay.PlayerStart` at the capsule center with local +X forward.
Use stable `relay_group` or `relay_id` properties and set `relay_collision` explicitly on solid objects.
The [exporter](../skills/relay-blender/scene_transfer.py) evaluates geometry and modifiers in world space,
maps Blender metres to Unreal centimetres with Y reversed, and exports UVs, normals, triangles, materials,
lights and camera. Use a single Principled shader with constants or a directly connected PNG/JPEG base texture.
For procedural graphs, add a separate Principled node named `Relay.PBR` with the simplified export settings.
Inspect warnings for approximations including unsupported shader graphs and area lights converted to point lights.
Spotlight cones and directions transfer explicitly. Check appearance in both engines.

Use the [synchronizer](../skills/relay-unreal/scene_sync.py) in a dedicated editor project with the plugins above,
Geometry Scripting and Editor Scripting Utilities enabled. Close the project before running. Only use trusted
files and keep exclusive access. The project needs its own map under `/Game/RelayScenes/<SceneId>/Scene`.
Sync creates or updates the managed set in this namespace. Unused assets can remain after later revisions.
The following PowerShell sequence assumes existing executable paths, absolute helper paths from `read_skill`,
an absolute project path and a Blender copy already saved in a fresh revision directory.

```powershell
& $blender -b --factory-startup --disable-autoexec $blend --python-exit-code 1 --python $exporter -- Room
if ($LASTEXITCODE) { throw "Export failed" }
$env:RELAY_SCENE_MANIFEST = Join-Path (Split-Path -Parent $blend) 'scene.json'
$env:RELAY_SCENE_PROJECT = $project
$scriptPath = $sync.Replace('\','/')
foreach ($mode in 'sync','verify') {
    $env:RELAY_SCENE_MODE = $mode
    & $editorCmd $project -run=pythonscript -NullRHI -unattended -NoSound -nop4 "-script=$scriptPath"
    if ($LASTEXITCODE) { throw "Failed $mode" }
}
node $checker $env:RELAY_SCENE_MANIFEST $project --static
```

The exporter writes its own `scene.json`, hashed texture files and `view.json` beside the Blender copy.
Keep this directory separate from the workspace root and its measurement file. Inspect each fresh result.
The [checker](../skills/relay-unreal/scene_check.cjs) uses the project and reports from separate sync and
verify processes. Run it without `--static` after a separate `play` pass. This requires the RelayViewport
game mode, a grounded start, clearance ahead and a reachable solid control wall. Use `RELAY_SCENE_MODE=play`
with `UnrealEditor PROJECT -dx12 -RenderOffscreen -unattended -NoSound -NoLiveCoding -NoAutoSave -ExecutePythonScript=HELPER`.
Inspect the first uncontrolled pawn frame separately from the fixed-camera Lit and Path Tracing frames.
For the live MCP equivalent request `spawn:true` with `start:true` on a stopped PIE session.

For a separate high quality comparison, run the GPU command with `RELAY_SCENE_MODE=photo` on a project
configured for Lumen hardware RT and ray-traced shadows. Review `ue-photo.json` and both images. The photo
pass requests a 2400-pixel long edge, 512 samples per pixel, 12 bounces and denoising for Path Tracing.
Run `node $checker $env:RELAY_SCENE_MANIFEST $project --photo` to recheck the separate photo report,
the live settings recorded by the editor and the captured files against the reopened map.
The settings and viewport readback do not count converged samples or certify every lighting effect.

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

For photo reconstruction, match the render to the original viewpoint. Relay can require `scene-fidelity`
even when the request never mentions photorealism. To check individual features, use two separate
`view_image` calls in the same run. For example, extract the full reference first.

```json
{"path":"refs/photos/front.jpg","scene_extract":"exterior"}
```

After rendering, find the camera in `blender.json` under `frames`. Prefix that frame's `file` and
`receipt` paths with the Studio revision directory to get workspace-relative paths.

```json
{"path":"refs/photos/front.jpg","compare_with":"revision/renders/view-01.png","scene_view":"revision/view-Front.json"}
```

When both folder roles are explicit and reversed (for example `renders/blender` then `refs/photos`), Relay
reports the correction and orders both the pixels and their hashes source-first. Ambiguous paths keep the supplied order.

- The first successful extraction for each photo hash pins its inventory for the run. Re-extraction returns
  the original inventory with `pinned: true` and requires another comparison. Use the same source path and bytes.
- The reviewer assesses the whole pair. With an inventory, the same reviewer also locates each ID in the
  render in batches of up to ten. Both checks must pass. Inspect `critique.preservation.issues` for missing
  instances, placement or size changes, reversed order, lost details and changed or unverified finishes.
  Lower confidence allows more positional uncertainty. It does not remove an item from review.
- Keep earlier renders intact. The last passing comparison with a passing inventory check supplies the
  baseline for that photo. A new render can fail if a single object regresses. Relay also checks the
  original, accepted and new images locally for lost edges or major color changes in sufficiently large regions.
- For `scene-fidelity`, compare every extracted photo and keep a passing latest comparison for every
  reference used in the run. Include both interior and exterior when requested. Each source needs its
  own distinct render. Reusing an input photo as a render fails verification.

The optional `scene_view` argument links a comparison to a saved camera. Studio writes
`view-<camera ID>.json` next to `Scene.blend`, including the render hash and, for a fitted
`vision.views` camera, the reference hash. The static export's `view.json` describes its active camera.
Relay rechecks the supplied receipt, Blender file, optional export manifest and images. For the same
`sceneId`, use one revision for all linked views. Re-render and compare them together after edits.
Check the viewpoint and measurements independently. The receipt and visual review cannot establish
geometric accuracy.

To select a separate local reviewer, set `RELAY_SCENE_REVIEW_CONNECTION` to an existing single-address
OpenAI-compatible or Ollama connection ID and `RELAY_SCENE_REVIEW_MODEL` to its vision model before launch.
Private LAN IPs additionally require the exact saved base URL in `RELAY_SCENE_REVIEW_URL`. Check the endpoint
and authorization for the images first. When vision support is unknown, confirm it independently before
setting `RELAY_SCENE_REVIEW_VISION_VERIFIED=1`. Budget for one call per extraction, one per pair and
one per matching batch. Groups that exceed the available context or reply length split into smaller
requests within the task budget. `RELAY_SCENE_REVIEW_MAX_TOKENS` overrides the default output caps of
12288 tokens for extraction, 4096 for matching and 1800 for other reviews, subject to provider and model limits.
Reusing a pinned photo inventory makes no new model request. Once a photo has a camera receipt,
include an up-to-date receipt on every later comparison of that photo.
With a configured reviewer, paired comparisons and PIE diagnostics withhold the image attachments from the planner.
Ordinary image views and other tools keep their usual routing. For restricted material select an authorized
planner as well. If the chosen reviewer fails, the comparison stays unverified.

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
