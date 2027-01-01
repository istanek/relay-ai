// Local, single-photograph trials. Only the operator's command line selects
// the executable and saved provider. A data manifest never supplies either.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual as same, parseArgs } from "node:util";
import sharp from "sharp";
import { sceneReviewer } from "../lib/review/sceneReviewer.ts";
import { MAX_PHOTO_REVIEWS } from "../skills/relay-blender/photo_workflow.mjs";
import { savedConnection } from "./photo-session.mjs";

const scripts=dirname(fileURLToPath(import.meta.url)),root=dirname(scripts);
const check=(condition,message)=>{ if(!condition)throw Error(message); };
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const digest=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const label=value=>typeof value==="string"&&/^[\p{L}0-9][\p{L}0-9_. -]{0,80}$/u.test(value)&&value===value.trim();
const normalized=s=>s.normalize("NFC").toLowerCase();
const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+"\n",{flag:"wx",mode:0o600});
const hash=file=>sha(readFileSync(file));
function local(base,path){
  check(typeof path==="string"&&path.length>0&&!/^(?:[/\\]{2}|[a-z][a-z0-9+.-]*:\/\/)/i.test(path)&&
    !/[\u0000-\u001f]/.test(path),"Expected a local path");
  const file=resolve(base,path);
  check(!pathToFileURL(file).hostname,"Expected a local file");
  return file;
}
function regular(path,limit=16*1024**2){
  const info=lstatSync(path);
  check(info.isFile()&&info.size>0&&info.size<=limit&&!pathToFileURL(realpathSync(path)).hostname,
    "Expected a bounded regular local file");
  return readFileSync(path);
}
const read=file=>JSON.parse(regular(file).toString("utf8"));
const fields=(obj,allowed)=>check(obj&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).every(k=>allowed.includes(k)),
  "Unexpected field in batch plan");
function priorInputs(plan,base){
  check(Array.isArray(plan.prior)&&plan.prior.length>=1&&plan.prior.length<=100,"Supply previous manifests");
  const seen=new Set(),sites=new Set();
  const prior=plan.prior.map(item=>{
    fields(item,["manifest","group"]);
    const data=regular(local(base,item.manifest)),suite=JSON.parse(data.toString("utf8"));
    check(suite.version===1&&Array.isArray(suite.cases)&&suite.cases.length>0,"Invalid previous manifest");
    if(item.group!=null){
      check(label(item.group),"Invalid prior group");
      sites.add(normalized(item.group));
    }
    for(const c of suite.cases){
      check(label(c.group??item.group),"Every previous site needs a group or a fallback group");
      sites.add(normalized(c.group??item.group));
      check(digest(c.inputs?.source)&&(!Object.hasOwn(c.inputs,"alternate")||digest(c.inputs.alternate)),
        "Missing previous photo identity");
      seen.add(c.inputs.source);
      if(c.inputs.alternate)seen.add(c.inputs.alternate);
    }
    return {sha256:sha(data),group:item.group??null};
  });
  return {seen,sites,prior};
}

async function inputs(file){
  const raw=regular(file,1024**2),data=JSON.parse(raw.toString("utf8")),base=dirname(file);
  fields(data,["version","prior","cases"]);
  check(data.version===1&&Array.isArray(data.cases)&&data.cases.length>=10&&data.cases.length<=20,
    "Expected 10 to 20 held-out photographs");
  const {seen,sites,prior}=priorInputs(data,base);
  const ids=new Set(),pixels=new Set(),photos=[],cases=[];
  for(const entry of data.cases){
    fields(entry,["id","group","source","mode"]);
    const {id,group,mode}=entry;
    check(label(id)&&!ids.has(normalized(id)),"Invalid or duplicate case ID");
    check(label(group)&&!sites.has(normalized(group)),"Duplicate or previously used site");
    check(["interior","exterior","photo"].includes(mode),"Invalid case mode");
    const path=local(base,entry.source);
    check(/^\.(?:jpe?g|png|webp|gif)$/i.test(extname(path)),"Expected an image path");
    const bytes=regular(path,24*1024**2),source=sha(bytes);
    check(!seen.has(source),"Duplicate or previously used photograph");
    // Match pixels as well as file bytes within this batch, including lossless
    // copies with changed EXIF or different container encodings.
    const decoded=sharp(bytes,{limitInputPixels:40000000,failOn:"warning"});
    const meta=await decoded.metadata();
    check(["jpeg","png","webp","gif"].includes(meta.format)&&(!meta.pages||meta.pages===1),"Expected one still photograph");
    const {info,data:rgb}=await decoded.rotate().flatten().toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
    const key=info.width+"x"+info.height+"-"+sha(rgb);
    check(!pixels.has(key),"Duplicate decoded image");
    pixels.add(key);seen.add(source);ids.add(normalized(id));sites.add(normalized(group));
    photos.push([id,{source:realpathSync(path)}]);
    cases.push({id,group,mode,source});
  }
  return {identity:{plan:sha(raw),prior,cases},photos:Object.fromEntries(photos)};
}

