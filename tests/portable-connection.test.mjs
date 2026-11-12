import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, scryptSync } from "node:crypto";
import {
  validatePortableConnection, parsePortableEnvelope, encryptPortableConnection, decryptPortableConnection,
} from "../lib/integrations/portableConnection.ts";

const connection = { baseUrl: "https://inference-fixture.example/v1", model: "fixture/model", type: "openai", label: "NVIDIA inference fixture" };
const fixtureKey = "nvapi-fixture-only-not-a-real-credential";
const password = "portable-fixture-password-only";
const input = { ...connection, apiKey: fixtureKey };
const aad = Buffer.from("spark-portable-connection:1:scrypt", "utf8");
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function noInputLeak(error, values = [fixtureKey, password, connection.baseUrl]) {
  assert.ok(error instanceof Error);
  const exposed = `${error.message}\n${error.stack ?? ""}`;
  for (const value of values) assert.ok(!exposed.includes(value), "error must not include input credentials or addresses");
  return true;
}
function corrupt(envelope, field) {
  const bytes = Buffer.from(envelope[field], "base64"); bytes[0] ^= 1;
  return { ...envelope, [field]: bytes.toString("base64") };
}
function referenceEnvelope(plaintext, authenticatedData = aad) {
  const salt = Buffer.alloc(16, 7), iv = Buffer.alloc(12, 9);
  const key = scryptSync(password, salt, 32, options);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 }); cipher.setAAD(authenticatedData);
    const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { format: "spark-portable-connection", version: 1, kdf: "scrypt", salt: salt.toString("base64"),
      iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  } finally { key.fill(0); }
}

test("connection validation returns only selected nonsecret fields and accepts all supported protocols", () => {
  for (const type of ["openai", "ollama", "anthropic"]) {
    assert.deepEqual(validatePortableConnection({ ...input, type, baseUrl: " HTTPS://Inference-Fixture.EXAMPLE/v1/ ", model: " fixture/model ",
      label: " NVIDIA inference fixture ", id: "private-id", reasoning: "high", computerAccess: { commands: "ask" } }), { ...connection, type });
  }
  assert.deepEqual(validatePortableConnection({ baseUrl: "http://127.0.0.1:11434", model: "local", type: "ollama", label: " " }),
    { baseUrl: "http://127.0.0.1:11434", model: "local", type: "ollama" });
  assert.ok(!Object.hasOwn(validatePortableConnection(input), "apiKey"));
});

test("connection validation rejects credentials, invalid URLs, null/control characters and unsupported types", () => {
  const invalid = [null, [], "connection", {},
    ...["file:///private", "ftp://example.test", "not a URL", "https://user:secret@example.test/v1", "https://example.test?key=private",
      "https://example.test?", "https://example.test#", "https://example.test#private", "https://exam\nple.test", "https://example.test/\0", "x".repeat(2049)].map(baseUrl => ({ ...input, baseUrl })),
    ...["", " ", "model\0", "model\n", "x".repeat(301), null].map(model => ({ ...input, model })),
    ...["unsupported", "OpenAI", null, { toString: () => "openai" }].map(type => ({ ...input, type })),
    ...["name\0", "name\r", "x".repeat(201), 10].map(label => ({ ...input, label })),
  ];
  for (const item of invalid) assert.throws(() => validatePortableConnection(item), noInputLeak);
});

test("encrypted connection is random, hides metadata and credentials, and decrypts without extra fields", async () => {
  const payload = { ...input, apiKey: ` ${fixtureKey} `, id: "do-not-transfer", readFolders: ["C:/private"] };
  const first = await encryptPortableConnection(payload, password), second = await encryptPortableConnection(payload, password);
  for (const envelope of [first, second]) {
    const serialized = JSON.stringify(envelope);
    for (const value of [fixtureKey, password, connection.baseUrl, connection.model, connection.label, "do-not-transfer", "C:/private"]) {
      assert.ok(!serialized.includes(value), "envelope must not expose connection fields or extra settings");
    }
    assert.deepEqual(parsePortableEnvelope(JSON.parse(serialized)), envelope);
    assert.deepEqual(await decryptPortableConnection(envelope, password), input);
  }
  assert.notEqual(first.salt, second.salt); assert.notEqual(first.iv, second.iv); assert.notEqual(first.data, second.data);
});

test("a fresh process with no inherited environment can unlock the exported connection", async () => {
  const envelope = await encryptPortableConnection(input, password);
  const moduleUrl = new URL("../lib/integrations/portableConnection.ts", import.meta.url).href;
  const code = `import {readFileSync} from 'node:fs';
    const {decryptPortableConnection} = await import(${JSON.stringify(moduleUrl)});
    const fixture = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(await decryptPortableConnection(fixture.envelope, fixture.password)));`;
  const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], {
    input: JSON.stringify({ envelope, password }), encoding: "utf8", windowsHide: true,
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
    stdio: ["pipe", "pipe", "pipe"], timeout: 20_000,
  });
  assert.deepEqual(JSON.parse(output), input);
});

