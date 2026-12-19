/**
 * A restart begins with the environment the app was launched with.
 *
 * While it runs, the app writes into process.env: every name config.env defines, PORT and HOSTNAME for the server, the
 * profile's paths and, once the server has loaded them, the decrypted keys. Electron starts its relauncher inside
 * app.relaunch(), with whatever process.env holds at that moment, and the next process records what it inherits as the
 * environment the user launched the app with: the base of every command a model runs
 * (lib/security/commandEnvironment.ts) and the reason a saved key is left as it is (lib/security/secretStore.ts).
 * With this process's environment in it, PORT and HOSTNAME would reach those commands, a `saved-encrypted:NAME`
 * marker would be sent as a key, and the keys themselves would be one name filter away from a command.
 */

/**
 * Makes `env` hold exactly the names and values of `recorded`: a name added since goes, a name changed or removed
 * since gets its recorded value. Names are compared as written. On Windows process.env treats Path and PATH as one
 * variable, so a name whose case changed is removed and then set as it was recorded.
 *
 * @param {Record<string, string | undefined>} env
 * @param {Readonly<Record<string, string | undefined>>} recorded
 */
export function restoreEnvironment(env, recorded) {
  for (const name of Object.keys(env)) if (!Object.hasOwn(recorded, name) || recorded[name] === undefined) delete env[name];
  for (const [name, value] of Object.entries(recorded)) if (value !== undefined && env[name] !== value) env[name] = value;
}

/**
 * Runs `start` while `env` is exactly `recorded`, then gives `env` back what it held, also when `start` throws. The
 * process that asks for the restart is still running its server, which reads its database, log and config paths from
 * the environment until it ends; only what `start` starts sees the recorded one.
 *
 * @template T
 * @param {Record<string, string | undefined>} env
 * @param {Readonly<Record<string, string | undefined>>} recorded
 * @param {() => T} start
 * @returns {T}
 */
export function withEnvironment(env, recorded, start) {
  const working = { ...env };
  restoreEnvironment(env, recorded);
  try { return start(); } finally { restoreEnvironment(env, working); }
}
