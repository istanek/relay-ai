import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fakeProvider, reply, tempWorkspace, buildDirectory, launchFolder } from './helpers.mjs';

// Same standalone route as exported Fixer, with a disposable encrypted connection and mock inference.
// Only an approved fixed Write-Output command can run. No real provider keys or user profile are read.
const root=resolve('.'), temp=tempWorkspace(), output=join(root,'tests/.tmp/ui-focused-fixer');
mkdirSync(output,{recursive:true});
const {_electron}=await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const key='fixture-only-fixer-key', password='fixture-only-fixer-password';
let app, server, page, phase='chat', commandCalls=0, serverLog='';
const errors=[];
const provider=await fakeProvider((body,response,_n,request)=>{
  if(request.method==='GET')return response.end(JSON.stringify({data:[{id:'fixture-model'}]}));
  assert.equal(request.headers.authorization,`Bearer ${key}`);
  if(!body.stream)return response.end(JSON.stringify({choices:[{message:{role:'assistant',content:'Fixer visual check'},finish_reason:'stop'}]}));
  if(phase==='command' && !commandCalls++)return reply(response,{calls:[{name:'run_command',args:{command:"Write-Output 'FIXER_DESIGN_OK'"}}]});
  if(phase==='command'){const result=body.messages.findLast(message=>message.role==='tool');assert.match(result?.content??'',/FIXER_DESIGN_OK/);assert.match(result.content,/"exitCode":0/);}
  return reply(response,{content:phase==='command'?'Approved command finished.':'**Diagnostics summary**\n\nThe fixture is ready.\n\n[Documentation](https://example.com)\n\n```text\nNo repair performed.\n```'});
},{metadata:true});
try {
  const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
  const base=`http://127.0.0.1:${port}`, token=randomBytes(32).toString('hex'), env={...process.env}, profile=join(temp.path,'profile');
  mkdirSync(profile);
  for(const name of Object.keys(env))if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name))delete env[name];
  Object.assign(env,{NODE_ENV:'production',HOSTNAME:'127.0.0.1',PORT:String(port),SPARK_PORTABLE_FIXER:'1',SPARK_CHAT_PROFILE:profile,
    SPARK_CHAT_DB:join(profile,'test.db'),SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),SPARK_AGENT_HOME:join(profile,'agent'),AGENT_WORKSPACE:temp.path,
    SPARK_HTTP_TOKEN:token,SPARK_HTTP_ORIGIN:base,TYPESAFE_ENABLED:'false',AGENT_AUTO_LEARN:'false',OLLAMA_LAN_DISCOVERY:'false'});
  const seed=`import {encryptPortableConnection} from ${JSON.stringify(pathToFileURL(join(root,'lib/integrations/portableConnection.ts')).href)};
    import {writeFileSync} from 'node:fs';
    const connection=${JSON.stringify({baseUrl:provider.url,model:'fixture-model',type:'openai',label:'Fixture provider'})};
    const vault=await encryptPortableConnection({...connection,apiKey:${JSON.stringify(key)}},${JSON.stringify(password)});
    writeFileSync(${JSON.stringify(join(profile,'portable.json'))},JSON.stringify({version:1,connection,requiresKey:true,vault}));`;
  execFileSync(process.execPath,['--experimental-strip-types','--import',pathToFileURL(join(root,'tests/register.mjs')).href,'--input-type=module','-e',seed],{env,cwd:temp.path,windowsHide:true,stdio:'pipe'});
  const build=buildDirectory(root,'.next-focused-fixer');
  server=spawn(process.execPath,[join(root,build,'standalone/server.js')],{env,cwd:temp.path,windowsHide:true,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',v=>serverLog+=v);server.stderr.on('data',v=>serverLog+=v);
  const api=async(path,init={})=>{const response=await fetch(base+path,{...init,headers:{'x-spark-desktop-session':token,origin:base,'content-type':'application/json',...init.headers}});assert.ok(response.ok,`${path}: ${response.status}`);return response.json();};
  let ready=false;
  for(let n=0;n<200;n++){if(server.exitCode!==null)throw new Error(serverLog);try{await api('/api/portable');ready=true;break;}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,'Standalone server ready');delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:join(root,'node_modules/electron/dist/electron.exe'),args:[join(root,'scripts/ui-shell.cjs')],cwd:launchFolder(join(temp.path,'electron')),env:{...env,SPARK_UI_URL:base+'/portable',SPARK_UI_PROFILE:join(temp.path,'electron')}});
  page=await app.firstWindow();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  const size=async(w,h)=>{await app.evaluate(({BrowserWindow},{w,h})=>BrowserWindow.getAllWindows()[0].setContentSize(w,h),{w,h});await page.waitForTimeout(150);};
  const capture=async name=>{await page.waitForTimeout(200);const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));writeFileSync(join(output,name+'.png'),Buffer.from(png,'base64'));};
  const settings=page.getByRole('dialog',{name:'Connection & access',exact:true});
  const open=async()=>{if(!await settings.isVisible())await page.getByRole('button',{name:'Settings',exact:true}).click();};
  const close=async()=>settings.getByRole('button',{name:'Close settings',exact:true}).click();
  // 2026-12-19: the redesigned dialog shows one step at a time (app/portable/PortableSettings.tsx:69): the saved
  // connection while it is locked, otherwise the form with Test connection, Allow repair commands and Save settings.
  // Other options in the footer (:303-304) lists the steps, each a button of a title and a description (:10-22), chosen
  // by its title as scripts/ui-portable-fixer.mjs does: "Manage saved key" has Lock connection (:207), "Connect
  // manually" is the form.
  const choose=async name=>{await settings.getByRole('button',{name:'Other options',exact:true}).click();await settings.getByRole('button',{name}).click();};
  const send=async text=>{await page.getByRole('textbox',{name:'Message',exact:true}).fill(text);await page.getByRole('button',{name:'Send message',exact:true}).click();};
  // 2026-12-19: the empty chat's heading follows the connection (app/portable/page.tsx:445): "Connect a model to start"
  // while the fixture's connection is locked, "What needs fixing?" once it is unlocked, where it is waited for below.
  await size(1000,760);await page.getByRole('heading',{name:'Connect a model to start',exact:true}).waitFor();
  if(await settings.isVisible())await close();
  // 2026-12-19: Fixer follows the app's theme where it had a dark palette of its own, and a new profile is light
  // (lib/storage/uiPreferences.ts:51, app/interface.css:3). The shell's background is --pf-bg: var(--sp-bg)
  // (app/portable/portable.css:3,15), light-dark(#fcfbf7, #191b1a) (app/interface.css:4). --pf-accent is var(--sp-accent)
  // (portable.css:8), light-dark(#af3e20, #ff9876) (interface.css:13): a pair, which the build's stylesheet writes in
  // its own way, where it was one colour, so the check reads the colour that the shell's --pf-accent resolves to.
  const palette=await page.locator('.pf-shell').evaluate(el=>{const probe=el.appendChild(document.createElement('span'));probe.style.color='var(--pf-accent)';const accent=getComputedStyle(probe).color;probe.remove();return {background:getComputedStyle(el).backgroundColor,accent};});
  assert.deepEqual(palette,{background:'rgb(252, 251, 247)',accent:'rgb(175, 62, 32)'});
  const avatar=await page.locator('.pf-brand-mark img').getAttribute('src');assert.ok(avatar?.startsWith('data:image/'));
  await capture('empty');await open();await capture('locked-settings');
  await settings.locator('input[type=password]').first().fill(password);await settings.getByRole('button',{name:'Unlock connection',exact:true}).click();
  await settings.waitFor({state:'hidden'});await page.getByRole('heading',{name:'What needs fixing?',exact:true}).waitFor();
  await open();await choose(/Manage saved key/);await settings.getByRole('button',{name:'Lock connection',exact:true}).waitFor();
  await choose(/Connect manually/);await settings.getByRole('button',{name:'Test connection',exact:true}).click();await settings.locator('.pf-test-success').waitFor();
  await capture('connection-tested');await settings.getByLabel('Allow repair commands',{exact:true}).check();
  await settings.getByRole('button',{name:'Save settings',exact:true}).click();await settings.waitFor({state:'hidden'});
  await send('Describe the fixture.');await page.getByText('The fixture is ready.',{exact:true}).waitFor();await page.getByRole('button',{name:'Stop run',exact:true}).waitFor({state:'hidden'});
  await capture('conversation');phase='command';await send('Run the fixed test marker.');
  const approval=page.getByRole('region',{name:'Action approval',exact:true});await approval.waitFor();await capture('approval');
  await approval.getByRole('button',{name:'Approve once',exact:true}).click();await page.getByText('Approved command finished.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Stop run',exact:true}).waitFor({state:'hidden'});
  await open();await choose(/Manage saved key/);await settings.getByRole('button',{name:'Lock connection',exact:true}).click();await settings.waitFor({state:'hidden'});await open();await settings.getByRole('button',{name:'Unlock connection',exact:true}).waitFor();await close();
  for(const [w,h] of [[780,620],[390,720]]) {
    await size(w,h);await capture(`chat-${w}`);await open();await capture(`settings-${w}`);
    const inside=async()=>{const bounds=await settings.boundingBox();assert.ok(bounds.x>=0 && bounds.x+bounds.width<=w+1 && bounds.y>=0 && bounds.y+bounds.height<=h+1,'Settings stay inside the viewport');};
    // 2026-12-19: on the locked connection the dialog opens on the saved connection, which has no Save settings
    // (app/portable/PortableSettings.tsx:69, 307); the form, the longest step and the one with that footer, is measured too.
    // The footer of the dialog as it opens is still measured, by the button the footer has on every step, Cancel (:305).
    await inside();const cancel=await settings.getByRole('button',{name:'Cancel',exact:true}).boundingBox();assert.ok(cancel.y+cancel.height<=h,'Footer remains reachable');
    await choose(/Connect manually/);await inside();
    const save=await settings.getByRole('button',{name:'Save settings',exact:true}).boundingBox();assert.ok(save.y+save.height<=h,'Footer remains reachable');await close();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal page overflow');
  }
  assert.equal(await page.locator('.pf-brand-mark img').getAttribute('src'),avatar);
  assert.deepEqual(errors,[]);
  writeFileSync(join(output,'proof.json'),JSON.stringify({passed:true,build,isolated:true,surfaceCaptureOnly:true,checks:['palette','avatar retained','encrypted unlock','test connection','repair approval','lock','narrow chat and settings']},null,2));
  console.log('PASS: Focused Fixer design, unlock/test/lock, approved command, 1000/780/390px layouts.');
}catch(error){if(page&&!page.isClosed()){const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')).catch(()=>null);if(png)writeFileSync(join(output,'failure.png'),Buffer.from(png,'base64'));}throw error;}
finally {await app?.close().catch(()=>{});server?.kill();await provider.close();temp.cleanup();}
