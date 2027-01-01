// The gallery is opt-in. The collector has verified the source map and renders.
// Project only display fields into the page, excluding prompts and model outputs.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

function entry(run,folder){
  function link(path){
    const file=join(folder,path),resolved=realpathSync(file);
    const url=pathToFileURL(resolved);
    if(url.hostname || relative(folder,resolved)!==path || !lstatSync(file).isFile())
      throw Error("Redirected gallery artifact");
    return url.href;
  }
  const file=name=>link(join(run.revision,name));
  const detail=join(folder,"comparison.html");
  const {proposals,validProposals,selectedProposal}=run.settings;
  let drafts;
  if(proposals!==undefined){
    if(!Number.isInteger(proposals) || proposals<1 || proposals>3 || !Array.isArray(validProposals) ||
      !validProposals.includes(selectedProposal) || new Set(validProposals).size!==validProposals.length ||
      validProposals.some(id=>!Number.isInteger(id) || id<1 || id>proposals))
      throw Error("Invalid gallery proposal markers");
    // Only the collector can supply verified IDs. Do not copy model-provided filenames or errors.
    drafts={requested:proposals,selected:selectedProposal,previews:validProposals.map(id=>({
      id,image:link(join("proposal"+id,"v0","preview.png")),
    }))};
  }
  return {
    id:run.id,trial:run.trial,kind:run.kind,model:run.model,revision:run.revision,
    status:run.status,issues:run.physicalIssues,failures:run.buildFailures,
    revisions:run.revisions,missed:run.missed,observations:run.observations,
    unsent:run.settings.unsent,requests:run.settings.reviewRequests,
    seconds:run.settings.elapsedMs==null?null:Math.round(run.settings.elapsedMs/1000),
    archive:run.archive && {reused:run.archive.reused,available:run.archive.available,diverged:run.archive.diverged},
    pixels:[run.primary,run.alternate.pixels],second:run.alternate.availability,
    images:[file("final.png"),run.alternate.render?file("alternate.png"):null],
    blend:file("Scene.blend"),drafts,
    detail:existsSync(detail)&&lstatSync(detail).isFile()?link("comparison.html"):null,
  };
}

export function galleryPage(report,folders,photos){
  const cases=report.cases.map((item,i)=>({
    id:item.id,split:item.split,photos:photos[i],
    runs:item.runs.map(r=>entry(r,folders.get(r.resultSha256))),
  }));
  const proof=JSON.stringify({cases,suite:report.suite,astra:report.astra}).replaceAll("<","\\u003c");
  return template.replace("__DATA__",()=>proof);
}

