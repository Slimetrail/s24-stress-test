# Auto-tune (budget-scene.html)

Finds, on its own, the highest load the phone holds at 60 fps, then proves it by holding that one level for 20 minutes straight. **Nothing here is tested on the phone yet.** The page logic was checked on the box with a simulated frame-time model only (see "Verified" below).

## Turning it on
- URL: `?auto=1`. Without it the page behaves exactly as before; plain `?load=` runs are untouched and their export has no `auto` field.
- Starts at **0.35x** unless `?load=` gives another usable value (`?auto=1&load=2` starts at 2x). Everything is clamped to the existing 0.25 to 4 range (`load=9` starts at 4, `load=0.1` at 0.25, `load=abc` is ignored and falls back to 0.35).
- `?pix=` and `?tier=` still work and stay fixed for the run. The shadow tier is never changed by auto-tune.
- A time cap protects the run: 4 hours by default (`?minutes=` changes it). If the cap is hit before any level has held 20 minutes, the result is **not valid**.

## Parameters (normal run)
| What | Value |
|---|---|
| Grading window | 60 s |
| Window passes ("held 60 fps") | window **1% low is 58 fps or higher** (1% low = mean of the worst 1% of frame times, at least one frame, shown as fps) |
| First step | 10% |
| Step rule | **multiplicative**: pass: load x (1 + step); fail: load / (1 + step). An up then a down at the same step returns to exactly the same load |
| Step halving | halves every time the direction reverses, minimum 2.5% |
| Settle | step is 2.5% and the last 3 windows (180 s) stay within one 2.5% step of each other (see below) |
| Hold | 20 minutes at ONE level, still graded every 60 s |
| Light cap | unchanged: min(128, (MAX_FRAGMENT_UNIFORM_VECTORS - 32) / 2); the multiplier is converted with the same `loadTargets()` as before |

### The tuning phase
1. Grade the window. Pass: step up. Fail: step down. If the direction changed from the last window, halve the step first (10, 5, 2.5, 2.5 ...).
2. A step that would leave 0.25 to 4 changes nothing, is logged as "clamped", and counts as a reversal so the step still shrinks and the run can finish.

### Settled (interpretation of the order)
The order said "step at 2.5% and the load has not changed for 3 minutes". Taken literally that cannot happen, because every window either steps up or steps down. So the page reads it as: the step is at the 2.5% minimum **and** the load has stopped moving, meaning the last 3 windows all sit within one 2.5% step of each other (the load is bouncing between one passing level and the one above it). The **settled level is the highest level that passed** among those windows. The settle time and level are recorded, then the hold starts at that level. A load that is still climbing or falling more than one step across 3 windows is not settled.

### The hold phase
- The page moves to the settled level (a rebuild) and keeps grading 60 s windows. A pass changes nothing. It never steps up.
- **If a window fails**, the page backs off one 2.5% step, logs a **hold restart** (time since start, window average fps, window 1% low, old and new level), and the 20-minute clock **starts again at the new level**.
- The result counts only when **one level has held 20 minutes straight**: 20 passing windows with no restart. That level is the **final held level**.
- Hidden page or lost WebGL context during the hold discards the window and restarts the hold clock at the same level. It is counted separately as an interruption, not as a restart.
- If the run is stopped early, hits the time cap, or fails even at 0.25x, the result is marked **not valid** and no held level is reported (the export still shows the log and the level it was on).

## Frames around a load change are not graded
A load change makes the next frame rebuild the draw plan, buffers and shaders (lights change the shader program). That frame and the following 3 frames are dropped, and the window clock starts after them, so the rebuild cost never reaches a grade. The counts check still runs on those frames.

## Live indicator and outputs
- **On screen:** a line under the run overlay: phase (TUNING / SETTLED / HOLDING / DONE), current load, step %, window progress, hold clock, settled level, restarts. The "Remaining" figure shows the hold time left while holding.
- **Summary table:** auto-tune result (valid or not valid), final held level, hold restarts, total run time, first settled level, adjustment count, and an adjustment log table.
- **Text summary:** the same, with every adjustment as a line.
- **JSON export:** a top-level `auto` object (only present in auto runs):
  - `params`: window, rules, steps, settle and hold times
  - `result`: `valid`, `status`, `why`, `final_held_level` (null if not valid), `hold_restarts`, `total_run_s`, `hold_completed_at_s`, `first_settled_level`, `first_settled_at_s`
  - `settled`: level, time, the band of the last 3 windows
  - `adjustments`: every load change with `t_s`, `old_load`, `new_load`, `window_avg_fps`, `window_1pct_low_fps`, `kind`, `reason`, `step_pct`, `targets`
  - `hold_restart_log`, `hold_attempts` (every hold start, end, length and outcome), `hold_interruptions`
  - `windows`: every graded window (level, avg, 1% low, pass, action)
- `info.load` still shows the starting load; the live load is in `auto.current_level`.

## Test hook (not for phone runs)
`?auto=1&autotest=1` shortens the times and replaces real frame times with a model whose fps falls once the load passes a ceiling. It needs **both** parameters, marks the export `test_mode`, and writes "SIMULATED" in the result row, so it cannot be mistaken for a real run. Parameters: `ceil=1.3` (ceiling), `aw=2` (window s), `asettle=6`, `ahold=20`, `askip=1` (frames dropped after a change), `thr=6:1.27,30:1.24` (seconds into the hold: new ceiling). Without `?auto=1`, `?autotest=1` does nothing.

## What only the S24 Ultra can answer
Real thermal timing (heat lags by minutes, so 60 s windows may be too short and the level may drift down in the hold), real 1% low behaviour at 60 s, battery use, and whether the 4-frame rebuild skip is enough on the phone's driver.
