/*!
 * s26-true-test.js — S26 Ultra True Performance-Ceiling Test
 * Spec: /workspace/games/s26-true-test/DESIGN.md (sha256 335824341b0c7c3cf39c16303ce887e5e08626175891c010d4a96f2308a75eee)
 * Credits: Designed and created by SlimeTrail Productions
 */
(function () {
  'use strict';

  const qs = new URLSearchParams(location.search);
  const QUICK_MODE = qs.get('quick') === '1';
  const FAKE_120 = QUICK_MODE && qs.get('fake120') === '1';
  const SIM_FAIL_AFTER = QUICK_MODE && qs.has('simfail') ? Number(qs.get('simfail')) : null;
  // Quick-mode-only hold hooks (ignored unless ?quick=1):
  //   holdinvalid=N  -> the first N hold attempts are reported invalid (external interruption)
  //   holdfail=N     -> the first N valid hold attempts are reported as performance fails
  const HOOK_HOLD_INVALID = QUICK_MODE && qs.has('holdinvalid') ? Number(qs.get('holdinvalid')) : 0;
  const HOOK_HOLD_FAIL = QUICK_MODE && qs.has('holdfail') ? Number(qs.get('holdfail')) : 0;
  const TEST_MODE = QUICK_MODE;
  // Quick-mode-only box hooks:
  //   forcefail=<axis>  -> every rung of that axis is scored as a fail, so its fine-grid bisection runs
  //   passloops=1       -> every scored loop is scored as a T60 pass (SwiftShader hitches otherwise fail loops),
  //                        except holds forced to fail by holdfail=N
  const FORCE_FAIL_AXIS = QUICK_MODE ? (qs.get('forcefail') || null) : null;
  const PASS_LOOPS = QUICK_MODE && qs.get('passloops') === '1';
  // Quick-mode-only test hook: sittingms=N shortens the sitting auto-pause limit to N ms.
  const SITTING_TEST_MS = QUICK_MODE && qs.has('sittingms') ? Number(qs.get('sittingms')) : null;
  // Quick-mode-only test hook: downcap=N raises the quick down-ladder and refine caps.
  const DOWNCAP_TEST = QUICK_MODE && qs.has('downcap') ? Number(qs.get('downcap')) : null;
  // Quick-mode-only test hook: searchms=N raises the quick active search time limit to N ms.
  const SEARCH_TEST_MS = QUICK_MODE && qs.has('searchms') ? Number(qs.get('searchms')) : null;
  const QUICK_SEARCH_ACTIVE_CAP_MS = 60000;
  const FULL_SEARCH_ACTIVE_CAP_MS = 75 * 60 * 1000;
  const QUICK_STEP_CAP = FORCE_FAIL_AXIS ? 14 : 3;
  // Quick-only: bridgetimeout=1 forces the bridge loop to time out.
  const FORCE_BRIDGE_TIMEOUT = QUICK_MODE && qs.get('bridgetimeout') === '1';
  // Quick-only framebuffer guard hooks (ignored unless ?quick=1):
  //   forcemaxsize=N       -> lower renderbuffer, texture and viewport limits to N;
  //                           use the full-mode requested size (css × DPR × res) to exercise the cap
  //   forcemaxsamples=N    -> lower MAX_SAMPLES to N and exercise MSAA even in quick mode
  //   forceincompletefbo=1 -> report the main MSAA FBO incomplete; also accepts main, resolve,
  //                           shadow, bloom0, bloom1, probe or post
  const quickLimit = (name, min) => {
    if (!QUICK_MODE || !qs.has(name)) return null;
    const v = Number(qs.get(name));
    return Number.isInteger(v) && v >= min ? v : null;
  };
  const FORCE_MAX_SIZE = quickLimit('forcemaxsize', 1);
  const FORCE_MAX_SAMPLES = quickLimit('forcemaxsamples', 0);
  const FORCE_INCOMPLETE_FBO = QUICK_MODE && qs.get('forceincompletefbo') && qs.get('forceincompletefbo') !== '0'
    ? (qs.get('forceincompletefbo') === '1' ? 'main' : qs.get('forceincompletefbo')) : null;

  // ==========================================================================
  // CENTRALIZED CONFIG BLOCK (all thresholds & constants in one place)
  // ==========================================================================
  const CONFIG = {
    BUILD_ID: 's26-true-test-v0.9.15',
    SPEC_SHA256: '335824341b0c7c3cf39c16303ce887e5e08626175891c010d4a96f2308a75eee',
    CREDITS: 'Designed and created by SlimeTrail Productions',
    BRIDGE_PRESET_HASH: 'a9aefc18fc714399',
    BRIDGE_MIN_INTERVALS: 120,
    BRIDGE_TIMEOUT_MS: 30000,
    KEEP120: 'off', // Fixed off per Section 4; logged in every run & sitting, checked on resume

    // Floor: S26 Max Graphics Preset (M-315946)
    PRESET: {
      res: 0.855,
      msaa: 2,
      tex: 2048,
      aniso: 8,
      shadows: 2048,
      pcf: 16,
      pbr: 2,
      bloom: 2,
      ssao: 1,
      dof: 1,
      ssr: 1,
      fog: 1,
      hdr: 1,
      lights: 161,
      chars: 6,
      draws: 1325,
      tris: 966079,
      particles: 16175,
      bodies: 646,
      contentMul: 1.0
    },

    // S24 0.35x baseline (q = 0 for downward T120 search & Low menu entry)
    LOW_S24_035X: {
      res: 0.55,
      msaa: 2,
      tex: 1024,
      aniso: 4,
      shadows: 1024,
      pcf: 8,
      pbr: 1,
      bloom: 1,
      ssao: 0,
      dof: 0,
      ssr: 0,
      fog: 0,
      hdr: 0,
      lights: 32,
      chars: 2,
      draws: 464,
      tris: 338128,
      particles: 5661,
      bodies: 226,
      contentMul: 0.35
    },

    // Section 2 Pass Thresholds
    THRESHOLDS: {
      T60:  { name: 'T60',  targetHz: 60,  avg: 59.5,  low1: 58.0,  p95Ms: 17.5, missedMs: 25.0 },
      T120: { name: 'T120', targetHz: 120, avg: 119.0, low1: 116.0, p95Ms: 8.8,  missedMs: 12.5 }
    },

    // Section 4 Refresh Classification
    REFRESH: {
      hz120: { minMs: 7.83, maxMs: 8.83, minShare: 0.80 },
      hz60:  { minMs: 15.7, maxMs: 17.7, minShare: 0.80 },
      maxRetriesPerCheck: 2,          // 3 checks total (1 + 2 retries)
      maxUnknownEventsPerSitting: 4,  // 4th unknown-reading event pauses immediately
      maxDisplayChangesPerSitting: 3  // 3rd display change pauses for manual resume
    },

    // Section 2, 3, 4, 5, 7 Timing (shortened ONLY when ?quick=1, flagged test_mode: true)
    TIMING: {
      loopDurationMs:     QUICK_MODE ? 900   : 20000,
      settleMinMs:        QUICK_MODE ? 150   : 2000,
      settleMaxMs:        QUICK_MODE ? 400   : 5000,
      settleStableFrames: QUICK_MODE ? 5     : 30,
      settleTol:          0.20,
      preflightMs:        QUICK_MODE ? 400   : 10000,
      refCheckMs:         QUICK_MODE ? 180   : 1000,
      refRetryWaitMs:     QUICK_MODE ? 120   : 2000,
      searchActiveCapMs:  QUICK_MODE ? ((SEARCH_TEST_MS !== null && !Number.isNaN(SEARCH_TEST_MS)) ? Math.min(FULL_SEARCH_ACTIVE_CAP_MS, Math.max(QUICK_SEARCH_ACTIVE_CAP_MS, SEARCH_TEST_MS)) : QUICK_SEARCH_ACTIVE_CAP_MS) : FULL_SEARCH_ACTIVE_CAP_MS,
      sittingAutoPauseMs: (SITTING_TEST_MS && SITTING_TEST_MS > 0) ? SITTING_TEST_MS : (QUICK_MODE ? 180000 : 25 * 60 * 1000), // quick: wall clock includes the slow SwiftShader bridge
      cooldownMinMs:      QUICK_MODE ? 3000  : 15 * 60 * 1000,  // quick mode: seconds, test hook only
      cooldownMaxMs:      QUICK_MODE ? 6000  : 30 * 60 * 1000,
      probeIntervalMs:    QUICK_MODE ? 2500  : 60000,
      probePhaseSec:      QUICK_MODE ? 0.45  : 10.0,
      probeTargetMs:      6.0,
      probeCalibCount:    QUICK_MODE ? 3     : 20,
      probeWindowSize:    5,
      probeMinThreshPct:  0.08,
      holdBlocks:         QUICK_MODE ? 2     : 20,   // 20 blocks * 3 scenes * 20 s = 1200 s
      holdDriftBlockLoops:QUICK_MODE ? 1     : 5,    // 5 loops of same scene = 5 min block (each block = 1 min)
      holdDriftDeltaPct:  1.0,                       // >= 1.0 percentage point increase
      holdDriftAbsPct:    0.5,                       // AND > 0.5% absolute
      bridgeLoops:        QUICK_MODE ? 1     : 3,    // 3 loops = 60 s
      ctxRestoreTimeoutMs:10000,
      ctxExtWindowMs:     2000,
      selfFreezeMs:       500,
      maxInterruptsPerRung: 3,
      maxRetestsPerScenePerRung: 1,
      confirmMaxStepDowns: 2,
      maxAutoRestartsPerTarget: 1,
      downwardQMinStep:   0.02,
      batteryMinPct:      80
    },

    // Section 1 Scenes (fixed keyframes & PRNG seeds)
    SCENES: {
      A: { id: 'A', name: 'Torch-lit corridor', seed: 0xA5A5, overdrawTarget: 3, streamLabel: 'corridor_tex', streamBytesPerLoop: 2 * 1024 * 1024 },
      B: { id: 'B', name: 'Open area with fog', seed: 0xB0B0, overdrawTarget: 2, streamLabel: 'valley_chunks', streamBytesPerLoop: 8 * 1024 * 1024 },
      C: { id: 'C', name: 'Combat moment',      seed: 0xC3C3, overdrawTarget: 6, streamLabel: 'fx_atlases',   streamBytesPerLoop: 4 * 1024 * 1024 },
      BRIDGE: { id: 'BRIDGE', name: 'v1.1.1 Preset Bridge (a9aefc18fc714399)', seed: 0x1110, overdrawTarget: 2, streamLabel: 'bridge', streamBytesPerLoop: 0 }
    },
    SCENE_ROTATIONS: [['A', 'B', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B']],

    // Section 3 Axis Ladder (exact table order; climbed round-robin per Addendum M-128707)
    LADDER: [
      {
        id: 'content',
        label: 'Content & CPU',
        extendable: true,
        coarse: [1.1, 1.2, 1.35, 1.5], // then x1.25 per rung with no top
        extendFactor: 1.25,
        fineStep: 0.025,
        baseVal: 1.0
      },
      {
        id: 'res',
        label: 'Resolution scale',
        extendable: false,
        coarse: [0.90, 0.95, 1.00],
        fineStep: 0.0125,
        baseVal: 0.855
      },
      {
        id: 'shadows',
        label: 'Shadows',
        extendable: false,
        coarse: [
          { shadows: 2560, pcf: 16 },
          { shadows: 3072, pcf: 16 },
          { shadows: 3584, pcf: 16 },
          { shadows: 4096, pcf: 16 },
          { shadows: 4096, pcf: 25 }
        ],
        fineStep: 512,
        baseVal: { shadows: 2048, pcf: 16 }
      },
      {
        id: 'lights',
        label: 'Lights',
        extendable: false,
        coarse: [192, 224, 256, 320, 384, 448, 512],
        fineStep: 8,
        baseVal: 161
      },
      {
        id: 'effects',
        label: 'Effects (discrete)',
        extendable: false,
        coarse: [
          { key: 'pbr',   val: 3, label: 'PBR 3' },
          { key: 'bloom', val: 3, label: 'Bloom 3' },
          { key: 'ssao',  val: 2, label: 'SSAO 2' },
          { key: 'ssao',  val: 3, label: 'SSAO 3' },
          { key: 'ssr',   val: 2, label: 'SSR 2' },
          { key: 'ssr',   val: 3, label: 'SSR 3' },
          { key: 'fog',   val: 2, label: 'Fog 2' },
          { key: 'fog',   val: 3, label: 'Fog 3' },
          { key: 'dof',   val: 2, label: 'DOF 2' },
          { key: 'hdr',   val: 2, label: 'HDR 2' }
        ],
        fineStep: null,
        baseVal: -1
      },
      {
        id: 'particles',
        label: 'Particles',
        extendable: false,
        coarse: [24000, 32000, 48000, 64000, 96000, 128000],
        fineStep: 4000,
        baseVal: 16175
      }
    ],

    // B2 Two-way search downward ladder (separate from CONFIG.LADDER so preset_hash stays exact)
    DOWN_LADDER: [
      { id: 'content',   label: 'Content & CPU',      steps: [0.85, 0.70, 0.55, 0.35], baseVal: 1.0 },
      { id: 'res',       label: 'Resolution scale',   steps: [0.80, 0.75, 0.70, 0.65, 0.55], baseVal: 0.855 },
      { id: 'shadows',   label: 'Shadows',            steps: [{ shadows: 1536, pcf: 16 }, { shadows: 1024, pcf: 16 }, { shadows: 1024, pcf: 8 }], baseVal: { shadows: 2048, pcf: 16 } },
      { id: 'lights',    label: 'Lights',             steps: [128, 96, 64, 32], baseVal: 161 },
      { id: 'effects',   label: 'Effects (discrete)', steps: [
        { key: 'ssr', val: 0, label: 'SSR 0' },
        { key: 'dof', val: 0, label: 'DOF 0' },
        { key: 'ssao', val: 0, label: 'SSAO 0' },
        { key: 'fog', val: 0, label: 'Fog 0' },
        { key: 'hdr', val: 0, label: 'HDR 0' },
        { key: 'bloom', val: 1, label: 'Bloom 1' },
        { key: 'pbr', val: 1, label: 'PBR 1' }
      ], baseVal: -1 },
      { id: 'particles', label: 'Particles',          steps: [12000, 8000, 5661], baseVal: 16175 }
    ],

    NOT_MEASURABLE_120: 'needs native confirmation',
    NATIVE_CONFIRM_NOTE: 'A later native Android build runs the same seeded scenes and preset through the same ladder with refresh pinned to 120 Hz (including hands-off), reads Android frame statistics, and applies the same thresholds, confirmation and 20 min hold.',
    DB_NAME: 's26_true_test_v1',
    DB_VERSION: 1
  };

  // ==========================================================================
  // HELPERS: DOM, MATH, PRNG, CANONICAL JSON, SHA-256, BROWSER UA
  // ==========================================================================
  const $ = (id) => document.getElementById(id);
  const H = window.S26BenchHelpers;
  const AXIS_LABELS = { content: 'Content & CPU', res: 'Resolution scale', shadows: 'Shadows', lights: 'Lights', effects: 'Effects', particles: 'Particles' };
  const GLL = window.GameLogicLoad;

  function rn(x, k) {
    if (x == null || !isFinite(x)) return null;
    const f = k || 100;
    return Math.round(x * f) / f;
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function median(arr) {
    if (!arr || !arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function mad(arr, med) {
    if (!arr || !arr.length) return 0;
    const m = med != null ? med : median(arr);
    const devs = arr.map((v) => Math.abs(v - m));
    return median(devs) || 0;
  }

  function canonicalJson(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
    const keys = Object.keys(val).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(val[k])).join(',') + '}';
  }

  async function sha256Hex(str) {
    const bytes = new TextEncoder().encode(str);
    if (crypto && crypto.subtle && crypto.subtle.digest) {
      const buf = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // Fallback pure-JS FNV-like warning only if non-secure context (never expected on HTTPS/localhost)
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < bytes.length; i++) {
      h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (bytes[i] + i), 0x85ebca6b) >>> 0;
    }
    return 'fallback_' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  function uuid() {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function fmtTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ':' + String(r).padStart(2, '0');
  }

  async function captureBrowserInfo() {
    const ua = navigator.userAgent || '';
    let chromeMajor = null;
    const m = ua.match(/(?:Chrome|CriOS|HeadlessChrome)\/(\d+)/);
    if (m) chromeMajor = parseInt(m[1], 10);

    let uaData = null;
    if (navigator.userAgentData) {
      uaData = {
        brands: Array.isArray(navigator.userAgentData.brands) ? navigator.userAgentData.brands.slice() : null,
        mobile: !!navigator.userAgentData.mobile,
        platform: navigator.userAgentData.platform || null,
        fullVersionList: null
      };
      if (typeof navigator.userAgentData.getHighEntropyValues === 'function') {
        try {
          const he = await navigator.userAgentData.getHighEntropyValues([
            'fullVersionList', 'platform', 'platformVersion', 'model', 'architecture'
          ]);
          uaData.fullVersionList = he.fullVersionList || null;
          uaData.platformVersion = he.platformVersion || null;
          uaData.model = he.model || null;
        } catch (_) {}
      }
      if (chromeMajor == null && uaData.brands) {
        const cb = uaData.brands.find((b) => /Chrom/i.test(b.brand));
        if (cb && cb.version) chromeMajor = parseInt(cb.version, 10) || null;
      }
    }
    return {
      user_agent: ua,
      chrome_major: chromeMajor,
      platform: navigator.platform || (uaData && uaData.platform) || '',
      user_agent_data: uaData
    };
  }

  // ==========================================================================
  // SETTINGS VECTOR OPERATIONS (Floor = S26 PRESET; downward q-interp for T120)
  // ==========================================================================
  function applyContentMul(S, mul) {
    const P = CONFIG.PRESET;
    const m = Math.max(1.0, mul);
    S.contentMul = rn(m, 10000);
    S.chars = Math.max(P.chars, Math.round(P.chars * m));
    S.draws = Math.max(P.draws, Math.round(P.draws * m));
    S.tris = Math.max(P.tris, Math.round(P.tris * m));
    S.bodies = Math.min(5000, Math.max(P.bodies, Math.round(P.bodies * m)));
    return S;
  }

  function applyAxisValue(baseS, axisId, val) {
    const S = clone(baseS);
    if (axisId === 'content') {
      applyContentMul(S, val);
    } else if (axisId === 'res') {
      S.res = rn(Math.max(CONFIG.PRESET.res, Math.min(1.0, val)), 10000);
    } else if (axisId === 'shadows') {
      S.shadows = Math.max(CONFIG.PRESET.shadows, val.shadows);
      S.pcf = Math.max(CONFIG.PRESET.pcf, val.pcf);
    } else if (axisId === 'lights') {
      S.lights = Math.max(CONFIG.PRESET.lights, Math.min(512, Math.round(val)));
    } else if (axisId === 'effects') {
      // val is index into LADDER[effects].coarse; apply all effects up to val
      const effAxis = CONFIG.LADDER.find((a) => a.id === 'effects');
      for (let i = 0; i <= val && i < effAxis.coarse.length; i++) {
        const step = effAxis.coarse[i];
        S[step.key] = Math.max(S[step.key], step.val);
      }
    } else if (axisId === 'particles') {
      S.particles = Math.max(CONFIG.PRESET.particles, Math.round(val));
    }
    S.msaa = CONFIG.PRESET.msaa; // MSAA stays at 2 per Section 3
    return S;
  }

  // Downward q-interpolation (q = 0 is S24 0.35x, q = 1 is S26 Preset)
  function applyContentMulAny(S, mul) {
    const P = CONFIG.PRESET;
    const m = Math.max(0.35, mul);
    S.contentMul = rn(m, 10000);
    S.chars = Math.max(2, Math.round(P.chars * m));
    S.draws = Math.max(464, Math.round(P.draws * m));
    S.tris = Math.max(338128, Math.round(P.tris * m));
    S.bodies = Math.max(226, Math.round(P.bodies * m));
    return S;
  }

  function applyDownAxisValue(baseS, axisId, stepIdx) {
    const S = clone(baseS);
    const P = CONFIG.PRESET;
    const cfg = CONFIG.DOWN_LADDER.find((a) => a.id === axisId);
    if (!cfg) return S;
    if (stepIdx < 0) {
      if (axisId === 'content') applyContentMulAny(S, P.contentMul);
      else if (axisId === 'res') S.res = P.res;
      else if (axisId === 'shadows') { S.shadows = P.shadows; S.pcf = P.pcf; }
      else if (axisId === 'lights') S.lights = P.lights;
      else if (axisId === 'particles') S.particles = P.particles;
      else if (axisId === 'effects') {
        S.pbr = P.pbr; S.bloom = P.bloom; S.ssao = P.ssao;
        S.dof = P.dof; S.ssr = P.ssr; S.fog = P.fog; S.hdr = P.hdr;
      }
      S.msaa = P.msaa;
      return S;
    }
    const clamped = Math.min(stepIdx, cfg.steps.length - 1);
    const val = cfg.steps[clamped];
    if (axisId === 'content') {
      applyContentMulAny(S, val);
    } else if (axisId === 'res') {
      S.res = rn(Math.max(CONFIG.LOW_S24_035X.res, Math.min(P.res, val)), 10000);
    } else if (axisId === 'shadows') {
      S.shadows = val.shadows;
      S.pcf = val.pcf;
    } else if (axisId === 'lights') {
      S.lights = Math.max(CONFIG.LOW_S24_035X.lights, Math.min(P.lights, Math.round(val)));
    } else if (axisId === 'particles') {
      S.particles = Math.max(CONFIG.LOW_S24_035X.particles, Math.min(P.particles, Math.round(val)));
    } else if (axisId === 'effects') {
      S.pbr = P.pbr; S.bloom = P.bloom; S.ssao = P.ssao;
      S.dof = P.dof; S.ssr = P.ssr; S.fog = P.fog; S.hdr = P.hdr;
      for (let i = 0; i <= clamped; i++) {
        S[cfg.steps[i].key] = cfg.steps[i].val;
      }
    }
    S.msaa = P.msaa;
    return S;
  }

  function computeLightTiers(numLights) {
    const authored = Math.max(1, Math.min(512, Math.round(numLights || CONFIG.PRESET.lights)));
    const live = Math.min(4, authored);
    let clustered;
    if (authored <= 36) {
      clustered = Math.max(0, authored - live);
    } else if (authored >= 161) {
      clustered = Math.min(authored - live, 32 + Math.floor((authored - 161) * 0.35));
    } else {
      clustered = Math.min(authored - live, Math.max(8, Math.round(32 * (authored / 161))));
    }
    const baked = Math.max(0, authored - live - clustered);
    return {
      lighting_mode: 'hybrid_shadowed_clustered_probe',
      authored_lights: authored,
      live_shadowed_lights: live,
      clustered_lights: clustered,
      baked_probe_lights: baked,
      cluster_grid: [16, 4, 16],
      max_lights_per_cluster: 8,
      probe_volume_grid: [16, 4, 16]
    };
  }

  function computePresetGap(S) {
    const P = CONFIG.PRESET;
    if (!S) return null;
    const effKeys = ['pbr', 'bloom', 'ssao', 'dof', 'ssr', 'fog', 'hdr'];
    const pEffSum = effKeys.reduce((a, k) => a + P[k], 0);
    const sEffSum = effKeys.reduce((a, k) => a + S[k], 0);
    const effChanged = {};
    for (const k of effKeys) {
      if (S[k] !== P[k]) effChanged[k] = { preset: P[k], highest_passing: S[k] };
    }
    const shPresetScore = P.shadows * P.pcf;
    const shPassScore = S.shadows * S.pcf;
    const axes = {
      content: {
        preset: P.contentMul, highest_passing: S.contentMul,
        delta: rn(S.contentMul - P.contentMul, 10000),
        pct_of_preset: rn((S.contentMul / P.contentMul) * 100, 10),
        at_preset: S.contentMul >= P.contentMul,
        draws: { preset: P.draws, highest_passing: S.draws },
        tris: { preset: P.tris, highest_passing: S.tris },
        chars: { preset: P.chars, highest_passing: S.chars },
        bodies: { preset: P.bodies, highest_passing: S.bodies }
      },
      res: {
        preset: P.res, highest_passing: S.res,
        delta: rn(S.res - P.res, 10000),
        pct_of_preset: rn((S.res / P.res) * 100, 10),
        at_preset: S.res >= P.res
      },
      shadows: {
        preset: { shadows: P.shadows, pcf: P.pcf },
        highest_passing: { shadows: S.shadows, pcf: S.pcf },
        delta_size: S.shadows - P.shadows,
        delta_pcf: S.pcf - P.pcf,
        pct_of_preset: rn((shPassScore / shPresetScore) * 100, 10),
        at_preset: S.shadows >= P.shadows && S.pcf >= P.pcf
      },
      lights: {
        preset: P.lights, highest_passing: S.lights,
        delta: S.lights - P.lights,
        pct_of_preset: rn((S.lights / P.lights) * 100, 10),
        at_preset: S.lights >= P.lights
      },
      effects: {
        preset: Object.fromEntries(effKeys.map((k) => [k, P[k]])),
        highest_passing: Object.fromEntries(effKeys.map((k) => [k, S[k]])),
        changed: effChanged,
        pct_of_preset: rn((sEffSum / pEffSum) * 100, 10),
        at_preset: Object.keys(effChanged).length === 0
      },
      particles: {
        preset: P.particles, highest_passing: S.particles,
        delta: S.particles - P.particles,
        pct_of_preset: rn((S.particles / P.particles) * 100, 10),
        at_preset: S.particles >= P.particles
      }
    };
    const axisList = Object.values(axes);
    const belowCount = axisList.filter((a) => !a.at_preset).length;
    const overallPct = rn(axisList.reduce((acc, a) => acc + a.pct_of_preset, 0) / axisList.length, 10);
    return {
      axes,
      overall: {
        axes_below_preset: belowCount,
        total_axes: axisList.length,
        overall_pct_of_preset: overallPct,
        meets_preset: belowCount === 0,
        summary: belowCount === 0
          ? 'Matches S26 preset on all 6 axes'
          : (belowCount + ' of 6 axes below S26 preset (avg ' + overallPct + '% of preset)')
      }
    };
  }

  function settingsAtQ(q) {
    const t = Math.max(0, Math.min(1, q));
    const L = CONFIG.LOW_S24_035X;
    const P = CONFIG.PRESET;
    const lerp = (a, b) => a + (b - a) * t;
    const rLerp = (a, b) => Math.round(lerp(a, b));
    return {
      q: rn(t, 10000),
      res: rn(lerp(L.res, P.res), 1000),
      msaa: P.msaa,
      tex: t >= 0.5 ? P.tex : L.tex,
      aniso: rLerp(L.aniso, P.aniso),
      shadows: t >= 0.5 ? P.shadows : L.shadows,
      pcf: rLerp(L.pcf, P.pcf),
      pbr: t >= 0.5 ? P.pbr : L.pbr,
      bloom: t >= 0.5 ? P.bloom : L.bloom,
      ssao: t >= 0.35 ? P.ssao : L.ssao,
      dof: t >= 0.5 ? P.dof : L.dof,
      ssr: t >= 0.65 ? P.ssr : L.ssr,
      fog: t >= 0.35 ? P.fog : L.fog,
      hdr: t >= 0.5 ? P.hdr : L.hdr,
      lights: rLerp(L.lights, P.lights),
      chars: Math.max(1, rLerp(L.chars, P.chars)),
      draws: rLerp(L.draws, P.draws),
      tris: rLerp(L.tris, P.tris),
      particles: rLerp(L.particles, P.particles),
      bodies: Math.max(20, rLerp(L.bodies, P.bodies)),
      contentMul: rn(lerp(L.contentMul, P.contentMul), 1000)
    };
  }

  // ==========================================================================
  // INDEXEDDB APPEND-ONLY HASH-CHAINED STORAGE & CHECKPOINTS (Section 8)
  // ==========================================================================
  const Store = {
    db: null,
    async open() {
      if (this.db) return this.db;
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(CONFIG.DB_NAME, CONFIG.DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('records')) {
            const os = db.createObjectStore('records', { keyPath: 'id', autoIncrement: true });
            os.createIndex('by_campaign', 'campaign_id', { unique: false });
          }
          if (!db.objectStoreNames.contains('checkpoints')) {
            db.createObjectStore('checkpoints', { keyPath: 'key' });
          }
        };
        req.onsuccess = () => { this.db = req.result; resolve(this.db); };
        req.onerror = () => reject(req.error);
      });
    },
    async appendRecord(rec, prevHash) {
      const db = await this.open();
      const stamped = Object.assign({}, rec, {
        timestamp: new Date().toISOString(),
        test_mode: TEST_MODE,
        keep120: CONFIG.KEEP120,
        prev_hash: prevHash || 'GENESIS'
      });
      const recHash = await sha256Hex(canonicalJson(stamped));
      stamped.record_hash = recHash;
      return new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        const req = tx.objectStore('records').add(stamped);
        req.onsuccess = () => resolve({ id: req.result, record_hash: recHash, record: stamped });
        req.onerror = () => reject(req.error);
      });
    },
    async getRecords(campaignId) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readonly');
        const idx = tx.objectStore('records').index('by_campaign');
        const req = idx.getAll(campaignId);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    },
    async saveCheckpoint(cp) {
      const db = await this.open();
      const payload = Object.assign({ key: 'active_campaign', saved_at: new Date().toISOString() }, cp);
      return new Promise((resolve, reject) => {
        const tx = db.transaction('checkpoints', 'readwrite');
        const req = tx.objectStore('checkpoints').put(payload);
        req.onsuccess = () => resolve(payload);
        req.onerror = () => reject(req.error);
      });
    },
    async loadCheckpoint() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('checkpoints', 'readonly');
        const req = tx.objectStore('checkpoints').get('active_campaign');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    },
    async getAllSaved() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(['records', 'checkpoints'], 'readonly');
        const r = tx.objectStore('records').getAll();
        const c = tx.objectStore('checkpoints').getAll();
        tx.oncomplete = () => resolve({ records: r.result || [], checkpoints: c.result || [] });
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Reading saved results was aborted'));
      });
    },
    async clearAll(approval) {
      if (!approval || !discardApprovals.has(approval)) {
        throw new Error('Refusing to delete saved results without explicit Discard confirmation');
      }
      discardApprovals.delete(approval);
      const db = await this.open();
      return new Promise((resolve, reject) => {
        let failure = null;
        const tx = db.transaction(['records', 'checkpoints'], 'readwrite');
        const r = tx.objectStore('records').getAll();
        const c = tx.objectStore('checkpoints').getAll();
        let done = 0;
        const check = () => {
          if (++done !== 2) return;
          const saved = { records: r.result || [], checkpoints: c.result || [] };
          if (savedSignature(saved) !== approval.signature) {
            failure = new Error('Saved results changed while the dialog was open. Nothing was deleted.');
            tx.abort();
            return;
          }
          tx.objectStore('records').clear();
          tx.objectStore('checkpoints').clear();
        };
        r.onsuccess = check;
        c.onsuccess = check;
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(failure || tx.error);
        tx.onabort = () => reject(failure || tx.error || new Error('Deleting saved results was aborted'));
      });
    }
  };
  const discardApprovals = new WeakSet();
  function savedSignature(saved) {
    return JSON.stringify({
      records: saved.records.map((r) => [r.id, r.record_hash]),
      checkpoints: saved.checkpoints.map((c) => [c.key, c.campaign_id, c.saved_at, c.status, c.last_record_hash])
    });
  }


  // ==========================================================================
  // 3D MATH & SHADERS (Section 1 & Section 5)
  // ==========================================================================
  function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1;
    m[14] = (2 * far * near) / (near - far);
    return m;
  }
  function lookAt(eye, ctr, up) {
    const z = norm3([eye[0] - ctr[0], eye[1] - ctr[1], eye[2] - ctr[2]]);
    const x = norm3(cross3(up, z));
    const y = cross3(z, x);
    const m = new Float32Array(16);
    m[0] = x[0]; m[1] = y[0]; m[2] = z[0];
    m[4] = x[1]; m[5] = y[1]; m[6] = z[1];
    m[8] = x[2]; m[9] = y[2]; m[10] = z[2];
    m[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
    m[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
    m[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
    m[15] = 1;
    return m;
  }
  function mul4(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  // Deterministic 20.0 s camera keyframes for each scene
  const CAMERA_KEYFRAMES = {
    A: [
      { t: 0,  eye: [0, 1.8, 18],  ctr: [0, 1.6, 0] },
      { t: 5,  eye: [1.4, 1.9, 9], ctr: [-0.8, 1.7, -8] },
      { t: 10, eye: [-1.2, 2.0, 0], ctr: [0.5, 1.6, -18] },
      { t: 15, eye: [0.8, 1.7, -9], ctr: [0, 1.8, -24] },
      { t: 20, eye: [0, 1.8, 18],  ctr: [0, 1.6, 0] }
    ],
    B: [
      { t: 0,  eye: [-22, 7.5, 24], ctr: [0, 2.0, 0] },
      { t: 5,  eye: [-8, 6.0, 18],  ctr: [8, 2.5, -10] },
      { t: 10, eye: [14, 8.0, 12],  ctr: [-6, 1.5, -14] },
      { t: 15, eye: [18, 5.5, -6],  ctr: [-10, 2.0, 4] },
      { t: 20, eye: [-22, 7.5, 24], ctr: [0, 2.0, 0] }
    ],
    C: [
      { t: 0,  eye: [0, 4.5, 15],   ctr: [0, 1.8, 0] },
      { t: 5,  eye: [12, 3.8, 8],   ctr: [0, 2.0, 0] },
      { t: 10, eye: [6, 5.2, -12],  ctr: [0, 1.8, 0] },
      { t: 15, eye: [-13, 3.6, -5], ctr: [0, 2.0, 0] },
      { t: 20, eye: [0, 4.5, 15],   ctr: [0, 1.8, 0] }
    ],
    BRIDGE: [
      { t: 0,  eye: [0, 5.0, 18],   ctr: [0, 1.5, 0] },
      { t: 10, eye: [14, 5.5, 10],  ctr: [0, 1.5, 0] },
      { t: 20, eye: [0, 5.0, 18],   ctr: [0, 1.5, 0] }
    ]
  };

  function evalCamera(sceneId, tSec) {
    const kfs = CAMERA_KEYFRAMES[sceneId] || CAMERA_KEYFRAMES.A;
    const t = ((tSec % 20) + 20) % 20;
    let a = kfs[0], b = kfs[kfs.length - 1];
    for (let i = 0; i < kfs.length - 1; i++) {
      if (t >= kfs[i].t && t <= kfs[i + 1].t) { a = kfs[i]; b = kfs[i + 1]; break; }
    }
    const span = Math.max(0.001, b.t - a.t);
    const u = (t - a.t) / span;
    const s = u * u * (3 - 2 * u);
    const lerp3 = (p, q) => [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s];
    return { eye: lerp3(a.eye, b.eye), ctr: lerp3(a.ctr, b.ctr) };
  }

  const SHADERS = {
    sceneVS: `#version 300 es
      precision highp float;
      layout(location=0) in vec3 aPos;
      layout(location=1) in vec3 aNorm;
      layout(location=2) in vec2 aUv;
      uniform mat4 uVP;
      uniform mat4 uLightVP;
      uniform mat4 uModel;
      uniform vec4 uUvScaleOff;
      uniform vec4 uInstColor;
      out vec3 vWorld;
      out vec3 vNorm;
      out vec2 vUv;
      out vec4 vColor;
      out vec4 vShadowPos;
      void main() {
        vec3 w = (uModel * vec4(aPos, 1.0)).xyz;
        vWorld = w;
        vNorm = normalize(mat3(uModel) * aNorm);
        vUv = aUv * uUvScaleOff.xy + uUvScaleOff.zw;
        vColor = uInstColor;
        vShadowPos = uLightVP * vec4(w, 1.0);
        gl_Position = uVP * vec4(w, 1.0);
      }`,
    skinVS: `#version 300 es
      precision highp float;
      layout(location=0) in vec3 aPos;
      layout(location=1) in vec3 aNorm;
      layout(location=2) in vec4 aJoints;
      layout(location=3) in vec4 aWeights;
      uniform sampler2D uBoneTex;
      uniform int uCharIdx;
      uniform mat4 uVP;
      uniform mat4 uLightVP;
      uniform vec4 uInstColor;
      out vec3 vWorld;
      out vec3 vNorm;
      out vec2 vUv;
      out vec4 vColor;
      out vec4 vShadowPos;
      mat4 boneMat(int bi) {
        int x = bi * 4;
        return mat4(
          texelFetch(uBoneTex, ivec2(x,     uCharIdx), 0),
          texelFetch(uBoneTex, ivec2(x + 1, uCharIdx), 0),
          texelFetch(uBoneTex, ivec2(x + 2, uCharIdx), 0),
          texelFetch(uBoneTex, ivec2(x + 3, uCharIdx), 0)
        );
      }
      void main() {
        mat4 M = boneMat(int(aJoints.x + 0.5)) * aWeights.x + boneMat(int(aJoints.y + 0.5)) * aWeights.y;
        vec3 w = (M * vec4(aPos, 1.0)).xyz;
        vWorld = w;
        vNorm = normalize(mat3(M) * aNorm);
        vUv = aPos.xy * 2.2;
        vColor = uInstColor;
        vShadowPos = uLightVP * vec4(w, 1.0);
        gl_Position = uVP * vec4(w, 1.0);
      }`,
    sceneFS: `#version 300 es
      precision highp float;
      precision highp sampler2DShadow;
      precision highp sampler3D;
      in vec3 vWorld;
      in vec3 vNorm;
      in vec2 vUv;
      in vec4 vColor;
      in vec4 vShadowPos;
      uniform sampler2D uAlbedo;
      uniform sampler2D uLightTex;
      uniform sampler2DShadow uShadowMap;
      uniform sampler2DShadow uLiveShadowAtlas;
      uniform mat4 uLiveLightVP[4];
      uniform sampler2D uNormalMap;
      uniform sampler2D uFoliageTex;
      uniform sampler2D uGlassTex;
      uniform sampler2D uSmokeTex;
      uniform sampler2D uClusterTex;
      uniform sampler3D uProbeIrr;
      uniform sampler3D uProbeDir;
      uniform vec3 uGridMin;
      uniform vec3 uGridInvSize;
      uniform int uLiveLights;
      uniform int uClusteredLights;
      uniform int uBakedLights;
      uniform vec3 uCamPos;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform int uNumLights;
      uniform int uPcfTaps;
      uniform int uPbrLevel;
      uniform int uSceneKind; // 0=A, 1=B, 2=C, 3=BRIDGE
      uniform int uMatType;   // 0=stone/POM, 1=foliage, 2=water, 3=glass, 4=emissive, 5=terrain, 6=character, 7=sky, 8=lightshaft/mist
      uniform float uTime;
      out vec4 fragColor;

      // Per-live-light shadow from the 2x2 atlas. Each tile is the preset shadow
      // resolution; the atlas is twice that on each side. PCF matches sampleShadow,
      // with taps clamped inside the tile so neighbouring lights do not bleed.
      float sampleLiveShadow(int li, vec3 world) {
        vec4 sp = uLiveLightVP[li] * vec4(world, 1.0);
        vec3 p = sp.xyz / max(sp.w, 0.0001) * 0.5 + 0.5;
        if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z < 0.0 || p.z > 1.0) return 1.0;
        vec2 tile = vec2(float(li - (li / 2) * 2), float(li / 2));
        float tileTexel = 1.0 / 2048.0;
        float sum = 0.0;
        int grid = uPcfTaps >= 25 ? 5 : 4;
        float halfG = float(grid - 1) * 0.5;
        for (int y = 0; y < 5; y++) {
          if (y >= grid) break;
          for (int x = 0; x < 5; x++) {
            if (x >= grid) break;
            vec2 q = p.xy + (vec2(float(x), float(y)) - vec2(halfG)) * tileTexel;
            q = clamp(q, vec2(tileTexel), vec2(1.0 - tileTexel));
            vec2 auv = (tile + q) * 0.5;
            sum += texture(uLiveShadowAtlas, vec3(auv, p.z - 0.0025));
          }
        }
        return sum / float(grid * grid);
      }

      float sampleShadow(vec4 sp) {
        vec3 p = sp.xyz / max(sp.w, 0.0001) * 0.5 + 0.5;
        if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0 || p.z > 1.0) return 1.0;
        float sum = 0.0;
        int grid = uPcfTaps >= 25 ? 5 : 4;
        float halfG = float(grid - 1) * 0.5;
        float texel = 1.0 / 2048.0;
        for (int y = 0; y < 5; y++) {
          if (y >= grid) break;
          for (int x = 0; x < 5; x++) {
            if (x >= grid) break;
            vec2 off = (vec2(float(x), float(y)) - vec2(halfG)) * texel;
            sum += texture(uShadowMap, vec3(p.xy + off, p.z - 0.0025));
          }
        }
        return sum / float(grid * grid);
      }

      void main() {
        vec3 V = normalize(uCamPos - vWorld);
        vec3 N = normalize(vNorm);
        float dist = length(uCamPos - vWorld);

        // 7) Sky dome
        if (uMatType == 7) {
          float h = clamp(normalize(vWorld - uCamPos).y, -0.05, 1.0);
          vec3 dir = normalize(vWorld - uCamPos);
          if (uSceneKind == 1) {
            vec3 horizon = vec3(0.68, 0.76, 0.80);
            vec3 zenith = vec3(0.18, 0.36, 0.58);
            vec3 sky = mix(horizon, zenith, pow(max(h, 0.0), 0.65));
            vec3 sunD = normalize(vec3(0.55, 0.42, -0.72));
            float sdot = max(dot(dir, sunD), 0.0);
            sky += vec3(1.0, 0.88, 0.65) * (pow(sdot, 18.0) * 0.35 + pow(sdot, 160.0) * 1.1);
            fragColor = vec4(sky, 1.0);
          } else {
            vec3 horizon = vec3(0.11, 0.08, 0.18);
            vec3 zenith = vec3(0.02, 0.025, 0.06);
            vec3 sky = mix(horizon, zenith, pow(max(h, 0.0), 0.55));
            fragColor = vec4(sky, 1.0);
          }
          return;
        }

        // 8) Volumetric light shafts & mist sheets
        if (uMatType == 8) {
          float edgeX = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
          float edgeY = sin(clamp(vUv.y, 0.0, 1.0) * 3.14159265);
          float noise = texture(uSmokeTex, vec2(vUv.x * 1.4 + uTime * 0.03, vUv.y * 0.8 - uTime * 0.02)).a;
          float a = edgeX * edgeY * (0.45 + 0.55 * noise) * vColor.a;
          if (a < 0.005) discard;
          fragColor = vec4(vColor.rgb, clamp(a, 0.0, 0.65));
          return;
        }

        // 4) Emissive (torch flames, watchtower beacon, spell core/rings/beams, glowing blades)
        if (uMatType == 4) {
          float pulse = 0.88 + 0.12 * sin(uTime * 9.0 + vWorld.x * 3.1 + vWorld.z * 2.3);
          vec3 col = vColor.rgb * pulse;
          float fogF = 1.0 - exp(-dist * uFogDensity * 0.45);
          col = mix(col, uFogColor, clamp(fogF, 0.0, 0.55));
          fragColor = vec4(col, vColor.a);
          return;
        }

        // 3) Stained / translucent leaded glass
        if (uMatType == 3) {
          vec4 g = texture(uGlassTex, vUv);
          float fres = pow(1.0 - abs(dot(N, V)), 2.2);
          vec3 col = g.rgb * vColor.rgb * (0.78 + 0.45 * fres) + vec3(0.32, 0.24, 0.14) * fres;
          float fogF = 1.0 - exp(-dist * uFogDensity);
          col = mix(col, uFogColor, clamp(fogF, 0.0, 0.72));
          fragColor = vec4(col, clamp(g.a * vColor.a, 0.22, 0.96));
          return;
        }

        // 2) Reflective valley water surface with procedural multi-octave ripples
        if (uMatType == 2) {
          vec2 p = vWorld.xz;
          float wx = cos(p.x * 1.7 + p.y * 0.6 + uTime * 1.9) * 0.055
                   + cos(p.x * 3.9 - p.y * 2.4 - uTime * 2.6) * 0.032
                   + sin(p.x * 7.2 + p.y * 5.1 + uTime * 3.4) * 0.016;
          float wz = sin(p.y * 1.9 - p.x * 0.5 + uTime * 1.7) * 0.055
                   + sin(p.y * 4.3 + p.x * 2.1 - uTime * 2.3) * 0.032
                   + cos(p.y * 6.8 - p.x * 4.7 + uTime * 3.1) * 0.016;
          vec3 wN = normalize(vec3(wx, 1.0, wz));
          float fres = clamp(0.08 + 0.88 * pow(1.0 - max(dot(wN, V), 0.0), 4.0), 0.0, 1.0);
          vec3 sunD = normalize(vec3(0.55, 0.42, -0.72));
          vec3 Hw = normalize(sunD + V);
          float glint = pow(max(dot(wN, Hw), 0.0), 140.0) * 1.8;
          vec3 deep = vec3(0.03, 0.16, 0.24);
          vec3 refl = vec3(0.42, 0.58, 0.72);
          float fresW = fres;
          float glintW = glint;
          if (uSceneKind == 1) {
            // v0.9.5: bring lake glare down so water keeps colour and sky reflection
            deep = vec3(0.008, 0.055, 0.14);
            refl = vec3(0.045, 0.16, 0.30);
            fresW = fres * 0.20;
            glintW = glint * 0.03;
          }
          vec3 col = mix(deep, refl, fresW) + vec3(1.0, 0.90, 0.70) * glintW;
          float fogF = 1.0 - exp(-dist * uFogDensity);
          col = mix(col, uFogColor, clamp(fogF, 0.0, uSceneKind == 1 ? 0.22 : 0.75));
          fragColor = vec4(col, vColor.a);
          return;
        }

        vec2 uv = vUv;
        vec3 T = normalize(abs(N.y) < 0.9 ? cross(vec3(0.0, 1.0, 0.0), N) : cross(vec3(1.0, 0.0, 0.0), N));
        vec3 B = cross(N, T);

        // 0) Real multi-step Parallax Occlusion Mapping (POM) on stone walls/floor/ceiling
        if (uMatType == 0 && uPbrLevel >= 2) {
          vec3 vt = vec3(dot(V, T), dot(V, B), max(abs(dot(V, N)), 0.22));
          vec2 delta = (vt.xy / vt.z) * (uSceneKind == 0 ? 0.048 : 0.028) / 6.0;
          vec2 curUv = uv;
          float curLayer = 1.0;
          float hVal = texture(uAlbedo, curUv).a;
          for (int s = 0; s < 6; s++) {
            if (curLayer <= hVal) break;
            curUv -= delta;
            hVal = texture(uAlbedo, curUv).a;
            curLayer -= 1.0 / 6.0;
          }
          uv = curUv;
        }

        vec3 base;
        float rough;
        float metal;

        if (uMatType == 9) {
          // v0.9.5 Scene B rocks: flat irregular facets, darker crevices, moss/lichen on upward faces
          vec3 fN = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
          if (dot(fN, N) < 0.0) fN = -fN;
          vec3 warp = vec3(
            sin(vWorld.y * 1.15 + vWorld.z * 0.73),
            sin(vWorld.z * 0.91 + vWorld.x * 1.27),
            sin(vWorld.x * 1.03 + vWorld.y * 0.67)
          ) * 0.72;
          vec3 gp = vWorld * 1.35 + warp;
          vec3 baseCell = floor(gp);
          float d1 = 8.0;
          float d2 = 8.0;
          vec3 best = baseCell;
          for (int iz = -1; iz <= 1; iz++) {
            for (int iy = -1; iy <= 1; iy++) {
              for (int ix = -1; ix <= 1; ix++) {
                vec3 c = baseCell + vec3(float(ix), float(iy), float(iz));
                vec3 rnd = fract(sin(vec3(
                  dot(c, vec3(12.9898, 78.233, 37.719)),
                  dot(c, vec3(39.346, 11.135, 83.155)),
                  dot(c, vec3(73.156, 52.235, 9.151)))) * 43758.5453);
                vec3 fp = c + rnd;
                float dd = length(gp - fp);
                if (dd < d1) { d2 = d1; d1 = dd; best = c; }
                else if (dd < d2) { d2 = dd; }
              }
            }
          }
          float h1 = fract(sin(dot(best, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float h2 = fract(sin(dot(best, vec3(39.346, 11.135, 83.155))) * 24634.6345);
          float h3 = fract(sin(dot(best, vec3(73.156, 52.235, 9.151))) * 15731.743);
          vec3 facetN = normalize(fN + vec3(h1 - 0.5, (h2 - 0.35) * 0.55, h3 - 0.5) * 0.95);
          if (dot(facetN, fN) < 0.0) facetN = -facetN;
          float crevice = mix(0.70, 1.0, smoothstep(0.04, 0.34, d2 - d1));
          float grain = texture(uAlbedo, vWorld.xz * 0.55 + vWorld.y * 0.31).r;
          float moss = smoothstep(0.35, 0.92, facetN.y) * smoothstep(0.42, 0.78, grain) * 0.62;
          vec3 rockCol = vec3(0.28, 0.25, 0.21) * (0.68 + 0.42 * grain) * (0.62 + 0.55 * h1);
          vec3 lichen = vec3(0.18, 0.28, 0.12) * (0.75 + 0.40 * grain);
          base = mix(rockCol, lichen, moss) * crevice;
          fN = facetN;
          rough = 0.88;
          metal = 0.02;
          N = fN;
        } else if (uMatType == 1) {
          // Alpha-tested foliage (trees & grass)
          vec4 ftex = texture(uFoliageTex, uv);
          if (ftex.a < 0.35) discard;
          base = ftex.rgb * vColor.rgb;
          rough = 0.72;
          metal = 0.02;
        } else if (uMatType == 5) {
          // Terrain & mountains: height + slope grounded biome shading
          vec4 stex = texture(uAlbedo, uv * 0.45);
          float slope = 1.0 - clamp(N.y, 0.0, 1.0);
          vec3 grass = vec3(0.24, 0.39, 0.20) * (0.78 + 0.35 * stex.r);
          vec3 shore = vec3(0.38, 0.35, 0.26) * (0.82 + 0.25 * stex.r);
          vec3 rock = vec3(0.36, 0.35, 0.33) * (0.72 + 0.45 * stex.r);
          vec3 snow = vec3(0.78, 0.82, 0.86);
          vec3 colT = mix(shore, grass, smoothstep(0.1, 1.4, vWorld.y));
          colT = mix(colT, rock, smoothstep(0.18, 0.48, slope));
          colT = mix(colT, snow, smoothstep(13.0, 22.0, vWorld.y) * (1.0 - slope * 0.5));
          base = colT;
          rough = mix(0.84, 0.58, smoothstep(13.0, 22.0, vWorld.y));
          metal = 0.05;
        } else if (uMatType == 6) {
          // Skinned humanoid armor/cloth material
          vec4 stex = texture(uAlbedo, uv);
          base = vColor.rgb * (0.48 + 0.28 * stex.r);
          rough = 0.62;
          metal = 0.08;
        } else {
          // Stone / masonry architecture with tangent-space normal map
          vec4 tex = texture(uAlbedo, uv);
          vec3 tn = texture(uNormalMap, uv).xyz * 2.0 - 1.0;
          N = normalize(T * tn.x * 0.75 + B * tn.y * 0.75 + N);
          base = tex.rgb * vColor.rgb;
          rough = clamp(0.42 + 0.42 * (1.0 - tex.a), 0.16, 0.94);
          metal = (uPbrLevel >= 3) ? 0.28 : 0.12;
        }

        vec3 sunDir = (uSceneKind == 1) ? normalize(vec3(0.55, 0.48, -0.68)) : normalize(vec3(0.35, 0.82, 0.45));
        float sh = sampleShadow(vShadowPos);
        float ndl = max(dot(N, sunDir), 0.0);
        vec3 H = normalize(sunDir + V);
        float specPow = mix(64.0, 8.0, rough);
        float spec = pow(max(dot(N, H), 0.0), specPow) * (0.2 + 0.8 * metal);
        float amb = (uSceneKind == 0) ? 0.06 : (uSceneKind == 1 ? 0.30 : 0.14);
        float dirK = (uSceneKind == 0) ? 0.22 : (uSceneKind == 1 ? 0.85 : 0.42);
        vec3 col = base * (amb + dirK * ndl * sh) + vec3(spec * sh * 0.42);

        if (uMatType == 6) {
          // Subtle rim light on skinned combat characters so silhouettes read crisply
          float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
          col += vec3(0.18, 0.20, 0.26) * rim * 0.18;
        }

        // B2 Triple-A 3-tier mobile lighting:
        // Tier 1: 4 live shadowed key lights; Tier 2: 16x4x16 clustered culled local lights;
        // Tier 3: 16x4x16 baked directional 3D light probe irradiance volume.
        int maxL = min(uNumLights, 512);
        float extraScale = 1.0 / max(float(maxL - 12), 1.0);
        float falloff = (uSceneKind == 0) ? 0.34 : (uSceneKind == 2 ? 0.24 : 0.18);
        float heroK = (uSceneKind == 0) ? 0.36 : (uSceneKind == 2 ? 0.30 : 0.16);

        // Tier 1: Live shadowed key lights (0 .. uLiveLights-1)
        for (int i = 0; i < 4; i++) {
          if (i >= uLiveLights) break;
          vec4 lp = texelFetch(uLightTex, ivec2(i, 0), 0);
          vec4 lc = texelFetch(uLightTex, ivec2(i, 1), 0);
          vec3 d = lp.xyz - vWorld;
          float dist2 = dot(d, d) + 0.35;
          // Flicker on the 4 live key lights in every scene (DESIGN B2 L269).
          float flick = 0.80 + 0.20 * sin(uTime * 11.3 + float(i) * 2.7) * cos(uTime * 6.9 + float(i));
          float att = (lc.w * flick * heroK) / (1.0 + dist2 * falloff);
          if (att > 0.002) {
            vec3 L = d * inversesqrt(dist2);
            float ndli = max(dot(N, L), 0.0);
            float shTerm = 0.22 + 0.78 * sampleLiveShadow(i, vWorld);
            col += base * lc.rgb * (ndli * att * shTerm);
            if (uPbrLevel >= 2) {
              vec3 Hi = normalize(L + V);
              col += lc.rgb * pow(max(dot(N, Hi), 0.0), specPow) * att * shTerm * 0.22;
            }
          }
        }

        // World-space cluster & probe UVW in [0, 1]^3
        vec3 gridUvw = clamp((vWorld - uGridMin) * uGridInvSize, vec3(0.0), vec3(0.9995));

        // Tier 2: Clustered / culled dynamic local lights (up to 8 per cluster)
        if (uClusteredLights > 0) {
          ivec3 ci = ivec3(floor(gridUvw * vec3(16.0, 4.0, 16.0)));
          int cIdx = (ci.y * 16 + ci.z) * 16 + ci.x;
          vec4 cl0 = texelFetch(uClusterTex, ivec2(cIdx, 0), 0);
          vec4 cl1 = texelFetch(uClusterTex, ivec2(cIdx, 1), 0);
          float cIds[8] = float[8](cl0.x, cl0.y, cl0.z, cl0.w, cl1.x, cl1.y, cl1.z, cl1.w);
          for (int k = 0; k < 8; k++) {
            int li = int(cIds[k] + 0.5);
            if (cIds[k] < -0.5 || li >= maxL) break;
            vec4 lp = texelFetch(uLightTex, ivec2(li, 0), 0);
            vec4 lc = texelFetch(uLightTex, ivec2(li, 1), 0);
            vec3 d = lp.xyz - vWorld;
            float dist2 = dot(d, d) + 0.35;
            float flick = (uSceneKind == 0) ? (0.80 + 0.20 * sin(uTime * 11.3 + float(li) * 2.7) * cos(uTime * 6.9 + float(li))) : 1.0;
            float gain = (li < 12) ? heroK : (0.14 * extraScale);
            float att = (lc.w * flick * gain) / (1.0 + dist2 * falloff);
            if (att > 0.002) {
              vec3 L = d * inversesqrt(dist2);
              float ndli = max(dot(N, L), 0.0);
              col += base * lc.rgb * (ndli * att);
              if (uPbrLevel >= 2) {
                vec3 Hi = normalize(L + V);
                col += lc.rgb * pow(max(dot(N, Hi), 0.0), specPow) * att * 0.22;
              }
            }
          }
        }

        // Tier 3: Baked directional 3D light probe irradiance volume (hardware trilinear)
        if (uBakedLights > 0) {
          vec4 pIrr = texture(uProbeIrr, gridUvw);
          vec4 pDir = texture(uProbeDir, gridUvw);
          vec3 domL = (pDir.w > 0.001) ? normalize(pDir.xyz) : vec3(0.0, 1.0, 0.0);
          float ndlP = mix(0.55, max(dot(N, domL), 0.0), clamp(pDir.w, 0.0, 0.85));
          col += base * pIrr.rgb * ndlP;
          if (uPbrLevel >= 2) {
            vec3 Hp = normalize(domL + V);
            col += pIrr.rgb * pow(max(dot(N, Hp), 0.0), specPow) * 0.14;
          }
        }

        // PBR 3: four additional material samples, microfacet highlights and clear-coat Fresnel
        if (uPbrLevel >= 3) {
          vec3 d1 = texture(uAlbedo, uv * 3.0 + vec2(0.013, 0.0)).rgb;
          vec3 d2 = texture(uAlbedo, uv * 3.0 - vec2(0.0, 0.013)).rgb;
          vec3 d3 = texture(uAlbedo, uv * 7.0).rgb;
          vec3 d4 = texture(uAlbedo, uv * 7.0 + vec2(0.021, 0.017)).rgb;
          vec3 detailN = normalize(N + vec3(d1.r - d2.r, d3.g - d4.g, d2.b - d3.b) * 1.8);
          float ndv = max(dot(detailN, V), 0.0);
          float ndh = max(dot(detailN, H), 0.0);
          float alpha = rough * rough;
          float a2 = alpha * alpha;
          float den = ndh * ndh * (a2 - 1.0) + 1.0;
          float ggx = min(a2 / (3.14159265 * den * den + 0.0001), 8.0);
          float fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
          vec3 reflected = reflect(-V, detailN);
          vec3 env = mix(vec3(0.20, 0.16, 0.12), vec3(0.55, 0.68, 0.82), clamp(reflected.y * 0.5 + 0.5, 0.0, 1.0));
          col = col * (0.88 + 0.12 * (d3.r + d4.g));
          col += vec3(1.0, 0.83, 0.60) * ggx * ndl * sh * 0.20;
          float envK = (uSceneKind == 0) ? 0.22 : (uSceneKind == 2 ? 0.28 : 0.45);
          col += (env * base * envK + env * fres * (envK * 0.55));
        }

        // Distance & volumetric-style fog
        float fogF = 1.0 - exp(-dist * uFogDensity);
        if (uSceneKind == 1) {
          float shaft = 0.5 + 0.5 * sin(vWorld.x * 0.18 + vWorld.z * 0.12 + uTime * 0.6);
          float lowMist = clamp(1.0 - (vWorld.y - 0.5) * 0.14, 0.0, 1.0);
          // v0.9.5: thinner valley fog so tower, arch, trees and horizon keep contrast; shafts stay on
          float fTot = clamp(fogF + lowMist * 0.035 * (1.0 - exp(-dist * 0.012)), 0.0, 0.28);
          col = mix(col, uFogColor + vec3(0.08, 0.08, 0.05) * shaft, fTot);
        } else {
          col = mix(col, uFogColor, clamp(fogF, 0.0, 0.85));
        }
        fragColor = vec4(col, vColor.a);
      }`,
    shadowVS: `#version 300 es
      precision highp float;
      layout(location=0) in vec3 aPos;
      uniform mat4 uLightVP;
      uniform mat4 uModel;
      void main() {
        vec3 w = (uModel * vec4(aPos, 1.0)).xyz;
        gl_Position = uLightVP * vec4(w, 1.0);
      }`,
    skinShadowVS: `#version 300 es
      precision highp float;
      layout(location=0) in vec3 aPos;
      layout(location=1) in vec3 aNorm;
      layout(location=2) in vec4 aJoints;
      layout(location=3) in vec4 aWeights;
      uniform sampler2D uBoneTex;
      uniform int uCharIdx;
      uniform mat4 uLightVP;
      mat4 boneMat(int bi) {
        int x = bi * 4;
        return mat4(
          texelFetch(uBoneTex, ivec2(x,     uCharIdx), 0),
          texelFetch(uBoneTex, ivec2(x + 1, uCharIdx), 0),
          texelFetch(uBoneTex, ivec2(x + 2, uCharIdx), 0),
          texelFetch(uBoneTex, ivec2(x + 3, uCharIdx), 0)
        );
      }
      void main() {
        mat4 M = boneMat(int(aJoints.x + 0.5)) * aWeights.x + boneMat(int(aJoints.y + 0.5)) * aWeights.y;
        vec3 w = (M * vec4(aPos, 1.0)).xyz;
        gl_Position = uLightVP * vec4(w, 1.0);
      }`,
    shadowFS: `#version 300 es
      precision mediump float;
      void main() {}`,
    particleVS: `#version 300 es
      precision highp float;
      layout(location=0) in vec3 aPos;
      layout(location=1) in vec4 aCol;
      uniform mat4 uVP;
      uniform float uPointSize;
      uniform float uTime;
      uniform int uSceneKind;
      out vec4 vCol;
      void main() {
        vec3 p = aPos;
        if (uSceneKind == 0) {
          float ph = fract(uTime * 0.9 + aPos.x * 1.7 + aPos.z * 0.43 + aPos.y * 0.7);
          p.y += ph * 0.32;
          p.x += sin(uTime * 5.0 + aPos.z * 2.0 + ph * 6.28) * 0.05;
        } else if (uSceneKind == 1) {
          p.x += sin(uTime * 0.4 + aPos.z * 0.3) * 0.6;
          p.y += cos(uTime * 0.3 + aPos.x * 0.2) * 0.25;
        } else if (uSceneKind == 2) {
          vec3 ctr = vec3(0.0, 2.1, 0.4);
          vec3 rel = p - ctr;
          float ang = uTime * 1.4 + length(rel) * 0.7;
          float ca = cos(ang), sa = sin(ang);
          p = ctr + vec3(rel.x * ca - rel.z * sa, rel.y + sin(uTime * 3.5 + rel.x * 2.0) * 0.12, rel.x * sa + rel.z * ca);
        }
        vCol = aCol;
        gl_Position = uVP * vec4(p, 1.0);
        float maxSz = uSceneKind == 1 ? 10.0 : (uSceneKind == 0 ? 18.0 : 24.0);
        gl_PointSize = clamp(uPointSize / max(gl_Position.w, 1.0), 1.5, maxSz);
      }`,
    particleFS: `#version 300 es
      precision mediump float;
      in vec4 vCol;
      out vec4 fragColor;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float soft = (1.0 - r2) * (1.0 - r2);
        float a = soft * vCol.a;
        fragColor = vec4(vCol.rgb * a, a);
      }`,
    postVS: `#version 300 es
      precision highp float;
      const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
      out vec2 vUv;
      void main() {
        vec2 p = P[gl_VertexID];
        vUv = p * 0.5 + 0.5;
        gl_Position = vec4(p, 0.0, 1.0);
      }`,
    bloomBrightFS: `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSource;
      uniform vec2 uTexel;
      out vec4 fragColor;
      void main() {
        vec3 c = texture(uSource, vUv + uTexel * vec2(-0.75, -0.75)).rgb
               + texture(uSource, vUv + uTexel * vec2( 0.75, -0.75)).rgb
               + texture(uSource, vUv + uTexel * vec2(-0.75,  0.75)).rgb
               + texture(uSource, vUv + uTexel * vec2( 0.75,  0.75)).rgb;
        c *= 0.25;
        float peak = max(c.r, max(c.g, c.b));
        float weight = smoothstep(0.38, 0.95, peak);
        fragColor = vec4(clamp(c * weight, 0.0, 1.0), 1.0);
      }`,
    bloomBlurFS: `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSource;
      uniform vec2 uDirection;
      out vec4 fragColor;
      void main() {
        vec3 sum = vec3(0.0);
        float total = 0.0;
        for (int i = -6; i <= 6; i++) {
          float x = float(i);
          float w = exp(-0.5 * x * x / 9.0);
          sum += texture(uSource, vUv + uDirection * x).rgb * w;
          total += w;
        }
        fragColor = vec4(clamp(sum / total, 0.0, 1.0), 1.0);
      }`,
    postFS: `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uColorTex;
      uniform sampler2D uBloomTex;
      uniform vec2 uTexel;
      uniform int uBloom;
      uniform int uSsao;
      uniform int uDof;
      uniform int uSsr;
      uniform int uFog;
      uniform int uHdr;
      uniform int uSceneKind;
      out vec4 fragColor;
      void main() {
        vec3 col = texture(uColorTex, vUv).rgb;
        // Bloom: the bright pass and normalized separable blur ran before this composite.
        if (uBloom > 0) {
          vec3 b = texture(uBloomTex, vUv).rgb;
          float strength = uBloom == 1 ? 0.35 : (uBloom == 2 ? 0.65 : 0.95);
          vec3 glow = clamp(b * strength, vec3(0.0), vec3(1.0));
          col = col + glow * (vec3(1.0) - clamp(col, 0.0, 1.0));
        }
        // Screen-space AO approximation
        if (uSsao > 0) {
          float lum = dot(col, vec3(0.299, 0.587, 0.114));
          float avg = 0.0;
          int taps = uSsao >= 3 ? 16 : (uSsao == 2 ? 8 : 2);
          float occlusion = 0.0;
          for (int i = 0; i < 16; i++) {
            if (i >= taps) break;
            float ang = float(i) * 1.0471975;
            float radius = 3.0 * float(uSsao);
            if (uSsao >= 2) {
              ang = float(i) * 2.39996323;
              radius = (6.0 + 6.0 * float(uSsao)) * sqrt((float(i) + 0.5) / float(taps));
            }
            vec2 off = vec2(cos(ang), sin(ang)) * uTexel * radius;
            float sampleLum = dot(texture(uColorTex, vUv + off).rgb, vec3(0.299, 0.587, 0.114));
            avg += sampleLum;
            occlusion += clamp((sampleLum - lum) * 2.5, 0.0, 1.0);
          }
          avg /= float(taps);
          float occ = clamp(1.0 - max(avg - lum, 0.0) * 0.5, 0.72, 1.0);
          if (uSsao >= 2) {
            float strength = uSsao == 2 ? 0.65 : 1.05;
            occ *= clamp(1.0 - (occlusion / float(taps)) * strength - 0.06 * float(uSsao - 1), 0.35, 1.0);
          }
          col *= occ;
        }
        // DOF & SSR
        if (uDof == 1) {
          float edge = length(vUv - 0.5);
          if (edge > 0.35) {
            vec3 blur = 0.5 * (texture(uColorTex, vUv + uTexel * 2.0).rgb + texture(uColorTex, vUv - uTexel * 2.0).rgb);
            col = mix(col, blur, clamp((edge - 0.35) * 0.4 * float(uDof), 0.0, 0.4));
          }
        } else if (uDof >= 2) {
          float edge = length(vUv - 0.5);
          if (edge > 0.20) {
            vec3 blur = texture(uColorTex, vUv).rgb;
            float amount = clamp((edge - 0.20) * 3.0, 0.0, 1.0);
            for (int i = 0; i < 11; i++) {
              float ang = float(i) * 2.39996323;
              float r = sqrt((float(i) + 0.5) / 11.0) * 16.0 * max(amount, 0.25);
              blur += texture(uColorTex, vUv + vec2(cos(ang), sin(ang)) * uTexel * r).rgb;
            }
            blur /= 12.0;
            col = mix(col, blur, 0.25 + 0.65 * amount);
          }
        }
        if (uSsr == 1 && vUv.y < 0.38) {
          vec3 refl = texture(uColorTex, vec2(vUv.x, clamp(0.76 - vUv.y, 0.0, 1.0))).rgb;
          col = mix(col, refl, 0.12 * float(uSsr));
        } else if (uSsr >= 2 && vUv.y < 0.52) {
          int taps = uSsr >= 3 ? 12 : 6;
          vec3 refl = vec3(0.0);
          float total = 0.0;
          for (int i = 0; i < 12; i++) {
            if (i >= taps) break;
            float fi = float(i) / float(taps);
            float ripple = sin(vUv.y * 95.0 + float(i) * 1.7) * 0.003;
            vec2 ruv = vec2(
              clamp(vUv.x + ripple + (fi - 0.5) * 0.025, 0.0, 1.0),
              clamp(1.04 - vUv.y - fi * 0.16, 0.0, 1.0));
            float w = 1.0 - 0.5 * fi;
            refl += texture(uColorTex, ruv).rgb * w;
            total += w;
          }
          refl /= total;
          float fade = 1.0 - smoothstep(0.30, 0.52, vUv.y);
          float amount = (uSsr == 2 ? 0.32 : 0.52) * fade;
          col = mix(col, refl, amount);
        }
        if (uFog >= 2) {
          int taps = uFog >= 3 ? 10 : 5;
          float scattered = 0.0;
          for (int i = 0; i < 10; i++) {
            if (i >= taps) break;
            float layer = (float(i) + 1.0) / float(taps);
            vec2 p = vec2(vUv.x * (3.0 + layer * 4.0) + layer * 1.7, vUv.y * (2.0 + layer * 3.0) - layer);
            float wave = 0.5 + 0.5 * sin(p.x * 2.1 + sin(p.y * 3.3) + cos(p.x * 1.3 - p.y * 2.0));
            vec3 neighbor = texture(uColorTex, clamp(vUv + vec2(0.0, layer * 0.035), 0.0, 1.0)).rgb;
            scattered += 0.65 * wave + 0.35 * dot(neighbor, vec3(0.299, 0.587, 0.114));
          }
          scattered /= float(taps);
          float height = 1.0 - 0.45 * vUv.y;
          float density = (uFog == 2 ? 0.18 : 0.34) * height * (0.55 + 0.9 * scattered);
          if (uSceneKind == 1) density *= 0.18;
          col = mix(col, vec3(0.32, 0.40, 0.50), clamp(density, 0.0, 0.55));
        }
        // HDR 2: local highlight adaptation using eight neighboring samples, then a wider shoulder
        if (uHdr >= 2) {
          float localLum = 0.0;
          for (int i = 0; i < 8; i++) {
            float ang = float(i) * 0.78539816;
            vec3 c = texture(uColorTex, vUv + vec2(cos(ang), sin(ang)) * uTexel * 8.0).rgb;
            localLum += dot(c, vec3(0.299, 0.587, 0.114));
          }
          localLum /= 8.0;
          float exposure = 1.22 / (1.0 + 0.30 * localLum);
          vec3 x = max(col * vec3(exposure * 1.03, exposure, exposure * 0.97), vec3(0.0));
          col = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
          float l = dot(col, vec3(0.299, 0.587, 0.114));
          col = clamp(mix(vec3(l), col, 1.18), 0.0, 1.0);
        } else if (uHdr > 0) {
          // HDR ACES-like tonemap
          col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
        }
        fragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
      }`,
    probeFS: `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform float uSeed;
      out vec4 fragColor;
      void main() {
        vec4 x = vec4(vUv.x + uSeed, vUv.y - uSeed, vUv.x * vUv.y + 0.3, 1.0);
        for (int i = 0; i < 32; i++) {
          x = fract(sin(x * 12.9898 + vec4(1.0, 2.3, 3.7, 5.1)) * 43758.5453);
          x = x * 1.13 + vec4(0.17, 0.29, 0.41, 0.53);
        }
        fragColor = vec4(x.rgb, 1.0);
      }`
  };

  // ==========================================================================
  // WEBGL2 RENDERER + CONTINUOUS CPU WORKLOAD (Section 1 & Section 5)
  // ==========================================================================

  const GL_CACHE_FIELDS = [
    'progs', 'meshes', 'terrainMeshes', 'skinMesh', 'boneTex',
    'fbo', 'bloomFbo', 'shadowFbo', 'shadowAtlas', 'probeFbo',
    'lightTex', 'clusterTex', 'probeIrrTex', 'probeDirTex', 'albedoTex', 'normalTex', 'foliageTex', 'glassTex', 'smokeTex',
    'particleVao', 'particleBuf', 'pendingTimerQueries', 'probeTimerPrev'
  ];

  class BenchEngine {
    constructor(canvas, hudCanvas) {
      this.cv = canvas;
      this.hudCv = hudCanvas;
      this.hudCtx = hudCanvas.getContext('2d');
      this.gl = null;
      this.extTimer = null;
      this.extAniso = null;
      this.gpuName = 'not measured';
      this.progs = {};
      this.meshes = {};
      this.terrainMeshes = [];
      this.skinMesh = null;
      this.boneTex = null;
      this.boneTexChars = 0;
      this.boneData = null;
      this.boneWorld = null;
      this.boneLoc = null;
      this.fbo = null;
      this.bloomFbo = null;
      this.shadowFbo = null;
      this.shadowAtlas = null;
      this.probeFbo = null;
      this.lightTex = null;
      this.clusterTex = null;
      this.probeIrrTex = null;
      this.probeDirTex = null;
      this.lightBakeKey = null;
      this.lastLightTiers = computeLightTiers(CONFIG.PRESET.lights);
      this.sceneLightGrid = { min: [-6, -1, -36], invSize: [1/12, 1/8, 1/62] };
      this.albedoTex = null;
      this.normalTex = null;
      this.foliageTex = null;
      this.glassTex = null;
      this.smokeTex = null;
      this.particleVao = null;
      this.particleBuf = null;
      this.particleCount = 0;
      this.particleScene = null;
      this.streamBufs = [];
      this.streamBytesThisLoop = 0;
      this.appliedS = null;
      this.sceneData = {};
      this.activeScene = 'A';
      this.audioCtx = null;
      this.audioVoices = 0;
      this.synthInputRing = new Float32Array(60);
      this.synthInputTimer = null;
      this.skinBones = new Float32Array(64 * 16);
      this.skinVerts = new Float32Array(2400);
      this.lastFrameCounts = null;
      this.probePassesN = QUICK_MODE ? 2 : 8;
      this.gpuTimeSamplesMs = [];
      this.pendingTimerQueries = [];
      this.logicBodiesRunning = 0;
      this.contextLost = false;
      this.contextGeneration = 1;
      this.initializedGeneration = 0;
      this.contextLossSeq = 0;
      this.lastContextLostAt = 0;
      this.restoreFboError = null;
      this.restorePending = false;
      this.restoreGLErrors = [];
      this.rebuildingContext = false;
      this.probeTimerPrev = null;
      this.installContextTracking();
    }

    installContextTracking() {
      this.glCacheGenerations = {};
      this.glHandleGenerations = new WeakMap();
      this.glAttachedHandles = new WeakMap();
      for (const field of GL_CACHE_FIELDS) {
        let value = this[field] === undefined ? null : this[field];
        Object.defineProperty(this, field, {
          configurable: true,
          enumerable: true,
          get: () => value,
          set: (next) => {
            value = next;
            if (next == null) delete this.glCacheGenerations[field];
            else {
              this.glCacheGenerations[field] = this.contextGeneration;
              this.tagContextValue(next, new Set());
            }
          }
        });
      }
      for (const field of GL_CACHE_FIELDS) {
        if (this[field] != null) this[field] = this[field];
      }
    }

    tagContextHandle(h) {
      if (h && !this.glHandleGenerations.has(h)) this.glHandleGenerations.set(h, this.contextGeneration);
      return h;
    }

    tagContextValue(v, seen) {
      if (!v || typeof v !== 'object' || seen.has(v)) return;
      seen.add(v);
      if (ArrayBuffer.isView(v)) return;
      const tag = Object.prototype.toString.call(v);
      if (tag.startsWith('[object WebGL')) {
        this.tagContextHandle(v);
        const attached = this.glAttachedHandles.get(v);
        if (attached) for (const h of attached) this.tagContextValue(h, seen);
        return;
      }
      for (const key of Object.keys(v)) {
        const child = v[key];
        if (child && typeof child === 'object') this.tagContextValue(child, seen);
      }
      if (!Array.isArray(v) && v.ctxGen === undefined) v.ctxGen = this.contextGeneration;
    }

    attachContextHandles(owner, handles) {
      if (!owner) return owner;
      this.glAttachedHandles.set(owner, handles.map((h) => this.tagContextHandle(h)));
      return owner;
    }

    inspectContextResources() {
      const result = { handles: 0, stale: 0, invalid: 0 };
      const seen = new Set();
      const gl = this.gl;
      const checks = {
        '[object WebGLBuffer]': 'isBuffer',
        '[object WebGLFramebuffer]': 'isFramebuffer',
        '[object WebGLRenderbuffer]': 'isRenderbuffer',
        '[object WebGLTexture]': 'isTexture',
        '[object WebGLVertexArrayObject]': 'isVertexArray',
        '[object WebGLProgram]': 'isProgram',
        '[object WebGLShader]': 'isShader',
        '[object WebGLQuery]': 'isQuery'
      };
      const walk = (v) => {
        if (!v || typeof v !== 'object' || seen.has(v) || ArrayBuffer.isView(v)) return;
        seen.add(v);
        const tag = Object.prototype.toString.call(v);
        if (tag.startsWith('[object WebGL')) {
          result.handles++;
          if (this.glHandleGenerations.get(v) !== this.contextGeneration) result.stale++;
          const check = checks[tag];
          if (check && !gl.isContextLost() && !gl[check](v)) result.invalid++;
          const attached = this.glAttachedHandles.get(v);
          if (attached) attached.forEach(walk);
          return;
        }
        if (!Array.isArray(v) && v.ctxGen !== undefined && v.ctxGen !== this.contextGeneration) result.stale++;
        for (const key of Object.keys(v)) walk(v[key]);
      };
      for (const field of GL_CACHE_FIELDS) {
        const v = this[field];
        if (v != null && this.glCacheGenerations[field] !== this.contextGeneration) result.stale++;
        walk(v);
      }
      return result;
    }

    hasStaleContextCaches() {
      if (this.initializedGeneration && this.initializedGeneration !== this.contextGeneration) return true;
      for (const field of GL_CACHE_FIELDS) {
        const gen = this.glCacheGenerations[field];
        if (gen !== undefined && gen !== this.contextGeneration) return true;
      }
      return false;
    }

    dropStaleContextResources() {
      let dropped = 0;
      const seen = new Set();
      const forget = (v) => {
        if (!v || typeof v !== 'object' || seen.has(v) || ArrayBuffer.isView(v)) return;
        seen.add(v);
        const tag = Object.prototype.toString.call(v);
        if (tag.startsWith('[object WebGL')) {
          if (this.glHandleGenerations.get(v) !== this.contextGeneration) dropped++;
          const attached = this.glAttachedHandles.get(v);
          if (attached) attached.forEach(forget);
          return;
        }
        for (const key of Object.keys(v)) forget(v[key]);
      };
      // Lost-context objects are invalid. Release references only; never delete them.
      for (const field of GL_CACHE_FIELDS) {
        const gen = this.glCacheGenerations[field];
        if (gen === undefined || gen === this.contextGeneration) continue;
        forget(this[field]);
        this[field] = field === 'progs' || field === 'meshes' ? {} :
          (field === 'terrainMeshes' || field === 'pendingTimerQueries' ? [] : null);
        if (field === 'fbo' || field === 'boneTex' || field === 'particleVao') {
          if (field === 'boneTex') this.boneTexChars = 0;
          if (field === 'clusterTex' || field === 'probeIrrTex' || field === 'probeDirTex') this.lightBakeKey = null;
          if (field === 'particleVao') {
            this.particleCount = 0;
            this.particleScene = null;
          }
        }
      }
      return dropped;
    }

    drainContextErrors() {
      const errors = [];
      const gl = this.gl;
      if (!gl) return errors;
      for (let i = 0; i < 32; i++) {
        const e = gl.getError();
        if (e === gl.NO_ERROR) break;
        errors.push(e);
        if (gl.isContextLost()) break;
      }
      return errors;
    }

    restoreContextResources() {
      this.restorePending = true;
      this.contextGeneration++;
      this.restoreGLErrors = [];
      this.bloomCollected = [];
      this.gpuTimeSamplesMs = [];
      this.bloomGeneration = (this.bloomGeneration || 0) + 1;
      this.lastFrameCounts = null;
      this.rebuildCurrentContext();
    }

    rebuildCurrentContext() {
      this.rebuildingContext = true;
      try {
        this.restoreDroppedHandles = this.dropStaleContextResources();
        // Also reset cached size keys even if a previous partial rebuild left a cache empty.
        this.boneTexChars = this.boneTex ? this.boneTexChars : 0;
        if (!this.particleVao) {
          this.particleCount = 0;
          this.particleScene = null;
        }
        this.initGL();
        this.rebuildingContext = false;
        if (this.appliedS) {
          this.applySettings(this.appliedS, this.activeScene);
          if (this.particleVao == null) throw new Error('Particles could not be rebuilt after context restore.');
        }
        this.restoreGLErrors = (this.restoreGLErrors || []).concat(this.drainContextErrors());
      } finally {
        this.rebuildingContext = false;
      }
    }

    ensureCurrentContext() {
      if (this.rebuildingContext || !this.gl || this.contextLost || this.gl.isContextLost()) return;
      if (this.hasStaleContextCaches()) {
        this.restorePending = true;
        this.rebuildCurrentContext();
      }
    }

    sampleRestoredFrame() {
      const gl = this.gl;
      const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      const prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
      const prevAlign = gl.getParameter(gl.PACK_ALIGNMENT);
      const samples = [];
      try {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo.resolveFbo);
        const px = new Uint8Array(4);
        for (let y = 0; y < 16; y++) {
          for (let x = 0; x < 16; x++) {
            const sx = Math.min(this.fbo.w - 1, Math.floor((x + 0.5) * this.fbo.w / 16));
            const sy = Math.min(this.fbo.h - 1, Math.floor((y + 0.5) * this.fbo.h / 16));
            gl.readPixels(sx, sy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            samples.push(px[0], px[1], px[2]);
          }
        }
      } finally {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead && !this.contextLost && this.fbo ? prevRead : null);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack && !this.contextLost ? prevPack : null);
        gl.pixelStorei(gl.PACK_ALIGNMENT, prevAlign || 4);
      }
      return samples;
    }

    async verifyRestoredContext(sceneId, S) {
      const scene = sceneId === 'BRIDGE' ? (this.activeScene === 'BRIDGE' || !this.activeScene ? 'A' : this.activeScene) : sceneId;
      const generation = this.contextGeneration;
      const lossSeq = this.contextLossSeq;
      const failures = [];
      const result = {
        ok: false, scene: scene, context_generation: generation,
        sample_grid: '16x16', source: 'resolved_fbo',
        dropped_handles: this.restoreDroppedHandles || 0,
        gl_error: 0, gl_errors: []
      };
      const changedContext = () => this.contextLost || !this.gl || this.gl.isContextLost() ||
        this.contextGeneration !== generation || this.contextLossSeq !== lossSeq;
      try {
        if (changedContext()) throw new Error('WebGL context lost during restore verification.');
        this.ensureCurrentContext();
        this.applySettings(S, scene);
        const firstFrame = this.renderSceneFrame(scene, S, 0, 'restore check');
        if (!firstFrame) throw new Error('No frame rendered after context restore.');
        const first = this.sampleRestoredFrame();

        for (let i = 0; i < 3; i++) {
          await new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(finish, 100);
            requestAnimationFrame(finish);
          });
          if (changedContext()) throw new Error('WebGL context lost during restore verification.');
        }
        const secondFrame = this.renderSceneFrame(scene, S, 3.5, 'restore check');
        if (!secondFrame) throw new Error('No second frame rendered after context restore.');
        const second = this.sampleRestoredFrame();

        const stats = (a) => {
          const n = a.length / 3;
          let variance = 0;
          for (let c = 0; c < 3; c++) {
            let sum = 0, sumSq = 0;
            for (let i = c; i < a.length; i += 3) {
              sum += a[i];
              sumSq += a[i] * a[i];
            }
            const mean = sum / n;
            variance += Math.max(0, sumSq / n - mean * mean) / 3;
          }
          return variance;
        };
        let changed = 0;
        let diff = 0;
        const n = 256;
        for (let i = 0; i < n; i++) {
          let max = 0;
          for (let c = 0; c < 3; c++) {
            const d = Math.abs(first[i * 3 + c] - second[i * 3 + c]);
            diff += d;
            if (d > max) max = d;
          }
          if (max > 2) changed++;
        }
        result.variance_first = rn(stats(first), 100);
        result.variance_second = rn(stats(second), 100);
        result.changed_pixels = changed;
        result.sample_pixels = n;
        result.mean_abs_diff = rn(diff / (n * 3), 100);
        result.min_variance = 4;
        result.min_changed_pixels = 4;
        result.resources = this.inspectContextResources();

        if (result.variance_first <= result.min_variance || result.variance_second <= result.min_variance) {
          failures.push('uniform_frame');
        }
        if (result.changed_pixels < result.min_changed_pixels) failures.push('frozen_frame');
        if (result.resources.stale || result.resources.invalid) failures.push('invalid_or_stale_gl_resources');
      } catch (err) {
        if (err && err.code === 'FBO_INCOMPLETE') {
          err.atRestore = true;
          this.restoreFboError = err;
          this.fboError = err;
          throw err;
        }
        failures.push('restore_verification_error');
        result.error = String(err && err.message || err);
      }
      const errors = (this.restoreGLErrors || []).slice();
      if (this.gl) errors.push(...this.drainContextErrors());
      result.gl_errors = errors;
      result.gl_error = errors.length ? errors[0] : 0;
      if (errors.length) failures.push('gl_error');
      if (changedContext()) failures.push('context_lost');
      result.failures = failures;
      result.ok = failures.length === 0;
      if (result.ok) {
        this.restorePending = false;
        this.restoreGLErrors = [];
      }
      return result;
    }


    initGL() {
      const gl = this.cv.getContext('webgl2', {
        antialias: false,
        powerPreference: 'high-performance',
        desynchronized: true
      });
      if (!gl) throw new Error('WebGL2 is required and not available in this browser.');
      this.gl = gl;
      if (this.initializedGeneration && this.hasStaleContextCaches()) this.dropStaleContextResources();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpuName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'not measured';
      this.extTimer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      this.extAniso = gl.getExtension('EXT_texture_filter_anisotropic');
      this.maxSamples = gl.getParameter(gl.MAX_SAMPLES) || 0;
      this.maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
      this.maxRenderbufferSize = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 2048;
      const viewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      this.maxViewportDims = viewportDims ? [viewportDims[0], viewportDims[1]] : [this.maxTexSize, this.maxTexSize];
      this.nativeDeviceLimits = {
        MAX_RENDERBUFFER_SIZE: this.maxRenderbufferSize,
        MAX_TEXTURE_SIZE: this.maxTexSize,
        MAX_VIEWPORT_DIMS: this.maxViewportDims.slice(),
        MAX_SAMPLES: this.maxSamples
      };
      if (FORCE_MAX_SIZE !== null) {
        this.maxRenderbufferSize = Math.min(this.maxRenderbufferSize, FORCE_MAX_SIZE);
        this.maxTexSize = Math.min(this.maxTexSize, FORCE_MAX_SIZE);
        this.maxViewportDims = this.maxViewportDims.map((v) => Math.min(v, FORCE_MAX_SIZE));
      }
      if (FORCE_MAX_SAMPLES !== null) this.maxSamples = Math.min(this.maxSamples, FORCE_MAX_SAMPLES);
      this.fboError = null;

      this.progs.scene = this.compileProgram(SHADERS.sceneVS, SHADERS.sceneFS);
      this.progs.skin = this.compileProgram(SHADERS.skinVS, SHADERS.sceneFS);
      this.progs.shadow = this.compileProgram(SHADERS.shadowVS, SHADERS.shadowFS);
      this.progs.skinShadow = this.compileProgram(SHADERS.skinShadowVS, SHADERS.shadowFS);
      this.progs.particle = this.compileProgram(SHADERS.particleVS, SHADERS.particleFS);
      this.progs.post = this.compileProgram(SHADERS.postVS, SHADERS.postFS);
      this.progs.bloomBright = this.compileProgram(SHADERS.postVS, SHADERS.bloomBrightFS);
      this.progs.bloomBlur = this.compileProgram(SHADERS.postVS, SHADERS.bloomBlurFS);
      this.progs.probe = this.compileProgram(SHADERS.postVS, SHADERS.probeFS);

      this.buildSceneLayouts();
      this.buildMeshes();
      this.buildTextures();
      this.buildProbeFBO();
      // Programs are assigned into the existing progs object rather than replacing it.
      this.progs = this.progs;
      for (const field of GL_CACHE_FIELDS) {
        if (this[field] != null && this.glCacheGenerations[field] === undefined) {
          this[field] = this[field];
        }
      }
      this.initializedGeneration = this.contextGeneration;
      this.startSyntheticInput();
    }

    compileProgram(vsSrc, fsSrc) {
      const gl = this.gl;
      const mk = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(s));
        }
        return s;
      };
      const p = gl.createProgram();
      const vs = mk(gl.VERTEX_SHADER, vsSrc);
      const fs = mk(gl.FRAGMENT_SHADER, fsSrc);
      this.attachContextHandles(p, [vs, fs]);
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
      }
      return p;
    }

    uploadMesh(data) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data.verts, gl.STATIC_DRAW);
      const ebo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);
      gl.bindVertexArray(null);
      this.attachContextHandles(vao, [vbo, ebo]);
      return { vao, indexCount: data.indices.length, tris: data.tris, ctxGen: this.contextGeneration };
    }

    buildMeshes() {
      const SC = window.S26TrueTestScenes;
      const gl = this.gl;
      this.meshes = {
        wallSlab:   this.uploadMesh(SC.buildBoxMesh(1, 1, 1, 4, 4, 4, 0.5)),
        stoneBlock: this.uploadMesh(SC.buildBoxMesh(1, 1, 1, 2, 2, 2, 0.6)),
        pillar:     this.uploadMesh(SC.buildCylinderMesh(1.0, 0.92, 1.0, 18, 6, true)),
        arch:       this.uploadMesh(SC.buildArchMesh(5.6, 2.0, 0.52, 0.72, 18)),
        torchBowl:  this.uploadMesh(SC.buildCylinderMesh(0.55, 1.0, 1.0, 12, 3, false)),
        flameCore:  this.uploadMesh(SC.buildCylinderMesh(0.95, 0.05, 1.0, 10, 4, false)),
        quad:       this.uploadMesh(SC.buildQuadMesh(1, 1)),
        towerBody:  this.uploadMesh(SC.buildCylinderMesh(2.2, 1.85, 10.4, 20, 8, false)),
        trunk:      this.uploadMesh(SC.buildCylinderMesh(1.0, 0.55, 1.0, 10, 4, false)),
        foliageHi:  this.uploadMesh(SC.buildFoliageClusterMesh(0xF011, 24)),
        foliageLo:  this.uploadMesh(SC.buildFoliageClusterMesh(0xF012, 8)),
        waterPlane: this.uploadMesh(SC.buildGridPlaneMesh(44, 44, 24, 24, null, 0.15)),
        mountainA:  this.uploadMesh(SC.buildMountainMesh(0xB101, 22, 28, 18, 10)),
        mountainB:  this.uploadMesh(SC.buildMountainMesh(0xB202, 18, 22, 16, 8)),
        skyDome:    this.uploadMesh(SC.buildSkyDomeMesh(140, 24, 12)),
        arenaFloor: this.uploadMesh(SC.buildCylinderMesh(1.0, 1.0, 1.0, 36, 2, false)),
        spellRing:  this.uploadMesh(SC.buildTorusMesh(1.0, 0.075, 28, 10)),
        rockHi:     this.uploadMesh(SC.buildRockData(24, 32, 31)),  // 1536 tris
        rockMed:    this.uploadMesh(SC.buildRockData(16, 24, 31)),  // 768 tris (exact game-scene.html rock)
        rockLo:     this.uploadMesh(SC.buildRockData(8, 16, 37)),   // 256 tris
        strip:      this.uploadMesh(SC.buildStripMesh(4096))
      };

      // Scene B terrain chunks: 3 real LOD levels per chunk (LOD0=24x24, LOD1=12x12, LOD2=6x6)
      this.terrainMeshes = this.sceneData.B.terrainChunks.map((ch) => {
        const hFn = (lx, lz) => SC.terrainHeightB(ch.cx + lx, ch.cz + lz);
        return {
          cx: ch.cx, cz: ch.cz,
          model: SC.makeModel(ch.cx, 0, ch.cz, 0, 0, 0, 1, 1, 1),
          lods: [
            this.uploadMesh(SC.buildGridPlaneMesh(ch.size, ch.size, 24, 24, hFn, 0.16)), // 1152 tris
            this.uploadMesh(SC.buildGridPlaneMesh(ch.size, ch.size, 12, 12, hFn, 0.16)), // 288 tris
            this.uploadMesh(SC.buildGridPlaneMesh(ch.size, ch.size, 6, 6, hFn, 0.16))    // 72 tris
          ]
        };
      });

      // 56-bone GPU-skinned humanoid mesh from game-scene.html
      const sd = SC.buildSkinMeshData();
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, sd.posNorm, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      const jbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, jbo);
      gl.bufferData(gl.ARRAY_BUFFER, sd.joints, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, false, 0, 0);
      const wbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, wbo);
      gl.bufferData(gl.ARRAY_BUFFER, sd.weights, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0);
      const ebo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sd.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.attachContextHandles(vao, [vbo, jbo, wbo, ebo]);
      this.skinMesh = { vao, indexCount: sd.indices.length, tris: sd.tris, ctxGen: this.contextGeneration };
      this.boneTex = null;
      this.boneTexChars = 0;
    }

    ensureBoneTex(numChars) {
      const gl = this.gl;
      const SC = window.S26TrueTestScenes;
      const n = Math.max(6, numChars);
      if (this.boneTex && this.glCacheGenerations.boneTex !== this.contextGeneration) {
        this.boneTex = null;
        this.boneTexChars = 0;
      }
      if (this.boneTex && this.boneTexChars === n) return;
      if (this.boneTex) gl.deleteTexture(this.boneTex);
      const nb = SC.SKEL.length;
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, nb * 4, n);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.boneTex = t;
      this.boneTexChars = n;
      this.boneData = new Float32Array(n * nb * 16);
      this.boneWorld = new Float32Array(nb * 16);
      this.boneLoc = new Float32Array(16);
    }

    makeMipTex(sz, data, clamp) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, sz, sz, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const wrap = clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      if (this.extAniso) {
        const maxA = gl.getParameter(this.extAniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
        gl.texParameterf(gl.TEXTURE_2D, this.extAniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(CONFIG.PRESET.aniso, maxA));
      }
      return tex;
    }

    buildTextures() {
      const gl = this.gl;
      const SC = window.S26TrueTestScenes;
      const sz = QUICK_MODE ? 128 : Math.min(this.maxTexSize, Math.min(1024, CONFIG.PRESET.tex));
      const pat = SC.stonePattern(sz);
      this.albedoTex = this.makeMipTex(sz, pat.col, false);
      this.normalTex = this.makeMipTex(sz, pat.nrm, false);
      const subSz = QUICK_MODE ? 128 : 512;
      this.foliageTex = this.makeMipTex(subSz, SC.foliageData(subSz), true);
      this.glassTex = this.makeMipTex(subSz, SC.stainedGlassData(subSz), true);
      this.smokeTex = this.makeMipTex(subSz, SC.smokeData(subSz), false);

      // 512x2 RGBA32F light data texture (row 0 = xyz + radius, row 1 = rgb + intensity)
      const ltex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, ltex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, 2, 0, gl.RGBA, gl.FLOAT, new Float32Array(512 * 2 * 4));
      this.lightTex = ltex;

      // B2: 1024x2 RGBA32F clustered light index texture (16x4x16 clusters, up to 8 lights/cluster)
      const ctex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, ctex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const initCl = new Float32Array(1024 * 2 * 4);
      initCl.fill(-1.0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1024, 2, 0, gl.RGBA, gl.FLOAT, initCl);
      this.clusterTex = ctex;

      // B2: 16x4x16 RGBA16F 3D directional light probe irradiance & dominant-direction volumes
      const makeProbe3D = () => {
        const t3 = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_3D, t3);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 16, 4, 16, 0, gl.RGBA, gl.FLOAT, new Float32Array(16 * 4 * 16 * 4));
        return t3;
      };
      this.probeIrrTex = makeProbe3D();
      this.probeDirTex = makeProbe3D();
      this.lightBakeKey = null;
    }

    bakeLightingStructures(sceneId, sd, numLights) {
      const gl = this.gl;
      const tiers = computeLightTiers(numLights);
      this.lastLightTiers = tiers;
      const key = this.contextGeneration + ':' + sceneId + ':' + tiers.authored_lights;
      if (this.lightBakeKey === key && this.clusterTex && this.probeIrrTex && this.probeDirTex) return tiers;

      const bounds = sceneId === 'A'
        ? { min: [-6, -1, -36], max: [6, 7, 26], falloff: 0.34, heroK: 0.36 }
        : (sceneId === 'B'
          ? { min: [-42, -4, -42], max: [42, 24, 42], falloff: 0.18, heroK: 0.16 }
          : { min: [-22, -2, -22], max: [22, 14, 22], falloff: 0.24, heroK: 0.30 });

      const sizeX = bounds.max[0] - bounds.min[0];
      const sizeY = bounds.max[1] - bounds.min[1];
      const sizeZ = bounds.max[2] - bounds.min[2];
      this.sceneLightGrid = { min: bounds.min, invSize: [1 / sizeX, 1 / sizeY, 1 / sizeZ] };

      const GX = 16, GY = 4, GZ = 16;
      const dx = sizeX / GX, dy = sizeY / GY, dz = sizeZ / GZ;
      const lights = sd.lights;
      const authored = tiers.authored_lights;
      const liveEnd = tiers.live_shadowed_lights;
      const clustEnd = liveEnd + tiers.clustered_lights;
      const extraScale = 1.0 / Math.max(authored - 12, 1.0);

      const clusterData = new Float32Array(1024 * 2 * 4);
      clusterData.fill(-1.0);
      const irrData = new Float32Array(GX * GY * GZ * 4);
      const dirData = new Float32Array(GX * GY * GZ * 4);

      const bestIdx = new Int32Array(8);
      const bestScore = new Float32Array(8);

      for (let cz = 0; cz < GZ; cz++) {
        const z0 = bounds.min[2] + cz * dz, z1 = z0 + dz, zc = 0.5 * (z0 + z1);
        for (let cy = 0; cy < GY; cy++) {
          const y0 = bounds.min[1] + cy * dy, y1 = y0 + dy, yc = 0.5 * (y0 + y1);
          for (let cx = 0; cx < GX; cx++) {
            const x0 = bounds.min[0] + cx * dx, x1 = x0 + dx, xc = 0.5 * (x0 + x1);

            let nFound = 0;
            for (let i = liveEnd; i < clustEnd; i++) {
              const p = i * 4, c = (512 + i) * 4;
              const lx = lights[p], ly = lights[p + 1], lz = lights[p + 2], lr = lights[p + 3];
              const qx = lx < x0 ? x0 - lx : (lx > x1 ? lx - x1 : 0);
              const qy = ly < y0 ? y0 - ly : (ly > y1 ? ly - y1 : 0);
              const qz = lz < z0 ? z0 - lz : (lz > z1 ? lz - z1 : 0);
              if (qx * qx + qy * qy + qz * qz > lr * lr) continue;
              const ddx = lx - xc, ddy = ly - yc, ddz = lz - zc;
              const dist2 = ddx * ddx + ddy * ddy + ddz * ddz + 0.35;
              const gain = i < 12 ? bounds.heroK : (0.14 * extraScale);
              const score = (lights[c + 3] * gain) / (1.0 + dist2 * bounds.falloff);
              if (nFound < 8) {
                bestIdx[nFound] = i;
                bestScore[nFound] = score;
                nFound++;
              } else {
                let minSlot = 0;
                for (let s = 1; s < 8; s++) if (bestScore[s] < bestScore[minSlot]) minSlot = s;
                if (score > bestScore[minSlot]) {
                  bestIdx[minSlot] = i;
                  bestScore[minSlot] = score;
                }
              }
            }
            const cIdx = (cy * GZ + cz) * GX + cx;
            for (let s = 0; s < nFound; s++) {
              const row = s < 4 ? 0 : 1;
              const ch = s & 3;
              clusterData[(row * 1024 + cIdx) * 4 + ch] = bestIdx[s];
            }

            let irR = 0, irG = 0, irB = 0;
            let dxSum = 0, dySum = 0, dzSum = 0, wSum = 0;
            for (let i = clustEnd; i < authored; i++) {
              const p = i * 4, c = (512 + i) * 4;
              const ddx = lights[p] - xc, ddy = lights[p + 1] - yc, ddz = lights[p + 2] - zc;
              const dist2 = ddx * ddx + ddy * ddy + ddz * ddz + 0.35;
              const gain = i < 12 ? bounds.heroK : (0.14 * extraScale);
              const att = (lights[c + 3] * gain) / (1.0 + dist2 * bounds.falloff);
              if (att <= 0.0002) continue;
              const r = lights[c] * att, g = lights[c + 1] * att, b = lights[c + 2] * att;
              irR += r; irG += g; irB += b;
              const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
              const invD = 1.0 / Math.sqrt(dist2);
              dxSum += ddx * invD * lum;
              dySum += ddy * invD * lum;
              dzSum += ddz * invD * lum;
              wSum += lum;
            }
            const o3 = ((cz * GY + cy) * GX + cx) * 4;
            irrData[o3] = irR;
            irrData[o3 + 1] = irG;
            irrData[o3 + 2] = irB;
            irrData[o3 + 3] = wSum;
            if (wSum > 0.0001) {
              const dLen = Math.sqrt(dxSum * dxSum + dySum * dySum + dzSum * dzSum);
              if (dLen > 0.0001) {
                dirData[o3] = dxSum / dLen;
                dirData[o3 + 1] = dySum / dLen;
                dirData[o3 + 2] = dzSum / dLen;
                dirData[o3 + 3] = Math.min(1.0, dLen / wSum);
              } else {
                dirData[o3] = 0; dirData[o3 + 1] = 1; dirData[o3 + 2] = 0; dirData[o3 + 3] = 0;
              }
            } else {
              dirData[o3] = 0; dirData[o3 + 1] = 1; dirData[o3 + 2] = 0; dirData[o3 + 3] = 0;
            }
          }
        }
      }

      gl.bindTexture(gl.TEXTURE_2D, this.clusterTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, 2, gl.RGBA, gl.FLOAT, clusterData);
      gl.bindTexture(gl.TEXTURE_3D, this.probeIrrTex);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, GX, GY, GZ, gl.RGBA, gl.FLOAT, irrData);
      gl.bindTexture(gl.TEXTURE_3D, this.probeDirTex);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, GX, GY, GZ, gl.RGBA, gl.FLOAT, dirData);
      this.lightBakeKey = key;
      return tiers;
    }

    deviceLimitInfo() {
      return {
        MAX_RENDERBUFFER_SIZE: this.maxRenderbufferSize,
        MAX_TEXTURE_SIZE: this.maxTexSize,
        MAX_VIEWPORT_DIMS: this.maxViewportDims.slice(),
        MAX_SAMPLES: this.maxSamples,
        limit: Math.min(this.maxRenderbufferSize, this.maxTexSize)
      };
    }

    auxiliaryFBOLimit() {
      return Math.max(1, Math.min(this.maxRenderbufferSize, this.maxTexSize, this.maxViewportDims[0], this.maxViewportDims[1]));
    }

    checkFBO(fbo, name, isDefault) {
      const gl = this.gl;
      const prevDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
      const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      let status = 0;
      try {
        if (fbo || isDefault) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo || null);
          status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        }
        if (FORCE_INCOMPLETE_FBO === name) status = gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
      } finally {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevDraw);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead);
      }
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        const names = {
          main: 'main MSAA', resolve: 'resolve', shadow: 'shadow',
          bloom0: 'bloom 0', bloom1: 'bloom 1', probe: 'probe', post: 'post-process'
        };
        const label = names[name] || name;
        const err = new Error('Refusing to run: ' + label + ' framebuffer is incomplete (status 0x' +
          Number(status || 0).toString(16) + '). No scored frames will be recorded for this attempt, and ladder progress is stopped.');
        err.code = 'FBO_INCOMPLETE';
        err.fbo = name;
        err.fboStatus = status;
        err.bufferInfo = this.bufferInfo ? clone(this.bufferInfo) : this.deviceLimitInfo();
        this.fboError = err;
        throw err;
      }
    }

    verifyAllFBOs() {
      if (this.fboError) throw this.fboError;
      if (this.contextLost || this.gl.isContextLost()) return;
      if (this.fbo) {
        this.checkFBO(this.fbo.msaaFbo, 'main');
        this.checkFBO(this.fbo.resolveFbo, 'resolve');
      }
      if (this.shadowFbo) this.checkFBO(this.shadowFbo.fbo, 'shadow');
      if (this.probeFbo) this.checkFBO(this.probeFbo.fbo, 'probe');
      if (this.bloomFbo) {
        this.bloomFbo.targets.forEach((t, i) => this.checkFBO(t.fbo, 'bloom' + i));
      }
      this.checkFBO(null, 'post', true);
    }

    prepareFBOs(S) {
      this.ensureFBOs(S);
      if (S.bloom > 0) {
        const gl = this.gl;
        const unit = gl.getParameter(gl.ACTIVE_TEXTURE);
        const tex = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
        const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        try {
          this.ensureBloomFBOs();
        } finally {
          gl.activeTexture(unit);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
        }
      }
      this.verifyAllFBOs();
    }

    buildProbeFBO() {
      const gl = this.gl;
      this.probeRequestedSize = QUICK_MODE ? 128 : 512;
      const sz = Math.min(this.probeRequestedSize, this.auxiliaryFBOLimit());
      const fbo = gl.createFramebuffer();
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sz, sz, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.checkFBO(fbo, 'probe');
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.probeFbo = { fbo, tex, size: sz, ctxGen: this.contextGeneration };
    }

    buildSceneLayouts() {
      const SC = window.S26TrueTestScenes;
      this.sceneData.A = SC.buildSceneA(CONFIG.SCENES.A.seed);
      this.sceneData.B = SC.buildSceneB(CONFIG.SCENES.B.seed);
      this.sceneData.C = SC.buildSceneC(CONFIG.SCENES.C.seed);
      this.sceneData.BRIDGE = this.sceneData.A;
    }

    ensureFBOs(S) {
      this.ensureCurrentContext();
      const gl = this.gl;
      if (this.fboError) throw this.fboError;
      const previousBufferInfo = this.bufferInfo;
      const dpr = window.devicePixelRatio || 1;
      const cssW = Math.max(320, window.innerWidth || 412);
      const cssH = Math.max(320, window.innerHeight || 915);
      const fixedQuickSize = QUICK_MODE && FORCE_MAX_SIZE === null;
      const fullW = fixedQuickSize ? 320 : Math.round(cssW * dpr);
      const fullH = fixedQuickSize ? 180 : Math.round(cssH * dpr);
      const requestedW = Math.max(64, Math.round(fullW * S.res));
      const requestedH = Math.max(64, Math.round(fullH * S.res));
      const rawW = (fixedQuickSize ? 320 : cssW * dpr) * S.res;
      const rawH = (fixedQuickSize ? 180 : cssH * dpr) * S.res;
      const sizeLimit = Math.min(this.maxRenderbufferSize, this.maxTexSize);
      const maxW = Math.max(1, Math.min(sizeLimit, this.maxViewportDims[0]));
      const maxH = Math.max(1, Math.min(sizeLimit, this.maxViewportDims[1]));
      let bufW = requestedW;
      let bufH = requestedH;
      const capReasons = [];
      if (requestedW > maxW || requestedH > maxH || rawW > maxW || rawH > maxH) {
        const scale = Math.min(1, maxW / requestedW, maxH / requestedH);
        bufW = Math.max(1, Math.min(maxW, Math.floor(requestedW * scale)));
        bufH = Math.max(1, Math.min(maxH, Math.floor(requestedH * scale)));
        capReasons.push('drawing_buffer_size');
      }
      const useMSAA = !QUICK_MODE || FORCE_MAX_SAMPLES !== null;
      const requestedSamples = useMSAA ? S.msaa : 0;
      if (requestedSamples > this.maxSamples) capReasons.push('msaa_samples');
      const requestedShadow = QUICK_MODE ? 256 : S.shadows;
      const auxLimit = this.auxiliaryFBOLimit();
      if (requestedShadow > auxLimit) capReasons.push('shadow_size');
      if (requestedShadow * 2 > auxLimit) capReasons.push('shadow_atlas_size');
      if (this.probeRequestedSize > auxLimit) capReasons.push('probe_size');
      this.bufferInfo = Object.assign(this.deviceLimitInfo(), {
        res: S.res,
        requested_size: { width: requestedW, height: requestedH },
        actual_size: { width: bufW, height: bufH },
        requested_msaa: requestedSamples,
        actual_msaa: useMSAA ? Math.min(S.msaa, this.maxSamples) : 0,
        requested_shadow_size: requestedShadow,
        actual_shadow_size: Math.min(requestedShadow, auxLimit),
        requested_shadow_atlas_size: requestedShadow * 2,
        actual_shadow_atlas_size: Math.min(requestedShadow, Math.floor(auxLimit / 2)) * 2,
        requested_probe_size: this.probeRequestedSize,
        actual_probe_size: this.probeFbo ? this.probeFbo.size : null,
        device_limit_capped: capReasons.length > 0,
        cap_reasons: capReasons,
        flags: capReasons.length ? ['device_limit_capped', 'lower_bound'] : [],
        lower_bound: capReasons.length > 0,
        pass_at_stated_res: capReasons.length === 0
      });
      if (FORCE_MAX_SIZE !== null || FORCE_MAX_SAMPLES !== null) {
        this.bufferInfo.forced_limits = true;
        this.bufferInfo.native_device_limits = clone(this.nativeDeviceLimits);
      }

      const canvasResized = this.cv.width !== bufW || this.cv.height !== bufH;
      if (canvasResized) {
        this.cv.width = bufW;
        this.cv.height = bufH;
      }
      this.bufferInfo.actual_size = { width: this.cv.width, height: this.cv.height };
      if (this.hudCv.width !== cssW || this.hudCv.height !== cssH) {
        this.hudCv.width = cssW;
        this.hudCv.height = cssH;
      }

      const samples = useMSAA ? Math.min(S.msaa, this.maxSamples) : 0;
      if (this.fbo && this.fbo.ctxGen !== this.contextGeneration) this.fbo = null;
      if (this.shadowFbo && this.shadowFbo.ctxGen !== this.contextGeneration) this.shadowFbo = null;
      if (this.shadowAtlas && this.shadowAtlas.ctxGen !== this.contextGeneration) this.shadowAtlas = null;
      if (!this.fbo || this.fbo.w !== bufW || this.fbo.h !== bufH || this.fbo.samples !== samples) {
        if (this.fbo) {
          gl.deleteFramebuffer(this.fbo.msaaFbo);
          gl.deleteFramebuffer(this.fbo.resolveFbo);
          gl.deleteRenderbuffer(this.fbo.colorRb);
          gl.deleteRenderbuffer(this.fbo.depthRb);
          gl.deleteTexture(this.fbo.colorTex);
        }
        const msaaFbo = gl.createFramebuffer();
        const colorRb = gl.createRenderbuffer();
        const depthRb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, colorRb);
        if (samples > 0) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, bufW, bufH);
        else gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, bufW, bufH);
        gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
        if (samples > 0) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, bufW, bufH);
        else gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, bufW, bufH);
        gl.bindFramebuffer(gl.FRAMEBUFFER, msaaFbo);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colorRb);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
        this.checkFBO(msaaFbo, 'main');

        const resolveFbo = gl.createFramebuffer();
        const colorTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, colorTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, bufW, bufH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, resolveFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
        this.checkFBO(resolveFbo, 'resolve');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.fbo = { msaaFbo, resolveFbo, colorRb, depthRb, colorTex, w: bufW, h: bufH, samples, ctxGen: this.contextGeneration };
      }

      const shSize = Math.min(requestedShadow, auxLimit);
      if (!this.shadowFbo || this.shadowFbo.size !== shSize) {
        if (this.shadowFbo) {
          gl.deleteFramebuffer(this.shadowFbo.fbo);
          gl.deleteTexture(this.shadowFbo.tex);
        }
        const fbo = gl.createFramebuffer();
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, shSize, shSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
        this.checkFBO(fbo, 'shadow');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.shadowFbo = { fbo, tex, size: shSize, ctxGen: this.contextGeneration };
      }
      // Live-light shadow atlas: 2x2 tiles, each tile = preset shadow resolution (2048 at the floor),
      // so the atlas is 2 * shSize. One perspective shadow view per live key light, derived from that light.
      const atlasTile = Math.min(shSize, Math.floor(auxLimit / 2));
      const atlasSize = atlasTile * 2;
      if (!this.shadowAtlas || this.shadowAtlas.size !== atlasSize) {
        if (this.shadowAtlas) {
          gl.deleteFramebuffer(this.shadowAtlas.fbo);
          gl.deleteTexture(this.shadowAtlas.tex);
        }
        const afbo = gl.createFramebuffer();
        const atex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, atex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, atlasSize, atlasSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, afbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, atex, 0);
        this.checkFBO(afbo, 'shadow');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.shadowAtlas = { fbo: afbo, tex: atex, size: atlasSize, tile: atlasTile, ctxGen: this.contextGeneration };
      }
      if (this.onBufferChange && (canvasResized || !previousBufferInfo ||
          canonicalJson(previousBufferInfo) !== canonicalJson(this.bufferInfo))) {
        this.onBufferChange();
      }
      this.verifyAllFBOs();
    }

    ensureParticles(count, sceneId) {
      const gl = this.gl;
      const SC = window.S26TrueTestScenes;
      const sc = sceneId || this.activeScene || 'A';
      const target = QUICK_MODE ? Math.min(count, 600) : count;
      if (this.particleVao && this.glCacheGenerations.particleVao !== this.contextGeneration) {
        this.particleVao = null;
        this.particleBuf = null;
        this.particleCount = 0;
        this.particleScene = null;
      }
      if (this.particleVao && this.particleCount === target && this.particleScene === sc) return;
      if (this.particleVao) {
        gl.deleteVertexArray(this.particleVao);
        gl.deleteBuffer(this.particleBuf);
      }
      const arr = SC.buildSceneParticles(sc, target, this.sceneData[sc]);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
      gl.bindVertexArray(null);
      this.particleVao = vao;
      this.particleBuf = buf;
      this.particleCount = target;
      this.particleScene = sc;
    }

    applySettings(S, sceneId) {
      this.appliedS = clone(S);
      this.activeScene = sceneId || this.activeScene;
      this.prepareFBOs(S);
      this.ensureParticles(S.particles, this.activeScene);

      // Upload scene lights into RGBA32F texture & build B2 cluster + 3D probe volume
      const gl = this.gl;
      const sd = this.sceneData[this.activeScene] || this.sceneData.A;
      gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 2, gl.RGBA, gl.FLOAT, sd.lights);
      this.bakeLightingStructures(this.activeScene || 'A', sd, S.lights);

      // Ensure 2-worker 60 Hz game logic load matches S.bodies
      if (GLL && this.logicBodiesRunning !== S.bodies) {
        if (GLL.isRunning()) GLL.stop();
        const perW = Math.max(10, Math.min(2500, Math.round(S.bodies / 2)));
        GLL.start({ bodiesPerWorker: perW, tickHz: 60 });
        this.logicBodiesRunning = S.bodies;
      }
    }

    unlockAudio() {
      if (this.audioCtx) {
        if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        const ctx = new AC();
        const master = ctx.createGain();
        master.gain.value = 0.0001; // near-silent spatialized 24-voice load
        master.connect(ctx.destination);
        for (let i = 0; i < 24; i++) {
          const osc = ctx.createOscillator();
          const pan = ctx.createPanner();
          pan.panningModel = 'HRTF';
          const ang = (i / 24) * Math.PI * 2;
          pan.positionX.value = Math.cos(ang) * 6;
          pan.positionY.value = 1.5;
          pan.positionZ.value = Math.sin(ang) * 6;
          osc.frequency.value = 110 + (i * 19);
          osc.connect(pan);
          pan.connect(master);
          osc.start();
        }
        this.audioCtx = ctx;
        this.audioVoices = 24;
      } catch (_) {}
    }

    startSyntheticInput() {
      if (this.synthInputTimer) return;
      let idx = 0;
      this.synthInputTimer = setInterval(() => {
        this.synthInputRing[idx % 60] = Math.sin(idx * 0.21) * 0.5 + 0.5;
        idx++;
      }, 33);
    }

    runMainThreadSkinning(charCount, tSec) {
      const bonesPerChar = 16;
      const vertsPerChar = 180;
      let acc = 0;
      for (let c = 0; c < charCount; c++) {
        const phase = tSec * 2.2 + c * 1.1;
        const s = Math.sin(phase), co = Math.cos(phase);
        for (let b = 0; b < bonesPerChar; b++) {
          const o = ((c * bonesPerChar + b) % 64) * 16;
          this.skinBones[o] = co; this.skinBones[o + 5] = 1; this.skinBones[o + 10] = co;
          this.skinBones[o + 2] = s; this.skinBones[o + 8] = -s; this.skinBones[o + 15] = 1;
        }
        for (let v = 0; v < vertsPerChar; v++) {
          const vi = (v * 3) % this.skinVerts.length;
          const x = Math.sin(v + c) * co - Math.cos(v) * s;
          this.skinVerts[vi] = x;
          acc += x;
        }
      }
      return acc;
    }

    stepStreaming(sceneId) {
      const sc = CONFIG.SCENES[sceneId] || CONFIG.SCENES.A;
      const bytes = QUICK_MODE ? Math.min(sc.streamBytesPerLoop, 64 * 1024) : sc.streamBytesPerLoop;
      if (bytes <= 0) { this.streamBytesThisLoop = 0; return 0; }
      const chunk = new Uint8Array(bytes);
      chunk[0] = (Date.now() & 0xff);
      this.streamBufs.push(chunk);
      if (this.streamBufs.length > 2) this.streamBufs.shift();
      this.streamBytesThisLoop = bytes;
      return bytes;
    }

    renderClearFrame() {
      const gl = this.gl;
      if (!gl || this.contextLost) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.cv.width, this.cv.height);
      gl.clearColor(0.04, 0.07, 0.11, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }

    ensureBloomFBOs() {
      const gl = this.gl;
      if (this.fboError) throw this.fboError;
      const w = Math.max(1, Math.ceil(this.fbo.w / 2));
      const h = Math.max(1, Math.ceil(this.fbo.h / 2));
      if (this.bloomFbo && this.bloomFbo.ctxGen !== this.contextGeneration) this.bloomFbo = null;
      if (this.bloomFbo && this.bloomFbo.w === w && this.bloomFbo.h === h) return;
      if (this.bloomFbo) {
        for (const t of this.bloomFbo.targets) {
          gl.deleteFramebuffer(t.fbo);
          gl.deleteTexture(t.tex);
        }
      }
      const targets = [];
      for (let i = 0; i < 2; i++) {
        const fbo = gl.createFramebuffer();
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          this.checkFBO(fbo, 'bloom' + i);
        }
        if (FORCE_INCOMPLETE_FBO === 'bloom' + i) this.checkFBO(fbo, 'bloom' + i);
        targets.push({ fbo, tex });
      }
      this.bloomFbo = { w, h, targets, ctxGen: this.contextGeneration };
    }

    renderBloom(level) {
      const gl = this.gl;
      this.lastBloomWork = { level, iterations: 0, passes: 0, width: 0, height: 0, texture_taps_per_bloom_pixel: 0 };
      if (level <= 0) return;
      gl.activeTexture(gl.TEXTURE1);
      this.ensureBloomFBOs();
      const B = this.bloomFbo;
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      gl.viewport(0, 0, B.w, B.h);

      const bright = this.progs.bloomBright;
      gl.bindFramebuffer(gl.FRAMEBUFFER, B.targets[0].fbo);
      gl.useProgram(bright);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fbo.colorTex);
      gl.uniform1i(gl.getUniformLocation(bright, 'uSource'), 0);
      gl.uniform2f(gl.getUniformLocation(bright, 'uTexel'), 1 / this.fbo.w, 1 / this.fbo.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      const blur = this.progs.bloomBlur;
      gl.useProgram(blur);
      gl.uniform1i(gl.getUniformLocation(blur, 'uSource'), 0);
      const dir = gl.getUniformLocation(blur, 'uDirection');
      const iterations = Math.min(3, Math.max(0, Math.floor(level)));
      for (let i = 0; i < iterations; i++) {
        const spread = 1.0 + i * 0.75;
        gl.bindFramebuffer(gl.FRAMEBUFFER, B.targets[1].fbo);
        gl.bindTexture(gl.TEXTURE_2D, B.targets[0].tex);
        gl.uniform2f(dir, spread / B.w, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.bindFramebuffer(gl.FRAMEBUFFER, B.targets[0].fbo);
        gl.bindTexture(gl.TEXTURE_2D, B.targets[1].tex);
        gl.uniform2f(dir, 0, spread / B.h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      this.lastBloomWork = {
        level, iterations, passes: 1 + iterations * 2,
        width: B.w, height: B.h,
        texture_taps_per_bloom_pixel: 4 + iterations * 26
      };
    }

    harvestTimerQueries() {
      const gl = this.gl;
      if (!gl || !this.extTimer || this.contextLost) return;
      if (!this.bloomCollected) this.bloomCollected = [];
      while (this.pendingTimerQueries.length) {
        const item = this.pendingTimerQueries[0];
        if (item.ctxGen !== this.contextGeneration) {
          this.pendingTimerQueries.shift(); // stale queries belonged to a lost context
          continue;
        }
        const last = item.parts[item.parts.length - 1].q;
        const avail = gl.getQueryParameter(last, gl.QUERY_RESULT_AVAILABLE);
        const disjoint = gl.getParameter(this.extTimer.GPU_DISJOINT_EXT);
        if (!avail) break;
        this.pendingTimerQueries.shift();
        let total = 0;
        let bloom = 0;
        for (const part of item.parts) {
          if (!disjoint) {
            const ms = gl.getQueryParameter(part.q, gl.QUERY_RESULT) / 1e6;
            total += ms;
            if (part.bloom) bloom += ms;
          }
          gl.deleteQuery(part.q);
        }
        if (!disjoint && item.generation === (this.bloomGeneration || 0)) {
          this.bloomCollected.push({ level: item.level, ms: item.level > 0 ? bloom : 0 });
        }
        if (!disjoint) {
          this.gpuTimeSamplesMs.push(total);
          if (this.gpuTimeSamplesMs.length > 600) this.gpuTimeSamplesMs.shift();
        }
      }
    }

    renderSceneFrame(sceneId, S, tSec, hudInfo) {
      const gl = this.gl;
      const SC = window.S26TrueTestScenes;
      if (this.fboError) throw this.fboError;
      if (!gl || this.contextLost) return null;
      this.ensureCurrentContext();

      this.harvestTimerQueries();

      let timerQ = null;
      if (this.extTimer && this.pendingTimerQueries.length < 4) {
        timerQ = gl.createQuery();
        gl.beginQuery(this.extTimer.TIME_ELAPSED_EXT, timerQ);
      }

      // Main-thread character skinning workload
      this.runMainThreadSkinning(S.chars, tSec);

      const sd = this.sceneData[sceneId] || this.sceneData.A;
      const cam = evalCamera(sceneId, tSec);
      const aspect = this.fbo.w / Math.max(1, this.fbo.h);
      const proj = perspective(55 * Math.PI / 180, aspect, 0.3, 300);
      const view = lookAt(cam.eye, cam.ctr, [0, 1, 0]);
      const vp = mul4(proj, view);

      // Directional / sun shadow VP stays as the scene key-light map used by the sun term.
      // The 4 live key lights use a separate atlas whose views are derived from those lights.
      const liveShadowVPs = [];
      {
        const lightsArr = sd.lights;
        const focus = sceneId === 'A' ? [0.0, 1.6, -4.0] : (sceneId === 'B' ? [0.0, 2.0, 0.0] : [0.0, 1.4, 0.0]);
        const sceneRadius = sceneId === 'A' ? 34.0 : (sceneId === 'B' ? 58.0 : 26.0);
        const nLive = Math.min(4, (S.lights || 161));
        for (let li = 0; li < 4; li++) {
          const p = li * 4;
          let lx = lightsArr[p], ly = lightsArr[p + 1], lz = lightsArr[p + 2];
          let dx = focus[0] - lx, dy = focus[1] - ly, dz = focus[2] - lz;
          let dist = Math.hypot(dx, dy, dz);
          if (!(dist > 0.4) || li >= nLive) {
            dx = 0.2; dy = -1.0; dz = 0.15; dist = Math.hypot(dx, dy, dz);
          }
          const fov = Math.min(2.6, Math.max(0.7, 2.0 * Math.atan(sceneRadius / Math.max(dist, 1.0))));
          const near = Math.max(0.25, dist * 0.04);
          const far = dist + sceneRadius * 1.6;
          const up = Math.abs(dy / dist) > 0.92 ? [0, 0, 1] : [0, 1, 0];
          liveShadowVPs.push(mul4(
            perspective(fov, 1, near, far),
            lookAt([lx, ly, lz], [lx + dx, ly + dy, lz + dz], up)
          ));
        }
      }

      // Scene-specific shadow light VP (Scene A casts shadows from flickering torchlight!)
      let lightVP;
      if (sceneId === 'A') {
        const fx = Math.sin(tSec * 13.7) * 0.14;
        const fy = Math.cos(tSec * 9.3) * 0.08;
        lightVP = mul4(
          perspective(92 * Math.PI / 180, 1, 0.5, 65),
          lookAt([2.35 + fx, 2.75 + fy, 14.0], [-0.4, 1.4, -10.0], [0, 1, 0])
        );
      } else if (sceneId === 'B') {
        lightVP = mul4(perspective(72 * Math.PI / 180, 1, 2, 160), lookAt([38, 34, -46], [0, 2, 0], [0, 1, 0]));
      } else {
        lightVP = mul4(perspective(75 * Math.PI / 180, 1, 1, 90), lookAt([12, 22, 14], [0, 1, 0], [0, 1, 0]));
      }

      // Scene C: animate 56-bone combat characters on CPU & upload RGBA32F bone texture
      let combatChars = null;
      let handWorlds = null;
      if (sceneId === 'C') {
        const baseChars = sd.characters;
        const wantChars = Math.max(6, Math.min(24, S.chars || 6));
        combatChars = [];
        for (let i = 0; i < wantChars; i++) {
          const b = baseChars[i % baseChars.length];
          if (i < baseChars.length) {
            combatChars.push(b);
          } else {
            const ang = (i / wantChars) * Math.PI * 2;
            combatChars.push({
              x: Math.cos(ang) * 6.8, y: 0, z: Math.sin(ang) * 6.8,
              yaw: Math.atan2(-Math.cos(ang), -Math.sin(ang)),
              style: b.style, phase: b.phase + i, tint: b.tint, weapon: b.weapon, weaponCol: b.weaponCol
            });
          }
        }
        this.ensureBoneTex(combatChars.length);
        handWorlds = SC.animateCombatChars(combatChars, tSec, this.boneData, this.boneWorld, this.boneLoc);
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, this.boneTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SC.SKEL.length * 4, combatChars.length, gl.RGBA, gl.FLOAT, this.boneData);
      }

      // Build ordered draw lists for this frame
      const opaqueList = [];
      const blendedList = [];
      const lodCounts = { lod0: 0, lod1: 0, lod2: 0 };

      // Hero items (with distance-based LOD on foliage in Scene B)
      const heroSrc = sd.hero || [];
      for (let i = 0; i < heroSrc.length; i++) {
        const it = heroSrc[i];
        let meshName = it.mesh;
        if (it.lodMesh && it.pos) {
          const d = Math.hypot(it.pos[0] - cam.eye[0], it.pos[2] - cam.eye[2]);
          if (d > 26) meshName = it.lodMesh;
        }
        opaqueList.push({
          mesh: this.meshes[meshName],
          mat: it.mat, model: it.model, color: it.color, uv: it.uv,
          shadow: !!it.shadow, noDepthWrite: !!it.noDepthWrite
        });
      }

      // Scene B: 64 terrain chunks with real 3-level distance LOD switching
      if (sceneId === 'B') {
        for (let i = 0; i < this.terrainMeshes.length; i++) {
          const ch = this.terrainMeshes[i];
          const d = Math.hypot(ch.cx - cam.eye[0], ch.cz - cam.eye[2]);
          const lodIdx = d < 28 ? 0 : (d < 54 ? 1 : 2);
          if (lodIdx === 0) lodCounts.lod0++;
          else if (lodIdx === 1) lodCounts.lod1++;
          else lodCounts.lod2++;
          opaqueList.push({
            mesh: ch.lods[lodIdx],
            mat: 5, model: ch.model, color: [1, 1, 1, 1], uv: [1, 1, 0, 0], shadow: false
          });
        }
      }

      // Scene C: dynamic spell core, spinning shockwave rings, energy beams, weapons & contact shadows
      if (sceneId === 'C' && handWorlds) {
        const pulse = 1.0 + 0.14 * Math.sin(tSec * 5.2);
        // Central glowing spell orb
        opaqueList.push({
          mesh: this.meshes.rockLo, mat: 4,
          model: SC.makeModel(0, 2.1, 0.4, tSec * 1.4, tSec * 2.1, 0, 0.20 * pulse, 0.20 * pulse, 0.20 * pulse),
          color: [0.55, 0.85, 1.15, 1], uv: [1, 1, 0, 0], shadow: false
        });
        // 3 spinning tilted spell shockwave rings
        opaqueList.push({
          mesh: this.meshes.spellRing, mat: 4,
          model: SC.makeModel(0, 2.1, 0.4, 0.55 + tSec * 0.9, tSec * 1.6, 0.3, 0.40 * pulse, 0.40 * pulse, 0.40 * pulse),
          color: [0.35, 1.15, 1.65, 1], uv: [1, 1, 0, 0], shadow: false
        });
        opaqueList.push({
          mesh: this.meshes.spellRing, mat: 4,
          model: SC.makeModel(0, 2.1, 0.4, -0.75, -tSec * 1.9, 0.65 + tSec * 0.7, 0.50, 0.50, 0.50),
          color: [1.55, 0.45, 1.45, 1], uv: [1, 1, 0, 0], shadow: false
        });
        opaqueList.push({
          mesh: this.meshes.spellRing, mat: 4,
          model: SC.makeModel(0, 2.1, 0.4, 1.15, tSec * 1.1, -0.5, 0.58, 0.58, 0.58),
          color: [1.55, 0.95, 0.28, 1], uv: [1, 1, 0, 0], shadow: false
        });

        // Weapons & shields attached to each fighter's hand bone + contact shadow disc
        for (let c = 0; c < combatChars.length; c++) {
          const ch = combatChars[c], hw = handWorlds[c];
          const rx = hw.r[12], ry = hw.r[13], rz = hw.r[14];
          const lx = hw.l[12], ly = hw.l[13], lz = hw.l[14];
          if (ch.weapon === 'sword') {
            opaqueList.push({
              mesh: this.meshes.stoneBlock, mat: 6,
              model: SC.makeModel(rx, ry + 0.48, rz, 0.35, ch.yaw, -0.45, 0.055, 1.45, 0.035),
              color: [ch.weaponCol[0], ch.weaponCol[1], ch.weaponCol[2], 1], uv: [1, 1, 0, 0], shadow: true
            });
          } else if (ch.weapon === 'staff') {
            opaqueList.push({
              mesh: this.meshes.trunk, mat: 0,
              model: SC.makeModel(rx, ry + 0.35, rz, 0.15, ch.yaw, 0.15, 0.075, 2.35, 0.075),
              color: [0.36, 0.26, 0.18, 1], uv: [1, 1, 0, 0], shadow: true
            });
            opaqueList.push({
              mesh: this.meshes.flameCore, mat: 4,
              model: SC.makeModel(rx, ry + 1.22, rz, 0, 0, 0, 0.16, 0.24, 0.16),
              color: [ch.weaponCol[0], ch.weaponCol[1], ch.weaponCol[2], 1], uv: [1, 1, 0, 0], shadow: false
            });
            // Arcane beam from caster's staff toward the central spell orb
            const bx = rx * 0.5, by = (ry + 1.15 + 2.1) * 0.5, bz = (rz + 0.4) * 0.5;
            const len = Math.hypot(rx, ry + 1.15 - 2.1, rz - 0.4);
            const yawB = Math.atan2(-rx, -(rz - 0.4));
            opaqueList.push({
              mesh: this.meshes.stoneBlock, mat: 4,
              model: SC.makeModel(bx, by, bz, 0, yawB, 0, 0.09, 0.09, len),
              color: [ch.weaponCol[0], ch.weaponCol[1], ch.weaponCol[2], 1], uv: [1, 1, 0, 0], shadow: false
            });
          } else {
            // Shield on left hand + spear on right hand
            opaqueList.push({
              mesh: this.meshes.stoneBlock, mat: 6,
              model: SC.makeModel(lx, ly + 0.12, lz, 0, ch.yaw, 0, 0.42, 0.58, 0.12),
              color: [ch.weaponCol[0], ch.weaponCol[1], ch.weaponCol[2], 1], uv: [1, 1, 0, 0], shadow: true
            });
            opaqueList.push({
              mesh: this.meshes.trunk, mat: 4,
              model: SC.makeModel(rx, ry + 0.45, rz, 0.8, ch.yaw, 0, 0.08, 2.05, 0.08),
              color: [0.95, 0.85, 0.55, 1], uv: [1, 1, 0, 0], shadow: true
            });
          }
          // Grounded contact shadow under each fighter
          blendedList.push({
            mesh: this.meshes.quad, mat: 8,
            model: SC.makeModel(hw.x, 0.03, hw.z, -Math.PI / 2, 0, 0, 1.25, 1.25, 1),
            color: [0.02, 0.02, 0.04, 0.62], uv: [1, 1, 0, 0],
            dist2: (hw.x - cam.eye[0]) ** 2 + (hw.z - cam.eye[2]) ** 2
          });
        }
      }

      // Scene blended items (sorted back-to-front by distance from camera)
      const bSrc = sd.blended || [];
      for (let i = 0; i < bSrc.length; i++) {
        const it = bSrc[i];
        const dx = it.model[12] - cam.eye[0], dy = it.model[13] - cam.eye[1], dz = it.model[14] - cam.eye[2];
        blendedList.push({
          mesh: this.meshes[it.mesh], mat: it.mat, model: it.model, color: it.color, uv: it.uv,
          dist2: dx * dx + dy * dy + dz * dz
        });
      }
      blendedList.sort((a, b) => b.dist2 - a.dist2);

      // Compute exact draw & triangle budget (exact S.draws = 1325, S.tris = 966079 at preset in full mode!)
      const charDraws = combatChars ? combatChars.length : 0;
      const charTris = charDraws * (this.skinMesh ? this.skinMesh.tris : 0);
      const particleDraws = 1;

      const targetDraws = QUICK_MODE ? Math.min(S.draws, Math.max(64, opaqueList.length + charDraws + blendedList.length + 1)) : S.draws;
      const targetTris = QUICK_MODE ? Math.round(S.tris * (targetDraws / Math.max(1, S.draws))) : S.tris;

      let fixedDraws = opaqueList.length + charDraws + blendedList.length + particleDraws;
      let fixedTris = charTris;
      for (let i = 0; i < opaqueList.length; i++) fixedTris += opaqueList[i].mesh.tris;
      for (let i = 0; i < blendedList.length; i++) fixedTris += blendedList[i].mesh.tris;

      // Plan remaining detail draws using complete sculpted rock meshes (1536 / 768 / 256 tris)
      // plus 1 exact-remainder strip draw so actualDraws === targetDraws and actualTris === targetTris!
      const remDraws = Math.max(0, targetDraws - fixedDraws);
      const detailPlan = [];
      if (remDraws > 0) {
        let remTris = Math.max(remDraws, targetTris - fixedTris);
        const completeDraws = remDraws - 1;
        const hi = this.meshes.rockHi.tris;   // 1536
        const med = this.meshes.rockMed.tris; // 768
        const lo = this.meshes.rockLo.tris;   // 256
        let nHi = 0, nMed = 0, nLo = 0;
        if (completeDraws > 0) {
          // Leave remainder comfortably inside [256, 2048] for the final strip draw
          const wantForComplete = Math.max(completeDraws * lo, remTris - 768);
          if (wantForComplete >= completeDraws * med) {
            nHi = Math.min(completeDraws, Math.floor((wantForComplete - completeDraws * med) / (hi - med)));
            nMed = completeDraws - nHi;
          } else {
            nMed = Math.min(completeDraws, Math.max(0, Math.floor((wantForComplete - completeDraws * lo) / (med - lo))));
            nLo = completeDraws - nMed;
          }
          const used = nHi * hi + nMed * med + nLo * lo;
          remTris = Math.max(1, remTris - used);
        }
        const detArr = sd.detail;
        let di = 0;
        for (let k = 0; k < nHi; k++, di++) detailPlan.push({ mesh: this.meshes.rockHi, tris: hi, item: detArr[di % detArr.length] });
        for (let k = 0; k < nMed; k++, di++) detailPlan.push({ mesh: this.meshes.rockMed, tris: med, item: detArr[di % detArr.length] });
        for (let k = 0; k < nLo; k++, di++) detailPlan.push({ mesh: this.meshes.rockLo, tris: lo, item: detArr[di % detArr.length] });
        const lastTris = Math.min(this.meshes.strip.tris, Math.max(1, remTris));
        detailPlan.push({ mesh: this.meshes.strip, tris: lastTris, item: detArr[di % detArr.length] });
      }

      // 1) Shadow pass
      let shadowDraws = 0;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo.fbo);
      gl.viewport(0, 0, this.shadowFbo.size, this.shadowFbo.size);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.clear(gl.DEPTH_BUFFER_BIT);

      gl.useProgram(this.progs.shadow);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progs.shadow, 'uLightVP'), false, lightVP);
      const uShModel = gl.getUniformLocation(this.progs.shadow, 'uModel');
      const maxSh = QUICK_MODE ? 24 : 260;
      for (let i = 0; i < opaqueList.length && shadowDraws < maxSh; i++) {
        const it = opaqueList[i];
        if (!it.shadow) continue;
        gl.bindVertexArray(it.mesh.vao);
        gl.uniformMatrix4fv(uShModel, false, it.model);
        gl.drawElements(gl.TRIANGLES, it.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
        shadowDraws++;
      }
      if (combatChars && combatChars.length) {
        gl.useProgram(this.progs.skinShadow);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.progs.skinShadow, 'uLightVP'), false, lightVP);
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, this.boneTex);
        gl.uniform1i(gl.getUniformLocation(this.progs.skinShadow, 'uBoneTex'), 7);
        const uShChar = gl.getUniformLocation(this.progs.skinShadow, 'uCharIdx');
        gl.bindVertexArray(this.skinMesh.vao);
        for (let c = 0; c < combatChars.length; c++) {
          gl.uniform1i(uShChar, c);
          gl.drawElements(gl.TRIANGLES, this.skinMesh.indexCount, gl.UNSIGNED_SHORT, 0);
          shadowDraws++;
        }
      }

      // 1b) Live key-light shadow atlas: one tile per live light, view from that light.
      if (this.shadowAtlas) {
        const tile = this.shadowAtlas.tile;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowAtlas.fbo);
        gl.viewport(0, 0, this.shadowAtlas.size, this.shadowAtlas.size);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        for (let li = 0; li < 4; li++) {
          const ox = (li % 2) * tile;
          const oy = Math.floor(li / 2) * tile;
          gl.viewport(ox, oy, tile, tile);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(ox, oy, tile, tile);
          gl.clear(gl.DEPTH_BUFFER_BIT);
          const lvp = liveShadowVPs[li];
          gl.useProgram(this.progs.shadow);
          gl.uniformMatrix4fv(gl.getUniformLocation(this.progs.shadow, 'uLightVP'), false, lvp);
          const uShModelL = gl.getUniformLocation(this.progs.shadow, 'uModel');
          let tileDraws = 0;
          for (let i = 0; i < opaqueList.length && tileDraws < maxSh; i++) {
            const it = opaqueList[i];
            if (!it.shadow) continue;
            gl.bindVertexArray(it.mesh.vao);
            gl.uniformMatrix4fv(uShModelL, false, it.model);
            gl.drawElements(gl.TRIANGLES, it.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
            tileDraws++;
          }
          if (combatChars && combatChars.length) {
            gl.useProgram(this.progs.skinShadow);
            gl.uniformMatrix4fv(gl.getUniformLocation(this.progs.skinShadow, 'uLightVP'), false, lvp);
            gl.activeTexture(gl.TEXTURE7);
            gl.bindTexture(gl.TEXTURE_2D, this.boneTex);
            gl.uniform1i(gl.getUniformLocation(this.progs.skinShadow, 'uBoneTex'), 7);
            const uShCharL = gl.getUniformLocation(this.progs.skinShadow, 'uCharIdx');
            gl.bindVertexArray(this.skinMesh.vao);
            for (let c = 0; c < combatChars.length; c++) {
              gl.uniform1i(uShCharL, c);
              gl.drawElements(gl.TRIANGLES, this.skinMesh.indexCount, gl.UNSIGNED_SHORT, 0);
              tileDraws++;
            }
          }
          shadowDraws += tileDraws;
        }
        gl.disable(gl.SCISSOR_TEST);
      }

      // 2) Main MSAA color pass
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo.msaaFbo);
      gl.viewport(0, 0, this.fbo.w, this.fbo.h);
      const bg = sceneId === 'A' ? [0.035, 0.025, 0.02] : (sceneId === 'B' ? [0.54, 0.65, 0.73] : [0.04, 0.035, 0.08]);
      gl.clearColor(bg[0], bg[1], bg[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const sceneKind = sceneId === 'A' ? 0 : (sceneId === 'B' ? 1 : (sceneId === 'C' ? 2 : 3));
      const numLights = S.lights;
      const lightTiers = this.bakeLightingStructures(sceneId, sd, numLights);
      const grid = this.sceneLightGrid;
      const fogDensity = sceneId === 'B' ? 0.0021 : (sceneId === 'A' ? 0.026 : 0.012);

      const bindSceneCommon = (prog) => {
        gl.useProgram(prog);
        gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uVP'), false, vp);
        gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uLightVP'), false, lightVP);
        gl.uniform3f(gl.getUniformLocation(prog, 'uCamPos'), cam.eye[0], cam.eye[1], cam.eye[2]);
        gl.uniform3f(gl.getUniformLocation(prog, 'uFogColor'), bg[0], bg[1], bg[2]);
        gl.uniform1f(gl.getUniformLocation(prog, 'uFogDensity'), fogDensity);
        gl.uniform1i(gl.getUniformLocation(prog, 'uNumLights'), lightTiers.authored_lights);
        gl.uniform1i(gl.getUniformLocation(prog, 'uLiveLights'), lightTiers.live_shadowed_lights);
        gl.uniform1i(gl.getUniformLocation(prog, 'uClusteredLights'), lightTiers.clustered_lights);
        gl.uniform1i(gl.getUniformLocation(prog, 'uBakedLights'), lightTiers.baked_probe_lights);
        gl.uniform3f(gl.getUniformLocation(prog, 'uGridMin'), grid.min[0], grid.min[1], grid.min[2]);
        gl.uniform3f(gl.getUniformLocation(prog, 'uGridInvSize'), grid.invSize[0], grid.invSize[1], grid.invSize[2]);
        gl.uniform1i(gl.getUniformLocation(prog, 'uPcfTaps'), S.pcf);
        gl.uniform1i(gl.getUniformLocation(prog, 'uPbrLevel'), S.pbr);
        gl.uniform1i(gl.getUniformLocation(prog, 'uSceneKind'), sceneKind);
        gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), tSec);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.albedoTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uAlbedo'), 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.lightTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uLightTex'), 1);
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.shadowFbo.tex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uShadowMap'), 2);
        if (this.shadowAtlas) {
          gl.activeTexture(gl.TEXTURE11);
          gl.bindTexture(gl.TEXTURE_2D, this.shadowAtlas.tex);
          gl.uniform1i(gl.getUniformLocation(prog, 'uLiveShadowAtlas'), 11);
          const flat = new Float32Array(64);
          for (let li = 0; li < 4; li++) flat.set(liveShadowVPs[li], li * 16);
          gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uLiveLightVP'), false, flat);
        }
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uNormalMap'), 3);
        gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.foliageTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uFoliageTex'), 4);
        gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.glassTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uGlassTex'), 5);
        gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, this.smokeTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uSmokeTex'), 6);
        gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, this.clusterTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uClusterTex'), 8);
        gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_3D, this.probeIrrTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uProbeIrr'), 9);
        gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_3D, this.probeDirTex);
        gl.uniform1i(gl.getUniformLocation(prog, 'uProbeDir'), 10);
      };

      let actualDraws = 0;
      let actualTris = 0;
      let blendedDraws = 0;

      bindSceneCommon(this.progs.scene);
      const uModel = gl.getUniformLocation(this.progs.scene, 'uModel');
      const uUv = gl.getUniformLocation(this.progs.scene, 'uUvScaleOff');
      const uCol = gl.getUniformLocation(this.progs.scene, 'uInstColor');
      const uMat = gl.getUniformLocation(this.progs.scene, 'uMatType');

      // 2a) Opaque hero geometry & terrain chunks
      gl.disable(gl.BLEND);
      let curVao = null;
      for (let i = 0; i < opaqueList.length; i++) {
        const it = opaqueList[i];
        if (it.noDepthWrite) gl.depthMask(false);
        if (it.mesh.vao !== curVao) { curVao = it.mesh.vao; gl.bindVertexArray(curVao); }
        gl.uniform1i(uMat, it.mat);
        gl.uniformMatrix4fv(uModel, false, it.model);
        gl.uniform4f(uUv, it.uv[0], it.uv[1], it.uv[2], it.uv[3]);
        gl.uniform4f(uCol, it.color[0], it.color[1], it.color[2], it.color[3]);
        gl.drawElements(gl.TRIANGLES, it.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
        if (it.noDepthWrite) gl.depthMask(true);
        actualDraws++;
        actualTris += it.mesh.tris;
      }

      // 2b) Opaque detail props (hitting exact S.draws & S.tris)
      gl.uniform1i(uMat, sceneId === 'B' ? 9 : 0);
      gl.uniform4f(uUv, 1, 1, 0, 0);
      for (let i = 0; i < detailPlan.length; i++) {
        const dp = detailPlan[i];
        if (dp.mesh.vao !== curVao) { curVao = dp.mesh.vao; gl.bindVertexArray(curVao); }
        gl.uniformMatrix4fv(uModel, false, dp.item.model);
        gl.uniform4f(uCol, dp.item.color[0], dp.item.color[1], dp.item.color[2], dp.item.color[3]);
        gl.drawElements(gl.TRIANGLES, dp.tris * 3, gl.UNSIGNED_SHORT, 0);
        actualDraws++;
        actualTris += dp.tris;
      }

      // 2c) Scene C: GPU-skinned 56-bone combat characters
      if (combatChars && combatChars.length) {
        bindSceneCommon(this.progs.skin);
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, this.boneTex);
        gl.uniform1i(gl.getUniformLocation(this.progs.skin, 'uBoneTex'), 7);
        gl.uniform1i(gl.getUniformLocation(this.progs.skin, 'uMatType'), 6);
        const uCharIdx = gl.getUniformLocation(this.progs.skin, 'uCharIdx');
        const uSkCol = gl.getUniformLocation(this.progs.skin, 'uInstColor');
        gl.bindVertexArray(this.skinMesh.vao);
        curVao = this.skinMesh.vao;
        for (let c = 0; c < combatChars.length; c++) {
          const ch = combatChars[c];
          gl.uniform1i(uCharIdx, c);
          gl.uniform4f(uSkCol, ch.tint[0], ch.tint[1], ch.tint[2], 1.0);
          gl.drawElements(gl.TRIANGLES, this.skinMesh.indexCount, gl.UNSIGNED_SHORT, 0);
          actualDraws++;
          actualTris += this.skinMesh.tris;
        }
        bindSceneCommon(this.progs.scene);
      }

      // 2d) Sorted translucent / blended layers (stained glass, water, volumetric light shafts, mist, contact shadows)
      if (blendedList.length) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        for (let i = 0; i < blendedList.length; i++) {
          const it = blendedList[i];
          if (it.mesh.vao !== curVao) { curVao = it.mesh.vao; gl.bindVertexArray(curVao); }
          gl.uniform1i(uMat, it.mat);
          gl.uniformMatrix4fv(uModel, false, it.model);
          gl.uniform4f(uUv, it.uv[0], it.uv[1], it.uv[2], it.uv[3]);
          gl.uniform4f(uCol, it.color[0], it.color[1], it.color[2], it.color[3]);
          gl.drawElements(gl.TRIANGLES, it.mesh.indexCount, gl.UNSIGNED_SHORT, 0);
          blendedDraws++;
          actualDraws++;
          actualTris += it.mesh.tris;
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      // 3) Scene-specific particles (flames/smoke in A, mist/pollen in B, combat spell burst in C)
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, sceneId === 'B' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      gl.depthMask(false);
      gl.useProgram(this.progs.particle);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progs.particle, 'uVP'), false, vp);
      gl.uniform1f(gl.getUniformLocation(this.progs.particle, 'uPointSize'), sceneId === 'C' ? 190.0 : (sceneId === 'A' ? 115.0 : 65.0));
      gl.uniform1f(gl.getUniformLocation(this.progs.particle, 'uTime'), tSec);
      gl.uniform1i(gl.getUniformLocation(this.progs.particle, 'uSceneKind'), sceneKind);
      gl.bindVertexArray(this.particleVao);
      gl.drawArrays(gl.POINTS, 0, this.particleCount);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      blendedDraws++;
      actualDraws++;

      // 4) Blit MSAA -> Resolve texture
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo.msaaFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo.resolveFbo);
      gl.blitFramebuffer(0, 0, this.fbo.w, this.fbo.h, 0, 0, this.fbo.w, this.fbo.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);

      // 5a) Multi-pass bloom
      let timerItem = null;
      if (timerQ) {
        gl.endQuery(this.extTimer.TIME_ELAPSED_EXT);
        timerItem = {
          level: S.bloom || 0,
          generation: this.bloomGeneration || 0,
          ctxGen: this.contextGeneration,
          parts: [{ q: timerQ, bloom: false }]
        };
      }
      if (S.bloom > 0 && timerItem) {
        const bq = gl.createQuery();
        gl.beginQuery(this.extTimer.TIME_ELAPSED_EXT, bq);
        this.renderBloom(S.bloom);
        gl.endQuery(this.extTimer.TIME_ELAPSED_EXT);
        timerItem.parts.push({ q: bq, bloom: true });
      } else {
        this.renderBloom(S.bloom || 0);
      }
      if (timerItem) {
        timerQ = gl.createQuery();
        gl.beginQuery(this.extTimer.TIME_ELAPSED_EXT, timerQ);
        timerItem.parts.push({ q: timerQ, bloom: false });
      }

      // 5b) Post-process to screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.cv.width, this.cv.height);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.progs.post);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.fbo.colorTex);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uColorTex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, S.bloom > 0 && this.bloomFbo ? this.bloomFbo.targets[0].tex : this.fbo.colorTex);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uBloomTex'), 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2f(gl.getUniformLocation(this.progs.post, 'uTexel'), 1 / this.fbo.w, 1 / this.fbo.h);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uBloom'), S.bloom);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uSsao'), S.ssao);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uDof'), S.dof);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uSsr'), S.ssr);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uFog'), S.fog);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uHdr'), S.hdr);
      gl.uniform1i(gl.getUniformLocation(this.progs.post, 'uSceneKind'), sceneKind);
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (timerQ) {
        gl.endQuery(this.extTimer.TIME_ELAPSED_EXT);
        this.tagContextValue(timerItem, new Set());
        this.pendingTimerQueries.push(timerItem);
      }

      // 6) Redraw 2D HUD every frame (Section 1 requirement)
      this.drawHud(sceneId, tSec, hudInfo);

      this.lastFrameCounts = {
        actual_draws: actualDraws,
        target_draws: S.draws,
        actual_tris: actualTris,
        target_tris: S.tris,
        shadow_draws: shadowDraws,
        post_and_bloom_draws: 1 + this.lastBloomWork.passes,
        drawing_buffer_w: this.cv.width,
        drawing_buffer_h: this.cv.height,
        drawing_buffer_pixels: this.cv.width * this.cv.height,
        blended_draws: blendedDraws,
        lights: S.lights,
        lighting_mode: lightTiers.lighting_mode,
        authored_lights: lightTiers.authored_lights,
        live_shadowed_lights: lightTiers.live_shadowed_lights,
        clustered_lights: lightTiers.clustered_lights,
        baked_probe_lights: lightTiers.baked_probe_lights,
        particles: this.particleCount,
        target_particles: S.particles,
        skinned_chars: charDraws,
        lod_counts: sceneId === 'B' ? lodCounts : null,
        effects: { pbr: S.pbr, bloom: S.bloom, ssao: S.ssao, dof: S.dof, ssr: S.ssr, fog: S.fog, hdr: S.hdr },
        bloom_work: Object.assign({}, this.lastBloomWork)
      };
      return this.lastFrameCounts;
    }

    drawHud(sceneId, tSec, info) {
      const ctx = this.hudCtx;
      if (!ctx) return;
      const w = this.hudCv.width, h = this.hudCv.height;
      ctx.clearRect(0, 0, w, h);
      // Lightweight game HUD bar at bottom-left above controls
      const y = h - 120;
      ctx.fillStyle = 'rgba(10, 18, 26, 0.55)';
      ctx.fillRect(12, y, 220, 44);
      ctx.fillStyle = '#4fc3a1';
      ctx.fillRect(18, y + 26, Math.round(190 * ((tSec % 20) / 20)), 8);
      ctx.fillStyle = '#e6eef5';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.fillText('SCENE ' + sceneId + ' · t=' + tSec.toFixed(1) + 's · ' + (info || ''), 18, y + 18);
      if (QUICK_MODE && this.lastFrameCounts) {
        const c = this.lastFrameCounts;
        const gll = GLL && GLL.isRunning() ? GLL.stats() : null;
        ctx.fillStyle = 'rgba(10, 18, 26, 0.7)';
        ctx.fillRect(12, y - 62, Math.min(w - 24, 400), 56);
        ctx.fillStyle = '#ffe9a8';
        ctx.font = '600 11px ui-monospace, monospace';
        ctx.fillText('ACTUAL draws ' + c.actual_draws + '/' + c.target_draws + ' · tris ' + c.actual_tris + '/' + c.target_tris, 18, y - 44);
        ctx.fillText('particles ' + c.particles + '/' + c.target_particles + ' · lights ' + c.lights + ' · bodies ' + (gll ? gll.bodies : 'n/a'), 18, y - 28);
        ctx.fillText('buffer ' + c.drawing_buffer_w + 'x' + c.drawing_buffer_h + ' · quick mode (reduced submission)', 18, y - 12);
      }
    }

    // Section 5 dedicated ALU probe frame (excluded from loop scoring)
    runProbeFrame() {
      const gl = this.gl;
      if (this.fboError) throw this.fboError;
      if (!gl || this.contextLost) return { gpu_ms: null, cpu_ms: null };
      this.ensureCurrentContext();
      if (this.probeFbo) this.checkFBO(this.probeFbo.fbo, 'probe');

      // 1) Drain queue (discarded)
      gl.finish();

      // 2) GPU fixed ALU passes into 512x512 offscreen target.
      // Where EXT_disjoint_timer_query_webgl2 exists, the GPU time comes from a timer query
      // (read asynchronously on a later probe, never waited on). Otherwise wall time around gl.finish().
      let timerQ = null;
      if (this.extTimer) {
        timerQ = gl.createQuery();
        gl.beginQuery(this.extTimer.TIME_ELAPSED_EXT, timerQ);
      }
      const t0 = performance.now();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo.fbo);
      gl.viewport(0, 0, this.probeFbo.size, this.probeFbo.size);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.progs.probe);
      const uSeed = gl.getUniformLocation(this.progs.probe, 'uSeed');
      for (let i = 0; i < this.probePassesN; i++) {
        gl.uniform1f(uSeed, i * 0.137);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      let gpuMs;
      let gpuSource = 'wall_finish';
      if (timerQ) {
        gl.endQuery(this.extTimer.TIME_ELAPSED_EXT);
        gl.flush();
        // harvest the previous probe's query if it is ready (no stall)
        gpuMs = null;
        if (this.probeTimerPrev) {
          const pq = this.probeTimerPrev;
          const avail = gl.getQueryParameter(pq, gl.QUERY_RESULT_AVAILABLE);
          const disjoint = gl.getParameter(this.extTimer.GPU_DISJOINT_EXT);
          if (avail) {
            if (!disjoint) { gpuMs = gl.getQueryParameter(pq, gl.QUERY_RESULT) / 1e6; gpuSource = 'timer_query'; }
            gl.deleteQuery(pq);
            this.probeTimerPrev = null;
          }
        }
        if (!this.probeTimerPrev) this.probeTimerPrev = timerQ; else gl.deleteQuery(timerQ);
        if (gpuMs == null) { gl.finish(); gpuMs = performance.now() - t0; gpuSource = 'wall_finish_until_timer_ready'; }
      } else {
        gl.finish();
        gpuMs = performance.now() - t0;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      // 3) Fixed CPU integer hash loop on main thread
      const c0 = performance.now();
      let h = 0x811c9dc5;
      const iters = QUICK_MODE ? 25000 : 250000;
      for (let i = 0; i < iters; i++) {
        h = Math.imul(h ^ (i & 0xff), 0x01000193) >>> 0;
        h ^= (h >>> 13);
      }
      const cpuMs = performance.now() - c0;
      const workerCpu = this.runWorkerCpuProbe();

      const workerStats = GLL && GLL.isRunning() ? GLL.stats() : null;
      return {
        gpu_ms: rn(gpuMs, 100),
        gpu_time_source: gpuSource,
        timer_query_available: !!this.extTimer,
        cpu_ms: rn(cpuMs, 100),
        worker_cpu_ms: workerCpu,
        passes_n: this.probePassesN,
        cpu_hash_sink: h & 1,
        worker_avg_tick_ms: workerStats ? rn(workerStats.avgTickMsRecent, 100) : null,
        worker_missed_ticks: workerStats ? workerStats.missedTicks : null
      };
    }

    // Fixed integer-hash CPU workload timed inside each of 2 dedicated probe workers (Section 5).
    // Results arrive asynchronously; the probe reports the latest completed timings.
    ensureProbeWorkers() {
      if (this.probeWorkers || typeof Worker === 'undefined') return;
      const src = "self.onmessage=function(e){var n=e.data.iters,h=0x811c9dc5,t0=performance.now();for(var i=0;i<n;i++){h=Math.imul(h^(i&255),0x01000193)>>>0;h^=(h>>>13);}self.postMessage({ms:performance.now()-t0,sink:h&1});};";
      try {
        const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        this.probeWorkers = [new Worker(url), new Worker(url)];
        this.workerCpuLatest = [null, null];
        this.probeWorkers.forEach((w, i) => { w.onmessage = (e) => { this.workerCpuLatest[i] = rn(e.data.ms, 100); }; });
      } catch (_) { this.probeWorkers = null; }
    }
    runWorkerCpuProbe() {
      this.ensureProbeWorkers();
      if (!this.probeWorkers) return 'not measured';
      const iters = QUICK_MODE ? 25000 : 250000;
      for (const w of this.probeWorkers) w.postMessage({ iters });
      return this.workerCpuLatest.slice();
    }

    stopWorkers() {
      if (GLL && GLL.isRunning()) GLL.stop();
      this.logicBodiesRunning = 0;
    }
  }


  // ==========================================================================
  // SCORING & REFRESH CLASSIFICATION (Sections 2 & 4)
  // ==========================================================================
  function classifyRefresh(intervals) {
    const clean = intervals.filter((d) => d > 2 && d < 80);
    const med = median(clean);
    const rawHz = med ? rn(1000 / med, 10) : null;
    const helperRes = H && H.detectRefreshRate ? H.detectRefreshRate(clean, FAKE_120) : null;

    if (FAKE_120) {
      return {
        cls: '120',
        inferred_hz: 120,
        raw_hz: 120,
        median_ms: 8.33,
        share_120: 1.0,
        share_60: 0.0,
        n: clean.length,
        helper: helperRes
      };
    }
    if (clean.length < 5 || med == null) {
      return {
        cls: 'other_or_unstable',
        inferred_hz: null,
        raw_hz: rawHz,
        median_ms: med ? rn(med, 100) : null,
        share_120: 0,
        share_60: 0,
        n: clean.length,
        helper: helperRes
      };
    }
    const R = CONFIG.REFRESH;
    let in120 = 0, in60 = 0;
    for (let i = 0; i < clean.length; i++) {
      const d = clean[i];
      if (d >= R.hz120.minMs && d <= R.hz120.maxMs) in120++;
      if (d >= R.hz60.minMs && d <= R.hz60.maxMs) in60++;
    }
    const share120 = in120 / clean.length;
    const share60 = in60 / clean.length;
    let cls = 'other_or_unstable';
    let inferred = null;
    if (med >= R.hz120.minMs && med <= R.hz120.maxMs && share120 >= R.hz120.minShare) {
      cls = '120'; inferred = 120;
    } else if (med >= R.hz60.minMs && med <= R.hz60.maxMs && share60 >= R.hz60.minShare) {
      cls = '60'; inferred = 60;
    }
    return {
      cls,
      inferred_hz: inferred,
      raw_hz: rawHz,
      median_ms: rn(med, 100),
      share_120: rn(share120, 1000),
      share_60: rn(share60, 1000),
      n: clean.length,
      helper: helperRes
    };
  }

  function scoreTarget(intervals, targetCfg, hasSelfFreeze) {
    if (!intervals || intervals.length < 3) {
      return { pass: false, avg_fps: 0, low_1pct_fps: 0, p95_ms: 999, p99_ms: 999, missed: 0, missed_pct: 100, self_freeze: !!hasSelfFreeze };
    }
    const st = H && H.frameStats ? H.frameStats(intervals, targetCfg.targetHz) : null;
    let sum = 0, missed = 0, selfFreeze = !!hasSelfFreeze;
    for (let i = 0; i < intervals.length; i++) {
      const d = intervals[i];
      sum += d;
      if (d > targetCfg.missedMs) missed++;
      if (d > CONFIG.TIMING.selfFreezeMs) selfFreeze = true;
    }
    const sorted = intervals.slice().sort((a, b) => a - b);
    const n = sorted.length;
    const avgFps = st ? st.avg : (1000 * n / sum);
    const low1 = st ? st.low : (() => {
      const k = Math.max(1, Math.ceil(n * 0.01));
      let ws = 0;
      for (let i = n - k; i < n; i++) ws += sorted[i];
      return 1000 / (ws / k);
    })();
    const p95 = st ? st.p95_ms : sorted[Math.floor((n - 1) * 0.95)];
    const p99 = st ? st.p99_ms : sorted[Math.floor((n - 1) * 0.99)];

    const pass = !selfFreeze &&
      avgFps >= targetCfg.avg &&
      low1 >= targetCfg.low1 &&
      p95 <= targetCfg.p95Ms;

    return {
      pass,
      n,
      avg_fps: rn(avgFps, 100),
      low_1pct_fps: rn(low1, 100),
      p95_ms: rn(p95, 100),
      p99_ms: rn(p99, 100),
      missed,
      missed_pct: rn((missed / n) * 100, 1000),
      self_freeze: selfFreeze
    };
  }


  // ==========================================================================
  // BRIDGE: the real v1.1.1 preset scene, run unchanged from s26-benchmark.html (cd25ef9)
  // in a same-origin iframe. Nothing in s26-benchmark.html is edited. The preset is applied
  // through that page's own vqApply(), and its hash is recomputed with that page's own
  // vqHash(vqPresetJson(settings)), which must equal a9aefc18fc714399.
  // ==========================================================================
  const BRIDGE_PRESET_V111 = {
    resScale: 0.855, msaa: 2, texSize: 2048, aniso: 8, shadowSize: 2048, pcfTaps: 16,
    pbr: 2, bloom: 2, ssao: 1, dof: 1, ssr: 1, fog: 1, hdr: 1, lights: 161.491
  };
  // Content counts of the v1.1.1 "content at max visuals" result (run2): draws 1325, tris 966079,
  // particles 16175, chars 6, logic bodies 646.
  // Input load of the v1.1.1 content result (multiplier 1.0783 via vqContentLoad): draws 1294, tris 754810,
  // particles 16175, chars 6, bodies 323 per worker (= 646). The measured counts are 1325 draws / 966079 tris.
  const BRIDGE_LOAD_V111 = { draws: 1294, tris: 754810, particles: 16175, chars: 6, layers: 6, texLoad: 0.5, bodies: 323 };

  const Bridge = {
    frame: null, w: null, ready: false, hash: null, serialized: null, error: null,
    async start() {
      if (this.ready) return this.info();
      const f = document.createElement('iframe');
      f.id = 'bridgeFrame';
      f.title = 'v1.1.1 preset scene (bridge)';
      f.setAttribute('aria-hidden', 'true');
      f.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:4;background:#000;pointer-events:none;';
      const loaded = new Promise((res, rej) => { f.onload = res; f.onerror = rej; });
      f.src = 's26-true-test-bridge.html';
      document.body.appendChild(f);
      this.frame = f;
      await loaded;
      const w = f.contentWindow;
      this.w = w;
      const api = w.__s26BridgeV111;
      if (!api) throw new Error('bridge exposure missing in s26-true-test-bridge-v111.js');
      await api.start();
      // applyPreset stops the v1.1.1 benchmark controller from changing settings; its own rAF keeps drawing.
      const applied = api.applyPreset(BRIDGE_PRESET_V111, BRIDGE_LOAD_V111, BRIDGE_LOAD_V111.bodies);
      this.serialized = applied.serialized;
      this.hash = applied.hash;
      this.build = applied.build;
      this.ready = true;
      return this.info();
    },
    counts() {
      if (!this.ready) return null;
      try {
        return this.w.__s26BridgeV111.counts();
      } catch (_) { return null; }
    },
    info() {
      return {
        source: 's26-benchmark.html v1.1.1 (cd25ef9) scene, unchanged code in s26-true-test-bridge-v111.js, hosted by s26-true-test-bridge.html in a same-origin iframe', source_build: this.build || null,
        preset_serialized: this.serialized,
        preset_hash: this.hash,
        expected_hash: CONFIG.BRIDGE_PRESET_HASH,
        hash_match: this.hash === CONFIG.BRIDGE_PRESET_HASH,
        load: BRIDGE_LOAD_V111,
        bloom_label: BRIDGE_BLOOM_LABEL
      };
    },
    stop() {
      if (this.frame) { try { this.w.__s26BridgeV111.stop(); } catch (_) {} this.frame.remove(); }
      this.frame = null; this.w = null; this.ready = false;
    }
  };

  const BRIDGE_BLOOM_LABEL = "v1.1.1 bridge bloom 2 composites to white (known v1.1.1 bug: unnormalized blur, iterations = level, additive composite); bridge frame is a faithful but whited-out baseline";
  const NO_WEBGL2_MSG = 'WebGL2 is not available in this browser, so this test cannot start. Open the page in an up-to-date Chrome with hardware acceleration enabled.';

  function detectWebGL2() {
    try {
      const tmp = document.createElement('canvas');
      const g = tmp.getContext('webgl2');
      if (!g) return { ok: false, gpu: 'WebGL2 unavailable' };
      const dbg = g.getExtension('WEBGL_debug_renderer_info');
      const gpu = dbg ? g.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'WebGL2 ready';
      try { const lose = g.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); } catch (_) {}
      return { ok: true, gpu: gpu };
    } catch (_) {
      return { ok: false, gpu: 'WebGL2 unavailable' };
    }
  }

  // ==========================================================================
  // MANIFEST & INTEGRITY SELF-CHECK (Section 8)
  // ==========================================================================
  async function computeManifest() {
    // Integrity chain (see the comment beside window.S26_TRUE_TEST_EXPECTED in s26-true-test.html):
    // the HTML inline block holds expected SHA-256s; this function hashes what was loaded and compares.
    const expected = window.S26_TRUE_TEST_EXPECTED || null;
    const files = ['s26-true-test.html', 's26-true-test-scenes.js', 's26-true-test.js', 's26-bench-helpers.js', 'game-logic-load.js', 's26-benchmark.html', 's26-true-test-bridge.html', 's26-true-test-bridge-v111.js'];
    const hashes = {};
    const problems = [];
    let pageText = null;
    for (const f of files) {
      try {
        const resp = await fetch(f, { cache: 'no-store', method: 'GET' });
        if (resp.ok) {
          const text = await resp.text();
          if (f === 's26-true-test.html') pageText = text;
          hashes[f] = await sha256Hex(text);
        }
        else { hashes[f] = 'fetch_status_' + resp.status; problems.push(f + ' HTTP ' + resp.status); }
      } catch (e) {
        hashes[f] = 'fetch_err'; problems.push(f + ' fetch failed');
      }
    }
    hashes.shaders = await sha256Hex(canonicalJson(SHADERS));
    hashes.keyframes = await sha256Hex(canonicalJson(CAMERA_KEYFRAMES));
    hashes.seeds = await sha256Hex(canonicalJson(CONFIG.SCENES));

    const presetHash = await sha256Hex(canonicalJson({ preset: CONFIG.PRESET, ladder: CONFIG.LADDER }));
    const buildHash = await sha256Hex(canonicalJson({ build_id: CONFIG.BUILD_ID, hashes }));

    // Compare against the expected hashes embedded in the HTML.
    const checks = [];
    if (!expected) {
      problems.push('expected-hash block missing from s26-true-test.html');
    } else {
      const pairs = [
        ['s26-true-test-scenes.js', expected.scenes_js],
        ['s26-true-test.js', expected.build_js],
        ['s26-bench-helpers.js', expected.bench_helpers],
        ['game-logic-load.js', expected.game_logic_load],
        ['shaders', expected.shaders],
        ['keyframes', expected.keyframes],
        ['seeds', expected.seeds],
        ['s26-benchmark.html', expected.bridge_source], ['s26-true-test-bridge.html', expected.bridge_host], ['s26-true-test-bridge-v111.js', expected.bridge_script]
      ];
      for (const [name, exp] of pairs) {
        const ok = !!exp && hashes[name] === exp;
        checks.push({ item: name, expected: exp || null, actual: hashes[name], match: ok });
        if (!ok) problems.push(name + ' hash mismatch');
      }

      // The page cannot contain the SHA-256 of its own complete bytes. It stores the SHA-256
      // of the page with only this one field replaced by 64 zeros. Every other byte is covered.
      let normalized = null;
      if (pageText !== null) {
        const re = /(\n  page_normalized: ")[0-9a-f]{64}(")/g;
        const matches = pageText.match(re) || [];
        if (matches.length === 1) {
          normalized = await sha256Hex(pageText.replace(re, '$1' + '0'.repeat(64) + '$2'));
        }
      }
      const pageOk = !!expected.page_normalized && normalized === expected.page_normalized;
      checks.push({
        item: 's26-true-test.html', expected: expected.page_normalized || null,
        actual: normalized, raw_sha256: hashes['s26-true-test.html'],
        method: 'page_normalized field replaced by 64 zeros', match: pageOk
      });
      if (!pageOk) problems.push('s26-true-test.html hash mismatch');

      const presetOk = !!expected.preset_hash && presetHash === expected.preset_hash;
      checks.push({ item: 'preset_hash', expected: expected.preset_hash || null, actual: presetHash, match: presetOk });
      if (!presetOk) problems.push('preset hash mismatch');
    }

    // Page-scoped stale-version check (GET only, no cache): s26-true-test.version.json
    let versionStatus = 'not_present';
    let versionHttp = null;
    try {
      const vr = await fetch('s26-true-test.version.json', { cache: 'no-store', method: 'GET' });
      versionHttp = vr.status;
      if (!vr.ok) {
        versionStatus = 'missing (HTTP ' + vr.status + ')';
        problems.push('s26-true-test.version.json HTTP ' + vr.status);
      } else {
        const txt = await vr.text();
        hashes['s26-true-test.version.json'] = await sha256Hex(txt);
        const okHash = !!expected && hashes['s26-true-test.version.json'] === expected.version_file;
        checks.push({ item: 's26-true-test.version.json', expected: expected ? expected.version_file : null, actual: hashes['s26-true-test.version.json'], match: okHash });
        if (!okHash) problems.push('s26-true-test.version.json hash mismatch');
        let vj = null;
        try { vj = JSON.parse(txt); } catch (_) {}
        if (!vj || vj.version !== CONFIG.BUILD_ID) {
          versionStatus = 'outdated (server ' + (vj && vj.version ? vj.version : '?') + ')';
          problems.push('version file names ' + (vj && vj.version ? vj.version : '?') + ', loaded ' + CONFIG.BUILD_ID);
        } else {
          versionStatus = 'latest';
        }
      }
    } catch (_) {
      versionStatus = 'fetch failed';
      problems.push('s26-true-test.version.json fetch failed');
    }

    // No manifest item may be hashed without a comparison.
    for (const name of Object.keys(hashes)) {
      if (!checks.some((c) => c.item === name)) {
        if (!problems.some((p) => p.indexOf(name) === 0)) problems.push(name + ' was hashed but not checked');
      }
    }

    return {
      build_hash: buildHash, preset_hash: presetHash, files: hashes,
      version_status: versionStatus, version_http: versionHttp,
      integrity_checks: checks, integrity_problems: problems,
      mismatch: problems.length > 0
    };
  }

  // ==========================================================================
  // CAMPAIGN CONTROLLER (Runs 1, 2, 3, Pause/Resume, Interruptions, Share)
  // ==========================================================================
  const App = {
    engine: null,
    browser: null,
    manifest: null,
    battery: { api: false, level: null, charging: false },
    wakeLock: null,
    campaign: null,
    running: false,
    pauseRequested: false,
    stopRequested: false,
    sittingStartMs: 0,
    displayChangesThisSitting: 0,
    unknownEventsThisSitting: 0,
    externalEventQueue: [],
    loopExternalEvents: [],
    lastBufSig: '',
    lastProbeAtMs: 0,
    probeHistory: [],
    simRungCounter: 0,

    async init() {
      this.browser = await captureBrowserInfo();
      this.manifest = await computeManifest();
      await this.initBattery();

      // Quick GPU probe on hidden canvas
      const glCheck = detectWebGL2();
      this.webgl2Available = glCheck.ok;
      const gpuStr = glCheck.gpu;
      this.deviceFp = {
        user_agent: this.browser.user_agent,
        platform: this.browser.platform,
        screen: screen.width + 'x' + screen.height,
        gpu: gpuStr
      };

      this.hookGlobalEvents();
      this.hookUI();
      await this.refreshStartScreen();
      window.__s26TrueTest = this;
    },

    async initBattery() {
      if (!navigator.getBattery) {
        this.battery = { api: false, level: null, charging: false };
        return;
      }
      try {
        const b = await navigator.getBattery();
        const upd = () => {
          const wasCharging = this.battery.charging;
          this.battery = { api: true, level: Math.round(b.level * 100), charging: !!b.charging };
          if (this.running && !wasCharging && this.battery.charging) {
            this.recordExternalEvent('charging_started', 'Charger plugged in mid-run');
          }
        };
        upd();
        b.addEventListener('chargingchange', upd);
        b.addEventListener('levelchange', upd);
      } catch (_) {
        this.battery = { api: false, level: null, charging: false };
      }
    },

    hookGlobalEvents() {
      document.addEventListener('visibilitychange', () => {
        if (this.running && document.hidden) {
          this.recordExternalEvent('visibility_hidden', 'Page hidden');
        }
      });
      window.addEventListener('pagehide', () => {
        if (this.running) this.recordExternalEvent('pagehide', 'Page hide');
      });
      document.addEventListener('freeze', () => {
        if (this.running) this.recordExternalEvent('freeze', 'Page frozen');
      });
      window.addEventListener('blur', () => {
        if (this.running) this.recordExternalEvent('window_blur', 'Window lost focus', false);
      });
    },

    recordExternalEvent(kind, detail, interruptLoop) {
      const ev = { kind, detail, t: performance.now(), at: new Date().toISOString() };
      this.loopExternalEvents.push(ev);
      if (interruptLoop !== false) {
        this.externalEventQueue.push(ev);
        // Hidden tabs pause requestAnimationFrame: end and save the active loop immediately.
        if (this.activeLoopInterrupt) this.activeLoopInterrupt();
      }
    },

    async acquireWakeLock() {
      if (!('wakeLock' in navigator)) return;
      try {
        this.wakeLock = await navigator.wakeLock.request('screen');
      } catch (_) {}
    },

    releaseWakeLock() {
      if (this.wakeLock) {
        try { this.wakeLock.release(); } catch (_) {}
        this.wakeLock = null;
      }
    },

    showScreen(id) {
      for (const el of document.querySelectorAll('.screen')) el.classList.remove('on');
      $(id).classList.add('on');
      document.body.classList.toggle('running', id === 'run');
    },

    hookUI() {
      // Update buttons are bound by the inline script in s26-true-test.html, so they work
      // even if loading or initializing this file fails.
      $('run1Btn').addEventListener('click', () => this.startRun(1, false));
      $('run2Btn').addEventListener('click', () => this.startRun(2, false));
      if ($('run3Btn')) $('run3Btn').addEventListener('click', () => this.startRun(3, false));
      $('resumeBtn').addEventListener('click', () => this.resumeCampaign());
      $('restartBtn').addEventListener('click', () => this.restartPending());
      $('clearBtn').addEventListener('click', () => this.guardedRunRequest(async () => {
        const saved = await Store.getAllSaved();
        if (!saved.records.length && !saved.checkpoints.length) {
          this.campaign = null;
          await this.refreshStartScreen();
          return;
        }
        const approval = await this.confirmDiscard(saved, false);
        if (!approval) return;
        await Store.clearAll(approval);
        this.campaign = null;
        await this.refreshStartScreen();
      }));
      $('pauseBtn').addEventListener('click', () => {
        this.pauseRequested = true;
        $('pauseBtn').textContent = 'Pausing after rung...';
        $('pauseBtn').disabled = true;
      });
      $('stopBtn').addEventListener('click', () => {
        this.stopRequested = true;
        this.pauseRequested = true;
      });
      $('shareStartBtn').addEventListener('click', () => this.shareResults());
      $('shareBtn').addEventListener('click', () => this.shareResults());
      $('backBtn').addEventListener('click', async () => {
        this.showScreen('start');
        await this.refreshStartScreen();
      });
    },

    checkResumeCompatibility(cp) {
      if (!cp) return { ok: false, reason: 'No saved checkpoint' };
      if (cp.keep120 !== CONFIG.KEEP120) return { ok: false, reason: 'keep120 mismatch' };
      if (cp.build_hash !== this.manifest.build_hash) return { ok: false, reason: 'Build hash changed (manifest mismatch)' };
      if (cp.preset_hash !== this.manifest.preset_hash) return { ok: false, reason: 'Preset/ladder hash changed' };
      const d = cp.device || {};
      if (d.user_agent !== this.deviceFp.user_agent || d.platform !== this.deviceFp.platform ||
          d.screen !== this.deviceFp.screen || d.gpu !== this.deviceFp.gpu) {
        return { ok: false, reason: 'Device mismatch (UA/platform/screen/GPU)' };
      }
      return { ok: true };
    },

    async refreshStartScreen() {
      const cp = await Store.loadCheckpoint();
      this.campaign = cp;

      // Update check cards
      const battBlocked = !QUICK_MODE && this.battery.api && (this.battery.charging || (this.battery.level != null && this.battery.level < CONFIG.TIMING.batteryMinPct));
      $('chkBatt').textContent = this.battery.api
        ? (this.battery.level + '% · ' + (this.battery.charging ? 'CHARGING (unplug)' : 'unplugged'))
        : 'API unavailable';
      $('chkBatt').className = 'v ' + (battBlocked ? 'bad' : 'ok');

      $('chkGpu').textContent = this.deviceFp.gpu.slice(0, 46);
      $('chkDisp').textContent = screen.width + 'x' + screen.height + ' · DPR ' + (window.devicePixelRatio || 1);
      $('chkUa').textContent = 'Chrome ' + (this.browser.chrome_major || '?') + (QUICK_MODE ? ' (QUICK TEST)' : '');
      $('chkHash').textContent = this.manifest.build_hash.slice(0, 12) + ' · ' + this.manifest.version_status;
      $('chkHash').className = 'v ' + (this.manifest.mismatch ? 'bad' : 'ok');

      let blockMsg = '';
      if (this.manifest.mismatch) blockMsg += 'Refusing to run: integrity check failed (' + this.manifest.integrity_problems.join('; ') + '). Tap Update to reload the latest version. ';
      if (this.webgl2Available === false) blockMsg += NO_WEBGL2_MSG + ' ';
      if (battBlocked) blockMsg += 'Unplug charger and ensure battery >= 80% before starting. ';
      $('blockBanner').style.display = blockMsg ? 'block' : 'none';
      $('blockBanner').textContent = blockMsg;

      const blocked = !!blockMsg;
      const resumeBtn = $('resumeBtn');
      const run1Btn = $('run1Btn');
      const run2Btn = $('run2Btn');
      const run3Btn = $('run3Btn');

      if (cp) {
        const compat = this.checkResumeCompatibility(cp);
        $('chkSaved').textContent = cp.status + ' (Run ' + cp.current_run + ', ' + fmtTime(cp.active_search_ms || 0) + ')';
        $('shareStartBtn').disabled = false;

        // Cool-down check
        const endedAt = this.cooldownStart(cp);
        const sinceMs = endedAt ? (Date.now() - endedAt) : CONFIG.TIMING.cooldownMinMs;
        const coolRemainMs = Math.max(0, CONFIG.TIMING.cooldownMinMs - sinceMs);
        if (coolRemainMs > 0) {
          $('coolBanner').style.display = 'block';
          $('coolBanner').textContent = 'Cool-down enforced (Section 7): ' + fmtTime(coolRemainMs) + ' remaining before next run or resume.';
          clearTimeout(this._coolTimer);
          this._coolTimer = setTimeout(() => { if ($('start').classList.contains('on')) this.refreshStartScreen(); }, 1000);
        } else {
          $('coolBanner').style.display = 'none';
        }

        const resumable = cp.status === 'paused' || cp.status === 'running';
        const canResume = resumable && compat.ok && !blocked && coolRemainMs === 0;
        resumeBtn.style.display = resumable && !cp.pending_restart ? 'block' : 'none';
        const restartBtn = $('restartBtn');
        restartBtn.style.display = cp.pending_restart ? 'block' : 'none';
        restartBtn.disabled = !(cp.pending_restart && compat.ok && !blocked);
        if (cp.pending_restart) restartBtn.textContent = 'Restart ' + cp.pending_restart.target + ' (' + cp.pending_restart.kind + ')';
        resumeBtn.disabled = !canResume;
        if (resumable && !compat.ok) {
          resumeBtn.textContent = 'Resume Blocked: ' + compat.reason;
        } else if (cp.status === 'running') {
          resumeBtn.textContent = 'Resume Interrupted Run (Run ' + cp.current_run + ')';
        } else {
          resumeBtn.textContent = 'Resume Saved Sitting (Run ' + cp.current_run + ')';
        }

        run1Btn.disabled = blocked || coolRemainMs > 0;
        run2Btn.disabled = blocked || coolRemainMs > 0 || !cp.run1_done || !cp.candidate_60;
        if (run3Btn) run3Btn.style.display = 'none';
      } else {
        $('chkSaved').textContent = 'None (fresh campaign)';
        $('shareStartBtn').disabled = true;
        $('coolBanner').style.display = 'none';
        resumeBtn.style.display = 'none';
        $('restartBtn').style.display = 'none';
        run1Btn.disabled = blocked;
        run2Btn.disabled = true;
        if (run3Btn) run3Btn.style.display = 'none';
      }
    },

    newCampaignState() {
      const axes = CONFIG.LADDER.map((a) => ({
        id: a.id,
        status: 'coarse', // coarse | bisect | done | capped | inconclusive | cut_short
        coarseIdx: 0,
        lastPassVal: clone(a.baseVal),
        failVal: null,
        fineLo: null,
        fineHi: null,
        fineCand: null,
        active: true
      }));
      return {
        campaign_id: uuid(),
        build_id: CONFIG.BUILD_ID,
        spec_sha256: CONFIG.SPEC_SHA256,
        build_hash: this.manifest.build_hash,
        preset_hash: this.manifest.preset_hash,
        keep120: CONFIG.KEEP120,
        device: clone(this.deviceFp),
        browser: clone(this.browser),
        status: 'running',
        current_run: 1,
        stage: 'preflight',
        display_mode: null, // '120' | '60'
        flags: [],
        t120_status: CONFIG.NOT_MEASURABLE_120, // B2: browser mode measures T60 only
        S: clone(CONFIG.PRESET),
        history: [{ label: 'preset', S: clone(CONFIG.PRESET) }],
        last_climbed_axis: null,   // last axis whose passing rung raised S (round-robin state)
        last_climbed_val: null,
        candidate_60: null,
        candidate_120: null,
        bar60: null,
        bar120: { status: CONFIG.NOT_MEASURABLE_120, note: CONFIG.NATIVE_CONFIRM_NOTE },
        floor_passed: null,
        search_direction: null,
        preset_gap: null,
        below_preset_decision: null,
        downAxes: CONFIG.DOWN_LADDER.map((a) => ({ id: a.id, stepIdx: -1, maxSteps: a.steps.length, refined: false })),
        downState: { phase: 'find_pass', rrCursor: 0, passingS: null, passingSteps: null, refineIdx: 0 },
        axes,
        rrCursor: 0,
        rungIndex: 0,
        downwardQ: { needed: false, active: false, lo: 0.0, hi: 1.0, bestQ: null, bestS: null, done: false },
        probeBaseline: null,
        bridgeResult: null,
        active_search_ms: 0,
        auto_restarts: { T60: 0, T120: 0 },
        hold_fails: { T60: 0, T120: 0 },
        hold_attempts: 0,
        pending_restart: null,     // { target, kind: 'invalid' | 'stepdown', reason } when waiting for a tap
        hold_log: [],
        run1_done: false,
        run2_done: false,
        run3_done: false,
        last_record_hash: 'GENESIS',
        last_run_ended_at: null,
        events: []
      };
    },

    addFlag(flag) {
      if (!this.campaign.flags.includes(flag)) this.campaign.flags.push(flag);
    },

    syncDeviceLimits() {
      const C = this.campaign;
      const info = this.engine && this.engine.bufferInfo;
      if (!C || !info) return;
      const D = C.device_limits || { configurations: [], rungs: [] };
      const key = canonicalJson(info);
      if (!D.configurations.some((x) => canonicalJson(x) === key)) D.configurations.push(clone(info));
      const selected = C.device_limits_from_scored && C.last_scored_buffer ? C.last_scored_buffer : info;
      Object.assign(D, clone(selected));
      const capped = D.configurations.filter((x) => x.device_limit_capped);
      D.device_limit_capped = capped.length > 0;
      D.lower_bound = capped.length > 0;
      D.pass_at_stated_res = capped.length === 0;
      D.flags = capped.length ? ['device_limit_capped', 'lower_bound'] : [];
      if (capped.length) {
        this.addFlag('device_limit_capped');
        this.addFlag('lower_bound');
      }
      C.device_limits = D;
    },

    deviceLimitFinalResult(C) {
      const D = C.device_limits || null;
      const capped = !!(D && D.device_limit_capped);
      const refused = !!C.fbo_refusal;
      return Object.assign({}, D ? clone(D) : {}, {
        configurations: undefined,
        rungs: D ? clone(D.rungs || []) : [],
        status: C.status,
        device_limit_capped: capped,
        lower_bound: capped || (C.flags || []).includes('lower_bound'),
        pass_at_stated_res: capped || refused ? false : null,
        preset_passed: C.floor_passed === undefined ? null : C.floor_passed,
        below_preset_open_question: C.floor_passed === false,
        below_preset_status: C.floor_passed === false ? 'open_question_for_jeremy' : null,
        result: refused ? 'refused_incomplete_framebuffer' : (capped ? 'lower_bound' : (C.floor_passed === false ? 'below_preset_open_question' : 'as_stated')),
        flags: capped ? Array.from(new Set((C.flags || []).concat(['device_limit_capped', 'lower_bound']))) : (C.flags || []).slice()
      });
    },

    async logRecord(type, data) {
      if (type === 'scene_loop' && data.scored && data.buffer) {
        this.campaign.last_scored_buffer = clone(data.buffer);
        this.campaign.device_limits_from_scored = true;
      } else if (type === 'scene_loop_discarded' && this.campaign.last_scored_buffer) {
        this.campaign.device_limits_from_scored = true;
      }
      this.syncDeviceLimits();
      const linked = Object.assign({}, data);
      const active = this.campaign.active_loop;
      if (active && (type === 'scene_loop' || type === 'scene_loop_discarded' || type === 'scene_loop_context_lost') &&
          !linked.loop_id && linked.scene === active.scene && linked.label === active.label) {
        linked.loop_id = active.loop_id;
      }
      const res = await Store.appendRecord(
        Object.assign({ campaign_id: this.campaign.campaign_id, run: this.campaign.current_run, type }, linked),
        this.campaign.last_record_hash
      );
      this.campaign.last_record_hash = res.record_hash;
      return res;
    },

    collectBloomTiming(level) {
      const C = this.campaign;
      if (!C.bloom_gpu_by_level) C.bloom_gpu_by_level = {};
      const E = this.engine;
      if (E) E.harvestTimerQueries();
      if (E && E.bloomCollected && E.bloomCollected.length) {
        if (!C.bloom_samples) C.bloom_samples = {};
        for (const sample of E.bloomCollected) {
          const k = String(sample.level);
          if (!C.bloom_samples[k]) C.bloom_samples[k] = [];
          C.bloom_samples[k].push(sample.ms);
          if (C.bloom_samples[k].length > 300) C.bloom_samples[k].shift();
        }
        E.bloomCollected = [];
      }
      for (let l = 0; l <= 3; l++) {
        const samples = C.bloom_samples && C.bloom_samples[String(l)] ? C.bloom_samples[String(l)] : [];
        if (l === 0) {
          C.bloom_gpu_by_level[l] = {
            level: 0, enabled: false, iterations: 0, passes: 0,
            gpu_ms: 'not measured', samples_n: 0, source: 'not measured', note: 'bloom off'
          };
        } else {
          C.bloom_gpu_by_level[l] = {
            level: l, enabled: true, iterations: l, passes: 1 + 2 * l,
            gpu_ms: samples.length ? rn(median(samples), 1000) : 'not measured',
            samples_n: samples.length,
            source: samples.length ? 'timer_query' : 'not measured'
          };
        }
      }
      return {
        level,
        gpu_ms: C.bloom_gpu_by_level[level] ? C.bloom_gpu_by_level[level].gpu_ms : 'not measured',
        by_level: clone(C.bloom_gpu_by_level)
      };
    },

    async saveCheckpointNow(statusOverride) {
      this.syncDeviceLimits();
      if (statusOverride) this.campaign.status = statusOverride;
      if (this.engine && (this.campaign.bloom_gpu_by_level || (this.engine.bloomCollected && this.engine.bloomCollected.length) || this.engine.pendingTimerQueries.length)) {
        this.collectBloomTiming(this.engine.appliedS ? (this.engine.appliedS.bloom || 0) : 0);
      }
      await Store.saveCheckpoint(this.campaign);
    },

    // ========================================================================
    // LOW-LEVEL FRAME RUNNERS (rAF on EVERY callback per Section 0)
    // ========================================================================
    async runClearFrames(durationMs, label) {
      $('phaseLine').textContent = label;
      const intervals = [];
      let last = 0;
      const start = performance.now();
      return new Promise((resolve) => {
        const step = (now) => {
          if (this.stopRequested) { resolve(intervals); return; }
          this.engine.renderClearFrame();
          if (last > 0) intervals.push(now - last);
          last = now;
          if (now - start >= durationMs) { resolve(intervals); return; }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    },

    async runReferenceCheck(isPreflight, phaseTag) {
      const dur = isPreflight ? CONFIG.TIMING.preflightMs : CONFIG.TIMING.refCheckMs;
      let attempts = 0;
      let lastRes = null;

      while (attempts <= CONFIG.REFRESH.maxRetriesPerCheck) {
        const ivs = await this.runClearFrames(dur, (isPreflight ? 'Preflight' : 'Reference check') + ' (' + (attempts + 1) + ')');
        lastRes = classifyRefresh(ivs);
        await this.logRecord('refresh_check', {
          phase: phaseTag,
          is_preflight: isPreflight,
          attempt: attempts + 1,
          raw_hz: lastRes.raw_hz,
          inferred_hz: lastRes.inferred_hz,
          cls: lastRes.cls,
          median_ms: lastRes.median_ms,
          share_120: lastRes.share_120,
          share_60: lastRes.share_60,
          current_mode: this.campaign.display_mode,
          screen: screen.width + 'x' + screen.height,
          dpr: window.devicePixelRatio || 1,
          drawing_buffer: this.engine.cv.width + 'x' + this.engine.cv.height,
          intervals: ivs.map((x) => rn(x, 100))
        });

        if (lastRes.cls === '120' || lastRes.cls === '60') {
          $('mHz').textContent = lastRes.cls + ' Hz';
          return { ok: true, res: lastRes, retriesUsed: attempts };
        }

        // Other or unstable reading (Section 4)
        attempts++;
        if (attempts <= CONFIG.REFRESH.maxRetriesPerCheck) {
          await new Promise((r) => setTimeout(r, CONFIG.TIMING.refRetryWaitMs));
        }
      }

      this.unknownEventsThisSitting++;
      return { ok: false, res: lastRes, retriesUsed: attempts, unknownPause: true };
    },

    // Run one full 20 s scored scene loop (with settle + optional probe frame at t=10s)
    async runSceneLoop(sceneId, S, label) {
      this.activeLoopState = null;
      try {
        const result = await this.runSceneLoopInner(sceneId, S, label);
        // The discarded attempt is already saved. Wait until the page is visible again
        // before the caller starts a retest, so a hidden period does not consume retries.
        if (result && result.discarded && document.hidden && !this.stopRequested) {
          await new Promise((resolve) => {
            const check = () => {
              if (!document.hidden || this.stopRequested) {
                clearInterval(timer);
                document.removeEventListener('visibilitychange', check);
                window.removeEventListener('pageshow', check);
                resolve();
              }
            };
            const timer = setInterval(check, 250);
            document.addEventListener('visibilitychange', check);
            window.addEventListener('pageshow', check);
            check();
          });
        }
        return result;
      } catch (err) {
        const st = this.activeLoopState;
        if (st && !st.saved) {
          try {
            await this.logDiscardedLoop(st.makeRecord('error', { phase: st.phase, error: String(err && err.message || err) }));
            st.saved = true;
          } catch (_) {}
        }
        throw err;
      } finally {
        this.activeLoopInterrupt = null;
        this.activeLoopState = null;
      }
    },

    async logDiscardedLoop(rec) {
      const clean = Object.assign({}, rec, { discarded: true, scored: false, t60: null, t120: null });
      const saved = await this.logRecord('scene_loop_discarded', clean);
      return Object.assign({}, clean, { discard_record_hash: saved.record_hash });
    },

    // A completed loop can still be invalidated by the reference check that follows it.
    // The log is append-only, so add a discard record that points back to the original.
    async discardAfterReference(loopRes, action) {
      if (!loopRes || loopRes.discarded) return loopRes;
      const reason = action.changed ? 'display_refresh_changed' :
        (action.unstableInterrupted ? 'display_refresh_unstable' : 'display_refresh_check_failed');
      const rec = await this.logDiscardedLoop({
        scene: loopRes.scene,
        label: loopRes.label,
        rung: loopRes.rung,
        rung_index: loopRes.rung_index,
        stage: loopRes.stage,
        attempt: loopRes.attempt,
        phase: 'post_reference',
        reason: reason,
        reason_flags: [reason],
        external_events: [],
        refresh: { changed: !!action.changed, unstable: !!action.unstableInterrupted, pause: !!action.pause, detail: action.reason || null },
        settings: loopRes.settings ? clone(loopRes.settings) : null,
        display_mode: loopRes.display_mode || null,
        original_record_hash: loopRes.record_hash || null,
        intervals_n: loopRes.intervals ? loopRes.intervals.length : 0,
        intervals: loopRes.intervals ? loopRes.intervals.slice() : [],
        settle_intervals: loopRes.settle_intervals ? loopRes.settle_intervals.slice() : []
      });
      return Object.assign({}, rec, { original_loop_discarded: true });
    },

    async runSceneLoopInner(sceneId, S, label) {
      const isBridge = sceneId === 'BRIDGE';
      const C = this.campaign;
      if (!C.loop_attempts) C.loop_attempts = {};
      const attemptKey = [C.current_run, C.stage || '', C.rungIndex, label, sceneId].join('|');
      const attempt = (C.loop_attempts[attemptKey] || 0) + 1;
      C.loop_attempts[attemptKey] = attempt;
      const meta = {
        scene: sceneId, label: label, rung: label,
        rung_index: isBridge ? null : C.rungIndex,
        stage: C.stage || null, attempt: attempt
      };

      const contextSeqAtStart = this.engine.contextLossSeq;
      const startedInRestoreWindow = !!(this.engine.contextLost || this.engine.restorePending ||
        (this.engine.gl && this.engine.gl.isContextLost()));
      const inRestoreWindow = () => startedInRestoreWindow || this.engine.contextLost ||
        this.engine.restorePending || this.engine.contextLossSeq !== contextSeqAtStart ||
        !!(this.engine.gl && this.engine.gl.isContextLost());

      // Capture external events from the moment this attempt begins, including bridge startup.
      const loopStartedAt = performance.now();
      this.externalEventQueue = [];
      this.loopExternalEvents = [];
      const T = CONFIG.TIMING;
      const settleIvs = [];
      const intervals = [];
      let loopError = null;
      let settleContextLost = false;
      const failLoop = (err) => {
        loopError = err;
        if (this.activeLoopInterrupt) this.activeLoopInterrupt();
      };
      const state = { phase: 'start', saved: false, makeRecord: null };
      this.activeLoopState = state;
      const makeRecord = (reason, extra) => {
        // reason_flags is built from the same external-event list written to external_events.
        // Context-loss discards override external_events with the window-matched list (DESIGN L66),
        // so flags must follow that list, not the unfiltered queue.
        const events = (extra && Array.isArray(extra.external_events))
          ? extra.external_events
          : this.externalEventQueue.slice();
        const flags = [reason];
        for (const e of events) if (e && e.kind && !flags.includes(e.kind)) flags.push(e.kind);
        return Object.assign({}, meta, {
          reason: reason,
          reason_flags: flags,
          phase: state.phase,
          external_events: events,
          settings: clone(S),
          display_mode: C.display_mode || null,
          intervals_n: intervals.length,
          intervals: intervals.slice(),
          settle_intervals: settleIvs.slice()
        }, extra || {});
      };
      state.makeRecord = makeRecord;
      C.active_loop = Object.assign({}, meta, {
        loop_id: uuid(), settings: clone(S), display_mode: C.display_mode || null,
        started_at: new Date().toISOString()
      });
      await this.saveCheckpointNow();
      state.phase = 'start';
      const discard = async (reason, extra, result) => {
        state.saved = true;
        const rec = await this.logDiscardedLoop(makeRecord(reason, extra));
        return Object.assign({}, rec, result || {});
      };
      const eventReason = () => {
        const e = this.externalEventQueue[0];
        return e ? e.kind : 'external_interruption';
      };

      const discardRestoreWindow = async (phaseOverride, originalRecordHash) => {
        const lostPhase = phaseOverride || state.phase;
        this.activeLoopInterrupt = null;
        state.phase = 'restore_check';
        const nowAtDiscard = performance.now();
        const lossAt = (this.engine.lastContextLostAt && this.engine.lastContextLostAt <= nowAtDiscard &&
          (this.engine.lastContextLostAt >= loopStartedAt || startedInRestoreWindow))
          ? this.engine.lastContextLostAt : nowAtDiscard;
        const extWindowStart = Math.min(loopStartedAt, lossAt);
        const extWindowEnd = lossAt + T.ctxExtWindowMs;
        const getMatchedExternalEvents = () => this.loopExternalEvents.filter((e) => e.t >= extWindowStart && e.t <= extWindowEnd);
        const handleRestoreFboRefusal = async (fboErr) => {
          this.engine.restoreFboError = null;
          fboErr.atRestore = true;
          const matchedExt = getMatchedExternalEvents();
          const fboRec = {
            phase: lostPhase,
            context_lost: true,
            context_restored: true,
            context_restore: true,
            context_restore_verified: false,
            context_restore_retry: false,
            context_restore_failed: true,
            refused_incomplete_framebuffer: true,
            fbo: fboErr.fbo,
            framebuffer_status: fboErr.fboStatus,
            verdict: 'refused_incomplete_framebuffer',
            context_loss_at_ms: lossAt,
            context_loss_ext_window_ms: T.ctxExtWindowMs,
            external_events: matchedExt
          };
          if (originalRecordHash) {
            fboRec.original_record_hash = originalRecordHash;
            fboRec.original_loop_discarded = true;
          }
          await discard('refused_incomplete_framebuffer', fboRec);
          throw fboErr;
        };

        let restored = false;
        while (performance.now() - lossAt < T.ctxRestoreTimeoutMs) {
          const pendingFboErr = this.engine.restoreFboError || this.engine.fboError;
          if (pendingFboErr && pendingFboErr.code === 'FBO_INCOMPLETE') {
            return await handleRestoreFboRefusal(pendingFboErr);
          }
          if (!this.engine.contextLost && this.engine.gl && !this.engine.gl.isContextLost()) {
            restored = true;
            break;
          }
          if (this.stopRequested) break;
          await new Promise((r) => setTimeout(r, 200));
        }
        const postWaitFboErr = this.engine.restoreFboError || this.engine.fboError;
        if (postWaitFboErr && postWaitFboErr.code === 'FBO_INCOMPLETE') {
          return await handleRestoreFboRefusal(postWaitFboErr);
        }

        let check = null;
        if (restored && !this.stopRequested) {
          try {
            check = await this.engine.verifyRestoredContext(isBridge ? 'BRIDGE' : sceneId, S);
          } catch (err) {
            if (err && err.code === 'FBO_INCOMPLETE') {
              return await handleRestoreFboRefusal(err);
            }
            throw err;
          } finally {
            this.syncDeviceLimits();
          }
          await this.logRecord('context_restore_check', Object.assign({}, meta, {
            scored: false, discarded: false, check: check
          }));
          restored = !this.engine.contextLost && !!this.engine.gl && !this.engine.gl.isContextLost();
        }
        const postCheckFboErr = this.engine.restoreFboError || this.engine.fboError;
        if (postCheckFboErr && postCheckFboErr.code === 'FBO_INCOMPLETE') {
          return await handleRestoreFboRefusal(postCheckFboErr);
        }

        // DESIGN.md L66: wait out the 2 s post-loss window if no external event has been logged yet.
        while (!this.stopRequested && getMatchedExternalEvents().length === 0 && performance.now() < extWindowEnd) {
          const wFboErr = this.engine.restoreFboError || this.engine.fboError;
          if (wFboErr && wFboErr.code === 'FBO_INCOMPLETE') {
            return await handleRestoreFboRefusal(wFboErr);
          }
          await new Promise((r) => setTimeout(r, 50));
        }

        const matchedExt = getMatchedExternalEvents();
        const hasExternal = matchedExt.length > 0;
        const cause = hasExternal ? 'external' : 'self_caused';
        const ok = !!(check && check.ok && !this.engine.restorePending);
        const retryAgain = !!(check && !check.ok && check.failures.includes('context_lost'));
        const reason = restored && check && !check.ok && !retryAgain ? 'context_restore_check_failed' : 'context_restore_window';
        const info = {
          phase: lostPhase,
          loss_cause: cause,
          context_lost: true,
          context_restored: restored,
          context_restore: true,
          context_restore_verified: ok,
          context_loss_cause: cause,
          context_loss_external: hasExternal,
          context_loss_self_caused: !hasExternal,
          context_loss_at_ms: lossAt,
          context_loss_ext_window_ms: T.ctxExtWindowMs,
          context_restore_retry: hasExternal && (ok || retryAgain),
          context_restore_failed: !ok && !this.stopRequested && !retryAgain,
          interrupted: hasExternal,
          verdict: 'discarded',
          external_events: matchedExt,
          restore_check: check
        };
        if (originalRecordHash) {
          info.original_record_hash = originalRecordHash;
          info.original_loop_discarded = true;
        }
        if (this.stopRequested) {
          await discard('context_restore_window', Object.assign({}, info, {
            interrupted: false, stopped: true, context_restore_retry: false, context_restore_failed: false
          }));
          return { aborted: true, discarded: true, scored: false };
        }
        const d = await discard(reason, info);
        return d;
      };

      if (inRestoreWindow() && !this.stopRequested) {
        if (isBridge) {
          // Preserve the bridge integrity check before discarding a bridge loop.
          const bi = await Bridge.start();
          if (!bi.hash_match) {
            await this.logRecord('bridge_hash_mismatch', bi);
            await discard('bridge_hash_mismatch', { bridge: bi });
            return { aborted: true, bridge_hash_mismatch: true, bridge: bi, discarded: true, scored: false };
          }
        }
        return await discardRestoreWindow('start');
      }

      if (isBridge) {
        const bi = await Bridge.start();
        if (!bi.hash_match) {
          await this.logRecord('bridge_hash_mismatch', bi);
          await discard('bridge_hash_mismatch', { bridge: bi });
          return { aborted: true, bridge_hash_mismatch: true, bridge: bi, discarded: true, scored: false };
        }
      } else {
        try {
          this.engine.applySettings(S, sceneId);
        } catch (err) {
          if (inRestoreWindow() && !this.stopRequested) return await discardRestoreWindow('start');
          throw err;
        } finally {
          this.syncDeviceLimits();
        }
      }
      const loopBufferInfo = !isBridge && this.engine.bufferInfo ? clone(this.engine.bufferInfo) : null;
      if (loopBufferInfo) {
        C.device_limits_from_scored = false;
        this.syncDeviceLimits();
      }
      if (loopBufferInfo && loopBufferInfo.device_limit_capped) {
        if (this.activeRungCap && !this.activeRungCap.buffer) this.activeRungCap.buffer = clone(loopBufferInfo);
        if (!isBridge && C.rung_progress && C.current_run === 1 && !label.startsWith('Hold ')) {
          // Persist across a pause/resume of this rung.
          C.rung_progress.capped_buffer = C.rung_progress.capped_buffer || clone(loopBufferInfo);
        }
      }
      const streamedBytes = isBridge ? 0 : this.engine.stepStreaming(sceneId);
      this.lastBufSig = this.engine.cv.width + 'x' + this.engine.cv.height + '@' + (window.devicePixelRatio || 1);
      if (document.hidden && this.running && !this.externalEventQueue.some((e) => e.kind === 'visibility_hidden')) {
        this.recordExternalEvent('visibility_hidden', 'Page hidden');
      }
      let settleLong = false;
      let stableStreak = 0;

      // 1) Settle phase (Section 2: >= 2 s, until 30 consecutive intervals within +/-20% of median, max 5 s)
      $('phaseLine').textContent = label + ' · Settle (' + sceneId + ')';
      state.phase = 'settle';
      await new Promise((done) => {
        let finished = false;
        const resolve = () => {
          if (finished) return;
          finished = true;
          this.activeLoopInterrupt = null;
          done();
        };
        const t0 = performance.now();
        let last = 0;
        this.activeLoopInterrupt = resolve;
        if (this.stopRequested || this.externalEventQueue.length) { resolve(); return; }
        const step = (now) => {
          if (finished) return;
          if (this.stopRequested || this.externalEventQueue.length) { resolve(); return; }
          try {
            if (!isBridge) this.engine.renderSceneFrame(sceneId, S, (now - t0) / 1000, 'settle');
          } catch (err) { failLoop(err); return; }
          const settleSig = this.engine.cv.width + 'x' + this.engine.cv.height + '@' + (window.devicePixelRatio || 1);
          if (settleSig !== this.lastBufSig) {
            this.recordExternalEvent('buffer_or_dpr_change', this.lastBufSig + ' -> ' + settleSig);
            return;
          }
          if (last > 0) {
            const d = now - last;
            settleIvs.push(d);
            if (now - t0 >= T.settleMinMs) {
              const med = median(settleIvs.slice(-40)) || d;
              if (Math.abs(d - med) <= med * T.settleTol) stableStreak++;
              else stableStreak = 0;
              if (stableStreak >= T.settleStableFrames) { resolve(); return; }
            }
          }
          last = now;
          if (now - t0 >= T.settleMaxMs) { settleLong = true; resolve(); return; }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      if (inRestoreWindow() && !this.stopRequested) return await discardRestoreWindow('settle');
      if (loopError) throw loopError;

      if (this.stopRequested) {
        await discard(this.externalEventQueue.length ? eventReason() : 'user_stopped', { stopped: true });
        return { aborted: true, discarded: true, scored: false };
      }
      if (this.externalEventQueue.length) {
        const d = await discard(eventReason(), null, { interrupted: true });
        return d;
      }
      if (this.engine.contextLost) {
        // Handle a context loss during settling through the same context-loss path below.
        settleContextLost = true;
      }

      if (!isBridge) this.engine.verifyAllFBOs();

      // 2) Scored 20.0 s loop from t = 0
      $('phaseLine').textContent = label + ' · Scene ' + sceneId + ' (' + CONFIG.SCENES[sceneId].name + ')';
      state.phase = settleContextLost ? 'settle' : 'scored';
      let probeSample = null;
      let probeDone = false;
      let selfFreeze = false;
      let dynamicResViolation = false;
      let ctxLost = settleContextLost;
      let bridgeTimedOut = false;

      if (!settleContextLost) await new Promise((done) => {
        let finished = false;
        let timer = null;
        const resolve = () => {
          if (finished) return;
          finished = true;
          if (timer !== null) clearTimeout(timer);
          this.activeLoopInterrupt = null;
          done();
        };
        const loopStart = performance.now();
        let last = 0;
        this.activeLoopInterrupt = () => {
          if (this.engine.contextLost && !this.stopRequested) ctxLost = true;
          resolve();
        };
        const bridgeTimeoutMs = FORCE_BRIDGE_TIMEOUT ? 1500 : CONFIG.BRIDGE_TIMEOUT_MS;
        if (isBridge) {
          timer = setTimeout(() => {
            bridgeTimedOut = FORCE_BRIDGE_TIMEOUT || intervals.length === 0 || intervals.length < CONFIG.BRIDGE_MIN_INTERVALS;
            resolve();
          }, bridgeTimeoutMs);
        }
        const step = (now) => {
          if (finished) return;
          try {
            stepInner(now);
          } catch (err) {
            loopError = err;
            resolve();
          }
        };
        const stepInner = (now) => {
          if (this.stopRequested) { resolve(); return; }
          if (inRestoreWindow()) { ctxLost = true; resolve(); return; }

          // Check DPR / drawing-buffer change (Section 2 interruption)
          const curSig = this.engine.cv.width + 'x' + this.engine.cv.height + '@' + (window.devicePixelRatio || 1);
          if (curSig !== this.lastBufSig) {
            this.recordExternalEvent('buffer_or_dpr_change', this.lastBufSig + ' -> ' + curSig);
          }
          if (this.externalEventQueue.length) { resolve(); return; }

          const elapsedMs = now - loopStart;
          const tSec = elapsedMs / 1000;

          // Section 5 dedicated probe frame at t = 10.0 s every 60 s (excluded from scoring)
          if (!probeDone && tSec >= T.probePhaseSec && (now - this.lastProbeAtMs) >= T.probeIntervalMs) {
            probeDone = true;
            this.lastProbeAtMs = now;
            probeSample = this.engine.runProbeFrame();
            this.recordProbe(probeSample);
            last = 0; // exclude probe frame interval from scoring
            requestAnimationFrame(step);
            return;
          }

          const counts = isBridge ? null : this.engine.renderSceneFrame(sceneId, S, tSec, label);
          if (counts && (counts.drawing_buffer_w !== this.engine.cv.width || counts.target_draws !== S.draws)) {
            dynamicResViolation = true;
          }

          if (last > 0) {
            const d = now - last;
            intervals.push(d);
            if (d > T.selfFreezeMs) selfFreeze = true;
          }
          last = now;

          // Live HUD metrics update every ~12 frames
          if (intervals.length % 12 === 0 && intervals.length >= 6) {
            const recent = intervals.slice(-60);
            const st = scoreTarget(recent, CONFIG.THRESHOLDS.T60, false);
            $('mAvg').textContent = st.avg_fps;
            $('mLow').textContent = st.low_1pct_fps;
            $('mP95').textContent = st.p95_ms;
            $('mTime').textContent = fmtTime(this.campaign.active_search_ms + elapsedMs);
            $('telLine').textContent = 'Res ' + S.res + ' · Lights ' + S.lights + ' · Shadows ' + S.shadows + ' PCF' + S.pcf + ' · Particles ' + S.particles + ' · Content x' + S.contentMul;
            if (counts) {
              $('countsLine').textContent = 'Draws ' + counts.actual_draws + '/' + counts.target_draws +
                ' · Tris ' + counts.actual_tris + '/' + counts.target_tris +
                ' · Buf ' + counts.drawing_buffer_w + 'x' + counts.drawing_buffer_h +
                ' · Blended ' + counts.blended_draws;
            }
          }

          if (isBridge) {
            const actualElapsed = Math.max(elapsedMs, performance.now() - loopStart);
            const enough = intervals.length >= CONFIG.BRIDGE_MIN_INTERVALS && intervals.length > 0;
            if (actualElapsed >= bridgeTimeoutMs) {
              if (!enough || FORCE_BRIDGE_TIMEOUT) bridgeTimedOut = true;
              resolve(); return;
            }
            if (!FORCE_BRIDGE_TIMEOUT && enough && elapsedMs >= T.loopDurationMs) { resolve(); return; }
          } else if (elapsedMs >= T.loopDurationMs) { resolve(); return; }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      if ((ctxLost || inRestoreWindow()) && !this.stopRequested) return await discardRestoreWindow();
      if (loopError) throw loopError;

      if (this.stopRequested) {
        await discard(this.externalEventQueue.length ? eventReason() : 'user_stopped', { stopped: true });
        return { aborted: true, discarded: true, scored: false };
      }

      if (this.externalEventQueue.length) {
        return await discard(eventReason(), null, { interrupted: true });
      }

      // Never score a bridge loop without the required number of raw intervals.
      if (isBridge && (intervals.length === 0 || intervals.length < CONFIG.BRIDGE_MIN_INTERVALS || bridgeTimedOut || FORCE_BRIDGE_TIMEOUT)) {
        this.addFlag('bridge_insufficient_samples');
        C.bridge_insufficient_samples = C.bridge_insufficient_samples || [];
        C.bridge_insufficient_samples.push({
          label: label, attempt: attempt, intervals_n: intervals.length,
          required: CONFIG.BRIDGE_MIN_INTERVALS,
          timeout_ms: FORCE_BRIDGE_TIMEOUT ? 1500 : CONFIG.BRIDGE_TIMEOUT_MS
        });
        return await discard('bridge_insufficient_samples', {
          flag: 'bridge_insufficient_samples',
          timed_out: true,
          forced_timeout: !!FORCE_BRIDGE_TIMEOUT,
          required_intervals: CONFIG.BRIDGE_MIN_INTERVALS,
          timeout_ms: FORCE_BRIDGE_TIMEOUT ? 1500 : CONFIG.BRIDGE_TIMEOUT_MS,
          counts: Bridge.counts(),
          settle_long: settleLong
        }, { bridge_insufficient_samples: true });
      }

      if (!isBridge) this.engine.verifyAllFBOs();

      // Score both T60 and T120 from the exact same intervals (Section 0)
      let t60 = scoreTarget(intervals, CONFIG.THRESHOLDS.T60, selfFreeze);
      let t120 = scoreTarget(intervals, CONFIG.THRESHOLDS.T120, selfFreeze);

      // Optional test hook (?quick=1&simfail=N) to exercise bisection cleanly on SwiftShader
      if (SIM_FAIL_AFTER != null && this.simRungCounter >= SIM_FAIL_AFTER) {
        t60.pass = false;
        t120.pass = false;
      }

      if (PASS_LOOPS) { t60.pass = true; }
      if (FORCE_FAIL_AXIS && label.indexOf(AXIS_LABELS[FORCE_FAIL_AXIS] || '\u0000') >= 0) {
        t60.pass = false;
        t120.pass = false;
      }

      if (dynamicResViolation) {
        t60.pass = false;
        t120.pass = false;
      }

      const mem = (performance && performance.memory)
        ? { used_mb: rn(performance.memory.usedJSHeapSize / 1048576, 10), total_mb: rn(performance.memory.totalJSHeapSize / 1048576, 10) }
        : null;
      const gllStats = GLL && GLL.isRunning() ? GLL.stats() : null;

      const loopRec = {
        scene: sceneId,
        label,
        rung: label,
        rung_index: meta.rung_index,
        stage: meta.stage,
        attempt: attempt,
        scored: true,
        discarded: false,
        intervals_n: intervals.length,
        settings: clone(S),
        settle_long: settleLong,
        dynamic_res_violation: dynamicResViolation,
        t60,
        t120,
        counts: this.engine.lastFrameCounts,
        streamed_bytes: streamedBytes,
        js_heap: mem,
        worker_tick_ms: gllStats ? rn(gllStats.avgTickMsRecent, 100) : null,
        worker_missed_ticks: gllStats ? gllStats.missedTicks : null,
        gpu_timer_median_ms: this.engine.gpuTimeSamplesMs.length ? rn(median(this.engine.gpuTimeSamplesMs), 100) : 'not measured',
        battery: clone(this.battery),
        probe: probeSample,
        display_mode: this.campaign.display_mode,
        display_hz_60_hands_off: this.campaign.display_mode === '60',
        intervals: intervals.map((x) => rn(x, 100))
      };

      if (!isBridge && loopBufferInfo) {
        loopRec.buffer = clone(loopBufferInfo);
        loopRec.device_limit_capped = loopBufferInfo.device_limit_capped;
        if (loopBufferInfo.device_limit_capped) {
          loopRec.lower_bound = true;
          loopRec.pass_at_stated_res = false;
          loopRec.verdict = 'lower_bound';
          loopRec.flags = ['device_limit_capped', 'lower_bound'];
          for (const target of [loopRec.t60, loopRec.t120]) {
            if (target) {
              target.device_limit_capped = true;
              target.lower_bound = true;
              target.pass_at_stated_res = false;
              target.result = 'lower_bound';
            }
          }
        }
      }
      if (isBridge) {
        loopRec.required_intervals = CONFIG.BRIDGE_MIN_INTERVALS;
        loopRec.counts = Bridge.counts();
      }
      if (!isBridge) {
        loopRec.bloom_timing = this.collectBloomTiming(S.bloom || 0);
        const lt = (this.engine.lastFrameCounts && this.engine.lastFrameCounts.lighting_mode)
          ? {
              lighting_mode: this.engine.lastFrameCounts.lighting_mode,
              authored_lights: this.engine.lastFrameCounts.authored_lights,
              live_shadowed_lights: this.engine.lastFrameCounts.live_shadowed_lights,
              clustered_lights: this.engine.lastFrameCounts.clustered_lights,
              baked_probe_lights: this.engine.lastFrameCounts.baked_probe_lights
            }
          : computeLightTiers(S.lights);
        loopRec.lighting = lt;
      }
      if (inRestoreWindow()) return await discardRestoreWindow();
      state.saved = true;
      const savedLoop = await this.logRecord('scene_loop', loopRec);
      if (inRestoreWindow()) {
        return await discardRestoreWindow('save', savedLoop.record_hash);
      }
      return Object.assign({}, loopRec, { record_hash: savedLoop.record_hash, settle_intervals: settleIvs.slice() });
    },

    // ========================================================================
    // HEAT PROBE CALIBRATION & THROTTLE FLAG (Section 5)
    // ========================================================================
    async calibrateHeatProbe() {
      $('phaseLine').textContent = 'Calibrating cold heat probe (Section 5)...';
      // Size N so GPU probe takes ~6 ms (unless quick mode)
      if (!QUICK_MODE) {
        for (let tries = 0; tries < 6; tries++) {
          const p = this.engine.runProbeFrame();
          if (p.gpu_ms != null && p.gpu_ms >= 4.5 && p.gpu_ms <= 8.0) break;
          if (p.gpu_ms != null && p.gpu_ms > 0.2) {
            this.engine.probePassesN = Math.max(1, Math.min(128, Math.round(this.engine.probePassesN * (CONFIG.TIMING.probeTargetMs / p.gpu_ms))));
          }
        }
      }
      const gpuSamples = [], cpuSamples = [];
      for (let i = 0; i < CONFIG.TIMING.probeCalibCount; i++) {
        const p = this.engine.runProbeFrame();
        if (p.gpu_ms != null) gpuSamples.push(p.gpu_ms);
        if (p.cpu_ms != null) cpuSamples.push(p.cpu_ms);
      }
      const gpuMed = median(gpuSamples) || 1;
      const cpuMed = median(cpuSamples) || 1;
      const gpuNoise = (3 * mad(gpuSamples, gpuMed)) / Math.max(0.01, gpuMed);
      const cpuNoise = (3 * mad(cpuSamples, cpuMed)) / Math.max(0.01, cpuMed);
      const baseline = {
        passes_n: this.engine.probePassesN,
        gpu_median_ms: rn(gpuMed, 100),
        gpu_threshold: rn(Math.max(CONFIG.TIMING.probeMinThreshPct, 3 * gpuNoise), 1000),
        cpu_median_ms: rn(cpuMed, 100),
        cpu_threshold: rn(Math.max(CONFIG.TIMING.probeMinThreshPct, 3 * cpuNoise), 1000),
        samples: gpuSamples.length
      };
      this.campaign.probeBaseline = baseline;
      await this.logRecord('probe_calibration', baseline);
      return baseline;
    },

    recordProbe(p) {
      if (!p || !this.campaign.probeBaseline) return;
      this.probeHistory.push(p);
      if (this.probeHistory.length >= CONFIG.TIMING.probeWindowSize) {
        const win = this.probeHistory.slice(-CONFIG.TIMING.probeWindowSize);
        const gMed = median(win.map((x) => x.gpu_ms).filter((x) => x != null));
        const cMed = median(win.map((x) => x.cpu_ms).filter((x) => x != null));
        const B = this.campaign.probeBaseline;
        if (gMed != null && gMed > B.gpu_median_ms * (1 + B.gpu_threshold)) {
          this.addFlag('throttle_gpu');
          this.addFlag('throttle');
        }
        if (cMed != null && cMed > B.cpu_median_ms * (1 + B.cpu_threshold)) {
          this.addFlag('throttle_cpu');
          this.addFlag('throttle');
        }
      }
    },

    // ========================================================================
    // RUNG EVALUATOR (Section 2 Retry + Section 4 Display Switch + Addendum #3)
    // ========================================================================
    async evaluateRung(S, label, activeTargets) {
      const C = this.campaign;
      const snapshot = {
        rungIndex: C.rungIndex,
        hasProgress: Object.prototype.hasOwnProperty.call(C, 'rung_progress'),
        progress: C.rung_progress === undefined ? undefined : clone(C.rung_progress),
        hasConfirm: Object.prototype.hasOwnProperty.call(C, 'confirm_rungs'),
        confirm: C.confirm_rungs === undefined ? undefined : clone(C.confirm_rungs)
      };
      let result;
      const rungCap = { buffer: null };
      this.activeRungCap = rungCap;
      try {
        result = await this.evaluateRungInner(S, label, activeTargets);
      } catch (err) {
        if (err && err.code === 'FBO_INCOMPLETE') {
          C.rungIndex = snapshot.rungIndex;
          if (snapshot.hasProgress) C.rung_progress = snapshot.progress;
          else delete C.rung_progress;
          if (snapshot.hasConfirm) C.confirm_rungs = snapshot.confirm;
          else delete C.confirm_rungs;
        }
        this.activeRungCap = null;
        throw err;
      }
      this.activeRungCap = null;
      if (!rungCap.buffer && C.current_run === 1 && C.rung_progress && C.rung_progress.capped_buffer) {
        rungCap.buffer = C.rung_progress.capped_buffer;
      }
      if (!rungCap.buffer && result && result.device_limit_capped && result.buffer) rungCap.buffer = result.buffer;
      if (result && !result.aborted && !result.pause) {
        const scenes = Object.values(result.sceneResults || {});
        const cappedScene = scenes.find((x) => x && x.device_limit_capped) ||
          (rungCap.buffer ? { buffer: rungCap.buffer } : null);
        if (cappedScene) {
          const rungInfo = {
            device_limit_capped: true,
            lower_bound: true,
            pass_at_stated_res: false,
            verdict: 'lower_bound',
            flags: ['device_limit_capped', 'lower_bound'],
            buffer: clone(cappedScene.buffer)
          };
          Object.assign(result, clone(rungInfo));
          if (C.rung_progress && C.rung_progress.terminal) Object.assign(C.rung_progress.terminal, clone(rungInfo));
          if (C.confirm_rungs) {
            for (const cr of C.confirm_rungs) {
              if (cr.terminal && Object.values(cr.terminal.sceneResults || {}).some((x) => x && x.device_limit_capped)) {
                Object.assign(cr.terminal, clone({
                  device_limit_capped: true, lower_bound: true, pass_at_stated_res: false,
                  verdict: 'lower_bound', flags: ['device_limit_capped', 'lower_bound'],
                  buffer: Object.values(cr.terminal.sceneResults).find((x) => x && x.device_limit_capped).buffer
                }));
              }
            }
          }
          this.syncDeviceLimits();
          const rung = Object.assign({
            run: C.current_run, stage: C.stage || null, label: label,
            rung_index: C.rungIndex - 1, settings: clone(S)
          }, clone(rungInfo));
          const key = [rung.run, rung.stage, rung.label, rung.rung_index].join('|');
          if (!C.device_limits.rungs.some((x) => [x.run, x.stage, x.label, x.rung_index].join('|') === key)) {
            C.device_limits.rungs.push(rung);
            await this.logRecord('device_limit_rung', rung);
            await this.saveCheckpointNow();
          }
        }
      }
      return result;
    },

    async evaluateRungInner(S, label, activeTargets) {
      const C = this.campaign;
      const confirming = C.current_run !== 1;
      const key = canonicalJson({ run: C.current_run, stage: C.stage || null, label: confirming ? label : null, S, activeTargets });
      let P = null;
      if (confirming) {
        if (!C.confirm_rungs) C.confirm_rungs = [];
        if (this.confirmReplay) {
          const i = this.confirmReplayIndex || 0;
          const candidate = C.confirm_rungs[i];
          if (candidate && candidate.key === key) {
            P = candidate;
            this.confirmReplayIndex = i + 1;
            if (P.terminal) return clone(P.terminal);
            this.confirmReplay = false;
          } else {
            C.confirm_rungs = C.confirm_rungs.slice(0, i);
            this.confirmReplay = false;
          }
        }
      } else if (this.run1Replay) {
        this.run1Replay = false;
        if (C.rung_progress && C.rung_progress.key === key) P = C.rung_progress;
      }
      if (!P) {
        const pos = this.nextRungSearch || { rr_cursor: C.rrCursor, sim_rung_counter: this.simRungCounter };
        P = {
          key, run: C.current_run, stage: C.stage || null, label,
          rung_index: C.rungIndex,
          rr_cursor: pos.rr_cursor,
          sim_rung_counter: pos.sim_rung_counter,
          sceneResults: {}, rungInterrupts: 0,
          sceneRetests: { A: 0, B: 0, C: 0 },
          standingFails: { T60: false, T120: false },
          terminal: null
        };
        if (confirming) C.confirm_rungs.push(P);
        else C.rung_progress = P;
      }
      this.nextRungSearch = null;
      if (P.terminal) {
        C.rungIndex = Math.max(C.rungIndex, P.rung_index + 1);
        return clone(P.terminal);
      }
      C.rungIndex = P.rung_index + 1;
      await this.saveCheckpointNow();
      const rot = CONFIG.SCENE_ROTATIONS[P.rung_index % 3];
      const sceneResults = P.sceneResults;
      const sceneRetests = P.sceneRetests;
      const standingFails = P.standingFails;

      for (let si = 0; si < rot.length; si++) {
        const sceneId = rot[si];
        let doneScene = Object.prototype.hasOwnProperty.call(sceneResults, sceneId);

        while (!doneScene) {
          if (this.stopRequested) return { aborted: true };

          // Reference check BEFORE loop (Section 4)
          const preRef = await this.runReferenceCheck(false, label + ':pre:' + sceneId);
          const preAction = this.handleRefResult(preRef, 'search');
          if (preAction.pause) return { pause: true, pauseReason: preAction.reason };

          const loopRes = await this.runSceneLoop(sceneId, S, label);
          if (loopRes.aborted) return { aborted: true };

          // Charging started mid-loop -> save & pause immediately
          if (loopRes.external_events && loopRes.external_events.some((e) => e.kind === 'charging_started')) {
            return { pause: true, pauseReason: 'Charger plugged in; unplug and tap Resume.' };
          }

          if (loopRes.context_restore || loopRes.context_lost) {
            C.active_loop = null;
            if (loopRes.context_loss_self_caused || !loopRes.context_loss_external) {
              // DESIGN.md L66: self-caused WebGL context loss fails the rung for every active target
              // with NO retest. Verified restore within 10 s continues under that verdict; otherwise
              // save and pause requiring manual Resume.
              if (activeTargets.T60) standingFails.T60 = true;
              if (activeTargets.T120 && this.campaign.t120_status === 'active') standingFails.T120 = true;
              const failReason = loopRes.reason || 'webgl_context_lost_self_caused';
              const failedTargets = [];
              if (activeTargets.T60) failedTargets.push('T60');
              if (activeTargets.T120 && this.campaign.t120_status === 'active') failedTargets.push('T120');
              sceneResults[sceneId] = {
                pass60: false,
                pass120: false,
                context_lost: true,
                context_loss_cause: 'self_caused',
                context_restored: !!loopRes.context_restored,
                context_restore_verified: !!loopRes.context_restore_verified,
                reason: failReason,
                t60: null,
                t120: null
              };
              const failVerdict = {
                pass60: false,
                pass120: false,
                context_lost: true,
                context_loss_cause: 'self_caused',
                reason: failReason,
                failed_targets: failedTargets,
                sceneResults
              };
              P.terminal = clone(failVerdict);
              await this.logRecord('rung_verdict', {
                label: label,
                rung_index: P.rung_index,
                stage: C.stage || null,
                scene: sceneId,
                verdict: 'fail',
                reason: failReason,
                context_loss_cause: 'self_caused',
                context_restored: !!loopRes.context_restored,
                context_restore_verified: !!loopRes.context_restore_verified,
                pass60: false,
                pass120: false,
                failed_targets: failedTargets
              });
              await this.saveCheckpointNow();
              if (!loopRes.context_restore_verified) {
                return {
                  pause: true,
                  context_lost_pause: true,
                  pauseReason: loopRes.context_restored
                    ? 'WebGL context restore verification failed (self-caused loss); rung failed, no loop was scored.'
                    : 'WebGL context lost (self-caused) and did not restore within 10 s; rung failed. Manual Resume required.'
                };
              }
              return clone(P.terminal);
            }

            // External context loss (DESIGN.md L66-68)
            if (!loopRes.context_restore_retry) {
              await this.saveCheckpointNow();
              return {
                pause: true,
                context_lost_pause: true,
                pauseReason: loopRes.context_restored
                  ? 'WebGL context restore verification failed; no loop was scored.'
                  : 'WebGL context lost and did not restore within 10 s. Manual Resume required.'
              };
            }
          }

          // Reference check AFTER loop (Section 4: bounds the loop; verdict final only after this)
          let postAction = { pause: false, changed: false, unstableInterrupted: false };
          if (!loopRes.context_restore && !loopRes.interrupted) {
            const postRef = await this.runReferenceCheck(false, label + ':post:' + sceneId);
            postAction = this.handleRefResult(postRef, 'search');
            if (postAction.pause) {
              await this.discardAfterReference(loopRes, postAction);
              return { pause: true, pauseReason: postAction.reason };
            }
          }

          // Addendum #3: If a refresh change happened in postRef, it invalidates the just-completed
          // loop (even if it looked like a failure!) — rerun ONLY this rung's affected window.
          const affectedByRefresh = postAction.changed || postAction.unstableInterrupted;

          if (loopRes.interrupted || affectedByRefresh) {
            if (affectedByRefresh && !loopRes.discarded) {
              await this.discardAfterReference(loopRes, postAction);
            }
            P.rungInterrupts++;
            C.active_loop = null;
            let failure = null;
            const buildInconclusive = (incReason) => {
              const incTargets = [];
              const failedTargets = [];
              if (activeTargets.T60) {
                if (standingFails.T60) failedTargets.push('T60');
                else incTargets.push('T60');
              }
              if (activeTargets.T120 && this.campaign.t120_status === 'active') {
                if (standingFails.T120) failedTargets.push('T120');
                else incTargets.push('T120');
              }
              return {
                inconclusive: true,
                reason: incReason,
                inconclusive_targets: incTargets,
                failed_targets: failedTargets,
                pass60: false,
                pass120: false,
                sceneResults
              };
            };
            if (P.rungInterrupts > CONFIG.TIMING.maxInterruptsPerRung) {
              failure = buildInconclusive('too_many_interruptions');
            } else if (sceneRetests[sceneId] < CONFIG.TIMING.maxRetestsPerScenePerRung) {
              sceneRetests[sceneId]++;
            } else {
              failure = buildInconclusive('scene_interrupted_twice');
            }
            if (failure) {
              P.terminal = clone(failure);
              await this.logRecord('rung_verdict', {
                label: label,
                rung_index: P.rung_index,
                stage: C.stage || null,
                scene: sceneId,
                verdict: 'inconclusive',
                reason: failure.reason,
                inconclusive_targets: failure.inconclusive_targets,
                failed_targets: failure.failed_targets,
                rung_interrupts: P.rungInterrupts,
                scene_retests: clone(sceneRetests)
              });
            }
            await this.saveCheckpointNow();
            if (failure) return failure;
            continue; // rerun only this scene's window (1 retest per scene per rung)
          }

          // Uninterrupted completed loop (or unexcused WebGL context loss)
          const pass60 = !loopRes.context_lost && loopRes.t60 && loopRes.t60.pass;
          const pass120 = !loopRes.context_lost && this.campaign.t120_status === 'active' &&
            this.campaign.display_mode === '120' && loopRes.t120 && loopRes.t120.pass;

          if (!pass60) standingFails.T60 = true;
          if (activeTargets.T120 && !pass120) standingFails.T120 = true;

          sceneResults[sceneId] = { pass60, pass120, t60: loopRes.t60, t120: loopRes.t120 };
          if (loopRes.device_limit_capped) {
            Object.assign(sceneResults[sceneId], {
              device_limit_capped: true, lower_bound: true, pass_at_stated_res: false,
              verdict: 'lower_bound', flags: ['device_limit_capped', 'lower_bound'],
              buffer: clone(loopRes.buffer)
            });
            P.device_limit_capped = true;
            P.lower_bound = true;
            P.pass_at_stated_res = false;
          }
          doneScene = true;
          C.active_loop = null;

          // Early exit: if every active target failed on this scene, skip remaining scenes (Section 3)
          const t60StillAlive = activeTargets.T60 && !standingFails.T60;
          const t120StillAlive = activeTargets.T120 && this.campaign.t120_status === 'active' && !standingFails.T120;
          if (!t60StillAlive && !t120StillAlive) {
            P.terminal = clone({
              pass60: !standingFails.T60,
              pass120: activeTargets.T120 && this.campaign.t120_status === 'active' && !standingFails.T120,
              sceneResults
            });
          } else if (si === rot.length - 1) {
            P.terminal = clone({
              pass60: !standingFails.T60,
              pass120: activeTargets.T120 && this.campaign.t120_status === 'active' && !standingFails.T120,
              sceneResults
            });
          }
          await this.saveCheckpointNow();
          if (P.terminal) return clone(P.terminal);
        }
      }

      P.terminal = clone({
        pass60: !standingFails.T60,
        pass120: activeTargets.T120 && this.campaign.t120_status === 'active' && !standingFails.T120,
        sceneResults
      });
      return clone(P.terminal);
    },

    handleRefResult(refOut, phase) {
      if (!refOut.ok) {
        if (this.unknownEventsThisSitting >= CONFIG.REFRESH.maxUnknownEventsPerSitting || refOut.unknownPause) {
          return { pause: true, reason: 'Refresh unstable or unsupported; resume later.' };
        }
        return { unstableInterrupted: true };
      }

      const newMode = refOut.res.cls; // '120' or '60'
      const curMode = this.campaign.display_mode;

      // Initial mode set by preflight
      if (!curMode) {
        this.campaign.display_mode = newMode;
        if (newMode === '60') {
          this.addFlag('display_hz_60_hands_off');
          if (phase === 'search' || phase === 'run3') {
            this.campaign.t120_status = CONFIG.NOT_MEASURABLE_120;
            this.campaign.candidate_120 = null;
          }
        }
        return { changed: false };
      }

      // Stable reading at current mode is NEVER an interruption (Section 4)
      if (newMode === curMode) {
        return { changed: false, unstableInterrupted: refOut.retriesUsed > 0 };
      }

      // Display mode changed!
      this.displayChangesThisSitting++;
      this.campaign.display_mode = newMode;
      this.addFlag('mixed_refresh');
      if (newMode === '60') this.addFlag('display_hz_60_hands_off');

      // 120 -> 60 or 60 -> 120 in search: T120 is not measurable for rest of search
      if (phase === 'search' || phase === 'run3') {
        this.campaign.t120_status = CONFIG.NOT_MEASURABLE_120;
        this.campaign.candidate_120 = null;
        this.campaign.downwardQ.active = false;
      }

      if (this.displayChangesThisSitting >= CONFIG.REFRESH.maxDisplayChangesPerSitting) {
        return { changed: true, pause: true, reason: 'Repeated display refresh switching (3 changes in one sitting); paused for manual resume.' };
      }
      return { changed: true };
    },

    // ========================================================================
    // RUN 1: INTERLEAVED ROUND-ROBIN SEARCH + SEPARATE DOWNWARD T120 (Section 3 + Addendum)
    // ========================================================================
    async executeRun1(isResume) {
      const C = this.campaign;
      C.current_run = 1;
      this.sittingStartMs = performance.now();

      // Preflight (10 s clear-only)
      const pf = await this.runReferenceCheck(true, 'run1:preflight');
      const pfAct = this.handleRefResult(pf, 'search');
      if (pfAct.pause) return this.pauseAndShow(pfAct.reason);

      if (isResume && C.rung_progress) {
        C.rrCursor = C.rung_progress.rr_cursor;
        this.simRungCounter = C.rung_progress.sim_rung_counter || 0;
        C.rungIndex = C.rung_progress.rung_index;
        this.run1Replay = true;
      } else if (isResume && typeof C.search_steps === 'number') {
        this.simRungCounter = C.search_steps;
      }
      if (isResume && C.probeBaseline && C.probeBaseline.passes_n) {
        this.engine.probePassesN = C.probeBaseline.passes_n;
      }

      if (!C.preset_done) {
        // Cold heat probe calibration (Section 5)
        if (!C.probeBaseline) {
          await this.calibrateHeatProbe();
          await this.saveCheckpointNow('running');
        }

        // Bridge run: 3 loops of v1.1.1 preset scene a9aefc18fc714399 (Section 8)
        C.stage = 'bridge';
        const bridgeLoops = C.bridge_progress || [];
        for (let i = bridgeLoops.length; i < CONFIG.TIMING.bridgeLoops; i++) {
          if (this.stopRequested) return this.pauseAndShow('Stopped during bridge run.');
          let r = await this.runSceneLoop('BRIDGE', CONFIG.PRESET, 'Bridge ' + (i + 1) + '/' + CONFIG.TIMING.bridgeLoops);
          let bridgeRestoreRetries = 0;
          while (r.context_restore && !r.aborted) {
            if (!r.context_restore_retry || bridgeRestoreRetries >= CONFIG.TIMING.maxInterruptsPerRung ||
                (r.external_events && r.external_events.some((e) => e.kind === 'charging_started'))) {
              return this.pauseAndShow('WebGL context restore interrupted the bridge run; no loop was scored.');
            }
            bridgeRestoreRetries++;
            r = await this.runSceneLoop('BRIDGE', CONFIG.PRESET, 'Bridge ' + (i + 1) + '/' + CONFIG.TIMING.bridgeLoops);
          }
          if (r.aborted && !r.bridge_hash_mismatch) return this.pauseAndShow('Stopped during bridge run.');
          const n = r.intervals ? r.intervals.length : 0;
          const scored = !r.discarded && !r.interrupted && r.scored !== false && n >= CONFIG.BRIDGE_MIN_INTERVALS && n > 0 && !!(r.t60 || r.t120);
          bridgeLoops.push({
            t60: scored ? (r.t60 || null) : null,
            t120: scored ? (r.t120 || null) : null,
            bridge_hash_mismatch: !!r.bridge_hash_mismatch,
            intervals_n: n,
            required_intervals: CONFIG.BRIDGE_MIN_INTERVALS,
            scored: scored,
            discarded: !!r.discarded,
            reason: r.reason || null,
            flag: r.bridge_insufficient_samples ? 'bridge_insufficient_samples' : null,
            attempt: r.attempt || null
          });
          if (r.bridge_hash_mismatch) break;
          C.bridge_progress = bridgeLoops;
          C.active_loop = null;
          await this.saveCheckpointNow('running');
        }
        if (!C.bridgeResult) {
          C.bridgeResult = Object.assign({ loops: bridgeLoops, counts_last: Bridge.counts() }, Bridge.info());
          Bridge.stop();
        }
        if (bridgeLoops.some((b) => b.bridge_hash_mismatch)) {
          C.bridgeResult = null;
          return this.pauseAndShow('Bridge preset hash mismatch: the v1.1.1 scene did not hash to ' + CONFIG.BRIDGE_PRESET_HASH + '.');
        }
        await this.saveCheckpointNow('running');

        // Preset rung (Floor: S26 Preset) — B2 browser mode measures T60 only
        C.stage = 'preset';
        const tStart = performance.now();
        const presetRes = await this.evaluateRung(C.S, 'Preset Rung (Floor)', { T60: true, T120: false });
        C.active_search_ms += (performance.now() - tStart);
        if (presetRes.aborted || presetRes.pause) return this.pauseAndShow(presetRes.pauseReason || 'Paused');

        if (presetRes.inconclusive) {
          C.preset_inconclusive = true;
          C.preset_inconclusive_reason = presetRes.reason || 'inconclusive';
          C.preset_inconclusive_targets = presetRes.inconclusive_targets || [];
          C.floor_passed = false;
          C.search_direction = 'inconclusive';
          this.addFlag('lower_bound');
        } else if (presetRes.pass60) {
          C.floor_passed = true;
          C.search_direction = 'climb';
          C.candidate_60 = clone(C.S);
        } else {
          // B2 Two-way bracket: floor failed T60 -> step down per axis instead of climbing
          C.floor_passed = false;
          C.search_direction = 'step_down';
          this.addFlag('below_preset_floor');
          for (const a of C.axes) { a.active = false; a.status = 'skipped_floor_failed'; }
        }
        C.preset_done = true;
        C.stage = 'search';
        C.rung_progress = null;
        await this.saveCheckpointNow('running');
      }

      // B2 Two-way search: if floor failed, step down per axis to find highest passing rung & gap
      if (C.search_direction === 'step_down') {
        C.stage = 'search_step_down';
        const ds = C.downState || (C.downState = { phase: 'find_pass', rrCursor: 0, passingS: null, passingSteps: null, refineIdx: 0 });
        const dAxes = C.downAxes || (C.downAxes = CONFIG.DOWN_LADDER.map((a) => ({ id: a.id, stepIdx: -1, maxSteps: a.steps.length, refined: false })));
        const buildDownS = (stepsObj) => {
          let s = clone(CONFIG.PRESET);
          for (const a of CONFIG.DOWN_LADDER) {
            const idx = stepsObj[a.id];
            if (typeof idx === 'number' && idx >= 0) s = applyDownAxisValue(s, a.id, idx);
          }
          return s;
        };

        let quickDownCap = Math.max(QUICK_STEP_CAP, 8);
        let quickRefineCap = Math.max(QUICK_STEP_CAP, 10);
        if (QUICK_MODE && DOWNCAP_TEST !== null && !Number.isNaN(DOWNCAP_TEST)) {
          // Full mode has no numeric caps: each down rung lowers one notch, and refine makes at most
          // one attempt per lowered notch. Both caps are checked against the same cumulative counter.
          const fullDownNotches = CONFIG.DOWN_LADDER.reduce((sum, a) => sum + a.steps.length, 0);
          const fullRefineCount = dAxes.reduce((sum, a) => sum + a.maxSteps, 0);
          quickDownCap = Math.min(fullDownNotches, Math.max(quickDownCap, DOWNCAP_TEST));
          quickRefineCap = Math.min(fullDownNotches + fullRefineCount, Math.max(quickRefineCap, DOWNCAP_TEST));
        }

        // Phase 1: Step down round-robin per axis until T60 passes (or all axes hit Low baseline)
        while (ds.phase === 'find_pass') {
          if (this.stopRequested || this.pauseRequested) return this.pauseAndShow('Paused by user.');
          if (C.active_search_ms >= CONFIG.TIMING.searchActiveCapMs) {
            this.addFlag('cut_short'); this.addFlag('lower_bound'); break;
          }
          if ((performance.now() - this.sittingStartMs) >= CONFIG.TIMING.sittingAutoPauseMs) {
            return this.pauseAndShow('25-minute sitting limit reached; cool down and tap Resume.');
          }
          // Cursors advance only after the rung finishes and is recorded, so a reload
          // mid-rung leaves rrCursor/stepIdx on the interrupted rung and Resume replays it.
          let picked = null;
          let pickedIdx = -1;
          for (let k = 0; k < dAxes.length; k++) {
            const idx = (ds.rrCursor + k) % dAxes.length;
            if (dAxes[idx].stepIdx + 1 < dAxes[idx].maxSteps) {
              picked = dAxes[idx];
              pickedIdx = idx;
              break;
            }
          }
          if (!picked) { ds.phase = 'done'; break; }
          const nextStep = picked.stepIdx + 1;
          const stepsMap = Object.fromEntries(dAxes.map((x) => [x.id, x.stepIdx]));
          stepsMap[picked.id] = nextStep;
          const candS = buildDownS(stepsMap);
          const cfg = CONFIG.DOWN_LADDER.find((x) => x.id === picked.id);
          const label = 'Step-Down ' + (this.simRungCounter + 1) + ' · ' + cfg.label + ' (notch ' + (nextStep + 1) + '/' + picked.maxSteps + ')';
          C.down_interrupted = {
            phase: 'down', axis: picked.id, stepIdx: nextStep, notch: nextStep + 1,
            label: label, settings: clone(candS), rrCursor: ds.rrCursor
          };
          const t0 = performance.now();
          const res = await this.evaluateRung(candS, label, { T60: true, T120: false });
          C.active_search_ms += (performance.now() - t0);
          this.simRungCounter++;
          if (res.aborted || res.pause) return this.pauseAndShow(res.pauseReason || 'Paused');
          picked.stepIdx = nextStep;
          ds.rrCursor = (pickedIdx + 1) % dAxes.length;
          C.down_interrupted = null;
          C.rung_progress = null;
          C.search_steps = this.simRungCounter;
          const downVerdict = res.inconclusive ? 'inconclusive' : (res.pass60 ? 'pass' : 'fail');
          if (!C.down_history) C.down_history = [];
          C.down_history.push({ phase: 'down', axis: picked.id, stepIdx: nextStep, label: label, verdict: downVerdict, counts_as_pass: downVerdict === 'pass' });
          if (res.inconclusive) {
            await this.logRecord('down_rung_inconclusive', {
              phase: 'down', axis: picked.id, stepIdx: nextStep, label: label,
              counts_as_pass: false, reason: res.reason || 'inconclusive',
              inconclusive_targets: res.inconclusive_targets || []
            });
          }
          if (!res.inconclusive && res.pass60) {
            ds.passingS = clone(candS);
            ds.passingSteps = clone(stepsMap);
            C.S = clone(candS);
            C.candidate_60 = clone(candS);
            C.history.push({ axis: picked.id, direction: 'step_down', stepIdx: picked.stepIdx, S: clone(candS) });
            ds.phase = 'refine_up';
          }
          await this.saveCheckpointNow('running');
          if (QUICK_MODE && this.simRungCounter >= quickDownCap) {
            if (ds.phase === 'find_pass') ds.phase = 'done';
            break;
          }
        }

        // Phase 2: Refine upward per axis toward preset (never above preset) to find highest passing rung
        while (ds.phase === 'refine_up' && ds.passingSteps) {
          if (this.stopRequested || this.pauseRequested) return this.pauseAndShow('Paused by user.');
          if (C.active_search_ms >= CONFIG.TIMING.searchActiveCapMs) {
            this.addFlag('cut_short'); this.addFlag('lower_bound'); break;
          }
          // Same 25-minute sitting limit and cool-down pause as the down loop and the climb.
          if ((performance.now() - this.sittingStartMs) >= CONFIG.TIMING.sittingAutoPauseMs) {
            return this.pauseAndShow('25-minute sitting limit reached; cool down and tap Resume.');
          }
          if (ds.refineIdx >= dAxes.length) { ds.phase = 'done'; break; }
          const ax = dAxes[ds.refineIdx];
          const curIdx = ds.passingSteps[ax.id];
          if (curIdx < 0) { ds.refineIdx++; continue; }
          const tryIdx = curIdx - 1;
          const tryMap = clone(ds.passingSteps);
          tryMap[ax.id] = tryIdx;
          const candS = buildDownS(tryMap);
          const cfg = CONFIG.DOWN_LADDER.find((x) => x.id === ax.id);
          const label = 'Step-Down Refine ' + (this.simRungCounter + 1) + ' · ' + cfg.label + (tryIdx < 0 ? ' (back to preset)' : ' (notch ' + (tryIdx + 1) + ')');
          C.down_interrupted = {
            phase: 'refine_up', axis: ax.id, stepIdx: tryIdx, notch: tryIdx < 0 ? 0 : tryIdx + 1,
            label: label, settings: clone(candS), refineIdx: ds.refineIdx
          };
          const t0 = performance.now();
          const res = await this.evaluateRung(candS, label, { T60: true, T120: false });
          C.active_search_ms += (performance.now() - t0);
          this.simRungCounter++;
          if (res.aborted || res.pause) return this.pauseAndShow(res.pauseReason || 'Paused');
          C.down_interrupted = null;
          C.rung_progress = null;
          C.search_steps = this.simRungCounter;
          const refVerdict = res.inconclusive ? 'inconclusive' : (res.pass60 ? 'pass' : 'fail');
          if (!C.down_history) C.down_history = [];
          C.down_history.push({ phase: 'refine_up', axis: ax.id, stepIdx: tryIdx, label: label, verdict: refVerdict, counts_as_pass: refVerdict === 'pass' });
          if (res.inconclusive) {
            await this.logRecord('down_rung_inconclusive', {
              phase: 'refine_up', axis: ax.id, stepIdx: tryIdx, label: label,
              counts_as_pass: false, reason: res.reason || 'inconclusive',
              inconclusive_targets: res.inconclusive_targets || []
            });
          }
          if (!res.inconclusive && res.pass60) {
            ds.passingSteps = tryMap;
            ds.passingS = clone(candS);
            C.S = clone(candS);
            C.candidate_60 = clone(candS);
            C.history.push({ axis: ax.id, direction: 'refine_up', stepIdx: tryIdx, S: clone(candS) });
            if (tryIdx < 0) ds.refineIdx++;
          } else {
            ds.refineIdx++;
          }
          await this.saveCheckpointNow('running');
          if (QUICK_MODE && this.simRungCounter >= quickRefineCap) { ds.phase = 'done'; break; }
        }

        // Compute gap to preset and present below-preset bar as an open question for Jeremy (ruling #2)
        if (C.candidate_60) {
          C.preset_gap = computePresetGap(C.candidate_60);
          C.below_preset_decision = {
            status: 'open_question_for_jeremy',
            resolved: false,
            preset_passed: false,
            message: 'S26 preset floor failed T60. A valid passing bar was found below the preset; whether to accept a below-preset bar is an open question for Jeremy and is NOT a pass at the preset.',
            highest_passing_rung: clone(C.candidate_60),
            preset_gap: clone(C.preset_gap)
          };
        } else {
          C.preset_gap = null;
          C.below_preset_decision = {
            status: 'open_question_for_jeremy',
            resolved: false,
            preset_passed: false,
            message: 'S26 preset floor failed T60 and no passing rung was found down to the S24 0.35x baseline. Open question for Jeremy.',
            highest_passing_rung: null,
            preset_gap: null
          };
        }
        await this.logRecord('preset_gap_report', {
          floor_passed: false,
          search_direction: 'step_down',
          highest_passing_rung: C.candidate_60,
          preset_gap: C.preset_gap,
          below_preset_decision: C.below_preset_decision
        });
      }

      // Main Interleaved Round-Robin Search Loop (Addendum #1) — only when floor passed
      C.stage = 'search';
      if (C.search_direction !== 'climb') {
        for (const a of C.axes) a.active = false;
        C.downwardQ.active = false;
      }
      while (true) {
        if (this.stopRequested || this.pauseRequested) {
          return this.pauseAndShow('Paused by user.');
        }

        // Check 75-min active search cap (Section 3)
        if (C.active_search_ms >= CONFIG.TIMING.searchActiveCapMs) {
          for (const a of C.axes) {
            if (a.active) { a.status = 'cut_short'; a.active = false; }
          }
          this.addFlag('cut_short');
          this.addFlag('lower_bound');
          break;
        }

        // Check 25-min sitting auto-pause (Section 3)
        if ((performance.now() - this.sittingStartMs) >= CONFIG.TIMING.sittingAutoPauseMs) {
          return this.pauseAndShow('25-minute sitting limit reached; cool down and tap Resume.');
        }

        const activeAxes = C.axes.filter((a) => a.active);
        if (!activeAxes.length && !C.downwardQ.active) break;

        // Interleave one downward T120 q-bisection step after each full round-robin pass
        // so it never delays content/CPU and never modifies upward C.S (Addendum #2).
        if (C.downwardQ.active && C.t120_status === 'active' && C.rrCursor === 0 && this.simRungCounter > 0) {
          const dq = C.downwardQ;
          if ((dq.hi - dq.lo) <= CONFIG.TIMING.downwardQMinStep) {
            dq.active = false;
            dq.done = true;
            if (dq.bestS) C.candidate_120 = clone(dq.bestS);
          } else {
            const mid = rn((dq.lo + dq.hi) / 2, 1000);
            const qS = settingsAtQ(mid);
            const t0 = performance.now();
            this.nextRungSearch = { rr_cursor: C.rrCursor, sim_rung_counter: this.simRungCounter };
            const qRes = await this.evaluateRung(qS, 'Downward T120 q=' + mid, { T60: false, T120: true });
            C.active_search_ms += (performance.now() - t0);
            if (qRes.aborted || qRes.pause) return this.pauseAndShow(qRes.pauseReason || 'Paused');
            if (qRes.inconclusive) {
              dq.active = false;
              dq.done = true;
              dq.status = 'inconclusive';
              this.addFlag('lower_bound');
            } else if (qRes.pass120) { dq.lo = mid; dq.bestQ = mid; dq.bestS = qS; C.candidate_120 = clone(qS); }
            else { dq.hi = mid; }
            C.rung_progress = null;
            C.search_steps = this.simRungCounter;
            await this.saveCheckpointNow('running');
            continue;
          }
        }

        if (!activeAxes.length) {
          // Only downwardQ remains
          if (C.downwardQ.active && C.t120_status === 'active') {
            C.rrCursor = 0;
            this.simRungCounter = Math.max(1, this.simRungCounter);
            continue;
          }
          break;
        }

        // Pick next active axis in round-robin table order
        let ax = null;
        const cursorBeforeRung = C.rrCursor;
        for (let step = 0; step < C.axes.length; step++) {
          const idx = (C.rrCursor + step) % C.axes.length;
          if (C.axes[idx].active) {
            ax = C.axes[idx];
            C.rrCursor = (idx + 1) % C.axes.length;
            break;
          }
        }
        if (!ax) break;

        const cfg = CONFIG.LADDER.find((x) => x.id === ax.id);
        const testVal = this.nextAxisTestValue(ax, cfg);
        if (testVal === null) {
          // Axis reached its top without failing -> capped + lower_bound
          ax.status = 'capped';
          ax.active = false;
          this.addFlag('capped');
          this.addFlag('lower_bound');
          await this.saveCheckpointNow('running');
          continue;
        }

        const candS = applyAxisValue(C.S, ax.id, testVal);
        const label = 'Rung ' + (this.simRungCounter + 1) + ' · ' + cfg.label + ' (' + ax.status + ')';
        const t0 = performance.now();
        this.nextRungSearch = { rr_cursor: cursorBeforeRung, sim_rung_counter: this.simRungCounter };
        const res = await this.evaluateRung(candS, label, { T60: true, T120: false });
        C.active_search_ms += (performance.now() - t0);
        this.simRungCounter++;

        if (res.aborted || res.pause) return this.pauseAndShow(res.pauseReason || 'Paused');

        if (res.inconclusive) {
          ax.status = 'inconclusive';
          ax.active = false;
          this.addFlag('lower_bound');
          if (res.failed_targets && res.failed_targets.includes('T120') && C.candidate_120) {
            this.addFlag('order_limited');
          }
          C.rung_progress = null;
          C.search_steps = this.simRungCounter;
          await this.saveCheckpointNow('running');
          continue;
        }

        // T120 tracking on upward climb (Section 3)
        if (C.t120_status === 'active' && !C.downwardQ.needed) {
          if (res.pass120) {
            C.candidate_120 = clone(candS);
          } else if (C.candidate_120) {
            this.addFlag('order_limited');
          }
        }

        // Update axis coarse / fine-bisection state
        this.advanceAxisState(ax, cfg, testVal, res.pass60, candS);
        C.rung_progress = null;
        C.search_steps = this.simRungCounter;
        await this.saveCheckpointNow('running');

        // In ?quick=1 mode, stop cleanly after 3 ladder steps so box check finishes fast
        if (QUICK_MODE && this.simRungCounter >= QUICK_STEP_CAP) break;
      }

      C.run1_done = true;
      C.status = 'run1_complete';
      C.last_run_ended_at = Date.now();
      await this.saveCheckpointNow('run1_complete');
      this.finishAndShowSummary('Run 1 Complete — Search Finished');
    },

    nextAxisTestValue(ax, cfg) {
      if (ax.status === 'coarse') {
        if (ax.coarseIdx < cfg.coarse.length) {
          return cfg.id === 'effects' ? ax.coarseIdx : clone(cfg.coarse[ax.coarseIdx]);
        }
        if (cfg.extendable) {
          const prev = typeof ax.lastPassVal === 'number' ? ax.lastPassVal : cfg.coarse[cfg.coarse.length - 1];
          return rn(prev * cfg.extendFactor, 10000);
        }
        return null; // Capped!
      }
      if (ax.status === 'bisect') {
        if (!cfg.fineStep) return null;
        if (cfg.id === 'shadows') {
          const lo = ax.fineLo.shadows, hi = ax.fineHi.shadows;
          if (hi - lo <= cfg.fineStep) return null;
          const mid = Math.round(((lo + hi) / 2) / cfg.fineStep) * cfg.fineStep;
          if (mid <= lo || mid >= hi) return null;
          return { shadows: mid, pcf: ax.fineLo.pcf };
        }
        const lo = ax.fineLo, hi = ax.fineHi;
        if ((hi - lo) <= cfg.fineStep + 1e-6) return null;
        const mid = rn(Math.round(((lo + hi) / 2) / cfg.fineStep) * cfg.fineStep, 10000);
        if (mid <= lo + 1e-6 || mid >= hi - 1e-6) return null;
        return mid;
      }
      return null;
    },

    advanceAxisState(ax, cfg, testVal, passed, candS) {
      const C = this.campaign;
      if (ax.status === 'coarse') {
        if (passed) {
          ax.lastPassVal = clone(testVal);
          ax.coarseIdx++;
          C.S = clone(candS);
          C.candidate_60 = clone(C.S);
          C.last_climbed_axis = ax.id;
          C.last_climbed_val = clone(testVal);
          C.history.push({ axis: ax.id, val: clone(testVal), S: clone(C.S) });
        } else {
          // First fail on coarse rung: bisect on fine grid if available, else lock last pass & drop
          ax.failVal = clone(testVal);
          if (!cfg.fineStep || (cfg.id === 'shadows' && testVal.pcf > ax.lastPassVal.pcf)) {
            ax.status = 'done';
            ax.active = false;
          } else {
            ax.status = 'bisect';
            ax.fineLo = clone(ax.lastPassVal);
            ax.fineHi = clone(testVal);
            if (this.nextAxisTestValue(ax, cfg) === null) {
              ax.status = 'done';
              ax.active = false;
            }
          }
        }
      } else if (ax.status === 'bisect') {
        if (passed) {
          ax.lastPassVal = clone(testVal);
          ax.fineLo = clone(testVal);
          C.S = clone(candS);
          C.candidate_60 = clone(C.S);
          C.last_climbed_axis = ax.id;
          C.last_climbed_val = clone(testVal);
          C.history.push({ axis: ax.id, val: clone(testVal), S: clone(C.S) });
        } else {
          ax.fineHi = clone(testVal);
        }
        if (this.nextAxisTestValue(ax, cfg) === null) {
          ax.status = 'done';
          ax.active = false;
        }
      }
    },

    // ========================================================================
    // RUNS 2 & 3: CONFIRMATION (Section 6) & 20-MIN SUSTAINED HOLD (Section 7)
    // ========================================================================

    // ---- Section 6/7 helpers: axis steps, cooldown, restart ----
    lastClimbedAxis() {
      const C = this.campaign;
      if (C.last_climbed_axis) return C.last_climbed_axis;
      for (let i = C.history.length - 1; i >= 0; i--) {
        if (C.history[i].axis) return C.history[i].axis;
      }
      return null;
    },

    axisIsCappedOrCut(axisId) {
      const C = this.campaign;
      if (C.flags.includes('cut_short')) return true;
      const ax = (C.axes || []).find((a) => a.id === axisId);
      return !!(ax && (ax.status === 'capped' || ax.status === 'cut_short'));
    },

    // Move one axis by dir (+1 / -1) fine steps from its current value in S. Returns null if impossible.
    stepAxis(S, axisId, dir) {
      const cfg = CONFIG.LADDER.find((a) => a.id === axisId);
      if (!cfg) return null;
      const P = CONFIG.PRESET;
      if (axisId === 'effects') {
        // discrete: index of the highest applied effect step
        let idx = -1;
        cfg.coarse.forEach((st, i) => { if (S[st.key] >= st.val) idx = i; });
        const ni = idx + dir;
        if (ni < -1 || ni >= cfg.coarse.length) return null;
        const out = clone(S);
        // rebuild effect fields from preset then apply up to ni
        for (const k of ['pbr', 'bloom', 'ssao', 'ssr', 'fog', 'dof', 'hdr']) out[k] = P[k];
        for (let i = 0; i <= ni; i++) out[cfg.coarse[i].key] = Math.max(out[cfg.coarse[i].key], cfg.coarse[i].val);
        return canonicalJson(out) === canonicalJson(S) ? null : out;
      }
      if (axisId === 'shadows') {
        let next;
        if (dir > 0) {
          if (S.pcf >= 25) return null;
          if (S.shadows >= 4096) next = { shadows: 4096, pcf: 25 };
          else next = { shadows: Math.min(4096, S.shadows + cfg.fineStep), pcf: S.pcf };
        } else {
          if (S.pcf >= 25) next = { shadows: S.shadows, pcf: 16 };
          else next = { shadows: S.shadows - cfg.fineStep, pcf: S.pcf };
          if (next.shadows < P.shadows) return null;
        }
        const out = clone(S);
        out.shadows = next.shadows; out.pcf = next.pcf;
        return out;
      }
      const key = axisId === 'content' ? 'contentMul' : axisId;
      const cur = S[key];
      const next = rn(cur + dir * cfg.fineStep, 10000);
      if (axisId === 'res' && next > 1.0) return null;
      if (axisId === 'lights' && next > 512) return null;
      if (axisId === 'particles' && next > 128000) return null;
      const floor = axisId === 'content' ? 1.0 : (axisId === 'res' ? P.res : (axisId === 'lights' ? P.lights : P.particles));
      if (next < floor - 1e-9) return null;
      const out = applyAxisValue(S, axisId, next);
      return canonicalJson(out) === canonicalJson(S) ? null : out;
    },

    isPreset(S) {
      const P = CONFIG.PRESET;
      return Object.keys(P).every((k) => S[k] === P[k]);
    },

    // One fine step down: lower the last climbed axis by one fine step; fall back to the previous
    // passing state in the search history. Never goes below the preset.
    oneFineStepDown(S) {
      const C = this.campaign;
      if (this.isPreset(S)) return null;
      const axis = this.lastClimbedAxis();
      const down = axis ? this.stepAxis(S, axis, -1) : null;
      if (down && !this.isBelowPreset(down)) return { S: down, axis, via: 'fine_step' };
      for (let i = C.history.length - 1; i >= 0; i--) {
        const h = C.history[i];
        if (canonicalJson(h.S) !== canonicalJson(S) && !this.isBelowPreset(h.S)) {
          return { S: clone(h.S), axis: h.axis || 'preset', via: 'history' };
        }
      }
      return null;
    },

    isBelowPreset(S) {
      const P = CONFIG.PRESET;
      return S.res < P.res || S.lights < P.lights || S.shadows < P.shadows || S.particles < P.particles ||
        (S.contentMul || 1) < 1 || S.chars < P.chars;
    },

    // Unattended cool-down (Section 7): at least 15 min, then probe within threshold of the cold
    // baseline, or 30 min (warm_start). Countdown on screen; Wake Lock kept/re-acquired.
    async unattendedCooldown(reason) {
      const T = CONFIG.TIMING;
      const start = Date.now();
      await this.acquireWakeLock();
      await this.logRecord('cooldown_start', { reason, min_ms: T.cooldownMinMs, max_ms: T.cooldownMaxMs });
      while (true) {
        if (this.stopRequested) return { ok: false, reason: 'Stopped during cool-down.' };
        if (document.hidden) return { ok: false, reason: 'Page hidden during cool-down; tap Restart.' };
        if (!this.wakeLock) await this.acquireWakeLock();
        const el = Date.now() - start;
        const remain = Math.max(0, T.cooldownMinMs - el);
        $('phaseLine').textContent = reason + ' · cooling ' + fmtTime(remain) + ' remaining (automatic, no tap needed)';
        $('mTime').textContent = fmtTime(el);
        if (el >= T.cooldownMinMs) {
          const B = this.campaign.probeBaseline;
          const samples = [];
          for (let i = 0; i < T.probeWindowSize; i++) samples.push(this.engine.runProbeFrame().gpu_ms);
          const med = median(samples.filter((x) => x != null));
          const hot = !!(B && med != null && med > B.gpu_median_ms * (1 + B.gpu_threshold));
          if (!hot || el >= T.cooldownMaxMs) {
            if (hot) this.addFlag('warm_start');
            await this.logRecord('cooldown_end', { reason, elapsed_ms: el, probe_median_ms: med, warm_start: hot });
            return { ok: true, elapsed_ms: el, warm_start: hot };
          }
          $('phaseLine').textContent = reason + ' · waiting for probe to return to cold baseline (max ' + fmtTime(T.cooldownMaxMs) + ')';
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    },

    async waitForRestartTap(targetKey, kind, reason) {
      const C = this.campaign;
      C.pending_restart = { target: targetKey, kind, reason };
      C.status = 'paused';
      C.last_run_ended_at = Date.now();
      C.events.push({ at: new Date().toISOString(), msg: reason });
      await this.saveCheckpointNow('paused');
      this.finishAndShowSummary('Paused — ' + reason + ' Tap Restart to continue ' + targetKey + '.');
    },

    async finishBar(targetKey, S, status, holdOutcome, extra) {
      const C = this.campaign;
      const is120 = targetKey === 'T120';
      const sHash = await sha256Hex(canonicalJson(S));
      const barObj = Object.assign({
        status,
        settings: S,
        settings_hash: sHash,
        drawing_buffer: this.engine.cv.width + 'x' + this.engine.cv.height,
        drawing_buffer_pixels: this.engine.cv.width * this.engine.cv.height,
        display_mode: C.display_mode,
        flags: C.flags.slice(),
        hold: holdOutcome,
        hold_log: clone(C.hold_log || [])
      }, extra || {});
      this.syncDeviceLimits();
      if (C.device_limits && C.device_limits.device_limit_capped) {
        barObj.original_status = barObj.status;
        if (barObj.status === 'ESTABLISHED') {
          barObj.status = 'LOWER BOUND (device_limit_capped; not a pass at the stated res)';
        }
        barObj.device_limit_capped = true;
        barObj.lower_bound = true;
        barObj.pass_at_stated_res = false;
        barObj.flags = Array.from(new Set((barObj.flags || []).concat(['device_limit_capped', 'lower_bound'])));
        barObj.device_limits = clone(C.device_limits);
        if (barObj.hold) {
          barObj.hold = Object.assign(clone(barObj.hold), {
            device_limit_capped: true, lower_bound: true, pass_at_stated_res: false, result: 'lower_bound'
          });
        }
        const lastHold = (C.hold_log || [])[(C.hold_log || []).length - 1];
        if (lastHold && lastHold.result === 'pass') {
          lastHold.result = 'lower_bound';
          lastHold.device_limit_capped = true;
          lastHold.lower_bound = true;
          lastHold.pass_at_stated_res = false;
          barObj.hold_log = clone(C.hold_log);
        }
      }
      if (is120) { C.bar120 = barObj; C.run3_done = true; }
      else { C.bar60 = barObj; C.run2_done = true; }
      C.pending_restart = null;
      C.last_run_ended_at = Date.now();
      await this.saveCheckpointNow('run' + C.current_run + '_complete');
      this.finishAndShowSummary('Run ' + C.current_run + ' Complete (' + targetKey + ': ' + status + ')');
    },

    async executeConfirmAndHold(targetKey) {
      const C = this.campaign;
      const is120 = targetKey === 'T120';
      C.current_run = is120 ? 3 : 2;
      this.sittingStartMs = performance.now();
      if (!C.hold_fails) C.hold_fails = { T60: 0, T120: 0 };
      if (!C.auto_restarts) C.auto_restarts = { T60: 0, T120: 0 };
      if (!C.hold_log) C.hold_log = [];

      // A pending step-down re-hold resumed by a Restart tap skips confirmation and holds S-1.
      const pending = C.pending_restart && C.pending_restart.target === targetKey ? C.pending_restart : null;
      C.pending_restart = null;

      // Preflight (Section 4)
      const pf = await this.runReferenceCheck(true, 'run' + C.current_run + ':preflight');
      const pfAct = this.handleRefResult(pf, is120 ? 'run3' : 'run2');
      if (pfAct.pause) return this.pauseAndShow(pfAct.reason);

      if (is120 && C.display_mode !== '120') {
        C.t120_status = CONFIG.NOT_MEASURABLE_120;
        C.bar120 = { status: CONFIG.NOT_MEASURABLE_120 };
        C.run3_done = true;
        C.last_run_ended_at = Date.now();
        await this.saveCheckpointNow('run3_skipped');
        return this.finishAndShowSummary('Run 3 Ended — T120 Not Measurable in Browser');
      }

      const resumeHold = C.hold_resume && C.hold_resume.target === targetKey ? clone(C.hold_resume) : null;
      let confirmedS = null;
      if (resumeHold) {
        // A sustained hold must be continuous: restart the hold, keeping the completed confirmation.
        confirmedS = clone(resumeHold.S);
      } else if (pending && pending.kind === 'stepdown' && pending.S) {
        confirmedS = clone(pending.S);
      } else {
        const conf = await this.runConfirmation(targetKey);
        if (conf.done) return;
        if (conf.invalid) return this.handleInvalidConfirmOrHold(targetKey, conf.reason);
        confirmedS = conf.S;
      }

      // --- Section 7: holds, with invalid-restart and first-fail step-down ---
      let holdS = confirmedS;
      let steppedDown = !!(pending && pending.kind === 'stepdown');
      if (resumeHold) steppedDown = !!resumeHold.steppedDown;
      while (true) {
        C.stage = 'hold_' + targetKey;
        C.hold_resume = { target: targetKey, S: clone(holdS), steppedDown };
        C.confirm_rungs = [];
        this.confirmReplay = false;
        await this.saveCheckpointNow('running');
        const holdOutcome = await this.runSustainedHold(holdS, targetKey);
        if (holdOutcome.aborted) return this.pauseAndShow('Stopped during ' + targetKey + ' hold.');
        if (holdOutcome.charging || holdOutcome.pause) return this.pauseAndShow(holdOutcome.reason);
        C.hold_attempts = (C.hold_attempts || 0) + 1;

        if (holdOutcome.invalid) {
          C.hold_resume = null;
          C.confirm_rungs = [];
          C.hold_log.push({ attempt: C.hold_attempts, target: targetKey, result: 'invalid', reason: holdOutcome.reason, S: clone(holdS) });
          await this.logRecord('hold_invalid', { target: targetKey, reason: holdOutcome.reason, auto_restarts_used: C.auto_restarts[targetKey] });
          const t120Gone = is120 && C.t120_status === CONFIG.NOT_MEASURABLE_120;
          if (!t120Gone && C.auto_restarts[targetKey] < CONFIG.TIMING.maxAutoRestartsPerTarget && !document.hidden) {
            C.auto_restarts[targetKey]++;
            await this.saveCheckpointNow('running');
            const cd = await this.unattendedCooldown(targetKey + ' hold invalid (' + holdOutcome.reason + '); automatic restart ' + C.auto_restarts[targetKey] + '/1');
            if (!cd.ok) return this.waitForRestartTap(targetKey, 'invalid', cd.reason);
            // Restart that run again from confirmation.
            const conf2 = await this.runConfirmation(targetKey);
            if (conf2.done) return;
            if (conf2.invalid) return this.handleInvalidConfirmOrHold(targetKey, conf2.reason);
            confirmedS = conf2.S;
            holdS = confirmedS;
            steppedDown = false;
            C.hold_fails[targetKey] = 0;
            continue;
          }
          return this.waitForRestartTap(targetKey, 'invalid',
            t120Gone ? 'T120 became not measurable; hold not restarted.' :
            (C.auto_restarts[targetKey] >= CONFIG.TIMING.maxAutoRestartsPerTarget
              ? targetKey + ' hold invalid a second time (' + holdOutcome.reason + '); automatic restart already used.'
              : targetKey + ' hold invalid while page hidden (' + holdOutcome.reason + ').'));
        }

        if (holdOutcome.pass) {
          C.hold_log.push({ attempt: C.hold_attempts, target: targetKey, result: 'pass', S: clone(holdS), stepped_down: steppedDown });
          return this.finishBar(targetKey, holdS, 'ESTABLISHED', holdOutcome, { stepped_down_after_first_fail: steppedDown });
        }

        // Performance fail
        C.hold_fails[targetKey] = (C.hold_fails[targetKey] || 0) + 1;
        C.hold_log.push({ attempt: C.hold_attempts, target: targetKey, result: 'fail', S: clone(holdS), fail_index: C.hold_fails[targetKey] });
        await this.logRecord('hold_fail', { target: targetKey, fail_index: C.hold_fails[targetKey], S: clone(holdS) });
        const sHash = await sha256Hex(canonicalJson(holdS));

        if (C.hold_fails[targetKey] >= 2) {
          return this.finishBar(targetKey, holdS, 'NOT ESTABLISHED: sustained ceiling below ' + sHash.slice(0, 8), holdOutcome, { second_fail: true });
        }

        // First fail
        if (!is120 && this.isPreset(holdS)) {
          // Preset fails its T60 hold: reported as is. High is never silently lowered.
          return this.finishBar(targetKey, holdS, 'NOT ESTABLISHED: preset failed its T60 hold (reported as is; High is never lowered)', holdOutcome, { preset_hold_failed: true });
        }
        const down = this.oneFineStepDown(holdS);
        if (down) {
          C.hold_resume = { target: targetKey, S: clone(down.S), steppedDown: true };
          await this.saveCheckpointNow('running');
        }
        if (!down) {
          return this.finishBar(targetKey, holdS, 'NOT ESTABLISHED: sustained ceiling below ' + sHash.slice(0, 8) + ' (no lower state at or above the preset)', holdOutcome, { no_step_down: true });
        }
        if (document.hidden) {
          return this.waitForRestartTap(targetKey, 'stepdown', targetKey + ' hold failed; page hidden before step-down re-hold.');
        }
        const cd = await this.unattendedCooldown(targetKey + ' hold failed; cooling before step-down re-hold');
        if (!cd.ok) {
          C.pending_stepdown_S = down.S;
          return this.waitForRestartTap(targetKey, 'stepdown', cd.reason).then(() => { C.pending_restart.S = down.S; return this.saveCheckpointNow('paused'); });
        }
        C.hold_log.push({ target: targetKey, step_down: { axis: down.axis, via: down.via, from: clone(holdS), to: clone(down.S) } });
        holdS = down.S;
        steppedDown = true;
        C.hold_resume = { target: targetKey, S: clone(holdS), steppedDown: true };
        await this.logRecord('hold_step_down', { target: targetKey, axis: down.axis, via: down.via, to: down.S });
      }
    },

    async handleInvalidConfirmOrHold(targetKey, reason) {
      const C = this.campaign;
      C.confirm_rungs = [];
      C.hold_resume = null;
      this.confirmReplay = false;
      const is120 = targetKey === 'T120';
      await this.logRecord('confirm_invalid', { target: targetKey, reason, auto_restarts_used: C.auto_restarts[targetKey] });
      const t120Gone = is120 && C.t120_status === CONFIG.NOT_MEASURABLE_120;
      if (!t120Gone && C.auto_restarts[targetKey] < CONFIG.TIMING.maxAutoRestartsPerTarget && !document.hidden) {
        C.auto_restarts[targetKey]++;
        const cd = await this.unattendedCooldown(targetKey + ' confirmation invalid (' + reason + '); automatic restart');
        if (!cd.ok) return this.waitForRestartTap(targetKey, 'invalid', cd.reason);
        return this.executeConfirmAndHold(targetKey);
      }
      return this.waitForRestartTap(targetKey, 'invalid', targetKey + ' confirmation invalid (' + reason + '); automatic restart unavailable.');
    },

    // Section 6 confirmation. Returns { S } | { invalid, reason } | { done } (already finished/paused).
    async runConfirmation(targetKey) {
      const C = this.campaign;
      const is120 = targetKey === 'T120';
      let candS = clone(is120 ? C.candidate_120 : C.candidate_60);
      if (!candS) { await this.pauseAndShow('No candidate available for ' + targetKey); return { done: true }; }

      const lastAxis = this.lastClimbedAxis();
      const cappedOrCut = C.flags.includes('cut_short') || (lastAxis ? this.axisIsCappedOrCut(lastAxis) : C.flags.includes('capped'));

      C.stage = 'confirm_' + targetKey;
      let stepDowns = 0;
      while (stepDowns <= CONFIG.TIMING.confirmMaxStepDowns) {
        const r1 = await this.evaluateRung(candS, 'Confirm ' + targetKey + ' (pass 1)', { T60: !is120, T120: is120 });
        if (r1.aborted) { await this.pauseAndShow('Stopped during confirmation.'); return { done: true }; }
        if (r1.pause) {
          if (r1.context_lost_pause) { await this.pauseAndShow(r1.pauseReason || 'Paused'); return { done: true }; }
          return { invalid: true, reason: r1.pauseReason || 'paused' };
        }
        if (r1.inconclusive) return { invalid: true, reason: 'confirmation inconclusive: ' + r1.reason };
        const ok1 = is120 ? r1.pass120 : r1.pass60;

        if (!ok1) {
          stepDowns++;
          if (stepDowns > CONFIG.TIMING.confirmMaxStepDowns) {
            const unconf = { status: 'unconfirmed', reason: 'Disagreement > 1 fine step', flags: C.flags.slice() };
            if (is120) { C.bar120 = unconf; C.run3_done = true; } else { C.bar60 = unconf; C.run2_done = true; }
            C.last_run_ended_at = Date.now();
            await this.saveCheckpointNow('unconfirmed');
            this.finishAndShowSummary(targetKey + ' Unconfirmed');
            return { done: true };
          }
          const down = this.oneFineStepDown(candS);
          if (down) candS = down.S;
          else {
            const prevIdx = Math.max(0, C.history.length - 1 - stepDowns);
            candS = clone(C.history[prevIdx].S);
          }
          continue;
        }

        const nextUp = (!cappedOrCut && lastAxis) ? this.stepAxis(candS, lastAxis, +1) : null;
        if (cappedOrCut || !nextUp) {
          // Capped / cut-short (or no higher step exists): confirm S twice without inventing a higher step.
          const r2 = await this.evaluateRung(candS, 'Confirm ' + targetKey + ' (pass 2, no higher step)', { T60: !is120, T120: is120 });
          if (r2.aborted) { await this.pauseAndShow('Stopped during confirmation.'); return { done: true }; }
          if (r2.pause) {
            if (r2.context_lost_pause) { await this.pauseAndShow(r2.pauseReason || 'Paused'); return { done: true }; }
            return { invalid: true, reason: r2.pauseReason || 'paused' };
          }
          if (r2.inconclusive) return { invalid: true, reason: 'confirmation inconclusive: ' + r2.reason };
          if (is120 ? r2.pass120 : r2.pass60) {
            C.confirm_step = { axis: lastAxis, mode: 'twice_same_S', capped_or_cut: cappedOrCut };
            await this.logRecord('confirmation', { target: targetKey, step: C.confirm_step, S: candS });
            return { S: candS };
          }
          stepDowns++;
          const down = this.oneFineStepDown(candS);
          if (down) candS = down.S;
        } else {
          const rUp = await this.evaluateRung(nextUp, 'Confirm ' + targetKey + ' (+1 fine step on ' + lastAxis + ')', { T60: !is120, T120: is120 });
          if (rUp.aborted) { await this.pauseAndShow('Stopped during confirmation.'); return { done: true }; }
          if (rUp.pause) {
            if (rUp.context_lost_pause) { await this.pauseAndShow(rUp.pauseReason || 'Paused'); return { done: true }; }
            return { invalid: true, reason: rUp.pauseReason || 'paused' };
          }
          if (rUp.inconclusive) return { invalid: true, reason: 'confirmation inconclusive: ' + rUp.reason };
          const upOk = is120 ? rUp.pass120 : rUp.pass60;
          if (upOk) this.addFlag('ceiling >= +1 step');
          C.confirm_step = { axis: lastAxis, mode: '+1_fine_step', next_S: nextUp, next_passed: upOk };
          await this.logRecord('confirmation', { target: targetKey, step: C.confirm_step, S: candS });
          return { S: candS };
        }
      }
      await this.pauseAndShow('Confirmation did not converge.');
      return { done: true };
    },

    async runSustainedHold(S, targetKey) {
      const is120 = targetKey === 'T120';
      const targetCfg = is120 ? CONFIG.THRESHOLDS.T120 : CONFIG.THRESHOLDS.T60;
      const blocks = CONFIG.TIMING.holdBlocks;
      const pooledByScene = { A: [], B: [], C: [] };
      const missedPctByScene = { A: [], B: [], C: [] };
      let allBlocksPassed = true;

      for (let b = 0; b < blocks; b++) {
        for (const sceneId of ['A', 'B', 'C']) {
          if (this.stopRequested) return { aborted: true };
          const preRef = await this.runReferenceCheck(false, 'hold:pre:b' + b + ':' + sceneId);
          const preAct = this.handleRefResult(preRef, is120 ? 'run3' : 'run2');
          if (preAct.pause || preAct.changed) {
            return { invalid: true, reason: preAct.reason || ('Display change invalidated ' + targetKey + ' hold.') };
          }
          if (HOOK_HOLD_INVALID && (this.holdHookCount || 0) < HOOK_HOLD_INVALID) {
            this.holdHookCount = (this.holdHookCount || 0) + 1;
            return { invalid: true, reason: 'quick-mode hook: simulated external interruption', hook: true };
          }

          const res = await this.runSceneLoop(sceneId, S, 'Hold ' + targetKey + ' ' + (b + 1) + '/' + blocks);
          if (res.aborted) return { aborted: true };
          if (res.external_events && res.external_events.some((e) => e.kind === 'charging_started')) {
            return { charging: true, reason: 'Charger plugged in; unplug and tap Resume.' };
          }
          if (res.context_lost) {
            if (res.context_loss_self_caused || !res.context_loss_external) {
              if (!res.context_restore_verified) {
                return {
                  pause: true,
                  reason: res.context_restored
                    ? 'WebGL context restore verification failed (self-caused loss) during ' + targetKey + ' hold.'
                    : 'WebGL context lost (self-caused) during ' + targetKey + ' hold and did not restore within 10 s. Manual Resume required.'
                };
              }
              return {
                pass: false,
                context_lost: true,
                context_loss_cause: 'self_caused',
                reason: res.reason || 'webgl_context_lost_self_caused',
                perScene: {},
                allBlocksPassed: false,
                heatDriftFired: false
              };
            }
            if (!res.context_restore_verified) {
              return {
                pause: true,
                reason: res.context_restored
                  ? 'WebGL context restore verification failed during ' + targetKey + ' hold.'
                  : 'WebGL context lost during ' + targetKey + ' hold and did not restore within 10 s. Manual Resume required.'
              };
            }
            return { invalid: true, reason: 'External interruption (context loss) invalidated ' + targetKey + ' hold.' };
          }
          if (res.interrupted) {
            return { invalid: true, reason: 'External interruption invalidated ' + targetKey + ' hold.' };
          }

          const postRef = await this.runReferenceCheck(false, 'hold:post:b' + b + ':' + sceneId);
          const postAct = this.handleRefResult(postRef, is120 ? 'run3' : 'run2');
          if (postAct.pause || postAct.changed) {
            await this.discardAfterReference(res, postAct);
            return { invalid: true, reason: postAct.reason || ('Post-loop display change invalidated ' + targetKey + ' hold.') };
          }

          if (postAct.unstableInterrupted) {
            await this.discardAfterReference(res, postAct);
            return { invalid: true, reason: 'Unstable display refresh invalidated ' + targetKey + ' hold.' };
          }

          this.campaign.active_loop = null;
          await this.saveCheckpointNow();

          const sc = is120 ? res.t120 : res.t60;
          if (!sc || !sc.pass) allBlocksPassed = false;
          for (let i = 0; i < res.intervals.length; i++) pooledByScene[sceneId].push(res.intervals[i]);
          missedPctByScene[sceneId].push(sc ? sc.missed_pct : 100);
        }
      }

      // Per-scene pooled scoring + per-scene heat-drift check (Sections 5 & 7; NEVER mixed-scene buckets)
      const perScene = {};
      let pooledAllPass = true;
      let heatDriftFired = false;
      const winLen = CONFIG.TIMING.holdDriftBlockLoops;

      for (const sceneId of ['A', 'B', 'C']) {
        const pooled = scoreTarget(pooledByScene[sceneId], targetCfg, false);
        if (!pooled.pass) pooledAllPass = false;

        const mArr = missedPctByScene[sceneId];
        let drift = false;
        if (mArr.length >= winLen * 2) {
          const firstAvg = mArr.slice(0, winLen).reduce((a, b) => a + b, 0) / winLen;
          for (let i = winLen; i <= mArr.length - winLen; i++) {
            const trailAvg = mArr.slice(i, i + winLen).reduce((a, b) => a + b, 0) / winLen;
            if ((trailAvg - firstAvg) >= CONFIG.TIMING.holdDriftDeltaPct && trailAvg > CONFIG.TIMING.holdDriftAbsPct) {
              drift = true;
              break;
            }
          }
        }
        if (drift) heatDriftFired = true;
        perScene[sceneId] = { pooled, heat_drift_fired: drift };
      }

      let hookFail = false;
      if (HOOK_HOLD_FAIL && (this.holdFailHookCount || 0) < HOOK_HOLD_FAIL) {
        this.holdFailHookCount = (this.holdFailHookCount || 0) + 1;
        hookFail = true;
      }
      return {
        hook_forced_fail: hookFail,
        pass: !hookFail && allBlocksPassed && pooledAllPass && !heatDriftFired,
        all_blocks_passed: allBlocksPassed,
        pooled_all_passed: pooledAllPass,
        heat_drift_fired: heatDriftFired,
        per_scene: perScene,
        blocks_completed: blocks
      };
    },

    // ========================================================================
    // LIFECYCLE: START, RESUME, PAUSE, SUMMARY, ONE-TAP WEB SHARE
    // ========================================================================
    cooldownStart(cp) {
      if (!cp) return null;
      if (cp.status === 'running') {
        const saved = Date.parse(cp.saved_at || '');
        return Math.max(cp.last_run_ended_at || 0, Number.isFinite(saved) ? saved : 0) || null;
      }
      return cp.last_run_ended_at || null;
    },

    async guardedRunRequest(fn) {
      // Synchronous lock: taken before the first await and released only when the request ends.
      if (this.runRequestActive || this.running) return;
      if (performance.now() < (this.runRequestBlockedUntil || 0)) return;
      this.runRequestActive = true;
      try {
        return await fn();
      } catch (err) {
        alert('The test could not continue: ' + String(err && err.message || err));
      } finally {
        this.runRequestActive = false;
        const finish = performance.now();
        this.runRequestBlockedUntil = this.lastRunRequestAt && finish - this.lastRunRequestAt < 600
          ? this.lastRunRequestAt + 600 : 0;
      }
    },

    async confirmDiscard(saved, startingNew) {
      const dialog = $('discardDialog');
      const n = saved.records.length;
      $('discardMessage').textContent = 'This will permanently delete ' + n + ' saved ' + (n === 1 ? 'record' : 'records') +
        (saved.checkpoints.length ? ' and ' + saved.checkpoints.length + ' saved ' + (saved.checkpoints.length === 1 ? 'checkpoint' : 'checkpoints') : '') +
        '.' + (startingNew ? ' Starting a new Run 1 replaces them.' : '') +
        ' This cannot be undone. Share your results first if you want to keep them.';
      const share = $('discardShareBtn');
      const discard = $('discardConfirmBtn');
      const cancel = $('discardCancelBtn');
      const status = $('discardShareStatus');
      status.textContent = '';
      discard.disabled = true;
      share.disabled = false;
      const signature = savedSignature(saved);

      return new Promise((resolve) => {
        let finished = false;
        let sharing = false;
        const timer = setTimeout(() => { if (!sharing) discard.disabled = false; }, 800);
        const openedAt = performance.now();
        const finish = (approval) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          share.removeEventListener('click', onShare);
          discard.removeEventListener('click', onDiscard);
          cancel.removeEventListener('click', onCancel);
          dialog.removeEventListener('cancel', onEscape);
          if (dialog.open) dialog.close();
          resolve(approval);
        };
        const onShare = async () => {
          if (sharing || finished) return;
          sharing = true;
          discard.disabled = true;
          share.disabled = true;
          try {
            await this.shareAllSavedResults(saved);
            status.textContent = 'Sharing requested. Your saved results are still here.';
          } catch (err) {
            status.textContent = 'Could not share: ' + String(err && err.message || err);
          } finally {
            sharing = false;
            share.disabled = false;
            if (!finished && performance.now() - openedAt >= 800) discard.disabled = false;
          }
        };
        const onDiscard = (ev) => {
          if (finished || sharing || discard.disabled || performance.now() - openedAt < 800 || ev.detail > 1) return;
          const approval = { signature };
          discardApprovals.add(approval);
          finish(approval);
        };
        const onCancel = () => finish(null);
        const onEscape = (ev) => { ev.preventDefault(); finish(null); };
        share.addEventListener('click', onShare);
        discard.addEventListener('click', onDiscard);
        cancel.addEventListener('click', onCancel);
        dialog.addEventListener('cancel', onEscape);
        dialog.showModal();
        cancel.focus();
      });
    },

    async shareAllSavedResults(saved) {
      const cp = saved.checkpoints.find((c) => c.key === 'active_campaign') || null;
      const foreign = saved.records.filter((r) => !cp || r.campaign_id !== cp.campaign_id);
      if (!foreign.length && cp) {
        this.campaign = await Store.loadCheckpoint();
        return this.shareResults();
      }
      // Include every stored record if records exist outside the active checkpoint.
      if (!saved.records.length && !cp) return;
      const payload = {
        schema: 's26-true-test-saved-storage-v1',
        exported_at: new Date().toISOString(),
        checkpoints: saved.checkpoints,
        record_count: saved.records.length,
        records: saved.records
      };
      const jsonStr = JSON.stringify(payload, null, 2);
      const file = new File([jsonStr], 's26-true-test-all-saved-results.json', { type: 'application/json' });
      if (navigator.share) {
        try {
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ title: 'S26 Ultra True Ceiling Test results', files: [file] });
          } else {
            await navigator.share({ title: 'S26 Ultra True Ceiling Test results', text: jsonStr });
          }
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    },

    async recoverInterruptedLoop() {
      const C = this.campaign;
      const records = await Store.getRecords(C.campaign_id);
      // The checkpoint may be older than the last appended record after a reload or crash.
      C.last_record_hash = records.length ? records[records.length - 1].record_hash : 'GENESIS';
      const active = C.active_loop;
      let discarded = false;
      if (active) {
        const linked = records.filter((r) => r.loop_id === active.loop_id);
        const alreadyDiscarded = linked.some((r) => r.type === 'scene_loop_discarded');
        if (!alreadyDiscarded) {
          const original = linked.find((r) => r.type === 'scene_loop' || r.type === 'scene_loop_context_lost');
          await this.logDiscardedLoop({
            loop_id: active.loop_id,
            scene: active.scene, label: active.label, rung: active.rung,
            rung_index: active.rung_index, stage: active.stage, attempt: active.attempt,
            phase: original ? 'before_final_verdict' : 'interrupted_session',
            reason: 'page_reload_or_unexpected_stop',
            reason_flags: ['page_reload_or_unexpected_stop'],
            external_events: [],
            settings: active.settings ? clone(active.settings) : null,
            display_mode: active.display_mode || null,
            original_record_hash: original ? original.record_hash : null,
            intervals_n: original && original.intervals ? original.intervals.length : 0,
            intervals: original && original.intervals ? original.intervals.slice() : [],
            settle_intervals: [],
            interrupted_samples_unavailable: !original
          });
          discarded = true;
        }
        C.active_loop = null;
      }
      await this.logRecord('campaign_resume', {
        previous_status: C.status,
        stage: C.stage || null,
        rung_index: C.rungIndex,
        interrupted_loop_discarded: discarded,
        retained_scenes: C.rung_progress ? Object.keys(C.rung_progress.sceneResults || {}) : []
      });
      await this.saveCheckpointNow();
    },

    async startRun(runNum, isResume, internal) {
      if (!internal) {
        return this.guardedRunRequest(() => {
          this.lastRunRequestAt = performance.now();
          return this.startRun(runNum, isResume, true);
        });
      }
      if (this.running) return;
      const glCheck = this.engine && this.engine.gl && !this.engine.gl.isContextLost()
        ? { ok: true } : detectWebGL2();
      if (!glCheck.ok) {
        // Refuse before creating a campaign or discarding saved data.
        this.webgl2Available = false;
        this.showScreen('start');
        await this.refreshStartScreen();
        $('blockBanner').scrollIntoView({ block: 'center' });
        return;
      }
      this.webgl2Available = true;
      if (this.manifest && this.manifest.mismatch) {
        alert('Refusing to run: integrity check failed (' + this.manifest.integrity_problems.join('; ') + ').');
        return;
      }
      let approval = null;
      if (!isResume && runNum === 1) {
        const saved = await Store.getAllSaved();
        if (saved.records.length || saved.checkpoints.length) {
          approval = await this.confirmDiscard(saved, true);
          if (!approval) {
            this.showScreen('start');
            await this.refreshStartScreen();
            return;
          }
        }
      }

      this.pauseRequested = false;
      this.stopRequested = false;
      this.displayChangesThisSitting = 0;
      this.unknownEventsThisSitting = 0;
      this.simRungCounter = 0;
      $('pauseBtn').textContent = 'Pause After Rung';
      $('pauseBtn').disabled = false;

      if (!isResume && runNum === 1) {
        if (approval) await Store.clearAll(approval);
        this.campaign = this.newCampaignState();
        if (this.engine) {
          this.engine.bloomCollected = [];
          this.engine.bloomGeneration = (this.engine.bloomGeneration || 0) + 1;
        }
      } else {
        const cp = await Store.loadCheckpoint();
        if (cp) this.campaign = cp;
        if (!this.campaign) this.campaign = this.newCampaignState();
        else if (cp || isResume) {
          const compat = this.checkResumeCompatibility(this.campaign);
          if (!compat.ok) {
            alert('Cannot continue: ' + compat.reason + '. Saved results were kept.');
            return;
          }
          if (isResume && this.campaign.status === 'running') {
            const ended = this.cooldownStart(this.campaign);
            if (ended && Date.now() - ended < CONFIG.TIMING.cooldownMinMs) {
              alert('Cool-down is required before resuming. Saved results were kept.');
              return;
            }
          }
        }
      }

      let initializing = false;
      try {
        this.run1Replay = false;
        this.confirmReplay = false;
        this.confirmReplayIndex = 0;
        this.nextRungSearch = null;
        if (isResume) {
          await this.recoverInterruptedLoop();
          if (runNum !== 1) this.confirmReplay = true;
        } else if (runNum !== 1) {
          if (this.campaign.status === 'running' || this.campaign.active_loop) {
            await this.recoverInterruptedLoop();
          } else {
            const records = await Store.getRecords(this.campaign.campaign_id);
            this.campaign.last_record_hash = records.length ? records[records.length - 1].record_hash : 'GENESIS';
          }
          this.campaign.confirm_rungs = [];
          this.campaign.hold_resume = null;
        }
        this.campaign.current_run = runNum;
        await this.saveCheckpointNow('running');
        this.showScreen('run');
        if (!this.engine) {
          initializing = true;
          this.engine = new BenchEngine($('gl'), $('hud'));
          this.engine.initGL();
          this.hookContextLoss($('gl'));
          initializing = false;
        }
        const oldBanner = document.getElementById('fboRefusalBanner');
        if (oldBanner) oldBanner.remove();
        if (!isResume && runNum === 1) this.engine.bufferInfo = null;
        if (this.engine.fboError) {
          // Recreate framebuffer targets on retry; a failed allocation may have left deleted targets cached.
          const e = this.engine, gl = e.gl;
          if (e.fbo) {
            gl.deleteFramebuffer(e.fbo.msaaFbo); gl.deleteFramebuffer(e.fbo.resolveFbo);
            gl.deleteRenderbuffer(e.fbo.colorRb); gl.deleteRenderbuffer(e.fbo.depthRb);
            gl.deleteTexture(e.fbo.colorTex);
            e.fbo = null;
          }
          if (e.shadowFbo) { gl.deleteFramebuffer(e.shadowFbo.fbo); gl.deleteTexture(e.shadowFbo.tex); e.shadowFbo = null; }
          if (e.shadowAtlas) {
            if (e.shadowAtlas.ctxGen === e.contextGeneration && gl && !gl.isContextLost()) { gl.deleteFramebuffer(e.shadowAtlas.fbo); gl.deleteTexture(e.shadowAtlas.tex); }
            e.shadowAtlas = null;
          }
          if (e.bloomFbo) {
            for (const t of e.bloomFbo.targets) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
            e.bloomFbo = null;
          }
          e.fboError = null;
          if (!e.probeFbo || gl.isFramebuffer(e.probeFbo.fbo) === false) e.buildProbeFBO();
        }
        delete this.campaign.fbo_refusal;
        this.engine.onBufferChange = () => {
          if (this.campaign && this.engine && this.campaign === this.deviceLimitsCampaign) {
            this.campaign.device_limits_from_scored = false;
            this.syncDeviceLimits();
          }
        };
        this.deviceLimitsCampaign = this.campaign;
        if (!this.campaign.last_scored_buffer) this.campaign.device_limits_from_scored = false;
        this.engine.prepareFBOs(this.campaign.S || CONFIG.PRESET);
        this.syncDeviceLimits();
        await this.saveCheckpointNow();
        this.engine.unlockAudio();
        await this.acquireWakeLock();
        this.running = true;

        if (runNum === 1) await this.executeRun1(isResume);
        else if (runNum === 2) await this.executeConfirmAndHold('T60');
        else if (runNum === 3) await this.executeConfirmAndHold('T120');
      } catch (err) {
        if (err && err.code === 'FBO_INCOMPLETE') {
          const message = String(err.message);
          const C = this.campaign;
          const loop = C.active_loop || null;
          const refusal = {
            reason: 'refused_incomplete_framebuffer',
            refusal_code: 'refused_incomplete_framebuffer',
            at_restore: !!err.atRestore,
            message: message,
            fbo: err.fbo,
            framebuffer_status: err.fboStatus,
            scored: false,
            scored_frames: 0,
            ladder_progress: false,
            stage: C.stage || null,
            rung_index: C.rungIndex,
            scene: loop ? loop.scene : null,
            label: loop ? loop.label : null,
            buffer: err.bufferInfo ? clone(err.bufferInfo) : null
          };
          C.fbo_refusal = refusal;
          this.addFlag('framebuffer_incomplete');
          this.addFlag('refused_incomplete_framebuffer');
          C.active_loop = null;
          $('phaseLine').textContent = message;
          const showRefusal = () => {
            let banner = document.getElementById('fboRefusalBanner');
            if (!banner) {
              banner = document.createElement('div');
              banner.id = 'fboRefusalBanner';
              banner.setAttribute('role', 'alert');
              banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:14px 16px;background:#7f1d1d;color:#fff;font:600 16px/1.4 system-ui,sans-serif;';
              document.body.appendChild(banner);
            }
            banner.textContent = message;
          };
          showRefusal();
          try {
            await this.logRecord('refused_incomplete_framebuffer', refusal);
            await this.pauseAndShow('refused_incomplete_framebuffer: ' + message);
          } catch (saveErr) {
            this.showScreen('start');
            $('blockBanner').style.display = 'block';
            $('blockBanner').textContent = message + ' The refusal could not be saved: ' + String(saveErr && saveErr.message || saveErr);
          } finally {
            showRefusal();
            try { Bridge.stop(); } catch (_) {}
          }
          return;
        }
        const message = String(err && err.message || err);
        const noWebGL = initializing && /WebGL2 is required/.test(message);
        if (initializing && this.engine) {
          try { this.engine.stopWorkers(); } catch (_) {}
          this.engine = null;
        }
        if (noWebGL) this.webgl2Available = false;
        $('phaseLine').textContent = noWebGL ? NO_WEBGL2_MSG : 'Error: ' + message;
        try {
          await this.logRecord('error', { message: message });
          await this.pauseAndShow(noWebGL ? NO_WEBGL2_MSG : 'Error: ' + message);
        } catch (saveErr) {
          this.showScreen('start');
          const banner = $('blockBanner');
          banner.style.display = 'block';
          banner.textContent = (noWebGL ? NO_WEBGL2_MSG : 'The test stopped: ' + message);
        }
      } finally {
        this.running = false;
        try { this.releaseWakeLock(); } catch (_) {}
        if (this.engine) {
          try { this.engine.stopWorkers(); } catch (_) {}
        }
      }
    },

    async restartPending() {
      return this.guardedRunRequest(() => {
        this.lastRunRequestAt = performance.now();
        return this.restartPendingLocked();
      });
    },
    async restartPendingLocked() {
      const cp = await Store.loadCheckpoint();
      const compat = this.checkResumeCompatibility(cp);
      if (!compat.ok || !cp.pending_restart) {
        alert('Cannot restart: ' + (compat.ok ? 'no pending restart' : compat.reason));
        return;
      }
      this.campaign = cp;
      const t = cp.pending_restart.target;
      await this.startRun(t === 'T120' ? 3 : 2, true, true);
    },

    async resumeCampaign() {
      return this.guardedRunRequest(() => {
        this.lastRunRequestAt = performance.now();
        return this.resumeCampaignLocked();
      });
    },
    async resumeCampaignLocked() {
      const cp = await Store.loadCheckpoint();
      const compat = this.checkResumeCompatibility(cp);
      if (!compat.ok) {
        alert('Cannot resume: ' + compat.reason);
        return;
      }
      if (cp.status !== 'paused' && cp.status !== 'running') {
        alert('Cannot resume: the saved run is not paused or interrupted.');
        return;
      }
      const ended = this.cooldownStart(cp);
      if (ended && Date.now() - ended < CONFIG.TIMING.cooldownMinMs) {
        alert('Cool-down is required before resuming. Saved results were kept.');
        return;
      }
      this.campaign = cp;
      await this.startRun(cp.current_run || 1, true, true);
    },

    hookContextLoss(cv) {
      cv.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        if (this.engine) {
          this.engine.contextLost = true;
          this.engine.restorePending = true;
          this.engine.restoreFboError = null;
          this.engine.lastContextLostAt = performance.now();
          this.engine.contextLossSeq++;
        }
        if (this.activeLoopInterrupt && this.activeLoopState &&
            (this.activeLoopState.phase === 'scored' || this.activeLoopState.phase === 'settle')) {
          this.activeLoopInterrupt();
        }
      });
      cv.addEventListener('webglcontextrestored', () => {
        if (this.engine) {
          this.engine.contextLost = false;
          this.engine.lastContextLostAt = 0;
          this.engine.restoreFboError = null;
          try {
            this.engine.restoreContextResources();
          } catch (err) {
            if (err && err.code === 'FBO_INCOMPLETE') {
              err.atRestore = true;
              this.engine.restoreFboError = err;
              this.engine.fboError = err;
              $('phaseLine').textContent = 'refused_incomplete_framebuffer: ' + String(err.message);
            } else {
              this.engine.contextLost = true;
              $('phaseLine').textContent = 'Graphics could not be restored: ' + String(err && err.message || err);
            }
          }
        }
      });
    },

    async pauseAndShow(reason) {
      this.campaign.status = 'paused';
      this.campaign.last_run_ended_at = Date.now();
      this.campaign.events.push({ at: new Date().toISOString(), msg: reason });
      await this.saveCheckpointNow('paused');
      this.finishAndShowSummary('Paused — ' + reason);
    },

    finishAndShowSummary(title) {
      const C = this.campaign;
      if (C.last_scored_buffer) {
        C.device_limits_from_scored = true;
        this.syncDeviceLimits();
      }
      if (this.engine) this.collectBloomTiming(this.engine.appliedS ? (this.engine.appliedS.bloom || 0) : 0);
      this.showScreen('summary');
      $('sumTitle').textContent = title;
      $('sumSub').textContent = 'Campaign ' + C.campaign_id + ' · Active search ' + fmtTime(C.active_search_ms) + ' · Mode ' + (C.display_mode || 'n/a') + ' Hz · keep120=' + C.keep120;

      const fmtBar = (b, cand, t120St) => {
        if (b && b.settings) {
          return b.status + '\nBuf: ' + b.drawing_buffer + ' (' + b.drawing_buffer_pixels + ' px)\n' +
            'Res ' + b.settings.res + ' · Shadows ' + b.settings.shadows + ' PCF' + b.settings.pcf +
            ' · Lights ' + b.settings.lights + ' · Particles ' + b.settings.particles +
            ' · Content x' + b.settings.contentMul + '\nFlags: ' + (b.flags && b.flags.length ? b.flags.join(', ') : 'none');
        }
        if (t120St === CONFIG.NOT_MEASURABLE_120) return CONFIG.NOT_MEASURABLE_120 + '\n' + CONFIG.NATIVE_CONFIRM_NOTE;
        if (cand) return 'Candidate found (pending confirmation & 20-min hold):\nRes ' + cand.res + ' · Lights ' + cand.lights + ' · Content x' + cand.contentMul;
        return 'Not established yet.';
      };

      if (C.device_limits && C.device_limits.device_limit_capped) {
        $('sumSub').textContent += ' · device_limit_capped: lower bound, not a pass at the stated res';
      }
      $('sumBridgeBloom').textContent = BRIDGE_BLOOM_LABEL;

      let bar60Text = fmtBar(C.bar60, C.candidate_60, null);
      if (C.floor_passed === false) {
        const gapSum = C.preset_gap && C.preset_gap.overall ? C.preset_gap.overall.summary : 'No passing rung found below preset';
        bar60Text = 'BELOW S26 PRESET — OPEN QUESTION FOR JEREMY (NOT a pass at the preset)\n' +
          'Gap to preset: ' + gapSum + '\n' + bar60Text;
      }
      $('bar60Body').textContent = bar60Text;
      $('bar120Body').textContent = CONFIG.NOT_MEASURABLE_120 + '\n' + CONFIG.NATIVE_CONFIRM_NOTE;

      // Graphics menu table (Section 9)
      const menuRows = [
        ['Low', 'S24 0.35x (q=0)', 'res ' + CONFIG.LOW_S24_035X.res + ', lights ' + CONFIG.LOW_S24_035X.lights],
        ['Medium', 'q = 0.5', 'res ' + settingsAtQ(0.5).res + ', lights ' + settingsAtQ(0.5).lights],
        ['High (Default / Floor)', 'S26 Preset (a9aefc18fc714399)', 'res ' + CONFIG.PRESET.res + ', lights ' + CONFIG.PRESET.lights],
        ['Ultra', 'BAR60', C.floor_passed === false ? 'Open question for Jeremy (below preset)' : (C.bar60 && C.bar60.status === 'ESTABLISHED' ? ('res ' + C.bar60.settings.res + ', x' + C.bar60.settings.contentMul) : 'Pending Run 2')],
        ['120 fps mode', 'BAR120', CONFIG.NOT_MEASURABLE_120]
      ];
      $('menuTable').innerHTML = '<tr><th>Menu Tier</th><th>Source</th><th>Summary</th></tr>' +
        menuRows.map((r) => '<tr><td><b>' + r[0] + '</b></td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>').join('');

      $('sumMeta').textContent = [
        'Credits: ' + CONFIG.CREDITS,
        'Build: ' + C.build_id + ' (hash ' + C.build_hash.slice(0, 16) + '...)',
        'Preset hash: ' + C.preset_hash.slice(0, 16) + '...',
        'Hash-chain tip: ' + C.last_record_hash.slice(0, 16) + '...',
        'Browser: Chrome ' + (C.browser.chrome_major || '?') + ' · ' + C.browser.user_agent,
        'Flags: ' + (C.flags.length ? C.flags.join(', ') : 'none'),
        'Test mode: ' + TEST_MODE
      ].join('\n');
    },

    async buildExportPayload() {
      const cp = this.campaign || await Store.loadCheckpoint();
      if (!cp) return null;
      const records = await Store.getRecords(cp.campaign_id);
      if (cp === this.campaign && !this.running) {
        const lastScored = records.slice().reverse().find((r) => r.type === 'scene_loop' && r.scored && r.buffer);
        if (lastScored) {
          cp.last_scored_buffer = clone(lastScored.buffer);
          cp.device_limits_from_scored = true;
          this.syncDeviceLimits();
        }
      }
      const payload = {
        schema: 's26-true-test-result-v1',
        credits: CONFIG.CREDITS,
        exported_at: new Date().toISOString(),
        test_mode: TEST_MODE,
        keep120: CONFIG.KEEP120,
        spec_sha256: CONFIG.SPEC_SHA256,
        build_id: CONFIG.BUILD_ID,
        build_hash: cp.build_hash,
        preset_hash: cp.preset_hash,
        bridge_preset_hash: CONFIG.BRIDGE_PRESET_HASH,
        browser: cp.browser || this.browser,
        device: cp.device || this.deviceFp,
        campaign_id: cp.campaign_id,
        status: cp.status,
        display_mode: cp.display_mode,
        t120_status: cp.t120_status,
        flags: cp.flags,
        device_limits: cp.device_limits ? clone(cp.device_limits) : null,
        device_limit_capped: !!(cp.device_limits && cp.device_limits.device_limit_capped),
        final_result: this.deviceLimitFinalResult(cp),
        fbo_refusal: cp.fbo_refusal ? clone(cp.fbo_refusal) : null,
        active_search_ms: Math.round(cp.active_search_ms || 0),
        probe_baseline: cp.probeBaseline,
        bridge_result: Object.assign({}, cp.bridgeResult || {}, { bloom_label: BRIDGE_BLOOM_LABEL }),
        bridge: {
          preset_hash: CONFIG.BRIDGE_PRESET_HASH,
          bloom: 2,
          bloom_label: BRIDGE_BLOOM_LABEL
        },
        last_climbed_axis: cp.last_climbed_axis || null,
        confirm_step: cp.confirm_step || null,
        auto_restarts: cp.auto_restarts || null,
        hold_fails: cp.hold_fails || null,
        hold_log: cp.hold_log || [],
        pending_restart: cp.pending_restart || null,
        lighting: computeLightTiers((cp.candidate_60 && cp.candidate_60.lights) || (cp.S && cp.S.lights) || CONFIG.PRESET.lights),
        floor_passed: cp.floor_passed === undefined ? null : cp.floor_passed,
        search_direction: cp.search_direction || null,
        preset_gap: cp.preset_gap || null,
        below_preset_decision: cp.below_preset_decision || null,
        candidate_60: cp.candidate_60,
        candidate_120: null,
        bar60: cp.bar60,
        bar120: { status: CONFIG.NOT_MEASURABLE_120, note: CONFIG.NATIVE_CONFIRM_NOTE },
        graphics_menu: {
          Low: CONFIG.LOW_S24_035X,
          Medium: settingsAtQ(0.5),
          High: CONFIG.PRESET,
          Ultra: cp.floor_passed === false ? null : (cp.bar60 || null),
          Mode120: CONFIG.NOT_MEASURABLE_120
        },
        hash_chain_tip: cp.last_record_hash,
        record_count: records.length,
        records
      };
      payload.bloom_gpu_by_level = cp.bloom_gpu_by_level || Object.fromEntries([0, 1, 2, 3].map((l) => [l, {
        level: l, enabled: l > 0, iterations: l, passes: l ? 1 + 2 * l : 0,
        gpu_ms: 'not measured', samples_n: 0, source: 'not measured'
      }]));
      const jsonStr = JSON.stringify(payload, null, 2);
      const sha256 = await sha256Hex(jsonStr);
      return { payload, jsonStr, sha256, filename: 's26-true-test-' + cp.campaign_id.slice(0, 8) + '.json' };
    },

    // One-tap Web Share ONLY — NO upload, NO fetch POST, NO receiver code (Section 8)
    async shareResults() {
      const exp = await this.buildExportPayload();
      if (!exp) { alert('No saved results to share yet.'); return; }
      const file = new File([exp.jsonStr], exp.filename, { type: 'application/json' });
      const text = 'S26 Ultra True Ceiling Test results\nSHA-256: ' + exp.sha256 + '\nSend to Eve or the Games CEO.';
      if (navigator.share) {
        try {
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ title: 'S26 True Ceiling Test', text, files: [file] });
            return;
          }
          await navigator.share({ title: 'S26 True Ceiling Test', text });
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
      }
      // Local download fallback only when Web Share API is unavailable (e.g. desktop check)
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = exp.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  };

  window.addEventListener('DOMContentLoaded', () => {
    App.init().catch((err) => {
      const banner = $('blockBanner');
      if (banner) {
        banner.style.display = 'block';
        banner.textContent = 'The test could not load: ' + String(err && err.message || err) + '. Tap Update to reload the latest version.';
      }
      for (const id of ['run1Btn', 'run2Btn', 'run3Btn', 'resumeBtn', 'restartBtn']) {
        const b = $(id);
        if (b) b.disabled = true;
      }
    });
  });
})();
