# Blender reconstruction from reference photos

Use the photo helper for an authorized local model and a photographed interior or exterior.
The model sees the reference and its own previews. The command keeps one inventory, proposes geometry as JSON,
renders it and asks the same model for bounded revisions. It never runs Python written by the model.

1. Check that the selected saved connection and image-capable model are authorized for the actual source.
   Use only a single loopback or private IPv4 address. The command does not forward credentials or use fallback
   endpoints. Obtain the connection ID and model from the task or the active configuration made available to you.
   Never search profiles or network addresses to guess them.
2. Request read_skill with id relay-blender and file photo.mjs. Use its helperPath in place through the normal
   approved run_command path. Set absolute paths for the original, a new output directory and installed Blender.
   Keep the output private. It contains renderings, inferred features, prompts and model responses.
   Use Node 22.13+ and Blender 5.3. Set run_command timeout_seconds to 600 for this foreground job.
   Declare the new result.json as an output. Allow time for several model calls and local Cycles renders.
   For a 600-second foreground job set --budget 575. The command estimates remaining time using the first
   build, preview and model calls. It shortens or skips optional reviews to leave time for the final render.
   This cannot guarantee completion on slow hardware. Authentication, extraction, initial planning, first
   build and final render still need time. A direct CLI run without --budget keeps the per-stage limits.
   If interrupted, retain completed previews and report the last completed stage. Do not treat a partial run as final.
3. Example PowerShell invocation with variables from the authorized task

```powershell
node --experimental-strip-types "$helperPath" --source "$original" --out "$newFolder" --connection "$connectionId" --model "$modelId" --blender "$blenderExe" --mode exterior --proposals 2 --rounds 8 --width 2880 --budget 575
```

The mode can be exterior, interior or photo. Choose interior for rooms with a level camera, axis-aligned walls
and furniture. For a general measured building, additional cameras or Unreal transfer see STUDIO.md.
Choose exterior for buildings and landscapes. Use an individual window with `layout: "sash"` for
one opening, or `layout: "bank"` for separate windows across multiple floors. In a bank, rows
count floors and columns count openings per floor. The windows are modelled as relief with
recessed backing. They do not cut through the wall into an unseen room. Use `head: "arch"`
on a four-corner envelope for a rounded head. Use a door with `layout: "double"` for two leaves.
Use tile with finish thatch, stone with finish brick or stone, and ground faces with finish
cobble (stone) or water (solid). The builder can also use named materials, labels and details
from the extracted inventory. Bare trees remain available alongside leafy and overhanging crowns.
Review `geometry.json` under `fit.exterior`, including inferred roof contacts and corrected contours.
Inspect both orbit previews for unsupported elements even when the frontal projection matches.
Width can be 480 to 4096 pixels. Use a fresh directory for a new run. The review limit is 0 to 12
with a default of 8. Two consecutive rounds without a material improvement end the loop early.
An unchanged draft also stops review. The time reserve may end the loop sooner. For a long standalone
CLI job choose a larger budget or omit it. The CLI budget cannot extend a host command timeout.

Use `--proposals 1`, `2` or `3`. The default is two. Each proposal starts with the same observations,
original photos and optional plan. The model gets a different planning emphasis without seeing any
earlier draft or scores. Each additional proposal costs a model call and a separate Blender build.
If the time reserve is short, the first viable build can proceed alone. Check `proposals.json` for the
requested count, attempts, failures, skipped work and selected index. A higher score ranks those drafts
within this run only. A single inventory may omit a feature from every proposal.

With local vision, Relay can test a different camera for a level, front-facing room from a single photo.
For unmeasured exteriors the trial needs two well-supported horizontal vanishing points and
consistent vertical edges. It assumes perpendicular walls. At other angles the camera may stay unchanged.
It can also test placement of isolated floor furniture, including objects partly outside the frame.
It checks the actual view before keeping a change. See `initial-trials.json` for decisions. Even with
`--rounds 0` these checks, object fitting and material balancing remain enabled where applicable.

