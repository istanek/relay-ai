// Read-only collection of existing photo.mjs receipts. This command never launches a renderer or a model.
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { pathToFileURL } from "node:url";
import { selection, failedBeforeDispatch } from "./photo-revisions.mjs";
import { benchmarkPage } from "./photo-benchmark-page.mjs";
import { galleryPage } from "./photo-gallery.mjs";
import { MAX_PHOTO_REVIEWS, parseDraft } from "../skills/relay-blender/photo_workflow.mjs";

const check = (ok, message) => { if (!ok) throw new Error(message); };
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const label = value => typeof value === "string" && /^[\p{L}\d][\p{L}\d ._:+/@-]{0,119}$/u.test(value);
const integer = (n,low,high) => Number.isInteger(n) && low<=n && n<=high;
const unit = value => Number.isFinite(value) && value>=0 && value<=1;

function local(base, path) {
  check(typeof path==="string" && path && !/^(?:[/\\]{2}|[a-z]+:\/\/)/i.test(path),"Expected a local path");
  const file = resolve(base,path);
  check(!pathToFileURL(file).hostname,"Expected a local path");
  return file;
}

function readRecord(file) {
  const stat = lstatSync(file);
  check(stat.isFile() && stat.size<=16*1024*1024,"Expected a regular JSON receipt up to 16 MiB");
  const bytes = readFileSync(file);
  return { data: JSON.parse(bytes.toString("utf8")), sha256: hash(bytes) };
}

// Stream large scene files. The digest covers the exact bytes, independent of names or timestamps.
function verify(file,expected) {
  check(digest(expected) && lstatSync(file).isFile(),"Missing file digest or non-regular file");
  const fd = openSync(file,"r"), sha = createHash("sha256"), buffer = Buffer.allocUnsafe(1024*1024);
  try {
    let n;
    while ((n=readSync(fd,buffer))>0) sha.update(buffer.subarray(0,n));
  } finally { closeSync(fd); }
  check(sha.digest("hex")===expected,"Changed artifact or answer");
}

function identity(source, extra={}) {
  check(digest(source),"Missing primary SHA-256");
  const out = {source};
  for (const key of ["alternate","dimensions","pdf"]) {
    if (extra[key] == null) continue;
    check(digest(extra[key]),"Invalid "+key+" SHA-256");
    out[key] = extra[key];
  }
  check(out.alternate!==source,"Alternate photograph duplicates the primary");
  if (out.pdf) {
    check(integer(extra.page,1,1000) && [0,90,180,270].includes(extra.rotation??0),"Invalid PDF selection");
    out.page=extra.page;
    out.rotation=extra.rotation??0;
  } else check(extra.page==null && extra.rotation==null,"PDF selection without a PDF");
  if (extra.roomSpans!=null) {
    check(out.dimensions && Array.isArray(extra.roomSpans) && extra.roomSpans.length===2 &&
      extra.roomSpans.every(s=>typeof s==="string" && s.length>0 && s.length<=100) &&
      extra.roomSpans[0]!==extra.roomSpans[1],"Invalid room spans");
    out.roomSpans=extra.roomSpans;
  }
  check(!extra.chains || out.dimensions,"Unpinned dimension chains");
  return out;
}

function errors(pixels) {
  if (!pixels) return null;
  const {colorError,edgeError}=pixels;
  check(unit(colorError) && unit(edgeError),"Invalid pixel diagnostics");
  return {colorError,edgeError};
}

const planNames = id => ["plan0","plan1"].map(name=>id===1?name:"proposal"+id+"-"+name);

