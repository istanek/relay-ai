# Comparing photo reconstructions

Use this offline collector to compare completed [photo runs](../skills/relay-blender/PHOTO.md) against the same source photographs. It reads local receipts and hashes generated artifacts. Only the optional gallery reads the original images. Neither mode calls a model, runs Blender or sends data.

```sh
node scripts/photo-benchmark.mjs suite.json reports/experiment-01
```

The parent directory must exist. Choose a new output directory each time. Open `benchmark.html` in a browser to inspect the results offline. The command also writes an English table in `benchmark.md` and reproducible evidence in `benchmark.json`. With unchanged inputs and run locations, the reports are byte-for-byte repeatable. Missing required evidence, changed artifacts and conflicting identities fail validation before the output directory is created.

The overview separates development and held-out cases. Read the primary and alternate camera columns side by side. Shorter bars indicate smaller errors. Expand **Protocol** in any row to inspect the requested and effective limits, render settings, elapsed time and warnings. Each run links to its local final render and Blender scene. **Compare** appears only when the run also has a regular `comparison.html` file. Opening that separate page can display the original photographs. The overview itself loads no images or scripts.

## Independent proposals

For new single-photo evaluations use the [registered batch runner](PHOTO-BATCH.md). It fixes
the previous identities, new sites, source digests and controls before the first model call.
Within a run, the optional manifest field `proposals` must match the saved count. Old runs without
that field count as a single plan. The collector checks the proposal receipts against the saved
answers, drafts, inventories, Blender scenes and previews and checks the chosen draft against v0.
The selected number refers to the starting proposal, before camera and furniture corrections,
model reviews and material fitting. The primary view in the optional gallery offers each verified
draft preview on either side of the divider. Select the final render to restore its measurements
and Blender link. Preview differences between proposals do not establish the
benefit of a complete second run. Keep modes and proposal counts equal when computing means.

## Compare images locally

For a visual comparison include a private JSON file that maps every case ID to its original files. Keep this file and the generated pages outside version control.

```json
{
  "room-01": {
    "source": "references/primary.jpg",
    "alternate": "references/other-angle.jpg"
  }
}
```

```sh
node scripts/photo-benchmark.mjs suite.json reports/experiment-02 --gallery local-photos.json
```

Paths are absolute local files or relative to this map. Omit `alternate` for a single photograph. The collector verifies file digests against the corresponding camera before creating any output. The new `gallery.html` links to local images, scenes and run details. Regenerate the page if files change. Keep the HTML private since it reveals the source paths.

The default view compares the original with the last listed fresh run when available. Choose any run on the right, and choose a different render on the left to inspect two methods. Drag the divider or use the arrow keys. **Side by side** shows both frames in full. An unregistered alternate view has no substitute. The right panel reports the selected run’s errors against its source photo even when the left image shows another render. Accepted reviews include partial revisions. A mismatch count uses the model's own inventory and cannot measure whether the inventory itself is complete.

## Freeze the protocol

Before generating candidates, record one entry per scene, fix the files and decide which runs, budgets and trial IDs to include. Keep a copy of the manifest with its SHA-256. Use the same Blender version, device, sampling, output width, model context and vision settings for comparisons intended to isolate a single change. Keep worlds used to tune the workflow in the development split. Reserve other scenes for a held-out evaluation and freeze the workflow before running them.

This is a manifest template with placeholders. Replace each placeholder with a SHA-256 digest of the original file bytes, expressed as 64 lowercase hexadecimal characters. Existing receipts record the main photograph in `result.source` and the other input digests in `inputs.json` or the selected revision’s `features.inputs`.

```json
{
  "version": 1,
  "suite": "Interior comparison",
  "cases": [
    {
      "id": "room-01",
      "group": "site-01",
      "split": "held-out",
      "inputs": {
        "source": "<primary SHA-256>",
        "alternate": "<alternate SHA-256>",
        "dimensions": "<dimensions SHA-256>",
        "roomSpans": ["width", "length"],
        "pdf": "<PDF SHA-256>",
        "page": 2,
        "rotation": 0
      },
      "runs": [
        {
          "id": "baseline",
          "folder": "runs/room-01-original",
          "kind": "prior"
        },
        {
          "id": "candidate",
          "folder": "runs/room-01-new",
          "kind": "fresh",
          "trial": 1,
          "rounds": 8,
          "budget": 0,
          "maxTokens": 32768,
          "width": 2880,
          "mode": "interior",
          "vision": "required"
        }
      ]
    }
  ]
}
```

