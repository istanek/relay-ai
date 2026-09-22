import { resolveEndpoint } from "./provider";
import { combinedSignal } from "./limits";
import { MAX_IMAGE_BYTES, imageType, saveImageArtifact } from "./artifacts";
import { downloadPublicImage } from "./publicDownload";
import sharp from "sharp";
import { taskModelFetch, reportTaskResponseUsage } from "./taskUsageContext";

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
  if (!imageGenerationConfigured()) throw new Error("Image generation is disabled. Choose a server in Settings → Image generator.");
  const endpoint = resolveEndpoint(process.env.IMAGE_GENERATOR_ENDPOINT);
  if (endpoint.type === "anthropic") throw new Error("The Anthropic Messages API does not provide the configured Images API. Choose an image service in Settings.");
  const model = process.env.IMAGE_GENERATOR_MODEL || "openai/openai/gpt-image-2";
  const path = imageGenerationPath(process.env.IMAGE_GENERATOR_PATH || "/images/generations");
  const requestSignal = combinedSignal(signal, 300000);
  // A retry could create and bill a second image. Only an explicit new call retries.
  const response = await taskModelFetch({ purpose: "image_generation", endpoint: endpoint.id, model }, `${endpoint.baseUrl.replace(/\/$/, "")}${path}`, { method: "POST", redirect: "error", signal: requestSignal,
    headers: { "content-type": "application/json", authorization: `Bearer ${endpoint.apiKey}` },
    body: JSON.stringify({ model, prompt, n: 1, size: process.env.IMAGE_GENERATOR_SIZE || "1024x1024" }) });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Image generation returned HTTP ${response.status}. Check the model, API route and key in Settings → Image generator.`); }
  const reader = response.body?.getReader(); if (!reader) throw new Error("Image server returned no response.");
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.length;
      if (length > MAX_IMAGE_BYTES * 1.5) throw new Error("Image response is too large."); chunks.push(value); }
  } finally { await reader.cancel().catch(() => {}); }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Error("Image server did not return Images API JSON."); }
  reportTaskResponseUsage(response, { promptTokens: data.usage?.input_tokens ?? data.usage?.prompt_tokens, completionTokens: data.usage?.output_tokens ?? data.usage?.completion_tokens });
  const item = data.data?.[0]; let bytes: Buffer;
  if (typeof item?.b64_json === "string" && /^[A-Za-z0-9+/\r\n]*={0,2}$/.test(item.b64_json)) bytes = Buffer.from(item.b64_json, "base64");
  else if (typeof item?.url === "string") bytes = await downloadPublicImage(item.url, requestSignal);
  else throw new Error("The server returned no image (expected data[0].b64_json or data[0].url).");
  requestSignal.throwIfAborted();
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("Generated image exceeds 24 MiB or is empty.");
  imageType(bytes);
  return { bytes, model, provider: endpoint.label };
}
export async function generateImage(prompt: string, root: string, signal?: AbortSignal) {
  const { bytes, model, provider } = await generateImageBytes(prompt, signal);
  const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
  const rotated = [5, 6, 7, 8].includes(metadata.orientation || 1);
  signal?.throwIfAborted();
  return { ...saveImageArtifact(bytes, root), width: rotated ? metadata.height : metadata.width,
    height: rotated ? metadata.width : metadata.height, model, provider };
}
