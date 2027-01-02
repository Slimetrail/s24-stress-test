/*
 * S26 Ultra True Ceiling Test — Procedural Game Scenes & Stand-in Art
 * Designed and created by SlimeTrail Productions
 *
 * Portions copied/adapted from game-scene.html (commit 4b75c3d):
 *   - buildSkeleton() [game-scene.html:754-780] (56-bone humanoid skeleton)
 *   - tileNoise(), pattern(), smokeData(), foliageData() [game-scene.html:782-807]
 *   - buildSkinMeshData() [adapted from buildSkinMesh(), game-scene.html:814-831]
 *   - buildRockData() [adapted from buildRock(), game-scene.html:832-842]
 *   - setTRS(), mulInto(), boneEulerCombat() [adapted from game-scene.html:898-935]
 */
(function () {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function norm3(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }
  function cross3(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  // Matrix helper: TRS with non-uniform scale (column-major mat4)
  function makeModel(tx, ty, tz, rx, ry, rz, sx, sy, sz) {
    const ca = Math.cos(rx), sa = Math.sin(rx);
    const cb = Math.cos(ry), sb = Math.sin(ry);
    const cc = Math.cos(rz), sc = Math.sin(rz);
    const m = new Float32Array(16);
    m[0] = (cb * cc) * sx;                  m[1] = (cb * sc) * sx;                  m[2]  = (-sb) * sx;     m[3]  = 0;
    m[4] = (cc * sb * sa - sc * ca) * sy;   m[5] = (sc * sb * sa + cc * ca) * sy;   m[6]  = (cb * sa) * sy; m[7]  = 0;
    m[8] = (cc * sb * ca + sc * sa) * sz;   m[9] = (sc * sb * ca - cc * sa) * sz;   m[10] = (cb * ca) * sz; m[11] = 0;
    m[12] = tx; m[13] = ty; m[14] = tz; m[15] = 1;
    return m;
  }

  // Copied from game-scene.html (4b75c3d) lines 898-902
  function setTRS(o, tx, ty, tz, rx, ry, rz) {
    const ca = Math.cos(rx), sa = Math.sin(rx);
    const cb = Math.cos(ry), sb = Math.sin(ry);
    const cc = Math.cos(rz), sc = Math.sin(rz);
    o[0] = cb * cc; o[1] = cb * sc; o[2] = -sb; o[3] = 0;
    o[4] = cc * sb * sa - sc * ca; o[5] = sc * sb * sa + cc * ca; o[6] = cb * sa; o[7] = 0;
    o[8] = cc * sb * ca + sc * sa; o[9] = sc * sb * ca - cc * sa; o[10] = cb * ca; o[11] = 0;
    o[12] = tx; o[13] = ty; o[14] = tz; o[15] = 1;
  }
  function mulInto(o, oo, a, ao, b, bo) {
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[oo + c * 4 + r] =
          a[ao + r] * b[bo + c * 4] +
          a[ao + 4 + r] * b[bo + c * 4 + 1] +
          a[ao + 8 + r] * b[bo + c * 4 + 2] +
          a[ao + 12 + r] * b[bo + c * 4 + 3];
      }
    }
  }

  // ==========================================================================
  // 56-BONE HUMANOID SKELETON & SKINNED MESH (game-scene.html 4b75c3d:754-780, 814-831)
  // ==========================================================================
  function buildSkeleton() {
    const B = [];
    const add = (name, parent, head, tail, r, seg, rings, role, side, fi) => {
      B.push({ name, parent, head, tail, r, seg, rings, role, side: side || 0, fi: fi || 0 });
      return B.length - 1;
    };
    const root = add('root', -1, [0, 0, 0], null, 0, 0, 0, 'root');
    const hips = add('hips', root, [0, 0.95, 0], [0, 1.05, 0], 0.15, 20, 10, 'hips');
    const s1 = add('spine1', hips, [0, 1.05, 0], [0, 1.18, 0], 0.14, 20, 10, 'spine');
    const s2 = add('spine2', s1, [0, 1.18, 0], [0, 1.32, 0], 0.15, 20, 10, 'spine');
    const ch = add('chest', s2, [0, 1.32, 0], [0, 1.45, 0], 0.16, 20, 10, 'spine');
    const nk = add('neck', ch, [0, 1.45, 0], [0, 1.55, 0], 0.055, 20, 10, 'neck');
    const hd = add('head', nk, [0, 1.55, 0], [0, 1.80, 0], 0.105, 20, 10, 'head');
    add('jaw', hd, [0, 1.59, 0.02], [0, 1.60, 0.10], 0.035, 20, 10, 'jaw');
    add('eye.L', hd, [0.035, 1.67, 0.085], [0.035, 1.67, 0.105], 0.016, 8, 2, 'eye', 1);
    add('eye.R', hd, [-0.035, 1.67, 0.085], [-0.035, 1.67, 0.105], 0.016, 8, 2, 'eye', -1);
    for (const s of [1, -1]) {
      const S = s > 0 ? '.L' : '.R';
      const cl = add('clavicle' + S, ch, [s * 0.03, 1.42, 0], [s * 0.18, 1.43, 0], 0.05, 20, 10, 'clav', s);
      const ua = add('upperarm' + S, cl, [s * 0.19, 1.42, 0], [s * 0.22, 1.14, 0], 0.048, 20, 10, 'upperarm', s);
      const fa = add('forearm' + S, ua, [s * 0.22, 1.14, 0], [s * 0.23, 0.88, 0], 0.04, 20, 10, 'forearm', s);
      const ha = add('hand' + S, fa, [s * 0.23, 0.88, 0], [s * 0.235, 0.80, 0], 0.035, 20, 10, 'hand', s);
      for (let f = 0; f < 5; f++) {
        const z = -0.03 + f * 0.015, x0 = s * (f === 0 ? 0.215 : 0.235), len = f === 0 ? 0.03 : 0.028;
        let par = ha, y = 0.80;
        for (let p = 0; p < 3; p++) {
          const ty = y - len * (1 - p * 0.15);
          par = add('finger' + f + '.' + (p + 1) + S, par, [x0, y, z], [x0, ty, z], 0.009 - p * 0.001, 8, 3, 'finger', s, f);
          y = ty;
        }
      }
      const th = add('thigh' + S, hips, [s * 0.09, 0.95, 0], [s * 0.10, 0.52, 0], 0.075, 20, 10, 'thigh', s);
      const sh = add('shin' + S, th, [s * 0.10, 0.52, 0], [s * 0.10, 0.09, 0], 0.055, 20, 10, 'shin', s);
      const ft = add('foot' + S, sh, [s * 0.10, 0.09, 0], [s * 0.10, 0.04, 0.13], 0.045, 20, 10, 'foot', s);
      add('toe' + S, ft, [s * 0.10, 0.04, 0.13], [s * 0.10, 0.03, 0.20], 0.03, 20, 10, 'toe', s);
    }
    return B;
  }

  const SKEL = buildSkeleton();
  const HAND_R_IDX = SKEL.findIndex((b) => b.name === 'hand.R');
  const HAND_L_IDX = SKEL.findIndex((b) => b.name === 'hand.L');

  function buildSkinMeshData() {
    const P = [], J = [], Wt = [], I = [];
    SKEL.forEach((b, bi) => {
      if (!b.tail) return;
      const h = b.head, t = b.tail;
      const a = [t[0] - h[0], t[1] - h[1], t[2] - h[2]];
      const L = Math.hypot(a[0], a[1], a[2]) || 0.001;
      const d = [a[0] / L, a[1] / L, a[2] / L];
      const u = norm3(Math.abs(d[1]) < 0.9 ? cross3(d, [0, 1, 0]) : cross3(d, [1, 0, 0]));
      const w = cross3(d, u);
      const S = b.seg, R = b.rings, par = b.parent > 0 ? b.parent : bi, base = P.length / 6;
      for (let k = 0; k <= R; k++) {
        const tt = k / R, wp = tt < 0.3 ? 0.5 * (1 - tt / 0.3) : 0, rr = b.r * (1 - 0.12 * tt);
        for (let j = 0; j <= S; j++) {
          const an = (j / S) * Math.PI * 2, ca = Math.cos(an), sa = Math.sin(an);
          const n = [u[0] * ca + w[0] * sa, u[1] * ca + w[1] * sa, u[2] * ca + w[2] * sa];
          P.push(h[0] + a[0] * tt + n[0] * rr, h[1] + a[1] * tt + n[1] * rr, h[2] + a[2] * tt + n[2] * rr, n[0], n[1], n[2]);
          J.push(bi, par, 0, 0);
          Wt.push(1 - wp, wp, 0, 0);
        }
      }
      for (let k = 0; k < R; k++) {
        for (let j = 0; j < S; j++) {
          const a0 = base + k * (S + 1) + j, b0 = a0 + S + 1;
          I.push(a0, a0 + 1, b0, a0 + 1, b0 + 1, b0);
        }
      }
      const c0 = P.length / 6;
      P.push(h[0] - d[0] * b.r * 0.5, h[1] - d[1] * b.r * 0.5, h[2] - d[2] * b.r * 0.5, -d[0], -d[1], -d[2]);
      J.push(bi, par, 0, 0); Wt.push(0.5, 0.5, 0, 0);
      const c1 = P.length / 6;
      P.push(t[0] + d[0] * b.r * 0.4, t[1] + d[1] * b.r * 0.4, t[2] + d[2] * b.r * 0.4, d[0], d[1], d[2]);
      J.push(bi, bi, 0, 0); Wt.push(1, 0, 0, 0);
      const last = base + R * (S + 1);
      for (let j = 0; j < S; j++) {
        I.push(c0, base + j + 1, base + j);
        I.push(c1, last + j, last + j + 1);
      }
    });
    return {
      posNorm: new Float32Array(P),
      joints: new Uint8Array(J),
      weights: new Float32Array(Wt),
      indices: new Uint16Array(I),
      tris: I.length / 3
    };
  }

  // Combat pose & animation (adapted from boneEuler() in game-scene.html:904-916)
  const EUL = [0, 0, 0];
  function boneEulerCombat(b, style, t, phase) {
    const s = b.side;
    const cyc = Math.sin(t * 2.6 + phase);
    const strike = Math.sin(t * 3.8 + phase);
    let x = 0, y = 0, z = 0;
    if (style === 'slash') {
      // Dynamic sword lunge & overhead/diagonal slash
      switch (b.role) {
        case 'hips': x = 0.14; y = 0.35 * strike; break;
        case 'spine': x = 0.10; y = 0.18 * strike; break;
        case 'head': y = -0.25 * strike; x = -0.10; break;
        case 'upperarm':
          if (s < 0) { x = -1.35 + 0.95 * strike; z = -0.45 - 0.25 * strike; }
          else { x = -0.55 - 0.25 * strike; z = 0.45; }
          break;
        case 'forearm': x = s < 0 ? (-0.75 + 0.45 * strike) : -0.95; break;
        case 'thigh': x = s > 0 ? -0.52 : 0.38; break;
        case 'shin': x = s > 0 ? 0.45 : 0.32; break;
        case 'foot': x = -0.15; break;
        case 'finger': x = -0.85; break;
      }
    } else if (style === 'cast') {
      // Raised arms channeling arcane energy toward the central spell
      const pulse = Math.sin(t * 4.2 + phase);
      switch (b.role) {
        case 'hips': x = -0.05; y = 0.08 * cyc; break;
        case 'spine': x = -0.06; break;
        case 'head': x = -0.14 + 0.06 * pulse; break;
        case 'clav': z = s * 0.18; break;
        case 'upperarm': x = -1.45 - 0.18 * pulse; z = s * (0.35 + 0.12 * pulse); break;
        case 'forearm': x = -0.45 - 0.20 * pulse; y = -s * 0.35; break;
        case 'hand': x = 0.35 * pulse; break;
        case 'thigh': x = s > 0 ? -0.22 : 0.26; break;
        case 'shin': x = 0.22; break;
        case 'finger': x = -0.25 + 0.25 * Math.sin(t * 6.0 + b.fi); break;
      }
    } else {
      // Braced vanguard guard / shield-and-spear combat stance
      switch (b.role) {
        case 'hips': x = 0.18; y = -0.30 + 0.12 * cyc; break;
        case 'spine': x = 0.08; y = 0.10 * cyc; break;
        case 'head': y = 0.22; x = -0.12; break;
        case 'upperarm':
          if (s > 0) { x = -0.95 + 0.15 * cyc; z = 0.25; } // shield arm raised
          else { x = -0.75 + 0.55 * strike; z = -0.30; }     // weapon arm thrusting
          break;
        case 'forearm': x = s > 0 ? -1.10 : (-0.65 + 0.35 * strike); break;
        case 'thigh': x = s > 0 ? -0.58 : 0.42; break;
        case 'shin': x = s > 0 ? 0.55 : 0.36; break;
        case 'finger': x = -0.9; break;
      }
    }
    EUL[0] = x; EUL[1] = y; EUL[2] = z;
    return EUL;
  }

  function animateCombatChars(chars, tSec, outBones, worldBuf, locBuf) {
    const NB = SKEL.length;
    const handWorlds = [];
    for (let c = 0; c < chars.length; c++) {
      const ch = chars[c];
      const bob = 0.03 * Math.abs(Math.sin(tSec * 2.6 + ch.phase));
      const step = 0.14 * Math.sin(tSec * 1.4 + ch.phase);
      const wx = ch.x + Math.sin(ch.yaw) * step;
      const wz = ch.z + Math.cos(ch.yaw) * step;
      for (let b = 0; b < NB; b++) {
        const bn = SKEL[b];
        if (b === 0) {
          setTRS(locBuf, wx, ch.y + bob - 0.03, wz, 0, ch.yaw, 0);
          worldBuf.set(locBuf, 0);
        } else {
          const P = SKEL[bn.parent];
          const e = boneEulerCombat(bn, ch.style, tSec, ch.phase);
          setTRS(locBuf, bn.head[0] - P.head[0], bn.head[1] - P.head[1], bn.head[2] - P.head[2], e[0], e[1], e[2]);
          mulInto(worldBuf, b * 16, worldBuf, bn.parent * 16, locBuf, 0);
        }
        const o = (c * NB + b) * 16, w = b * 16, h = bn.head;
        for (let k = 0; k < 12; k++) outBones[o + k] = worldBuf[w + k];
        outBones[o + 12] = worldBuf[w + 12] - (worldBuf[w] * h[0] + worldBuf[w + 4] * h[1] + worldBuf[w + 8] * h[2]);
        outBones[o + 13] = worldBuf[w + 13] - (worldBuf[w + 1] * h[0] + worldBuf[w + 5] * h[1] + worldBuf[w + 9] * h[2]);
        outBones[o + 14] = worldBuf[w + 14] - (worldBuf[w + 2] * h[0] + worldBuf[w + 6] * h[1] + worldBuf[w + 10] * h[2]);
        outBones[o + 15] = 1;
      }
      const rOff = HAND_R_IDX * 16, lOff = HAND_L_IDX * 16;
      handWorlds.push({
        r: new Float32Array(worldBuf.subarray(rOff, rOff + 16)),
        l: new Float32Array(worldBuf.subarray(lOff, lOff + 16)),
        x: wx, z: wz
      });
    }
    return handWorlds;
  }

  // ==========================================================================
  // PROCEDURAL TEXTURES (from game-scene.html 4b75c3d:782-807 + scene textures)
  // ==========================================================================
  function tileNoise(N, cells, seed) {
    const rnd = mulberry32(seed);
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    const out = new Float32Array(N * N), sc = cells / N;
    for (let y = 0; y < N; y++) {
      const fy = y * sc, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
      const y0 = (iy % cells) * cells, y1 = ((iy + 1) % cells) * cells;
      for (let x = 0; x < N; x++) {
        const fx = x * sc, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
        const x0 = ix % cells, x1 = (ix + 1) % cells;
        const a = g[y0 + x0], b = g[y0 + x1], c = g[y1 + x0], d = g[y1 + x1];
        const top = a + (b - a) * sx;
        out[y * N + x] = top + ((c + (d - c) * sx) - top) * sy;
      }
    }
    return out;
  }

  // Adapted from pattern() in game-scene.html:788-799; stores height in albedo alpha for POM
  function stonePattern(N) {
    const h = new Float32Array(N * N);
    let amp = 1, tot = 0;
    for (let o = 0, cells = 8; o < 4 && cells <= N; o++, cells *= 2) {
      const n = tileNoise(N, cells, 1000 + N + o);
      for (let i = 0; i < h.length; i++) h[i] += n[i] * amp;
      tot += amp; amp *= 0.5;
    }
    const bw = N / 8, col = new Uint8Array(N * N * 4), nrm = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) {
      const row = Math.floor(y / bw), my = Math.min(y % bw, bw - (y % bw));
      for (let x = 0; x < N; x++) {
        const i = y * N + x, bx = (x + (row % 2) * bw / 2) % N;
        const mx = Math.min(bx % bw, bw - (bx % bw));
        const m = Math.min(mx, my) / (bw * 0.08), mort = m < 1 ? 1 - m : 0;
        const raw = h[i] / tot;
        const v = Math.max(0, Math.min(1, raw * (1 - 0.65 * mort) - 0.22 * mort + 0.12));
        h[i] = v;
        const o = i * 4;
        col[o]     = Math.max(0, Math.min(255, Math.round(62 + 148 * v)));
        col[o + 1] = Math.max(0, Math.min(255, Math.round(56 + 132 * v)));
        col[o + 2] = Math.max(0, Math.min(255, Math.round(48 + 112 * v)));
        col[o + 3] = Math.max(0, Math.min(255, Math.round(v * 255))); // height for POM
      }
    }
    const k = N * 0.045;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = y * N + x;
        const dx = (h[y * N + ((x + 1) % N)] - h[y * N + ((x + N - 1) % N)]) * k;
        const dy = (h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x]) * k;
        const l = Math.hypot(dx, dy, 1), o = i * 4;
        nrm[o]     = Math.round((-dx / l * 0.5 + 0.5) * 255);
        nrm[o + 1] = Math.round((-dy / l * 0.5 + 0.5) * 255);
        nrm[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
        nrm[o + 3] = 255;
      }
    }
    return { col, nrm };
  }

  // Copied from game-scene.html:800-807
  function smokeData(N) {
    const a = tileNoise(N, 8, 77), b = tileNoise(N, 32, 78), d = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const v = Math.max(0, Math.min(1, (a[i] * 0.7 + b[i] * 0.3 - 0.3) * 1.8));
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255;
      d[i * 4 + 3] = Math.round(v * 255);
    }
    return d;
  }

  function foliageData(N) {
    const d = new Uint8Array(N * N * 4), rnd = mulberry32(55);
    for (let k = 0; k < 95; k++) {
      const cx = rnd() * N, cy = N * 0.08 + rnd() * N * 0.84;
      const rx = N * (0.045 + rnd() * 0.055), ry = rx * (0.42 + rnd() * 0.32);
      const an = rnd() * Math.PI, ca = Math.cos(an), sa = Math.sin(an), g = 0.35 + rnd() * 0.5;
      for (let y = Math.max(0, Math.floor(cy - rx)); y < Math.min(N, Math.ceil(cy + rx)); y++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(N, Math.ceil(cx + rx)); x++) {
          const px = x - cx, py = y - cy;
          const u = (px * ca + py * sa) / rx, v = (-px * sa + py * ca) / ry;
          if (u * u + v * v > 1) continue;
          const vein = 0.85 + 0.15 * Math.cos(v * 10);
          const o = (y * N + x) * 4;
          d[o]     = Math.round((24 + 48 * g) * vein);
          d[o + 1] = Math.round((68 + 122 * g) * vein);
          d[o + 2] = Math.round((22 + 34 * g) * vein);
          d[o + 3] = 255;
        }
      }
    }
    return d;
  }

  // Leaded stained-glass texture for Scene A corridor windows/dividers
  function stainedGlassData(N) {
    const d = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) {
      const v = y / N;
      for (let x = 0; x < N; x++) {
        const u = x / N;
        const gx = Math.abs(((u * 4) % 1) - 0.5);
        const gy = Math.abs(((v * 6) % 1) - 0.5);
        const lead = (gx > 0.45 || gy > 0.45 || u < 0.05 || u > 0.95 || v < 0.04 || v > 0.96);
        const o = (y * N + x) * 4;
        if (lead) {
          d[o] = 22; d[o + 1] = 20; d[o + 2] = 24; d[o + 3] = 240;
        } else {
          const cell = (Math.floor(u * 4) + Math.floor(v * 6)) % 3;
          const dist = Math.hypot(u - 0.5, v - 0.42);
          const rosette = dist < 0.22;
          if (rosette) {
            d[o] = 245; d[o + 1] = 175; d[o + 2] = 68; d[o + 3] = 165;
          } else if (cell === 0) {
            d[o] = 70; d[o + 1] = 135; d[o + 2] = 210; d[o + 3] = 140;
          } else if (cell === 1) {
            d[o] = 215; d[o + 1] = 128; d[o + 2] = 55; d[o + 3] = 145;
          } else {
            d[o] = 68; d[o + 1] = 165; d[o + 2] = 142; d[o + 3] = 135;
          }
        }
      }
    }
    return d;
  }

  // ==========================================================================
  // PROCEDURAL GEOMETRY BUILDERS (pos3, norm3, uv2 -> 8 floats/vert)
  // ==========================================================================
  function buildBoxMesh(sx, sy, sz, segX, segY, segZ, uvScale) {
    const V = [], I = [];
    const us = uvScale || 1;
    function face(o, u, v, n, nu, nv, uLen, vLen) {
      const base = V.length / 8;
      for (let j = 0; j <= nv; j++) {
        const fv = j / nv;
        for (let i = 0; i <= nu; i++) {
          const fu = i / nu;
          const px = o[0] + u[0] * fu + v[0] * fv;
          const py = o[1] + u[1] * fu + v[1] * fv;
          const pz = o[2] + u[2] * fu + v[2] * fv;
          V.push(px, py, pz, n[0], n[1], n[2], fu * uLen * us, fv * vLen * us);
        }
      }
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const a = base + j * (nu + 1) + i, b = a + nu + 1;
          I.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    }
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    face([-hx, -hy,  hz], [ sx, 0, 0], [0,  sy, 0], [ 0,  0,  1], segX, segY, sx, sy);
    face([ hx, -hy, -hz], [-sx, 0, 0], [0,  sy, 0], [ 0,  0, -1], segX, segY, sx, sy);
    face([ hx, -hy,  hz], [0, 0, -sz], [0,  sy, 0], [ 1,  0,  0], segZ, segY, sz, sy);
    face([-hx, -hy, -hz], [0, 0,  sz], [0,  sy, 0], [-1,  0,  0], segZ, segY, sz, sy);
    face([-hx,  hy,  hz], [ sx, 0, 0], [0, 0, -sz], [ 0,  1,  0], segX, segZ, sx, sz);
    face([-hx, -hy, -hz], [ sx, 0, 0], [0, 0,  sz], [ 0, -1,  0], segX, segZ, sx, sz);
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildCylinderMesh(rBot, rTop, h, segU, segV, fluted) {
    const V = [], I = [];
    const hy = h / 2;
    for (let j = 0; j <= segV; j++) {
      const fv = j / segV;
      const y = -hy + h * fv;
      const r0 = rBot + (rTop - rBot) * fv;
      for (let i = 0; i <= segU; i++) {
        const fu = i / segU, an = fu * Math.PI * 2;
        const flute = fluted ? (1 - 0.055 * Math.abs(Math.sin(an * 6))) : 1;
        const r = r0 * flute;
        const ca = Math.cos(an), sa = Math.sin(an);
        V.push(ca * r, y, sa * r, ca, 0, sa, fu * 2, fv * h * 0.5);
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = j * (segU + 1) + i, b = a + segU + 1;
        I.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    // Top and bottom caps
    const topC = V.length / 8;
    V.push(0, hy, 0, 0, 1, 0, 0.5, 0.5);
    const botC = V.length / 8;
    V.push(0, -hy, 0, 0, -1, 0, 0.5, 0.5);
    const topRing = segV * (segU + 1);
    for (let i = 0; i < segU; i++) {
      I.push(topC, topRing + i + 1, topRing + i);
      I.push(botC, i, i + 1);
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildArchMesh(span, rise, thick, depth, segs) {
    // Semicircular stone arch centered at x=0, springing at y=0, apex at y=rise
    const V = [], I = [];
    const rxIn = span * 0.5, rxOut = rxIn + thick;
    const ryIn = rise, ryOut = rise + thick;
    const hz = depth * 0.5;
    for (let i = 0; i <= segs; i++) {
      const f = i / segs, an = Math.PI * (1 - f);
      const ca = Math.cos(an), sa = Math.sin(an);
      const pts = [
        [ca * rxIn,  sa * ryIn,  hz, -ca, -sa, 0],
        [ca * rxOut, sa * ryOut, hz,  ca,  sa, 0],
        [ca * rxOut, sa * ryOut, -hz, ca,  sa, 0],
        [ca * rxIn,  sa * ryIn,  -hz, -ca, -sa, 0]
      ];
      for (let k = 0; k < 4; k++) {
        const p = pts[k];
        V.push(p[0], p[1], p[2], p[3], p[4], p[5], f * 4, k * 0.5);
      }
    }
    for (let i = 0; i < segs; i++) {
      const b0 = i * 4, b1 = (i + 1) * 4;
      for (let k = 0; k < 4; k++) {
        const kn = (k + 1) % 4;
        I.push(b0 + k, b1 + k, b0 + kn, b0 + kn, b1 + k, b1 + kn);
      }
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildTorusMesh(R, r, segU, segV) {
    const V = [], I = [];
    for (let i = 0; i <= segU; i++) {
      const u = i / segU, th = u * Math.PI * 2, ct = Math.cos(th), st = Math.sin(th);
      for (let j = 0; j <= segV; j++) {
        const v = j / segV, ph = v * Math.PI * 2, cp = Math.cos(ph), sp = Math.sin(ph);
        const rr = R + r * cp;
        V.push(rr * ct, r * sp, rr * st, cp * ct, sp, cp * st, u * 4, v * 2);
      }
    }
    for (let i = 0; i < segU; i++) {
      for (let j = 0; j < segV; j++) {
        const a = i * (segV + 1) + j, b = a + segV + 1;
        I.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildQuadMesh(w, h) {
    const hw = (w || 1) * 0.5, hh = (h || 1) * 0.5;
    const V = new Float32Array([
      -hw, -hh, 0,  0, 0, 1,  0, 0,
       hw, -hh, 0,  0, 0, 1,  1, 0,
       hw,  hh, 0,  0, 0, 1,  1, 1,
      -hw,  hh, 0,  0, 0, 1,  0, 1
    ]);
    const I = new Uint16Array([0, 1, 2, 0, 2, 3]);
    return { verts: V, indices: I, tris: 2 };
  }

  function buildFoliageClusterMesh(seed, cards) {
    const rnd = mulberry32(seed);
    const V = [], I = [];
    for (let c = 0; c < cards; c++) {
      const ang = (c / cards) * Math.PI + (rnd() - 0.5) * 0.35;
      const tilt = (rnd() - 0.5) * 0.5;
      const ox = (rnd() - 0.5) * 0.7;
      const oy = (rnd() - 0.2) * 0.7;
      const oz = (rnd() - 0.5) * 0.7;
      const s = 0.55 + rnd() * 0.45;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rx = ca * s, rz = sa * s;
      const nx = -sa, ny = 0.45 + tilt, nz = ca;
      const n = norm3([nx, ny, nz]);
      const base = V.length / 8;
      V.push(ox - rx, oy - s * 0.5, oz - rz, n[0], n[1], n[2], 0, 0);
      V.push(ox + rx, oy - s * 0.5, oz + rz, n[0], n[1], n[2], 1, 0);
      V.push(ox + rx, oy + s * 0.9, oz + rz, n[0], n[1], n[2], 1, 1);
      V.push(ox - rx, oy + s * 0.9, oz - rz, n[0], n[1], n[2], 0, 1);
      I.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  // Adapted from buildRock() in game-scene.html (4b75c3d) lines 832-842
  function buildRockData(lat, lon, seed) {
    const V = [], I = [], rnd = mulberry32(seed || 31), bump = [];
    for (let k = 0; k < 6; k++) bump.push([norm3([rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1]), 0.10 + rnd() * 0.12]);
    for (let i = 0; i <= lat; i++) {
      const th = i * Math.PI / lat, st = Math.sin(th), ct = Math.cos(th);
      for (let j = 0; j <= lon; j++) {
        const ph = j * 2 * Math.PI / lon, n = [st * Math.cos(ph), ct, st * Math.sin(ph)];
        let r = 1;
        for (const [bd, a] of bump) r += a * Math.pow(Math.max(0, n[0] * bd[0] + n[1] * bd[1] + n[2] * bd[2]), 3);
        if (n[1] < -0.3) r *= 0.85;
        V.push(n[0] * r, n[1] * r, n[2] * r, n[0], n[1], n[2], (j / lon) * 2, i / lat);
      }
    }
    for (let i = 0; i < lat; i++) {
      for (let j = 0; j < lon; j++) {
        const a = i * (lon + 1) + j, b = a + lon + 1;
        I.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildMountainMesh(seed, rBase, height, segU, segV) {
    const rnd = mulberry32(seed);
    const V = [], I = [];
    const ridges = [];
    for (let k = 0; k < 5; k++) ridges.push([rnd() * Math.PI * 2, 0.18 + rnd() * 0.22]);
    for (let j = 0; j <= segV; j++) {
      const fv = j / segV;
      const y = fv * height;
      const taper = Math.pow(1 - fv, 0.88);
      for (let i = 0; i <= segU; i++) {
        const fu = i / segU, an = fu * Math.PI * 2;
        let mod = 1.0;
        for (const [ra, amp] of ridges) mod += amp * Math.cos((an - ra) * 2.0 + fv * 2.5);
        const r = Math.max(0.02, rBase * taper * mod);
        const ca = Math.cos(an), sa = Math.sin(an);
        const n = norm3([ca * height, rBase * 0.6, sa * height]);
        V.push(ca * r, y, sa * r, n[0], n[1], n[2], fu * 4, fv * 4);
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = j * (segU + 1) + i, b = a + segU + 1;
        I.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildSkyDomeMesh(radius, segU, segV) {
    const V = [], I = [];
    for (let j = 0; j <= segV; j++) {
      const fv = j / segV, phi = fv * Math.PI * 0.62; // down slightly below horizon
      const sp = Math.sin(phi), cp = Math.cos(phi);
      for (let i = 0; i <= segU; i++) {
        const fu = i / segU, th = fu * Math.PI * 2;
        const x = sp * Math.cos(th), y = cp, z = sp * Math.sin(th);
        V.push(x * radius, y * radius, z * radius, -x, -y, -z, fu, fv);
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = j * (segU + 1) + i, b = a + segU + 1;
        I.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  function buildGridPlaneMesh(w, d, segX, segZ, heightFn, uvScale) {
    const V = [], I = [];
    const us = uvScale || 0.25;
    const hw = w * 0.5, hd = d * 0.5;
    for (let j = 0; j <= segZ; j++) {
      const fz = j / segZ, z = -hd + d * fz;
      for (let i = 0; i <= segX; i++) {
        const fx = i / segX, x = -hw + w * fx;
        const y = heightFn ? heightFn(x, z) : 0;
        let nx = 0, ny = 1, nz = 0;
        if (heightFn) {
          const e = 0.5;
          const dx = (heightFn(x + e, z) - heightFn(x - e, z)) / (2 * e);
          const dz = (heightFn(x, z + e) - heightFn(x, z - e)) / (2 * e);
          const nn = norm3([-dx, 1, -dz]);
          nx = nn[0]; ny = nn[1]; nz = nn[2];
        }
        V.push(x, y, z, nx, ny, nz, x * us, z * us);
      }
    }
    for (let j = 0; j < segZ; j++) {
      for (let i = 0; i < segX; i++) {
        const a = j * (segX + 1) + i, b = a + segX + 1;
        I.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  // Exact-remainder stone strip mesh (up to 4096 tris; any prefix k tris is a clean contiguous strip)
  function buildStripMesh(maxTris) {
    const cols = Math.ceil(maxTris / 2);
    const V = [], I = [];
    for (let i = 0; i <= cols; i++) {
      const f = i / cols;
      V.push(-0.5 + f, 0, -0.5, 0, 1, 0, f, 0);
      V.push(-0.5 + f, 0,  0.5, 0, 1, 0, f, 1);
    }
    for (let i = 0; i < cols; i++) {
      const a = i * 2;
      I.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
    return { verts: new Float32Array(V), indices: new Uint16Array(I), tris: I.length / 3 };
  }

  // ==========================================================================
  // SCENE B TERRAIN HEIGHTFIELD
  // ==========================================================================
  function terrainHeightB(x, z) {
    // Central valley lake basin around (-4, 2), watchtower promontory at (3.5, -7), rolling hills around
    const lakeD = Math.hypot((x + 4.5) * 0.85, (z - 2.0) * 0.95);
    const lake = -2.2 * Math.exp(-(lakeD * lakeD) / 145.0);
    const promD = Math.hypot(x - 3.5, z + 7.5);
    const prom = 3.8 * Math.exp(-(promD * promD) / 48.0);
    const rad = Math.hypot(x, z);
    const rim = Math.max(0, (rad - 24) * 0.14);
    const rolling =
      1.35 * Math.sin(x * 0.085) * Math.cos(z * 0.075) +
      0.65 * Math.sin(x * 0.19 + z * 0.14) +
      0.28 * Math.cos(x * 0.35 - z * 0.31);
    return 0.75 + lake + prom + rim + rolling;
  }

  // ==========================================================================
  // SCENE LAYOUT BUILDERS (Exact seeds: A 0xA5A5, B 0xB0B0, C 0xC3C3)
  // ==========================================================================
  function buildSceneA(seed) {
    const rng = mulberry32(seed);
    const hero = [];
    const blended = [];
    const detail = [];
    const torches = [];
    const lights = new Float32Array(512 * 2 * 4);

    // Corridor dimensions: x in [-3.4, +3.4], y in [0, 5.4], z in [-32, +24] (14 bays x 4m)
    const bays = 14, bayLen = 4.0, zStart = 22.0;
    for (let i = 0; i < bays; i++) {
      const zc = zStart - i * bayLen;
      // Floor slab (POM masonry)
      hero.push({ mesh: 'wallSlab', mat: 0, model: makeModel(0, -0.15, zc, 0, 0, 0, 7.2, 0.3, bayLen + 0.05), color: [0.58, 0.53, 0.48, 1], uv: [1.2, 1.0, 0, i], shadow: false });
      // Ceiling slab
      hero.push({ mesh: 'wallSlab', mat: 0, model: makeModel(0, 5.55, zc, 0, 0, 0, 7.2, 0.3, bayLen + 0.05), color: [0.42, 0.38, 0.35, 1], uv: [1.2, 1.0, 0, i], shadow: false });
      // Left & right POM stone walls
      hero.push({ mesh: 'wallSlab', mat: 0, model: makeModel(-3.55, 2.7, zc, 0, 0, 0, 0.35, 5.6, bayLen + 0.05), color: [0.64, 0.57, 0.50, 1], uv: [1.0, 1.4, i, 0], shadow: true });
      hero.push({ mesh: 'wallSlab', mat: 0, model: makeModel( 3.55, 2.7, zc, 0, 0, 0, 0.35, 5.6, bayLen + 0.05), color: [0.64, 0.57, 0.50, 1], uv: [1.0, 1.4, i, 0], shadow: true });

      // Left & right fluted stone pillars + plinths + capitals
      for (const s of [-1, 1]) {
        const px = s * 2.95;
        hero.push({ mesh: 'pillar', mat: 0, model: makeModel(px, 2.55, zc, 0, 0, 0, 0.34, 4.7, 0.34), color: [0.68, 0.62, 0.54, 1], uv: [1, 1, 0, 0], shadow: true });
        hero.push({ mesh: 'stoneBlock', mat: 0, model: makeModel(px, 0.25, zc, 0, 0, 0, 0.92, 0.5, 0.92), color: [0.55, 0.50, 0.45, 1], uv: [1, 1, 0, 0], shadow: true });
        hero.push({ mesh: 'stoneBlock', mat: 0, model: makeModel(px, 4.85, zc, 0, 0, 0, 0.96, 0.42, 0.96), color: [0.60, 0.54, 0.47, 1], uv: [1, 1, 0, 0], shadow: true });

        // Torch sconce on every bay pillar (facing inward)
        const tx = s * 2.48, ty = 2.38;
        hero.push({ mesh: 'stoneBlock', mat: 0, model: makeModel(s * 2.68, ty - 0.22, zc, 0, 0, s * 0.45, 0.42, 0.08, 0.08), color: [0.22, 0.20, 0.19, 1], uv: [1, 1, 0, 0], shadow: true });
        hero.push({ mesh: 'torchBowl', mat: 0, model: makeModel(tx, ty, zc, 0, 0, 0, 0.16, 0.38, 0.16), color: [0.26, 0.22, 0.18, 1], uv: [1, 1, 0, 0], shadow: false });
        // Emissive torch flame core
        hero.push({ mesh: 'flameCore', mat: 4, model: makeModel(tx, ty + 0.30, zc, 0, 0, 0, 0.11, 0.26, 0.11), color: [1.45, 0.78, 0.22, 1], uv: [1, 1, 0, 0], shadow: false });
        torches.push({ x: tx, y: ty + 0.28, z: zc, phase: rng() * Math.PI * 2 });
      }

      // Overhead stone arch spanning the corridor
      hero.push({ mesh: 'arch', mat: 0, model: makeModel(0, 3.35, zc, 0, 0, 0, 1.0, 1.0, 1.0), color: [0.62, 0.56, 0.49, 1], uv: [1, 1, 0, 0], shadow: true });

      // Translucent leaded stained-glass side lancet windows / transverse glass screens
      if (i % 2 === 1) {
        blended.push({ mesh: 'quad', mat: 3, model: makeModel(-3.32, 2.75, zc - 2.0, 0, Math.PI / 2, 0, 1.5, 2.7, 1), color: [1.0, 0.96, 0.90, 0.72], uv: [1, 1, 0, 0], z: zc - 2.0 });
        blended.push({ mesh: 'quad', mat: 3, model: makeModel( 3.32, 2.75, zc - 2.0, 0, -Math.PI / 2, 0, 1.5, 2.7, 1), color: [1.0, 0.96, 0.90, 0.72], uv: [1, 1, 0, 0], z: zc - 2.0 });
      }
    }

    // Far end sanctuary stained-glass rose/lancet window & translucent glass arch partition mid-corridor
    hero.push({ mesh: 'wallSlab', mat: 0, model: makeModel(0, 2.7, zStart - bays * bayLen + 1.5, 0, 0, 0, 7.2, 5.6, 0.4), color: [0.45, 0.40, 0.36, 1], uv: [1.5, 1.5, 0, 0], shadow: false });
    blended.push({ mesh: 'quad', mat: 3, model: makeModel(0, 2.8, zStart - bays * bayLen + 1.8, 0, 0, 0, 3.2, 3.8, 1), color: [1.15, 1.05, 0.95, 0.85], uv: [1, 1, 0, 0], z: zStart - bays * bayLen + 1.8 });
    // Mid-corridor translucent glass archway pane (visible right in the t=0 frame!)
    // Framed gothic side-bay stained glass panels (no mid-hall floating panes)
    blended.push({ mesh: 'quad', mat: 3, model: makeModel(-3.30, 2.75, 4.0, 0, Math.PI / 2, 0, 1.8, 3.1, 1), color: [0.95, 0.98, 1.05, 0.85], uv: [1, 1, 0, 0], z: 4.0 });
    blended.push({ mesh: 'quad', mat: 3, model: makeModel( 3.30, 2.75, -4.0, 0, -Math.PI / 2, 0, 1.8, 3.1, 1), color: [1.05, 0.92, 0.82, 0.85], uv: [1, 1, 0, 0], z: -4.0 });

    // Detail stone masonry, floor flagstones, cornice corbels, wall reliefs, rubble along corridor
    for (let i = 0; i < 1500; i++) {
      const side = (i & 1) ? 1 : -1;
      const z = zStart - rng() * (bays * bayLen - 2);
      const kind = i % 4;
      let model, color;
      if (kind === 0) {
        // Raised floor flagstone / rubble near wall base
        const x = side * (1.7 + rng() * 1.4);
        const sc = 0.14 + rng() * 0.22;
        model = makeModel(x, sc * 0.45, z, rng() * 0.3, rng() * 6.28, rng() * 0.2, sc * 1.3, sc * 0.55, sc);
        color = [0.50 + rng() * 0.14, 0.46 + rng() * 0.12, 0.41 + rng() * 0.10, 1];
      } else if (kind === 1) {
        // Wall stone relief / bracket
        const x = side * 3.32;
        const y = 0.8 + rng() * 3.8;
        model = makeModel(x, y, z, 0, 0, 0, 0.16, 0.24 + rng() * 0.25, 0.35 + rng() * 0.3);
        color = [0.56 + rng() * 0.12, 0.50 + rng() * 0.10, 0.44 + rng() * 0.09, 1];
      } else if (kind === 2) {
        // Floor-edge masonry debris along corridor wall base
        const x = side * (2.65 + rng() * 0.55);
        model = makeModel(x, 0.07, z, 0, rng() * 6.28, 0, 0.24 + rng() * 0.18, 0.10 + rng() * 0.08, 0.24 + rng() * 0.18);
        color = [0.46 + rng() * 0.10, 0.42 + rng() * 0.09, 0.38 + rng() * 0.08, 1];
      } else {
        // Carved stone pedestal / urn rock along side aisle
        const x = side * (2.2 + rng() * 0.8);
        const sc = 0.12 + rng() * 0.18;
        model = makeModel(x, sc * 0.7, z, 0, rng() * 6.28, 0, sc, sc * 1.1, sc);
        color = [0.54 + rng() * 0.12, 0.49 + rng() * 0.11, 0.43 + rng() * 0.09, 1];
      }
      detail.push({ mat: 0, model, color, uv: [1, 1, 0, 0] });
    }

    // 512 warm flickering torch lights (first 28 on exact sconces, rest distributed along corridor)
    for (let i = 0; i < 512; i++) {
      const p = i * 4, c = (512 + i) * 4;
      const t = torches[i % torches.length];
      const jitter = i < torches.length ? 0 : (rng() - 0.5) * 1.6;
      lights[p]     = t.x + (i < torches.length ? 0 : (rng() - 0.5) * 0.5);
      lights[p + 1] = t.y + 0.12;
      lights[p + 2] = t.z + jitter;
      lights[p + 3] = 9.5;
      lights[c]     = 1.0;
      lights[c + 1] = 0.56 + rng() * 0.18;
      lights[c + 2] = 0.18 + rng() * 0.06;
      lights[c + 3] = i < torches.length ? 1.85 : 0.45;
    }

    return { hero, blended, detail, torches, lights };
  }

  function buildSceneB(seed) {
    const rng = mulberry32(seed);
    const hero = [];
    const blended = [];
    const detail = [];
    const lights = new Float32Array(512 * 2 * 4);

    // Sky dome with horizon & sun
    hero.push({ mesh: 'skyDome', mat: 7, model: makeModel(0, -4, 0, 0, 0, 0, 1, 1, 1), color: [0.45, 0.62, 0.78, 1], uv: [1, 1, 0, 0], shadow: false, noDepthWrite: true });

    // 8x8 terrain chunk descriptors (real distance-based LOD0 / LOD1 / LOD2!)
    const terrainChunks = [];
    const chunkSize = 18.0;
    for (let gz = -4; gz < 4; gz++) {
      for (let gx = -4; gx < 4; gx++) {
        const cx = (gx + 0.5) * chunkSize;
        const cz = (gz + 0.5) * chunkSize;
        terrainChunks.push({ gx, gz, cx, cz, size: chunkSize });
      }
    }

    // Distant horizon mountain ring (14 peaks at radius 66..90)
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const dist = 66 + rng() * 22;
      const mx = Math.cos(ang) * dist, mz = Math.sin(ang) * dist;
      const sx = 1.1 + rng() * 0.8, sy = 0.9 + rng() * 0.85;
      hero.push({
        mesh: i % 2 === 0 ? 'mountainA' : 'mountainB',
        mat: 5,
        model: makeModel(mx, -2.0, mz, 0, rng() * 6.28, 0, sx, sy, sx),
        color: [0.40 + rng() * 0.08, 0.46 + rng() * 0.08, 0.50 + rng() * 0.08, 1],
        uv: [1, 1, 0, 0],
        shadow: false
      });
    }

    // Landmark: Ruined stone watchtower on promontory at (3.5, y, -7.5)
    const tx = 3.5, tz = -7.5, ty = terrainHeightB(tx, tz) - 0.4;
    hero.push({ mesh: 'towerBody', mat: 0, model: makeModel(tx, ty + 5.2, tz, 0, 0, 0, 1.0, 1.0, 1.0), color: [0.64, 0.61, 0.55, 1], uv: [2, 2.5, 0, 0], shadow: true });
    hero.push({ mesh: 'stoneBlock', mat: 0, model: makeModel(tx, ty + 10.6, tz, 0, 0.3, 0, 4.4, 0.7, 4.4), color: [0.58, 0.55, 0.50, 1], uv: [1.5, 1, 0, 0], shadow: true });
    // Tower battlements (6 merlons)
    for (let m = 0; m < 6; m++) {
      const a = (m / 6) * Math.PI * 2;
      hero.push({ mesh: 'stoneBlock', mat: 0, model: makeModel(tx + Math.cos(a) * 1.85, ty + 11.4, tz + Math.sin(a) * 1.85, 0, -a, 0, 0.85, 1.1, 0.55), color: [0.60, 0.57, 0.52, 1], uv: [1, 1, 0, 0], shadow: true });
    }
    // Glowing beacon fire atop the watchtower
    hero.push({ mesh: 'flameCore', mat: 4, model: makeModel(tx, ty + 11.8, tz, 0, 0, 0, 0.55, 0.9, 0.55), color: [1.35, 0.82, 0.32, 1], uv: [1, 1, 0, 0], shadow: false });
    // Ruined stone aqueduct/bridge arches descending from the watchtower toward the lake
    for (let a = 0; a < 3; a++) {
      const ax = tx - 4.2 - a * 4.4, az = tz + 2.2 + a * 2.1;
      const ay = terrainHeightB(ax, az);
      hero.push({ mesh: 'pillar', mat: 0, model: makeModel(ax, ay + 1.8, az, 0, 0, 0, 0.55, 4.2, 0.55), color: [0.58, 0.55, 0.49, 1], uv: [1, 1, 0, 0], shadow: true });
      if (a < 2) {
        hero.push({ mesh: 'arch', mat: 0, model: makeModel(ax - 2.2, ay + 2.6, az + 1.05, 0, -0.44, 0, 0.72, 0.65, 0.75), color: [0.60, 0.57, 0.51, 1], uv: [1, 1, 0, 0], shadow: true });
      }
    }

    // Trees (trunks + alpha-tested foliage canopies with LOD) and alpha-tested grass tufts
    const trees = [];
    for (let i = 0; i < 46; i++) {
      const ang = rng() * Math.PI * 2;
      const rad = 11 + rng() * 34;
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      const y = terrainHeightB(x, z);
      if (y < 0.35 || Math.hypot(x - tx, z - tz) < 5.2 || Math.hypot(x + 15, z - 21) < 10.5) continue;
      const sc = 0.85 + rng() * 0.9;
      trees.push({ x, y, z, sc, rot: rng() * 6.28, shade: 0.78 + rng() * 0.32 });
    }
    for (const tr of trees) {
      hero.push({ mesh: 'trunk', mat: 0, model: makeModel(tr.x, tr.y + 1.6 * tr.sc, tr.z, 0, tr.rot, 0, 0.24 * tr.sc, 3.4 * tr.sc, 0.24 * tr.sc), color: [0.36, 0.27, 0.19, 1], uv: [1, 2, 0, 0], shadow: true });
      hero.push({
        mesh: 'foliageHi', lodMesh: 'foliageLo', pos: [tr.x, tr.y + 3.4 * tr.sc, tr.z], mat: 1,
        model: makeModel(tr.x, tr.y + 3.4 * tr.sc, tr.z, 0, tr.rot, 0, 2.3 * tr.sc, 2.2 * tr.sc, 2.3 * tr.sc),
        color: [0.55 * tr.shade, 0.82 * tr.shade, 0.45 * tr.shade, 1], uv: [1, 1, 0, 0], shadow: true
      });
    }
    // Alpha-tested grass & fern clumps along the lake shore and hills
    for (let i = 0; i < 64; i++) {
      const x = (rng() - 0.5) * 46, z = (rng() - 0.5) * 46;
      const y = terrainHeightB(x, z);
      if (y < 0.15) continue;
      const sc = 0.55 + rng() * 0.65;
      hero.push({
        mesh: 'foliageLo', mat: 1,
        model: makeModel(x, y + 0.35 * sc, z, 0, rng() * 6.28, 0, 1.15 * sc, 0.75 * sc, 1.15 * sc),
        color: [0.46 + rng() * 0.18, 0.74 + rng() * 0.2, 0.38 + rng() * 0.12, 1], uv: [1, 1, 0, 0], shadow: false
      });
    }

    // Water surface in the valley basin (y = 0.0)
    blended.push({ mesh: 'waterPlane', mat: 2, model: makeModel(-4.5, 0.0, 2.0, 0, 0, 0, 1, 1, 1), color: [0.14, 0.36, 0.46, 0.84], uv: [1, 1, 0, 0], z: 2.0 });

    // Volumetric sunbeam light-shaft planes & low valley mist sheets
    for (let i = 0; i < 8; i++) {
      const sx = -10 + i * 3.8 + (rng() - 0.5) * 2;
      const sz = -10 + (rng() - 0.5) * 16;
      blended.push({
        mesh: 'quad', mat: 8,
        model: makeModel(sx, 7.5, sz, 0, -0.55 + i * 0.12, -0.34, 3.6, 17.0, 1),
        color: [0.95, 0.92, 0.78, 0.08], uv: [1, 1, 0, 0], z: sz
      });
    }
    for (let i = 0; i < 6; i++) {
      const mx = -12 + i * 5.0, mz = -6 + (i % 3) * 6.5;
      blended.push({
        mesh: 'quad', mat: 8,
        model: makeModel(mx, 1.6 + (i % 2) * 0.8, mz, 0, 0.4 * i, 0, 12.0, 3.2, 1),
        color: [0.76, 0.84, 0.90, 0.05], uv: [1, 1, 0, 0], z: mz
      });
    }

    // Detail rocks, boulders, mossy stones scattered across the valley & hills
    for (let i = 0; i < 1500; i++) {
      const x = (rng() - 0.5) * 76, z = (rng() - 0.5) * 76;
      const y = terrainHeightB(x, z);
      const sc = 0.25 + rng() * 0.85;
      detail.push({
        mat: 0,
        model: makeModel(x, y + sc * 0.22, z, rng() * 0.4, rng() * 6.28, rng() * 0.4, sc * 1.1, sc * 0.65, sc),
        color: [0.34 + rng() * 0.12, 0.33 + rng() * 0.10, 0.28 + rng() * 0.08, 1],
        uv: [1, 1, 0, 0]
      });
    }

    // 512 outdoor sky-bounce + watchtower beacon lights
    for (let i = 0; i < 512; i++) {
      const p = i * 4, c = (512 + i) * 4;
      if (i === 0) {
        lights[p] = tx; lights[p + 1] = ty + 12.2; lights[p + 2] = tz; lights[p + 3] = 24.0;
        lights[c] = 1.0; lights[c + 1] = 0.68; lights[c + 2] = 0.30; lights[c + 3] = 2.0;
      } else {
        lights[p] = (rng() - 0.5) * 70; lights[p + 1] = 4 + rng() * 12; lights[p + 2] = (rng() - 0.5) * 70; lights[p + 3] = 18.0;
        lights[c] = 0.72; lights[c + 1] = 0.84; lights[c + 2] = 0.96; lights[c + 3] = 0.45;
      }
    }

    return { hero, blended, detail, terrainChunks, lights };
  }

  function buildSceneC(seed) {
    const rng = mulberry32(seed);
    const hero = [];
    const blended = [];
    const detail = [];
    const lights = new Float32Array(512 * 2 * 4);

    // Moody twilight sky dome
    hero.push({ mesh: 'skyDome', mat: 7, model: makeModel(0, -4, 0, 0, 0, 0, 1, 1, 1), color: [0.10, 0.08, 0.18, 1], uv: [1, 1, 0, 0], shadow: false, noDepthWrite: true });

    // Grounded stone combat arena floor + stepped outer ring + carved central rune circle
    hero.push({ mesh: 'arenaFloor', mat: 0, model: makeModel(0, -0.25, 0, 0, 0, 0, 18.5, 0.5, 18.5), color: [0.36, 0.34, 0.39, 1], uv: [6, 6, 0, 0], shadow: false });
    hero.push({ mesh: 'spellRing', mat: 4, model: makeModel(0, 0.04, 0.4, 0, 0, 0, 1.55, 0.12, 1.55), color: [0.35, 0.75, 1.35, 1], uv: [1, 1, 0, 0], shadow: false });

    // 12 perimeter arena pillars + flaming braziers
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.15;
      const px = Math.cos(a) * 12.8, pz = Math.sin(a) * 12.8;
      hero.push({ mesh: 'pillar', mat: 0, model: makeModel(px, 3.2, pz, 0, -a, 0, 0.58, 6.4, 0.58), color: [0.46, 0.43, 0.48, 1], uv: [1, 2, 0, 0], shadow: true });
      hero.push({ mesh: 'stoneBlock', mat: 0, model: makeModel(px, 0.35, pz, 0, -a, 0, 1.5, 0.7, 1.5), color: [0.38, 0.36, 0.40, 1], uv: [1, 1, 0, 0], shadow: true });
      // Brazier bowl & fire in front of every second pillar
      if (i % 2 === 0) {
        const bx = Math.cos(a) * 10.6, bz = Math.sin(a) * 10.6;
        hero.push({ mesh: 'torchBowl', mat: 0, model: makeModel(bx, 0.65, bz, 0, 0, 0, 0.42, 1.2, 0.42), color: [0.24, 0.22, 0.25, 1], uv: [1, 1, 0, 0], shadow: true });
        hero.push({ mesh: 'flameCore', mat: 4, model: makeModel(bx, 1.48, bz, 0, 0, 0, 0.30, 0.55, 0.30), color: [1.45, 0.65, 0.20, 1], uv: [1, 1, 0, 0], shadow: false });
      }
    }

    // 6 skinned humanoid combat characters (3 vs 3 facing the central spell clash!)
    const characters = [
      { x: -0.95, y: 0, z:  1.4, yaw:  1.15, style: 'slash', phase: 0.0, tint: [0.22, 0.42, 0.78], weapon: 'sword',  weaponCol: [0.65, 0.95, 1.40] },
      { x: -2.8, y: 0, z: -1.5, yaw:  2.25, style: 'cast',  phase: 1.2, tint: [0.16, 0.34, 0.72], weapon: 'staff',  weaponCol: [0.45, 1.15, 1.55] },
      { x: -1.3, y: 0, z:  3.5, yaw:  0.42, style: 'guard', phase: 2.4, tint: [0.38, 0.46, 0.52], weapon: 'shield', weaponCol: [0.85, 0.72, 0.42] },
      { x:  0.95, y: 0, z:  1.2, yaw: -1.20, style: 'slash', phase: 0.7, tint: [0.72, 0.18, 0.14], weapon: 'sword',  weaponCol: [1.45, 0.48, 0.25] },
      { x:  2.7, y: 0, z: -1.6, yaw: -2.20, style: 'cast',  phase: 1.9, tint: [0.62, 0.16, 0.52], weapon: 'staff',  weaponCol: [1.35, 0.42, 1.45] },
      { x:  1.4, y: 0, z:  3.3, yaw: -0.45, style: 'guard', phase: 3.1, tint: [0.62, 0.32, 0.16], weapon: 'shield', weaponCol: [0.78, 0.38, 0.26] }
    ];

    // Arena rubble, cracked flagstones, battle debris around the perimeter
    for (let i = 0; i < 1500; i++) {
      const a = rng() * Math.PI * 2;
      const r = 5.2 + rng() * 12.0;
      const sc = 0.14 + rng() * 0.32;
      detail.push({
        mat: 0,
        model: makeModel(Math.cos(a) * r, sc * 0.35, Math.sin(a) * r, rng() * 0.4, rng() * 6.28, rng() * 0.4, sc * 1.3, sc * 0.55, sc),
        color: [0.34 + rng() * 0.14, 0.32 + rng() * 0.12, 0.38 + rng() * 0.14, 1],
        uv: [1, 1, 0, 0]
      });
    }

    // 512 spell & brazier lights
    for (let i = 0; i < 512; i++) {
      const p = i * 4, c = (512 + i) * 4;
      if (i < 6) {
        // Central spell burst lights (cyan / violet / gold)
        const a = (i / 6) * Math.PI * 2;
        lights[p] = Math.cos(a) * 1.4; lights[p + 1] = 2.0 + (i % 2) * 0.6; lights[p + 2] = 0.4 + Math.sin(a) * 1.4; lights[p + 3] = 14.0;
        const pal = i % 3 === 0 ? [0.45, 0.85, 1.0] : (i % 3 === 1 ? [1.0, 0.42, 0.92] : [1.0, 0.76, 0.35]);
        lights[c] = pal[0]; lights[c + 1] = pal[1]; lights[c + 2] = pal[2]; lights[c + 3] = 2.1;
      } else {
        const a = (i / 512) * Math.PI * 16;
        const rad = 3.5 + (i % 12);
        lights[p] = Math.cos(a) * rad; lights[p + 1] = 1.6 + (i % 3); lights[p + 2] = Math.sin(a) * rad; lights[p + 3] = 10.0;
        lights[c] = 0.65 + rng() * 0.35; lights[c + 1] = 0.38 + rng() * 0.45; lights[c + 2] = 0.85; lights[c + 3] = 0.55;
      }
    }

    return { hero, blended, detail, characters, lights };
  }

  // Scene-specific particle buffer generator (7 floats per particle: x,y,z, r,g,b,a)
  function buildSceneParticles(sceneId, count, sceneLayout) {
    const arr = new Float32Array(count * 7);
    const seed = sceneId === 'A' ? 0xA5A51 : (sceneId === 'B' ? 0xB0B01 : 0xC3C31);
    const rng = mulberry32(seed);
    if (sceneId === 'A' && sceneLayout && sceneLayout.torches && sceneLayout.torches.length) {
      const torches = sceneLayout.torches;
      for (let i = 0; i < count; i++) {
        const o = i * 7;
        const t = torches[i % torches.length];
        const isSmoke = (i % 5) >= 3; // 60% flame, 40% smoke
        const h = isSmoke ? (0.45 + rng() * 1.9) : (rng() * 0.72);
        const spread = isSmoke ? (0.14 + h * 0.16) : (0.11 * (1 - h * 0.55));
        const ang = rng() * Math.PI * 2;
        arr[o]     = t.x + Math.cos(ang) * spread * rng();
        arr[o + 1] = t.y + h;
        arr[o + 2] = t.z + Math.sin(ang) * spread * rng();
        if (isSmoke) {
          const g = 0.22 + rng() * 0.14;
          arr[o + 3] = g * 1.05; arr[o + 4] = g * 0.95; arr[o + 5] = g * 0.90; arr[o + 6] = 0.16 + rng() * 0.16;
        } else {
          arr[o + 3] = 1.0; arr[o + 4] = 0.42 + (1 - h) * 0.52; arr[o + 5] = 0.08 + (1 - h) * 0.18; arr[o + 6] = 0.55 + rng() * 0.35;
        }
      }
    } else if (sceneId === 'B') {
      // Subtle valley mist wisps & sunlit pollen drifting over the lake and hillsides
      for (let i = 0; i < count; i++) {
        const o = i * 7;
        const x = (rng() - 0.5) * 48;
        const z = (rng() - 0.5) * 48;
        const y = Math.max(0.2, terrainHeightB(x, z)) + 0.3 + rng() * 6.5;
        arr[o] = x; arr[o + 1] = y; arr[o + 2] = z;
        arr[o + 3] = 0.82; arr[o + 4] = 0.88; arr[o + 5] = 0.86; arr[o + 6] = 0.12 + rng() * 0.14;
      }
    } else {
      // Scene C: Intense central spell burst & arcane sparks around (0, 2.1, 0.4)
      for (let i = 0; i < count; i++) {
        const o = i * 7;
        const u = rng(), v = rng();
        const theta = u * Math.PI * 2;
        const phi = Math.acos(2 * v - 1);
        const core = (i % 4) !== 0;
        const rad = core ? (Math.pow(rng(), 1.6) * 3.1) : (2.6 + rng() * 5.2);
        arr[o]     = Math.sin(phi) * Math.cos(theta) * rad;
        arr[o + 1] = Math.max(0.15, 2.1 + Math.cos(phi) * rad * 0.72);
        arr[o + 2] = 0.4 + Math.sin(phi) * Math.sin(theta) * rad;
        const pal = i % 3;
        if (pal === 0) { // bright arcane cyan
          arr[o + 3] = 0.28; arr[o + 4] = 0.72; arr[o + 5] = 1.0; arr[o + 6] = core ? 0.22 : 0.12;
        } else if (pal === 1) { // fiery gold/orange spark
          arr[o + 3] = 1.0; arr[o + 4] = 0.56; arr[o + 5] = 0.14; arr[o + 6] = core ? 0.20 : 0.11;
        } else { // violet spell energy
          arr[o + 3] = 0.88; arr[o + 4] = 0.24; arr[o + 5] = 0.95; arr[o + 6] = core ? 0.19 : 0.10;
        }
      }
    }
    return arr;
  }

  window.S26TrueTestScenes = {
    SKEL,
    makeModel,
    buildSkinMeshData,
    animateCombatChars,
    stonePattern,
    smokeData,
    foliageData,
    stainedGlassData,
    buildBoxMesh,
    buildCylinderMesh,
    buildArchMesh,
    buildTorusMesh,
    buildQuadMesh,
    buildFoliageClusterMesh,
    buildRockData,
    buildMountainMesh,
    buildSkyDomeMesh,
    buildGridPlaneMesh,
    buildStripMesh,
    terrainHeightB,
    buildSceneA,
    buildSceneB,
    buildSceneC,
    buildSceneParticles
  };
})();
