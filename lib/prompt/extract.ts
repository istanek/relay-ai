import { createCanvas } from "@napi-rs/canvas";
import type { Attachment } from "../types";
import { TEXT_EXTENSIONS as ATTACHMENT_TEXT_EXTENSIONS } from "./attachmentTypes";
import { normalizeImageAttachments } from "./attachmentNormalization";

/**
 * What arrives from the composer, turned into something a model can read.
 *
 * Three routes in:
 *   - a picture goes to a vision model as a picture
 *   - a document with a text layer is read as text, and any model can have it
 *   - a scan has neither, so its pages are rendered and sent as pictures
 *
 * The last one is the reason @napi-rs/canvas is here. There is no OCR engine
 * to install: the vision model does the reading, which also copes with a page
 * photographed at an angle.
 */

/** Past this, a PDF page is treated as having no usable text layer. */
const TEXT_LAYER_MIN_CHARS = 16;

/** A scan is read a few pages deep, not cover to cover. */
const MAX_SCAN_PAGES = 5;

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

// One list, shared with the file picker (lib/prompt/attachmentTypes.ts): they had drifted, and the dialog hid half of
// what this reads.
const TEXT_EXTENSIONS = new Set<string>(ATTACHMENT_TEXT_EXTENSIONS);

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const extensionOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

function imageAttachment(name: string, mime: string, bytes: Buffer, note: string): Attachment {
  return {
    id: newId(),
    name,
    mime,
    kind: "image",
    text: "",
    data: `data:${mime};base64,${bytes.toString("base64")}`,
    note,
  };
}

/**
 * Said on the chip, before the message is sent: a document attachment is re-inlined in full into every request of
 * the conversation (lib/prompt/assembly.ts), and it never shrinks - the packing that excerpts a large tool result does not
 * apply to attachments. A 350 kB page became about 126,000 tokens and cost eleven minutes of prompt reading on
 * every turn, with nothing anywhere saying so until the model had already been given it.
 *
 * The same bytes/3 rule estimateTokens uses, so the figure here and the one the activity line shows agree.
 */
const COSTLY_TOKENS = 20000;
export function attachmentCostNote(text: string): string {
  const tokens = Math.ceil(Buffer.byteLength(text, "utf8") / 3);
  if (tokens < COSTLY_TOKENS) return "";
  return `about ${Math.round(tokens / 1000)}k tokens, re-sent with every message in this chat`;
}

function documentAttachment(name: string, mime: string, text: string, note: string): Attachment {
  const cost = attachmentCostNote(text);
  return { id: newId(), name, mime, kind: "document", text, data: "", note: [note, cost].filter(Boolean).join(" · ") };
}

/** pdfjs ships an ESM legacy build that runs under Node without a DOM. */
async function loadPdf(bytes: Buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
}

async function renderPageToPng(pdf: any, pageNumber: number): Promise<Buffer> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1.6 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext("2d");
  // Without this a transparent background comes out black once it is flattened
  // into a PNG, and the model is handed a dark rectangle.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context as never, viewport, intent: "print" }).promise;
  return canvas.toBuffer("image/png");
}

async function readPdf(name: string, bytes: Buffer): Promise<Attachment[]> {
  const pdf = await loadPdf(bytes);

  const pages: string[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    pages.push(
      content.items
        // The list also carries marked-content markers, which have no text.
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }

  const joined = pages.join("").trim();
  if (joined.length >= TEXT_LAYER_MIN_CHARS) {
    // Page markers stay in: they are the cheapest way for the model to be able
    // to say which page something came off.
    const text = pages.map((page, index) => `[page ${index + 1}]\n${page}`).join("\n\n");
    return [
      documentAttachment(
        name,
        "application/pdf",
        text,
        `${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"}`,
      ),
    ];
  }

  const count = Math.min(pdf.numPages, MAX_SCAN_PAGES);
  const rendered: Attachment[] = [];
  for (let number = 1; number <= count; number += 1) {
    const png = await renderPageToPng(pdf, number);
    rendered.push(
      imageAttachment(
        `${name} (page ${number})`,
        "image/png",
        png,
        count < pdf.numPages
          ? `scanned, first ${count} of ${pdf.numPages} pages`
          : `scanned, ${count} page${count === 1 ? "" : "s"}`,
      ),
    );
  }

  if (!rendered.length) {
    return [documentAttachment(name, "application/pdf", "", "no readable content")];
  }
  return normalizeImageAttachments(rendered);
}

async function readDocx(name: string, bytes: Buffer): Promise<Attachment[]> {
  const mammoth = await import("mammoth");
  const { value } = await mammoth.extractRawText({ buffer: bytes });
  const text = value.replace(/\n{3,}/g, "\n\n").trim();
  return [
    documentAttachment(
      name,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      text,
      text ? `${text.length.toLocaleString("en")} characters` : "no readable text",
    ),
  ];
}

/**
 * One uploaded file, in. One or more attachments, out - a scanned PDF becomes
 * several, one per rendered page.
 */
export async function extract(name: string, mime: string, bytes: Buffer): Promise<Attachment[]> {
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error(
      `${name} is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_FILE_BYTES / 1024 / 1024} MB.`,
    );
  }

  const extension = extensionOf(name);

  if (mime.startsWith("image/")) {
    return normalizeImageAttachments([imageAttachment(name, mime, bytes, `${(bytes.byteLength / 1024).toFixed(0)} KB`)]);
  }

  if (mime === "application/pdf" || extension === "pdf") {
    return readPdf(name, bytes);
  }

  if (extension === "docx") {
    return readDocx(name, bytes);
  }

  if (mime.startsWith("text/") || TEXT_EXTENSIONS.has(extension)) {
    const text = bytes.toString("utf8");
    return [
      documentAttachment(
        name,
        mime || "text/plain",
        text,
        `${text.length.toLocaleString("en")} characters`,
      ),
    ];
  }

  throw new Error(
    `${name}: ${mime || extension || "unknown type"} is not something this reads. Images, PDF, DOCX and plain text are.`,
  );
}
