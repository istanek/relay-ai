// Read-only measurements on a RealityScan 2.2 diagnostic PLY. Pixels refer to an UN-CROPPED fragment.py preview.
const fs = require("node:fs");
const path = require("node:path");
const [folder, stem, sw, sh, ...args] = process.argv.slice(2);
const width = Number(sw), height = Number(sh);
const pixel = v => Number.isInteger(v) && v > 0 && v <= 32768;
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(folder || "") || !/^img\d+$/.test(stem || "") ||
    !pixel(width) || !pixel(height) || !args.length || args.length % 2 || args.length > 32) {
  throw Error("Usage: node landmarks.cjs MESH_DIR img0001 width height x1 y1 [x2 y2 ...] (up to 16 points)");
}
if (!fs.lstatSync(folder).isDirectory()) throw Error("Expected local mesh directory");
function read(name, max) {
  const file = path.join(folder, name), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > max) throw Error("Expected regular diagnostic file within size limit");
  return fs.readFileSync(file);
}
const camera = JSON.parse(read("cameras.json", 4*1024*1024)).find(c=>c.stem===stem);
if (!camera || !Array.isArray(camera.pose) || camera.pose.length!==15 || !camera.pose.every(Number.isFinite)) {
  throw Error("Unknown or invalid camera");
}
const [cx,cy,cz,f,w,h,...r] = camera.pose;
if (Math.min(w,h,f)<=0 || Math.abs(width*h-height*w)>Math.max(w,h)) throw Error("Check preview size and aspect ratio");
const focal = Math.max(width,height)*f;
const targets = [];
for (let i=0;i<args.length;i+=2) {
  const x = Number(args[i]), y = Number(args[i+1]);
  if (!(x>=0 && x<width && y>=0 && y<height)) throw Error("Pixel outside image");
  targets.push({x,y,depth:Infinity});
}
const ply = read("part.ply", 256*1024*1024);
const header = ply.subarray(0,2048).toString("ascii").match(/^ply\r?\nformat binary_little_endian 1\.0\r?\n(?:comment [^\n]*\n)*element vertex (\d+)\r?\nproperty float x\r?\nproperty float y\r?\nproperty float z\r?\nproperty float red\r?\nproperty float green\r?\nproperty float blue\r?\nelement face (\d+)\r?\nproperty list uchar int vertex_indices\r?\nend_header\r?\n/);
if (!header) throw Error("Unsupported PLY layout. Use the original color mesh from mesh.cjs.");
const count = Number(header[1]), faces = Number(header[2]);
let pos = header[0].length;
if (!count || !faces || pos+count*24+faces*13!==ply.length) throw Error("Invalid PLY size");
const u = new Float64Array(count), v = new Float64Array(count), iz = new Float64Array(count);
for (let i=0;i<count;i++,pos+=24) {
  const x=ply.readFloatLE(pos)-cx, y=ply.readFloatLE(pos+4)-cy, z=ply.readFloatLE(pos+8)-cz;
  const d=r[6]*x+r[7]*y+r[8]*z;
  if (d<=0 || !Number.isFinite(d)) continue;
  iz[i]=1/d;
  u[i]=width/2+focal*(r[0]*x+r[1]*y+r[2]*z)/d;
  v[i]=height/2+focal*(r[3]*x+r[4]*y+r[5]*z)/d;
}
// Accept only triangles fully in front of this camera. Interpolate reciprocal depth, retaining the nearest surface.
for (let i=0;i<faces;i++,pos+=13) {
  const a=ply.readUInt32LE(pos+1), b=ply.readUInt32LE(pos+5), c=ply.readUInt32LE(pos+9);
  if (ply[pos]!==3 || Math.max(a,b,c)>=count) throw Error("Invalid triangular face");
  if (!iz[a] || !iz[b] || !iz[c]) continue;
  const du=u[b]-u[a], dv=v[b]-v[a], eu=u[c]-u[a], ev=v[c]-v[a];
  const det=du*ev-dv*eu;
  if (!det) continue;
  for (const point of targets) {
    const dx=point.x-u[a], dy=point.y-v[a];
    const s=(dx*ev-dy*eu)/det, t=(du*dy-dv*dx)/det;
    if (s>=0 && t>=0 && s+t<=1) point.depth=Math.min(point.depth,1/((1-s-t)*iz[a]+s*iz[b]+t*iz[c]));
  }
}
const points = targets.map(({x,y,depth:d})=>{
  if (!Number.isFinite(d)) return null;
  const dx=(x-width/2)*d/focal, dy=(y-height/2)*d/focal;
  return [cx,cy,cz].map((p,i)=>p+r[i]*dx+r[3+i]*dy+r[6+i]*d);
});
const distance = (a,b) => a && b ? Math.hypot(...a.map((v,i)=>v-b[i])) : null;
console.log(JSON.stringify({camera:stem,units:"component-local, unscaled",points,
  distances:points.map(a=>points.map(b=>distance(a,b))),
  warning:"Null means no surface. Verify correspondences from another camera. Holes, sky and fused surfaces can yield misleading distances."}));
