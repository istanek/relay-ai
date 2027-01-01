// Relay provider adapter shared by the standalone photo command and offline evaluations.
import { readFileSync as read, writeFileSync as write,existsSync } from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {detailBudget,makeDetailSheet} from './photo-details.mjs';

export const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
export const save=(file,v)=>write(file,typeof v==="string"?v:JSON.stringify(v,null,2),{flag:"wx"});
export async function makePlanner(r,folder,features){
 const {modelContext}=await import('../lib/models/modelContext.ts');
 const {effectiveOutputTokens}=await import('../lib/agent/outputBudget.ts');
 const {sceneReviewer}=await import('../lib/review/sceneReviewer.ts');
 const {api,model,endpoint}=r;
 const facts=await modelContext(endpoint,model,api.contextLimit(endpoint));
 const maxTokens=effectiveOutputTokens(api.readConfig().maxTokens,facts.limit,facts.maxOutputTokens);
 const sourcePath=r.sourcePath??"reference.jpg";
 const source=await r.view({path:sourcePath});
 assert.equal(source.result.sha256,features.sha256);
 assert.equal(source.images.length,1);
 return async (label,instruction,render,deadline=Infinity,detail)=>{
   assert.match(label,/^[a-zA-Z0-9_-]+$/);
   const images=[source.images[0].data];
   const renders=Array.isArray(render)?render:render?[render]:[];
   if(renders.length>3)throw Error("Too many diagnostic views");
   const files=renders.map(path=>({bytes:read(path),extension:"png"}));
   if(label.startsWith("review")&&files.length===2&&features.inputs?.alternate){
    const other=r.extra?.[0];
    if(!other||digest(other.bytes)!==features.inputs.alternate)throw Error("Alternate reference changed");
    files.splice(1,0,other);
   }
   const planning=/^(?:proposal[23]-)?plan[01]$/.test(label);
   if(planning)files.push(...(r.extra??[]));
   // Keep all original image numbers, including an alternate pair or both diagnostic orbits.
   const plan=planning&&label.endsWith("plan0")&&!renders.length&&Math.max(features.width,features.height)>=1024;
   const review=detail?.alignment&&renders.length&&label==="review"+detail.round;
   let details;
   if(plan||review){
    const reviewer=sceneReviewer([endpoint]);
    if(!reviewer?.verified||reviewer.model!==model)details={skipped:"unverified route"};
    else if(!detailBudget({context:facts.limit,maxTokens,instruction,images:1+files.length,remainingMs:deadline-Date.now()})){
     details={skipped:"budget"};
    }else{
     assert.match(sourcePath,/^reference\.(?:png|jpe?g|webp|gif)$/);
     const sheet=await makeDetailSheet({features,source:read(join(r.dir,sourcePath)),imageNumber:files.length+2,
      ...(review?{preview:files[0].bytes,alignment:detail.alignment,round:detail.round}:{})});
     if(sheet){
      files.push({bytes:sheet.bytes,extension:"png"});
      instruction+="\n"+sheet.instruction;
      details=sheet.receipt;
     }else details={skipped:"no eligible details"};
    }
   }
   for(const {bytes,extension} of files){
    if(!/^(?:png|jpe?g|webp)$/.test(extension))throw Error("Invalid review image");
    const name="review-"+digest(bytes).slice(0,20)+"."+extension;
    if(!existsSync(join(r.dir,name)))write(join(r.dir,name),bytes,{flag:"wx"});
    const preview=await r.view({path:name});
    assert.equal(preview.result.sha256,digest(bytes));
    assert.equal(preview.images.length,1);
    images.push(preview.images[0].data);
   }
   const prefix=join(folder,label);
   const started=Date.now();
   const timeout=Math.min(540000,deadline-started);
   if(timeout<1000)throw Error("Review time reserved for final rendering");
   save(prefix+".request.json",{model,endpoint:endpoint.label,source:features.sha256,started:new Date(started),maxTokens,context:facts.limit,images:images.map(i=>digest(i)),instruction,details});
   const content=[{type:"text",text:instruction},...images.map(url=>({type:"image_url",image_url:{url}}))];
   const answer=await r.act(()=>api.streamTurn([{role:"user",content}],{
    endpoint,model,maxTokens,contextTokens:facts.limit,enableThinking:false,reasoningEffort:"off",temperature:.1,supportsImages:true
   },{useTools:false,signal:AbortSignal.timeout(timeout),onThinking:()=>{},onDelta:()=>{}}));
   const result={model,endpoint:endpoint.label,elapsedMs:Date.now()-started,finish:answer.finishReason,sha256:digest(answer.content)};
   save(prefix+".txt",answer.content);
   save(prefix+".json",result);
   console.log(label,result.finish,result.elapsedMs,answer.content.length);
   if(answer.finishReason==="length"&&label.startsWith("review"))
    throw Object.assign(Error("Incomplete review discarded (length)"),{code:"INCOMPLETE_PHOTO_REVIEW"});
   if(answer.toolCalls.length||answer.finishReason==="length")return "";
   return answer.content;
 };
}
