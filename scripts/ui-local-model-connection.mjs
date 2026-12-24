import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { ggufModel, qwen3next } from "../tests/ggufFixture.mjs";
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
    LLAMA_PORT:String(llamaPort), LLAMA_SERVER_EXE:process.execPath,
    // The owner's situation: an old LLAMA_MAX_CTX decides the launch window until the connection holds one.
    LLM_CONTEXT_TOKENS:"131072", LLAMA_MAX_CTX:"65536" });
  mkdirSync(join(env.SPARK_AGENT_HOME,"models"),{recursive:true});
  // Qwen3-Coder-Next's layout (a hybrid): the launch asks for prompt checkpoints and the window rows count their memory.
  writeFileSync(join(env.SPARK_AGENT_HOME,"models/local-fixture.gguf"),ggufModel(qwen3next()));
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath,["--import",pathToFileURL(join(root,"tests/fixtures/local-model-runtime.mjs")).href,
    join(root,buildDirectory(root, ".next-preview"),"standalone/server.js")],{cwd:temp.path,env,windowsHide:true,stdio:["ignore","pipe","pipe"]});
  server.stdout.on("data",bytes => log += bytes); server.stderr.on("data",bytes => log += bytes);
  let ready = false;
  for (let i=0;i<150;i++) { if(server.exitCode !== null) throw new Error(log); try { if((await sessionFetch(env, base)).ok) { ready=true; break; } } catch {} await new Promise(resolve=>setTimeout(resolve,100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({executablePath:join(root,"node_modules/electron/dist/electron.exe"),args:[join(root,"scripts/ui-shell.cjs")],
    cwd:launchFolder(join(temp.path,"profile")),env:{...env,SPARK_UI_URL:base,SPARK_UI_PROFILE:join(temp.path,"profile")}});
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
  // The running card reads the model's measured speed through the real route: nothing has run on it yet.
  await page.getByRole("region",{name:"Running model",exact:true}).getByText("Speed is measured from the first chat",{exact:true}).waitFor();
  assert.deepEqual([loaded.server.launchedContext,loaded.server.contextTokens,loaded.server.slots],[65536,65536,4],"LLAMA_MAX_CTX set the first launch");
  // The mock build lists both checkpoint flags (tests/fixtures/local-model-runtime.mjs): spacing 1,024, at most 8 per slot.
  const launchFacts = (await (await sessionFetch(env, base+"/api/local-models?window=1")).json()).window;
  assert.deepEqual([launchFacts.kind,launchFacts.checkpointMinStep,launchFacts.ctxCheckpoints,launchFacts.checkpointBytes],["hybrid",1024,8,79036416],JSON.stringify(launchFacts));
  const shots = join(root,"tests/.tmp/ui-local-model-connection"); mkdirSync(shots,{recursive:true});
  // The model picker belongs to chat. While editing settings, move through the section navigation.
  assert.equal(await page.getByRole("button",{name:"Model",exact:true}).isVisible(),false);
  const done = () => page.getByRole("button",{name:"Done",exact:true}).click();
  await page.getByRole("navigation",{name:"Settings sections"}).getByRole("button",{name:/^Connections\b/}).click();
  assert.equal(await page.getByLabel("Name",{exact:true}).inputValue(),"Kept draft");
  // The menu shortcut opens the same section once the draft has been saved.
  const manageLocal = () => page.getByRole("group",{name:"Local · llama.cpp",exact:true}).getByRole("button",{name:"Manage local models",exact:true});
  // The menu that held focus closes: focus moves into Settings, as when Settings opens, never to the page.
  const focusInSettings = async what => {
    await page.waitForFunction(()=>document.activeElement?.closest(".sp-settings-view"),null,{timeout:5000}).catch(()=>{});
    assert.equal(await page.evaluate(()=>document.activeElement===document.body?"body":document.activeElement?.closest(".sp-settings-view")?"settings":document.activeElement?.tagName),"settings",what);
  };
  await page.getByRole("navigation",{name:"Settings sections"}).getByRole("button",{name:"Local models",exact:true}).click();
  await page.getByRole("heading",{name:"Local models",level:2}).waitFor();
  await focusInSettings("Focus stays within Settings while switching sections");
  assert.equal(await page.getByRole("tab",{name:/^Installed/}).getAttribute("aria-selected"),"true");
  await page.getByRole("navigation",{name:"Settings sections"}).getByRole("button",{name:/^Connections\b/}).click();
  assert.equal(await page.getByLabel("Name",{exact:true}).inputValue(),"Kept draft","Settings already open keeps its draft");
  await page.getByRole("button",{name:/Local · llama.cpp/}).waitFor();
  // The local connection's field is the server window: shown from LLAMA_MAX_CTX, with what limits the agent's window.
  const localCard = page.getByRole("region",{name:"Local · llama.cpp",exact:true});
  await localCard.getByRole("button",{name:/Local · llama.cpp/}).click();
  const windowField = localCard.getByRole("combobox",{name:"Server context window",exact:true});
  assert.equal(await windowField.inputValue(),"65536");
  await localCard.getByText(/comes from LLAMA_MAX_CTX in config\.env/).waitFor();
  const limits = localCard.getByRole("definition").first();
  await limits.filter({hasText:"65,536 tokens"}).waitFor();
  assert.match(await limits.innerText(),/limited by the Server context window/);
  const rows = await localCard.getByLabel("Local server window",{exact:true}).innerText();
  assert.match(rows,/Prompt checkpoints\s+every 1,024 tokens, at most 8 per slot · about 75 MiB each, 603 MiB per busy slot \(hybrid model\)/,rows);
  assert.match(rows,/Memory estimate\s+(about \d+\.\d GiB at 65,536 tokens, (within|above) the \d+\.\d GiB planning budget|not available for this model or runtime)/,rows);
  assert.match(rows,/Server reports\s+65,536 per slot · 4 slots share it/,rows);
  assert.doesNotMatch(rows,/up to about 0 tokens/);
  // The note says what the field then does: a change is saved at once, on the connection, and LLAMA_MAX_CTX becomes
  // its copy for older versions of the app, which start the model from it alone.
  await localCard.getByText("A change is saved as soon as you make it and applies when the model loads again (Reload in Local models).",{exact:false}).waitFor();
  await localCard.getByText("Changing the window, or Save settings, keeps it on this connection instead; LLAMA_MAX_CTX then copies it for older versions of the app.",{exact:false}).waitFor();
  await windowField.selectOption("131072");
  await localCard.getByText("Saved · used the next time a model loads",{exact:true}).waitFor();
  const windowConfig = readFileSync(env.SPARK_CHAT_CONFIG_FILE,"utf8");
  assert.match(windowConfig,/^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=131072$/m);
  assert.match(windowConfig,/^LLAMA_MAX_CTX=131072$/m,"the copy is written with the window, before any Save settings");
  assert.equal(await localCard.getByText(/comes from LLAMA_MAX_CTX/).count(),0,"the window is the connection's own now");
  await localCard.getByText("running with 65,536 until the model is loaded again",{exact:false}).waitFor();
  assert.match(await limits.innerText(),/65,536 tokens · limited by the running server/);
  await localCard.scrollIntoViewIfNeeded();
  await app.evaluate(async ({BrowserWindow})=>{await BrowserWindow.getAllWindows()[0].webContents.capturePage();});
  await page.waitForTimeout(250);
  writeFileSync(join(shots,"local-window.png"),Buffer.from(await app.evaluate(async ({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")),"base64"));
  const saved = page.waitForResponse(response=>response.url().endsWith("/api/agent-settings") && response.request().method()==="POST");
  await page.getByRole("button",{name:"Save settings",exact:true}).click();
  const savedResponse = await saved; assert.equal(savedResponse.status(),200);
  const settings = await savedResponse.json();
  assert.equal(settings.connections.endpoints.length,2);
  assert.equal(settings.connections.endpoints.find(endpoint=>endpoint.id==="test").label,"Kept draft");
  assert.equal(settings.connections.endpoints.find(endpoint=>endpoint.id==="local_llama").baseUrl,loaded.server.baseUrl);
  const savedConfig = readFileSync(env.SPARK_CHAT_CONFIG_FILE,"utf8");
  assert.match(savedConfig,/^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=131072$/m);
  assert.match(savedConfig,/^LLAMA_MAX_CTX=131072$/m,"a copy of the saved window, which an older version starts the model with");
  await done();
  await page.locator(".sp-model-current strong").filter({hasText:"local-fixture"}).waitFor();
  await page.getByRole("button",{name:"Model",exact:true}).click();
  await page.getByLabel("Search models",{exact:true}).fill("local-fixture");
  await page.getByRole("option",{name:"local-fixture",exact:true}).waitFor();
  assert.equal(await page.getByRole("option",{name:"local-fixture",exact:true}).isEnabled(),true);
  await app.evaluate(async ({BrowserWindow})=>{await BrowserWindow.getAllWindows()[0].webContents.capturePage();});
  await page.waitForTimeout(250);
  const png = await app.evaluate(async ({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(shots,"loaded-local-model.png"),Buffer.from(png,"base64"));
  const picked = page.waitForResponse(response=>response.url().endsWith("/api/bots") && response.request().method()==="POST");
  await page.getByRole("option",{name:"local-fixture",exact:true}).click();
  assert.equal((await picked).status(),200);
  await page.reload();
  await page.waitForFunction(()=>document.querySelector(".sp-model-current strong")?.textContent === "local-fixture");
  const catalog = await (await sessionFetch(env, base+"/api/models")).json();
  assert.deepEqual(catalog.endpoints.find(endpoint=>endpoint.id==="local_llama").models,["local-fixture"]);
  assert.deepEqual(catalog.savedChoice,{endpoint:"local_llama",model:"local-fixture"});
  // With Settings closed the same link opens it on Local models.
  await page.getByRole("button",{name:"Model",exact:true}).click(); await manageLocal().click();
  await page.getByRole("heading",{name:"Local models",level:2}).waitFor();
  await focusInSettings("Settings opened from the menu takes focus");
  await page.locator(".sp-local-status").filter({hasText:"Serving local-fixture"}).filter({hasText:"65,536-token window"}).waitFor();
  // Reload applies the saved window.
  await page.getByRole("button",{name:"Reload",exact:true}).click();
  await page.locator(".sp-local-status").filter({hasText:"131,072-token window"}).waitFor();
  const reloaded = await (await sessionFetch(env, base+"/api/local-models")).json();
  assert.deepEqual([reloaded.server.launchedContext,reloaded.server.contextTokens],[131072,131072]);
  // The window saves at once; Save settings right after a change waits for that save and sends the saved window, not the draft's older copy.
  await page.getByRole("navigation",{name:"Settings sections"}).getByRole("button",{name:/^Connections\b/}).click();
  // Make a global edit first so the footer can save while the independent window update is in flight.
  const testCard = page.getByRole("region",{name:"Kept draft",exact:true});
  await testCard.getByRole("button",{name:/Kept draft/}).click();
  await testCard.getByRole("textbox",{name:"Name",exact:true}).fill("Fixture provider");
  const savedCard = page.getByRole("region",{name:"Local · llama.cpp",exact:true});
  await savedCard.getByRole("button",{name:/Local · llama.cpp/}).click();
  let releaseWindow; const windowHeld = new Promise(resolve=>{releaseWindow=resolve;});
  await page.route("**/api/local-models/window",async route=>{if(route.request().method()==="POST") await windowHeld; await route.continue();});
  await savedCard.getByRole("combobox",{name:"Server context window",exact:true}).selectOption("65536");
  const racing = page.waitForResponse(response=>response.url().endsWith("/api/agent-settings") && response.request().method()==="POST");
  await page.getByRole("button",{name:"Save settings",exact:true}).click();
  await page.waitForTimeout(300); releaseWindow();
  const raced = await racing; assert.equal(raced.status(),200);
  assert.equal(raced.request().postDataJSON().connections.endpoints.find(endpoint=>endpoint.id==="local_llama").contextTokens,65536,"the saved window, not the draft's 131,072");
  const racedConfig = readFileSync(env.SPARK_CHAT_CONFIG_FILE,"utf8");
  assert.match(racedConfig,/^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=65536$/m); assert.match(racedConfig,/^LLAMA_MAX_CTX=65536$/m,"Save settings keeps the copy of the saved window");
  await page.unroute("**/api/local-models/window");
  await done();
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.locator(".sp-local-status").filter({hasText:"Serving local-fixture"}).waitFor();
  process.kill(reloaded.server.pid);
  await page.locator(".sp-modal-warn[role=alert]").filter({hasText:/local-fixture|llama-server/}).waitFor();
  assert.ok(!(await page.locator(".sp-local-status").innerText()).includes("Serving"));
  await done();
  await page.locator(".sp-model-current small").filter({hasText:"unavailable"}).waitFor();
  await page.reload();
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.locator(".sp-modal-warn[role=alert]").filter({hasText:/local-fixture|llama-server/}).waitFor();

  await done();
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
  await done();
  await page.getByRole("button",{name:"Model",exact:true}).click();
  await page.getByRole("group",{name:"Local · llama.cpp",exact:true}).getByText("Loading…",{exact:true}).waitFor();
  await page.getByLabel("Search models",{exact:true}).press("Escape");
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"Local models",exact:true}).click();
  await page.locator(".sp-local-status").filter({hasText:"Restoring local-fixture"}).waitFor();
  mockLoading = false;
  await page.locator(".sp-local-status").filter({hasText:"Serving local-fixture"}).waitFor();
  await done();
  assert.equal(await page.locator(".sp-model-current strong").innerText(),"test-model");
  assert.ok(statusRequests>=2,"background restore is polled until ready");
  assert.ok(catalogRequests<=3,"runtime polling must not scan all providers on every tick");

  // An empty chat on the local model says that the model loads, from the app's start until the model can be chosen. It
  // said "Connection unavailable" for all of that time (2026-12-25).
  let serverState = {running:true,loading:null,restoring:false}, listed = ["local-fixture"], statusDelay = 0, catalogDelay = 0;
  await page.unroute(/\/api\/local-models(?:\?.*)?$/);
  await page.route(/\/api\/local-models(?:\?.*)?$/,async route=>{
    if(route.request().method()!=="GET") return route.continue();
    const state = serverState; await new Promise(resolve=>setTimeout(resolve,statusDelay));
    await route.fulfill({json:{models:loaded.models,server:{...loaded.server,ours:true,error:null,...state}}});
  });
  await page.route(/\/api\/models(?:\?.*)?$/,async route=>{
    const models = listed, data = await (await sessionFetch(env,base+"/api/models")).json();
    await new Promise(resolve=>setTimeout(resolve,catalogDelay));
    await route.fulfill({json:{...data,endpoints:data.endpoints.map(endpoint=>endpoint.id!=="local_llama" ? endpoint
      : {...endpoint,models,error:models.length ? undefined : "fetch failed"})}});
  });
  await page.reload();
  await page.getByRole("button",{name:"Model",exact:true}).click();
  await page.getByLabel("Search models",{exact:true}).fill("local-fixture");
  const chosenLocal = page.waitForResponse(response=>response.url().endsWith("/api/bots") && response.request().method()==="POST");
  await page.getByRole("option",{name:"local-fixture",exact:true}).click(); await chosenLocal;
  const start = page.locator(".rs-start"), said = () => page.evaluate(()=>window.startSaid);
  await page.addInitScript(()=>{
    window.startSaid = [];
    new MutationObserver(()=>{
      const text = document.querySelector(".rs-start h1, .rs-start[role=status]")?.textContent;
      if(text && window.startSaid.at(-1)!==text) window.startSaid.push(text);
    }).observe(document,{childList:true,subtree:true,characterData:true});
  });
  // The app's start: the state of the server comes after the list of models, and the restore has not opened the file yet.
  serverState = {running:false,loading:null,restoring:true}; listed = []; statusDelay = 1200;
  await page.reload();
  await start.getByRole("heading",{name:"Your local model is loading",exact:true}).waitFor();
  assert.match(await start.innerText(),/The last model you used is starting on this computer/);
  assert.match(await page.locator(".sp-model-current small").first().innerText(),/loading…/);
  statusDelay = 0; serverState = {running:false,loading:"local-fixture",restoring:true};
  await start.getByText(/^local-fixture is starting on this computer/).waitFor();
  assert.equal(await start.getByRole("button",{name:"Try again",exact:true}).count(),0,"there is nothing to try again");
  assert.equal(await start.getByRole("button",{name:"Change model",exact:true}).isEnabled(),true);
  await page.getByRole("textbox",{name:"Message",exact:true}).fill("Written while the model loads");
  const shot = await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(join(root,"tests/.tmp/ui-artifacts"),{recursive:true});
  writeFileSync(join(root,"tests/.tmp/ui-artifacts/local-model-loading.png"),Buffer.from(shot,"base64"));
  // Ready: the list of models takes longer than the state of the server, and the chat keeps its message until it is here.
  catalogDelay = 1500; listed = ["local-fixture"]; serverState = {running:true,loading:null,restoring:false};
  await start.getByRole("heading",{name:"What would you like to prepare?",exact:true}).waitFor();
  assert.equal(await page.getByRole("textbox",{name:"Message",exact:true}).inputValue(),"Written while the model loads");
  assert.deepEqual(await said(),["Checking models…","Your local model is loading","What would you like to prepare?"]);
  // A server that starts nothing: the message about the connection stays as it was.
  catalogDelay = 0; listed = []; serverState = {running:false,loading:null,restoring:false};
  await page.reload();
  await start.getByRole("heading",{name:"Connection unavailable",exact:true}).waitFor();
  await start.getByRole("button",{name:"Try again",exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  const architecture = await app.evaluate(() => process.arch);
  console.log(`PASS: ${architecture} Electron, isolated GGUF load and picker selection, Local models focus from Settings and from the model menu,`
    + " saved connection and draft, immediate window save with its LLAMA_MAX_CTX copy and checkpoint rows, kept by a quick Save settings,"
    + " late runtime exit detected by polling, durable error after reopening, loading state and buttons,"
    + " startup restoration preserves cloud choice, bounded catalog refresh, an empty chat that says its local model loads."
    + " No live inference or model downloads.");
} catch(error) { console.error(log.slice(-2000)); if(page) console.error((await page.locator("body").innerText()).slice(-3500)); throw error; }
finally {
  if(base) await sessionFetch(env, base+"/api/local-models",{method:"DELETE",signal:AbortSignal.timeout(5000)}).catch(()=>{});
  if(app) await app.close();
  if(server && server.exitCode===null) {const exited=once(server,"exit");server.kill();await exited;}
  await provider.close(); temp.cleanup();
}
