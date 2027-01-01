#!/usr/bin/env node
// Trusted editor paths are operator arguments. No model-supplied shell, plugin or script paths.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { parseArgs, isDeepStrictEqual } = require("node:util");

function check(ok, error) { if (!ok) throw Error(error); }
function digest(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
function read(name) { return JSON.parse(fs.readFileSync(name, "utf8").replace(/^\uFEFF/, "")); }
function write(name, row) { fs.writeFileSync(name, JSON.stringify(row, null, 2) + "\n", { flag: "wx" }); }
function inside(root, file) {
  const resolved = fs.realpathSync(path.join(root, file));
  const relative = path.relative(root, resolved);
  check(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "File outside revision");
  return resolved;
}

function normalize(spec) {
  check(spec?.version === 1 && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(spec.sceneId ?? ""), "Use a version 1 scene and a short ASCII ID");
  const fields = ["version","sceneId","house","items","materials","player","render","repair","lights","site","cameras","vision","daylight","seating","style"];
  for (const key of Object.keys(spec)) check(fields.includes(key), "Unknown project field " + key);
  check(spec.house && spec.player?.at?.length === 3 && spec.player.at.every(Number.isFinite)
    && Number.isFinite(spec.player.yaw) && Math.abs(spec.player.yaw) <= 360, "Provide house and player pose");
  const render = { width: 1440, height: 960, samples: 64, ...spec.render };
  const { width, height, samples, exposure = 0 } = render;
  check([width, height, samples].every(Number.isInteger) && width >= height && height >= 128 && width <= 6144
    && width * height <= 16777216 && samples >= 1 && samples <= 4096 && Number.isFinite(exposure) && Math.abs(exposure) <= 6,
    "Invalid landscape resolution, sample count or exposure");
  const views = spec.vision?.views ?? [];
  check(Array.isArray(views) && views.length <= 16 && Array.isArray(spec.cameras ?? [])
    && views.every(v => v.render === undefined || typeof v.render === "boolean"), "Invalid cameras");
  const cameras = [...(spec.cameras ?? []), ...views.filter(v => v.render !== false)];
  check(cameras.length && cameras.length <= 12 && cameras.every(c => /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(c.id ?? ""))
    && new Set(cameras.map(c => c.id.toLowerCase())).size === cameras.length, "Provide 1 to 12 unique camera IDs");
  check((spec.lights ?? []).length <= 32 && (spec.items ?? []).length <= 256, "Split a large scene");
  return { ...spec, render };
}

function execute(root, label, file, args, extra = {}) {
  const start = Date.now(), log = path.join(root, label + ".log");
  const fd = fs.openSync(log, "wx");
  console.log("RELAY_STAGE", label);
  let result;
  try {
    result = spawnSync(file, args, { stdio: ["ignore", fd, fd], shell: false, windowsHide: true,
      timeout: 1800000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, ...extra });
  } finally { fs.closeSync(fd); }
  if (result.error) throw result.error;
  check(result.status === 0, label + " failed. Inspect " + log);
  return { label, ms: Date.now() - start };
}

function render(root, spec, blender, receipt) {
  const blend = path.join(root, "Scene.blend");
  const stage = (name, args) => receipt.stages.push(execute(root, name, blender,
    ["--background","--factory-startup","--disable-autoexec", ...args]));
  const director = ["--python-exit-code","1","--python",path.join(__dirname, "director.py"),"--"];
  stage("build", [...director,"build",root]);
  stage("check", [blend, ...director,"check",root]);
  const load = name => read(inside(root,name));
  const result = load("build.json"), view = load("view.json"), measured = load("measure.json");
  check(measured.passed && view.sha256 === result.blendSha256 && measured.blendSha256 === view.sha256
    && measured.inputSha256 === receipt.inputSha256 && view.blend === "Scene.blend" && view.sceneId === spec.sceneId
    && digest(fs.readFileSync(blend)) === view.sha256 && receipt.inputSha256 === result.inputSha256
    && result.sceneId === spec.sceneId && view.manifestSha256 === digest(fs.readFileSync(inside(root, "scene.json"))),
    "Build, measurements or export mismatch");
  const sources = (spec.vision?.views ?? []).filter(v => v.render !== false);
  const names = [...(spec.cameras ?? []), ...sources].map(c => c.id);
  const references = new Map(sources.map(v => [v.id,v.source.sha256]));
  check(isDeepStrictEqual(result.cameras,names) && isDeepStrictEqual(measured.cameras.map(c=>c.id),names)
    && isDeepStrictEqual(measured.cameras[0],view.camera), "Saved cameras differ from the requested views or export");
  for (const [id,hash] of references) {
    check(result.vision.views[id].source === hash, "Vision source mismatch for " + id);
  }
  Object.assign(receipt, { revision: view.revision, manifestSha256: view.manifestSha256, blendSha256: view.sha256,
    repairs: result.repairs, exposure: result.meter, features: result.vision, objects: result.furniture.length });
  stage("cycles", [blend, "--python-exit-code","1","--python",path.join(__dirname, "cycles_preview.py"),"--",
    "--out",path.join(root,"renders"),"--samples",String(spec.render.samples),"--percent","100",
    ...result.cameras.flatMap(c => ["--camera",c])]);
  const log = fs.readFileSync(path.join(root,"cycles.log"),"utf8");
  const devices = [...log.matchAll(/^RELAY_RENDER_DEVICE (.+)$/gm)].map(m=>JSON.parse(m[1]));
  check(devices.length === result.cameras.length,"Missing render device record");
  receipt.savedDevice = measured.savedDevice;
  check(!/DARK_PREVIEW|SIGHTLINES_UNAVAILABLE|LIGHT_CHECK_UNAVAILABLE/.test(log),
    "Preview diagnostics need attention. Inspect cycles.log.");
  const previews = [...log.matchAll(/^PREVIEW (\S+) (\S+) /gm)];
  check(previews.length === names.length && digest(fs.readFileSync(blend)) === view.sha256,
    "Missing preview record or scene changed during render");
  receipt.frames = names.map((camera,i) => {
    const file = "renders/view-" + String(i+1).padStart(2,"0") + ".png", raw = fs.readFileSync(inside(root,file));
    const saved = measured.cameras[i], sha256 = digest(raw), receipt = "view-" + camera + ".json";
    check(previews[i][1] === camera && previews[i][2] === path.basename(file)
      && saved.width === spec.render.width && saved.height === spec.render.height
      && raw.subarray(0,8).toString("hex")==="89504e470d0a1a0a" && raw.readUInt32BE(16)===saved.width
      && raw.readUInt32BE(20)===saved.height,"Incorrect or missing render for " + camera);
    write(path.join(root,receipt), { ...view, camera:saved, renderSha256:sha256, referenceSha256:references.get(camera) });
    return { camera, file, receipt, sha256, ...devices[i] };
  });
  receipt.blenderPassed = true;
}

function unreal(root, options, report) {
  const project = fs.realpathSync(options.project), engine = fs.realpathSync(options.engine);
  const helpers = path.resolve(__dirname,"../relay-unreal");
  const checker = require(path.join(helpers,"scene_check.cjs"));
  const manifest = inside(root, "scene.json"), view = read(inside(root,"view.json"));
  check(path.extname(project) === ".uproject" && [project,engine,root,helpers].every(p => !/["\r\n]/.test(p)), "Invalid editor paths");
  check(report.blenderPassed && digest(fs.readFileSync(manifest)) === report.manifestSha256
    && digest(fs.readFileSync(inside(root,"Scene.blend"))) === report.blendSha256
    && digest(fs.readFileSync(inside(root,"input.json"))) === report.inputSha256
    && view.manifestSha256 === report.manifestSha256 && view.blend === "Scene.blend" && view.revision === report.revision,
    "Scene changed after render. Build a new revision.");
  const script = path.join(helpers,"scene_sync.py").replaceAll("\\","/");
  const exe = gpu => path.join(engine,"Engine/Binaries/Win64/UnrealEditor" + (gpu?"":"-Cmd") + ".exe");
  const modes = ["sync","verify"];
  if (options.game !== "static") modes.push("play");
  if (options.game === "photo") modes.push("photo");
  for (const mode of modes) {
    const gpu = mode === "photo" || mode === "play", label = "ue-" + mode;
    const tag = label + "-" + Date.now();
    const flags = ['"'+project+'"',"-unattended","-NoAnalytics","-NoSound","-NoLiveCoding","-NoSplash","-nop4",
      "-NoRestoreOpenAssetTabs","-NoAutoSave", '-abslog="'+path.join(root,tag+".editor.log")+'"'];
    flags.push(...gpu ? ["-RenderOffscreen","-dx12","-Windowed","-ResX=1600","-ResY=1040",'-ExecutePythonScript="'+script+'"']
      : ["-run=pythonscript","-NullRHI",'-script="'+script+'"']);
    const start = Date.now();
    report.stages.push(execute(root, tag, exe(gpu), flags,{ windowsVerbatimArguments:true, argv0:'"'+exe(gpu)+'"',
      env:{ ...process.env, RELAY_SCENE_PROJECT:project, RELAY_SCENE_MANIFEST:manifest, RELAY_SCENE_MODE:mode } }));
    const saved = inside(root,label+".json"), row = read(saved);
    check(fs.statSync(saved).mtimeMs >= start-5 && row.passed && row.manifestSha256===report.manifestSha256,
      "Missing, failed or stale " + label + ". Check the saved editor log before retrying.");
    if (mode!=="sync") {
      const audit = checker.run(manifest,project,mode==="verify"?"--static":mode==="photo"?"--photo":undefined);
      report[mode] = audit;
      write(path.join(root,tag+".audit.json"),audit);
    }
  }
}

function main(argv) {
  const {values: opts}=parseArgs({args:argv, options:Object.fromEntries(["input","out","blender","engine","project","game","transfer"]
    .map(k=>[k,{type:"string"}]))});
  opts.game ??= "static";
  check(["static","play","photo"].includes(opts.game) && !!opts.project===!!opts.engine && (opts.project||opts.game==="static"),
    "Use both --project and --engine for Unreal, with optional --game static|play|photo");
  let root, report;
  if (opts.transfer) {
    check(opts.project && !opts.input && !opts.out && !opts.blender, "Use --transfer REVISION with explicit UE paths only");
    root=fs.realpathSync(opts.transfer);
    report=read(inside(root,"blender.json"));
  } else {
    check(opts.input && opts.blender && opts.out, "Usage: node studio.cjs --input ROOM.json --out NEW_DIR --blender EXE");
    check(fs.statSync(opts.input).size<=2**20,"Input too large");
    const spec=normalize(read(opts.input));
    const binary=fs.realpathSync(opts.blender);
    check(/^blender(?:\.exe)?$/i.test(path.basename(binary)),"Use an absolute Blender executable");
    fs.mkdirSync(opts.out);
    root=fs.realpathSync(opts.out);
    const input=path.join(root,"input.json");
    write(input,spec);
    report={version:1,sceneId:spec.sceneId,inputSha256:digest(fs.readFileSync(input)),stages:[],blenderPassed:false};
    render(root,spec,binary,report);
    write(path.join(root,"blender.json"),report);
  }
  if (opts.project) {
    unreal(root,opts,report);
    write(path.join(root,"transfer-"+Date.now()+".json"),report);
  }
  console.log(JSON.stringify({directory:root,revision:report.revision,repairs:report.repairs,frames:report.frames,
    measured:report.blenderPassed,unreal:report.verify?.geometry,game:report.play?.play?.modes,
    photo:report.photo?.play?.frames,visualReview:"Inspect the frames and compare them to the references separately."}));
}

module.exports={normalize};
if (require.main===module) {
  try { main(process.argv.slice(2)); }
  catch(e) { console.error(e.message); process.exitCode=1; }
}
