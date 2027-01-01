# Held-out Relay photo trials

Use `scripts/photo-batch.mjs` to register 10–20 new sites, run the same automatic Blender workflow once per site, and check every receipt before reporting. This tests single-photo reconstruction. Select cases and modes before looking at any output. Keep development runs, other views of the same building, hand-written scene code and corrections out of this set.

## Prepare a private plan

Use a private local directory outside the repository and synchronized folders. Review every source in the plan. Only run with explicit permission for **each** photograph, derived detail crops and renders to go to the chosen local model. The program never searches photo libraries. It reads only the explicitly supplied plan, prior manifests and sources. A plan cannot specify an endpoint, a model, executable paths, prompts, dimensions or per-case budgets.

Write a UTF-8 JSON file. This abbreviated example shows two entries. Supply 10–20 in the actual file.

```json
{
  "version": 1,
  "prior": [
    { "manifest": "../development/suite.json", "group": "development-site" }
  ],
  "cases": [
    { "id": "scene-01", "group": "site-01", "source": "input/01.jpg", "mode": "photo" },
    { "id": "scene-02", "group": "site-02", "source": "input/02.png", "mode": "photo" }
  ]
}
```

- Paths resolve relative to the plan. Include every prior development or evaluation suite in `prior`. Use version 1 benchmark manifests containing `cases[].inputs.source` and, where applicable, `inputs.alternate` as lowercase SHA-256 digests. The optional prior `group` supplies a fallback for older manifests missing case groups. If an old suite spans multiple sites, supply accurate per-case groups.
- Use anonymous case IDs and a stable group for each physical site. The runner compares groups after Unicode NFC normalization and lowercasing. It rejects repeated IDs or sites in the new batch, any site already registered and byte matches against any old primary or alternate. Within the new batch it also compares decoded, oriented RGB pixels to catch lossless copies.
- Use still JPEG, PNG, WebP or GIF files up to 24 MiB and 40 megapixels each. Site labels and the completeness of older manifests depend on the operator. Matching cannot detect every crop, recompression or undeclared view, establish photographic provenance or rule out pretraining exposure.
- Choose `photo`, `interior` or `exterior`. Use one mode for the whole suite if you need an aggregate mean. The benchmark withholds means when controls differ.

## Freeze, run and inspect

Run from the Relay application directory with the project's Node version, installed dependencies and a local Blender executable. Use the same Blender binary throughout. Configure the normal Relay photo vision environment, including `RELAY_PHOTO_VISION_HOME`, before running. Replace the example paths and model and connection IDs with your own approved values.

```sh
node --experimental-strip-types scripts/photo-batch.mjs freeze /private/plan.json /private/test-01 --blender /opt/blender/blender --connection saved-id --model local-model --proposals 2 --rounds 2 --jobs 2
node --experimental-strip-types scripts/photo-batch.mjs run /private/test-01 --blender /opt/blender/blender --connection saved-id --pin PROTOCOL_SHA256
node --experimental-strip-types scripts/photo-batch.mjs report /private/test-01 --pin PROTOCOL_SHA256 --gallery
```

1. **Freeze** requires a new output directory under an existing local parent. It decodes sources locally, checks for overlap and records source, plan and prior manifest digests, controls, Node version, Blender binary digest, a fingerprint of the chosen route and hashes of the photo workflow files. Add `--packaged` at freeze time for the built `.next-interior-preview/standalone` photo workflow. Save the printed protocol SHA-256 separately. No model or renderer runs during registration.
2. **Run** revalidates the frozen inputs and checks the same single saved Relay address using the normal local review rules. It launches one isolated `photo.mjs` process per case with required vision. Only the original photograph for that case is an input to its session. The usual automated pipeline can send crops and generated views to this same provider. IDs, prior manifests and group labels stay out of the model prompt.
3. **Report** validates completed receipts and runs the offline `photo-benchmark.mjs` collector. Run already invokes this step. The default destination is `report/benchmark.html`, with JSON and Markdown alongside. Add `--gallery` to either run or report for `gallery/benchmark.html` plus `gallery/gallery.html` referencing the original local photos. Both destinations are write-once. Keep the whole batch private, especially `private.json`, `private-photos.json`, comparisons and gallery links.

The optional `--pin` on run or report checks the independently saved protocol digest. Without it, integrity checks depend on the local lock file. This record supports reproducibility and detection of accidental changes. It provides no independent attestation of the operator or the entire machine.

| Freeze option | Default | Range |
| --- | ---: | --- |
| `--jobs` | 2 | 1–5 concurrent cases |
| `--proposals` | 2 | 2–3 candidate plans |
| `--rounds` | 2 | 0–12 automated review rounds |
| `--width` | 1440 | 480–4096 pixels |
| `--budget` | 0 | 0–86400 seconds per case, zero disables the workflow deadline |
| `--max-tokens` | 32768 | 1–32768 per response, subject to model limits |

The token setting applies to child processes only. Proposal count records the requested number. Check `proposals.json` for failed or skipped proposals under time pressure and which candidate won. Image diagnostics alone cannot establish geometry accuracy from unseen views or superiority to another model.

## Failures and auditing

Check progress offline with `node --experimental-strip-types scripts/photo-batch.mjs status /private/test-01 --pin PROTOCOL_SHA256`. Replace the optional pin with the digest saved at registration. This read-only command prints JSON counts for `total`, `pending`, `started`, `failed` and `complete` plus `failedIds`. A started case may still be running or may have stopped before recording its outcome. Status checks the pinned markers and verifies completed settings and result receipts. It needs no original photos, Blender or model connection. If verification fails it exits with an error and withholds the counts.

Keep `suite.json`, `protocol.json`, `lock.json`, every `case-NN` directory and the adjacent start, success and failure records together. A failed trial preserves the available files and its error. Other jobs can finish, but no partial benchmark or gallery is published. A run can reuse verified completed trials and start untouched ones. An interrupted or failed trial blocks automatic reruns in that registration. Preserve failures when reporting, and treat any replacement run as a separate experiment. After tuning on a case, include it in the prior manifests for future independent tests.

Run the offline checks with `node --experimental-strip-types --import ./tests/register.mjs --test tests/photo-batch.test.mjs`. They use synthetic images and substitute process launches. They do not measure reconstruction quality.
