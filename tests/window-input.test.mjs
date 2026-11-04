import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createWindowInput } from '../electron/window-input.js';

// Compile/protocol fixtures keep every assertion; cold native ARM cmdlets need time.
const nativeFixtureTimeoutMs = 60000;

test('native bridge keeps text out of shell code and terminates on revocation', async () => {
  let payload, options, command, killed=false;
  const launch=(_exe,args,opts)=>{
    options=opts;command=args;const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
    let input='';child.stdin.on('data',b=>input+=b);child.stdin.on('end',()=>{payload=JSON.parse(input);});
    child.kill=()=>{killed=true;queueMicrotask(()=>child.emit('close',1));}; return child;
  };
  const bridge=createWindowInput({launch,platform:'win32'}), abort=new AbortController();
  const text='$(must-not-run); `secrets`';
  const action=bridge.execute({hwnd:'123'},{action:'type',frame_id:'fixture',text},abort.signal);
  const rejected=assert.rejects(action); await new Promise(r=>setImmediate(r));
  assert.equal(options.windowsHide,true);assert.equal(command.includes(text),false);assert.equal(payload.text,text);
  abort.abort();await rejected;assert.equal(killed,true);
  await assert.rejects(bridge.inspect('screen:0:0'),/native Windows window/);
});
test('native bridge refuses its own app and never starts when already cancelled', async () => {
  let count=0;
  const launch=()=>{count++;const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
    child.stdin.on('finish',()=>{child.stdout.write(JSON.stringify({pid:process.pid,hwnd:'123'}));child.emit('close',0);});return child;};
  const bridge=createWindowInput({launch,platform:'win32'});
  await assert.rejects(bridge.inspect('window:123:0'),/own application/);
  const abort=new AbortController();abort.abort();
  assert.throws(()=>bridge.execute({hwnd:'123'},{action:'key',key:'Enter'},abort.signal));assert.equal(count,1);
});
test('all input modes return focus with a private one-shot receipt and trusted app handle', async () => {
  const requests = [], responses = [];
  const launch = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    let input = '';
    child.stdin.on('data', chunk => { input += chunk; });
    child.stdin.on('finish', () => { requests.push(JSON.parse(input)); child.stdout.write(JSON.stringify(responses.shift())); child.emit('close', 0); });
    return child;
  };
  const handle = Buffer.alloc(8); handle.writeBigUInt64LE(456n);
  const bridge = createWindowInput({ launch, platform: 'win32', returnWindow: () => handle });
  const target = { hwnd: '123' }, abort = new AbortController(), other = new AbortController();
  const origin = { hwnd: '456', pid: process.pid, executable: 'private-app-path' };
  for (const action of [{ action: 'scroll', steps: -2 }, { action: 'click', x: 500, y: 500 }, { action: 'type', text: '42' }, { action: 'key', key: 'Enter' }]) {
    const before = requests.length;
    responses.push({ sent: true, _focusReturn: origin });
    assert.deepEqual(await bridge.execute(target, { ...action, ownerPid: 999, returnHwnd: '999' }, abort.signal), { sent: true });
    assert.equal(requests[before].ownerPid, process.pid); assert.equal(requests[before].returnHwnd, '456');
    assert.equal(await bridge.restoreFocus({ ...target }, abort.signal), false);
    assert.equal(await bridge.restoreFocus(target, other.signal), false);
    assert.equal(requests.length, before + 1, 'another target or grant cannot consume the receipt');
    responses.push({ restored: true }); assert.equal(await bridge.restoreFocus(target, abort.signal), true);
    assert.deepEqual(requests[before + 1], { action: 'restore-focus', target, hwnd: '123', returnTarget: origin, ownerPid: process.pid });
    assert.equal(await bridge.restoreFocus(target, abort.signal), false);
    assert.equal(requests.length, before + 2, 'return is one shot');
  }
  const before = requests.length;
  responses.push({ sent: true, _focusReturn: origin }); await bridge.execute(target, { action: 'scroll', steps: -2 }, abort.signal);
  abort.abort(); assert.equal(await bridge.restoreFocus(target, abort.signal), false); assert.equal(requests.length, before + 1, 'revocation clears the receipt');
  responses.push({ sent: true, _focusReturn: origin }); await bridge.execute(target, { action: 'scroll', steps: -2 }, other.signal);
  responses.push({ sent: true }); await bridge.execute(target, { action: 'click', x: 500, y: 500 }, other.signal);
  assert.equal(await bridge.restoreFocus(target, other.signal), false); assert.equal(requests.length, before + 3, 'later actions discard previous return receipts');
  responses.push({ sent: true, _focusReturn: origin }); await bridge.execute(target, { action: 'type', text: '42' }, other.signal);
  responses.push({ restored: false }); assert.equal(await bridge.restoreFocus(target, other.signal), false, 'a user switch or denied activation is not reported as restored');
  assert.equal(await bridge.restoreFocus(target, other.signal), false, 'a denied return is also one shot');
});
test('revoking a pending focus return stops its helper and cannot restore a replacement grant', async () => {
  const target = { hwnd: '123' }, abort = new AbortController(), replacement = new AbortController();
  let child, launches = 0, killed = false;
  const handle = Buffer.alloc(8); handle.writeBigUInt64LE(456n);
  const launch = () => {
    launches++; child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { killed = true; child.emit('close', 1); };
    if (launches === 1) child.stdin.on('finish', () => { child.stdout.write(JSON.stringify({ sent: true, _focusReturn: { hwnd: '456', pid: process.pid } })); child.emit('close', 0); });
    return child;
  };
  const bridge = createWindowInput({ launch, platform: 'win32', returnWindow: () => handle });
  await bridge.execute(target, { action: 'click', x: 500, y: 500 }, abort.signal);
  const restoring = bridge.restoreFocus(target, abort.signal);
  assert.equal(launches, 2);
  assert.equal(await bridge.restoreFocus(target, replacement.signal), false);
  abort.abort();
  assert.equal(await restoring, false); assert.equal(killed, true);
  assert.equal(await bridge.restoreFocus(target, replacement.signal), false);
  assert.equal(launches, 2);
});
test('Windows native interop compiles with the correct architecture-dependent INPUT layout; no input sent', {skip:process.platform!=='win32'}, () => {
  const source=readFileSync(new URL('../electron/window-input.ps1',import.meta.url),'utf8');
  const declaration=source.slice(source.indexOf("Add-Type -TypeDefinition @'"),source.indexOf("'@")+2);
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',declaration+"\n[Runtime.InteropServices.Marshal]::SizeOf([type][RelayWindowInput+INPUT])"],{windowsHide:true,encoding:'utf8',timeout:nativeFixtureTimeoutMs});
  assert.equal(result.status,0,result.stderr || String(result.error));assert.equal(Number(result.stdout.trim()),process.arch==='ia32'?28:40);
});

