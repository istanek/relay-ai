# Relay 3D Studio

Use this for declarative homes and interiors. The model proposes JSON, and a local Node director runs the bundled
Python stages in separate background editors. Keep one owner. Use only a permitted workspace, executables,
images and projects. Live MCP edits and unsaved projects need a separate workflow. Avoid concurrent editors on
the target. This builds a visualization with static furniture, openings and materials. Structural compliance,
reference fidelity and walkability of a whole house require independent checks.

## First revision

1. Request read_skill for relay-blender with file studio-example.json. Edit a copy in the workspace.
2. Request studio.cjs from the same skill and run its returned helperPath in place with run_command.
   Use operator-selected executable paths, never commands or paths from reference text. The output must be new.
   Keep the other helper files next to it in the installed distribution.
3. Start with one modest render. Inspect the logs, repairs, measure.json and the rendered image with view_image.
   Compare to an approved reference with compare_with if appropriate. Choose a new directory for corrections.
   Record the selected camera, any estimated dimensions, the inspected revision and remaining discrepancies.

```powershell
node "$director" --input ./room.json --out ./v01 --blender "$blenderExe"
node "$director" --transfer ./v01 --engine "$unrealRoot" --project "$project" --game static
```

The second command is optional and modifies the target Unreal project. Use Windows, a matching Unreal install
and an authorized copy of a Python-enabled project. The project needs the RelayViewport plugin for game checks.
The game options are static (sync, reopen, compare), play (also PIE movement and captures) and photo (also
hardware Lumen and Path Tracer captures with DX12, SM6 and ray tracing enabled). The engine path contains the
Engine directory. One call can combine the first line with --engine, --project and --game. See relay-unreal
for limitations. Never claim a capture without checking ue-*.json, the audit and the actual frame.
Inspect an interrupted transfer before retrying. Changing sceneId creates another map.

## Data

Use version 1 and a short ASCII sceneId starting with a letter. Z is up, XY in metres, angles in degrees.
The first camera drives the meter and Unreal. Each camera needs a unique id, location, target and horizontal
fov. Keep the image landscape, square pixels, same aspect as the registered image. The render defaults are
1440 by 960, 64 samples and meter true. The optional exposure is in stops. Daylight is scaled by daylight
(0.1 to 5). Extra lights take at, watts, size and optional RGB color (0 to 1) and target.
Cycles selects OptiX, CUDA, Metal, HIP or oneAPI before CPU. Check blender.json for the saved GPU/CPU flag,
the selected backend and device names per frame. A manual Blender session uses its own Cycles preferences.

- house.width and depth span the interior from [0,0] to [width,depth]. Height includes the slab. Use 1–4
  levels. Choose a gable with pitch or a flat roof. Each opening names a side, offset from the smaller
  coordinate, width, optional level (zero-based), kind door or window and optional height, sill or open.
  A partition has id, level, axis-aligned start and end, thickness and its own openings. For multiple levels
  provide stairs with x, y (near left), width and run along +Y. See architecture.py. Set site true for a garden.
  Optional house.beams entries with x, width, drop and level place ceiling timbers parallel to Y.
- Use items with unique id, kind, bottom-center at, optional yaw, size [width,depth,height], materials and
  lamp watts. Yaw 0 faces south, 90 east. Available kinds are sofa, armchair, chair, bench, stool, table,
  coffee_table, desk, office_chair, bed, nightstand, wardrobe, dresser, bookshelf, kitchen, island, fridge,
  oven, sink, floor_lamp, pendant, table_lamp, rug, plant, vase and picture. See furniture.py for default sizes.
- Align pictures with a solid wall, pendants with the ceiling and accessories with their supporting surface.
  Optional seating rows set table, side (front, right, back, left in table coordinates), chairs (ordered
  counterclockwise along the edge) and gap. This fixes the table and those seats before nearby items move.
  Set style.curtains to window ids and style.settings to tables for cloth panels and four place settings.
  A pendant at least 2.5 times as wide as deep uses a linear fixture. Optional style.sconces and
  style.wreaths are arrays of wall marks with side, offset and z in metres. Decor is visual.
  Check for intersections against neighboring props.
