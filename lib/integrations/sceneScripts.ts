// Source is fixed. No user text or MCP response is interpolated as executable Python.
const actors = `import unreal, json
u = unreal.UnrealEditorSubsystem
editor = unreal.get_editor_subsystem(u)
world = editor.get_game_world()
pc = unreal.GameplayStatics.get_player_controller(world, 0) if world else None
pawn = pc.get_controlled_pawn() if pc else None
`;

const editorState = actors + `system = unreal.SystemLibrary
read = system.get_console_variable_int_value
probe = getattr(unreal, 'RelaySceneProbe', None)
import re
level = None if world else editor.get_editor_world()
map_path = re.sub(r'([/.])UEDPIE_[0-9]+_', r'\\1', world.get_path_name()) if world else level.get_path_name() if level else ''
pos = pawn.get_actor_location() if pawn else None
motion = pawn.get_movement_component() if isinstance(pawn, unreal.Character) else None
state = dict(project=unreal.Paths.get_project_file_path(), version=system.get_engine_version(),
    map=map_path, game=world.get_path_name() if world else '',
    rt=read('r.RayTracing'), pt=read('r.PathTracing'),
    pawn=pawn.get_path_name() if pawn else '', location=[pos.x,pos.y,pos.z] if pos else [],
    character=bool(isinstance(pawn, unreal.Character)),
    relayWalk=bool(pawn and isinstance(pawn, getattr(unreal, 'RelayWalkCharacter', ()))),
    walking=bool(motion and motion.is_moving_on_ground() and pawn.get_actor_enable_collision()),
    lights=len(unreal.GameplayStatics.get_all_actors_of_class(world,unreal.Light)) if world else 0,
    view=probe.viewport_state(pawn) if pawn and probe else 'unknown',
    camera=pc.get_view_target().get_path_name() if pc and pc.get_view_target() else '')
`;
export const inspectEditor = editorState + 'json.dumps(state)';

// Inspect effective component overrides on explicit preflight only. Never scan geometry in viewport polling.
export const inspectImport = editorState + `def relay_materials(scene):
    meshes=slots=missing=0
    examples=[]
    truncated=False
    for actor in unreal.GameplayStatics.get_all_actors_of_class(scene, unreal.StaticMeshActor):
        comp=actor.static_mesh_component
        if not comp or not comp.static_mesh: continue
        if meshes >= 2048 or slots >= 8192:
            truncated=True
            break
        meshes+=1
        for i,slot in enumerate(comp.static_mesh.static_materials):
            if slots >= 8192:
                truncated=True
                break
            slots+=1
            if comp.get_material(i) is not None: continue
            missing+=1
            if len(examples)<4:
                examples.append(dict(actor=actor.get_name()[:96],slot=str(slot.material_slot_name)[:96]))
    return dict(meshes=meshes,slots=slots,missing=missing,examples=examples,truncated=truncated)
if world or level:
    state["materials"]=relay_materials(world or level)
utils=getattr(unreal, "EditorLoadingAndSavingUtils", None)
dirty_assets=getattr(utils,"get_dirty_content_packages",None)
dirty_maps=getattr(utils,"get_dirty_map_packages",None)
if dirty_assets and dirty_maps:
    state["unsaved"]=dict(content=len(dirty_assets()),maps=len(dirty_maps()))
json.dumps(state)`;

export const startPie = `import unreal
unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).editor_request_begin_play()
'requested'`;

/** Only dismiss the temporary Content Browser drawer, never toggle a window or close a tab. */
export const dismissDrawer = actors + `probe = getattr(unreal, 'RelaySceneProbe', None)
dismiss = getattr(probe, 'dismiss_content_drawer', None)
'dismissed' if pawn and dismiss and dismiss(pawn) else 'unchanged'`;

export const walkForward = actors + `import time
def relay_input(target):
    # Background PIE may tick at 3 Hz. Issue one input immediately and measure subsequent ticks in game time.
    deadline=time.monotonic()+1.5
    remaining=0.16
    def step():
        if target.get_controller() and target.get_movement_component().is_moving_on_ground():
            target.add_movement_input(target.get_actor_forward_vector(), 1.0)
            return True
        return False
    def move(dt):
        nonlocal remaining
        try:
            remaining -= max(dt, 0.001)
            if remaining > 0 and time.monotonic() < deadline and step():
                return
        except Exception:
            pass
        unreal.unregister_slate_post_tick_callback(handle)
    if step():
        handle=unreal.register_slate_post_tick_callback(move)
relay_input(pawn)
'input'`;

/** Face an explicit world-space subject without teleporting the test character or editing the level. */
export const lookAt = ([x, y, z]: [number, number, number]) => actors + `focus = unreal.Vector(${x}, ${y}, ${z})
origin = pawn.get_actor_location()
rotation = unreal.MathLibrary.find_look_at_rotation(origin, focus)
pc.set_control_rotation(rotation)
'aimed'`;

export const switchView = (pathTracing: boolean) => actors
  + `if not unreal.RelaySceneProbe.select_viewport_mode(pawn, ${pathTracing ? "True" : "False"}): raise RuntimeError('No supported PIE viewport')
'requested'`;

// The editor owns the release callback even when the caller disconnects during the test.
export const walkKey = actors + `import time
def relay_walk_press(target):
    if not isinstance(target,unreal.RelayWalkCharacter): raise RuntimeError('Expected RelayWalkCharacter')
    deadline=time.monotonic()+0.20
    def release(dt):
        if time.monotonic()<deadline: return
        try:
            target.test_walk_input(False, False)
        finally:
            unreal.unregister_slate_post_tick_callback(handle)
    handle=unreal.register_slate_post_tick_callback(release)
    if not target.test_walk_input(False, True): raise RuntimeError('No local PIE controller')
relay_walk_press(pawn)
'requested'`;

export const modeKey = (pathTracing: boolean) => actors + `if not isinstance(pawn,unreal.RelayWalkCharacter):
    raise RuntimeError('Expected RelayWalkCharacter')
if unreal.RelaySceneProbe.viewport_state(pawn) != '${pathTracing ? "lit" : "pathtracing"}':
    raise RuntimeError('Viewport mode changed before P test')
if not pawn.test_walk_input(True, True): raise RuntimeError('No local PIE controller')
if not pawn.test_walk_input(True, False): raise RuntimeError('No local PIE controller')
'requested'`;

export function selectCamera(label?: string) {
  return actors + (label
    ? `views = [x for x in unreal.GameplayStatics.get_all_actors_of_class(world, unreal.CameraActor)
         if x.get_actor_label() == ${JSON.stringify(label)}]
if len(views) != 1: raise RuntimeError('Expected one camera with that label')
target = views[0]\n`
    : "target = pawn\n") + `pc.set_view_target_with_blend(target, 0.0)
target.get_path_name()`;
}

export const inspectBlender = `import bpy, json
s = bpy.context.scene
print(json.dumps(dict(version=bpy.app.version_string, file=bpy.data.filepath,
    units=s.unit_settings.system, scale=s.unit_settings.scale_length, objects=len(s.objects),
    engine=s.render.engine, cameras=[c.name for c in s.objects if c.type == 'CAMERA'][:32],
    lights=sum(c.type == 'LIGHT' for c in s.objects), dirty=bpy.data.is_dirty)))`;
