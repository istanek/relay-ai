/**
 * GGUF v3 headers for tests: a string is a string value, a number a uint32, an array of
 * numbers an int32 array. No tensors; readers only need the metadata at the front.
 * The layouts below are the keys of the owner's models (read from C:\models, 2026-09-29).
 */
export function ggufHeader(entries) {
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }, str = s => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  const value = v => typeof v === "string" ? [u32(8), str(v)] : Array.isArray(v) ? [u32(9), u32(5), u64(v.length), ...v.map(i32)] : [u32(4), u32(v)];
  return Buffer.concat([Buffer.from("GGUF"), u32(3), u64(0), u64(entries.length), ...entries.flatMap(([key, v]) => [str(key), ...value(v)])]);
}

/** A structurally complete GGUF with one scalar FP32 tensor, for discovery/load fixtures. */
export function ggufModel(entries = [], { version = 3, value = 1 } = {}) {
  const header = ggufHeader(entries);
  header.writeUInt32LE(version, 4); header.writeBigUInt64LE(1n, 8);
  const name = Buffer.from("fixture.weight"), tensor = Buffer.alloc(8 + name.length + 4 + 8 + 4 + 8);
  let offset = 0;
  tensor.writeBigUInt64LE(BigInt(name.length), offset); offset += 8;
  name.copy(tensor, offset); offset += name.length;
  tensor.writeUInt32LE(1, offset); offset += 4; // dimensions
  tensor.writeBigUInt64LE(1n, offset); offset += 8; // one element
  tensor.writeUInt32LE(0, offset); offset += 4; // GGML_TYPE_F32
  tensor.writeBigUInt64LE(0n, offset); // offset in the tensor data section
  const padding = Buffer.alloc((32 - (header.length + tensor.length) % 32) % 32);
  const data = Buffer.alloc(4); data.writeFloatLE(value);
  return Buffer.concat([header, tensor, padding, data]);
}

/** Qwen3-Coder-Next: hybrid, full attention every 4th of 48 layers, 2 KV heads of 256. */
export const qwen3next = (context = 262144) => [["general.architecture", "qwen3next"], ["general.name", "Qwen3-Coder-Next"], ["qwen3next.block_count", 48], ["qwen3next.context_length", context],
  ["qwen3next.embedding_length", 2048], ["qwen3next.attention.head_count", 16], ["qwen3next.attention.head_count_kv", 2], ["qwen3next.attention.key_length", 256], ["qwen3next.attention.value_length", 256],
  ["qwen3next.ssm.conv_kernel", 4], ["qwen3next.ssm.state_size", 128], ["qwen3next.ssm.group_count", 16], ["qwen3next.ssm.time_step_rank", 32], ["qwen3next.ssm.inner_size", 4096],
  ["qwen3next.full_attention_interval", 4], ["tokenizer.ggml.model", "gpt2"]];
/** Qwen3.8-27B: hybrid, 65 blocks (one of them MTP), 4 KV heads of 256. */
export const qwen35 = () => [["general.architecture", "qwen35"], ["qwen35.block_count", 65], ["qwen35.context_length", 262144], ["qwen35.embedding_length", 5120],
  ["qwen35.attention.head_count", 24], ["qwen35.attention.head_count_kv", 4], ["qwen35.attention.key_length", 256], ["qwen35.attention.value_length", 256],
  ["qwen35.ssm.conv_kernel", 4], ["qwen35.ssm.state_size", 128], ["qwen35.ssm.group_count", 16], ["qwen35.ssm.time_step_rank", 48], ["qwen35.ssm.inner_size", 6144],
  ["qwen35.full_attention_interval", 4]];
/** Laguna-XS-2.1: sliding-window attention (512), per-layer head counts. */
export const laguna = () => [["general.architecture", "laguna"], ["laguna.block_count", 40], ["laguna.context_length", 262144], ["laguna.embedding_length", 2048],
  ["laguna.attention.head_count", Array.from({ length: 40 }, (_, i) => i % 4 ? 64 : 48)], ["laguna.attention.head_count_kv", 8], ["laguna.attention.key_length", 128],
  ["laguna.attention.value_length", 128], ["laguna.attention.sliding_window", 512]];
/** A plain transformer trained for `context` tokens. */
export const llama = (context = 8192) => [["general.architecture", "llama"], ["llama.block_count", 32], ["llama.context_length", context], ["llama.embedding_length", 4096],
  ["llama.attention.head_count", 32], ["llama.attention.head_count_kv", 8]];
