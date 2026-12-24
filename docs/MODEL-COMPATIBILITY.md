# Checking a model before downloading

Before a local model is downloaded, the app checks the computer it runs on and says whether the model is likely to
fit in memory. This document describes the automatic shortlist, the manual check, image components for GGUF models
and how the estimates are made. The code is in `lib/models/`: `modelRecommendations.ts` (the shortlist),
`modelFit.ts` (the assessment), `modelHardware.ts` (the hardware probes) and `modelMemoryMetadata.ts` (the GGUF
header); which model the shortlist marks, and with which words, is in `lib/client/starterPick.ts`. Measurements,
arithmetic and policy are in code; no model and no additional service is consulted.

The test counts, builds and the one measured model and runtime pairing recorded while this was built are in
[MODEL-COMPATIBILITY-VALIDATION-2026-09-22.md](reports/MODEL-COMPATIBILITY-VALIDATION-2026-09-22.md).

## Automatic shortlist

**Settings > Local models > Get models** automatically shows this computer's
hardware and two starting models: **Qwen3.8 27B** and **Qwen3.6 35B-A3B**. The
shortlist deliberately contains only these two; Hugging Face search follows it.
Both use the explicit Unsloth `UD-Q4_K_M` build. This is a reviewed four-bit default,
not an automatic search for the highest precision or a claim of measured quality.
Sizes and availability come from Hugging Face and are pinned to an immutable
revision, rather than copied from a screenshot. **Review download** opens that
exact build as a review step in place and performs a fresh fit check. It does
not start a transfer, install a runtime, change the active model or change context.
An installed recommendation shows **Installed**, one being downloaded its progress.

The hardware overview, folded under its **Hardware** line, shows RAM, available RAM, GPU identity/VRAM where measured,
disk space and unified memory. NVIDIA's N1X is recognized by its full device name
(`nvidiaUnified` in `lib/models/modelHardware.ts`) in both the NVIDIA and the Windows
fallback probe; its RAM and GPU memory are counted once, as for GB10. On Windows, N1X
reports only the memory set aside for the GPU, which the operating system does not
count as RAM: 16,320 MiB of a 64 GiB computer, 72 GiB of a 128 GiB one. That memory is
added to RAM before the 70% allowance (46.2 + 15.9 GiB gives a 43.5 GiB budget, 54.4 +
72 GiB an 88.5 GiB one). How much of a unified GPU's reported memory lies beside RAM is
what is installed and not counted as RAM, as far as the GPU reports it
(`memoryBesideRam` in `lib/models/modelFit.ts`); the installed memory is read once per
start from the computer's memory modules (`Win32_PhysicalMemory`, Windows only). Where
it could not be read, the size decides as it did before: a total below half of RAM is
such a part, and any other total is taken for the whole pool and is not added again
(GB10), since a guess that is too high would recommend a model that does not fit. Until
2026-12-13 the size alone decided, so the 128 GiB computer planned with 38 GiB. This
does not measure the CUDA allocation limit.

The same check compares the file's model type (`general.architecture` in the GGUF header)
with the types the installed llama.cpp knows (`lib/models/llamaRefusal.ts`). llama.cpp has
no option that lists them, so their names are looked up in its library. A type that is not
there makes the review say **The installed llama.cpp cannot load this model**, and the
download then needs a confirmation. An engine that is not installed yet, or that cannot be
read this way, claims nothing. The check covers the type only: a known type can still be
refused for another reason, and the error of the load then says which.