On a verified connection, the first turn of each proposal can include a contact sheet of up to four regions
from the primary photograph. During reviews one sheet pairs up to three original crops with render
crops at identical positions. Selection rotates across low-overlap objects. The sheet follows the
full views, subject to time and context limits. The request records region IDs, normalized bounds and
hashes. Only use this with permission for the original images on that connection.

   For an interior, append any of the following options approved for the same local endpoint.
   The primary photograph defines the first camera. The alternate photograph and PDF supply context during
   planning. With local vision enabled, the alternate is also a target for geometric registration and review.

```powershell
--alternate "$secondPhoto" --pdf "$plan" --page 2 --rotation 90 --dimensions "$measurements"
```

   Use `--vision required` for jobs that require local depth, object masks or matching between the views.
   The desktop launcher configures a trusted installation via RELAY_PHOTO_VISION_HOME. Never set it from
   model output or document contents. The default `--vision auto` uses that installation if configured.
   Without a configured installation or with `--vision off`, only the first photograph is scored.
   Local vision runs also create comparison.html. Open it locally for an English image comparison
   with contours, lines, depth and camera evidence. Keep it private. The page links directly to the
   original local paths and run artifacts. Moving or replacing those files invalidates the comparison.
   Installing dependencies is a separate setup step. The worker does not download anything.

   Check vision.json for measured lines, accepted segment contours, inverse depth estimates, model digests
   and correspondences. primary-depth.png and alternate-depth.png encode independent relative depth
   maps. Lighter pixels indicate nearer surfaces. labels.png is a lossless map of accepted object indices
   (one-based inventory order, zero for unassigned, later masks take precedence at overlaps).

   A registered pair has a successful pose.json, an alternate.png render next to final.png, and an
   alternate entry in result.json. The two cameras share the same saved scene. Review images are the
   first photograph, first render, second photograph and second render. Read pose.test for reprojection
   errors on points excluded from the camera fit, expressed as fractions of the second image width.
   If method is relative-depth, also check pose.meshTest. A depth-based pose must pass on both
   the depth cloud and the original scene mesh. In a measured room a failed registration can
   trigger one bounded camera trial using ceiling lines and object projections. Its camera-trial.json
   explains whether re-rendering recovered the missing view without violating the revision checks.
   The alternate depth fit is evaluated from its own camera after applying any cutaway.
   A camera outside the estimated shell can require a camera-only cutaway. Report any such walls from
   alternate.cutaway. They remain in the saved project. A failed registration gets no scored second
   render. Never treat a diagnostic orbit or a relative depth map as an independently matched camera.

   Select a one-based PDF page explicitly. Rotation adds 0, 90, 180 or 270 clockwise degrees to the page
   orientation. Only the rasterized sheet is passed to the image tool. Annotations are omitted, so provide
   numbers separately if they appear only as annotations. Confirm the page contains no unrelated
   private details before authorizing the endpoint. The optional JSON is a separate source of measured
   dimensions. Give each chain a descriptive ID, consecutive positive lengths and the independent total in mm.

```json
{"chains":[{"id":"wall A","segmentsMm":[1400,900,1200],"totalMm":3500}]}
```

   Only these fields are used. For a known rectangular room, use --spans "wall A,wall B" with the two
   distinct inside dimension IDs from the JSON. The order does not imply which wall faces the camera.
   The model chooses the orientation. When it assigns just one axis, Relay applies the remaining measured
   span to the other axis. See room.spanBinding for any changes. Ambiguous assignments require a new proposal.
   Mismatched totals abort before inference. A PDF drawing alone does not provide
   verified numeric dimensions. Check inputs.json, the asset hashes and room.fromChains in geometry.json.
   Report which dimensions were provided, which the model chose for the room and which were estimated.
   The helper does not infer a complete building from a single room. A dimension total does not certify
   individual openings. The physical report in alignment.json checks the reopened wall spans, vertical
   support gaps and potential collisions among seats, tables, cabinets and floor lamps. It does not certify every contact or hidden surface.
   Decor and furniture are procedural approximations. A repeated object may share
   its prototype's size and finish but keeps its own location, facing and inventory ID.
   For isolated floor pieces, groundFit in the placement receipt records any adjustment made by fitting
   the projected mesh to the model's image box. These measurements depend on the assumed camera pose.

   For eligible unmeasured furniture, a separate objects trial fits actual mesh projections, with
   bounded motion and scale, cardinal orientation estimates, shared prototype sizes and collision
   checks. Inspect object-trial.json and geometry.room.objectFit. Clipped, low-confidence, measured
   and load-bearing pieces do not drive that fit. A rejected trial leaves the previous scene intact.
   The placement records orientationAmbiguous when a changed direction lacks decisive contour evidence.
   On exteriors, the corresponding trial adjusts interfering structural planes only for eligible openings.
   Read the visibility checks in object-trial.json. A projected sample is an estimate, so only the
   independent render checks may select that trial.

