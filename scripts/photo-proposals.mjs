// Compare independent drafts only against the same immutable observations.
// Part names and local coordinates belong to each draft and cannot be shared.
import {mkdirSync,cpSync} from "node:fs";
import {basename,join} from "node:path";
import {assess,planPhoto} from "../skills/relay-blender/photo_workflow.mjs";
import {digest,save} from "./photo-model.mjs";

const strategies=[
 "",
 "Work from depth and occlusion first. Trace the near silhouettes, support contacts, partial objects at the image boundary and the visible surfaces behind them. Check the resulting layout against perspective lines.",
 "Work from large outlines and converging lines first. Check each observation against the resulting perspective, then fill in small details without disturbing the silhouette."
];
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1;
const hash=value=>digest(JSON.stringify(value,null,2));
const average=values=>values.reduce((sum,n)=>sum+n,0)/values.length;
const reserve=(best,width)=>Math.max(60000,Math.ceil(best.previewMs*4*(width/2880)**2));
const reason=e=>String(e.message).slice(0,240);
export function rankEvidence(features,scene){
 const {alignment:a,geometry:g,draft}=scene;
 if(a.source!==features.sha256||g.features!==hash(features)||g.draft!==hash(draft))
  throw Error("Candidate does not match the fixed inputs");
 const expected=new Map(features.objects.map(o=>[o.id,o.box]));
 if(!expected.size||a.rows.length!==expected.size)throw Error("Missing observation");
 for(const row of a.rows){
  if(!expected.has(row.id)||!unit(row.iou)||JSON.stringify(row.box)!==JSON.stringify(expected.get(row.id)))
   throw Error("Different inventory");
  expected.delete(row.id);
 }
 const pixels=p=>{
  if(!unit(p?.colorError)||!unit(p.edgeError))throw Error("Invalid photo comparison");
  return (p.colorError+p.edgeError)/2;
 };
 let error=pixels(a.pixels);
 const alt=a.secondary;
 if(alt){
  if(!features.inputs?.alternate||alt.source!==features.inputs.alternate)throw Error("Unbound second view");
  error=(error+pixels(alt.pixels))/2;
 }
 const n=a.rows.length,overlap=average(a.rows.map(r=>r.iou));
 const missing=a.rows.filter(r=>!r.iou).length;
 const masks=a.vision?.masks?.filter(m=>m.confidence>=.5)??[];
 const contour=masks.length>=3?average(masks.map(m=>m.iou)):null;
 const issues=(a.physical?.issueCount??0)+g.warnings.length+(g.residualWarnings??g.jointWarnings??[]).length;
 if(!Number.isSafeInteger(issues)||issues<0||contour!==null&&!unit(contour))throw Error("Invalid scene evidence");
 // Scalar ranking is a heuristic for choosing the starting point only.
 const score=.5*(1-error)+.25*overlap+.15*(contour??overlap)+.1*(1-missing/n)-.25*Math.min(1,issues/n);
 return {score,overlap,missing,issues,error,contour,registered:alt?(alt.cutaway.length?1:2):0};
}

export async function propose({features,ask,measurements,compile,requested,out,deadline,width}){
 if(!Number.isInteger(requested)||requested<1||requested>strategies.length)throw Error("Invalid proposal count");
 const candidates=[];
 let best,selected,modelMs=0;
 for(let id=1;id<=requested;id++){
  const entry={id,valid:false};
  candidates.push(entry);
  const stop=best?deadline-reserve(best,width):Infinity;
  if(best&&stop-Date.now()<modelMs+best.compileMs*1.35){
   entry.skipped="Final render reserve";
   continue;
  }
  try{
   const base=join(out,"proposal"+id);
   mkdirSync(base);
   const started=Date.now();
   const draft=await planPhoto(features,(label,instruction)=>{
    entry.label=(id===1?"":"proposal"+id+"-")+label;
    const hint=strategies[id-1];
    return ask(entry.label,hint?hint+"\n"+instruction:instruction,undefined,stop);
   },measurements);
   const spent=Date.now()-started;
   const built=await compile(draft,0,stop,null,{base});
   const evidence=rankEvidence(features,built);
   const {features:input,blend,draft:plan}=built.geometry;
   Object.assign(entry,evidence,{valid:true,source:features.sha256,features:input,draft:plan,blend,preview:built.preview});
   if(!selected||entry.registered>selected.registered||
       entry.registered===selected.registered&&entry.score>selected.score){
    best=built;
    selected=entry;
    modelMs=spent;
   }
  }catch(e){entry.error=reason(e)}
 }
 const proposals={requested,selected:selected?.id??null,candidates};
 save(join(out,"proposals.json"),proposals);
 if(!best)throw Error("No usable scene. See proposals.json");
 return {best,modelMs,proposals};
}

// Probe a correction before spending time rendering it. Keep the unmodified
// draft and its preview, even if a correction wins. Only host code sets flags.
export async function refineInitial({best,out,compile,deadline,width,flags,stereo,room=true}){
 const trials=[];
 const steps=[];
 if(!stereo)steps.push("camera");
 if(room)steps.push("check");
 for(const key of steps){
  const stop=deadline-reserve(best,width);
  const row={key,accept:false,baseline:best.geometry.blend};
  trials.push(row);
  if(stop-Date.now()<best.compileMs*1.35){row.reasons=["Final render reserve"];continue}
  try{
   const base=join(out,"initial-"+key);
   mkdirSync(base);
   const trial=await compile(best.draft,0,stop,null,{base,...flags,[key]:true,trial:key});
   const evidence=key==="camera"?trial.geometry.fit?.camera:trial.geometry.room?.preflight;
   if(best.geometry.features!==trial.geometry.features||best.geometry.draft!==trial.geometry.draft||
      (key==="camera"?!evidence?.accepted:!evidence?.adjusted?.length))throw Error("Unverified correction");
   Object.assign(row,assess(best,trial),{candidate:trial.geometry.blend,method:evidence.method,
    adjusted:evidence.adjusted,before:best.alignment.mean,after:trial.alignment.mean});
   if(row.accept){
    best=trial;
    flags[key]=true;
   }
  }catch(e){row.reasons=[reason(e)]}
 }
 save(join(out,"initial-trials.json"),trials);
 return {best,trials};
}

export function promote(best,out){
 const folder=join(out,"v0");
 cpSync(best.folder,folder,{recursive:true,force:false,errorOnExist:true});
 return {...best,index:0,folder,renders:best.renders.map(f=>join(folder,basename(f)))};
}