function settings(values){
  function number(name,fallback,min,max){
    const value=Number(values[name]??fallback);
    check(Number.isInteger(value)&&value>=min&&value<=max,"Invalid --"+name);
    return value;
  }
  const {model,connection}=values;
  check(typeof model==="string"&&/^[\p{L}0-9][\p{L}0-9._:+/@-]{0,119}$/u.test(model),"Expected a local model ID");
  check(typeof connection==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(connection),"Expected a saved connection ID");
  return {model,connection,packaged:values.packaged??false,jobs:number("jobs",2,1,5),vision:"required",
    rounds:number("rounds",2,0,MAX_PHOTO_REVIEWS),proposals:number("proposals",2,2,3),width:number("width",1440,480,4096),
    budget:number("budget",0,0,86400),maxTokens:number("max-tokens",32768,1,32768)};
}
function program(config){
  const base=config.packaged?join(root,".next-interior-preview","standalone"):root;
  return join(base,"skills","relay-blender","photo.mjs");
}
function fingerprint(config){
  const folder=dirname(program(config)),files=[];
  for(const n of readdirSync(folder).sort())if(/\.(?:mjs|py|cjs)$/.test(n))files.push([n,hash(join(folder,n))]);
  if(config.packaged)check(files.some(([n])=>n==="photo-runtime.cjs"),"Missing packaged runtime");
  else for(const n of readdirSync(scripts).sort())if(/^photo.*\.(?:mjs|cjs)$/.test(n))files.push(["scripts/"+n,hash(join(scripts,n))]);
  check(files.some(([n])=>n==="photo.mjs"),"Missing photo command");
  return sha(JSON.stringify(files));
}
function host(config,blenderPath){
  const blender=realpathSync(local(process.cwd(),blenderPath));
  check(/^blender(?:\.exe)?$/i.test(basename(blender))&&lstatSync(blender).isFile()&&!pathToFileURL(blender).hostname,
    "Expected the local Blender executable");
  const {connection,model}=config;
  const profile=process.env.SPARK_CHAT_PROFILE||(process.env.APPDATA&&join(process.env.APPDATA,"spark-chat"));
  const saved=savedConnection(profile,connection);
  const {baseUrl,type,prefix,label:display,context}=saved;
  sceneReviewer([{id:connection,baseUrl,type}],{
    RELAY_SCENE_REVIEW_CONNECTION:connection,RELAY_SCENE_REVIEW_MODEL:model,RELAY_SCENE_REVIEW_URL:baseUrl,
  });
  // Use only the selected, validated non-secret fields. Each child also performs
  // photoSession's normal checks against this immutable address.
  const env={...process.env,LLM_ENDPOINTS:connection,LLM_MAX_TOKENS:String(config.maxTokens),
    [prefix+"URL"]:baseUrl,[prefix+"TYPE"]:type,[prefix+"LABEL"]:display,[prefix+"CONTEXT_TOKENS"]:context??"",
    [prefix+"EXTRA_URLS"]:""};
  if(!env.LLM_CONTEXT_TOKENS&&saved.globalContext)env.LLM_CONTEXT_TOKENS=saved.globalContext;
  const identity={blender:hash(blender),route:sha(JSON.stringify([connection,baseUrl,type,context??null])),
    runtime:fingerprint(config),node:process.version};
  return {blender,env,identity};
}

function manifest(config,identity){
  const {connection,model,vision,width,budget,rounds,proposals,maxTokens}=config;
  return {version:1,suite:"Relay 3D | Held-out photographs",cases:identity.cases.map(({id,group,mode,source},i)=>({
    id,group,split:"held-out",inputs:{source},runs:[{id:"automatic",kind:"fresh",model,connection,vision,width,budget,
      rounds,proposals,maxTokens,mode,folder:"case-"+String(i+1).padStart(2,"0")}],
  }))};
}

