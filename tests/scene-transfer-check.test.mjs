import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { tempWorkspace } from "./helpers.mjs";
import checker from "../skills/relay-unreal/scene_check.cjs";
import { sceneWorkflow } from "../lib/integrations/sceneWorkflow.ts";
import { sceneChecks } from "../lib/review/verification.ts";
import { inspectEditor, startPie, walkForward, lookAt, switchView } from "../lib/integrations/sceneScripts.ts";

const hash = data => createHash("sha256").update(data).digest("hex");
const sceneId = "TestRoom", revision = hash("revision");
const camera = { id: "c", location: [0, 0, 1], target: [0, 1, 1], width: 96, height: 72, fov: 50 };
const mesh = "S_" + hash("mesh").slice(0, 24), mat = "M_" + hash("oak").slice(0, 24);
const texture = hash("texture");
const asset = "RelayScenes/TestRoom/Assets/";
const player = { location: [0, 0, 90], yaw: 0 };
const manifest = {
  version: 1, sceneId, revision, camera, player, lights: [], materials: [{ id: "oak", texture: texture + ".png" }],
  meshes: [{ id: "bench", material: "oak", vertices: [[20, 0, 0], [100, 0, 160], [20, 60, 0]], triangles: [[0, 1, 2]], collision: true }],
};
async function fixture(t) {
  const tmp = tempWorkspace();
  t.after(() => tmp.cleanup());
  function write(name, data) {
    const file = join(tmp.path, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return file;
  }
  const source = write("scene.json", manifest), project = write("Level.uproject", "{}");
  const manifestSha256 = hash(JSON.stringify(manifest));
  write("view.json", { version: 1, sceneId, revision, camera, blend: "scene.blend", sha256: hash("blend"), manifestSha256 });
  write("scene.blend", "blend");
  write("Content/RelayScenes/TestRoom/Scene.umap", "map");
  write(texture + ".png", "texture");
  for (const name of [mesh, mat, "T_" + texture.slice(0, 24)]) write("Content/" + asset + name + ".uasset", name);
  const base = { sceneId, revision, manifestSha256, passed: true, map: "/Game/RelayScenes/TestRoom/Scene",
    project: "Level.uproject", mapSha256: hash("map"), engine: "5.9" };
  const verify = { ...base, changes: {}, dirty: [], issues: [], checkedActors: 4, meshes: [{
    id: "bench", mesh, triangles: 1, materialId: "oak", material: "/Game/" + asset + mat, actor: "StaticMeshActor_1",
    boundsCm: [[20, 0, 0], [100, 60, 160]], textureSha256: texture, collision: true,
  }], camera: { actor: "CameraActor_0", location: camera.location, forward: [0, 1, 0], fov: 50, aspect: 4 / 3 } };
  const shots = {};
  for (const [i, role] of ["spawn", "lit", "pt"].entries()) {
    const raw = Buffer.alloc(96 * 72 * 3);
    for (let j = 0; j < raw.length; j++) raw[j] = (j + i) % 256;
    const png = await sharp(raw, { raw: { width: 96, height: 72, channels: 3 } }).png({ adaptiveFiltering: true }).toBuffer();
    const file = "Saved/Screenshots/WindowsEditor/" + role + ".png";
    write(file, png);
    shots[role] = { view: role === "pt" ? "pathtracing" : "lit", file, sha256: hash(png), dimensions: [96, 72],
      at: i ? [10, 0, 90] : player.location, camera: "Game:Level." + (i ? "CameraActor_0" : "RelayWalkCharacter_0") };
  }
  const play = { ...base, modes: ["lit", "pathtracing", "lit"], grounded: true, movedCm: 10, simulatedKeys: true,
    clear: true, blocked: true, obstacle: "StaticMeshActor_1", sourceObstacle: "bench", heading: 0,
    impact: [91.4, 0, 142.8], capsuleImpact: [65, 0, 90], shots };
  function run(verification = verify, gameplay = play, option) {
    write("ue-verify.json", verification);
    write("ue-play.json", gameplay);
    return checker.run(source, project, option);
  }
  return { write, verify, play, run, source, project, root: tmp.path };
}

test("scene_check handles separate reopen, role-keyed PIE and stale revisions", async t => {
  const { verify, play, run, source, project, write } = await fixture(t);
  assert.equal(run().play.obstacle, "bench");
  const cli = execFileSync(process.execPath, ["skills/relay-unreal/scene_check.cjs", source, project, "--static"], { encoding: "utf8" });
  assert.equal(JSON.parse(cli).play, null);
  assert.throws(() => run({ ...verify, changes: { retained: 4 } }), /separate verify/);
  assert.throws(() => run({ ...verify, revision: hash("old") }), /Stale revision/);
  assert.throws(() => run(verify, { ...play, revision: hash("old") }), /Stale revision/);
  assert.throws(() => run({ ...verify, dirty: ["/Game/Asset"] }), /Dirty/);
  assert.throws(() => run({ ...verify, camera: { ...verify.camera, forward: [0, -1, 0] } }), /Camera/);
  write("Content/RelayScenes/TestRoom/Scene.umap", "old map");
  assert.throws(() => run(), /stale map/);
  write("scene.blend", "edited");
  assert.throws(() => run(), /Blender file/);
  write("scene.json", { ...manifest, extra: true });
  assert.throws(() => run(), /Stale Blender export/);
});

test("photo requires its own live RT and PT settings, frame delays and matched high resolution pair", async t => {
  const { write, verify, play, run } = await fixture(t);
  const settings = {
    "r.RayTracing": 1, "r.PathTracing": 1, "r.Lumen.HardwareRayTracing": 1,
    "r.DynamicGlobalIlluminationMethod": 1, "r.ReflectionMethod": 1,
    "r.RayTracing.Shadows": 1, "r.RayTracing.Shadows.SamplesPerPixel": 4,
    "r.PathTracing.MaxBounces": 12, "r.PathTracing.SamplesPerPixel": 512, "r.PathTracing.Denoiser": 1,
  };
  const photo = structuredClone({ ...play, settings });
  const check = () => {
    write("ue-photo.json", photo);
    return run(verify, play, "--photo");
  };
  assert.throws(check, /capture delay/);
  photo.shots.lit.frameDelay = 72;
  photo.shots.pt.frameDelay = 520;
  assert.throws(check, /camera resolution/);
  for (const role of ["pt", "lit"]) {
    const shot = photo.shots[role];
    const png = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: role === "pt" ? "#8cbba8" : "#b46230" } })
      .composite([{ input: Buffer.from('<svg width="200" height="200"><rect width="180" height="180" fill="white"/></svg>') }])
      .png().toBuffer();
    shot.dimensions = [2400, 1800];
    shot.sha256 = hash(png);
    write(shot.file, png);
  }
  assert.deepEqual(check().play.settings, settings);
  for (const key of ["r.Lumen.HardwareRayTracing", "r.PathTracing.SamplesPerPixel", "r.PathTracing.Denoiser"]) {
    photo.settings[key] = 0;
    assert.throws(check, /Incorrect photo setting/);
    photo.settings[key] = settings[key];
  }
});

