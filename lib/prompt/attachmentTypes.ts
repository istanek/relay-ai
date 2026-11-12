/**
 * What an attachment may be, in one place.
 *
 * The file picker's `accept` list and the reader's own list had drifted: the reader took .html, .ts, .py, .css,
 * .toml and nine more, and the picker hid every one of them, so attaching a web page or a source file meant
 * switching the dialog to "All files" first. Reported as exactly that. Both now come from here, and
 * tests/attachment-types.test.mjs fails if one grows without the other.
 *
 * No Node imports: app/page.tsx is a client component, and lib/prompt/extract.ts reads PDFs.
 */
export const TEXT_EXTENSIONS = [
  "txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "xml", "html",
  "log", "ini", "cfg", "toml", "ts", "tsx", "js", "jsx", "py", "sql", "sh", "css",
] as const;

/**
 * For <input type="file" accept>. `text/*` is there because the reader takes any text MIME whatever its name, so a
 * file the dialog cannot classify by extension is still offered when the system knows it is text.
 */
export const ATTACHMENT_ACCEPT = ["image/*", "text/*", "application/pdf", ".pdf", ".docx",
  ...TEXT_EXTENSIONS.map(extension => `.${extension}`)].join(",");
