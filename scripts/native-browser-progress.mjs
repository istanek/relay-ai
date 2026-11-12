import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import { RunProgress } from '../lib/agent/runProgress.ts';
import { launchFolder } from '../tests/helpers.mjs';

// Production Chromium input/snapshots and production progress reducer. No model,
// mocked outcomes, user profile or OS mouse movement. Run with tests/register.mjs.
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const output=join(root,'tests/.tmp',`native-browser-progress-${Date.now()}`),workspace=join(output,'workspace'),profile=join(output,'profile');
mkdirSync(workspace,{recursive:true});mkdirSync(profile);
const file=join(workspace,'counter.html');
writeFileSync(file,`<!doctype html><title>Measured browser progress</title><style>body{font:20px sans-serif;height:3600px}header{position:fixed;background:white;top:0}button{padding:18px}</style><header><button id="increment">Increase quantity</button><p id="count">Quantity: 0</p></header><script>let quantity=0;increment.onclick=()=>count.textContent='Quantity: '+(quantity=Math.min(4,quantity+1));</script>`);
const launcher=join(output,'launch.cjs');
writeFileSync(launcher,`const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.browser=(await import(${JSON.stringify(pathToFileURL(join(root,'electron/browser-sessions.js')).href)})).installAgentBrowser();});`);
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
const app=await _electron.launch({executablePath:electron,args:[launcher],cwd:launchFolder(profile),env,timeout:30000});
const proof={actualElectron:true,measuredBy:'production RunProgress',passed:false,clicks:[],scrolls:[]};
const act=request=>app.evaluate(async(_,input)=>{
  while(!globalThis.browser)await new Promise(resolve=>setTimeout(resolve,10));
  return globalThis.browser.act(input);
},{session:'progress',...request});
// The real native page text, controls and position are projected as the tool's
// ordinary full snapshot; generated refs and session IDs remain metadata.
const observation=result=>({url:result.page.url,page:result.page.text,scroll:result.page.scroll,
  browserSession:{id:result.session},ms:result.ms});
try{
  let result=await act({action:'open',url:pathToFileURL(file).href,root:workspace});assert.equal(result.error,undefined);
  const tracker=new RunProgress();tracker.observe('browser',{action:'open'},observation(result),'done');
  const ref=result.page.elements.find(element=>element.name==='Increase quantity').ref,args={action:'click',ref};
  for(let count=1;count<=4;count++){
    result=await act(args);assert.equal(result.error,undefined);assert.match(result.page.text,new RegExp(`Quantity: ${count}`));
    const measured=tracker.observe('browser',args,observation(result),'done');assert.equal(measured.fresh,true);assert.equal(measured.stop,false);
    proof.clicks.push({count,measured});
  }
  let measured;
  for(let n=0;n<7;n++){
    result=await act(args);assert.equal(result.error,undefined);assert.match(result.page.text,/Quantity: 4/);
    measured=tracker.observe('browser',args,observation(result),'done');assert.equal(measured.fresh,false);proof.clicks.push({count:4,measured});
    if(measured.warning)tracker.correctionDelivered();
  }
  assert.equal(measured.stop,true);assert.equal(proof.clicks.filter(item=>item.measured.warning).length,1);
  const scrolling=new RunProgress();let atBoundary=false,moves=0;
  for(let n=0;n<20;n++){
    result=await act({action:'scroll',amount:800});assert.equal(result.error,undefined);
    measured=scrolling.observe('browser',{action:'scroll',amount:800},observation(result),'done');
    if(measured.warning)scrolling.correctionDelivered();
    proof.scrolls.push({position:result.page.scroll,measured});
    if(measured.fresh)moves++;else atBoundary=true;
    if(measured.stop)break;
  }
  assert.ok(moves>=3);assert.equal(atBoundary,true);assert.equal(measured.stop,true);
  assert.equal(proof.scrolls.filter(item=>item.measured.warning).length,1);proof.passed=true;
}finally{
  await app.evaluate(async()=>globalThis.browser?.closeAll());await app.close();
  writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({output,passed:proof.passed,clicks:proof.clicks.length,scrolls:proof.scrolls.length}));
}