test("readback must cover each asset and match evaluated bounds, textures, materials and collision", async t => {
  const { verify, run, write } = await fixture(t);
  const change = fields => () => run({ ...verify, meshes: [{ ...verify.meshes[0], ...fields }] });
  assert.throws(() => run({ ...verify, meshes: [] }), /mesh count/);
  assert.throws(change({ materialId: "concrete" }), /Wrong material/);
  assert.throws(change({ textureSha256: null }), /Wrong texture/);
  assert.throws(change({ triangles: 2 }), /LOD0 triangle count/);
  assert.throws(change({ collision: false }), /Wrong collision/);
  assert.throws(change({ boundsCm: [[20, 0, 1], [100, 60, 160]] }), /bounds/);
  write(texture + ".png", "different");
  assert.throws(() => run(), /Texture bytes/);
});

test("PIE needs positive and negative controls, measured movement and current, visible capture bytes", async t => {
  const { verify, play, run, write, root } = await fixture(t);
  const change = fields => () => run(verify, { ...play, ...fields });
  for (const altered of [{ blocked: false }, { clear: false }, { obstacle: "unrelated" }]) assert.throws(change(altered), /collision control/);
  assert.throws(change({ impact: [20, 60, 1000] }), /Impact/);
  assert.throws(change({ impact: [20, 15, 14.65] }), /traversable step/);
  assert.throws(change({ impact: [20, 15, 41] }), /shoulder trace/);
  assert.throws(change({ heading: 90 }), /shoulder trace/);
  assert.throws(change({ capsuleImpact: [101, 0, -50] }), /Capsule impact/);
  assert.throws(change({ sourceObstacle: "other bench" }), /collision control/);
  assert.throws(change({ shots: { ...play.shots, lit: { ...play.shots.lit, dimensions: [1, 2] } } }), /dimensions/);
  assert.throws(change({ movedCm: 90 }), /movement/);
  assert.throws(change({ grounded: false }), /movement/);
  assert.throws(change({ modes: ["lit", "pathtracing"] }), /PT/);
  assert.throws(change({ shots: { ...play.shots, spawn: undefined } }), /spawn frame/);
  assert.throws(change({ shots: { ...play.shots, lit: play.shots.pt } }), /lit frame/);
  const clone = "Saved/Screenshots/WindowsEditor/copy.png";
  write(clone, readFileSync(join(root, play.shots.lit.file)));
  const pt = { ...play.shots.pt, file: clone, sha256: play.shots.lit.sha256 };
  assert.throws(change({ shots: { ...play.shots, pt } }), /Identical/);
  assert.throws(change({ shots: { ...play.shots, lit: { ...play.shots.lit, file: "../foreign.png" } } }), /screenshot path/);
  const black = await sharp({ create: { width: 128, height: 128, channels: 4, background: "black" } }).png().toBuffer();
  write(play.shots.spawn.file, black);
  assert.throws(() => run(), /Stale screenshot/);
  play.shots.spawn.sha256 = hash(black);
  assert.throws(() => run(), /black/);
});

