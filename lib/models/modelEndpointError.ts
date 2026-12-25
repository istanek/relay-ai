/**
 * A model connection that refused a request or did not answer, named in the message for the run's banner
 * (lib/review/reviewPresentation.ts failureNotice). The name is the user's own text, so patterns over what the server said - a
 * context rejection and the limit it reports (lib/agent/runLoopTurn.ts, lib/models/modelContext.ts) - read `detail` instead: a
 * connection labelled "GLM (128k context window)" made its 401 look like a context rejection (review 2026-10-21).
 */
export class ModelEndpointError extends Error {
  readonly detail: string;
  /** Set when the server may answer the same request later (lib/models/modelOutage.ts); not for a refusal. */
  readonly outage?: ModelOutage;
  constructor(message: string, detail: string, options?: ErrorOptions & { outage?: ModelOutage }) {
    super(message, options);
    this.detail = detail;
    this.outage = options?.outage;
  }
}

/** Why a server that is set up correctly did not take a request: it could not be reached, or it said it cannot serve
 * now. loading: it said that its model is still loading (llama.cpp, HTTP 503). */
export type ModelOutage = { kind: "connection"; code: string } | { kind: "status"; status: number; loading?: boolean };

/** What the provider said, without the connection's name. */
export const providerWords = (error: unknown): string => error instanceof ModelEndpointError ? error.detail : String(error);

/**
 * The server says the request did not arrive whole: HTTP 408, or a 400 whose error is that the request body was
 * incomplete. It has processed nothing, so the same request can be sent again; each adapter does that once (`resend`).
 * Without it a task's first run ended as failed after 29 minutes of work on one such answer from the model server,
 * and waited for the user's Continue (live run, 2026-11-12). A second such answer is the server's to explain.
 */
export function requestNotReceived(status: number, body: string): boolean {
  if (status === 408) return true;
  if (status !== 400) return false;
  return /\bincomplete request body\b/i.test(rejection(body).message);
}

/**
 * HTTP 403 with a web page: something on the way refused the request before the model service read it, so it says
 * nothing about the key. A company gateway can answer so while the VPN is off, and takes the same request again when it
 * is back.
 */
export const refusedOnTheWay = (status: number, body: string): boolean => status === 403 && /^\s*<(?:!doctype\s+html|html)\b/i.test(body);

/**
 * What the server said in a rejection, for the log: its error message without the rest of the body, on one line, cut to
 * 200 characters. The log keeps no response body, since one can echo the request (lib/platform/log.ts). The server's
 * own message is the exception: without it a rejection could only be explained by sending the request again (2026-12-01:
 * HTTP 500 from a chat template, and the router keeps no body either). It is the start of what the run's banner shows
 * when the rejection ends the run, and the log masks credentials in it as in every field.
 */
export const rejectionWords = (body: string): string => rejection(body).message.replace(/\s+/g, " ").trim().slice(0, 200);

/** The error of a rejection's body as OpenAI-compatible servers write it: its message and its code or type. A plain-text body is read as it is. */
function rejection(body: string): { message: string; code: string } {
  try {
    const error = JSON.parse(body)?.error;
    return { message: typeof error === "string" ? error : typeof error?.message === "string" ? error.message : body,
      code: typeof error?.code === "string" ? error.code : typeof error?.type === "string" ? error.type : "" };
  } catch { return { message: body, code: "" }; }
}

/**
 * The connection does not offer the model the run asked for. A gateway that routes by model ID (NVIDIA PAIR answers
 * HTTP 502 "no available node advertises the requested model", Ollama's native lookup 404) says so at once, and the
 * answer does not change until the model or the connection does: it is a setting to correct, not an outage to retry
 * (run mx4hp8kfvop0hl, 2026-12-01: two retries, no token, and a banner that said to continue once the server was
 * available again). `available`: the IDs the connection lists, when that list could be read.
 */
export class ModelNotOfferedError extends ModelEndpointError {
  readonly model: string; readonly available: string[];
  constructor(endpoint: { label: string; baseUrl: string }, model: string, available: string[], options?: ErrorOptions) {
    const more = available.length > 12 ? `, and ${available.length - 12} more` : "";
    const list = available.length ? ` Available: ${available.slice(0, 12).join(", ")}${more}.` : "";
    const text = `Model "${model}" is not offered by the connection "${endpoint.label}" (${endpoint.baseUrl}).${list}`;
    super(text, text, options);
    this.model = model; this.available = available;
  }
}

/**
 * A rejection that names the model as unknown to the connection: the 502 of a router with no node for it, a 404 and the
 * codes and words OpenAI-compatible servers use. A 502 or 503 without these words is an outage, which retries.
 */
export function modelNotOffered(status: number, body: string): boolean {
  if (![400, 404, 422, 502].includes(status)) return false;
  const { message, code } = rejection(body);
  return code === "model_not_found" || /\bno available node advertises the requested model\b/i.test(message)
    || /\bmodel_not_found\b/i.test(message) || /\bmodel\b[^\n]{0,120}\b(?:not found|does not exist|is not available)\b/i.test(message);
}
