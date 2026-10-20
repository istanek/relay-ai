$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RelayWindowInput {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; public POINT(int x, int y) { X=x; Y=y; } }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk,wScan; public uint dwFlags,time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION data; }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll")] public static extern int DwmFlush();
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static void Check(IntPtr h) {
    if (!IsWindow(h) || !IsWindowVisible(h) || IsIconic(h) || GetAncestor(GetForegroundWindow(),2)!=h) throw new Exception("Window lost focus");
    foreach(int key in new int[]{16,17,18,91,92}) if(GetAsyncKeyState(key)<0) throw new Exception("Release modifier keys first");
  }
  public static void Pair(IntPtr h, INPUT down, INPUT up) {
    Check(h); if (SendInput(2,new INPUT[]{down,up},Marshal.SizeOf(typeof(INPUT)))!=2) {
      SendInput(1,new INPUT[]{up},Marshal.SizeOf(typeof(INPUT))); throw new Exception("Input denied; inspect before retrying");
    }
  }
  public static void Click(IntPtr h, int x, int y) {
    Check(h); if(GetAncestor(WindowFromPoint(new POINT(x,y)),2)!=h) throw new Exception("Target covered");
    if(!SetCursorPos(x,y)) throw new Exception("Cursor denied");
    INPUT a=new INPUT(), b=new INPUT(); a.data.mi.dwFlags=2; b.data.mi.dwFlags=4; Pair(h,a,b);
  }
  public static void CheckBounds(IntPtr h, RECT expected) {
    RECT current;
    if(DwmGetWindowAttribute(h,9,out current,Marshal.SizeOf(typeof(RECT)))!=0 || current.Left!=expected.Left || current.Top!=expected.Top || current.Right!=expected.Right || current.Bottom!=expected.Bottom) throw new Exception("Window moved or resized");
  }
  public static INPUT PointerMove(int x, int y) {
    int left=GetSystemMetrics(76), top=GetSystemMetrics(77), width=GetSystemMetrics(78), height=GetSystemMetrics(79);
    long offsetX=(long)x-left, offsetY=(long)y-top;
    if(width<=0 || height<=0 || offsetX<0 || offsetY<0 || offsetX>=width || offsetY>=height) throw new Exception("Point outside virtual desktop");
    INPUT move=new INPUT();
    // SendInput absolute coordinates cover the virtual desktop, including monitors
    // left/above the primary one. Ceil avoids rounding into the preceding pixel;
    // min 1 follows Chromium's Windows edge workaround (event_creation_utils.cc).
    move.data.mi.dx=Math.Min(65535,Math.Max(1,(int)Math.Ceiling(offsetX*65536.0/width)));
    move.data.mi.dy=Math.Min(65535,Math.Max(1,(int)Math.Ceiling(offsetY*65536.0/height)));
    move.data.mi.dwFlags=0x0001|0x8000|0x4000|0x2000; // MOVE, ABSOLUTE, VIRTUALDESK, MOVE_NOCOALESCE
    return move;
  }
  public static void CheckPointer(IntPtr h, int x, int y) {
    POINT actual;
    if(!GetCursorPos(out actual) || actual.X!=x || actual.Y!=y) throw new Exception("Cursor did not reach the approved point");
    if(GetAncestor(WindowFromPoint(actual),2)!=h) throw new Exception("Target covered");
  }
  public static void Scroll(IntPtr h, int x, int y, int steps, RECT expected) {
    if(steps==0 || steps < -10 || steps > 10) throw new Exception("Invalid scroll");
    Check(h); CheckBounds(h,expected);
    // Foreground HWND/z-order can update before DWM presents the uncovered window.
    // A wheel sent in that gap may be accepted by SendInput but reach no window.
    // Wait for composition, then recheck the approved target before sending input.
    if(DwmFlush()!=0) throw new Exception("Window composition unavailable");
    Check(h); CheckBounds(h,expected);
    if(GetAncestor(WindowFromPoint(new POINT(x,y)),2)!=h) throw new Exception("Target covered");
    INPUT move=PointerMove(x,y);
    int inputSize=Marshal.SizeOf(typeof(INPUT));
    if(SendInput(1,new INPUT[]{move},inputSize)!=1) throw new Exception("Pointer input denied");
    // An accepted move can still be clipped or queued. Confirm the physical
    // cursor, not merely the requested point, before any wheel event is sent.
    for(int attempt=0;attempt<20;attempt++) {
      Check(h);
      POINT actual;
      if(!GetCursorPos(out actual)) throw new Exception("Cursor unavailable");
      if(actual.X==x && actual.Y==y) break;
      System.Threading.Thread.Sleep(10);
    }
    CheckPointer(h,x,y);
    Check(h); CheckBounds(h,expected);
    INPUT currentMove=PointerMove(x,y);
    if(currentMove.data.mi.dx!=move.data.mi.dx || currentMove.data.mi.dy!=move.data.mi.dy) throw new Exception("Desktop geometry changed");
    INPUT wheel=new INPUT(); wheel.data.mi.dwFlags=0x800; wheel.data.mi.mouseData=unchecked((uint)(steps*120));
    // Repeat the confirmed move in the same ordered batch as the wheel so other
    // input cannot be inserted between positioning and scrolling. No click fallback.
    if(SendInput(2,new INPUT[]{move,wheel},inputSize)!=2) throw new Exception("Scroll input incomplete; inspect before retrying");
  }
  public static void Key(IntPtr h, ushort key, bool unicode) {
    INPUT a=new INPUT(), b=new INPUT(); a.type=b.type=1;
    if(unicode) { a.data.ki.wScan=b.data.ki.wScan=key; a.data.ki.dwFlags=4; b.data.ki.dwFlags=6; }
    else { a.data.ki.wVk=b.data.ki.wVk=key; b.data.ki.dwFlags=2; }
    Pair(h,a,b);
  }
}
'@
function Get-RelayWindowIdentity([IntPtr]$handle) {
if (-not [RelayWindowInput]::IsWindow($handle)) { throw 'Window no longer exists' }
if (-not [RelayWindowInput]::IsWindowVisible($handle)) { throw 'Window is hidden' }
if ([RelayWindowInput]::IsIconic($handle)) { throw 'Window is minimized' }
$windowPid = [uint32]0
if ([RelayWindowInput]::GetWindowThreadProcessId($handle, [ref]$windowPid) -eq 0 -or $windowPid -eq 0) { throw 'Window process unavailable' }
try {
  $processInfo = Get-Process -Id $windowPid
  $processPath = $processInfo.Path
  $processStarted = $processInfo.StartTime.Ticks
  if (-not $processPath -or -not $processStarted) { throw 'Window process unavailable' }
} catch { throw 'Window process unavailable' }
$rect = New-Object RelayWindowInput+RECT
if ([RelayWindowInput]::DwmGetWindowAttribute($handle,9,[ref]$rect,16) -ne 0 -or $rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { throw 'Window bounds unavailable' }
return @{ hwnd=[string]$handle.ToInt64(); pid=$windowPid; executable=$processPath; started=[string]$processStarted; left=$rect.Left; top=$rect.Top; right=$rect.Right; bottom=$rect.Bottom }
}
try {
if ([RelayWindowInput]::SetThreadDpiAwarenessContext([IntPtr]::new(-4)) -eq [IntPtr]::Zero) { throw 'Physical desktop coordinates unavailable' }
$handle = [IntPtr]::new([long]$request.hwnd)
$target = Get-RelayWindowIdentity $handle
if ($request.action -eq 'inspect') { $target | ConvertTo-Json -Compress; exit 0 }
foreach ($field in $target.Keys) { if ([string]$target[$field] -cne [string]$request.target.$field) { throw 'Window changed' } }
if ($request.action -eq 'restore-focus') {
  # Never raise Relay over a different app the user switched to. This operation
  # carries no input, and only accepts the original, still-visible app window.
  if ([RelayWindowInput]::GetAncestor([RelayWindowInput]::GetForegroundWindow(),2) -ne $handle) { @{ restored=$false } | ConvertTo-Json -Compress; exit 0 }
  $returnHandle = [IntPtr]::new([long]$request.returnTarget.hwnd)
  $returnTarget = Get-RelayWindowIdentity $returnHandle
  foreach ($field in $returnTarget.Keys) { if ([string]$returnTarget[$field] -cne [string]$request.returnTarget.$field) { throw 'Window changed' } }
  if ($returnTarget.pid -ne $request.ownerPid -or $returnHandle -eq $handle) { throw 'Window changed' }
  if ([RelayWindowInput]::GetAncestor([RelayWindowInput]::GetForegroundWindow(),2) -ne $handle) { @{ restored=$false } | ConvertTo-Json -Compress; exit 0 }
  @{ restored=[RelayWindowInput]::SetForegroundWindow($returnHandle) } | ConvertTo-Json -Compress
  exit 0
}
if ($request.action -notin @('scroll','click','type','key')) { throw 'Invalid action' }
$rect = New-Object RelayWindowInput+RECT
$rect.Left=$target.left; $rect.Top=$target.top; $rect.Right=$target.right; $rect.Bottom=$target.bottom
if ($request.action -in @('scroll','click')) {
  if ($null -eq $request.x -or $null -eq $request.y -or $request.x -lt 0 -or $request.x -gt 1000 -or $request.y -lt 0 -or $request.y -gt 1000) { throw 'Invalid point' }
  $pointX = $rect.Left + [int](($rect.Right-$rect.Left-1)*$request.x/1000)
  $pointY = $rect.Top + [int](($rect.Bottom-$rect.Top-1)*$request.y/1000)
}
if ($request.action -eq 'scroll' -and ($null -eq $request.steps -or $request.steps -eq 0 -or [Math]::Abs($request.steps) -gt 10)) { throw 'Invalid scroll' }
if ($request.action -eq 'type' -and ($request.text.Length -gt 2000 -or $request.text -match '[\x00-\x1f\x7f]')) { throw 'Use key actions separately from text' }
$keys = @{ Enter=13; Tab=9; Escape=27; Backspace=8; Delete=46; Up=38; Down=40; Left=37; Right=39; PageUp=33; PageDown=34; Home=36; End=35 }
if ($request.action -eq 'key' -and -not $keys.ContainsKey([string]$request.key)) { throw 'Invalid key' }
$focusReturn = $null
if ($request.returnHwnd) {
  try {
    $returnHandle = [IntPtr]::new([long]$request.returnHwnd)
    if ($returnHandle -ne $handle -and [RelayWindowInput]::GetAncestor([RelayWindowInput]::GetForegroundWindow(),2) -eq $returnHandle) {
      $candidate = Get-RelayWindowIdentity $returnHandle
      if ($candidate.pid -eq $request.ownerPid) { $focusReturn = $candidate }
    }
  } catch { $focusReturn = $null }
}
if (-not [RelayWindowInput]::SetForegroundWindow($handle)) { throw 'Cannot focus selected window' }
[RelayWindowInput]::Check($handle)
  switch ($request.action) {
    'click' { [RelayWindowInput]::Click($handle,$pointX,$pointY) }
    'scroll' { [RelayWindowInput]::Scroll($handle,$pointX,$pointY,[int]$request.steps,$rect) }
    'type' { foreach ($character in $request.text.ToCharArray()) { [RelayWindowInput]::Key($handle,[uint16]$character,$true) } }
    'key' { [RelayWindowInput]::Key($handle,[uint16]$keys[[string]$request.key],$false) }
  }
$result = @{ sent=$true; action=$request.action; delivery='queued'; visualChangeVerified=$false; verification='Input was queued. Read the shared screen again and compare it with the previous frame before claiming the action worked.' }
if ($request.action -eq 'scroll') {
  $result.pointer = @{ x=$pointX; y=$pointY }; $result.wheelDelta = [int]$request.steps*120
}
if ($focusReturn) { $result._focusReturn = $focusReturn }
$result | ConvertTo-Json -Compress
} catch {
  $failure = $_.Exception
  while ($failure.InnerException) { $failure = $failure.InnerException }
  # Only fixed diagnostic codes leave this helper; never expose process paths or shell errors.
  $knownErrors = @{
    'Window is minimized'='window_minimized'
    'Window no longer exists'='window_missing'
    'Window is hidden'='window_hidden'
    'Window process unavailable'='process_unavailable'
    'Physical desktop coordinates unavailable'='dpi_unavailable'
    'Window bounds unavailable'='bounds_unavailable'
    'Window changed'='target_changed'
    'Cannot focus selected window'='focus_denied'
    'Window composition unavailable'='composition_unavailable'
    'Cursor did not reach the approved point'='cursor_not_reached'
    'Cursor unavailable'='cursor_unavailable'
    'Target covered'='target_covered'
    'Window moved or resized'='window_changed'
    'Desktop geometry changed'='desktop_changed'
    'Point outside virtual desktop'='desktop_changed'
    'Window lost focus'='focus_lost'
    'Release modifier keys first'='modifier_pressed'
    'Pointer input denied'='pointer_denied'
    'Scroll input incomplete; inspect before retrying'='scroll_incomplete'
  }
  $code = $knownErrors[$failure.Message]
  if (-not $code) { $code='input_failed' }
  @{ error_code=$code; delivery='unknown' } | ConvertTo-Json -Compress
  exit 1
}