test("the format interoperates with fixed scrypt/AES-GCM parameters and authenticates its format metadata", async () => {
  const envelope = await encryptPortableConnection(input, password);
  const key = scryptSync(password, Buffer.from(envelope.salt, "base64"), 32, options);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"), { authTagLength: 16 });
    decipher.setAAD(aad); decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
    try { assert.deepEqual(JSON.parse(plaintext.toString("utf8")), input); } finally { plaintext.fill(0); }
  } finally { key.fill(0); }
  assert.deepEqual(await decryptPortableConnection(referenceEnvelope(JSON.stringify(input)), password), input);
  await assert.rejects(decryptPortableConnection(referenceEnvelope(JSON.stringify(input), Buffer.from("wrong-format")), password), noInputLeak);
});

test("wrong passwords, modified ciphertext and every authenticated field fail without revealing input", async () => {
  const envelope = await encryptPortableConnection(input, password);
  await assert.rejects(decryptPortableConnection(envelope, "incorrect-fixture-password"), noInputLeak);
  for (const field of ["salt", "iv", "tag", "data"]) await assert.rejects(decryptPortableConnection(corrupt(envelope, field), password), noInputLeak);
  const shortened = Buffer.from(envelope.data, "base64").subarray(0, -1).toString("base64");
  await assert.rejects(decryptPortableConnection({ ...envelope, data: shortened }, password), noInputLeak);
});

test("envelope parsing rejects unknown fields, versions, configurable KDFs, noncanonical encoding and unbounded ciphertext", async () => {
  const envelope = await encryptPortableConnection(input, password);
  const noncanonicalSalt = `${envelope.salt.slice(0, -3)}${"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(envelope.salt.at(-3)) + 1]}==`;
  const invalid = [null, [], JSON.stringify(envelope), {}, { ...envelope, version: 2 }, { ...envelope, version: "1" },
    { ...envelope, format: "another-format" }, { ...envelope, kdf: "pbkdf2" }, { ...envelope, N: 2 ** 30 },
    { ...envelope, apiKey: fixtureKey }, { ...envelope, salt: noncanonicalSalt },
    ...["salt", "iv", "tag"].flatMap(field => [
      { ...envelope, [field]: "" }, { ...envelope, [field]: `${envelope[field]}\n` },
      { ...envelope, [field]: Buffer.alloc(1).toString("base64") }, { ...envelope, [field]: Buffer.alloc(33).toString("base64") },
      { ...envelope, [field]: `${envelope[field].slice(0, -1)}!` },
    ]),
    { ...envelope, data: "" }, { ...envelope, data: "a===" }, { ...envelope, data: "AA" },
    { ...envelope, data: Buffer.alloc(64 * 1024 + 1).toString("base64") },
    { ...envelope, data: "A".repeat(1024 * 1024) },
  ];
  for (const item of invalid) {
    assert.throws(() => parsePortableEnvelope(item), error => noInputLeak(error) && /file is invalid/.test(error.message));
    // Invalid file rejection precedes even password validation, let alone a KDF allocation.
    await assert.rejects(decryptPortableConnection(item, null), error => noInputLeak(error) && /file is invalid/.test(error.message));
  }
});

test("password limits are UTF-8 byte based, preserve spaces and reject malformed or null-containing values", async () => {
  for (const value of [null, 123, "short", "x".repeat(1025), "ř".repeat(513), "password\0fixture", "abcdefghi\ud800"]) {
    await assert.rejects(encryptPortableConnection(input, value), error => noInputLeak(error) && /password containing/.test(error.message));
  }
  for (const value of ["ř".repeat(5), "ř".repeat(512), "  spaced password  "]) {
    const envelope = await encryptPortableConnection(input, value);
    assert.deepEqual(await decryptPortableConnection(envelope, value), input);
    if (value.trim() !== value) await assert.rejects(decryptPortableConnection(envelope, value.trim()), noInputLeak);
  }
});

test("invalid keys and authenticated but invalid payloads are rejected without secret-bearing error text", async () => {
  for (const apiKey of [undefined, null, 123, `${fixtureKey}\0`, `${fixtureKey}\r`, `${fixtureKey}\n`, "x".repeat(8193), `${fixtureKey}\ud800`]) {
    await assert.rejects(encryptPortableConnection({ ...input, apiKey }, password), noInputLeak);
  }
  for (const payload of [JSON.stringify({ ...input, type: "invalid" }), JSON.stringify({ ...input, apiKey: `${fixtureKey}\0` }),
    JSON.stringify({ ...input, apiKey: undefined }), `${fixtureKey}:not-json`, Buffer.from([0xff, 0xfe, 0x61])]) {
    await assert.rejects(decryptPortableConnection(referenceEnvelope(payload), password), error => noInputLeak(error) && /Could not unlock/.test(error.message));
  }
  const emptyKey = { ...input, apiKey: "" };
  assert.deepEqual(await decryptPortableConnection(await encryptPortableConnection(emptyKey, password), password), emptyKey);
});
