/** What a response cut off at the output limit was writing. */
export type CutoffKind = "reasoning" | "prose" | "tool";

/** Recovery belongs to the unchanged work since the last measured progress,
 * not the lifetime of an hours-long run. Transport/reducer metadata cannot
 * advance the revision; RunProgress owns that decision. Totals stay telemetry. */
export class RunRecoveryEpisode {
  private revision = -1;
  private counts = { stream: 0, broken: 0, output: 0 };
  private lastOutputRound: number | undefined;
  private lastOutputKind: CutoffKind | undefined;

  at(revision: number) {
    if (revision !== this.revision) {
      this.revision = revision;
      this.counts = { stream: 0, broken: 0, output: 0 };
      this.lastOutputRound = undefined;
      this.lastOutputKind = undefined;
    }
    return { streamRecoveries: this.counts.stream, brokenStreams: this.counts.broken,
      outputRecoveries: this.counts.output, lastRecoveryRound: this.lastOutputRound, lastOutputKind: this.lastOutputKind };
  }
  /** stream: a response the model made unusable. broken: one the connection or the server broke off
   * (brokeOff in lib/models/interruptedStream.ts). */
  used(kind: "stream" | "broken" | "output", revision: number, round: number, outputKind?: CutoffKind) {
    this.at(revision); this.counts[kind]++;
    if (kind === "output") { this.lastOutputRound = round; this.lastOutputKind = outputKind; }
  }
}
