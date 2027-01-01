import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, copyFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { removeTreeSync } from "../lib/platform/removeTree.ts";

const digest = data => createHash("sha256").update(data).digest("hex");
const read = file => JSON.parse(readFileSync(file,"utf8"));
const save = (file,data) => {
  const bytes = typeof data==="string" ? data : JSON.stringify(data);
  writeFileSync(file,bytes);
  return digest(bytes);
};

function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),"photo-suite-"));
  t.after(()=>removeTreeSync(base,{force:true,maxRetries:4}));
  const manifest={version:1,suite:"Synthetic | Tests only",cases:[]};
  function addCase(id,split="development"){
    const inputs={source:digest(id),alternate:digest(id+"-second"),dimensions:digest("numeric"),
      pdf:digest("drawing"),page:2,rotation:90,roomSpans:["wide","long"]};
    const item={id,split,inputs,runs:[]};
    manifest.cases.push(item);
    return item;
  }
  function addRun(item,id,{kind="fresh",trial=1,other="registered",error=.2}={}){
    const folder=item.id+"-"+id+trial, root=join(base,folder);
    const run={id,folder,kind,rounds:2,budget:420,maxTokens:32768,trial};
    const model="local-fixture", selected="v0";
    const dir=join(root,selected);
    mkdirSync(dir,{recursive:true});
    const {source,...inputs}=item.inputs;
    const features={sha256:source,type:"interior",inputs,objects:[]};
    const draft=save(join(dir,"draft.json"),{parts:[]});
    const inventory=save(join(dir,"features.json"),features);
    const blend=save(join(dir,"Scene.blend"),"fixture"+folder);
    save(join(dir,"geometry.json"),{draft,blend,features:inventory});
    const render={file:save(join(dir,"final.png"),"placeholder "+id),blend,resolution:[1280,920],samples:16};
    const pixels={colorError:error,edgeError:.27};
    const result={model,selected,source,connection:"local",status:"needs_review",pixels,render,matchToModelInventory:1,
      physical:{issueCount:0},buildFailures:[],warnings:[]};
    if(other && inputs.alternate){
      const cutaway=other==="cutaway"?["side"]:[];
      render.alternate={name:"alternate.png",file:save(join(dir,"alternate.png"),"placeholder alternate"),cutaway};
      result.alternate={...render.alternate,source:inputs.alternate,pixels};
      save(join(dir,"pose.json"),{accepted:true,draft,source,secondary:inputs.alternate});
    }
    save(join(dir,"final.json"),render);
    if(kind==="replay"){
      result.replay={mode:"offline-rebuild",draft,features:inventory,result:digest("previous"),model};
      save(join(root,"replay.json"),result.replay);
    }else if(kind==="fresh"){
      save(join(root,"inputs.json"),inputs);
      save(join(root,"settings.json"),{source,model,connection:"local",rounds:2,budget:420,width:1280,mode:"interior",vision:"off"});
      save(join(root,"timing.json"),{started:"2025-01-10T12:00:00Z",elapsedMs:24011});
      save(join(root,"extraction.json"),{model,features});
      const images=[digest("one")];
      if(inputs.alternate)images.push(digest("two"));
      if(inputs.pdf)images.push(digest("plan"));
      save(join(root,"plan0.request.json"),{source,model,images,maxTokens:32768,context:86000,instruction:"PRIVATE INSTRUCTION"});
      save(join(root,"plan0.json"),{model,sha256:save(join(root,"plan0.txt"),"PRIVATE MODEL ANSWER")});
    }
    save(join(root,"result.json"),result);
    item.runs.push(run);
    return {root,dir,run};
  }
  function collect(name="report",reject,sources){
    const path=join(base,"suite.json"),out=join(base,name);
    save(path,manifest);
    const args=[resolve("scripts/photo-benchmark.mjs"),path,out];
    if(sources)args.push("--gallery",sources);
    const child=spawnSync(process.execPath,args,{encoding:"utf8",timeout:20000});
    if(child.error)throw child.error;
    if(reject){
      assert.notEqual(child.status,0);
      assert.match(child.stderr,reject);
      assert.equal(existsSync(out),false);
      return;
    }
    assert.equal(child.status,0,child.stderr);
    const gallery=join(out,"gallery.html");
    assert.equal(existsSync(gallery),Boolean(sources));
    return {json:read(join(out,"benchmark.json")),md:readFileSync(join(out,"benchmark.md"),"utf8"),
      html:readFileSync(join(out,"benchmark.html"),"utf8"),
      ...(sources?{gallery:readFileSync(gallery,"utf8")}:{})};
  }
  return {base,addCase,addRun,collect};
}

