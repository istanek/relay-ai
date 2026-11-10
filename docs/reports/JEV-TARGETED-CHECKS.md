# Targeted source checks — 11 October 2026

Historical baseline. See [Jev evidence and workflow](../JEV-EVIDENCE-WORKFLOW.md)
for the later approved recovery policy for specific evidence-backed findings.
The source matching and coverage limits documented here still apply.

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

The 12 October follow-up fixes metadata-only entries under English/Czech Sources
headings, including bold publisher labels followed by documentation/release/file links.
Only recognized bibliographic labels are omitted. Factual or ambiguous anchor text
remains eligible for a check, and the next peer section ends bibliography handling.
Prompt guidance places citations beside the supported prose and uses recorded
`fetch_page` results for original pages. A final bibliography does not attribute
earlier uncited paragraphs, and shell downloads do not become page evidence.

The supplied run `mv4vymvc3axbwk` completed and saved its report, but its source
receipt checked four bibliography entries and counted 20 unlinked text blocks.
General review inputs were also excerpted. These findings explain incomplete
coverage; they do not prove that the report's claims are true or false. The fix
does not rewrite the historical result or grant it a verification pass.

Research checks activate for this run's research tools or cited answer text. A prior
research result alone does not turn a later greeting or thanks into a research task.
Cited follow-up answers can still use the original source retained in the chat.

The preparation selects up to six sentence units, four sources per claim, and
3,000 source characters combined per claim, with a 24,000-byte serialized ceiling.
Units over 1,200 characters, paragraphs over 2,400 characters and excess units are
explicitly counted as omitted. Complete sentences are selected round-robin across
paragraphs before taking another sentence from the same paragraph. Compound clauses
stay together. For split paragraphs, the complete `answer_context` preserves later
qualifications and pronoun antecedents; it interprets the claim, never proves it.
Explicit links stay with their sentence. Generic citation-only paragraph trailers
can apply to its sentences; factual link labels cannot. Parenthesized citations,
inline code, version punctuation, quotations and Czech ordinal dates are preserved.

An exact named `vX.Y`/`vX.Y.Z`/`bNNNN` release may supply a unique source cited in
the immediately preceding paragraph, only when its repository identity matches a
direct source (currently GitHub and raw GitHub). This is separately recorded as
`contextual_sources`, with the original evidence ID, reference and provenance.
It never becomes an explicit citation or clears incomplete citation coverage.
Ambiguous candidates, wrong repositories/versions, headings, bibliography entries,
uncited paragraphs and versions inside command examples do not establish this link.
Unknown domain-to-repository relationships are not guessed. In particular, this
does not retrospectively pair `docs.ollama.com` with a GitHub release in the supplied
Einstein export. New authoring guidance asks the working bot to cite both sides
directly at each comparison, even if it cited one earlier.
Sources are selected from a separate local inventory of the current run's original
research results, before the general review's last-24-results cap or evidence
clipping. Later memory recalls and file work cannot evict cited fetched pages.
The same inventory feeds the local source-date scan; it is not itself sent to Jev.
Follow-ups with at most three current tool results can use research among the
newest eight eligible earlier tool results, with earlier-run provenance retained.
Failed and superseded sources remain ineligible; original arguments determine
retry identity before redaction. Recorded requested/final URL pairs from successful `fetch_page`
calls also match redirects, using the full arguments paired by call ID and tool
name. The final URL stays visible; unrelated path/query/domain variants are not
inferred as aliases. Citations to both sides of a redirect consume one source slot.
Short snippets leave their unused character budget for longer cited pages.

Known GitHub outage/sign-in pages and browser verification walls are rejected by
`sourcePageQuality` even when HTTP reports success. The existing single rendered
fallback may recover the real document; a larger error page is not a recovery.
The same guard excludes legacy page-shaped error results from citation pairing,
source-date scanning, rebuilt receipt source lists and deterministic `source_url`
checks. This is narrow signature detection, not a universal content-quality test.

An actually fetched GitHub blob/raw document can also pair with the other official
view of the same repository, ref and exact file path. This is limited to HTTPS
`main`, `master` and full commit hashes, without queries or ambiguous encoded paths.
The original spelling is checked before URL normalization. Different refs, file
case, repositories and unsupported branch/tag forms cannot borrow one another's
evidence. Direct page reads and recorded redirects remain preferred; snippets do
not create document aliases. The fetched URL and original evidence ID remain in
the review. Mutable branches identify a document view, not an immutable snapshot.
Passing a `source_url` check confirms an archived read, not the report's truth.

Within an already matched source, `lib/researchPassages.ts` prioritizes exact
identifiers, versions and quoted phrases over common repeated words and selects
up to three verbatim windows with surrounding context. Overlap is merged, original
order is retained, and gaps carry an explicit omission marker counted in the limit.
It does not determine truth or add a model request.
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

The parser uses conservative sentence boundaries, not a trained atomic-claim extractor.
An introduction may count as uncited text. A sentence with several assertions remains
one check, and isolated bibliography links do not retroactively attribute earlier
paragraphs. Some ambiguous boundaries remain grouped. Source details disclose the
full interpretation context and separately labelled neighboring sources behind closed
disclosures. The passage selector can miss context outside its windows. The UI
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

