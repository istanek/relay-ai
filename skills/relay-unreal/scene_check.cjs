#!/usr/bin/env node
// Read-only check of a scene_transfer.py export, a separate UE verify run and optional PIE receipts.
// node scene_check.cjs PATH/scene.json PATH/Project.uproject [--static|--photo]
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual: same } = require("node:util");
const { inflateSync } = require("node:zlib");

function check(ok, issue) {
  if (!ok) throw new Error(issue);
}
const hash = data => createHash("sha256").update(data).digest("hex");
const vector = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const close = (x, y, error) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= error;
const near = (a, b, error) => vector(a) && vector(b) && a.every((v, i) => close(v, b[i], error));

function file(root, name, limit) {
  check(typeof name === "string" && !path.isAbsolute(name) && !name.includes(":") && !name.split(/[\\/]/).includes(".."), "Invalid relative path");
  const resolved = fs.realpathSync(path.join(root, name));
  const rel = path.relative(root, resolved);
  check(rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel), "File outside scene or project");
  const info = fs.statSync(resolved);
  check(info.isFile() && info.size > 0 && info.size <= limit, "Missing, oversized or empty " + name);
  return resolved;
}
function fileHash(root, name) {
  const fd = fs.openSync(file(root, name, 2 ** 31), "r");
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024), h = createHash("sha256");
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
    return h.digest("hex");
  } finally { fs.closeSync(fd); }
}
function index(entries, field, label) {
  const result = new Map();
  for (const entry of entries) {
    const id = entry[field];
    check(typeof id === "string" && id.length && !result.has(id), "Missing or duplicate " + label + " ID");
    result.set(id, entry);
  }
  return result;
}

