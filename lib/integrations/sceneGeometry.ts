import { z } from "zod";

const name = z.string().trim().min(1).max(100);
const measurement = z.strictObject({
  object: name, axis: z.enum(["x", "y", "z"]), metres: z.number().positive(),
  tolerance: z.number().nonnegative().max(0.1), source: z.string().trim().min(3).max(200),
  confidence: z.enum(["measured", "derived", "estimated"]),
});
export const dimensions = z.strictObject({ measurements: z.array(measurement).min(1).max(32) });
type Dimensions = z.infer<typeof dimensions>;
const bounds = z.record(z.string(), z.tuple([z.number(), z.number(), z.number()]));
const snapshot = z.object({ file: z.string().min(1), dirty: z.literal(false), spans: bounds });

/** Measure evaluated world-space vertices, independently of object parameters and expected sizes. */
export function measureScript(plan: Dimensions) {
  const names = [...new Set(plan.measurements.map(m => m.object))];
  return `import bpy,json
scene=bpy.context.scene
graph=bpy.context.evaluated_depsgraph_get()
spans={}
for name in ${JSON.stringify(names)}:
    obj=scene.objects[name].evaluated_get(graph)
    if obj.type != "MESH" or not len(obj.data.vertices): raise ValueError("Expected mesh: "+name)
    low=[float("inf")]*3
    high=[-float("inf")]*3
    matrix=obj.matrix_world
    for v in obj.data.vertices:
        point=matrix @ v.co
        for i in range(3):
            low[i]=min(low[i],point[i])
            high[i]=max(high[i],point[i])
    spans[name]=[(b-a)*scene.unit_settings.scale_length for a,b in zip(low,high)]
print("RELAY_BOUNDS "+json.dumps(dict(file=bpy.data.filepath,dirty=bpy.data.is_dirty,spans=spans),allow_nan=False))`;
}

export function evaluateBounds(plan: Dimensions, output: Record<string, unknown>) {
  if (output.error || !Array.isArray(output.content)) throw new Error("No measured output from Blender.");
  const text = output.content.find(b => b?.type === "text" && b.text?.includes("RELAY_BOUNDS "))?.text;
  if (!text) throw new Error("Blender did not return evaluated geometry.");
  const data = snapshot.parse(JSON.parse(text.split("RELAY_BOUNDS ").at(-1).split("\n")[0]));
  const checks = plan.measurements.map(m => {
    const actual = data.spans[m.object]?.["xyz".indexOf(m.axis)];
    if (actual === undefined) throw new Error("Missing measured object " + m.object);
    return { ...m, actual, withinTolerance: Math.abs(m.metres - actual) <= m.tolerance + 1e-6 };
  });
  const strict = checks.filter(c => c.confidence !== "estimated");
  return { file: data.file, checks, matched: strict.length > 0 && strict.every(c => c.withinTolerance) };
}

const coordinate = z.number().min(-10000000).max(10000000);
export const routes = z.array(z.strictObject({ name, blocked: z.boolean().optional(),
  points: z.array(z.tuple([coordinate, coordinate, coordinate])).min(2).max(24) })).min(1).max(16);

const point = z.tuple([z.number(), z.number(), z.number()]);
export const routeResults = z.array(z.object({
  name, hit: z.boolean(), support: z.boolean(), length: z.number().nonnegative(),
  collisionSegment: z.number().int().min(1).max(23).optional(), impactCm: point.optional(),
  obstacle: z.string().max(128).optional(), firstUnsupportedFootCm: point.optional(),
}));

/** Foot positions in cm, in the PIE world. Sweeps use the actual pawn's size and collision profile. */
export function routeScript(list: z.infer<typeof routes>) {
  return `import unreal, json, math
world=unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_game_world()
pawn=unreal.GameplayStatics.get_player_controller(world,0).get_controlled_pawn()
cap=pawn.get_component_by_class(unreal.CapsuleComponent)
radius=cap.get_scaled_capsule_radius()
half=cap.get_scaled_capsule_half_height()
profile=cap.get_collision_profile_name()
debug=unreal.DrawDebugTrace.NONE
lib=unreal.SystemLibrary
up=unreal.Vector(0,0,half+2)
down=unreal.Vector(0,0,half+12)
def xyz(p):
    return [round(v,1) for v in (p.x,p.y,p.z)]
reports=[]
samples=0
for label, points in ${JSON.stringify(list.map(r => [r.name, r.points]))}:
    samples_xyz=[unreal.Vector(*p)+up for p in points]
    hit=False
    support=True
    length=0
    detail={}
    for segment,(a,b) in enumerate(zip(samples_xyz,samples_xyz[1:]),1):
        d=(b-a).length()
        length+=d
        n=max(1,math.ceil(d/30))
        samples+=n+1
        if samples>1024: raise ValueError("Split route set into shorter paths")
        collision=lib.capsule_trace_single_by_profile(world,a,b,radius,half,profile,False,[pawn],debug,True)
        if collision and not hit:
            hit=True
            detail["collisionSegment"]=segment
            try:
                # BreakHitResult outputs ImpactPoint at index 5 and HitActor at 9.
                data=collision.to_tuple() if hasattr(collision,"to_tuple") else unreal.GameplayStatics.break_hit_result(collision)
                detail["impactCm"]=xyz(data[5])
                if data[9]: detail["obstacle"]=data[9].get_name()[:128]
            except (AttributeError,IndexError,TypeError,RuntimeError):
                pass  # Older bindings may only expose the blocking flag.
        for i in range(n+1):
            p=a+(b-a)*(i/n)
            if not lib.line_trace_single_by_profile(world,p,p-down,profile,False,[pawn],debug,True):
                if support: detail["firstUnsupportedFootCm"]=xyz(p-up)
                support=False
    reports.append(dict(name=label,hit=hit,support=support,length=length,**detail))
json.dumps(reports)`;
}
