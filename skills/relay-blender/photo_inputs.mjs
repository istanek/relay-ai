// Only sanitized dimensions and a flattened sheet may leave this module.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";

export function dimensions(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 256 * 1024) {
    throw new Error("Expected a dimension record up to 256 KiB");
  }
  let chains;
  try {
    ({ chains } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch {
    throw new Error("Invalid dimension record");
  }
  if (!Array.isArray(chains) || !chains.length || chains.length > 32) {
    throw new Error("Expected 1..32 dimension chains");
  }
  const ids = new Set();
  const mm = n => Number.isFinite(n) && n >= .001 && n <= 1_000_000;
  return chains.map(chain => {
    const { id, segmentsMm, totalMm } = chain ?? {};
    if (typeof id !== "string" || !/^[\p{L}\p{M}\p{N}_. -]{1,100}$/u.test(id) ||
        id !== id.trim() || ids.has(id)) throw new Error("Invalid or repeated dimension chain identifier");
    ids.add(id);
    if (!Array.isArray(segmentsMm) || !segmentsMm.length || segmentsMm.length > 63 ||
        !segmentsMm.every(mm) || !mm(totalMm) ||
        Math.abs(segmentsMm.reduce((sum,n) => sum+n, 0) - totalMm) > 1e-6) {
      throw new Error("Invalid dimensions or inconsistent independent total");
    }
    return { id, segmentsMm, totalMm };
  });
}

export function roomSpans(value,mode,chains) {
  const keys=value.split(",").map(key=>key.trim());
  const totals=keys.map(key=>chains?.find(c=>c.id===key)?.totalMm);
  if(mode!=="interior" || keys.length!==2 || keys[0]===keys[1] ||
     totals.some(mm=>!mm || mm<1000 || mm>35000)) {
    throw new Error("Expected two distinct measured interior spans by chain ID");
  }
  return keys;
}

const task = "relay-plan-sheet";
export async function planImage(bytes, page, rotation) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16 || bytes.length > 32 * 1024 * 1024 ||
      !/^%PDF-(?:1\.[0-7]|2\.0)\s/.test(bytes.toString("latin1",0,10)) ||
      !/%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1"))) {
    throw new Error("Expected a complete local PDF up to 32 MiB");
  }
  if (!Number.isInteger(page) || page < 1 || page > 1000 || ![0,90,180,270].includes(rotation)) {
    throw new Error("Invalid one-based PDF page or clockwise rotation");
  }
  // Keep the PDF parser off the CLI thread. Transfer a copy so the original
  // bytes remain available to the caller for provenance checks.
  const data = Uint8Array.from(bytes);
  const worker = new Worker(fileURLToPath(import.meta.url), {
    workerData: { task, data, page, rotation }, transferList: [data.buffer],
    resourceLimits: { maxOldGenerationSizeMb: 256 }, execArgv: [], stdout: true, stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let timer;
  try {
    return await new Promise((resolve,reject) => {
      const failed = () => reject(new Error("Cannot render the selected PDF sheet safely"));
      timer = setTimeout(failed, 30000);
      worker.once("error",failed);
      worker.once("exit",failed);
      worker.once("message",png => png instanceof Uint8Array ? resolve(Buffer.from(png)) : failed());
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function renderSheet({ data, page, rotation }) {
  globalThis.fetch = async () => { throw new Error("External resources disabled"); };
  const { getDocument, AnnotationMode, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  const loading = getDocument({
    data, disableAutoFetch: true, disableStream: true, disableRange: true,
    isEvalSupported: false, useWorkerFetch: false, enableXfa: false, useWasm: false,
    useSystemFonts: true, disableFontFace: true, stopAtErrors: true,
    maxImageSize: 24_000_000, canvasMaxAreaInBytes: 96_000_000, verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await loading.promise;
    const { info } = await pdf.getMetadata();
    if (page > pdf.numPages || pdf.numPages > 1000 || info.EncryptFilterName ||
        info.IsCollectionPresent || info.IsXFAPresent ||
        await pdf.hasJSActions() || await pdf.getJSActions() || (await pdf.getOpenAction())?.action) {
      throw new Error("Unsupported PDF");
    }
    const sheet = await pdf.getPage(page);
    if (await sheet.getJSActions()) throw new Error("Active PDF sheet");
    const angle = (sheet.rotate + rotation) % 360;
    const base = sheet.getViewport({ scale: 1, rotation: angle });
    const edge = Math.max(base.width,base.height);
    if (!(edge > 0 && edge <= 14400 && Math.min(base.width,base.height) >= edge/20)) {
      throw new Error("Unsafe PDF size");
    }
    const viewport = sheet.getViewport({ scale: 2200/edge, rotation: angle });
    const canvas = createCanvas(Math.round(viewport.width),Math.round(viewport.height));
    await sheet.render({ canvasContext: canvas.getContext("2d"), viewport, intent: "print",
      annotationMode: AnnotationMode.DISABLE, background: "#ffffff" }).promise;
    return canvas.toBuffer("image/png");
  } finally {
    await loading.destroy();
  }
}

if (!isMainThread && workerData?.task === task) {
  try { parentPort.postMessage(await renderSheet(workerData)); }
  catch { parentPort.postMessage(null); }
}
