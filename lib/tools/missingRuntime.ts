/**
 * A command or a check that needs Node.js or Python where neither the app nor PATH has it.
 *
 * The two are looked up in two places: the runtime the app installed for itself (ensure_runtime, recorded in the
 * settings) and PATH (findDevelopmentExecutable in lib/tools/runtimePaths.ts). The app's own Node, Electron's, is
 * deliberately not given to commands: it is the app's, of the version the app was built with, and has no npm. On a
 * computer without either, `node`, `npm`, `python` or `pip` is therefore not found, and until 2026-12-18 nothing said
 * what to do about it where it happened. The shell's own error reached the model, and a verification's note said
 * "Node.js is unavailable; nothing was installed". The head of the prompt names ensure_runtime only to a run that is
 * offered it, and the run that works with commands in a coding task, the coding worker, is not. The owner's bot read
 * this as a missing fallback (finding 4 of its report of 2026-12-17).
 *
 * Most Linux systems and Macs have Python as `python3` and no `python`. There the shell's "not found" is about the name
 * alone, and the advice to have Python installed was wrong (Terminal-Bench, 2026-12-23): the caller looks for that
 * `python3` and passes its path.
 *
 * This module says what to do, in the result of the command and in the notes of a verification. It installs nothing
 * and changes no lookup. It imports nothing: lib/tools/tools.ts is part of the large import cycle.
 */
export type MissingRuntime = "node" | "python";

const PROGRAMS: Record<MissingRuntime, readonly string[]> = { node: ["node", "npm", "npx"], python: ["python", "python3", "pip", "pip3"] };
const NAMES: Record<MissingRuntime, string> = { node: "Node.js", python: "Python" };

/** Windows prepares both by itself (lib/tools/developmentRuntime.ts); elsewhere ensure_runtime only checks what is installed. */
const prepares = (platform: NodeJS.Platform) => platform === "win32";

/**
 * The runtime whose program the shell could not find, read from a finished command; null for every other outcome. The
 * shells' own sentences are matched (PowerShell, cmd.exe, sh, bash, zsh) and the Microsoft Store stub that stands for
 * Python on Windows. A command that ended well found what it needed, whatever it printed.
 */
export function missingRuntime(result: { exitCode?: number | null; stdout?: string; stderr?: string } | null | undefined): MissingRuntime | null {
  if (!result || !result.exitCode) return null;
  const output = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  if (/Python was not found; run without arguments to install from the Microsoft Store/i.test(output)) return "python";
  for (const runtime of ["node", "python"] as const) {
    const program = `(?:${PROGRAMS[runtime].join("|")})(?:\\.exe|\\.cmd)?`;
    const notFound = [`The term '${program}' is not recognized`, `'${program}' is not recognized as an internal or external command`,
      `(?:^|[\\s:])${program}: (?:command )?not found`, `command not found: ${program}(?![\\w.-])`];
    if (new RegExp(notFound.join("|"), "im").test(output)) return runtime;
  }
  return null;
}

/** What the result of such a command tells the model. offered: this run has ensure_runtime. */
export function missingRuntimeGuidance(runtime: MissingRuntime, offered: boolean, platform: NodeJS.Platform = process.platform): string {
  const name = NAMES[runtime], opening = `${name} is not set up for this app's commands, so the shell could not find it.`;
  if (!prepares(platform)) {
    return `${opening} The app does not install it on this system: say in your answer that ${name} has to be installed and on PATH before this can run.`;
  }
  return offered
    ? `${opening} Call ensure_runtime with runtime "${runtime}": it reuses an installation on this computer or, with approval, installs a verified `
      + "official one into the app's own folder. run_command finds it afterwards."
    : `${opening} This run has no ensure_runtime to prepare it: say in your answer that ${name} has to be prepared first, `
      + "which a bot with ensure_runtime does in a chat that is not a coding task.";
}

/** The same where only the name is missing: `path` is the python3 this command's own PATH has. */
export function python3Guidance(path: string): string {
  return `Python is here under the name \`python3\` (${path}): use \`python3\` in place of \`python\`, and \`python3 -m pip\` in place of \`pip\`. `
    + "Running a script needs no installation.";
}

/** What a verification's note says of a check that needed a runtime: `what` is "Node.js", "Node.js with npm" or "Python". */
export function runtimeNotSetUp(what: string, platform: NodeJS.Platform = process.platform): string {
  return prepares(platform) ? `${what} is not set up for this app (the ensure_runtime tool prepares it); nothing was installed.`
    : `${what} is not installed on this computer's PATH; nothing was installed.`;
}