function addProposals({root,dir,run},count=3,completed=Math.min(2,count)) {
  const file=name=>join(root,name+".json");
  const request=read(file("plan0.request")),settings=read(file("settings")),result=read(file("result"));
  const selected=completed;
  const receipt={requested:count,selected,candidates:[]};
  run.proposals=count;
  save(file("settings"),{...settings,proposals:count});
  for(let id=1;id<=count;id++){
    if(id>completed){
      receipt.candidates.push({id,valid:false,skipped:"Final render reserve"});
      continue;
    }
    const prefix=id===1?"":"proposal"+id+"-";
    const label=prefix+(id===1?"plan0":"plan1");
    if(id>1){
      save(file(prefix+"plan0.request"),request);
      save(file(prefix+"plan0"),{model:request.model,sha256:save(join(root,prefix+"plan0.txt"),"invalid")});
      save(file(label+".request"),request);
    }
    const draft={room:{width:5,length:6},parts:[{id:"seat"+id,kind:"chair"}]};
    const answer="\x60\x60\x60json\n"+JSON.stringify(draft)+"\n\x60\x60\x60";
    save(file(label),{model:request.model,finish:"stop",sha256:save(join(root,label+".txt"),answer)});
    const base=join(root,"proposal"+id,"v0");
    mkdirSync(base,{recursive:true});
    const row={id,valid:true,source:request.source,label,score:[.4,-.03,.22][id-1],registered:id===1?0:2,
      features:save(join(base,"features.json"),read(join(dir,"features.json"))),
      draft:save(join(base,"draft.json"),JSON.stringify(draft,null,2)),
      preview:save(join(base,"preview.png"),"preview"+id),blend:save(join(base,"Scene.blend"),"proposal"+id)};
    receipt.candidates.push(row);
    if(id===selected){
      copyFileSync(join(base,"draft.json"),join(dir,"draft.json"));
      for(const name of ["geometry.json","pose.json"]){
        const path=join(dir,name);
        save(path,{...read(path),draft:row.draft});
      }
    }
  }
  function record(){
    save(file("proposals"),receipt);
    save(file("result"),{...result,proposals:receipt});
  }
  record();
  return {file,receipt,record};
}

test("counts independent planner attempts, checks the winning draft before local corrections and separates budgets",t=>{
  const {addCase,addRun,collect}=fixture(t);
  const single=addRun(addCase("single"),"local");
  const multiple=addRun(addCase("multiple"),"local");
  addProposals(single,1);
  const {receipt,record}=addProposals(multiple);
  const {json,md}=collect();
  const settings=json.cases[1].runs[0].settings;
  assert.equal(settings.proposals,3);
  assert.equal(settings.selectedProposal,2);
  assert.deepEqual(settings.requests.map(r=>r.name),["plan0","proposal2-plan0","proposal2-plan1"]);
  assert.equal(json.summary[0].balanced,false);
  assert.equal(json.summary[0].primary,null);
  assert.match(md,/2 valid proposals out of 3 requested. Relay automatically selected proposal 2/);
  assert.doesNotMatch(JSON.stringify(json),/PRIVATE|seat2|Final render reserve/);
  receipt.candidates[2]={id:3,valid:false,error:"PRIVATE reason"};
  record();
  assert.doesNotMatch(JSON.stringify(collect("failed")),/PRIVATE reason/);
});