const template=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src file:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>Relay · Photo comparisons</title>
<style>
*{box-sizing:border-box} [hidden]{display:none!important}
:root{color-scheme:light;--green:#145c4e;--ink:#19392f;--muted:#52645f;--border:#d0dbd6;--paper:#f6f7f3}
body{margin:0;background:var(--paper);font:15px/1.5 "Segoe UI",sans-serif;font-variant-numeric:tabular-nums;color:var(--ink)}
main{width:min(94%,1500px);margin:auto;padding:16px 0 28px}
header,nav,.tools,.links,.row,.pills{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{border-bottom:1px solid var(--border);padding-bottom:12px;font-size:13px;color:var(--muted)}
.brand,dt,.eyebrow{font-size:11px;font-weight:700;letter-spacing:.11em;text-transform:uppercase}
.brand{color:var(--green)} .brand::before{content:"";display:inline-block;width:10px;height:10px;border:2px solid currentColor;transform:rotate(45deg);background:linear-gradient(90deg,transparent 50%,currentColor 50%);margin:0 12px 0 3px}
a{color:var(--green);font-weight:600;text-underline-offset:3px} a:hover{text-decoration-thickness:2px}
h1{font-size:clamp(22px,2.1vw,32px);font-weight:620;letter-spacing:-.025em;margin:0;text-transform:capitalize}
h1,h2,p,dt,dd,.model{overflow-wrap:anywhere} p{margin:0}
nav{margin:14px 0} .pills,.links{justify-content:flex-start;gap:6px;max-width:100%}
button,select{font:600 14px/1.35 "Segoe UI",sans-serif;min-height:37px;border:1px solid #c5d3ce;color:var(--ink);background:white;padding:7px 12px;cursor:pointer;border-radius:6px;max-width:100%;overflow-wrap:anywhere}
button:hover,select:hover{border-color:var(--green)}:focus-visible{outline:3px solid #c57320;outline-offset:3px}
button[aria-pressed=true]{color:white;background:var(--green);border-color:var(--green)}
#scenes button{text-transform:capitalize}
.grid{display:grid;grid-template-columns:minmax(0,1fr) clamp(306px,25vw,390px);gap:22px;align-items:start}
section,aside{min-width:0}aside{border-left:1px solid var(--border);padding-left:22px}
.tools{margin-bottom:9px;justify-content:flex-start}.tools label{display:grid;gap:4px;flex:1;min-width:0;color:var(--muted);font-size:12px}
select{min-width:0;width:100%;text-overflow:ellipsis}
#stage{height:clamp(320px,64vh,920px);position:relative;background:#18211f;border-radius:8px;overflow:hidden;--pct:50%;isolation:isolate}
#frame{position:absolute;inset:0;margin:auto}
#stage img{position:absolute;width:100%;height:100%;object-fit:contain;inset:0;display:block;user-select:none;pointer-events:none}
#stage[data-ready=false] img,#stage[data-ready=false] #rail,#stage[data-ready=false] input{visibility:hidden}
#stage[data-mode=wipe] #leftImage{clip-path:inset(0 calc(100% - var(--pct)) 0 0)}
#stage[data-mode=pair] img{width:50%}#stage[data-mode=pair] #rightImage{left:50%}
#rail{position:absolute;inset:0 auto 0 var(--pct);width:2px;box-shadow:0 0 4px #0007;background:white;transform:translateX(-1px);pointer-events:none}
#rail::before{content:"‹  ›";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:#fff;color:#12382d;font-size:20px;line-height:36px;width:36px;border-radius:50%;box-shadow:0 2px 6px #0003;text-align:center}
#stage[data-mode=pair] #rail{left:50%;background:#172420}
#stage[data-mode=pair] #rail::before{display:none}
#slider{position:absolute;inset:0;margin:0;width:100%;height:100%;cursor:ew-resize;opacity:0}
#stage:focus-within{outline:3px solid #c57320;outline-offset:3px}
#message{position:absolute;inset:0;align-content:center;color:white;padding:22px;text-align:center}
.row{margin-top:11px}.row p,footer,.small{font-size:13px;color:var(--muted)}
aside h2{margin:9px 0 4px;line-height:1.15;font-size:23px;font-weight:620}
.model{color:var(--muted);font-size:14px}.eyebrow{color:var(--green)}
#runs{display:grid;gap:6px;margin:12px 0 16px}
#runs button{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:6px;padding:10px 12px;text-align:left;border-radius:7px}
#runs button small{font-size:12px;font-weight:400;display:block;opacity:.94}
#runs button span:last-child{text-align:right;font-size:12px}
#runs button[aria-pressed=false] small{color:var(--muted)}
#drafts{border-block:1px solid var(--border);padding:10px 0;margin:0 0 12px}
#drafts .pills{margin-top:7px}#drafts button{font-size:13px;padding:6px 9px}
#drafts button[data-winner=true]{box-shadow:inset 0 -3px #d5933e}
dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px 10px;margin:15px 0;border-block:1px solid var(--border);padding:15px 0}
dt{color:var(--muted);font-size:10px}dd{font-size:19px;font-weight:600;margin:0}
#note{margin-bottom:12px}#quality{font-size:13px;color:#754414;background:#faefd9;padding:7px 10px;border-radius:5px;margin:10px 0}
.links{gap:7px 17px;font-size:14px}footer{margin-top:18px;border-top:1px solid var(--border);padding-top:12px}
@media(max-width:930px){.grid{grid-template-columns:1fr;gap:15px}aside{border:0;padding:0}#stage{height:clamp(300px,62vh,680px)}#runs{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:530px){.tools label{flex:1 0 100%}#runs{grid-template-columns:1fr}#stage{height:clamp(250px,46vh,550px)}nav{gap:8px;margin:9px 0}.tools{gap:6px}button{padding:7px 10px}}
</style></head>
<body><main><header><span class="brand">Relay · 3D review</span><span id="suite"></span><a href="benchmark.html">Benchmark &amp; evidence</a></header>
<nav aria-label="Scenes"><h1 id="title"></h1><div id="scenes" class="pills"></div></nav>
<div class="grid">
<section aria-label="Image comparison">
<div class="tools"><label>Left image<select id="left"></select></label><label>Right image<select id="right"></select></label></div>
<div id="stage" data-mode="wipe" data-ready="false"><div id="frame">
<img id="rightImage" alt=""><img id="leftImage" alt="">
<div id="rail"></div><input id="slider" type="range" min="0" max="100" value="50" aria-label="Divider position"></div>
<p id="message" aria-live="polite"></p></div>
<div class="row"><div id="modes" class="pills"><button data-mode="wipe">Swipe</button><button data-mode="pair">Side by side</button>
<button data-mode="left">Left</button><button data-mode="right">Right</button></div><p id="hint">Drag the divider or use the arrow keys.</p></div>
</section>
<aside aria-label="Selected right image">
<div class="row" style="margin-top:0"><span class="eyebrow" id="split"></span><div class="pills" id="views"></div></div>
<h2>Compare runs</h2><p class="small">Choose a render for the right side.</p>
<div id="runs"></div>
<div id="drafts" hidden><p id="draftCount" class="small"></p>
<div id="draftChoices" class="pills" role="group" aria-label="Right image from this run"></div></div>
<span id="kind" class="eyebrow"></span><h2 id="model"></h2><div class="model" id="revision"></div>
<p id="quality"></p><dl id="numbers"></dl>
<p class="small" id="note"></p>
<div class="links"><a id="detail">Inspect this run</a><a id="render">Full image</a><a id="blend">Blender scene</a></div>
</aside></div>
<footer><p>Color and edge errors compare each render with the matching photograph. Lower values indicate closer pixel agreement. These measurements do not verify hidden geometry.</p>
<p id="foot"></p></footer>
<script>
"use strict";
const report=__DATA__, $=id=>document.getElementById(id);
const types={prior:"Prior run",assisted:"Assisted run",fresh:"Fresh run",replay:"Offline replay"};
let scene,view,active,generation=0,mode="wipe";
const text=(id,value)=>{$(id).textContent=value};
function el(tag,str){const node=document.createElement(tag);node.textContent=str;return node}
function button(str,pressed,action){
 const b=el("button",str);
 b.setAttribute("aria-pressed",String(pressed));
 b.onclick=action;return b;
}
const fmt=x=>Number.isFinite(x)?x.toFixed(5):"—";
const runName=r=>r.id+" · "+types[r.kind]+(r.trial!==1?" · Trial "+r.trial:"");
function showLink(id,href){
 const a=$(id);
 a.hidden=!href;
 if(href)a.href=href;else a.removeAttribute("href");
}
function draftLabel(drafts,id){
 return "Draft "+id+" preview"+(drafts.selected===id?" · Selected":"");
}
function stats(r,preview){
 const err=r.pixels[view],time=r.seconds;
 text("kind",types[r.kind]);
 text("model",r.model);
 const drafts=view===0&&r.drafts;
 $("drafts").hidden=!drafts;
 $("draftChoices").replaceChildren();
 text("draftCount","");
 if(drafts){
  text("draftCount","Valid drafts · "+drafts.previews.length+" of "+drafts.requested+" requested. Relay automatically selected draft "+drafts.selected+".");
  for(const p of drafts.previews){
   const b=button(draftLabel(drafts,p.id),p===preview,()=>selectRun(active,p.id));
   b.dataset.winner=String(drafts.selected===p.id);
   $("draftChoices").append(b);
  }
  $("draftChoices").append(button("Final render",!preview,()=>selectRun(active)));
 }
 $("numbers").hidden=!!preview;
 if(preview){
  text("revision",draftLabel(drafts,preview.id)+" · Trial "+r.trial);
  text("quality","Initial preview before local corrections and reviews.");
  $("numbers").replaceChildren();
  $("note").hidden=false;
  text("note","Select Final render to see the final measurements and Blender scene.");
  showLink("detail",null);showLink("render",preview.image);showLink("blend",null);
  return;
 }
 text("revision",(drafts?"Final render · ":"")+r.revision+" · Trial "+r.trial+(time==null?"":" · "+Math.floor(time/60)+"m "+time%60+"s"));
 const status=r.status==="needs_review"?"Review needed":"Unverified";
 const camera=scene.photos.length===1?"One input photo":r.second==="registered"?"Second view registered":
    r.second==="cutaway"?"Second view uses a cutaway":"Second view unverified";
 text("quality",status+" · "+camera);
 const measures=[["Color error",fmt(err?.colorError)],["Edge error",fmt(err?.edgeError)],
  ["Build failures",r.failures??"—"],["Physical issues",r.issues??"—"]];
 $("numbers").replaceChildren(...measures.map(([title,value])=>{
   const d=el("div","");d.append(el("dt",title),el("dd",value));return d;
 }));
 const notes=[];
 if(r.kind==="fresh")notes.push("Review requests · "+r.requests+".");
 if(r.unsent)notes.push("Local preparation failures · "+r.unsent+". No model request was recorded for these attempts.");
 if(r.revisions){
  notes.push("Accepted revisions · "+r.revisions.accepted+" ("+r.revisions.partial+" partial).");
  if(r.revisions.truncated)notes.push("Incomplete answers discarded · "+r.revisions.truncated+".");
 }
 if(r.missed!=null&&r.observations)notes.push("Low or missing overlap with the model’s own inventory · "+r.missed+" of "+r.observations+".");
 if(r.kind==="replay"){
  notes.push(r.archive?"Reused "+r.archive.reused+" of "+r.archive.available+" archived review answers.":"Rebuilt an archived draft.");
  notes.push("No new model calls.");
  if(r.archive?.diverged)notes.push("Replay stopped when the next answer referred to a different draft.");
 }
 if(view&&r.second==="cutaway")notes.push("The second camera hides geometry.");
 if(view&&!r.images[1])notes.push("No confirmed render from this camera.");
 $("note").hidden=!notes.length;
 text("note",notes.join(" "));
 showLink("detail",r.detail);showLink("render",r.images[view]);showLink("blend",r.blend);
}
function fit(){
 // Keep divider travel inside the actual photograph, including portrait shots.
 const img=$("leftImage"),frame=$("frame"),stage=$("stage");
 const ratio=img.naturalWidth/img.naturalHeight;
 const constrained=mode==="wipe"&&Number.isFinite(ratio)&&ratio>0;
 frame.style.width=constrained?Math.min(stage.clientWidth,stage.clientHeight*ratio)+"px":"";
 frame.style.height=constrained?Math.min(stage.clientHeight,stage.clientWidth/ratio)+"px":"";
}
function display(){
 const paired=mode==="pair",wipe=mode==="wipe";
 $("stage").dataset.mode=mode;
 $("leftImage").hidden=mode==="right";
 $("rightImage").hidden=mode==="left";
 $("slider").hidden=!wipe;$("rail").hidden=!paired&&!wipe;
 $("hint").hidden=!wipe;
 for(const b of $("modes").children)b.setAttribute("aria-pressed",String(mode===b.dataset.mode));
 fit();
}
function choice(id){
 const [index,draft]=$(id).value.split(".").map(Number);
 if(index===-1)return {url:scene.photos[view]};
 const run=scene.runs[index];
 const preview=view===0&&draft?run.drafts.previews.find(p=>p.id===draft):null;
 return {index,preview,url:preview?preview.image:run.images[view]};
}
async function draw(){
 const number=++generation;
 const {url:left}=choice("left"),{url:right,index,preview}=choice("right");
 active=index;
 $("stage").dataset.ready="false";
 text("message","Loading local images…");
 stats(scene.runs[active],preview);
 for(const [j,b] of [...$("runs").children].entries())b.setAttribute("aria-pressed",String(j===active));
 const load=async(id,url,label)=>{
  const img=$(id);
  img.alt=label;
  if(!url){img.removeAttribute("src");return}
  img.src=url;await img.decode();
 };
 try{
  await Promise.all([load("leftImage",left,$("left").selectedOptions[0].textContent),
   load("rightImage",right,$("right").selectedOptions[0].textContent)]);
  if(generation!==number)return;
  if(!right){
   text("message","This run has no verified second view. Choose a registered run or return to Primary.");
   return;
  }
  fit();text("message","");
  $("stage").dataset.ready="true";
 }catch{
  if(generation===number)text("message","A local image is missing or unreadable. Check the original file locations.");
 }
}
function selectRun(i,draft){
 $("right").value=draft?i+"."+draft:String(i);draw();
}
function chooseView(v){
 view=v;
 for(const [j,b] of [...$("views").children].entries())b.setAttribute("aria-pressed",String(j===v));
 $("left").replaceChildren(new Option("Original photograph","-1"));$("right").replaceChildren();
 $("runs").replaceChildren(...scene.runs.map((r,j)=>{
  const drafts=v===0&&r.drafts;
  const label=runName(r)+(drafts?" · Final render":v&&!r.images[v]?" · Unavailable":"");
  if(r.images[v])$("left").add(new Option(label,String(j)));
  $("right").add(new Option(label,String(j)));
  if(drafts)for(const p of drafts.previews){
   const title=runName(r)+" · "+draftLabel(drafts,p.id);
   for(const side of ["left","right"])$(side).add(new Option(title,j+"."+p.id));
  }
  const b=button("",false,()=>selectRun(j));
  const l=el("span",r.id+(r.trial!==1?" · "+r.trial:""));
  l.appendChild(el("small",r.model));
  const a=el("span",types[r.kind]);
  a.appendChild(el("small",v&&!r.images[v]?"Unavailable":v&&r.second==="cutaway"?"Cutaway":r.revision));
  b.append(l,a);return b;
 }));
 selectRun(active);
}
function chooseScene(i){
 scene=report.cases[i];
 for(const [j,b] of [...$("scenes").children].entries())b.setAttribute("aria-pressed",String(j===i));
 text("title",scene.id);text("split",scene.split==="held-out"?"Held-out":"Development");
 active=scene.runs.findLastIndex(r=>r.kind==="fresh");
 if(active<0)active=scene.runs.length-1;
 $("views").hidden=scene.photos.length<2;
 $("views").replaceChildren(...scene.photos.map((_,j)=>button(j?"Alternate":"Primary",false,()=>chooseView(j))));
 chooseView(0);
}
text("suite",report.suite);
text("foot","Astra 6.3 · "+report.astra+". Photos and results are linked from this computer. The default shows the last listed fresh run when available.");
$("scenes").replaceChildren(...report.cases.map((c,i)=>button(c.id,false,()=>chooseScene(i))));
$("slider").oninput=()=>$("stage").style.setProperty("--pct",$("slider").value+"%");
$("left").onchange=draw;
$("right").onchange=draw;
for(const b of $("modes").children)b.onclick=()=>{mode=b.dataset.mode;display()};
new ResizeObserver(fit).observe($("stage"));
display();chooseScene(0);
</script></main></body></html>`;
