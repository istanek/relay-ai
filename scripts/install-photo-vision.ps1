#Requires -Version 5.1
# Optional, user-initiated setup. No profile, system Python or Blender changes.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$VisionHome,

    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Blender
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-VisionLocalPath([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:[\\/][^:*?"<>|]*$') {
        throw 'Supply an absolute Windows path on a trusted local drive.'
    }
    return [System.IO.Path]::GetFullPath($Path)
}

$target = Get-VisionLocalPath $VisionHome
$exe = Get-VisionLocalPath $Blender
if ([System.IO.Path]::GetFileName($exe) -ne 'blender.exe' -or
    -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw 'Supply the full path to Blender 5.3 blender.exe.'
}
$python = Join-Path ([System.IO.Path]::GetDirectoryName($exe)) '5.3\python\bin\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    throw "Missing Blender 5.3 Python at $python"
}
if ($target -eq [System.IO.Path]::GetPathRoot($target)) {
    throw 'Choose a dedicated folder for the local vision dependencies.'
}
if (Test-Path -LiteralPath $target) {
    $directory = Get-Item -LiteralPath $target -Force
    if (-not $directory.PSIsContainer -or
        ($directory.PSObject.Properties['LinkType'] -and $directory.LinkType -in @('Junction', 'SymbolicLink'))) {
        throw 'VisionHome must be a new or empty directory without a link or junction.'
    }
    if (Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1) {
        throw 'VisionHome is not empty. Choose a new trusted folder.'
    }
}
if (-not $PSCmdlet.ShouldProcess($target, 'Install pinned Python wheels and download two verified ONNX models')) {
    return
}

$packages = Join-Path $target 'packages'
$wheels = @(
    'opencv-python-headless==4.14.0.94'
    'numpy==2.4.6'
    'scipy==1.18.1'
    'onnxruntime==1.32.0'
    'flatbuffers==26.12.11'
    'protobuf==7.37.1'
    'packaging==26.4'
)
$models = @(
    @{
        Name = 'depth.onnx'
        Url = 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx'
        Sha256 = 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c'
    }
    @{
        Name = 'matcher.onnx'
        Url = 'https://github.com/fabio-sim/LightGlue-ONNX/releases/download/v3.0/raco_aliked_lightglue_pipeline_k1024.onnx'
        Sha256 = '575e1746138204e19027cb37541cd840c7fc9f2c932b844e9685354a3913bda1'
    }
)

[System.IO.Directory]::CreateDirectory($target) | Out-Null
& $python -B -I -m pip --isolated --disable-pip-version-check --no-input --no-cache-dir install `
    --target $packages --only-binary=:all: --ignore-installed --no-deps --no-compile @wheels
if ($LASTEXITCODE -ne 0) {
    throw 'Blender Python could not install the pinned wheels. Keep this incomplete folder out of Relay.'
}

# Test native imports from the isolated target before fetching model data.
$check = @'
import sys
from pathlib import Path
root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root))
import cv2, numpy, scipy, onnxruntime
for module in (cv2, numpy, scipy, onnxruntime):
    if not module.__file__ or not Path(module.__file__).resolve().is_relative_to(root):
        raise ImportError(module.__name__)
'@
& $python -I -B -c $check $packages
if ($LASTEXITCODE -ne 0) {
    throw 'The local Python packages failed their import check.'
}

# Keep partial files on failure. Only verified weights get names the worker recognizes.
foreach ($model in $models) {
    $partial = Join-Path $target ($model.Name + '.partial')
    Write-Output ("Downloading " + $model.Name)
    Invoke-WebRequest -UseBasicParsing -Uri $model.Url -OutFile $partial -TimeoutSec 600
    if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $model.Sha256) {
        throw ("SHA-256 mismatch for " + $model.Name + ". Do not use this folder.")
    }
}
foreach ($model in $models) {
    $destination = Join-Path $target $model.Name
    [System.IO.File]::Move($destination + '.partial', $destination)
}
Write-Output "Local photo vision is ready at $target"
