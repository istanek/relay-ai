---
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

## Synchronized static scenes
For automated house and interior builds, request read_skill with id relay-blender and file STUDIO.md.
The Director can transfer a verified Blender revision into an explicitly authorized Unreal project and recheck it.
For a measured Blender export read_skill file scene_sync.py and scene_check.cjs. Use an isolated UE project with Geometry Scripting,
Python Editor Script Plugin, Editor Scripting Utilities and matching RelayViewport. Start with the editor closed. Only use trusted
task-owned files. Set RELAY_SCENE_PROJECT and RELAY_SCENE_MANIFEST to absolute .uproject and scene.json paths for this process.
For each RELAY_SCENE_MODE sync then verify, run UnrealEditor-Cmd PROJECT -run=pythonscript -NullRHI -unattended -script=HELPER.
Use forward slashes and quote each argument with spaces. Check ue-sync.json and ue-verify.json after the separate processes exit.
For real game checks set RELAY_SCENE_MODE to play. Use UnrealEditor PROJECT -dx12 -RenderOffscreen -unattended -NoSound
-NoLiveCoding -NoAutoSave -ExecutePythonScript=HELPER. Review ue-play.json and inspect the actual saved frames.
For a separate production pass use the same GPU command with RELAY_SCENE_MODE=photo on a project with Lumen hardware RT and RT
shadows. Run node CHECKER MANIFEST PROJECT --photo, inspect ue-photo.json and compare both captures. Settings cannot prove convergence.
Run node CHECKER MANIFEST PROJECT for cross-checks, or append --static for a saved-map check without a gameplay claim.
Keep the full verification receipts and disclose approximated materials. Never treat a completed import as proof of play.
For live relay.unreal.preview use spawn:true with start:true on stopped PIE to capture a fresh, grounded player view before
movement or aiming. Check each labeled frame separately. Use the same camera for Lit and PT, distinct from the spawn proof.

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
repeat the probes. Report missing capabilities and failed checks honestly. Never substitute PNG existence or hash inequality for behavior.
