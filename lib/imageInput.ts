import type { Message, TurnConfig } from "./provider";

type ImageInputConfig = Pick<TurnConfig, "endpoint" | "model" | "supportsImages">;

export function hasImageInput(messages: Message[]): boolean {
  return messages.some(message => Array.isArray(message.content)
    && message.content.some(part => part.type === "image_url"));
}

export class ImageInputUnsupportedError extends Error {
  constructor(cfg: ImageInputConfig) {
    super(`The model ${JSON.stringify(cfg.model)} on ${cfg.endpoint.label} cannot receive images in its current server configuration. Choose an image-capable model, or load the matching mmproj projector if this llama.cpp model supports vision. The images were not removed or sent to another model.`);
    this.name = "ImageInputUnsupportedError";
  }
}

/** Only an explicit capability rejection blocks input; absent metadata stays unknown. */
export function assertImageInputSupported(messages: Message[], cfg: ImageInputConfig): void {
  if (cfg.supportsImages === false && hasImageInput(messages)) throw new ImageInputUnsupportedError(cfg);
}

export function isImageInputRejection(message: string): boolean {
  return /\bimage input is not supported\b|\bdoes not support image input\b/i.test(message);
}
