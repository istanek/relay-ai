"""Transfer a Relay static scene into its own UE map. Run Python in an isolated editor process.

Set RELAY_SCENE_PROJECT and RELAY_SCENE_MANIFEST to absolute paths. RELAY_SCENE_MODE:
sync and verify use -run=pythonscript. play and photo use -ExecutePythonScript, GPU and RelayViewport.
photo also needs hardware RT shadows and Lumen enabled. It writes ue-photo.json separately.
All transforms are exported in UE world centimetres and linear RGB. Assets are content addressed.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
import time
import traceback

import unreal as ue


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def key(value):
    return sha(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode())


def xyz(p):
    return [round(float(c), 4) for c in (p.x, p.y, p.z)]


def number(x, low, high):
    return type(x) in (float, int) and math.isfinite(x) and low <= x <= high


def vector(value, n=3, low=-1e7, high=1e7):
    return isinstance(value, list) and len(value) == n and all(number(c, low, high) for c in value)


texture_prefix = {"texture": "T_", "normalTexture": "TN_", "roughnessTexture": "TR_"}


def validate():
    require(data["version"] == 1 and re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{0,47}", data["sceneId"]),
            "Expected version 1 and a safe sceneId")
    require(re.fullmatch(r"[a-f0-9]{64}", data["revision"]), "Missing revision")
    require(data["revision"] == key({k:v for k,v in data.items() if k != "revision"}), "Stale revision")
    for group, limit in (("lights", 128), ("materials", 512), ("meshes", 4096)):
        names = [entry["id"] for entry in data[group]]
        require(len(names) <= limit and all(isinstance(s, str) and 0 < len(s) <= 160 and s.isprintable()
                                           for s in names), "Invalid " + group)
        require(len(names) == len(set(s.casefold() for s in names)), "Duplicate ID " + group)
    require(data["meshes"], "Empty scene")
    for mat in data["materials"]:
        require(vector(mat["color"], low=0, high=1)
                and all(number(mat[p], 0, 1) for p in ("roughness", "metallic", "opacity"))
                and number(mat["emission"], 0, 1e5), "Bad PBR " + mat["id"])
        if "emissionColor" in mat:
            require(vector(mat["emissionColor"], low=0, high=1e5), "Invalid emission color")
        for role in texture_prefix:
            if role not in mat:
                continue
            name = mat[role]
            require(isinstance(name, str) and re.fullmatch(r"[a-f0-9]{64}\.(?:jpg|jpeg|png)", name),
                    "Invalid image name for " + role)
            path = (folder / name).resolve(strict=True)
            require(path.is_relative_to(folder) and path.name == name and path.is_file()
                    and 0 < path.stat().st_size <= 67108864, "Use a local texture under the manifest folder")
            texture = (str(path), sha(path.read_bytes()))
            require(path.stem == texture[1], "Texture bytes changed after export")
            if role == "texture":
                textures[mat["id"]] = texture
            else:
                detail_maps.setdefault(mat["id"], {})[role] = texture
    require(sum(len(m["triangles"]) for m in data["meshes"]) <= 4_000_000, "Split large scenes")
    material_ids = {m["id"] for m in data["materials"]}
    for mesh in data["meshes"]:
        require(mesh["hash"] == key({k:v for k,v in mesh.items() if k != "hash"}), "Stale mesh hash")
        count = len(mesh["vertices"])
        require(mesh["material"] in material_ids and isinstance(mesh["collision"], bool), "Bad mesh properties")
        require(count == len(mesh["normals"]) == len(mesh["uv0"]) and count > 2 and mesh["triangles"]
                and all(vector(v) for v in mesh["vertices"]) and all(vector(n) for n in mesh["normals"])
                and all(vector(uv, 2) for uv in mesh["uv0"])
                and all(len(t) == 3 and all(type(i) == int and 0 <= i < count for i in t)
                        and len(set(t)) == 3 for t in mesh["triangles"]), "Bad buffers " + mesh["id"])
    for lamp in data["lights"]:
        require(vector(lamp["location"]) and vector(lamp["color"], low=0, high=1)
                and number(lamp["lumens"], 0, 1e7) and number(lamp["radius"], 0, 1000), "Bad light")
        require(lamp.get("type", "point") in ("point", "spot"), "Unsupported light type")
        if lamp.get("type") == "spot":
            require(vector(lamp["direction"]) and abs(math.hypot(*lamp["direction"]) - 1) < .001
                    and number(lamp["outerAngle"], 1, 89)
                    and number(lamp["innerAngle"], 0, lamp["outerAngle"]), "Invalid spotlight")
    require(vector(cam["location"]) and vector(cam["target"]) and cam["location"] != cam["target"]
            and number(cam["fov"], 5, 170) and all(type(cam[d]) == int and 64 <= cam[d] <= 8192
            for d in ("width", "height")), "Bad camera")
    require(vector(player["location"]) and number(player["yaw"], -360, 360), "Bad start")


def save(obj):
    require(assets.save_loaded_asset(obj, only_if_is_dirty=False), "Failed saving " + obj.get_path_name())


def channel_settings(role):
    if role == "normalTexture":
        return (ue.MaterialProperty.MP_NORMAL, ue.MaterialSamplerType.SAMPLERTYPE_NORMAL,
                dict(srgb=False, compression_settings=ue.TextureCompressionSettings.TC_NORMALMAP,
                     flip_green_channel=True))
    return (ue.MaterialProperty.MP_ROUGHNESS, ue.MaterialSamplerType.SAMPLERTYPE_MASKS,
            dict(srgb=False, compression_settings=ue.TextureCompressionSettings.TC_MASKS))


def load_texture(entry, role):
    name_id = entry["id"]
    path, digest = textures[name_id] if role == "texture" else detail_maps[name_id][role]
    name = texture_prefix[role] + digest[:24]
    asset = library + "/" + name
    fresh_asset = not assets.does_asset_exist(asset)
    if fresh_asset:
        task = ue.AssetImportTask()
        for field, value in dict(filename=path, automated=True, save=True, replace_existing=False,
                                 destination_path=library, destination_name=name).items():
            task.set_editor_property(field, value)
        factory.import_asset_tasks([task])
    image = assets.load_asset(asset)
    require(isinstance(image, ue.Texture2D), "Texture import failed " + name)
    if role != "texture" and fresh_asset:
        for field, value in channel_settings(role)[2].items():
            image.set_editor_property(field, value)
        save(image)
    return image


def material(entry, path):
    if assets.does_asset_exist(path):
        return assets.load_asset(path)
    mat = factory.create_asset(path.rsplit("/", 1)[1], library, ue.Material, ue.MaterialFactoryNew())
    require(mat, "Material creation failed")
    edit = ue.MaterialEditingLibrary
    prop = ue.MaterialProperty

    def node(cls, x, y, **params):
        obj = edit.create_material_expression(mat, cls, x, y)
        for k, v in params.items():
            obj.set_editor_property(k, v)
        return obj

    def plug(obj, pin, output=""):
        require(edit.connect_material_property(obj, output, pin), "Cannot wire " + str(pin))

    mat.set_editor_property("two_sided", True)
    if entry["opacity"] < 1:
        mat.set_editor_property("blend_mode", ue.BlendMode.BLEND_TRANSLUCENT)
        plug(node(ue.MaterialExpressionConstant, -350, 480, r=entry["opacity"]), prop.MP_OPACITY)
    rgb = ue.LinearColor(*entry["color"], 1)
    base = node(ue.MaterialExpressionConstant3Vector, -750, -150, constant=rgb)
    if entry.get("texture"):
        tex = node(ue.MaterialExpressionTextureSample, -750, 30, texture=load_texture(entry, "texture"))
        tint = node(ue.MaterialExpressionMultiply, -440, -60)
        require(edit.connect_material_expressions(tex, "RGB", tint, "A") and
                edit.connect_material_expressions(base, "", tint, "B"), "Cannot wire texture")
        base = tint
    plug(base, prop.MP_BASE_COLOR)
    if not entry.get("roughnessTexture"):
        plug(node(ue.MaterialExpressionConstant, -350, 120, r=entry["roughness"]), prop.MP_ROUGHNESS)
    for role in detail_maps.get(entry["id"], {}):
        pin, sampler, _ = channel_settings(role)
        tex = node(ue.MaterialExpressionTextureSample, -750, 355 if role == "roughnessTexture" else 655,
                   texture=load_texture(entry, role), sampler_type=sampler)
        plug(tex, pin, "R" if role == "roughnessTexture" else "RGB")
    plug(node(ue.MaterialExpressionConstant, -350, 235, r=entry["metallic"]), prop.MP_METALLIC)
    if entry["emission"] > 0:
        emission = ue.LinearColor(*(x * entry["emission"] for x in entry.get("emissionColor", entry["color"])), 1)
        plug(node(ue.MaterialExpressionConstant3Vector, -350, 350, constant=emission), prop.MP_EMISSIVE_COLOR)
    # A NullRHI commandlet serializes the graph. The subsequent GPU editor compiles it on load.
    save(mat)
    return mat


def static_mesh(entry, path, mat):
    if assets.does_asset_exist(path):
        return assets.load_asset(path)
    raw = ue.GeometryScriptSimpleMeshBuffers(**{p:entry[p] for p in ("vertices", "triangles", "normals", "uv0")})
    dynamic = ue.DynamicMesh()
    dynamic.append_buffers_to_mesh(raw)
    opts = ue.GeometryScriptCreateNewStaticMeshAssetOptions(
        enable_collision=entry["collision"], collision_mode=ue.CollisionTraceFlag.CTF_USE_COMPLEX_AS_SIMPLE,
        enable_recompute_normals=False, enable_recompute_tangents=True)
    mesh, status = ue.GeometryScript_NewAssetUtils.create_new_static_mesh_asset_from_mesh(dynamic, path, opts)
    require(mesh, "Mesh creation failed " + path + " " + str(status))
    mesh.set_material(0, mat)
    save(mesh)
    return mesh


def plan():
    items = {}
    for m in data["meshes"]:
        geometry = key([m, material_paths[m["material"]]])
        items["mesh:" + m["id"]] = (ue.StaticMeshActor, m, geometry)
    for lamp in data["lights"]:
        cls = ue.SpotLight if lamp.get("type") == "spot" else ue.PointLight
        items["light:" + lamp["id"]] = (cls, lamp, key(lamp))
    for name, cls, params in [("camera", ue.CameraActor, cam), ("start", ue.PlayerStart, player),
                              ("post", ue.PostProcessVolume, {"version":1})]:
        items[name] = (cls, params, key(params))
    return items


def managed():
    by_id = {}
    for actor in actors.get_all_level_actors():
        tags = [str(x) for x in actor.tags]
        if tags and tags[0] == owner:
            require(len(tags) >= 3 and tags[1] not in by_id, "Corrupt or duplicate managed actor")
            by_id[tags[1]] = actor
    return by_id


def create(name, cls, entry, signature):
    p = ue.Vector(*entry.get("location", [0, 0, 0]))
    rotation = ue.Rotator(yaw=entry.get("yaw", 0))
    if cls == ue.CameraActor:
        rotation = ue.MathLibrary.find_look_at_rotation(p, ue.Vector(*entry["target"]))
    elif cls == ue.SpotLight:
        rotation = ue.MathLibrary.find_look_at_rotation(ue.Vector(), ue.Vector(*entry["direction"]))
    actor = actors.spawn_actor_from_class(cls, p, rotation)
    require(actor, "Failed to create " + name)
    actor.set_actor_label("Relay_" + re.sub("[^a-zA-Z0-9_]", "_", name))
    actor.set_folder_path("Relay/" + name.split(":")[0])
    actor.set_editor_property("tags", [owner, "ID" + key(name), "Asset" + signature])
    if cls == ue.StaticMeshActor:
        comp = actor.static_mesh_component
        comp.set_static_mesh(meshes[signature])
        comp.set_collision_profile_name("BlockAll" if entry["collision"] else "NoCollision")
    elif cls == ue.CameraActor:
        camera = actor.get_component_by_class(ue.CameraComponent)
        camera.set_field_of_view(entry["fov"])
        camera.set_aspect_ratio(entry["width"] / entry["height"])
        camera.set_constraint_aspect_ratio(True)
    elif cls in (ue.PointLight, ue.SpotLight):
        comp = actor.get_component_by_class(ue.PointLightComponent)
        comp.set_mobility(ue.ComponentMobility.MOVABLE)
        comp.set_editor_property("intensity_units", ue.LightUnits.LUMENS)
        comp.set_attenuation_radius(1600.0)
        comp.set_source_radius(entry["radius"])
        comp.set_light_color(ue.LinearColor(*entry["color"], 1))
        comp.set_intensity(entry["lumens"])
        if cls == ue.SpotLight:
            comp.set_outer_cone_angle(entry["outerAngle"])
            comp.set_inner_cone_angle(entry["innerAngle"])
    elif cls == ue.PostProcessVolume:
        actor.set_editor_property("unbound", True)
        settings = actor.get_editor_property("settings")
        for field, value in [("path_tracing_samples_per_pixel", 64), ("path_tracing_enable_denoiser", True),
                             ("auto_exposure_bias", 0.1), ("motion_blur_amount", 0.0)]:
            settings.set_editor_property("override_" + field, True)
            settings.set_editor_property(field, value)
        actor.set_editor_property("settings", settings)


def sync():
    materials = {m["id"]:material(m, material_paths[m["id"]]) for m in data["materials"]}
    for cls, m, sig in expected.values():
        if cls == ue.StaticMeshActor:
            meshes[sig] = static_mesh(m, library + "/S_" + sig[:24], materials[m["material"]])
    old = managed()
    counts = dict(created=0, updated=0, retained=0, removed=0)
    for name, (cls, entry, signature) in expected.items():
        found = old.pop("ID" + key(name), None)
        if found and str(found.tags[2]) == "Asset" + signature:
            counts["retained"] += 1
            continue
        if found:
            require(actors.destroy_actor(found), "Could not replace " + name)
        create(name, cls, entry, signature)
        counts["updated" if found else "created"] += 1
    for actor in old.values():
        require(actors.destroy_actor(actor), "Could not remove stale owned actor")
        counts["removed"] += 1
    if fresh:
        settings.set_editor_property("default_game_mode", ue.RelayWalkGameMode.static_class())
    tags = [str(t) for t in settings.tags if not str(t).startswith("RelayRevision_")]
    if fresh:
        tags.append(owner + "_world")
    revision = "RelayRevision_" + fingerprint
    if revision not in map(str, settings.tags) or counts["retained"] != len(expected) or counts["removed"]:
        settings.set_editor_property("tags", tags + [revision])
        require(ue.EditorLoadingAndSavingUtils.save_map(world, map_path), "Save failed")
    return counts


def inspect():
    current = managed()
    issues = []
    rows = []
    camera = {}
    source_ids = {v:k for k,v in material_paths.items()}
    bindings, channel_bindings = {}, {}
    def check(ok, detail):
        if not ok:
            issues.append(detail)
    check("RelayRevision_" + fingerprint in map(str, settings.tags), "Stale manifest or textures")
    check(settings.get_editor_property("default_game_mode") == ue.RelayWalkGameMode.static_class(), "Walk game mode")
    for name, (cls, entry, signature) in expected.items():
        actor = current.pop("ID" + key(name), None)
        if not actor or not isinstance(actor, cls):
            issues.append("Missing or wrong class " + name)
            continue
        check(str(actor.tags[2]) == "Asset" + signature, "Stale " + name)
        check((actor.get_actor_location()-ue.Vector(*entry.get("location", [0,0,0]))).length() < 0.05, "Moved " + name)
        if cls == ue.StaticMeshActor:
            check((actor.get_actor_scale3d()-ue.Vector(1,1,1)).length() < .00001
                  and (actor.get_actor_forward_vector()-ue.Vector(1,0,0)).length() < .00001
                  and (actor.get_actor_up_vector()-ue.Vector(0,0,1)).length() < .00001, "Transform " + name)
            c = actor.static_mesh_component
            mesh = c.static_mesh
            if not mesh:
                issues.append("Unbound mesh " + name)
                continue
            mat = c.get_material(0)
            slot = mat.get_path_name().split(".")[0] if mat else ""
            center, ext = actor.get_actor_bounds(False)
            bounds = [xyz(center-ext), xyz(center+ext)]
            src = [list(map(op, zip(*entry["vertices"]))) for op in (min, max)]
            check(all(abs(a-b) < .15 for A,B in zip(bounds, src) for a,b in zip(A,B)), "Bounds " + name)
            check(mesh.get_path_name().split(".")[0] == library + "/S_" + signature[:24], "Mesh " + name)
            check(len(mesh.static_materials) == 1 and material_paths[entry["material"]] == slot, "Material " + name)
            check(str(c.get_collision_profile_name()) == ("BlockAll" if entry["collision"] else "NoCollision"), "Collision " + name)
            if mat and slot not in bindings:
                # The renderer's texture cache can be empty in a NullRHI commandlet.
                expressions = ue.MaterialEditingLibrary.get_material_expressions(mat)
                used = [node.get_editor_property("texture") for node in expressions
                        if isinstance(node, ue.MaterialExpressionTextureSample)]
                bindings[slot] = [texture.get_path_name().split(".")[0] for texture in used if texture]
                channel_bindings[slot] = {}
                for role, (_, expected_hash) in detail_maps.get(entry["material"], {}).items():
                    pin, sampler, options = channel_settings(role)
                    node = ue.MaterialEditingLibrary.get_material_property_input_node(mat, pin)
                    texture = node.get_editor_property("texture") if isinstance(node, ue.MaterialExpressionTextureSample) else None
                    reference = library + "/" + texture_prefix[role] + expected_hash[:24]
                    valid = (texture and texture.get_path_name().split(".")[0] == reference
                             and node.get_editor_property("sampler_type") == sampler
                             and all(texture.get_editor_property(k) == v for k, v in options.items()))
                    check(valid, "Wrong " + role + " settings or binding for " + name)
                    if valid:
                        channel_bindings[slot][role + "Sha256"] = expected_hash
            digest = textures.get(entry["material"], ("", None))[1]
            bound = digest and library + "/T_" + digest[:24] in bindings.get(slot, [])
            check(not digest or bound, "Texture " + name)
            triangles = mesh.get_num_triangles(0)
            check(triangles == len(entry["triangles"]), "LOD0 triangle count " + name)
            rows.append(dict(id=entry["id"], mesh=mesh.get_name(), triangles=triangles,
                             material=slot, boundsCm=bounds,
                             actor=actor.get_name(), materialId=source_ids.get(slot),
                             textureSha256=digest if bound else None,
                             collision=c.get_collision_enabled() != ue.CollisionEnabled.NO_COLLISION,
                             **channel_bindings.get(slot, {})))
        elif cls == ue.CameraActor:
            c = actor.get_component_by_class(ue.CameraComponent)
            direction = ue.Vector(*entry["target"]) - actor.get_actor_location()
            camera = dict(actor=actor.get_name(), location=xyz(actor.get_actor_location()),
                          forward=xyz(actor.get_actor_forward_vector()), fov=c.field_of_view, aspect=c.aspect_ratio)
            check(actor.get_actor_forward_vector().dot(direction) >= .99999 * direction.length()
                  and abs(c.field_of_view - entry["fov"]) < .01
                  and abs(c.aspect_ratio - entry["width"]/entry["height"]) < .0001, "Camera mismatch")
        elif cls in (ue.PointLight, ue.SpotLight):
            c = actor.get_component_by_class(ue.PointLightComponent)
            check(abs(c.intensity - entry["lumens"]) < .1, "Intensity " + name)
            if cls == ue.SpotLight:
                check((actor.get_actor_forward_vector() - ue.Vector(*entry["direction"])).length() < .001
                      and abs(c.inner_cone_angle - entry["innerAngle"]) < .01
                      and abs(c.outer_cone_angle - entry["outerAngle"]) < .01, "Spotlight " + name)
    check(not current, "Stale actors")
    utils = ue.EditorLoadingAndSavingUtils
    dirty = [p.get_name() for p in [*utils.get_dirty_content_packages(), *utils.get_dirty_map_packages()]
             if p.get_name().startswith(directory + "/")]
    check(not dirty, "Unsaved scene packages")
    return dict(passed=not issues, issues=issues, meshes=rows, camera=camera, checkedActors=len(expected), dirty=dirty)


def write_report(**values):
    path = folder / ("ue-" + mode + ".json")
    require(not path.is_symlink(), "Invalid report path")
    report = dict(sceneId=data["sceneId"], revision=data["revision"], manifestSha256=sha(raw_document),
                  map=map_path, mapSha256=sha(map_file.read_bytes()), project=project.name,
                  engine=ue.SystemLibrary.get_engine_version(), **values)
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as handle:
        handle.write(json.dumps(report, indent=2, allow_nan=False).encode())
    os.replace(handle.name, path)
    ue.log("RELAY_SCENE " + str(path) + " passed=" + str(report["passed"]))


project = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.get_project_file_path())).resolve(strict=True)
require(project == Path(os.environ["RELAY_SCENE_PROJECT"]).resolve(strict=True), "Unexpected project")
mode = os.environ["RELAY_SCENE_MODE"]
require(mode in ("sync", "verify", "play", "photo"), "Expected sync, verify, play or photo")
gpu = mode in ("play", "photo")
cmd = ue.SystemLibrary.get_command_line().lower()
require(("-executepythonscript=" if gpu else "-run=pythonscript") in cmd,
        "Use an isolated commandlet, or -ExecutePythonScript for PIE")
manifest = Path(os.environ["RELAY_SCENE_MANIFEST"]).resolve(strict=True)
folder = manifest.parent
require(manifest.stat().st_size <= 512 * 1024**2, "Split large manifests")
raw_document = manifest.read_bytes()
data = json.loads(raw_document)
cam, player = data["camera"], data["player"]
textures, detail_maps = {}, {}
validate()
# The new maps are already pinned by their exact digest file names in the document.
# Keep the map fingerprint stable when opening a legacy project.
fingerprint = key([sha(raw_document), sorted((k, v[1]) for k,v in textures.items())])
owner = "RelaySync1_" + data["sceneId"]
directory = "/Game/RelayScenes/" + data["sceneId"]
library = directory + "/Assets"
map_path = directory + "/Scene"
map_file = project.parent / "Content" / "RelayScenes" / data["sceneId"] / "Scene.umap"
material_paths = {m["id"]:library + "/M_" + key([m, textures.get(m["id"], ("", ""))[1]])[:24]
                  for m in data["materials"]}
meshes = {}
expected = plan()
assets = ue.EditorAssetLibrary
actors = ue.get_editor_subsystem(ue.EditorActorSubsystem)
editor = ue.get_editor_subsystem(ue.UnrealEditorSubsystem)
factory = ue.AssetToolsHelpers.get_asset_tools()
levels = ue.get_editor_subsystem(ue.LevelEditorSubsystem)
require(not editor.get_game_world(), "Use a separate editor process")
fresh = not map_file.exists() and not assets.does_asset_exist(map_path)
if fresh:
    require(mode == "sync", "Run sync before verification")
    world = ue.EditorLoadingAndSavingUtils.new_blank_map(False)
else:
    world = ue.EditorLoadingAndSavingUtils.load_map(map_path)
    require(world and world.get_path_name() == map_path + ".Scene", "Wrong map")
settings = world.get_world_settings()
require(fresh or owner + "_world" in map(str, settings.tags), "Refusing an unmanaged map")
changes = sync() if mode == "sync" else {}
summary = inspect()
if not gpu or not summary["passed"]:
    write_report(changes=changes, **summary)
require(summary["passed"], "Readback issues " + str(summary["issues"][:8]))


def pass_seconds(seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        yield


def game():
    w = editor.get_game_world()
    pc = ue.GameplayStatics.get_player_controller(w, 0) if w else None
    return w, pc, pc.get_controlled_pawn() if pc else None


def photo_settings(w):
    # These console overrides apply to this isolated capture process only.
    overrides = {
        "r.RayTracing.Shadows.SamplesPerPixel": 4,
        "r.PathTracing.MaxBounces": 12,
        "r.PathTracing.SamplesPerPixel": 512,
        "r.PathTracing.Denoiser": 1,
    }
    for prop, value in overrides.items():
        ue.SystemLibrary.execute_console_command(w, f"{prop} {value}")
    expected = {"r.RayTracing": 1, "r.PathTracing": 1, "r.Lumen.HardwareRayTracing": 1,
                "r.DynamicGlobalIlluminationMethod": 1, "r.ReflectionMethod": 1, "r.RayTracing.Shadows": 1,
                **overrides}
    actual = {k: ue.SystemLibrary.get_console_variable_int_value(k) for k in expected}
    require(actual == expected, "Expected hardware RT, Lumen and path tracing. Got " + str(actual))
    result["settings"] = actual


def screenshot(role, requested, target):
    directory = Path(ue.Paths.convert_relative_path_to_full(ue.Paths.screen_shot_dir())).resolve()
    known = set(directory.glob("*.png"))
    w, pc, pawn = game()
    require(pawn and pc.get_view_target() == target and ue.RelaySceneProbe.viewport_state(pawn) == requested,
            "Capture preconditions failed " + role)
    if role == "spawn":
        ue.SystemLibrary.execute_console_command(w, "Shot")
    else:
        # A regular Shot inherits the editor window size and its pillarboxing.
        longest = max(cam["width"], cam["height"])
        scale = 2400 / longest if mode == "photo" else min(1, 2560 / longest)
        width, height = (round(cam[d] * scale) for d in ("width", "height"))
        delay = 520 if mode == "photo" and role == "pt" else 72
        ue.SystemLibrary.execute_console_command(w, f"r.HighResScreenshotDelay {delay}")
        require(ue.SystemLibrary.get_console_variable_int_value("r.HighResScreenshotDelay") == delay,
                "Screenshot delay override failed")
        ue.SystemLibrary.execute_console_command(w, f"HighResShot {width}x{height}")
    while True:
        yield
        files = set(directory.glob("*.png")) - known
        if files:
            require(len(files) == 1, "Ambiguous screenshots")
            path = files.pop()
            yield from pass_seconds(.4)
            require(set(directory.glob("*.png")) - known == {path}, "Second viewport captured")
            image = path.read_bytes()
            require(image.startswith(bytes.fromhex("89504e470d0a1a0a")) and b"IEND" in image[-16:],
                    "Incomplete screenshot")
            dims = [int.from_bytes(image[i:i+4], "big") for i in (16,20)]
            require(role == "spawn" or dims == [width, height], "Incorrect capture dimensions")
            break
    require(game() == (w, pc, pawn) and pc.get_view_target() == target
            and ue.RelaySceneProbe.viewport_state(pawn) == requested, "Camera or mode changed " + role)
    result["shots"][role] = dict(file=path.relative_to(project.parent).as_posix(), sha256=sha(image), dimensions=dims,
                                  view=requested, camera=target.get_path_name(), at=xyz(pawn.get_actor_location()))
    if role != "spawn":
        result["shots"][role]["frameDelay"] = delay
    ue.log("RELAY_SHOT " + role + " " + str(path))


def play_test():
    yield from pass_seconds(1)
    levels.editor_request_begin_play()
    while not game()[2]:
        yield
    w, pc, pawn = game()
    require(isinstance(pawn, ue.RelayWalkCharacter), "Unexpected pawn")
    require(ue.RelaySceneProbe.viewport_state(pawn) == "lit", "Need Lit with hardware RT enabled")
    ue.RelaySceneProbe.dismiss_content_drawer(pawn)
    if mode == "photo":
        photo_settings(w)
    yield from pass_seconds(5)
    require(pawn.get_movement_component().is_moving_on_ground(), "Spawn is not grounded")
    origin = pawn.get_actor_location()
    require((origin - ue.Vector(*player["location"])).length() < 60, "Spawn moved away from PlayerStart")
    yield from screenshot("spawn", "lit", pawn)
    require(pawn.test_walk_input(False, True), "W down failed")
    # First-use shader compilation can stall a single frame for several hundred ms.
    stop = time.monotonic() + 4
    while (pawn.get_actor_location() - origin).length() < 45 and time.monotonic() < stop:
        yield
    require(pawn.test_walk_input(False, False), "W up failed")
    yield from pass_seconds(.5)
    loc = pawn.get_actor_location()
    result["movedCm"] = round((loc-origin).length(), 2)
    result["grounded"] = pawn.get_movement_component().is_moving_on_ground()
    cap = pawn.get_component_by_class(ue.CapsuleComponent)
    radius, half = cap.get_scaled_capsule_radius(), cap.get_scaled_capsule_half_height()
    up = ue.Vector(0,0,1)
    def sweep(end):
        return ue.SystemLibrary.capsule_trace_single_by_profile(
            w, origin+up, end+up, radius, half, cap.get_collision_profile_name(),
            False, [pawn], ue.DrawDebugTrace.NONE, True)
    result["clear"] = not bool(sweep(loc))
    result["blocked"] = False
    solids = {"ID" + key(name):m["id"] for name,(cls,m,_) in expected.items()
              if cls == ue.StaticMeshActor and m["collision"]}
    shoulder = origin + ue.Vector(0, 0, half * .6)
    for angle in (90, 180, 270, 0, 45, 135, 225, 315):
        r = math.radians(angle)
        offset = ue.Vector(math.cos(r), math.sin(r), 0) * 950
        hit = sweep(origin + offset)
        high = ue.SystemLibrary.line_trace_single_by_profile(
            w, shoulder, shoulder+offset, cap.get_collision_profile_name(),
            False, [pawn], ue.DrawDebugTrace.NONE, True)
        if hit and high:
            vals = hit.to_tuple() if hasattr(hit, "to_tuple") else ue.GameplayStatics.break_hit_result(hit)
            above = high.to_tuple() if hasattr(high, "to_tuple") else ue.GameplayStatics.break_hit_result(high)
            tags = list(map(str, vals[9].tags)) if vals[9] else []
            if len(tags) > 1 and tags[0] == owner and tags[1] in solids and vals[9] == above[9]:
                result.update(blocked=True, obstacle=vals[9].get_name(), sourceObstacle=solids[tags[1]],
                              impact=xyz(above[5]), capsuleImpact=xyz(vals[5]), heading=angle)
                break
    targets = [a for a in ue.GameplayStatics.get_all_actors_of_class(w, ue.CameraActor)
               if "ID" + key("camera") in map(str, a.tags)]
    require(len(targets) == 1, "Missing matching camera")
    target = targets[0]
    pc.set_view_target_with_blend(target)
    yield from pass_seconds(4)
    yield from screenshot("lit", "lit", target)
    result["modes"].append(ue.RelaySceneProbe.viewport_state(pawn))
    for desired in ("pathtracing", "lit"):
        require(pawn.test_walk_input(True, True), "P down failed")
        yield from pass_seconds(.4)
        require(pawn.test_walk_input(True, False), "P up failed")
        yield from pass_seconds(.4)
        current = ue.RelaySceneProbe.viewport_state(pawn)
        result["modes"].append(current)
        require(current == desired, "Expected " + desired + " got " + current)
        if current == "pathtracing":
            yield from pass_seconds(4)
            yield from screenshot("pt", "pathtracing", target)
    require(result["movedCm"] > 5 and result["grounded"] and result["clear"] and result["blocked"],
            "Movement or collision test failed")
    levels.editor_request_end_play()
    while editor.get_game_world():
        yield


def on_tick(_dt):
    try:
        require(time.monotonic() < deadline, "PIE timeout")
        next(steps)
        return
    except StopIteration:
        result["passed"] = True
    except Exception:
        result.update(passed=False, error=traceback.format_exc())
        ue.log_error("RELAY_PLAY " + result["error"])
        if editor.get_game_world():
            levels.editor_request_end_play()
    ue.unregister_slate_post_tick_callback(handle)
    try:
        write_report(**result)
    finally:
        ue.EditorPythonScripting.set_keep_python_script_alive(False)
        ue.SystemLibrary.quit_editor()


if gpu:
    ue.EditorPythonScripting.set_keep_python_script_alive(True)
    result = dict(shots={}, modes=[], simulatedKeys=True)
    steps = play_test()
    deadline = time.monotonic() + (600 if mode == "photo" else 180)
    handle = ue.register_slate_post_tick_callback(on_tick)