function verifyProposals(folder,result,features,requests,count) {
  const receipt=readRecord(join(folder,"proposals.json"));
  const {requested,selected,candidates}=receipt.data??{};
  check(same(receipt.data,result.proposals) && requested===count && integer(selected,1,count) &&
    Array.isArray(candidates) && candidates.length===count,"Mismatched proposal receipt");
  const validProposals=[];
  let winner;
  for(const [index,row] of candidates.entries()){
    check(row?.id===index+1 && typeof row.valid==="boolean","Invalid proposal record");
    const [first,retry]=planNames(row.id);
    const attempts=requests.filter(r=>r.name===first || r.name===retry);
    check(!attempts.length || attempts[0].name===first && (attempts.length===1 || attempts[0].answer),
      "Missing first plan request or answer");
    if(!row.valid){
      check(typeof row.error==="string" || typeof row.skipped==="string" && !attempts.length,"Unexplained missing proposal");
      continue;
    }
    const last=attempts.at(-1);
    check(last?.answer && last.name===row.label && row.source===features.sha256 &&
      Number.isFinite(row.score) && integer(row.registered??0,0,features.inputs?.alternate?2:0),
      "Invalid proposal evidence or plan label");
    const base=join(folder,"proposal"+row.id),dir=join(base,"v0");
    check(lstatSync(base).isDirectory() && lstatSync(dir).isDirectory(),"Invalid proposal directory");
    const inventory=readRecord(join(dir,"features.json"));
    check(inventory.sha256===row.features && same(inventory.data,features),"Different proposal inventory");
    verify(join(dir,"draft.json"),row.draft);
    verify(join(dir,"Scene.blend"),row.blend);
    verify(join(dir,"preview.png"),row.preview);
    const text=join(folder,last.name+".txt");
    check(lstatSync(text).size<=16*1024*1024 && readRecord(join(folder,last.name+".json")).data.finish!=="length",
      "Oversized or incomplete plan answer");
    const bytes=readFileSync(text);
    check(hash(bytes)===last.answer,"Changed proposal answer");
    let draft;
    try { draft=parseDraft(bytes.toString("utf8")); }
    catch { throw new Error("Invalid proposal answer"); }
    check(hash(JSON.stringify(draft,null,2))===row.draft,"Proposal draft differs from model answer");
    validProposals.push(row.id);
    const registered=row.registered??0;
    if(!winner || registered>winner.registered || registered===winner.registered && row.score>winner.score)
      winner={id:row.id,registered,score:row.score,draft:row.draft};
  }
  check(winner?.id===selected,"Invalid proposal selection");
  // Local camera or geometry corrections can change the blend, never the source draft.
  verify(join(folder,"v0","draft.json"),winner.draft);
  return {proposals:count,validProposals,selectedProposal:selected,proposalReceipt:receipt.sha256};
}

