import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";

export type PortableConnection = {
  baseUrl: string;
  model: string;
  type: "openai" | "ollama" | "anthropic";
  label?: string;
};
export type PortableConnectionSecret = PortableConnection & { apiKey: string };
export type PortableConnectionEnvelope = {
  format: "spark-portable-connection";
  version: 1;
  kdf: "scrypt";
  salt: string;
  iv: string;
  tag: string;
  data: string;
};

const FORMAT = "spark-portable-connection";
const AAD = Buffer.from(`${FORMAT}:1:scrypt`, "utf8");
const MAX_PAYLOAD_BYTES = 64 * 1024;
const ENVELOPE_KEYS = ["format", "version", "kdf", "salt", "iv", "tag", "data"];
const invalidEnvelope = () => new Error("The portable connection file is invalid or unsupported.");
const unlockFailed = () => new Error("Could not unlock the portable connection. Check the password and file.");
const controls = /[\u0000-\u001f\u007f]/;

function record(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined;
}

/** Allowlisted connection metadata only: never returns credentials or permissions. */
export function validatePortableConnection(input: unknown): PortableConnection {
  const value = record(input);
  if (!value) throw new Error("Enter a connection.");
  if (typeof value.baseUrl !== "string" || value.baseUrl.length > 2048 || controls.test(value.baseUrl)) {
    throw new Error("Enter a valid server URL.");
  }
  let url: URL;
  try { url = new URL(value.baseUrl.trim()); } catch { throw new Error("Enter a valid server URL."); }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || /[?#]/.test(value.baseUrl)) {
    throw new Error("Use an HTTP or HTTPS server URL without credentials, query or fragment.");
  }
  const baseUrl = url.toString().replace(/\/+$/, "");
  if (baseUrl.length > 2048) throw new Error("Enter a valid server URL.");
  if (typeof value.model !== "string" || !value.model.trim() || value.model.length > 300 || controls.test(value.model)) {
    throw new Error("Enter a model name.");
  }
  if (value.type !== "openai" && value.type !== "ollama" && value.type !== "anthropic") {
    throw new Error("Choose a supported server protocol.");
  }
  if (value.label !== undefined && (typeof value.label !== "string" || value.label.length > 200 || controls.test(value.label))) {
    throw new Error("Enter a valid connection label.");
  }
  const label = typeof value.label === "string" ? value.label.trim() : "";
  return { baseUrl, model: value.model.trim(), type: value.type,
    ...(label ? { label } : {}) };
}

function secret(input: unknown): PortableConnectionSecret {
  const connection = validatePortableConnection(input);
  const value = record(input)!;
  if (typeof value.apiKey !== "string" || value.apiKey.length > 8192 || controls.test(value.apiKey)) {
    throw new Error("Enter a valid API key.");
  }
  // Reject malformed UTF-16 instead of silently changing a credential during UTF-8 encoding.
  const apiKey = value.apiKey.trim();
  const bytes = Buffer.from(apiKey, "utf8");
  try { if (bytes.toString("utf8") !== apiKey) throw new Error("Enter a valid API key."); }
  finally { bytes.fill(0); }
  return { ...connection, apiKey };
}

function passwordBytes(input: unknown): Buffer {
  if (typeof input !== "string" || input.length > 1024 || input.includes("\0")) {
    throw new Error("Use a password containing 10 to 1024 UTF-8 bytes, without a null character.");
  }
  const bytes = Buffer.from(input, "utf8");
  if (bytes.length < 10 || bytes.length > 1024 || bytes.toString("utf8") !== input) {
    bytes.fill(0);
    throw new Error("Use a password containing 10 to 1024 UTF-8 bytes, without a null character.");
  }
  return bytes;
}

function validBase64(input: unknown, minBytes: number, maxBytes: number): input is string {
  if (typeof input !== "string" || input.length < 4 * Math.ceil(minBytes / 3) || input.length > 4 * Math.ceil(maxBytes / 3)
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input)) return false;
  const bytes = Buffer.from(input, "base64");
  return bytes.length >= minBytes && bytes.length <= maxBytes && bytes.toString("base64") === input;
}

/** Size and format checks run before the deliberately expensive password derivation. */
export function parsePortableEnvelope(input: unknown): PortableConnectionEnvelope {
  const value = record(input);
  if (!value || Object.keys(value).length !== ENVELOPE_KEYS.length || ENVELOPE_KEYS.some(key => !Object.hasOwn(value, key))
    || value.format !== FORMAT || value.version !== 1 || value.kdf !== "scrypt"
    || !validBase64(value.salt, 16, 16) || !validBase64(value.iv, 12, 12) || !validBase64(value.tag, 16, 16)
    || !validBase64(value.data, 1, MAX_PAYLOAD_BYTES)) throw invalidEnvelope();
  return { format: FORMAT, version: 1, kdf: "scrypt", salt: value.salt, iv: value.iv, tag: value.tag, data: value.data };
}

function deriveKey(password: Buffer, salt: Buffer): Promise<Buffer> {
  // The file cannot select weaker parameters or request unbounded memory/work.
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error); else resolve(key);
    });
  });
}

/** Portable across machines; it intentionally does not use the current Windows account's DPAPI. */
export async function encryptPortableConnection(input: unknown, password: unknown): Promise<PortableConnectionEnvelope> {
  const connection = secret(input);
  const pass = passwordBytes(password);
  let key: Buffer | undefined, plaintext: Buffer | undefined;
  try {
    plaintext = Buffer.from(JSON.stringify(connection), "utf8");
    if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error("The portable connection is too large.");
    const salt = randomBytes(16), iv = randomBytes(12);
    key = await deriveKey(pass, salt);
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    cipher.setAAD(AAD);
    const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { format: FORMAT, version: 1, kdf: "scrypt", salt: salt.toString("base64"), iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  } catch {
    throw new Error("Could not protect the portable connection. Check the connection settings and retry.");
  } finally {
    pass.fill(0); key?.fill(0); plaintext?.fill(0);
  }
}

export async function decryptPortableConnection(input: unknown, password: unknown): Promise<PortableConnectionSecret> {
  const envelope = parsePortableEnvelope(input);
  const pass = passwordBytes(password);
  let key: Buffer | undefined, plaintext: Buffer | undefined, pending: Buffer | undefined, final: Buffer | undefined;
  try {
    key = await deriveKey(pass, Buffer.from(envelope.salt, "base64"));
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"), { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    // Never parse or return unauthenticated plaintext from update().
    pending = decipher.update(Buffer.from(envelope.data, "base64"));
    final = decipher.final();
    plaintext = Buffer.concat([pending, final]);
    // Fatal UTF-8 decoding refuses corrupt text instead of replacing invalid bytes.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
    return secret(JSON.parse(text));
  } catch {
    // Authentication failures and invalid decrypted payloads disclose no provider/key/password data.
    throw unlockFailed();
  } finally {
    pass.fill(0); key?.fill(0); plaintext?.fill(0); pending?.fill(0); final?.fill(0);
  }
}
