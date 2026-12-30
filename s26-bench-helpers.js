/*!
 * s26-bench-helpers.js -- S26 Ultra All-in-One Benchmark helpers
 * Designed and created by SlimeTrail Productions
 * Standalone UMD-style helper: sets window.S26BenchHelpers (and module.exports in Node).
 */
(function (root) {
  'use strict';

  const LIGHT_HARD_CAP = 512;
  const LOAD_MIN = 0.05;
  const LOAD_MAX = 8.0;

  const BASE_BUDGET = {
    draws: 5000,
    tris: 4000000,
    lights: 16,
    particles: 200000
  };

  const SWEEP_BASE = {
    draws: 300,
    tris: 300000,
    lights: 2,
    particles: 10000,
    layers: 0,
    chars: 0,
    texLoad: 0
  };

  // Raised S26 Ultra isolated sweep ladders (3x-5x above S24 caps)
  const S26_SWEEPS = [
    {
      axis: 'draws',
      unit: 'camera draw calls',
      s24_top: 20661,
      steps: [1000, 1600, 2560, 4096, 6554, 10486, 16777, 26844, 42950, 68719, 100000]
    },
    {
      axis: 'tris',
      unit: 'camera triangles',
      s24_top: 19221678,
      steps: [500000, 850000, 1445000, 2456500, 4176050, 7099286, 12068786, 20516936, 34878790, 59293944, 100000000]
    },
    {
      axis: 'lights',
      unit: 'point lights (WebGL2 RGBA32F light texture, no fragment uniform limit)',
      s24_top: 128,
      steps: [1, 2, 4, 8, 16, 32, 64, 128, 256, 384, 512]
    },
    {
      axis: 'layers',
      unit: 'see-through layers (smoke/water/glass/foliage mix)',
      s24_top: 81,
      steps: [2, 4, 8, 14, 24, 40, 68, 115, 195, 320]
    },
    {
      axis: 'particles',
      unit: 'additive particles',
      s24_top: 3435974,
      steps: [50000, 90000, 162000, 291600, 524880, 944784, 1700612, 3061100, 5509980, 10000000]
    }
  ];

  // Light-load menu / card-game-level scene targets for Phase 3
  const LIGHT_SCENE_TARGETS = {
    draws: 24,
    tris: 1200,
    lights: 1,
    particles: 200,
    layers: 0,
    chars: 0,
    texLoad: 0,
    shadowTier: 2,
    gameLogicBodies: 50
  };

  function rn(x, k) {
    if (x == null || !isFinite(x)) return null;
    const f = k || 10;
    return Math.round(x * f) / f;
  }

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
    return sorted[idx];
  }

  function frameStats(deltas, targetHz) {
    if (!deltas || deltas.length < 3) return null;
    const hz = targetHz && targetHz > 0 ? targetHz : 60;
    const targetMs = 1000 / hz;
    const n = deltas.length;
    let sum = 0;
    let offCadence = 0;
    const tol = targetMs * 0.25;
    for (let i = 0; i < n; i++) {
      const d = deltas[i];
      sum += d;
      if (Math.abs(d - targetMs) > tol) offCadence++;
    }
    const meanMs = sum / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const diff = deltas[i] - meanMs;
      varSum += diff * diff;
    }
    const stddevMs = Math.sqrt(varSum / n);

    const sorted = deltas.slice().sort(function (a, b) { return a - b; });
    const k1 = Math.max(1, Math.ceil(n * 0.01));
    let worstSum = 0;
    for (let i = n - k1; i < n; i++) worstSum += sorted[i];
    const low1PctFps = 1000 / (worstSum / k1);
    const p50 = percentile(sorted, 0.50);
    const p95 = percentile(sorted, 0.95);
    const p99 = percentile(sorted, 0.99);
    const worst = sorted[n - 1];

    return {
      n: n,
      target_hz: hz,
      avg: 1000 / meanMs,
      low: low1PctFps,
      avg_fps: rn(1000 / meanMs, 10),
      low_1pct_fps: rn(low1PctFps, 10),
      mean_ms: rn(meanMs, 100),
      p50_ms: rn(p50, 100),
      p95_ms: rn(p95, 100),
      p99_ms: rn(p99, 100),
      worst_ms: rn(worst, 100),
      stddev_ms: rn(stddevMs, 100),
      jitter_p99_minus_p50_ms: rn(p99 - p50, 100),
      off_cadence_pct: rn((offCadence / n) * 100, 10)
    };
  }

  function olsSlope(xs, ys) {
    const n = xs.length;
    if (n < 2) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
      sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i];
    }
    const denom = n * sxx - sx * sx;
    if (Math.abs(denom) < 1e-12) return 0;
    return (n * sxy - sx * sy) / denom;
  }

  function analyzeThermalThrottle(buckets, passLow) {
    const threshold = passLow || 58;
    const valid = (buckets || []).filter(function (b) { return b && b.avg_fps != null && b.mean_ms != null; });
    if (valid.length < 2) {
      return {
        status: 'not measured',
        reason: 'fewer than 2 hold buckets completed',
        throttle_detected: false,
        buckets_analyzed: valid.length
      };
    }

    const k = Math.max(1, Math.min(6, Math.floor(valid.length / 4) || 1));
    const first = valid.slice(0, k);
    const last = valid.slice(valid.length - k);
    const meanOf = function (arr, key) {
      return arr.reduce(function (a, x) { return a + x[key]; }, 0) / arr.length;
    };

    const firstAvgFps = meanOf(first, 'avg_fps');
    const lastAvgFps = meanOf(last, 'avg_fps');
    const firstLow = meanOf(first, 'low_1pct_fps');
    const lastLow = meanOf(last, 'low_1pct_fps');
    const firstP50 = meanOf(first, 'p50_ms');
    const lastP50 = meanOf(last, 'p50_ms');
    const firstMeanMs = meanOf(first, 'mean_ms');
    const lastMeanMs = meanOf(last, 'mean_ms');

    const fpsDropAbs = firstAvgFps - lastAvgFps;
    const fpsDropPct = firstAvgFps > 0 ? (fpsDropAbs / firstAvgFps) * 100 : 0;
    const lowDropPct = firstLow > 0 ? ((firstLow - lastLow) / firstLow) * 100 : 0;
    const frameTimeDriftMs = lastMeanMs - firstMeanMs;

    const tMin = valid.map(function (b) { return (b.t_hold_s || 0) / 60; });
    const fpsSlope = olsSlope(tMin, valid.map(function (b) { return b.avg_fps; }));
    const ftSlope = olsSlope(tMin, valid.map(function (b) { return b.mean_ms; }));

    let onsetS = null;
    for (let i = 1; i < valid.length; i++) {
      const a = valid[i - 1], b = valid[i];
      const dropA = a.avg_fps < firstAvgFps * 0.95 || a.low_1pct_fps < threshold;
      const dropB = b.avg_fps < firstAvgFps * 0.95 || b.low_1pct_fps < threshold;
      if (dropA && dropB) {
        onsetS = a.t_hold_s;
        break;
      }
    }

    const detected = fpsDropPct >= 5 || lowDropPct >= 8 || (ftSlope != null && ftSlope >= 0.15 && frameTimeDriftMs >= 0.5);
    let verdict = 'No significant thermal throttling detected across the warm hold.';
    if (detected) {
      verdict = 'Thermal-throttle signs detected: avg FPS changed ' + rn(-fpsDropPct, 10) +
        '% (' + rn(firstAvgFps, 10) + ' -> ' + rn(lastAvgFps, 10) + ' fps), frame-time drift ' +
        (frameTimeDriftMs >= 0 ? '+' : '') + rn(frameTimeDriftMs, 100) + ' ms' +
        (onsetS != null ? ', onset near ' + rn(onsetS, 10) + ' s into hold.' : '.');
    }

    return {
      status: 'measured',
      buckets_analyzed: valid.length,
      window_buckets_compared: k,
      first_window_avg_fps: rn(firstAvgFps, 10),
      last_window_avg_fps: rn(lastAvgFps, 10),
      fps_drop_abs: rn(fpsDropAbs, 10),
      fps_drop_pct: rn(fpsDropPct, 10),
      first_window_low_1pct_fps: rn(firstLow, 10),
      last_window_low_1pct_fps: rn(lastLow, 10),
      low_1pct_drop_pct: rn(lowDropPct, 10),
      first_window_p50_ms: rn(firstP50, 100),
      last_window_p50_ms: rn(lastP50, 100),
      frame_time_drift_ms: rn(frameTimeDriftMs, 100),
      fps_slope_per_min: rn(fpsSlope, 1000),
      frame_time_slope_ms_per_min: rn(ftSlope, 1000),
      onset_hold_s: onsetS != null ? rn(onsetS, 10) : null,
      throttle_detected: detected,
      verdict: verdict
    };
  }

  function computeBudgets(opts) {
    const rule =
      'HEAVY = 85% of Phase 1 60 fps full-scene ceiling (0.85x), further scaled by Phase 2 thermal-throttle ' +
      'factor (1 - fps_drop_pct/100) if Phase 2 avg FPS dropped >= 5% (floored at 0.70x of ceiling). ' +
      'Shadow tier stays Tier 0 Full (2x2048) if Phase 2 worst 1% low >= 58 fps, Tier 1 Reduced (1x2048) if >= 52 fps, ' +
      'else Tier 2 Soft (1x1024). ' +
      'LIGHT = min(15% of heavy ceiling, verified Phase 3 light-scene envelope) capped at <=150 draws, <=100,000 tris, ' +
      '<=5,000 particles, <=2 lights for locked 60/120 Hz menu and card-game scenes.';

    const ceiling = opts && opts.ceiling != null ? opts.ceiling : null;
    const ceilTargets = opts && opts.ceilingTargets ? opts.ceilingTargets : null;
    const holdSummary = opts && opts.holdSummary ? opts.holdSummary : null;
    const thermal = opts && opts.thermal ? opts.thermal : null;
    const light = opts && opts.light ? opts.light : null;

    if (ceiling == null || !ceilTargets) {
      return {
        rule: rule,
        heavy: { status: 'not measured', reason: 'Phase 1 full-scene ceiling was not reached' },
        light: { status: 'not measured', reason: 'Phase 1/3 data incomplete' }
      };
    }

    let margin = 0.85;
    let marginNote = 'Base 85% headroom margin (no thermal throttle penalty)';
    if (thermal && thermal.status === 'measured' && thermal.throttle_detected && thermal.fps_drop_pct > 0) {
      const thermalFactor = Math.max(0.70 / 0.85, 1 - thermal.fps_drop_pct / 100);
      margin = Math.max(0.70, rn(0.85 * thermalFactor, 1000));
      marginNote = '85% base margin adjusted for ' + thermal.fps_drop_pct + '% Phase 2 thermal FPS drop -> ' + Math.round(margin * 100) + '% of ceiling';
    }

    const worstHoldLow = holdSummary && holdSummary.low_1pct_min != null ? holdSummary.low_1pct_min : null;
    let heavyShadowTier = 0;
    let heavyShadowLabel = 'Tier 0 Full (2x2048)';
    if (worstHoldLow != null && worstHoldLow < 52) {
      heavyShadowTier = 2;
      heavyShadowLabel = 'Tier 2 Soft (1x1024)';
    } else if (worstHoldLow != null && worstHoldLow < 58) {
      heavyShadowTier = 1;
      heavyShadowLabel = 'Tier 1 Reduced (1x2048)';
    }

    const heavy = {
      status: 'recommended',
      ceiling_multiplier: rn(ceiling, 10000),
      recommended_multiplier: rn(ceiling * margin, 10000),
      margin_factor: rn(margin, 1000),
      margin_note: marginNote,
      draws: Math.max(100, Math.round(ceilTargets.draws * margin)),
      triangles: Math.max(10000, 2 * Math.round((ceilTargets.tris * margin) / 2)),
      particles: Math.max(1000, Math.round(ceilTargets.particles * margin)),
      lights: Math.max(1, Math.round(ceilTargets.lights * margin)),
      layers: ceilTargets.layers != null ? Math.max(0, Math.round(ceilTargets.layers * margin)) : null,
      characters: ceilTargets.chars != null ? Math.max(0, Math.round(ceilTargets.chars * margin)) : null,
      shadow_tier: heavyShadowTier,
      shadow_tier_label: heavyShadowLabel
    };

    const lightDraws = Math.min(150, Math.max(LIGHT_SCENE_TARGETS.draws, Math.round(ceilTargets.draws * 0.15)));
    const lightTris = Math.min(100000, Math.max(LIGHT_SCENE_TARGETS.tris, 2 * Math.round((ceilTargets.tris * 0.15) / 2)));
    const lightParts = Math.min(5000, Math.max(LIGHT_SCENE_TARGETS.particles, Math.round(ceilTargets.particles * 0.15)));
    const lightLights = Math.min(2, Math.max(1, Math.round(ceilTargets.lights * 0.15)));

    const lightBudget = {
      status: 'recommended',
      draws: lightDraws,
      triangles: lightTris,
      particles: lightParts,
      lights: lightLights,
      shadow_tier: 'None / Tier 2 Soft (1x1024)',
      verified_light_scene_draws: LIGHT_SCENE_TARGETS.draws,
      verified_light_scene_tris: LIGHT_SCENE_TARGETS.tris,
      verified_60hz_low_1pct_fps: light && light.pacing_60hz && light.pacing_60hz.low_1pct_fps != null ? light.pacing_60hz.low_1pct_fps : 'not measured',
      verified_120hz_low_1pct_fps: light && light.pacing_120hz && typeof light.pacing_120hz === 'object' && light.pacing_120hz.low_1pct_fps != null ? light.pacing_120hz.low_1pct_fps : 'not measured'
    };

    return {
      rule: rule,
      heavy: heavy,
      light: lightBudget
    };
  }

  function createMemoryMonitor() {
    const hasPerfMem = typeof performance !== 'undefined' && !!performance.memory;
    const hasUasm = typeof performance !== 'undefined' && typeof performance.measureUserAgentSpecificMemory === 'function';
    const coi = typeof window !== 'undefined' && window.crossOriginIsolated === true;
    const samples = [];
    let uasmResult = hasUasm
      ? (coi ? { status: 'pending', bytes: null } : { status: 'not measured', reason: 'requires crossOriginIsolated (COOP/COEP headers)' })
      : { status: 'not measured', reason: 'performance.measureUserAgentSpecificMemory not exposed by this browser' };

    function sample(tS, phase) {
      if (!hasPerfMem) return null;
      const m = performance.memory;
      const rec = {
        t_s: rn(tS, 10),
        phase: phase,
        used_mb: rn(m.usedJSHeapSize / 1048576, 100),
        total_mb: rn(m.totalJSHeapSize / 1048576, 100),
        limit_mb: rn(m.jsHeapSizeLimit / 1048576, 100)
      };
      samples.push(rec);
      return rec;
    }

    function probeUasm() {
      if (!hasUasm || !coi) return Promise.resolve(uasmResult);
      return performance.measureUserAgentSpecificMemory().then(
        function (res) {
          uasmResult = { status: 'measured', bytes: res.bytes, mb: rn(res.bytes / 1048576, 100) };
          return uasmResult;
        },
        function (err) {
          uasmResult = { status: 'not measured', reason: 'measureUserAgentSpecificMemory rejected: ' + (err && err.message ? err.message : String(err)) };
          return uasmResult;
        }
      );
    }

    function summary() {
      if (!hasPerfMem) {
        return {
          js_heap: 'not measured',
          js_heap_reason: 'performance.memory is not exposed by this browser',
          ua_specific_memory: uasmResult,
          samples: []
        };
      }
      const used = samples.map(function (s) { return s.used_mb; });
      return {
        js_heap: 'measured',
        start_used_mb: used.length ? used[0] : null,
        end_used_mb: used.length ? used[used.length - 1] : null,
        peak_used_mb: used.length ? Math.max.apply(null, used) : null,
        growth_mb: used.length >= 2 ? rn(used[used.length - 1] - used[0], 100) : 0,
        limit_mb: samples.length ? samples[0].limit_mb : null,
        sample_count: samples.length,
        ua_specific_memory: uasmResult,
        samples: samples
      };
    }

    return { sample: sample, probeUasm: probeUasm, summary: summary, hasPerfMem: hasPerfMem };
  }

  function createTouchLatencyMonitor() {
    const latencies = [];
    let attachedEl = null;
    let active = false;

    function onPointerDown(e) {
      if (!active) return;
      if (e.target && e.target.id === 'stopBtn') return;
      const evTs = typeof e.timeStamp === 'number' && isFinite(e.timeStamp) ? e.timeStamp : performance.now();
      const fallbackStart = performance.now();
      requestAnimationFrame(function (rafTs) {
        let dt = rafTs - evTs;
        if (!isFinite(dt) || dt < 0 || dt > 1000) {
          dt = performance.now() - fallbackStart;
        }
        if (isFinite(dt) && dt >= 0 && dt <= 1000) {
          latencies.push(rn(dt, 100));
        }
      });
    }

    function start(el) {
      stop();
      attachedEl = el || window;
      active = true;
      attachedEl.addEventListener('pointerdown', onPointerDown, { passive: true });
    }

    function stop() {
      active = false;
      if (attachedEl) {
        attachedEl.removeEventListener('pointerdown', onPointerDown);
        attachedEl = null;
      }
    }

    function summary() {
      if (!latencies.length) {
        return {
          status: 'not measured',
          reason: 'no pointer/touch events occurred during run (hands-off run)',
          samples: 0,
          p50_ms: 'not measured',
          p95_ms: 'not measured',
          max_ms: 'not measured',
          mean_ms: 'not measured'
        };
      }
      const s = latencies.slice().sort(function (a, b) { return a - b; });
      const mean = s.reduce(function (a, x) { return a + x; }, 0) / s.length;
      return {
        status: 'measured',
        method: 'passive pointerdown event.timeStamp to next requestAnimationFrame',
        samples: s.length,
        mean_ms: rn(mean, 100),
        p50_ms: rn(percentile(s, 0.50), 100),
        p95_ms: rn(percentile(s, 0.95), 100),
        max_ms: rn(s[s.length - 1], 100)
      };
    }

    return { start: start, stop: stop, summary: summary, count: function () { return latencies.length; } };
  }

  function detectRefreshRate(deltas, forceFake120) {
    if (forceFake120) {
      return {
        status: 'simulated (test hook ?fake120=1)',
        detected_hz: 120,
        median_interval_ms: 8.33,
        supports_120hz: true
      };
    }
    if (!deltas || deltas.length < 10) {
      return {
        status: 'not measured',
        reason: 'insufficient rAF intervals collected',
        detected_hz: null,
        supports_120hz: false
      };
    }
    const clean = deltas.filter(function (d) { return d > 2 && d < 50; }).sort(function (a, b) { return a - b; });
    if (clean.length < 5) {
      return {
        status: 'not measured',
        reason: 'rAF intervals outside valid 20-500 Hz range',
        detected_hz: null,
        supports_120hz: false
      };
    }
    const med = percentile(clean, 0.50);
    const hz = 1000 / med;
    let snapped = Math.round(hz);
    if (hz >= 105 && hz <= 135) snapped = 120;
    else if (hz >= 82 && hz <= 98) snapped = 90;
    else if (hz >= 52 && hz <= 68) snapped = 60;
    return {
      status: 'measured',
      detected_hz: snapped,
      raw_hz: rn(hz, 10),
      median_interval_ms: rn(med, 100),
      supports_120hz: hz >= 100
    };
  }


  // ---------------------------------------------------------------------------
  // v1.1.0 step scoring: settle after load changes + sustained-failure rule.
  // Shared by s26-benchmark.html (window.S26BenchHelpers) and the Node replay.
  // ---------------------------------------------------------------------------
  const SCORING = {
    version: 'v1.1.0',
    settleMs: 1500,          // discard ~1.5 s of frames after every load change
    settleMaxMs: 3000,       // keep discarding past 1.5 s only while frame times are still unstable (cap 3 s)
    stableTol: 0.20,         // a frame is "stable" if within +/-20% of the window median
    stableRun: 8,            // consecutive stable frames needed to call it stabilized
    p95FailMs: 17.5,         // sustained failure: settled p95 > 17.5 ms
    lowFailFps: 58,          // sustained failure: settled 1% low < 58 fps in two consecutive windows
    interruptMs: 500,        // any single frame > 500 ms = interruption
    maxRepeats: 3            // repeats allowed per step / bucket / sub-window before the limit is recorded
  };

  function medianOf(arr) {
    if (!arr.length) return null;
    const s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.floor(s.length / 2)];
  }

  // frames: [{ d: deltaMs, t: ms since window start (end of frame) }]
  function settleSplit(frames, settleMs) {
    const target = settleMs != null ? settleMs : SCORING.settleMs;
    const n = frames.length;
    let i = 0;
    while (i < n && frames[i].t < target) i++;
    let extended = false;
    const med = medianOf(frames.slice(i).map(function (f) { return f.d; }));
    if (med != null) {
      let run = 0, j = i, stableAt = -1;
      for (j = i; j < n; j++) {
        const ok = Math.abs(frames[j].d - med) <= SCORING.stableTol * med;
        run = ok ? run + 1 : 0;
        if (run >= SCORING.stableRun) { stableAt = j - SCORING.stableRun + 1; break; }
      }
      if (stableAt > i) {
        // still unstable right after 1.5 s: extend until stable, capped at settleMaxMs
        let k = stableAt;
        while (k > i && frames[k - 1].t >= SCORING.settleMaxMs) k--;
        if (k > i) { i = k; extended = true; }
      } else if (stableAt < 0) {
        let k = i;
        while (k < n && frames[k].t < SCORING.settleMaxMs) k++;
        if (k > i) { i = k; extended = true; }
      }
    }
    return { discarded: i, extended: extended, kept: frames.slice(i) };
  }

  function statsOf(frames, hz) {
    return frameStats(frames.map(function (f) { return f.d; }), hz || 60);
  }

  function compactStats(st) {
    if (!st) return null;
    return { frames: st.n, avg_fps: st.avg_fps, low_1pct_fps: st.low_1pct_fps, p50_ms: st.p50_ms, p95_ms: st.p95_ms, p99_ms: st.p99_ms, worst_ms: st.worst_ms };
  }

  // Score one step/window. opts: { settle: bool, settleMs, hz }
  function scoreWindow(frames, opts) {
    opts = opts || {};
    const hz = opts.hz || 60;
    const raw = statsOf(frames, hz);
    let kept = frames, discarded = 0, extended = false;
    if (opts.settle !== false) {
      const sp = settleSplit(frames, opts.settleMs);
      kept = sp.kept; discarded = sp.discarded; extended = sp.extended;
    }
    const settled = kept.length >= 3 ? statsOf(kept, hz) : null;
    const half = Math.floor(kept.length / 2);
    const w1 = half >= 3 ? statsOf(kept.slice(0, half), hz) : null;
    const w2 = kept.length - half >= 3 ? statsOf(kept.slice(half), hz) : null;
    const use = settled || raw;
    const p95Fail = !!(use && use.p95_ms > SCORING.p95FailMs);
    const lowSustained = !!(w1 && w2 && w1.low < SCORING.lowFailFps && w2.low < SCORING.lowFailFps);
    const pass = !(p95Fail || lowSustained);
    // one half failing alone (and p95 ok) = inconclusive: repeat the window in place
    const aFail = !!(w1 && (w1.low < SCORING.lowFailFps || w1.p95_ms > SCORING.p95FailMs));
    const bFail = !!(w2 && (w2.low < SCORING.lowFailFps || w2.p95_ms > SCORING.p95FailMs));
    const inconclusive = pass && (aFail !== bFail);
    const verdict = !pass ? 'fail' : (inconclusive ? 'inconclusive' : 'pass');
    const reasons = [];
    if (p95Fail) reasons.push('settled p95 ' + use.p95_ms + ' ms > ' + SCORING.p95FailMs + ' ms');
    if (lowSustained) reasons.push('settled 1% low < ' + SCORING.lowFailFps + ' fps in two consecutive windows (' + w1.low_1pct_fps + ', ' + w2.low_1pct_fps + ')');
    return {
      pass: pass,
      verdict: verdict,
      fail_reasons: reasons,
      raw: compactStats(raw),
      settled: settled ? Object.assign(compactStats(settled), {
        settle_applied: opts.settle !== false,
        settle_discarded_frames: discarded,
        settle_extended_past_1_5s: extended,
        window_a_low_1pct_fps: w1 ? w1.low_1pct_fps : null,
        window_b_low_1pct_fps: w2 ? w2.low_1pct_fps : null,
        window_a_p95_ms: w1 ? w1.p95_ms : null,
        window_b_p95_ms: w2 ? w2.p95_ms : null
      }) : { settle_applied: opts.settle !== false, settle_discarded_frames: discarded, status: 'too few frames after settle' },
      old_rule_pass: raw ? raw.low >= SCORING.lowFailFps : null
    };
  }

  // Replay of a recorded v1.0.0 step that only stored aggregates (no per-frame data).
  // p95 is insensitive to a few one-off hitches, and settled p95 can only be <= raw p95
  // when the discarded frames are the slow ones, so raw p95 <= 17.5 means settled p95 <= 17.5.
  // The two-consecutive-window 1% low test needs per-frame data; it is reported as not replayable.
  function scoreRecordedAggregate(step) {
    const oldPass = step.pass != null ? step.pass : (step.held_60 != null ? step.held_60 : null);
    const p95 = step.p95_ms;
    const interrupted = step.worst_ms != null && step.worst_ms > SCORING.interruptMs;
    const p95Fail = p95 != null && p95 > SCORING.p95FailMs;
    return {
      old_pass: oldPass,
      new_pass: interrupted ? null : !p95Fail,
      interrupted: interrupted,
      basis: interrupted
        ? 'window contains a frame > ' + SCORING.interruptMs + ' ms (worst ' + step.worst_ms + ' ms): would be discarded and repeated'
        : 'recorded p95 ' + p95 + ' ms ' + (p95Fail ? '>' : '<=') + ' ' + SCORING.p95FailMs + ' ms; per-frame data not recorded, so settle and the two-window 1% low test are not replayable frame-by-frame'
    };
  }

  // Interruption decision, shared by the page and the replay.
  // kind: 'long_frame' | 'page_hidden' | 'page_blur' | 'raf_gap'
  function decideInterruption(repeatsSoFar, maxRepeats) {
    const lim = maxRepeats != null ? maxRepeats : SCORING.maxRepeats;
    if (repeatsSoFar < lim) return { action: 'discard_and_repeat', repeat_limit_hit: false };
    return { action: 'repeat_limit_hit_scored_anyway', repeat_limit_hit: true };
  }

  function interruptionEvent(o) {
    return {
      t: o.t,
      type: 'interruption',
      interruption: o.kind,
      phase: o.phase,
      step_or_bucket: o.where,
      duration_ms: o.durationMs != null ? rn(o.durationMs, 10) : null,
      action: o.action,
      repeat_index: o.repeatIndex,
      msg: 'Interruption (' + o.kind + ') in ' + o.phase + ' ' + o.where + ': ' +
        (o.durationMs != null ? rn(o.durationMs, 10) + ' ms; ' : '') + o.action
    };
  }

  function displayLine(hz) {
    const x = hz != null ? hz : 'not measured';
    return 'Display ran at ' + x + ' Hz during the hands-off run (Samsung Adaptive may hold 60 Hz without touch input)';
  }


  // ---- v1.1.0 hold / baseline controller (pure; page and Node tests share it) ----
  const PLAN = {
    hardCapS: 4500,          // 75:00 wall-clock hard cap
    holdS: 1200,             // 20:00 continuous hold required for the baseline
    phase3S: 300,            // 5:00 light load
    lateFailS: 1140,         // a hold that fails late, around minute 19
    stepDown: 0.04,          // 4% step down after a failed hold
    bigStepDown: 0.10,       // larger safe step down if a further full re-hold could not fit
    confirmWindows: 3,       // top level must pass 3 consecutive settled windows before the hold
    bisectWithin: 1.02       // bisect until hi/lo <= 1.02
  };

  // Decide what to do when the current hold has a sustained failure.
  // st: { wallElapsedS, holdsCompleted20: number of levels that completed a full 20-min hold,
  //       stepDowns: count so far, level }
  function holdFailDecision(st, plan) {
    const P = plan || PLAN;
    const remaining = P.hardCapS - st.wallElapsedS;
    const need = P.holdS + P.phase3S;
    if (remaining >= need) {
      return { action: 'step_down_full_rehold', factor: 1 - P.stepDown, phase3: 'full', remaining_s: remaining,
        note: 'step down ' + Math.round(P.stepDown * 100) + '% and re-hold for a full 20:00 (fits with Phase 3)' };
    }
    if (remaining >= P.holdS) {
      return { action: 'step_down_full_rehold_shorten_phase3', factor: 1 - P.stepDown, phase3: 'shortened', remaining_s: remaining,
        note: 'step down ' + Math.round(P.stepDown * 100) + '% and re-hold for a full 20:00; Phase 3 shortened to fit the 75 min cap' };
    }
    return { action: 'no_full_rehold_fits', factor: 1 - P.bigStepDown, phase3: 'shortened', remaining_s: remaining,
      note: 'a full 20:00 re-hold no longer fits before the 75 min cap even with Phase 3 skipped; baseline falls back to the last level that completed a full 20:00 hold, or is reported as not established' };
  }

  function worstCasePlan(phase1S, plan) {
    const P = plan || PLAN;
    const one = phase1S + P.lateFailS + P.holdS + P.phase3S;
    const two = phase1S + 2 * P.lateFailS + P.holdS + P.phase3S;
    return { phase1_s: phase1S, one_late_fail_total_s: one, two_late_fails_total_s: two, cap_s: P.hardCapS,
      one_late_fail_fits: one <= P.hardCapS, two_late_fails_fit: two <= P.hardCapS };
  }

  const api = {
    LIGHT_HARD_CAP: LIGHT_HARD_CAP,
    LOAD_MIN: LOAD_MIN,
    LOAD_MAX: LOAD_MAX,
    BASE_BUDGET: BASE_BUDGET,
    SWEEP_BASE: SWEEP_BASE,
    S26_SWEEPS: S26_SWEEPS,
    LIGHT_SCENE_TARGETS: LIGHT_SCENE_TARGETS,
    rn: rn,
    percentile: percentile,
    frameStats: frameStats,
    olsSlope: olsSlope,
    analyzeThermalThrottle: analyzeThermalThrottle,
    computeBudgets: computeBudgets,
    createMemoryMonitor: createMemoryMonitor,
    createTouchLatencyMonitor: createTouchLatencyMonitor,
    detectRefreshRate: detectRefreshRate,
    SCORING: SCORING,
    settleSplit: settleSplit,
    scoreWindow: scoreWindow,
    scoreRecordedAggregate: scoreRecordedAggregate,
    decideInterruption: decideInterruption,
    interruptionEvent: interruptionEvent,
    displayLine: displayLine,
    PLAN: PLAN,
    holdFailDecision: holdFailDecision,
    worstCasePlan: worstCasePlan
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.S26BenchHelpers = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