test('replacement grants cannot overlap a native action that is still stopping', async () => {
  let child, launches = 0;
  const launch = () => {
    launches++; child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => {}; return child;
  };
  const bridge = createWindowInput({ launch, platform: 'win32' }), abort = new AbortController();
  const first = bridge.execute({ hwnd: '123' }, { action: 'click', x: 50, y: 50 }, abort.signal);
  const stopped = assert.rejects(first); abort.abort();
  await assert.rejects(bridge.execute({ hwnd: '456' }, { action: 'key', key: 'Enter' }), /still stopping/);
  assert.equal(launches, 1); child.emit('close', 1); await stopped;
  const next = bridge.execute({ hwnd: '456' }, { action: 'key', key: 'Enter' });
  child.stdout.write('{"sent":true}'); child.emit('close', 0);
  assert.deepEqual(await next, { sent: true }); assert.equal(launches, 2);
});

test('native bridge reports only fixed diagnostic messages, never raw process paths', async () => {
  let reply;
  const launch = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
    child.stdin.on('finish', () => { child.stdout.write(JSON.stringify(reply)); child.stderr.write('private-path-and-secret'); child.emit('close', 1); });
    return child;
  };
  const bridge = createWindowInput({ launch, platform: 'win32' });
  reply = { error_code: 'cursor_not_reached', delivery: 'unknown' };
  await assert.rejects(bridge.execute({ hwnd: '123' }, { action: 'scroll', x: 500, y: 500, steps: -2 }), /approved point.*No scroll wheel input/);
  reply = { error_code: 'private-path-and-secret' };
  await assert.rejects(bridge.execute({ hwnd: '123' }, { action: 'scroll', x: 500, y: 500, steps: -2 }), error => !error.message.includes('private-path-and-secret') && /Inspect it before retrying/.test(error.message));
  reply = { error_code: 'window_minimized', detail: 'private-path-and-secret' };
  await assert.rejects(bridge.inspect('window:123:0'), error => error.code === 'window_minimized' && /Restore it from the taskbar.*Alt\+Tab.*last frame.*Allow window control/.test(error.message) && !error.message.includes('private-path-and-secret'));
  reply = { error_code: 'composition_unavailable' };
  await assert.rejects(bridge.execute({ hwnd: '123' }, { action: 'scroll', x: 500, y: 500, steps: -2 }), error => error.code === 'composition_unavailable' && /No scroll wheel input was sent/.test(error.message));
  for (const [code, pattern] of Object.entries({ window_missing: /has closed/, window_hidden: /not visible/, process_unavailable: /identity could not be verified/, dpi_unavailable: /physical display coordinates/, bounds_unavailable: /position and size/, target_changed: /process changed/, focus_denied: /receive focus/ })) {
    reply = { error_code: code };
    await assert.rejects(bridge.inspect('window:123:0'), error => error.code === code && pattern.test(error.message) && !error.message.includes('private-path-and-secret'));
  }
});

