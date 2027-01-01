export const page = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src file:; base-uri 'none'; form-action 'none'">
<title>Photo comparison · Relay 3D</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#1c302c;background:#f6f5f0;font:15px/1.5 "Segoe UI",sans-serif;--line:#d5d9d2;--ink:#144e43;--dim:#556861;--cream:#f6f5f0}
main{width:min(1500px,93%);margin:auto;padding:20px 0 64px}header,.row,.tabs,footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header,.row{justify-content:space-between}header{border-bottom:1px solid var(--line);padding-bottom:15px}
.brand,small{font-size:11px;font-weight:700;letter-spacing:.15em;text-transform:uppercase;color:var(--ink)}.brand{display:flex;align-items:center;gap:9px}
#state{background:#f7e9cf;color:#74470d;font-size:13px;border-radius:20px;padding:5px 13px;font-weight:600}
h1,h2,h3,p{margin:0}h1,h2{font:400 clamp(36px,4.2vw,64px)/1.07 Georgia,serif;letter-spacing:-.04em}h2{font-size:27px}
h3{font-size:15px}p{color:var(--dim)}.title{margin:26px 0}.title p{margin-top:7px}.tabs{gap:4px}
button,a{font:600 14px/1.35 "Segoe UI",sans-serif;cursor:pointer;text-underline-offset:3px;color:var(--ink)}
button{padding:9px 13px;border-radius:7px;border:1px solid transparent;background:none}
button:hover{border-color:var(--ink)}button[aria-pressed=true]{background:var(--ink);color:white}
button:focus-visible,a:focus-visible,#stage:focus-within{outline:3px solid #ca782d;outline-offset:3px}
#views{border:1px solid var(--line);padding:4px;border-radius:11px;background:white}
.layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(288px,318px);gap:clamp(18px,2.4vw,36px)}article,aside{min-width:0}
.toolbar{margin-bottom:13px}.toolbar button{font-size:13px;padding:7px 10px}.overlay{border:1px solid var(--line)}
#stage{background:#18201f;position:relative;overflow:hidden;border-radius:12px;isolation:isolate;width:100%;margin:auto}
#stage img,#marks,#slide{display:block;position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
#marks{pointer-events:none}#slide{opacity:0;margin:0;cursor:ew-resize;touch-action:pan-y}
#divider{width:2px;position:absolute;top:0;bottom:0;background:white;box-shadow:0 0 6px #0006;pointer-events:none}
#divider:after{content:"↔";position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:#fff;color:#173a32;width:41px;text-align:center;border-radius:50%;font:24px/41px "Segoe UI",sans-serif}
#legend{position:absolute;left:15px;right:15px;bottom:15px;display:flex;justify-content:space-between;pointer-events:none}
#legend span{background:#102320d9;color:white;border:1px solid #fff4;padding:4px 11px;font-size:12px;border-radius:6px}
#caption{font-size:14px;margin:12px 0;min-height:21px}#open{display:flex;flex-wrap:wrap;gap:8px 18px}
aside{background:white;border:1px solid var(--line);border-radius:14px;align-self:start;padding:21px;overflow-wrap:anywhere}
aside section+section{border-top:1px solid var(--line);padding-top:17px;margin-top:18px}
aside p,.details p{font-size:14px;margin-top:8px}#scores{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
#scores b{display:block;font:34px Georgia,serif;color:var(--ink);font-variant-numeric:tabular-nums}
dl{margin:11px 0 0;display:grid;grid-template-columns:auto 1fr;gap:7px;font-size:14px}dt{color:var(--dim)}dd{margin:0;text-align:right;font-weight:600}
#warning{border-left:3px solid #bb7630;padding:10px 16px;background:#fff2dc;color:#704011;margin:0 0 15px;overflow-wrap:anywhere}
.details{border-block:1px solid var(--line);padding:25px 0;margin:32px 0 20px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:26px;overflow-wrap:anywhere}
footer a{border:1px solid var(--line);padding:9px 14px;border-radius:8px}footer a:first-child{color:white;background:var(--ink)}[hidden]{display:none!important}
@media(max-width:900px){.layout{grid-template-columns:1fr}aside,.details{display:grid;grid-template-columns:1fr 1fr;gap:18px}aside section+section{margin:0;border:none;padding:0}}
@media(max-width:600px){aside,.details{grid-template-columns:1fr}#views button{font-size:13px;padding:8px 9px}.title{margin:20px 0}.toolbar{gap:7px}.toolbar button{padding:7px}#legend{inset:auto 7px 7px}#legend span{font-size:11px;padding:3px 6px}}
</style></head>
<body><main>
<header><div class="brand"><svg width="29" height="29" viewBox="0 0 30 30" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 9 15 2l13 7v13l-13 6-13-6ZM2 9l13 7 13-7M15 16v12M8 6l13 7v6"/></svg>Relay &nbsp; / &nbsp; 3D study</div><span id="state"></span></header>
<div class="row title"><div><h1 id="heading">Photo reconstruction</h1><p id="subtitle"></p></div>
<div class="tabs" id="views" role="group" aria-label="Viewpoint"><button data-view="0">01 &nbsp; Primary</button><button data-view="1">02 &nbsp; Alternate</button></div></div>
<p id="warning" hidden></p>
<div class="layout"><article>
<div class="row toolbar"><div class="tabs" role="group" aria-label="Display"><button data-mode="compare">Compare</button><button data-mode="photo">Photo</button><button data-mode="render">Render</button><button data-mode="depth">Depth</button></div>
<div class="tabs" id="layers" role="group" aria-label="Photo overlays"><button class="overlay" id="masks">Contours</button><button class="overlay" id="lines">Lines</button></div></div>
<div id="stage"><img id="bottom" alt="Selected view"><img id="top" alt="Original photo">
<svg id="marks" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Computer vision overlay"></svg>
<div id="legend"><span>Original</span><span id="renderLabel">Render</span></div>
<div id="divider"></div><input id="slide" type="range" min="0" max="100" value="50" aria-label="Reveal original photo"></div>
<p id="caption" aria-live="polite"></p><div id="open"></div>
</article><aside>
<section><small>Image differences</small><div id="scores"><div><b id="color"></b>Color error</div><div><b id="edge"></b>Edge error</div></div>
<p>Both run from 0 to 1. Lower values mean a closer match. Color averages channel differences. Edge error measures how far corresponding contours moved in both directions.</p></section>
<section id="pairInfo"><small>Second camera</small><dl id="fit"></dl><p id="verdict"></p></section>
<section><small>Scene evidence</small><dl id="scene"></dl></section>
</aside></div>
<div class="details"><section><h2>Reading the overlays</h2><p id="counts"></p><p>Brighter depth values indicate nearer surfaces. Each map has its own relative scale. The maps cannot provide distances in metres.</p></section>
<section id="method"><h2>How the camera fits</h2><p>Matched features link the photos. Rays from the first camera hit the 3D scene, supplying points for the second camera fit. Held-out matches test the projected positions on points excluded from fitting.</p>
<p>The median error is a fraction of image width. A passing camera fit alone cannot validate the scene or hidden surfaces.</p></section>
<section><h2>Open questions</h2><p id="issues"></p><p id="notes"></p></section></div>
<details id="history" style="overflow-wrap:anywhere;margin:1.5em 0" hidden>
<summary style="cursor:pointer;font-weight:600" id="roundCount"></summary><div id="decisions"></div></details>
<footer aria-label="Local evidence"></footer></main>
<script>
"use strict";
const d=__PROOF__;
const by=id=>document.getElementById(id), many=s=>[...document.querySelectorAll(s)];
const label=(id,value)=>{by(id).textContent=value};
const number=v=>Number.isFinite(v)?v.toFixed(3):"—";
function row(id,title,value){
 const k=document.createElement("dt"),v=document.createElement("dd");
 k.textContent=title;v.textContent=value??"—";by(id).append(k,v);
}
function anchor(parent,title,href){
 if(!href)return;
 const a=document.createElement("a");a.textContent=title;a.href=href;a.target="_blank";a.rel="noopener noreferrer";parent.append(a);
}
const note=v=>typeof v==="string"?v:JSON.stringify(v);
if(d.optimization){
 by("history").hidden=false;
 label("roundCount","Review history · "+d.optimization.completed+" of "+d.optimization.limit+" rounds · "+d.optimization.stopReason);
 const line=value=>{const p=document.createElement("p");p.textContent=value;by("decisions").append(p)};
 for(const r of d.rounds){
  const reason=r.unchanged?"No changes proposed":r.accept?"Accepted":r.reasons.join(" · ");
  line("Round "+r.round+" · "+reason+" · Selected "+r.selected);
  if(r.edits){
   line("Full proposal rejected · "+r.original.join(" · "));
   line("Partial candidate · "+r.edits.kept.length+" changes retained · "+r.edits.reverted.length+" rolled back");
   line("Restored or removed · "+r.edits.reverted.join(", "));
  }
 }
 if(d.objectTrial)line("Geometry fit · "+(d.objectTrial.accept?"Accepted":d.objectTrial.reasons.join(" · ")));
}
if(d.pair)label("heading","One scene, two viewpoints");
by("pairInfo").hidden=!d.pair;
if(!d.pair)by("method").textContent="Single reference view. The camera, object depths and hidden surfaces remain estimates. Check all visible edges before relying on the model.";
if(d.dimensions?.every(Number.isFinite))row("scene","Room spans",d.dimensions.join(" × ")+" m");
label("state",d.status==="needs_review"?"Review needed":"Unverified");
label("subtitle",d.model+" · "+d.revision+(d.replay?" · Replayed model output":"")+" · Local evidence");
label("counts",d.polygons.length+" of "+d.total+" proposed regions have supported outlines. The primary photo also has "+d.lines.length+" structural line segments. These are image estimates.");
label("issues",d.missed.length+" low or missing observations · "+d.failures.length+" build failures · "+(d.issues??"Unknown")+" physical issues · "+(d.gaps??"Unknown")+" possible gaps.");
label("notes",[...d.missed.map(o=>o.id||o),...d.failures,...d.warnings].map(note).join(" · ") || "Inspect the render alongside the source before accepting the reconstruction.");
row("fit","Matcher",d.method);row("fit","Matched pairs",d.matches);row("fit","3D hits",d.hits);
for(const [title,set] of [["Training",d.train],["Held out",d.test]]) if(set){
 row("fit",title+" inliers",(set.inliers??"—")+" / "+set.count);
 if(Number.isFinite(set.median))row("fit",title+" median",number(set.median));
}
if(d.mode)row("fit","Pose method",d.mode);
if(Number.isFinite(d.fov))row("fit","Horizontal FOV",d.fov.toFixed(1)+"°");
label("verdict",d.accepted?(d.cutaway.length?"The second camera passed the pose checks but lies outside the room. Its render uses a cutaway.":"Second camera passed the pose checks."):"Second view unavailable. "+d.reason);
row("scene","Model",d.model);row("scene","Objects",d.objects);row("scene","Vision input",d.analysis.join(" × "));row("scene","Render device",d.device);
for(const [title,href] of d.links)anchor(document.querySelector("footer"),title,href);
const photo=by("top"),layer=by("bottom"),slider=by("slide");
let camera=0,mode="compare",overlay="",sequence=0;
function wipe(){
 const x=slider.value+"%";
 photo.style.clipPath="inset(0 "+(100-slider.value)+"% 0 0)";
 by("divider").style.left=x;
}
function draw(coords,type){
 const shape=document.createElementNS("http://www.w3.org/2000/svg",type);
 shape.setAttribute("points",coords.map(p=>p.map(c=>c*1000).join(",")).join(" "));
 shape.setAttribute("vector-effect","non-scaling-stroke");shape.setAttribute("stroke-width","2");
 shape.setAttribute("stroke",type==="polygon"?"#58ffdc":"#ffd05d");
 shape.setAttribute("fill",type==="polygon"?"#19e6bd25":"none");by("marks").append(shape);
}
async function show(){
 const token=++sequence,c=d.cameras[camera],split=mode==="compare";
 by("stage").dataset.ready="false";
 for(const b of many("[data-view]"))b.setAttribute("aria-pressed",Number(b.dataset.view)===camera);
 for(const b of many("[data-mode]")){
   b.hidden=!c[b.dataset.mode]&&b.dataset.mode!=="compare";b.setAttribute("aria-pressed",b.dataset.mode===mode);
 }
 by("layers").hidden=camera!==0;
 for(const id of ["masks","lines"])by(id).setAttribute("aria-pressed",overlay===id);
 const cut=camera===1 && d.cutaway.length>0;
 label("renderLabel",cut?"Cutaway":"Render");
 by("warning").hidden=!cut&&d.accepted;
 label("warning",!d.pair?"Only one source photo was supplied. The depth of hidden surfaces cannot be checked.":cut?"Cutaway view. The camera lies outside the room. The render hides the following surfaces for this view only — "+d.cutaway.join(", ")+".":d.accepted?"":"Only the primary camera is available. "+d.reason);
 for(const id of ["top","legend","divider","slide"])by(id).hidden=!split;
 photo.src=c.photo;layer.src=split?c.render:c[mode];wipe();
 by("marks").replaceChildren();
 if(overlay==="masks")for(const item of d.polygons)draw(item.points,"polygon");
 if(overlay==="lines")for(const line of d.lines)draw([line.slice(0,2),line.slice(2)],"polyline");
 label("color",number(c.pixels?.colorError));label("edge",number(c.pixels?.edgeError));
 const links=by("open");links.replaceChildren();
 for(const [name,url] of [["Open photo",c.photo],["Open render",c.render],["Depth map",c.depth]])anchor(links,name,url);
 if(d.pair&&!d.accepted)anchor(links,"Second depth map",d.cameras[1].depth);
 try{await Promise.all([photo.decode(),layer.decode()])}catch{
   if(token===sequence)label("caption","A local image is missing or unreadable. Check its original location.");return;
 }
 if(token!==sequence)return;
 const frame=split?photo:layer,ratio=frame.naturalWidth/frame.naturalHeight;
 by("stage").style.aspectRatio=String(ratio);by("stage").style.maxWidth=(ratio*76)+"vh";
 const dims=img=>img.naturalWidth+" × "+img.naturalHeight;
 const desc=split?"Original "+dims(photo)+"  /  "+(cut?"Cutaway ":"Render ")+dims(layer)+" · Drag or use the arrow keys to compare.":
   (overlay==="masks"?"Supported contours":overlay==="lines"?"Structural lines":mode==="depth"?"Relative inverse depth":mode==="photo"?"Original photo":cut?"Cutaway":"Render")+" · "+dims(layer);
 label("caption",desc);
 by("stage").dataset.ready="true";
}
by("masks").hidden=!d.polygons.length;by("lines").hidden=!d.lines.length;
many("[data-view]")[1].hidden=!d.accepted;
for(const b of many("[data-view]"))b.onclick=()=>{camera=Number(b.dataset.view);mode="compare";overlay="";show()};
for(const b of many("[data-mode]"))b.onclick=()=>{mode=b.dataset.mode;overlay="";show()};
for(const id of ["masks","lines"])by(id).onclick=()=>{mode="photo";overlay=overlay===id?"":id;show()};
slider.oninput=wipe;show();
</script></body></html>`;
