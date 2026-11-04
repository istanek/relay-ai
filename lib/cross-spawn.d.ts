declare module "cross-spawn" {
  /** Pinned cross-spawn 7.0.6 parser: preserve SDK PATH, shim and argument semantics
   * while the resulting process is created suspended inside our Windows job. */
  const crossSpawn: {
    _parse(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): {
      command: string; args: string[]; file?: string; options: { windowsVerbatimArguments?: boolean };
    };
  };
  export default crossSpawn;
}
