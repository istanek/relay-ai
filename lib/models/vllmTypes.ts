export type VllmModel = { id: string; name: string; source: string; toolParser: string; reasoningParser: string; textOnly: boolean };
export type VllmSettings = {
  python: string; cudaHome: string; cCompiler: string; cxxCompiler: string; cacheDirectory: string; port: number;
  contextTokens: number; gpuMemoryUtilization: number; maxSequences: number; batchTokens: number;
  disableAutotune: boolean; autoRestore: boolean; models: VllmModel[];
};
