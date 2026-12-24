export type HardwareSnapshot = {
  checkedAt: number; platform: string; arch: string; cpu: string;
  ramTotal: number; ramAvailable: number; diskFree: number | null;
  /** The memory installed in the computer, where the system says (Windows: its memory modules together). It is more than
   * ramTotal where part of it is set aside for a unified GPU; absent or null when it was not read. */
  installedMemory?: number | null;
  gpus: { name: string; total: number | null; free: number | null; unified: boolean }[];
  notes: string[];
};
export type ModelMemoryMetadata = {
  architecture?: string; layers?: number; embedding?: number; heads?: number;
  kvHeads?: number; keyLength?: number; valueLength?: number; context?: number;
  /** Hybrid models (qwen3next, qwen35): every Nth layer is full attention, the others are recurrent. */
  fullAttentionInterval?: number;
  /** Sliding-window attention span in tokens (laguna). */
  slidingWindow?: number;
  /** The file has ssm.* keys: a recurrent state that llama.cpp cannot roll back to an earlier position. */
  recurrent?: boolean;
  /**
   * The value of the file's `<architecture>.decision.type` key (llama.cpp's decision models, for example
   * "nvidia-nemotron-decision"): the model answers questions about a state at /v1/systemone and cannot chat, although
   * the file may carry an ordinary chat template too.
   */
  decisionType?: string;
  /** Its sizes (ssm.conv_kernel, state_size, group_count, inner_size): the state llama.cpp keeps per sequence and copies into each prompt checkpoint. */
  ssmConvKernel?: number; ssmStateSize?: number; ssmGroupCount?: number; ssmInnerSize?: number;
};
export type ModelFit = {
  status: "fits" | "caution" | "not-recommended" | "unknown";
  title: string; reasons: string[]; suggestions: string[];
  hardware: HardwareSnapshot; downloadBytes: number; weightBytes: number;
  imageComponent?: { file: string; bytes: number };
  /** Why the repository's image projector does not go with this download (lib/models/modelLibrary.ts downloadProjector). */
  imageWithheld?: string;
  /** The file's model type, when the installed llama.cpp does not know it and would refuse to load the file. */
  unknownArchitecture?: string;
  contextTokens: number; kvBytes: number | null; overheadBytes: number; estimatedBytes: number | null;
  memoryBudget: number | null; memoryLabel: string; diskEnough: boolean | null;
  alternatives: { file: string; bytes: number }[];
};
