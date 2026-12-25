import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { chooseWindowsAssets, assertNativePE, extractRuntimeZip, saveVerifiedRuntime, officialFetch, ensureLlamaRuntime, runtimeSupport, nativeRuntimeStatus } from "../lib/models/nativeRuntime.ts";
import { startModelDownload } from "../lib/models/modelLibrary.ts";
import { POST } from "../app/api/model-library/route.ts";
import { tempWorkspace } from "./helpers.mjs";
const initial = {...process.env}, cleanup=[];
afterEach(() => { closeDb(); delete globalThis.sparkNativeRuntime; for(const fn of cleanup.splice(0)) fn(); for(const key of Object.keys(process.env)) if(!(key in initial)) delete process.env[key]; Object.assign(process.env,initial); });
function setup() { const temp=tempWorkspace(); cleanup.push(()=>temp.cleanup()); process.env.SPARK_AGENT_HOME=join(temp.path,"agent"); process.env.SPARK_CHAT_DB=join(temp.path,"test.db"); return temp.path; }
function asset(name, tag="b123") { return {name,size:200,digest:`sha256:${"a".repeat(64)}`,browser_download_url:`https://github.com/ggml-org/llama.cpp/releases/download/${tag}/${name}`}; }
const release = {tag_name:"b123",prerelease:true,assets:[asset("llama-b123-bin-win-cpu-arm64.zip"),asset("llama-b123-bin-win-cuda-13.4-arm64.zip"),asset("cudart-llama-bin-win-cuda-13.4-arm64.zip"),asset("llama-b123-bin-win-cpu-x64.zip")]};
test("runtime selection uses native ARM64 plus matched CUDA libraries, never x64 emulation or silent CPU downgrade", () => {
  const cuda=chooseWindowsAssets([release],"arm64",13.04); assert.equal(cuda.backend,"cuda-13.4");assert.equal(cuda.assets.length,2);assert.ok(cuda.assets.every(a=>a.name.endsWith("-arm64.zip")));
  assert.equal(chooseWindowsAssets([release],"arm64",null).backend,"cpu");
  assert.throws(()=>chooseWindowsAssets([release],"arm64",12.08),/driver/);
  assert.throws(()=>chooseWindowsAssets([{...release,assets:release.assets.filter(a=>!a.name.startsWith("cudart"))}],"arm64",13.04),/driver/);
  assert.throws(()=>chooseWindowsAssets([{...release,assets:release.assets.map(a=>({...a,digest:""}))}],"arm64",null),/verified/);
  assert.throws(()=>chooseWindowsAssets([{...release,assets:release.assets.map(a=>({...a,browser_download_url:"https://evil.example/runtime.zip"}))}],"arm64",null),/verified/);
  assert.equal(runtimeSupport("llama","win32","arm64").automatic,true);
  assert.equal(runtimeSupport("vllm","win32","arm64").automatic,false);
  assert.equal(runtimeSupport("sglang","win32","arm64").automatic,false);
});
test("runtime archive verifies both byte count and published checksum before extraction", async () => {
  const root=setup(), bytes=Buffer.from("official-runtime"), digest=`sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  let received=0;await saveVerifiedRuntime(new Response(bytes),join(root,"ok.zip"),{size:bytes.length,digest},new AbortController().signal,n=>received+=n);assert.equal(received,bytes.length);
  assert.ok(readFileSync(join(root,"ok.zip")).equals(bytes));
  await assert.rejects(saveVerifiedRuntime(new Response(bytes),join(root,"bad.zip"),{size:bytes.length,digest:`sha256:${"f".repeat(64)}`},new AbortController().signal,()=>{}),/integrity/);
  await assert.rejects(saveVerifiedRuntime(new Response(bytes),join(root,"oversized.zip"),{size:2,digest},new AbortController().signal,()=>{}),/declared size/);
  await assert.rejects(saveVerifiedRuntime(new Response(bytes.subarray(0,2)),join(root,"short.zip"),{size:bytes.length,digest},new AbortController().signal,()=>{}),/integrity/);
  const aborted=new AbortController();aborted.abort();await assert.rejects(saveVerifiedRuntime(new Response(bytes),join(root,"abort.zip"),{size:bytes.length,digest},aborted.signal,()=>{}),/abort/i);
});
test("the download of the engine has no time limit of its own; only the caller's signal ends it", async () => {
  const fetched=globalThis.fetch,timeout=AbortSignal.timeout,limits=[],signals=[];
  try {
    AbortSignal.timeout=ms=>{limits.push(ms);return timeout.call(AbortSignal,ms);};
    globalThis.fetch=async(url,options)=>{signals.push(options.signal);return String(url).startsWith("https://github.com/")
      ? new Response(null,{status:302,headers:{location:"https://release-assets.githubusercontent.com/llama.zip"}}) : new Response("archive");};
    const caller=new AbortController();
    assert.equal(await (await officialFetch("https://github.com/ggml-org/llama.cpp/releases/download/b1/llama.zip",caller.signal)).text(),"archive");
    assert.deepEqual(limits,[]);assert.equal(signals.length,2);assert.ok(signals.every(signal=>!signal.aborted));
    caller.abort();assert.ok(signals.every(signal=>signal.aborted),"Cancel reaches the transfer");
  } finally { globalThis.fetch=fetched;AbortSignal.timeout=timeout; }
});
function crc32(bytes) { let crc=0xffffffff;for(const b of bytes) {crc^=b;for(let n=0;n<8;n++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0; }
function zip(entries) {
  const local=[],central=[];let offset=0;
  for(const {name,body="ok",attributes=0} of entries) {
    const n=Buffer.from(name),b=Buffer.from(body),h=Buffer.alloc(30),c=Buffer.alloc(46),crc=crc32(b);
    h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt32LE(crc,14);h.writeUInt32LE(b.length,18);h.writeUInt32LE(b.length,22);h.writeUInt16LE(n.length,26);local.push(h,n,b);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(0x314,4);c.writeUInt16LE(20,6);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(attributes>>>0,38);c.writeUInt32LE(offset,42);central.push(c,n);offset+=h.length+n.length+b.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,directory,end]);
}
test("native archive extraction confines paths and rejects links, collisions and device filenames", {skip:process.platform!=="win32"}, async () => {
  const root=setup(),signal=new AbortController().signal;
  const entries=[[{name:"bin/llama-server.exe"},{name:"bin/ggml.dll"}],[{name:"../escaped.exe"}],[{name:"C:/escaped.exe"}],[{name:"bin/NUL.dll"}],[{name:"link",attributes:0xa1ff0000}],[{name:"BIN/file.dll"},{name:"bin/FILE.dll"}]];
  for(let i=0;i<entries.length;i++) {const archive=join(root,`${i}.zip`),target=join(root,`stage-${i}`);mkdirSync(target);writeFileSync(archive,zip(entries[i]));if(i===0){await extractRuntimeZip(archive,target,signal);assert.equal(readFileSync(join(target,"bin/ggml.dll"),"utf8"),"ok");await assert.rejects(extractRuntimeZip(archive,target,signal),/collision/);}else await assert.rejects(extractRuntimeZip(archive,target,signal),/Unsafe|links|collision/);}
  assert.equal(existsSync(join(root,"escaped.exe")),false);
});
test("PE validation rejects x64 binaries on ARM64 before running them", () => {
  const root=setup(),path=join(root,"llama-server.exe"),bytes=Buffer.alloc(160);bytes.write("MZ");bytes.writeUInt32LE(80,60);bytes.writeUInt32LE(0x4550,80);bytes.writeUInt16LE(0xaa64,84);writeFileSync(path,bytes);assertNativePE(path,"arm64");assert.throws(()=>assertNativePE(path,"x64"),/native/);
  bytes.writeUInt16LE(0x8664,84);writeFileSync(path,bytes);assert.throws(()=>assertNativePE(path,"arm64"),/native/);
});
test("existing runtimes are reused and a waiting download can cancel independent setup", async () => {
  setup();setSetting("models.llamaExecutable",process.execPath);assert.equal(await ensureLlamaRuntime(),process.execPath);assert.equal(nativeRuntimeStatus().install.phase,"idle");
  let finish;globalThis.sparkNativeRuntime={state:{phase:"checking"},promise:new Promise(resolve=>{finish=resolve;})};const controller=new AbortController(),pending=ensureLlamaRuntime(controller.signal);controller.abort();await assert.rejects(pending,/cancelled/);finish(process.execPath);await new Promise(r=>setTimeout(r,0));
});
test("unsupported automatic setup is rejected before downloading model weights; routes require same-origin JSON", async () => {
  setup();await assert.rejects(startModelDownload("owner/model","a".repeat(40),"safetensors",undefined,{runtime:"vllm",autoSetup:true}),/Native Windows/);
  const result=await POST(new Request("http://localhost/api/model-library",{method:"POST",headers:{origin:"https://evil.example","content-type":"application/json"},body:JSON.stringify({action:"install-runtime"})}));assert.equal(result.status,403);assert.equal(nativeRuntimeStatus().install.phase,"idle");
});
