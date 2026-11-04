param([Parameter(Mandatory=$true)][int]$OwnerPid, [Parameter(Mandatory=$true)][string]$LogPath)
$ErrorActionPreference = 'Stop'
$owner = Get-Process -Id $OwnerPid -ErrorAction Stop
$deadline = [DateTime]::UtcNow.AddHours(2).AddMinutes(2)
while (-not $owner.HasExited -and [DateTime]::UtcNow -lt $deadline) {
  $values = & "$env:SystemRoot\System32\nvidia-smi.exe" '--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu' '--format=csv,noheader,nounits'
  if ($LASTEXITCODE -eq 0) {
    $entry = [ordered]@{ at = [DateTime]::UtcNow.ToString('o'); gpus = @($values | ForEach-Object {
      $parts = $_ -split ',' | ForEach-Object { $_.Trim() }
      [ordered]@{ memoryUsedMiB = $parts[0]; memoryTotalMiB = $parts[1]; utilizationPercent = $parts[2]; temperatureC = $parts[3] }
    }) }
    Add-Content -LiteralPath $LogPath -Value ($entry | ConvertTo-Json -Compress -Depth 4)
  }
  Start-Sleep -Seconds 30
  $owner.Refresh()
}