async function freeze(file,out,values){
  const config=settings(values);
  const {identity,photos}=await inputs(file);
  const suite=manifest(config,identity);
  const locked={version:1,registered:new Date().toISOString(),config,identity,host:host(config,values.blender).identity};
  mkdirSync(out,{mode:0o700});
  save(join(out,"suite.json"),suite);
  save(join(out,"private.json"),{file,photos});
  save(join(out,"protocol.json"),locked);
  const pin=hash(join(out,"protocol.json"));
  save(join(out,"lock.json"),{pin,paths:hash(join(out,"private.json")),suite:hash(join(out,"suite.json"))});
  console.log("Frozen",suite.cases.length,"held-out photographs. Protocol SHA-256",pin);
}
function load(out,pin){
  check(lstatSync(out).isDirectory()&&!pathToFileURL(realpathSync(out)).hostname,"Invalid batch directory");
  const lock=read(join(out,"lock.json"));
  check(!pin||lock.pin===pin,"Unexpected protocol pin");
  const doc=(name,expected)=>{
    const bytes=regular(join(out,name+".json"));
    check(sha(bytes)===expected,"Changed frozen "+name);
    return JSON.parse(bytes.toString("utf8"));
  };
  const protocol=doc("protocol",lock.pin),suite=doc("suite",lock.suite);
  const {config,identity}=protocol;
  const parsed=settings({...config,"max-tokens":config.maxTokens});
  check(protocol.version===1&&typeof config.packaged==="boolean"&&same(config,parsed)&&
    identity.cases.length>=10&&identity.cases.length<=20&&same(suite,manifest(config,identity)),
    "Frozen configuration disagrees with suite");
  return {protocol,suite,paths:()=>doc("private",lock.paths),pin:lock.pin};
}
function launch(args,env){
  return new Promise((ok,fail)=>{
    const child=spawn(process.execPath,args,{env,windowsHide:true,stdio:["ignore","inherit","inherit"]});
    child.once("error",fail);
    child.once("close",code=>code===0?ok():fail(Error("Command exited with "+code)));
  });
}
function receipt(out,c,pin){
  const run=c.runs[0],folder=join(out,run.folder);
  check(lstatSync(folder).isDirectory(),"Expected an independent run directory");
  const r=read(join(folder,"result.json")),saved=read(join(folder,"settings.json"));
  for(const key of ["model","connection","vision","width","mode","proposals","rounds","budget"]){
    check(saved[key]===run[key],"Different setting for "+key);
  }
  const {requested,selected,candidates}=r.proposals??{};
  check(!r.replay&&r.source===c.inputs.source&&saved.source===c.inputs.source&&r.connection===run.connection&&
    r.model===run.model&&requested===run.proposals&&Array.isArray(candidates)&&candidates.length===requested&&
    Number.isInteger(selected)&&selected>=1&&selected<=requested&&
    candidates.some(item=>item.id===selected&&item.valid===true),"Incomplete or mismatched trial");
  return {pin,id:c.id,resultSha256:hash(join(folder,"result.json")),settingsSha256:hash(join(folder,"settings.json"))};
}
function complete(out,c,pin){
  const {folder}=c.runs[0];
  const saved=read(join(out,folder+".done.json"));
  check(same(saved,receipt(out,c,pin)),"Changed trial receipt");
}
function status(args){
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{pin:{type:"string"}}});
  check(positionals.length===1&&(values.pin===undefined||digest(values.pin)),"Invalid arguments");
  const out=local(process.cwd(),positionals[0]);
  const {suite,pin}=load(out,values.pin);
  const summary={total:suite.cases.length,pending:0,started:0,failed:0,complete:0,failedIds:[]};
  for(const c of suite.cases){
    check(label(c.id),"Invalid case ID");
    const folder=join(out,c.runs[0].folder);
    const marker=suffix=>{
      const path=folder+"."+suffix+".json";
      if(!lstatSync(path,{throwIfNoEntry:false}))return false;
      const row=read(path);
      check(row.pin===pin&&row.id===c.id,"Mismatched marker");
      return true;
    };
    const start=marker("start"),failed=marker("failed"),done=existsSync(folder+".done.json");
    check(!(failed&&done)&&(start||(!failed&&!done&&!existsSync(folder))),"Conflicting markers");
    if(done){complete(out,c,pin);summary.complete++;}
    else if(failed){summary.failed++;summary.failedIds.push(c.id);}
    else if(start)summary.started++;
    else summary.pending++;
  }
  console.log(JSON.stringify(summary));
}
async function report(out,batch,gallery){
  for(const c of batch.suite.cases)complete(out,c,batch.pin);
  const options=[];
  if(gallery){
    const map=join(out,"private-photos.json"),{photos}=batch.paths();
    if(existsSync(map))check(same(photos,read(map)),"Changed gallery map");
    else save(map,photos);
    options.push("--gallery",map);
  }
  await launch([join(scripts,"photo-benchmark.mjs"),join(out,"suite.json"),join(out,gallery?"gallery":"report"),...options],process.env);
}