function protocol(run,folder,result,features,hasVision) {
  const fresh = run.kind==="fresh";
  const file=join(folder,"settings.json");
  const settings=existsSync(file)?readRecord(file):null;
  const hasProposals=!result.replay && settings && Object.hasOwn(settings.data,"proposals");
  const proposals=hasProposals?settings.data.proposals:1;
  if(!result.replay) check(integer(proposals,1,3) && (run.proposals===undefined || run.proposals===proposals),
    "Proposal count differs from protocol");
  const {rounds=settings?.data.rounds??result.replay?.reviews?.length??null,budget=settings?.data.budget??null,maxTokens=null}=run;
  if(settings){
    const saved=settings.data;
    check(saved.source===result.source && saved.model===result.model && saved.connection===result.connection &&
      saved.rounds===rounds && saved.budget===budget && saved.width===result.render.resolution[0] &&
      saved.mode===features.type && ["auto","required","off"].includes(saved.vision) &&
      (saved.vision==="auto" || hasVision===(saved.vision==="required")) &&
      ["mode","width","vision","connection"].every(key=>run[key]==null || run[key]===saved[key]),"Run settings differ from protocol");
  }
  for (const [value,min,max] of [[rounds,0,MAX_PHOTO_REVIEWS],[budget,0,86400],[maxTokens,1,1000000]]) {
    check(!fresh && value===null || integer(value,min,max),"Missing or invalid declared protocol");
  }
  const timing=existsSync(join(folder,"timing.json")) ? readRecord(join(folder,"timing.json")).data : null;
  if (timing) check(Number.isFinite(timing.elapsedMs) && timing.elapsedMs>=0,"Invalid elapsed time");
  const extracted=existsSync(join(folder,"extraction.json")) ? readRecord(join(folder,"extraction.json")) : null;
  if (extracted) {
    const row=extracted.data;
    check(row.model===result.model && same(row.features,features),"Extraction and selected inventory differ");
  }
  const requests=[];
  const plans=Array.from({length:proposals},(_,i)=>planNames(i+1)).flat();
  const labels=[...plans,"pairs",...Array.from({length:MAX_PHOTO_REVIEWS},(_,i)=>"review"+(i+1))];
  for(const name of readdirSync(folder)){
    const match=/^((?:proposal\d+-)?(?:plan|review)\d+)(?:\.request\.json|\.json|\.txt)$/.exec(name);
    if(match) check(labels.includes(match[1]) && existsSync(join(folder,match[1]+".request.json")),"Unbound model response or unknown round");
  }
  for(const name of labels){
    const path=join(folder,name+".request.json");
    if(!existsSync(path)) continue;
    const {data:req,sha256}=readRecord(path);
    check(req.model===result.model && req.source===result.source && integer(req.maxTokens,1,1000000)
      && integer(req.context,1,10000000) && Array.isArray(req.images) && req.images.every(digest),"Mismatched model request");
    const details=req.details?.items;
    if(details!=null) {
      check(Array.isArray(details) && details.length>0 && req.details.imageNumber===req.images.length &&
        req.details.source===result.source && digest(req.details.sha256) &&
        req.details.round===(name.startsWith("review")?Number(name.slice(6)):0),"Invalid detail sheet receipt");
    }
    if(plans.includes(name)){
      const count=1+Number(!!features.inputs?.alternate)+Number(!!features.inputs?.pdf)+Number(!!details);
      check(req.images.length===count,"Unexpected number of planner images");
    }
    if(name.startsWith("review")) check((fresh?[4]:[2,4]).includes(req.images.length-Number(!!details)),"Unexpected number of review images");
    const answerPath=join(folder,name+".json");
    let answer=null;
    if(existsSync(answerPath)){
      const receipt=readRecord(answerPath).data;
      check(receipt.model===result.model,"Answer from a different model");
      verify(join(folder,name+".txt"),receipt.sha256);
      answer=receipt.sha256;
    }
    requests.push({name,sha256,answer,context:req.context,maxTokens:req.maxTokens,imageCount:req.images.length,
      detailItems:details?.length??0,detailSheet:details?req.details.sha256:null});
  }
  const evidence=hasProposals?verifyProposals(folder,result,features,requests,proposals):{};
  const planner=requests.find(req=>plans.includes(req.name) && req.answer);
  const reviews=requests.filter(req=>req.name.startsWith("review"));
  const selectedRound=Number(result.selected.match(/^v(\d+)/)[1]);
  check(!requests.some(r=>r.name==="plan1") || requests[0].name==="plan0","Missing first plan request");
  check(reviews.every((req,i)=>req.name==="review"+(i+1)),"Missing earlier review request");
  const history=result.history??[];
  let unsent=0;
  if(result.optimization){
    check(result.optimization.completed===history.length && (rounds===null || result.optimization.limit===rounds),
      "Optimization receipts differ from settings");
    for(const [i,row] of history.entries()){
      check(row.round===i+1 && same(row,readRecord(join(folder,"round"+(i+1)+".json")).data),"Changed review history");
    }
  }
  if(result.replay){
    check(!requests.length && !extracted,"Offline rebuild has new model receipts");
  }else if(fresh || reviews.length || selectedRound || history.length){
    check(reviews.length>=selectedRound,"Missing review evidence");
    for(const row of history){
      const req=reviews[row.round-1];
      // A local failure before dispatch has a round receipt but no request.
      // Only a trailing failure that kept the exact preceding selection is
      // eligible. It cannot count as a model review or justify any new draft.
      if(!req){
        check(row.round<=rounds && row.round>reviews.length && failedBeforeDispatch(result,row),"Missing review evidence");
        unsent++;
        continue;
      }
      if(row.accept || row.unchanged || row.candidate) check(req?.answer,"Missing review answer");
    }
    if(selectedRound) check(reviews[selectedRound-1]?.answer,"Missing selected review answer");
  }
  if(fresh){
    check(settings && extracted && planner && timing && Number.isFinite(Date.parse(timing.started)),
      "Fresh run requires settings, extraction, answered plan and timing");
    check(requests.every(req=>req.maxTokens<=maxTokens) && reviews.every(req=>Number(req.name.slice(6))<=rounds),
      "Recorded request exceeds declared protocol");
  }
  return {rounds,budget,maxTokens,unsent,...evidence,actualMaxTokens:planner?.maxTokens??null,context:planner?.context??null,
    recordedSettings:settings?.sha256??null,visionMode:settings?.data.vision??null,
    reviewRequests:reviews.length,vision:hasVision,mode:features.type,started:timing?.started??null,elapsedMs:timing?.elapsedMs??null,
    extraction:extracted?.sha256??null,requests};
}

