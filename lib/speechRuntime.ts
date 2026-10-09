import { nativeArchitecture, type Asset, type Release } from "./nativeRuntime";

/**
 * The whisper.cpp build this machine can run, chosen the way the llama.cpp one is (lib/nativeRuntime.ts) and for the
 * same reason: only upstream's own numbered builds, only an asset whose digest and size GitHub itself states, and only
 * a CUDA build whose toolkit the installed driver can run. Windows on ARM is covered by upstream - `cpu-arm64` and a
 * CUDA arm64 build both ship - which is why this can be a managed runtime at all rather than a thing the user installs.
 *
 * It is a separate chooser rather than a parameter on the llama one: the names carry no tag
 * (`whisper-bin-win-cpu-arm64.zip`), there is no separate `cudart-` asset to pair, and sharing the function would mean
 * a regex with holes in it for both projects.
 */
export type WhisperAssets = { release: string; backend: string; assets: Asset[] };

const DOWNLOAD_HOST = "https://github.com/ggml-org/whisper.cpp/releases/download";

export function chooseWhisperAssets(releases: Release[], arch: string, cuda: number | null): WhisperAssets {
  if (!["arm64", "x64"].includes(arch)) throw new Error("No native Windows build for this architecture.");
  for (const release of releases) {
    // Upstream tags its binary builds bNNNN and its version tags vN.N.N; only the former carry assets.
    if (release.draft || !/^b\d+$/.test(release.tag_name) || !Array.isArray(release.assets)) continue;
    const candidates = release.assets.flatMap(asset => {
      // Upstream is not consistent about the toolkit version: the x64 builds say "cuda-11.8.0" and the arm64 one says
      // "cuda-13.4", so the patch component has to be optional or half the catalog is invisible.
      const match = asset.name.match(new RegExp(`^whisper-bin-win-(cpu|cuda-(\\d+)\\.(\\d+)(?:\\.\\d+)?)-${arch}\\.zip$`));
      if (!match) return [];
      const version = match[1] === "cpu" ? 0 : Number(match[2]) + Number(match[3]) / 100;
      return (cuda === null ? !version : version && version <= cuda) ? [{ asset, version, backend: match[1] }] : [];
    }).sort((a, b) => b.version - a.version);
    for (const candidate of candidates) {
      const asset = candidate.asset;
      if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest || "") || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 2 * 1024 ** 3) continue;
      if (asset.browser_download_url !== `${DOWNLOAD_HOST}/${release.tag_name}/${asset.name}`) continue;
      return { release: release.tag_name, backend: candidate.backend, assets: [asset] };
    }
  }
  throw new Error(cuda === null
    ? `No verified native Windows ${arch} CPU build of whisper.cpp is available.`
    : `No verified native Windows ${arch} CUDA build of whisper.cpp matches this driver. Update the NVIDIA driver, or transcription can run on the CPU build.`);
}

/**
 * The model, pinned by content. Upstream serves these from a Hugging Face revision rather than the release, so the
 * commit is part of the address: a tag that moves would otherwise change what "base" means underneath us. `base` is
 * the smallest model that is usefully accurate on dictation, and the one to start from before offering a choice.
 */
export const WHISPER_MODELS = {
  base: {
    file: "ggml-base.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin",
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    bytes: 147_951_465,
  },
} as const;

export type WhisperModelName = keyof typeof WHISPER_MODELS;

/** Where a downloaded model goes, beside the runtime it is read by rather than inside the unpacked build. */
export const whisperModelHome = (home: string) => `${home}/models`;

export const whisperSupport = (platform: string = process.platform, arch = nativeArchitecture()) =>
  platform === "win32" && ["arm64", "x64"].includes(arch)
    ? { automatic: true as const, reason: "" }
    : { automatic: false as const, reason: "Automatic speech runtime setup is Windows-only for now; point the app at your own whisper-cli build." };