function verifyGeometry(data, reopened, folder, project) {
  check(same(reopened.dirty, []) && same(reopened.issues, []), "Dirty packages or readback issues");
  check(same(reopened.changes, {}), "Use a separate verify run after saving and reopening");
  check(reopened.checkedActors === data.meshes.length + data.lights.length + 3, "Incomplete actor coverage");
  const mats = index(data.materials, "id", "material"), textures = new Map();
  const expected = index(data.meshes, "id", "source mesh");
  const actual = index(reopened.meshes, "id", "reopened mesh");
  check(expected.size > 0 && expected.size === actual.size, "Wrong mesh count");
  const assets = "RelayScenes/" + data.sceneId + "/Assets/";
  const detail = new Map(), extra = new Set();
  for (const mat of mats.values()) {
    const records = {};
    for (const [channel, prefix] of [["normalTexture", "TN_"], ["roughnessTexture", "TR_"]]) {
      if (!(channel in mat)) continue;
      check(/^[0-9a-f]{64}\.(jpg|png)$/.test(mat[channel]), "Expected a hashed " + channel + " name");
      const digest = fileHash(folder, mat[channel]);
      check(digest === mat[channel].split(".")[0], "Texture bytes changed " + mat.id + "." + channel);
      const asset = prefix + digest.slice(0, 24) + ".uasset";
      file(project, "Content/" + assets + asset, 2 ** 31);
      records[channel + "Sha256"] = digest;
      extra.add(asset);
    }
    detail.set(mat.id, records);
    if (!mat.texture) continue;
    check(/^[0-9a-f]{64}\.(jpg|png)$/.test(mat.texture), "Expected an exported texture name");
    const sha = fileHash(folder, mat.texture);
    check(sha === mat.texture.split(".")[0], "Texture bytes changed " + mat.id);
    file(project, "Content/" + assets + "T_" + sha.slice(0, 24) + ".uasset", 2 ** 31);
    textures.set(mat.id, sha);
  }
  const byMaterial = new Map(), bySlot = new Map();
  let triangles = 0;
  for (const [id, source] of expected) {
    const found = actual.get(id);
    check(found && typeof found.actor === "string" && found.actor, "Missing mesh actor " + id);
    check(mats.has(source.material) && source.material === found.materialId, "Wrong material " + id);
    check(found.textureSha256 === (textures.get(source.material) ?? null), "Wrong texture binding " + id);
    for (const [channel, digest] of Object.entries(detail.get(source.material))) {
      check(found[channel] === digest, "Wrong " + channel + " binding " + id);
    }
    check(typeof source.collision === "boolean" && source.collision === found.collision, "Wrong collision " + id);
    const prefix = "/Game/" + assets;
    check(found.material?.startsWith(prefix) && /^M_[0-9a-f]{24}$/.test(found.material.slice(prefix.length)), "Unmanaged material " + id);
    check(/^S_[0-9a-f]{24}$/.test(found.mesh), "Invalid static mesh " + id);
    file(project, "Content/" + assets + found.mesh + ".uasset", 2 ** 31);
    file(project, "Content/" + found.material.slice(6) + ".uasset", 2 ** 31);
    check(!byMaterial.has(source.material) || byMaterial.get(source.material) === found.material, "Inconsistent material " + id);
    check(!bySlot.has(found.material) || bySlot.get(found.material) === source.material, "Aliased material " + id);
    bySlot.set(found.material, source.material);
    byMaterial.set(source.material, found.material);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of source.vertices) {
      check(vector(p), "Invalid vertex " + id);
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], p[i]);
        hi[i] = Math.max(hi[i], p[i]);
      }
    }
    check(near(lo, found.boundsCm?.[0], .15) && near(hi, found.boundsCm?.[1], .15), "Wrong bounds " + id);
    check(source.triangles.length > 0 && found.triangles === source.triangles.length, "Wrong LOD0 triangle count " + id);
    triangles += found.triangles;
  }
  const a = data.camera, b = reopened.camera;
  check(vector(a.target) && vector(a.location), "Invalid reference camera");
  const delta = a.target.map((x, i) => x - a.location[i]);
  const forward = delta.map(v => v / Math.hypot(...delta));
  check(near(a.location, b.location, .05) && near(forward, b.forward, .0002) && close(a.fov, b.fov, .01)
    && close(a.width / a.height, b.aspect, .0001), "Camera mismatch");
  return { meshes: expected.size, triangles, materials: bySlot.size, textures: textures.size + extra.size, lights: data.lights.length, camera: a.id };
}

// UE 'Shot' writes non-interlaced RGB(A) PNG. Identify blank frames before visual review.
function pixels(bytes) {
  check(bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && bytes.subarray(-8, -4).toString() === "IEND", "Invalid PNG");
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20), bpp = bytes[25] === 6 ? 4 : bytes[25] === 2 ? 3 : 0;
  check(w >= 64 && h >= 64 && w * h <= 16777216 && bpp && bytes[24] === 8 && bytes[28] === 0, "Unsupported screenshot format");
  const blocks = [];
  for (let i = 8; i < bytes.length;) {
    const n = bytes.readUInt32BE(i);
    check(i + n + 12 <= bytes.length, "Truncated PNG");
    if (bytes.toString("ascii", i + 4, i + 8) === "IDAT") blocks.push(bytes.subarray(i + 8, i + n + 8));
    i += n + 12;
  }
  const stride = w * bpp + 1, raw = inflateSync(Buffer.concat(blocks), { maxOutputLength: stride * h });
  check(raw.length === stride * h, "Truncated frame");
  let low = 255, high = 0, visible = 0, samples = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[y * stride];
    check(filter <= 4, "Bad PNG filter");
    for (let x = 0, j = y * stride + 1; x < w * bpp; x++, j++) {
      const a = x >= bpp ? raw[j - bpp] : 0, b = y ? raw[j - stride] : 0;
      if (filter === 1) raw[j] += a;
      if (filter === 2) raw[j] += b;
      if (filter === 3) raw[j] += (a + b) >> 1;
      if (filter === 4) {
        const c = y && x >= bpp ? raw[j - stride - bpp] : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        raw[j] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      if (y % 4 === 0 && x % (4 * bpp) === 2) {
        const luma = (raw[j - 2] + raw[j - 1] * 2 + raw[j]) / 4;
        low = Math.min(low, luma);
        high = Math.max(high, luma);
        if (luma > 5) visible++;
        samples++;
      }
    }
  }
  check(high - low > 8 && visible > .01 * samples, "Blank or nearly black PIE frame");
  return { width: w, height: h, visibleFraction: Math.round(1000 * visible / samples) / 1000 };
}

