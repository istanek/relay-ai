import {basename,join,resolve} from "node:path";
import {existsSync,mkdirSync,readFileSync as read,realpathSync,statSync} from "node:fs";
import {isDeepStrictEqual as same} from "node:util";
import {spawnSync} from "node:child_process";
import {makePlanner,save,digest} from "./photo-model.mjs";
import {assess,parseDraft,MAX_PHOTO_REVIEWS} from "../skills/relay-blender/photo_workflow.mjs";
import {propose,refineInitial,promote} from "./photo-proposals.mjs";
import {revise,selection,failedBeforeDispatch} from "./photo-revisions.mjs";
import {comparePixels,estimateTones,assessTones,dampTones} from "../skills/relay-blender/photo_evidence.mjs";
import {localVision,inspectPhoto,estimatePose,cues} from "./photo-vision.mjs";
const json=(folder,file)=>JSON.parse(read(join(folder,file+".json"),"utf8"));
function blenderJob(exe,mode,folder,width,script,deadline=Infinity){
 const timeout=Math.min(480000,deadline-Date.now());
 if(timeout<1000)throw Error("Review time reserved for final rendering");
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|USERPROFILE|APPDATA|LOCALAPPDATA|HOME|HOMEDRIVE|HOMEPATH|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|CUDA_VISIBLE_DEVICES|LANG|LC_ALL|XDG_RUNTIME_DIR)$/i.test(key)));
 const proc=spawnSync(exe,["--background","--factory-startup","--disable-autoexec","--python-exit-code","1","--python",script,"--",mode,folder,String(width)],
  {timeout,maxBuffer:4*1024*1024,windowsHide:true,encoding:"utf8",env});
 save(join(folder,mode+".log"),(proc.stdout||"")+"\n"+(proc.stderr||""));
 if(proc.error)throw proc.error;
 if(proc.status!==0)throw Error("Blender "+mode+" failed. See "+join(folder,mode+".log"));
}
export async function reconstruct(r,options){
 return runPipeline(r,options);
}

// Offline regression test for the builder. Reuse exactly the selected proposal.
// No original Blender file, executable content, estimated tones or planner calls are reused.
export async function rebuildSelected(previous,source,options){
 const result=json(previous,"result");
 if(!selection.test(result.selected))throw Error("Invalid selection");
 let reviews=options.replayReviews?result.history:[];
 if(!Array.isArray(reviews)||reviews.length>MAX_PHOTO_REVIEWS)throw Error("Invalid archived reviews");
 while(reviews.length){
  const row=reviews.at(-1),key="review"+reviews.length;
  if(existsSync(join(previous,key+".request.json")))break;
  if(row.round!==reviews.length||!failedBeforeDispatch(result,row)||!same(row,json(previous,"round"+reviews.length))||
     existsSync(join(previous,key+".json"))||existsSync(join(previous,key+".txt")))
   throw Error("Missing archived request");
  reviews=reviews.slice(0,-1);
 }
 const entry=reviews.length?"v0":result.selected;
 const dir=join(previous,entry);
 const info=json(dir,"geometry");
 if((!reviews.length&&info.blend!==result.render.blend)||digest(read(join(dir,"draft.json")))!==info.draft||
    digest(read(join(dir,"features.json")))!==info.features)throw Error("Proposal changed");
 const features=json(dir,"features");
 if(features.sha256!==result.source)throw Error("Mismatched reference");
 const draft=parseDraft(read(join(dir,"draft.json"),"utf8"));
 if(digest(JSON.stringify(draft,null,2))!==info.draft)throw Error("Draft must round-trip exactly");
 const receipt={mode:reviews.length?"offline-reviews":"offline-rebuild",selected:result.selected,entry,draft:info.draft,features:info.features,
   result:digest(read(join(previous,"result.json"))),model:result.model};
 // Replay only exact responses to the same parent draft. Once the builder
 // selects a different path, no answer to the new scene exists in the archive.
 const replies=reviews.map((item,k)=>{
  const label="review"+(k+1), parent="v"+item.reviewed;
  if(!selection.test(parent)||item.round!==k+1)throw Error("Unbound archived round");
  const base=join(previous,parent),meta=json(base,"geometry"),request=json(previous,label+".request");
  const answer=json(previous,label),raw=read(join(previous,label+".txt"),"utf8");
  if(request.model!==result.model||request.source!==result.source||answer.model!==result.model||
     digest(raw)!==answer.sha256||!["stop","length"].includes(answer.finish)||meta.features!==info.features||
     digest(read(join(base,"draft.json")))!==meta.draft||!request.instruction.includes(JSON.stringify(json(base,"draft"))))
   throw Error("Archive does not match the recorded draft");
  return {label,raw,draft:meta.draft,answer:answer.sha256,finish:answer.finish};
 });
 if(replies.length)receipt.reviews=replies.map(({label,draft,answer,finish})=>({label,draft,answer,finish}));
 const ask=async(label,instruction,images,deadline,{round,draftHash})=>{
  const reply=replies[round-1];
  if(reply.label!==label||reply.draft!==draftHash)throw Error("Replay diverged from the reviewed draft");
  if(reply.finish==="length")throw Object.assign(Error("Incomplete review discarded (length)"),{code:"INCOMPLETE_PHOTO_REVIEW"});
  return reply.raw;
 };
 const runtime={features,dir:".",sourcePath:resolve(source),model:result.model,endpoint:{id:null}};
 mkdirSync(options.out);
 save(join(options.out,"replay.json"),receipt);
 return runPipeline(runtime,{...options,width:result.render.resolution[0],rounds:replies.length},{draft,receipt,ask});
}