test("rejects mismatched proposal counts, edited artifacts, switched winners, and drafts unrelated to the answer",t=>{
  const {addCase,addRun,collect}=fixture(t);
  const live=addRun(addCase("provenance"),"current");
  const {file,receipt,record}=addProposals(live);
  const settings=read(file("settings")),second=receipt.candidates[1];
  for(const proposals of [2,0,4,null,1.5]){
    save(file("settings"),{...settings,proposals});
    collect("bad",/Proposal count differs/);
  }
  save(file("settings"),settings);
  save(file("proposals"),{...receipt,selected:1});
  collect("bad",/Mismatched proposal receipt/);
  for(const [object,key,value,error] of [
    [receipt,"selected",1,/Invalid proposal selection/],
    [receipt,"requested",2,/Mismatched proposal receipt/],
    [second,"id",1,/Invalid proposal record/],
    [second,"label","proposal2-plan0",/Invalid proposal evidence/],
    [second,"source",digest("unrelated"),/Invalid proposal evidence/],
    [second,"features",digest("different"),/Different proposal inventory/],
    [second,"score",null,/Invalid proposal evidence/],
  ]){
    const old=object[key];
    object[key]=value;
    record();
    collect("bad",error);
    object[key]=old;
  }
  record();
  for(const name of ["draft.json","preview.png","Scene.blend"]){
    const path=join(live.root,"proposal1","v0",name),original=readFileSync(path);
    save(path,"different");
    collect("bad",/Changed artifact/);
    writeFileSync(path,original);
  }
  const reply=join(live.root,second.label+".txt"),original=readFileSync(reply,"utf8");
  const change=text=>save(file(second.label),{model:settings.model,sha256:save(reply,text)});
  change('{"parts":[{"id":"other"}]}');
  collect("bad",/Proposal draft differs/);
  change(original);
  const first=receipt.candidates[0];
  first.registered=2;
  first.score=second.score;
  receipt.selected=1;
  record();
  collect("bad",/Changed artifact/); // Equal scores prefer the first proposal. v0 still has the second.
});

test("a later proposal may recover after a failed first request, with strict request binding and token limits",t=>{
  const {addCase,addRun,collect}=fixture(t);
  const live=addRun(addCase("recover"),"current");
  const {file,receipt,record}=addProposals(live,3,3);
  receipt.candidates[0]={id:1,valid:false,error:"Could not dispatch"};
  record();
  for(const ext of ["request.json","txt","json"])unlinkSync(join(live.root,"plan0."+ext));
  const {settings}=collect().json.cases[0].runs[0];
  assert.equal(settings.actualMaxTokens,32768);
  assert.equal(settings.selectedProposal,3);
  assert.equal(settings.requests.at(-1).name,"proposal3-plan1");
  const answer=read(file("proposal3-plan1"));
  save(file("proposal3-plan1"),{...answer,finish:"length"});
  collect("bad",/incomplete plan answer/);
  save(file("proposal3-plan1"),answer);
  const path=file("proposal2-plan0.request"),request=read(path);
  save(file("proposal4-plan0.request"),request);
  collect("bad",/Unbound model response/);
  unlinkSync(file("proposal4-plan0.request"));
  save(path,{...request,maxTokens:40000});
  collect("bad",/exceeds declared/);
  save(path,{...request,images:[]});
  collect("bad",/planner images/);
  for(const ext of ["request.json","txt","json"])unlinkSync(join(live.root,"proposal2-plan0."+ext));
  collect("bad",/Missing first plan/);
});

test("reports final errors and source identity, separates prior and offline evidence, never infers an Astra score",t=>{
  const {addCase,addRun,collect}=fixture(t),item=addCase("first");
  addRun(item,"new");
  addRun(item,"previous",{kind:"prior",other:false});
  addRun(item,"rebuilt",{kind:"replay",other:"cutaway"});
  const result=collect();
  assert.deepEqual(result,collect("second"));
  assert.match(result.md,/Astra 6\.3 — unavailable/);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|matchToModelInventory/);
  const runs=result.json.cases[0].runs;
  assert.deepEqual(runs.map(r=>r.alternate.availability),["registered","unavailable","cutaway"]);
  assert.deepEqual(runs.map(r=>r.kind),["fresh","prior","replay"]);
  assert.equal(runs[0].settings.actualMaxTokens,32768);
  assert.equal(runs[0].settings.elapsedMs,24011);
  assert.equal(runs[0].primary.colorError,.2);
  assert.equal(runs[1].alternate.pixels,null);
  assert.equal(result.json.summary.length,1);
});

test("rejects a changed primary, alternate, drawing, dimensions, sheet, rotation, spans or model",t=>{
  const {addCase,addRun,collect}=fixture(t),item=addCase("changes");
  const {run}=addRun(item,"planner");
  for(const key of ["source","alternate","dimensions","pdf","page","rotation","roomSpans"]){
    const original=item.inputs[key];
    item.inputs[key]=({page:1,rotation:0,roomSpans:["long","wide"]})[key]??digest("unrelated");
    collect("out",/Different input identity/);
    item.inputs[key]=original;
  }
  run.model="Astra 6.3";
  collect("out",/Unexpected model/);
});

