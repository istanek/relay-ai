import { readFileSync } from "node:fs";
import { join } from "node:path";

// Embedded for the standalone server. tests/scene-workflow.test.mjs checks the public SKILL.md copies.
const guides = new Map([
  ["relay-blender", `---
name: relay-blender
description: Build and verify a measured Blender scene from references, batch edits and render out of process.
---
Use only authorized files and tools. Keep the original .blend and references intact. Inspect the active file before any edit. Use a new
version for a rebuild.

## First steps
Use the configured MCP server ID from mcp_list_tools and relay.blender.inspect directly. Never survey profiles, ports, credentials or
environment variables for connection details. On Windows run_command already uses PowerShell. Report unsupported features and proceed
with available tools. Keep one owner for editor changes. For long work update_plan after each confirmed milestone.
Keep construction, editor scripts and live verification with the owner. A delegate_tasks consultation without explicit outputs
is read-only. Request a narrow review only if needed. Avoid repeating discovery after resuming when saved facts are current.

## Reconstruct from evidence
- For a photo set supplied for reconstruction, call view_image with the workspace folder as path and sheet_page starting at 1. Follow next
to the end. Use independent calls in one response. Group duplicate hashes and classify by elevation and room. Select detail images covering
all relevant views. Never assume a sample of four covers a building.
- Read vector PDF dimensions if available. Rasterize floor plans at sufficient resolution with an available local PDF renderer. Inspect the
full frame, then use view_image with region "left,top,width,height" in original oriented pixels for dimension chains, sections and
elevations. Rotate sideways sheets before reading. Reconcile exterior and interior spans plus wall thickness and floor levels. Flag guesses
and conflicting data. For each axis add the entire dimension chain including partitions. Distinguish internal spans, outer walls,
overhangs and terraces. Cross-check at least two opposing elevations against the plan. Keep the original chain and calculation in scene.json.
- Persist scene.json in the workspace with units, axes, measured vs derived vs estimated values, page/crop or photo IDs per fact, openings,
stairs, roof, furnishings, material references, matched camera views and open questions. Reuse stable IDs and convert metres to centimetres
once for UE. Prefer measured drawings for geometry and current photos for furnishings unless instructed otherwise.
- Build a cheap shell first. Measure evaluated geometry in world space, not input constants. Compare plan overlay, silhouette, openings,
camera heights and stair clearance before final shading. Use view_image with path set to the source photograph and compare_with set to the
workspace render. Check every key view. Record discrepancies, fix and repeat on current bytes. Do not equate style or a small preview with
photorealism.
- Match one photograph at a time. For a facade align corners, roof pitch, window spacing and horizon. For each room match camera height,
door and window positions, lighting direction, major furnishings and sight lines. Keep unmatched details on the plan. Use labelled
materials with real scale, varied roughness, small bevels, contact shadows and working glazing. Give close objects proper geometry.
- Frame named cameras before expensive sampling. Aim the local -Z axis at a chosen point using (target - cam.location).to_track_quat('-Z','Y').
Update the view layer. Check key world points with bpy_extras.object_utils.world_to_camera_view, positive Z and margins in X and Y.
Cast sight lines to test obstructions. Inspect a denoised preview first. Fix the scene or camera when a wall blocks the view.
- For photoreal photo matching use compare_with on final views, including separate exterior and interior pairs when both are requested.
Compare cheap previews before export. Use the same photo and angle across revisions. Preserve the requested season.
Read critique.fix and prioritize structural corrections across all views. Recheck after a meaningful change. If a critique repeats,
inspect the specific feature up close before another revision. Keep each render distinct from its source. A missing review stays unverified.

For dimensioned drawings, maintain a measurements array in scene.json. Each item binds a saved Blender mesh to a world span in metres.
Example {"object":"Facade","axis":"x","metres":8.4,"tolerance":0.01,"source":"plan p.2 crop A","confidence":"derived"}.
Use x/y/z and measured, derived or estimated. Include axis-aligned checks for the important spans. Keep evidence for each value.
Save a clean .blend. Send {"measurements":[...]} from that file to mcp_call tool relay.blender.measure with outputs []. It checks
evaluated world geometry. Estimates do not prove a match. Keep the final measurement after all edits.
Do not put build, export or render scripts in acceptance checks. Use read-only checks.

## Execute
Use mcp_list_tools once. For a compatible Blender server use mcp_call tool relay.blender.inspect with arguments "{}" and outputs [] to read
scene status. Use discovered tools with their actual schema. Set inspect=true on mcp_call for automatic inline image previews. Batch
related changes in one script, use the data API and named collections. Avoid global deletes. In a live process use explicit script paths
and reload changed helper modules. Never render on a Python thread in Blender. For turntables or multiple views prefer one script looping
over named cameras. Save a versioned copy before rendering. Create output folders first.
Write long scripts in small complete modules across responses.

For dense procedural scenes, first read_skill id relay-blender file quick_primitives.py. Use the returned helperPath in a trusted
local Blender script, or copy this inspected helper to the workspace. Prefer this over thousands of bpy.ops calls in loops.
Add its directory to sys.path, then use from quick_primitives import Primitives and fast = Primitives() once per build.
Call fast.cube(collection,name,location,dimensions,material,bevel), fast.uv_sphere(collection,name,location,scale,material)
or fast.cylinder(collection,name,location,radius,depth,material). These return objects without changing the selection.
Meshes can be shared. Before editing vertices, UVs or material slots on one copy, use obj.data = obj.data.copy().
Update the view layer once before evaluating transforms. Recreate the helper after opening or resetting a file.

For fast Cycles previews call read_skill with id relay-blender and file cycles_preview.py. Save its content to a workspace script.
Use it on the saved model in a separate process. Example (replace camera names, file and output directory):
blender -b --factory-startup --disable-autoexec scene.blend --python-exit-code 1 --python cycles_preview.py --
--out previews-v1 --camera Exterior --camera Interior --samples 32 --percent 50
Use one command line. Supply a NEW directory. It renders numbered PNGs at the specified percentage of the scene resolution with
compositing and sequencing off. Read CYCLES_DEVICE and PREVIEW timings and inspect every image. Try 100 percent and higher samples
only after camera and geometry repairs. Every new process needs its own GPU selection, also in custom render scripts. If a render
falls back to CPU, record the reason. Keep the final compositor setup when it contributes to the requested look.
SIGHTLINES gives the perspective camera's first mesh hits in metres, center first. nearOf9 counts hits closer than 45 cm.
For a dark or blocked interior, inspect these objects, move the camera into clear space and recheck a small preview.
DARK_PREVIEW flags very low sampled brightness. These are diagnostics. Glass and hidden objects can affect ray tests.

For a new isolated build use the installed Blender executable with -b --factory-startup --disable-autoexec --python-exit-code 1 --python
build.py. For renders use -b scene.blend --disable-autoexec --python-exit-code 1 --python render.py in a separate process. Use run_command
with an adequate bounded timeout and declared outputs for foreground jobs. For long background jobs use the normal background command
controls, inspect job status and verify outputs after completion. Never sleep via model turns. Check engine, GPU availability, samples,
pixel dimensions and successful completion per view. Reopen the saved file and check scale and materials after export. Resolve uncertain
writes by inspecting state before any new action.`],
  ["relay-unreal", `---
name: relay-unreal
description: Inspect Unreal Engine capabilities, import a measured scene, preview PIE, check traversal and verify render modes.
---
Use only authorized tools and assets. Read relay-blender too for photo or plan reconstruction. Keep original projects and unsaved editor
work intact. Use a versioned project and a single writer. A skill grants no extra permissions.
Keep construction, editor scripts and live verification with the owner. A delegate_tasks consultation without explicit outputs
is read-only. Request a narrow review only if needed. Avoid repeating discovery after resuming when saved facts are current.

## Probe before edits
Use mcp_list_tools once per server. On Unreal Editor MCP read PythonScriptingTools.read_me once per conversation. When listed,
use mcp_call with the configured server ID, tool "call_tool", outputs [] and this JSON encoded as the arguments string:
{"toolset_name":"editor_toolset.toolsets.python_scripting.PythonScriptingTools","tool_name":"read_me","arguments":{}}
Keep the entire toolset_name and just the method in tool_name. Use execute_python there with the discovered script schema.
For the host probe use mcp_call with the same server ID, tool "relay.unreal.preflight", arguments "{}" and outputs [].
This reads the project, editor map, engine version, ray tracing flags and live game state. Reuse a dedicated project already
prepared for this task after confirming its identity. Check the existing capabilities before considering another build.
Hardware RT and Path Tracing support, DX12/SM6 on Windows, skin cache and an editor
restart may be needed. Never toggle r.PathTracing as a run-time mode. A CVar, Lumen, accepted command or screenshot does not prove active
Path Tracing. Do not restart or discard work without authorization.

Use the host actions directly as mcp_call.tool, never inside call_tool. Do not search environment variables, profiles, secrets, ports
or other clients for connections. Do not delegate connection discovery. Record missing capabilities and continue independent work.

## Batch and inspect
Use current schemas and search_symbols before guessing an API. Use one editor Python script per coherent edit with validation and a concise
result. For bulk imports use UnrealEditor-Cmd with a separate authorized project copy or exclusive access, -run=pythonscript and
-script=<absolute file>. Never run another writer against a live project. Reuse scene.json IDs and camera transforms. Check scale, normals,
mesh sections, materials, map persistence, player start, collision geometry, lighting and streaming in the actual game world. Save before
PIE. Inspect only the latest operation's log section for errors and warnings.
After import, run relay.unreal.preflight again. materials counts static mesh actors and effective slots in the active world.
For missing slots, check the example names against material assets in the authorized import folder. On new scene components only,
bind an unambiguous MaterialInterface to the matching empty slot with set_material. Preserve overrides. Save and reopen to verify.
If truncated, inspect remaining actors separately. Also check default grid materials, window opacity and light units visually.
Check unsaved.content and unsaved.maps. Saving only the map can leave imported materials and textures in memory. These counts
cover the whole editor. Save only your task's new or edited assets and map. Never save unrelated user changes.

## Player view
For a NEW walkthrough map, if unreal.RelayWalkGameMode is available, set its map override in the editor before PIE:
world.get_world_settings().set_editor_property("default_game_mode", unreal.RelayWalkGameMode.static_class())
Save the map. This optional mode supplies a walking character with WASD, mouse look and P for Lit/PT in PIE.
Use relay.unreal.preview with start, walk, modes and viaKeys true to exercise W and P through the PIE controller.
Report simulated keys and mode readback separately from physical keyboard input. Never override an existing user's game mode.
Without that class use the project's actual player controls. Never claim that a direct mode probe tested the keys.
For new projects, create a dedicated map without template floors, grids or placeholder geometry. Preserve existing user maps. Ensure
the intended map opens for game and editor. Give it a saved GameMode with a colliding Character and movement and look inputs.
Place PlayerStart on supported ground with capsule clearance, facing the subject. Compute yaw from the measured subject and start.
Inspect the actual first frame in PIE. Fix the saved start position and orientation when it shows an edge, empty horizon, obstruction or
grid. A temporary camera correction does not fix a bad spawn. Confirm the saved spawn with a fresh preview.
If switching is requested, implement and test the actual player controls. A probe that switches modes cannot prove input bindings.

## Preview and verify
Pin project and map to the exact strings from preflight when starting preview. Add routes for walkthroughs with points at foot level
in world centimetres, e.g. "routes":[{"name":"door","points":[[0,0,0],[180,0,0]]},{"name":"wall","blocked":true,
"points":[[0,0,0],[0,200,0]]}]. Use actual points, a colliding character and a blocked control. Split stairs at each turn or step.
Check all reported collisions and missing floor samples. These straight capsule sweeps are conservative on stepped surfaces.
Use routesOnly=true with routes for fast diagnostics before the final preview. Omit walk, modes, cameras and lookAtCm then.
Use collisionSegment (1-based), obstacle, impactCm and firstUnsupportedFootCm when available. Repair the obstruction or support.
Keep real door and room crossings in the test. Do not replace a failed crossing with an unrelated short path.

If a Content Browser drawer covers PIE, use dismissContentDrawer=true on the next full preview and check the new capture.
Use inspect=true on ordinary mcp_call captures to receive saved pixels inline. In the preview workflow cameras can list up to four
PIE camera labels. Start from the possessed character. Keep the final preview after file and scene edits and commands.
Use forward slashes inside commandlet -script paths on Windows to avoid Python interpreting backslash escapes.
mcp_call tool relay.unreal.preview accepts JSON arguments {"start":true,"walk":true,"modes":true} and outputs []. Choose only requested
options. For a walkthrough include the actual route sweeps and blocked control in that same call.
start begins Play In Editor if necessary. walk issues a short forward movement input to a walking character and checks
displacement and collision. modes tests a live Lit to Path Tracing to Lit round trip using the RelayViewport probe. It requires a running
game viewport with that optional project plugin, enabled hardware RT and Path Tracing. Begin in Lit. The test restores Lit. Without
trustworthy readback report unverified. Lit alone does not establish hardware RT. The preview leaves PIE active. For an existing session
use start false. Only use when authorized to run simulation. No shell waits. Inspect returned pixels directly.
Optional lookAtCm takes [x,y,z] in world cm and turns the player after walking. Check framing.fix. Diagnostic frames are for inspection.
Capture a clean, converged view separately for delivery.
For a full walkthrough, also test capsule sweeps with actual dimensions, floor support, blockers, doors, turns and stairs on the final map.
Record start and end, route failures and a blocked negative control. Do not teleport for movement tests. Compare captured views with
corresponding source photos using view_image compare_with. Run verification after last changes. If either the project or session changed,
repeat the probes. Report missing capabilities and failed checks honestly. Never substitute PNG existence or hash inequality for behavior.`],
]);

