import test from "node:test";
import assert from "node:assert/strict";
import { contractStatus, readContractStatus } from "../lib/harness/contract.ts";
import { deferredUnreal } from "../lib/harness/sceneRequirements.ts";
import { sceneChecks } from "../lib/review/verification.ts";
import { sceneFocus } from "../lib/review/sceneCritique.ts";

const start = "Fotorealistické rendery interiéru a exteriéru z fotografií a půdorysu v Blenderu, průchod v Unreal Engine s přepínáním PT/RT.";
const stop = "Teď jen Blender. Unreal Engine, průchod a přepínání úplně vynech, s tímto editorem už nepracuj.";
const back = "A teď přidej i průchod v Unreal Engine.";
const contract = { objective: start, runId: "original", requirements: [
  {id:"r1",text:"Blender scene from floor plan",kind:"artifact"},
  {id:"r2",text:"Unreal walkthrough with collision checks",kind:"artifact",corrected:{from:"behavior",reason:"Change of scope"}},
],checks:[
  {id:"c1",state:"active",requirement:"r1",kind:"file_exists",target:"scene.blend"},
  {id:"c2",state:"active",requirement:"r2",kind:"file_contains",target:"scope.md",expected:"Blender only"},
]};
const row = (content,role="user",run_id="run") => ({role,run_id,content});
const checks = async (...extra) => (await sceneChecks([row(start,"user","original"),...extra],contract,"run",".")).map(c=>c.checkId).sort();

test("user deferral removes only automatic game probes, even across a continuation with the old objective", async () => {
  const all = await checks();
  assert.deepEqual(all,["scene-fidelity","scene-framing","scene-game-detail","scene-geometry","scene-modes","scene-reference","scene-routes","scene-walk"]);
  const remaining = ["scene-fidelity","scene-geometry","scene-reference"];
  for (const change of [stop,"asi bych zatim neudelal pruchod v UE, zatim jen reality scan a rendery v Blenderu, idealne PT",
    "Skip Unreal Engine for now.","Blender only."]) {
    assert.deepEqual(await checks(row(change),row("Check the two PNG files.")),remaining);
    assert.deepEqual(await checks(row(change),row(back)),all);
    assert.deepEqual(await checks(row(change),row("Resume the UE walkthrough.")),all);
  }
  assert.equal(sceneFocus(start+"\n"+stop).game,false);
  assert.equal(sceneFocus(start+"\n"+stop).paired,true);
});

test("tool results, unrelated runs, quoted phrases and ambiguous mentions do not defer checks",async () => {
  const all=await checks();
  assert.deepEqual(await checks(row(stop,"assistant"),row(stop,"tool"),row(stop,"user","other")),all);
  for (const text of ["Should I skip Unreal?", "Don't skip UE.", "Skip Blender, keep Unreal.", "Only Blender for rendering.",
    "Skip Unreal materials.", "The text says skip Unreal.", "> Skip Unreal.", "Skip UE, but build the walkthrough."]) {
    assert.equal(deferredUnreal(text),false,text);
  }
});

test("deferred behavior is separate from passes and all explicit replacement checks still have to pass",()=>{
  const c={c1:{passed:true},c2:{passed:true},"scene-geometry":{passed:true}};
  const status=(checks=c,task=contract)=>contractStatus(task,{checks},{allowCommands:true,deferUnreal:true});
  assert.equal(contractStatus(contract,{checks:c}).complete,false);
  assert.equal(status().complete,true);
  assert.deepEqual(readContractStatus(status()).deferredUnreal,["r2"]);
  assert.deepEqual(status().requirements.map(r=>r.id),["r1"]);
  assert.equal(status({...c,c2:{passed:false,detail:"missing"}}).complete,false);
  assert.equal(status({...c,"scene-geometry":undefined}).complete,false);
  const game={...contract.requirements[1],text:"Verify PIE collision and PT switching, report simulated input separately."};
  assert.deepEqual(status(c,{...contract,requirements:[contract.requirements[0],game]}).deferredUnreal,["r2"]);
  assert.equal(status(c,{...contract,requirements:[contract.requirements[1]]}).complete,false);
  for(const change of [{corrected:undefined,kind:"behavior"},{text:"Unreal walkthrough and Blender renders"}]) {
    assert.equal(status(c,{...contract,requirements:[contract.requirements[0],{...contract.requirements[1],...change}]}).complete,false);
  }
});
