# Live Jev measurement - 16 October 2026

Production evaluation paths used `tests/fixtures/jev-quality-v2.json`, with
development and held-out splits evaluated separately. Expected labels were not
sent to Jev. Sources are authored synthetic passages, not a live research task.
No thresholds, bot descriptions or questions were tuned from the held-out result.

| Measure | Development | Held-out |
| --- | ---: | ---: |
| Cases matching expected outcomes | 20/20 | 19/20 |
| Live requests | 22 | 22 |
| Routing cases | 10 | 10 |
| Decided routes, all correct in this sample | 9 | 8 |
| Routing abstentions | 1 expected | 1 expected, 1 unnecessary |
| Source-review cases matching expected outcomes | 4/4 | 4/4 |
| Skill suggestions matching expected outcomes | 3/3 | 3/3 |
| External-content cases matching expected outcomes | 3/3 | 3/3 |
| Routing latency median / p95 | 284 / 444 ms | 242 / 369 ms |
| Reported input / output tokens | 33,416 / 1,813 | 33,654 / 1,812 |
| Unavailable service results | 0 | 0 |

The held-out `code-explanation-followup` should stay with the current bot; Jev
abstained instead. This is unnecessary uncertainty, not an incorrect transfer.
Each source split includes one expected missing-evidence result; it is neither a
verification pass nor a confirmed factual error. All 44 requests reported usage:
67,070 input and 3,625 output tokens total. No configured billing rates were used,
so this is not a monetary cost estimate.

These small authored samples establish a measured regression baseline, not broad
accuracy or confidence calibration. Local preparation and retries are included
in measured case latency. Mock tests separately establish workflow behavior.
Jev judgments remain advisory evidence, never authorization for screen access,
window input, shell commands or delegation permissions.

Local raw reports are under `tests/.tmp/jev-quality-live-20261016-development`
and `tests/.tmp/jev-quality-live-20261016-heldout`. The credential bridge used an
isolated profile; hashes of the source configuration, encrypted key store and
Local State were unchanged. No credentials or provider request dumps are included
in this document.