function archivedReviews(folder,result,geometry,previous,folders) {
  const archive=result.replay, parent=previous.get(archive.result);
  check(parent && parent.model===result.model && parent.revision===archive.selected &&
    parent.features===archive.features && archive.entry==="v0","Missing matching earlier fresh run in this case");
  const original=folders.get(archive.result);
  const receipt=readRecord(join(original,"result.json"));
  const rows=receipt.data.history, replies=archive.reviews;
  check(receipt.sha256===archive.result && Array.isArray(replies) && integer(replies.length,1,MAX_PHOTO_REVIEWS) &&
    rows?.length===replies.length+parent.settings.unsent && result.optimization?.limit===replies.length &&
    Array.isArray(result.history) && result.history.length<=replies.length,"Incomplete review archive");
  function draft(base,name){
    check(selection.test(name) && lstatSync(join(base,name)).isDirectory(),"Invalid reviewed revision");
    const meta=readRecord(join(base,name,"geometry.json")).data;
    const record=readRecord(join(base,name,"draft.json"));
    check(record.sha256===meta.draft && meta.features===archive.features,"Changed reviewed draft");
    return record;
  }
  check(draft(original,"v0").sha256===archive.draft && draft(folder,"v0").sha256===archive.draft,
    "Offline review did not start at the original v0 draft");
  let live="v0",current="v0",reused=0,diverged=false;
  for(const [i,entry] of replies.entries()){
    const name="review"+(i+1),row=rows[i];
    check(row.round===i+1 && "v"+row.reviewed===live,"Unbound parent review");
    const input=draft(original,live);
    const req=readRecord(join(original,name+".request.json"));
    const answer=readRecord(join(original,name+".json")).data;
    const saved=parent.settings.requests.find(r=>r.name===name);
    check(saved?.sha256===req.sha256 && req.data.model===parent.model && req.data.source===result.source &&
      typeof req.data.instruction==="string" && req.data.instruction.includes(JSON.stringify(input.data)) &&
      answer.model===parent.model && saved.answer===answer.sha256 && ["stop","length"].includes(answer.finish) &&
      same(entry,{label:name,draft:input.sha256,answer:answer.sha256,finish:answer.finish}),"Archive differs from parent review");
    verify(join(original,name+".txt"),entry.answer);
    live=row.selected;
    const applied=result.history[i];
    if(!applied) continue;
    check("v"+applied.reviewed===current && applied.round===i+1,"Broken replay revision sequence");
    const mismatch=draft(folder,current).sha256!==input.sha256;
    const stopped=applied.reasons?.[0]==="Replay diverged from the reviewed draft";
    if(mismatch || stopped){
      check(mismatch && stopped && i===result.history.length-1 && !applied.accept && !applied.candidate &&
        !applied.full && applied.selected===current && result.optimization.stopReason==="archive exhausted",
        "Replay applied a review to a different draft");
      diverged=true;
      continue;
    }
    if(entry.finish==="length"){
      check(applied.incomplete && !applied.accept && !applied.candidate,"Incomplete answer applied");
    }else reused++;
    if(applied.accept){
      const base="v"+(i+1);
      check(applied.candidate===base || applied.candidate===base+"-partial" ||
        (applied.candidate===base+"-partial-retry" && applied.partial?.candidate===base+"-partial" &&
        applied.partial.accept===false && applied.full?.candidate===base && applied.full.accept===false),
        "Invalid replay candidate");
      current=applied.candidate;
    }
    check(applied.selected===current,"Changed replay selection");
  }
  check((result.optimization.stopReason==="archive exhausted")===diverged &&
    (result.selected===current || result.selected.startsWith(current+"-")) &&
    geometry.draft===draft(folder,current).sha256,"Unbound final replay draft");
  return {mode:archive.mode,parent:parent.resultSha256,initialDraft:archive.draft,available:replies.length,reused,diverged};
}

