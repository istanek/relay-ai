export function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  return value !== undefined && value !== null && value !== "" && Number.isFinite(number)
    ? Math.min(max, Math.max(min, Math.floor(number)))
    : fallback;
}

/** Take a byte range without introducing broken UTF-8 characters at its edges. */
export function utf8Slice(text: string, start: number, end: number): string {
  const bytes = Buffer.from(text, "utf8");
  start = Math.max(0, Math.min(bytes.length, start));
  end = Math.max(start, Math.min(bytes.length, end));
  while (start < end && (bytes[start] & 0xc0) === 0x80) start += 1;
  while (end < bytes.length && end > start && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(start, end).toString("utf8");
}

export function excerpt(text: string, budget = 1024): string {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= budget) return text;
  const half = Math.floor(Math.max(0, budget - 64) / 2);
  return `${utf8Slice(text, 0, half)}\n[… excerpt; middle omitted …]\n${utf8Slice(text, bytes - half, bytes)}`;
}

export function combinedSignal(signal: AbortSignal | undefined, timeout: number): AbortSignal {
  return AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeout)]);
}

export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
