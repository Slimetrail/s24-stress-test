# Load multiplier (budget-scene.html)

Lets the budget scene run above or below the full provisional budget, so the spec can be found by raising the load until 60 fps fails over 20 minutes, then setting the spec just under that point. **Nothing here is tested on the phone.**

## How to set it
- URL: `?load=1.5`. Any value from 0.25 to 4 is accepted, rounded to 0.01; values outside that range are clamped. The raw URL value is recorded.
- Start screen: chips for 0.25x, 0.5x, 0.75x, 1x, 1.25x, 1.5x, 2x, 2.5x, 3x and 4x. A URL value that isn't one of the steps shows as an extra chip.
- The multiplier is applied when the run starts and stays fixed for the run.
- A future controller can still change the `QUALITY` fields directly.

## What it scales

| Item | 1x | At multiplier m | Notes |
|---|---|---|---|
| Camera draw calls | 5,000 | round(5,000 × m) | |
| Camera triangles | 4,000,000 | 4,000,000 × m, rounded to an even number | Every mesh has an even triangle count. The planner hits the target exactly. |
| Particles | 200,000 | round(200,000 × m) | |
| Lights | 16 | round(16 × m), at least 1, then capped | See the light cap below. |
| Blob shadows | one per character | still one per character | The character count follows the triangle plan. |
| Shadow maps | set by the shadow tier | **not scaled** | Map count and size follow `QUALITY.shadowTier` only, so the two settings never fight. Shadow-pass triangles still grow, because the shadow pass draws the scaled characters. |
| Particle-quad and shadow triangles | reported separately | grow with the scene | These stay outside the camera-pass triangle budget, as before. |

**Light cap:** `min(128, floor((MAX_FRAGMENT_UNIFORM_VECTORS − 32) / 2))`. Each light uses two vec4 uniforms, and 32 vec4 slots are kept free for the shader's other uniforms.
- The WebGL2 minimum of 224 vectors gives a cap of 96, so 4x (64 lights) fits on any compliant device.
- A capped run records `lights_requested`, `lights_cap` and `lights_capped: true` in the export, and logs a `load` event.
- Light brightness already scales as 1.8/√n, so more lights doesn't white out the image.

## Extra per-pixel shading (separate setting, `?pix=`)
- Chips for 1x, 1.5x, 2x, 3x and 4x; any URL value from 1 to 4 is accepted.
- At **1x nothing is added**, and the shaders are byte-for-byte the same as before.
- Above 1x, each lit camera-pass fragment runs (pix − 1) × lights extra point-light evaluations. They are added at a 1e-6 weight, so they are invisible, and they are offset per repeat so the compiler can't merge them.
- Ground, characters and props get the extra work. Particles, blobs and shadow passes don't.
- It is kept separate from the load multiplier because per-pixel cost has been the limit in long-session. That lets a run raise pixel cost without also raising geometry, or the reverse.
- The export records `pixel_extra_light_evals_per_fragment`.
- Note that lights scale with the load multiplier too, which already raises per-pixel cost along with it.

## Where it is recorded
- **Export JSON:** `info.load` and `budget.load` hold the multiplier, source, URL value, range, steps, 1x base, targets, light cap fields and pixel-cost fields. The per-frame counts and `budget.check` are measured as before.
- **Screen:** the start-screen note shows the scaled numbers, and the run overlay shows a `load` line.
- **Summaries:** the results table has a "Load multiplier" row, and the text summary has a `Load:` line next to `Budget counted:`.
- **Budget check:** the per-frame "frames matching" check compares the measured counts against the multiplied `QUALITY` values.

## Verified headless (Chrome + SwiftShader; counts only, frame times mean nothing for the phone)
- **1x matches the previous page:** at 1080×2340, the last frame's counters were identical to f9892d1. That covers draws, every triangle category, lights, shadow passes and sizes, particles and blobs.
- **Export structure:** nothing was removed; only `info.load` and `budget.load` were added.
- **Every multiplier counted exactly the multiplied targets on all frames:** 0.25x, 0.5x, 2x, 4x, and 1.5x with pix 2.5 at tier 1.
- **No JS errors** in any run.