function collect(base,run,expected,folders,previous) {
  check(label(run.id) && ["fresh","prior","replay","assisted"].includes(run.kind),"Invalid run ID or kind");
  const trial=run.trial??1;
  check(integer(trial,1,1000),"Invalid trial");
  const folder=realpathSync(local(base,run.folder));
  const {data:result,sha256}=readRecord(join(folder,"result.json"));
  check(!folders.has(sha256),"A result cannot count as two trials");
  folders.set(sha256,folder);
  if(run.resultSha256!=null) check(sha256===run.resultSha256,"Pinned result changed");
  check(label(result.model) && (run.model==null || result.model===run.model),"Unexpected model");
  const revision=result.selected;
  check(typeof revision==="string" && selection.test(revision),"Invalid selected revision");
  const dir=join(folder,revision);
  check(lstatSync(dir).isDirectory(),"Expected a regular revision directory");
  const selected=name=>join(dir,name);
  const geometry=readRecord(selected("geometry.json")).data;
  const {data:features,sha256:featureDigest}=readRecord(selected("features.json"));
  check(geometry.features===featureDigest,"Selected features changed");
  verify(selected("draft.json"),geometry.draft);
  check(["interior","exterior","photo"].includes(features.type) && features.sha256===result.source &&
    same(identity(result.source,features.inputs),expected),"Different input identity");
  // A compound selection must retain its parent build, including the original
  // rejected full proposal for a partial revision. A no-edit round has no build.
  const ancestors=new Set(["v0"]);
  for(let i=1;i<Number(revision.match(/^v(\d+)/)[1]);i++){
    const row=result.history?.find(item=>item.round===i);
    // Recorded failures and unchanged or repeated proposals may produce no mesh.
    const skipped=row && !row.accept && !row.candidate &&
      (row.unchanged || row.reasons?.length || result.warnings?.some(w=>w.round===i));
    if(!skipped) ancestors.add("v"+i);
  }
  let prefix=revision.split("-")[0];
  ancestors.add(prefix);
  for(const suffix of revision.slice(prefix.length).match(/-(?:soft-fit|fit|objects|camera|partial|retry)/g)??[]){
    prefix+=suffix;
    ancestors.add(prefix);
  }
  for(const row of result.history??[]) {
    if(row.candidate) ancestors.add(row.candidate);
    if(row.full?.candidate) ancestors.add(row.full.candidate);
    if(row.partial?.candidate) ancestors.add(row.partial.candidate);
    if(row.selected) ancestors.add(row.selected);
  }
  ancestors.delete(revision);
  for(const parent of ancestors){
    check(typeof parent==="string" && selection.test(parent) && lstatSync(join(folder,parent),{throwIfNoEntry:false})?.isDirectory(),
      "Missing earlier revision");
    const info=readRecord(join(folder,parent,"geometry.json")).data;
    check(info.features===featureDigest,"Earlier revision used different inputs");
    verify(join(folder,parent,"features.json"),info.features);
    verify(join(folder,parent,"draft.json"),info.draft);
  }
  if(existsSync(join(folder,"inputs.json"))){
    check(same(readRecord(join(folder,"inputs.json")).data,features.inputs),"Input receipt differs from selected features");
  }
  const render=result.render;
  check(same(readRecord(selected("final.json")).data,render) && digest(render.blend) && render.blend===geometry.blend,
    "Inconsistent final render receipt or missing blend digest");
  verify(selected("Scene.blend"),geometry.blend);
  verify(selected("final.png"),render.file);
  check(Array.isArray(render.resolution) && render.resolution.length===2 &&
    render.resolution.every(n=>integer(n,1,65536)),"Invalid resolution");
  const replayPath=join(folder,"replay.json");
  check(Boolean(result.replay)===(run.kind==="replay") && existsSync(replayPath)===Boolean(result.replay),"Misclassified offline rebuild");
  let archive;
  if(result.replay){
    const replay=readRecord(replayPath).data;
    check(same(replay,result.replay) && replay.model===result.model && replay.features===geometry.features &&
      digest(replay.result),"Inconsistent offline rebuild receipt");
    if(replay.mode==="offline-reviews") archive=archivedReviews(folder,result,geometry,previous,folders);
    else check(replay.mode==="offline-rebuild" && !replay.reviews && replay.draft===geometry.draft &&
      !result.history?.length,"Inconsistent offline rebuild receipt");
  }
  const visionFile=join(folder,"vision.json");
  const vision=existsSync(visionFile)?readRecord(visionFile).data:null;
  if(vision) check(vision.source===result.source && (vision.stereo?.secondary??null)===(expected.alternate??null),"Vision source mismatch");
  const primary=errors(result.pixels);
  const alternate={availability:expected.alternate?"unavailable":"no input",pixels:null};
  check(Boolean(render.alternate)===Boolean(result.alternate),"Missing second render receipt");
  if(result.alternate){
    const alt=result.alternate,pose=readRecord(selected("pose.json")).data;
    check(expected.alternate && alt.source===expected.alternate && alt.name==="alternate.png" &&
      render.alternate.file===alt.file && same(render.alternate.cutaway,alt.cutaway) && pose.accepted===true &&
      pose.source===expected.source && pose.secondary===expected.alternate && pose.draft===geometry.draft &&
      Array.isArray(alt.cutaway),"Unbound alternate view");
    verify(selected("alternate.png"),alt.file);
    alternate.availability=alt.cutaway.length?"cutaway":"registered";
    alternate.render=alt.file;
    alternate.pixels=errors(alt.pixels);
  }
  const settings=protocol(run,folder,result,features,!!vision);
  check((run.width==null || run.width===render.resolution[0]) && (run.mode==null || run.mode===features.type) &&
    (run.vision==null || run.vision===settings.visionMode || !settings.recordedSettings &&
      (run.vision==="off" && !vision || run.vision==="required" && vision)), "Unexpected width, mode or vision");
  if (run.kind==="fresh") check(primary,"Fresh run missing final pixel measurements");
  const history=Array.isArray(result.history)?result.history:null;
  const revisions=history && {accepted:history.filter(t=>t.accept===true).length,
    partial:history.filter(t=>t.accept===true&&t.full?.accept===false).length,
    truncated:history.filter(t=>t.incomplete===true).length};
  return {id:run.id,trial,kind:run.kind,model:result.model,revision,status:result.status,archive,
    resultSha256:sha256,render:render.file,blend:geometry.blend,draft:geometry.draft,features:geometry.features,
    resolution:render.resolution,samples:render.samples??null,settings,primary,alternate,revisions,
    missed:Array.isArray(result.missed)?result.missed.length:null,observations:features.objects?.length??null,
    buildFailures:result.buildFailures?.length??null,physicalIssues:result.physical?.issueCount??null,
    warnings:result.warnings?.length??null};
}