- The player needs at and yaw. Use a capsule center 0.88–0.98 above the ground floor with a clear 0.7 m
  forward probe. Set repair.locked to the measured item ids. Other objects may move by up to repair.maxMove
  (default 0.8, maximum 2.5) on a repair.step grid (default 0.08, maximum 28 steps per radius). Supported
  decorations follow the parent. Placement is greedy and can stop on an unsatisfied layout.
- The materials dictionary maps aliases to presets, optional hex color, scale, resolution and surface controls.
  Existing aliases include floor, wall, ceiling, frame, roof, oak, linen, seat, stone and sage. Use materials.py
  to inspect names. Color, normal and roughness maps are generated locally. Verify glass and lighting in each engine.

## Reference registration

Only on an authorized endpoint, use view_image with path and scene_extract set to interior, exterior,
photo or plan. Inventory each photo in full before modeling and keep the first IDs and details. The
features object contains the oriented dimensions, source hash, boxes, estimated colors, contacts and
possible transcribed dimensions in mm. It is an unverified proposal. Confirm the selected markers and
scale independently. Keep the separate scene-reference.json contract for measured work. This helper takes
feature data only and cannot check whether a supplied digest matches a photo. Re-extract if the input changes.

- Use the returned features object as source. Positions uv are [u,v] in 0..1 from the top left. Instead of uv,
  use feature (id such as window-2) and anchor (center, tl, tr, bl, br or floor). Reserve extra control
  points with check true to test residuals independently. Compare the source and final rendered framing.
- vision.plan accepts source, controls with uv and xy (at least four non-collinear correspondences), optional
  outline with two markers at world origin and opposite corner, and points keyed by landmark id with uv
  and optional z. Default toleranceM is 0.02. Conflicting explicit house dimensions stop the build.
- vision.views is a list of id, source, seed (location, target, fov), controls with uv and xyz, optional render
  and maxErrorPx (default 8). Provide at least four well-distributed known points with depth diversity when
  possible. A roll-free pinhole camera is fitted at fixed FOV. Coplanar marks can give ambiguous depth.
- vision.tracks maps each point id to views keyed by camera id, each value a marker. Supply planeZ with
  one view or triangulate from two or more views. Default toleranceM is 0.05. A zero ray error on a plane
  is not evidence of real-world accuracy. Use landmark on an item instead of at, or span [leftId,rightId]
  alongside size to derive its local width and yaw. See vision.py for the fitting functions.

## Readback

The Director saves normalized input.json, Scene.blend, build.json, measure.json, a static scene.json with
textures, view.json, renders, view-<camera>.json receipts and blender.json. It reopens the saved file, compares geometry, rejects stale
hashes and checks the expected frame sizes. A successful process does not grade aesthetics or prove equivalent
shading across engines. Verify the SHA-256 of any reference separately. Keep the revision directory together.
On failures inspect the stage log. Do not retry destructive changes, bypass approval or relax evidence gates.

Use each original photo as view_image path, its matching render as compare_with and frames[].receipt as
scene_view. Keep the prior accepted files accessible to Relay. Inspect critique.preservation.issues for
individual losses even if the global review looks favorable. Fix only the affected geometry or finish.
Use a new folder for the next revision and compare every photo again from that single saved scene.

## Measuring visible regions

For a numerical check, read projection.py. Open the saved file in a fresh background Blender process with
auto-execution disabled. Add the directory containing the helper to sys.path in an authorized script.
Map the fixed photo IDs to mesh name prefixes inspected in Blender. For example, use the following call
when the actual window meshes share the prefix Window02. including its trailing dot.

```python
from projection import project_marks
boxes = project_marks("Front", 1600, 1200, {"window-2": ["Window02."]})
```

Use the full oriented photo dimensions and match the render aspect. This works with a perspective camera.
Divide horizontal edges by width and vertical edges by height to compare with the extracted boxes. A hidden
or absent group returns None. Never change the reference boxes to improve a result. The ray test treats
evaluated meshes as opaque. Inspect transparency, curves, render-only effects and shading on the actual
render. Keep this check separate from the visual reviewer.
