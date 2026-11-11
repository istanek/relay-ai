import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { secretNeedles } from "./release-audit.mjs";

// Read the index, not a different working-tree revision. Never print matching
// secret values or a credential-bearing command/configuration.
const files = execFileSync("git", ["ls-files", "--cached", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
if (!files.length) throw new Error("No source files staged.");
const secrets = secretNeedles(process.cwd());
for (const name of files) {
  if (![".env.example", "lib/security/credentials.ts"].includes(name) && /(?:^|\/)(?:\.env[^/]*|config\.env|config\.secrets[^/]*|credentials[^/]*|data|dist|node_modules|\.next[^/]*|\.release|\.claude|\.codex)(?:\/|$)|\.(?:db(?:-wal|-shm)?|sqlite3?|pfx|p12|pem|key)$/i.test(name)) throw new Error(`Private/generated file in index: ${name}`);
  const bytes = execFileSync("git", ["show", `:${name}`], { maxBuffer: 32 * 1024 ** 2 });
  if (secrets.some(value => bytes.includes(Buffer.from(value)))) throw new Error(`Known credential in index: ${name} (value suppressed)`);
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/=\r\n]{64,}\s*-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(bytes.toString("utf8"))) throw new Error(`Private key in index: ${name}`);
}
const identity = createHash("sha256").update(execFileSync("git", ["ls-files", "--stage", "-z"], { maxBuffer: 32 * 1024 ** 2 })).digest("hex");
console.log(`PASS: ${files.length} staged source files; private paths and known credentials excluded. Index digest: ${identity}`);
