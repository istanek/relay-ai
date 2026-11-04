import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import electron from "electron";
import { _electron } from "playwright";
import '../tests/register.mjs';
import { launchFolder } from '../tests/helpers.mjs';

// Real hidden Electron browser and trusted webContents input. No model, mocked
// bridge, app profile, OS pointer input or production server is involved.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "tests/.tmp", `native-browser-geometry-${Date.now()}`);
const workspace = join(output, "workspace"), profile = join(output, "profile");
mkdirSync(workspace, { recursive: true }); mkdirSync(profile);
writeFileSync(join(workspace, "geometry.html"), `<!doctype html><meta charset="utf-8"><title>Geometry checks</title>
<style>
body{margin:20px;font:16px sans-serif}button{padding:10px;margin:4px}#drawer{position:fixed;right:0;top:0;width:300px;height:100vh;background:#def;transform:translateX(100%);transition:transform .2s;z-index:5}#drawer.open{transform:none}
#pane{position:fixed;left:20px;top:190px;width:280px;height:170px;overflow:auto;background:#def}#pane>div{height:800px;display:flex;align-items:flex-end}
#below{margin-top:1700px}#transformed{transform:translateZ(0);height:300px;margin-top:900px;background:#eee}#fixedChild{position:fixed;top:60px;left:20px}
#cover{display:none;position:absolute;inset:0;background:#888;z-index:2}#coveredBox{position:relative;display:inline-block}#results{position:fixed;left:330px;top:200px;background:white;z-index:10}
</style>
<button id="open">Open cart</button><button id="conceal">Hide test button</button><button id="inert">Make region inert</button><button id="coverIt">Cover test button</button>
<div><span id="hiddenRegion"><button data-count="hidden">Hidden target</button></span><span id="inertRegion"><button data-count="inert">Inert target</button></span><span id="coveredBox"><button data-count="covered">Covered target</button><span id="cover">Overlay</span></span></div>
<aside id="drawer" role="dialog" aria-label="Shopping cart"><button id="close">Close cart</button><button data-count="cart">Increase cart quantity</button></aside>
<div id="pane"><div><button data-count="nested">Nested scroll target</button></div></div>
<div id="below"><button data-count="below">Below fold target</button></div>
<div id="transformed"><button id="fixedChild" data-count="transformed">Fixed in transformed ancestor</button></div>
<pre id="results">cart=0 hidden=0 inert=0 covered=0 nested=0 below=0 transformed=0</pre>
<script>
const counts={cart:0,hidden:0,inert:0,covered:0,nested:0,below:0,transformed:0};
document.querySelectorAll('[data-count]').forEach(b=>b.addEventListener('click',()=>{counts[b.dataset.count]++;results.textContent=Object.entries(counts).map(([k,v])=>k+'='+v).join(' ')}));
document.getElementById('open').onclick=()=>drawer.classList.add('open');
document.getElementById('close').onclick=()=>drawer.classList.remove('open');
conceal.onclick=()=>hiddenRegion.style.visibility='hidden';inert.onclick=()=>inertRegion.inert=true;coverIt.onclick=()=>cover.style.display='block';
</script>`);
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.browser=(await import(${JSON.stringify(pathToFileURL(join(root, "electron/browser-sessions.js")).href)})).installAgentBrowser();});`);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath: electron, args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
const proof = { actualElectron: true, cases: [], calls: [] };
const act = async (action, args = {}) => {
  const result = await app.evaluate(async (_, request) => {
    const until = Date.now() + 10000;
    while (!globalThis.browser && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
    if (!globalThis.browser) throw new Error("Native browser did not start");
    return globalThis.browser.act(request);
  }, { session: "geometry", action, ...args });
  proof.calls.push({ action, ...args, result });
  return result;
};
const find = (result, name) => {
  const item = result.page?.elements.find(element => element.name === name);
  assert.ok(item, `Missing native snapshot control: ${name}`);
  return item.ref;
};
const click = async ref => { const result = await act("click", { ref }); assert.equal(result.error, undefined); return result; };
try {
  let result = await act("open", { url: pathToFileURL(join(workspace, "geometry.html")).href, root: workspace });
  assert.equal(result.error, undefined);
  assert.equal(result.page.elements.some(el => el.name === "Increase cart quantity"), false, "closed fixed drawer controls are absent");
  const opener = find(result, "Open cart"), hidden = find(result, "Hidden target"), inert = find(result, "Inert target"), covered = find(result, "Covered target");
  const hide = find(result, "Hide test button"), makeInert = find(result, "Make region inert"), cover = find(result, "Cover test button");
  const below = find(result, "Below fold target"), nested = find(result, "Nested scroll target"), transformed = find(result, "Fixed in transformed ancestor");
  await click(opener); result = await act("wait", { ms: 250 });
  const quantity = find(result, "Increase cart quantity"), closer = find(result, "Close cart");
  result = await click(quantity); assert.match(result.page.text, /cart=1/);
  await click(closer); await act("wait", { ms: 250 });
  for (const action of ["click", "scroll"]) {
    result = await act(action, { ref: quantity });
    assert.match(result.error, /fixed-position panel.*Page scrolling cannot reveal it.*Open the panel/);
  }
  result = await act("snapshot"); assert.match(result.page.text, /cart=1/);
  assert.equal(result.page.elements.some(el => el.ref === quantity), false);
  await click(opener); await act("wait", { ms: 250 });
  result = await click(quantity); assert.match(result.page.text, /cart=2/);
  proof.cases.push("Closed translated drawer excluded; connected ref refuses click and scroll; opening restores same ref");
  await click(closer); await act("wait", { ms: 250 });
  await click(hide); result = await act("click", { ref: hidden }); assert.match(result.error, /hidden or inert/);
  await click(makeInert); result = await act("click", { ref: inert }); assert.match(result.error, /hidden or inert/);
  await click(cover); result = await act("click", { ref: covered }); assert.match(result.error, /covered by/);
  result = await act("snapshot"); assert.match(result.page.text, /hidden=0 inert=0 covered=0/);
  proof.cases.push("Hidden, inert and covered targets refuse without activating their handlers");
  result = await act("scroll", { ref: nested }); assert.equal(result.error, undefined);
  result = await click(nested); assert.match(result.page.text, /nested=1/);
  proof.cases.push("Visible fixed scroll pane reveals and clicks nested offscreen control");
  result = await act("scroll", { ref: below }); assert.equal(result.error, undefined); assert.ok(result.page.scroll.y > 0);
  result = await click(below); assert.match(result.page.text, /below=1/);
  proof.cases.push("Ordinary below-fold scroll and click remain functional");
  result = await click(transformed); assert.match(result.page.text, /transformed=1/);
  proof.cases.push("Fixed child of transformed ancestor remains scrollable and clickable");
  const screenshot = await act("screenshot");
  if (screenshot.png) writeFileSync(join(output, "geometry.png"), Buffer.from(screenshot.png));
  proof.consoleErrors = proof.calls.flatMap(call => call.result.console ?? []).filter(entry => entry.level === "error");
  assert.equal(proof.consoleErrors.length, 0);
  proof.passed = true;
} finally {
  await app.evaluate(async () => globalThis.browser?.closeAll());
  await app.close();
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, (key, value) => key === "png" ? undefined : value, 2));
  console.log(JSON.stringify({ proof: join(output, "proof.json"), passed: proof.passed === true, cases: proof.cases }));
}
