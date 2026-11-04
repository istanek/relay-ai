// Real Electron started directly, with no Playwright process manager.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { launchFolder, tempWorkspace } from './helpers.mjs';

if (process.platform !== 'win32') throw new Error('This process lookup currently targets Windows.');
const root=process.cwd(), temp=tempWorkspace(), profile=join(temp.path,'profile'), launcher=join(temp.path,'launch.cjs');
const build=process.env.SPARK_BUILD_DIR||'.next-release', log=join(profile,'logs','spectre-supervisor.log'), appLog=join(temp.path,'logs','spark-chat.log');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root,'electron/main.js')).href)});`);
const env={...process.env};
for(const key of Object.keys(env)) if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env,{NODE_ENV:'production',SPARK_BUILD_DIR:build,SPARK_CHAT_PROFILE:profile,SPARK_CHAT_DB:join(temp.path,'history.db'),
  SPARK_CHAT_CONFIG_FILE:join(temp.path,'config.env'),SPARK_AGENT_HOME:join(temp.path,'agent'),AGENT_WORKSPACE:join(temp.path,'workspace'),
  SPARK_LOG_DIR:join(temp.path,'logs'),OLLAMA_LAN_DISCOVERY:'false',AGENT_AUTO_LEARN:'false',SPARK_MCP_HIDDEN:'*'});
const parent=spawn(electronPath,[launcher],{cwd:launchFolder(profile),env,stdio:'ignore',windowsHide:true});
let observer;
try {
  const deadline=Date.now()+45000;
  while(!(existsSync(appLog)&&readFileSync(appLog,'utf8').includes('app.started'))) {
    if(parent.exitCode!==null||Date.now()>deadline) throw new Error('Isolated Electron did not start.');
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  await new Promise(resolve=>setTimeout(resolve,3000));
  const ps=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const command=`Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${parent.pid}' | Where-Object { $_.CommandLine -like '*spectre-watchdog.js*' } | Select-Object -ExpandProperty ProcessId`;
  observer=Number(execFileSync(ps,['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:30000}).trim());
  assert.ok(Number.isSafeInteger(observer)&&observer>0,'The isolated Electron has a watchdog child.');
  const exited=new Promise(resolve=>parent.once('exit',resolve)); parent.kill(); await exited;
  const end=Date.now()+12000;
  while(!(existsSync(log)&&readFileSync(log,'utf8').includes('parent_disconnected'))) {
    if(Date.now()>end) throw new Error('The direct-launch observer did not record parent disconnect.');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  while(true) {
    try{process.kill(observer,0);}catch(error){if(error.code==='ESRCH')break;throw error;}
    if(Date.now()>end) throw new Error('The direct-launch observer did not exit.');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  observer=undefined;
  console.log(JSON.stringify({passed:true,realElectron:true,directLaunch:true,parentKilled:true,disconnectRecorded:true,observerExited:true}));
} finally {
  if(parent.exitCode===null)parent.kill();
  if(observer)try{process.kill(observer);}catch{}
  temp.cleanup();
}
