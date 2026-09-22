import { randomBytes } from "node:crypto";

/**
 * A production standalone server fails closed without a desktop session
 * (docs/HTTP-PERIMETER.md): every request, including the first page load, must
 * carry the session header. Electron launched through scripts/ui-shell.cjs
 * injects it when SPARK_HTTP_TOKEN and SPARK_HTTP_ORIGIN are in its environment;
 * a fixture's own Node fetches go through sessionFetch. Scripts that start the
 * real electron/main.js do not need this: main creates the session itself.
 */
export const SESSION_HEADER = "x-spark-desktop-session";

export function standaloneSession(origin) {
  const token = randomBytes(32).toString("hex");
  return { token, origin, env: { SPARK_HTTP_TOKEN: token, SPARK_HTTP_ORIGIN: origin } };
}

export function sessionFetch(env, input, init = {}) {
  return fetch(input, { ...init, headers: { [SESSION_HEADER]: env.SPARK_HTTP_TOKEN, ...(init.headers || {}) } });
}