12 October sentence-unit extension: 148 focused tests, TypeScript, targeted lint,
production build/bundle and the complete isolated Electron review regression passed.
The 22 new unit tests cover sentence boundaries, citation ownership, qualified context,
exact previous-release references, rejected ambiguity and bounded coverage. Two new
review integrations check batched questions, persisted context and advisory incomplete
coverage even when mock support judgments favor the contextual evidence. New UI proof
is in `.release/jev-claim-units-20261012/tests/.tmp/ui-jev-review/`:
`source-checks-proof.json` includes `sentence-and-previous-paragraph-context`, and
`source-context-dark.png` shows the application's own surface. This is mock workflow
verification, not a live accuracy evaluation.

## Added 12 October 2026: relevance ordering before source reading

`lib/searchRelevance.ts` adds a bounded research extension to the targeted-evidence
work. After `web_search`, one optional Jev batch assesses up to eight existing
titles/URLs/snippets. It promotes candidates with relevance probability at least
0.8, keeps ties stable, and retains every provider result. Uncertain and unassessed
results keep their relative order; absent/incomplete judgments or an outage keep
the complete original order. Each recorded score retains its source URL and
original position. This product threshold has not been calibrated on held-out
research queries.

The mechanism adapts deterministic shortlisting plus independent relevance
judgments from the [TypeSafe reranking cookbook](https://docs.typesafe.ai/cookbooks/rerank_typesafe),
using existing [Noul judgments](https://docs.typesafe.ai/primitives/noul) rather than
adding another SDK or reproducing the cookbook's benchmark. Relevance does not
establish truth, freshness or source reliability. The working model still needs
to open original sources; answer/source checks remain a separate advisory stage.

The batch uses the existing Jev enable setting, times out within 2.5 seconds with
no retries, and records one shared model request through the usage ledger.
Low remaining allowance, a near deadline, coding roots/children and Google-derived
conversations skip it. User cancellation propagates. Input excerpts are bounded
and redacted. `web_search` activity says `Jev relevance ranked` or explains that
provider order was retained; the tool result includes probabilities, timing,
coverage and the relevance-only limitation. No result is hidden, no approval is
inferred and no automatic answer rewrite is introduced.

Eight focused mock tests cover preservation, ties, URL attribution, uncertainty,
missing answers, input limits, redaction, usage accounting, exclusions, Stop,
timeout and the actual `web_search` integration. A 35 ms mock provider returned
in 68 ms, and an intentionally bounded 800 ms timeout returned in 845 ms; these
are local fixture timings, not live TypeSafe latency or relevance accuracy.

The extended real-Electron regression also passed against the 12 October preview:
one relevance batch reordered two mock search results without losing either, and
one separate final advisory review left the answer intact. `Jev relevance ranked`
appeared in the search step. The existing source checks, persisted receipts,
deterministic recovery and three themes all passed. Proof and app-only capture:
`.release/coding-timeline-20261012/tests/.tmp/ui-jev-review/search-relevance-proof.json`
and `search-relevance-ranked.png` in the same folder. This validates application
behavior, not semantic accuracy on real research queries.

This is a new incremental extension of the research direction, not a claim that
the older recommended tasks below have all been completed.

## Added 12 October 2026: mixed quotation styles and sentence citation continuity

Sentence preparation now recognizes mixed Czech/straight double quotes without
rewriting the original answer. Nested quotations, speech attribution, dates,
inline code and exact offsets remain intact. Closing Markdown emphasis must have
an unmatched opening delimiter of the same length; earlier closed bold text cannot
make `assets.*` look like a sentence end.

An exact release reference can use a uniquely identified source cited in an earlier
sentence of the same paragraph. It is stored as `contextual_sources` with
`provenance: earlier_sentence`, preserving the source's original evidence ID, and
displayed separately from direct citations and previous-paragraph context. The
code rejects future sources, competing sources for the same release, unrelated
repositories/versions and command examples. It never promotes contextual evidence
into an explicit citation. Context still consumes the existing source/payload
budgets and leaves missing citation coverage visible.

The narrow source questions also state that presence in one release does not prove
first appearance. The mechanism continues the deterministic pairing plus contextual
Choice design of the [TypeSafe citation cookbook](https://docs.typesafe.ai/cookbooks/citation_check)
and [structured state guidance](https://docs.typesafe.ai/concepts/state). This is a
local adaptation; cookbook accuracy and confidence values are not measurements of
this harness. No thresholds or automatic-rewrite policy changed.

174 focused local tests passed. A limited reconstruction of the latest exported
paragraphs confirms the boundaries and provenance; the original full Markdown and
source bodies are absent from that export, so it is not a faithful full-run replay.
It does not measure new live Jev judgments or guarantee coverage of every sentence.
Integrated validation also passed: 1,505 tests, zero failures and one POSIX-only
skip on native Windows ARM64; TypeScript, full lint (zero errors), build/bundle
and the final isolated Electron review test. UI proof for both contextual-source
origins is `.release/jev-citation-continuity-20261012/tests/.tmp/ui-jev-review/source-checks-proof.json`;
the same folder contains the app-only `source-context-dark.png` capture. See the
leading technical handoff checkpoint for the launch path and remaining release steps.

## Recommended next improvements

1. Select relevant existing project checks for coding tasks, and show what changed,
   what was checked and what remains unverified. JSON/HTML/image checks already
   exist; plain TypeScript/Python changes still rely on explicit task checks.
2. Repair the known front-evaluation labels/context/abstention defects, then run
   representative task-outcome evaluations separate from the tuning examples.
3. Record auxiliary model requests independently of working-round allowances.
   The existing usage ledger can be extended; startup Jev currently bypasses it.

These are follow-up recommendations, not claimed implementations in this change.
