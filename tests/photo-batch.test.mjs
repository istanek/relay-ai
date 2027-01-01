import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync, readFileSync,writeFileSync,mkdtempSync,copyFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {pathToFileURL} from "node:url";
import sharp from "sharp";
import {removeTreeSync} from "../lib/platform/removeTree.ts";

const digest=b=>createHash("sha256").update(b).digest("hex");
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const save=(p,v)=>writeFileSync(p,JSON.stringify(v));

// Replace process spawning inside the batch CLI. No shell, model, Blender or socket in these tests.
const fakeChildren=`
import assert from "node:assert/strict";
import cp from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {EventEmitter} from "node:events";
import {createHash} from "node:crypto";
import {mkdirSync,writeFileSync,readFileSync,appendFileSync} from "node:fs";
import {join,basename} from "node:path";
cp.spawn=(node,args,options)=>{
 const child=new EventEmitter();
 setImmediate(()=>{
   assert.equal(node,process.execPath);
   assert.ok(!options.shell);
   if(basename(args[0])==="photo-benchmark.mjs"){
     appendFileSync(process.env.STUB_LOG,"REPORT "+args.includes("--gallery")+"\\n");
     child.emit("close",0);
     return;
   }
   assert.equal(basename(args[1]),"photo.mjs");
   const arg=k=>args[args.indexOf("--"+k)+1];
   const out=arg("out"),id=basename(out);
   assert.equal(options.env.LLM_ENDPOINTS,"fixture");
   assert.equal(options.env.LLM_MAX_TOKENS,"32768");
   assert.equal(arg("connection"),"fixture");
   assert.equal(arg("model"),"offline-fixture");
   assert.equal(arg("vision"),"required");
   appendFileSync(process.env.STUB_LOG,id+"\\n");
   const source=createHash("sha256").update(readFileSync(arg("source"))).digest("hex");
   const settings={source};
   for(const k of ["model","mode","connection","vision"])settings[k]=arg(k);
   for(const k of ["width","budget","rounds","proposals"])settings[k]=Number(arg(k));
   mkdirSync(out);
   writeFileSync(join(out,"settings.json"),JSON.stringify(settings));
   const requested=process.env.FAILED_CASES?.split(",").includes(id)?1:settings.proposals;
   const candidates=Array.from({length:requested},(_,i)=>({id:i+1,valid:true,score:0.1}));
   writeFileSync(join(out,"result.json"),JSON.stringify({source,connection:settings.connection,model:settings.model,proposals:{requested,candidates,selected:1}}));
   child.emit("close",0);
 });
 return child;
};
syncBuiltinESMExports();
`;

async function fixture(t){
 const base=mkdtempSync(join(tmpdir(),"photo-batch-"));
 t.after(()=>removeTreeSync(base,{force:true,maxRetries:4}));
 const mock=join(base,"fake.mjs"),log=join(base,"children.log");
 writeFileSync(mock,fakeChildren);
 const env={...process.env,LLM_ENDPOINTS:"fixture",LLM_FIXTURE_TYPE:"openai",LLM_FIXTURE_URL:"http://127.0.0.1:9944/v1",
   LLM_FIXTURE_EXTRA_URLS:"",LLM_FIXTURE_KEY:"test-secret",STUB_LOG:log,RELAY_PHOTO_VISION_HOME:base};
 const blender=join(base,process.platform==="win32"?"blender.exe":"blender");
 writeFileSync(blender,"not executable");
 const cases=[],source=join(base,"cases.json"),out=join(base,"registered"),old=join(base,"prior.json");
 for(let i=0;i<10;i++){
   const name="image "+i+".png";
   await sharp({create:{width:24,height:16,channels:3,background:{r:20*i,g:100,b:114}}}).png().toFile(join(base,name));
   cases.push({id:"scene-"+i,source:name,group:"site-"+i,mode:i%2?"interior":"exterior"});
 }
 const prior={version:1,cases:[{id:"old",inputs:{source:digest("prior"),alternate:digest("alternate")}}]};
 const data={version:1,prior:[{manifest:"prior.json",group:"old-site"}],cases};
 save(old,prior);
 function invoke(action,params,reject){
   const cli=resolve("scripts/photo-batch.mjs");
   const proc=spawnSync(process.execPath,["--experimental-strip-types","--import",pathToFileURL(mock).href,cli,action,...params],
     {env,encoding:"utf8",timeout:20000});
   if(proc.error)throw proc.error;
   if(reject){assert.notEqual(proc.status,0);assert.match(proc.stderr,reject)}
   else assert.equal(proc.status,0,proc.stderr);
   return proc;
 }
 const host=["--blender",blender,"--connection","fixture"];
 function freeze(reject,plan=data){
   save(source,plan);
   invoke("freeze",[source,out,...host,"--model","offline-fixture","--jobs","5"],reject);
   assert.equal(existsSync(out),!reject);
   assert.ok(!existsSync(log));
 }
 const run=(reject,args=[])=>invoke("run",[out,...host,...args],reject);
 return {base,blender,cases,data,env,freeze,invoke,log,out,old,prior,run};
}

