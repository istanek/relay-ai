/** What a llama.cpp library has of its model types: their names as strings, beside the message of a refused load. */
export const engineLibrary = names => Buffer.from(["\x7fcode", "llama", "qwen2", "gemma", ...names, "unknown model architecture: '%s'", "end"].join("\0") + "\0", "latin1");

/** stderr of llama-server b13685 for a GGUF of another program (2026-12-24), with its colours; the path is shortened. */
const line = (time, level, text) => `\u001b[34m${time}\u001b[0m \u001b[31m${level} ${text}\u001b[0m`;
export const REFUSED_MISTRAL5 = [
  line("0.00.268.847", "E", "llama_model_load: error loading model: unknown model architecture: 'mistral5'"),
  line("0.00.268.857", "E", "llama_model_load_from_file_impl: failed to load model"),
  line("0.00.268.888", "E", "common_fit_params: encountered an error while trying to fit params to free device memory: failed to load model"),
  line("0.00.304.388", "E", "llama_model_load: error loading model: unknown model architecture: 'mistral5'"),
  line("0.00.304.402", "E", "llama_model_load_from_file_impl: failed to load model"),
  line("0.00.304.420", "E", "cmn  common_init_: failed to load model 'C:\\models\\other.gguf'"),
  line("0.00.304.427", "E", "srv    load_model: failed to load model, 'C:\\models\\other.gguf'"),
  line("0.00.306.463", "E", "srv  server_run_i: exiting due to model loading error"),
].join("\n") + "\n";
