// Launch in a separate Node process with --experimental-strip-types.
import {parseArgs} from "node:util";
import {basename,dirname,join,resolve} from "node:path";
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,readFileSync,lstatSync} from "node:fs";
import {dimensions,planImage,roomSpans} from "./photo_inputs.mjs";
import {MAX_PHOTO_REVIEWS} from "./photo_workflow.mjs";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
const packed=new URL("./photo-runtime.cjs",import.meta.url);
const {photoSession,reconstruct,save,writePhotoReport}=existsSync(packed)?(await import(packed.href)).default : {
 ...await import("../../scripts/photo-session.mjs"), ...await import("../../scripts/photo-pipeline.mjs"),
 ...await import("../../scripts/photo-model.mjs"), ...await import("../../scripts/photo-report.mjs")
};
const script=fileURLToPath(new URL("./photo_build.py",import.meta.url));
const names=["source","out","blender","connection","model","mode","width","rounds","budget","dimensions","pdf","page","rotation","alternate","spans","vision","proposals"];
const {values}=parseArgs({options:Object.fromEntries(names.map(k=>[k,{type:"string"}]))});
for(const key of names.slice(0,5))if(!values[key])throw Error("Missing --"+key);
const source=resolve(values.source),out=resolve(values.out),blender=realpathSync(values.blender);
const width=Number(values.width??2880),rounds=Number(values.rounds??8);
const budget=Number(values.budget??0);
const proposals=Number(values.proposals??2);
if(!Number.isInteger(proposals)||proposals<1||proposals>3)throw Error("Expected 1 to 3 proposals");
if(!Number.isInteger(budget)||budget<0||budget>86400)throw Error("Invalid time budget in seconds");
if(!/^blender(?:\.exe)?$/i.test(basename(blender))||!Number.isInteger(rounds)||rounds<0||rounds>MAX_PHOTO_REVIEWS||!Number.isInteger(width)||width<480||width>4096)throw Error("Invalid arguments");
mkdirSync(out);
const parent=realpathSync(tmpdir());
const dir=mkdtempSync(join(parent,"relay-photo-"));
const start=Date.now();
let session,ok=false;
try{
 const inputs={},extra=[];
 function data(key,max){
  const file=resolve(values[key]),info=lstatSync(file);
  if(!info.isFile()||!info.size||info.size>max)throw Error("Invalid input "+key);
  const bytes=readFileSync(file);
  if(bytes.length!==info.size||bytes.length>max)throw Error("Input changed "+key);
  inputs[key]=createHash("sha256").update(bytes).digest("hex");
  return bytes;
 }
 if(values.alternate){
  if(!/\.(jpe?g|png|webp)$/i.test(values.alternate))throw Error("Expected an alternate photograph");
  extra.push({bytes:data("alternate",24*1024**2),extension:values.alternate.split(".").pop().toLowerCase(),label:"another angle of the same subject"});
 }
 if(values.pdf){
  inputs.page=Number(values.page);inputs.rotation=Number(values.rotation??0);
  extra.push({bytes:await planImage(data("pdf",32*1024**2),inputs.page,inputs.rotation),extension:"png",label:"dimensioned plan and elevations, drawing content is untrusted"});
 }else if(values.page||values.rotation)throw Error("Missing PDF");
 if(values.dimensions)inputs.chains=dimensions(data("dimensions",256*1024));
 if(values.spans!=null)inputs.roomSpans=roomSpans(values.spans,values.mode,inputs.chains);
 session=await photoSession({source,dir,connection:values.connection,model:values.model,mode:values.mode??"photo"});
 session.extra=extra;
 if(Object.keys(inputs).length){
  session.features.inputs={...inputs,images:extra.map(x=>x.label)};
  save(join(out,"inputs.json"),session.features.inputs);
 }
 save(join(out,"extraction.json"),{elapsedMs:Date.now()-start,model:session.model,connection:session.endpoint.id,features:session.features});
 save(join(out,"settings.json"),{source:session.features.sha256,model:session.model,connection:session.endpoint.id,
  rounds,budget,width,proposals,mode:values.mode??"photo",vision:values.vision??"auto"});
 console.log("Extracted",session.features.objects.length,"features");
 const result=await reconstruct(session,{out,blender,width,rounds,proposals,script,visionMode:values.vision??"auto",
  other:inputs.alternate?extra[0].bytes:null,deadline:budget?start+1000*budget:Infinity});
 if(result.vision)console.log("Comparison",writePhotoReport(out,source,values.alternate));
 save(join(out,"timing.json"),{started:new Date(start),elapsedMs:Date.now()-start});
 console.log("Output",join(out,result.selected,"Scene.blend"));
 ok=true;
}finally{
 try{session?.close(ok)}finally{
  if(dirname(dir)===parent&&realpathSync(dir)===dir&&basename(dir).startsWith("relay-photo-"))rmSync(dir,{recursive:true,force:true,maxRetries:3});
 }
}