function summarize(cases,split) {
  const group=cases.filter(item=>item.split===split);
  const ids=new Set(group.flatMap(item=>item.runs.filter(run=>run.kind==="fresh").map(run=>run.id)));
  return [...ids].map(id=>{
    const rows=group.map(item=>item.runs.filter(run=>run.id===id && run.kind==="fresh").sort((a,b)=>a.trial-b.trial));
    const flat=rows.flat(), first=flat[0];
    const controls=r=>[r.model,r.settings.rounds,r.settings.budget,r.settings.maxTokens,r.settings.actualMaxTokens,
      r.settings.context,r.settings.vision,r.settings.visionMode,r.settings.mode,r.resolution[0],r.samples,r.settings.proposals??1];
    const balanced=rows.every(row=>same(row.map(r=>r.trial),rows[0].map(r=>r.trial))) &&
      flat.every(r=>same(controls(r),controls(first)));
    const mean=values=>Object.fromEntries(["colorError","edgeError"].map(key=>[key,
      Number((values.reduce((sum,v)=>sum+v[key],0)/values.length).toFixed(6))]));
    const other=flat.filter(run=>run.alternate.availability==="registered" && run.alternate.pixels);
    return {split,id,model:first.model,cases:group.length,runs:flat.length,balanced,
      primary:balanced?mean(flat.map(r=>r.primary)):null,registered:other.length,
      alternate:balanced && other.length===flat.length?mean(other.map(r=>r.alternate.pixels)):null};
  });
}

