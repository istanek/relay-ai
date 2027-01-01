import sharp from "sharp";
import {spawnSync} from "node:child_process";
import {existsSync,realpathSync,readFileSync as read,readdirSync} from "node:fs";
import {join,dirname,isAbsolute} from "node:path";
import {digest,save} from "./photo-model.mjs";

function frame(input){
 const header=Buffer.alloc(4);
 header.writeUInt32BE(input.length);
 return Buffer.concat([header,input]);
}
function run(config,stage,folder,request,images=[]){
 const input=Buffer.concat([Buffer.from(JSON.stringify(request)),...images].map(frame));
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|USERPROFILE|APPDATA|LOCALAPPDATA|HOME|PROGRAMDATA|NUMBER_OF_PROCESSORS|LANG)$/i.test(k)));
 const proc=spawnSync(config.python,["-I","-B",config.worker,stage,config.home,folder],{
  input,encoding:"utf8",env,windowsHide:true,maxBuffer:4*1024*1024,timeout:120000,
 });
 if(proc.error)throw proc.error;
 if(proc.status!==0)throw Error("Local vision failed: "+proc.stderr.trim().slice(-600));
 return JSON.parse(proc.stdout);
}
async function normalized(buffer){
 return sharp(buffer,{limitInputPixels:40000000,failOn:"warning"}).rotate().resize(1280,1280,
  {fit:"inside",withoutEnlargement:true}).toColourspace("srgb").removeAlpha().png().toBuffer();
}
export function localVision(exe,script,mode){
 if(!["auto","required","off"].includes(mode))throw Error("Unknown vision mode");
 if(mode==="off")return null;
 const folder=process.env.RELAY_PHOTO_VISION_HOME;
 if(!folder&&mode==="auto")return null;
 if(!folder||!isAbsolute(folder))throw Error("Configure a trusted absolute RELAY_PHOTO_VISION_HOME before running vision.");
 const home=realpathSync(folder), root=dirname(exe);
 const python=readdirSync(root).filter(v=>/^\d+\.\d+$/.test(v)).sort().reverse()
  .map(v=>join(root,v,"python","bin",process.platform==="win32"?"python.exe":"python3")).find(p=>existsSync(p));
 if(!python)throw Error("Missing Blender Python for local vision");
 return {home,python,worker:join(dirname(script),"photo_vision.py")};
}

export async function inspectPhoto(config,out,features,source,other){
 if(digest(source)!==features.sha256||other&&digest(other)!==features.inputs?.alternate)
  throw Error("Reference changed before vision");
 const request={objects:features.objects,source:features.sha256,secondary:other?digest(other):null};
 const data=run(config,"analyze",out,request,[await normalized(source),other?await normalized(other):Buffer.alloc(0)]);
 data.maps=Object.fromEntries(["labels.png","primary-depth.png",...(other?["alternate-depth.png"]:[])]
  .map(file=>[file,digest(read(join(out,file)))]));
 save(join(out,"vision.json"),data);
 return data;
}

export function estimatePose(config,folder,stereo,hits,bounds,primary){
 if(!stereo?.accepted)return {accepted:false,reason:stereo?.reason||"No verified stereo pair"};
 return run(config,"pose",folder,{pairs:stereo.pairs,xyz:hits,otherAspect:stereo.otherAspect,
  bounds,relative:stereo.relative,primary});
}

export function cues(vision){
 const near=new Map(vision.objectDepth.map(item=>[item.id,item.inverse]));
 const segments=vision.segments.filter(s=>s.accepted).map(s=>({id:s.id,box:s.box,confidence:s.confidence,
  outline:s.contour.filter((_,i)=>!(i%Math.ceil(s.contour.length/8))),near:near.get(s.id)}));
 return {segments,lines:vision.lines.slice(0,20),perspective:vision.perspective??null,
   inverseDepth:vision.objectDepth.map(({id,inverse,spread})=>[id,inverse,spread]),
   stereo:vision.stereo?.accepted?vision.stereo.pairs.length:0};
}