async function runPipeline(r,{out,blender,width=2880,rounds=8,script,deadline=Infinity,visionMode="auto",other,proposals:requested=2},replay){
 const exe=realpathSync(blender);
 if(!/^blender(?:\.exe)?$/i.test(basename(exe))||!statSync(exe).isFile()||!Number.isInteger(rounds)||rounds<0||rounds>MAX_PHOTO_REVIEWS||!Number.isInteger(width)||width<480||width>4096)throw Error("Invalid reconstruction settings");
 const features=r.features;
 if(!features.objects.length||features.type==="plan")throw Error("Expected photo observations");
 const ask=replay?replay.ask:await makePlanner(r,out,features);
 const source=read(replay?r.sourcePath:join(r.dir,r.sourcePath));
 if(digest(source)!==features.sha256)throw Error("Reference changed");
 const config=localVision(exe,script,visionMode);
 const vision=config?await inspectPhoto(config,out,features,source,other):null;
 if(vision)console.log("Vision",vision.lines.length,"lines",vision.segments.filter(s=>s.accepted).length,"masks",vision.stereo?.pairs.length??0,"matches");
 async function measureOther(folder,record,expected){
  if(!record)return null;
  if(!other||record.name!==expected)throw Error("Unbound alternate camera");
  const image=read(join(folder,expected));
  if(digest(image)!==record.file)throw Error("Alternate render changed");
  return {...record,source:digest(other),pixels:await comparePixels(other,image)};
 }
 const flags={};
 async function compile(draft,index,compileBy,tones,options=flags){
  const started=Date.now();
  const folder=resolve(options.base??out,"v"+index);
  mkdirSync(folder);
  save(join(folder,"features.json"),features);
  save(join(folder,"draft.json"),draft);
  if(String(index).includes("-objects"))save(join(folder,"object-fit.json"),{source:features.sha256,draft:digest(read(join(folder,"draft.json")))});
  if(tones)save(join(folder,"tones.json"),tones);
  let measured,pose;
  if(vision){
   save(join(folder,"vision.json"),vision);
   const calibration=options.camera||String(index).includes("-camera");
   if(options.check)save(join(folder,"preflight.json"),{source:features.sha256,draft:digest(read(join(folder,"draft.json")))});
   if(calibration)save(join(folder,"camera-fit.json"),{source:features.sha256,draft:digest(read(join(folder,"draft.json")))});
   blenderJob(exe,"probe",folder,width,script,compileBy);
   measured=json(folder,"measurement");
   if(measured.draft!==digest(read(join(folder,"draft.json"))))throw Error("Changed vision proposal");
   if(calibration&&!measured.cameraFit?.accepted)throw Error("Insufficient independent anchors for a better primary camera");
   if(options.trial==="check"&&!measured.preflight?.adjusted?.length)throw Error("No supported placement changes");
   const stereo=vision.stereo;
   pose={...estimatePose(config,folder,stereo,measured.xyz,measured.bounds,measured.primary),
    draft:measured.draft,source:features.sha256,secondary:stereo?.secondary,otherAspect:stereo?.otherAspect};
   save(join(folder,"pose.json"),pose);
  }
  blenderJob(exe,"build",folder,width,script,compileBy);
  blenderJob(exe,"preview",folder,width,script,compileBy);
  const alignment=json(folder,"alignment"),geometry=json(folder,"geometry");
  const preview=json(folder,"preview");
  const renders=["preview.png","orbit-plus.png","orbit-minus.png"].map(name=>join(folder,name));
  const images=renders.map(path=>read(path));
  if(preview.blend!==geometry.blend||digest(images[0])!==preview.file||
     preview.views?.length!==2||preview.views.some((v,i)=>v.degrees!==[12,-12][i]||digest(images[i+1])!==v.file))
    throw Error("Inconsistent preview evidence");
  alignment.pixels=await comparePixels(source,images[0]);
  save(join(folder,"pixels.json"),{source:features.sha256,preview:preview.file,...alignment.pixels});
  if(measured){
   alignment.vision={masks:measured.masks,depth:measured.depth,pose:{accepted:pose.accepted,
    method:pose.method,median:(pose.meshTest??pose.test)?.median,reason:pose.reason}};
   if(pose.accepted){
    alignment.secondary=await measureOther(folder,preview.alternate,"alternate-preview.png");
    if(!alignment.secondary)throw Error("Missing registered alternate");
    renders.splice(1,2,join(folder,"alternate-preview.png"));
   }
   save(join(folder,"views.json"),{vision:alignment.vision,secondary:alignment.secondary});
  }
  console.log("v"+index,geometry.objects,"objects",geometry.warnings.length,"errors, inventory mean",alignment.mean);
  return {index,folder,draft,alignment,geometry,renders,preview:preview.file,visibility:measured?.visibility,
   compileMs:Date.now()-started,previewMs:preview.elapsed*1000};
 }
 let initial,proposals,initialTrials,modelMs=0;
 if(replay){
  const base=join(out,"replayed");
  mkdirSync(base);
  initial=await compile(replay.draft,0,undefined,null,{base});
 }else{
  ({best:initial,proposals,modelMs}=await propose({features,ask,measurements:vision?cues(vision):null,
    compile,requested,out,deadline,width}));
 }
 const room=features.type==="interior"&&!!initial.draft.room;
 if(vision&&(room||features.type==="exterior"&&!vision.stereo?.accepted)){
  ({best:initial,trials:initialTrials}=await refineInitial({best:initial,out,compile,deadline,width,flags,
   stereo:vision.stereo?.accepted,room}));
 }
 initial=promote(initial,out);
 const review=await revise({initial,features,ask,compile,rounds,deadline,width,modelMs,
  record:item=>save(join(out,"round"+item.round+".json"),item)});
 let {best}=review;
 const {history,warnings,lastIssues,optimization}=review;
 const stop=deadline-Math.max(60000,Math.ceil(best.previewMs*4*(width/2880)**2));
 // A changed camera also changes projected furniture. A lower calibration
 // residual alone cannot replace the original proposal.
 let cameraTrial;
 if(vision?.stereo?.accepted&&!best.alignment.secondary&&features.type==="interior"&&best.draft.room&&
    features.inputs?.chains?.length>=2&&stop-Date.now()>best.compileMs*1.35){
  cameraTrial={baseline:"v"+best.index,candidate:"v"+best.index+"-camera",accept:false};
  try{
   const next=await compile(best.draft,best.index+"-camera",stop);
   const {reasons}=assess(best,next);
   if(!next.alignment.secondary)reasons.push("Second camera still unverified");
   if(next.geometry.features!==best.geometry.features||next.geometry.draft!==best.geometry.draft)
    reasons.push("Changed proposal or measurements");
   cameraTrial={...cameraTrial,reasons,accept:!reasons.length,fit:next.geometry.fit.camera,
    before:best.alignment.mean,after:next.alignment.mean,pose:next.alignment.vision.pose};
   if(cameraTrial.accept)best=next;
  }catch(error){
   cameraTrial.reasons=[String(error.message).slice(0,250)];
  }
  save(join(out,"camera-trial.json"),cameraTrial);
 }
 let objectTrial;
 if(((features.type==="interior"&&best.draft.room)||features.type==="exterior")&&stop-Date.now()>best.compileMs*1.35){
  objectTrial={baseline:"v"+best.index,candidate:"v"+best.index+"-objects",accept:false};
  try{
   const next=await compile(best.draft,best.index+"-objects",stop);
   const {reasons}=assess(best,next);
   const evidence=next.geometry.room?.objectFit??next.geometry.fit?.visibility;
   if(!evidence||next.geometry.features!==best.geometry.features||next.geometry.draft!==best.geometry.draft)
    reasons.push("Unbound object fit");
   else if(!evidence.adjusted.length)reasons.push("No supported geometry changes");
   objectTrial.evidence=evidence;
   objectTrial={...objectTrial,accept:!reasons.length,reasons,before:best.alignment.mean,after:next.alignment.mean,
    colorError:next.alignment.pixels.colorError,edgeError:next.alignment.pixels.edgeError};
   if(objectTrial.accept)best=next;
  }catch(error){objectTrial.reasons=[String(error.message).slice(0,250)]}
  save(join(out,"object-trial.json"),objectTrial);
 }
 // Fit illumination and reflectance on the selected draft only. A second build
 // keeps the original .blend intact and independently rechecks visibility.
 let balance={accept:false,reasons:["Insufficient time before final rendering"]};
 if(stop-Date.now()>best.compileMs*1.35){
  try{
   const before=read(best.renders[0]);
   const second=best.alignment.secondary?{reference:other,preview:read(best.renders[1]),
    ownership:json(best.folder,"alternate-materials")}:null;
   if(second&&digest(second.preview)!==best.alignment.secondary.file)throw Error("Alternate preview changed");
   const settings=await estimateTones(source,before,json(best.folder,"materials"),second);
   async function trialFit(settings,suffix){
    const tones={...settings,source:features.sha256,draft:best.geometry.draft,preview:digest(before),
     secondary:second?{source:digest(other),preview:digest(second.preview)}:undefined};
    const next=await compile(best.draft,best.index+suffix,stop,tones);
    const after=read(next.renders[0]);
    const verdict=await assessTones(source,before,after);
    const reasons=[...verdict.reasons];
    const oldOther=best.alignment.secondary?.pixels,newOther=next.alignment.secondary?.pixels;
    if(oldOther&&(!newOther||newOther.colorError>oldOther.colorError+.006||newOther.edgeError>oldOther.edgeError+.012))
     reasons.push("Alternate view worsened");
    if(second&&newOther){
     const check=await assessTones(other,second.preview,read(next.renders[1]));
     verdict.secondary={before:oldOther.colorError,after:newOther.colorError,worstRegression:check.worstRegression};
     if(check.worstRegression>.06)reasons.push("Local color regression in alternate view");
    }
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    for(const key of ["draft","features","room","parts","refs","warnings","objects","grounded","fit","alternate"]){
     if(!same(best.geometry[key],next.geometry[key]))reasons.push("Scene changed: "+key);
    }
    if(!same(best.alignment.rows,next.alignment.rows)||!same(best.alignment.physical,next.alignment.physical))
     reasons.push("Visibility or physical checks changed");
    if(vision&&!same(json(best.folder,"pose"),json(next.folder,"pose")))reasons.push("Secondary camera changed");
    if(digest(read(join(best.folder,"materials.json")))!==digest(read(join(next.folder,"materials.json"))))
     reasons.push("Material visibility changed");
    if(second&&digest(read(join(best.folder,"alternate-materials.json")))!==digest(read(join(next.folder,"alternate-materials.json"))))
     reasons.push("Alternate material visibility changed");
    if(next.geometry.balance?.sha256!==digest(read(join(next.folder,"tones.json"))))
     reasons.push("Unverified material adjustment");
    const trial={...verdict,reasons,accept:verdict.accept&&!reasons.length,baseline:"v"+best.index,
     candidate:"v"+next.index,exposure:settings.exposure,materials:next.geometry.balance?.materials.length};
    return {trial,next};
   }
   let attempt=await trialFit(settings,"-fit");
   const damped=dampTones(settings,attempt.trial);
   if(damped&&stop-Date.now()>attempt.next.compileMs*1.35){
    const first=attempt.trial;
    attempt=await trialFit(damped,"-soft-fit");
    attempt.trial.previous=first;
   }
   balance=attempt.trial;
   if(balance.accept)best=attempt.next;
  }catch(error){
   balance={accept:false,reasons:[String(error.message).slice(0,250)]};
   warnings.push({error:"Reference balance failed. Original scene retained."});
  }
 }
 save(join(out,"balance.json"),balance);
 console.log("Reference balance",balance.accept,balance.reasons);
 blenderJob(exe,"final",best.folder,width,script);
 const missed=best.alignment.rows.filter(o=>o.iou<.50).map(o=>o.id);
 const possibleGaps=best.geometry.residualWarnings??best.geometry.jointWarnings??[];
 const render=json(best.folder,"final");
 const bytes=read(join(best.folder,"final.png"));
 if(digest(bytes)!==render.file||render.blend!==best.geometry.blend)throw Error("Inconsistent final render");
 const pixels=await comparePixels(source,bytes);
 const alternate=await measureOther(best.folder,render.alternate,"alternate.png");
 if(vision?.stereo&&!alternate)warnings.push({error:"Second photograph could not be registered. No alternative viewpoint was substituted."});
 if(alternate?.cutaway.length)warnings.push({error:"Second camera outside the room. Camera-only cutaway used for "+alternate.cutaway.join(", ")});
 const physical=best.alignment.physical;
 const status=warnings.length||best.geometry.warnings.length||missed.length||lastIssues.length||possibleGaps.length||physical?.issueCount?"needs_review":"unverified";
 const result={status,source:features.sha256,model:r.model,connection:r.endpoint.id,selected:"v"+best.index,
  ...(replay?{replay:replay.receipt}:{}),
  proposals,initialTrials,
  matchToModelInventory:best.alignment.mean,missed,buildFailures:best.geometry.warnings,possibleGaps,warnings,history,render,
  fit:best.geometry.fit,physical,pixels,balance,cameraTrial,objectTrial,optimization,alternate,vision:best.alignment.vision,diagnosticViews:json(best.folder,"preview").views,
  limitations:(alternate?"Two-view reconstruction with estimated camera. ":"Single-view reconstruction. ")+"Depth, scale and hidden surfaces are estimates. Agreement with the model's own inventory does not establish fidelity."};
 save(join(out,"result.json"),result);
 console.log(status,result.selected,missed.length,"low or missing observations");
 return result;
}
