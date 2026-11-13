/**
 * A model connection that refused a request or did not answer, named in the message for the run's banner
 * (lib/review/reviewPresentation.ts failureNotice). The name is the user's own text, so patterns over what the server said - a
 * context rejection and the limit it reports (lib/agent/runLoopTurn.ts, lib/models/modelContext.ts) - read `detail` instead: a
 * connection labelled "GLM (128k context window)" made its 401 look like a context rejection (review 2026-10-21).
 */
export class ModelEndpointError extends Error {
  readonly detail: string;
  constructor(message: string, detail: string, options?: ErrorOptions) {
    super(message, options);
    this.detail = detail;
  }
}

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
  let message = body;
  try { const error = JSON.parse(body)?.error; message = typeof error === "string" ? error : typeof error?.message === "string" ? error.message : body; }
  catch { /* A plain-text error is read as it is. */ }
  return /\bincomplete request body\b/i.test(message);
}
