import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createWindowCatalog } from '../electron/window-catalog.js';

// These subprocesses check compilation/protocol semantics, not UI response time.
// Native ARM CI takes longer to import cmdlets and compile the P/Invoke fixture.
const nativeFixtureTimeoutMs = 60000;

const browser = { hwnd: '101', pid: 42, started: '900', name: 'Page', application: 'chrome', minimized: false };
const notepad = { hwnd: '102', pid: 43, started: '901', name: 'Untitled', application: 'Notepad', minimized: true };
function runner(handler) {
  const calls = [], children = [];
  return { calls, children, launch(executable, args, options) {
    const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.killed = true; queueMicrotask(() => child.emit('close', 1)); }; children.push(child);
    const deliver = (payload, persistent) => {
      calls.push({ executable, args, options, payload });
      const result = handler(payload, child);
      if (result !== undefined) { child.stdout.write(JSON.stringify(result) + (persistent ? '\n' : '')); if (!persistent) child.emit('close', 0); }
    };
    let input = ''; child.stdin.on('data', chunk => {
      input += chunk;
      let end;
      while ((end = input.indexOf('\n')) !== -1) { const line = input.slice(0, end); input = input.slice(end + 1); deliver(JSON.parse(line), true); }
    });
    child.stdin.on('finish', () => { if (input) deliver(JSON.parse(input), false); });
    return child;
  } };
}

test('native app names decorate only Electron sources; minimized windows have separate opaque restore choices', async () => {
  const mock = runner(() => [browser, notepad, { ...notepad, hwnd: '103', pid: process.pid }, { ...notepad, hwnd: '104', application: 'Fixer' }]);
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  const sources = await catalog.describe([{ id: 'window:101:0', name: 'Page' }, { id: 'screen:0:0', name: 'Screen' }]);
  assert.deepEqual(sources, [{ id: 'window:101:0', name: 'Google Chrome — Page' }, { id: 'screen:0:0', name: 'Screen' }]);
  const choices = catalog.restorableWindows(); assert.equal(choices.length, 1); assert.equal(choices[0].application, 'Notepad');
  assert.ok(choices[0].token); assert.equal(choices[0].id, undefined); assert.equal(choices[0].hwnd, undefined);
  assert.equal(mock.calls[0].options.windowsHide, true); assert.deepEqual(mock.calls[0].payload, { action: 'list' });
});

test('restore accepts only one fresh token and sends the stored native identity over stdin', async () => {
  let clock = 0;
  const mock = runner(payload => payload.action === 'list' ? [notepad] : { restored: true });
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32', now: () => clock });
  await catalog.describe([]); const token = catalog.restorableWindows()[0].token;
  await assert.rejects(catalog.restore('window:102:0'), /expired/);
  await assert.rejects(catalog.restore({ token, hwnd: 'other' }), /expired/);
  await catalog.restore(token);
  assert.deepEqual(mock.calls[1].payload, { action: 'restore', target: { hwnd: '102', pid: 43, started: '901' } });
  assert.equal(mock.calls[1].args.includes(token), false);
  await assert.rejects(catalog.restore(token), /expired/);
  await catalog.describe([]); const expired = catalog.restorableWindows()[0].token; clock = 60_001;
  await assert.rejects(catalog.restore(expired), /expired/); assert.equal(mock.calls.length, 3);
});

test('refresh and reset revoke old restore tokens; native restore failure does not enable capture or retry itself', async () => {
  const mock = runner((payload, child) => {
    if (payload.action === 'list') return [notepad];
    queueMicrotask(() => child.emit('close', 1));
  });
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  await catalog.describe([]); const old = catalog.restorableWindows()[0].token;
  catalog.reset(); await assert.rejects(catalog.restore(old), /expired/);
  await catalog.describe([]); const token = catalog.restorableWindows()[0].token;
  await assert.rejects(catalog.restore(token), /Could not read or restore/);
  await assert.rejects(catalog.restore(token), /expired/); assert.equal(mock.calls.length, 3);
});