- A case uses `development` or `held-out`. Every run in that case must have the same input identity. A photograph can occur in only one case, in either camera role. Keep a second angle of the same scene in the same case. The second photograph may have been used for planning, camera fitting and review. Its score is not a blind test.
- Use the optional `group` to identify a shared site or subject across different cases. The collector rejects splitting the same declared group across development and held-out cases, even when the files and camera angles differ. It cannot infer unmarked relationships. After using results to modify the workflow, move the affected group to development for subsequent evaluations.
- Omit optional inputs that were absent. Including an alternate photo, a dimensions file or a PDF in only some runs breaks the comparison. PDF page numbers start at one. Rotation is clockwise in degrees and defaults to zero. The order of the two room span IDs matters.
- Run folders are absolute local paths or relative to the manifest. Each case has a unique ID. Use the same run ID for a method across cases. Repeat a method by giving each run a distinct positive integer `trial`, starting at 1. Each trial requires its own result. Choose neutral method labels and exclude identifying or private information.
- `rounds` is the maximum of 0–12 requested reviews. `budget` is the time allowance in seconds, up to 86,400. Zero means no requested overall deadline. A run can finish early. `maxTokens` is the declared per-response upper bound. The planner’s effective value, context and individual request receipts are recorded separately.
- Specify `model`, `connection`, `width`, `mode` or `vision` to check a declared protocol against the saved configuration. Set `resultSha256` after sealing the receipts to detect subsequent changes to `result.json`, including its reported metrics. Preserve the original registration as well.

## Evidence classes

| Kind | Interpretation |
| --- | --- |
| `fresh` | A new planner run in the current experiment. Requires `settings.json`, extraction, timing, a successful recorded plan, its answer hash and a declared token ceiling. Recorded settings supply rounds and budget if absent in the manifest. |
| `prior` | A historical run. Unknown limits and absent measurements remain unknown. |
| `replay` | Offline rebuild of a selected proposal or a replay of archived review answers. No new planning credit is assigned. |
| `assisted` | Manual preparation or intervention beyond the registered automated procedure. Reported separately from autonomous trials. |

Every class requires the selected revision’s geometry, draft, features, final render receipt, rendered PNG and saved Blender file. Retain the source revision folders and the original review requests, answers and round receipts. Keep `pose.json` and `alternate.png` for registered views. A screenshot or a different task cannot stand in for a competitor. Without matching evidence the report explicitly lists **Astra 6.3 as unavailable**. A run label cannot supply the model identity.

### Replay with archived reviews

For `offline-reviews`, list the original `fresh` run **before** its `replay` in the same case. Give the replay its own run ID and folder. Omit `rounds` and `maxTokens` on this row. The archive supplies the round limit and there are no new model requests.

The collector binds the archive to the earlier result digest, original inventory and both initial `v0` drafts. Each answer must match the original model, request, reviewed draft, finish reason and answer bytes. Keep the parent run and its intermediate files intact. If a rebuilt candidate leads to a different next draft, replay must stop before applying an answer for the other draft. The reports flag this divergence and count the reused responses separately from new requests.

## Reading the results

The two values reported per view are the mean absolute sRGB channel difference and the symmetric edge displacement error from the [pixel comparison](../skills/relay-blender/photo_evidence.mjs). Both are normalized to 0–1. Lower values indicate closer pixel agreement with the relevant photograph. The scores are independent of the model’s inventory. The collector reads the final run’s recorded errors and verifies artifact identities. Recomputing those errors from scratch requires the original photos and separate authorization.

A cutaway hides geometry for the second camera. It is labelled explicitly and excluded from full-view means. Missing registrations remain unavailable. For each run ID and split, the collector reports arithmetic means across fresh trials only when the trial IDs and controls match across all cases. With equal numbers of trials, each case has equal weight. Incomplete coverage suppresses the corresponding average. Compare controls across different methods before drawing conclusions.

Review counts refer to recorded requests. An attempt can fail locally before a request exists. The collector reports these attempts separately only at the end of the sequence, with consistent round and warning records and an unchanged selection. A missing request for a selected revision or a gap between requests still invalidates the run. A recorded request may time out or yield a truncated answer. Check the warning and review records before interpreting the count.

Interpret the metrics alongside build warnings, physical checks and camera coverage. Exposure, occlusions and small viewpoint changes affect pixel errors. A good score cannot establish the true depth of hidden surfaces, walkability or overall model superiority. The collector cannot prove the absence of manual edits, the date of inference or the independence of declared held-out scenes. Review those claims against the original experiment log.

The reports omit raw prompts, answers and photos. The HTML links contain absolute local paths and may reveal account or folder names. Regenerate the overview after moving a run. The Markdown and JSON omit those paths but retain hashes, IDs and model names. Keep reports and the original run folders private when those identifiers are sensitive.

## Synthetic checks

Run `node --test tests/photo-benchmark.test.mjs` to check the collector against synthetic receipts. Setting `RELAY_TEST_BENCHMARK_BROWSER=1` also exercises keyboard controls and narrow viewports with a locally installed Edge browser in offline mode.
