$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadLine() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RelayWindowCatalog {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint flag);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder text, int size);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint affinity);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out uint value, int size);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int command);
  public static bool Eligible(IntPtr h) {
    if(!IsWindowVisible(h) || GetWindow(h,4)!=IntPtr.Zero) return false;
    uint cloaked=0, affinity=0;
    if(DwmGetWindowAttribute(h,14,out cloaked,4)==0 && cloaked!=0) return false;
    if(GetWindowDisplayAffinity(h,out affinity) && affinity!=0) return false;
    return true;
  }
  public static IntPtr[] Windows() {
    var result=new List<IntPtr>();
    EnumWindows((h,p)=>{if(Eligible(h)) result.Add(h);return true;},IntPtr.Zero);
    return result.ToArray();
  }
  public static string Title(IntPtr h) { var text=new StringBuilder(1024); GetWindowText(h,text,text.Capacity); return text.ToString(); }
}
'@
function Read-WindowMetadata([IntPtr]$handle) {
  if (-not [RelayWindowCatalog]::Eligible($handle)) { return $null }
  $windowPid=[uint32]0
  [void][RelayWindowCatalog]::GetWindowThreadProcessId($handle,[ref]$windowPid)
  try { $processInfo=Get-Process -Id $windowPid -ErrorAction Stop; $started=[string]$processInfo.StartTime.Ticks } catch { return $null }
  $title=[RelayWindowCatalog]::Title($handle)
  if ([string]::IsNullOrWhiteSpace($title)) { return $null }
  return @{ hwnd=[string]$handle.ToInt64(); pid=[int]$windowPid; started=$started; name=$title; application=$processInfo.ProcessName; minimized=[RelayWindowCatalog]::IsIconic($handle) }
}
function Read-WindowAvailability($expected) {
  $handle=[IntPtr]::new([long]$expected.hwnd)
  if (-not [RelayWindowCatalog]::IsWindow($handle)) { return @{ available=$false; reason='unavailable'; invalidated=$true } }
  $windowPid=[uint32]0
  [void][RelayWindowCatalog]::GetWindowThreadProcessId($handle,[ref]$windowPid)
  if ([string]$windowPid -cne [string]$expected.pid) { return @{ available=$false; reason='unavailable'; invalidated=$true } }
  try { $processInfo=Get-Process -Id $windowPid -ErrorAction Stop; $started=[string]$processInfo.StartTime.Ticks } catch { return @{ available=$false; reason='unavailable'; invalidated=$true } }
  if ($started -cne [string]$expected.started -or $processInfo.ProcessName -match '^(Relay AI|Fixer|electron)$') { return @{ available=$false; reason='unavailable'; invalidated=$true } }
  if ([RelayWindowCatalog]::IsIconic($handle)) { return @{ available=$false; reason='minimized' } }
  if (-not [RelayWindowCatalog]::Eligible($handle)) { return @{ available=$false; reason='unavailable' } }
  return @{ available=$true }
}
if ($request.action -eq 'availability') {
  # One selected identity per helper. This path never enumerates, restores,
  # focuses, captures or sends input. Add-Type is paid once, not per frame.
  $expected=$request.target
  if ([string]$expected.hwnd -notmatch '^[1-9]\d*$' -or [string]$expected.pid -notmatch '^[1-9]\d*$' -or [string]$expected.started -notmatch '^\d+$') { throw 'Invalid window identity' }
  while ($null -ne $request) {
    if ($request.action -ne 'availability' -or [string]$request.id -notmatch '^[1-9]\d{0,14}$') { throw 'Invalid availability request' }
    if ($null -ne $request.target) { foreach ($field in @('hwnd','pid','started')) { if ([string]$request.target.$field -cne [string]$expected.$field) { throw 'Window identity changed' } } }
    $status=Read-WindowAvailability $expected
    $status.id=[string]$request.id
    [Console]::Out.WriteLine(($status | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    if ($status.invalidated) { exit 0 }
    $line=[Console]::In.ReadLine()
    if ($null -eq $line) { exit 0 }
    if ($line.Length -gt 1024) { throw 'Availability request too long' }
    $request=$line | ConvertFrom-Json
  }
  exit 0
}
if ($request.action -eq 'list') {
  $items=@(foreach ($handle in [RelayWindowCatalog]::Windows()) { $item=Read-WindowMetadata $handle; if ($null -ne $item) { $item } })
  ConvertTo-Json -InputObject $items -Compress
  exit 0
}
if ($request.action -ne 'restore' -or [string]$request.target.hwnd -notmatch '^\d+$') { throw 'Invalid restore request' }
$handle=[IntPtr]::new([long]$request.target.hwnd)
$target=Read-WindowMetadata $handle
if ($null -eq $target -or $target.application -match '^(Relay AI|Fixer|electron)$') { throw 'Window is no longer available to restore' }
foreach ($field in @('hwnd','pid','started')) { if ([string]$target[$field] -cne [string]$request.target.$field) { throw 'Window identity changed' } }
# The picker is a snapshot: the user may already have restored this exact window
# from the taskbar. Refresh its capture choices without moving or focusing it.
if (-not $target.minimized) { @{ restored=$false; alreadyVisible=$true } | ConvertTo-Json -Compress; exit 0 }
# Restoring an explicitly chosen taskbar window is not permission to capture it.
# The UI must enumerate Electron sources again and ask for a fresh selection.
if (-not [RelayWindowCatalog]::ShowWindowAsync($handle,9)) { throw 'Could not restore window' }
$deadline=[DateTime]::UtcNow.AddSeconds(2)
while ([RelayWindowCatalog]::IsIconic($handle) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 50 }
$restored=Read-WindowMetadata $handle
if ($null -eq $restored -or $restored.minimized) { throw 'Window did not finish restoring; refresh the picker' }
foreach ($field in @('hwnd','pid','started')) { if ([string]$restored[$field] -cne [string]$request.target.$field) { throw 'Window identity changed' } }
@{ restored=$true } | ConvertTo-Json -Compress