function markdown(report) {
  const pair=v=>v?v.colorError.toFixed(5)+" / "+v.edgeError.toFixed(5):"unavailable";
  const lines=["# "+report.suite,"","Astra 6.3 — "+report.astra+".","",
    "Values show color error / edge error, lower is better. These are final-render differences against each source photo, reported by the run. The collector verifies file identities without reopening the photos. Neither metric certifies scene accuracy.",
    "","Fresh, prior, assisted and offline replay runs are separate. Protocol limits come from the manifest. A zero budget means no requested time limit. A dash means unknown.",
    "","## Fresh runs by split","","| Split | Run | Cases | Trials | Primary mean | Registered views | Alternate mean |",
    "|---|---|---:|---:|---|---:|---|"];
  for(const s of report.summary)lines.push(`| ${s.split} | ${s.id} | ${s.cases} | ${s.runs} | ${pair(s.primary)} | ${s.registered}/${s.runs} | ${pair(s.alternate)} |`);
  if(!report.summary.length)lines.push("| No fresh runs | | | | | | |");
  lines.push("","Means require the same trials and controls across every case in a split. Alternate means additionally require a full registered view in every trial. A cutaway hides geometry and stays separate. Check budgets, vision settings and resolution before comparing methods.");
  for(const item of report.cases){
    lines.push("","## "+item.id+" · "+item.split,"","Input fingerprint "+item.inputSha256+". Astra 6.3 — "+item.astra+".","",
      "| Run · trial | Model | Evidence | Primary | Alternate | Second camera | Status | Physical issues | Build failures | Warnings |",
      "|---|---|---|---|---|---|---|---:|---:|---:|");
    for(const r of item.runs){
      const state=r.status==="needs_review"?"Review needed":r.status==="unverified"?"Unverified":"Unknown";
      lines.push(`| ${r.id} · ${r.trial} | ${r.model} | ${r.kind} | ${pair(r.primary)} | ${pair(r.alternate.pixels)} | ${r.alternate.availability} | ${state} | ${r.physicalIssues??"—"} | ${r.buildFailures??"—"} | ${r.warnings??"—"} |`);
    }
    lines.push("","| Run · trial | Revision | Pixels | Mode · vision used | Review requests / limit | Budget (s) | Max tokens · actual / declared | Elapsed (s) |",
      "|---|---|---|---|---:|---:|---:|---:|");
    for(const r of item.runs){
      const p=r.settings;
      lines.push(`| ${r.id} · ${r.trial} | ${r.revision} | ${r.resolution.join(" × ")} | ${p.mode} · ${p.vision?"yes":"no"} | ${p.reviewRequests} / ${p.rounds??"—"} | ${p.budget??"—"} | ${p.actualMaxTokens??"—"} / ${p.maxTokens??"—"} | ${p.elapsedMs==null?"—":(p.elapsedMs/1000).toFixed(1)} |`);
    }
    for(const r of item.runs) if(r.settings.unsent) lines.push("",
      `${r.id} · ${r.trial} had ${r.settings.unsent} local review preparation failure(s). These attempts have no recorded request and are excluded from model call counts.`);
    for(const r of item.runs) if(r.settings.proposals) lines.push("",
      `${r.id} · ${r.trial} produced ${r.settings.validProposals.length} valid proposal${r.settings.validProposals.length===1?"":"s"} out of ${r.settings.proposals} requested. Relay automatically selected proposal ${r.settings.selectedProposal}.`);
    for(const r of item.runs) if(r.archive) lines.push("",
      `${r.id} · ${r.trial} reused ${r.archive.reused} of ${r.archive.available} archived review answers from fresh result ${r.archive.parent.slice(0,12)}. No new model requests.`+
      (r.archive.diverged?" The next answer belonged to a different draft, so replay stopped before using it.":""));
  }
  lines.push("","Run status, hashes and protocol details are in benchmark.json. The labels for prior work, held-out cases and human assistance are declarations. The photo used by the second camera may also have been shown to the model. This report does not rank models or use their inventories as ground truth.","");
  return lines.join("\n");
}