test("fresh claims require model receipts and offline rebuilds cannot impersonate them",t=>{
  const {addCase,addRun,collect}=fixture(t),item=addCase("evidence");
  const previous=addRun(item,"archive",{kind:"prior"}), replay=addRun(item,"offline",{kind:"replay"});
  previous.run.kind="fresh";
  collect("out",/Fresh run requires/);
  previous.run.kind="prior";
  replay.run.kind="fresh";
  collect("out",/Misclassified offline/);
  replay.run.kind="replay";
  const {run,root}=addRun(item,"live");
  run.maxTokens=16000;
  collect("out",/exceeds declared/);
  run.maxTokens=32768;
  save(join(root,"plan0.txt"),"different answer");
  collect("out",/Changed artifact/);
});

test("checks result pins, selected artifact hashes and camera binding before writing a report",t=>{
  const {addCase,addRun,collect}=fixture(t),item=addCase("files");
  const {run,dir}=addRun(item,"live");
  run.resultSha256=digest("wrong");
  collect("out",/Pinned result changed/);
  delete run.resultSha256;
  for(const file of ["Scene.blend","draft.json","final.png","alternate.png"]){
    const path=join(dir,file),bytes=readFileSync(path);
    save(path,"different");
    collect("out",/Changed artifact/);
    writeFileSync(path,bytes);
  }
  const pose=join(dir,"pose.json");
  save(pose,{...read(pose),accepted:false});
  collect("out",/Unbound alternate/);
});

test("balances repeated trials per split, excludes cutaways and refuses photo reuse across splits",t=>{
  const {addCase,addRun,collect}=fixture(t);
  const a=addCase("a"),b=addCase("b"),c=addCase("c","held-out");
  addRun(a,"live",{error:.3});addRun(a,"live",{trial:2,error:.1});
  addRun(b,"live",{error:.4,other:"cutaway"});
  c.inputs={source:c.inputs.source};
  addRun(c,"live",{error:.05});
  const first=collect().json;
  assert.equal(first.summary[0].primary,null);
  assert.equal(first.summary[1].primary.colorError,.05);
  addRun(b,"live",{trial:2,error:.2});
  const next=collect("balanced").json;
  assert.equal(next.summary[0].primary.colorError,.25);
  assert.equal(next.summary[0].registered,3);
  assert.equal(next.summary[0].alternate,null);
  c.inputs.source=a.inputs.alternate;
  collect("invalid",/only one case/);
});

test("a local failure without a request has to preserve the previous draft and match both records",t=>{
 const {addCase,addRun,collect}=fixture(t),item=addCase("local-failure");
 const {root}=addRun(item,"live");
 const file=join(root,"result.json"),r=read(file);
 const row={round:1,reviewed:0,accept:false,reasons:["Local preparation failed"],selected:"v0"};
 const record=()=>{save(join(root,"round1.json"),row);save(file,r)};
 r.history=[row];r.optimization={completed:1,limit:2};
 record();
 collect("no-warning",/Missing review evidence/);
 r.warnings=[{round:1,error:row.reasons[0]}];
 record();
 const {json,md}=collect();
 const {settings}=json.cases[0].runs[0];
 assert.equal(settings.reviewRequests,0);
 assert.equal(settings.unsent,1);
 assert.match(md,/no recorded request/);
 for(const [key,value] of [["accept",true],["reviewed",1],["selected","v1"],["incomplete",true]]){
   const old=row[key];
   row[key]=value;
   record();
   collect("invalid-"+key,key==="selected"?/Missing earlier revision/:/Missing review evidence/);
   row[key]=old;
 }
});

