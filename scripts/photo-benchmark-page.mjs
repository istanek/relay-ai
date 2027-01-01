// Static local overview. Only the three fixed artifact names can become links.
import { lstatSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const html = value => String(value??"—").replaceAll("&","&amp;").replaceAll("<","&lt;")
  .replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");

function artifacts(folder, revision) {
  function anchor(file,title,optional=false) {
    const path=join(folder,file);
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(!stat?.isFile()) {
      if(optional) return "";
      throw Error("Missing benchmark artifact");
    }
    const resolved=realpathSync(path), url=pathToFileURL(resolved);
    if(url.hostname || relative(folder,resolved)!==file) throw Error("Redirected benchmark artifact");
    return `<a href="${html(url.href)}" target="_blank" rel="noopener noreferrer">${title}</a>`;
  }
  return anchor("comparison.html","Compare",true)+anchor(join(revision,"final.png"),"Render")+
    anchor(join(revision,"Scene.blend"),"Blender scene");
}

function metric(title,value) {
  if(!Number.isFinite(value)) return `<td data-label="${title}" class="absent">—</td>`;
  return `<td data-label="${title}"><b>${value.toFixed(5)}</b><span class="track" aria-hidden="true"><i style="width:${(100*value).toFixed(3)}%"></i></span></td>`;
}

const pair=(view,values)=>metric(view+" color",values?.colorError)+metric(view+" edges",values?.edgeError);
const columns=`<th scope="col">Primary<br>color</th><th scope="col">Primary<br>edges</th>
<th scope="col">Alternate<br>color</th><th scope="col">Alternate<br>edges</th>`;

function row(r,folder) {
  const p=r.settings;
  const type={fresh:"Fresh",prior:"Prior",assisted:"Assisted",replay:"Offline replay"}[r.kind];
  const camera={registered:"Registered",cutaway:"Cutaway",unavailable:"Unavailable","no input":"No second input"}[r.alternate.availability];
  const status=r.status==="needs_review"?"Review needed":r.status==="unverified"?"Unverified":"Unknown";
  const controls=[
    ["Revision",r.revision],["Output",r.resolution.join(" × ")],["Samples",r.samples],
    ["Mode",p.mode],["Vision used",p.vision?"Yes":"No"],["Reviews requested",p.reviewRequests],
    ...(p.proposals?[["Proposals requested",p.proposals],["Selected proposal",p.selectedProposal]]:[]),
    ["Round limit",p.rounds],["Unsent review attempts",p.unsent],["Budget",p.budget===0?"No deadline":p.budget==null?null:p.budget+" s"],
    ["Elapsed",p.elapsedMs==null?null:(p.elapsedMs/1000).toFixed(1)+" s"],
    ["Token ceiling",p.maxTokens],["Planner limit",p.actualMaxTokens],["Context",p.context],
    ["Build failures",r.buildFailures],["Physical issues",r.physicalIssues],["Warnings",r.warnings],
  ];
  if(r.archive) controls.push(["Reused answers",r.archive.reused+" / "+r.archive.available],
    ["Archive",r.archive.diverged?"Diverged":"Matched"],["Fresh result",r.archive.parent.slice(0,12)]);
  if(r.revisions) controls.push(["Reviews accepted",r.revisions.accepted],["Partially accepted",r.revisions.partial],
    ["Truncated reviews",r.revisions.truncated]);
  if(r.missed!=null&&r.observations) controls.push(["Low or missing in model inventory",r.missed+" / "+r.observations]);
  return `<tr class="run"><th scope="row"><strong>${html(r.id)}</strong><span class="sub">${html(r.model)}</span>
    <span class="badge ${r.kind==="fresh"?"fresh":""}">${r.archive?"Archived reviews":type}</span> <small>Trial ${r.trial}</small>
    ${r.archive?.diverged?'<span class="sub alert">Stopped at a different draft</span>':""}</th>
    ${pair("Primary",r.primary)}${pair("Alternate",r.alternate.pixels)}
    <td class="camera"><span class="${camera==="Cutaway"?"alert":""}">${camera}</span><span class="sub">${status}</span>
    <details><summary>Protocol</summary><dl>${controls.map(([k,v])=>`<dt>${k}</dt><dd>${html(v)}</dd>`).join("")}</dl></details></td>
    <td class="links"><div>${artifacts(folder,r.revision)}</div></td></tr>`;
}

function caseTable(item,folders) {
  const absent=item.astra==="unavailable"?`<tr class="missing"><th scope="row">Astra 6.3</th>
    <td colspan="6">Unavailable · No run with matching input evidence.</td></tr>`:"";
  return `<article><div class="head"><h3>${html(item.id)}</h3><span>Input fingerprint <code>${item.inputSha256.slice(0,12)}</code></span></div>
    <table aria-label="Runs for ${html(item.id)}"><thead><tr><th scope="col">Run and model</th>${columns}
    <th scope="col">Second camera</th><th scope="col">Local files</th></tr></thead>
    <tbody>${item.runs.map(r=>row(r,folders.get(r.resultSha256))).join("")}${absent}</tbody></table></article>`;
}

function section(report,split,title,folders) {
  const cases=report.cases.filter(c=>c.split===split);
  const means=report.summary.filter(s=>s.split===split);
  let aggregate="";
  if(means.length && (cases.length>1 || means.some(s=>s.runs>1))){
    aggregate=`<article><div class="head"><h3>Fresh trial means</h3></div><table aria-label="${title} means"><thead>
    <tr><th scope="col">Method</th>${columns}<th scope="col">Full alternate views</th></tr></thead><tbody>
    ${means.map(s=>`<tr><th scope="row">${html(s.id)}<span class="sub">${s.runs} trials</span></th>${pair("Primary",s.primary)}${pair("Alternate",s.alternate)}
    <td class="camera">${s.registered} of ${s.runs} registered${s.balanced?"":" · Incomplete or mixed controls"}</td></tr>`).join("")}
    </tbody></table></article>`;
  }
  return `<section class="split" id="${split}"><div class="line"><h2>${title}</h2><span>${cases.length} ${cases.length===1?"case":"cases"}</span></div>
    ${cases.length ? cases.map(c=>caseTable(c,folders)).join("") : "<p>No cases registered in this split.</p>"}${aggregate}</section>`;
}

export function benchmarkPage(report,folders,withGallery=false) {
  const runs=report.cases.flatMap(c=>c.runs);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>${html(report.suite)} · Photo benchmark</title>
<style>
*{box-sizing:border-box}
body{--ink:#19392f;--muted:#52645f;--rule:#d8e0db;--pine:#146252;--paper:#f5f6f2;color:var(--ink);background:var(--paper);font:15px/1.5 "Segoe UI",sans-serif;font-variant-numeric:tabular-nums;margin:0}
main{width:min(1360px,93%);margin:auto;padding:21px 0 46px;overflow-wrap:anywhere}
header,.head,.line,.lead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{border-bottom:1px solid #becdc6;padding-bottom:15px;font-size:12px;color:var(--muted)}
.brand{font-weight:700;letter-spacing:.13em;text-transform:uppercase;color:var(--pine)}
.brand:before{content:"";display:inline-block;width:11px;height:11px;margin:0 12px 0 3px;border:2px solid currentColor;transform:rotate(45deg);background:linear-gradient(90deg,transparent 50%,currentColor 50%)}
h1,h2,h3,p,dl{margin:0}h1,h2{font:400 clamp(36px,4.2vw,60px)/1.07 Georgia,serif;letter-spacing:-.04em}
h2{font-size:clamp(28px,2.4vw,36px)}h3{font-size:18px}p,.sub,small,.head span,.line span{color:var(--muted)}
.lead{margin:29px 0 20px;align-items:flex-end}.lead p{margin-top:8px}.lead b{color:var(--pine)}
.intro{max-width:84ch}.key{padding:10px 15px;border-left:3px solid var(--pine);background:#e5efea;border-radius:0 8px 8px 0}
.key span,.sub{display:block;font-size:13px}
.split{margin-top:30px}.line{margin-bottom:13px}.line span,.head span{font-size:13px}
article{background:white;border-radius:13px;border:1px solid var(--rule);margin-bottom:18px;overflow:hidden}
.head{padding:15px 19px;border-bottom:1px solid var(--rule)}code{color:var(--ink)}
table{width:100%;border-spacing:0;border-collapse:collapse;table-layout:fixed;text-align:left}
td,th{padding:14px 12px;vertical-align:top}th:first-child{width:23%;padding-left:19px}
thead th{font-size:12px;line-height:1.35;background:#edf2ed;color:#41584d;font-weight:600;vertical-align:bottom;padding-block:9px}
thead th:nth-child(6){width:20%}thead th:nth-child(7){width:15%}
tbody tr{border-top:1px solid var(--rule)}tbody tr:hover{background:#fbfcf9}tbody th{font-weight:500}
td b{font-size:16px;font-weight:600}.track{display:block;background:#e6eeea;height:4px;margin-top:8px;border-radius:6px;max-width:115px;overflow:hidden}
.track i{display:block;height:100%;background:#16715e}.badge{display:inline-block;border-radius:5px;background:#eef0ef;color:#525f59;font-size:12px;padding:2px 6px;margin:7px 4px 0 0}
.badge.fresh{color:#145645;background:#def1e9}small{font-size:12px}.camera,.links,.missing{font-size:14px}
.alert{color:#87540a}.missing,.absent{color:var(--muted)}.missing{background:#f8f9f7}
.links div{display:flex;gap:3px 14px;flex-direction:column;align-items:flex-start}a,summary{color:var(--pine);font-weight:600;cursor:pointer;text-underline-offset:3px}
summary{font-size:13px;margin-top:6px}a:hover,summary:hover{color:#8e501a}a:focus-visible,summary:focus-visible{outline:2px solid #b26120;outline-offset:3px}
dl{display:grid;grid-template-columns:1fr 1fr;gap:4px;font-size:12px;margin:7px 0 0}dt{color:var(--muted)}dd{margin:0;text-align:right}
footer{padding-top:19px;margin-top:28px;border-top:1px solid var(--rule);display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px;font-size:14px}
footer b{display:block;margin-bottom:5px}
@media(max-width:1050px){td,th{padding-inline:8px}td b{font-size:14px}}
@media(max-width:840px){
 table,tbody{display:block}thead{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
 tbody tr{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;padding:16px}
 tbody th:first-child,.camera,.links,.missing td{grid-column:1/-1;width:100%;padding:0}td{padding:0}
 [data-label]:before{display:block;content:attr(data-label);font-size:12px;color:var(--muted)}
 .links div{flex-direction:row;flex-wrap:wrap}footer{grid-template-columns:1fr}.camera .sub{display:inline;margin-left:10px}dl{max-width:360px}
}
@media(max-width:500px){tbody tr{grid-template-columns:repeat(2,minmax(0,1fr))}.head{padding:13px 16px}.lead{margin-top:22px}}
</style></head>
<body><main><header><span class="brand">Relay · Photo benchmark</span><span>${report.cases.length} cases · ${runs.length} runs · ${runs.filter(r=>r.kind==="fresh").length} fresh</span></header>
${withGallery?'<p><a href="gallery.html">Compare photos and runs</a></p>':""}
<div class="lead"><div class="intro"><h1>${html(report.suite)}</h1>
<p>Each case compares selected final renders against the same source photographs. Expand a run’s protocol to check its budget, resolution and review history.</p></div>
<div class="key"><b>Lower is better</b><span>Color and edge error · 0 to 1</span></div></div>
${section(report,"development","Development",folders)}
${section(report,"held-out","Held-out evaluation",folders)}
<footer><div><b>What the scores measure</b><p>Color error averages absolute channel differences. Edge error measures contour displacement in both directions. The original run calculated these values. The collector checks file identities without rescoring photographs.</p></div>
<div><b>What is comparable</b><p>A cutaway hides geometry. Full alternate means require a registered view for every fresh trial. Means also require matching controls and trial IDs within each method across the split. A dash means no comparable value.</p></div>
<div><b>What remains uncertain</b><p>Held-out status applies to the case. The model may have seen both views. The scores alone cannot establish geometry accuracy or a winning model. Opening a local comparison may display the original photographs.</p></div></footer>
</main></body></html>
`;
}
