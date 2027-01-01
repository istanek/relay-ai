import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { z } from "zod";

export const referenceFile = "scene-reference.json";
export type ResolveFile = (file: string) => string;
export const referenceRequest = z.strictObject({ reference: z.literal(true), lock: z.literal(true).optional() });

const name = z.string().trim().min(1).max(100);
const metre = z.number().min(-100000).max(100000);
const point = z.tuple([metre, metre, metre]);
const objects = z.array(name).min(1).max(128);
const probe = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("inside"), objects, originM: point, direction: point }),
  z.strictObject({ kind: z.literal("openings"), objects, startM: point, endM: point, direction: point,
    depthM: z.number().positive().max(100) }),
]);
const chain = z.strictObject({
  id: name, segmentsMm: z.array(z.number().positive().max(1000000)).min(1).max(63),
  totalMm: z.number().positive().max(1000000), toleranceMm: z.number().min(0.1).max(100),
  probe,
});
const reference = z.strictObject({
  source: z.string().trim().min(1).max(1024).regex(/\.(png|jpe?g|webp|pdf|tiff?)$/i),
  sha256: z.string().regex(/^[\da-f]{64}$/i).toLowerCase(), chains: z.array(chain).min(1).max(32),
});
type Reference = z.infer<typeof reference>;
type Chain = z.infer<typeof chain>;

/** Sampling resolution and total work are fixed before anything goes to the editor. */
function samples({ id, probe, toleranceMm, segmentsMm, totalMm }: Chain) {
  if (Math.hypot(...probe.direction) < 1e-8) throw new Error(id + ": missing probe direction.");
  if (Math.abs(segmentsMm.reduce((sum, mm) => sum + mm, 0) - totalMm) > toleranceMm) {
    throw new Error(id + ": dimension chain does not add up to the independent total. Check missing partitions.");
  }
  if (probe.kind === "inside") return 2;
  const delta = probe.endM.map((n, i) => n - probe.startM[i]);
  const length = Math.hypot(...delta);
  const dot = delta.reduce((n, x, i) => n + x * probe.direction[i], 0);
  if (Math.abs(length * 1000 - totalMm) > toleranceMm || length === 0 || Math.abs(dot) > 1e-4 * length * Math.hypot(...probe.direction)) {
    throw new Error(id + ": scan line must span the stated length and be perpendicular to the rays.");
  }
  if (segmentsMm.length < 3 || segmentsMm.length % 2 !== 1) throw new Error(id + ": alternate solid / opening / solid segments.");
  return Math.ceil(length * 1000 / Math.min(5, toleranceMm, Math.min(...segmentsMm) / 3));
}

/** Hash in bounded blocks, including large saved scenes. Never trust paths from an MCP server. */
function fingerprint(path: string, local: ResolveFile) {
  const resolved = local(path);
  if (!statSync(resolved).isFile()) throw new Error("Expected a regular file.");
  const fd = openSync(resolved, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || !info.size || info.size > 2 ** 31) throw new Error("Expected a non-empty file up to 2 GiB.");
    const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024);
    for (let left = info.size; left > 0;) {
      const read = readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
      if (!read) throw new Error("File changed during measurement.");
      hash.update(buffer.subarray(0, read));
      left -= read;
    }
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

export function readReference(local: ResolveFile) {
  const path = local(referenceFile);
  const info = statSync(path);
  if (!info.isFile() || info.size > 256 * 1024) throw new Error("Expected a scene-reference.json up to 256 KiB.");
  const plan = reference.parse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  if (new Set(plan.chains.map(c => c.id)).size !== plan.chains.length) throw new Error("Duplicate dimension chain ID.");
  if (plan.chains.reduce((sum, c) => sum + samples(c), 0) > 100000) throw new Error("Over 100,000 reference rays.");
  if (fingerprint(plan.source, local) !== plan.sha256) throw new Error("Reference source hash mismatch. Review the original drawing.");
  return plan;
}

export const referenceId = (plan: Reference) => createHash("sha256").update(JSON.stringify(plan)).digest("hex");