test("supports a twelve-round compound revision, audits detail sheets, recorded settings and earlier revisions",t=>{
  const {addCase,addRun,collect}=fixture(t),item=addCase("compound");
  const {root,dir,run}=addRun(item,"live");
  const path=file=>join(root,file+".json");
  const result=read(path("result")), settings=read(path("settings")), request=read(path("plan0.request"));
  Object.assign(run,{rounds:12,width:1280,mode:"interior",vision:"off"});
  save(path("settings"),{...settings,rounds:12});
  const detail=round=>({round,source:item.inputs.source,imageNumber:round?5:4,items:[{id:"fixture"}],
    sha256:digest("sheet"+round),preview:round?digest("preview"):null});
  save(path("plan0.request"),{...request,images:[...request.images,digest("plan-sheet")],details:detail(0)});
  result.history=[];
  result.optimization={limit:12,completed:12};
  function revision(name){
    mkdirSync(join(root,name));
    for (const file of ["geometry.json","features.json","draft.json"]) copyFileSync(join(dir,file),join(root,name,file));
  }
  for(let i=1;i<=12;i++){
    const name="review"+i;
    const images=Array.from({length:5},(_,k)=>digest("frame"+k));
    save(path(name+".request"),{...request,images,details:detail(i)});
    save(path(name),{model:result.model,sha256:save(join(root,name+".txt"),"answer"+i)});
    const candidate="v"+i;
    revision(candidate);
    const row={round:i,candidate,accept:true,selected:candidate};
    result.history.push(row);
    save(path("round"+i),row);
  }
  let name="v12";
  for(const suffix of ["-partial","-camera","-objects","-soft-fit"]){
    name+=suffix;
    revision(name);
  }
  for(const file of ["final.json","final.png","Scene.blend","alternate.png","pose.json"])
    copyFileSync(join(dir,file),join(root,name,file));
  save(path("result"),{...result,selected:name});
  const evidence=collect().json.cases[0].runs[0];
  assert.equal(evidence.settings.reviewRequests,12);
  assert.equal(evidence.settings.requests.at(-1).detailItems,1);
  assert.equal(evidence.revision,name);
  run.rounds=9;
  save(path("settings"),{...settings,rounds:9});
  save(path("result"),{...result,selected:name,optimization:{...result.optimization,limit:9}});
  collect("bad",/exceeds declared/);
  run.rounds=12;
  save(path("settings"),{...settings,rounds:12});
  save(path("result"),{...result,selected:name});
  for(const [key,value] of [["mode","photo"],["budget",2],["width",1400],["vision","required"],["rounds",3]]){
    const old=run[key];
    run[key]=value;
    collect("bad",/Run settings/);
    run[key]=old;
  }
  run.id="invalid|name";
  collect("bad",/Invalid run ID/);
  run.id="live";
  const sheet=read(path("review8.request"));
  save(path("review8.request"),{...sheet,details:{...sheet.details,imageNumber:2}});
  collect("bad",/Invalid detail sheet/);
  for(const file of ["review8.request.json","review8.json","review8.txt"]) unlinkSync(join(root,file));
  collect("bad",/Missing earlier review request/);
  removeTreeSync(join(root,"v7"));
  collect("bad",/Missing earlier revision/);
});

test("offline review provenance binds earlier fresh answers and stops on a divergent draft",t=>{
  const {addCase,addRun,collect}=fixture(t),item=addCase("archive");
  const live=addRun(item,"new"),offline=addRun(item,"repeat",{kind:"replay",other:false});
  delete offline.run.rounds;
  delete offline.run.maxTokens;
  const result=f=>join(f.root,"result.json"), original=read(result(live)),rebuilt=read(result(offline));
  const reviews=[],draft=read(join(live.dir,"draft.json"));
  const optimization={limit:2,completed:2,stopReason:"round limit"};
  const history=[];
  for(let i=1;i<=2;i++){
    const label="review"+i;
    const request={...read(join(live.root,"plan0.request.json")),instruction:"review "+JSON.stringify(draft),
      images:[1,2,3,4].map(n=>digest("input"+n))};
    save(join(live.root,label+".request.json"),request);
    const answer=save(join(live.root,label+".txt"),"answer"+i);
    save(join(live.root,label+".json"),{sha256:answer,model:original.model,finish:"stop"});
    reviews.push({label,answer,finish:"stop",draft:rebuilt.replay.draft});
    const row={round:i,reviewed:0,accept:false,selected:"v0",reasons:["Repeated proposal"]};
    history.push(row);
    save(join(live.root,"round"+i+".json"),row);
    save(join(offline.root,"round"+i+".json"),row);
  }
  const parent=save(result(live),{...original,history,optimization});
  const replay={...rebuilt.replay,mode:"offline-reviews",entry:"v0",selected:"v0",result:parent,reviews};
  function record(archive){
    save(join(offline.root,"replay.json"),archive);
    save(result(offline),{...rebuilt,replay:archive,history,optimization});
  }
  record(replay);
  const row=collect().json.cases[0].runs[1];
  assert.equal(row.archive.reused,2);
  assert.equal(row.settings.reviewRequests,0);
  assert.equal(row.archive.parent,parent);
  item.runs.reverse();
  collect("bad",/Missing matching earlier fresh/);
  item.runs.reverse();
  record({...replay,draft:digest("wrong seed")});
  collect("bad",/original v0 draft/);
  record({...replay,reviews:[reviews[0],{...reviews[1],answer:digest("changed")}]});
  collect("bad",/Archive differs/);
  const dir=join(offline.root,"v1");
  mkdirSync(dir);
  const changed=save(join(dir,"draft.json"),{parts:[{id:"revised"}]});
  save(join(dir,"geometry.json"),{...read(join(offline.dir,"geometry.json")),draft:changed});
  for(const file of ["features.json","Scene.blend","final.json","final.png"]) copyFileSync(join(offline.dir,file),join(dir,file));
  rebuilt.selected="v1";
  Object.assign(history[0],{accept:true,candidate:"v1",selected:"v1"});
  Object.assign(history[1],{reviewed:1,selected:"v1",reasons:["Replay diverged from the reviewed draft"]});
  optimization.stopReason="archive exhausted";
  history.forEach(r=>save(join(offline.root,"round"+r.round+".json"),r));
  record(replay);
  const partial=collect("divergent");
  assert.equal(partial.json.cases[0].runs[1].archive.diverged,true);
  assert.match(partial.md,/reused 1 of 2/);
  history[1].accept=true;
  save(join(offline.root,"round2.json"),history[1]);
  record(replay);
  collect("bad",/different draft/);
});

