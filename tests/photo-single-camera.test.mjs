import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const checks = `import sys, math, json, itertools, random
from copy import deepcopy
sys.dont_write_bytecode=True
sys.path.insert(0,sys.argv[-1])
from photo_room_fit import calibrate

def project(camera,aspect,x,y,z):
    focal=.5/math.tan(math.radians(camera["fov"])/2)
    return .5+focal*x/y,camera["horizon"]/1000+aspect*focal*(camera["eye"]-z)/y

def joints(camera,aspect):
    room=camera["room"]
    x,y=room["cameraX"],room["distance"]
    a,b=project(camera,aspect,-x,y,room["height"])
    c,d=project(camera,aspect,room["width"]-x,y,0)
    return a,b,c,d

def example(aspect,mirror,sign):
    true=dict(room=dict(width=4.2,length=9.,height=2.8,cameraX=2.35 if mirror else 1.85,distance=6.5,
              ceilingRef="top",floorRef="bottom",leftRef="l",rightRef="r"),
              horizon=470+sign*20,eye=1.42,fov=66)
    a,b,c,d=joints(true,aspect)
    lines=[[a,b,c,b],[a,d,c,d],[a,b,a,d],[c,d,c,b]]
    for x,y in [(a,b),(a,d),(c,b),(c,d)]:
        lines.append([x,y,.5+(x-.5)*.49,true["horizon"]/1000+(y-true["horizon"]/1000)*.49])
    lines.extend([[.35,.2,.62,.75],[.45,.1,.76,.1]])
    objects=[dict(id=k,box=v) for k,v in [
        ("l",[0,0,a,1]),("r",[c,0,1,1]),("top",[0,0,1,b]),("bottom",[0,d,1,1])]]
    parts=[]
    segments=[]
    for i,(x,y,w,t,h) in enumerate([(-.9,5.3,.56,.45,.94),(-.28,5.9,.55,.49,1.04),
                                      (.37,5.4,.51,.5,.92),(1.2,6,.71,.55,2.)]):
        pts=[project(true,aspect,u,v,z) for u,v,z in itertools.product((x-w/2,x+w/2),(y-t/2,y+t/2),(0,h))]
        xs,ys=zip(*pts)
        box=[min(xs),min(ys),max(xs),max(ys)]
        key="anchor_"+str(i)
        # Perturb the inventory hint independently of the direct silhouette.
        objects.append(dict(id=key,box=[v+(.003 if i%2 else -.003) for v in box]))
        segments.append(dict(id=key,accepted=True,confidence=.84,box=box))
        parts.append(dict(id=key,ref=key,kind="cabinet" if i==3 else "chair",depth=y,size=[w,t,h]))
    seed=deepcopy(true)
    seed["parts"]=parts
    seed.update(horizon=true["horizon"]+sign*76,fov=true["fov"]+sign*7,eye=1.42+sign*.09)
    seed["room"].update(cameraX=true["room"]["cameraX"]+sign*.2,distance=6.5+sign*.52)
    features=dict(type="interior",width=round(1200*aspect),height=1200,sha256="b"*64,objects=objects)
    evidence=dict(source=features["sha256"],lines=lines,segments=segments)
    return true,seed,features,evidence

scores=[]
for aspect,mirror,sign in itertools.product((.78,1.,1.24,1.45),(False,True),(-1,1)):
    true,seed,features,evidence=example(aspect,mirror,sign)
    original=deepcopy((seed,features,evidence))
    fitted,report=calibrate(seed,features,evidence)
    assert original==(seed,features,evidence)
    assert report["accepted"] and report["method"]=="single-view", report
    assert report["masks"]>=3 and len(report["candidates"])==3,report
    json.dumps(report,allow_nan=False)
    assert all(fitted["room"][k]==seed["room"][k] for k in ("width","length","height"))
    assert fitted["parts"]==seed["parts"]
    # Independent points are never supplied to the solver.
    sample=list(itertools.product((-.58,.19,.88),(3.8,4.6,6.3),(.33,1.4,2.1)))
    def error(camera):
        return sum(math.dist(project(camera,aspect,*p),project(true,aspect,*p)) for p in sample)/len(sample)
    scores.append(error(fitted)/error(seed))
    assert scores[-1]<.59 and math.dist(joints(fitted,aspect),joints(true,aspect))<math.dist(joints(seed,aspect),joints(true,aspect)),(aspect,report,scores[-1])

# Silhouettes alone may support a bounded candidate. A single stretched mask cannot.
true,seed,features,evidence=example(1.3,False,1)
trial,report=calibrate(seed,features,dict(evidence,lines=[]))
assert report["accepted"] and report["selected"]=="floor" and report["masks"]==4
def rejected(draft,features,ev):
    before=deepcopy(draft)
    output,record=calibrate(draft,features,ev)
    assert before==output==draft and not (record and record["accepted"]),record

for key in ("occluded","clipped","truncated"):
    rejected(dict(seed,parts=[dict(p,**{key:True}) for p in seed["parts"]]),features,dict(evidence,lines=[]))
rejected(dict(seed,parts=seed["parts"]*2),features,dict(evidence,lines=[]))
rejected(seed,features,dict(evidence,perspective=dict(support=7,vanishingPoint=[.28,.45])))
rejected(seed,dict(features,objects=[dict(o,confidence=.15) for o in features["objects"]]),
         dict(evidence,lines=evidence["lines"][:4]))
for ev in [dict(evidence,lines=[],segments=[]),dict(evidence,lines=[],segments=evidence["segments"][:1]),
           dict(evidence,lines=[],segments=[dict(s,confidence=.1) for s in evidence["segments"]]),
           dict(evidence,lines=[],segments=[dict(s,box=[0.,0.,1.,1.]) for s in evidence["segments"]]),
           dict(evidence,stereo=dict(accepted=True))]:
    rejected(seed,features,ev)
for change in [dict(cameraLocked=True),dict(room=dict(seed["room"],measured=True))]:
    rejected(dict(seed,**change),features,evidence)
rejected(seed,dict(features,type="exterior"),evidence)
rejected(seed,dict(features,inputs=dict(roomSpans=["w","d"])),evidence)
try:calibrate(seed,features,dict(evidence,source="a"*64))
except ValueError:pass
else:raise AssertionError("Mismatched evidence used")

# Parallel strips and an off-axis perspective do not vote for a horizon.
no_objects=dict(seed,parts=[])
noisy=[[v+(.006 if i%2 else -.005) for v in line] for i,line in enumerate(evidence["lines"][:4])]
room_only,report=calibrate(no_objects,features,dict(evidence,lines=noisy,segments=[]))
assert report["accepted"] and report["selected"]=="structure" and len(report["lines"])==4
assert math.dist(joints(room_only,1.3),joints(true,1.3))<math.dist(joints(seed,1.3),joints(true,1.3))
rejected(no_objects,features,dict(evidence,lines=[[.1,.2,.3,.4]]*12))
rejected(no_objects,features,dict(evidence,lines=evidence["lines"][4:8],
                                perspective=dict(support=5,vanishingPoint=[.9,.4])))
vp,fit=calibrate(no_objects,features,dict(evidence,lines=evidence["lines"][4:8]))
assert fit["accepted"] and abs(vp["horizon"]-490)<8
assert vp["room"]==no_objects["room"] and vp["eye"]==no_objects["eye"]
rejected(dict(no_objects,horizon=490),features,dict(evidence,lines=evidence["lines"][4:8]))

# Project two perpendicular facade axes from a shared 3-D corner with a
# rotated camera heading, perturbing endpoints as in image line detection.
def facades(aspect,heading,horizon,fov):
    a=math.radians(heading)
    camera=dict(fov=fov,horizon=horizon,eye=1.6)
    sample=random.Random(heading+horizon+fov)
    lines=[]
    for dx,dy in [(-math.cos(a),math.sin(a)),(math.sin(a),math.cos(a))]:
        for i,z in enumerate([-.6,.5,1.3,2.4,3.8]):
            x,y=project(camera,aspect,0,9,z)
            u,v=project(camera,aspect,dx*5,9+dy*5,z)
            line=[value+sample.uniform(-.00058,.00058) for value in (x,y,u,v)]
            assert min(line)>=0 and max(line)<=1,line
            lines.append(line if i%2 else line[2:]+line[:2])
    lines.extend([[x,.25,x+.0008,.73] for x in (.22,.48,.74)])
    lines.extend([[.17,.23,.55,.72],[.05,.9,.61,.89],[.28,.27,.54,.10]])
    return lines

parts=[dict(id="wall",kind="wood",depth=[8,10],p=[250,230,500,680]),
       dict(id="path",kind="stone",depth="ground",p=[80,700,780,933])]
outside=[]
for aspect,heading,horizon,fov in itertools.product((.95,1.45),(38,51),(435,548),(52,59)):
    lines=facades(aspect,heading,horizon,fov)
    photo=dict(type="exterior",width=round(1200*aspect),height=1200,objects=[],sha256="c"*64)
    raw=dict(horizon=horizon-63,fov=fov+6,eye=1.6,parts=parts)
    ev=dict(source=photo["sha256"],lines=lines)
    snapshot=deepcopy((raw,photo,ev))
    result,report=calibrate(raw,photo,ev)
    assert snapshot==(raw,photo,ev)
    assert report and report["accepted"] and report["method"]=="single-exterior",(aspect,heading,horizon,fov,report)
    assert min(report["support"])>=4 and report["verticals"]>=3
    assert result==dict(raw,fov=report["fov"],horizon=report["horizon"])
    reversed_lines=list(reversed(lines))
    assert calibrate(raw,photo,dict(ev,lines=reversed_lines))==(result,report)
    assert abs(result["fov"]-fov)<1 and abs(result["horizon"]-horizon)<8,report
    json.dumps(report,allow_nan=False)
    outside.append((abs(result["fov"]-fov),abs(result["horizon"]-horizon)))

for blocked in [dict(raw,locked=True),dict(raw,cameraLocked=True),dict(raw,measured=True),
                dict(raw,parts=[dict(parts[0],pinned=True)]),
                dict(raw,parts=[dict(parts[1],p=[50,530,880,960])]),
                dict(raw,horizon=242),dict(raw,fov=91),dict(raw,horizon=horizon,fov=fov)]:
    rejected(blocked,photo,ev)
rejected(raw,dict(photo,inputs=dict(chains=[dict(id="width",totalMm=6600)])),ev)
rejected(raw,dict(photo,objects=[dict(id="existing",fixed=True)]),ev)
rejected(raw,photo,None)
rejected(raw,photo,{})
rejected(raw,photo,dict(ev,stereo=dict(accepted=True)))
other=facades(aspect,heading,horizon-94,fov)
for bad in [[],lines[:10]+lines[13:],lines[:5]+lines[10:]+[lines[6]]*10,
            lines[:10]+[[x,.23,x+.1,.78] for x in (.1,.4,.7)],
            lines+[[x,.23,x+.038,.78] for x in (.1,.4,.7,.8)],
            lines[:10]+[lines[11]]*6,lines[:5]+other[5:10]+lines[10:],
            lines+other[:10],[[0,.03*i,.5,.03*i+.04] for i in range(20)]+lines[10:]]:
    rejected(raw,photo,dict(ev,lines=bad))
print("SINGLE_CAMERA="+json.dumps(dict(cases=len(scores),worst=max(scores),mean=sum(scores)/len(scores),
    exteriorCases=len(outside),worstFov=max(u for u,v in outside),worstHorizon=max(v for u,v in outside))))
`;

test("single-view camera proposals improve independent projections across layouts and reject unsupported cues",{
  skip: !process.env.RELAY_TEST_BLENDER,
},t=>{
  const run=spawnSync(process.env.RELAY_TEST_BLENDER,[
    "--background","--factory-startup","--disable-autoexec","--python-exit-code","1",
    "--python-expr",checks,"--",resolve("skills/relay-blender"),
  ],{encoding:"utf8",windowsHide:true,timeout:90000});
  if(run.error)throw run.error;
  assert.equal(run.status,0,run.stdout+run.stderr);
  const result=JSON.parse(run.stdout.match(/^SINGLE_CAMERA=(.+)$/m)[1]);
  assert.equal(result.cases,16);
  assert.equal(result.exteriorCases,16);
  t.diagnostic("Interior projection error ratios and exterior camera errors "+JSON.stringify(result));
});
