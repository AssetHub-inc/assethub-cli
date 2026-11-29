---
name: assethub-motion-coverage
description: Verify garment coverage on an owned animated GLB with deterministic depth rays. Use automatically when reviewing or fixing sleeve, trouser, or other clothing poke-through during animation.
---

# Animated garment coverage

Use the exported GLB and immutable concept. Identify the actual body owner, garment owners and bones first. Mark only source-approved covered spans. Exclude intentional openings at cuffs, waist, neck and hems. Use matching camera matrices, pixel grids, clip, frames and tolerance before and after. Multiple views and untouched frames are required for a comparative claim.

Run the bundled script in a clean Blender reimport:

```sh
blender -b --factory-startup --disable-autoexec --python-exit-code 2 -P scripts/measure.py -- candidate.glb request.json coverage.json
python3 scripts/compare.py baseline.json coverage.json comparison.json
```

For `request.json`, supply `bodyPrefix`, `clip`, optional `clipTrack`, `frames`, `depthTolerance` as a fraction of character height, `size` as [width, height], orthographic `views` containing `position`, XYZ Euler `rotation` in radians and `scale`, and `regions` containing `name`, exact garment mesh `owner`, two `bones`, normalized `span` and height-relative `radius`. Record how the region corresponds to the source. A matched ray compares the first body and target-garment surfaces and excludes pixels already covered by another garment. Track body-first and missing-garment rays separately. Missing-garment rays can be real gaps or an unsuitable coverage region. Inspect them against the source. The asset and request hashes bind the receipt.

An agent may diagnose likely causes and select a supported local repair. Use detected points to constrain edits to the garment and its verified owner. Preserve underlying body geometry, animation, accessories and protected silhouettes. Remeasure the new export with the same request, keeping even frames untouched during repair for the comparison's holdout check. Compare visible body as the sum of body-first and missing-garment rays. An increase in that sum or in missing-garment rays within any single view, frame, and region retains the predecessor. Use the returned frame locations for the next bounded repair. Do not accept the complete asset until source overlays, full motion checks and the creator decision pass. Keep partial improvements at `needs_review`.