// The ordinary collector handles digests only. An explicit local source
// map enables the separate visual comparison after all inputs match.
function galleryPhotos(path,cases){
  const file=local(process.cwd(),path),map=readRecord(file).data;
  check(map && typeof map==="object" && !Array.isArray(map) &&
    Object.keys(map).length===cases.length,"Expected exactly one photo entry per case");
  return cases.map(({id,inputs})=>{
    const row=Object.hasOwn(map,id)&&map[id];
    const keys=inputs.alternate?["source","alternate"]:["source"];
    check(row && Object.keys(row).length===keys.length,"Missing or extra gallery photograph");
    return keys.map(key=>{
      check(Object.hasOwn(row,key) && typeof row[key]==="string" && /\.(?:jpe?g|png|webp|gif)$/i.test(row[key]),
        "Expected a local photograph");
      const path=local(dirname(file),row[key]);
      const stat=lstatSync(path);
      check(stat.isFile() && stat.size>0 && stat.size<=24*1024*1024,"Expected a regular photo up to 24 MiB");
      const url=pathToFileURL(realpathSync(path));
      check(!url.hostname,"Expected a local photo");
      verify(path,inputs[key]);
      return url.href;
    });
  });
}

const [manifestPath,outPath,flag,photoMap]=process.argv.slice(2);
check(process.argv.length===4 || (process.argv.length===6 && flag==="--gallery" && photoMap),
  "Usage: node scripts/photo-benchmark.mjs suite.json output [--gallery photos.json]");
const file=local(process.cwd(),manifestPath),output=local(process.cwd(),outPath);
const {data:manifest,sha256}=readRecord(file);
check(manifest.version===1 && typeof manifest.suite==="string" && label(manifest.suite.replaceAll("|"," ")) && Array.isArray(manifest.cases) &&
  integer(manifest.cases.length,1,256),"Expected a version 1 suite");
const ids=new Set(),sources=new Set(),folders=new Map(),groups=new Map();
function astra(runs){
  const found=runs.filter(r=>/^astra[ _-]?6\.3$/i.test(r.model));
  return found.some(r=>r.kind==="fresh")?"fresh receipts present":found.length?"archived or assisted evidence only":"unavailable";
}
const cases=manifest.cases.map(item=>{
  check(label(item.id) && !ids.has(item.id) && ["development","held-out"].includes(item.split),"Invalid case or split");
  ids.add(item.id);
  if(item.group!=null){
    check(label(item.group) && item.group===item.group.trim(),"Invalid scene group");
    const key=item.group.normalize("NFC").toLowerCase();
    check(!groups.has(key) || groups.get(key)===item.split,"A scene group cannot cross evaluation splits");
    groups.set(key,item.split);
  }
  const inputs=identity(item.inputs.source,item.inputs);
  for(const source of [inputs.source,inputs.alternate].filter(Boolean)){
    check(!sources.has(source),"A photo may belong to only one case");
    sources.add(source);
  }
  check(Array.isArray(item.runs) && integer(item.runs.length,1,128),"Expected case runs");
  const trials=new Set(),previous=new Map();
  const runs=item.runs.map(run=>{
    const record=collect(dirname(file),run,inputs,folders,previous);
    if(record.kind==="fresh")previous.set(record.resultSha256,record);
    const key=record.id+"#"+record.trial;
    check(!trials.has(key),"Duplicate trial ID");
    trials.add(key);
    return record;
  });
  return {id:item.id,group:item.group,split:item.split,inputs,inputSha256:hash(JSON.stringify(inputs)),astra:astra(runs),runs};
});
const report={version:1,suite:manifest.suite,manifestSha256:sha256,astra:astra(cases.flatMap(item=>item.runs)),cases,
  summary:["development","held-out"].flatMap(split=>summarize(cases,split))};
const text=markdown(report);
const gallery=photoMap?galleryPage(report,folders,galleryPhotos(photoMap,cases)):null;
const page=benchmarkPage(report,folders,!!gallery);
mkdirSync(output);
writeFileSync(join(output,"benchmark.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
writeFileSync(join(output,"benchmark.md"),text,{flag:"wx"});
writeFileSync(join(output,"benchmark.html"),page,{flag:"wx"});
if(gallery) writeFileSync(join(output,"gallery.html"),gallery,{flag:"wx"});
console.log("Cases",cases.length,"runs",folders.size,"Astra 6.3",report.astra);