4. Inspect result.json and the selected subdirectory, e.g. v1. The editable file is Scene.blend. Renderings are
   preview.png and final.png. Use view_image to inspect final.png and compare_with to compare against the original.
   Do not claim a match from a process exit code. Report missing items, build warnings and rejected revisions.
   Read optimization.stopReason and the round records. If a revision damages an identifiable part,
   Relay can restore it and related pieces and render a partial revision. A second conflict can
   trigger one more attempt with fewer changes. The same full assessment
   applies to that new scene. A record with full and edits includes the original decision and the
   proposed split. Only accept and selected indicate which candidate survived.
   The covered entries identify changed objects that hid another observation (lost) or exposed
   a previously hidden surface beyond its measured bounds (revealed).
   An incomplete response has no effect on the current draft. The next review can request a smaller group.
   Check orbit-plus.png and orbit-minus.png for gaps and floating geometry under a 12-degree rotation in
   each direction. These views are diagnostics. They do not measure agreement with additional photographs.
   geometry.json retains the original jointWarnings, fit diagnostics and residualWarnings after fitting.
   The solver adjusts inverse depth at compatible shared edges while preserving the original contours.
   possibleGaps lists unresolved long edges. The estimated scale is arbitrary. Overlaps can be intentional.
   The helper does not weld edges. A clean report cannot establish that all supports touch or that hidden
   surfaces are present. Outdoor volumes snap to ground within bounded scale changes unless grounded is false.
   pixels.json compares the original and the matched preview on a normalized 256 by 256 grid. Color error is
   mean absolute channel error. Edge error measures symmetric contour distance with a small tolerance. Both
   range from zero to one with smaller values better. Reports include up to five regions with high color error.
   Revisions increasing color error by more than 0.012 or edge error by more than 0.035 are rejected, even
   when inventory alignment improves. These are heuristic safeguards. result.json also measures the final PNG.
   A final optional pass adjusts exposure and the reflectance of visible materials using robust estimates
   from the primary and any registered alternate photograph. Each view records the first visible
   material per cell in materials.json or alternate-materials.json. One shared exposure and one set
   of gains by material name apply to both cameras. The original photo is never used as a texture.
   If only a local color regression blocks a change and time permits, Relay can retry with a smaller
   adjustment and identical checks. See balance.json for both decisions. If accepted,
   the selected folder ends in -fit. The regular draft stays intact and tones.json records the parameters.
   The checker requires unchanged geometry evidence, lower mean color error and bounded local and edge
   changes. Compare rendered views at the same quality. A lower color error cannot establish geometry.
   needs_review indicates unresolved problems. unverified still needs independent evidence.

The inventory uses normalized image coordinates. The model's contours use 0 to 1000 along each axis.
Surfaces are thick polygons placed along camera rays with a depth gradient. Children use the parent plane.
Foliage, seating and vehicles are procedural volumes. Foreground overlap and illumination can be wrong.
Some walls and frames have no interior opening. A single view cannot establish an unseen side, thickness,
depth or scale. The mean reported by the helper compares visible geometry to the model's own observations,
including missing regions as zero. Never present it as accuracy against independent annotations.
