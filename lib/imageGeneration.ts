import { resolveEndpoint } from "./provider";
import { combinedSignal } from "./limits";
import { MAX_IMAGE_BYTES, imageType, saveImageArtifact } from "./artifacts";
import { downloadPublicImage } from "./publicDownload";
import sharp from "sharp";
import { taskModelFetch, reportTaskResponseUsage } from "./taskUsageContext";
import { isTaskBudgetError } from "./taskCoordinator";
import { log } from "./log";
import { ImageGenerationError, classifyImageGenerationError, imageGenerationHttpError, type ImageGenerationStage } from "./imageGenerationError";
import { withOperationEffects, type OperationEffects } from "./operationEffects";

export const imageGenerationConfigured = () => Boolean(process.env.IMAGE_GENERATOR_ENDPOINT?.trim());
export function imageGenerationInstruction(): string {
  if (!imageGenerationConfigured()) return "Image generation is not configured. If asked to generate a picture, explain that an image service must be selected in Settings > Image generator. Do not claim an image was generated.";
  const model = process.env.IMAGE_GENERATOR_MODEL || "openai/openai/gpt-image-2";
  const preferred = process.env.IMAGE_GENERATOR_ALWAYS_USE === "true";
  return `An image service is configured. The generate_image tool uses the saved model ${JSON.stringify(model)}, independently of the chat model. ${preferred
    ? "The user enabled 'Always use this model for image generation'. For requests to generate a picture, photo, illustration or image, call generate_image with the requested description. Do not substitute a prompt, ASCII art, SVG, HTML/canvas, Python drawing, or another image service."
    : "Use generate_image when the user requests a generated picture or illustration."}
Explicit requests for drawing code, SVG, Mermaid or an interactive visualization should still be fulfilled in that format. If an existing image must be edited, explain that this tool currently supports new images only. Never claim success without a returned image artifact. If generation fails, report the error; do not silently switch services or retry a timeout that may have been billed.`;
}
export function imageGenerationPath(value: string): string {
  if (!/^\/[a-zA-Z0-9_/-]+$/.test(value) || value.startsWith("//") || value.includes("..")) throw new Error("Image route must be a relative API path, such as /images/generations.");
  return value;
}
export async function generateImageBytes(prompt: string, signal?: AbortSignal) {
  const started = Date.now();
  let stage: ImageGenerationStage = "configuration", requestSignal: AbortSignal | undefined;
  let dispatch: OperationEffects["dispatch"] = "not_dispatched";
  try {
    signal?.throwIfAborted();
    if (!imageGenerationConfigured()) throw new ImageGenerationError("disabled", stage);
    const endpoint = resolveEndpoint(process.env.IMAGE_GENERATOR_ENDPOINT);
    if (endpoint.type === "anthropic") throw new ImageGenerationError("configuration", stage);
    const model = process.env.IMAGE_GENERATOR_MODEL || "openai/openai/gpt-image-2";
    const path = imageGenerationPath(process.env.IMAGE_GENERATOR_PATH || "/images/generations");
    requestSignal = combinedSignal(signal, 300000);
    // A retry could create and bill a second image. Only an explicit new call retries.
    const response = await taskModelFetch({ purpose: "image_generation", endpoint: endpoint.id, model }, `${endpoint.baseUrl.replace(/\/$/, "")}${path}`, { method: "POST", redirect: "error", signal: requestSignal,
      headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.apiKey}` },
      body: JSON.stringify({ model, prompt, n: 1, size: process.env.IMAGE_GENERATOR_SIZE || "1024x1024" }) }, () => { stage = "dispatch"; dispatch = "dispatched_unknown"; });
    if (!response.ok || response.status === 202) {
      // A received client-error response rejected the request. A 202 or server
      // error can still represent a remote job; neither implies a local writer.
      if (response.status >= 400 && response.status < 500) dispatch = "rejected";
      await response.body?.cancel().catch(() => {});
      throw imageGenerationHttpError(response.status);
    }
    stage = "reading_response";
    const reader = response.body?.getReader(); if (!reader) throw new ImageGenerationError("invalid_response", stage);
    const chunks: Uint8Array[] = []; let length = 0;
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.length;
        if (length > MAX_IMAGE_BYTES * 1.5) throw new ImageGenerationError("response_too_large", stage); chunks.push(value); }
    } finally { await reader.cancel().catch(() => {}); }
    requestSignal.throwIfAborted();
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new ImageGenerationError("invalid_response", stage); }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new ImageGenerationError("invalid_response", stage);
    reportTaskResponseUsage(response, { promptTokens: data.usage?.input_tokens ?? data.usage?.prompt_tokens, completionTokens: data.usage?.output_tokens ?? data.usage?.completion_tokens });
    if (!Array.isArray(data.data)) throw new ImageGenerationError("invalid_response", stage);
    const item = data.data[0]; let bytes: Buffer;
    if (typeof item?.b64_json === "string" && /^[A-Za-z0-9+/\r\n]*={0,2}$/.test(item.b64_json)) bytes = Buffer.from(item.b64_json, "base64");
    else if (typeof item?.url === "string") { stage = "downloading"; bytes = await downloadPublicImage(item.url, requestSignal); }
    else throw new ImageGenerationError(item && ("b64_json" in Object(item) || "url" in Object(item)) ? "invalid_response" : "no_image", stage);
    requestSignal.throwIfAborted();
    stage = "decoding";
    if (bytes.length > MAX_IMAGE_BYTES) throw new ImageGenerationError("response_too_large", stage);
    if (!bytes.length) throw new ImageGenerationError("invalid_image", stage);
    imageType(bytes);
    dispatch = "succeeded";
    return { bytes, model, provider: endpoint.label };
  } catch (error) {
    const evidence = { dispatch, localExecutionSettled: true, localWriteStarted: false };
    if (isTaskBudgetError(error)) throw withOperationEffects(error, evidence);
    const failure = classifyImageGenerationError(error, stage, signal, requestSignal);
    logImageGenerationFailure(failure, Date.now() - started);
    throw withOperationEffects(failure, evidence);
  }
}
function logImageGenerationFailure(error: ImageGenerationError, durationMs: number) {
  log(error.code === "cancelled" ? "info" : "warn", "image-generation.failed", { code: error.code, stage: error.stage,
    ...(error.httpStatus ? { httpStatus: error.httpStatus } : {}), ...(error.networkCode ? { networkCode: error.networkCode } : {}), durationMs });
}
/** path: where to save it (png, jpg/jpeg or webp; converted when the service returns another format). */
export async function generateImage(prompt: string, root: string, signal?: AbortSignal, requested?: { path: string; replace: boolean }) {
  const generated = await generateImageBytes(prompt, signal);
  const { model, provider } = generated;
  let bytes = generated.bytes;
  const started = Date.now(); let stage: ImageGenerationStage = "decoding";
  try {
    const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
    const rotated = [5, 6, 7, 8].includes(metadata.orientation || 1);
    signal?.throwIfAborted();
    const wanted = requested && /.(png|jpe?g|webp)$/i.exec(requested.path)?.[1].toLowerCase().replace("jpg", "jpeg");
    if (requested && !wanted) throw new Error("An image path must end in .png, .jpg, .jpeg or .webp.");
    if (wanted && metadata.format !== wanted) bytes = await sharp(bytes).toFormat(wanted as "png" | "jpeg" | "webp").toBuffer();
    stage = "saving";
    return { ...saveImageArtifact(bytes, root, requested), width: rotated ? metadata.height : metadata.width,
      height: rotated ? metadata.width : metadata.height, model, provider };
  } catch (error) {
    const failure = classifyImageGenerationError(error, stage, signal);
    logImageGenerationFailure(failure, Date.now() - started);
    throw withOperationEffects(failure, { dispatch: "succeeded", localExecutionSettled: true, localWriteStarted: stage === "saving" });
  }
}