test("offline overview links only the three local artifacts, without embedding source data or inactive pages",t=>{
  const {addCase,addRun,collect}=fixture(t);
  const dev=addCase("development case"), held=addCase("held out","held-out");
  const a=addRun(dev,"new run"),b=addRun(dev,"old",{kind:"prior",other:false}),c=addRun(held,"other",{other:"cutaway"});
  const comparison=join(a.root,"comparison.html");
  save(comparison,"PRIVATE COMPARISON PAGE");
  mkdirSync(join(c.root,"comparison.html")); // A directory is not an artifact.
  const {html,json}=collect();
  assert.match(html,/Lower is better/);
  assert.match(html,/Development[\s\S]+Held-out evaluation/);
  assert.match(html,/Astra 6\.3<\/th>\s*<td[^>]*>Unavailable/);
  assert.match(html,/Cutaway/);
  assert.match(html,/0\.20000/);
  assert.match(html,/default-src 'none'/);
  assert.doesNotMatch(html,/<(?:img|script|iframe|object|embed)\b|PRIVATE|https?:|data:image/i);
  assert.ok(!html.includes(dev.inputs.source));
  assert.ok(!JSON.stringify(json).includes("file:"));
  const links=[...html.matchAll(/href="([^"]+)"/g)].map(([,href])=>{
    const url=new URL(href);
    assert.equal(url.protocol,"file:");
    assert.equal(url.hostname,"");
    return fileURLToPath(url);
  });
  assert.deepEqual(links.sort(),[comparison,...[a,b,c].flatMap(f=>[join(f.dir,"final.png"),join(f.dir,"Scene.blend")])].sort());
});

test("declared views of a shared site stay in the same split even with distinct photo hashes",t=>{
 const {addCase,addRun,collect}=fixture(t);
 const a=addCase("garden"),b=addCase("office");
 a.group="Site-A";b.group="site-a";
 addRun(a,"a");addRun(b,"b");
 assert.deepEqual(collect().json.cases.map(item=>item.group),["Site-A","site-a"]);
 b.split="held-out";
 collect("leak",/group cannot cross/);
 b.group="site-b";
 assert.equal(collect("new").json.cases[1].split,"held-out");
});

function galleryFixture(t){
  const {base,addCase,addRun,collect}=fixture(t);
  const pair=addCase("pair"),single=addCase("single","held-out");
  single.inputs={source:single.inputs.source};
  const a=addRun(pair,"live"),b=addRun(single,"live");
  const dir=join(base,"private references"),path=join(dir,"sources.json");
  mkdirSync(dir);
  const refs={pair:{source:"first shot.jpg",alternate:join(dir,"second.jpeg")},single:{source:"solo.png"}};
  // Fake content checks byte provenance independently of any image decoder.
  for(const [name,value] of [[refs.pair.source,"pair"],[refs.pair.alternate,"pair-second"],
    [refs.single.source,"single"],["extra.webp","single"],["extra.gif","pair"],
    ["wrong.jpg","changed"],["other.svg","pair"]])save(resolve(dir,name),value);
  function run(mapping,name="rejected",reject=/\S/){
    save(path,mapping);
    return collect(name,reject,path);
  }
  return {run,refs,dir,a,b,collect};
}