test('cancelling native metadata or restore terminates only its helper and cannot publish a late result', async () => {
  let hold = true;
  const mock = runner(() => hold ? undefined : [notepad]);
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  const listing = catalog.describe([]); const stopped = assert.rejects(listing); catalog.reset(); await stopped;
  assert.equal(mock.children[0].killed, true); assert.deepEqual(catalog.restorableWindows(), []);
  hold = false; await catalog.describe([]); hold = true;
  const restore = catalog.restore(catalog.restorableWindows()[0].token); const rejected = assert.rejects(restore);
  catalog.reset(); await rejected; assert.equal(mock.children.at(-1).killed, true);
});

test('Windows window metadata interop compiles without enumerating, restoring or capturing desktop windows', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-catalog.ps1', import.meta.url), 'utf8');
  const declaration = source.slice(source.indexOf("Add-Type -TypeDefinition @'"), source.indexOf("'@") + 2);
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', declaration + "\n[RelayWindowCatalog].GetMethods().Length"], { windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs });
  assert.equal(result.status, 0, result.stderr || String(result.error)); assert.ok(Number(result.stdout.trim()) > 0);
});


test('a native handle already listed by Electron is never duplicated as needing restore', async () => {
  const mock = runner(() => [{ ...browser, minimized: true }, notepad, notepad]);
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  const sources = await catalog.describe([{ id: 'window:101:0', name: 'Current browser page' }]);
  assert.equal(sources[0].id, 'window:101:0');
  assert.equal(catalog.restorableWindows().length, 1);
  assert.equal(catalog.restorableWindows()[0].application, 'Notepad');
});

test('a new metadata snapshot replaces minimized state without converting strings into flags', async () => {
  let minimized = true;
  const mock = runner(() => [{ ...browser, minimized }, { ...notepad, minimized: 'true' }]);
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  await catalog.describe([]); assert.equal(catalog.restorableWindows().length, 1);
  const oldToken = catalog.restorableWindows()[0].token;
  minimized = false; catalog.reset();
  await catalog.describe([{ id: 'window:101:0', name: 'Page' }]);
  assert.deepEqual(catalog.restorableWindows(), []);
  await assert.rejects(catalog.restore(oldToken), /expired/);
});

test('restore tolerates an already-visible window only after rechecking its saved identity; no native restore is sent', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-catalog.ps1', import.meta.url), 'utf8');
  const restore = source.slice(source.indexOf("if ($request.action -ne 'restore'"));
  const fixture = [
    "$ErrorActionPreference='Stop'",
    "$request = @{ action='restore'; target=@{hwnd='102';pid=43;started='901'} }",
    "Add-Type -TypeDefinition 'public static class RelayWindowCatalog { public static bool ShowWindowAsync(System.IntPtr h,int command) { throw new System.Exception(\"Native restore must not run\"); } }'",
    "function Read-WindowMetadata([IntPtr]$handle) { return @{hwnd='102';pid=43;started='901';application='Notepad';minimized=$false} }",
  ].join('\n');
  const run = prefix => spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', fixture + '\n' + prefix + '\n' + restore], { windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs });
  const alreadyVisible = run('');
  assert.equal(alreadyVisible.status, 0, alreadyVisible.stderr || String(alreadyVisible.error));
  assert.deepEqual(JSON.parse(alreadyVisible.stdout.trim()), { alreadyVisible: true, restored: false });
  const replaced = run("$request.target.started='902'");
  assert.notEqual(replaced.status, 0); assert.match(replaced.stderr, /Window identity changed/);
  const otherWindow = run("$request.target.hwnd='999'");
  assert.notEqual(otherWindow.status, 0); assert.match(otherWindow.stderr, /Window identity changed/);
});