function photoSettings(play) {
  const expected = {
    "r.RayTracing": 1, "r.PathTracing": 1, "r.Lumen.HardwareRayTracing": 1,
    "r.DynamicGlobalIlluminationMethod": 1, "r.ReflectionMethod": 1,
    "r.RayTracing.Shadows": 1, "r.RayTracing.Shadows.SamplesPerPixel": 4,
    "r.PathTracing.MaxBounces": 12, "r.PathTracing.SamplesPerPixel": 512, "r.PathTracing.Denoiser": 1,
  };
  for (const [key, value] of Object.entries(expected)) check(play.settings?.[key] === value, "Incorrect photo setting " + key);
  check(play.shots?.lit?.frameDelay === 72 && play.shots?.pt?.frameDelay === 520, "Unexpected photo capture delay");
  return expected;
}

function verifyPlay(data, reopened, play, project, photo) {
  check(play.engine === reopened.engine && play.simulatedKeys === true, "Different engine or no simulated keys");
  check(same(play.modes, ["lit", "pathtracing", "lit"]), "Missing Lit to PT to Lit readback");
  const { spawn, lit, pt } = play.shots;
  const frames = {}, files = new Set();
  const longest = Math.max(data.camera.width, data.camera.height);
  const scale = photo ? 2400 / longest : Math.min(1, 2560 / longest);
  const settings = photo ? photoSettings(play) : undefined;
  for (const role of ["spawn", "lit", "pt"]) {
    const shot = play.shots[role];
    check(shot && shot.view === (role === "pt" ? "pathtracing" : "lit") && vector(shot.at), "Wrong or absent " + role + " frame");
    check(/^Saved\/Screenshots\/[a-zA-Z0-9_]+\/[a-zA-Z0-9_.-]+\.png$/i.test(shot.file), "Invalid screenshot path");
    const source = file(project, shot.file, 96 * 1024 ** 2);
    check(!files.has(source), "Reused frame file");
    files.add(source);
    const bytes = fs.readFileSync(source);
    check(hash(bytes) === shot.sha256, "Stale screenshot " + role);
    frames[role] = pixels(bytes);
    const { width, height } = frames[role];
    check(same(shot.dimensions, [width, height]), "Wrong image dimensions " + role);
    if (role !== "spawn") {
      check(close(width, data.camera.width * scale, .5) && close(height, data.camera.height * scale, .5), "Wrong camera resolution " + role);
    }
  }
  check(/\.RelayWalkCharacter_\d+$/.test(spawn.camera) && near(spawn.at, data.player.location, 60), "Invalid spawn");
  check(lit.camera === pt.camera && lit.camera.endsWith("." + reopened.camera.actor) && near(lit.at, pt.at, 1), "Different mode cameras");
  check(lit.sha256 !== pt.sha256, "Identical Lit and PT captures");
  check(spawn.camera.split(":")[0] === lit.camera.split(":")[0], "PIE world changed");
  const delta = lit.at.map((x, i) => x - spawn.at[i]);
  check(play.grounded === true && Math.hypot(delta[0], delta[1]) > 5 && close(Math.hypot(...delta), play.movedCm, 2), "No grounded movement");
  const obstacle = index(reopened.meshes, "actor", "actor").get(play.obstacle);
  check(play.clear === true && play.blocked === true && obstacle?.collision === true && play.sourceObstacle === obstacle.id
    && vector(play.impact), "Missing or inconsistent collision control");
  const inside = p => vector(p) && p.every((x, i) => x >= obstacle.boundsCm[0][i] - 2 && x <= obstacle.boundsCm[1][i] + 2);
  check(inside(play.impact), "Impact outside obstacle");
  // Default RelayWalkCharacter: 88 cm capsule half-height, 24 cm max step.
  // A low step can stop a horizontal capsule sweep while allowing the player to walk over it.
  check(play.impact[2] > spawn.at[2] - 88 + 24, "Collision control hit a potentially traversable step");
  check(inside(play.capsuleImpact), "Capsule impact outside obstacle");
  const radians = play.heading * Math.PI / 180;
  const [dx, dy, dz] = play.impact.map((x, i) => x - spawn.at[i]), distance = Math.hypot(dx, dy);
  check(Number.isFinite(play.heading) && distance > 0 && distance <= 951 && close(dz, 88 * .6, 1)
    && close(dx, distance * Math.cos(radians), 1) && close(dy, distance * Math.sin(radians), 1), "Wrong shoulder trace");
  return { movedCm: play.movedCm, obstacle: obstacle.id, heading: play.heading, impact: play.impact, capsuleImpact: play.capsuleImpact,
    modes: play.modes, frames, ...(settings && { settings }) };
}