test("gallery is opt-in and links verified local inputs and renders without leaking paths into metrics",t=>{
  const {run,refs,dir,a,b,collect}=galleryFixture(t);
  const plain=collect();
  const {gallery,md,json}=run(refs,"gallery",null);
  assert.deepEqual(json,plain.json);
  assert.equal(md,plain.md);
  assert.doesNotMatch(JSON.stringify(json)+md,/file:|photo-suite-|private references|first shot\.jpg|second\.jpeg|solo\.png/i);
  assert.doesNotMatch(gallery,/PRIVATE INSTRUCTION|PRIVATE MODEL ANSWER|plan0\.(?:txt|request)|https?:\/\//i);
  for(const path of [join(dir,refs.pair.source),refs.pair.alternate,join(dir,refs.single.source),
    join(a.dir,"final.png"),join(a.dir,"alternate.png"),join(b.dir,"final.png")]){
    assert.ok(gallery.includes(pathToFileURL(path).href),path);
  }
  run({pair:{...refs.pair,source:"extra.gif"},single:{source:"extra.webp"}},"more",null);
});

test("gallery links only verified proposal previews and excludes invalid output, prompts and errors",t=>{
  const {run,refs,a}=galleryFixture(t);
  const {receipt,record}=addProposals(a);
  const unverified=join(a.root,"proposal3","v0");
  mkdirSync(unverified,{recursive:true});
  save(join(unverified,"preview.png"),"unverified");
  receipt.candidates[2]={id:3,valid:false,error:"PRIVATE plan failed",preview:"preview.png"};
  receipt.candidates[0].path="../../PRIVATE.png";
  record();
  const {json,gallery}=run(refs,"draft-gallery",null);
  assert.deepEqual(json.cases[0].runs[0].settings.validProposals,[1,2]);
  for(const id of [1,2]){
    const url=pathToFileURL(join(a.root,"proposal"+id,"v0","preview.png")).href;
    assert.ok(gallery.includes(url));
  }
  assert.doesNotMatch(gallery,/PRIVATE|proposal3|proposal2-plan|draft\.json|plan0\.txt|Final render reserve/);
  assert.doesNotMatch(JSON.stringify(json),/preview\.png|PRIVATE|photo-suite-/);
  save(join(a.root,"proposal2","v0","preview.png"),"different");
  run(refs,"altered",/Changed artifact/);
});

test("gallery rejects incomplete, swapped, changed or non-local inputs before producing any files",t=>{
  const {run,refs}=galleryFixture(t);
  const {pair,single}=refs;
  for(const mapping of [
    [pair,single],{pair},{Pair:pair,single},{pair,single,extra:single},
    {pair:{source:pair.source},single},{pair:{alternate:pair.alternate},single},
    {pair,single:{...single,alternate:pair.alternate}},
    {pair:{source:pair.alternate,alternate:pair.source},single},
    {pair:{...pair,source:single.source},single:{source:pair.source}},
    {pair:{...pair,alternate:"wrong.jpg"},single},
  ])run(mapping);
  for(const source of ["wrong.jpg","missing.jpg","other.svg","https://example.invalid/a.jpg","file://remote.invalid/a.jpg"]){
    run({pair:{...pair,source},single});
  }
});

test("gallery keeps the slider within portrait and landscape frames and clears an unavailable camera",{
  skip:process.env.RELAY_TEST_BENCHMARK_BROWSER!=="1",
},async t=>{
  const {chromium}=await import("playwright");
  const sharp=(await import("sharp")).default;
  const {addCase,addRun,base,collect}=fixture(t),refs={};
  for(const [id,width,height] of [["tall",100,300],["wide",400,110]]){
    const item=addCase(id);
    refs[id]={source:id+".png",alternate:id+"-other.png"};
    for(const [role,file] of Object.entries(refs[id])){
      const bytes=await sharp({create:{width,height,channels:3,background:role==="source"?"#debbaa":"#aa9999"}}).png().toBuffer();
      writeFileSync(join(base,file),bytes);
      item.inputs[role]=digest(bytes);
    }
    for(const kind of ["prior","fresh"]){
      const live=addRun(item,kind,{kind,other:kind==="fresh"});
      const {dir,root}=live;
      const result=read(join(root,"result.json"));
      copyFileSync(join(base,refs[id].source),join(dir,"final.png"));
      result.render.file=item.inputs.source;
      result.render.resolution=[width,height];
      if(kind==="fresh"){
        const path=join(root,"settings.json");
        save(path,{...read(path),width});
      }
      if(result.alternate){
        copyFileSync(join(base,refs[id].alternate),join(dir,"alternate.png"));
        result.render.alternate.file=result.alternate.file=item.inputs.alternate;
      }
      save(join(root,"result.json"),result);
      save(join(dir,"final.json"),result.render);
      if(kind==="fresh" && id==="wide"){
        const {receipt,record}=addProposals(live);
        for(const row of receipt.candidates.filter(r=>r.valid)){
          const bytes=await sharp({create:{width,height,channels:3,background:row.id===1?"#539861":"#936399"}}).png().toBuffer();
          writeFileSync(join(root,"proposal"+row.id,"v0","preview.png"),bytes);
          row.preview=digest(bytes);
        }
        record();
      }
    }
  }
  const map=join(base,"local.json");
  save(map,refs);
  collect("gallery",null,map);
  const browser=await chromium.launch({channel:"msedge",headless:true,
    args:["--disable-background-networking","--disable-sync","--no-first-run"]});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("request",r=>{if(!r.url().startsWith("file:"))errors.push(r.url())});
  await page.goto(pathToFileURL(join(base,"gallery/gallery.html")).href);
  for(const i of [0,1]){
    await page.locator("#scenes button").nth(i).click();
    await page.waitForSelector("#stage[data-ready=true]");
    assert.equal(await page.inputValue("#right"),"1");
    for(const width of [1440,782,320]){
      await page.setViewportSize({width,height:820});
      await page.waitForFunction(()=>{
        const f=document.getElementById("frame").getBoundingClientRect();
        const img=document.getElementById("leftImage");
        return Math.abs(f.width/f.height-img.naturalWidth/img.naturalHeight)<.005;
      });
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await page.focus("#slider");
    await page.keyboard.press("Home");
    assert.equal(await page.inputValue("#slider"),"0");
    if(i===1){
      assert.match(await page.textContent("#draftCount"),/2 of 3.*automatically selected draft 2/);
      await page.locator("#draftChoices button[data-winner=true]").click();
      await page.waitForSelector("#stage[data-ready=true]");
      assert.match(await page.getAttribute("#rightImage","src"),/proposal2\/v0\/preview\.png$/);
      assert.match(await page.getAttribute("#rightImage","alt"),/Draft 2 preview · Selected/);
      assert.match(await page.getAttribute("#leftImage","src"),/wide\.png$/);
      assert.equal(await page.textContent("#numbers"),"");
      assert.equal(await page.getAttribute("#blend","href"),null);
      assert.equal(await page.getAttribute("#render","href"),await page.getAttribute("#rightImage","src"));
      await page.selectOption("#left","1.1");
      await page.selectOption("#right","1");
      await page.locator("#modes [data-mode=pair]").click();
      await page.waitForSelector("#stage[data-ready=true]");
      assert.match(await page.getAttribute("#leftImage","src"),/proposal1\/v0\/preview\.png$/);
      assert.match(await page.getAttribute("#rightImage","src"),/final\.png$/);
      assert.match(await page.textContent("#numbers"),/Color error/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.selectOption("#right","1.2");
    }else assert.equal(await page.isVisible("#drafts"),false);
    await page.locator("#views button").last().click();
    await page.waitForSelector("#stage[data-ready=true]");
    assert.equal(await page.isVisible("#drafts"),false);
    assert.doesNotMatch(await page.textContent("#left")+await page.textContent("#right"),/preview/i);
    assert.match(await page.getAttribute("#rightImage","src"),/alternate\.png$/);
    await page.locator("#runs button").first().click();
    await page.waitForFunction(()=>document.getElementById("message").textContent.includes("no verified"));
    assert.equal(await page.locator("#rightImage").getAttribute("src"),null);
  }
  assert.deepEqual(errors,[]);
});

test("benchmark supports narrow screens and keyboard inspection without external requests",{
  skip:process.env.RELAY_TEST_BENCHMARK_BROWSER!=="1",
},async t=>{
  const {chromium}=await import("playwright");
  const {addCase,addRun,collect}=fixture(t);
  const item=addCase("interior");
  addRun(item,"new approach");
  addRun(item,"new approach",{trial:2});
  addRun(item,"earlier",{kind:"prior",other:false});
  const {html}=collect();
  const browser=await chromium.launch({channel:"msedge",headless:true,
    args:["--disable-background-networking","--disable-sync","--no-first-run"]});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true});
  const requests=[];
  page.on("request",r=>requests.push(r.url()));
  await page.setContent(html);
  await page.locator("summary").first().focus();
  await page.keyboard.press("Enter");
  assert.ok(await page.locator("details[open] dl").isVisible());
  for(const width of [1440,1080,860,820,650,415,320]){
    await page.setViewportSize({width,height:820});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),width+"px overflow");
  }
  assert.deepEqual(requests,[]);
});
