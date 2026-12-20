"use client";

import type { SemanticReview } from "@/lib/types";
import styles from "./researchChecks.module.css";

type Source = { url: string; title: string; kind: string; text: string; excerpted: boolean };
type ContextualSource = Source & { reference: string; provenance: "previous_paragraph" | "earlier_sentence" };
type Check = { id: string; claim: string; sources: Source[]; reason: string; answerContext: string; contextualSources: ContextualSource[] };
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const string = (value: unknown) => typeof value === "string" ? value : "";
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
const sourceData = (source: Record<string, unknown>): Source => ({ url: string(source.url), title: string(source.title), kind: string(source.kind), text: string(source.text), excerpted: source.excerpted === true });

/** Receipts are persisted data, including older or incomplete shapes. Missing fields never imply a supported claim. */
function researchData(review: SemanticReview) {
  const data = record((review as SemanticReview & { researchChecks?: unknown }).researchChecks);
  if (!data || !Array.isArray(data.checks)) return null;
  const checks: Check[] = data.checks.flatMap(value => {
    const item = record(value);
    if (!item || !/^source_claim_\d+$/.test(string(item.id)) || !string(item.claim).trim()) return [];
    const sources: Source[] = Array.isArray(item.sources) ? item.sources.flatMap(value => {
      const source = record(value);
      return source ? [sourceData(source)] : [];
    }) : [];
    const contextualSources: ContextualSource[] = Array.isArray(item.contextual_sources) ? item.contextual_sources.flatMap(value => {
      const source = record(value);
      if (!source) return [];
      const provenance = source.provenance;
      return (provenance === "previous_paragraph" || provenance === "earlier_sentence") && string(source.reference).trim()
        ? [{ ...sourceData(source), reference: string(source.reference), provenance }] : [];
    }) : [];
    return [{ id: string(item.id), claim: string(item.claim), sources, reason: string(item.reason), answerContext: string(item.answer_context), contextualSources }];
  });
  return { checks, omitted: count(data.omittedClaims), unlinked: count(data.unlinkedClaims) };
}

export function sourceCheckIds(review: SemanticReview): Set<string> {
  return new Set(researchData(review)?.checks.map(check => check.id) ?? []);
}

/** Source links are untrusted evidence. Keep credentials and non-web schemes out of rendered links. */
export function sourceUrl(value: string): string | null {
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

export function claimSummary(review: SemanticReview) {
  const data = researchData(review);
  if (!data) return null;
  const outcomes = data.checks.map(check => decision(review, check).state);
  const conflicts = outcomes.filter(state => state === "contradicted").length;
  const unresolved = outcomes.filter(state => state !== "supported" && state !== "contradicted").length + data.omitted + data.unlinked;
  return { claims: data.checks.length, conflicts, unresolved };
}

function Sources({ sources }: { sources: (Source | ContextualSource)[] }) {
  return <ul className={styles.sources}>{sources.map((source, sourceIndex) => {
    const url = sourceUrl(source.url), title = url ? source.title || new URL(url).hostname : "Source link unavailable";
    const kinds: Record<string, string> = { page: "Fetched page", search_snippet: "Search snippet", provider_report: "Provider report" };
    const kind = Object.hasOwn(kinds, source.kind) ? kinds[source.kind] : "Source type not recorded";
    return <li key={sourceIndex}>
      {"reference" in source && <p className={styles.note}>{source.provenance === "earlier_sentence" ? "Cited in earlier sentence" : "Cited in previous paragraph"} · {source.reference}</p>}
      <div className={styles.source}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{title}</a> : <span>{title}</span>}<small>{kind}</small></div>
      {source.text && <details className={styles.passage}>
        <summary>View supplied passage</summary>
        <blockquote>{source.text}</blockquote>
        {source.excerpted && <p className={styles.note}>Only an excerpt of this source was supplied.</p>}
      </details>}
    </li>;
  })}</ul>;
}

export default function ResearchChecksView({ review }: { review: SemanticReview }) {
  const data = researchData(review);
  if (!data || (!data.checks.length && !data.omitted && !data.unlinked)) return null;
  return <details className={styles.checks} aria-label="Source checks" data-proof="claims">
    <summary>Source checks {!!data.checks.length && <span>· {data.checks.length} {data.checks.length === 1 ? "claim" : "claims"}</span>}</summary>
    <p className={styles.note}>These checks compare individual claims with the text supplied to Jev. They do not establish that the sources or the whole answer are true.</p>
    {!data.checks.length && <p>No linked claim could be checked.</p>}
    <ol className={styles.claims}>{data.checks.map((check, index) => {
      const result = decision(review, check);
      return <li key={`${check.id}-${index}`} data-source-check={check.id} data-decision={result.state} tabIndex={-1}>
        <p className={styles.claim}>{check.claim}</p>
        <strong className={styles.decision}>{result.label}</strong>
        {check.reason && <p className={styles.note}>{check.reason}</p>}
        {check.answerContext.trim() && <details className={styles.passage} aria-label="Answer context">
          <summary>View answer context</summary>
          <p className={styles.note}>The surrounding answer helps interpret this claim. It is not source evidence.</p>
          <blockquote>{check.answerContext}</blockquote>
        </details>}
        {!check.sources.some(source => source.text.trim()) && <p className={styles.note}>No source passage was available for this claim.</p>}
        {check.sources.length > 0 && <Sources sources={check.sources} />}
        {(["earlier_sentence", "previous_paragraph"] as const).map(provenance => {
          const sources = check.contextualSources.filter(source => source.provenance === provenance);
          const location = provenance === "earlier_sentence" ? "earlier sentences" : "previous paragraph";
          return sources.length > 0 && <details key={provenance} className={styles.passage} aria-label={`Sources from ${location}`}>
            <summary>Related sources from {location}</summary>
            <p className={styles.note}>These sources provide additional context. They were not explicitly cited with this claim.</p>
            <Sources sources={sources} />
          </details>;
        })}
      </li>;
    })}</ol>
    {data.omitted > 0 && <p className={styles.note}>{data.omitted} additional {data.omitted === 1 ? "claim was" : "claims were"} not checked because the source-check limit was reached.</p>}
    {data.unlinked > 0 && <p className={styles.note}>{data.unlinked} {data.unlinked === 1 ? "claim without a linked source was" : "claims without linked sources were"} not checked.</p>}
  </details>;
}
