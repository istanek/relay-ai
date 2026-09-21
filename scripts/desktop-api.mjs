/** Trusted test driver only. Product page JavaScript never receives this secret.
 * Inspect the test-owned main process and authenticate real HTTP requests without
 * stubbing any response. Never log the secret or send it outside the exact app. */
export async function desktopApiFetch(app, base) {
  const session = await app.evaluate(() => globalThis.__sparkChatHttpSession);
  if (!session || session.origin !== base || !/^[a-f0-9]{64}$/i.test(session.token)) throw new Error("Missing isolated desktop HTTP session");
  return async (input, init = {}) => {
    if (new URL(input).origin !== base) throw new Error("Desktop test authorization cannot leave the application origin");
    const headers = new Headers(init.headers);
    headers.set("x-spark-desktop-session", session.token);
    return fetch(input, { ...init, headers, redirect: "error" });
  };
}
