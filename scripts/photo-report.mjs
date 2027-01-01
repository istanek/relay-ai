// Evidence stays at its original local paths. Never inline source or generated image bytes.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

import { page } from "./photo-report-page.mjs";
import { selection } from "./photo-revisions.mjs";

function local(path) {
  const url = pathToFileURL(resolve(path));
  if (url.hostname || /^[/\\]{2}/.test(path)) throw Error("Only local files are supported.");
  return url;
}
const load = path => JSON.parse(readFileSync(local(path), "utf8"));
export function writePhotoReport(run, primary, other) {
  const root = file => join(run,file);
  const result = load(root("result.json")), vision = load(root("vision.json"));
  if (!selection.test(result.selected)) throw Error("Invalid revision");
  const selected = file => join(run,result.selected,file);
  const geometry = load(selected("geometry.json")), alignment = load(selected("alignment.json"));
  const pose = existsSync(selected("pose.json")) ? load(selected("pose.json")) : {};
  const stereo = vision.stereo || {};
  if (!!other !== !!stereo.secondary) throw Error("Reference count differs from vision data");
  function link(path,...digests) {
    const url = local(path);
    if (!statSync(url).isFile()) throw Error("Missing local evidence file");
    let hash;
    for (const digest of digests) {
      if (typeof digest !== "string" || !/^[0-9a-f]{64}$/i.test(digest)) throw Error("Missing evidence digest");
      hash ??= createHash("sha256").update(readFileSync(url)).digest("hex");
      if (hash !== digest.toLowerCase()) throw Error("Evidence differs from the recorded SHA-256 digest.");
    }
    return url.href;
  }
  function map(depth) {
    if (!depth?.file) return null;
    if (!/^[\w-]+\.png$/i.test(depth.file)) throw Error("Invalid depth file");
    return link(root(depth.file),vision.maps?.[depth.file]);
  }
  const alt = result.alternate;
  const accepted = !!(other && stereo.accepted && pose.accepted && alt && existsSync(selected("alternate.png")));
  const cameras = [
    {photo:link(primary,result.source,vision.source,alignment.source),render:link(selected("final.png"),result.render?.file),
      depth:map(vision.depth),pixels:result.pixels},
    ...(other ? [{photo:link(other,stereo.secondary,alt ? alt.source : stereo.secondary),render:accepted ? link(selected("alternate.png"),alt.file) : null,
      depth:map(stereo.depth),pixels:accepted ? alt.pixels : null}] : []),
  ];
  const segments = vision.segments || [];
  const proof = {
    pair:!!other,
    optimization:result.optimization,objectTrial:result.objectTrial,
    rounds:(result.history??[]).map(r=>({round:r.round,selected:r.selected,accept:r.accept,
      reasons:r.reasons??[],original:r.full?.reasons,edits:r.edits,unchanged:r.unchanged})),
    status:result.status,model:result.model,revision:result.selected,replay:!!result.replay,
    cameras,accepted,cutaway:accepted && Array.isArray(alt.cutaway) ? alt.cutaway : [],
    lines:vision.lines || [], polygons:segments.filter(s=>s.accepted).map(s=>({id:s.id,points:s.contour})),
    total:segments.length,method:stereo.method,matches:stereo.pairs?.length,objects:geometry.objects,
    analysis:[vision.width,vision.height],hits:pose.hitCount,fov:pose.lensFov,train:pose.train,test:pose.meshTest??pose.test,mode:pose.method,dimensions:geometry.room?[geometry.room.width,geometry.room.length]:null,
    reason:pose.reason || stereo.reason || "No validated render from the second camera.",
    missed:result.missed || [],issues:result.physical?.issueCount,failures:result.buildFailures || [],
    warnings:result.warnings || [],gaps:result.possibleGaps?.length,device:result.render?.device,
    links:[["Blender scene",link(selected("Scene.blend"),geometry.blend,result.render?.blend)],
      ["Run result",link(root("result.json"))],["Vision data",link(root("vision.json"))],
      ["Geometry",link(selected("geometry.json"))],["Alignment",link(selected("alignment.json"))]],
  };
  if (existsSync(selected("pose.json"))) proof.links.push(["Camera fit",link(selected("pose.json"))]);
  const path=root("comparison.html");
  writeFileSync(path,page.replace("__PROOF__",()=>JSON.stringify(proof).replaceAll("<","\\u003c")), {flag:"wx"});
  return path;
}
