import sharp from "sharp";
import { generateImageBytes } from "../tools/imageGeneration";
import { BOT_ICON_SIZE, validBotImage } from "./botImage";
import { imageType, MAX_IMAGE_BYTES } from "../tools/artifacts";
export async function resizeBotIcon(bytes: Buffer): Promise<string> {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error("Invalid icon image size.");
  imageType(bytes);
  const icon = await sharp(bytes, { limitInputPixels: 16 * 1024 * 1024, failOn: "warning", pages: 1 })
    .rotate().resize(BOT_ICON_SIZE, BOT_ICON_SIZE, { fit: "cover", position: "centre" }).toColourspace("srgb").ensureAlpha().png({ compressionLevel: 9 }).toBuffer();
  const value = `data:image/png;base64,${icon.toString("base64")}`;
  if (!validBotImage(value)) throw new Error("Could not produce a small bot icon.");
  return value;
}
export async function generateBotIcon(description: string, signal?: AbortSignal) {
  if (typeof description !== "string" || !description.trim() || description.length > 2000) throw new Error("Describe the icon in up to 2000 characters.");
  const generated = await generateImageBytes(`Create one square avatar icon for an AI bot. A single recognizable central subject, clear silhouette, simple background, strong contrast, no text or lettering. Leave a little margin. It will be displayed at 22–56 pixels and stored as a 96 × 96 icon. Visual description: ${description}`, signal);
  signal?.throwIfAborted();
  const avatarImage = await resizeBotIcon(generated.bytes); signal?.throwIfAborted();
  return { avatarImage, width: BOT_ICON_SIZE, height: BOT_ICON_SIZE, model: generated.model };
}