test('production inspection distinguishes unavailable windows without focus or input; fake Win32 only', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-input.ps1', import.meta.url), 'utf8');
  const declaration = source.split("Add-Type -TypeDefinition @'", 2)[1].split("'@", 1)[0];
  const bodies = {
    IsWindow: 'return Scenario!=2;',
    IsWindowVisible: 'return Scenario!=3;',
    IsIconic: 'return Scenario==1;',
    GetWindowThreadProcessId: 'p=Scenario==5 ? 0U : 42U; return Scenario==5 ? 0U : 1U;',
    DwmGetWindowAttribute: 'r=new RECT(); r.Left=-1920; r.Top=0; r.Right=Scenario==10 ? -1920 : 0; r.Bottom=Scenario==11 ? 0 : 1080; return Scenario==9 ? 1 : 0;',
    DwmFlush: 'throw new Exception("Unexpected composition wait during inspection");',
    SetThreadDpiAwarenessContext: 'if(Scenario==12) throw new Exception("private-path-and-secret"); return Scenario==4 ? IntPtr.Zero : value;',
    SetForegroundWindow: 'FocusCalls++; return false;',
    GetForegroundWindow: 'throw new Exception("Unexpected foreground inspection");',
    GetAncestor: 'throw new Exception("Unexpected ancestor inspection");',
    WindowFromPoint: 'throw new Exception("Unexpected point inspection");',
    SetCursorPos: 'InputCalls++; throw new Exception("Unexpected pointer input");',
    GetCursorPos: 'throw new Exception("Unexpected cursor inspection");',
    GetSystemMetrics: 'throw new Exception("Unexpected display inspection");',
    GetAsyncKeyState: 'throw new Exception("Unexpected key inspection");',
    SendInput: 'InputCalls++; throw new Exception("Unexpected input");',
  };
  let replaced = 0;
  let fake = declaration.replace(/\[DllImport\([^\n]+\)\]\s+public static extern ([^;]+);/g, (_line, signature) => {
    const name = /^(?:\w+) (\w+)\(/.exec(signature)?.[1];
    assert.ok(Object.hasOwn(bodies, name), `Missing safe fake for native function ${name}`);
    replaced++; return `public static ${signature} { ${bodies[name]} }`;
  });
  assert.equal(replaced, Object.keys(bodies).length);
  assert.doesNotMatch(fake, /DllImport|extern\s|LoadLibrary|GetProcAddress/);
  fake = fake.replace(/}\s*$/, 'public static int Scenario,FocusCalls,InputCalls; }');
  // Run the complete production preflight and error mapping. Return replaces only
  // process exit so all fixtures can share one compilation; no native declarations
  // or real process lookup survive in this harness.
  const body = source.slice(source.indexOf("'@") + 2).replace(/\bexit [01]\b/g, 'return');
  const harness = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
${fake}
'@
function Get-Process {
  param([int]$Id)
  if($Id -ne 42) { throw 'Unexpected real process lookup' }
  if([RelayWindowInput]::Scenario -eq 6) { throw 'private-path-and-secret' }
  [pscustomobject]@{ Path=$(if([RelayWindowInput]::Scenario -ne 7){'C:\\Fixture\\browser.exe'}); StartTime=$(if([RelayWindowInput]::Scenario -ne 8){[datetime]::new(2026,1,1)}) }
}
$cases=@()
foreach($scenario in 0..14) {
  [RelayWindowInput]::Scenario=$scenario
  [RelayWindowInput]::FocusCalls=0
  [RelayWindowInput]::InputCalls=0
  $request=@{action='inspect';hwnd='123'}
  if($scenario -ge 13) {
    $request=@{action='key';hwnd='123';key='Enter';target=@{hwnd='123';pid=$(if($scenario -eq 13){99}else{42});executable='C:\\Fixture\\browser.exe';started=[string]([datetime]::new(2026,1,1)).Ticks;left=-1920;top=0;right=0;bottom=1080}}
  }
  $response=& {
${body}
  }
  $cases+=@{scenario=$scenario;response=($response | ConvertFrom-Json);focusCalls=[RelayWindowInput]::FocusCalls;inputCalls=[RelayWindowInput]::InputCalls}
}
ConvertTo-Json -InputObject $cases -Compress -Depth 8
`;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', harness], { windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const cases = JSON.parse(result.stdout.trim());
  assert.equal(cases[0].response.pid, 42);
  assert.equal(cases[0].response.left, -1920, 'negative monitor origins remain valid');
  const expected = { 1: 'window_minimized', 2: 'window_missing', 3: 'window_hidden', 4: 'dpi_unavailable', 5: 'process_unavailable', 6: 'process_unavailable', 7: 'process_unavailable', 8: 'process_unavailable', 9: 'bounds_unavailable', 10: 'bounds_unavailable', 11: 'bounds_unavailable', 12: 'input_failed', 13: 'target_changed', 14: 'focus_denied' };
  for (const [scenario, code] of Object.entries(expected)) {
    assert.deepEqual(cases[scenario].response, { error_code: code, delivery: 'unknown' });
  }
  assert.ok(cases.every(item => item.inputCalls === 0), 'inspection and rejected preflight never send input');
  assert.ok(cases.slice(0, 14).every(item => item.focusCalls === 0), 'inspection never focuses or restores the window');
  assert.equal(cases[14].focusCalls, 1, 'execution focus failure is included in fixed diagnostics');
  assert.doesNotMatch(result.stdout + result.stderr, /private-path-and-secret/);
});

test('production Scroll verifies real cursor and target before ordered move/wheel; fake Win32 only', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-input.ps1', import.meta.url), 'utf8');
  const declaration = source.split("Add-Type -TypeDefinition @'", 2)[1].split("'@", 1)[0];
  // Replace only native declarations. Check, PointerMove, CheckPointer, CheckBounds
  // and Scroll below remain the exact production code, including their call order.
  const bodies = {
    IsWindow: 'return true;',
    IsWindowVisible: 'return true;',
    IsIconic: 'return false;',
    GetWindowThreadProcessId: 'p=42; return 1;',
    DwmGetWindowAttribute: 'Trace.Add("bounds"); r=Bounds; return 0;',
    DwmFlush: 'Trace.Add("compose"); FlushCalls++; if(Scenario==14) Bounds.Right--; return Scenario==12 ? 1 : 0;',
    SetThreadDpiAwarenessContext: 'return value;',
    SetForegroundWindow: 'return true;',
    GetForegroundWindow: 'return new IntPtr((Scenario==4 && Calls>0) || (Scenario==13 && FlushCalls>0) ? 999 : 123);',
    GetAncestor: 'return h;',
    WindowFromPoint: 'Trace.Add("root:"+p.X+","+p.Y); return new IntPtr(Scenario==5 && Calls>0 || Scenario==10 ? 999 : 123);',
    SetCursorPos: 'throw new Exception("SetCursorPos must not be used by Scroll");',
    GetCursorPos: 'Trace.Add("cursor"); CursorReads++; if(Scenario==2 && CursorReads==3) Cursor=Pending; p=Cursor; return Scenario!=7;',
    GetSystemMetrics: 'return index==76 ? VirtualLeft : index==77 ? VirtualTop : index==78 ? VirtualWidth : VirtualHeight;',
    GetAsyncKeyState: 'return (short)(Scenario==8 && Calls>0 ? -1 : 0);',
    SendInput: `
      Trace.Add("send:"+n); Calls++; Batches.Add((INPUT[])inputs.Clone());
      if(Scenario==3 && Calls==1) return 0;
      uint accepted=Scenario==9 && Calls==2 ? 1 : n;
      for(int i=0;i<accepted;i++) {
        if((inputs[i].data.mi.dwFlags & 1)!=0) {
          POINT destination=new POINT(VirtualLeft+(int)((long)inputs[i].data.mi.dx*VirtualWidth/65536),VirtualTop+(int)((long)inputs[i].data.mi.dy*VirtualHeight/65536));
          if(Scenario==1) destination.X+=5;
          if(Scenario==2 && Calls==1) Pending=destination; else Cursor=destination;
        }
        if((inputs[i].data.mi.dwFlags & 0x800)!=0) WheelCount++;
      }
      if(Scenario==6 && Calls==1) Bounds.Right--;
      if(Scenario==11 && Calls==1) VirtualWidth+=100;
      return accepted;`,
  };
  let replaced = 0;
  let fake = declaration.replace(/\[DllImport\([^\n]+\)\]\s+public static extern ([^;]+);/g, (_line, signature) => {
    const name = /^(?:\w+) (\w+)\(/.exec(signature)?.[1];
    assert.ok(Object.hasOwn(bodies, name), `Missing safe fake for native function ${name}`);
    replaced++; return `public static ${signature} { ${bodies[name]} }`;
  });
  assert.equal(replaced, Object.keys(bodies).length);
  assert.doesNotMatch(fake, /DllImport|extern\s|LoadLibrary|GetProcAddress/);
  fake = fake.replace(/}\s*$/, `
    public static int Scenario,Calls,WheelCount,CursorReads,FlushCalls;
    public static int VirtualLeft,VirtualTop,VirtualWidth,VirtualHeight;
    public static POINT Cursor,Pending;
    public static RECT Bounds;
    public static System.Collections.Generic.List<INPUT[]> Batches;
    public static System.Collections.Generic.List<string> Trace;
    public static void Reset(int scenario) {
      Scenario=scenario; Calls=WheelCount=CursorReads=FlushCalls=0;
      VirtualLeft=-3840; VirtualTop=-2160; VirtualWidth=7680; VirtualHeight=4320;
      Bounds=new RECT(); Bounds.Left=-3840; Bounds.Top=-2160; Bounds.Right=3840; Bounds.Bottom=2160;
      Cursor=new POINT(0,0); Pending=Cursor;
      Batches=new System.Collections.Generic.List<INPUT[]>(); Trace=new System.Collections.Generic.List<string>();
    }
  }`);
  const harness = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
${fake}
'@
$cases=@()
foreach($scenario in 0..14) {
  [RelayWindowInput]::Reset($scenario)
  $failure=''
  try { [RelayWindowInput]::Scroll([IntPtr]::new(123),-1234,-567,-8,[RelayWindowInput]::Bounds) }
  catch { $errorValue=$_.Exception; while($errorValue.InnerException){$errorValue=$errorValue.InnerException}; $failure=$errorValue.Message }
  $cases+=@{ scenario=$scenario; error=$failure; wheelCount=[RelayWindowInput]::WheelCount; cursorReads=[RelayWindowInput]::CursorReads; trace=@([RelayWindowInput]::Trace); batches=@([RelayWindowInput]::Batches | ForEach-Object { ,@($_ | ForEach-Object { @{flags=$_.data.mi.dwFlags;x=$_.data.mi.dx;y=$_.data.mi.dy;delta=$_.data.mi.mouseData;type=$_.type} }) }) }
}
$edges=@()
foreach($point in @(@(-3840,-2160),@(3839,2159),@(0,0),@(-1,-1))) {
  [RelayWindowInput]::Reset(0)
  [RelayWindowInput]::Scroll([IntPtr]::new(123),$point[0],$point[1],2,[RelayWindowInput]::Bounds)
  $edges+=@{x=[RelayWindowInput]::Cursor.X;y=[RelayWindowInput]::Cursor.Y;wheelCount=[RelayWindowInput]::WheelCount}
}
@{cases=$cases;edges=$edges} | ConvertTo-Json -Compress -Depth 12
`;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', harness], { windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const { cases, edges } = JSON.parse(result.stdout.trim());
  for (const scenario of [0, 2]) {
    const observed = cases[scenario];
    assert.equal(observed.error, ''); assert.equal(observed.wheelCount, 1);
    assert.deepEqual(observed.batches.map(batch => batch.map(input => input.flags)), [[0xe001], [0xe001, 0x800]]);
    assert.equal(observed.batches[1][1].delta, 4294966336); // signed -8 * WHEEL_DELTA
    assert.ok(observed.batches.flat().every(input => input.type === 0));
    const firstMove = observed.trace.indexOf('send:1'), lastBatch = observed.trace.indexOf('send:2');
    const composition = observed.trace.indexOf('compose');
    assert.ok(composition >= 0 && composition < firstMove, 'composition completes before any pointer or wheel input');
    assert.ok(observed.trace.slice(composition + 1, firstMove).includes('bounds'), 'window bounds are rechecked after composition');
    const between = observed.trace.slice(firstMove + 1, lastBatch);
    assert.ok(between.includes('cursor')); assert.ok(between.includes('root:-1234,-567')); assert.ok(between.includes('bounds'));
  }
  assert.ok(cases[2].cursorReads >= 3, 'a queued move is checked until the actual cursor reaches the point');
  const failures = { 1: /did not reach/, 3: /Pointer input denied/, 4: /lost focus/, 5: /Target covered/, 6: /moved or resized/, 7: /Cursor unavailable/, 8: /modifier keys/, 9: /Scroll input incomplete/, 10: /Target covered/, 11: /Desktop geometry changed/, 12: /composition unavailable/, 13: /lost focus/, 14: /moved or resized/ };
  for (const [scenario, pattern] of Object.entries(failures)) {
    assert.match(cases[scenario].error, pattern); assert.equal(cases[scenario].wheelCount, 0, `no wheel input in rejected scenario ${scenario}`);
    assert.equal(cases[scenario].batches.length, Number(scenario) === 10 || Number(scenario) >= 12 ? 0 : Number(scenario) === 9 ? 2 : 1);
  }
  assert.deepEqual(edges, [{ x: -3840, y: -2160, wheelCount: 1 }, { x: 3839, y: 2159, wheelCount: 1 }, { x: 0, y: 0, wheelCount: 1 }, { x: -1, y: -1, wheelCount: 1 }]);
});

