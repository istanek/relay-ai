# Targeted source checks — 11 October 2026

The user selected advisory Jev and then requested the targeted claim/source checks
recommended by the audit. This changes research verification, not execution
authorization or deterministic artifact checks. No semantic review triggers an
automatic rewrite.

## Current mechanism

`lib/researchChecks.ts` extracts cited prose blocks from Markdown, preserving inline
code values, literal identifiers, approximations and qualifiers. Inline links, HTTP(S) URLs and reference links are
matched to URLs in recorded successful `fetch_page`, `web_search` and `x_search`
results. Code examples, images and source-only lists do not establish a claim.
Uncited prose is counted, not assigned a vaguely similar source. There is no extra
retrieval or generative extraction call.

Research checks activate for this run's research tools or cited answer text. A prior
research result alone does not turn a later greeting or thanks into a research task.
Cited follow-up answers can still use the original source retained in the chat.

The preparation selects up to six short claim blocks, two sources per claim, and
3,000 source characters combined per claim, with a 24,000-byte serialized ceiling.
Blocks over 1,200 characters and excess claims are explicitly counted as omitted.
Sources are selected from original recorded JSON before the general review's
evidence clipping. Within an already matched source, lexical overlap selects a
contiguous verbatim passage with surrounding context. It does not determine truth.
Stable message IDs preserve provenance even if the general evidence is renumbered.

Fetched pages take precedence over snippets for the same URL. X provider reports
remain second-hand evidence, never independently fetched original posts. Missing
matches, source limits and excerpts remain visible. Secret redaction applies to
the provider request and persisted review.

The existing review request batches one Choice per paired claim:

- `supported`: the supplied passage supports the claim with matching scope and attribution.
- `contradicted`: an explicit incompatible statement, not mere absence of evidence.
- `not_shown`: missing, ambiguous or insufficient evidence.

Unmatched claims have no invented probability or model answer. An insufficient
check completes with a neutral source-review-incomplete note. Only a decided
contradiction meeting the stored concern confidence threshold can produce a source
concern. No probability-ratio lean turns missing information into a contradiction.
The old `research_grounded` interpretation remains for historical receipts.

`app/ResearchChecksView.tsx` shows the exact claim, decision, source type and safe
web link, with the supplied passage behind a disclosure. It states that support
from a source does not prove either the source or the whole answer true.

## Adaptation and limits

Adapted the deterministic source-location / semantic support separation from the
[TypeSafe citation cookbook](https://docs.typesafe.ai/cookbooks/citation_check).
The implementation uses recorded URL attribution and contextual passages; it does
not implement the cookbook's quote-fabrication label, since missing local text
does not prove a citation fabricated. Questions follow the current
[Choice API](https://docs.typesafe.ai/primitives/choice) and
[HTTP contract](https://docs.typesafe.ai/api).

The parser uses conservative prose blocks, not a trained atomic-claim extractor.
An introduction may count as uncited text. Paragraphs with several assertions are
one check, and isolated bibliography links do not retroactively attribute earlier
paragraphs. The passage selector can miss context outside its window. The UI
exposes these boundaries; this is not comprehensive fact checking. Thresholds are
inherited integration defaults, not newly calibrated research accuracy.

The retained global-research evaluation labels describe the old question. They
were not silently relabeled as accuracy evidence for this new method. A real
comparison needs held-out human-labeled claims, contradictions, missing passages,
provider reports and Czech/English examples. No paid evaluation was run here.

## Verification

Focused tests cover matching and mismatched URLs, Markdown references, literal
inline versions, Czech/English text, code/image exclusion, nearby negation,
untrusted links, limits, missing evidence, redaction, original-result selection,
cache/persistence, provenance and neutral versus concern routing. Mock judgments
test application behavior, not Jev's semantic accuracy. Electron checks cover the
source details and persisted receipt with local providers.

Final source verification: **1,202/1,202 node tests**, TypeScript, and isolated Next.js
production build plus bundle passed. `scripts/ui-jev-review.mjs` exercises supported,
contradicted, not-shown and missing-source outcomes, reload persistence and malformed
historical metadata. Each source scenario makes two working-model requests (search
and answer) and one review; the reviewer never purchases a corrective response.
UI proof and application-only captures are retained locally under
`.release/speech-stream-20261011/tests/.tmp/ui-jev-review/`, including
`source-checks-proof.json` and `kiosk-themes-proof.json`.

## Recommended next improvements

1. Select relevant existing project checks for coding tasks, and show what changed,
   what was checked and what remains unverified. JSON/HTML/image checks already
   exist; plain TypeScript/Python changes still rely on explicit task checks.
2. Repair the known front-evaluation labels/context/abstention defects, then run
   representative task-outcome evaluations separate from the tuning examples.
3. Record auxiliary model requests independently of working-round allowances.
   The existing usage ledger can be extended; startup Jev currently bypasses it.

These are follow-up recommendations, not claimed implementations in this change.