function run(manifest, uproject, option) {
  check(manifest && uproject && (!option || ["--static", "--photo"].includes(option)),
    "Usage: node scene_check.cjs PATH/scene.json PATH/Project.uproject [--static|--photo]");
  const folder = path.dirname(fs.realpathSync(manifest)), project = path.dirname(fs.realpathSync(uproject));
  check(path.basename(manifest) === "scene.json" && uproject.endsWith(".uproject"), "Expected scene.json and a .uproject");
  const read = name => JSON.parse(fs.readFileSync(file(folder, name, 16 * 1024 ** 2), "utf8"));
  const raw = fs.readFileSync(file(folder, "scene.json", 512 * 1024 ** 2));
  const manifestSha256 = hash(raw), data = JSON.parse(raw), view = read("view.json");
  const { sceneId, revision } = data;
  check(data.version === 1 && /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(sceneId) && /^[a-f0-9]{64}$/.test(revision), "Invalid scene");
  check(view.version === 1 && view.sceneId === sceneId && view.revision === revision && view.manifestSha256 === manifestSha256
    && same(view.camera, data.camera), "Stale Blender export");
  check(/^[^/\\:]+\.blend$/i.test(view.blend) && fileHash(folder, view.blend) === view.sha256, "Saved Blender file changed");
  const map = "RelayScenes/" + sceneId + "/Scene";
  const mapSha256 = fileHash(project, "Content/" + map + ".umap");
  const report = name => {
    const row = read(name);
    check(row.passed === true && !row.error, "Unsuccessful " + name);
    check(row.sceneId === sceneId && row.revision === revision && row.manifestSha256 === manifestSha256, "Stale revision in " + name);
    check(row.map === "/Game/" + map && row.project === path.basename(uproject) && row.mapSha256 === mapSha256, "Wrong project or stale map in " + name);
    return row;
  };
  const reopened = report("ue-verify.json");
  const geometry = verifyGeometry(data, reopened, folder, project);
  const photo = option === "--photo";
  const play = option === "--static" ? null : verifyPlay(data, reopened, report(photo ? "ue-photo.json" : "ue-play.json"), project, photo);
  return { passed: true, sceneId, revision, mapSha256, engine: reopened.engine, geometry, play, warnings: data.warnings ?? [] };
}
module.exports = { run };
if (require.main === module) {
  try {
    check(process.argv.length <= 5, "Extra arguments");
    console.log(JSON.stringify(run(...process.argv.slice(2))));
  } catch (error) {
    console.log(JSON.stringify({ passed: false, issue: error.message }));
    process.exitCode = 1;
  }
}