async function run(out,batch,values){
  const {protocol,suite,pin}=batch,{config}=protocol;
  check(values.connection===config.connection,"Confirm the same saved connection");
  const machine=host(config,values.blender);
  check(same(machine.identity,protocol.host),"Relay, Blender or saved connection changed after freeze");
  const {file,photos}=batch.paths(),current=await inputs(file);
  check(same(current.identity,protocol.identity)&&same(current.photos,photos),"Changed plan, prior manifest or source");
  check(process.env.RELAY_PHOTO_VISION_HOME,"Configure RELAY_PHOTO_VISION_HOME before running");
  const pending=[];
  for(const c of suite.cases){
    const {folder}=c.runs[0];
    if(existsSync(join(out,folder+".done.json")))complete(out,c,pin);
    else{
      check(!existsSync(join(out,folder))&&!existsSync(join(out,folder+".start.json")),
        "An interrupted or failed trial remains in the registration. Preserve it and freeze a new batch.");
      pending.push(c);
    }
  }
  let failures=0;
  async function worker(){
    while(pending.length){
      const c=pending.shift(),r=c.runs[0],source=photos[c.id].source;
      const folder=join(out,r.folder);
      // The exclusive start marker prevents a second process from launching this trial.
      save(folder+".start.json",{pin,id:c.id,started:new Date().toISOString()});
      try{
        check(sha(regular(source,24*1024**2))===c.inputs.source,"Changed photograph");
        check(fingerprint(config)===protocol.host.runtime,"Changed photo runtime");
        console.log("Starting",c.id);
        await launch(["--experimental-strip-types",program(config),"--source",source,"--out",folder,
          "--blender",machine.blender,"--connection",config.connection,"--model",config.model,
          "--vision",r.vision,"--mode",r.mode,"--width",String(r.width),"--proposals",String(r.proposals),
          "--rounds",String(r.rounds),"--budget",String(r.budget)],machine.env);
        check(fingerprint(config)===protocol.host.runtime,"Changed photo runtime");
        save(folder+".done.json",receipt(out,c,pin));
      }catch(error){
        failures++;
        save(folder+".failed.json",{pin,id:c.id,finished:new Date().toISOString(),reason:String(error.message).slice(0,240)});
        console.error("Failed",c.id,error.message);
      }
    }
  }
  await Promise.all(Array.from({length:config.jobs},worker));
  check(!failures,failures+" failed trial(s). No partial benchmark was published.");
  await report(out,batch,values.gallery);
}

const [action,...args]=process.argv.slice(2);
if(action==="status"){
  try{status(args);}
  catch{
    console.error("Could not verify batch status. Check the directory, pin and trial receipts.");
    process.exitCode=1;
  }
}else{
  check(["freeze","run","report"].includes(action),"Expected freeze, run, status or report");
  const freezeMode=action==="freeze";
  const names=freezeMode?["blender","connection","model","jobs","width","budget","rounds","proposals","max-tokens","packaged"]:
    action==="run"?["blender","connection","pin","gallery"]:["pin","gallery"];
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:Object.fromEntries(
    names.map(name=>[name,{type:["packaged","gallery"].includes(name)?"boolean":"string"}]))});
  check(positionals.length===(freezeMode?2:1),"Expected a batch folder and, for freeze, an input plan first");
  const out=local(process.cwd(),positionals.at(-1));
  if(freezeMode){
    check(!existsSync(out)&&!pathToFileURL(realpathSync(dirname(out))).hostname,"Use a new local batch directory");
    await freeze(local(process.cwd(),positionals[0]),out,values);
  }else{
    const batch=load(out,values.pin);
    if(action==="run")await run(out,batch,values);
    else await report(out,batch,values.gallery);
  }
}
