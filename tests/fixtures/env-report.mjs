import { pathToFileURL } from "node:url";

/**
 * What tests/command-environment.test.mjs needs of a process's environment: every name, the values that carry the
 * test's marker (all its fixture values do) and PATH's length. Other values never leave the process, so a report
 * holds none of the real environment's values.
 */
export function environmentReport(marker, env = process.env) {
  const entries = Object.entries(env);
  return { names: entries.map(([name]) => name), hits: Object.fromEntries(entries.filter(([, value]) => value?.includes(marker))),
    pathLength: (entries.find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "").length };
}

// `node env-report.mjs <marker>` prints the report of its own environment.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(JSON.stringify(environmentReport(process.argv[2])));