/** Only selectors and ray locations reach Blender. The host checks expected dimensions separately. */
export function referenceScript(plan: Reference) {
  const scans = plan.chains.map(c => ({ ...c.probe, count: samples(c) }));
  return `import bpy,json
from mathutils import Vector
from mathutils.bvhtree import BVHTree
scene=bpy.context.scene
if not bpy.data.filepath or bpy.data.is_dirty: raise ValueError("Save the working copy before measuring.")
scale=scene.unit_settings.scale_length
graph=bpy.context.evaluated_depsgraph_get()
def measure(scan):
    vertices, polygons=[], []
    for name in scan["objects"]:
        obj=scene.objects[name].evaluated_get(graph)
        if obj.type!="MESH" or obj.hide_render or not obj.data.polygons: raise ValueError("Expected visible solid mesh: "+name)
        offset=len(vertices)
        if offset+len(obj.data.vertices)>1000000: raise ValueError("Select just the wall meshes.")
        vertices.extend((obj.matrix_world @ v.co)*scale for v in obj.data.vertices)
        polygons.extend(tuple(offset+i for i in p.vertices) for p in obj.data.polygons)
    tree=BVHTree.FromPolygons(vertices,polygons)
    d=Vector(scan["direction"]).normalized()
    if scan["kind"]=="inside":
        distances=[]
        for direction in (d,-d):
            _,n,_,dist=tree.ray_cast(Vector(scan["originM"]),direction)
            if dist is None or dist<=0 or abs(n.dot(direction))<.999: return []
            distances.append(dist)
        return [round(1000*sum(distances),4)]
    start,end=Vector(scan["startM"]),Vector(scan["endM"])
    delta=end-start
    count=scan["count"]
    step=delta.length*1000/count
    solid=True
    intervals=[]
    last=0
    for i in range(count):
        point=start+delta*((i+.5)/count)
        hit=tree.ray_cast(point,d,scan["depthM"])[0] is not None
        if hit!=solid:
            if not i or len(intervals)>=63: return []
            intervals.append(round((i-last)*step,4))
            last,solid=i,hit
    if not solid: return []
    return intervals+[round((count-last)*step,4)]
values=[measure(scan) for scan in ${JSON.stringify(scans)}]
print("RELAY_REFERENCE "+json.dumps(dict(file=bpy.data.filepath,dirty=bpy.data.is_dirty,values=values),allow_nan=False))`;
}

const measurements = z.array(z.array(z.number().positive()).max(63)).min(1).max(32);
const result = z.strictObject({ file: z.string().min(1).max(2048).regex(/\.blend$/i), dirty: z.literal(false), values: measurements });

function assess(plan: Reference, values: number[][]) {
  if (values.length !== plan.chains.length) throw new Error("Missing reference measurements.");
  return plan.chains.map(({ id, probe, totalMm, toleranceMm, segmentsMm }, i) => {
    const measuredMm = values[i];
    const expectedMm = probe.kind === "inside" ? [totalMm] : segmentsMm;
    const complete = measuredMm.length === expectedMm.length;
    let offset = 0;
    const deltaMm = complete ? measuredMm.map((actual, j) => offset += actual - expectedMm[j]) : [];
    const withinTolerance = complete && deltaMm.every((d, j) =>
      Math.max(Math.abs(d), Math.abs(measuredMm[j] - expectedMm[j])) <= toleranceMm + 1e-5)
      && Math.abs(measuredMm.reduce((sum, n) => sum + n, 0) - totalMm) <= toleranceMm + 1e-5;
    return { id, measuredMm, deltaMm, withinTolerance };
  });
}

export function evaluateReference(plan: Reference, output: Record<string, unknown>, local: ResolveFile) {
  const blocks = output.content;
  const text = !output.error && Array.isArray(blocks) && blocks.find(b => b?.type === "text"
    && typeof b.text === "string" && b.text.includes("RELAY_REFERENCE "))?.text;
  if (!text) throw new Error("No saved reference geometry from Blender.");
  const { file, values } = result.parse(JSON.parse(text.split("RELAY_REFERENCE ").at(-1).split("\n")[0]));
  const checks = assess(plan, values);
  return { file, fileHash: fingerprint(file, local), referenceId: referenceId(plan), checks, matched: checks.every(c => c.withinTolerance) };
}

export type ReferenceResult = ReturnType<typeof evaluateReference>;

export function currentReference(local: ResolveFile, lock: string, geometry: ReferenceResult) {
  const plan = readReference(local);
  if (lock !== referenceId(plan) || lock !== geometry.referenceId || fingerprint(geometry.file, local) !== geometry.fileHash) return false;
  const values = measurements.parse(geometry.checks.map(c => c.measuredMm));
  return assess(plan, values).every((c, i) => c.id === geometry.checks[i].id && c.withinTolerance);
}