test('selected window availability reuses one hidden metadata helper and keeps its bound identity through minimize/restore', async () => {
  let minimized = false;
  const mock = runner(payload => payload.action === 'list' ? [browser, notepad]
    : { id: payload.id, ...(minimized ? { available: false, reason: 'minimized' } : { available: true }) });
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  await catalog.describe([{ id: 'window:101:0', name: 'Page' }, { id: 'window:102:0', name: 'Notes' }]);
  assert.deepEqual(await catalog.availability('window:101:0'), { available: true });
  minimized = true;
  assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'minimized' });
  minimized = false;
  assert.deepEqual(await catalog.availability('window:101:0'), { available: true });
  assert.deepEqual(await catalog.availability('window:102:0'), { available: false, reason: 'unavailable' }, 'A selected helper cannot switch windows.');
  assert.equal(mock.children.length, 2, 'One list process and one persistent availability process.');
  assert.deepEqual(mock.calls[1].payload, { action: 'availability', id: '1', target: { hwnd: '101', pid: 42, started: '900' } });
  assert.deepEqual(mock.calls[2].payload, { action: 'availability', id: '2' });
  assert.equal(mock.calls[1].options.windowsHide, true);
  assert.equal(mock.calls[1].args.includes('101'), false);
  catalog.reset(); assert.equal(mock.children[1].killed, true);
});

test('availability cannot inspect arbitrary or application handles, and unsupported platforms do not start a helper', async () => {
  const mock = runner(() => [browser, { ...notepad, application: 'Fixer' }]);
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  await catalog.describe([{ id: 'window:101:0', name: 'Page' }, { id: 'window:102:0', name: 'Fixer' }]);
  for (const id of ['window:999:0', 'window:102:0', 'screen:0:0', 'window:101:1', '101'])
    assert.deepEqual(await catalog.availability(id), { available: false, reason: 'unavailable' });
  assert.equal(mock.children.length, 1);
  const otherPlatform = createWindowCatalog({ launch: () => { throw new Error('Must not launch.'); }, platform: 'darwin' });
  assert.deepEqual(await otherPlatform.availability('window:101:0'), { available: true });
});

test('cancellation discards delayed availability replies and queued checks cannot cross a new picker identity', async () => {
  const mock = runner(payload => payload.action === 'list' ? [browser] : undefined);
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32' });
  await catalog.describe([{ id: 'window:101:0', name: 'Page' }]);
  const first = catalog.availability('window:101:0');
  const second = catalog.availability('window:101:0');
  await new Promise(resolve => setImmediate(resolve));
  const helper = mock.children[1]; catalog.reset();
  helper.stdout.write('{"id":"1","available":true}\n');
  assert.deepEqual(await first, { available: false, reason: 'unavailable' });
  assert.deepEqual(await second, { available: false, reason: 'unavailable' });
  assert.equal(helper.killed, true); assert.equal(mock.calls.length, 2);
  assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
});

test('protocol errors and invalidated identity remain terminal even after all retry delays', async () => {
  for (const fault of ['wrong-id', 'malformed', 'null', 'oversized', 'invalidated', 'invalid-invalidation']) {
    let clock = 0;
    const mock = runner((payload, child) => {
      if (payload.action === 'list') return [browser];
      if (fault === 'wrong-id') child.stdout.write('{"id":"old","available":true}\n');
      if (fault === 'malformed') child.stdout.write('{"id":"1","available":"yes"}\n');
      if (fault === 'null') child.stdout.write('null\n');
      if (fault === 'oversized') child.stdout.write('x'.repeat(4097));
      if (fault === 'invalidated') return { id: payload.id, available: false, reason: 'unavailable', invalidated: true };
      if (fault === 'invalid-invalidation') return { id: payload.id, available: true, invalidated: true };
    });
    const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32', now: () => clock });
    await catalog.describe([{ id: 'window:101:0', name: 'Page' }]);
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' }, fault);
    clock = 60_000;
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' }, fault);
    assert.equal(mock.children.length, 2); assert.equal(mock.children[1].killed, true);
    catalog.reset();
  }
});

