import { ggufModel } from "./ggufFixture.mjs";
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, unlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { listOfflineModels, deleteOfflineModel } from "../lib/models/offlineModels.ts";
import { listLocalModels } from "../lib/models/localModels.ts";
import { isExternalModel } from "../lib/models/localModelVisibility.ts";
import { modelHome, hubManifest, startModelDownload, listDownloads, searchHubModels } from "../lib/models/modelLibrary.ts";
import { GET, POST as loadModel } from "../app/api/local-models/route.ts";
import { POST as libraryAction } from "../app/api/model-library/route.ts";
import { fakeProvider, tempWorkspace } from "./helpers.mjs";
import { llamaOnly } from "./llamaRuntime.mjs";
const initial={...process.env}, cleanups=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup();closeDb();delete globalThis.sparkChatLlama;delete globalThis.sparkModelDownloads;for(const key of Object.keys(process.env))if(!(key in initial))delete process.env[key];Object.assign(process.env,initial);});
async function setup() {
  const temp=tempWorkspace();cleanups.push(()=>{closeDb();temp.cleanup();});Object.assign(process.env,{SPARK_CHAT_DB:join(temp.path,"db.sqlite"),SPARK_AGENT_HOME:join(temp.path,"agent"),LLAMA_MODEL_DIRS:join(temp.path,"external"),NODE_ENV:"test"});
  const server=createServer((_q,r)=>{r.destroy();});await new Promise(r=>server.listen(0,"127.0.0.1",r));process.env.LLAMA_PORT=String(server.address().port);cleanups.push(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));return temp.path;
}
function snapshot(folder=join(modelHome(),"nvidia","example-NVFP4","a".repeat(12),"safetensors"),extras={}) {
  mkdirSync(folder,{recursive:true});const files=["config.json","model-00001-of-00002.safetensors","model-00002-of-00002.safetensors"];
  writeFileSync(join(folder,files[1]),"first shard");writeFileSync(join(folder,files[2]),"second shard");writeFileSync(join(folder,"config.json"),JSON.stringify({model_type:"qwen3_5_moe",quantization_config:{quant_method:"modelopt",quant_algo:"NVFP4"}}));
  writeFileSync(join(folder,"spark-model.json"),JSON.stringify({format:"safetensors",repo:"nvidia/example-NVFP4",revision:"a".repeat(40),files,...extras}));return folder;
}
const request=body=>new Request("http://localhost/api/model-library",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
// llamaOnly: on Linux GET and POST /api/local-models answer with the vLLM inventory, which lists no GGUF and loads Safetensors.
test("offline inventory lists a complete older Safetensors snapshot alongside GGUF, not shards or transfer journals",llamaOnly,async()=>{
  await setup();const folder=snapshot(),gguf=join(modelHome(),"small.gguf");writeFileSync(gguf,ggufModel());snapshot(join(modelHome(),".downloads","unfinished"));
  mkdirSync(join(modelHome(),".downloads"),{recursive:true});writeFileSync(join(modelHome(),".downloads","stale.json"),JSON.stringify({status:"completed",destination:"missing-folder"}));
  const models=listOfflineModels();assert.equal(models.length,2);const saved=models.find(m=>m.format==="safetensors");assert.equal(saved.file,folder);assert.equal(saved.name,"nvidia/example-NVFP4");assert.equal(saved.quantization,"NVFP4");assert.equal(saved.availability,"external-server");assert.equal(saved.deleteDirectory,folder);assert.match(saved.reason,/llama.cpp server loads GGUF only/);
  assert.equal(models.find(m=>m.format==="gguf").availability,"loadable");assert.equal((await(await GET()).json()).models.length,2);
  const load=await loadModel(request({file:folder}));assert.equal(load.status,409);assert.match((await load.json()).error,/Safetensors/);
  unlinkSync(join(folder,"model-00002-of-00002.safetensors"));assert.equal(listOfflineModels().find(m=>m.file===folder).availability,"incomplete");
});
test("snapshot inventory confines manifest paths and does not follow links",async()=>{
  const root=await setup(),outside=join(root,"outside");mkdirSync(outside);writeFileSync(join(outside,"secret.safetensors"),"outside");const folder=snapshot(undefined,{files:["model-00001-of-00002.safetensors","../../../../../outside/secret.safetensors"]});
  const saved=listOfflineModels()[0];assert.equal(saved.availability,"incomplete");assert.equal(saved.bytes,11);
  symlinkSync(outside,join(modelHome(),"linked"),process.platform==="win32"?"junction":"dir");assert.equal(listOfflineModels().length,1);
  assert.ok(existsSync(join(folder,"spark-model.json")));
});
test("delete removes one managed snapshot with all shards, preserves siblings and refuses external paths",async()=>{
  const root=await setup(),folder=snapshot(),sibling=snapshot(join(modelHome(),"other","snapshot"));const external=join(root,"external");mkdirSync(external);writeFileSync(join(external,"original.gguf"),ggufModel());
  await assert.rejects(deleteOfflineModel(join(external,"original.gguf")),/Only downloaded/);await assert.rejects(deleteOfflineModel(modelHome()),/Only downloaded/);
  const response=await libraryAction(request({action:"delete-model",file:folder}));assert.equal(response.status,200);assert.equal((await response.json()).deleted,true);assert.equal(existsSync(folder),false);assert.ok(existsSync(sibling));assert.ok(existsSync(join(external,"original.gguf")));
  assert.equal((await(await GET()).json()).models.some(m=>m.file===folder),false);
});
test("delete removes a junction inside a snapshot as a link and keeps the folder it points to",async()=>{
  // On Electron's Node 24.21 rmSync({recursive}) deletes through a junction; this delete must not, whichever rm it uses.
  const root=await setup(),folder=snapshot(),outside=join(root,"shared-weights");mkdirSync(outside);writeFileSync(join(outside,"keep.safetensors"),"shared");
  symlinkSync(outside,join(folder,"linked"),process.platform==="win32"?"junction":"dir");
  await deleteOfflineModel(folder);assert.equal(existsSync(folder),false);assert.equal(existsSync(join(outside,"keep.safetensors")),true);
});
test("deleting an imported GGUF preserves its original and active/foreign requests cannot delete models",async()=>{
  const root=await setup(),folder=join(modelHome(),"imported","sample"),original=join(root,"original.gguf");mkdirSync(folder,{recursive:true});writeFileSync(original,ggufModel());const file=join(folder,"model.gguf");writeFileSync(file,ggufModel());writeFileSync(join(folder,"spark-model.json"),JSON.stringify({importedFrom:[original]}));
  globalThis.sparkChatLlama={pid:process.pid,file,loading:null,error:null};await assert.rejects(deleteOfflineModel(file),/Stop the local/);delete globalThis.sparkChatLlama;
  const foreign=new Request(request({action:"delete-model",file}),{headers:{origin:"https://evil.example","content-type":"application/json"}});assert.equal((await libraryAction(foreign)).status,403);assert.ok(existsSync(file));
  const conversation=createConversation("guard"),entry=beginRun(conversation.id,root,"test","test-model");try {assert.equal((await libraryAction(request({action:"delete-model",file}))).status,400);}finally {finishRun(entry.run.id,"completed");entry.dispose();}
  await deleteOfflineModel(file);assert.equal(existsSync(folder),false);assert.equal(existsSync(original),true);
});
test("Hugging Face filters request GGUF and Safetensors explicitly, and complete Safetensors downloads enter inventory",async()=>{
  await setup();const revision="b".repeat(40);const files={"config.json":Buffer.from('{"model_type":"fixture"}'),"model.safetensors":Buffer.from("weights")};const filters=[];
  const server=await fakeProvider((_body,response,_n,req)=>{
    if(req.url.startsWith("/api/models?")){filters.push(new URL(req.url,"http://localhost").searchParams.get("filter"));return response.end(JSON.stringify([{id:"owner/model",downloads:1}]));}
    if(req.url.startsWith("/api/models/"))return response.end(JSON.stringify({sha:revision,siblings:Object.entries(files).map(([rfilename,b])=>({rfilename,size:b.length}))}));
    response.end(files[req.url.split("/").at(-1)]);
  },{metadata:true});cleanups.push(()=>server.close());process.env.SPARK_HF_TEST_URL=new URL(server.url).origin;
  await searchHubModels("test","gguf");await searchHubModels("test","safetensors");assert.deepEqual(filters,["gguf","safetensors"]);
  const manifest=await hubManifest("owner/model");assert.ok(!manifest.files.some(f=>f.path.endsWith(".gguf")));
  const job=await startModelDownload("owner/model",revision,"safetensors",undefined,{runtime:"vllm",autoSetup:false});for(let i=0;i<200&&listDownloads().find(j=>j.id===job.id)?.status==="downloading";i++)await new Promise(r=>setTimeout(r,10));
  const finished=listDownloads().find(j=>j.id===job.id);assert.equal(finished.status,"completed",finished.error);assert.equal(listOfflineModels()[0].requestedRuntime,"vllm");
});

test("deleting an imported copy hides the rediscovered original across restarts and supports restoring it", async () => {
  const root = await setup(), external = join(root, "external"), folder = join(modelHome(), "imported", "sample");
  mkdirSync(external, { recursive: true }); mkdirSync(folder, { recursive: true });
  const original = join(external, "model.gguf"), sibling = join(external, "other.gguf"), file = join(folder, "model.gguf");
  writeFileSync(original, ggufModel()); writeFileSync(sibling, ggufModel()); writeFileSync(file, ggufModel());
  writeFileSync(join(folder, "spark-model.json"), JSON.stringify({ importedFrom: [original] }));
  assert.equal(listLocalModels().some(model => model.file === original), false);
  await deleteOfflineModel(file);
  closeDb(); delete globalThis.sparkChatLlama;
  assert.deepEqual(listLocalModels().map(model => model.file), [sibling]);
  assert.equal(existsSync(original), true);
  assert.equal(listLocalModels({ includeHiddenExternal: true }).find(model => model.file === original).hidden, true);
  const restored = await libraryAction(request({ action: "show-model", file: original }));
  assert.equal(restored.status, 200);
  assert.equal(listLocalModels().find(model => model.file === original).external, true);
  assert.equal((await libraryAction(request({ action: "hide-model", file: original }))).status, 200);
  assert.equal(listLocalModels().some(model => model.file === original), false);
  assert.equal(existsSync(original), true);
  const managed = join(modelHome(), "managed.gguf"); writeFileSync(managed, ggufModel());
  assert.equal((await libraryAction(request({ action: "hide-model", file: managed }))).status, 400);
  assert.equal((await libraryAction(request({ action: "show-model", file: join(root, "unknown.gguf") }))).status, 400);
  assert.equal(isExternalModel(join(modelHome() + "-other", "model.gguf"), modelHome()), true);
  assert.equal(isExternalModel(managed, modelHome()), false);
});