test("live preview captures the unmodified spawn before movement and verifies the subsequent Lit/PT pair", async t => {
  const { play, root, write } = await fixture(t);
  const state = { project: "Test", map: "Room", game: "", camera: "", pawn: "", view: "lit", location: [0, 0, 0],
    walking: true, lights: 1, rt: 1, pt: 1, version: "5.9" };
  const catalog = [{ name: "call_tool", inputSchema: { type: "object", properties: { toolset_name: {}, tool_name: {}, arguments: {} } } }];
  const aim = [100, 30, 60], order = [], pictures = Object.values(play.shots).map(s => ({ path: s.file, sha256: s.sha256 }));
  const invoke = async (_, args) => {
    if (args.tool_name.endsWith(".CaptureGameViewport")) {
      order.push("capture");
      return { pictures: [pictures.shift()], output: {} };
    }
    const code = args.arguments.script.content;
    if (code === startPie) Object.assign(state, { camera: "pawn", pawn: "pawn", game: "PIE" });
    else if (code === walkForward) { order.push("walk"); state.location = [20, 0, 0]; }
    else if (code === lookAt(aim)) order.push("aim");
    else if (code === switchView(true)) state.view = "pathtracing";
    else if (code === switchView(false)) state.view = "lit";
    else assert.equal(code, inspectEditor);
    return { pictures: [], output: { structuredContent: { returnValue: JSON.stringify(state) } } };
  };
  const args = { start: true, spawn: true, walk: true, modes: true, lookAtCm: aim };
  const request = () => sceneWorkflow("relay.unreal.preview", JSON.stringify(args), catalog, invoke);
  const { output } = await request();
  assert.equal(output.error, undefined);
  assert.deepEqual(order, ["capture", "walk", "aim", "capture", "capture"]);
  assert.deepEqual(output.scene.frames.map(f => f.role), ["spawn", "lit", "pt"]);
  assert.match((await request()).output.error, /PIE stopped/);
  const task = { runId: "run", objective: "Unreal Engine", requirements: [] };
  output.framing = { passed: true, detailed: true, editorUi: false, sha256: output.pictures[0].sha256 };
  const checks = async () => {
    const rows = [
      { role: "user", run_id: "run", content: "Photorealistic walkthrough in Unreal Engine with switching PT/RT" },
      { role: "assistant", run_id: "run", tool_calls: JSON.stringify([{ id: "a", function: { name: "mcp_call",
        arguments: JSON.stringify({ tool: "relay.unreal.preview", server: "ue" }) } }]) },
      { role: "tool", run_id: "run", tool_call_id: "a", name: "mcp_call", state: "done", content: JSON.stringify(output) },
    ];
    return Object.fromEntries((await sceneChecks(rows, task, "run", root)).map(c => [c.checkId, c.passed]));
  };
  const live = await checks();
  assert.equal(live["scene-framing"], true);
  assert.equal(live["scene-modes"], true);
  output.scene.frames[0].role = "player";
  assert.equal((await checks())["scene-framing"], false);
  write(play.shots.lit.file, "changed");
  assert.equal((await checks())["scene-modes"], false);
});
