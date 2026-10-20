import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, lstatSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function privateReleasePath(name) {
  const parts = name.replaceAll("\\", "/").split("/");
  return parts.some(part => /^(?:\.env(?:\..*)?|config\.env|config\.secrets(?:\..*)?|chrome-tab-trust\.json(?:\..*)?|credentials(?:\..*)?|\.git|\.claude|\.codex|\.agents)$/i.test(part))
    || /\.(?:db(?:-wal|-shm)?|sqlite(?:3)?(?:-wal|-shm)?|pfx|p12|pem|key)$/i.test(name)
    || /^(?:data|tests|docs|skills|app|lib|scripts)\//i.test(name.replaceAll("\\", "/"))
    || /^(?:SOUL|USER|MEMORY|HANDOFF|AGENTS|PLAN)\.md$/i.test(basename(name));
}

export function secretNeedles(root) {
  const values = Object.entries(process.env);
  for (const file of [".env.local", ".env.production", "config.env"]) {
    if (!existsSync(join(root, file))) continue;
    for (const line of readFileSync(join(root, file), "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
      if (match) values.push([match[1], match[2].replace(/^(['"])(.*)\1$/, "$2")]);
    }
  }
  return [...new Set(values.filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key)
    && value?.length >= 16 && !/^(?:paste-|your-|not-needed|placeholder|test-|fake-)/i.test(value)).map(([, value]) => value))];
}

export function auditRelease(root, secrets = []) {
  const files = [], base = resolve(root);
  const visit = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name), name = relative(base, path).replaceAll("\\", "/");
      if (entry.isSymbolicLink()) throw new Error(`Release contains a link: ${name}`);
      if (privateReleasePath(name)) throw new Error(`Private/development file in release: ${name}`);
      if (entry.isDirectory()) { visit(path); continue; }
      const bytes = readFileSync(path);
      if (secrets.some(secret => bytes.includes(Buffer.from(secret)))) throw new Error(`Credential found in release: ${name} (value suppressed)`);
      if (/\.(?:js|cjs|mjs|json|map|md|txt|html|yml|yaml)$/i.test(name)
        && /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/=\r\n]{64,}\s*-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(bytes.toString("utf8"))) throw new Error(`Private key in release: ${name}`);
      files.push({ path: name, bytes: lstatSync(path).size, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
  };
  visit(base); return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Usage: node scripts/release-audit.mjs <staged app folder>");
  const files = auditRelease(process.argv[2], secretNeedles(process.cwd()));
  console.log(`PASS: ${files.length} release files checked; no private paths or known build credentials.`);
}
