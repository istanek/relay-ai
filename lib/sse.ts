/** Shared by the provider client and UI. Handles CRLF, split UTF-8 and final frames. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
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
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
