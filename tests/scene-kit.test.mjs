import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { tempWorkspace } from "./helpers.mjs";
import { createConversation, addMessage, closeDb } from "../lib/storage/db.ts";
import { sceneSkill } from "../lib/tools/sceneSkills.ts";
import { executeTool } from "../lib/tools/tools.ts";

const blender = "relay-blender", unreal = "relay-unreal";
const helpers = {
  [blender]: ["quick_primitives.py", "scene_kit.py", "dining_set.py", "scene_transfer.py"],
  [unreal]: ["scene_sync.py", "scene_check.cjs"],
};

test("read_skill exposes the packaged helper sources and rejects cross-skill and nested paths", async t => {
  const tmp = tempWorkspace();
  t.after(() => { closeDb(); tmp.cleanup(); });
  const { id: conversationId } = createConversation("Scene helpers");
  addMessage(conversationId, "user", "Build the dining room in Blender and Unreal Engine.");
  const ctx = { conversationId, workspace: tmp.path, endpoint: "test", model: "test-model" };
  const read = (id, file) => executeTool("read_skill", { id, file }, ctx);
  const bundle = readFileSync("scripts/bundle.mjs", "utf8");
  for (const [id, files] of Object.entries(helpers)) {
    const staged = bundle.match(new RegExp('"' + id + '"\\s*:\\s*\\[([^\\]]+)\\]'))?.[1];
    for (const file of files) {
      const { result } = await read(id, file);
      assert.equal(result.helperPath, resolve("skills", id, file));
      assert.equal(result.content, readFileSync(result.helperPath, "utf8").replaceAll("\r", "").trimEnd());
      assert.ok(staged?.includes(JSON.stringify(file)), "Missing standalone asset " + file);
      await assert.rejects(read(id === blender ? unreal : blender, file), /Unknown built-in skill file/);
    }
  }
  for (const file of ["../relay-unreal/scene_sync.py", "..\\relay-blender\\scene_kit.py", "./scene_kit.py",
    "nested/../dining_set.py", resolve("skills", blender, "scene_kit.py")]) {
    await assert.rejects(read(blender, file), /Unknown built-in skill file/);
  }
});

const setup = `import bpy, json, math, sys
from pathlib import Path
root = Path(__file__).parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(root))
from scene_kit import SceneKit, apply_patch
import dining_set, scene_transfer

def rejects(action, message):
    try:
        action()
    except ValueError as exc:
        assert message in str(exc), exc
    else:
        raise AssertionError("Expected failure: " + message)

bpy.ops.wm.read_factory_settings(use_empty=True)
kit = SceneKit()
kit.material("oak", (.32, .22, .1), texture=root / "wood.png", bump=.002)
kit.material("steel", (.1, .1, .1), metal=.9)
kit.material("diffuser", (1, .9, .8), emit=7)
for mat in ("seat", "frame", "plaster"):
    kit.material(mat, (.5, .4, .3))
proxy = kit.materials["seat"].node_tree.nodes.new("ShaderNodeBsdfPrincipled")
rejects(lambda: scene_transfer.pbr(kit.materials["seat"],root,[]), "Relay.PBR")
proxy.name = "Relay.PBR"
proxy.inputs["Roughness"].default_value = .8125
spec = dict(length=4, height=2.7, depth=.3, revision=4, openings=[
    dict(id="left", offsetMm=1000, widthMm=1000, sillMm=800, heightMm=1300),
    dict(id="right", offsetMm=2800, widthMm=700, sillMm=800, heightMm=1300)])
wall = kit.wall("Bay", spec, "plaster")
patch = dict(op="setOpening", baseRevision=4, wallId="Bay", openingId="left", sourceId="plan", offsetMm=1250, widthMm=1000)
original = wall.data
def solid(x):
    bpy.context.view_layer.update()
    return wall.ray_cast((x, -.2, 1.4), (0, 1, 0), distance=1)[0]
assert not solid(1.1) and solid(2.15)
preview = apply_patch(patch)
assert preview["dryRun"] and preview["revision"] == 5 and preview["dx"] == .25
assert original == wall.data and json.loads(wall["relay_wall"]) == spec and not wall.get("relay_needs_rebuild")
rejects(lambda: apply_patch(dict(patch, widthMm=1800), False), "overlaps")
rejects(lambda: apply_patch(dict(patch, widthMm=150.5), False), "integer")
rejects(lambda: apply_patch(dict(patch, sourceId=""), False), "source")
assert original == wall.data and not solid(1.1)
applied = apply_patch(patch, dry_run=False)
assert not applied["dryRun"] and json.loads(wall["relay_wall"]) == preview["wall"]
assert wall["relay_needs_rebuild"] == "left" and solid(1.1) and not solid(2.15)
assert wall.data.materials[0].name == "plaster" and wall["relay_collision"]
rejects(lambda: apply_patch(patch, False), "Stale revision")

proposal = dict(table=dict(center=[.1, 0], size=[2, .9, .75]),
    bench=dict(length=3, returnLength=2, seatDepth=.6, seatHeight=.45, backTop=1),
    chairs=[dict(yaw=0, center=[0,0]), dict(yaw=0, center=[1,0]), dict(yaw=90, center=[3,0])],
    pendant=dict(length=1.2, center=[0,0,.8]))
layout = dining_set.fit(proposal, 4, .8, 2.7)
assert proposal["bench"]["seatDepth"] == .6 and proposal["pendant"]["center"][2] == .8
assert layout["bench"]["seatDepth"] == .45 and math.isclose(layout["bench"]["backTop"], .74)
cx, cy = layout["table"]["center"]
assert layout["pendant"]["center"] == [cx, cy, .75+.94]
assert layout["chairs"][1]["center"][0] - layout["chairs"][0]["center"][0] >= .52
assert layout["chairs"][2]["center"][0] > cx + 1
rejects(lambda: dining_set.fit(proposal, 2, .8, 2.7), "bay")
rejects(lambda: dining_set.fit(proposal, 4, .5, 2.7), "sill")
rejects(lambda: dining_set.fit(proposal, 4, .8, 1.6), "pendant")
rejects(lambda: dining_set.fit(dict(proposal, chairs=[]), 4, .8, 2.7), "chairs")
dining_set.build(kit, layout, 2.7)
scene = bpy.context.scene
scene.camera = kit.camera("Dining", (2,-4,1), (2,0,1), 65)
scene.render.resolution_x, scene.render.resolution_y = 960, 640
start = bpy.data.objects.new("Relay.PlayerStart", None)
scene.collection.objects.link(start)
start.location, start.rotation_euler.z = (2,-3,.9), math.pi/2
bpy.ops.file.pack_all()
source = str(root / "Room.blend")
bpy.ops.wm.save_as_mainfile(filepath=source)
bpy.ops.wm.open_mainfile(filepath=source, use_scripts=False, load_ui=False)
rejects(lambda: scene_transfer.export("Dining"), "Rebuild opening dependents")
assert not (root / "scene.json").exists()
wall = bpy.context.scene.objects["Bay"]
gap = json.loads(wall["relay_wall"])["openings"][0]
kit = SceneKit()
kit.materials["oak"] = bpy.data.materials["oak"]
kit.box("Sill", "Sill", ((gap["offsetMm"]+gap["widthMm"]/2)/1000, 0, .78), (gap["widthMm"]/1000,.4,.04), "oak")
del wall["relay_needs_rebuild"]
bpy.ops.wm.save_as_mainfile(filepath=source)
`;

