/** A source page is measured as the escaped tool message the provider receives,
 * not as raw source characters. Its hash always identifies the complete file. */
type FileRead = { path: string; bytes: number; sha256: string; startLine: number; totalLines: number; truncated: boolean; content: string };
export type SourceFragment = { line: number; startColumn: number; endColumn: number; totalColumns: number; text: string };
type Page = Omit<FileRead, "content"> & { content?: string; endLine?: number; requestedEndLine: number; pageLimited: boolean;
  fragment?: SourceFragment; next?: { path: string; start_line: number; max_lines: number; start_column?: number }; note: string };

export function sourcePageWireBytes(result: unknown): number {
  return Buffer.byteLength(JSON.stringify([{ role: "tool", name: "read_file", tool_call_id: "x".repeat(80), content: JSON.stringify(result) }]), "utf8");
}

/** Complete lines normally; an oversized single line has an explicit fragment,
 * never a misleading ordinary content field claiming that whole line was read. */
export function pageSource(file: FileRead, maxWireBytes?: number, startColumn?: number): FileRead | Page {
  if (startColumn !== undefined && (!Number.isSafeInteger(startColumn) || startColumn < 1)) throw new Error("start_column must be a positive Unicode character position.");
  if (startColumn === undefined && (maxWireBytes === undefined || sourcePageWireBytes(file) <= maxWireBytes)) return file;
  const allowance = maxWireBytes ?? Infinity, lines = file.content.split(/\r?\n/);
  const requestedEndLine = file.startLine + lines.length - 1;
  const { content: _content, ...metadata } = file;
  const nextLine = (line: number) => line <= requestedEndLine ? { path: file.path, start_line: line, max_lines: Math.min(2000, requestedEndLine - line + 1) } : undefined;
  const page = (count: number): Page => ({ ...metadata, content: lines.slice(0, count).join("\n"),
    endLine: file.startLine + count - 1, requestedEndLine, truncated: true, pageLimited: true,
    next: nextLine(file.startLine + count),
    note: "Source is paged to leave room for complementary source and the reply. Use next for the remaining requested range, or search for a specific function before editing. The SHA-256 covers the complete file." });
  if (startColumn === undefined) {
    let low = 0, high = lines.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (sourcePageWireBytes(page(middle)) <= allowance) low = middle; else high = middle - 1;
    }
    if (low) return page(low);
  }
  const characters = Array.from(lines[0]), first = startColumn ?? 1;
  if (first > Math.max(1, characters.length)) throw new Error(`start_column is outside line ${file.startLine} (${characters.length} Unicode characters).`);
  const fragment = (count: number): Page => {
    const last = first + count - 1;
    return { ...metadata, requestedEndLine, truncated: true, pageLimited: true,
      fragment: { line: file.startLine, startColumn: first, endColumn: last, totalColumns: characters.length, text: characters.slice(first - 1, last).join("") },
      next: last < characters.length ? { path: file.path, start_line: file.startLine, start_column: last + 1, max_lines: Math.min(2000, lines.length) } : nextLine(file.startLine + 1),
      note: "This is only the explicitly numbered fragment of one oversized line, not a complete-line read. Columns count Unicode characters. Follow next for exact remaining text; the SHA-256 still covers the complete file." };
  };
  let low = 0, high = characters.length - first + 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (sourcePageWireBytes(fragment(middle)) <= allowance) low = middle; else high = middle - 1;
  }
  if (!low && characters.length) throw new Error("No source fragment fits the remaining context allowance. Reduce the read_file calls in this batch or narrow the requested task context.");
  const result = fragment(low);
  if (sourcePageWireBytes(result) > allowance) throw new Error("No source page metadata fits the remaining context allowance. Request one file at a time.");
  return result;
}