test("held-out batch freezes settings and launches each registered source exactly once",async t=>{
 const {freeze,out,run,invoke,log}=await fixture(t);
 freeze();
 const suite=read(join(out,"suite.json")),lock=read(join(out,"lock.json"));
 assert.equal(suite.cases.length,10);
 for(const item of suite.cases){
   assert.equal(item.split,"held-out");
   const [run]=item.runs;
   assert.equal(run.proposals,2);assert.equal(run.rounds,2);assert.equal(run.vision,"required");
 }
 const protocol=read(join(out,"protocol.json"));
 assert.equal(protocol.config.jobs,5);
 assert.doesNotMatch(JSON.stringify([suite,protocol]),/127\.0\.0\.1|test-secret|image 0\.png/);
 run(/Unexpected protocol pin/,["--pin",digest("wrong")]);
 assert.ok(!existsSync(log));
 run(null,["--pin",lock.pin,"--gallery"]);
 const calls=()=>readFileSync(log,"utf8").trim().split("\n");
 assert.equal(calls().length,11);
 assert.equal(new Set(calls().slice(0,10)).size,10);
 assert.equal(calls().at(-1),"REPORT true");
 run();
 assert.equal(calls().length,12);
 assert.equal(calls().at(-1),"REPORT false");
 save(join(out,"case-01/result.json"),{});
 invoke("status",[out],/Could not verify batch status/);
 invoke("report",[out],/mismatched trial/);
 assert.equal(calls().length,12);
});

test("rejects leakage from previous sites, alternate photos, repeated views, invalid counts and embedded destinations",async t=>{
 const {data,cases,base,old,prior,freeze}=await fixture(t);
 const set=first=>({...data,cases:[{...cases[0],...first},...cases.slice(1)]});
 freeze(/10 to 20/,{...data,cases:cases.slice(0,9)});
 freeze(/10 to 20/,{...data,cases:[...cases,...cases,...cases]});
 freeze(/previous manifests/,{...data,prior:[]});
 freeze(/previously used site/,set({group:"OLD-SITE"}));
 freeze(/previously used site/,set({group:cases[1].group}));
 freeze(/previously used photograph/,set({source:cases[1].source}));
 freeze(/case ID/,set({id:"SCENE-1"}));
 freeze(/local path/,set({source:"https://example.invalid/a.png"}));
 freeze(/Unexpected field/,set({connection:"other"}));
 freeze(/Unexpected field/,{...data,model:"cloud"});
 const first=join(base,cases[0].source),other=join(base,"reencoded.png");
 await sharp(first).withMetadata({density:91}).png().toFile(other);
 freeze(/Duplicate decoded image/,{...data,cases:[...cases.slice(0,-1),{...cases.at(-1),source:"reencoded.png"}]});
 prior.cases[0].inputs.alternate=digest(readFileSync(first));
 save(old,prior);
 freeze(/previously used photograph/);
});

test("changed address, Blender, source or manifest stops the entire batch before dispatch",async t=>{
 const {env,freeze,blender,log,base,cases,out,run}=await fixture(t);
 const original=env.LLM_FIXTURE_URL;
 env.LLM_FIXTURE_URL="https://example.invalid/v1";
 freeze(/address is not approved/);
 env.LLM_FIXTURE_URL=original;
 freeze();
 env.LLM_FIXTURE_URL="http://127.0.0.1:9544/v1";
 run(/connection changed/);
 env.LLM_FIXTURE_URL=original;
 writeFileSync(blender,"different");
 run(/Blender/);
 writeFileSync(blender,"not executable");
 copyFileSync(join(base,cases[2].source),join(base,cases[9].source));
 run(/previously used photograph/);
 save(join(out,"suite.json"),{});
 run(/Changed frozen suite/);
 assert.ok(!existsSync(log));
});

test("offline status uses only matching markers and never prints stored errors or paths",async t=>{
 const {env,freeze,out,log,invoke,base}=await fixture(t);
 freeze();
 const {pin}=read(join(out,"lock.json"));
 env.LLM_ENDPOINTS="unavailable";
 save(join(out,"private.json"),{});
 save(join(out,"case-01.start.json"),{pin,id:"scene-0",started:new Date().toISOString()});
 save(join(out,"case-02.start.json"),{pin,id:"scene-1",started:new Date().toISOString()});
 save(join(out,"case-02.failed.json"),{pin,id:"scene-1",finished:new Date().toISOString(),reason:base+"secret"});
 const summary=invoke("status",[out,"--pin",pin]);
 assert.deepEqual(JSON.parse(summary.stdout),{total:10,pending:8,started:1,failed:1,complete:0,failedIds:["scene-1"]});
 save(join(out,"case-03.start.json"),{pin:digest("wrong"),id:"scene-2"});
 const invalid=invoke("status",[out],/Could not verify batch status/);
 assert.equal(invalid.stdout,"");
 assert.ok(!invalid.stderr.includes(base)&&!invalid.stderr.includes("secret"));
 assert.ok(!existsSync(log));
});

test("gallery keeps all missing proposal failures and never publishes a subset or rerolls",async t=>{
 const {env,freeze,out,log,run,invoke}=await fixture(t);
 freeze();
 env.FAILED_CASES="case-03,case-05";
 run(/2 failed trial.*No partial benchmark/,["--gallery"]);
 assert.ok(existsSync(join(out,"case-03.failed.json")));
 assert.ok(existsSync(join(out,"case-05.failed.json")));
 assert.ok(existsSync(join(out,"case-10.done.json")));
 assert.ok(!existsSync(join(out,"private-photos.json")));
 assert.deepEqual(JSON.parse(invoke("status",[out]).stdout),
   {total:10,pending:0,started:0,failed:2,complete:8,failedIds:["scene-2","scene-4"]});
 run(/failed trial remains/);
 assert.equal(readFileSync(log,"utf8").trim().split("\n").length,10);
});
