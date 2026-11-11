param(
    [ValidateSet('Register','Uninstall')][string]$Action = 'Register',
    [string]$InstallRoot,
    [string]$ProgramsDirectory,
    [string]$RegistrySubKey,
    [switch]$Confirmed,
    [switch]$RemoveData
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[AppContext]::SetSwitch('Switch.System.IO.UseLegacyPathHandling', $false)
[AppContext]::SetSwitch('Switch.System.IO.BlockLongPaths', $false)
$DefaultRegistry = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\RelayAIFixer'
$RegistryNames = @('DisplayName','DisplayVersion','Publisher','DisplayIcon','InstallLocation','UninstallString','NoModify','NoRepair')
$registry = $null
$temporary = [Collections.Generic.List[string]]::new()
$published = [Collections.Generic.List[object]]::new()
$registrationCommitted = $false
$registryChanged = $false
$oldRegistry = $null
$newRegistry = $null
$operationMutex = $null
$operationAcquired = $false

function Plain-Path([string]$Path) {
    if (![IO.Path]::IsPathRooted($Path)) { throw 'Fixer needs an absolute local path.' }
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.StartsWith('\\')) { throw 'Fixer registration cannot use a network or device path.' }
    if ($full -eq [IO.Path]::GetPathRoot($full)) { return $full }
    return $full.TrimEnd('\')
}
function Native([string]$Path) { return '\\?\' + (Plain-Path $Path) }
function Exists([string]$Path) { return [IO.File]::Exists((Native $Path)) -or [IO.Directory]::Exists((Native $Path)) }
function Assert-Plain([string]$Path, [bool]$File = $false) {
    $full = Plain-Path $Path
    $current = $full
    while ($current) {
        $attributes = [IO.File]::GetAttributes((Native $current))
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Fixer registration cannot use links or junctions.' }
        $parent = [IO.Path]::GetDirectoryName($current)
        if (!$parent -or $parent -eq $current) { break }
        $current = $parent
    }
    $directory = ([IO.File]::GetAttributes((Native $full)) -band [IO.FileAttributes]::Directory) -ne 0
    if ($directory -eq $File) { throw 'Unexpected Fixer file or folder.' }
}
function Ensure-Directory([string]$Path) {
    if (Exists $Path) { Assert-Plain $Path; return }
    Ensure-Directory ([IO.Path]::GetDirectoryName((Plain-Path $Path)))
    [void][IO.Directory]::CreateDirectory((Native $Path))
    Assert-Plain $Path
}
function Hash([string]$Path) {
    Assert-Plain $Path $true
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::Open((Native $Path),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
        finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}
function Read-Json([string]$Path, [long]$Limit = 33554432) {
    Assert-Plain $Path $true
    if ([IO.FileInfo]::new((Native $Path)).Length -gt $Limit) { throw 'Fixer registration metadata is too large.' }
    return [IO.File]::ReadAllText((Native $Path)) | ConvertFrom-Json
}
function Write-New([string]$Path, [string]$Text) {
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($Text)
    $file = [IO.File]::Open((Native $Path),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $file.Write($bytes,0,$bytes.Length); $file.Flush($true) } finally { $file.Dispose() }
}
function Temp-Json($Value) {
    $path = Join-Path $management ('.state-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    Write-New $path (($Value | ConvertTo-Json -Depth 12) + "`n")
    $temporary.Add($path)
    return $path
}
# Defender or the indexer opening a file the moment it is written makes Replace/Move fail with "Unable to remove
# the file to be replaced" or "being used by another process": registration aborted and uninstall showed its Retry
# dialog on a recipient's PC, where nobody can help (full test runs, 19 Oct 2026). The handle is gone within
# milliseconds, so a few short waits turn that into an ordinary write; lib/platform/replaceFile.ts retries the same race.
# A file held for longer still fails after about 300 ms, as before.
function Retry-Busy([scriptblock]$Operation) {
    $waits = @(20,40,60,80,100)
    for ($attempt = 0; ; $attempt++) {
        try { & $Operation; return }
        catch [IO.IOException], [UnauthorizedAccessException] {
            if ($attempt -ge $waits.Count) { throw }
            Start-Sleep -Milliseconds $waits[$attempt]
        }
    }
}
function Save-State {
    $pending = Temp-Json $state
    Retry-Busy { [IO.File]::Replace((Native $pending),(Native $statePath),[NullString]::Value) }
}
function Publish([string]$From, [string]$To) {
    Assert-Plain ([IO.Path]::GetDirectoryName($To))
    $backup = $null
    if (Exists $To) {
        Assert-Plain $To $true
        $backup = Join-Path $management ('.rollback-' + [Guid]::NewGuid().ToString('N') + '.tmp')
        Retry-Busy { [IO.File]::Replace((Native $From),(Native $To),(Native $backup)) }
    } else { Retry-Busy { [IO.File]::Move((Native $From),(Native $To)) } }
    $published.Add([PSCustomObject]@{ path=$To; backup=$backup; hash=(Hash $To) })
}
function Valid-Id([string]$Id) { return $Id -cmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' }
function Entry-Path([string]$Root, [string]$Name) {
    if (!$Name -or $Name.Length -gt 1500 -or $Name -match '[\\:\x00-\x1f\x7f*?"<>|]') { throw 'Invalid Fixer runtime path.' }
    foreach ($part in $Name.Split('/')) {
        if (!$part -or $part -in @('.','..') -or $part -match '[. ]$' -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])($|\.)') { throw 'Invalid Fixer runtime path.' }
    }
    if (!$Name.StartsWith('runtime/') -and $Name -notin @('Start Fixer.cmd','README.txt')) { throw 'Unexpected Fixer runtime file.' }
    return Join-Path $Root $Name.Replace('/','\')
}
function Validate-Recipe($Recipe) {
    if ($Recipe.format -cne 'spark-fixer-local-copy' -or $Recipe.version -ne 1 -or $Recipe.architecture -cnotin @('arm64','x64') -or $Recipe.buildId -cnotmatch '^[A-Za-z0-9_-]{1,200}$') { throw 'Invalid Fixer runtime recipe.' }
    $files = @($Recipe.files)
    if (!$files.Count -or $files.Count -gt 50000) { throw 'Invalid Fixer runtime inventory.' }
    $seen = @{}; [long]$total = 0
    foreach ($entry in $files) {
        [void](Entry-Path $base $entry.path)
        if ($seen.ContainsKey($entry.path) -or $entry.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $entry.size -lt 0 -or $entry.size -gt 34359738368) { throw 'Invalid Fixer runtime inventory.' }
        $seen[$entry.path] = $true; $total += $entry.size
    }
    if ($total -gt 34359738368 -or !$seen.ContainsKey('runtime/Fixer.exe') -or !$seen.ContainsKey('runtime/resources/app.asar')) { throw 'Incomplete Fixer runtime inventory.' }
}
function Validate-Export([string]$Root, [string]$Id, $Receipt) {
    Assert-Plain $Root
    $marker = Read-Json (Join-Path $Root 'local-copy.json') 65536
    $manifest = Read-Json (Join-Path $Root 'portable-manifest.json') 65536
    if ($marker.exportId -cne $Id -or $marker.recipeSha256 -cne $Receipt.recipeSha256 -or $manifest.format -cne 'spark-fixer-portable' -or $manifest.version -ne 1 -or $manifest.exportId -cne $Id -or $manifest.buildId -cne $Receipt.recipe.buildId -or $manifest.architecture -cne $Receipt.recipe.architecture) { throw 'The local Fixer copy does not match its registration.' }
    return $marker
}
function Validate-RegistryName([string]$Name) {
    if ($Name -cne $DefaultRegistry -and $Name -cnotmatch '^Software\\RelayAIFixerTests\\[a-f0-9-]{36}$') { throw 'Unexpected Fixer registry location.' }
}
function Registry-Values {
    $key = $registry.OpenSubKey($registryName,$false)
    if (!$key) { return $null }
    try {
        $result = @{}
        foreach ($name in $key.GetValueNames()) { $result[$name] = $key.GetValue($name) }
        if ($key.GetSubKeyNames().Length) { $result['__unexpectedSubkeys'] = $true }
        return $result
    } finally { $key.Dispose() }
}
function Same-Registry($Actual, $Expected) {
    if (!$Actual -or !$Expected) { return !$Actual -and !$Expected }
    $names = @($Actual.Keys)
    $expectedNames = @($Expected.PSObject.Properties.Name)
    if ($Expected -is [Collections.IDictionary]) { $expectedNames = @($Expected.Keys) }
    if ($names.Count -ne $expectedNames.Count) { return $false }
    foreach ($name in $names) {
        if ($expectedNames -cnotcontains $name -or $Actual[$name] -cne $Expected.$name) { return $false }
    }
    return $true
}
function Set-Registry($Values) {
    $key = $registry.CreateSubKey($registryName)
    try {
        foreach ($name in $RegistryNames) {
            $kind = if ($name -in @('NoModify','NoRepair')) { [Microsoft.Win32.RegistryValueKind]::DWord } else { [Microsoft.Win32.RegistryValueKind]::String }
            $key.SetValue($name,$Values.$name,$kind)
        }
    } finally { $key.Dispose() }
}
function Validate-State($State) {
    if ($State.format -cne 'relay-fixer-windows' -or $State.version -ne 1 -or !(Valid-Id $State.currentExportId) -or $State.shortcutHash -cnotmatch '^[a-f0-9]{64}$' -or $State.uninstallerSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid Fixer Windows registration.' }
    Validate-RegistryName $State.registrySubKey
    [void](Plain-Path $State.programsDirectory)
    $known = @($State.exports)
    if (!$known.Count -or $known.Count -gt 128) { throw 'Invalid Fixer registered copies.' }
    $seen = @{}
    foreach ($entry in $known) {
        if (!(Valid-Id $entry.exportId) -or $seen.ContainsKey($entry.exportId) -or $entry.receiptSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid Fixer registered copy.' }
        $seen[$entry.exportId] = $true
        if (@($entry.PSObject.Properties.Name) -contains 'dataRemovalPending' -and $entry.dataRemovalPending -isnot [bool]) { throw 'Invalid Fixer removal progress.' }
    }
    $names = @($State.registryValues.PSObject.Properties.Name)
    if ($names.Count -ne $RegistryNames.Count -or @($names | Where-Object { $RegistryNames -cnotcontains $_ }).Count) { throw 'Invalid Fixer uninstall registration.' }
}
function Assert-Owned($State) {
    $actual = Registry-Values
    if ($actual -and (!$State -or !(Same-Registry $actual $State.registryValues))) { throw 'An unrelated or edited Fixer app registration was preserved.' }
    if (Exists $shortcutPath) {
        if (!$State -or (Hash $shortcutPath) -cne $State.shortcutHash) { throw 'An unrelated or edited Fixer shortcut was preserved.' }
    }
    if (Exists $uninstaller) {
        if (!$State -or (Hash $uninstaller) -cne $State.uninstallerSha256) { throw 'An unrelated or edited Fixer uninstaller was preserved.' }
    }
}
function Tree([string]$Root) {
    $files = [Collections.Generic.List[string]]::new(); $dirs = [Collections.Generic.List[string]]::new()
    $queue = [Collections.Generic.Queue[string]]::new(); $queue.Enqueue($Root)
    while ($queue.Count) {
        $dir = $queue.Dequeue(); Assert-Plain $dir; $dirs.Add($dir)
        foreach ($nativePath in [IO.Directory]::EnumerateFileSystemEntries((Native $dir))) {
            $path = $nativePath.Substring(4)
            $attributes = [IO.File]::GetAttributes($nativePath)
            if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'A Fixer folder contains a link or junction. Remove the link and retry.' }
            if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) { $queue.Enqueue($path) } else { $files.Add($path) }
            if ($files.Count + $dirs.Count + $queue.Count -gt 100000) { throw 'Too many local Fixer files to remove in one operation.' }
        }
    }
    return [PSCustomObject]@{ files=$files; directories=$dirs }
}
function Confirm-Uninstall {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $form = [Windows.Forms.Form]::new()
    try {
        $form.Text = 'Uninstall Fixer'; $form.Size = [Drawing.Size]::new(540,245); $form.StartPosition = 'CenterScreen'; $form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.MinimizeBox = $false
        $label = [Windows.Forms.Label]::new(); $label.SetBounds(20,18,490,78); $label.Text = "Remove Fixer from this computer?`r`n`r`nYour chats, workspace and saved connections will be kept unless you choose to delete them. The USB export and Relay AI are unchanged."; $form.Controls.Add($label)
        $check = [Windows.Forms.CheckBox]::new(); $check.SetBounds(20,110,490,25); $check.Text = 'Also delete local chats, settings and workspace'; $check.Checked = $false; $form.Controls.Add($check)
        $yes = [Windows.Forms.Button]::new(); $yes.SetBounds(300,155,95,32); $yes.Text = 'Uninstall'; $yes.DialogResult = [Windows.Forms.DialogResult]::OK; $form.Controls.Add($yes)
        $cancel = [Windows.Forms.Button]::new(); $cancel.SetBounds(405,155,95,32); $cancel.Text = 'Cancel'; $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel; $form.Controls.Add($cancel); $form.CancelButton = $cancel
        if ($form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return $null }
        return [PSCustomObject]@{ removeData=$check.Checked }
    } finally { $form.Dispose() }
}

try {
    if ($Action -eq 'Register') {
        if (!$InstallRoot) { throw 'Choose a verified local Fixer copy.' }
        $root = Plain-Path $InstallRoot; $id = [IO.Path]::GetFileName($root)
        if (!(Valid-Id $id)) { throw 'Invalid local Fixer export ID.' }
        $base = [IO.Path]::GetDirectoryName($root)
    } else {
        if ($InstallRoot -or [IO.Path]::GetFileName($PSScriptRoot) -cne '_registration' -or [IO.Path]::GetFileName($PSCommandPath) -cne 'uninstall.ps1') { throw 'Start the registered Fixer uninstaller.' }
        $base = [IO.Path]::GetDirectoryName((Plain-Path $PSScriptRoot))
    }
    Assert-Plain $base
    $digest = [Security.Cryptography.SHA256]::Create()
    try { $mutexHash = [BitConverter]::ToString($digest.ComputeHash([Text.Encoding]::UTF8.GetBytes($base.TrimEnd('\').ToLowerInvariant()))).Replace('-','').ToLowerInvariant() } finally { $digest.Dispose() }
    $operationMutex = [Threading.Mutex]::new($false,('Local\RelayAI.Fixer.' + $mutexHash))
    try { $operationAcquired = $operationMutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $operationAcquired = $true }
    if (!$operationAcquired) { throw 'Fixer is being installed or removed; try again.' }
    $management = Join-Path $base '_registration'; $statePath = Join-Path $management 'registration.json'; $uninstaller = Join-Path $management 'uninstall.ps1'
    $state = $null
    if (Exists $statePath) { $state = Read-Json $statePath 131072; Validate-State $state }
    if ($Action -eq 'Uninstall' -and !$state) { throw 'Fixer has no owned Windows registration to remove.' }
    if ($state) {
        if ($ProgramsDirectory -and (Plain-Path $ProgramsDirectory) -ine (Plain-Path $state.programsDirectory)) { throw 'The registered Start Menu folder changed.' }
        if ($RegistrySubKey -and $RegistrySubKey -cne $state.registrySubKey) { throw 'The registered app entry changed.' }
        $programs = Plain-Path $state.programsDirectory; $registryName = $state.registrySubKey
    } else {
        $programs = if ($ProgramsDirectory) { Plain-Path $ProgramsDirectory } else { Plain-Path ([Environment]::GetFolderPath('Programs')) }
        $registryName = if ($RegistrySubKey) { $RegistrySubKey } else { $DefaultRegistry }
    }
    Validate-RegistryName $registryName
    $view = if ([Environment]::Is64BitOperatingSystem) { [Microsoft.Win32.RegistryView]::Registry64 } else { [Microsoft.Win32.RegistryView]::Registry32 }
    $registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,$view)
    $shortcutDirectory = Join-Path $programs 'Relay AI'; $shortcutPath = Join-Path $shortcutDirectory 'Fixer.lnk'
    if (Exists $programs) { Assert-Plain $programs }
    Assert-Owned $state
    if ($Action -eq 'Register') {
        $recipePath = Join-Path $root 'runtime\local-copy-files.json'; $recipe = Read-Json $recipePath; Validate-Recipe $recipe
        $receipt = [PSCustomObject]@{ format='relay-fixer-install'; version=1; exportId=$id; recipeSha256=(Hash $recipePath); recipe=$recipe }
        $marker = Validate-Export $root $id $receipt
        if (@($marker.PSObject.Properties.Name) -contains 'runtimeRemoved' -and $marker.runtimeRemoved) { throw 'Restore this Fixer runtime before registering it.' }
        foreach ($entry in @($recipe.files)) { $file = Entry-Path $root $entry.path; if ((Hash $file) -cne $entry.sha256 -or [IO.FileInfo]::new((Native $file)).Length -ne $entry.size) { throw 'The local Fixer runtime failed verification.' } }
        $manifest = Read-Json (Join-Path $root 'portable-manifest.json') 65536
        if ($manifest.appVersion -cnotmatch '^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$') { throw 'Invalid Fixer application version.' }
        Ensure-Directory $management; Ensure-Directory (Join-Path $management 'exports'); Ensure-Directory $shortcutDirectory
        $receiptPath = Join-Path $management ('exports\' + $id + '.json')
        if (Exists $receiptPath) {
            if (!$state) { throw 'An unrelated Fixer receipt was preserved.' }
            $previous = @($state.exports | Where-Object { $_.exportId -ceq $id })
            if ($previous.Count -ne 1 -or (Hash $receiptPath) -cne $previous[0].receiptSha256) { throw 'An unrelated Fixer receipt was preserved.' }
        }
        $receiptTemporary = Temp-Json $receipt
        $helperTemporary = Join-Path $management ('.helper-' + [Guid]::NewGuid().ToString('N') + '.tmp')
        [IO.File]::Copy((Native $PSCommandPath),(Native $helperTemporary),$false); $temporary.Add($helperTemporary)
        $shortcutTemporary = Join-Path $shortcutDirectory ('.Fixer-' + [Guid]::NewGuid().ToString('N') + '.lnk'); $temporary.Add($shortcutTemporary)
        $exe = Join-Path $root 'runtime\Fixer.exe'
        $shell = New-Object -ComObject WScript.Shell
        try {
            $link = $shell.CreateShortcut($shortcutTemporary)
            $link.TargetPath = $exe; $link.WorkingDirectory = $root; $link.Arguments = ''; $link.IconLocation = $exe + ',0'; $link.Description = 'Fixer by Relay AI'; $link.Save()
            [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($link)
            $check = $shell.CreateShortcut($shortcutTemporary)
            try { if ($check.TargetPath -ine $exe -or $check.WorkingDirectory -ine $root -or $check.Arguments -cne '' -or $check.IconLocation.Replace(', ', ',') -ine ($exe + ',0')) { throw 'Windows did not save the Fixer shortcut correctly.' } }
            finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($check) }
        } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
        $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $newRegistry = @{ DisplayName='Fixer'; DisplayVersion=$manifest.appVersion; Publisher='Relay AI'; DisplayIcon=($exe + ',0'); InstallLocation=$root; UninstallString=('"' + $powershell + '" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $uninstaller + '" -Action Uninstall'); NoModify=1; NoRepair=1 }
        $exports = @()
        if ($state) { $exports = @($state.exports | Where-Object { $_.exportId -cne $id }) }
        $exports += [PSCustomObject]@{ exportId=$id; receiptSha256=(Hash $receiptTemporary) }
        if ($exports.Count -gt 128) { throw 'Too many registered Fixer copies. Uninstall old copies first.' }
        $next = [PSCustomObject]@{ format='relay-fixer-windows'; version=1; registered=$true; programsDirectory=$programs; registrySubKey=$registryName; shortcutHash=(Hash $shortcutTemporary); uninstallerSha256=(Hash $helperTemporary); registryValues=$newRegistry; currentExportId=$id; exports=$exports }
        $stateTemporary = Temp-Json $next
        $oldRegistry = Registry-Values
        Assert-Owned $state
        Publish $receiptTemporary $receiptPath
        Publish $helperTemporary $uninstaller
        Publish $shortcutTemporary $shortcutPath
        $registryChanged = $true; Set-Registry $newRegistry
        Publish $stateTemporary $statePath
        $registrationCommitted = $true
        Write-Host 'Fixer is available in Start and Installed apps.'
    } else {
        if (!$Confirmed) {
            $choice = Confirm-Uninstall
            if (!$choice) { exit 0 }
            $RemoveData = $choice.removeData
        }
        for (;;) {
            try {
                Assert-Owned $state
                $plans = @()
                foreach ($entry in @($state.exports)) {
                    $receiptPath = Join-Path $management ('exports\' + $entry.exportId + '.json')
                    if ((Hash $receiptPath) -cne $entry.receiptSha256) { throw 'The Fixer removal receipt changed.' }
                    $receipt = Read-Json $receiptPath
                    if ($receipt.format -cne 'relay-fixer-install' -or $receipt.version -ne 1 -or $receipt.exportId -cne $entry.exportId) { throw 'Invalid Fixer removal receipt.' }
                    Validate-Recipe $receipt.recipe
                    $root = Join-Path $base $entry.exportId
                    if (!(Exists $root)) { continue }
                    $finalRemoval = @($entry.PSObject.Properties.Name) -contains 'dataRemovalPending' -and $entry.dataRemovalPending
                    if ($finalRemoval) {
                        # Only an empty root or the exact remaining identity markers
                        # may finish a previously authorized data removal.
                        $remaining = Tree $root
                        if ($remaining.directories.Count -ne 1) { throw 'Unexpected files appeared during Fixer removal.' }
                        foreach ($file in $remaining.files) {
                            if ($file -ieq (Join-Path $root 'local-copy.json')) {
                                $identity = Read-Json $file 65536
                                if ($identity.exportId -cne $entry.exportId -or $identity.recipeSha256 -cne $receipt.recipeSha256 -or !$identity.runtimeRemoved) { throw 'The Fixer removal marker changed.' }
                            } elseif ($file -ieq (Join-Path $root 'portable-manifest.json')) {
                                $identity = Read-Json $file 65536
                                if ($identity.format -cne 'spark-fixer-portable' -or $identity.version -ne 1 -or $identity.exportId -cne $entry.exportId -or $identity.buildId -cne $receipt.recipe.buildId -or $identity.architecture -cne $receipt.recipe.architecture) { throw 'The Fixer removal identity changed.' }
                            } else { throw 'Unexpected files appeared during Fixer removal.' }
                        }
                        $marker = $null
                    } else { $marker = Validate-Export $root $entry.exportId $receipt }
                    $owned = @{}
                    foreach ($file in @($receipt.recipe.files)) { $owned[(Entry-Path $root $file.path)] = $file.sha256 }
                    $owned[(Join-Path $root 'runtime\local-copy-files.json')] = $receipt.recipeSha256
                    $deleteData = $RemoveData -or $finalRemoval
                    if ($deleteData) { $tree = Tree $root }
                    else {
                        $runtime = Join-Path $root 'runtime'
                        $tree = if (Exists $runtime) { Tree $runtime } else { [PSCustomObject]@{ files=[Collections.Generic.List[string]]::new(); directories=[Collections.Generic.List[string]]::new() } }
                        foreach ($name in @('Start Fixer.cmd','README.txt')) { $file = Join-Path $root $name; if (Exists $file) { $tree.files.Add($file) } }
                    }
                    foreach ($file in $tree.files) {
                        Assert-Plain $file $true
                        if (!$deleteData -and (!$owned.ContainsKey($file) -or (Hash $file) -cne $owned[$file])) { throw 'An unrecognized or changed runtime file was preserved. Restore it before uninstalling.' }
                        $handle = [IO.File]::Open((Native $file),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
                        $handle.Dispose()
                    }
                    foreach ($process in [Diagnostics.Process]::GetProcessesByName('Fixer')) {
                        try { if ($process.MainModule.FileName -ieq (Join-Path $root 'runtime\Fixer.exe')) { throw 'Close Fixer before uninstalling, then retry.' } }
                        catch [ComponentModel.Win32Exception] { }
                        finally { $process.Dispose() }
                    }
                    $plans += [PSCustomObject]@{ root=$root; marker=$marker; tree=$tree; entry=$entry; deleteData=$deleteData; finalRemoval=$finalRemoval }
                }
                foreach ($plan in $plans) {
                    if (!$plan.finalRemoval) {
                        $mark = @{ exportId=$plan.marker.exportId; recipeSha256=$plan.marker.recipeSha256; runtimeRemoved=$true }
                        $markerPath = Join-Path $plan.root 'local-copy.json'; $tempMarker = Join-Path $plan.root ('.removal-' + [Guid]::NewGuid().ToString('N') + '.tmp')
                        Write-New $tempMarker (($mark | ConvertTo-Json) + "`n")
                        $temporary.Add($tempMarker)
                        Retry-Busy { [IO.File]::Replace((Native $tempMarker),(Native $markerPath),[NullString]::Value) }
                    }
                    # Keep the identity markers until the rest of this copy is gone,
                    # so a partial failure can be safely retried.
                    $identityFiles = @((Join-Path $plan.root 'local-copy.json'),(Join-Path $plan.root 'portable-manifest.json'))
                    foreach ($file in $plan.tree.files) {
                        if ($plan.deleteData -and $identityFiles -icontains $file) { continue }
                        Assert-Plain $file $true; [IO.File]::Delete((Native $file))
                    }
                    foreach ($dir in @($plan.tree.directories | Sort-Object Length -Descending)) {
                        if ($plan.deleteData -and $dir -ieq $plan.root) { continue }
                        Assert-Plain $dir; [IO.Directory]::Delete((Native $dir),$false)
                    }
                    if ($plan.deleteData) {
                        # Record authorization before removing identity markers. A
                        # crash between these operations can then finish safely.
                        if (!$plan.finalRemoval) { $plan.entry | Add-Member -NotePropertyName dataRemovalPending -NotePropertyValue $true -Force; Save-State }
                        foreach ($file in $identityFiles) { if (Exists $file) { Assert-Plain $file $true; [IO.File]::Delete((Native $file)) } }
                        Assert-Plain $plan.root; [IO.Directory]::Delete((Native $plan.root),$false)
                    }
                }
                break
            } catch {
                if ($Confirmed) { throw }
                $answer = [Windows.Forms.MessageBox]::Show(('Fixer could not be fully removed. Close Fixer and any files opened from its folders, then retry. Your registration is kept for retry.' + "`r`n`r`n" + $_.Exception.Message),'Uninstall Fixer',[Windows.Forms.MessageBoxButtons]::RetryCancel,[Windows.Forms.MessageBoxIcon]::Warning)
                if ($answer -ne [Windows.Forms.DialogResult]::Retry) { exit 1 }
            }
        }
        Assert-Owned $state
        if (Exists $shortcutPath) { Assert-Plain $shortcutPath $true; [IO.File]::Delete((Native $shortcutPath)) }
        $registry.DeleteSubKeyTree($registryName,$false)
        $state.registered = $false
        Save-State
        $registrationCommitted = $true
        # Retain this small management folder and hashed receipts. Kept profiles
        # can be restored from the same export, or explicitly removed later.
        Write-Host $(if ($RemoveData) { 'Fixer and its registered local data were removed.' } else { 'Fixer was uninstalled. Local chats, workspace and saved connections were kept.' })
    }
} catch {
    Write-Host ('Could not ' + $(if ($Action -eq 'Register') { 'register' } else { 'uninstall' }) + ' Fixer: ' + $_.Exception.Message)
    if ($Action -eq 'Uninstall' -and !$Confirmed) {
        try { Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'Fixer was not fully uninstalled',[Windows.Forms.MessageBoxButtons]::OK,[Windows.Forms.MessageBoxIcon]::Error) } catch { }
    }
    exit 1
} finally {
    if (!$registrationCommitted) {
        if ($registryChanged -and $registry) {
            try {
                $actual = Registry-Values; $canRestore = $true
                if ($actual) {
                    foreach ($name in @($actual.Keys)) {
                        if (!$newRegistry.ContainsKey($name) -or ($actual[$name] -cne $newRegistry[$name] -and (!$oldRegistry -or !$oldRegistry.ContainsKey($name) -or $actual[$name] -cne $oldRegistry[$name]))) { $canRestore = $false; break }
                    }
                }
                if ($canRestore) { if ($oldRegistry) { Set-Registry $oldRegistry } else { $registry.DeleteSubKeyTree($registryName,$false) } }
            } catch { }
        }
        for ($index=$published.Count-1; $index -ge 0; $index--) {
            $entry = $published[$index]
            try { if ((Hash $entry.path) -ceq $entry.hash) { if ($entry.backup) { Retry-Busy { [IO.File]::Replace((Native $entry.backup),(Native $entry.path),[NullString]::Value) } } else { [IO.File]::Delete((Native $entry.path)) } } } catch { }
        }
    }
    foreach ($entry in $published) { if ($entry.backup -and $registrationCommitted) { $temporary.Add($entry.backup) } }
    foreach ($file in $temporary) { try { if (Exists $file) { Assert-Plain $file $true; [IO.File]::Delete((Native $file)) } } catch { } }
    if ($registry) { $registry.Dispose() }
    if ($operationAcquired) { $operationMutex.ReleaseMutex() }
    if ($operationMutex) { $operationMutex.Dispose() }
}
exit 0
