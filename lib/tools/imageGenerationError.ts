export type ImageGenerationStage = "configuration" | "dispatch" | "reading_response" | "downloading" | "decoding" | "saving";
export type ImageGenerationCode = "disabled" | "configuration" | "cancelled" | "timeout" | "authentication" | "model_route"
  | "rate_limited" | "service_unavailable" | "request_rejected" | "network_error" | "invalid_response" | "no_image"
  | "response_too_large" | "unsupported_async" | "download_failed" | "invalid_image" | "save_failed" | "generation_failed";

const MESSAGES: Record<ImageGenerationCode, string> = {
  disabled: "Image generation is disabled. Choose and save a server in Settings > Image generator.",
  configuration: "The saved image service or API route is not usable. Check the server, model and route in Settings > Image generator.",
  cancelled: "Image generation was cancelled. The provider may still finish or charge for the request; it was not retried.",
  timeout: "Image generation did not finish within 300 seconds. The provider may still finish or charge for the request; it was not retried.",
  authentication: "The image service refused access. Check the saved API key and its permission to use this image model.",
  model_route: "The image service could not find the selected model or API route. Check both in Settings > Image generator.",
  rate_limited: "The image service reached a rate or usage limit. Check your provider's allowance before trying again.",
  service_unavailable: "The image service returned a server error. Generation may still have been charged; the request was not retried.",
  request_rejected: "The image service rejected this request. Check the image model, API route, size and description.",
  network_error: "The connection to the image service failed or was interrupted. The provider may still finish or charge for the request; it was not retried.",
  invalid_response: "The image service returned an invalid Images API response. Expected JSON with data[0].b64_json or data[0].url.",
  no_image: "The image service returned no image. Expected data[0].b64_json or data[0].url.",
  response_too_large: "The generated image or response exceeds the supported 24 MiB image limit.",
  unsupported_async: "The image service accepted an asynchronous job (HTTP 202), but this connection requires a completed Images API response. The job was not submitted again.",
  download_failed: "The service returned an image URL, but the image could not be downloaded. It must be public HTTPS without credentials; no new image was requested.",
  invalid_image: "Expected a PNG, JPEG, WebP or GIF image within the supported pixel limit. The service returned an empty, invalid or unsupported image.",
  save_failed: "The image was generated but could not be saved to the workspace. Check access and available disk space before requesting another image.",
  generation_failed: "Image generation failed before a usable image was returned. The request was not retried.",
};
const STAGES = new Set<ImageGenerationStage>(["configuration", "dispatch", "reading_response", "downloading", "decoding", "saving"]);
const NETWORK_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "EPIPE",
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID",
]);

type FailureOptions = { httpStatus?: number; networkCode?: string };
export type ImageGenerationFailure = { code: ImageGenerationCode; stage: ImageGenerationStage; message: string } & FailureOptions;
/** Messages and diagnostics are code-owned. Never retain a provider body, URL, prompt or raw error as a cause. */
export class ImageGenerationError extends Error {
  readonly code: ImageGenerationCode;
  readonly stage: ImageGenerationStage;
  readonly httpStatus?: number;
  readonly networkCode?: string;
  constructor(code: ImageGenerationCode, stage: ImageGenerationStage, options: FailureOptions = {}) {
    const httpStatus = Number.isInteger(options.httpStatus) && options.httpStatus! >= 100 && options.httpStatus! <= 599 ? options.httpStatus : undefined;
    const networkCode = options.networkCode && NETWORK_CODES.has(options.networkCode) ? options.networkCode : undefined;
    super(`${MESSAGES[code]}${httpStatus && code !== "unsupported_async" ? ` (HTTP ${httpStatus})` : ""}${networkCode ? ` (${networkCode})` : ""}`);
    this.name = "ImageGenerationError";
    this.code = code; this.stage = stage; this.httpStatus = httpStatus; this.networkCode = networkCode;
  }
}

/** Recognize separate Next server module copies while rebuilding every public field from an allowlist. */
export function imageGenerationFailure(error: unknown): ImageGenerationFailure | null {
  if (!error || typeof error !== "object") return null;
  const value = error as Partial<ImageGenerationError>;
  if (value.name !== "ImageGenerationError" || typeof value.code !== "string" || !Object.hasOwn(MESSAGES, value.code)
    || !value.stage || !STAGES.has(value.stage)) return null;
  const safe = new ImageGenerationError(value.code, value.stage, { httpStatus: value.httpStatus, networkCode: value.networkCode });
  return { code: safe.code, stage: safe.stage, message: safe.message,
    ...(safe.httpStatus ? { httpStatus: safe.httpStatus } : {}), ...(safe.networkCode ? { networkCode: safe.networkCode } : {}) };
}

function networkCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  for (let value = error; value && typeof value === "object" && !seen.has(value) && seen.size < 8;) {
    seen.add(value);
    const item = value as { code?: unknown; cause?: unknown };
    if (typeof item.code === "string" && NETWORK_CODES.has(item.code)) return item.code;
    value = item.cause;
  }
  return undefined;
}

/** A caller's stop wins over the deadline. A transport timeout is not falsely reported as our five-minute deadline. */
export function classifyImageGenerationError(error: unknown, stage: ImageGenerationStage, signal?: AbortSignal, requestSignal?: AbortSignal): ImageGenerationError {
  if (signal?.aborted) return new ImageGenerationError("cancelled", stage);
  if (requestSignal?.aborted) return new ImageGenerationError("timeout", stage);
  const existing = imageGenerationFailure(error);
  if (existing) return new ImageGenerationError(existing.code, existing.stage, existing);
  const code = networkCode(error);
  if (code && ["dispatch", "reading_response", "downloading"].includes(stage)) return new ImageGenerationError("network_error", stage, { networkCode: code });
  return new ImageGenerationError(stage === "configuration" ? "configuration" : stage === "downloading" ? "download_failed"
    : stage === "decoding" ? "invalid_image" : stage === "saving" ? "save_failed" : "generation_failed", stage);
}

export function imageGenerationHttpError(status: number): ImageGenerationError {
  const code = status === 202 ? "unsupported_async" : status === 401 || status === 403 ? "authentication" : status === 404 ? "model_route"
    : status === 429 ? "rate_limited" : status >= 500 ? "service_unavailable" : "request_rejected";
  return new ImageGenerationError(code, "dispatch", { httpStatus: status });
}
