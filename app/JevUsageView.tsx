"use client";
import type { JevUsageSummary } from "@/lib/review/jevUsageTypes";
import { jevDurationFigure, jevPurposeLabel, jevRequestLine, jevTokenFigure, jevTrackingNote, jevUsageScope } from "@/lib/client/jevUsagePresentation";
import styles from "./jevUsage.module.css";

/** Measured requests, separate from the quality or confidence of their judgments. */
export default function JevUsageView({ usage }: { usage: JevUsageSummary }) {
  return <details className={styles.usage} aria-label="Jev usage">
    <summary>Jev usage · {jevRequestLine(usage)}</summary>
    <p>{jevUsageScope(usage.scope)} Every dispatched attempt counts, including retries.</p>
    {usage.requests > 0 ? <>
      <dl className={styles.totals}>
        <dt>Input tokens</dt><dd>{jevTokenFigure(usage.inputTokens, usage)}</dd>
        <dt>Output tokens</dt><dd>{jevTokenFigure(usage.outputTokens, usage)}</dd>
        <dt>Request time</dt><dd>{jevDurationFigure(usage)}</dd>
      </dl>
      <p className={styles.note}>Token usage reported for {usage.usageReported} of {usage.requests} requests. Request time adds {usage.timedRequests} measured request{usage.timedRequests === 1 ? "" : "s"}; overlapping calls can exceed elapsed time. Received means the service responded, not that the judgment was correct.</p>
      {usage.pending > 0 && <p className={styles.note}>Unfinished requests may still be running or have been interrupted before their result was recorded.</p>}
      {usage.purposes.length > 0 && <div className={styles.tableScroll}>
        <table aria-label="Jev usage by purpose"><thead><tr><th>Purpose</th><th>Requests</th><th>Input</th><th>Output</th><th>Request time</th></tr></thead>
          <tbody>{usage.purposes.map(item => <tr key={item.purpose}>
            <th scope="row">{jevPurposeLabel(item.purpose)}</th><td>{jevRequestLine(item)}</td>
            <td>{jevTokenFigure(item.inputTokens, item)}</td><td>{jevTokenFigure(item.outputTokens, item)}</td><td>{jevDurationFigure(item)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </> : <p>No recorded Jev requests in this scope.</p>}
    <p className={styles.note}>{jevTrackingNote(usage.trackingSince)}</p>
  </details>;
}