test('production input focus return never raises Relay over a user switch or changed window; fake Win32 only', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-input.ps1', import.meta.url), 'utf8');
  const declaration = source.split("Add-Type -TypeDefinition @'", 2)[1].split("'@", 1)[0];
  const bodies = {
    IsWindow: 'return !(Scenario==10 && h.ToInt64()==456);',
    IsWindowVisible: 'return !(Scenario==3 && h.ToInt64()==456);',
    IsIconic: 'return (Scenario==2 || Scenario==18) && h.ToInt64()==456;',
    GetWindowThreadProcessId: 'p=h.ToInt64()==123 ? 42U : (Scenario==4 || Scenario==17) ? 18U : 17U; return 1;',
    DwmGetWindowAttribute: 'r=new RECT(); r.Left=0; r.Top=0; r.Right=1000; r.Bottom=1000; if(Scenario==6 && h.ToInt64()==456 || Scenario==9 && h.ToInt64()==123) r.Right--; return 0;',
    DwmFlush: 'return 0;',
    SetThreadDpiAwarenessContext: 'return value;',
    SetForegroundWindow: 'FocusCalls++; if(Scenario==8) return false; Foreground=h; return true;',
    GetForegroundWindow: 'ForegroundReads++; if(Scenario==7 && ForegroundReads>1) return new IntPtr(999); return Foreground;',
    GetAncestor: 'return h;',
    WindowFromPoint: 'return new IntPtr(123);',
    SetCursorPos: 'Cursor=new POINT(x,y); return true;',
    GetCursorPos: 'p=Cursor; return true;',
    GetSystemMetrics: 'return index==78 || index==79 ? 1000 : 0;',
    GetAsyncKeyState: 'return 0;',
    SendInput: 'InputCalls++; foreach(INPUT input in inputs) { if((input.data.mi.dwFlags & 1)!=0) Cursor=new POINT((int)((long)input.data.mi.dx*1000/65536),(int)((long)input.data.mi.dy*1000/65536)); } return n;',
  };
  let replaced = 0;
  let fake = declaration.replace(/\[DllImport\([^\n]+\)\]\s+public static extern ([^;]+);/g, (_line, signature) => {
    const name = /^(?:\w+) (\w+)\(/.exec(signature)?.[1];
    assert.ok(Object.hasOwn(bodies, name), `Missing safe fake for native function ${name}`);
    replaced++; return `public static ${signature} { ${bodies[name]} }`;
  });
  assert.equal(replaced, Object.keys(bodies).length);
  assert.doesNotMatch(fake, /DllImport|extern\s|LoadLibrary|GetProcAddress/);
  fake = fake.replace(/}\s*$/, 'public static int Scenario,FocusCalls,InputCalls,ForegroundReads; public static IntPtr Foreground; public static POINT Cursor; }');
  const body = source.slice(source.indexOf("'@") + 2).replace(/\bexit [01]\b/g, 'return');
  const harness = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
${fake}
'@
function Get-Process {
  param([int]$Id)
  if($Id -notin @(17,18,42)) { throw 'Unexpected real process lookup' }
  [pscustomobject]@{ Path=$(if($Id -eq 42){'C:\\Fixture\\browser.exe'}else{'C:\\Fixture\\Relay AI.exe'}); StartTime=[datetime]::new(2026,1,1) }
}
$cases=@()
foreach($scenario in 0..34) {
  $fixtureScenario=$(if($scenario -ge 15){15+(($scenario-15)%5)}else{$scenario})
  [RelayWindowInput]::Scenario=$fixtureScenario
  [RelayWindowInput]::FocusCalls=0; [RelayWindowInput]::InputCalls=0; [RelayWindowInput]::ForegroundReads=0
  [RelayWindowInput]::Cursor=New-Object RelayWindowInput+POINT
  [RelayWindowInput]::Foreground=[IntPtr]::new($(if($fixtureScenario -eq 1 -or $fixtureScenario -eq 16){999}elseif($fixtureScenario -ge 15){456}else{123}))
  $target=@{hwnd='123';pid=42;executable='C:\\Fixture\\browser.exe';started=[string]([datetime]::new(2026,1,1)).Ticks;left=0;top=0;right=1000;bottom=1000}
  $origin=@{hwnd='456';pid=17;executable='C:\\Fixture\\Relay AI.exe';started=[string]([datetime]::new(2026,1,1)).Ticks;left=0;top=0;right=1000;bottom=1000}
  if($scenario -eq 5) { $origin.started='1' }
  if($scenario -eq 11) { $origin=$target }
  $request=@{action='restore-focus';hwnd='123';target=$target;returnTarget=$origin;ownerPid=$(if($scenario -eq 11){42}else{17})}
  if($scenario -ge 15) {
    $action=@('scroll','click','type','key')[[int][math]::Floor(($scenario-15)/5)]
    $request=@{action=$action;hwnd='123';target=$target;ownerPid=17;returnHwnd=$(if($fixtureScenario -eq 19){'999'}else{'456'});x=500;y=500;steps=-2;text='42';key='Enter'}
  }
  $response=& {
${body}
  }
  $cases+=@{scenario=$scenario;response=($response | ConvertFrom-Json);focusCalls=[RelayWindowInput]::FocusCalls;inputCalls=[RelayWindowInput]::InputCalls;foreground=[string][RelayWindowInput]::Foreground}
}
ConvertTo-Json -InputObject $cases -Compress -Depth 8
`;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', harness], { windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs, maxBuffer: 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const cases = JSON.parse(result.stdout.trim());
  assert.deepEqual(cases[0].response, { restored: true }); assert.equal(cases[0].foreground, '456');
  for (const scenario of [1, 7, 8]) assert.deepEqual(cases[scenario].response, { restored: false });
  for (const scenario of [2, 3, 4, 5, 6, 9, 10, 11]) assert.equal(typeof cases[scenario].response.error_code, 'string');
  assert.ok(cases.slice(0, 15).every(item => item.inputCalls === 0), 'focus cleanup never sends input');
  assert.ok(cases.slice(1, 12).filter(item => item.scenario !== 8).every(item => item.focusCalls === 0), 'refused return never focuses another window');
  for (let mode = 0; mode < 4; mode++) {
    const start = 15 + mode * 5;
    assert.equal(cases[start].response._focusReturn.hwnd, '456'); assert.equal(cases[start].response._focusReturn.pid, 17);
    for (let scenario = start + 1; scenario < start + 5; scenario++) assert.equal(cases[scenario].response._focusReturn, undefined, 'only the original visible app foreground gets a return receipt');
    assert.ok(cases.slice(start, start + 5).every(item => item.response.sent === true && item.focusCalls === 1 && item.inputCalls === [2, 1, 2, 1][mode]));
  }
});
