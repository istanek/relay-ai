import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { tempWorkspace, launchFolder } from "../tests/helpers.mjs";

// Render the actual interactive components against isolated in-browser API
// fixtures. No application server, user settings, model download or inference.
const root = dirname(dirname(fileURLToPath(import.meta.url))), require = createRequire(join(root, "package.json"));
const ts = require("typescript"), output = join(root, "tests/.tmp/ui-model-images"), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
mkdirSync(output, { recursive: true });
const css = readFileSync(join(root, "app/LocalModels.module.css"), "utf8");
const classes = Object.fromEntries([...css.matchAll(/\.([A-Za-z][A-Za-z0-9_-]*)/g)].map(match => [match[1], `fixture_${match[1]}`]));
const scopedCss = css.replace(/\.([A-Za-z][A-Za-z0-9_-]*)/g, (_match, name) => `.${classes[name]}`);
const modules = {};
for (const [name, file] of Object.entries({ react: "react/cjs/react.production.js", "react/jsx-runtime": "react/cjs/react-jsx-runtime.production.js", "react-dom": "react-dom/cjs/react-dom.production.js", "react-dom/client": "react-dom/cjs/react-dom-client.production.js", scheduler: "scheduler/cjs/scheduler.production.js" })) modules[name] = readFileSync(join(root, "node_modules", file), "utf8");
// 2026-11-13: the model library reports the step of its own save to the open Settings editor (586315a), so the
// components import lib/client/settingsDraft; the fixture bundles it with them. Nothing listens here.
// The redesigned library also registers pending token edits in SettingsDrafts. Render its real context without a provider.
// 2026-12-19: the shortlist asks lib/client/starterPick which model it marks; the fixture bundles it with the component.
// Recommendations are disabled here, so nothing is marked.
for (const [name, file] of Object.entries({
  "./LocalModels": "app/LocalModels.tsx", "./ModelLibrary": "app/ModelLibrary.tsx",
  "./ModelFitCheck": "app/ModelFitCheck.tsx", "./ModelRecommendations": "app/ModelRecommendations.tsx",
  "./SettingsDrafts": "app/SettingsDrafts.tsx", "@/lib/models/modelFiles": "lib/models/modelFiles.ts",
  "@/lib/models/modelCatalog": "lib/models/modelCatalog.ts", "@/lib/client/settingsDraft": "lib/client/settingsDraft.ts",
  "@/lib/client/starterPick": "lib/client/starterPick.ts"
})) modules[name] = ts.transpileModule(readFileSync(join(root, file), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }
}).outputText;
modules["./LocalModels.module.css"] = `exports.default=${JSON.stringify(classes)};`;
const appSource = `
const React=require('react'),{createRoot}=require('react-dom/client'),Support=require('./LocalModels').default,Library=require('./ModelLibrary').default;
const GiB=1024**3;
const support={status:'unprepared',canPrepare:true,reason:'A matching image component has not been prepared.'};
const baseModel={file:'C:/fixture/models/qwen/model-Q4.gguf',name:'Qwen fixture',bytes:4*GiB,architecture:'qwen',trainedContext:32768,loaded:true,server:'fixture',format:'gguf',availability:'loadable',imageSupport:support};
const fit={status:'fits',title:'Likely to fit in memory',reasons:['Fixture weights and component fit.'],suggestions:[],hardware:{checkedAt:1,platform:'win32',arch:'x64',cpu:'Fixture CPU',ramTotal:32*GiB,ramAvailable:24*GiB,diskFree:100*GiB,gpus:[],notes:[]},downloadBytes:4.5*GiB,weightBytes:4.5*GiB,contextTokens:32768,kvBytes:GiB,overheadBytes:GiB,estimatedBytes:6.5*GiB,memoryBudget:24*GiB,memoryLabel:'Fixture RAM',diskEnough:true,alternatives:[],imageComponent:{file:'mmproj-F16.gguf',bytes:.5*GiB}};
const manifest={repo:'fixture/qwen',revision:'a'.repeat(40),files:[{path:'model-Q4.gguf',bytes:4*GiB},{path:'mmproj-F16.gguf',bytes:.5*GiB},{path:'imatrix-F32.gguf',bytes:100},{path:'mtp-F16.gguf',bytes:200}]};
window.fixture={model:baseModel,disabled:false,live:false,jobs:[],calls:[],mode:'success',prepared:0,fit,manifest,jobNumber:0};
window.fetch=async(url,init={})=>{
 if(init.signal?.aborted) throw new DOMException('Aborted','AbortError');
 const f=window.fixture,body=init.body?JSON.parse(init.body):null;f.calls.push({url:String(url),body});
 if(String(url).startsWith('/api/model-recommendations'))return Response.json({error:'Recommendations disabled in this fixture.'},{status:503});
 if(String(url).startsWith('/api/model-library?'))return Response.json(f.manifest);
 if(String(url)!=='/api/model-library')throw new Error('Unexpected request '+url);
 if(!body)return Response.json({settings:{directory:'C:/fixture/models',llamaExecutable:'C:/fixture/llama-server.exe',runtimeInstalled:true,tokenConfigured:false,native:{platform:'win32',arch:'x64',automatic:true,install:{phase:'idle',message:'',total:0,downloaded:0}}},downloads:f.jobs,externalModels:[]});
 if(body.action==='check-fit'||body.action==='check-image-support')return Response.json({assessment:f.fit});
 if(body.action==='download')return Response.json({});
 if(body.action==='cancel'){f.jobs=f.jobs.map(j=>j.id===body.id?{...j,status:'cancelled',error:'Image preparation cancelled.'}:j);return Response.json({cancelled:true});}
 if(body.action==='prepare-image-support'){
   if(f.mode==='error')return Response.json({error:'The pinned repository has no matching image component.'},{status:400});
   if(f.mode==='risk'&&!body.acknowledgeRisk)return Response.json({error:'Review the memory warning.',assessment:{...f.fit,status:'not-recommended',title:'Memory warning',reasons:['Fixture insufficient memory.']}},{status:409});
   if(f.mode==='disk')return Response.json({error:'More free disk space is required.',assessment:{...f.fit,status:'not-recommended',diskEnough:false,title:'Not enough disk space',reasons:['Fixture insufficient disk space.']}},{status:409});
   const job={id:'job-'+(++f.jobNumber),repo:'fixture/qwen',kind:'image-support',modelFile:f.model.file,status:'downloading',phase:'model',downloaded:.25*GiB,total:.5*GiB,file:'mmproj-F16.gguf',destination:'C:/fixture/models/qwen',error:'',created:Date.now()};f.jobs=[job];return Response.json({job});
 }
 throw new Error('Unexpected mutation '+body.action);
};
const root=createRoot(document.getElementById('root'));
window.renderFixture=()=>root.render(React.createElement(React.Fragment,null,
 React.createElement('h1',null,'Local image support'),
 React.createElement('ul',{className:'sp-local-list'},React.createElement('li',null,React.createElement('div',null,React.createElement('strong',null,window.fixture.model.name),React.createElement(Support,{model:window.fixture.model,disabled:window.fixture.disabled,supportsImages:window.fixture.live,onPrepared:()=>{window.fixture.prepared++;window.fixture.model={...window.fixture.model,imageSupport:{status:'prepared',canPrepare:false,projector:'mmproj-F16.gguf',bytes:.5*GiB}};window.renderFixture();}})))),
 React.createElement('div',{id:'library'},React.createElement(Library,{onDownloaded:()=>{},disabled:window.fixture.disabled}))));window.renderFixture();`;
