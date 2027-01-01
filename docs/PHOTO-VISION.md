# Local photo vision on Windows

Relay can run depth estimation, segmentation and two-view matching locally with Blender 5.3's
Python. These optional tools add evidence to the [photo workflow](../skills/relay-blender/PHOTO.md).
The reconstruction still sends authorized inputs to the selected model connection.
Keep the output private, including the depth maps, labels and matching data.

## Install in a separate folder

Use a trusted Windows installation of Blender 5.3 with its bundled Python and pip.
Choose an absolute path to a **new or empty folder** that only trusted users can modify.
Relay imports executable Python packages from that folder. Keep it separate from photo
inputs, project output and the Blender installation.

From the Relay AI repository root, open PowerShell and set both paths for this machine.
Run the first command with `-WhatIf` to check the paths. The second invocation performs
the installation and needs network access.

```powershell
$blender = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
$vision = Join-Path $env:LOCALAPPDATA 'RelayVision\Blender53'
.\scripts\install-photo-vision.ps1 -Blender $blender -VisionHome $vision -WhatIf
.\scripts\install-photo-vision.ps1 -Blender $blender -VisionHome $vision
```

The [installer](../scripts/install-photo-vision.ps1) runs `5.3\python\bin\python.exe` beside
`blender.exe` in isolated mode. It installs seven pinned binary wheels into `packages\` and
checks the native imports. It downloads both ONNX files directly from their publishers and
checks both SHA-256 digests before giving either file its final name.

| File in the selected folder | Purpose | Source |
| --- | --- | --- |
| `depth.onnx` | Relative depth per view | [Depth Anything V2 Small, pinned ONNX export](https://huggingface.co/onnx-community/depth-anything-v2-small/tree/4472b7362082ad9968fee890ca0f1e5aca36b93d) |
| `matcher.onnx` | Point correspondences between views | [ALIKED and LightGlue, release v3.0](https://github.com/fabio-sim/LightGlue-ONNX/releases/tag/v3.0) |

The setup leaves Blender, system Python, PowerShell profiles and persistent environment
settings unchanged. Relay does not bundle these weights. If installation fails, leave
the incomplete folder unconfigured. Resolve the reported error and retry with a fresh
folder. A checksum mismatch requires investigating the downloaded file and its source.

## Use the local worker

After a successful installation, set the variable in the PowerShell session that will
start Relay or run the photo command. If the entire folder moves, update this path.

```powershell
$env:RELAY_PHOTO_VISION_HOME = $vision
```

The [photo command](../skills/relay-blender/PHOTO.md) defaults to `--vision auto`.

| Option | Behavior |
| --- | --- |
| `--vision auto` | Uses the trusted installation when configured. Without a configured folder, the workflow proceeds without local vision. |
| `--vision required` | Requires the local worker. Missing configuration or a failed worker stops the run. |
| `--vision off` | Skips the local worker even when the variable is set. |

Review `vision.json`, `labels.png` and `primary-depth.png` in the output folder.
Higher inverse depth means closer within that image. Values have no metric scale and
are normalized independently per view. With an authorized alternate image, inspect
`alternate-depth.png` and the stereo report. A rejected match leaves the second camera
unverified.

## Test with synthetic inputs

Run these commands from the same repository root and PowerShell session. The tests
use a separate opt-in pair of environment variables. They require Node.js and the local
packages. The real depth test also requires `depth.onnx`.

```powershell
$env:RELAY_TEST_VISION = $vision
$env:RELAY_TEST_PYTHON = Join-Path (Split-Path -Parent $blender) '5.3\python\bin\python.exe'
node --test tests/photo-depth.test.mjs tests/photo-segments.test.mjs tests/photo-stereo.test.mjs
```
