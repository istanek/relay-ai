export type HardwareSnapshot = {
  checkedAt: number; platform: string; arch: string; cpu: string;
  ramTotal: number; ramAvailable: number; diskFree: number | null;
  gpus: { name: string; total: number | null; free: number | null; unified: boolean }[];
  notes: string[];
};
export type ModelMemoryMetadata = {
  architecture?: string; layers?: number; embedding?: number; heads?: number;
  kvHeads?: number; keyLength?: number; valueLength?: number; context?: number;
};
export type ModelFit = {
  status: "fits" | "caution" | "not-recommended" | "unknown";
  title: string; reasons: string[]; suggestions: string[];
  hardware: HardwareSnapshot; downloadBytes: number; weightBytes: number;
  imageComponent?: { file: string; bytes: number };
  contextTokens: number; kvBytes: number | null; overheadBytes: number; estimatedBytes: number | null;
  memoryBudget: number | null; memoryLabel: string; diskEnough: boolean | null;
  alternatives: { file: string; bytes: number }[];
};
