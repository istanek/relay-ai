import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { logDirectory, scrub } from '../platform/log';
import { maskKnownSecrets } from '../security/secretValues';

// Separate from the application log: runtime diagnostics only. Request/output
// logging is disabled in vllmArgs. Three files, each no larger than 256 KiB.
const MAX_BYTES = 256 * 1024, TAIL_BYTES = 16000, LINE_BYTES = 64 * 1024;
export type VllmDiagnostic = { phase: 'starting' | 'ready' | 'failed' | 'stopped'; updatedAt: string;
  model?: string; error?: string; exitCode?: number | null; signal?: string | null };
export const cleanVllmLog = (text: string) => scrub(maskKnownSecrets(text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')));
export function vllmDiagnosticFiles() {
  const directory = logDirectory();
  return directory ? { directory, log: join(directory, 'vllm-server.log'), status: join(directory, 'vllm-server.json') } : null;
}
function append(text: string) {
  const files = vllmDiagnosticFiles(); if (!files || !text) return;
  try {
    mkdirSync(files.directory, { recursive: true });
    const line = cleanVllmLog(text);
    const bytes = Buffer.byteLength(line);
    if (bytes > MAX_BYTES) return;
    if (existsSync(files.log) && statSync(files.log).size + bytes > MAX_BYTES) {
      if (existsSync(`${files.log}.2`)) unlinkSync(`${files.log}.2`);
      if (existsSync(`${files.log}.1`)) renameSync(`${files.log}.1`, `${files.log}.2`);
      renameSync(files.log, `${files.log}.1`);
    }
    appendFileSync(files.log, line, { encoding: 'utf8', mode: 0o600 });
  } catch { /* Diagnostic I/O must never break model loading or cancellation. */ }
}
export function recordVllmDiagnostic(phase: VllmDiagnostic['phase'], details: Omit<VllmDiagnostic, 'phase' | 'updatedAt'> = {}) {
  // Clean values, not serialized JSON: redaction next to an escaped quote must
  // never invalidate the status record or throw from a process close callback.
  const record: VllmDiagnostic = { phase, updatedAt: new Date().toISOString(),
    ...(details.model !== undefined ? { model: cleanVllmLog(details.model).slice(0, 300) } : {}),
    ...(details.error !== undefined ? { error: cleanVllmLog(details.error).slice(-2500) } : {}),
    ...(details.exitCode !== undefined ? { exitCode: details.exitCode } : {}),
    ...(details.signal !== undefined ? { signal: details.signal === null ? null : cleanVllmLog(details.signal).slice(0, 40) } : {}) };
  append(`\n[Relay vLLM] ${JSON.stringify(record)}\n`);
  const files = vllmDiagnosticFiles(); if (!files) return;
  const temp = `${files.status}.${process.pid}.tmp`;
  try {
    mkdirSync(files.directory, { recursive: true });
    writeFileSync(temp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, files.status);
  } catch { try { unlinkSync(temp); } catch { /* Best effort only. */ } }
}
export function readVllmDiagnostic(): VllmDiagnostic | null {
  const files = vllmDiagnosticFiles(); if (!files) return null;
  try {
    if (statSync(files.status).size > 12000) return null;
    const value = JSON.parse(readFileSync(files.status, 'utf8'));
    if (!['starting', 'ready', 'failed', 'stopped'].includes(value.phase) || typeof value.updatedAt !== 'string') return null;
    return { ...value, ...(typeof value.model === 'string' ? { model: cleanVllmLog(value.model) } : {}),
      ...(typeof value.error === 'string' ? { error: cleanVllmLog(value.error) } : {}) };
  } catch { return null; }
}
export function readVllmLog() {
  const files = vllmDiagnosticFiles(); if (!files) return '';
  let fd: number | undefined;
  try {
    const size = statSync(files.log).size, buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    fd = openSync(files.log, 'r'); readSync(fd, buffer, 0, buffer.length, Math.max(0, size - buffer.length));
    return cleanVllmLog(buffer.toString('utf8'));
  } catch { return ''; } finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* Best effort only. */ } } }
}
/** Buffer complete lines before masking: a credential can span pipe chunks.
 * Very long lines are dropped whole, not split at a possible secret boundary. */
export function vllmLogStream(onLine: (line: string) => void) {
  const decoder = new StringDecoder('utf8'); let pending = '', dropping = false;
  const emit = () => { const line = cleanVllmLog(pending) + '\n'; pending = ''; append(line); onLine(line); };
  const consume = (text: string) => {
    for (const part of text.split(/([\r\n])/)) {
      if (part === '\r' || part === '\n') { if (pending) emit(); dropping = false; continue; }
      if (dropping) continue;
      pending += part;
      if (Buffer.byteLength(pending) > LINE_BYTES) { pending = '[Oversized vLLM log line omitted]'; emit(); dropping = true; }
    }
  };
  return { write(chunk: Buffer) { consume(decoder.write(chunk)); },
    end() { consume(decoder.end()); if (pending) emit(); } };
}