const registry = Object.entries(modules).map(([name, code]) => `${JSON.stringify(name)}:function(require,module,exports){\n${code}\n}`).join(",\n");
const script = `(function(){const modules={${registry}},cache={};function require(id){if(cache[id])return cache[id].exports;if(!modules[id])throw new Error('Missing module '+id);const module=cache[id]={exports:{}};modules[id](require,module,module.exports);return module.exports;} ${appSource}})();`;
const globalCss = ["globals.css", "spark.css", "interface.css", "localModels.css", "tasks.css", "bots.css", "relay.css", "settingsDesign.css"]
  .map(file => readFileSync(join(root, "app", file), "utf8")).join("\n");
writeFileSync(join(output, "fixture.html"), `<!doctype html><html><head><meta charset="utf-8"><style>${globalCss}\n${scopedCss}\nbody{padding:20px}#root{max-width:920px;margin:auto}h1{font-size:22px}#library{margin-top:24px}.sp-local-list{overflow:visible}@media(max-width:600px){body{padding:12px}}</style></head><body><div id="root"></div><script>${script.replace(/<\/script/gi, "<\\/script")}</script></body></html>`);
let app;
try {
  const env = { ...process.env, SPARK_UI_PROFILE: join(temp.path, "profile"), SPARK_UI_URL: pathToFileURL(join(output, "fixture.html")).href };
  delete env.ELECTRON_RUN_AS_NODE; delete env.SPARK_HTTP_TOKEN; delete env.SPARK_HTTP_ORIGIN;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(env.SPARK_UI_PROFILE), env });
  const page = await app.firstWindow(), errors = []; page.on("pageerror", error => errors.push(error.message)); page.setDefaultTimeout(10000);
  const card = page.getByRole("group", { name: "Image support for Qwen fixture", exact: true }), prepare = card.getByRole("button", { name: "Prepare image support", exact: true });
  await card.getByText("Image support not checked", { exact: true }).waitFor();
  await page.evaluate(() => { fixture.disabled = true; renderFixture(); }); assert.ok(await prepare.isDisabled());
  await page.evaluate(() => { fixture.disabled = false; fixture.mode = "error"; renderFixture(); }); await prepare.click();
  await card.getByRole("alert").filter({ hasText: "no matching image component" }).waitFor(); assert.ok(await prepare.isEnabled());
  assert.equal(await page.evaluate(() => fixture.prepared), 0);
  await page.evaluate(() => { fixture.mode = "success"; }); await prepare.click();
  await card.getByText("Preparing image support", { exact: true }).waitFor();
  await card.getByRole("button", { name: "Cancel preparation", exact: true }).click();
  await card.getByRole("alert").filter({ hasText: "cancelled" }).waitFor(); assert.equal(await page.evaluate(() => fixture.prepared), 0);
  await page.evaluate(() => { fixture.mode = "disk"; }); await prepare.click();
  await card.getByText("Not enough disk space", { exact: true }).waitFor(); assert.ok(await prepare.isDisabled());
  assert.equal(await card.getByRole("checkbox").count(), 0);
  await card.getByRole("button", { name: "Check again", exact: true }).click(); await card.getByText("Likely to fit in memory", { exact: true }).waitFor();
  assert.ok(await prepare.isEnabled()); assert.equal(await page.evaluate(() => fixture.jobNumber), 1, "Rechecking does not start a transfer");
  await page.evaluate(() => { fixture.mode = "risk"; }); await prepare.click();
  await card.getByText("Memory warning", { exact: true }).waitFor(); assert.ok(await prepare.isDisabled());
  await card.getByRole("checkbox", { name: /Prepare anyway/ }).check(); await prepare.click();
  await card.getByText("Preparing image support", { exact: true }).waitFor();
  await page.evaluate(() => { fixture.jobs = fixture.jobs.map(job => ({ ...job, status: "completed", downloaded: job.total })); });
  await card.getByText(/Image component ready/).waitFor(); assert.equal(await card.getByText("Images enabled", { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => fixture.prepared), 1);
  await page.evaluate(() => { fixture.live = true; renderFixture(); }); await card.getByText(/^Images enabled/).waitFor();
  await page.evaluate(() => { fixture.live = false; fixture.model = { ...fixture.model, loaded: false, imageSupport: { status: "unavailable", canPrepare: false, reason: "Imported model; source pairing is unverified." } }; renderFixture(); });
  await card.getByText("Image support unavailable", { exact: true }).waitFor(); assert.equal(await prepare.count(), 0);
  await page.evaluate(() => { fixture.model = { ...fixture.model, imageSupport: { status: "invalid", canPrepare: false, reason: "Saved image component metadata is invalid." } }; renderFixture(); });
  await card.getByText("Image component needs attention", { exact: true }).waitFor(); assert.equal(await prepare.count(), 0);
  assert.equal(await card.getByText(/Image component saved/).count(), 0, "Old completion notice must not contradict invalid or missing component metadata");
  // Search is always visible in Get models; opening a repository is the in-place review step.
  await page.getByLabel("Search Hugging Face", { exact: true }).fill("fixture/qwen"); await page.getByRole("button", { name: "Open repo", exact: true }).click();
  const picker = page.getByLabel("GGUF file", { exact: true }); await picker.waitFor(); assert.deepEqual(await picker.locator("option").allTextContents(), ["Select a GGUF variant", "model-Q4.gguf · 4.0 GiB"]);
  await picker.selectOption("model-Q4.gguf"); const packageNote = page.getByRole("note", { name: "Image support in download", exact: true });
  await packageNote.getByText("Image component included", { exact: true }).waitFor(); await packageNote.getByText(/Total download: 4.5 GiB/).waitFor();
  const download = page.getByRole("button", { name: "Download & prepare", exact: true }); assert.ok(await download.isEnabled());
  await page.evaluate(() => { fixture.disabled = true; renderFixture(); }); assert.ok(await download.isDisabled());
  await page.evaluate(() => { fixture.disabled = false; renderFixture(); }); await download.click();
  assert.equal(await page.evaluate(() => fixture.calls.filter(call => call.body?.action === "download").length), 1);
  assert.ok(await page.evaluate(() => fixture.calls.every(call => call.url.startsWith("/api/model-library") || call.url.startsWith("/api/model-recommendations"))), "No load, reload, settings write, or inference request");
  for (const [label, width, height, theme] of [["wide", 1100, 850, "light"], ["narrow-dark", 380, 900, "dark"]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await packageNote.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: no horizontal overflow`);
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); }); await page.waitForTimeout(150);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")); writeFileSync(join(output, `${label}.png`), Buffer.from(png, "base64"));
    await page.evaluate(() => { fixture.model = { ...fixture.model, imageSupport: { status: "unprepared", canPrepare: true, reason: "A matching image component has not been prepared." } }; renderFixture(); });
    await card.getByText("Image support not checked", { exact: true }).waitFor(); await card.scrollIntoViewIfNeeded();
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); }); await page.waitForTimeout(150);
    const componentPng = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")); writeFileSync(join(output, `prepare-${label}.png`), Buffer.from(componentPng, "base64"));
  }
  await page.evaluate(() => { fixture.fit = { ...fixture.fit }; delete fixture.fit.imageComponent; });
  await page.getByRole("button", { name: "Refresh check", exact: true }).click();
  await packageNote.getByText("No image component selected", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS: actual image-support UI, prepare/cancel/failure/override, truthful live capability, helper filtering, inclusive download sizes, busy controls; no model or settings mutation.");
} finally { if (app) await app.close(); temp.cleanup(); }