The two models use hybrid architectures: only every fourth layer keeps a
key/value cache. When the GGUF header names `full_attention_interval`, the cache
is estimated for those layers plus a 512 MiB recurrent-state allowance (below).
Without a readable header they show **Context memory unverified**, even when
their weights fit. The list marks one model at most and puts it first, with
**Review download** as its main button (`starterPick` in
`lib/client/starterPick.ts`, shown by `app/ModelRecommendations.tsx`). A model
whose check is a complete fit is marked **Recommended**. While neither check is,
the list says **No confirmed fit** and marks the provisional starter the server
names (`suggestedStarter` in `lib/models/modelRecommendations.ts`) as
**Starter pick · verify fit**, as it did up to 3.2.0; where the server names
none, no model is marked. That provisional pick requires a
known budget, sufficient current free memory, disk space and at least 4 GiB beyond
weights plus the normal runtime reserve. Unknown/custom/CPU-only configurations,
host-RAM shortfalls and occupied memory suppress that provisional pick. The extra
headroom is a local selection heuristic, not a cache estimate. Among provisional
candidates, the MoE is the starting preference; the smaller model is the fallback.
No memory fit or performance benchmark is implied by that preference. The UI
distinguishes the configured context being checked from the advertised 256K limit.

When the pinned repository provides an unambiguous matching image component,
the GGUF download includes it. The download review names that component and
includes its size in the total. A recent compatible llama.cpp build is still
required; downloaded files alone do not prove that the running model accepts
images. Speculative/MTP launch options and dynamic context growth are not enabled.
Existing download warnings, disk blocking, explicit overrides and runtime setup
behavior apply to the selected catalog model as usual.

Only these two repositories are queried. Successful manifests are cached for five
minutes, failures for 30 seconds, with overlapping manifest requests coalesced.
Hardware reports are recomputed using the existing bounded probe cache. Refresh
also refreshes hardware, manifests and bounded GGUF metadata. Cancelling one view
does not cancel a different caller's shared manifest fetch. Individual failures
remain visible, the other model remains usable, and manual search remains available.
There is no model inference, remote executable code or background weight transfer.

