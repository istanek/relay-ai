param([Parameter(Mandatory=$true)][int]$OwnerPid)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RelaySoakWake {
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern uint SetThreadExecutionState(uint flags);
}
'@
$owner = Get-Process -Id $OwnerPid -ErrorAction Stop
if ([RelaySoakWake]::SetThreadExecutionState([uint32]2147483649) -eq 0) { throw 'Could not prevent system sleep for the test.' }
try { [void]$owner.WaitForExit(7300000) }
finally { [void][RelaySoakWake]::SetThreadExecutionState([uint32]2147483648) }
