"use client";

import type { SemanticReview } from "@/lib/types";
import styles from "./researchChecks.module.css";

type Source = { url: string; title: string; kind: string; text: string; excerpted: boolean };
type Check = { id: string; claim: string; sources: Source[]; reason: string };
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const string = (value: unknown) => typeof value === "string" ? value : "";
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** Receipts are persisted data, including older or incomplete shapes. Missing fields never imply a supported claim. */
function researchData(review: SemanticReview) {
  const data = record((review as SemanticReview & { researchChecks?: unknown }).researchChecks);
  if (!data || !Array.isArray(data.checks)) return null;
  const checks: Check[] = data.checks.flatMap(value => {
    const item = record(value);
    if (!item || !/^source_claim_\d+$/.test(string(item.id)) || !string(item.claim).trim()) return [];
    const sources: Source[] = Array.isArray(item.sources) ? item.sources.flatMap(value => {
      const source = record(value);
      return source ? [{ url: string(source.url), title: string(source.title), kind: string(source.kind), text: string(source.text), excerpted: source.excerpted === true }] : [];
    }) : [];
    return [{ id: string(item.id), claim: string(item.claim), sources, reason: string(item.reason) }];
  });
  return { checks, omitted: count(data.omittedClaims), unlinked: count(data.unlinkedClaims) };
}

export function sourceCheckIds(review: SemanticReview): Set<string> {
  return new Set(researchData(review)?.checks.map(check => check.id) ?? []);
}

/** Source links are untrusted evidence. Keep credentials and non-web schemes out of rendered links. */
function sourceUrl(value: string): string | null {
  try {
    if (/[\u0000-\u0020\u007f]/.test(value)) return null;
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function decision(review: SemanticReview, check: Check) {
  const answer = record(record(review.answers)?.[check.id]);
  if (review.status === "unavailable" || !check.sources.some(source => source.text.trim()) || answer?.kind !== "choice") return { state: "unchecked", label: "Not checked" };
  const labels: Record<string, string> = { supported: "Supported by supplied text", contradicted: "Contradicted by supplied text", not_shown: "Not shown in supplied text", unclear: "No clear judgment" };
  const state = string(answer.decision);
  return Object.hasOwn(labels, state) ? { state, label: labels[state] } : { state: "unchecked", label: "Not checked" };
}

export default function ResearchChecksView({ review }: { review: SemanticReview }) {
  const data = researchData(review);
  if (!data || (!data.checks.length && !data.omitted && !data.unlinked)) return null;
  return <details className={styles.checks} aria-label="Source checks">
    <summary>Source checks <span>· {data.checks.length} {data.checks.length === 1 ? "claim" : "claims"}</span></summary>
    <p className={styles.note}>These checks compare individual claims with the text supplied to Jev. They do not establish that the sources or the whole answer are true.</p>
    {!data.checks.length && <p>No linked claim could be checked.</p>}
    <ol className={styles.claims}>{data.checks.map((check, index) => {
      const result = decision(review, check);
      return <li key={`${check.id}-${index}`} data-source-check={check.id} data-decision={result.state}>
        <p className={styles.claim}>{check.claim}</p>
        <strong className={styles.decision}>{result.label}</strong>
        {check.reason && <p className={styles.note}>{check.reason}</p>}
        {!check.sources.some(source => source.text.trim()) && <p className={styles.note}>No source passage was available for this claim.</p>}
        {check.sources.length > 0 && <ul className={styles.sources}>{check.sources.map((source, sourceIndex) => {
          const url = sourceUrl(source.url), title = url ? source.title || new URL(url).hostname : "Source link unavailable";
          const kinds: Record<string, string> = { page: "Fetched page", search_snippet: "Search snippet", provider_report: "Provider report" };
          const kind = Object.hasOwn(kinds, source.kind) ? kinds[source.kind] : "Source type not recorded";
          return <li key={sourceIndex}>
            <div className={styles.source}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{title}</a> : <span>{title}</span>}<small>{kind}</small></div>
            {source.text && <details className={styles.passage}>
              <summary>View supplied passage</summary>
              <blockquote>{source.text}</blockquote>
              {source.excerpted && <p className={styles.note}>Only an excerpt of this source was supplied.</p>}
            </details>}
          </li>;
        })}</ul>}
      </li>;
    })}</ol>
    {data.omitted > 0 && <p className={styles.note}>{data.omitted} additional {data.omitted === 1 ? "claim was" : "claims were"} not checked because the source-check limit was reached.</p>}
    {data.unlinked > 0 && <p className={styles.note}>{data.unlinked} {data.unlinked === 1 ? "claim without a linked source was" : "claims without linked sources were"} not checked.</p>}
  </details>;
}