test('availability startup and later requests have deadlines and cannot publish a late response', async () => {
  for (const startup of [true, false]) {
    const mock = runner(payload => payload.action === 'list' ? [browser]
      : !startup && payload.id === '1' ? { id: payload.id, available: true } : undefined);
    const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32', availabilityStartupTimeoutMs: 20, availabilityTimeoutMs: 20 });
    await catalog.describe([{ id: 'window:101:0', name: 'Page' }]);
    if (!startup) assert.deepEqual(await catalog.availability('window:101:0'), { available: true });
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    assert.equal(mock.children[1].killed, true);
    mock.children[1].stdout.write(JSON.stringify({ id: startup ? '1' : '2', available: true }) + '\n');
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    catalog.reset();
  }
});

test('timed-out availability recovers after backoff using only its original selected identity', async () => {
  for (const startup of [true, false]) {
    let clock = 0;
    const mock = runner((payload, child) => payload.action === 'list' ? [browser, notepad]
      : child === mock.children[1] && (startup || payload.id !== '1') ? undefined : { id: payload.id, available: true });
    const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32', now: () => clock, availabilityStartupTimeoutMs: 20, availabilityTimeoutMs: 20 });
    await catalog.describe([{ id: 'window:101:0', name: 'Page' }, { id: 'window:102:0', name: 'Notes' }]);
    if (!startup) assert.deepEqual(await catalog.availability('window:101:0'), { available: true });
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    const failedHelper = mock.children[1]; assert.equal(failedHelper.killed, true);
    clock = 999;
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    assert.equal(mock.children.length, 2, 'No retry before the first one-second backoff.');
    clock = 1000;
    assert.deepEqual(await catalog.availability('window:102:0'), { available: false, reason: 'unavailable' }, 'Backoff cannot select a different window.');
    assert.equal(mock.children.length, 2);
    assert.deepEqual(await catalog.availability('window:101:0'), { available: true });
    assert.equal(mock.children.length, 3);
    assert.deepEqual(mock.calls.at(-1).payload, { action: 'availability', id: '1', target: { hwnd: '101', pid: 42, started: '900' } });
    failedHelper.stdout.write(JSON.stringify({ id: startup ? '1' : '2', available: true }) + '\n');
    assert.deepEqual(await catalog.availability('window:101:0'), { available: true });
    assert.deepEqual(mock.calls.at(-1).payload, { action: 'availability', id: '2' }, 'Late old replies cannot cross into the recovered helper.');
    catalog.reset();
  }
});

test('unexpected helper failures retry only after 1, 3 and 10 seconds, at most three times per selection', async () => {
  for (const fault of ['close', 'error', 'launch']) {
    let clock = 0, launches = 0;
    const mock = runner((payload, child) => {
      if (payload.action === 'list') return [browser];
      child.emit(fault === 'error' ? 'error' : 'close', fault === 'error' ? new Error('Fixture process failure') : 1);
    });
    const launch = (...args) => { launches++; if (fault === 'launch' && launches > 1) throw new Error('Fixture launch failure'); return mock.launch(...args); };
    const catalog = createWindowCatalog({ launch, platform: 'win32', now: () => clock });
    await catalog.describe([{ id: 'window:101:0', name: 'Page' }]);
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    assert.equal(launches, 2);
    for (const [index, delay] of [1000, 3000, 10000].entries()) {
      clock += delay - 1;
      assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
      assert.equal(launches, index + 2, 'Polling before backoff cannot spawn a helper.');
      clock++;
      assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
      assert.equal(launches, index + 3);
    }
    clock += 60_000;
    for (let i = 0; i < 5; i++) assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    assert.equal(launches, 5, 'One listing, original helper and exactly three retry helpers.');
    catalog.reset();
  }
});