test("Blender validates then applies the wall patch, fits a dining set and exports the reopened scene", {
  skip: !process.env.RELAY_TEST_BLENDER,
}, async t => {
  const tmp = tempWorkspace();
  t.after(() => tmp.cleanup());
  const path = name => join(tmp.path, name);
  for (const file of ["scene_kit.py", "dining_set.py", "scene_transfer.py"]) {
    writeFileSync(path(file), sceneSkill(blender, file).content);
  }
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#af7642" } }).png().toBuffer();
  writeFileSync(path("wood.png"), png);
  writeFileSync(path("build.py"), setup);
  const run = (...args) => execFileSync(process.env.RELAY_TEST_BLENDER, ["--background", "--factory-startup",
    "--disable-autoexec", "--python-exit-code", "1", ...args], { windowsHide: true, timeout: 90000, encoding: "utf8" });
  run("--python", path("build.py"));
  const file = path("Room.blend");
  const sha = bytes => createHash("sha256").update(bytes).digest("hex");
  const saved = sha(readFileSync(file));
  assert.ok(!existsSync(path("view.json")));
  assert.match(run(file, "--python", path("scene_transfer.py"), "--", "Dining"), /RELAY_EXPORT/);
  const raw = readFileSync(path("scene.json")), scene = JSON.parse(raw), view = JSON.parse(readFileSync(path("view.json")));
  assert.equal(sha(readFileSync(file)), saved);
  assert.equal(view.sha256, saved);
  assert.equal(view.manifestSha256, sha(raw));
  assert.equal(view.revision, scene.revision);
  assert.match(scene.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(scene.camera, view.camera);
  assert.deepEqual(scene.camera.location, [200, 400, 100]);
  assert.ok(Math.abs(scene.camera.target[1] - 300) < .001);
  assert.ok(Math.abs(scene.camera.fov - 65) < .001);
  assert.deepEqual(scene.player.location, [200, 300, 90]);
  assert.ok(Math.abs(scene.player.yaw + 90) < .001);
  const oak = scene.materials.find(m => m.id === "oak");
  assert.equal(oak.texture, sha(png) + ".png");
  assert.deepEqual(readFileSync(path(oak.texture)), png);
  assert.ok(scene.warnings.includes("oak: linked Normal approximated"));
  assert.ok(scene.warnings.some(w => w.startsWith("seat:") && w.includes("Relay.PBR")));
  assert.equal(scene.materials.find(m => m.id === "seat").roughness, .8125);
  assert.ok(scene.meshes.some(m => m.id === "Bay.plaster.solid" && m.collision));
  assert.ok(scene.meshes.some(m => m.id === "Sill.oak.detail" && !m.collision));
  for (const group of ["Bench", "Chair_01", "Chair_02", "Chair_03", "Table", "Pendant"]) {
    assert.ok(scene.meshes.some(m => m.id.startsWith(group + ".")), group);
  }
  for (const m of scene.meshes) {
    assert.equal(m.vertices.length, m.uv0.length);
    assert.equal(m.vertices.length, m.normals.length);
    assert.ok(m.triangles.length && m.triangles.every(f => f.length === 3 && f.every(i => m.vertices[i])));
  }
});
