import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { fakeProvider, tempWorkspace } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, server, base, page, env, log = "";
const errors = [];
const provider = await fakeProvider((_body, response, _n, request) => {
  assert.equal(request.method, "GET", "This check must not run inference");
  response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
}, { metadata: true });
async function freePort() {
  const probe = createServer(); await new Promise(resolve => probe.listen(0,"127.0.0.1",resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); return port;
}
try {
  const port = await freePort(), llamaPort = await freePort(); env = { ...process.env };
  base = `http://127.0.0.1:${port}`;
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, { NODE_ENV:"production", HOSTNAME:"127.0.0.1", PORT:String(port), SPARK_CHAT_DB:join(temp.path,"test.db"),
    SPARK_CHAT_CONFIG_FILE:join(temp.path,"config.env"), SPARK_AGENT_HOME:join(temp.path,"agent"), AGENT_WORKSPACE:temp.path,
    OLLAMA_LAN_DISCOVERY:"false", TYPESAFE_ENABLED:"false", AGENT_AUTO_LEARN:"false", LLM_ENDPOINTS:"test", LLM_TEST_URL:provider.url,
    LLM_TEST_TYPE:"openai", LLM_TEST_LABEL:"Fixture provider", LLM_MODEL:"test-model", LLAMA_MODEL_DIRS:join(temp.path,"no-external-models"),
    LLAMA_PORT:String(llamaPort), LLAMA_SERVER_EXE:process.execPath });
  mkdirSync(join(env.SPARK_AGENT_HOME,"models"),{recursive:true});
  writeFileSync(join(env.SPARK_AGENT_HOME,"models/local-fixture.gguf"),"GGUF fixture");
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath,["--import",pathToFileURL(join(root,"tests/fixtures/local-model-runtime.mjs")).href,
    join(root,process.env.SPARK_BUILD_DIR || ".next-preview","standalone/server.js")],{cwd:temp.path,env,windowsHide:true,stdio:["ignore","pipe","pipe"]});
  server.stdout.on("data",bytes => log += bytes); server.stderr.on("data",bytes => log += bytes);
  let ready = false;
  for (let i=0;i<150;i++) { if(server.exitCode !== null) throw new Error(log); try { if((await sessionFetch(env, base)).ok) { ready=true; break; } } catch {} await new Promise(resolve=>setTimeout(resolve,100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({executablePath:join(root,"node_modules/electron/dist/electron.exe"),args:[join(root,"scripts/ui-shell.cjs")],
    env:{...env,SPARK_UI_URL:base,SPARK_UI_PROFILE:join(temp.path,"profile")}});
  page = await app.firstWindow(); page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(30000);
  await page.route("**/api/model-recommendations*", route => route.fulfill({ status: 503, json: { error: "Catalog disabled in this isolated runtime test." } }));
  // The fixture window remains hidden; exercise the same polling as a visible app.
  await page.addInitScript(() => Object.defineProperty(document,"hidden",{get:()=>false}));
  await page.reload();
  page.on("pageerror",error=>errors.push(error.message)); await page.emulateMedia({reducedMotion:"reduce"});
  await page.waitForFunction(()=>document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:/Fixture provider/}).click();
  await page.getByLabel("Name",{exact:true}).fill("Kept draft");
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.getByRole("button",{name:"Load",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector(".sp-model-current strong")?.textContent === "local-fixture");
  const loaded = await (await sessionFetch(env, base+"/api/local-models")).json();
  assert.equal(loaded.server.model,"local-fixture"); assert.equal(loaded.server.ours,true);
  await page.getByRole("button",{name:"Model",exact:true}).click();
  await page.getByLabel("Search models",{exact:true}).fill("local-fixture");
  await page.getByRole("option",{name:"local-fixture",exact:true}).waitFor();
  assert.equal(await page.getByRole("option",{name:"local-fixture",exact:true}).isEnabled(),true);
  const output = join(root,"tests/.tmp/ui-local-model-connection"); mkdirSync(output,{recursive:true});
  await app.evaluate(async ({BrowserWindow})=>{await BrowserWindow.getAllWindows()[0].webContents.capturePage();});
  await page.waitForTimeout(250);
  const png = await app.evaluate(async ({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output,"loaded-local-model.png"),Buffer.from(png,"base64"));
  await page.getByRole("option",{name:"local-fixture",exact:true}).click();
  await page.getByRole("button",{name:"Connections",exact:true}).click();
  assert.equal(await page.getByLabel("Name",{exact:true}).inputValue(),"Kept draft");
  await page.getByRole("button",{name:/Local · llama.cpp/}).waitFor();
  const saved = page.waitForResponse(response=>response.url().endsWith("/api/agent-settings") && response.request().method()==="POST");
  await page.getByRole("button",{name:"Save settings",exact:true}).click();
  const savedResponse = await saved; assert.equal(savedResponse.status(),200);
  const settings = await savedResponse.json();
  assert.equal(settings.connections.endpoints.length,2);
  assert.equal(settings.connections.endpoints.find(endpoint=>endpoint.id==="test").label,"Kept draft");
  assert.equal(settings.connections.endpoints.find(endpoint=>endpoint.id==="local_llama").baseUrl,loaded.server.baseUrl);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector(".sp-model-current strong")?.textContent === "local-fixture");
  const catalog = await (await sessionFetch(env, base+"/api/models")).json();
  assert.deepEqual(catalog.endpoints.find(endpoint=>endpoint.id==="local_llama").models,["local-fixture"]);
  assert.deepEqual(catalog.savedChoice,{endpoint:"local_llama",model:"local-fixture"});
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.locator(".sp-local-status").filter({hasText:"Serving local-fixture"}).waitFor();
  process.kill(loaded.server.pid);
  await page.waitForFunction(()=>document.querySelector(".sp-model-current small")?.textContent.includes("unavailable"));
  await page.locator(".sp-modal-warn[role=alert]").filter({hasText:/local-fixture|llama-server/}).waitFor();
  assert.ok(!(await page.locator(".sp-local-status").innerText()).includes("Serving"));
  await page.reload();
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.locator(".sp-modal-warn[role=alert]").filter({hasText:/local-fixture|llama-server/}).waitFor();

  // A startup load belongs to the runtime; it must not replace a cloud choice.
  await page.getByRole("button",{name:"Model",exact:true}).click();
  await page.getByLabel("Search models",{exact:true}).fill("test-model");
  const chosen = page.waitForResponse(response=>response.url().endsWith("/api/bots") && response.request().method()==="POST");
  await page.getByRole("option",{name:"test-model",exact:true}).click();
  await chosen;
  let mockLoading = true, statusRequests = 0, catalogRequests = 0;
  page.on("request",request=>{if(new URL(request.url()).pathname==="/api/models") catalogRequests++;});
  await page.route(/\/api\/local-models(?:\?.*)?$/,async route=>{
    if(route.request().method()!=="GET") return route.continue();
    if(new URL(route.request().url()).searchParams.get("status")==="1") statusRequests++;
    await route.fulfill({json:{models:loaded.models.map(model=>({...model,loaded:!mockLoading})),
      server:{...loaded.server,running:!mockLoading,ours:true,loading:mockLoading?"local-fixture":null,restoring:mockLoading,error:null}}});
  });
  await page.reload();
  await page.waitForFunction(()=>document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.locator(".sp-local-status").filter({hasText:"Restoring local-fixture"}).waitFor();
  assert.equal(await page.getByRole("button",{name:"Loading…",exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole("button",{name:"Stop",exact:true}).isEnabled(),true);
  await page.getByRole("button",{name:"Model",exact:true}).click();
  await page.getByRole("group",{name:"Local · llama.cpp",exact:true}).getByText("Loading…",{exact:true}).waitFor();
  await page.getByLabel("Search models",{exact:true}).press("Escape");
  mockLoading = false;
  await page.locator(".sp-local-status").filter({hasText:"Serving local-fixture"}).waitFor();
  assert.equal(await page.locator(".sp-model-current strong").innerText(),"test-model");
  assert.ok(statusRequests>=2,"background restore is polled until ready");
  assert.ok(catalogRequests<=3,"runtime polling must not scan all providers on every tick");
  assert.deepEqual(errors,[]);
  const architecture = await app.evaluate(() => process.arch);
  console.log(`PASS: ${architecture} Electron; isolated GGUF load and picker selection, saved connection/draft, late runtime exit detected by polling, durable error after reopening, loading state/buttons, startup restoration preserves cloud choice, bounded catalog refresh. No live inference or model downloads.`);
} catch(error) { console.error(log.slice(-2000)); if(page) console.error((await page.locator("body").innerText()).slice(-3500)); throw error; }
finally {
  if(base) await sessionFetch(env, base+"/api/local-models",{method:"DELETE",signal:AbortSignal.timeout(5000)}).catch(()=>{});
  if(app) await app.close();
  if(server && server.exitCode===null) {const exited=once(server,"exit");server.kill();await exited;}
  await provider.close(); temp.cleanup();
}
