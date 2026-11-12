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