export const sceneTopic = /\b(?:blender\w*|unreal\w*|ue5|reality[ -]?scan\w*|(?:photo|foto)grammetr\w*|fotogrametr\w*|relay-(?:blender|unreal))\b/i;

export const sceneInstructions = "For Blender or Unreal creation, load read_skill IDs relay-blender and/or relay-unreal before work. "
  + "For RealityScan or reconstruction from overlapping photos, first read relay-realityscan. "
  + "Use verified local scans when available and permitted. Load only the guides for requested editors. "
  + "Check the configured MCP tools directly. No profile, environment or port scans. "
  + "Use relay.* actions as the outer mcp_call tool and pass arguments as JSON text. Report each milestone with update_plan. Skills do not authorize actions.";

const cyclesPreview = `"""Run in background Blender on a saved file. Writes fresh PNGs only, never saves the scene."""
import argparse
import pathlib
import sys
import time
import bpy
import json
from array import array
from mathutils import Vector


def inspect_camera(scene, camera):
    # Approximate viewport geometry only. Glass, cutouts and render visibility still need a pixel check.
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    active = camera.evaluated_get(graph)
    if active.data.type != "PERSP":
        return
    corners = active.data.view_frame(scene=scene)
    middle = sum(corners, Vector((0, 0, 0))) / 4
    rotation = active.matrix_world.to_quaternion()
    eye = active.matrix_world.translation
    hits = []
    for y in (0, -0.65, 0.65):
        for x in (0, -0.65, 0.65):
            point = middle + Vector((x * (corners[0].x - middle.x), y * (corners[0].y - middle.y), 0))
            ray = rotation @ point.normalized()
            start = eye + (rotation @ point) * (active.data.clip_start / max(0.000001, -point.z))
            found, location, _, _, obj, _ = scene.ray_cast(graph, start, ray)
            distance = (location - eye).length * scene.unit_settings.scale_length
            hits.append([obj.name[:80], round(distance, 3)] if found and obj else None)
    near = sum(1 for hit in hits if hit and hit[1] < 0.45)
    print("SIGHTLINES", camera.name, json.dumps(dict(center=hits[0], nearOf9=near, hitsMetres=hits)), flush=True)


def inspect_light(output):
    image = bpy.data.images.load(str(output), check_existing=False)
    try:
        w, h = image.size
        count = len(image.pixels)
        if not w or not h or count != w * h * 4 or count > 20000000:
            return
        rgba = array("f", [0.0]) * count
        image.pixels.foreach_get(rgba)
        samples = []
        for y in range(10):
            for x in range(10):
                i = 4 * (min(h-1, (2*y+1)*h//20) * w + min(w-1, (2*x+1)*w//20))
                samples.append(max(rgba[i:i+3]) * rgba[i+3])
        if sorted(samples)[94] < 0.003:
            print("DARK_PREVIEW", output.name, "Check wall occlusion, camera clipping and lighting.", flush=True)
    finally:
        bpy.data.images.remove(image)



def select_device(scene):
    addon = bpy.context.preferences.addons.get("cycles")
    prefs = addon.preferences if addon else None
    if prefs:
        for backend in ("OPTIX", "CUDA", "METAL", "HIP", "ONEAPI"):
            try:
                prefs.compute_device_type = backend
                prefs.refresh_devices()
                devices = [d for d in prefs.devices if d.type == backend]
                if not devices:
                    continue
                for device in prefs.devices:
                    device.use = device.type == backend
                scene.cycles.device = "GPU"
                return backend, [d.name for d in devices]
            except (TypeError, ValueError, RuntimeError):
                continue
    scene.cycles.device = "CPU"
    return "CPU", []


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, help="New directory for these previews")
    parser.add_argument("--samples", type=int, default=32)
    parser.add_argument("--camera", action="append", required=True)
    parser.add_argument("--percent", type=int, default=50)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if not bpy.app.background or not bpy.data.filepath:
        raise RuntimeError("Run with -b and a saved scene")
    if not (1 <= args.samples <= 4096 and 1 <= args.percent <= 100):
        raise ValueError("Check samples (1..4096) and percent (1..100)")
    scene = bpy.context.scene
    cameras = [scene.objects[name] for name in args.camera]
    if any(c.type != "CAMERA" for c in cameras):
        raise ValueError("Choose cameras in the active scene")
    destination = pathlib.Path(args.out).resolve()
    destination.mkdir(parents=True, exist_ok=False)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = args.samples
    scene.cycles.use_denoising = True
    scene.render.resolution_percentage = args.percent
    scene.render.image_settings.file_format = "PNG"
    scene.render.use_file_extension = True
    scene.render.use_compositing = False
    scene.render.use_sequencer = False
    print("CYCLES_DEVICE", *select_device(scene), "SAMPLES", args.samples, flush=True)
    for index, camera in enumerate(cameras, start=1):
        scene.camera = camera
        try:
            inspect_camera(scene, camera)
        except (RuntimeError, ValueError, TypeError, AttributeError) as error:
            print("SIGHTLINES_UNAVAILABLE", str(error)[:160], flush=True)
        output = destination / ("view-%02d.png" % index)
        scene.render.filepath = str(output)
        start = time.monotonic()
        result = bpy.ops.render.render(write_still=True)
        if "FINISHED" not in result or not output.is_file() or not output.stat().st_size:
            raise RuntimeError("Missing preview for " + camera.name)
        print("PREVIEW", camera.name, output.name, round(time.monotonic() - start, 2), "s", flush=True)
        try:
            inspect_light(output)
        except (RuntimeError, ValueError, TypeError, AttributeError) as error:
            print("LIGHT_CHECK_UNAVAILABLE", str(error)[:160], flush=True)


if __name__ == "__main__":
    main()`;

export function sceneSkill(id: string, file?: string) {
  if (id === "relay-realityscan" || (id === "relay-blender" && file === "quick_primitives.py")) {
    const name = file || "SKILL.md";
    if (id === "relay-realityscan" && !["SKILL.md", "align.cjs", "mesh.cjs", "fragment.py", "landmarks.cjs"].includes(name)) {
      throw new Error("Unknown built-in skill file.");
    }
    const path = join(/* turbopackIgnore: true */ process.cwd(), "skills", id, name);
    const content = readFileSync(/* turbopackIgnore: true */ path, "utf8").replaceAll("\r", "").trimEnd();
    return { id, file: name, content, ...(name !== "SKILL.md" && { helperPath: path }) };
  }
  const content = guides.get(id);
  if (!content) return;
  if (id === "relay-blender" && file === "cycles_preview.py") return { id, file, content: cyclesPreview };
  if (file && file !== "SKILL.md") throw new Error("Unknown built-in skill file.");
  return { id, file: "SKILL.md", content };
}