The interaction pattern (hardware overview, short catalog with per-model fit and
size, then broader search) and the two initial file selections were adapted from
[Hermes local models](https://hermes-agent.nousresearch.com/docs/user-guide/local-models)
and its [public catalog](https://github.com/NousResearch/hermes-agent/blob/main/hermes_cli/local_runtime/catalog.json),
reviewed on 2026-09-21. No Hermes implementation code or validation badges were
copied. The selected repositories were verified directly:
[Qwen3.8 27B](https://huggingface.co/unsloth/Qwen3.8-27B-GGUF) and
[Qwen3.6 35B-A3B](https://huggingface.co/unsloth/Qwen3.6-35B-A3B-MTP-GGUF).
The app shows the sizes Hugging Face reports at the time; they are remote file
metadata, not locally measured inference results.

## Manual search and download checks

In **Settings > Local models > Get models**, search Hugging Face, open a
repository and select a GGUF variant (or a Safetensors snapshot). The app automatically
checks the computer running its server and shows a memory assessment before
enabling the download button. This is the app's computer, not a remote model
server or a browser client's machine.

- **Likely to fit in memory:** recognized context-cache metadata and the current
  memory readings leave room for weights, estimated cache and a runtime reserve.
- **May fit, with limitations:** memory is occupied, the cache estimate is
  incomplete, or CPU-only execution is configured. Read the specific reasons.
- **Not recommended for this computer:** the estimated requirement exceeds the
  available capacity budget. Choose a smaller variant, reduce the configured
  context where applicable, or use a more suitable computer. Explicitly checking
  **Download anyway** permits downloading for another computer or manual tuning.
- **Memory fit is not fully verified:** GPU capacity could not be read. Missing
  evidence never becomes a positive GPU recommendation.

Low disk space disables downloading until resolved. This also remains enforced
by the downloader. Smaller complete GGUF variants in the same repository are
offered as alternatives; selecting one performs a new check. Their smaller file
size alone does not promise a fit. Changing the file, repository, format or
download mode clears the previous assessment and override. **Refresh check**
refreshes hardware and metadata. A failed check offers retry. Server-side download
validation repeats the size assessment and requires an explicit override for a
negative result before creating a job or preparing a runtime.

### A download that is interrupted

A model file has no time limit, and an interruption does not lose what has arrived
(`lib/models/modelTransfer.ts`). When the connection breaks, or the server answers with an error that
passes (408, 429, 5xx), Relay waits 1, 5, 15, 30 and 60 seconds between tries and asks for the rest of
the file; every new byte starts that count again. After the last try the download ends as failed and its
files stay in `models/.downloads/<id>`. They stay as well after **Pause** and when Relay is closed or
ends unexpectedly.

**Get models** then shows the unfinished download. **Continue** reads the kept part through once, which
takes a moment for a large file, and goes on from its end; choosing the same file of the same revision
again does the same. **Remove** and **Cancel download** delete the files. Relay does not continue by
itself after a restart.

The digest from the repository is checked over the whole file, whatever pieces it came in. When it
differs, that file is deleted and the next try starts it from the beginning. A server that does not
continue files sends the whole file again. The image component that **Prepare image support** downloads
is small and is not kept.

## Images with a local GGUF model

The GGUF selector lists model weights, excluding image components, importance
matrices, MTP, DSpark and DFlash drafters and correction components. For a matching image
component, **Image component included** shows its filename, size and the total
download including the weights. An ambiguous pairing leaves the image component
out rather than choosing an arbitrary file: the model downloads for text, **No
image component selected** says why, and **Prepare image support** on the
installed model gives the same reason. Without a reason, **No image component
selected** does not claim that a model supports images.

Previously downloaded models from a pinned Hugging Face repository can offer
**Prepare image support** in the model's **Details** under **Installed** (the row's
**Text only · add images** chip opens it). This checks the existing
model's source and downloads only the missing component. The same disk and
memory checks apply; preparation reports progress and can be cancelled. Failed
or cancelled preparation does not reload the model. Imported files and models
without verified source metadata show their limitation instead of claiming an
automatic pairing is available.

**Image component ready** means the component is saved. Use the existing **Load**
or **Reload** action to start the model with it; preparation never silently
changes the running model. **Images enabled** appears only when the running
server reports image support. The running card asks to **Reload to turn on
images** only while the server reports no image input; a server that does not
report it either way (older or custom llama-server builds) is not asked again
after every Reload, and Details says it cannot confirm. These controls are
unavailable while agent work or a local model change is in progress. No
supported-image claim is inferred solely from the model name or the existence
of a component file.

Preparation needs internet access to retrieve and verify the missing component;
subsequent image inference stays local. A text-only architecture cannot acquire
vision merely by downloading a projector. When live model metadata explicitly
rejects images, image-bearing handoffs stop before changing the active bot, and
the provider reports an actionable error without replaying the same request.

Whether a given model and llama.cpp build really accept images is established only
by running them. One such pairing was measured and is recorded in the validation
report named at the top.

## Measurements and estimates

The app reads system RAM/free memory and available disk space. NVIDIA total/free
VRAM comes from a bounded, read-only `nvidia-smi` query. Unavailable values stay
unknown. On Windows, CIM can identify other GPUs, but its 32-bit AdapterRAM field
is deliberately not used as a VRAM measurement. Other GPU backends may therefore
show unknown memory. Probes have four-second timeouts and a 15-second cache;
explicit refresh bypasses that cache. No drivers or system settings are changed.

Apple Silicon (including detection under Rosetta) and NVIDIA GB10 are treated as
unified-memory devices: system RAM is counted once, not added to a fictitious
separate VRAM pool. The planning allowance is 70% of physical memory; actual Metal
or CUDA allocation limits are not measured. Multiple discrete GPUs are assessed
individually using the largest capacity, without assuming their VRAM can be pooled.
The result names that GPU; placement, backend support and splitting still need a
compatible runtime configuration.

Download size includes every GGUF shard in the selected variant, or every selected
file of the Safetensors snapshot. Weight size counts only weight files. A GGUF
check reads at most a 512 KiB prefix from the pinned Hugging Face revision to parse
metadata. It uses a Range request, bounds the bytes consumed even when a server
ignores Range, and cancels the stream afterwards. It does not download or load the
whole model, run inference, execute repository code or trust model-card instructions.
Parsed headers are cached for up to 32 variants; a direct download can still use
the weight-only assessment when no header check was done. Safetensors,
sliding-window and unknown architectures retain an unknown context-cache estimate.

For recognized full-attention GGUF decoder layouts, the F16 cache estimate for
one context is `layers * KV heads * (key width + value width) * 2 * context`.
For hybrids that name their interval (qwen3next, qwen35, qwen35moe), layers is
the block count divided by `full_attention_interval`: Qwen3-Coder-Next needs
24 KiB per token, Qwen3.8 27B 64 KiB. Their recurrent state comes from the
`ssm.*` sizes, per sequence `recurrent layers * ((conv_kernel - 1) *
(inner_size + 2 * group_count * state_size) + state_size * inner_size) * 4`
bytes (F32): 75 MiB for Qwen3-Coder-Next, 150 MiB for Qwen3.8 27B. The fixed
part counts it for llama-server's 4 automatic slots, which it allocates at load,
plus the 8 prompt checkpoints per slot the app asks for (`--ctx-checkpoints`),
each a copy of that state, for one busy slot: a conversation. Each delegated
worker running at the same time can add as much again; idle slots move theirs
into llama-server's prompt cache (`--cache-ram`, 8 GiB by default), which the
estimate does not count. Without the `ssm.*` sizes a 512 MiB allowance stands
for the state and checkpoints. Context is the window a local load would start
with: the local connection's Server context window, `LLAMA_MAX_CTX` while that
is empty, else the Agent context window, limited by available training
metadata. The estimate does not model MLA caches, sliding-window savings (a
sliding-window model's checkpoint size is shown as an upper bound counting
every layer), parallel requests beyond that or custom runtime arguments. Unknown values stay unknown;
they are not replaced by zero. The provisional runtime reserve is the larger of
1 GiB and 20% of weight-file size. Discrete GPUs additionally retain the larger of
512 MiB and 10% of VRAM for other use. CPU-only mode reserves the larger of 4 GiB
and 20% of RAM. These are local conservative planning rules, not measured peak
allocations or guarantees published by the hardware/model vendor.
Low host-RAM headroom also downgrades a positive discrete-GPU result to caution;
having enough VRAM alone does not establish that loading/buffering will be smooth.

Memory capacity does not establish inference speed. Compute capability, memory
bandwidth, quantization kernels, model architecture support, batch size and other
applications matter. The app does not benchmark a model before downloading it,
automatically unload another application, reduce the saved context, or retune GPU
offloading. A small GPU may use CPU offload, with additional configuration and
potentially much slower generation.

Sources consulted: [NVIDIA system management interface](https://docs.nvidia.com/deploy/nvidia-smi/index.html)
documents selective memory queries and unsupported values;
[NVIDIA DGX Spark specifications](https://www.nvidia.com/en-us/products/workstations/dgx-spark/)
document GB10 coherent unified memory;
[Hugging Face memory estimator caveats](https://huggingface.co/docs/accelerate/usage_guides/model_size_estimator#caveats-with-this-calculator)
explain why weight size alone is insufficient. The app's reserve percentages and
recommendation thresholds are implementation choices, not claims copied from these
sources or measurements of model speed.

## Tests

`tests/model-fit.test.mjs` and `tests/model-recommendations.test.mjs` cover known and unknown GPUs, shared memory,
busy VRAM, context length, shard accounting, malformed headers, disk capacity and the explicit download override;
the second also covers which model the shortlist marks and its two wordings.
`scripts/ui-model-fit.mjs` drives the Settings page with mocked hardware and model endpoints, and reads both marks
in the app. All of them use
fixtures: no model is downloaded and no inference runs, and the Apple Silicon and GB10 cases are fixtures too, not
measurements on those machines.
