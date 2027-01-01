// Build ONE diagnostic mesh from an alignment created locally using align.cjs. Pass JOB-ID and an unused output name.
const fs=require("node:fs"), path=require("node:path"), {spawnSync}=require("node:child_process");
const [key,label]=process.argv.slice(2);
const match=/^([a-zA-Z0-9][a-zA-Z0-9_-]{0,62})-(\d{1,4})$/.exec(key);
if(!match || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(label) || process.argv.length!==4) throw Error("Usage: node mesh.cjs JOB-ID NEW_DIR");
const [,job,id]=match,source=path.resolve(job,"alignment.rsproj"),root=path.resolve(label);
if(fs.lstatSync(job).isSymbolicLink() || !fs.lstatSync(source).isFile()) throw Error("Expected local alignment");
if (!fs.lstatSync(path.join(job,"summary.json")).isFile() || !fs.lstatSync(path.join(job,"sources.json")).isFile())
  throw Error("Missing alignment evidence");
const photos=JSON.parse(fs.readFileSync(path.join(job,"sources.json"),"utf8"));
const xml=fs.readFileSync(source,"utf8");
const ref=xml.match(new RegExp('<component name="Component '+id+'" id="(\\{[a-fA-F0-9-]+\\})"'))?.[1];
const group=JSON.parse(fs.readFileSync(path.resolve(job,"summary.json"))).groups.find(g=>g.id===ref);
if(!ref || !group || !Number.isInteger(group.registered) || group.registered<3 || group.registered!==group.indexes.length) throw Error("Pick a known component with at least three registered cameras");
fs.mkdirSync(root);
const f=file=>path.join(root,file);
const template=["ProjectInformationExport","Iterators","Component","SfmExport","Helper"].map(s=>'$Using("RealityScan.Report.'+s+'FunctionSet")').concat([
  '<!DOCTYPE html><meta charset="utf-8"><pre>',
  '$ExportProjectInfo(Selected $(actualComponentGUID)',
  '$ComponentStats(actualComponentGUID,Metric $(componentMetric) Track $(componentAverageTrackLength:.4f))',
  ')',
  '$ExportCameras(Camera $(originalImageIndex) $(imageName) $(aX:.9f) $(aY:.9f) $(aZ:.9f) $(f:.7f) $(width) $(height) $(aR00) $(aR01) $(aR02) $(aR10) $(aR11) $(aR12) $(aR20) $(aR21) $(aR22)',
  ')',
  '$ExportPoints(Point $(aX:.9f) $(aY:.9f) $(aZ:.9f) $(r) $(g) $(b) $(trackLength)',
  ')',
  '</pre>']).join("\r\n");
fs.writeFileSync(f("template.html"),template,{flag:"wx"});
const args=["-headless","-stdConsole","-writeProgress",f("progress.txt"),"5","-load",source,
  "-selectComponent","Component "+id,"-exportReport",f("tracks.html"),f("template.html"),
  "-setReconstructionRegionAuto","-calculateNormalModel","-calculateVertexColors","-save",f("mesh.rsproj"),"-exportSelectedModel",f("part.ply"),"-quit"];
const start=Date.now();
const log=fs.openSync(f("run.log"),"wx");
const proc=spawnSync("C:\\Program Files\\Epic Games\\RealityScan_2.2\\RealityScan.exe",args,{cwd:root,windowsHide:true,stdio:["ignore",log,log]});
fs.closeSync(log);
if(proc.error || proc.status!==0) throw proc.error||Error("Check run.log for RealityScan exit "+proc.status);
const report=fs.readFileSync(f("tracks.html"),"utf8");
const selected=report.match(/Selected\s+(\{[\w-]+\})/)?.[1];
const poses=report.split(/\r?\n/).filter(line=>line.startsWith("Camera ")).map(line=>{
  const [,index,stem,...fields]=line.trim().split(/\s+/);
  const numbers=fields.map(Number);
  if (!/^\d+$/.test(index) || photos[+index]?.file!==stem+".jpg" || numbers.length!==15 || !numbers.every(Number.isFinite)
      || numbers.slice(3,6).some(n=>n<=0)) throw Error("Unexpected camera or image mapping");
  return {index:Number(index),stem,name:photos[+index].name,pose:numbers};
});
const cameras=poses.map(c=>c.index);
if(selected!==ref || new Set(cameras).size!==cameras.length || cameras.length!==group.registered || !cameras.every(n=>group.indexes.includes(n))) throw Error("Verify the selected component manually");
const bytes=fs.statSync(f("part.ply")).size;
if(!bytes || !fs.statSync(f("mesh.rsproj")).size) throw Error("Missing geometry");
fs.writeFileSync(f("cameras.json"),JSON.stringify(poses,null,2),{flag:"wx"});
const result={source:job,component:Number(id),group,elapsed:(Date.now()-start)/1000,bytes,scope:"Diagnostic fragment. Do not assume real-world scale or a complete building."};
fs.writeFileSync(f("summary.json"),JSON.stringify(result,null,2),{flag:"wx"});
console.log(JSON.stringify(result));
