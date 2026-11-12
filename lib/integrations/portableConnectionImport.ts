const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

const wrongFile = () => new Error("Choose Fixer connection.json or the encrypted JSON downloaded with Export connection only in Relay AI.");

/** Browser-safe file preflight. The server still validates and authenticates the envelope. */
export function normalizePortableConnectionImport(input: unknown): unknown {
  const value = record(input);
  if (!value) throw wrongFile();
  if (value.format === "spark-fixer-portable" || value.format === "spark-fixer-export") {
    throw new Error("This is the app manifest, not an encrypted connection. Choose Fixer connection.json or export the connection again from Relay AI.");
  }
  if (value.format === "spark-portable-connection") return value;
  // Recovery from an untouched older portable copy. Never trust this wrapper's
  // public URL/model, credential requirement or computer permissions.
  if (value.version === 1 && record(value.connection)
    && Object.keys(value).every(key => ["version", "connection", "vault", "requiresKey"].includes(key))
    && (value.requiresKey === undefined || typeof value.requiresKey === "boolean")) {
    if (!Object.hasOwn(value, "vault")) {
      throw new Error("This profile has no saved encrypted key. Choose the original Fixer connection.json or export the connection again from Relay AI.");
    }
    if (record(value.vault)?.format === "spark-portable-connection") return value.vault;
  }
  throw wrongFile();
}
