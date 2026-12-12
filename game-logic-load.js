/*!
 * game-logic-load.js  --  Game Logic lane, S24 Ultra benchmark site
 *
 * What it is
 *   A standalone, dependency-free CPU load that behaves like the logic thread of a
 *   real phone game: movement, collision (spatial-hash broadphase + circle narrowphase)
 *   and a small enemy AI state machine, ticking at a steady 60 Hz in exactly 2 Web
 *   Workers. It idles between ticks (drift-corrected setTimeout, no busy loop), so the
 *   load is "one game's worth", not "every core pinned".
 *
 * How to load (one file, UMD-style; same file works in all three cases)
 *   1) Classic script:    <script src="game-logic-load.js"><\/script>
 *                         -> window.GameLogicLoad
 *   2) ES module page:    <script type="module">
 *                           import './game-logic-load.js';          // side-effect import
 *                           const G = globalThis.GameLogicLoad;     // same global
 *                         <\/script>
 *      A file cannot carry both an ES "export" and run as a classic script, so the
 *      ES-module route is the side-effect import above (it sets the same global).
 *   3) CommonJS / Node:   module.exports = GameLogicLoad (only for tooling and syntax
 *                         checks; Workers and Blob only exist in browsers).
 *   The workers are created from an inline Blob URL, so there is no second file. The
 *   page must allow worker-src blob: if it sets a Content-Security-Policy.
 *
 * API
 *   GameLogicLoad.start(options?) -> boolean   true if it started; false if it was
 *                                    already running (second call is a no-op and
 *                                    ignores its options) or the workers could not
 *                                    be created (see stats().error).
 *   GameLogicLoad.stop()          -> boolean   true if it was running. Terminates both
 *                                    workers and revokes the Blob URL. Safe to call
 *                                    twice. start() works again afterwards.
 *   GameLogicLoad.stats()         -> plain object snapshot (cheap, no worker round
 *                                    trip; it reflects the last ~1 s report).
 *   GameLogicLoad.isRunning()     -> boolean
 *   Options (all optional):
 *     bodiesPerWorker  default 300 (clamped 10..5000)
 *     tickHz           default 60  (clamped 10..240)
 *     worldSize        default 800 (square world, game units)
 *     windowSec        default 5   (rolling window for "recent" numbers, 1..60)
 *     seed             optional integer; if omitted a fixed built-in seed is used.
 *                      The seed is never logged, posted back or put in stats().
 *     onStats(s)       called on the main thread whenever a worker report arrives
 *
 * stats() fields
 *   running, uptimeMs, tickHz (target), workerCount (2), bodiesPerWorker, bodies (total)
 *   ticksPerSecond        mean of the two workers' rolling-window rates
 *   ticksPerSecondMin     the slower worker's rolling-window rate
 *   ticksPerSecondTotal   sum of both workers
 *   avgTickMs             mean tick cost since start (tick-weighted over both workers)
 *   avgTickMsRecent       same, over the rolling window
 *   worstTickMs           worst single tick since start (either worker)
 *   worstTickMsRecent     worst single tick inside the rolling window
 *   maxLateMs             worst scheduling lateness (timer fired later than due)
 *   missedTicks           ticks skipped after falling >4 ticks behind (schedule reset)
 *   totalTicks, reports, lastReportAgeMs, error
 *   perWorker[]           id, ticksPerSecond (window), ticksPerSecondLastSec, avgTickMs,
 *                         avgTickMsRecent, worstTickMs, worstTickMsRecent, maxLateMs,
 *                         missedTicks, ticks, bodies, collisionsPerTick, states
 *                         {idle, chase, flee, attack} (sanity check that AI is live)
 *   Numbers are null until the first worker report (about 1 s after start()).
 *
 * Per-tick work (per worker, fixed step 1/60 s, seeded mulberry32 RNG)
 *   Bodies: ~10% "targets" (player-like, wander) and ~90% enemies, circles of radius
 *     5-10 units in a 800x800 world, struct-of-arrays Float32Array storage.
 *   AI (enemies, staggered: each re-decides every 6th tick, steers every tick):
 *     states idle / chase / flee / attack from nearest living target and own health.
 *     hp < 25% -> flee until hp > 60%; target within attack range -> attack (damage
 *     with cooldown, target hits back); within aggro range -> chase; else idle wander.
 *   Movement: velocity steering, integrate, bounce off world bounds.
 *   Collision: uniform grid (cell = 2 x max radius, counting-sort rebuild every tick),
 *     half-neighbourhood pair walk, circle-circle test, positional separation by
 *     inverse mass plus restitution impulse along the normal.
 *   Combat/housekeeping: damage, regen, respawn at hp 0.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.GameLogicLoad = api;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  // ------------------------------------------------------------------------
  // Worker program. Written as a normal function so it is syntax-checked, then
  // serialised with toString() into the Blob. It must not reference anything
  // outside itself.
  // ------------------------------------------------------------------------
  function workerMain() {
    'use strict';
    var PRE_IDLE = 0, PRE_CHASE = 1, PRE_FLEE = 2, PRE_ATTACK = 3;
    var timer = null, running = false;
    var id = 0, N = 0, T = 0, W = 800, HZ = 60, DT = 1 / 60, STEP = 1000 / 60, WINDOW = 5;
    var rng = null;
    var x, y, vx, vy, rad, mass, hp, state, timerS, tgt, cd, heading, kind;
    var cell = 20, gw = 40, cellStart, cellOf, sorted, cellFill;
    var tick = 0, next = 0, missed = 0, maxLate = 0;
    var sumMs = 0, worst = 0, collInt = 0, collTotalTicks = 0;
    var lastReport = 0, intTicks = 0, intMs = 0, intWorst = 0, intLate = 0, ring = [];
    var THINK_EVERY = 6;
    var AGGRO2 = 250 * 250, ATTACK_R = 16;

    function mulberry32(a) {
      return function () {
        a = (a + 0x6D2B79F5) | 0;
        var t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    function init(m) {
      id = m.id; N = m.bodies; W = m.world; HZ = m.hz; DT = 1 / HZ; STEP = 1000 / HZ; WINDOW = m.windowSec;
      rng = mulberry32((m.seed + id * 7919) | 0);
      T = Math.max(4, Math.round(N * 0.1));
      if (T > N - 1) T = N - 1;
      x = new Float32Array(N); y = new Float32Array(N); vx = new Float32Array(N); vy = new Float32Array(N);
      rad = new Float32Array(N); mass = new Float32Array(N); hp = new Float32Array(N);
      timerS = new Float32Array(N); cd = new Float32Array(N); heading = new Float32Array(N);
      state = new Uint8Array(N); kind = new Uint8Array(N); tgt = new Int32Array(N);
      var rmax = 0;
      for (var i = 0; i < N; i++) {
        kind[i] = i < T ? 0 : 1;
        rad[i] = kind[i] === 0 ? 9 : 5 + rng() * 5;
        if (rad[i] > rmax) rmax = rad[i];
        mass[i] = rad[i] * rad[i];
        x[i] = rad[i] + rng() * (W - 2 * rad[i]); y[i] = rad[i] + rng() * (W - 2 * rad[i]);
        var a = rng() * 6.2831853;
        heading[i] = a; vx[i] = Math.cos(a) * 20; vy[i] = Math.sin(a) * 20;
        hp[i] = 100; timerS[i] = rng() * 2; tgt[i] = -1; state[i] = PRE_IDLE;
      }
      cell = rmax * 2; gw = Math.ceil(W / cell);
      cellStart = new Int32Array(gw * gw + 1); cellFill = new Int32Array(gw * gw);
      cellOf = new Int32Array(N); sorted = new Int32Array(N);
    }

    function respawn(i) {
      x[i] = rad[i] + rng() * (W - 2 * rad[i]); y[i] = rad[i] + rng() * (W - 2 * rad[i]);
      hp[i] = 100; state[i] = PRE_IDLE; tgt[i] = -1; cd[i] = 0;
    }

    function think(i) {
      var best = -1, bd = 1e30;
      for (var t = 0; t < T; t++) {
        if (hp[t] <= 0) continue;
        var dx = x[t] - x[i], dy = y[t] - y[i], d2 = dx * dx + dy * dy;
        if (d2 < bd) { bd = d2; best = t; }
      }
      tgt[i] = best;
      var s = state[i], h = hp[i];
      if (h < 25 || (s === PRE_FLEE && h < 60)) { state[i] = PRE_FLEE; return; }
      if (best < 0) { state[i] = PRE_IDLE; return; }
      var ar = ATTACK_R + rad[i] + rad[best];
      if (bd < ar * ar) state[i] = PRE_ATTACK;
      else if (bd < AGGRO2) state[i] = PRE_CHASE;
      else state[i] = PRE_IDLE;
    }

    function steer(i) {
      var s = state[i], dx, dy, d, wx = 0, wy = 0, rate = 4;
      if (kind[i] === 0) {
        timerS[i] -= DT;
        if (timerS[i] <= 0) { heading[i] = rng() * 6.2831853; timerS[i] = 0.5 + rng() * 1.5; }
        wx = Math.cos(heading[i]) * 45; wy = Math.sin(heading[i]) * 45;
      } else if (s === PRE_IDLE) {
        timerS[i] -= DT;
        if (timerS[i] <= 0) { heading[i] = rng() * 6.2831853; timerS[i] = 0.5 + rng() * 2; }
        wx = Math.cos(heading[i]) * 25; wy = Math.sin(heading[i]) * 25;
      } else if (s === PRE_CHASE || s === PRE_ATTACK) {
        var t = tgt[i];
        if (t >= 0) {
          dx = x[t] - x[i]; dy = y[t] - y[i]; d = Math.sqrt(dx * dx + dy * dy) + 1e-4;
          var sp = s === PRE_CHASE ? 90 : 20;
          wx = dx / d * sp; wy = dy / d * sp; rate = 6;
        }
      } else { // flee
        var f = tgt[i];
        if (f >= 0) {
          dx = x[i] - x[f]; dy = y[i] - y[f]; d = Math.sqrt(dx * dx + dy * dy) + 1e-4;
          wx = dx / d * 130; wy = dy / d * 130; rate = 8;
        }
      }
      var k = rate * DT; if (k > 1) k = 1;
      vx[i] += (wx - vx[i]) * k; vy[i] += (wy - vy[i]) * k;
    }

    function integrate(i) {
      var r = rad[i], px = x[i] + vx[i] * DT, py = y[i] + vy[i] * DT;
      if (px < r) { px = r; vx[i] = -vx[i] * 0.9; } else if (px > W - r) { px = W - r; vx[i] = -vx[i] * 0.9; }
      if (py < r) { py = r; vy[i] = -vy[i] * 0.9; } else if (py > W - r) { py = W - r; vy[i] = -vy[i] * 0.9; }
      x[i] = px; y[i] = py;
    }

    function pair(i, j) {
      var dx = x[j] - x[i], dy = y[j] - y[i], rr = rad[i] + rad[j], d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr) return 0;
      var d = Math.sqrt(d2), nx, ny;
      if (d < 1e-5) { nx = 1; ny = 0; d = 0; } else { nx = dx / d; ny = dy / d; }
      var im1 = 1 / mass[i], im2 = 1 / mass[j], sum = im1 + im2, pen = rr - d;
      x[i] -= nx * pen * im1 / sum; y[i] -= ny * pen * im1 / sum;
      x[j] += nx * pen * im2 / sum; y[j] += ny * pen * im2 / sum;
      var rv = (vx[j] - vx[i]) * nx + (vy[j] - vy[i]) * ny;
      if (rv < 0) {
        var jn = -(1 + 0.7) * rv / sum;
        vx[i] -= jn * im1 * nx; vy[i] -= jn * im1 * ny;
        vx[j] += jn * im2 * nx; vy[j] += jn * im2 * ny;
      }
      return 1;
    }

    function collide() {
      var cells = gw * gw, i, c;
      for (c = 0; c <= cells; c++) cellStart[c] = 0;
      for (i = 0; i < N; i++) {
        var cx = (x[i] / cell) | 0, cy = (y[i] / cell) | 0;
        if (cx >= gw) cx = gw - 1; if (cy >= gw) cy = gw - 1; if (cx < 0) cx = 0; if (cy < 0) cy = 0;
        c = cy * gw + cx; cellOf[i] = c; cellStart[c + 1]++;
      }
      for (c = 0; c < cells; c++) cellStart[c + 1] += cellStart[c];
      for (c = 0; c < cells; c++) cellFill[c] = cellStart[c];
      for (i = 0; i < N; i++) sorted[cellFill[cellOf[i]]++] = i;
      var hits = 0;
      for (var cy2 = 0; cy2 < gw; cy2++) {
        for (var cx2 = 0; cx2 < gw; cx2++) {
          var c0 = cy2 * gw + cx2, s0 = cellStart[c0], e0 = cellStart[c0 + 1];
          if (s0 === e0) continue;
          for (var a = s0; a < e0; a++) {
            var ia = sorted[a], b;
            for (b = a + 1; b < e0; b++) hits += pair(ia, sorted[b]);
            // forward neighbours only, so each cell pair is visited once
            for (var n = 0; n < 4; n++) {
              var nx2 = cx2 + (n === 0 ? 1 : n === 1 ? -1 : n === 2 ? 0 : 1), ny2 = cy2 + (n === 0 ? 0 : 1);
              if (nx2 < 0 || nx2 >= gw || ny2 >= gw) continue;
              var c1 = ny2 * gw + nx2;
              for (b = cellStart[c1]; b < cellStart[c1 + 1]; b++) hits += pair(ia, sorted[b]);
            }
          }
        }
      }
      return hits;
    }

    function combat() {
      for (var i = 0; i < N; i++) {
        if (cd[i] > 0) cd[i] -= DT;
        if (kind[i] === 1) {
          if (state[i] === PRE_ATTACK && tgt[i] >= 0 && cd[i] <= 0) {
            var t = tgt[i], dx = x[t] - x[i], dy = y[t] - y[i], ar = ATTACK_R + rad[i] + rad[t];
            if (dx * dx + dy * dy < ar * ar) { hp[t] -= 8; hp[i] -= 3; cd[i] = 0.5; }
          } else if (state[i] !== PRE_ATTACK && hp[i] < 100) { hp[i] += 4 * DT; if (hp[i] > 100) hp[i] = 100; }
        } else if (hp[i] < 100) { hp[i] += 3 * DT; if (hp[i] > 100) hp[i] = 100; }
        if (hp[i] <= 0) respawn(i);
      }
    }

    function doTick() {
      var i;
      for (i = T; i < N; i++) if (((i + tick) % THINK_EVERY) === 0) think(i);
      for (i = 0; i < N; i++) { steer(i); integrate(i); }
      var hits = collide();
      combat();
      tick++;
      return hits;
    }

    function report(now) {
      var elapsed = now - lastReport;
      var entry = { ticks: intTicks, elapsed: elapsed, ms: intMs, worst: intWorst };
      ring.push(entry); while (ring.length > WINDOW) ring.shift();
      var wt = 0, we = 0, wm = 0, ww = 0, k;
      for (k = 0; k < ring.length; k++) { wt += ring[k].ticks; we += ring[k].elapsed; wm += ring[k].ms; if (ring[k].worst > ww) ww = ring[k].worst; }
      var counts = [0, 0, 0, 0];
      for (k = T; k < N; k++) counts[state[k]]++;
      postMessage({
        type: 'stats', id: id, ticks: tick, bodies: N,
        tpsLast: intTicks * 1000 / elapsed,
        tpsWindow: wt * 1000 / we,
        avgMs: tick ? sumMs / tick : 0,
        avgMsWindow: wt ? wm / wt : 0,
        worstMs: worst, worstMsWindow: ww,
        maxLateMs: maxLate, missed: missed,
        collPerTick: tick ? collTotalTicks / tick : 0,
        states: { idle: counts[0], chase: counts[1], flee: counts[2], attack: counts[3] }
      });
      lastReport = now; intTicks = 0; intMs = 0; intWorst = 0;
    }

    function loop() {
      if (!running) return;
      var t0 = performance.now(), late = t0 - next;
      if (late > maxLate) maxLate = late;
      var hits = doTick();
      var t1 = performance.now(), dur = t1 - t0;
      sumMs += dur; if (dur > worst) worst = dur;
      intTicks++; intMs += dur; if (dur > intWorst) intWorst = dur;
      collTotalTicks += hits;
      next += STEP;
      var delay = next - t1;
      if (delay < -STEP * 4) { missed += Math.floor(-delay / STEP); next = t1 + STEP; delay = STEP; }
      if (t1 - lastReport >= 1000) report(t1);
      timer = setTimeout(loop, delay > 0 ? delay : 0);
    }

    function halt() {
      running = false;
      if (timer !== null) { clearTimeout(timer); timer = null; }
    }

    self.onmessage = function (e) {
      var m = e.data;
      if (m && m.type === 'init') {
        halt(); init(m);
        running = true;
        var now = performance.now();
        lastReport = now; next = now + STEP;
        timer = setTimeout(loop, STEP);
      } else if (m && m.type === 'stop') {
        halt();
      }
    };
  }

  // ------------------------------------------------------------------------
  // Main-thread side
  // ------------------------------------------------------------------------
  var WORKERS = 2;
  var DEFAULT_SEED = 0x51ab7a11; // fixed built-in seed; never exposed
  var st = null;      // live run state, null when stopped
  var last = null;    // final snapshot kept after stop()
  var gen = 0;

  function clamp(v, lo, hi, d) {
    v = +v; if (!isFinite(v)) return d;
    return v < lo ? lo : v > hi ? hi : v;
  }

  function snapshot(s) {
    var pw = [], tt = 0, rep = 0, k, w;
    var tpsSum = 0, tpsMin = Infinity, tpsTot = 0, n = 0;
    var wsum = 0, wcnt = 0, wmsum = 0, wmcnt = 0, worst = 0, worstR = 0, late = 0, missed = 0;
    for (k = 0; k < WORKERS; k++) {
      w = s.last[k];
      if (!w) { pw.push({ id: k, ticksPerSecond: null, ticksPerSecondLastSec: null, avgTickMs: null, avgTickMsRecent: null, worstTickMs: null, worstTickMsRecent: null, maxLateMs: null, missedTicks: null, ticks: 0, bodies: s.bodies, collisionsPerTick: null, states: null }); continue; }
      pw.push({ id: k, ticksPerSecond: w.tpsWindow, ticksPerSecondLastSec: w.tpsLast, avgTickMs: w.avgMs, avgTickMsRecent: w.avgMsWindow, worstTickMs: w.worstMs, worstTickMsRecent: w.worstMsWindow, maxLateMs: w.maxLateMs, missedTicks: w.missed, ticks: w.ticks, bodies: w.bodies, collisionsPerTick: w.collPerTick, states: w.states });
      n++; tpsSum += w.tpsWindow; tpsTot += w.tpsWindow; if (w.tpsWindow < tpsMin) tpsMin = w.tpsWindow;
      wsum += w.avgMs * w.ticks; wcnt += w.ticks; wmsum += w.avgMsWindow; wmcnt++;
      if (w.worstMs > worst) worst = w.worstMs; if (w.worstMsWindow > worstR) worstR = w.worstMsWindow;
      if (w.maxLateMs > late) late = w.maxLateMs; missed += w.missed; tt += w.ticks;
    }
    var now = performance.now();
    return {
      running: s.running, uptimeMs: (s.stoppedAt || now) - s.startedAt,
      tickHz: s.opts.tickHz, workerCount: WORKERS, bodiesPerWorker: s.opts.bodies, bodies: s.opts.bodies * WORKERS,
      ticksPerSecond: n ? tpsSum / n : null, ticksPerSecondMin: n ? tpsMin : null, ticksPerSecondTotal: n ? tpsTot : null,
      avgTickMs: wcnt ? wsum / wcnt : null, avgTickMsRecent: wmcnt ? wmsum / wmcnt : null,
      worstTickMs: n ? worst : null, worstTickMsRecent: n ? worstR : null,
      maxLateMs: n ? late : null, missedTicks: n ? missed : null,
      totalTicks: tt, reports: s.reports,
      lastReportAgeMs: s.lastReportAt ? (s.stoppedAt || now) - s.lastReportAt : null,
      error: s.error, perWorker: pw
    };
  }

  function start(options) {
    if (st && st.running) return false;
    options = options || {};
    var opts = {
      bodies: Math.round(clamp(options.bodiesPerWorker, 10, 5000, 300)),
      tickHz: clamp(options.tickHz, 10, 240, 60),
      world: clamp(options.worldSize, 100, 100000, 800),
      windowSec: Math.round(clamp(options.windowSec, 1, 60, 5)),
      seed: (options.seed === undefined || options.seed === null) ? DEFAULT_SEED : ((+options.seed) | 0)
    };
    var s = { running: false, opts: opts, startedAt: performance.now(), stoppedAt: 0, workers: [], url: null,
              last: [null, null], reports: 0, lastReportAt: 0, error: null, onStats: typeof options.onStats === 'function' ? options.onStats : null, gen: ++gen };
    try {
      if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) throw new Error('Web Workers or Blob URLs are not available');
      s.url = URL.createObjectURL(new Blob(['(' + workerMain.toString() + ')();'], { type: 'text/javascript' }));
      for (var k = 0; k < WORKERS; k++) {
        (function (id) {
          var w = new Worker(s.url);
          w.onmessage = function (e) {
            var m = e.data;
            if (s.gen !== gen || !s.running || !m || m.type !== 'stats') return;
            s.last[m.id] = m; s.reports++; s.lastReportAt = performance.now();
            if (s.onStats) { try { s.onStats(snapshot(s)); } catch (_) {} }
          };
          w.onerror = function (ev) { s.error = (ev && ev.message) ? String(ev.message) : 'worker error'; };
          s.workers.push(w);
        })(k);
      }
      s.running = true;
      st = s;
      for (var i = 0; i < WORKERS; i++) {
        s.workers[i].postMessage({ type: 'init', id: i, bodies: opts.bodies, world: opts.world, hz: opts.tickHz, windowSec: opts.windowSec, seed: opts.seed });
      }
      return true;
    } catch (err) {
      s.error = String(err && err.message ? err.message : err);
      for (var j = 0; j < s.workers.length; j++) { try { s.workers[j].terminate(); } catch (_) {} }
      if (s.url) { try { URL.revokeObjectURL(s.url); } catch (_) {} }
      s.workers = []; s.url = null; s.running = false; s.stoppedAt = performance.now();
      st = s; last = snapshot(s);
      return false;
    }
  }

  function stop() {
    if (!st || !st.running) return false;
    var s = st;
    s.running = false; s.stoppedAt = performance.now();
    last = snapshot(s);
    for (var k = 0; k < s.workers.length; k++) {
      var w = s.workers[k];
      try { w.postMessage({ type: 'stop' }); } catch (_) {}
      w.onmessage = null; w.onerror = null;
      try { w.terminate(); } catch (_) {}
    }
    try { URL.revokeObjectURL(s.url); } catch (_) {}
    s.workers = []; s.url = null;
    return true;
  }

  function stats() {
    if (st && st.running) return snapshot(st);
    if (last) return last;
    return { running: false, uptimeMs: 0, tickHz: 60, workerCount: WORKERS, bodiesPerWorker: 0, bodies: 0, ticksPerSecond: null, ticksPerSecondMin: null, ticksPerSecondTotal: null,
             avgTickMs: null, avgTickMsRecent: null, worstTickMs: null, worstTickMsRecent: null, maxLateMs: null, missedTicks: null, totalTicks: 0, reports: 0, lastReportAgeMs: null, error: null, perWorker: [] };
  }

  return { start: start, stop: stop, stats: stats, isRunning: function () { return !!(st && st.running); }, workerCount: WORKERS };
});
