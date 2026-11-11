/**
 * Cancels a response body's reader when the signal aborts, so a pending read ends as done and the connection closes. On
 * Node 22, once garbage collection has run, an aborted fetch signal no longer ends a body that is already streaming: a
 * model stream gone silent (a long prefill, a stalled server) ignored Stop until its next byte. Returns the detach function.
 */
export function cancelOnAbort(reader: ReadableStreamDefaultReader<Uint8Array>, signal?: AbortSignal): () => void {
  if (!signal) return () => {};
  const cancel = () => { reader.cancel(signal.reason).catch(() => undefined); };
  if (signal.aborted) { cancel(); return () => {}; }
  signal.addEventListener("abort", cancel, { once: true });
  return () => signal.removeEventListener("abort", cancel);
}

/** Shared by the provider client and UI. Handles CRLF, split UTF-8 and final frames. A signal's abort ends it (cancelOnAbort). */
export async function* sseData(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader(), detach = cancelOnAbort(reader, signal);
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  const consume = (line: string): string | undefined => {
    if (!line) {
      const payload = data.length ? data.join("\n") : undefined;
      data = [];
      return payload;
    }
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    return undefined;
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const payload = consume(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
        if (payload !== undefined) yield payload;
      }
      if (done) {
        if (buffer) consume(buffer.replace(/\r$/, ""));
        const payload = consume("");
        if (payload !== undefined) yield payload;
        break;
      }
    }
  } finally {
    detach();
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