test('metadata replacement cannot change the identity bound to a helper retry', async () => {
  for (const change of [{ pid: 44 }, { started: '902' }]) {
    let clock = 0, replaced = false;
    const mock = runner((payload, child) => {
      if (payload.action === 'list') return [{ ...browser, ...(replaced ? change : {}) }];
      child.emit('close', 1);
    });
    const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32', now: () => clock });
    await catalog.describe([{ id: 'window:101:0', name: 'Page' }]);
    await catalog.availability('window:101:0');
    replaced = true; await catalog.describe([{ id: 'window:101:0', name: 'Replacement' }]); clock = 1000;
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
    assert.equal(mock.children.length, 3, 'Metadata reread must not trigger a helper for a replacement process.');
    replaced = false; await catalog.describe([{ id: 'window:101:0', name: 'Original-looking identity' }]); clock = 60_000;
    assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' }, 'Detected identity change is terminal until reset.');
    assert.equal(mock.calls.filter(call => call.payload.action === 'availability').length, 1);
    catalog.reset();
  }
});

test('reset during a retry cancels queued old checks and permits only a freshly selected identity', async () => {
  let clock = 0, selected = browser;
  const mock = runner((payload, child) => {
    if (payload.action === 'list') return [selected];
    if (child === mock.children[1]) child.emit('close', 1);
  });
  const catalog = createWindowCatalog({ launch: mock.launch, platform: 'win32', now: () => clock });
  await catalog.describe([{ id: 'window:101:0', name: 'Page' }]); await catalog.availability('window:101:0'); clock = 1000;
  const pending = catalog.availability('window:101:0'), queued = catalog.availability('window:101:0');
  await new Promise(resolve => setImmediate(resolve));
  const retry = mock.children[2]; catalog.reset(); retry.stdout.write('{"id":"1","available":true}\n');
  assert.deepEqual(await pending, { available: false, reason: 'unavailable' });
  assert.deepEqual(await queued, { available: false, reason: 'unavailable' });
  assert.equal(retry.killed, true); assert.equal(mock.children.length, 3);
  clock = 60_000; assert.deepEqual(await catalog.availability('window:101:0'), { available: false, reason: 'unavailable' });
  assert.equal(mock.children.length, 3, 'Old retry work cannot survive reset.');
  selected = notepad; await catalog.describe([{ id: 'window:102:0', name: 'Notes' }]);
  const fresh = catalog.availability('window:102:0'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(mock.calls.at(-1).payload.target, { hwnd: '102', pid: 43, started: '901' });
  mock.children.at(-1).stdout.write('{"id":"1","available":true}\n');
  assert.deepEqual(await fresh, { available: true }); catalog.reset();
});

test('native availability checks identity and minimized state with mock Win32 only, never restoring or enumerating', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-catalog.ps1', import.meta.url), 'utf8');
  const availability = source.slice(source.indexOf('function Read-WindowAvailability'), source.indexOf("if ($request.action -eq 'availability')"));
  const fixture = [
    "$ErrorActionPreference='Stop'",
    `Add-Type -TypeDefinition 'public static class RelayWindowCatalog {
      public static bool Exists=true, Minimized=false, Visible=true;
      public static uint Pid=42;
      public static bool IsWindow(System.IntPtr h) { return Exists; }
      public static bool IsIconic(System.IntPtr h) { return Minimized; }
      public static bool Eligible(System.IntPtr h) { return Visible; }
      public static uint GetWindowThreadProcessId(System.IntPtr h, out uint pid) { pid=Pid; return 1; }
    }'`,
    "$script:Started=900L; $script:AppName='chrome'",
    "function Get-Process { param($Id,$ErrorAction); return @{StartTime=[DateTime]::new($script:Started); ProcessName=$script:AppName} }",
    availability,
    "$expected=@{hwnd='101';pid=42;started='900'}",
    '$results=@((Read-WindowAvailability $expected))',
    '[RelayWindowCatalog]::Minimized=$true; $results+=Read-WindowAvailability $expected',
    '[RelayWindowCatalog]::Minimized=$false; [RelayWindowCatalog]::Visible=$false; $results+=Read-WindowAvailability $expected',
    '[RelayWindowCatalog]::Visible=$true; [RelayWindowCatalog]::Pid=43; $results+=Read-WindowAvailability $expected',
    '[RelayWindowCatalog]::Pid=42; $script:Started=901L; $results+=Read-WindowAvailability $expected',
    "$script:Started=900L; $script:AppName='Fixer'; $results+=Read-WindowAvailability $expected",
    "$script:AppName='chrome'; [RelayWindowCatalog]::Exists=$false; $results+=Read-WindowAvailability $expected",
    'ConvertTo-Json -InputObject $results -Compress',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', fixture], { windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const statuses = JSON.parse(result.stdout.trim());
  assert.deepEqual(statuses.slice(0, 3), [{ available: true }, { available: false, reason: 'minimized' }, { available: false, reason: 'unavailable' }]);
  for (const status of statuses.slice(3)) assert.deepEqual(status, { available: false, reason: 'unavailable', invalidated: true });
});

test('production availability line protocol handles multiple stdin requests and EOF, and exits on identity loss with fake Win32', { skip: process.platform !== 'win32' }, () => {
  const source = readFileSync(new URL('../electron/window-catalog.ps1', import.meta.url), 'utf8');
  const declarationStart = source.indexOf("Add-Type -TypeDefinition @'"), declarationEnd = source.indexOf("'@", declarationStart) + 2;
  assert.ok(declarationStart >= 0 && declarationEnd > declarationStart);
  const run = loseIdentity => {
    // Replace the complete P/Invoke declaration. All production request parsing,
    // binding, ReadLine/WriteLine/flush/EOF handling and availability logic remain.
    const fakeNative = `Add-Type -TypeDefinition @'
public static class RelayWindowCatalog {
  private static int checks;
  public static bool IsWindow(System.IntPtr h) { checks++; return h.ToInt64()==101; }
  public static bool IsIconic(System.IntPtr h) { return false; }
  public static bool Eligible(System.IntPtr h) { return true; }
  public static uint GetWindowThreadProcessId(System.IntPtr h, out uint pid) {
    pid=${loseIdentity ? '(checks > 1 ? 43u : 42u)' : '42u'}; return 1;
  }
  public static System.IntPtr[] Windows() { throw new System.Exception("Enumeration forbidden"); }
  public static bool ShowWindowAsync(System.IntPtr h, int command) { throw new System.Exception("Restore forbidden"); }
}
'@
function Get-Process { param($Id,$ErrorAction); return @{StartTime=[DateTime]::new(900L); ProcessName='chrome'} }`;
    const script = source.slice(0, declarationStart) + fakeNative + source.slice(declarationEnd);
    const requests = [
      { action: 'availability', id: '1', target: { hwnd: '101', pid: 42, started: '900' } },
      { action: 'availability', id: '2' },
      ...(loseIdentity ? [{ action: 'availability', id: '3' }] : []),
    ];
    return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, encoding: 'utf8', timeout: nativeFixtureTimeoutMs, input: requests.map(value => JSON.stringify(value)).join('\n') + '\n',
    });
  };
  const healthy = run(false);
  assert.equal(healthy.status, 0, healthy.stderr || String(healthy.error));
  assert.deepEqual(healthy.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)), [
    { id: '1', available: true }, { id: '2', available: true },
  ], 'Two requests receive separate JSON lines and EOF terminates the helper.');
  const replaced = run(true);
  assert.equal(replaced.status, 0, replaced.stderr || String(replaced.error));
  assert.deepEqual(replaced.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)), [
    { id: '1', available: true }, { id: '2', available: false, reason: 'unavailable', invalidated: true },
  ], 'Identity loss invalidates the bound helper; even already-buffered later requests are ignored.');
});
