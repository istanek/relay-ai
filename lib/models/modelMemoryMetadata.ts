import type { ModelMemoryMetadata } from "./modelFitTypes";
/** Bounded GGUF v2/v3 prefix parser. Missing/truncated/unsupported fields stay unknown. */
export function ggufMemoryMetadata(buffer: Buffer): ModelMemoryMetadata {
  const result: ModelMemoryMetadata = {};
  try {
    if (buffer.length < 24 || buffer.toString("ascii", 0, 4) !== "GGUF" || ![2, 3].includes(buffer.readUInt32LE(4))) return result;
    let offset = 24;
    const count = Number(buffer.readBigUInt64LE(16)); if (!Number.isSafeInteger(count) || count > 10000) return result;
    const take = (n: number) => { if (!Number.isSafeInteger(n) || n < 0 || offset + n > buffer.length) throw new Error("Truncated metadata"); const pos = offset; offset += n; return pos; };
    const u32 = () => buffer.readUInt32LE(take(4)), u64 = () => Number(buffer.readBigUInt64LE(take(8)));
    const str = () => { const length = u64(); return buffer.toString("utf8", take(length), offset); };
    const widths: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
    const skip = (type: number, depth = 0): void => {
      if (depth > 2) throw new Error("Nested metadata");
      if (type === 8) { take(u64()); return; }
      if (type === 9) { const element = u32(), length = u64(); if (!Number.isSafeInteger(length) || length > 1000000) throw new Error("Invalid array"); if (widths[element]) take(widths[element] * length); else for (let i = 0; i < length; i++) skip(element, depth + 1); return; }
      if (!widths[type]) throw new Error("Unknown metadata type"); take(widths[type]);
    };
    const values = new Map<string, number>(), recurrent = new Set<string>();
    for (let i = 0; i < count; i++) {
      const key = str(), type = u32();
      // Any ssm.* key means the model keeps a recurrent state; four of them give its size.
      if (/^[^.]+\.ssm\./.test(key)) recurrent.add(key.slice(0, key.indexOf(".")));
      if (key === "general.architecture" && type === 8) result.architecture = str().slice(0, 100);
      // A decision model names its type under its own architecture; llama.cpp has several such types.
      else if (key.endsWith(".decision.type") && type === 8) result.decisionType = str().slice(0, 100);
      else if (/\.(?:block_count|embedding_length|context_length|full_attention_interval|attention\.(?:head_count|head_count_kv|key_length|value_length|sliding_window)|ssm\.(?:conv_kernel|state_size|group_count|inner_size))$/.test(key) && [4, 5, 10, 11].includes(type)) {
        const value = type === 4 ? u32() : type === 5 ? buffer.readInt32LE(take(4)) : type === 10 ? u64() : Number(buffer.readBigInt64LE(take(8)));
        if (Number.isSafeInteger(value) && value > 0) values.set(key, value);
      } else skip(type);
      // Stop before tokenizer tables once the common metadata needed for a cache is present.
      const a = result.architecture;
      if (a) {
        result.layers = values.get(`${a}.block_count`); result.embedding = values.get(`${a}.embedding_length`); result.context = values.get(`${a}.context_length`);
        result.heads = values.get(`${a}.attention.head_count`); result.kvHeads = values.get(`${a}.attention.head_count_kv`);
        result.keyLength = values.get(`${a}.attention.key_length`); result.valueLength = values.get(`${a}.attention.value_length`);
        // Set only when present, so a plain transformer's metadata keeps its shape.
        const interval = values.get(`${a}.full_attention_interval`), window = values.get(`${a}.attention.sliding_window`);
        if (interval) result.fullAttentionInterval = interval;
        if (window) result.slidingWindow = window;
        if (recurrent.has(a)) result.recurrent = true;
        for (const [field, name] of [["ssmConvKernel", "conv_kernel"], ["ssmStateSize", "state_size"], ["ssmGroupCount", "group_count"], ["ssmInnerSize", "inner_size"]] as const) {
          const value = values.get(`${a}.ssm.${name}`);
          if (value) result[field] = value;
        }
      }
    }
  } catch { /* Preserve fields read before a bounded/truncated prefix ended. */ }
  return result;
}
