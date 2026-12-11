# Shadow sharpness tiers (S24 automatic quality step-down, step 2)

Implemented in `budget-scene.html` through the quality-state hook (`QUALITY.shadowTier`). **Spec and data only: there is no automatic controller.** The tier is forced from the start screen, `?tier=N`, or the `?debug=1` buttons. Everything here is provisional until the phone has been tested.

Drop order (Art): particles, then **shadow sharpness (this file)**, then far detail (Landscape tiers), then the protected list.

## Tier table

| Tier | Name | Shadow maps | Resolution | Range (half-extent) | Filter softness | Cascades | Blob shadow (every character) |
|---|---|---|---|---|---|---|---|
| 0 | Full (= provisional budget) | 2 (key light 0 and 1) | 2048×2048 each | ±24 m | PCF 3×3 (9 taps), tap spacing 1 texel = about 2.3 cm | none | faint (strength 0.18, scale 1.4) |
| 1 | Reduced | 1 (key light 0) | 2048×2048 | ±24 m | PCF 3×3, spacing 1 texel = about 2.3 cm | none | medium (0.32, 1.6) |
| 2 | Soft | 1 (key light 0) | 1024×1024 | ±24 m | PCF 3×3, spacing 2 texels = about 9.4 cm (4× wider, soft edge) | none | strong (0.55, 1.9) |

Notes:
- No cascades at any tier: the scene is one bounded arena, so a single shadow volume is enough. Add cascades only if a project has a long view distance (that would be a new order).
- The unshadowed key light stays lit; only its shadow term is lost, so brightness stays the same and the blob carries the grounding.
- Cost steps: shadow passes 2 → 1 → 1, shadow-map texels 8.4 M → 4.2 M → 1.05 M per frame.
- **Range is held at ±24 m in all three tiers on purpose.** Art lists "range" on the drop-first list, but also says far objects keep real-time shadows until Landscape Tier 1. A smaller range would silently remove far-object shadows early. If Art wants a range drop inside the shadow tiers, it needs a different Tier 2 number and Art's sign-off.
- Calm mode is a separate switch; shadow tiers neither read nor write it.

## How each Art floor is held

1. **Nothing floats:** every character always gets an instanced blob-shadow quad on the ground, at every tier, including during a cross-fade. The blob is drawn inside the 5,000-draw / 4M-triangle budget (1 draw, 2 triangles per character). The page counts `blob_instances` and `character_instances` every frame and flags a mismatch; they matched on every frame measured. Blob strength rises as real shadows fade out, so the grounding contrast stays about the same.
2. **Far objects keep real-time shadows until Landscape Tier 1:** the shadow tiers never change range, so no object loses its shadow here. Handoff: Landscape Tier 1 (separate, not triggered by us) is the point where far objects lose the real-time shadow and get baked contact shade. In practice the controller should only move to Landscape Tier 1 after shadow Tier 2 has been tried and held; a project with no far-detail tier must keep Tier 2 as its shadow floor.
3. **Resolution and range on the drop-first list:** resolution drops (2048 → 1024) and map count drops (2 → 1). Range is the one item deliberately not dropped (see above).

## Switching rules (design; the controller comes later)

- Drop one tier at a time, fast. Step back up one tier at a time, slowly, after a cool-down.
- Cross-fade each switch over 0.5 s (`fadeMs: 500`, implemented). During a fade both tiers' maps are rendered and their shadow terms are blended, then the unused map is skipped. Textures are created lazily and kept, so a switch causes no allocation after the first use.
- Calm mode is on its own switch.

### Proposed numbers (data only; in `QUALITY.switching`, not read by any logic except `fadeMs`)

| Parameter | Proposed value |
|---|---|
| Sample length | 5 s (same as the logger) |
| Drop trigger (any one) | `fps_avg` below 80% of target (48 fps at 60), immediately; or two samples in a row below 92% (55 fps); or two samples in a row with `fps_1pct_low` below 50% of target (30 fps) |
| Tiers per drop | 1 |
| Cool-down between any two switches | 10 s |
| Cool-down after a drop before any step-up | 60 s |
| Cool-down between step-ups | 90 s |
| Step-up trigger | 12 consecutive samples (60 s) with `fps_avg` at least 98% of target and `fps_1pct_low` at least 75% of target |
| Back-off | if a drop happens within 30 s of a step-up, hold the lower tier 180 s, then 360 s, then 720 s (cap) |
| Cross-fade | 0.5 s |

Caution: vsync caps FPS at the target, so spare headroom is invisible at the lower tier. A step-up is a timed probe with back-off, not a headroom measurement. Thermal throttling is slow, so the step-up numbers are the least certain and need phone data.

## Measured (headless only, Chrome + SwiftShader software renderer, 1080×2340 buffer, full budget scene, about 102 s per tier)

Frame times are CPU software-rendering times on a shared box. **They say nothing about the phone, and the spread between tiers is within noise.** The counted passes and sizes are the real proof that each tier is applied.

| Tier | Frames timed | Median ms | p95 ms | p99 ms | Counted shadow passes | Counted pass sizes | Shadow-map textures allocated | Blob instances = characters | Draws / camera tris |
|---|---|---|---|---|---|---|---|---|---|
| 0 | 24 | 4350 | 8233 | 8666 | 2 | 2048×2048, 2048×2048 | 2 × 2048² | 199 = 199 | 5,000 / 4,000,000 |
| 1 | 21 | 5217 | 8083 | 9666 | 1 | 2048×2048 | 1 × 2048² | 199 = 199 | 5,000 / 4,000,000 |
| 2 | 26 | 4217 | 7850 | 8150 | 1 | 1024×1024 | 1 × 1024² | 199 = 199 | 5,000 / 4,000,000 |

Also measured: frames matching all budget numbers 25/25, 22/22, 27/27. Cross-fade test (reduced scene, small buffer): each switch lasted about 0.24 to 0.65 s of wall time (frame-quantised, frames took about 0.2 s), passes during a fade were the union (2 → 1+2, 1 → 2, 1+1 → 3) and returned to the steady-state count afterwards; the blob and shadow weights reached the target values.

## Not checked

- Anything on the real S24: frame times, heat, throttling, battery, whether the 0.5 s fade looks smooth, and whether the blob looks natural on real art.
- Whether the proposed drop and step-up numbers suit the phone (paper numbers).
- The automatic controller (not built, by order).
- Visual quality of the shadows with real project art; the test scene uses primitive shapes.
- Context-loss recovery with shadow tiers active (the shadow textures are rebuilt through `initResources`, but this was not tested after a loss).
