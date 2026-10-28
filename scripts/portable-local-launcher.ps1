param([switch]$PrepareOnly, [string]$DestinationBase, [switch]$RegisterApp, [string]$ProgramsDirectory, [string]$RegistrySubKey)
$ErrorActionPreference = 'Stop'
# A fresh portable profile has no module discovery cache. These are the only
# built-in modules the launcher needs; load their manifests directly.
foreach ($moduleName in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility')) {
    Import-Module ([IO.Path]::Combine($PSHOME,'Modules',$moduleName,($moduleName + '.psd1')))
}
Set-StrictMode -Version Latest
# Windows PowerShell 5 hosts .NET Framework with legacy MAX_PATH defaults. These
# switches affect this process only, before any launcher file I/O, and allow the
# nested native addon paths in a long local application-data directory.
[AppContext]::SetSwitch('Switch.System.IO.UseLegacyPathHandling', $false)
[AppContext]::SetSwitch('Switch.System.IO.BlockLongPaths', $false)

# Runs before Electron: a single sequential USB copy, followed by local startup.
# The cache retains its own history and encrypted connection; a later launch never
# restores a forgotten key or overwrites local settings from the USB original.
function Native-Path([string]$Path) {
    $absolute = [IO.Path]::GetFullPath($Path)
    if ($absolute.StartsWith('\\')) { throw 'Choose a local drive.' }
    return '\\?\' + $absolute
}
function Assert-PlainPath([string]$Path, [bool]$File = $false) {
    $absolute = [IO.Path]::GetFullPath($Path)
    if ($absolute.StartsWith('\\')) { throw 'Choose a local drive.' }
    $current = $absolute
    while ($current) {
        $item = Get-Item -LiteralPath (Native-Path $current) -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Fixer folders cannot use links or junctions.' }
        $parent = [IO.Path]::GetDirectoryName($current.TrimEnd('\'))
        if ($current -eq [IO.Path]::GetPathRoot($absolute)) { break }
        if (!$parent) { $parent = [IO.Path]::GetPathRoot($absolute) }
        $current = $parent
    }
    $item = Get-Item -LiteralPath (Native-Path $absolute) -Force
    if ($File -eq [bool]$item.PSIsContainer) { throw 'Unexpected Fixer file or folder.' }
}
function Ensure-Directory([string]$Path) {
    if (Test-Path -LiteralPath (Native-Path $Path)) { Assert-PlainPath $Path; return }
    $parent = [IO.Path]::GetDirectoryName($Path)
    Ensure-Directory $parent
    [void][IO.Directory]::CreateDirectory((Native-Path $Path))
    Assert-PlainPath $Path
}
function Resolve-Entry([string]$Root, [string]$Name) {
    if (!$Name -or $Name.Length -gt 1500 -or $Name -match '[\\:\x00-\x1f*?"<>|]') { throw 'Invalid local-copy file path.' }
    foreach ($part in $Name.Split('/')) {
        if (!$part -or $part -in @('.', '..') -or $part -match '[. ]$' -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])($|\.)') { throw 'Invalid local-copy file path.' }
    }
    if (!$Name.StartsWith('runtime/') -and $Name -notin @('Start Fixer.cmd', 'README.txt')) { throw 'Unexpected local-copy file.' }
    return [IO.Path]::Combine($Root, $Name.Replace('/', '\'))
}
function Read-Json([string]$Path, [long]$Limit) {
    Assert-PlainPath $Path $true
    if ((Get-Item -LiteralPath (Native-Path $Path)).Length -gt $Limit) { throw 'Fixer metadata is too large.' }
    return [IO.File]::ReadAllText((Native-Path $Path)) | ConvertFrom-Json
}
function Hash-File([string]$Path) {
    # Get-FileHash is a module-provided function and may be unavailable before a
    # clean portable process has loaded its modules. Use the built-in framework.
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::Open((Native-Path $Path),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
        finally { $stream.Dispose() }
    } finally { $hash.Dispose() }
}
function Assert-Base64($Value, [int]$Minimum, [int]$Maximum) {
    if ($Value -isnot [string] -or $Value.Length -lt (4 * [Math]::Ceiling($Minimum / 3.0)) -or $Value.Length -gt (4 * [Math]::Ceiling($Maximum / 3.0)) -or $Value -cnotmatch '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$') { throw 'Unsupported encrypted connection.' }
    $bytes = [Convert]::FromBase64String($Value)
    if ($bytes.Length -lt $Minimum -or $bytes.Length -gt $Maximum -or [Convert]::ToBase64String($bytes) -cne $Value) { throw 'Unsupported encrypted connection.' }
}
function Get-ConnectionProfile($Settings) {
    if ($Settings -isnot [PSCustomObject]) { throw 'Unexpected portable connection profile.' }
    $names = @($Settings.PSObject.Properties.Name)
    if ($names -notcontains 'version' -or $names -notcontains 'connection' -or $Settings.version -isnot [int] -or $Settings.version -ne 1 -or @($names | Where-Object { $_ -notin @('version','connection','vault','requiresKey') }).Count -gt 0) { throw 'Unexpected portable connection profile.' }
    $connection = $Settings.connection
    if ($connection -isnot [PSCustomObject]) { throw 'Invalid public connection settings.' }
    $publicNames = @($connection.PSObject.Properties.Name)
    if (@($publicNames | Where-Object { $_ -notin @('baseUrl','model','type','label') }).Count -gt 0) { throw 'Portable profile must not contain a plaintext key.' }
    foreach ($name in @('baseUrl','model','type')) {
        if ($publicNames -notcontains $name -or $connection.$name -isnot [string] -or !$connection.$name.Trim() -or $connection.$name -match '[\x00-\x1f\x7f]') { throw 'Invalid public connection settings.' }
    }
    [Uri]$url = $null
    if ($connection.baseUrl.Length -gt 2048 -or ![Uri]::TryCreate($connection.baseUrl,[UriKind]::Absolute,[ref]$url) -or $url.Scheme -notin @('http','https') -or !$url.Host -or $url.UserInfo -or $connection.baseUrl -match '[?#]') { throw 'Invalid public connection URL.' }
    if ($connection.model.Length -gt 300 -or $connection.type -cnotin @('openai','ollama','anthropic')) { throw 'Invalid public connection settings.' }
    if ($publicNames -contains 'label' -and ($connection.label -isnot [string] -or $connection.label.Length -gt 200 -or $connection.label -match '[\x00-\x1f\x7f]')) { throw 'Invalid public connection label.' }
    $public = @{ baseUrl=$connection.baseUrl; model=$connection.model; type=$connection.type }
    if ($publicNames -contains 'label') { $public.label = $connection.label }
    $result = @{ version=1; connection=$public }
    if ($names -contains 'requiresKey') {
        if ($Settings.requiresKey -isnot [bool]) { throw 'Invalid portable connection profile.' }
        $result.requiresKey = $Settings.requiresKey
    }
    if ($names -contains 'vault') {
        $vault = $Settings.vault
        if ($vault -isnot [PSCustomObject]) { throw 'Unsupported encrypted connection.' }
        $vaultNames = @($vault.PSObject.Properties.Name)
        $expected = @('format','version','kdf','salt','iv','tag','data')
        if ($vaultNames.Count -ne $expected.Count -or @($expected | Where-Object { $vaultNames -cnotcontains $_ }).Count -gt 0 -or $vault.format -cne 'spark-portable-connection' -or $vault.version -isnot [int] -or $vault.version -ne 1 -or $vault.kdf -cne 'scrypt') { throw 'Unsupported encrypted connection.' }
        Assert-Base64 $vault.salt 16 16
        Assert-Base64 $vault.iv 12 12
        Assert-Base64 $vault.tag 16 16
        Assert-Base64 $vault.data 1 65536
        $result.vault = @{ format=$vault.format; version=1; kdf=$vault.kdf; salt=$vault.salt; iv=$vault.iv; tag=$vault.tag; data=$vault.data }
    }
    return $result
}

$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$staging = $null
$operationMutex = $null
$operationLocked = $false
$ownedFiles = [Collections.Generic.List[string]]::new()
$ownedDirectories = [Collections.Generic.List[string]]::new()
try {
    Assert-PlainPath $source
    $recordPath = Join-Path $source 'portable-manifest.json'
    $record = Read-Json $recordPath 65536
    if ($record.format -ne 'spark-fixer-portable' -or $record.version -ne 1 -or $record.exportId -notmatch '^[a-f0-9-]{36}$') { throw 'Export a fresh complete Fixer folder from Relay AI first.' }
    $recipePath = Join-Path $source 'runtime\local-copy-files.json'
    $recipe = Read-Json $recipePath 33554432
    if ($recipe.format -ne 'spark-fixer-local-copy' -or $recipe.version -ne 1 -or $recipe.buildId -ne $record.buildId -or $recipe.architecture -ne $record.architecture) { throw 'The Fixer runtime and export record do not match.' }
    $entries = @($recipe.files)
    if (!$entries.Count -or $entries.Count -gt 50000) { throw 'Invalid local-copy file list.' }
    $seen = @{}
    [long]$total = 0
    foreach ($entry in $entries) {
        [void](Resolve-Entry $source $entry.path)
        if ($seen.ContainsKey($entry.path) -or $entry.sha256 -notmatch '^[a-f0-9]{64}$' -or $entry.size -lt 0 -or $entry.size -gt 34359738368) { throw 'Invalid local-copy file entry.' }
        $seen[$entry.path] = $true; $total += $entry.size
    }
    if ($total -gt 34359738368 -or !$seen.ContainsKey('runtime/Fixer.exe') -or !$seen.ContainsKey('runtime/resources/app.asar')) { throw 'Incomplete Fixer local-copy recipe.' }
    if (!$DestinationBase) { $DestinationBase = Join-Path $env:LOCALAPPDATA 'Relay AI\Fixer' }
    $base = [IO.Path]::GetFullPath($DestinationBase)
    # The registration/uninstaller uses this same mutex. A nested registration
    # call on this PowerShell thread can enter it again; another launch/removal
    # must wait for the current runtime operation to finish.
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $baseHash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($base.TrimEnd('\').ToLowerInvariant()))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
    $operationMutex = [Threading.Mutex]::new($false, ('Local\RelayAI.Fixer.' + $baseHash))
    try { $operationLocked = $operationMutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $operationLocked = $true }
    if (!$operationLocked) { throw 'Fixer is being installed or removed. Try again when that operation finishes.' }
    Ensure-Directory $base
    $target = Join-Path $base $record.exportId
    $recipeHash = Hash-File $recipePath
    $restoring = $false
    if (Test-Path -LiteralPath (Native-Path $target)) {
        Assert-PlainPath $target
        $existing = Read-Json (Join-Path $target 'local-copy.json') 65536
        if ($existing.exportId -ne $record.exportId -or $existing.recipeSha256 -ne $recipeHash) { throw 'The existing local copy does not match this export. Use a fresh export.' }
        $restoring = $existing.PSObject.Properties.Name -contains 'runtimeRemoved' -and $existing.runtimeRemoved -is [bool] -and $existing.runtimeRemoved
    }
    if ($restoring -or !(Test-Path -LiteralPath (Native-Path $target))) {
        $staging = Join-Path $base ($record.exportId + '.' + [Guid]::NewGuid().ToString('N') + '.partial')
        if (Test-Path -LiteralPath (Native-Path $staging)) { throw 'A temporary copy already exists.' }
        [void][IO.Directory]::CreateDirectory((Native-Path $staging)); $ownedDirectories.Add($staging)
        function New-CopyParent([string]$Path) {
            $parent = [IO.Path]::GetDirectoryName($Path)
            if (!(Test-Path -LiteralPath (Native-Path $parent))) { New-CopyParent $parent; [void][IO.Directory]::CreateDirectory((Native-Path $parent)); $ownedDirectories.Add($parent) }
            Assert-PlainPath $parent
        }
        [long]$completed = 0
        Write-Host 'Preparing Fixer on this computer. The first copy may take a little while.'
        $buffer = New-Object byte[] 1048576
        foreach ($entry in $entries) {
            $inputPath = Resolve-Entry $source $entry.path
            $outputPath = Resolve-Entry $staging $entry.path
            Assert-PlainPath $inputPath $true
            if ((Get-Item -LiteralPath (Native-Path $inputPath)).Length -ne $entry.size) { throw 'Fixer source size does not match its export.' }
            New-CopyParent $outputPath
            $inputFile = [IO.File]::Open((Native-Path $inputPath), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
            try {
                $outputFile = [IO.File]::Open((Native-Path $outputPath), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                $ownedFiles.Add($outputPath)
                try {
                    while (($count = $inputFile.Read($buffer, 0, $buffer.Length)) -gt 0) {
                        $outputFile.Write($buffer, 0, $count); $completed += $count
                        Write-Progress -Activity 'Copying Fixer to this computer' -Status ('{0:N0} of {1:N0} MB' -f ($completed / 1MB), ($total / 1MB)) -PercentComplete ([Math]::Min(99, [int](100 * $completed / [Math]::Max(1, $total))))
                    }
                    $outputFile.Flush($true)
                } finally { $outputFile.Dispose() }
            } finally { $inputFile.Dispose() }
            if ((Hash-File $outputPath) -ne $entry.sha256) { throw 'Fixer integrity check failed. Export it again.' }
        }
        foreach ($pair in @(@($recipePath, 'runtime\local-copy-files.json'), @($recordPath, 'portable-manifest.json'))) {
            $destination = Join-Path $staging $pair[1]
            New-CopyParent $destination
            [IO.File]::Copy((Native-Path $pair[0]), (Native-Path $destination), $false); $ownedFiles.Add($destination)
        }
        # Seed only the encrypted/public connection, never USB chats, logs, browser
        # data or filesystem grants. Existing local profiles are never reseeded.
        $profile = Join-Path $source 'profile\portable.json'
        if (!$restoring -and (Test-Path -LiteralPath (Native-Path $profile))) {
            $settings = Get-ConnectionProfile (Read-Json $profile 131072)
            $destination = Join-Path $staging 'profile\portable.json'; New-CopyParent $destination
            $bytes = [Text.Encoding]::UTF8.GetBytes(($settings | ConvertTo-Json -Depth 8))
            $file = [IO.File]::Open((Native-Path $destination), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None); $ownedFiles.Add($destination)
            try { $file.Write($bytes,0,$bytes.Length); $file.Flush($true) } finally { $file.Dispose() }
        }
        $marker = Join-Path $staging 'local-copy.json'
        [IO.File]::WriteAllText((Native-Path $marker), (@{ exportId=$record.exportId; recipeSha256=$recipeHash } | ConvertTo-Json)); $ownedFiles.Add($marker)
        Assert-PlainPath $staging
        if ($restoring) {
            # Uninstall can retain data in place. Restore only verified runtime
            # files; never seed the USB profile or resurrect a forgotten key.
            # Missing-file moves also make an interrupted reinstall retryable.
            Assert-PlainPath $target
            $existing = Read-Json (Join-Path $target 'local-copy.json') 65536
            if ($existing.exportId -ne $record.exportId -or $existing.recipeSha256 -ne $recipeHash -or !$existing.runtimeRemoved) { throw 'The local copy changed while reinstalling. Try again.' }
            $restoreNames = @($entries | ForEach-Object { $_.path }) + @('runtime/local-copy-files.json', 'portable-manifest.json')
            foreach ($name in $restoreNames) {
                $from = Join-Path $staging $name.Replace('/', '\')
                $to = Join-Path $target $name.Replace('/', '\')
                Ensure-Directory ([IO.Path]::GetDirectoryName($to))
                if (Test-Path -LiteralPath (Native-Path $to)) {
                    Assert-PlainPath $to $true
                    if ((Hash-File $to) -ne (Hash-File $from)) { throw 'A retained Fixer runtime file changed. Export a fresh copy.' }
                } else {
                    [IO.File]::Move((Native-Path $from), (Native-Path $to))
                }
            }
            Assert-PlainPath (Join-Path $target 'local-copy.json') $true
            [IO.File]::Replace((Native-Path $marker), (Native-Path (Join-Path $target 'local-copy.json')), [NullString]::Value)
        } elseif (!(Test-Path -LiteralPath (Native-Path $target))) {
            # An already existing copy wins a simultaneous start; never overwrite it.
            # Windows scanners can briefly retain a handle after the last copy.
            # Retry the same validated move; an existing destination still wins.
            for ($moveAttempt = 0; $moveAttempt -lt 6; $moveAttempt++) {
                Assert-PlainPath $staging
                Assert-PlainPath ([IO.Path]::GetDirectoryName($target))
                if (Test-Path -LiteralPath (Native-Path $target)) { break }
                try {
                    [IO.Directory]::Move((Native-Path $staging), (Native-Path $target))
                    $staging = $null
                    break
                } catch {
                    if ($moveAttempt -eq 5 -or !($_.Exception.InnerException -is [IO.IOException] -or $_.Exception.InnerException -is [UnauthorizedAccessException])) { throw }
                    Start-Sleep -Milliseconds (100 * ($moveAttempt + 1))
                }
            }
        }
        Write-Progress -Activity 'Copying Fixer to this computer' -Completed
    }
    Assert-PlainPath $target
    $local = Read-Json (Join-Path $target 'local-copy.json') 65536
    if ($local.exportId -ne $record.exportId -or $local.recipeSha256 -ne $recipeHash) { throw 'The existing local copy does not match this export. Use a fresh export.' }
    foreach ($entry in $entries) {
        $file = Resolve-Entry $target $entry.path; Assert-PlainPath $file $true
        if ((Get-Item -LiteralPath (Native-Path $file)).Length -ne $entry.size -or (Hash-File $file) -ne $entry.sha256) { throw 'The local Fixer runtime changed. Export a fresh copy.' }
    }
    Write-Host ('Fixer local folder: ' + $target)
    if (!$PrepareOnly -or $RegisterApp) {
        # PrepareOnly has no shell/registry side effects unless explicitly opted
        # in with BOTH isolated destinations by a registration test.
        if ($PrepareOnly -and (!$ProgramsDirectory -or !$RegistrySubKey)) { throw 'Registration tests must supply isolated ProgramsDirectory and RegistrySubKey.' }
        try {
            $integration = Join-Path $target 'runtime\windows-integration.ps1'
            Assert-PlainPath $integration $true
            $options = @{ Action='Register'; InstallRoot=$target }
            if ($ProgramsDirectory) { $options.ProgramsDirectory = $ProgramsDirectory }
            if ($RegistrySubKey) { $options.RegistrySubKey = $RegistrySubKey }
            & $integration @options
            if ($LASTEXITCODE -ne 0) { Write-Warning 'Fixer is ready, but Windows app registration did not complete. Run Start Fixer again to retry.' }
        } catch { Write-Warning ('Fixer is ready, but Windows app registration did not complete: ' + $_.Exception.Message) }
    }
    if (!$PrepareOnly) {
        foreach ($name in @('ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','SPARK_PORTABLE_ROOT','SPARK_PORTABLE_FIXER')) { [Environment]::SetEnvironmentVariable($name,$null,'Process') }
        Start-Process -FilePath (Join-Path $target 'runtime\Fixer.exe') -WorkingDirectory $target
    }
} catch {
    Write-Host ('Could not prepare Fixer: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
} finally {
    # Only this call's recorded new files/folders may be removed. No recursive
    # deletion and no touching existing local profiles or other USB contents.
    if ($staging -and (Test-Path -LiteralPath (Native-Path $staging))) {
        for ($index=$ownedFiles.Count-1; $index -ge 0; $index--) { try { Assert-PlainPath $ownedFiles[$index] $true; [IO.File]::Delete((Native-Path $ownedFiles[$index])) } catch {} }
        for ($index=$ownedDirectories.Count-1; $index -ge 0; $index--) { try { Assert-PlainPath $ownedDirectories[$index]; [IO.Directory]::Delete((Native-Path $ownedDirectories[$index]),$false) } catch {} }
    }
    if ($operationLocked) { $operationMutex.ReleaseMutex() }
    if ($operationMutex) { $operationMutex.Dispose() }
}
