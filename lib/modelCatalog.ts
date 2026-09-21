// A deliberately small, reviewed shortlist. Files are resolved to immutable HF
// revisions at runtime; sizes and availability are never taken from this catalog.
// Selection provenance: docs/MODEL-COMPATIBILITY.md.
export const modelCatalog = [
  { id: "qwen38-27b", name: "Qwen3.8 27B", description: "General chat, writing and agent tasks. The smaller download of these two models.",
    repo: "unsloth/Qwen3.8-27B-GGUF", file: "Qwen3.8-27B-UD-Q4_K_M.gguf", quantization: "UD-Q4_K_M", nativeContext: 262144 },
  { id: "qwen36-35b", name: "Qwen3.6 35B-A3B", description: "A mixture-of-experts option for agent tasks and coding, with a larger memory footprint.",
    repo: "unsloth/Qwen3.6-35B-A3B-MTP-GGUF", file: "Qwen3.6-35B-A3B-UD-Q4_K_M.gguf", quantization: "UD-Q4_K_M", nativeContext: 262144 },
] as const;
export type CatalogModel = typeof modelCatalog[number];
