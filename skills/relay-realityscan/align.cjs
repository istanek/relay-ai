// RealityScan 2.2, Windows. No shell substitution, source edits, configuration changes or automatic meshing.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {spawnSync} = require("node:child_process");
const exe = "C:\\Program Files\\Epic Games\\RealityScan_2.2\\RealityScan.exe";
const [src, dest, mode] = process.argv.slice(2);
const simple = v => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(v);
if (!simple(src) || !simple(dest) || !(process.argv.length === 4 || process.argv.length === 5 && mode === "--visual"))
  throw new Error("Usage: node align.cjs PHOTOS NEW_RUN [--visual] (simple workspace folder names)");
if (!fs.statSync(exe).isFile()) throw new Error("Expected RealityScan 2.2");
if (!fs.lstatSync(src).isDirectory() || fs.lstatSync(src).isSymbolicLink())
  throw new Error("Expected a regular photo directory");
const out = path.resolve(dest);
const entries = fs.readdirSync(src, {withFileTypes:true}).filter(e=>e.isFile() && /\.jpe?g$/i.test(e.name))
  .map(e=>e.name).sort();
const seen = new Map(), photos=[];
for(const name of entries) {
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(path.join(src,name))).digest("hex");
  if (seen.has(sha256)) {seen.get(sha256).duplicates.push(name);continue;}
  const item={file:"img"+String(photos.length+1).padStart(4,"0")+".jpg",name,sha256,duplicates:[]};
  photos.push(item); seen.set(sha256,item);
}
if (photos.length<2) throw new Error("At least two distinct JPEGs are needed");
fs.mkdirSync(out);
const f = name=>path.join(out,name);
const save = (name, data)=>fs.writeFileSync(f(name),data,{flag:"wx"});
fs.mkdirSync(f("input"));
for (const item of photos) fs.copyFileSync(path.join(src,item.name),f("input/"+item.file),fs.constants.COPYFILE_EXCL);
save("sources.json",JSON.stringify(photos,null,2));
const template=[
  '$Using("RealityScan.Report.ProjectInformationExportFunctionSet")',
  '$Using("RealityScan.Report.IteratorsFunctionSet")',
  '$Using("RealityScan.Report.ComponentFunctionSet")',
  '$Using("RealityScan.Report.SfmExportFunctionSet")',
  '$Using("RealityScan.Report.HelperFunctionSet")',
  '<!DOCTYPE html><meta charset="utf-8"><pre>',
  '$ExportProjectInfo(Inputs $(imageCount))',
  '$IterateComponents(',
  'Group $(componentGUID) $(componentCamerasCount) $ComponentInfo("$(componentGUID)",$(componentPointsCount)) $ComponentStats("$(componentGUID)",$(componentMeanError:.4f))',
  '$SelectComponent("$(componentGUID)")',
  '$IterateCameras(Shot $(cameraImageIndex)',
  ')',
  'End',
  ')',
  '</pre>'
].join("\r\n");
save("template.html",template);
const args=["-headless","-stdConsole","-writeProgress",f("progress.txt"),"5","-newScene","-addFolder",f("input"),
  ...(mode ? ["-selectAllImages","-editInputSelection","inpPose=0"] : []), "-align",
  ...(mode ? ["-exportReport", f("before-merge.html"), f("template.html"), "-mergeComponents"] : []), "-save",f("alignment.rsproj"),"-exportReport",f("components.html"),f("template.html"),"-quit"];
const start=Date.now();
const log=fs.openSync(f("run.log"),"wx");
const proc=spawnSync(exe,args,{cwd:out,windowsHide:true,stdio:["ignore",log,log]});
fs.closeSync(log);
const elapsed=Math.round((Date.now()-start)/100)/10;
if(proc.error || proc.status!==0) throw proc.error||new Error("RealityScan exit "+proc.status+". Inspect run.log locally.");
if(!fs.statSync(f("alignment.rsproj")).size) throw new Error("Missing alignment project");
const report=fs.readFileSync(f("components.html"),"utf8");
const count=Number(report.match(/Inputs\s+(\d+)/)?.[1]);
if(count!==photos.length) throw new Error("Check imported images in components.html");
const xml=fs.readFileSync(f("alignment.rsproj"),"utf8");
const components=new Map([...xml.matchAll(/<component name="Component (\d+)" id="(\{[a-fA-F0-9-]+\})"/g)].map(m=>[m[2],Number(m[1])]));
const groups=[];
for(const [,id,n,p,err,shots] of report.matchAll(/Group\s+(\S+)\s+(\d+)\s+(\d+)\s+([\d.,eE+-]+)([\s\S]*?)End/g)){
  const indexes=[...shots.matchAll(/Shot\s+(\d+)/g)].map(m=>Number(m[1]));
  if (!components.has(id) || indexes.length!==Number(n) || new Set(indexes).size!==indexes.length || indexes.some(i=>!photos[i]))
    throw Error("Component and photo indexes disagree. Check the report before meshing.");
  groups.push({id,component:components.get(id),photos:indexes.map(i=>photos[i].name),registered:Number(n),points:Number(p),errorPx:Number(err.replace(",",".")),indexes});
}
if(groups.length!==(report.match(/Group /g)||[]).length||report.includes("$(")) throw new Error("Unexpected report format. Check components.html");
groups.sort((a,b)=>b.registered-a.registered);
const matched=new Set(groups.flatMap(g=>g.indexes)).size;
const summary={mode:mode?"visual":"default",matched,input:entries.length,unique:photos.length,elapsed,largest:groups[0]?.registered||0,groups};
save("summary.json",JSON.stringify(summary,null,2));
console.log(JSON.stringify({matched,input:summary.input,unique:summary.unique,seconds:elapsed,components:groups.length,largest:summary.largest,
  groups:groups.slice(0,8).map(c=>({component:c.component,views:c.registered,photos:c.photos.slice(0,4)})),note:"Verify overlap and scale independently. Disconnected components cannot be treated as one building."}));
