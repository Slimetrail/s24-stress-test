(function(){
'use strict';

const HLP = window.S26BenchHelpers;
const BUILD = 's26-benchmark 2026-12-29 v1.1.1';
const qs = new URLSearchParams(location.search);

const TEST_MODE = qs.get('autotest') === '1';
const TS = TEST_MODE ? (parseFloat(qs.get('ts')) > 0 ? parseFloat(qs.get('ts')) : 0.05) : 1;
const TRS = TEST_MODE && parseFloat(qs.get('trs')) > 0 ? Math.min(1, parseFloat(qs.get('trs'))) : 1;
const forceBuf = qs.get('buf');
const fakeBatt = qs.get('fakebattery');
const SIM_INTR = TEST_MODE ? qs.get('siminterrupt') : null; // test hook: 'long' | 'hidden'
const fake120 = TEST_MODE && qs.get('fake120') === '1';

const TARGET_W = 1080, TARGET_H = 2340;
const SAMPLE_S = 5;
const LIGHT_HARD_CAP = HLP.LIGHT_HARD_CAP;
const LOAD_MIN = HLP.LOAD_MIN, LOAD_MAX = HLP.LOAD_MAX;
const BASE_BUDGET = HLP.BASE_BUDGET;
const SWEEP_BASE = HLP.SWEEP_BASE;
const SWEEPS = HLP.S26_SWEEPS;
const LIGHT_TARGETS = HLP.LIGHT_SCENE_TARGETS;

const SHADOW_TIERS = [
  { name:'Full',    maps:2, res:2048, rangeM:24, pcfTaps:'3x3', pcfSpacingTexels:1, cascades:0, blob:{ strength:0.18, scale:1.4 } },
  { name:'Reduced', maps:1, res:2048, rangeM:24, pcfTaps:'3x3', pcfSpacingTexels:1, cascades:0, blob:{ strength:0.32, scale:1.6 } },
  { name:'Soft',    maps:1, res:1024, rangeM:24, pcfTaps:'3x3', pcfSpacingTexels:2, cascades:0, blob:{ strength:0.55, scale:1.9 } }
];
const SHADOW_SLOTS = [ { light:0, res:2048, spacing:1 }, { light:1, res:2048, spacing:1 }, { light:0, res:1024, spacing:2 } ];
const SHADOW_SWITCHING = { fadeMs:500 };

const ART = 'STAND-IN';
const TEX_SIZES = [2048, 1024, 512, 256];
const GAME_BASE = { materials:{ 2048:2, 1024:6, 512:12, 256:16 }, props:360, layers:24, layerMix:{ smoke:8, water:2, glass:4, foliage:10 }, cardsPerFoliage:48, chars:24 };
const MIB = 1048576;
const texMB = s => s*s*4*1.33/MIB;
const texMBExact = s => { let b = 0; for (let x = s; x >= 1; x >>= 1) b += x*x*4; return b/MIB; };
function gameTargets(m){ return { texLoad:m, layers:m > 0 ? Math.max(4, Math.round(GAME_BASE.layers*m)) : 0, chars:m > 0 ? Math.max(1, Math.round(GAME_BASE.chars*m)) : 0 }; }
function layerMix(total){ const out = { smoke:0, water:0, glass:0, foliage:0 }, keys = ['foliage','smoke','glass','water']; if (total <= 0) return out;
  if (total < 4) { for (let i = 0; i < total; i++) out[keys[i]]++; return out; }
  keys.forEach(k => out[k] = 1); const rest = total - 4, sum = 24, rem = [];
  keys.forEach(k => { const x = rest * GAME_BASE.layerMix[k] / sum; out[k] += Math.floor(x); rem.push([x - Math.floor(x), k]); });
  let left = total - keys.reduce((a,k) => a + out[k], 0); rem.sort((a,b) => b[0]-a[0]); for (let i = 0; left > 0; i++, left--) out[rem[i % 4][1]]++;
  return out; }
function materialPlan(t){ const mats = {}; let n = 0; for (const s of TEX_SIZES) { mats[s] = Math.round(GAME_BASE.materials[s]*t); n += mats[s]; } if (t > 0 && n === 0) { mats[256] = 1; n = 1; }
  return { mats, n, props:n ? Math.max(n, Math.round(GAME_BASE.props*t)) : 0 }; }

const LOAD = { multiplier:1, pixelCost:1 };
function pixPlan(maxL){ return null; }
function loadTargets(m){
  const lr = Math.max(1, Math.round(BASE_BUDGET.lights * m));
  return {
    draws: Math.round(BASE_BUDGET.draws * m),
    tris: 2 * Math.round(BASE_BUDGET.tris * m / 2),
    particles: Math.round(BASE_BUDGET.particles * m),
    lights: Math.min(lr, LIGHT_HARD_CAP),
    lights_requested: lr,
    lights_cap: LIGHT_HARD_CAP,
    lights_capped: lr > LIGHT_HARD_CAP
  };
}

const QUALITY = { draws:5000, tris:4000000, lights:16, shadowTier:0, shadowMaps:2, shadowSize:2048, particles:200000, layers:24, chars:24, texLoad:1, switching:SHADOW_SWITCHING };
const clampTier = t => Math.max(0, Math.min(SHADOW_TIERS.length-1, t|0));
function qSnap(){ const o = Object.assign({}, QUALITY); delete o.switching; const T = SHADOW_TIERS[clampTier(o.shadowTier)]; o.shadowMaps = T.maps; o.shadowSize = T.res; return o; }

// Phase timing plan (full-length ~37 min; hard safety cap 45 min; compressed by TS in TEST MODE)
const BP = {
  capS: 4500 * TS,                // 75:00 hard safety cap (wall clock, v1.1.0)
  phase1DeadlineS: 720 * TS,      // 12:00 deadline for Phase 1 (sweeps + full-scene search)
  sweepAxisS: 75 * TS,            // 60 s slot per isolated sweep (5 axes <= 5:00)
  sweepWinS: 5 * TS,              // 5 s grading window per sweep step
  fullWinS: 10 * TS,              // 10 s grading window per full-scene step
  holdS: 1200 * TS,
  combinedConfirmS: 120 * TS,               // 20:00 Phase 2 warm hold
  holdBucketS: 30 * TS,           // 30 s Phase 2 buckets (40 buckets full)
  lightS: 300 * TS,               // 5:00 Phase 3 light load (2.5 min 60 Hz + 2.5 min 120 Hz/native)
  lightHalfS: 150 * TS,           // 2:30 per light sub-window
  lightWarmupS: 1.5 * Math.max(0.2, TS),
  passLow: 58,
  skipFrames: TEST_MODE ? 1 : 4,
  fullStart: 1.0,
  fullStepUp: 1.35,
  fullStepDown: 1.25,
  refineRatio: 1.02,              // bisect until bounds within 2%
  confirmWindows: 3,
  stepDown: 0.04,
  floor: LOAD_MIN,
  ceilMax: LOAD_MAX,
  gameLogicHeavyBodies: 2000,
  gameLogicLightBodies: LIGHT_TARGETS.gameLogicBodies,
  timeScale: TS,
  testRenderScale: TRS
};

const $ = id => document.getElementById(id);
const rn = HLP.rn;
function fmt(s){ s = Math.max(0, Math.round(s)); const h = Math.floor(s/3600), m = Math.floor(s%3600/60), x = s%60;
  return (h ? h + ':' + String(m).padStart(2,'0') : m) + ':' + String(x).padStart(2,'0'); }
function r1(x){ return rn(x, 10); }
function r3(x){ return rn(x, 1000); }
function nf(n){ return n == null || typeof n !== 'number' ? (n == null ? '–' : String(n)) : n.toLocaleString('en-US'); }
function showErr(m){ const e = $('errBox'); e.style.display = 'block'; e.textContent = (e.textContent ? e.textContent + '\n' : '') + m; }

const S = {
  running:false, done:false, mode:'WebGL2', t0:0, tapT:0, durS:BP.capS,
  events:[], frameDeltas:[], lastFrame:0, wakeLock:null, battery:null,
  batt:{ level:null, charging:null, api:'pending' }, fake:null,
  liveFps:[], raf:0, tick:0, info:{}, quality:QUALITY, ctxLost:false,
  flagged20:false, flagged10:false, timelinePlot:[]
};
let B = null;
window.__stress = S;

function elapsed(){ return (performance.now() - S.t0) / 1000; }
function logEvent(type, msg){ const e = { t: r1(S.running ? elapsed() : 0), type, msg }; S.events.push(e); return e; }
window.addEventListener('error', e => { try { logEvent('error', 'JS error: ' + e.message); } catch(_){} showErr('JS error: ' + e.message); });
window.addEventListener('unhandledrejection', e => showErr('Unhandled rejection: ' + (e.reason && e.reason.message || e.reason)));

// ---------- Battery API ----------
async function initBattery(){
  if (fakeBatt !== null) {
    const p = fakeBatt.split(',').map(Number);
    const a = isFinite(p[0]) ? p[0] : 90, b = isFinite(p[1]) ? p[1] : 78;
    S.batt = { level:a/100, charging:false, api:'simulated (?fakebattery)' };
    S.fake = { a:a/100, b:b/100 };
    logEvent('battery', 'SIMULATED battery values (?fakebattery ' + a + '->' + b + '%)');
    return;
  }
  if (!('getBattery' in navigator)) {
    S.batt = { level:null, charging:null, api:'not measured (Battery API not exposed by this browser)' };
    return;
  }
  try {
    const b = await navigator.getBattery();
    S.battery = b;
    const sync = () => { S.batt = { level:b.level, charging:b.charging, api:'Battery API' }; };
    sync();
    b.addEventListener('levelchange', sync);
    b.addEventListener('chargingchange', () => { sync(); if (S.running) logEvent('charging', 'Charging state changed: ' + (b.charging ? 'charging' : 'unplugged')); });
  } catch (e) {
    S.batt = { level:null, charging:null, api:'not measured (Battery API blocked/errored)' };
  }
}
function updateFakeBatt(){
  if (!S.fake || !S.running) return;
  const planned = Math.max(1, BP.phase1DeadlineS * 0.7 + BP.holdS + BP.lightS);
  const f = Math.min(1, elapsed() / planned);
  S.batt.level = S.fake.a + (S.fake.b - S.fake.a) * f;
}

// ---------- Screen Wake Lock ----------
async function requestWake(){
  if (!('wakeLock' in navigator)) {
    if (!S.info.wakeNoted) { S.info.wakeNoted = 1; logEvent('wakelock', 'Screen Wake Lock not supported by this browser'); }
    return;
  }
  try {
    S.wakeLock = await navigator.wakeLock.request('screen');
    S.info.wakeLock = 'active';
    S.wakeLock.addEventListener('release', () => { if (S.running) logEvent('wakelock', 'Screen Wake Lock released'); });
  } catch (e) {
    S.info.wakeLock = 'not acquired (' + e.message + ')';
    logEvent('wakelock', 'Screen Wake Lock request failed: ' + e.message);
  }
}
document.addEventListener('visibilitychange', () => {
  if (!S.running) return;
  if (document.hidden || (TEST_MODE && B && B.simHiddenForced)) { logEvent('visibility', 'Tab hidden during run' + (document.hidden ? '' : ' (simulated by test hook)')); if (B) intrBegin('page_hidden', null); }
  else { logEvent('visibility', 'Tab visible again'); requestWake(); if (B) { B.intr.blurred = false; intrEnd(); } }
});

// ---------- Start screen env check ----------
(async function checkEnv(){
  await initBattery();
  const c = document.createElement('canvas');
  const hasGL2 = !!c.getContext('webgl2');
  const hasWake = 'wakeLock' in navigator;
  const hasMem = !!(performance && performance.memory);
  const hasGLW = !!(window.GameLogicLoad && typeof window.GameLogicLoad.start === 'function');
  $('envInfo').textContent =
    'WebGL2: ' + (hasGL2 ? 'yes' : 'NO') +
    ' · Wake Lock: ' + (hasWake ? 'yes' : 'no') +
    
    ' · JS Heap API: ' + (hasMem ? 'yes' : 'no') +
    ' · Logic Workers: ' + (hasGLW ? 'ready' : 'missing') +
    (TEST_MODE ? ' · TEST MODE (ts=' + TS + ', trs=' + TRS + ')' : '');
})();

$('updateBtn').addEventListener('click', () => {
  const u = new URL(location.href); u.searchParams.set('_r', Date.now()); location.replace(u.toString());
});

// =====================================================================================
// PROVEN WEBGL2 3D ENGINE (from game-scene.html, upgraded to 512 lights via RGBA32F tex)
// =====================================================================================
const FOVY = 55*Math.PI/180, NEAR = 0.3, FAR = 300, GROUND_Y = -4, PITCH = 0.2;
const FOG = [0.46,0.58,0.72], SUN = norm3([0.45,0.8,0.35]);
function norm3(v){ const l = Math.hypot(v[0],v[1],v[2]) || 1; return [v[0]/l,v[1]/l,v[2]/l]; }
function cross3(a,b){ return [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]; }
function perspective(f,a,n,fa){ const t = 1/Math.tan(f/2), m = new Float32Array(16); m[0]=t/a; m[5]=t; m[10]=(fa+n)/(n-fa); m[11]=-1; m[14]=2*fa*n/(n-fa); return m; }
function ortho(l,r,b,t,n,f){ const m = new Float32Array(16); m[0]=2/(r-l); m[5]=2/(t-b); m[10]=-2/(f-n); m[12]=-(r+l)/(r-l); m[13]=-(t+b)/(t-b); m[14]=-(f+n)/(f-n); m[15]=1; return m; }
function lookAt(e,c,u){ const z = norm3([e[0]-c[0],e[1]-c[1],e[2]-c[2]]), x = norm3(cross3(u,z)), y = cross3(z,x), m = new Float32Array(16);
  m[0]=x[0]; m[1]=y[0]; m[2]=z[0]; m[4]=x[1]; m[5]=y[1]; m[6]=z[1]; m[8]=x[2]; m[9]=y[2]; m[10]=z[2];
  m[12]=-(x[0]*e[0]+x[1]*e[1]+x[2]*e[2]); m[13]=-(y[0]*e[0]+y[1]*e[1]+y[2]*e[2]); m[14]=-(z[0]*e[0]+z[1]*e[1]+z[2]*e[2]); m[15]=1; return m; }
function mul(a,b){ const o = new Float32Array(16); for (let c=0;c<4;c++) for (let r=0;r<4;r++){ let s=0; for (let k=0;k<4;k++) s += a[k*4+r]*b[c*4+k]; o[c*4+r]=s; } return o; }
function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }
function hsv(h,s,v){ const i = Math.floor(h*6), f = h*6-i, p = v*(1-s), q = v*(1-f*s), t = v*(1-(1-f)*s);
  switch (i%6){ case 0:return[v,t,p]; case 1:return[q,v,p]; case 2:return[p,v,t]; case 3:return[p,q,v]; case 4:return[t,p,v]; default:return[v,p,q]; } }

// ---------- GL: context, call counters, shaders ----------
const cv = $('gl');
let gl = null, W = 0, H = 0, cssW = 0, cssH = 0, G = {}, progCache = {}, camProj = null, camVP = new Float32Array(16), LIGHTS = null;

// Per-frame counters. They wrap the real GL calls, so what is counted is what the page actually submitted.
const C = {
  f:null, last:null, win:null, inShadow:false, kind:null, vp:[0,0], passDrawn:false, alloc:[], totalFrames:0, matchFrames:0, firstMismatch:null,
  blank(){ return { draws_main:0, draws_shadow:0, tris_geometry:0, tris_particle_quads:0, tris_shadow:0, lights_active:0, light_uniform_vecs:0, shadow_passes:0, shadow_pass_sizes:[], particles_live:0, instanced_draws_main:0, blob_draws:0, blob_instances:0, character_instances:0,
    game_tex_draws:0, game_tex_instances:0, game_tris_textured:0, game_skin_draws:0, game_tris_skinned:0, game_bones_drawn:0, game_skin_blob_instances:0, game_tris_skin_blobs:0,
    game_layer_draws:0, game_layer_instances:0, game_tris_layers:0, game_draws_shadow_skin:0, game_tris_shadow_skin:0, transition:false }; },
  begin(){ this.f = this.blank(); this.inShadow = false; this.passDrawn = false; },
  end(){
    const f = this.f; f.shadow_pass_sizes = f.shadow_pass_sizes.slice(); this.last = f; this.totalFrames++;
    const Qa = G.appliedQ || QUALITY; // compare against the state this frame was actually drawn with
    f.transition = !!(FX && FX.fading);
    const TT = SHADOW_TIERS[FX ? FX.goalTier : 0];
    const exp = { draws_main:Qa.draws, tris_geometry:Qa.tris, lights_active:Qa.lights, particles_live:Qa.particles };
    let ok = true; for (const k in exp) if (f[k] !== exp[k]) ok = false;
    if (f.blob_instances !== f.character_instances || f.character_instances < 1) ok = false; // every character has its blob
    const ge = gameExpected(); if (ge) for (const k in ge) { exp[k] = ge[k]; if (f[k] !== ge[k]) ok = false; } // game layer: exact counts too
    // shadow passes and sizes are only checked in steady state; during the cross-fade the union of both tiers' maps is drawn on purpose
    let szOk = true;
    if (f.transition) this.transitionFrames = (this.transitionFrames || 0) + 1;
    else { szOk = f.shadow_passes === TT.maps && f.shadow_pass_sizes.length === TT.maps && f.shadow_pass_sizes.every(s => s === TT.res + 'x' + TT.res); exp.shadow_passes = TT.maps; exp.shadow_size = TT.res; }
    if (ok && szOk) this.matchFrames++; else if (!this.firstMismatch) this.firstMismatch = { frame:this.totalFrames, counted:f, expected:exp };
    if (!this.win) this.win = { n:0, min:{}, max:{}, sizes:new Set() };
    const w = this.win; w.n++;
    for (const k of Object.keys(f)) { if (typeof f[k] !== 'number') continue; w.min[k] = w.min[k] === undefined ? f[k] : Math.min(w.min[k], f[k]); w.max[k] = w.max[k] === undefined ? f[k] : Math.max(w.max[k], f[k]); }
    w.sizes.add(f.shadow_pass_sizes.join(','));
  }
};
function tally(mode, count, inst, instanced){
  const f = C.f; if (!f) return;
  const tris = (mode === 4 ? count/3 : mode === 5 ? Math.max(0,count-2) : 0) * inst; // 4=TRIANGLES 5=TRIANGLE_STRIP
  if (C.inShadow) {
    if (!C.passDrawn) { C.passDrawn = true; f.shadow_passes++; f.shadow_pass_sizes.push(C.vp[0] + 'x' + C.vp[1]); }
    if (C.kind === 'skindepth') { f.game_draws_shadow_skin++; f.game_tris_shadow_skin += tris; } else { f.draws_shadow++; f.tris_shadow += tris; }
  } else if (C.kind === 'tex') { f.game_tex_draws++; f.game_tex_instances += inst; f.game_tris_textured += tris; } // game layer: counted apart from the budget numbers
  else if (C.kind === 'skin') { f.game_skin_draws++; f.game_tris_skinned += tris; f.game_bones_drawn += G.game ? G.game.bonesPerChar : 0; }
  else if (C.kind === 'skinblob') { f.game_skin_blob_instances += inst; f.game_tris_skin_blobs += tris; }
  else if (C.kind === 'layer') { f.game_layer_draws++; f.game_layer_instances += inst; f.game_tris_layers += tris; }
  else {
    f.draws_main++; if (instanced) f.instanced_draws_main++;
    if (C.kind === 'blob') { f.blob_draws++; f.blob_instances += inst; f.tris_geometry += tris; }
    else if (C.kind === 'scene' && instanced) { f.character_instances += inst; f.tris_geometry += tris; }
    else if (C.kind === 'particles') { f.tris_particle_quads += tris; f.particles_live += inst; } else f.tris_geometry += tris;
  }
}
function instrument(g){
  const o = {}; ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced','useProgram','bindFramebuffer','viewport','getUniformLocation','uniform1i','uniform4fv','texImage2D']
    .forEach(n => { o[n] = g[n].bind(g); });
  g.drawElements = (m,c,t,off) => { tally(m,c,1,false); o.drawElements(m,c,t,off); };
  g.drawArrays = (m,s,c) => { tally(m,c,1,false); o.drawArrays(m,s,c); };
  g.drawElementsInstanced = (m,c,t,off,n) => { tally(m,c,n,true); o.drawElementsInstanced(m,c,t,off,n); };
  g.drawArraysInstanced = (m,s,c,n) => { tally(m,c,n,true); o.drawArraysInstanced(m,s,c,n); };
  g.useProgram = p => { C.kind = p ? p.kind : null; o.useProgram(p); };
  g.bindFramebuffer = (t,f) => { C.inShadow = !!f; C.passDrawn = false; if (!f && VQ.redirect) f = VQ.redirect; o.bindFramebuffer(t,f); };
  const ovp = g.viewport.bind(g);
  g.viewport = (x,y,w,h) => { if (VQ.redirect && VQ.fbo && w === W && h === H) { w = VQ.fbo.w; h = VQ.fbo.h; } ovp(x,y,w,h); };
  g.viewport = (x,y,w,h) => { if (VQ.redirect && VQ.fbo && w === W && h === H) { w = VQ.fbo.w; h = VQ.fbo.h; } C.vp = [w,h]; o.viewport(x,y,w,h); };
  g.getUniformLocation = (p,n) => { const l = o.getUniformLocation(p,n); if (l) l._n = n; return l; };
  g.uniform1i = (l,v) => { if (l && l._n === 'uNumLights' && !C.inShadow && C.f) C.f.lights_active = Math.max(C.f.lights_active, v); o.uniform1i(l,v); };
  g.uniform4fv = (l,v) => { if (l && l._n === 'uLP' && !C.inShadow && C.f) C.f.light_uniform_vecs = Math.max(C.f.light_uniform_vecs, v.length/4); o.uniform4fv(l,v); };
  g.texImage2D = function(){ const a = arguments; if (a.length >= 9 && a[2] === g.DEPTH_COMPONENT24 && a[3] > 1) C.alloc.push({ w:a[3], h:a[4], format:'DEPTH_COMPONENT24' }); return o.texImage2D.apply(g, a); };
}

const PRE_VS = '#version 300 es\nprecision highp float;\nprecision highp int;\n#define attribute in\n#define varying out\n';
const PRE_FS = '#version 300 es\nprecision highp float;\nprecision highp int;\n#define varying in\n#define texture2D texture\nout vec4 fragColor;\n#define gl_FragColor fragColor\n';
function compile(type, src){ const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { const l = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error('Shader compile failed: ' + l); } return s; }
function link(kind, vsBody, fsBody, defs){
  let d = ''; for (const k in defs) d += '#define ' + k + ' ' + defs[k] + '\n';
  const vs = compile(gl.VERTEX_SHADER, PRE_VS + d + vsBody), fs = compile(gl.FRAGMENT_SHADER, PRE_FS + d + fsBody);
  const p = gl.createProgram(); gl.attachShader(p,vs); gl.attachShader(p,fs);
  gl.bindAttribLocation(p,0,'aPos'); gl.bindAttribLocation(p,0,'aCorner'); gl.bindAttribLocation(p,1,'aNrm'); gl.bindAttribLocation(p,2,'aInst'); gl.bindAttribLocation(p,2,'aSeed'); gl.bindAttribLocation(p,3,'aCol');
  gl.bindAttribLocation(p,2,'aUV'); gl.bindAttribLocation(p,3,'aTan'); gl.bindAttribLocation(p,2,'aJoint'); gl.bindAttribLocation(p,3,'aWeight'); gl.bindAttribLocation(p,4,'aTI'); gl.bindAttribLocation(p,5,'aTR');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
  gl.deleteShader(vs); gl.deleteShader(fs); p.loc = {}; p.kind = kind; return p;
}
function U(p,n){ let l = p.loc[n]; if (l === undefined) { l = gl.getUniformLocation(p,n); p.loc[n] = l; } return l; }
const VS_SCENE = `
attribute vec3 aPos; attribute vec3 aNrm;
#ifdef INSTANCED
attribute vec4 aInst; attribute vec4 aCol; uniform float uTime;
#else
uniform mat4 uModel; uniform vec4 uColor;
#endif
uniform mat4 uVP;
varying vec3 vN; varying vec3 vW; varying vec3 vCol;
void main(){
#ifdef INSTANCED
  float a=aCol.w*6.2831853+uTime*0.35; float c=cos(a); float s=sin(a);
  vec3 p=vec3(c*aPos.x+s*aPos.z,aPos.y,-s*aPos.x+c*aPos.z);
  vec3 n=vec3(c*aNrm.x+s*aNrm.z,aNrm.y,-s*aNrm.x+c*aNrm.z);
  vec3 w=p*aInst.w+aInst.xyz; vCol=aCol.rgb;
#else
  vec3 w=(uModel*vec4(aPos,1.0)).xyz; vec3 n=(uModel*vec4(aNrm,0.0)).xyz; vCol=uColor.rgb;
#endif
  vN=n; vW=w; gl_Position=uVP*vec4(w,1.0);
}`;
function fsScene(){
  return `
varying vec3 vN; varying vec3 vW; varying vec3 vCol;
uniform vec3 uCam; uniform vec3 uFog;
uniform int uNumLights; uniform sampler2D uLightTex;
uniform mat4 uSVP[2]; uniform vec3 uSDir[2]; uniform float uSTex[3]; uniform float uSW[3];
uniform sampler2D uSh0; uniform sampler2D uSh1; uniform sampler2D uSh2;
#ifdef TEXTURED
varying vec2 vUV; varying vec3 vT; varying float vTS; uniform sampler2D uAlb; uniform sampler2D uNrm;
#endif
uniform int uPcfR;
float shadowAt(sampler2D t, mat4 m, float texel){
  vec4 sp=m*vec4(vW,1.0); vec3 pc=sp.xyz/sp.w*0.5+0.5;
  if(pc.x<0.0||pc.x>1.0||pc.y<0.0||pc.y>1.0||pc.z>1.0) return 1.0;
  float lit=0.0; float n=0.0;
  for(int x=-2;x<=2;x++){ for(int y=-2;y<=2;y++){
    if(x<-uPcfR||x>uPcfR||y<-uPcfR||y>uPcfR) continue;
    float d=texture2D(t,pc.xy+vec2(float(x),float(y))*texel).r;
    lit+=(pc.z-0.0012<=d)?1.0:0.0; n+=1.0; } }
  return lit/max(n,1.0); }
vec3 keyLight(vec3 N, vec3 V, vec3 alb, vec3 Ld, float term){
  float nl=max(dot(N,Ld),0.0); vec3 H=normalize(Ld+V);
  return (alb*vec3(1.0,0.92,0.78)*nl*0.95+vec3(1.0,0.95,0.85)*pow(max(dot(N,H),0.0),48.0)*nl*0.35)*term*SHW; }
void main(){
  vec3 N=normalize(vN); vec3 V=normalize(uCam-vW); vec3 alb=vCol; float rimK=0.5;
#ifdef TEXTURED
  vec3 tn=texture2D(uNrm,vUV).xyz*2.0-1.0; vec3 T=normalize(vT-N*dot(N,vT)); vec3 Bt=cross(N,T)*vTS; N=normalize(T*tn.x+Bt*tn.y+N*tn.z);
  alb=pow(texture2D(uAlb,vUV).rgb,vec3(2.2))*vCol; // sRGB texel -> linear once (the output pow 0.4545 encodes once: no double gamma)
#endif
#ifdef GROUND
  vec2 g=vW.xz*0.22; float chk=mod(floor(g.x)+floor(g.y),2.0);
  vec2 f=abs(fract(g)-0.5); float edge=smoothstep(0.46,0.5,max(f.x,f.y));
  alb=mix(vec3(0.16,0.20,0.13),vec3(0.23,0.28,0.18),chk)*(1.0-0.35*edge); rimK=0.0;
#endif
  vec3 col=alb*mix(vec3(0.07,0.06,0.05),vec3(0.14,0.20,0.32),N.y*0.5+0.5);
  // two key lights. Each light's shadow term = sum(weight*map lookup) + the unshadowed remainder, so a tier switch cross-fades
  float w0=uSW[0], w1=uSW[1], w2=uSW[2];
  float t0=max(1.0-w0-w2,0.0); if(w0>0.0) t0+=w0*shadowAt(uSh0,uSVP[0],uSTex[0]); if(w2>0.0) t0+=w2*shadowAt(uSh2,uSVP[0],uSTex[2]);
  float t1=max(1.0-w1,0.0); if(w1>0.0) t1+=w1*shadowAt(uSh1,uSVP[1],uSTex[1]);
  col+=keyLight(N,V,alb,uSDir[0],t0)+keyLight(N,V,alb,uSDir[1],t1);
  for(int i=0;i<MAXL;i++){ if(i>=uNumLights) break;
    vec4 lp=texelFetch(uLightTex,ivec2(i,0),0); vec4 lc=texelFetch(uLightTex,ivec2(i,1),0);
    vec3 Lv=lp.xyz-vW; float d2=dot(Lv,Lv); vec3 L=Lv*inversesqrt(d2+0.0001);
    float r=lp.w; float at=clamp(1.0-d2/(r*r),0.0,1.0); at*=at;
    float nl=max(dot(N,L),0.0); vec3 H=normalize(L+V);
    col+=lc.rgb*(alb*nl+vec3(pow(max(dot(N,H),0.0),40.0))*0.4)*at; }
#ifdef PIXR
  vec3 xa=vec3(0.0);
  for(int rr=0;rr<PIXR;rr++){ vec3 Pw=vW+vec3(float(rr+1)*0.001);
    for(int i=0;i<MAXL;i++){ if(i>=uNumLights) break; if(rr==PIXR-1 && i>=PIXLAST) break;
      vec4 lp=texelFetch(uLightTex,ivec2(i,0),0); vec4 lc=texelFetch(uLightTex,ivec2(i,1),0);
      vec3 Lv=lp.xyz-Pw; float d2=dot(Lv,Lv); vec3 L=Lv*inversesqrt(d2+0.0001);
      float r=lp.w; float at=clamp(1.0-d2/(r*r),0.0,1.0); at*=at;
      float nl=max(dot(N,L),0.0); vec3 H=normalize(L+V);
      xa+=lc.rgb*(alb*nl+vec3(pow(max(dot(N,H),0.0),40.0))*0.4)*at; } }
  col+=xa*0.000001;
#endif
  col+=pow(1.0-max(dot(N,V),0.0),3.0)*vec3(0.10,0.14,0.20)*rimK;
  float fg=1.0-exp(-length(uCam-vW)*0.0085); col=mix(col,uFog,fg);
  col=1.0-exp(-col*1.0); col=pow(col,vec3(0.4545));
  gl_FragColor=vec4(col,1.0);
}`;
}
// blob shadow: one soft dark disc on the ground under every instanced character, drawn at every tier
const VS_BLOB = `
attribute vec3 aPos; attribute vec4 aInst; uniform mat4 uVP; uniform float uScale;
varying vec2 vUV; varying float vH;
void main(){
  float r=aInst.w; float h=max(aInst.y-r-(GY),0.0); float s=r*uScale*(1.0+0.10*h/max(r,0.01));
  vUV=aPos.xz; vH=h/max(r*2.0,0.01);
  gl_Position=uVP*vec4(aInst.x+aPos.x*s,GY+0.015,aInst.z+aPos.z*s,1.0); }`;
const FS_BLOB = `varying vec2 vUV; varying float vH; uniform float uStrength;
void main(){ float a=max(1.0-dot(vUV,vUV),0.0); a*=a; gl_FragColor=vec4(0.02,0.03,0.02,a*uStrength/(1.0+vH*0.5)); }`;
const VS_PART = `
attribute vec2 aCorner; attribute vec4 aSeed; uniform mat4 uProj; uniform float uTime; uniform vec2 uHalf; uniform vec2 uSize;
varying vec2 vUV; varying vec3 vCol;
void main(){
  float d=4.0+aSeed.z*30.0; float ph=aSeed.w*6.2831853;
  vec3 p=vec3((aSeed.x*2.0-1.0)*d*uHalf.x*1.15,(aSeed.y*2.0-1.0)*d*uHalf.y*1.15,-d);
  p.xy+=vec2(sin(uTime*0.6+ph),cos(uTime*0.45+ph*1.7))*0.5;
  vec4 c=uProj*vec4(p,1.0); float f=clamp(12.0/d,0.4,2.5);
  c.xy+=aCorner*uSize*f*c.w; vUV=aCorner;
  vCol=0.5+0.5*cos(6.2831853*(aSeed.w+vec3(0.0,0.33,0.67)));
  gl_Position=c; }`;
const FS_PART = `varying vec2 vUV; varying vec3 vCol; uniform float uInt;
void main(){ float a=max(1.0-dot(vUV,vUV),0.0); a*=a; gl_FragColor=vec4(vCol*a*uInt,1.0); }`;
function getProg(o){
  const pp = (o.kind === 'scene' || o.kind === 'tex' || o.kind === 'skin') ? pixPlan(Math.max(1, o.maxL)) : null;
  const key = [o.kind, o.inst?1:0, o.ground?1:0, o.maxL||0, o.lt == null ? '' : o.lt].join('_') + (pp ? '_px' + pp.PIXR + '_' + pp.PIXLAST : '');
  let p = progCache[key]; if (p) return p;
  if (o.kind === 'scene') { const d = { MAXL:Math.max(1,o.maxL), SHW:'0.884' }; if (o.inst) d.INSTANCED = 1; if (o.ground) d.GROUND = 1; if (pp) { d.PIXR = pp.PIXR; d.PIXLAST = pp.PIXLAST; }
    p = link('scene', VS_SCENE, fsScene(), d); p.inst = !!o.inst; p.depthOnly = false; }
  else if (o.kind === 'depth') { p = link('depth', VS_SCENE, 'void main(){}', { INSTANCED:1 }); p.inst = true; p.depthOnly = true; }
  else if (o.kind === 'blob') { p = link('blob', VS_BLOB, FS_BLOB, { GY:GROUND_Y.toFixed(3) }); }
  else if (o.kind === 'tex' || o.kind === 'skin') { const d = { MAXL:Math.max(1,o.maxL), SHW:'0.884' }; if (o.kind === 'tex') d.TEXTURED = 1; if (pp) { d.PIXR = pp.PIXR; d.PIXLAST = pp.PIXLAST; }
    p = link(o.kind, o.kind === 'tex' ? VS_TEX : VS_SKIN, fsScene(), d); p.inst = false; p.depthOnly = false; }
  else if (o.kind === 'skindepth') { p = link('skindepth', VS_SKIN, 'void main(){}', {}); p.depthOnly = true; }
  else if (o.kind === 'skinblob') { p = link('skinblob', VS_BLOB, FS_BLOB, { GY:GROUND_Y.toFixed(3) }); }
  else if (o.kind === 'layer') { p = link('layer', VS_LAYER, FS_LAYER, { LT:o.lt }); }
  else { p = link('particles', VS_PART, FS_PART, {}); }
  progCache[key] = p; return p;
}
function makeMesh(pos, idx){
  const m = {}; m.vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  m.ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  m.count = idx.length; m.tris = idx.length/3; return m; }
function genSphere(lat, lon){ const v = [], ix = [];
  for (let i = 0; i <= lat; i++) { const th = i*Math.PI/lat, st = Math.sin(th), ct = Math.cos(th);
    for (let j = 0; j <= lon; j++) { const ph = j*2*Math.PI/lon, x = st*Math.cos(ph), z = st*Math.sin(ph); v.push(x,ct,z,x,ct,z); } }
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) { const a = i*(lon+1)+j, b = a+lon+1; ix.push(a,b,a+1,a+1,b,b+1); }
  return makeMesh(new Float32Array(v), new Uint16Array(ix)); }
function genCube(){ const v = [], ix = [], f = [[0,0,1],[0,0,-1],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0]];
  f.forEach((n,k) => { let u = cross3(n,[0,1,0]); if (Math.hypot(u[0],u[1],u[2]) < 0.1) u = cross3(n,[1,0,0]); u = norm3(u); const w = cross3(n,u);
    [[-1,-1],[1,-1],[1,1],[-1,1]].forEach(c => v.push(0.6*(n[0]+u[0]*c[0]+w[0]*c[1]),0.6*(n[1]+u[1]*c[0]+w[1]*c[1]),0.6*(n[2]+u[2]*c[0]+w[2]*c[1]),n[0],n[1],n[2]));
    const b = k*4; ix.push(b,b+1,b+2,b,b+2,b+3); });
  return makeMesh(new Float32Array(v), new Uint16Array(ix)); }
function genCone(seg){ const v = [], ix = [];
  for (let i = 0; i < seg; i++) { const a0 = i*2*Math.PI/seg, a1 = (i+1)*2*Math.PI/seg, am = (a0+a1)/2, nx = Math.cos(am)*0.894, nz = Math.sin(am)*0.894, b = v.length/6;
    v.push(0,1,0,nx,0.447,nz, Math.cos(a0),-1,Math.sin(a0),Math.cos(a0)*0.894,0.447,Math.sin(a0)*0.894, Math.cos(a1),-1,Math.sin(a1),Math.cos(a1)*0.894,0.447,Math.sin(a1)*0.894); ix.push(b,b+1,b+2); }
  const c = v.length/6; v.push(0,-1,0,0,-1,0);
  for (let i = 0; i < seg; i++) { const q = i*2*Math.PI/seg, r = (i+1)*2*Math.PI/seg, bb = v.length/6; v.push(Math.cos(q),-1,Math.sin(q),0,-1,0,Math.cos(r),-1,Math.sin(r),0,-1,0); ix.push(c,bb+1,bb); }
  return makeMesh(new Float32Array(v), new Uint16Array(ix)); }
function genTorus(su, sv){ const v = [], ix = [], R = 0.7, r = 0.3;
  for (let i = 0; i <= su; i++) { const u = i*2*Math.PI/su; for (let j = 0; j <= sv; j++) { const w = j*2*Math.PI/sv, cx = Math.cos(u), cz = Math.sin(u);
    v.push((R+r*Math.cos(w))*cx, r*Math.sin(w), (R+r*Math.cos(w))*cz, Math.cos(w)*cx, Math.sin(w), Math.cos(w)*cz); } }
  for (let i = 0; i < su; i++) for (let j = 0; j < sv; j++) { const a = i*(sv+1)+j, b = a+sv+1; ix.push(a,b,a+1,a+1,b,b+1); }
  return makeMesh(new Float32Array(v), new Uint16Array(ix)); }
function genQuad(){ return makeMesh(new Float32Array([-1,-1,0,0,0,1, 1,-1,0,0,0,1, -1,1,0,0,0,1, 1,1,0,0,0,1]), new Uint16Array([0,1,2,2,1,3])); }
function bindMesh(m){ gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.vertexAttribPointer(0,3,gl.FLOAT,false,24,0); gl.vertexAttribPointer(1,3,gl.FLOAT,false,24,12); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); }
function setAttribs(mask){ for (let i = 0; i < 5; i++) { if (mask & (1<<i)) gl.enableVertexAttribArray(i); else gl.disableVertexAttribArray(i); } }

// individual-draw mesh types, in draw order: sphere 768, torus 768, cube 12, cone 32, quad 2 triangles
const TYPE_TRIS = [768, 768, 12, 32, 2];
const INST_TRIS = 10000; // one instanced sphere = 50 x 100 x 2 triangles
const BLOB_TRIS = 2;     // one blob quad per character
const CHAR_TRIS = INST_TRIS + BLOB_TRIS;
function initResources(){
  progCache = {}; G = {}; C.alloc = [];
  G.types = [genSphere(16,24), genTorus(24,16), genCube(), genCone(16), genQuad()];
  G.types.forEach((m,i) => { if (m.tris !== TYPE_TRIS[i]) throw new Error('mesh type ' + i + ' has ' + m.tris + ' tris, expected ' + TYPE_TRIS[i]); });
  G.instMesh = genSphere(50,100); if (G.instMesh.tris !== INST_TRIS) throw new Error('instanced mesh tri count ' + G.instMesh.tris);
  G.ground = makeMesh(new Float32Array([-300,GROUND_Y,100,0,1,0, 300,GROUND_Y,100,0,1,0, -300,GROUND_Y,-500,0,1,0, 300,GROUND_Y,-500,0,1,0]), new Uint16Array([0,1,2,2,1,3]));
  G.blobQuad = makeMesh(new Float32Array([-1,0,-1,0,1,0, 1,0,-1,0,1,0, -1,0,1,0,1,0, 1,0,1,0,1,0]), new Uint16Array([0,2,1,1,2,3]));
  G.corner = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, G.corner); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
  G.ident = new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  G.applied = null; G.inst = null; G.indiv = null; G.part = null; G.prog = null;
  resetShadowFx();
  gameInit(); // game layer meshes (textures, layers and characters are built by gameSync from QUALITY)
}

// ---------- scene plan: exact draw / triangle accounting ----------
// Main camera pass = 1 ground draw (2 tris) + 1 instanced draw (K characters x 10,000 tris) + 1 instanced blob-shadow draw (K x 2 tris)
// + I individual draws + 1 particle draw. draws = 1 + 1 + 1 + I + 1 (particles on); geometry tris = 2 + K*10002 + sum(individual tris). Particle quads (2 tris each) and
// shadow-pass triangles are counted and reported SEPARATELY and are not part of the 4,000,000.
function solveIndiv(I, X){
  if (X % 2) return null;
  const e = (X/2) % 2, I2 = I - e, X2 = X - 2*e; if (I2 < 0) return null;
  const r = X2 - 12*I2; if (r < 0) return null; // 756*m + 20*c = r  (m big meshes of 768, c cones, rest cubes)
  let best = null, target = I2*0.45;
  for (let m = 0; m <= I2; m++) { const rem = r - 756*m; if (rem < 0) break; if (rem % 20) continue; const c = rem/20, b = I2 - m - c; if (b < 0) continue;
    if (!best || Math.abs(m - target) < Math.abs(best.m - target)) best = { m, c, b }; }
  if (!best) return null;
  const sph = Math.ceil(best.m/2), tor = best.m - sph;
  return { counts:[sph, tor, best.b, best.c, e] };
}
function planScene(D, T, P){
  const I = D - 3 - (P > 0 ? 1 : 0); if (I < 0) throw new Error('draws too low for plan'); // ground + instanced characters + blobs (+ particles)
  const base = Math.floor((T - 2) / 2 / CHAR_TRIS);
  for (let off = 0; off <= base + 5; off++) for (const k of (off ? [base-off, base+off] : [base])) {
    if (k < 0) continue; const X = T - 2 - k*CHAR_TRIS; if (X < 0) continue;
    const r = solveIndiv(I, X); if (r) return { K:k, I, counts:r.counts };
  }
  throw new Error('No exact plan for draws=' + D + ' tris=' + T);
}
function scatter(n, cov, seed){
  const rnd = mulberry32(seed), tx = Math.tan(FOVY/2)*(W/H), ty = Math.tan(FOVY/2), focal = (H/2)/Math.tan(FOVY/2);
  const rPx = Math.sqrt(cov*W*H/(Math.PI*Math.max(1,n))), cp = Math.cos(PITCH), sp = Math.sin(PITCH), out = new Float32Array(n*8);
  for (let i = 0; i < n; i++) { const d = 6 + rnd()*26, u = (rnd()*2-1)*1.08, v = (rnd()*2-1)*1.08, cx = u*d*tx, cy = v*d*ty, r = rPx*d/focal;
    let wy = cy*cp - d*sp; const wz = -cy*sp - d*cp; if (wy < GROUND_Y + r) wy = GROUND_Y + r;
    const c = hsv(rnd(), 0.45+0.35*rnd(), 0.55+0.4*rnd()), o = i*8;
    out[o]=cx; out[o+1]=wy; out[o+2]=wz; out[o+3]=r; out[o+4]=c[0]; out[o+5]=c[1]; out[o+6]=c[2]; out[o+7]=rnd(); }
  return out; }
function genLights(){
  const rnd = mulberry32(777), a = [], tx = Math.tan(FOVY/2)*(W/H), ty = Math.tan(FOVY/2), cp = Math.cos(PITCH), sp = Math.sin(PITCH);
  for (let i = 0; i < LIGHT_HARD_CAP; i++) { const d = 5 + rnd()*26, u = rnd()*2-1, v = rnd()*2-1, cx = u*d*tx, cy = v*d*ty;
    const wy = cy*cp - d*sp, wz = -cy*sp - d*cp, c = hsv(rnd(), 0.55+0.4*rnd(), 1);
    a.push({ x:cx, y:Math.max(wy, GROUND_Y+1.2), z:wz, sp:0.3+rnd()*0.7, ph:rnd()*6.28, c }); }
  return a; }
const lightTexData = new Float32Array(LIGHT_HARD_CAP * 2 * 4);
function ensureLightTex(){
  if (G.lightTex) return G.lightTex;
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, LIGHT_HARD_CAP, 2);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  G.lightTex = t; return t;
}
function updateLights(n, time){
  const k = n <= 3 ? 1.0 : 1.8/Math.sqrt(n);
  const row1 = LIGHT_HARD_CAP * 4;
  for (let i = 0; i < n; i++) { const L = LIGHTS[i], o = i*4;
    lightTexData[o] = L.x + Math.sin(time*L.sp+L.ph)*3;
    lightTexData[o+1] = Math.max(L.y + Math.sin(time*L.sp*1.3+L.ph*2)*1.5, GROUND_Y+0.8);
    lightTexData[o+2] = L.z + Math.cos(time*L.sp+L.ph)*3;
    lightTexData[o+3] = 14;
    lightTexData[row1+o] = L.c[0]*k; lightTexData[row1+o+1] = L.c[1]*k; lightTexData[row1+o+2] = L.c[2]*k; lightTexData[row1+o+3] = 1; }
  gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, ensureLightTex());
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LIGHT_HARD_CAP, 2, gl.RGBA, gl.FLOAT, lightTexData);
}


// =====================================================================================
// GAME LAYER, GL side (game-scene.html only). Everything is procedural STAND-IN art of realistic size.
//  * Textured materials: per material one color (sRGB) + one tangent-space normal texture, RGBA8, full mip chain, trilinear
//    (+4x anisotropic when available). Sizes 2048/1024/512/256. Drawn on instanced rock props (768 tris each), one draw per material.
//  * See-through layers: smoke sheets, water planes, glass panes, foliage card clusters (48 cards). Alpha blended, depthWrite OFF,
//    depth test ON, sorted back to front by distance from the camera EVERY frame, one draw per layer.
//  * Characters: a 56-bone humanoid skeleton, about 12k triangles, 4 bone slots per vertex (2 non-zero), skinned in the vertex
//    shader from an RGBA32F bone texture (texelFetch). A procedural walk cycle recomputes all 56 bone matrices per character on the
//    CPU every frame and uploads them. Characters cast shadows into the shadow maps and get a blob shadow (Art floor: nothing floats).
//  * Counted per frame by the GL wrappers under game_* (kept separate from the budget-scene counters, which still check exactly).
// =====================================================================================
function buildSkeleton(){
  const B = [], add = (name, parent, head, tail, r, seg, rings, role, side, fi) => { B.push({ name, parent, head, tail, r, seg, rings, role, side:side || 0, fi:fi || 0 }); return B.length - 1; };
  const root = add('root', -1, [0,0,0], null, 0, 0, 0, 'root');
  const hips = add('hips', root, [0,0.95,0], [0,1.05,0], 0.15, 20, 10, 'hips');
  const s1 = add('spine1', hips, [0,1.05,0], [0,1.18,0], 0.14, 20, 10, 'spine');
  const s2 = add('spine2', s1, [0,1.18,0], [0,1.32,0], 0.15, 20, 10, 'spine');
  const ch = add('chest', s2, [0,1.32,0], [0,1.45,0], 0.16, 20, 10, 'spine');
  const nk = add('neck', ch, [0,1.45,0], [0,1.55,0], 0.055, 20, 10, 'neck');
  const hd = add('head', nk, [0,1.55,0], [0,1.80,0], 0.105, 20, 10, 'head');
  add('jaw', hd, [0,1.59,0.02], [0,1.60,0.10], 0.035, 20, 10, 'jaw');
  add('eye.L', hd, [0.035,1.67,0.085], [0.035,1.67,0.105], 0.016, 8, 2, 'eye', 1);
  add('eye.R', hd, [-0.035,1.67,0.085], [-0.035,1.67,0.105], 0.016, 8, 2, 'eye', -1);
  for (const s of [1, -1]) { const S = s > 0 ? '.L' : '.R';
    const cl = add('clavicle'+S, ch, [s*0.03,1.42,0], [s*0.18,1.43,0], 0.05, 20, 10, 'clav', s);
    const ua = add('upperarm'+S, cl, [s*0.19,1.42,0], [s*0.22,1.14,0], 0.048, 20, 10, 'upperarm', s);
    const fa = add('forearm'+S, ua, [s*0.22,1.14,0], [s*0.23,0.88,0], 0.04, 20, 10, 'forearm', s);
    const ha = add('hand'+S, fa, [s*0.23,0.88,0], [s*0.235,0.80,0], 0.035, 20, 10, 'hand', s);
    for (let f = 0; f < 5; f++) { const z = -0.03 + f*0.015, x0 = s*(f === 0 ? 0.215 : 0.235), len = f === 0 ? 0.03 : 0.028; let par = ha, y = 0.80;
      for (let p = 0; p < 3; p++) { const ty = y - len*(1 - p*0.15); par = add('finger' + f + '.' + (p+1) + S, par, [x0,y,z], [x0,ty,z], 0.009 - p*0.001, 8, 3, 'finger', s, f); y = ty; } }
    const th = add('thigh'+S, hips, [s*0.09,0.95,0], [s*0.10,0.52,0], 0.075, 20, 10, 'thigh', s);
    const sh = add('shin'+S, th, [s*0.10,0.52,0], [s*0.10,0.09,0], 0.055, 20, 10, 'shin', s);
    const ft = add('foot'+S, sh, [s*0.10,0.09,0], [s*0.10,0.04,0.13], 0.045, 20, 10, 'foot', s);
    add('toe'+S, ft, [s*0.10,0.04,0.13], [s*0.10,0.03,0.20], 0.03, 20, 10, 'toe', s);
  }
  return B; }
const SKEL = buildSkeleton();
const UVS = { 2048:3, 1024:2, 512:1.5, 256:1 };
const PAT = {}; // CPU pixel data per texture size, generated once and reused for every material of that size
function tileNoise(N, cells, seed){ const rnd = mulberry32(seed), g = new Float32Array(cells*cells); for (let i = 0; i < g.length; i++) g[i] = rnd();
  const out = new Float32Array(N*N), sc = cells/N;
  for (let y = 0; y < N; y++) { const fy = y*sc, iy = Math.floor(fy), ty = fy - iy, sy = ty*ty*(3-2*ty), y0 = (iy % cells)*cells, y1 = ((iy+1) % cells)*cells;
    for (let x = 0; x < N; x++) { const fx = x*sc, ix = Math.floor(fx), tx = fx - ix, sx = tx*tx*(3-2*tx), x0 = ix % cells, x1 = (ix+1) % cells;
      const a = g[y0+x0], b = g[y0+x1], c = g[y1+x0], d = g[y1+x1], top = a + (b-a)*sx; out[y*N+x] = top + ((c + (d-c)*sx) - top)*sy; } }
  return out; }
function pattern(N){ if (PAT[N]) return PAT[N];
  const h = new Float32Array(N*N); let amp = 1, tot = 0;
  for (let o = 0, cells = 8; o < 4 && cells <= N; o++, cells *= 2) { const n = tileNoise(N, cells, 1000 + N + o); for (let i = 0; i < h.length; i++) h[i] += n[i]*amp; tot += amp; amp *= 0.5; }
  const bw = N/8, col = new Uint8Array(N*N*4), nrm = new Uint8Array(N*N*4);
  for (let y = 0; y < N; y++) { const row = Math.floor(y/bw), my = Math.min(y % bw, bw - y % bw);
    for (let x = 0; x < N; x++) { const i = y*N + x, bx = (x + (row % 2)*bw/2) % N, mx = Math.min(bx % bw, bw - bx % bw), m = Math.min(mx, my)/(bw*0.06), mort = m < 1 ? 1 - m : 0;
      const v = h[i]/tot*(1 - 0.6*mort) - 0.25*mort; h[i] = v; const o = i*4;
      col[o] = Math.max(0, Math.min(255, 70 + 150*v)); col[o+1] = Math.max(0, Math.min(255, 64 + 135*v)); col[o+2] = Math.max(0, Math.min(255, 55 + 115*v)); col[o+3] = 255; } }
  const k = N*0.04;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const i = y*N + x, dx = (h[y*N + (x+1) % N] - h[y*N + (x+N-1) % N])*k, dy = (h[((y+1) % N)*N + x] - h[((y+N-1) % N)*N + x])*k, l = Math.hypot(dx, dy, 1), o = i*4;
    nrm[o] = (-dx/l*0.5 + 0.5)*255; nrm[o+1] = (-dy/l*0.5 + 0.5)*255; nrm[o+2] = (1/l*0.5 + 0.5)*255; nrm[o+3] = 255; }
  return (PAT[N] = { col, nrm }); }
function smokeData(N){ const a = tileNoise(N, 8, 77), b = tileNoise(N, 32, 78), d = new Uint8Array(N*N*4);
  for (let i = 0; i < N*N; i++) { const v = Math.max(0, Math.min(1, (a[i]*0.7 + b[i]*0.3 - 0.3)*1.8)); d[i*4] = d[i*4+1] = d[i*4+2] = 255; d[i*4+3] = v*255; } return d; }
function foliageData(N){ const d = new Uint8Array(N*N*4), rnd = mulberry32(55);
  for (let k = 0; k < 70; k++) { const cx = rnd()*N, cy = N*0.1 + rnd()*N*0.85, rx = N*(0.04 + rnd()*0.05), ry = rx*(0.4 + rnd()*0.3), an = rnd()*Math.PI, ca = Math.cos(an), sa = Math.sin(an), g = 0.35 + rnd()*0.4;
    for (let y = Math.max(0, Math.floor(cy - rx)); y < Math.min(N, Math.ceil(cy + rx)); y++) for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(N, Math.ceil(cx + rx)); x++) {
      const px = x - cx, py = y - cy, u = (px*ca + py*sa)/rx, v = (-px*sa + py*ca)/ry; if (u*u + v*v > 1) continue; const o = (y*N + x)*4;
      d[o] = 20 + 40*g; d[o+1] = 60 + 120*g; d[o+2] = 20 + 30*g; d[o+3] = 255; } }
  return d; }
function makeTex(s, data){ const g = G.game, t = gl.createTexture(), lv = Math.floor(Math.log2(s)) + 1; gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, lv, gl.RGBA8, s, s); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, s, s, gl.RGBA, gl.UNSIGNED_BYTE, data); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  if (g.anisoExt && g.aniso > 1) gl.texParameterf(gl.TEXTURE_2D, g.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, g.aniso);
  g.texAllocs = (g.texAllocs || 0) + 1; return t; }
function buildSkinMesh(){ const P = [], J = [], Wt = [], I = [];
  SKEL.forEach((b, bi) => { if (!b.tail) return;
    const h = b.head, t = b.tail, a = [t[0]-h[0], t[1]-h[1], t[2]-h[2]], L = Math.hypot(a[0], a[1], a[2]), d = [a[0]/L, a[1]/L, a[2]/L];
    const u = norm3(Math.abs(d[1]) < 0.9 ? cross3(d, [0,1,0]) : cross3(d, [1,0,0])), w = cross3(d, u), S = b.seg, R = b.rings, par = b.parent > 0 ? b.parent : bi, base = P.length/6;
    for (let k = 0; k <= R; k++) { const tt = k/R, wp = tt < 0.3 ? 0.5*(1 - tt/0.3) : 0, rr = b.r*(1 - 0.12*tt);
      for (let j = 0; j <= S; j++) { const an = j/S*Math.PI*2, ca = Math.cos(an), sa = Math.sin(an), n = [u[0]*ca + w[0]*sa, u[1]*ca + w[1]*sa, u[2]*ca + w[2]*sa];
        P.push(h[0] + a[0]*tt + n[0]*rr, h[1] + a[1]*tt + n[1]*rr, h[2] + a[2]*tt + n[2]*rr, n[0], n[1], n[2]); J.push(bi, par, 0, 0); Wt.push(1 - wp, wp, 0, 0); } }
    for (let k = 0; k < R; k++) for (let j = 0; j < S; j++) { const a0 = base + k*(S+1) + j, b0 = a0 + S + 1; I.push(a0, a0+1, b0, a0+1, b0+1, b0); }
    const c0 = P.length/6; P.push(h[0] - d[0]*b.r*0.5, h[1] - d[1]*b.r*0.5, h[2] - d[2]*b.r*0.5, -d[0], -d[1], -d[2]); J.push(bi, par, 0, 0); Wt.push(0.5, 0.5, 0, 0);
    const c1 = P.length/6; P.push(t[0] + d[0]*b.r*0.4, t[1] + d[1]*b.r*0.4, t[2] + d[2]*b.r*0.4, d[0], d[1], d[2]); J.push(bi, bi, 0, 0); Wt.push(1, 0, 0, 0);
    const last = base + R*(S+1); for (let j = 0; j < S; j++) { I.push(c0, base+j+1, base+j); I.push(c1, last+j, last+j+1); }
  });
  const m = makeMesh(new Float32Array(P), new Uint16Array(I));
  m.jbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.jbo); gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(J), gl.STATIC_DRAW);
  m.wbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.wbo); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(Wt), gl.STATIC_DRAW);
  m.verts = P.length/6; return m; }
function buildRock(){ const lat = 16, lon = 24, V = [], I = [], rnd = mulberry32(31), bump = [];
  for (let k = 0; k < 6; k++) bump.push([norm3([rnd()*2-1, rnd()*2-1, rnd()*2-1]), 0.08 + rnd()*0.1]);
  for (let i = 0; i <= lat; i++) { const th = i*Math.PI/lat, st = Math.sin(th), ct = Math.cos(th);
    for (let j = 0; j <= lon; j++) { const ph = j*2*Math.PI/lon, n = [st*Math.cos(ph), ct, st*Math.sin(ph)]; let r = 1;
      bump.forEach(([bd, a]) => { r += a*Math.pow(Math.max(0, n[0]*bd[0] + n[1]*bd[1] + n[2]*bd[2]), 3); }); if (n[1] < -0.3) r *= 0.9;
      V.push(n[0]*r, n[1]*r, n[2]*r, n[0], n[1], n[2], j/lon*2, i/lat, -Math.sin(ph), 0, Math.cos(ph), 1); } }
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) { const a = i*(lon+1) + j, b = a + lon + 1; I.push(a, b, a+1, a+1, b, b+1); }
  const m = {}; m.vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(V), gl.STATIC_DRAW);
  m.ibo = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(I), gl.STATIC_DRAW); m.count = I.length; m.tris = I.length/3; return m; }
function gameInit(){
  const g = G.game = { bonesPerChar:SKEL.length, texPool:new Map(), mats:[], props:null, chars:null, layers:[], layerTex:{}, boneTex:null, texMBLive:0, aniso:0, layerInfo:null };
  const ext = gl.getExtension('EXT_texture_filter_anisotropic'); if (ext) { g.anisoExt = ext; g.aniso = Math.min(4, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)); }
  g.skin = buildSkinMesh(); g.rock = buildRock(); g.quad = genQuad(); g.blobBuf = gl.createBuffer();
  if (g.skin.tris < 5000 || g.skin.tris > 15000) throw new Error('character mesh has ' + g.skin.tris + ' tris (want 5k-15k)');
}
function syncTextures(t){ const g = G.game, mp = materialPlan(t), want = [];
  TEX_SIZES.forEach(s => { for (let i = 0; i < mp.mats[s]; i++) want.push(s + '_' + i); });
  for (const [k, m] of g.texPool) if (!want.includes(k)) { gl.deleteTexture(m.alb); gl.deleteTexture(m.nrm); g.texPool.delete(k); }
  g.mats = want.map(k => { let m = g.texPool.get(k); if (!m) { const s = +k.split('_')[0], i = +k.split('_')[1], p = pattern(s), rnd = mulberry32(s*31 + i*7 + 3);
    m = { key:k, size:s, alb:makeTex(s, p.col), nrm:makeTex(s, p.nrm), tint:hsv(rnd(), 0.2 + 0.3*rnd(), 0.85 + 0.15*rnd()), uv:[rnd(), rnd()] }; g.texPool.set(k, m); } return m; });
  if (g.props) gl.deleteBuffer(g.props.buf); g.props = null; if (!mp.props) return;
  const n = mp.props, sc = scatter(n, 0.35, 5151), order = [...Array(n).keys()].sort((a,b) => sc[b*8+3] - sc[a*8+3]), inst = new Float32Array(n*8), nm = g.mats.length, per = [], start = [0];
  for (let k = 0; k < nm; k++) per.push(Math.floor(n/nm) + (k < n % nm ? 1 : 0)); per.forEach((c,k) => start.push(start[k] + c));
  order.forEach((src, dst) => { const r = sc[src*8+3]*1.6, q = dst*8; inst[q] = sc[src*8]; inst[q+1] = GROUND_Y + r*0.55; inst[q+2] = sc[src*8+2]; inst[q+3] = r;
    inst[q+4] = sc[src*8+7]*6.2831853; inst[q+5] = sc[src*8+4]; inst[q+6] = sc[src*8+5]; inst[q+7] = sc[src*8+6]; });
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW); g.props = { buf, n, per, start }; }
function quadCover(vp, c, r, u){ let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
  for (const [a, b] of [[-1,-1],[1,-1],[-1,1],[1,1]]) { const p = [c[0] + r[0]*a + u[0]*b, c[1] + r[1]*a + u[1]*b, c[2] + r[2]*a + u[2]*b];
    const w = Math.max(0.05, vp[3]*p[0] + vp[7]*p[1] + vp[11]*p[2] + vp[15]), x = (vp[0]*p[0] + vp[4]*p[1] + vp[8]*p[2] + vp[12])/w, y = (vp[1]*p[0] + vp[5]*p[1] + vp[9]*p[2] + vp[13])/w;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const cx = Math.max(0, Math.min(1, x1) - Math.max(-1, x0)), cy = Math.max(0, Math.min(1, y1) - Math.max(-1, y0)); return cx*cy/4; }
function syncLayers(n){ const g = G.game; if (g.layerBuf) { gl.deleteBuffer(g.layerBuf); g.layerBuf = null; } g.layers = []; g.layerInfo = null; if (n <= 0) return;
  if (!g.layerTex.smoke) { g.layerTex.smoke = makeTex(512, smokeData(512)); g.layerTex.foliage = makeTex(512, foliageData(512)); }
  const mix = layerMix(n), types = []; ['smoke','water','glass','foliage'].forEach((tp, ti) => { for (let i = 0; i < mix[tp]; i++) types.push(ti); });
  const rnd = mulberry32(2024); for (let i = types.length - 1; i > 0; i--) { const j = Math.floor(rnd()*(i+1)); const x = types[i]; types[i] = types[j]; types[j] = x; }
  const tx = Math.tan(FOVY/2)*(W/H), ty = Math.tan(FOVY/2), cp = Math.cos(PITCH), sp = Math.sin(PITCH), at = (u, v, d) => { const cx = u*d*tx, cy = v*d*ty; return [cx, cy*cp - d*sp, -cy*sp - d*cp]; };
  const vp0 = mul(camProj, lookAt([0,0,0], [0,-sp,-cp], [0,1,0])), cards = []; let wk = 0, cover = 0;
  types.forEach((ti, i) => { const d = 5 + 29*(i + 0.5)/types.length + (rnd() - 0.5)*0.8, L = { type:ti, cards:0, first:0, cover:0 };
    if (ti === 0) { L.c = at(rnd()*0.6 - 0.3, rnd()*0.5 - 0.35, d); L.r = [0.30*d,0,0]; L.u = [0,0.32*d,0]; L.cover = quadCover(vp0, L.c, L.r, L.u); }
    else if (ti === 1) { L.c = [0, GROUND_Y + 0.05 + 0.012*(wk++), -d]; L.r = [0.45*d,0,0]; L.u = [0,0,0.3*d]; L.cover = quadCover(vp0, L.c, L.r, L.u); }
    else if (ti === 2) { L.c = at(rnd()*1.2 - 0.6, rnd()*0.4 - 0.2, d); L.r = [0.11*d,0,0]; L.u = [0,0.2*d,0]; L.cover = quadCover(vp0, L.c, L.r, L.u); }
    else { const a = at(0, 0, d); L.c = [a[0], GROUND_Y, a[2]]; L.r = [0,0,0]; L.u = [0,0,0]; L.first = cards.length/8; L.cards = GAME_BASE.cardsPerFoliage;
      for (let k = 0; k < L.cards; k++) { const s = 0.6 + rnd()*0.9, ox = (rnd()*2 - 1)*0.26*d, oz = (rnd()*2 - 1)*1.5; cards.push(ox, s, oz, s, rnd()*6.2831853, rnd()*6.2831853, 0.75 + 0.25*rnd(), 0);
        L.cover += quadCover(vp0, [L.c[0] + ox, L.c[1] + s, L.c[2] + oz], [s,0,0], [0,s,0]); } }
    cover += L.cover; g.layers.push(L); });
  if (cards.length) { g.layerBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.layerBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cards), gl.STATIC_DRAW); }
  g.layerInfo = { total:n, by_type:mix, foliage_cards:cards.length/8, est_overdraw_screens:Math.round(cover*100)/100,
    overdraw_note:'estimate: sum over layers of the clipped screen bounding box of each sheet/card (foliage cards are partly transparent, so their real covered area is lower)' }; }
function syncChars(n){ const g = G.game; if (g.boneTex) { gl.deleteTexture(g.boneTex); g.boneTex = null; } g.chars = null; if (n <= 0) return;
  const rnd = mulberry32(8080), F = () => new Float32Array(n), ch = { n, cx:F(), cz:F(), rad:F(), th0:F(), av:F(), cad:F(), ph:F(), seed:F(), tint:new Float32Array(n*3), blob:new Float32Array(n*4) };
  const tx = Math.tan(FOVY/2)*(W/H);
  for (let c = 0; c < n; c++) { const d = 7 + rnd()*16, u = (rnd()*2 - 1)*0.75; ch.cx[c] = u*d*tx; ch.cz[c] = -d; ch.rad[c] = 0.8 + rnd()*1.4; ch.th0[c] = rnd()*6.2831853;
    ch.av[c] = (rnd() < 0.5 ? -1 : 1)*(1.3/ch.rad[c])*(0.8 + 0.4*rnd()); ch.cad[c] = 0.9 + rnd()*0.3; ch.ph[c] = rnd()*6.2831853; ch.seed[c] = rnd()*100;
    ch.tint.set(hsv(rnd(), 0.35 + 0.3*rnd(), 0.55 + 0.35*rnd()), c*3); }
  ch.bones = new Float32Array(n*SKEL.length*16); ch.world = new Float32Array(SKEL.length*16); ch.loc = new Float32Array(16);
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SKEL.length*4, n);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  g.boneTex = t; g.chars = ch; }
function gameSync(Qn){ const g = G.game; if (!g) return;
  if (g.k_tex !== Qn.texLoad) { syncTextures(Qn.texLoad); g.k_tex = Qn.texLoad; }
  if (g.k_lay !== Qn.layers) { syncLayers(Qn.layers); g.k_lay = Qn.layers; }
  if (g.k_chr !== Qn.chars) { syncChars(Qn.chars); g.k_chr = Qn.chars; }
  if (g.props) getProg({ kind:'tex', maxL:Qn.lights });
  if (g.chars) { getProg({ kind:'skin', maxL:Qn.lights }); getProg({ kind:'skindepth' }); getProg({ kind:'skinblob' }); }
  if (g.layers.length) for (let t = 0; t < 4; t++) getProg({ kind:'layer', lt:t });
  g.texMBLive = texInfo().total_mb; }
function setTRS(o, tx, ty, tz, rx, ry, rz){ const ca = Math.cos(rx), sa = Math.sin(rx), cb = Math.cos(ry), sb = Math.sin(ry), cc = Math.cos(rz), sc = Math.sin(rz); // R = Rz*Ry*Rx
  o[0] = cb*cc; o[1] = cb*sc; o[2] = -sb; o[3] = 0; o[4] = cc*sb*sa - sc*ca; o[5] = sc*sb*sa + cc*ca; o[6] = cb*sa; o[7] = 0;
  o[8] = cc*sb*ca + sc*sa; o[9] = sc*sb*ca - cc*sa; o[10] = cb*ca; o[11] = 0; o[12] = tx; o[13] = ty; o[14] = tz; o[15] = 1; }
function mulInto(o, oo, a, ao, b, bo){ for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[oo + c*4 + r] = a[ao + r]*b[bo + c*4] + a[ao + 4 + r]*b[bo + c*4 + 1] + a[ao + 8 + r]*b[bo + c*4 + 2] + a[ao + 12 + r]*b[bo + c*4 + 3]; }
const EUL = [0, 0, 0];
function boneEuler(b, ph, t, sd){ const s = b.side, sp = Math.sin(ph), off = s > 0 ? 0 : Math.PI; let x = 0, y = 0, z = 0;
  switch (b.role) {
    case 'hips': y = 0.12*sp; break; case 'spine': y = -0.05*sp; x = 0.03; break;
    case 'neck': y = 0.15*Math.sin(t*0.4 + sd); break; case 'head': y = 0.25*Math.sin(t*0.4 + sd); x = 0.08*Math.sin(t*0.7 + sd); break;
    case 'jaw': x = 0.12*(0.5 + 0.5*Math.sin(t*7 + sd)); break; case 'eye': y = 0.2*Math.sin(t*1.1 + sd); break;
    case 'clav': z = 0.03*sp*s; break; case 'upperarm': x = -0.35*sp*s; z = s*0.08; break; case 'forearm': x = -0.25 - 0.15*sp*s; break;
    case 'hand': x = 0.1*Math.sin(t*2 + sd); break; case 'finger': x = -(0.2 + 0.25*(0.5 + 0.5*Math.sin(t*1.5 + sd + b.fi))); break;
    case 'thigh': x = 0.45*sp*s; break; case 'shin': x = -0.35*(1 + Math.sin(ph + off + 1.2)); break;
    case 'foot': x = 0.2*Math.sin(ph + off + 1); break; case 'toe': x = 0.15*Math.max(0, Math.sin(ph + off + 2)); break; }
  EUL[0] = x; EUL[1] = y; EUL[2] = z; return EUL; }
function gameAnimate(time){ const g = G.game; if (!g || !g.chars) return; const ch = g.chars, NB = SKEL.length, Wm = ch.world, Lm = ch.loc, out = ch.bones;
  for (let c = 0; c < ch.n; c++) { const th = ch.th0[c] + time*ch.av[c], x = ch.cx[c] + Math.cos(th)*ch.rad[c], z = ch.cz[c] + Math.sin(th)*ch.rad[c];
    const hd = Math.atan2(-Math.sin(th)*ch.av[c], Math.cos(th)*ch.av[c]), ph = time*6.2831853*ch.cad[c] + ch.ph[c], sd = ch.seed[c];
    ch.blob[c*4] = x; ch.blob[c*4+1] = GROUND_Y + 0.42; ch.blob[c*4+2] = z; ch.blob[c*4+3] = 0.42;
    for (let b = 0; b < NB; b++) { const bn = SKEL[b];
      if (b === 0) { setTRS(Lm, x, GROUND_Y + 0.035*Math.abs(Math.sin(ph)) - 0.02, z, 0, hd, 0); Wm.set(Lm, 0); }
      else { const P = SKEL[bn.parent], e = boneEuler(bn, ph, time, sd); setTRS(Lm, bn.head[0] - P.head[0], bn.head[1] - P.head[1], bn.head[2] - P.head[2], e[0], e[1], e[2]); mulInto(Wm, b*16, Wm, bn.parent*16, Lm, 0); }
      const o = (c*NB + b)*16, w = b*16, h = bn.head; for (let k = 0; k < 12; k++) out[o+k] = Wm[w+k]; // skin = world x T(-bind head)
      out[o+12] = Wm[w+12] - (Wm[w]*h[0] + Wm[w+4]*h[1] + Wm[w+8]*h[2]); out[o+13] = Wm[w+13] - (Wm[w+1]*h[0] + Wm[w+5]*h[1] + Wm[w+9]*h[2]);
      out[o+14] = Wm[w+14] - (Wm[w+2]*h[0] + Wm[w+6]*h[1] + Wm[w+10]*h[2]); out[o+15] = 1; } }
  gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, g.boneTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NB*4, ch.n, gl.RGBA, gl.FLOAT, out);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.blobBuf); gl.bufferData(gl.ARRAY_BUFFER, ch.blob, gl.DYNAMIC_DRAW); g.boneUploads = (g.boneUploads || 0) + 1; }
function drawChars(p, main){ const g = G.game, m = g.skin, ch = g.chars;
  gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, g.boneTex); gl.uniform1i(U(p,'uBones'), 5);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.vertexAttribPointer(0,3,gl.FLOAT,false,24,0); gl.vertexAttribPointer(1,3,gl.FLOAT,false,24,12);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.jbo); gl.vertexAttribPointer(2,4,gl.UNSIGNED_BYTE,false,0,0); gl.bindBuffer(gl.ARRAY_BUFFER, m.wbo); gl.vertexAttribPointer(3,4,gl.FLOAT,false,0,0);
  gl.vertexAttribDivisor(2,0); gl.vertexAttribDivisor(3,0); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); setAttribs(15);
  const lc = U(p,'uChar'), lt = U(p,'uTint');
  for (let c = 0; c < ch.n; c++) { gl.uniform1i(lc, c); if (main) gl.uniform4f(lt, ch.tint[c*3], ch.tint[c*3+1], ch.tint[c*3+2], 1); gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0); } }
function gameShadowChars(vp){ const g = G.game; if (!g || !g.chars) return; const p = getProg({ kind:'skindepth' }); gl.useProgram(p); gl.uniformMatrix4fv(U(p,'uVP'), false, vp); drawChars(p, false); }
function gameDrawOpaque(time){ const g = G.game, Qa = G.appliedQ; if (!g) return;
  if (g.props && g.props.n) { const p = getProg({ kind:'tex', maxL:Qa.lights }), m = g.rock; gl.useProgram(p); setCommon(p, time); gl.uniform1i(U(p,'uAlb'), 3); gl.uniform1i(U(p,'uNrm'), 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.vbo); gl.vertexAttribPointer(0,3,gl.FLOAT,false,48,0); gl.vertexAttribPointer(1,3,gl.FLOAT,false,48,12); gl.vertexAttribPointer(2,2,gl.FLOAT,false,48,24); gl.vertexAttribPointer(3,4,gl.FLOAT,false,48,32);
    gl.vertexAttribDivisor(2,0); gl.vertexAttribDivisor(3,0); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.ibo); setAttribs(31); gl.enableVertexAttribArray(5); gl.vertexAttribDivisor(4,1); gl.vertexAttribDivisor(5,1);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.props.buf);
    g.mats.forEach((mt, k) => { const n = g.props.per[k]; if (!n) return; const off = g.props.start[k]*32;
      gl.vertexAttribPointer(4,4,gl.FLOAT,false,32,off); gl.vertexAttribPointer(5,4,gl.FLOAT,false,32,off + 16);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, mt.alb); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, mt.nrm);
      gl.uniform3f(U(p,'uTint'), mt.tint[0], mt.tint[1], mt.tint[2]); gl.uniform4f(U(p,'uUV'), UVS[mt.size], UVS[mt.size], mt.uv[0], mt.uv[1]);
      gl.drawElementsInstanced(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0, n); });
    gl.disableVertexAttribArray(5); gl.disableVertexAttribArray(4); gl.vertexAttribDivisor(4,0); gl.vertexAttribDivisor(5,0); }
  if (g.chars) { const p = getProg({ kind:'skin', maxL:Qa.lights }); gl.useProgram(p); setCommon(p, time); drawChars(p, true); } }
function gameDrawSkinBlobs(){ const g = G.game; if (!g || !g.chars) return; const p = getProg({ kind:'skinblob' }); gl.useProgram(p);
  gl.disable(gl.CULL_FACE); gl.depthMask(false); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.uniformMatrix4fv(U(p,'uVP'), false, camVP); gl.uniform1f(U(p,'uStrength'), Math.max(0.35, FX.blob.strength)); gl.uniform1f(U(p,'uScale'), FX.blob.scale);
  bindMesh(G.blobQuad); gl.bindBuffer(gl.ARRAY_BUFFER, g.blobBuf); gl.vertexAttribPointer(2,4,gl.FLOAT,false,16,0); gl.vertexAttribDivisor(2,1); setAttribs(5);
  gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, g.chars.n);
  gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LESS); gl.enable(gl.CULL_FACE); }
function gameDrawLayers(time){ const g = G.game; if (!g || !g.layers.length) return;
  const L = g.layers, ord = g.layerOrder || (g.layerOrder = []); ord.length = 0;
  for (let i = 0; i < L.length; i++) { const c = L[i].c; L[i].dist = c[0]*c[0] + c[1]*c[1] + c[2]*c[2]; ord.push(i); }
  ord.sort((a, b) => L[b].dist - L[a].dist); // back to front, every frame
  gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  bindMesh(g.quad); let cur = -1, p = null;
  for (const i of ord) { const ly = L[i];
    if (ly.type !== cur) { cur = ly.type; p = getProg({ kind:'layer', lt:cur }); gl.useProgram(p); gl.uniformMatrix4fv(U(p,'uVP'), false, camVP); gl.uniform1f(U(p,'uTime'), time);
      gl.uniform3f(U(p,'uFog'), FOG[0], FOG[1], FOG[2]); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, cur === 3 ? g.layerTex.foliage : g.layerTex.smoke); gl.uniform1i(U(p,'uTex'), 3); }
    gl.uniform3fv(U(p,'uC'), ly.c); gl.uniform3fv(U(p,'uR'), ly.r); gl.uniform3fv(U(p,'uU'), ly.u); gl.uniform4f(U(p,'uParam'), i*0.137, i*0.071, 0, 0);
    if (ly.type === 3) { gl.bindBuffer(gl.ARRAY_BUFFER, g.layerBuf); gl.vertexAttribPointer(2,4,gl.FLOAT,false,32,ly.first*32); gl.vertexAttribPointer(3,4,gl.FLOAT,false,32,ly.first*32 + 16);
      gl.vertexAttribDivisor(2,1); gl.vertexAttribDivisor(3,1); setAttribs(13); gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, ly.cards); }
    else { setAttribs(1); gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0); } }
  gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LESS); gl.enable(gl.CULL_FACE); }
function gameExpected(){ const g = G.game; if (!g) return null; const nl = g.layers.length, fol = g.layers.filter(l => l.type === 3).length, nc = g.chars ? g.chars.n : 0;
  return { game_tex_draws:g.props ? g.mats.length : 0, game_tex_instances:g.props ? g.props.n : 0, game_skin_draws:nc, game_skin_blob_instances:nc, game_bones_drawn:nc*SKEL.length,
    game_layer_draws:nl, game_layer_instances:nl - fol + fol*GAME_BASE.cardsPerFoliage }; }
function gameCounts(l){ const o = {}; if (!l) return o; for (const k in l) if (k.indexOf('game_') === 0) o[k] = l[k]; return o; }
function texInfo(){ const g = G.game || {}, by = {}; let mb = 0, mbx = 0, n = 0;
  (g.mats || []).forEach(m => { const k = m.size; by[k] = by[k] || { size:k, materials:0, textures:0, mb_each:Math.round(texMB(k)*100)/100, mb_total:0 }; by[k].materials++; by[k].textures += 2;
    by[k].mb_total = Math.round((by[k].mb_total + 2*texMB(k))*100)/100; mb += 2*texMB(k); mbx += 2*texMBExact(k); n += 2; });
  const lt = g.layerTex && g.layerTex.smoke ? 2 : 0, ltMB = lt*texMB(512), bone = g.chars ? SKEL.length*4*g.chars.n*16/MIB : 0, R = x => Math.round(x*100)/100;
  return { art:ART, formula:'per texture: width x height x 4 bytes x 1.33 (mip chain); MB = 1,048,576 bytes',
    kinds:'color (sRGB-encoded RGBA8) + tangent-space normal (RGBA8) per material, full mip chain, trilinear' + (g.aniso > 1 ? ', ' + g.aniso + 'x anisotropic' : ''),
    by_size:TEX_SIZES.filter(s => by[s]).map(s => by[s]), material_textures:n, material_textures_mb:R(mb), material_textures_mb_exact_mips:R(mbx),
    layer_textures:lt, layer_textures_mb:R(ltMB), bone_texture_mb:Math.round(bone*1000)/1000, total_mb:R(mb + ltMB + bone), textured_props:g.props ? g.props.n : 0, prop_tris_each:768,
    note:'Pixel data is generated once per size on the CPU, then uploaded into its own GPU texture per material (every material is a separate allocation). Uncompressed RGBA8 is the worst case; shipped art would likely use ASTC.' }; }
function gameExport(){ const g = G.game || {}, Qa = G.appliedQ || QUALITY;
  return { art:ART, art_note:'Every category is procedural same-size STAND-IN art. Asset loading is disabled (the art seats are stopped).',
    state:{ texLoad:Qa.texLoad, layers:Qa.layers, chars:Qa.chars }, textures:texInfo(),
    see_through_layers:Object.assign({ art:ART, depth_write:false, blend:'SRC_ALPHA, ONE_MINUS_SRC_ALPHA', sort:'back to front by distance from the camera, every frame' }, g.layerInfo || { total:0 }),
    characters:{ art:ART, count:g.chars ? g.chars.n : 0, bones_per_character:SKEL.length, total_bones:g.chars ? g.chars.n*SKEL.length : 0, tris_per_character:g.skin ? g.skin.tris : null, vertices_per_character:g.skin ? g.skin.verts : null,
      influences_per_vertex:'4 slots (2 non-zero)', skinning:'GPU: the vertex shader blends 4 bone matrices fetched from an RGBA32F bone texture (texelFetch)',
      animation:'procedural walk cycle; all bone matrices recomputed on the CPU and uploaded every frame', casts_shadows:true, blob_shadow:true, bone_texture_uploads:g.boneUploads || 0 },
    counted_last_frame:gameCounts(C.last), game_logic_hook:HOOK }; }
const VS_TEX = `
attribute vec3 aPos; attribute vec3 aNrm; attribute vec2 aUV; attribute vec4 aTan; attribute vec4 aTI; attribute vec4 aTR;
uniform mat4 uVP; uniform vec3 uTint; uniform vec4 uUV;
varying vec3 vN; varying vec3 vW; varying vec3 vCol; varying vec2 vUV; varying vec3 vT; varying float vTS;
void main(){ float c=cos(aTR.x); float s=sin(aTR.x);
  vec3 p=vec3(c*aPos.x+s*aPos.z,aPos.y,-s*aPos.x+c*aPos.z); vec3 n=vec3(c*aNrm.x+s*aNrm.z,aNrm.y,-s*aNrm.x+c*aNrm.z); vec3 t=vec3(c*aTan.x+s*aTan.z,aTan.y,-s*aTan.x+c*aTan.z);
  vW=p*aTI.w+aTI.xyz; vN=n; vT=t; vTS=aTan.w; vUV=aUV*uUV.xy+uUV.zw; vCol=uTint*(0.75+0.5*aTR.yzw); gl_Position=uVP*vec4(vW,1.0); }`;
const VS_SKIN = `
attribute vec3 aPos; attribute vec3 aNrm; attribute vec4 aJoint; attribute vec4 aWeight;
uniform mat4 uVP; uniform highp sampler2D uBones; uniform int uChar; uniform vec4 uTint;
varying vec3 vN; varying vec3 vW; varying vec3 vCol;
mat4 boneM(float j){ int x=int(j+0.5)*4; return mat4(texelFetch(uBones,ivec2(x,uChar),0),texelFetch(uBones,ivec2(x+1,uChar),0),texelFetch(uBones,ivec2(x+2,uChar),0),texelFetch(uBones,ivec2(x+3,uChar),0)); }
void main(){ mat4 sk=boneM(aJoint.x)*aWeight.x+boneM(aJoint.y)*aWeight.y+boneM(aJoint.z)*aWeight.z+boneM(aJoint.w)*aWeight.w;
  vec4 w=sk*vec4(aPos,1.0); vN=mat3(sk)*aNrm; vW=w.xyz; vCol=uTint.rgb; gl_Position=uVP*w; }`;
const VS_LAYER = `
attribute vec3 aPos; attribute vec4 aInst; attribute vec4 aCol;
uniform mat4 uVP; uniform vec3 uC; uniform vec3 uR; uniform vec3 uU; uniform float uTime;
varying vec2 vUV; varying vec3 vW; varying vec4 vP;
void main(){ vec3 c=uC; vec3 r=uR; vec3 u=uU; vP=vec4(0.0);
#if LT==3
  float s=aInst.w; float a=aCol.x+sin(uTime*1.3+aCol.y)*0.06; c=uC+aInst.xyz; r=vec3(cos(a),0.0,sin(a))*s; u=vec3(sin(uTime*1.7+aCol.y)*0.04*s,s,0.0); vP=aCol;
#endif
  vec3 w=c+r*aPos.x+u*aPos.y; vUV=aPos.xy*0.5+0.5; vW=w; gl_Position=uVP*vec4(w,1.0); }`;
const FS_LAYER = `
varying vec2 vUV; varying vec3 vW; varying vec4 vP; uniform sampler2D uTex; uniform float uTime; uniform vec3 uFog; uniform vec4 uParam;
void main(){ vec2 c=vUV*2.0-1.0; vec4 col;
#if LT==0
  float n=texture2D(uTex,vUV*1.3+vec2(uTime*0.02,uTime*0.01)+uParam.xy).a; float n2=texture2D(uTex,vUV*2.7-vec2(uTime*0.015,0.0)).a;
  float e=1.0-smoothstep(0.55,1.0,length(c)); col=vec4(vec3(0.62,0.64,0.66),(n*0.7+n2*0.3)*e*0.42);
#elif LT==1
  float r=sin(vW.x*1.7+uTime*1.3)*sin(vW.z*2.1-uTime*1.1); vec3 V=normalize(-vW); float fr=pow(1.0-abs(V.y),3.0);
  col=vec4(mix(vec3(0.05,0.22,0.28),vec3(0.55,0.70,0.80),fr)+r*0.04,0.35+0.3*fr);
#elif LT==2
  float edge=step(0.94,max(abs(c.x),abs(c.y))); float streak=smoothstep(0.03,0.0,abs(c.x+c.y*0.6-0.3))*0.25;
  col=vec4(vec3(0.75,0.85,0.90)+streak,0.14+0.6*edge+streak);
#else
  vec4 t=texture2D(uTex,vUV); if(t.a<0.02) discard; col=vec4(t.rgb*vP.z,t.a*0.92);
#endif
  float fg=1.0-exp(-length(vW)*0.0085); col.rgb=mix(col.rgb,uFog,fg*0.6); gl_FragColor=col; }`;
// ---------- generic game-logic hook (optional; the real plug-in is game-logic-load.js, see BENCH) ----------
// window.GameLogicHook = { init(scene, level), update(dtSeconds, level), dispose() }: init at run start, update every frame before drawing,
// dispose when the run ends. All three are optional and wrapped in try/catch; 3 errors disable the hook. Nothing is read back.
const HOOK = { present:false, source:null, init_called:false, update_calls:0, update_ms_total:0, update_ms_max:0, errors:[], disposed:false, dead:false };
function hookObj(){ const h = window.GameLogicHook; return h && typeof h === 'object' ? h : null; }
function curLevel(){ return B ? B.level : AUTO ? AUTO.level : LOAD.multiplier; }
function hookErr(where, err){ const m = err && err.message || String(err); HOOK.errors.push(where + ': ' + m); if (HOOK.errors.length >= 3) HOOK.dead = true; logEvent('error', 'GameLogicHook.' + where + ' threw: ' + m); }
function hookInit(){ const h = hookObj(); HOOK.present = !!h; HOOK.source = h ? 'window.GameLogicHook' : null;
  if (!h) { logEvent('hook', 'No window.GameLogicHook (generic hook unused)'); return; }
  try { if (typeof h.init === 'function') h.init({ version:1, chars:QUALITY.chars, layers:QUALITY.layers, texLoad:QUALITY.texLoad, buffer:[W, H] }, curLevel()); HOOK.init_called = true; logEvent('hook', 'window.GameLogicHook.init called'); } catch (err) { hookErr('init', err); } }
function hookUpdate(dFrame){ if (!HOOK.present || HOOK.dead || HOOK.disposed) return; const h = hookObj(); if (!h || typeof h.update !== 'function') return; const t0 = performance.now();
  try { h.update(dFrame == null ? 0 : dFrame/1000, curLevel()); } catch (err) { hookErr('update', err); return; }
  const dt = performance.now() - t0; HOOK.update_calls++; HOOK.update_ms_total += dt; if (dt > HOOK.update_ms_max) HOOK.update_ms_max = dt; }
function hookDispose(){ if (!HOOK.present || HOOK.disposed) return; HOOK.disposed = true; const h = hookObj(); try { if (h && typeof h.dispose === 'function') h.dispose(); } catch (err) { hookErr('dispose', err); } }

// ---------- quality sync: runs every frame, rebuilds only what changed ----------
function qKey(){ return [QUALITY.draws, QUALITY.tris, QUALITY.lights, QUALITY.particles, QUALITY.layers, QUALITY.chars, QUALITY.texLoad].join('|'); }
// ---------- shadow tiers: cross-faded switching ----------
let FX = null;
function tierWeights(t){ const T = SHADOW_TIERS[t], w = [0,0,0];
  for (let i = 0; i < T.maps; i++) { const k = SHADOW_SLOTS.findIndex(sl => sl.light === i && sl.res === T.res && sl.spacing === T.pcfSpacingTexels); if (k < 0) throw new Error('no slot for tier ' + t); w[k] = 1; }
  return w; }
function resetShadowFx(){
  const keepTier = FX ? FX.goalTier : clampTier(QUALITY.shadowTier);
  const ort = ortho(-24,24,-24,24,1,140), Cn = [0,-2,-18], el = 0.9, vp = new Float32Array(32), dir = new Float32Array(6);
  for (let i = 0; i < 2; i++) { const az = 0.5 + i*Math.PI, d = [Math.cos(el)*Math.sin(az), Math.sin(el), Math.cos(el)*Math.cos(az)];
    vp.set(mul(ort, lookAt([Cn[0]+d[0]*60, Cn[1]+d[1]*60, Cn[2]+d[2]*60], Cn, [0,1,0])), i*16); dir[i*3] = d[0]; dir[i*3+1] = d[1]; dir[i*3+2] = d[2]; }
  const vp3 = new Float32Array(48); vp3.set(vp.subarray(0,16),0); vp3.set(vp.subarray(16,32),16); vp3.set(vp.subarray(0,16),32); // slot 2 = light 0 again
  const w = tierWeights(keepTier), b = SHADOW_TIERS[keepTier].blob;
  FX = { appliedTier:keepTier, goalTier:keepTier, fading:false, t0:0, w:w.slice(), startW:w.slice(), goalW:w.slice(), blob:{ strength:b.strength, scale:b.scale }, startBlob:Object.assign({}, b), goalBlob:Object.assign({}, b),
    tex:[null,null,null], fbo:[null,null,null], vp3, dir, dummy:null, switches:[] };
}
function ensureSlot(k){
  if (FX.tex[k]) return; const res = SHADOW_SLOTS[k].res;
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, res, res, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('shadow framebuffer incomplete 0x' + st.toString(16));
  const err = gl.getError(); if (err) throw new Error('GL error 0x' + err.toString(16) + ' allocating shadow slot ' + k + ' at ' + res);
  FX.tex[k] = t; FX.fbo[k] = f;
}
function dummyDepth(){ if (!FX.dummy) { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, new Uint32Array([0xFFFFFFFF]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); FX.dummy = t; } return FX.dummy; }
function updateShadowFx(nowMs){
  const want = clampTier(QUALITY.shadowTier); QUALITY.shadowTier = want;
  if (want !== FX.goalTier) {
    const from = FX.goalTier, fade = QUALITY.switching.fadeMs;
    FX.startW = FX.w.slice(); FX.startBlob = Object.assign({}, FX.blob); FX.goalW = tierWeights(want); FX.goalBlob = Object.assign({}, SHADOW_TIERS[want].blob);
    FX.t0 = nowMs; FX.goalTier = want; FX.fading = fade > 0;
    FX.switches.push({ t_s:r1(S.running ? elapsed() : 0), from, to:want, fade_ms:fade });
    if (S.running) logEvent('quality', 'Shadow tier ' + from + ' (' + SHADOW_TIERS[from].name + ') -> ' + want + ' (' + SHADOW_TIERS[want].name + '), cross-fade ' + fade + ' ms');
    if (!FX.fading) { FX.w = FX.goalW.slice(); FX.blob = Object.assign({}, FX.goalBlob); FX.appliedTier = want; }
  }
  if (FX.fading) {
    let s = (nowMs - FX.t0) / QUALITY.switching.fadeMs;
    if (s >= 1) { FX.fading = false; FX.w = FX.goalW.slice(); FX.blob = Object.assign({}, FX.goalBlob); FX.appliedTier = FX.goalTier; }
    else { s = Math.max(0, s); const e = s*s*(3 - 2*s);
      for (let k = 0; k < 3; k++) FX.w[k] = FX.startW[k] + (FX.goalW[k] - FX.startW[k]) * e;
      FX.blob.strength = FX.startBlob.strength + (FX.goalBlob.strength - FX.startBlob.strength) * e; FX.blob.scale = FX.startBlob.scale + (FX.goalBlob.scale - FX.startBlob.scale) * e; }
  }
  Q_mirror();
  for (let k = 0; k < 3; k++) if (FX.w[k] > 0 || FX.goalW[k] > 0) ensureSlot(k);
}
function Q_mirror(){ const T = SHADOW_TIERS[FX.goalTier]; QUALITY.shadowMaps = T.maps; QUALITY.shadowSize = T.res; }
function syncQuality(){
  const key = qKey(); if (G.applied === key) return;
  const prev = G.applied ? G.appliedQ : {}; const Qn = Object.assign({}, QUALITY);
  // draw plan + instanced + individual draws
  if (!G.plan || prev.draws !== Qn.draws || prev.tris !== Qn.tris || (prev.particles > 0) !== (Qn.particles > 0)) {
    const plan = planScene(Qn.draws, Qn.tris, Qn.particles); G.plan = plan;
    if (G.inst) gl.deleteBuffer(G.inst.buf);
    const data = scatter(plan.K, 0.9, 1234), b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    G.inst = { buf:b, n:plan.K };
    const I = plan.I, d2 = scatter(I, 0.6, 4321), mats = new Float32Array(I*16), cols = new Float32Array(I*3), start = [0]; plan.counts.forEach((c,i) => start.push(start[i] + c));
    for (let i = 0; i < I; i++) { const o = i*8, a = d2[o+7]*6.2831853, c = Math.cos(a), s = Math.sin(a), r = d2[o+3], m = i*16;
      mats[m]=r*c; mats[m+2]=-r*s; mats[m+5]=r; mats[m+8]=r*s; mats[m+10]=r*c; mats[m+12]=d2[o]; mats[m+13]=d2[o+1]; mats[m+14]=d2[o+2]; mats[m+15]=1;
      cols[i*3]=d2[o+4]; cols[i*3+1]=d2[o+5]; cols[i*3+2]=d2[o+6]; }
    G.indiv = { mats, cols, start, tmp:new Float32Array(16) };
  }
  if (Qn.lights > LIGHT_HARD_CAP) throw new Error('lights > ' + LIGHT_HARD_CAP + ' not supported');
  if (Qn.particles > 0 && (!G.part || G.part.max < Qn.particles)) {
    if (G.part) gl.deleteBuffer(G.part.buf);
    const a = new Uint16Array(Qn.particles*4), rnd = mulberry32(99); for (let i = 0; i < a.length; i++) a[i] = (rnd()*65535)|0;
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); G.part = { buf:b, max:Qn.particles, seed:a };
  }
  // compile every program the new state needs now, outside the timed draw path
  getProg({ kind:'scene', ground:1, maxL:Qn.lights }); getProg({ kind:'scene', inst:1, maxL:Qn.lights }); getProg({ kind:'scene', maxL:Qn.lights });
  getProg({ kind:'depth' }); getProg({ kind:'blob' }); if (Qn.particles) getProg({ kind:'particles' });
  gameSync(Qn); // textures, layers, characters: only what changed
  const first = !G.applied; G.applied = key; G.appliedQ = Qn;
  if (!first && S.running) logEvent('quality', 'Quality state changed: ' + JSON.stringify(qSnap()));
}

// ---------- drawing ----------
function updateCamera(time){
  const yaw = 0.05*Math.sin(time*0.35), cp = Math.cos(PITCH), sp = Math.sin(PITCH);
  camVP = mul(camProj, lookAt([0,0,0], [-Math.sin(yaw)*cp, -sp, -Math.cos(yaw)*cp], [0,1,0]));
}
function setCommon(p, time){
  const Qa = G.appliedQ;
  gl.uniformMatrix4fv(U(p,'uVP'), false, camVP); gl.uniform3f(U(p,'uCam'), 0,0,0);
  gl.uniform3f(U(p,'uSunDir'), SUN[0],SUN[1],SUN[2]); gl.uniform3f(U(p,'uFog'), FOG[0],FOG[1],FOG[2]);
  gl.uniform1i(U(p,'uNumLights'), Qa.lights); gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, ensureLightTex()); gl.uniform1i(U(p,'uLightTex'), 6);
  if (p.inst) gl.uniform1f(U(p,'uTime'), time);
  gl.uniformMatrix4fv(U(p,'uSVP'), false, FX.vp3.subarray(0,32)); gl.uniform3fv(U(p,'uSDir'), FX.dir);
  gl.uniform1fv(U(p,'uSTex'), SHADOW_SLOTS.map(sl => sl.spacing / sl.res));
  gl.uniform1i(U(p,'uPcfR'), VQ.s ? ({1:0, 4:1, 9:1, 16:2, 25:2}[VQ.s.pcfTaps] ?? 1) : 1); gl.uniform1fv(U(p,'uSW'), FX.w);
  for (let k = 0; k < 3; k++) { gl.activeTexture(gl.TEXTURE0+k); gl.bindTexture(gl.TEXTURE_2D, FX.tex[k] && FX.w[k] > 0 ? FX.tex[k] : dummyDepth()); gl.uniform1i(U(p,'uSh'+k), k); }
}
function drawInstanced(){
  bindMesh(G.instMesh); gl.bindBuffer(gl.ARRAY_BUFFER, G.inst.buf);
  gl.vertexAttribPointer(2,4,gl.FLOAT,false,32,0); gl.vertexAttribPointer(3,4,gl.FLOAT,false,32,16);
  gl.vertexAttribDivisor(2,1); gl.vertexAttribDivisor(3,1); setAttribs(15);
  gl.drawElementsInstanced(gl.TRIANGLES, G.instMesh.count, gl.UNSIGNED_SHORT, 0, G.inst.n);
}
function shadowPasses(time){
  const p = getProg({ kind:'depth' });
  gl.useProgram(p);
  for (let u = 0; u < 3; u++) { gl.activeTexture(gl.TEXTURE0+u); gl.bindTexture(gl.TEXTURE_2D, null); }
  gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.colorMask(false,false,false,false); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2,4);
  gl.uniform1f(U(p,'uTime'), time);
  for (let k = 0; k < 3; k++) {
    if (!(FX.w[k] > 0)) continue; const res = SHADOW_SLOTS[k].res;
    gl.bindFramebuffer(gl.FRAMEBUFFER, FX.fbo[k]); gl.viewport(0,0,res,res); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(p); gl.uniformMatrix4fv(U(p,'uVP'), false, FX.vp3.subarray(k*16, k*16+16)); drawInstanced();
    gameShadowChars(FX.vp3.subarray(k*16, k*16+16)); // skinned characters cast real shadows
  }
  gl.disable(gl.POLYGON_OFFSET_FILL); gl.colorMask(true,true,true,true); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
function drawBlobs(){
  const p = getProg({ kind:'blob' }); gl.useProgram(p);
  gl.disable(gl.CULL_FACE); gl.depthMask(false); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.uniformMatrix4fv(U(p,'uVP'), false, camVP); gl.uniform1f(U(p,'uStrength'), FX.blob.strength); gl.uniform1f(U(p,'uScale'), FX.blob.scale);
  bindMesh(G.blobQuad); gl.bindBuffer(gl.ARRAY_BUFFER, G.inst.buf); gl.vertexAttribPointer(2,4,gl.FLOAT,false,32,0); gl.vertexAttribDivisor(2,1); setAttribs(5);
  gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, G.inst.n);
  gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LESS); gl.enable(gl.CULL_FACE);
}
function drawIndividual(p){
  const d = G.indiv, loc1 = U(p,'uModel'), loc2 = U(p,'uColor'), m = d.mats, col = d.cols; setAttribs(3);
  for (let g = 0; g < 5; g++) {
    const a = d.start[g], b = d.start[g+1]; if (b <= a) continue; const mesh = G.types[g]; bindMesh(mesh); const cnt = mesh.count;
    for (let i = a; i < b; i++) { gl.uniformMatrix4fv(loc1, false, m, i*16, 16); gl.uniform4f(loc2, col[i*3], col[i*3+1], col[i*3+2], 1); gl.drawElements(gl.TRIANGLES, cnt, gl.UNSIGNED_SHORT, 0); }
  }
}
function drawParticles(time, n){
  const p = getProg({ kind:'particles' }); gl.useProgram(p);
  gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.uniformMatrix4fv(U(p,'uProj'), false, camProj); gl.uniform1f(U(p,'uTime'), time);
  gl.uniform2f(U(p,'uHalf'), Math.tan(FOVY/2)*(W/H), Math.tan(FOVY/2)); gl.uniform2f(U(p,'uSize'), 8/cssW, 8/cssH); gl.uniform1f(U(p,'uInt'), 0.05);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.corner); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.part.buf); gl.vertexAttribPointer(2,4,gl.UNSIGNED_SHORT,true,8,0); gl.vertexAttribDivisor(2,1); setAttribs(5);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
}
function drawScene(t){
  syncQuality(); updateShadowFx(t);
  const Qa = G.appliedQ, time = t/1000;
  updateCamera(time); updateLights(Qa.lights, time); gameAnimate(time);
  if (FX.w[0] > 0 || FX.w[1] > 0 || FX.w[2] > 0) shadowPasses(time);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0,0,W,H);
  gl.clearColor(FOG[0],FOG[1],FOG[2],1); gl.depthMask(true); gl.colorMask(true,true,true,true); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.disable(gl.BLEND);
  const gp = getProg({ kind:'scene', ground:1, maxL:Qa.lights }); gl.useProgram(gp); setCommon(gp, time);
  gl.uniformMatrix4fv(U(gp,'uModel'), false, G.ident); gl.uniform4f(U(gp,'uColor'), 1,1,1,1); bindMesh(G.ground); setAttribs(3);
  gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  if (G.inst.n > 0) { const ip = getProg({ kind:'scene', inst:1, maxL:Qa.lights }); gl.useProgram(ip); setCommon(ip, time); drawInstanced(); }
  if (G.indiv.start[5] > 0) { const dp = getProg({ kind:'scene', maxL:Qa.lights }); gl.useProgram(dp); setCommon(dp, time); drawIndividual(dp); }
  gameDrawOpaque(time);
  if (G.inst.n > 0) drawBlobs();
  gameDrawSkinBlobs();
  gameDrawLayers(time); // see-through layers, back to front, before the additive particles
  if (Qa.particles > 0) drawParticles(time, Qa.particles);
}


// =====================================================================================
// PHASE 3 LIGHT SCENE (menu / card-game-level scene on the same WebGL2 context)
// =====================================================================================
let LIGHT_GL = null;
const VS_CARD = `
attribute vec3 aPos; attribute vec3 aNrm;
uniform mat4 uVP; uniform mat4 uModel; uniform vec4 uColor;
varying vec3 vN; varying vec3 vCol; varying vec2 vUV;
void main(){
  vec3 w = (uModel * vec4(aPos, 1.0)).xyz;
  vN = normalize((uModel * vec4(aNrm, 0.0)).xyz);
  vCol = uColor.rgb;
  vUV = aPos.xy * 0.5 + 0.5;
  gl_Position = uVP * vec4(w, 1.0);
}`;
const FS_CARD = `
varying vec3 vN; varying vec3 vCol; varying vec2 vUV;
void main(){
  vec3 L = normalize(vec3(0.4, 0.7, 0.6));
  float nl = max(dot(normalize(vN), L), 0.0);
  float border = step(0.06, vUV.x) * step(vUV.x, 0.94) * step(0.05, vUV.y) * step(vUV.y, 0.95);
  vec3 base = mix(vec3(0.92, 0.88, 0.78), vCol, border);
  vec3 col = base * (0.35 + 0.65 * nl);
  gl_FragColor = vec4(col, 1.0);
}`;

function ensureLightScene(){
  if (LIGHT_GL) return LIGHT_GL;
  const prog = link('lightcard', VS_CARD, FS_CARD, {});
  const cards = [];
  for (let i = 0; i < 12; i++) {
    const col = i % 4, row = Math.floor(i / 4);
    cards.push({
      x: (col - 1.5) * 2.4,
      y: (1 - row) * 2.8 - 0.3,
      z: -11.5 - (row * 0.4),
      phase: i * 0.52,
      color: hsv((i / 12 + 0.08) % 1, 0.55, 0.82)
    });
  }
  LIGHT_GL = { prog, cards, m: new Float32Array(16) };
  return LIGHT_GL;
}

function drawLightScene(now){
  const t = now * 0.001;
  const lg = ensureLightScene();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.clearColor(0.05, 0.08, 0.13, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  const vp = mul(camProj, lookAt([0, 0, 0], [0, 0, -1], [0, 1, 0]));
  const p = lg.prog;
  gl.useProgram(p);
  gl.uniformMatrix4fv(U(p, 'uVP'), false, vp);
  bindMesh(G.types[4]); // quad
  setAttribs(3);
  const m = lg.m;
  for (let i = 0; i < lg.cards.length; i++) {
    const c = lg.cards[i];
    const ang = 0.22 * Math.sin(t * 1.1 + c.phase);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const bob = 0.15 * Math.sin(t * 1.6 + c.phase);
    m.fill(0);
    m[0] = 0.85 * ca; m[2] = -0.85 * sa;
    m[5] = 1.25;
    m[8] = 0.85 * sa; m[10] = 0.85 * ca;
    m[12] = c.x; m[13] = c.y + bob; m[14] = c.z; m[15] = 1;
    gl.uniformMatrix4fv(U(p, 'uModel'), false, m);
    gl.uniform4f(U(p, 'uColor'), c.color[0], c.color[1], c.color[2], 1);
    gl.drawElements(gl.TRIANGLES, G.types[4].count, gl.UNSIGNED_SHORT, 0);
  }
  if (G.part && G.part.max >= LIGHT_TARGETS.particles) {
    drawParticles(t, LIGHT_TARGETS.particles);
  }
}

// =====================================================================================
// S26 ALL-IN-ONE BENCHMARK STATE MACHINE (Phases 1 -> 2 -> 3 -> Summary)
// =====================================================================================
// v1.1.0: bench clock excludes time spent paused by an interruption (hidden / blur / >500 ms frame)
function benchE(){
  let paused = S.pausedMs || 0;
  if (S.pauseFrom != null) paused += performance.now() - S.pauseFrom;
  return (performance.now() - S.tapT - paused) / 1000;
}
function wallE(){ return (performance.now() - S.tapT) / 1000; }

function simParams(){
  const brk = { draws:26844, tris:34878790, lights:128, layers:115, particles:3061100 };
  (qs.get('sbrk') || '').split(',').filter(Boolean).forEach(kv => {
    const [k, v] = kv.split(':');
    if (k in brk && isFinite(+v)) brk[k] = +v;
  });
  const c = parseFloat(qs.get('sceil'));
  const thr = parseFloat(qs.get('sthr'));
  const hfa = parseFloat(qs.get('holdfailat'));
  return {
    brk,
    ceil: isFinite(c) ? c : 1.6,     // simulate S26 Ultra beating S24's 1x baseline!
    thrDrop: isFinite(thr) ? thr : 0.06,
    holdFailAtS: TEST_MODE && isFinite(hfa) ? hfa : null,
    holdFailAttempts: parseInt(qs.get('holdfailn') || '1', 10), // simulate 6% thermal drift over 20-min warm hold
    last: performance.now(), acc: 0, n: 0, fed: 0
  };
}

function benchInit(){
  const maxFrag = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS);
  const memMon = HLP.createMemoryMonitor();
  const touchMon = HLP.createTouchLatencyMonitor();
  memMon.probeUasm();
  return {
    P: BP,
    test: TEST_MODE ? simParams() : null,
    maxFrag,
    lightsCap: LIGHT_HARD_CAP,
    phase: 'sweep', // 'sweep' -> 'full' -> 'hold' -> 'light_warmup' -> 'light_60' -> 'light_120' -> 'done'
    axisI: -1, stepI: 0, axisT0: 0, level: 1.0, value: null, cur: null, cfg: null,
    win: { t0: null, d: [], fr: [] },
    skip: BP.skipFrames,
    discarded: 0,
    sweeps: [],
    full: {
      steps: [], lo: null, hi: null, ceiling: null, capped: false, flag: null, why: null,
      started_s: null, done_s: null, deadline_s: BP.phase1DeadlineS
    },
    hold: {
      level: null, start_s: null, end_s: null, planned_s: BP.holdS,
      buckets: [], cur: { t0: null, d: [], fr: [] },
      battery_start: null, battery_end: null
    },
    light: {
      start_s: null, end_s: null, planned_s: BP.lightS,
      warmup_d: [], refresh: null,
      sub60: { start_s: null, end_s: null, d: [], fr: [], lastRenderTs: 0, stats: null },
      sub120: { start_s: null, end_s: null, d: [], fr: [], stats: null },
      battery_start: null, battery_end: null
    },
    gl: {
      module: 'game-logic-load.js',
      present: !!(window.GameLogicLoad && typeof window.GameLogicLoad.start === 'function'),
      started: false, stop_called: false, error: null,
      heavy_samples: [], light_samples: []
    },
    mem: memMon,
    touch: touchMon,
    battery: { start: null, end: null },
    phaseTimings: {},
    inconclusive: {}, repeatsTotal: 0,
    confirm: null,
    holdCtl: { attempts: [], stepDowns: 0, completed20: [], phase3Mode: 'full', fallback: null, decisions: [] },
    intr: { active: false, blurred: false, repeats: {}, limitHits: [], discardedWindows: 0 },
    downloaded: 0, manualSaves: 0, fileName: null, resultObj: null, ceilCounts: null, endReason: null
  };
}

function simModel(){
  const T = B.test;
  if (B.phase === 'vq') return vqSimModel();
  if (B.phase === 'sweep') {
    const ratio = B.value / T.brk[B.cur.axis];
    if (ratio <= 1 + 1e-9) return { avg: 60, low: 59.3, hz: 60 };
    const avg = Math.max(8, 60 / ratio);
    return { avg, low: avg * 0.9, hz: 60 };
  }
  if (B.phase === 'full' || B.phase === 'confirm') {
    const ratio = B.level / T.ceil;
    if (ratio <= 1 + 1e-9) return { avg: 60, low: 59.2, hz: 60 };
    const avg = Math.max(8, 60 / ratio);
    return { avg, low: avg * 0.9, hz: 60 };
  }
  if (B.phase === 'hold') {
    if (T.holdFailAtS != null && B.hold.attempt <= T.holdFailAttempts && (benchE() - B.hold.start_s) >= T.holdFailAtS * TS) return { avg: 40, low: 30, hz: 60 };
    const frac = Math.min(1, Math.max(0, (benchE() - B.hold.start_s) / Math.max(1, B.hold.planned_s)));
    const avg = 60 * (1 - T.thrDrop * frac);
    const low = avg * (0.985 - 0.03 * frac);
    return { avg, low, hz: 60 };
  }
  if (B.phase === 'light_60') return { avg: 60, low: 59.5, hz: 60 };
  if (B.phase === 'light_120') {
    if (B.light.refresh && B.light.refresh.supports_120hz) return { avg: 120, low: 118.2, hz: 120 };
    return { avg: 60, low: 59.5, hz: 60 };
  }
  return { avg: 60, low: 59.4, hz: 60 };
}

function pushFr(w, d, e){
  if (w.t0 == null) w.t0 = e;
  w.d.push(d);
  if (!w.fr) w.fr = [];
  w.fr.push({ d: d, t: (e - w.t0) * 1000 });
}

function benchPush(d){
  const e = benchE();
  if (B.intr && B.intr.active && !B.intr.limitScored) return; // paused by an interruption
  if (B.phase === 'vq') {
    pushFr(B.win, d, e);
  } else if (B.phase === 'sweep' || B.phase === 'full' || B.phase === 'confirm') {
    pushFr(B.win, d, e);
  } else if (B.phase === 'hold') {
    pushFr(B.hold.cur, d, e);
  } else if (B.phase === 'light_warmup') {
    B.light.warmup_d.push(d);
  } else if (B.phase === 'light_60') {
    pushFr(B.light.sub60, d, e);
  } else if (B.phase === 'light_120') {
    pushFr(B.light.sub120, d, e);
  }
}

// ---- v1.1.0 interruptions ----
function intrWhere(){
  if (B.phase === 'vq' && B.vq) return 'quality ' + B.vq.phase + (B.vq.cur && B.vq.phase === 'sweep' ? ' ' + B.vq.cur.f.key + '=' + B.vq.cur.value : '');
  if (B.phase === 'sweep' && B.cur) return B.cur.axis + '=' + nf(B.value);
  if (B.phase === 'full' || B.phase === 'confirm') return (B.phase === 'confirm' ? 'confirm ' : 'load ') + r3(B.level) + 'x';
  if (B.phase === 'hold') return 'bucket ' + (B.hold.buckets.length + 1);
  if (B.phase === 'light_warmup') return 'refresh detection';
  if (B.phase === 'light_60') return '60 Hz pacing';
  if (B.phase === 'light_120') return '120 Hz / native pacing';
  return B.phase;
}
function intrKey(){ return B.phase + '|' + intrWhere(); }

function discardCurrentWindow(){
  if (B.phase === 'vq' || B.phase === 'sweep' || B.phase === 'full' || B.phase === 'confirm') B.win = { t0: null, d: [], fr: [] };
  else if (B.phase === 'hold') B.hold.cur = { t0: benchE(), d: [], fr: [] };
  else if (B.phase === 'light_warmup') B.light.warmup_d = [];
  else if (B.phase === 'light_60') { B.light.sub60.d = []; B.light.sub60.fr = []; B.light.sub60.start_s = r1(benchE()); B.light.sub60.t0 = null; }
  else if (B.phase === 'light_120') { B.light.sub120.d = []; B.light.sub120.fr = []; B.light.sub120.start_s = r1(benchE()); B.light.sub120.t0 = null; }
  B.skip = BP.skipFrames;
}

// Start (or extend) an interruption. durationMs known for a long frame; null while hidden/blurred.
function intrBegin(kind, durationMs){
  if (!S.running || !B || B.phase === 'done') return;
  const I = B.intr;
  if (I.active) { if (!I.kinds.includes(kind)) I.kinds.push(kind); if (durationMs != null) I.durMs = Math.max(I.durMs || 0, durationMs); return; }
  const key = intrKey();
  const reps = I.repeats[key] || 0;
  const dec = HLP.decideInterruption(reps);
  I.active = true; I.kinds = [kind]; I.key = key; I.where = intrWhere(); I.phase = B.phase;
  I.durMs = durationMs; I.wallStart = performance.now(); I.decision = dec;
  I.limitScored = dec.repeat_limit_hit;
  if (S.pauseFrom == null) S.pauseFrom = performance.now();
  if (!dec.repeat_limit_hit) discardCurrentWindow();
  if (kind === 'long_frame' || kind === 'raf_gap') {
    // a long frame is already over: end right away unless the page is hidden/blurred
    if (!document.hidden && !I.blurred) intrEnd();
  }
}

function intrEnd(){
  const I = B && B.intr;
  if (!I || !I.active) return;
  if (document.hidden || I.blurred) return;
  const now = performance.now();
  if (S.pauseFrom != null) { S.pausedMs = (S.pausedMs || 0) + (now - S.pauseFrom); S.pauseFrom = null; }
  const dur = I.durMs != null ? Math.max(I.durMs, now - I.wallStart) : now - I.wallStart;
  const reps = I.repeats[I.key] || 0;
  const ev = HLP.interruptionEvent({
    t: r1(wallE()), kind: I.kinds.join('+'), phase: I.phase, where: I.where,
    durationMs: dur, action: I.decision.action, repeatIndex: reps + 1
  });
  ev.bench_t_s = r1(benchE());
  S.events.push(ev);
  if (!I.decision.repeat_limit_hit) I.repeats[I.key] = reps + 1;
  else { I.limitHits.push({ phase: I.phase, step_or_bucket: I.where, t: ev.t }); }
  I.active = false;
  S.lastFrame = 0;
  if (B.test) B.test.last = now;
}

function intrRepeatsFor(key){ return (B.intr.repeats[key] || 0); }

function benchTestFeed(){
  const T = B.test, now = performance.now();
  const inLight = B.phase.startsWith('light_');
  if (!inLight && (B.skip > 0 || G.applied !== qKey())) { T.last = now; return; }
  const dt = Math.min(2, Math.max(0.05, (now - T.last) / 1000));
  T.last = now;
  const m = simModel();
  T.acc += m.avg * dt;
  const k = Math.floor(T.acc);
  T.acc -= k;
  const slow = 1000 / m.low;
  const base = Math.max(0.5, (100000 / m.avg - slow) / 99);
  for (let i = 0; i < k; i++) {
    T.n++;
    benchPush(T.n % 100 === 0 ? slow : base);
    T.fed++;
  }
}

function testScaled(cfg){
  if (TRS >= 1) return cfg;
  const c = Object.assign({}, cfg);
  c.draws = Math.max(100, Math.round(c.draws * TRS));
  c.tris = Math.max(14 * c.draws, 2 * Math.round(c.tris * TRS / 2));
  c.particles = Math.round(c.particles * TRS);
  c.lights = Math.max(1, Math.min(8, Math.round(c.lights * TRS)));
  for (let i = 0; i < 400; i++) { try { planScene(c.draws, c.tris, c.particles); break; } catch (e) { c.tris += 2002; } }
  c.layers = c.layers ? Math.max(1, Math.round(c.layers * TRS)) : 0;
  c.chars = c.chars ? Math.max(1, Math.round(c.chars * TRS)) : 0;
  c.texLoad = c.texLoad * TRS;
  return c;
}

function benchSet(cfg){
  Object.assign(QUALITY, testScaled(cfg));
  B.cfg = Object.assign({}, cfg);
  B.win = { t0: null, d: [], fr: [] };
  B.skip = BP.skipFrames;
  if (B.test) B.test.last = performance.now();
}

function sweepCfg(axis, v){
  const c = Object.assign({}, SWEEP_BASE);
  if (axis === 'draws') { c.draws = v; c.tris = Math.max(SWEEP_BASE.tris, 14 * v); }
  else if (axis === 'lights') c.lights = Math.min(v, B.lightsCap);
  else c[axis] = v;
  return c;
}

function fullCfg(m){
  const t = loadTargets(m);
  return Object.assign({ draws: t.draws, tris: t.tris, lights: t.lights, particles: t.particles }, gameTargets(m));
}

// ---- GameLogicLoad helpers ----
function glPick(s){
  return s ? {
    running: s.running,
    ticksPerSecond: rn(s.ticksPerSecond, 100),
    ticksPerSecondMin: rn(s.ticksPerSecondMin, 100),
    avgTickMsRecent: rn(s.avgTickMsRecent, 1000),
    worstTickMs: rn(s.worstTickMs, 100),
    worstTickMsRecent: rn(s.worstTickMsRecent, 100),
    missedTicks: s.missedTicks,
    totalTicks: s.totalTicks,
    bodies: s.bodies,
    workerCount: s.workerCount,
    error: s.error
  } : null;
}

function glStart(bodies, label){
  const M = window.GameLogicLoad;
  if (!M || typeof M.start !== 'function') { B.gl.present = false; return; }
  try {
    if (M.isRunning()) M.stop();
    const ok = M.start({ bodiesPerWorker: bodies });
    B.gl.started = ok === true || M.isRunning();
    B.gl.stop_called = false;
    logEvent('gamelogic', 'GameLogicLoad.start(' + bodies + '/worker, ' + label + ') -> ' + ok);
  } catch (err) {
    B.gl.error = err.message;
  }
}

function glSample(phaseBucket){
  const M = window.GameLogicLoad;
  if (!B || !B.gl.started || !M || B.gl.stop_called) return null;
  let s = null; try { s = M.stats(); } catch (_) {}
  const o = glPick(s);
  if (o) {
    o.t_s = r1(benchE());
    o.phase = phaseBucket;
    if (phaseBucket === 'light') B.gl.light_samples.push(o);
    else B.gl.heavy_samples.push(o);
  }
  return o;
}

function glStop(why){
  const M = window.GameLogicLoad;
  if (!B || !B.gl.started || B.gl.stop_called || !M) return;
  B.gl.stop_called = true;
  try { M.stop(); } catch (_) {}
  logEvent('gamelogic', 'GameLogicLoad.stop() (' + why + ')');
}
window.addEventListener('pagehide', () => glStop('pagehide'));
window.addEventListener('blur', () => { if (S.running && B) { B.intr.blurred = true; logEvent('visibility', 'Window lost focus (blur) during run'); intrBegin('page_blur', null); } });
window.addEventListener('focus', () => { if (S.running && B) { B.intr.blurred = false; logEvent('visibility', 'Window focused again'); intrEnd(); } });

function glAgg(arr){
  if (!arr || !arr.length) return { status: 'not measured', reason: 'no worker samples collected' };
  const tps = arr.map(x => x.ticksPerSecond).filter(x => x != null);
  const avgMs = arr.map(x => x.avgTickMsRecent).filter(x => x != null);
  const wMs = arr.map(x => x.worstTickMsRecent).filter(x => x != null);
  const wAll = arr.map(x => x.worstTickMs).filter(x => x != null);
  const last = arr[arr.length - 1];
  return {
    status: 'measured',
    samples: arr.length,
    worker_count: last.workerCount,
    bodies_total: last.bodies,
    ticks_per_second_mean: tps.length ? rn(tps.reduce((a, x) => a + x, 0) / tps.length, 100) : null,
    ticks_per_second_min: tps.length ? Math.min(...tps) : null,
    avg_tick_ms_mean: avgMs.length ? rn(avgMs.reduce((a, x) => a + x, 0) / avgMs.length, 1000) : null,
    worst_tick_ms_max: wAll.length ? Math.max(...wAll) : (wMs.length ? Math.max(...wMs) : null),
    missed_ticks_final: last.missedTicks
  };
}

// ---- Phase 1A: Isolated Sweeps ----
function benchNextAxis(){
  const e = benchE();
  B.axisI++;
  if (B.axisI >= SWEEPS.length) {
    B.phaseTimings.sweeps_end_s = r1(e);
    return benchStartFull();
  }
  const ax = SWEEPS[B.axisI];
  const steps = ax.steps.slice();
  B.cur = {
    axis: ax.axis, unit: ax.unit, s24_top: ax.s24_top, top_step: steps[steps.length - 1],
    baseline: Object.assign({}, SWEEP_BASE), planned_steps: steps,
    steps: [], result: null, capped: false, start_s: r1(e), end_s: null
  };
  B.sweeps.push(B.cur);
  B.stepI = 0; B.axisT0 = e; B.value = steps[0];
  benchSet(sweepCfg(ax.axis, steps[0]));
  B.mem.sample(e, 'sweep_' + ax.axis);
  logEvent('bench', 'Phase 1A sweep ' + ax.axis + ' starts at ' + steps[0] + ' (top ' + B.cur.top_step + ')');
}

function benchCloseAxis(res){
  const c = B.cur;
  c.result = res;
  c.capped = !!res.capped;
  c.end_s = r1(benchE());
  logEvent('bench', 'Sweep ' + c.axis + ': ' + res.note + (c.capped ? ' [CAPPED]' : ''));
  benchNextAxis();
}

function benchGradeSweep(st, sc){
  const c = B.cur, v = B.value, pass = sc ? sc.pass : st.low >= BP.passLow;
  if (sc && sc.verdict === 'inconclusive') {
    const k = 'sweep|' + c.axis + '=' + nf(v);
    const n = B.inconclusive[k] || 0;
    if (n < HLP.SCORING.maxRepeats) {
      B.inconclusive[k] = n + 1; B.repeatsTotal++;
      logEvent('repeat', 'Inconclusive window (fail in one half only) in sweep ' + c.axis + '=' + nf(v) + ': repeated in place (' + (n + 1) + ')');
      benchSet(sweepCfg(c.axis, v));
      return;
    }
  }
  c.steps.push({
    value: v, t_s: r1(benchE()), frames: st.n,
    avg_fps: st.avg_fps, low_1pct_fps: st.low_1pct_fps,
    p50_ms: st.p50_ms, p95_ms: st.p95_ms, p99_ms: st.p99_ms, pass,
    raw: sc ? sc.raw : null, settled: sc ? sc.settled : null,
    old_rule_pass: sc ? sc.old_rule_pass : null, fail_reasons: sc ? sc.fail_reasons : null,
    repeats: intrRepeatsFor('sweep|' + c.axis + '=' + nf(v))
  });
  if (!pass) {
    const prev = c.steps.length > 1 ? c.steps[c.steps.length - 2] : null;
    return benchCloseAxis({
      break_found: true, capped: false,
      last_pass: prev ? prev.value : null, last_pass_low_1pct: prev ? prev.low_1pct_fps : null,
      first_fail: v, first_fail_low_1pct: st.low_1pct_fps,
      note: prev ? 'breaks between ' + nf(prev.value) + ' (pass) and ' + nf(v) + ' (fail)' : 'failed at first step (' + nf(v) + ')'
    });
  }
  B.stepI++;
  if (B.stepI >= c.planned_steps.length) {
    return benchCloseAxis({
      break_found: false, capped: true,
      last_pass: v, last_pass_low_1pct: st.low_1pct_fps, first_fail: null,
      note: 'CAPPED: passed top step ' + nf(v) + ' without breaking 60 fps'
    });
  }
  B.value = c.planned_steps[B.stepI];
  benchSet(sweepCfg(c.axis, B.value));
}

function benchTimeoutAxis(){
  const c = B.cur, passes = c.steps.filter(s => s.pass), lp = passes.length ? passes[passes.length - 1] : null;
  const hitTop = !!(lp && lp.value >= c.top_step);
  benchCloseAxis({
    break_found: false, timed_out: true, capped: hitTop,
    last_pass: lp ? lp.value : null, last_pass_low_1pct: lp ? lp.low_1pct_fps : null, first_fail: null,
    note: lp ? 'no break within ' + r1(BP.sweepAxisS) + ' s slot, up to ' + nf(lp.value) : 'no window completed inside slot'
  });
}

// ---- Phase 1B: Full-Scene 60 fps Ceiling Search (steps UP to 8x OR DOWN to 0.05x) ----
function benchStartFull(){
  const e = benchE();
  B.phase = 'full';
  B.full.started_s = r1(e);
  B.level = BP.fullStart;
  benchSet(fullCfg(B.level));
  glStart(BP.gameLogicHeavyBodies, 'heavy');
  B.mem.sample(e, 'full_start');
  logEvent('bench', 'Phase 1B full-scene search starts at ' + B.level + 'x (range ' + BP.floor + 'x..' + BP.ceilMax + 'x)');
}

function benchGradeFull(st, sc){
  const F = B.full, lv = B.level, pass = sc ? sc.pass : st.low >= BP.passLow;
  const gls = glSample('full');
  F.steps.push({
    level: rn(lv, 10000), t_s: r1(benchE()), frames: st.n,
    avg_fps: st.avg_fps, low_1pct_fps: st.low_1pct_fps,
    p50_ms: st.p50_ms, p95_ms: st.p95_ms, p99_ms: st.p99_ms,
    pass, targets: Object.assign({}, B.cfg), game_logic: gls,
    raw: sc ? sc.raw : null, settled: sc ? sc.settled : null,
    old_rule_pass: sc ? sc.old_rule_pass : null, fail_reasons: sc ? sc.fail_reasons : null,
    repeats: intrRepeatsFor('full|load ' + r3(lv) + 'x')
  });
  const verdict = sc ? sc.verdict : (pass ? 'pass' : 'fail');
  F.steps[F.steps.length - 1].verdict = verdict;
  if (B.phase === 'confirm') return benchGradeConfirm(verdict);
  if (verdict === 'inconclusive') {
    const k = 'full|load ' + r3(lv) + 'x';
    const n = B.inconclusive[k] || 0;
    if (n < HLP.SCORING.maxRepeats) {
      B.inconclusive[k] = n + 1; B.repeatsTotal++;
      F.steps[F.steps.length - 1].repeated_inconclusive = true;
      logEvent('repeat', 'Inconclusive window (fail in one half only) in full-scene search at ' + r3(lv) + 'x: repeated in place (' + (n + 1) + ')');
      benchSet(fullCfg(lv));
      return;
    }
    F.steps[F.steps.length - 1].repeat_limit_hit = true;
  }
  const effPass = verdict !== 'fail';
  if (effPass) F.lo = F.lo == null ? lv : Math.max(F.lo, lv);
  else F.hi = F.hi == null ? lv : Math.min(F.hi, lv);

  let nl = null;
  if (F.lo != null && F.hi == null) {
    // Stepping UP above 1x
    if (lv >= BP.ceilMax - 1e-6) {
      F.capped = true;
      F.capFlag = 'CAPPED';
      return benchStartConfirm(BP.ceilMax, 'CAPPED', 'held 60 fps all the way to max load ' + BP.ceilMax + 'x');
    }
    nl = Math.min(BP.ceilMax, lv * BP.fullStepUp);
  } else if (F.lo == null && F.hi != null) {
    // Stepping DOWN below 1x
    if (lv <= BP.floor + 1e-6) {
      return benchStartConfirm(BP.floor, 'FAILED-FLOOR', 'missed 60 fps even at floor ' + BP.floor + 'x');
    }
    nl = Math.max(BP.floor, lv / BP.fullStepDown);
  } else {
    // Bracketed [lo, hi]: geometric bisection
    if (F.hi / F.lo <= BP.refineRatio * (1 + 1e-9)) {
      return benchStartConfirm(F.lo, null, 'bracket ' + rn(F.lo, 10000) + 'x (pass) to ' + rn(F.hi, 10000) + 'x (fail) within ' + r1((BP.refineRatio - 1) * 100) + '%');
    }
    nl = Math.sqrt(F.lo * F.hi);
  }
  nl = rn(nl, 10000);
  if (!F.deadlineExtended && benchE() + BP.fullWinS + 0.3 > F.deadline_s) {
    F.deadlineExtended = true;
    logEvent('bench', 'Phase 1 deadline ' + fmt(F.deadline_s) + ' reached before the search finished: extended (no cut-short); hard cap 75:00');
  }
  B.level = nl;
  benchSet(fullCfg(nl));
}

function benchFullDeadline(){
  const F = B.full;
  if (F.lo != null) benchStartHold(F.lo, 'SEARCH-CUT-SHORT', 'Phase 1 deadline reached; using best passing load ' + rn(F.lo, 10000) + 'x');
  else {
    const tried = F.steps.map(s => s.level);
    benchStartHold(tried.length ? Math.min(...tried) : B.level, 'NO-PASS-BEFORE-DEADLINE', 'Phase 1 deadline reached before any load passed');
  }
}

// ---- v1.1.0: confirm the top level passes 3 consecutive settled windows before the hold ----
function benchStartConfirm(lv, flag, why){
  const F = B.full;
  F.pendingFlag = flag; F.pendingWhy = why;
  B.confirm = { level: lv, passes: 0, windows: [], repeats: 0, fails: 0 };
  B.phase = 'confirm';
  B.level = lv;
  benchSet(fullCfg(lv));
  logEvent('bench', 'Confirming ' + rn(lv, 10000) + 'x: needs ' + BP.confirmWindows + ' consecutive settled passing windows before the hold (' + why + ')');
}

function benchGradeConfirm(verdict){
  const Cf = B.confirm, F = B.full;
  Cf.windows.push(verdict);
  if (verdict === 'pass') {
    Cf.passes++;
    if (Cf.passes >= BP.confirmWindows) {
      F.confirm = { level: rn(Cf.level, 10000), windows: Cf.windows, repeats: Cf.repeats, confirmed: true };
      return benchStartHold(Cf.level, F.pendingFlag, F.pendingWhy + '; confirmed by ' + BP.confirmWindows + ' consecutive settled passes');
    }
    benchSet(fullCfg(Cf.level));
    return;
  }
  if (verdict === 'inconclusive' && Cf.repeats < HLP.SCORING.maxRepeats) {
    Cf.repeats++; B.repeatsTotal++;
    logEvent('repeat', 'Inconclusive confirm window at ' + rn(Cf.level, 10000) + 'x: repeated in place (' + Cf.repeats + ')');
    benchSet(fullCfg(Cf.level));
    return;
  }
  // sustained fail during confirmation: this level is a fail bound; continue the search downward/bisect
  Cf.fails++;
  logEvent('bench', 'Confirm failed at ' + rn(Cf.level, 10000) + 'x (' + verdict + '); level treated as a fail bound');
  const lv = Cf.level;
  F.hi = F.hi == null ? lv : Math.min(F.hi, lv);
  F.confirm = { level: rn(lv, 10000), windows: Cf.windows, repeats: Cf.repeats, confirmed: false };
  B.phase = 'full';
  let nl;
  if (F.lo == null) {
    if (lv <= BP.floor + 1e-6) return benchStartHold(BP.floor, 'FAILED-FLOOR', 'missed 60 fps even at floor ' + BP.floor + 'x');
    nl = Math.max(BP.floor, lv / BP.fullStepDown);
  } else if (F.hi / F.lo <= BP.refineRatio * (1 + 1e-9)) {
    return benchStartConfirm(F.lo, null, 'bracket ' + rn(F.lo, 10000) + 'x (pass) to ' + rn(F.hi, 10000) + 'x (fail) within 2%');
  } else nl = Math.sqrt(F.lo * F.hi);
  B.level = rn(nl, 10000);
  benchSet(fullCfg(B.level));
}

// ---- Phase 2: 20-Minute Warm Hold at Heavy Ceiling ----
function countsNow(){
  const l = C.last, g = G.game || {}; if (!l) return null;
  const ti = texInfo();
  return {
    load: rn(B.level, 10000),
    draws_total_camera: l.draws_main + l.game_tex_draws + l.game_skin_draws + l.game_layer_draws,
    tris_total_camera: l.tris_geometry + l.game_tris_textured + l.game_tris_skinned + l.game_tris_layers + l.game_tris_skin_blobs,
    lights: l.lights_active,
    layers: l.game_layer_draws,
    particles: l.particles_live,
    texture_mb: ti.total_mb,
    characters: l.game_skin_draws,
    shadow_passes: l.shadow_passes,
    shadow_pass_sizes: l.shadow_pass_sizes.join(',')
  };
}

function benchStartHold(lv, flag, why){
  const e = benchE();
  B.full.ceiling = rn(lv, 10000);
  B.full.flag = flag;
  B.full.why = why;
  B.full.done_s = r1(e);
  B.phaseTimings.phase1_s = r1(e);

  B.phase = 'hold';
  B.level = lv;
  B.hold.level = B.full.ceiling;
  B.hold.start_s = r1(e);
  B.hold.planned_s = r1(BP.holdS);   // every hold / re-hold is a full 20:00 continuous
  B.hold.attempt = (B.hold.attempt || 0) + 1;
  B.hold.attemptStartWall = wallE();
  B.hold.prevBucketFailed = false;
  B.holdCtl.attempts.push({ attempt: B.hold.attempt, level: rn(lv, 10000), start_s: r1(e), start_wall_s: r1(wallE()), end_s: null, continuous_s: null, outcome: null });
  B.hold.cur = { t0: null, d: [], fr: [] };
  B.hold.battery_start = { level: S.batt.level, charging: S.batt.charging, api: S.batt.api };
  benchSet(fullCfg(lv));
  B.mem.sample(e, 'hold_start');
  logEvent('bench', 'Phase 2 warm hold starts at ' + B.hold.level + 'x for ' + fmt(B.hold.planned_s) + ' (' + why + ')');
}

function benchHoldBucket(e){
  const H2 = B.hold, cur = H2.cur;
  const st = HLP.frameStats(cur.d, 60);
  const bIdx = H2.buckets.length + 1;
  const sc = HLP.scoreWindow(cur.fr || [], { settle: bIdx === 1, settleMs: HLP.SCORING.settleMs * TS, hz: 60 });
  const gls = glSample('hold');
  const mem = B.mem.sample(e, 'hold');
  const battPct = S.batt.level != null ? r1(S.batt.level * 100) : 'not measured';
  const rec = {
    bucket: H2.buckets.length + 1,
    t_s: r1(e),
    t_hold_s: r1(e - H2.start_s),
    frames: st ? st.n : cur.d.length,
    avg_fps: st ? st.avg_fps : null,
    low_1pct_fps: st ? st.low_1pct_fps : null,
    mean_ms: st ? st.mean_ms : null,
    p50_ms: st ? st.p50_ms : null,
    p95_ms: st ? st.p95_ms : null,
    p99_ms: st ? st.p99_ms : null,
    worst_ms: st ? st.worst_ms : null,
    stddev_ms: st ? st.stddev_ms : null,
    off_cadence_pct: st ? st.off_cadence_pct : null,
    held_60: st ? (sc.settled && sc.settled.frames != null ? sc.pass : st.low >= BP.passLow) : null,
    raw: sc.raw, settled: sc.settled, old_rule_held_60: st ? st.low >= BP.passLow : null,
    repeats: intrRepeatsFor('hold|bucket ' + bIdx),
    battery_pct: battPct,
    js_heap_used_mb: mem ? mem.used_mb : 'not measured',
    worker_tps: gls ? gls.ticksPerSecond : null,
    worker_avg_ms: gls ? gls.avgTickMsRecent : null,
    worker_worst_ms: gls ? gls.worstTickMsRecent : null
  };
  const verdict = st ? sc.verdict : 'inconclusive';
  rec.verdict = verdict;
  rec.level = rn(B.level, 10000);
  rec.attempt = H2.attempt;
  if (verdict === 'inconclusive') {
    const k = 'hold|attempt' + H2.attempt + '|bucket ' + bIdx;
    const n = B.inconclusive[k] || 0;
    if (n < HLP.SCORING.maxRepeats) {
      B.inconclusive[k] = n + 1; B.repeatsTotal++;
      rec.repeated_inconclusive = true;
      H2.discardedBuckets = (H2.discardedBuckets || []).concat([rec]);
      logEvent('repeat', 'Inconclusive hold window (bucket ' + bIdx + ' at ' + rec.level + 'x): discarded and repeated in place (' + (n + 1) + ')');
      H2.cur = { t0: e, d: [], fr: [] };
      return;
    }
    rec.repeat_limit_hit = true;
  }
  H2.buckets.push(rec);
  S.timelinePlot.push({ t: rec.t_s, avg: rec.avg_fps, low: rec.low_1pct_fps, batt: S.batt.level != null ? S.batt.level * 100 : null });
  H2.cur = { t0: e, d: [], fr: [] };
  if (verdict === 'fail') {
    if (H2.prevBucketFailed) { holdSustainedFail(e, rec); return; }
    H2.prevBucketFailed = true;
    logEvent('bench', 'Hold bucket ' + bIdx + ' at ' + rec.level + 'x failed on its own; waiting for the next bucket (only two consecutive failures count)');
  } else H2.prevBucketFailed = false;
  const c = countsNow(); if (c) B.ceilCounts = c;
}


function holdAttemptRec(){ const a = B.holdCtl.attempts; return a.length ? a[a.length - 1] : null; }

function closeAttempt(e, outcome){
  const a = holdAttemptRec();
  if (a && a.outcome == null) { a.end_s = r1(e); a.continuous_s = r1(e - B.hold.start_s); a.outcome = outcome; }
}

function holdSustainedFail(e, rec){
  const lv = B.level;
  closeAttempt(e, 'failed_sustained at ' + r1(e - B.hold.start_s) + ' s');
  const dec = HLP.holdFailDecision({ wallElapsedS: wallE() / TS, level: lv });
  B.holdCtl.decisions.push(Object.assign({ at_wall_s: r1(wallE()), level: rn(lv, 10000), bucket: rec.bucket }, dec));
  logEvent('bench', 'Hold at ' + rn(lv, 10000) + 'x failed (two consecutive settled failing buckets, bucket ' + rec.bucket + '): ' + dec.note);
  if (dec.action === 'no_full_rehold_fits') {
    B.holdCtl.fallback = dec.note;
    B.holdCtl.phase3Mode = 'shortened';
    return benchStartLight();
  }
  if (dec.phase3 === 'shortened') B.holdCtl.phase3Mode = 'shortened';
  B.holdCtl.stepDowns++;
  const nl = Math.max(BP.floor, rn(lv * dec.factor, 10000));
  benchStartHold(nl, B.full.flag, 're-hold after step-down from ' + rn(lv, 10000) + 'x');
}

// ---- Phase 3: 5-Minute Light Load (60 Hz & 120 Hz pacing + battery drain/min) ----
function benchStartLight(){
  const e = benchE();
  if (B.hold.cur.d.length >= 3) benchHoldBucket(e);
  if (B.phase !== 'hold') return;   // bucket evaluation stepped down or fell back
  closeAttempt(e, (e - B.hold.start_s) >= BP.holdS - 1 ? 'completed_20min' : 'ended_short');
  if ((e - B.hold.start_s) >= BP.holdS - 1) B.holdCtl.completed20.push({ level: rn(B.level, 10000), continuous_s: r1(e - B.hold.start_s) });
  B.hold.end_s = r1(e);
  B.hold.battery_end = { level: S.batt.level, charging: S.batt.charging, api: S.batt.api };
  B.phaseTimings.phase2_s = r1(e - B.hold.start_s);
  const c = countsNow(); if (c) B.ceilCounts = c;

  B.phase = 'light_warmup';
  B.light.start_s = r1(e);
  B.light.battery_start = { level: S.batt.level, charging: S.batt.charging, api: S.batt.api };
  glStart(BP.gameLogicLightBodies, 'light');
  B.mem.sample(e, 'light_start');
  if (B.test) B.test.last = performance.now();
  logEvent('bench', 'Phase 3 light load starts (detecting native display refresh rate)');
}

function benchFinishWarmup(e){
  B.light.refresh = HLP.detectRefreshRate(B.light.warmup_d, fake120);
  B.phase = 'light_60';
  B.light.sub60.start_s = r1(e);
  B.light.sub60.lastRenderTs = performance.now();
  logEvent('bench', 'Refresh detected: ' + (B.light.refresh.detected_hz ? B.light.refresh.detected_hz + ' Hz' : 'unknown') + ' (120Hz=' + B.light.refresh.supports_120hz + '); starting 60 Hz light pacing');
}

function benchStartLight120(e){
  B.light.sub60.end_s = r1(e);
  B.light.sub60.stats = HLP.frameStats(B.light.sub60.d, 60);
  if (B.light.sub60.stats) { const sc60 = HLP.scoreWindow(B.light.sub60.fr || [], { settle: true, settleMs: HLP.SCORING.settleMs * TS, hz: 60 }); B.light.sub60.stats.raw = sc60.raw; B.light.sub60.stats.settled = sc60.settled; }
  glSample('light');
  B.mem.sample(e, 'light_60_end');
  if (B.light.sub60.stats) {
    S.timelinePlot.push({ t: r1(e), avg: B.light.sub60.stats.avg_fps, low: B.light.sub60.stats.low_1pct_fps, batt: S.batt.level != null ? S.batt.level * 100 : null });
  }
  B.phase = 'light_120';
  B.light.sub120.start_s = r1(e);
  logEvent('bench', 'Starting Phase 3B (' + (B.light.refresh.supports_120hz ? '120 Hz pacing' : 'native 60 Hz battery drain; 120 Hz not available') + ')');
}

function benchEndLight(e){
  B.light.sub120.end_s = r1(e);
  const hz2 = B.light.refresh && B.light.refresh.supports_120hz ? 120 : 60;
  B.light.sub120.stats = HLP.frameStats(B.light.sub120.d, hz2);
  if (B.light.sub120.stats) { const sc120 = HLP.scoreWindow(B.light.sub120.fr || [], { settle: false, hz: hz2 }); B.light.sub120.stats.raw = sc120.raw; B.light.sub120.stats.settled = sc120.settled; }
  glSample('light');
  B.mem.sample(e, 'light_end');
  if (B.light.sub120.stats) {
    S.timelinePlot.push({ t: r1(e), avg: B.light.sub120.stats.avg_fps, low: B.light.sub120.stats.low_1pct_fps, batt: S.batt.level != null ? S.batt.level * 100 : null });
  }
  B.light.end_s = r1(e);
  B.light.battery_end = { level: S.batt.level, charging: S.batt.charging, api: S.batt.api };
  B.phaseTimings.phase3_s = r1(e - B.light.start_s);
}

// ---- Tick & Frame ----
function benchMaybeGrade(e, len){
  const w = B.win;
  if (B.intr.active && !B.intr.limitScored) return;
  if (w.t0 == null || e - w.t0 < len) return;
  const st = HLP.frameStats(w.d, 60);
  const sc = HLP.scoreWindow(w.fr || [], { settle: true, settleMs: HLP.SCORING.settleMs * TS, hz: 60 });
  B.win = { t0: null, d: [], fr: [] };
  if (!st) { B.discarded++; return; }
  if (B.phase === 'sweep') benchGradeSweep(st, sc);
  else if (B.phase === 'full') benchGradeFull(st, sc);
}

function benchTick(){
  if (!S.running) return;
  ctxWatch();
  if (!S.running || CTX.lost) return;
  const e = benchE();
  updateFakeBatt();
  if (wallE() >= BP.capS) { finish('hard_cap'); return; }
  if (B.intr.active) {
    if (TEST_MODE && B.simHiddenForced) { updateOverlay(e); return; }
    if (!document.hidden && B.intr.blurred && document.hasFocus && document.hasFocus()) { B.intr.blurred = false; intrEnd(); }
    else if (!document.hidden && !B.intr.blurred) intrEnd();
    if (B.intr.active) { updateOverlay(e); return; }
  }
  if (B.test) benchTestFeed();
  if (SIM_INTR && !B.simIntrDone && (B.phase === 'sweep' || B.phase === 'vq') && benchE() > 2 * TS) {
    B.simIntrDone = true;
    intrBegin(SIM_INTR === 'hidden' ? 'page_hidden' : 'long_frame', SIM_INTR === 'hidden' ? null : 850);
    if (SIM_INTR === 'hidden') { B.simHiddenUntil = performance.now() + 1500; }
  }
  if (B.simHiddenUntil && B.intr.active && performance.now() >= B.simHiddenUntil) { B.simHiddenUntil = 0; intrEnd(); }

  if (B.test) benchTestFeed();

  if (B.phase === 'vq') { vqTick(); updateOverlay(e); return; }
  if (B.phase === 'sweep') {
    if (e - B.axisT0 >= BP.sweepAxisS) benchTimeoutAxis();
    else benchMaybeGrade(e, BP.sweepWinS);
  } else if (B.phase === 'full') {
    benchMaybeGrade(e, BP.fullWinS);
  } else if (B.phase === 'confirm') {
    benchMaybeGrade(e, BP.fullWinS);
  } else if (B.phase === 'hold') {
    const H2 = B.hold;
    if (H2.cur.t0 != null && e - H2.cur.t0 >= BP.holdBucketS) benchHoldBucket(e);
    if (B.phase === 'hold' && e - H2.start_s >= H2.planned_s) benchStartLight();
  } else if (B.phase === 'light_warmup') {
    if (e - B.light.start_s >= BP.lightWarmupS) benchFinishWarmup(e);
  } else if (B.phase === 'light_60') {
    if (e - B.light.sub60.start_s >= BP.lightHalfS) benchStartLight120(e);
  } else if (B.phase === 'light_120') {
    if (e - B.light.sub120.start_s >= BP.lightHalfS) {
      benchEndLight(e);
      finish('completed');
      return;
    }
  }
  updateOverlay(e);
}

function frame(now){
  if (!S.running) return;
  S.raf = requestAnimationFrame(frame);
  if (S.ctxLost) { S.lastFrame = 0; return; }

  // Phase 3A: if native display is 120 Hz, pace software rendering to ~60 Hz
  if (B.phase === 'light_60' && B.light.refresh && B.light.refresh.supports_120hz && !B.test) {
    if (now - B.light.sub60.lastRenderTs < 15.0) return;
    B.light.sub60.lastRenderTs = now;
  }

  let dFrame = null;
  if (S.lastFrame) {
    dFrame = now - S.lastFrame;
    if (dFrame > HLP.SCORING.interruptMs && B.phase !== 'done' && !B.test) { // test mode feeds simulated frames; real swiftshader stalls are not interruptions
      intrBegin(dFrame >= 10000 ? 'raf_gap' : 'long_frame', dFrame);
    }
    if (dFrame < 10000) {
      S.frameDeltas.push(dFrame);
      if (S.frameDeltas.length > 300) S.frameDeltas.shift();
    } else dFrame = null;
  }
  S.lastFrame = now;

  const keyBefore = G.applied;
  if (B.phase.startsWith('light_')) {
    try { drawLightScene(now); } catch (err) { logEvent('error', 'Light draw failed: ' + err.message); finish('error'); return; }
    if (dFrame !== null && !B.test) benchPush(dFrame);
  } else {
    C.begin();
    try { if (B.vq) vqDraw(now); else drawScene(now); } catch (err) { vqDrawFailed(err); }
    C.end();
    if (dFrame !== null) {
      if (B.skip > 0) B.skip--;
      else if (!B.test) benchPush(dFrame);
    }
    if (G.applied !== keyBefore) B.skip = BP.skipFrames;
  }
}

function drawMiniGraph(){
  const gc = $('fpsGraph'), g = gc.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cw = gc.clientWidth || 300, ch = gc.clientHeight || 58;
  if (gc.width !== Math.round(cw * dpr)) { gc.width = Math.round(cw * dpr); gc.height = Math.round(ch * dpr); }
  g.save(); g.scale(dpr, dpr);
  g.clearRect(0, 0, cw, ch);
  g.strokeStyle = 'rgba(255,255,255,.15)'; g.beginPath();
  const y60 = ch - (60 / 120) * ch; g.moveTo(0, y60); g.lineTo(cw, y60); g.stroke();
  const a = S.liveFps;
  if (a.length > 1) {
    g.strokeStyle = '#4fc3a1'; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i < a.length; i++) {
      const x = (i / (a.length - 1)) * cw;
      const y = ch - Math.min(120, Math.max(0, a[i])) / 120 * ch;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  }
  g.restore();
}

function updateOverlay(e){
  $('oElapsed').textContent = fmt(e);
  let rem = 0;
  if (B.phase === 'sweep' || B.phase === 'full') rem = Math.max(0, B.full.deadline_s - e);
  else if (B.phase === 'hold') rem = Math.max(0, B.hold.planned_s - (e - B.hold.start_s));
  else if (B.phase.startsWith('light_')) rem = Math.max(0, BP.lightS - (e - B.light.start_s));
  $('oRemain').textContent = fmt(rem);

  const recent = S.frameDeltas.slice(-30);
  let fpsNow = null;
  if (B.test) fpsNow = simModel().avg;
  else if (recent.length >= 3) fpsNow = 1000 / (recent.reduce((a, x) => a + x, 0) / recent.length);
  $('oFps').textContent = fpsNow != null ? r1(fpsNow) : '–';
  if (fpsNow != null) { S.liveFps.push(fpsNow); if (S.liveFps.length > 120) S.liveFps.shift(); }
  drawMiniGraph();

  if ($('oBatt')) $('oBatt').textContent = S.batt.level != null ? Math.round(S.batt.level * 100) + '%' + (S.batt.charging ? '⚡' : '') : 'n/a';
  if (S.batt.level != null && S.batt.level <= 0.10 && !S.batt.charging) $('lowWarn').style.display = 'block';

  let pb = (B.test ? '[TEST x' + TS + '] ' : '');
  if (B.phase === 'sweep' && B.cur) pb += 'PHASE 1A SWEEP · ' + B.cur.axis + ' = ' + nf(B.value) + ' (step ' + (B.stepI + 1) + '/' + B.cur.planned_steps.length + ')';
  else if (B.phase === 'full') pb += 'PHASE 1B CEILING SEARCH · load ' + r3(B.level) + 'x · steps ' + B.full.steps.length + (B.full.lo != null ? ' · best pass ' + r3(B.full.lo) + 'x' : '');
  else if (B.phase === 'hold') pb += 'PHASE 2 WARM HOLD · ' + B.hold.level + 'x · ' + fmt(e - B.hold.start_s) + '/' + fmt(B.hold.planned_s) + ' · buckets ' + B.hold.buckets.length;
  else if (B.phase === 'light_warmup') pb += 'PHASE 3 LIGHT LOAD · detecting display refresh rate…';
  else if (B.phase === 'light_60') pb += 'PHASE 3A LIGHT LOAD (60 Hz) · ' + fmt(e - B.light.sub60.start_s) + '/' + fmt(BP.lightHalfS);
  else if (B.phase === 'light_120') pb += 'PHASE 3B LIGHT LOAD (' + (B.light.refresh && B.light.refresh.supports_120hz ? '120 Hz' : 'native 60 Hz') + ') · ' + fmt(e - B.light.sub120.start_s) + '/' + fmt(BP.lightHalfS);
  $('phaseBar').textContent = pb;

  const gs = B.gl.started && window.GameLogicLoad ? window.GameLogicLoad.stats() : null;
  const heapMb = performance && performance.memory ? rn(performance.memory.usedJSHeapSize / 1048576, 10) + ' MB' : 'not exposed';
  $('telBar').textContent =
    'Heap: ' + heapMb +
    ' · Workers: ' + (gs && gs.ticksPerSecond != null ? gs.ticksPerSecond.toFixed(1) + ' t/s (' + (gs.avgTickMsRecent || 0).toFixed(2) + ' ms)' : 'idle') +
    ' · Touch samples: ' + B.touch.count();

  if (B.phase.startsWith('light_')) {
    $('counts').textContent = 'Light scene: 12 animated cards + ' + LIGHT_TARGETS.particles + ' particles · 0 shadow passes';
  } else if (C.last) {
    const l = C.last;
    $('counts').textContent = 'Draws: ' + nf(l.draws_main + l.game_tex_draws + l.game_skin_draws + l.game_layer_draws) +
      ' · Tris: ' + nf(l.tris_geometry + l.game_tris_textured + l.game_tris_skinned + l.game_tris_layers) +
      ' · Lights: ' + l.lights_active + ' · Layers: ' + l.game_layer_draws + ' · Particles: ' + nf(l.particles_live);
  }
}

// =====================================================================================
// START, FINISH, RESULT JSON, SUMMARY UI
// =====================================================================================
function showScreen(id){
  ['start', 'run', 'summary'].forEach(k => $(k).classList.toggle('on', k === id));
  document.body.classList.toggle('sum', id === 'summary');
  document.body.classList.toggle('running', id === 'run');
}


// =====================================================================================
// v1.1.0 VISUAL QUALITY CEILING ENGINE (offscreen HDR scene target, MSAA, post effects)
// =====================================================================================
const VQ = {
  s: null, caps: null, fbo: null, quad: null, prog: {}, tex: null, aniso: 1,
  shadowSize: 0, lockJson: null, errors: []
};
const VQ_BASE = {
  resScale: 0.75, msaa: 0, texSize: 1024, aniso: 4, shadowSize: 2048, pcfTaps: 9,
  pbr: 1, bloom: 1, ssao: 0, dof: 0, ssr: 0, fog: 0, hdr: 1, lights: 8
};
const REF_LOAD = { draws: 1200, tris: 700000, lights: 8, particles: 15000, layers: 6, chars: 6, texLoad: 0.5, bodies: 300 };

function vqDetectCaps(){
  const anisoExt = gl.getExtension('EXT_texture_filter_anisotropic');
  const cbf = gl.getExtension('EXT_color_buffer_float');
  const cbf16 = gl.getExtension('EXT_color_buffer_half_float');
  const dpr = window.devicePixelRatio || 1;
  const caps = {
    dpr,
    max_res_scale: Math.min(3, dpr),
    max_samples: gl.getParameter(gl.MAX_SAMPLES),
    max_texture_size: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    aniso_ext: !!anisoExt,
    max_aniso: anisoExt ? gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 1,
    color_buffer_float: !!cbf,
    color_buffer_half_float: !!cbf16,
    hdr_target: (cbf || cbf16) ? 'supported' : 'not supported'
  };
  caps.msaa_levels = [0, 2, 4, 8].filter(n => n <= caps.max_samples);
  caps.tex_levels = [512, 1024, 2048, 4096, 8192].filter(n => n <= caps.max_texture_size);
  caps.aniso_levels = [1, 2, 4, 8, 16].filter(n => n <= caps.max_aniso);
  VQ.caps = caps;
  VQ.anisoExt = anisoExt;
  return caps;
}

function vqShader(name, fs){
  if (VQ.prog[name]) return VQ.prog[name];
  if (VQ.breakShader && VQ.breakShader === name) fs = fs + '\nthis is not valid glsl;\n';
  const vs = `#version 300 es
precision highp float;
out vec2 vUV;
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUV = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
  const p = gl.createProgram();
  const a = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(a, vs); gl.compileShader(a);
  if (!gl.getShaderParameter(a, gl.COMPILE_STATUS)) throw new Error('VQ vs ' + name + ': ' + gl.getShaderInfoLog(a));
  const b = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(b, '#version 300 es\nprecision highp float;\nin vec2 vUV;\nout vec4 fragColor;\n' + fs); gl.compileShader(b);
  if (!gl.getShaderParameter(b, gl.COMPILE_STATUS)) throw new Error('VQ fs ' + name + ': ' + gl.getShaderInfoLog(b));
  gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('VQ link ' + name + ': ' + gl.getProgramInfoLog(p));
  p.loc = {};
  VQ.prog[name] = p;
  return p;
}
function vqU(p, n){ let l = p.loc[n]; if (l === undefined) { l = gl.getUniformLocation(p, n); p.loc[n] = l; } return l; }

const VQ_FS_PBR = `
uniform sampler2D uAlb; uniform sampler2D uNrm; uniform float uLevel; uniform float uLights; uniform float uAnisoNote; uniform float uTime;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main(){
  vec3 alb = texture(uAlb, vUV * 6.0).rgb;
  vec3 n = vec3(0.0, 0.0, 1.0);
  if (uLevel >= 1.0) { n = normalize(texture(uNrm, vUV * 6.0).xyz * 2.0 - 1.0); }
  float rough = 0.6;
  if (uLevel >= 2.0) { rough = clamp(texture(uAlb, vUV * 12.0 + 0.37).g, 0.05, 1.0); }
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 col = alb * 0.08;
  int nl = int(uLights);
  for (int i = 0; i < 64; i++) {
    if (i >= nl) break;
    float fi = float(i);
    vec3 L = normalize(vec3(sin(fi * 2.4 + uTime * 0.2), cos(fi * 1.7), 0.8));
    vec3 H = normalize(L + V);
    float ndl = max(dot(n, L), 0.0);
    float a = rough * rough; float a2 = a * a;
    float ndh = max(dot(n, H), 0.0);
    float dd = ndh * ndh * (a2 - 1.0) + 1.0;
    float spec = a2 / (3.14159 * dd * dd);
    float fres = pow(1.0 - max(dot(H, V), 0.0), 5.0);
    col += alb * ndl * 0.12 + vec3(spec * (0.04 + 0.96 * fres) * ndl) * 0.08;
    if (uLevel >= 3.0) {
      // extra microfacet + subsurface-ish term for the highest complexity level
      float k = (rough + 1.0); k = k * k / 8.0;
      float g = ndl / (ndl * (1.0 - k) + k);
      col += alb * g * 0.01 * pow(1.0 - ndl, 2.0);
    }
  }
  fragColor = vec4(col, 1.0);
}`;

const VQ_FS_BRIGHT = `
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uThr;
void main(){
  vec3 c = texture(uTex, vUV).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  fragColor = vec4(c * smoothstep(uThr, uThr + 0.4, l), 1.0);
}`;
const VQ_FS_BLUR = `
uniform sampler2D uTex; uniform vec2 uDir; uniform float uRadius;
void main(){
  vec3 c = texture(uTex, vUV).rgb * 0.227;
  for (int i = 1; i <= 8; i++) {
    if (float(i) > uRadius) break;
    float w = 0.19 / float(i) + 0.05;
    c += texture(uTex, vUV + uDir * float(i)).rgb * w;
    c += texture(uTex, vUV - uDir * float(i)).rgb * w;
  }
  fragColor = vec4(c, 1.0);
}`;
const VQ_FS_SSAO = `
uniform sampler2D uDepth; uniform vec2 uTexel; uniform float uTaps; uniform float uRadius;
void main(){
  float d = texture(uDepth, vUV).r;
  float occ = 0.0; int taps = int(uTaps);
  for (int i = 0; i < 32; i++) {
    if (i >= taps) break;
    float a = float(i) * 2.39996;
    float r = uRadius * (0.3 + 0.7 * float(i) / max(1.0, uTaps));
    vec2 o = vec2(cos(a), sin(a)) * r * uTexel * 40.0;
    float dn = texture(uDepth, vUV + o).r;
    occ += (dn < d - 0.0008 && d - dn < 0.02) ? 1.0 : 0.0;
  }
  float ao = 1.0 - occ / max(1.0, uTaps);
  fragColor = vec4(vec3(ao), 1.0);
}`;
const VQ_FS_COMP = `
uniform sampler2D uScene; uniform sampler2D uDepth; uniform sampler2D uBloom; uniform sampler2D uAO;
uniform vec2 uTexel;
uniform float uBloomOn; uniform float uSSAO; uniform float uDOF; uniform float uSSR; uniform float uFog; uniform float uHDR;
float lin(float d){ float n = 0.2, f = 600.0; float z = d * 2.0 - 1.0; return (2.0 * n * f) / (f + n - z * (f - n)); }
void main(){
  vec3 col = texture(uScene, vUV).rgb;
  float d = texture(uDepth, vUV).r;
  float dist = lin(d);
  if (uDOF > 0.0) {
    float coc = clamp(abs(dist - 28.0) / 60.0, 0.0, 1.0) * uDOF;
    vec3 b = vec3(0.0); float wsum = 0.0;
    int taps = int(4.0 + 4.0 * uDOF);
    for (int i = 0; i < 16; i++) {
      if (i >= taps) break;
      float a = float(i) * 2.39996;
      vec2 o = vec2(cos(a), sin(a)) * sqrt(float(i) + 0.5) * uTexel * 3.0 * coc * 2.0;
      b += texture(uScene, vUV + o).rgb; wsum += 1.0;
    }
    col = mix(col, b / max(1.0, wsum), clamp(coc * 1.2, 0.0, 1.0));
  }
  if (uSSR > 0.0) {
    // simplified screen-space reflection: march downward in screen space, sample where depth is close
    vec2 dir = vec2(0.0, -1.0);
    vec3 refl = col; float hit = 0.0;
    int steps = int(6.0 + 10.0 * uSSR);
    vec2 p = vUV;
    for (int i = 0; i < 36; i++) {
      if (i >= steps) break;
      p += dir * uTexel * (4.0 + float(i) * 1.5);
      if (p.y < 0.0) break;
      float ds = texture(uDepth, p).r;
      if (ds < d - 0.0005 && d < 0.9999) { refl = texture(uScene, p).rgb; hit = 1.0; break; }
    }
    float fres = 0.25 + 0.5 * (1.0 - vUV.y);
    col = mix(col, refl, hit * fres * 0.45 * min(1.0, uSSR));
  }
  if (uFog > 0.0) {
    // volumetric fog / god rays: radial march toward the sun position, accumulating bright samples
    vec2 sun = vec2(0.62, 0.82);
    vec2 stepv = (sun - vUV) / 24.0;
    vec2 p = vUV; vec3 rays = vec3(0.0);
    int steps = int(8.0 + 8.0 * uFog);
    for (int i = 0; i < 32; i++) {
      if (i >= steps) break;
      p += stepv;
      float ds = texture(uDepth, p).r;
      vec3 c = texture(uScene, p).rgb;
      rays += c * (ds > 0.9995 ? 1.0 : 0.15);
    }
    rays /= float(steps);
    float fogAmt = clamp(dist / 220.0, 0.0, 1.0) * 0.35 * uFog;
    col = mix(col, vec3(0.55, 0.64, 0.76), fogAmt);
    col += rays * 0.18 * uFog * vec3(1.0, 0.92, 0.75);
  }
  if (uSSAO > 0.0) { float ao = texture(uAO, vUV).r; col *= mix(1.0, ao, min(1.0, uSSAO)); }
  if (uBloomOn > 0.0) { col += texture(uBloom, vUV).rgb * 0.35 * uBloomOn; }
  if (uHDR > 0.0) {
    // ACES-fitted tonemap + colour grade
    vec3 x = col * 1.05;
    vec3 t = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
    col = mix(col, t, min(1.0, uHDR));
    if (uHDR > 1.0) {
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, 1.12);
      col = col * vec3(1.03, 1.0, 0.96) + vec3(0.01, 0.005, 0.0);
    }
  }
  fragColor = vec4(col, 1.0);
}`;

function vqMakeTex(w, h, internal, fmt, type, filter){
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter || gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function vqReleaseTargets(){
  const f = VQ.fbo; if (!f) return;
  [f.msFbo, f.resFbo, f.bloomA.fbo, f.bloomB.fbo, f.ao.fbo].forEach(x => x && gl.deleteFramebuffer(x));
  [f.msColor, f.msDepth].forEach(x => x && gl.deleteRenderbuffer(x));
  [f.color, f.depth, f.bloomA.tex, f.bloomB.tex, f.ao.tex].forEach(x => x && gl.deleteTexture(x));
  VQ.fbo = null;
}

function vqEnsureTargets(w, h, samples){
  const f = VQ.fbo;
  if (f && f.w === w && f.h === h && f.samples === samples) return;
  vqReleaseTargets();
  const hdr = VQ.caps.hdr_target === 'supported';
  const internal = hdr ? gl.RGBA16F : gl.RGBA8;
  const type = hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
  const n = { w, h, samples, hdr };
  n.color = vqMakeTex(w, h, internal, gl.RGBA, type);
  n.depth = vqMakeTex(w, h, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.NEAREST);
  n.resFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, n.resFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, n.color, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, n.depth, 0);
  n.resComplete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  n.msaaOk = true;
  if (samples > 0) {
    n.msFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, n.msFbo);
    n.msColor = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, n.msColor);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, internal, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, n.msColor);
    n.msDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, n.msDepth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, n.msDepth);
    n.msaaOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  }
  const mk = (ww, hh) => {
    const tex = vqMakeTex(ww, hh, internal, gl.RGBA, type);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w: ww, h: hh };
  };
  n.bloomA = mk(Math.max(1, w >> 1), Math.max(1, h >> 1));
  n.bloomB = mk(Math.max(1, w >> 1), Math.max(1, h >> 1));
  n.ao = mk(Math.max(1, w >> 1), Math.max(1, h >> 1));
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  VQ.fbo = n;
}

function vqMakeDetailTex(size, aniso){
  if (VQ.tex && VQ.tex.size === size && VQ.tex.aniso === aniso) return;
  if (VQ.tex) { gl.deleteTexture(VQ.tex.alb); gl.deleteTexture(VQ.tex.nrm); }
  const p = pattern(Math.min(size, 2048));
  // build texture of requested size by uploading generated pattern scaled (pattern limited to 2048 source; larger sizes are allocated at full size)
  const mk = (data, src) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    const lv = Math.floor(Math.log2(size)) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, lv, gl.RGBA8, size, size);
    if (src === size) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
    else {
      // fill level 0 with a tiled copy of the source pattern
      const buf = new Uint8Array(size * size * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const si = ((y % src) * src + (x % src)) * 4, di = (y * size + x) * 4;
        buf[di] = data[si]; buf[di+1] = data[si+1]; buf[di+2] = data[si+2]; buf[di+3] = 255;
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (VQ.anisoExt && aniso > 1) gl.texParameterf(gl.TEXTURE_2D, VQ.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, aniso);
    return t;
  };
  const src = Math.min(size, 2048);
  VQ.tex = { size, aniso, alb: mk(p.col, src), nrm: mk(p.nrm, src) };
  const err = gl.getError();
  if (err) VQ.errors.push('detail texture ' + size + ' GL error 0x' + err.toString(16));
}

function vqShadowResize(size){
  if (VQ.shadowSize === size) return;
  for (let k = 0; k < 3; k++) {
    if (FX.tex[k]) { gl.deleteTexture(FX.tex[k]); gl.deleteFramebuffer(FX.fbo[k]); FX.tex[k] = null; FX.fbo[k] = null; }
    SHADOW_SLOTS[k].res = size;
  }
  VQ.shadowSize = size;
}

function vqApply(settings, load){
  VQ.s = Object.assign({}, settings);
  const s = VQ.s;
  const q = Object.assign({}, REF_LOAD, load || {});
  QUALITY.draws = q.draws; QUALITY.tris = q.tris; QUALITY.particles = q.particles;
  QUALITY.layers = q.layers; QUALITY.chars = q.chars; QUALITY.texLoad = q.texLoad;
  QUALITY.lights = Math.min(LIGHT_HARD_CAP, Math.max(1, Math.round(s.lights)));
  QUALITY.shadowTier = 0;
  vqShadowResize(s.shadowSize);
  vqMakeDetailTex(s.texSize, VQ.caps.aniso_ext ? Math.min(s.aniso, VQ.caps.max_aniso) : 1);
  const scale = Math.min(s.resScale, VQ.caps.max_res_scale) / VQ.caps.max_res_scale; // 1.0 = native
  const w = Math.max(64, Math.round(W * scale)), h = Math.max(64, Math.round(H * scale));
  const samples = VQ.caps.msaa_levels.includes(s.msaa) ? s.msaa : 0;
  vqEnsureTargets(w, h, samples);
  if (B) { B.win = { t0: null, d: [], fr: [] }; B.skip = BP.skipFrames; }
}

function vqQuad(p){ gl.useProgram(p); gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3); }

function vqDraw(now){
  if (TEST_MODE && !COMPILE_TEST) {
    // test mode: skip the heavy GPU passes; the scorer is fed simulated frame times
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
    gl.clearColor(0.1, 0.14, 0.2, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!C.last) { C.begin(); C.end(); }
    G.applied = qKey(); G.appliedQ = Object.assign({}, QUALITY);
    return;
  }
  const s = VQ.s, f = VQ.fbo;
  syncQuality(); updateShadowFx(now);
  const time = now / 1000;
  // 1. scene into offscreen target (MSAA if requested)
  const useMS = f.samples > 0 && f.msaaOk;
  gl.bindFramebuffer(gl.FRAMEBUFFER, useMS ? f.msFbo : f.resFbo);
  gl.viewport(0, 0, f.w, f.h);
  // drawScene binds the default framebuffer itself, so redirect that binding while it runs
  VQ.redirect = useMS ? f.msFbo : f.resFbo;
  try { drawScene(now); } finally { VQ.redirect = null; }
  if (s.pbr > 0) {
    const p = vqShader('pbr', VQ_FS_PBR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, useMS ? f.msFbo : f.resFbo);
    gl.viewport(0, 0, f.w, f.h);
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, VQ.tex.alb); gl.uniform1i(vqU(p, 'uAlb'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, VQ.tex.nrm); gl.uniform1i(vqU(p, 'uNrm'), 1);
    gl.uniform1f(vqU(p, 'uLevel'), s.pbr);
    gl.uniform1f(vqU(p, 'uLights'), Math.min(64, Math.max(1, s.lights)));
    gl.uniform1f(vqU(p, 'uTime'), time);
    vqQuad(p);
    gl.disable(gl.BLEND);
  }
  if (useMS) {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f.msFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, f.resFbo);
    gl.blitFramebuffer(0, 0, f.w, f.h, 0, 0, f.w, f.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.blitFramebuffer(0, 0, f.w, f.h, 0, 0, f.w, f.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
  }
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
  // 2. bloom
  if (s.bloom > 0) {
    const pb = vqShader('bright', VQ_FS_BRIGHT), pl = vqShader('blur', VQ_FS_BLUR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.bloomA.fbo); gl.viewport(0, 0, f.bloomA.w, f.bloomA.h);
    gl.useProgram(pb);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.color); gl.uniform1i(vqU(pb, 'uTex'), 0);
    gl.uniform1f(vqU(pb, 'uThr'), 0.7);
    vqQuad(pb);
    const iters = Math.round(s.bloom);
    for (let i = 0; i < iters; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.bloomB.fbo);
      gl.useProgram(pl);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.bloomA.tex); gl.uniform1i(vqU(pl, 'uTex'), 0);
      gl.uniform2f(vqU(pl, 'uDir'), 1 / f.bloomA.w, 0); gl.uniform1f(vqU(pl, 'uRadius'), 4 + i);
      vqQuad(pl);
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.bloomA.fbo);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.bloomB.tex);
      gl.uniform2f(vqU(pl, 'uDir'), 0, 1 / f.bloomA.h);
      vqQuad(pl);
    }
  }
  // 3. SSAO
  if (s.ssao > 0) {
    const pa = vqShader('ssao', VQ_FS_SSAO);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.ao.fbo); gl.viewport(0, 0, f.ao.w, f.ao.h);
    gl.useProgram(pa);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.depth); gl.uniform1i(vqU(pa, 'uDepth'), 0);
    gl.uniform2f(vqU(pa, 'uTexel'), 1 / f.ao.w, 1 / f.ao.h);
    gl.uniform1f(vqU(pa, 'uTaps'), 4 + 6 * s.ssao);
    gl.uniform1f(vqU(pa, 'uRadius'), 1.0);
    vqQuad(pa);
  }
  // 4. composite to screen
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  const pc = vqShader('comp', VQ_FS_COMP);
  gl.useProgram(pc);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.color); gl.uniform1i(vqU(pc, 'uScene'), 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, f.depth); gl.uniform1i(vqU(pc, 'uDepth'), 1);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, f.bloomA.tex); gl.uniform1i(vqU(pc, 'uBloom'), 2);
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, f.ao.tex); gl.uniform1i(vqU(pc, 'uAO'), 3);
  gl.uniform2f(vqU(pc, 'uTexel'), 1 / f.w, 1 / f.h);
  gl.uniform1f(vqU(pc, 'uBloomOn'), s.bloom);
  gl.uniform1f(vqU(pc, 'uSSAO'), s.ssao);
  gl.uniform1f(vqU(pc, 'uDOF'), s.dof);
  gl.uniform1f(vqU(pc, 'uSSR'), s.ssr);
  gl.uniform1f(vqU(pc, 'uFog'), s.fog);
  gl.uniform1f(vqU(pc, 'uHDR'), f.hdr ? s.hdr : 0);
  vqQuad(pc);
  gl.enable(gl.DEPTH_TEST);
}

// =====================================================================================
// v1.1.0 VISUAL QUALITY CEILING CONTROLLER
// =====================================================================================
const VQ_WIN_S = 5;
const VQ_FEATURES = [
  { key: 'resScale', name: 'Render resolution scale (1.0 = native DPR)', kind: 'cont', levels: [0.5, 0.6, 0.7, 0.8, 0.9, 1.0], top: c => 1.0 },
  { key: 'msaa', name: 'MSAA samples (multisampled renderbuffer)', kind: 'disc', levels: [0, 2, 4, 8], capKey: 'msaa_levels' },
  { key: 'texSize', name: 'Texture size', kind: 'disc', levels: [512, 1024, 2048, 4096, 8192], capKey: 'tex_levels' },
  { key: 'aniso', name: 'Anisotropic filtering level', kind: 'disc', levels: [1, 2, 4, 8, 16], capKey: 'aniso_levels' },
  { key: 'shadowSize', name: 'Shadow map size', kind: 'disc', levels: [1024, 2048, 4096] },
  { key: 'pcfTaps', name: 'Soft-shadow filter quality (PCF taps)', kind: 'disc', levels: [1, 4, 9, 16, 25] },
  { key: 'pbr', name: 'PBR material / shader complexity (per-pixel lights, normal + roughness maps)', kind: 'disc', levels: [0, 1, 2, 3] },
  { key: 'bloom', name: 'Post: bloom', kind: 'disc', levels: [0, 1, 2, 3] },
  { key: 'ssao', name: 'Post: SSAO', kind: 'disc', levels: [0, 1, 2, 3] },
  { key: 'dof', name: 'Post: depth of field', kind: 'disc', levels: [0, 1, 2, 3] },
  { key: 'ssr', name: 'Post: screen-space reflections', kind: 'disc', levels: [0, 1, 2, 3] },
  { key: 'fog', name: 'Post: volumetric fog / god rays', kind: 'disc', levels: [0, 1, 2, 3] },
  { key: 'hdr', name: 'Post: HDR tonemap + colour grade', kind: 'disc', levels: [0, 1, 2] },
  { key: 'lights', name: 'Real-time light count', kind: 'cont', levels: [2, 4, 8, 16, 32, 64, 128, 256, 512] },
  { key: 'tris', name: 'Triangle density / LOD and draw distance', kind: 'cont', levels: [300000, 700000, 1500000, 3000000, 6000000, 12000000, 24000000], content: true },
  { key: 'particles', name: 'Particle count', kind: 'cont', levels: [5000, 15000, 40000, 100000, 250000, 600000, 1500000], content: true }
];

function vqHash(str){
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x27d4eb2d) >>> 0;
  }
  return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
}
function vqPresetJson(s){
  const keys = ['resScale','msaa','texSize','aniso','shadowSize','pcfTaps','pbr','bloom','ssao','dof','ssr','fog','hdr','lights'];
  const o = {}; keys.forEach(k => o[k] = s[k]);
  return JSON.stringify(o);
}

function vqInit(){
  return {
    phase: 'sweep', fi: 0, results: [], cur: null,
    base: Object.assign({}, VQ_BASE),
    refLoad: Object.assign({}, REF_LOAD),
    combined: null, preset: null, presetJson: null, presetHash: null,
    content: null, lockChecks: [], refresh: null, refreshD: [],
    started: {}, timings: {}, windows: 0
  };
}

function vqFeatureLevels(f){
  const c = VQ.caps;
  let lv = f.capKey ? f.levels.filter(v => c[f.capKey].includes(v)) : f.levels.slice();
  const pc = VQ.precompile && VQ.precompile.caps ? VQ.precompile.caps[f.key] : undefined;
  if (pc != null) lv = lv.filter(v => v <= pc);
  if (f.key === 'shadowSize' && pc != null) lv = f.levels.filter(v => v <= pc);
  return lv;
  if (f.key === 'resScale') return f.levels;
  return f.levels;
}

function vqSettingsFor(f, v){
  const s = Object.assign({}, VQ.vqBaseSnapshot);
  const load = Object.assign({}, REF_LOAD);
  if (f.content) load[f.key] = v;
  else s[f.key] = v;
  return { s, load };
}

function vqBeginSweep(){
  const Q = B.vq;
  if (Q.fi >= VQ_FEATURES.length) return vqBeginCombined();
  const f = VQ_FEATURES[Q.fi];
  const levels = vqFeatureLevels(f);
  Q.cur = { f, levels, li: 0, steps: [], lo: null, hi: null, mode: 'climb', confirm: null, best: null, unsupported: null };
  if (f.key === 'aniso' && !VQ.caps.aniso_ext) Q.cur.unsupported = 'EXT_texture_filter_anisotropic not supported';
  if (f.key === 'hdr' && VQ.caps.hdr_target !== 'supported') Q.cur.unsupported = 'float/half-float colour render target not supported (EXT_color_buffer_float / EXT_color_buffer_half_float missing)';
  if (!levels.length) Q.cur.unsupported = 'no supported level';
  const pu = VQ.precompile && VQ.precompile.unsupported ? VQ.precompile.unsupported[f.key] : null;
  if (pu) Q.cur.unsupported = 'not supported on this device: ' + pu;
  Q.phase = 'sweep';
  B.phase = 'vq';
  if (Q.cur.unsupported) {
    const capv = pu && VQ.precompile.caps && VQ.precompile.caps[f.key] != null ? VQ.precompile.caps[f.key] : (pu ? 0 : null);
      Q.results.push({ feature: f.key, name: f.name, status: 'not supported on this device', reason: Q.cur.unsupported, max_level: capv, capped_to_compiled_level: capv, steps: [] });
      if (pu) logEvent('precompile', 'Feature ' + f.key + ' capped at highest compiled level ' + capv);
    logEvent('bench', 'Feature ' + f.key + ': not supported (' + Q.cur.unsupported + ')');
    Q.fi++;
    return vqBeginSweep();
  }
  Q.cur.value = levels[0];
  vqApplyStep();
  logEvent('bench', 'Sweep ' + f.key + ' starts at ' + levels[0] + ' (reference scene load)');
}

function vqApplyStep(){
  const Q = B.vq, c = Q.cur;
  const { s, load } = vqSettingsFor(c.f, c.value);
  vqApply(s, load);
  B.win = { t0: null, d: [], fr: [] };
}

function vqRecordStep(c, sc, st, verdict){
  c.steps.push({
    value: typeof c.value === 'number' ? rn(c.value, 10000) : c.value,
    t_s: r1(benchE()), frames: st ? st.n : 0,
    avg_fps: st ? st.avg_fps : null, low_1pct_fps: st ? st.low_1pct_fps : null,
    p50_ms: st ? st.p50_ms : null, p95_ms: st ? st.p95_ms : null, p99_ms: st ? st.p99_ms : null,
    verdict, raw: sc.raw, settled: sc.settled, mode: c.mode
  });
}

function vqWindowScore(){
  const w = B.win;
  const st = HLP.frameStats(w.d, 60);
  const sc = HLP.scoreWindow(w.fr || [], { settle: true, settleMs: HLP.SCORING.settleMs * TS, hz: 60 });
  B.win = { t0: null, d: [], fr: [] };
  if (st) S.timelinePlot.push({ t: r1(benchE()), avg: st.avg_fps, low: st.low_1pct_fps, batt: null });
  return { st, sc, verdict: st ? sc.verdict : 'inconclusive' };
}

function vqInconclusiveRepeat(key, label){
  const n = B.inconclusive[key] || 0;
  if (n >= HLP.SCORING.maxRepeats) return false;
  B.inconclusive[key] = n + 1; B.repeatsTotal++;
  logEvent('repeat', 'Inconclusive window (fail in one half only) in ' + label + ': repeated in place (' + (n + 1) + ')');
  B.win = { t0: null, d: [], fr: [] };
  return true;
}

function vqGradeSweep(){
  const Q = B.vq, c = Q.cur, f = c.f;
  const { st, sc, verdict } = vqWindowScore();
  if (!st) return;
  if (verdict === 'inconclusive' && vqInconclusiveRepeat('vq|' + f.key + '|' + c.value + '|' + c.mode, 'sweep ' + f.key + '=' + c.value)) return;
  vqRecordStep(c, sc, st, verdict);
  const pass = verdict !== 'fail';
  const lv = c.levels;
  if (c.mode === 'climb') {
    if (pass) {
      c.best = c.value;
      if (c.li >= lv.length - 1) return vqStartConfirm(c.best, 'passed top supported level');
      c.li++; c.value = lv[c.li];
      return vqApplyStep();
    }
    if (c.best == null) {
      // failed at the lowest level: still use it, flagged
      c.best = c.value;
      return vqStartConfirm(c.best, 'lowest level did not hold 60 fps; kept as the floor');
    }
    if (f.kind === 'disc') return vqStartConfirm(c.best, 'discrete: max passing level ' + c.best + ', next level ' + c.value + ' failed');
    c.lo = c.best; c.hi = c.value; c.mode = 'bisect';
    c.value = rn((c.lo + c.hi) / 2, 10000);
    return vqApplyStep();
  }
  if (c.mode === 'bisect') {
    if (pass) c.lo = c.value; else c.hi = c.value;
    if (c.hi / c.lo <= 1.02) { c.best = c.lo; return vqStartConfirm(c.lo, 'bisect converged: ' + rn(c.lo, 10000) + ' pass / ' + rn(c.hi, 10000) + ' fail within 2%'); }
    c.value = rn((c.lo + c.hi) / 2, 10000);
    return vqApplyStep();
  }
  if (c.mode === 'confirm') {
    c.confirm.windows.push(verdict);
    if (pass) {
      c.confirm.passes++;
      if (c.confirm.passes >= 3) return vqFinishFeature(c.best, true);
      B.win = { t0: null, d: [], fr: [] };
      return;
    }
    c.confirm.fails++;
    // confirmed level failed: step down one level and confirm again
    const idx = lv.indexOf(c.best);
    if (f.kind === 'disc' && idx > 0) { c.best = lv[idx - 1]; }
    else if (f.kind === 'cont') { c.best = rn(c.best * 0.96, 10000); }
    else return vqFinishFeature(c.best, false);
    logEvent('bench', 'Confirm failed for ' + f.key + '; stepping down to ' + c.best + ' and confirming again');
    return vqStartConfirm(c.best, 're-confirm after confirm failure');
  }
}

function vqStartConfirm(v, why){
  const c = B.vq.cur;
  c.mode = 'confirm';
  c.best = v; c.value = v;
  c.confirm = { windows: [], passes: 0, fails: 0, why };
  vqApplyStep();
  logEvent('bench', 'Confirm ' + c.f.key + ' = ' + v + ': ' + why);
}

function vqFinishFeature(v, confirmed){
  const Q = B.vq, c = Q.cur, f = c.f;
  const top = c.levels[c.levels.length - 1];
  Q.results.push({
    feature: f.key, name: f.name, status: 'measured', kind: f.kind,
    max_level: typeof v === 'number' ? rn(v, 10000) : v,
    confirmed_3_windows: confirmed,
    confirm_windows: c.confirm ? c.confirm.windows : [],
    capped_at_top: v >= top,
    top_level_tested: top,
    base_settings: Object.assign({}, VQ.vqBaseSnapshot),
    reference_load: Object.assign({}, REF_LOAD),
    steps: c.steps,
    note: c.confirm ? c.confirm.why : null
  });
  logEvent('bench', 'Feature ' + f.key + ' max = ' + v + (confirmed ? ' (confirmed)' : ' (NOT confirmed)'));
  Q.fi++;
  vqBeginSweep();
}

// ---- combined preset ----
function vqCombinedSettings(qn){
  const Q = B.vq;
  const s = {};
  const base = VQ.vqBaseSnapshot;
  for (const f of VQ_FEATURES) {
    if (f.content) continue;
    const r = Q.results.find(x => x.feature === f.key);
    const mx = r && r.max_level != null ? r.max_level : base[f.key];
    const b = base[f.key];
    let v;
    if (f.kind === 'cont') v = b + (mx - b) * qn;
    else {
      const lv = vqFeatureLevels(f);
      const bi = Math.max(0, lv.indexOf(b)), mi = Math.max(bi, lv.indexOf(mx));
      v = lv[Math.round(bi + (mi - bi) * qn)];
    }
    s[f.key] = f.key === 'resScale' || f.key === 'lights' ? rn(v, 1000) : v;
  }
  return s;
}

function vqBeginCombined(){
  const Q = B.vq;
  Q.timings.sweeps_end_s = r1(benchE());
  Q.phase = 'combined';
  Q.combined = { q: 1, lo: null, hi: null, mode: 'top', steps: [], confirm: null };
  vqApply(vqCombinedSettings(1), REF_LOAD);
  logEvent('bench', 'Combined preset: all features at their per-feature max together (q=1.0)');
}

function vqGradeCombined(){
  const Q = B.vq, C2 = Q.combined;
  const { st, sc, verdict } = vqWindowScore();
  if (!st) return;
  if (verdict === 'inconclusive' && vqInconclusiveRepeat('comb|' + C2.q + '|' + C2.mode, 'combined preset q=' + C2.q)) return;
  const pass = verdict !== 'fail';
  C2.steps.push({ q: rn(C2.q, 10000), t_s: r1(benchE()), verdict, mode: C2.mode, raw: sc.raw, settled: sc.settled, settings: vqCombinedSettings(C2.q) });
  if (C2.mode === 'top') {
    if (pass) { C2.lo = 1; return vqStartCombinedConfirm(1); }
    C2.hi = 1; C2.lo = 0; C2.mode = 'bisect'; C2.q = 0.5;
    return vqApply(vqCombinedSettings(C2.q), REF_LOAD);
  }
  if (C2.mode === 'bisect') {
    if (pass) C2.lo = C2.q; else C2.hi = C2.q;
    if (C2.lo > 0 && C2.hi / C2.lo <= 1.02 || C2.hi - C2.lo <= 0.02) return vqStartCombinedConfirm(C2.lo);
    C2.q = rn((C2.lo + C2.hi) / 2, 10000);
    return vqApply(vqCombinedSettings(C2.q), REF_LOAD);
  }
  if (C2.mode === 'confirm') {
    C2.confirm.windows.push(verdict);
    if (pass) C2.confirm.passes++; else C2.confirm.fails++;
    if (benchE() - C2.confirm.start < BP.combinedConfirmS) return;
    if (C2.confirm.fails === 0 && C2.confirm.passes >= 3) return vqLockPreset(C2.q);
    // failed during the 2-min confirm: step down and retry
    C2.hi = C2.q;
    C2.lo = Math.max(0, C2.q - 0.05);
    C2.q = rn(Math.max(0, C2.q - 0.05), 10000);
    C2.mode = 'bisect';
    logEvent('bench', 'Combined confirm failed at q=' + C2.hi + '; stepping down to q=' + C2.q);
    return vqApply(vqCombinedSettings(C2.q), REF_LOAD);
  }
}

function vqStartCombinedConfirm(q){
  const C2 = B.vq.combined;
  C2.q = q; C2.mode = 'confirm';
  C2.confirm = { start: benchE(), windows: [], passes: 0, fails: 0 };
  vqApply(vqCombinedSettings(q), REF_LOAD);
  logEvent('bench', 'Combined preset q=' + rn(q, 10000) + ': 2-min quality confirm starts');
}

function vqLockPreset(q){
  const Q = B.vq;
  Q.timings.combined_end_s = r1(benchE());
  Q.preset = vqCombinedSettings(q);
  Q.presetQ = q;
  Q.presetJson = vqPresetJson(Q.preset);
  Q.presetHash = vqHash(Q.presetJson);
  Q.combined.confirm_s = r1(benchE() - Q.combined.confirm.start);
  logEvent('bench', 'S26 MAX GRAPHICS PRESET locked at q=' + rn(q, 10000) + ' hash ' + Q.presetHash);
  vqBeginContent();
}

// ---- content ramp at locked max visuals ----
function vqContentLoad(m){
  return {
    draws: Math.round(REF_LOAD.draws * m), tris: Math.round(REF_LOAD.tris * m), particles: Math.round(REF_LOAD.particles * m),
    chars: Math.max(1, Math.round(REF_LOAD.chars * m)), layers: REF_LOAD.layers, texLoad: REF_LOAD.texLoad,
    bodies: Math.min(5000, Math.max(10, Math.round(REF_LOAD.bodies * m)))
  };
}
function vqApplyContent(m){
  const Q = B.vq;
  const load = vqContentLoad(m);
  vqApply(Q.preset, load);
  if (Q.content.bodies !== load.bodies) { glStart(load.bodies, 'content x' + rn(m, 1000)); Q.content.bodies = load.bodies; }
  Q.content.m = m;
  vqCheckLock();
}
function vqCheckLock(){
  const Q = B.vq;
  const js = vqPresetJson(VQ.s);
  const h = vqHash(js);
  Q.lockChecks.push({ t_s: r1(benchE()), hash: h, match: js === Q.presetJson });
}

function vqBeginContent(){
  const Q = B.vq;
  Q.phase = 'content';
  Q.content = { m: 1, li: 0, mode: 'climb', lo: null, hi: null, best: null, steps: [], confirm: null, bodies: null, levels: [1, 1.35, 1.82, 2.46, 3.32, 4.48, 6.05, 8.17, 11.0, 14.9, 20] };
  Q.content.m = 1;
  glStart(REF_LOAD.bodies, 'content reference');
  Q.content.bodies = REF_LOAD.bodies;
  vqApplyContent(1);
  logEvent('bench', 'Content ramp starts at 1.0x with the max graphics preset locked');
}

function vqContentCounts(){
  if (TEST_MODE) {
    // test mode skips drawing, so report the requested scene counts (simulated), not GPU counters
    const q = G.appliedQ || QUALITY;
    let bodies = null; try { const st = window.GameLogicLoad && window.GameLogicLoad.stats(); bodies = st ? st.bodies : null; } catch (_) {}
    return { characters: q.chars, draws: q.draws, triangles: q.tris, particles: q.particles, lights: q.lights, logic_bodies: bodies, source: 'test mode: requested scene counts (simulated, not GPU counters)' };
  }
  const c = countsNow();
  const M = window.GameLogicLoad;
  let bodies = null;
  try { const s = M && M.stats(); bodies = s ? s.bodies : null; } catch (_) {}
  return c ? { characters: c.characters, draws: c.draws_total_camera, triangles: c.tris_total_camera, particles: c.particles, lights: c.lights, logic_bodies: bodies } : null;
}

function vqGradeContent(){
  const Q = B.vq, K = Q.content;
  const { st, sc, verdict } = vqWindowScore();
  if (!st) return;
  vqCheckLock();
  if (verdict === 'inconclusive' && vqInconclusiveRepeat('content|' + K.m + '|' + K.mode, 'content ramp x' + rn(K.m, 1000))) return;
  const pass = verdict !== 'fail';
  const gls = glSample('content');
  K.steps.push({ multiplier: rn(K.m, 10000), t_s: r1(benchE()), verdict, mode: K.mode, raw: sc.raw, settled: sc.settled, counts: vqContentCounts(), game_logic: gls, preset_hash: vqHash(vqPresetJson(VQ.s)) });
  if (K.counts == null) K.counts = vqContentCounts();
  if (K.mode === 'climb') {
    if (pass) {
      K.best = K.m; K.bestCounts = vqContentCounts();
      if (K.li >= K.levels.length - 1) return vqStartContentConfirm(K.best);
      K.li++;
      return vqApplyContent(K.levels[K.li]);
    }
    if (K.best == null) { K.best = K.m; K.bestCounts = vqContentCounts(); return vqStartContentConfirm(K.best); }
    K.lo = K.best; K.hi = K.m; K.mode = 'bisect';
    return vqApplyContent(rn((K.lo + K.hi) / 2, 10000));
  }
  if (K.mode === 'bisect') {
    if (pass) { K.lo = K.m; K.bestCounts = vqContentCounts(); } else K.hi = K.m;
    if (K.hi / K.lo <= 1.02) { K.best = K.lo; return vqStartContentConfirm(K.lo); }
    return vqApplyContent(rn((K.lo + K.hi) / 2, 10000));
  }
  if (K.mode === 'confirm') {
    K.confirm.windows.push(verdict);
    if (pass) {
      K.confirm.passes++;
      if (K.confirm.passes >= 3) return vqFinishContent(true);
      return;
    }
    K.confirm.fails++;
    const lower = rn(K.best * 0.96, 10000);
    logEvent('bench', 'Content confirm failed at x' + K.best + '; stepping down to x' + lower);
    K.best = lower;
    K.confirm = { windows: [], passes: 0, fails: 0 };
    return vqApplyContent(lower);
  }
}
function vqStartContentConfirm(m){
  const K = B.vq.content;
  K.mode = 'confirm'; K.best = m;
  K.confirm = { windows: [], passes: 0, fails: 0 };
  vqApplyContent(m);
  logEvent('bench', 'Content confirm at x' + rn(m, 10000) + ': needs 3 consecutive settled passing windows');
}
function vqFinishContent(ok){
  const Q = B.vq;
  Q.content.confirmed = ok;
  Q.content.finalCounts = vqContentCounts() || Q.content.bestCounts;
  Q.timings.content_end_s = r1(benchE());
  vqCheckLock();
  finish('completed');
}

function vqTick(){
  try { vqTickInner(); } catch (err) { vqStepFailed('vq ' + (B.vq ? B.vq.phase : '?'), err); }
}
function vqTickInner(){
  const Q = B.vq;
  if (CTX.lost) return;
  const e = benchE();
  const w = B.win;
  if (B.intr.active && !B.intr.limitScored) return;
  if (!Q.refCounts && C.last && Q.phase === 'sweep') { const c = countsNow(); if (c) Q.refCounts = { characters: c.characters, draws: c.draws_total_camera, triangles: c.tris_total_camera, particles: c.particles, lights: c.lights, logic_bodies: 0, note: 'logic workers start in the content phase; reference logic bodies setting ' + REF_LOAD.bodies + ' per worker' }; }
  if (Q.refreshD.length < 240 && S.frameDeltas.length) Q.refreshD.push(S.frameDeltas[S.frameDeltas.length - 1]);
  if (w.t0 == null || e - w.t0 < VQ_WIN_S * TS) return;
  Q.windows++;
  if (Q.phase === 'sweep') vqGradeSweep();
  else if (Q.phase === 'combined') vqGradeCombined();
  else if (Q.phase === 'content') vqGradeContent();
}

function vqSimModel(){
  const Q = B.vq;
  const s = VQ.s || VQ_BASE;
  let cost = 0.35;
  cost += 0.25 * s.resScale * s.resScale;
  cost += 0.02 * s.msaa;
  cost += 0.00002 * s.texSize;
  cost += 0.004 * s.aniso;
  cost += 0.00003 * s.shadowSize;
  cost += 0.004 * s.pcfTaps;
  cost += 0.05 * s.pbr;
  cost += 0.03 * (s.bloom + s.ssao + s.dof + s.ssr + s.fog + s.hdr);
  cost += 0.0015 * s.lights;
  const qa = G.appliedQ || QUALITY;
  cost += 0.12 * (qa.tris / REF_LOAD.tris) * 0.5;
  cost += 0.05 * (qa.particles / REF_LOAD.particles) * 0.5;
  if (Q.phase === 'content') cost += 0.25 * (Q.content.m - 1) / 3;
  const limit = 1.0;
  if (cost <= limit) return { avg: 60, low: 59.4, hz: 60 };
  const avg = Math.max(8, 60 * limit / cost);
  return { avg, low: avg * 0.9, hz: 60 };
}


// =====================================================================================
// v1.1.1 HARDENING: precompile, exception guard, context loss/restore, whole-number counts
// =====================================================================================
const COMPILE_TEST = qs.get('compiletest') === '1';
const COUNT_FEATURES = ['lights', 'tris', 'particles'];
const COUNT_KEYS = ['lights', 'particles', 'characters', 'draws', 'triangles', 'logic_bodies', 'tris', 'chars'];
function flr(x){ return typeof x === 'number' && isFinite(x) ? Math.floor(x) : x; }
function floorCounts(o){
  if (!o || typeof o !== 'object') return o;
  const r = Object.assign({}, o);
  for (const k of COUNT_KEYS) if (typeof o[k] === 'number') { r[k] = Math.floor(o[k]); r[k + '_raw'] = o[k]; }
  return r;
}
function trimLog(s){ s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > 300 ? s.slice(0, 300) + '…' : s; }
function runErr(m){
  const e = $('runErr'); if (!e) return;
  e.style.display = 'block';
  e.textContent = (e.textContent ? e.textContent + '\n' : '') + m;
}
function vqTryProgram(name, fs){
  try {
    if (VQ.breakShader && VQ.breakShader === name) fs = fs + '\nthis is not valid glsl;\n';
    const vs = '#version 300 es\nprecision highp float;\nout vec2 vUV;\nvoid main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUV = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }';
    const p = gl.createProgram();
    const a = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(a, vs); gl.compileShader(a);
    if (!gl.getShaderParameter(a, gl.COMPILE_STATUS)) return { ok: false, error: 'vertex: ' + trimLog(gl.getShaderInfoLog(a)) };
    const b = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(b, '#version 300 es\nprecision highp float;\nin vec2 vUV;\nout vec4 fragColor;\n' + fs); gl.compileShader(b);
    if (!gl.getShaderParameter(b, gl.COMPILE_STATUS)) return { ok: false, error: 'fragment: ' + trimLog(gl.getShaderInfoLog(b)) };
    gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return { ok: false, error: 'link: ' + trimLog(gl.getProgramInfoLog(p)) };
    p.loc = {};
    VQ.prog[name] = p;
    return { ok: true, error: null };
  } catch (err) { return { ok: false, error: trimLog(err && err.message || err) }; }
}
function tryGetProg(o){ try { getProg(o); return { ok: true, error: null }; } catch (err) { return { ok: false, error: trimLog(err && err.message || err) }; } }

function vqPrecompile(){
  const P = { started_at_s: r1(benchE()), variants: [], caps: {}, unsupported: {}, notes: [] };
  VQ.precompile = P;
  const rec = (variant, feature, level, r) => {
    P.variants.push({ variant, feature, level, status: r.ok ? 'ok' : 'failed', error: r.ok ? null : r.error });
    if (!r.ok) logEvent('precompile', 'Precompile ' + variant + ' FAILED: ' + r.error);
    return r.ok;
  };
  const caps = VQ.caps;
  try {
    const lightLevels = [512, 256, 128, 64, 32, 16, 8, 4, 2, 1];
    let lightCap = null, lastErr = null;
    for (const L of lightLevels) {
      const rs = [
        tryGetProg({ kind: 'scene', ground: 1, maxL: L }),
        tryGetProg({ kind: 'scene', inst: 1, maxL: L }),
        tryGetProg({ kind: 'scene', maxL: L }),
        tryGetProg({ kind: 'tex', maxL: L }),
        tryGetProg({ kind: 'skin', maxL: L })
      ];
      const bad = rs.find(x => !x.ok);
      rec('scene programs, MAXL=' + L, 'lights', L, bad ? { ok: false, error: bad.error } : { ok: true });
      if (!bad) { lightCap = L; break; }
      lastErr = bad.error;
    }
    for (const o of [{ kind: 'depth' }, { kind: 'blob' }, { kind: 'particles' }, { kind: 'skindepth' }, { kind: 'skinblob' }, { kind: 'layer', lt: 0 }, { kind: 'layer', lt: 1 }, { kind: 'layer', lt: 2 }, { kind: 'layer', lt: 3 }]) {
      rec('scene program ' + o.kind + (o.lt != null ? ' lt' + o.lt : ''), null, null, tryGetProg(o));
    }
    if (lightCap == null) { P.unsupported.lights = 'scene shaders failed to compile at every light count: ' + lastErr; P.caps.lights = 1; }
    else if (lightCap < 512) { P.caps.lights = lightCap; P.notes.push('lights capped at ' + lightCap + ' (higher light-count shader variants failed)'); }

    const progOf = { pbr: VQ_FS_PBR, bright: VQ_FS_BRIGHT, blur: VQ_FS_BLUR, ssao: VQ_FS_SSAO, comp: VQ_FS_COMP };
    const progOk = {};
    for (const n in progOf) progOk[n] = rec('VQ program ' + n + ' (max level)', n === 'bright' || n === 'blur' ? 'bloom' : n === 'comp' ? 'composite' : n, 'max', vqTryProgram(n, progOf[n]));
    if (!progOk.pbr) P.unsupported.pbr = 'PBR shader failed to compile';
    if (!progOk.bright || !progOk.blur) P.unsupported.bloom = 'bloom shader failed to compile';
    if (!progOk.ssao) P.unsupported.ssao = 'SSAO shader failed to compile';
    if (!progOk.comp) { P.notes.push('composite shader failed: post effects cannot be applied'); ['dof', 'ssr', 'fog', 'hdr'].forEach(k => P.unsupported[k] = 'composite shader failed to compile'); }
    for (const k of ['dof', 'ssr', 'fog']) if (progOk.comp && !P.unsupported[k]) rec('composite with ' + k + ' at max level 3', k, 3, { ok: true });
    if (progOk.comp && caps.hdr_target === 'supported') rec('composite with hdr at max level 2', 'hdr', 2, { ok: true });

    let msaaCap = 0;
    for (const n of [8, 4, 2]) {
      if (n > caps.max_samples) { rec('MSAA ' + n + 'x framebuffer', 'msaa', n, { ok: false, error: 'MSAA ' + n + ' above MAX_SAMPLES ' + caps.max_samples }); continue; }
      let ok = false, err = null;
      try {
        while (gl.getError()) {}
        const fb = gl.createFramebuffer(), rb = gl.createRenderbuffer(), rd = gl.createRenderbuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, caps.hdr_target === 'supported' ? gl.RGBA16F : gl.RGBA8, 64, 64);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
        gl.bindRenderbuffer(gl.RENDERBUFFER, rd); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.DEPTH_COMPONENT24, 64, 64);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rd);
        const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        ok = st === gl.FRAMEBUFFER_COMPLETE; if (!ok) err = 'multisample framebuffer incomplete 0x' + st.toString(16);
        const ge = gl.getError(); if (ge) { ok = false; err = (err ? err + '; ' : '') + 'GL error 0x' + ge.toString(16); }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteRenderbuffer(rb); gl.deleteRenderbuffer(rd);
      } catch (e) { err = trimLog(e.message || e); }
      rec('MSAA ' + n + 'x framebuffer', 'msaa', n, { ok, error: err });
      if (ok && n > msaaCap) msaaCap = n;
    }
    P.caps.msaa = msaaCap;
    caps.msaa_levels = caps.msaa_levels.filter(n => n <= msaaCap);

    let texCap = null;
    for (const sz of [8192, 4096, 2048, 1024, 512]) {
      if (sz > caps.max_texture_size) { rec('texture ' + sz, 'texSize', sz, { ok: false, error: 'above MAX_TEXTURE_SIZE ' + caps.max_texture_size }); continue; }
      let ok = false, err = null;
      try {
        while (gl.getError()) {}
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, sz, sz);
        const ge = gl.getError(); ok = !ge; if (ge) err = 'GL error 0x' + ge.toString(16) + ' allocating ' + sz;
        gl.deleteTexture(t);
      } catch (e) { err = trimLog(e.message || e); }
      rec('texture ' + sz, 'texSize', sz, { ok, error: err });
      if (ok) { texCap = sz; break; }
    }
    if (texCap != null) { P.caps.texSize = texCap; caps.tex_levels = caps.tex_levels.filter(n => n <= texCap); }
    else P.unsupported.texSize = 'no texture size could be allocated';

    let shCap = null;
    for (const sz of [4096, 2048, 1024]) {
      if (sz > caps.max_texture_size) { rec('shadow map ' + sz, 'shadowSize', sz, { ok: false, error: 'above MAX_TEXTURE_SIZE' }); continue; }
      let ok = false, err = null;
      try {
        while (gl.getError()) {}
        const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, sz, sz, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
        const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        const ge = gl.getError();
        ok = st === gl.FRAMEBUFFER_COMPLETE && !ge;
        if (!ok) err = 'shadow framebuffer status 0x' + st.toString(16) + (ge ? ', GL error 0x' + ge.toString(16) : '');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
      } catch (e) { err = trimLog(e.message || e); }
      rec('shadow map ' + sz, 'shadowSize', sz, { ok, error: err });
      if (ok) { shCap = sz; break; }
    }
    if (shCap != null) P.caps.shadowSize = shCap; else P.unsupported.shadowSize = 'no shadow map size could be allocated';

    if (!caps.aniso_ext) { P.unsupported.aniso = 'EXT_texture_filter_anisotropic not supported'; P.caps.aniso = 1; }
    else rec('anisotropic filtering extension, max ' + caps.max_aniso, 'aniso', caps.max_aniso, { ok: true });
    if (caps.hdr_target !== 'supported') P.unsupported.hdr = 'float/half-float colour render target not supported';

    for (const k of ['pbr', 'bloom', 'ssao', 'dof', 'ssr', 'fog', 'hdr']) if (P.unsupported[k]) P.caps[k] = 0;
  } catch (err) {
    P.notes.push('precompile aborted by exception: ' + trimLog(err && err.message || err));
    logEvent('precompile', 'Precompile exception (run continues): ' + trimLog(err && err.stack || err));
  }
  P.failed = P.variants.filter(v => v.status === 'failed').length;
  P.ended_at_s = r1(benchE());
  logEvent('precompile', 'Precompile done: ' + P.variants.length + ' variants, ' + P.failed + ' failed; caps ' + JSON.stringify(P.caps) + '; unsupported ' + JSON.stringify(P.unsupported));
  return P;
}

const CTX = { lost: false, lostAt: 0, restoreTried: false, losses: 0, restores: 0, rebuilds: 0, gaveUp: false };
function ctxLostHandler(e){
  e.preventDefault();
  S.ctxLost = true;
  if (!S.running || !B) { logEvent('webgl', 'WebGL context lost (not running)'); return; }
  if (CTX.lost) return;
  CTX.lost = true; CTX.lostAt = performance.now(); CTX.restoreTried = false; CTX.losses++;
  logEvent('context_lost', 'context_lost: WebGL context lost in ' + intrWhere() + '; window discarded, waiting for restore');
  try { if (!B.intr.active) intrBegin('context_lost', null); } catch (_) {}
}
function ctxRebuild(){
  G = {}; progCache = {}; LIGHT_GL = null;
  initResources();
  ensureLightTex();
  camProj = perspective(FOVY, W / H, 0.2, 600);
  VQ.prog = {}; VQ.fbo = null; VQ.tex = null; VQ.shadowSize = 0;
  FX.tex = [null, null, null]; FX.fbo = [null, null, null]; FX.dummy = null;
  vqDetectCaps();
  if (VQ.precompile && VQ.precompile.caps && VQ.precompile.caps.msaa != null) VQ.caps.msaa_levels = VQ.caps.msaa_levels.filter(n => n <= VQ.precompile.caps.msaa);
  if (B && B.vq) {
    const Q = B.vq;
    if (Q.phase === 'content' && Q.content) vqApplyContent(Q.content.m);
    else if (Q.phase === 'combined' && Q.combined) vqApply(vqCombinedSettings(Q.combined.q), REF_LOAD);
    else if (Q.cur) vqApplyStep();
    else vqApply(VQ_BASE, REF_LOAD);
  }
  while (gl.getError()) {}
  CTX.rebuilds++;
}
function ctxRestoredHandler(){
  S.ctxLost = false;
  if (!CTX.lost) { logEvent('webgl', 'WebGL context restored (was not marked lost)'); return; }
  const dt = Math.round(performance.now() - CTX.lostAt);
  try { ctxRebuild(); logEvent('context_restored', 'context_restored: after ' + dt + ' ms; GL resources rebuilt (programs, buffers, textures, FBOs); interrupted window repeated'); }
  catch (err) { logEvent('context_restored', 'context_restored: after ' + dt + ' ms; rebuild FAILED: ' + trimLog(err && err.message || err)); runErr('Context restored but rebuild failed: ' + trimLog(err && err.message || err)); }
  CTX.lost = false; CTX.restores++;
  try { if (B && B.intr.active) { B.intr.durMs = dt; intrEnd(); } } catch (_) {}
  S.lastFrame = 0;
  if (B && B.test) B.test.last = performance.now();
}
function ctxWatch(){
  if (!CTX.lost || !S.running) return;
  const dt = performance.now() - CTX.lostAt;
  if (dt > 5000 && !CTX.restoreTried) {
    CTX.restoreTried = true;
    let ok = false;
    try { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) { ext.restoreContext(); ok = true; } } catch (_) {}
    logEvent('context_lost', 'context not restored after ' + Math.round(dt) + ' ms; requested WEBGL_lose_context.restoreContext()' + (ok ? '' : ' (extension unavailable)'));
  }
  if (dt > 10000 && !CTX.gaveUp) {
    CTX.gaveUp = true;
    logEvent('context_lost', 'context still lost after ' + Math.round(dt) + ' ms; finishing with the results so far');
    runErr('WebGL context was lost and not restored; showing the results collected so far.');
    S.ctxLost = false;
    finish('context_lost_not_restored');
  }
}

function vqCompileTestRun(){
  const out = { variants: [], precompile: VQ.precompile };
  const caps = VQ.caps;
  const maxOf = {
    resScale: caps.max_res_scale, msaa: caps.msaa_levels.length ? caps.msaa_levels[caps.msaa_levels.length - 1] : 0,
    texSize: caps.tex_levels.length ? caps.tex_levels[caps.tex_levels.length - 1] : 512,
    aniso: caps.aniso_levels.length ? caps.aniso_levels[caps.aniso_levels.length - 1] : 1,
    shadowSize: 4096, pcfTaps: 25, pbr: 3, bloom: 3, ssao: 3, dof: 3, ssr: 3, fog: 3, hdr: 2, lights: 512
  };
  const list = [];
  for (const k in maxOf) list.push({ name: k + ' at max (' + maxOf[k] + ') alone', set: { [k]: maxOf[k] }, load: {} });
  list.push({ name: 'tris at max (24000000) alone', set: {}, load: { tris: 24000000 } });
  list.push({ name: 'particles at max (1500000) alone', set: {}, load: { particles: 1500000 } });
  list.push({ name: 'ALL features combined at max', set: Object.assign({}, maxOf), load: { tris: 24000000, particles: 1500000, draws: 4000, chars: 24 } });
  list.push({ name: 'ALL shader features at max + reduced geometry (tris 100000, particles 10000)', set: Object.assign({}, maxOf), load: { tris: 100000, particles: 10000 } });
  for (const v of list) {
    const row = { variant: v.name, compile_link: 'ok', frame_rendered: false, gl_error: null, pixel: null, result: 'failed', error: null };
    try {
      while (gl.getError()) {}
      const s = Object.assign({}, VQ_BASE, v.set);
      vqApply(s, Object.assign({}, REF_LOAD, v.load));
      const need = ['comp'];
      if (s.pbr > 0) need.push('pbr');
      if (s.bloom > 0) need.push('bright', 'blur');
      if (s.ssao > 0) need.push('ssao');
      const missing = need.filter(n => !VQ.prog[n]);
      for (let i = 0; i < 3; i++) { vqDraw(performance.now() + i * 16); gl.finish(); }
      gl.finish();
      const px = new Uint8Array(4 * W * H);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let nonBlack = 0, sum = 0;
      for (let i = 0; i < px.length; i += 4) { const l = px[i] + px[i+1] + px[i+2]; sum += l; if (l > 12) nonBlack++; }
      const n = px.length / 4;
      row.pixel = { non_black_pct: rn(100 * nonBlack / n, 10), mean_rgb_sum: rn(sum / n, 10) };
      const ge = gl.getError();
      row.gl_error = ge ? '0x' + ge.toString(16) : 'none';
      row.compile_link = missing.length ? 'failed (missing program: ' + missing.join(',') + ')' : 'ok';
      row.frame_rendered = nonBlack / n > 0.02;
      const errs = [];
      if (missing.length) errs.push('program missing: ' + missing.join(','));
      if (ge) errs.push('gl error 0x' + ge.toString(16));
      if (!row.frame_rendered) errs.push('readPixels mostly black');
      if (VQ.fbo && !VQ.fbo.resComplete) errs.push('scene framebuffer incomplete');
      if (s.msaa > 0 && VQ.fbo && !VQ.fbo.msaaOk) errs.push('MSAA framebuffer incomplete');
      row.result = errs.length ? 'failed' : 'OK';
      row.error = errs.length ? errs.join('; ') : null;
    } catch (err) {
      row.error = trimLog(err && err.message || err);
      if (/compile|link|shader/i.test(row.error)) row.compile_link = 'failed';
    }
    out.variants.push(row);
  }
  out.all_ok = out.variants.every(r => r.result === 'OK');
  window.__s26CompileTest = out;
  return out;
}

function vqDrawFailed(err){
  const m = trimLog(err && err.message || err);
  B.drawFails = (B.drawFails || 0) + 1;
  if (B.drawFails <= 20) { logEvent('error', 'Draw failed (run continues): ' + m); runErr('Draw failed, continuing: ' + m); }
  // settings are left untouched so the locked preset stays byte-identical; the frame is skipped and the run continues
}
function vqStepFailed(where, err){
  const m = trimLog(err && err.message || err);
  logEvent('error', 'Step failed in ' + where + ' (run continues): ' + m);
  runErr('Step failed in ' + where + ', continuing: ' + m);
  try {
    const Q = B.vq;
    if (!Q) return finish('error_no_state');
    if (Q.phase === 'sweep' && Q.cur) {
      const c = Q.cur;
      Q.results.push({ feature: c.f.key, name: c.f.name, status: 'not measured', reason: 'step exception: ' + m, max_level: c.best, steps: c.steps });
      Q.fi++;
      return vqBeginSweep();
    }
    if (Q.phase === 'combined') {
      if (Q.combined && Q.combined.lo != null) return vqLockPreset(Q.combined.lo);
      Q.preset = Object.assign({}, VQ.vqBaseSnapshot); Q.presetQ = 0; Q.presetJson = vqPresetJson(Q.preset); Q.presetHash = vqHash(Q.presetJson);
      Q.combined = Q.combined || { steps: [], confirm: null };
      return vqBeginContent();
    }
    if (Q.phase === 'content') return vqFinishContent(false);
  } catch (e2) {
    logEvent('error', 'Recovery failed: ' + trimLog(e2 && e2.message || e2));
    try { finish('error_recovered'); } catch (_) {}
  }
}

function floorFeatureResult(r){
  const o = Object.assign({}, r);
  if (COUNT_FEATURES.includes(r.feature) && typeof r.max_level === 'number') { o.max_level = Math.floor(r.max_level); o.max_level_raw = r.max_level; }
  return o;
}
function floorFeatureCounts(features){
  const o = {};
  for (const k in features) {
    const f = Object.assign({}, features[k]);
    if (COUNT_FEATURES.includes(k) && typeof f.max_level === 'number') { f.max_level = Math.floor(f.max_level); f.max_level_raw = features[k].max_level; }
    o[k] = f;
  }
  return o;
}

async function start(){
  if (S.running) return;
  showScreen('run');
  S.events = []; S.frameDeltas = []; S.liveFps = []; S.timelinePlot = []; S.done = false;
  S.tapT = performance.now(); S.t0 = S.tapT;

  cssW = window.innerWidth; cssH = window.innerHeight;
  if ((TEST_MODE || COMPILE_TEST) && !forceBuf) {
    W = 160; H = 90; // test mode only: tiny backbuffer so SwiftShader stays fast; scoring uses simulated frame times
  } else if (forceBuf && /^\d+x\d+$/.test(forceBuf)) {
    const [bw, bh] = forceBuf.split('x').map(Number); W = bw; H = bh;
  } else {
    const dpr = window.devicePixelRatio || 1;
    W = Math.min(TARGET_W, Math.round(cssW * dpr));
    H = Math.min(TARGET_H, Math.round(cssH * dpr));
    if (W < 320) W = Math.round(cssW * dpr);
    if (H < 320) H = Math.round(cssH * dpr);
  }
  cv.width = W; cv.height = H;
  gl = cv.getContext('webgl2', { antialias: false, powerPreference: 'high-performance', desynchronized: true });
  if (!gl) { showErr('WebGL2 is required and not available in this browser.'); showScreen('start'); return; }
  instrument(gl);
  if (!cv.__ctxHooked) { cv.__ctxHooked = true; cv.addEventListener('webglcontextlost', ctxLostHandler); cv.addEventListener('webglcontextrestored', ctxRestoredHandler); }

  G = {}; progCache = {}; LIGHT_GL = null;
  initResources();
  LIGHTS = genLights();
  ensureLightTex();
  camProj = perspective(FOVY, W / H, 0.2, 600);
  // FX initialized by initResources() -> resetShadowFx()

  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  S.info = {
    renderer: 'WebGL2',
    gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'not measured (WEBGL_debug_renderer_info unavailable)',
    build: BUILD,
    drawing_buffer: gl.drawingBufferWidth + 'x' + gl.drawingBufferHeight,
    css_viewport: cssW + 'x' + cssH,
    device_pixel_ratio: window.devicePixelRatio || 1,
    max_texture_size: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    max_fragment_uniform_vectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
    cores: navigator.hardwareConcurrency || 'not measured',
    device_memory_gb: navigator.deviceMemory || 'not measured',
    user_agent: navigator.userAgent,
    started_at: new Date().toISOString()
  };
  $('info').textContent = 'WebGL2 · buffer ' + S.info.drawing_buffer + ' · DPR ' + S.info.device_pixel_ratio + ' · light cap ' + LIGHT_HARD_CAP + ' (RGBA32F tex)';

  await initBattery();
  await requestWake();

  B = benchInit();
  B.battery.start = { level: S.batt.level, charging: S.batt.charging, api: S.batt.api };
  B.touch.start($('run'));
  B.mem.sample(0, 'start');
  window.__s26bench = B;

  S.running = true; S.lastFrame = 0;
  vqDetectCaps();
  VQ.breakShader = (TEST_MODE || COMPILE_TEST) ? qs.get('breakshader') : null;
 
  vqPrecompile();
 
  VQ.vqBaseSnapshot = Object.assign({}, VQ_BASE);
  VQ.vqBaseSnapshot.aniso = Math.min(VQ_BASE.aniso, VQ.caps.max_aniso);
  B.vq = vqInit();
  B.phase = 'vq';
  if (COMPILE_TEST) {
    try { vqApply(VQ_BASE, REF_LOAD); vqCompileTestRun(); } catch (err) { window.__s26CompileTest = { error: String(err && err.message || err) }; }
    S.running = false;
    return;
  }
  try { vqBeginSweep(); } catch (err) { vqStepFailed('start sweep', err); }
  S.raf = requestAnimationFrame(frame);
  S.tick = setInterval(benchTick, TEST_MODE ? 50 : 200);
  updateOverlay(0);
}

function buildResult(reason){
  const e = benchE();
  const F = B.full, H2 = B.hold, L = B.light;
  const bs = B.battery.start || {}, be = B.battery.end || {};

  // Hold summary + thermal analysis
  const okBuckets = H2.buckets.filter(x => x.low_1pct_fps != null);
  const holdSummary = okBuckets.length ? {
    status: 'measured',
    buckets: okBuckets.length,
    buckets_holding_60: okBuckets.filter(x => x.held_60).length,
    avg_fps_mean: rn(okBuckets.reduce((a, x) => a + x.avg_fps, 0) / okBuckets.length, 10),
    low_1pct_min: Math.min(...okBuckets.map(x => x.low_1pct_fps)),
    low_1pct_mean: rn(okBuckets.reduce((a, x) => a + x.low_1pct_fps, 0) / okBuckets.length, 10),
    p50_ms_mean: rn(okBuckets.reduce((a, x) => a + x.p50_ms, 0) / okBuckets.length, 100),
    p95_ms_max: Math.max(...okBuckets.map(x => x.p95_ms)),
    p99_ms_max: Math.max(...okBuckets.map(x => x.p99_ms)),
    worst_frame_ms_max: Math.max(...okBuckets.map(x => x.worst_ms || 0)),
    stddev_ms_mean: rn(okBuckets.reduce((a, x) => a + x.stddev_ms, 0) / okBuckets.length, 100),
    off_cadence_pct_mean: rn(okBuckets.reduce((a, x) => a + x.off_cadence_pct, 0) / okBuckets.length, 10)
  } : { status: 'not measured', reason: 'Phase 2 warm hold did not complete any bucket' };

  const thermal = HLP.analyzeThermalThrottle(H2.buckets, BP.passLow);

  // Phase 2 battery
  const holdBattDrop = H2.battery_start && H2.battery_end && H2.battery_start.level != null && H2.battery_end.level != null
    ? rn((H2.battery_start.level - H2.battery_end.level) * 100, 100) : 'not measured';

  // Phase 3 light summary & battery drain per minute
  const lightDurMin = L.start_s != null && L.end_s != null && L.end_s > L.start_s ? (L.end_s - L.start_s) / 60 : null;
  let lightDrainPerMin = 'not measured';
  let lightDrainReason = null;
  if (L.battery_start && L.battery_end && L.battery_start.level != null && L.battery_end.level != null && lightDurMin && lightDurMin > 0) {
    if (L.battery_start.charging || L.battery_end.charging) {
      lightDrainPerMin = 'not measured';
      lightDrainReason = 'device was charging during Phase 3';
    } else {
      lightDrainPerMin = rn(((L.battery_start.level - L.battery_end.level) * 100) / lightDurMin, 1000);
    }
  } else {
    lightDrainReason = S.batt.api;
  }

  const pacing60 = L.sub60.stats ? L.sub60.stats : { status: 'not measured', reason: 'Phase 3A (60 Hz) did not complete' };
  const pacing120 = (L.refresh && L.refresh.supports_120hz)
    ? (L.sub120.stats ? L.sub120.stats : { status: 'not measured', reason: 'Phase 3B (120 Hz) did not complete' })
    : { status: 'not measured', reason: 'display refresh rate detected as ' + (L.refresh && L.refresh.detected_hz ? L.refresh.detected_hz + ' Hz' : 'unknown') + ' (120 Hz not available)' };

  const lightObj = {
    start_s: L.start_s,
    end_s: L.end_s,
    duration_s: L.start_s != null && L.end_s != null ? r1(L.end_s - L.start_s) : null,
    scene_targets: LIGHT_TARGETS,
    refresh_detection: L.refresh || { status: 'not measured', reason: 'Phase 3 not reached' },
    pacing_60hz: pacing60,
    pacing_120hz: pacing120,
    battery_drain_pct_per_min: lightDrainPerMin,
    battery_drain_note: lightDrainReason
  };

  // ---- v1.1.0 S26 TRUE MAX BASELINE: highest full-scene level that completed a full 20-min hold ----
  const HC = B.holdCtl;
  const done20 = HC.completed20.slice().sort((a, b) => b.level - a.level);
  const baseLevel = done20.length ? done20[0].level : null;
  const baseAttempt = baseLevel != null ? HC.attempts.filter(a => a.level === baseLevel && a.outcome === 'completed_20min').pop() : null;
  const baseCont = baseAttempt ? baseAttempt.continuous_s : null;
  const baseTargets = baseLevel != null ? fullCfg(baseLevel) : null;
  const finalBuckets = H2.buckets.filter(b => baseAttempt && b.attempt === baseAttempt.attempt);
  const sustainedFailBuckets = finalBuckets.filter(b => b.verdict === 'fail').length;
  const isolatedFailBuckets = finalBuckets.filter(b => b.verdict === 'fail').length;
  const settledP95Max = finalBuckets.length ? Math.max(...finalBuckets.map(b => b.settled && b.settled.p95_ms != null ? b.settled.p95_ms : 0)) : null;
  // shadow tier by the sustained rule: stays Full unless the completed hold shows sustained failure
  const shadowTier = sustainedFailBuckets >= 2 ? 1 : 0;
  const shadowLabel = shadowTier === 0 ? 'Tier 0 Full (2x2048)' : 'Tier 1 Reduced (1x2048)';
  const intrCount = S.events.filter(x => x.type === 'interruption').length;
  const repeatsTotal = B.repeatsTotal + Object.values(B.intr.repeats).reduce((a, x) => a + x, 0);
  const held20 = baseCont != null && baseCont >= 1200 * TS - 1 * TS;
  const confParts = [
    'windows repeated: ' + repeatsTotal,
    'interruptions: ' + intrCount,
    baseCont != null ? 'final level ' + baseLevel + 'x held continuously for ' + fmt(baseCont / TS) + (held20 ? ' (full 20:00 hold completed)' : ' (UNDER 20:00 continuous: not a full 20-min hold)') : 'no level completed a hold'
  ];
  if (HC.stepDowns) confParts.push('hold step-downs: ' + HC.stepDowns);
  if (HC.phase3Mode === 'shortened') confParts.push('Phase 3 was shortened to fit the 75 min cap');
  if (HC.fallback) confParts.push(HC.fallback);
  if (B.test) confParts.push('TEST MODE: durations time-compressed by ts=' + TS + ', not real device data');
  const baseline = {
    title: 'S26 TRUE MAX BASELINE',
    status: baseLevel != null ? (held20 ? 'established' : 'hold shorter than 20 min') : 'not established (no level completed a full 20-min hold)',
    level_multiplier: baseLevel,
    draws: baseTargets ? baseTargets.draws : null,
    triangles: baseTargets ? baseTargets.tris : null,
    particles: baseTargets ? baseTargets.particles : null,
    lights: baseTargets ? baseTargets.lights : null,
    shadow_tier: shadowTier,
    shadow_tier_label: shadowLabel,
    shadow_tier_rule: 'Tier 0 Full unless the completed hold shows sustained failure (two consecutive settled failing buckets); one-off hitches never drop it. Sustained failing buckets in final hold: ' + sustainedFailBuckets + '; settled p95 max ' + settledP95Max + ' ms',
    margin_applied: 'none (no 0.85 margin, no thermal scaling; the baseline itself is never lowered)',
    final_level_continuous_hold_s: baseCont != null ? r1(baseCont / TS) : null,
    final_level_continuous_hold: baseCont != null ? fmt(baseCont / TS) : null,
    full_20min_hold_completed: held20,
    windows_repeated: repeatsTotal,
    interruptions: intrCount,
    hold_attempts: HC.attempts,
    step_downs: HC.stepDowns,
    step_down_decisions: HC.decisions,
    phase3_mode: HC.phase3Mode,
    confidence_line: 'Confidence: ' + confParts.join(' · '),
    time_plan: Object.assign({
      hard_cap: '75:00',
      phase1_sweeps: '5 axes x 75 s slots = 6:15 max',
      phase1_search: 'climb until sustained fail, bisect to within 2%, then 3 consecutive settled confirm windows; the old 12:00 Phase 1 deadline is extended, not cut short',
      phase2: '20:00 continuous hold; a sustained failure (two consecutive settled failing buckets) steps down 4% and re-holds a FULL 20:00',
      phase3: '5:00',
      worst_case_note: 'Phase 1 (assume 12:00) + hold failing at 19:00 + full 20:00 re-hold + Phase 3 5:00 = 56:00 <= 75:00. Two late failures: 12:00 + 19:00 + 19:00 + 20:00 + 5:00 = 75:00. If a further re-hold cannot fit a full 20:00, Phase 3 is shortened first; if even that cannot fit, the baseline falls back to the last level that completed a full 20:00 hold (or is not established) and the confidence line says so.'
    }, HLP.worstCasePlan(720))
  };

  const ceilTargets = F.ceiling != null ? fullCfg(F.ceiling) : null;
  const budgets = HLP.computeBudgets({
    ceiling: F.ceiling,
    ceilingTargets: ceilTargets,
    holdSummary: holdSummary.status === 'measured' ? holdSummary : null,
    thermal: thermal,
    light: lightObj
  });

  budgets.rule = 'HEAVY = S26 TRUE MAX BASELINE: the highest full-scene level that completed a full 20:00 warm hold, with no 0.85 margin and no thermal scaling. The baseline itself is never lowered; lower quality is a per-game style choice on top of it. Shadow tier by the sustained rule. ' + budgets.rule.slice(budgets.rule.indexOf('LIGHT ='));
  if (baseline.level_multiplier != null) {
    budgets.heavy = {
      status: 'recommended', source: 'true_max_baseline',
      ceiling_multiplier: baseline.level_multiplier,
      recommended_multiplier: baseline.level_multiplier,
      margin_factor: 1,
      margin_note: 'No margin: equals the level that completed the full 20-min hold (' + baseline.status + ')',
      draws: baseline.draws, triangles: baseline.triangles, particles: baseline.particles, lights: baseline.lights,
      shadow_tier: baseline.shadow_tier, shadow_tier_label: baseline.shadow_tier_label
    };
  } else {
    budgets.heavy = { status: 'not measured', reason: baseline.status };
  }

  const cappedAxes = B.sweeps.filter(s => s.capped).map(s => s.axis);
  if (F.capped) cappedAxes.push('full_scene');

  return {
    tool: 'SlimeTrail S26 Ultra All-in-One Benchmark',
    file: B.fileName,
    build: BUILD,
    credits: 'Designed and created by SlimeTrail Productions',
    test_mode: B.test ? 'SIMULATED (?autotest=1, ts=' + TS + ', trs=' + TRS + ') — NOT real device data' : false,
    started_at: S.info.started_at,
    ended_at: new Date().toISOString(),
    total_duration_s: r1(e),
    end_reason: reason,
    phase_timings_s: {
      design_full_length: { phase1_deadline_s: 720, phase1_deadline_policy: 'extended if the search is not finished (never cut short)', phase2_warm_hold_s: 1200, phase2_note: 'each re-hold after a step-down is a full 1200 s', phase3_light_load_s: 300, total_target_s: 2220, hard_cap_s: 4500 },
      actual: {
        sweeps_end_s: B.phaseTimings.sweeps_end_s != null ? B.phaseTimings.sweeps_end_s : null,
        phase1_total_s: B.phaseTimings.phase1_s != null ? B.phaseTimings.phase1_s : null,
        phase2_warm_hold_s: B.phaseTimings.phase2_s != null ? B.phaseTimings.phase2_s : null,
        phase3_light_load_s: B.phaseTimings.phase3_s != null ? B.phaseTimings.phase3_s : null,
        total_s: r1(e)
      }
    },
    device: S.info,
    caps: {
      draws: SWEEPS[0].steps[SWEEPS[0].steps.length - 1],
      tris: SWEEPS[1].steps[SWEEPS[1].steps.length - 1],
      lights: LIGHT_HARD_CAP,
      lights_method: 'WebGL2 RGBA32F 512x2 data texture (no fragment uniform limit)',
      layers: SWEEPS[3].steps[SWEEPS[3].steps.length - 1],
      particles: SWEEPS[4].steps[SWEEPS[4].steps.length - 1],
      full_scene_max_multiplier: LOAD_MAX,
      any_capped: cappedAxes.length > 0,
      capped_axes: cappedAxes
    },
    battery: {
      api: S.batt.api,
      start_pct: bs.level != null ? r1(bs.level * 100) : 'not measured',
      end_pct: be.level != null ? r1(be.level * 100) : 'not measured',
      total_drop_pct: bs.level != null && be.level != null ? rn((bs.level - be.level) * 100, 100) : 'not measured',
      plugged_in_at_start: bs.charging != null ? bs.charging : 'not measured',
      plugged_in_at_end: be.charging != null ? be.charging : 'not measured'
    },
    phase1_sweeps: B.sweeps.map(s => ({
      axis: s.axis, unit: s.unit, s24_top: s.s24_top, top_step: s.top_step,
      capped: s.capped, start_s: s.start_s, end_s: s.end_s,
      steps: s.steps, result: s.result
    })),
    phase1_full_scene: {
      start_level: BP.fullStart, max_level: BP.ceilMax, min_level: BP.floor,
      steps: F.steps, ceiling: F.ceiling, capped: F.capped, flag: F.flag, why: F.why,
      started_s: F.started_s, done_s: F.done_s, counts_at_ceiling: B.ceilCounts
    },
    phase2_warm_hold: {
      level: H2.level, start_s: H2.start_s, end_s: H2.end_s, planned_s: H2.planned_s,
      battery_drop_pct: holdBattDrop,
      summary: holdSummary,
      thermal_throttle: thermal,
      buckets: H2.buckets
    },
    phase3_light_load: lightObj,
    true_max_baseline: baseline,
    display_refresh_note: HLP.displayLine(L.refresh && L.refresh.detected_hz != null ? L.refresh.detected_hz : null),
    scoring: {
      version: HLP.SCORING.version,
      rule: 'After every load change the first ~' + HLP.SCORING.settleMs + ' ms of frames (longer only while still unstable, cap ' + HLP.SCORING.settleMaxMs + ' ms) are discarded before scoring. A step fails only on a sustained failure after the settle: settled p95 > ' + HLP.SCORING.p95FailMs + ' ms, or settled 1% low < ' + HLP.SCORING.lowFailFps + ' fps in two consecutive windows (the settled frames split in half). v1.0.0 rule was raw 1% low >= ' + BP.passLow + ' fps.',
      interruptions: 'A frame > ' + HLP.SCORING.interruptMs + ' ms, a huge rAF gap, page hidden, or window blur pauses the bench clock, discards the current window and repeats it (max ' + HLP.SCORING.maxRepeats + ' repeats per step/bucket/sub-window; then scored anyway and recorded). Each one is logged in events as type "interruption".',
      settle_ms: HLP.SCORING.settleMs,
      interruption_frame_ms: HLP.SCORING.interruptMs,
      max_repeats: HLP.SCORING.maxRepeats,
      interruption_count: S.events.filter(x => x.type === 'interruption').length,
      repeat_limit_hits: B.intr.limitHits,
      paused_total_s: r1((S.pausedMs || 0) / 1000)
    },
    throughout: {
      memory: B.mem.summary(),
      game_logic_workers: {
        module: B.gl.module,
        present: B.gl.present,
        heavy_phases: glAgg(B.gl.heavy_samples),
        light_phase: glAgg(B.gl.light_samples)
      },
      touch_to_frame_latency: B.touch.summary()
    },
    recommended_budgets: budgets, // HEAVY below is replaced by the TRUE MAX BASELINE (no margin)
    events: S.events
  };
}

function finish(reason){
  if (!S.running && S.done) return;
  S.running = false; S.done = true;
  cancelAnimationFrame(S.raf); clearInterval(S.tick);
  if (B) {
    B.touch.stop();
    B.mem.sample(benchE(), 'end');
    glStop('finish:' + reason);
    B.battery.end = { level: S.batt.level, charging: S.batt.charging, api: S.batt.api };
    B.fileName = 's26-benchmark-result-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    B.resultObj = B.vq ? vqBuildResult(reason) : buildResult(reason);
    B.endReason = reason;
  }
  if (S.wakeLock) { try { S.wakeLock.release(); } catch (_) {} S.wakeLock = null; }
  if (B && B.vq) vqRenderSummary(); else renderSummary();
  showScreen('summary');
  if (B && B.vq) { try { drawSummaryChart(); } catch (_) {} }
  if (B && !B.downloaded && !TEST_MODE) {
    B.downloaded++;
    dl(B.fileName, JSON.stringify(B.resultObj, null, 2), 'application/json');
  }
}

function dl(name, text, type){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}


function vqBuildResult(reason){
  const Q = B.vq;
  const e = benchE();
  const refresh = HLP.detectRefreshRate(Q.refreshD, fake120);
  const intr = S.events.filter(x => x.type === 'interruption');
  const repeatsIntr = Object.values(B.intr.repeats).reduce((a, x) => a + x, 0);
  const features = {};
  Q.results.forEach(r => { features[r.feature] = { name: r.name, status: r.status, max_level: r.max_level, confirmed_3_windows: r.confirmed_3_windows == null ? null : r.confirmed_3_windows, reason: r.reason || null, capped_at_top: r.capped_at_top == null ? null : r.capped_at_top, steps: r.steps || [] }; });
  const preset = Q.preset;
  const lock = Q.lockChecks;
  const matches = lock.filter(x => x.match).length;
  const K = Q.content || {};
  const fc = K.finalCounts || null;
  const refCounts = Q.refCounts || null;
  // axis shares: estimated proportional to each axis count relative to the reference scene, normalized; worker share measured from worker tick ms
  let shares = null;
  if (fc && refCounts) {
    const axes = ['characters', 'draws', 'triangles', 'particles'];
    const rel = {}; let sum = 0;
    axes.forEach(a => { rel[a] = refCounts[a] ? fc[a] / refCounts[a] : 1; sum += rel[a]; });
    shares = { method: 'estimated: each axis count at the max content level divided by its reference-scene count, normalized to 100%; logic bodies reported separately from measured worker tick time', axes: {} };
    axes.forEach(a => { shares.axes[a] = { reference: refCounts[a], at_max: fc[a], relative: rn(rel[a], 100), share_pct: rn(100 * rel[a] / sum, 10) }; });
    const lastStep = K.steps && K.steps.length ? K.steps[K.steps.length - 1] : null;
    shares.logic_bodies = { reference: refCounts.logic_bodies, at_max: fc.logic_bodies, worker_avg_tick_ms: lastStep && lastStep.game_logic ? lastStep.game_logic.avgTickMsRecent : 'not measured', method: 'measured worker tick time (parallel to the frame, not a frame-time share)' };
  }
  const conf = 'Confidence: windows repeated: ' + (B.repeatsTotal + repeatsIntr) + ' · interruptions: ' + intr.length +
    (lock.length ? ' · preset lock checks: ' + matches + '/' + lock.length + ' identical (hash ' + Q.presetHash + ')' : '') +
    (B.test ? ' · TEST MODE (time-compressed, simulated frame timing), not real device data' : '');
  return {
    tool: 'SlimeTrail S26 Ultra Visual Quality Ceiling Benchmark',
    file: B.fileName,
    build: BUILD,
    credits: 'Designed and created by SlimeTrail Productions',
    test_mode: B.test ? 'SIMULATED (?autotest=1, ts=' + TS + ') — NOT real device data' : false,
    started_at: S.info.started_at,
    ended_at: new Date().toISOString(),
    total_duration_s: r1(e),
    end_reason: reason,
    device: S.info,
    webgl_caps: VQ.caps,
    reference_scene_load: { settings: REF_LOAD, measured_counts: floorCounts(refCounts), note: 'Fixed reference scene load used for every per-feature sweep and the combined preset.' },
    feature_max: floorFeatureCounts(features),
    feature_results: Q.results.map(floorFeatureResult),
    max_graphics_preset: preset ? {
      title: 'S26 MAX GRAPHICS PRESET',
      combined_knob_q: rn(Q.presetQ, 10000),
      settings: floorCounts(preset),
      serialized: Q.presetJson,
      hash: Q.presetHash,
      confirm_s: Q.combined.confirm_s,
      confirm_windows: Q.combined.confirm ? Q.combined.confirm.windows : [],
      steps: Q.combined.steps,
      never_reduced_afterwards: true
    } : { status: 'not measured', reason: 'combined preset not reached (' + reason + ')' },
    content_at_max_visuals: K.steps ? {
      title: 'AT MAX VISUALS, IT HANDLES',
      status: fc ? 'measured' : 'not measured',
      content_multiplier: K.best != null ? rn(K.best, 10000) : null,
      confirmed_3_windows: K.confirmed == null ? false : K.confirmed,
      max_counts: floorCounts(fc),
      axis_shares: shares || 'not measured',
      steps: K.steps,
      preset_lock: { locked_hash: Q.presetHash, checks: lock.length, matches, all_match: lock.length > 0 && matches === lock.length }
    } : { status: 'not measured', reason: 'content phase not reached (' + reason + ')' },
    display_refresh: refresh,
    display_refresh_note: HLP.displayLine(refresh && refresh.detected_hz != null ? refresh.detected_hz : null),
    confidence_line: conf,
    scoring: {
      version: 'v1.1.0',
      rule: 'Settle ~1.5 s after every change; sustained fail = settled p95 > 17.5 ms, or settled 1% low < 58 fps in two consecutive windows; a fail in one half only is inconclusive and the window is repeated in place.',
      window_s: VQ_WIN_S,
      interruption_count: intr.length,
      windows_repeated: B.repeatsTotal + repeatsIntr,
      repeat_limit_hits: B.intr.limitHits
    },
    phase_timings_s: { sweeps_end_s: Q.timings.sweeps_end_s ?? null, combined_end_s: Q.timings.combined_end_s ?? null, content_end_s: Q.timings.content_end_s ?? null, total_s: r1(e) },
    memory: B.mem.summary ? B.mem.summary() : 'not measured',
    touch_to_frame_latency: B.touch.summary(),
    vq_errors: VQ.errors,
    precompile: VQ.precompile ? { variants: VQ.precompile.variants, failed: VQ.precompile.failed, caps: VQ.precompile.caps, unsupported: VQ.precompile.unsupported, notes: VQ.precompile.notes } : 'not run',
    context_loss: { losses: CTX.losses, restores: CTX.restores, rebuilds: CTX.rebuilds, gave_up: CTX.gaveUp },
    draw_failures: B.drawFails || 0,
    events: S.events
  };
}

function vqRenderSummary(){
  const R = B.resultObj;
  const td = x => '<td>' + x + '</td>';
  const P = R.max_graphics_preset, Cm = R.content_at_max_visuals;
  let h = '<button class="big" id="saveResultBtn">Save result</button>' +
    '<p class="note" style="font-size:.84rem">Saves <code>' + R.file + '</code>.</p>';
  if (R.test_mode) h += '<p class="flag">TEST MODE: ' + R.test_mode + '</p>';
  h += '<p class="note" id="displayNote">' + R.display_refresh_note + '.</p>';
  const ref = R.reference_scene_load.measured_counts;
  const refTxt = ref ? 'characters ' + flr(ref.characters) + ', draws ' + nf(flr(ref.draws)) + ', triangles ' + nf(flr(ref.triangles)) + ', particles ' + nf(flr(ref.particles)) + ', lights ' + nf(flr(ref.lights)) + ', logic bodies ' + (ref.logic_bodies == null ? 'not measured' : nf(flr(ref.logic_bodies))) : 'not measured';
  h += '<h2>S26 MAX GRAPHICS PRESET</h2><div class="budget-card heavy" id="presetCard">';
  if (P.settings) {
    h += '<table class="sum">' + '<tr>' + td('Combined quality knob') + td('<b>' + P.combined_knob_q + '</b> (1.0 = every feature at its per-feature max)') + '</tr>';
    const labels = { resScale: 'Resolution scale (1 = native)', msaa: 'MSAA samples', texSize: 'Texture size', aniso: 'Anisotropy', shadowSize: 'Shadow map size', pcfTaps: 'PCF taps', pbr: 'PBR complexity', bloom: 'Bloom', ssao: 'SSAO', dof: 'Depth of field', ssr: 'Screen-space reflections', fog: 'Volumetric fog / god rays', hdr: 'HDR tonemap + colour grade', lights: 'Real-time lights' };
    for (const k in labels) h += '<tr>' + td(labels[k]) + td('<b>' + (k === 'lights' ? nf(flr(P.settings[k])) : P.settings[k]) + '</b>') + '</tr>';
    h += '</table>';
  } else h += '<p class="note">' + P.status + ': ' + P.reason + '</p>';
  h += '<p class="note" style="font-size:.82rem">Reference scene load: ' + refTxt + '</p>';
  h += '<p class="note" id="confidenceLine" style="font-size:.84rem">' + R.confidence_line + '</p></div>';

  h += '<h2>AT MAX VISUALS, IT HANDLES</h2><div class="budget-card light" id="contentCard">';
  if (Cm.max_counts) {
    const m = Cm.max_counts;
    h += '<table class="sum">' +
      '<tr>' + td('Content multiplier') + td('<b>' + Cm.content_multiplier + 'x</b>' + (Cm.confirmed_3_windows ? ' (confirmed)' : ' (not confirmed)')) + '</tr>' +
      '<tr>' + td('Characters') + td('<b>' + nf(flr(m.characters)) + '</b>') + '</tr>' +
      '<tr>' + td('Draw calls') + td('<b>' + nf(flr(m.draws)) + '</b>') + '</tr>' +
      '<tr>' + td('Triangles') + td('<b>' + nf(flr(m.triangles)) + '</b>') + '</tr>' +
      '<tr>' + td('Particles') + td('<b>' + nf(flr(m.particles)) + '</b>') + '</tr>' +
      '<tr>' + td('Logic bodies') + td('<b>' + (m.logic_bodies == null ? 'not measured' : nf(flr(m.logic_bodies))) + '</b>') + '</tr>' +
      '<tr>' + td('Preset lock') + td(Cm.preset_lock.matches + '/' + Cm.preset_lock.checks + ' checks identical · hash ' + Cm.preset_lock.locked_hash) + '</tr>' +
      '</table>';
  } else h += '<p class="note">' + (Cm.status || 'not measured') + (Cm.reason ? ': ' + Cm.reason : '') + '</p>';
  h += '</div>';

  h += '<h2>Per-feature max at 60 fps</h2><table class="sum">';
  R.feature_results.forEach(f => {
    h += '<tr>' + td(f.name) + td(f.status === 'measured' ? '<b>' + (COUNT_FEATURES.includes(f.feature) ? nf(flr(f.max_level)) : f.max_level) + '</b>' + (f.confirmed_3_windows ? '' : ' <span class="flag">not confirmed</span>') + (f.capped_at_top ? ' <span class="badge cap">top level</span>' : '') : '<span class="badge nm">' + f.status + '</span> ' + (f.reason || '')) + '</tr>';
  });
  h += '<tr>' + td('Total time / end reason') + td(fmt(R.total_duration_s) + ' (' + R.end_reason + ') · GPU: ' + R.device.gpu) + '</tr></table>';
  $('benchSum').innerHTML = h;
  $('sumText').value = [
    'SlimeTrail S26 Ultra Visual Quality Ceiling (' + BUILD + ')',
    R.display_refresh_note,
    P.settings ? 'MAX GRAPHICS PRESET: ' + JSON.stringify(P.settings) : 'preset not measured',
    Cm.max_counts ? 'AT MAX VISUALS: ' + JSON.stringify(Cm.max_counts) : 'content not measured',
    R.confidence_line
  ].join('\n');
}

function renderSummary(){
  const R = B.resultObj;
  const td = x => '<td>' + x + '</td>';
  const hb = R.recommended_budgets.heavy, lb = R.recommended_budgets.light;
  const th = R.phase2_warm_hold.thermal_throttle;
  const hs = R.phase2_warm_hold.summary;
  const p3 = R.phase3_light_load;
  const mem = R.throughout.memory;
  const glH = R.throughout.game_logic_workers.heavy_phases;
  const glL = R.throughout.game_logic_workers.light_phase;
  const touch = R.throughout.touch_to_frame_latency;

  let h = '<button class="big" id="saveResultBtn">Save result</button>' +
    '<p class="note" style="font-size:.84rem">Saves <code>' + R.file + '</code> (one complete JSON with all phases, caps, telemetry, and budgets).</p>';

  if (R.test_mode) {
    h += '<p class="flag">TEST MODE: ' + R.test_mode + '</p>';
  }
  h += '<p class="note" id="displayNote">' + R.display_refresh_note + '.</p>';

  const TB = R.true_max_baseline;
  h += '<h2>S26 TRUE MAX BASELINE</h2><div class="budget-card heavy" id="trueMaxCard">' +
    (TB.level_multiplier != null
      ? '<table class="sum">' +
        '<tr>' + td('Level multiplier') + td('<b>' + TB.level_multiplier + 'x</b>') + '</tr>' +
        '<tr>' + td('Draw calls') + td('<b>' + nf(TB.draws) + '</b>') + '</tr>' +
        '<tr>' + td('Triangles') + td('<b>' + nf(TB.triangles) + '</b>') + '</tr>' +
        '<tr>' + td('Particles') + td('<b>' + nf(TB.particles) + '</b>') + '</tr>' +
        '<tr>' + td('Lights') + td('<b>' + nf(TB.lights) + '</b>') + '</tr>' +
        '<tr>' + td('Shadow tier') + td('<b>' + TB.shadow_tier_label + '</b>') + '</tr>' +
        '<tr>' + td('Status') + td(TB.status) + '</tr>' +
        '</table>'
      : '<p class="note">' + TB.status + '</p>') +
    '<p class="note" id="confidenceLine" style="font-size:.84rem;margin:8px 0 0">' + TB.confidence_line + '</p>' +
    '<p class="note" style="font-size:.8rem;margin:4px 0 0">' + TB.margin_applied + '. Lower quality is a per-game style choice on top of this baseline.</p></div>';

  h += '<h2>Recommended S26 Ultra Budgets</h2>' +
    '<div class="rule-box"><b>Budget Margin Rule:</b> ' + R.recommended_budgets.rule + '</div>' +
    '<div class="budget-grid">' +
    '<div class="budget-card heavy"><h3>HEAVY Budget (60 fps sustained)</h3>' +
    (hb.status === 'recommended'
      ? '<table class="sum">' +
        '<tr>' + td('Multiplier') + td('<b>' + hb.recommended_multiplier + 'x</b> (' + Math.round(hb.margin_factor * 100) + '% of ' + hb.ceiling_multiplier + 'x ceiling)') + '</tr>' +
        '<tr>' + td('Draw calls') + td('<b>' + nf(hb.draws) + '</b>') + '</tr>' +
        '<tr>' + td('Triangles') + td('<b>' + nf(hb.triangles) + '</b>') + '</tr>' +
        '<tr>' + td('Particles') + td('<b>' + nf(hb.particles) + '</b>') + '</tr>' +
        '<tr>' + td('Lights') + td('<b>' + nf(hb.lights) + '</b>') + '</tr>' +
        '<tr>' + td('Shadow tier') + td('<b>' + hb.shadow_tier_label + '</b>') + '</tr>' +
        '</table><p class="note" style="font-size:.8rem;margin:6px 0 0">' + hb.margin_note + '</p>'
      : '<p class="note">Not measured (' + hb.reason + ')</p>') +
    '</div>' +
    '<div class="budget-card light"><h3>LIGHT Budget (Menu / Card Game)</h3>' +
    (lb.status === 'recommended'
      ? '<table class="sum">' +
        '<tr>' + td('Draw calls') + td('<b>&le; ' + nf(lb.draws) + '</b>') + '</tr>' +
        '<tr>' + td('Triangles') + td('<b>&le; ' + nf(lb.triangles) + '</b>') + '</tr>' +
        '<tr>' + td('Particles') + td('<b>&le; ' + nf(lb.particles) + '</b>') + '</tr>' +
        '<tr>' + td('Lights') + td('<b>&le; ' + nf(lb.lights) + '</b>') + '</tr>' +
        '<tr>' + td('Shadow tier') + td('<b>' + lb.shadow_tier + '</b>') + '</tr>' +
        '<tr>' + td('60 / 120 Hz 1% low') + td(lb.verified_60hz_low_1pct_fps + ' / ' + lb.verified_120hz_low_1pct_fps) + '</tr>' +
        '</table>'
      : '<p class="note">Not measured (' + lb.reason + ')</p>') +
    '</div></div>';

  // Phase 1 table
  h += '<h2>Phase 1: Isolated Sweeps &amp; Full-Scene Ceiling</h2><table class="sum">';
  R.phase1_sweeps.forEach(s => {
    const r = s.result || {};
    const capBadge = s.capped ? ' <span class="badge cap">CAPPED</span>' : '';
    const desc = r.break_found
      ? nf(r.last_pass) + ' pass &rarr; ' + nf(r.first_fail) + ' fail (top ' + nf(s.top_step) + ')'
      : (r.note || 'not reached');
    h += '<tr>' + td('Sweep: ' + s.axis) + td(desc + capBadge) + '</tr>';
  });
  const F = R.phase1_full_scene;
  h += '<tr>' + td('Full-scene 60 fps ceiling') + td(F.ceiling != null ? '<b>' + F.ceiling + 'x</b>' + (F.capped ? ' <span class="badge cap">CAPPED</span>' : '') + (F.flag ? ' <span class="flag">[' + F.flag + ']</span>' : '') + ' (' + F.steps.length + ' steps)' : 'not measured') + '</tr></table>';

  // Phase 2 table
  h += '<h2>Phase 2: 20-Min Warm Hold &amp; Thermal Throttle</h2><table class="sum">';
  if (hs.status === 'measured') {
    h += '<tr>' + td('Hold avg / worst 1% low') + td('<b>' + hs.avg_fps_mean + ' fps</b> / <b>' + hs.low_1pct_min + ' fps</b> (' + hs.buckets_holding_60 + '/' + hs.buckets + ' buckets &ge; 58)') + '</tr>' +
      '<tr>' + td('Frame time p50 / p95 / p99') + td(hs.p50_ms_mean + ' / ' + hs.p95_ms_max + ' / ' + hs.p99_ms_max + ' ms') + '</tr>' +
      '<tr>' + td('Pacing stddev / off-cadence') + td(hs.stddev_ms_mean + ' ms / ' + hs.off_cadence_pct_mean + '%') + '</tr>';
  } else {
    h += '<tr>' + td('Hold metrics') + td('<span class="badge nm">not measured</span> (' + hs.reason + ')') + '</tr>';
  }
  h += '<tr>' + td('Thermal-throttle signs') + td(th.status === 'measured'
    ? (th.throttle_detected ? '<span class="flag">DETECTED</span>: ' : '<span class="ok">NONE</span>: ') + th.verdict + ' (slope ' + th.fps_slope_per_min + ' fps/min, ' + th.frame_time_slope_ms_per_min + ' ms/min)'
    : '<span class="badge nm">not measured</span> (' + th.reason + ')') + '</tr>' +
    '<tr>' + td('Phase 2 battery drop') + td(R.phase2_warm_hold.battery_drop_pct === 'not measured' ? '<span class="badge nm">not measured</span>' : R.phase2_warm_hold.battery_drop_pct + '%') + '</tr></table>';

  // Phase 3 table
  h += '<h2>Phase 3: 5-Min Light Load (60 / 120 Hz)</h2><table class="sum">' +
    '<tr>' + td('Display refresh') + td(p3.refresh_detection.detected_hz ? p3.refresh_detection.detected_hz + ' Hz (' + p3.refresh_detection.status + ')' : '<span class="badge nm">not measured</span>') + '</tr>' +
    '<tr>' + td('60 Hz pacing &amp; jitter') + td(p3.pacing_60hz && p3.pacing_60hz.avg_fps != null ? p3.pacing_60hz.avg_fps + ' fps · 1% low ' + p3.pacing_60hz.low_1pct_fps + ' · stddev ' + p3.pacing_60hz.stddev_ms + ' ms · p99-p50 ' + p3.pacing_60hz.jitter_p99_minus_p50_ms + ' ms' : '<span class="badge nm">not measured</span>') + '</tr>' +
    '<tr>' + td('120 Hz pacing &amp; jitter') + td(p3.pacing_120hz && p3.pacing_120hz.avg_fps != null ? p3.pacing_120hz.avg_fps + ' fps · 1% low ' + p3.pacing_120hz.low_1pct_fps + ' · stddev ' + p3.pacing_120hz.stddev_ms + ' ms · p99-p50 ' + p3.pacing_120hz.jitter_p99_minus_p50_ms + ' ms' : '<span class="badge nm">not measured</span> (' + (p3.pacing_120hz && p3.pacing_120hz.reason || 'unavailable') + ')') + '</tr>' +
    '<tr>' + td('Light battery drain / min') + td(p3.battery_drain_pct_per_min === 'not measured' ? '<span class="badge nm">not measured</span> (' + (p3.battery_drain_note || '') + ')' : p3.battery_drain_pct_per_min + '% / min') + '</tr></table>';

  // Throughout telemetry table
  h += '<h2>Throughout: Memory, Workers &amp; Touch Latency</h2><table class="sum">' +
    '<tr>' + td('JS Heap (performance.memory)') + td(mem.js_heap === 'measured' ? 'start ' + mem.start_used_mb + ' MB &rarr; end ' + mem.end_used_mb + ' MB (peak ' + mem.peak_used_mb + ' MB, &Delta; ' + mem.growth_mb + ' MB)' : '<span class="badge nm">not measured</span> (' + mem.js_heap_reason + ')') + '</tr>' +
    '<tr>' + td('UA-Specific Memory') + td(mem.ua_specific_memory.status === 'measured' ? mem.ua_specific_memory.mb + ' MB' : '<span class="badge nm">not measured</span> (' + mem.ua_specific_memory.reason + ')') + '</tr>' +
    '<tr>' + td('Game-logic workers (heavy)') + td(glH.status === 'measured' ? glH.ticks_per_second_mean + ' t/s · avg ' + glH.avg_tick_ms_mean + ' ms · worst ' + glH.worst_tick_ms_max + ' ms' : '<span class="badge nm">not measured</span>') + '</tr>' +
    '<tr>' + td('Game-logic workers (light)') + td(glL.status === 'measured' ? glL.ticks_per_second_mean + ' t/s · avg ' + glL.avg_tick_ms_mean + ' ms · worst ' + glL.worst_tick_ms_max + ' ms' : '<span class="badge nm">not measured</span>') + '</tr>' +
    '<tr>' + td('Touch-to-frame latency') + td(touch.status === 'measured' ? touch.samples + ' taps · p50 ' + touch.p50_ms + ' ms · p95 ' + touch.p95_ms + ' ms · max ' + touch.max_ms + ' ms' : '<span class="badge nm">not measured</span> (' + touch.reason + ')') + '</tr>' +
    '<tr>' + td('Total time / end reason') + td(fmt(R.total_duration_s) + ' (' + R.end_reason + ') · GPU: ' + R.device.gpu) + '</tr></table>';

  $('benchSum').innerHTML = h;

  const linesTxt = [
    'SlimeTrail S26 Ultra All-in-One Benchmark (' + BUILD + ')',
    R.test_mode ? 'TEST MODE: ' + R.test_mode : 'REAL DEVICE RUN',
    'Total time: ' + fmt(R.total_duration_s) + ' (' + R.end_reason + ')',
    'Full-scene 60 fps ceiling: ' + (F.ceiling != null ? F.ceiling + 'x' + (F.capped ? ' [CAPPED]' : '') : 'not measured'),
    'HEAVY budget: ' + (hb.status === 'recommended' ? hb.draws + ' draws, ' + hb.triangles + ' tris, ' + hb.particles + ' particles, ' + hb.lights + ' lights, ' + hb.shadow_tier_label : 'not measured'),
    'LIGHT budget: ' + (lb.status === 'recommended' ? '<=' + lb.draws + ' draws, <=' + lb.triangles + ' tris, <=' + lb.particles + ' particles, <=' + lb.lights + ' lights, ' + lb.shadow_tier : 'not measured'),
    'Thermal throttle: ' + (th.status === 'measured' ? th.verdict : 'not measured'),
    'Touch latency: ' + (touch.status === 'measured' ? 'p50 ' + touch.p50_ms + ' ms, p95 ' + touch.p95_ms + ' ms (' + touch.samples + ' samples)' : 'not measured')
  ];
  $('sumText').value = linesTxt.join('\n');
  drawSummaryChart();
}

function drawSummaryChart(){
  const cc = $('chart'), g = cc.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cw = cc.clientWidth || 640, ch = cc.clientHeight || 240;
  cc.width = Math.round(cw * dpr); cc.height = Math.round(ch * dpr);
  g.save(); g.scale(dpr, dpr);
  g.fillStyle = '#0f1922'; g.fillRect(0, 0, cw, ch);
  const pts = S.timelinePlot;
  if (pts.length < 2) { g.fillStyle = '#9fb2c3'; g.font = (cw < 520 ? 15 : 12) + 'px ui-monospace,monospace'; g.fillText('Not enough timeline points', 16, 30); g.restore(); return; }
  const pad = { l: 38, r: 36, t: 16, b: 24 };
  const pw = cw - pad.l - pad.r, ph = ch - pad.t - pad.b;
  const maxFps = Math.max(70, ...pts.map(p => p.avg || 0));
  const tMin = pts[0].t, tMax = Math.max(tMin + 1, pts[pts.length - 1].t);
  const xOf = t => pad.l + ((t - tMin) / (tMax - tMin)) * pw;
  const yFps = f => pad.t + ph - (Math.min(maxFps, Math.max(0, f)) / maxFps) * ph;

  // Grid line at 60 fps
  g.strokeStyle = 'rgba(255,255,255,.15)'; g.beginPath(); g.moveTo(pad.l, yFps(60)); g.lineTo(cw - pad.r, yFps(60)); g.stroke();
  g.fillStyle = '#9fb2c3'; const fs = cw < 520 ? 15 : 12;
  g.font = fs + 'px ui-monospace,monospace'; g.fillText('60', 4, yFps(60) + 4);
  g.fillText(fmt(tMin), pad.l, ch - 6); const tl = fmt(tMax); g.fillText(tl, cw - pad.r - g.measureText(tl).width, ch - 6);
  g.fillText('avg FPS', pad.l + 4, pad.t + fs); g.fillText('1% low', pad.l + 4 + g.measureText('avg FPS   ').width, pad.t + fs);

  // Avg FPS (green)
  g.strokeStyle = '#4fc3a1'; g.lineWidth = 2; g.beginPath();
  pts.forEach((p, i) => { if (p.avg == null) return; const x = xOf(p.t), y = yFps(p.avg); if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
  g.stroke();

  // 1% low FPS (cyan)
  g.strokeStyle = '#64b5f6'; g.lineWidth = 1.5; g.beginPath();
  pts.forEach((p, i) => { if (p.low == null) return; const x = xOf(p.t), y = yFps(p.low); if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
  g.stroke();

  // Battery % (orange)
  const bPts = pts.filter(p => p.batt != null);
  if (bPts.length >= 2) {
    g.strokeStyle = '#ffb347'; g.lineWidth = 2; g.beginPath();
    bPts.forEach((p, i) => { const x = xOf(p.t), y = pad.t + ph - (p.batt / 100) * ph; if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); });
    g.stroke();
  }
  g.restore();
}

document.addEventListener('click', e => {
  if (!e.target || e.target.id !== 'saveResultBtn' || !B || !B.resultObj) return;
  B.manualSaves++;
  dl(B.fileName, JSON.stringify(B.resultObj, null, 2), 'application/json');
});
$('jsonBtn').addEventListener('click', () => { if (B && B.resultObj) dl(B.fileName, JSON.stringify(B.resultObj, null, 2), 'application/json'); });
async function copyText(t, msg){
  try { await navigator.clipboard.writeText(t); $('copyMsg').textContent = ' ' + msg; }
  catch (_) { $('copyMsg').textContent = ' Copy blocked: use Save result / Download JSON'; }
}
$('copyJsonBtn').addEventListener('click', () => { if (B && B.resultObj) copyText(JSON.stringify(B.resultObj, null, 2), 'JSON copied'); });
$('copyBtn').addEventListener('click', () => copyText($('sumText').value, 'Summary copied'));
$('startBtn').addEventListener('click', start);
$('stopBtn').addEventListener('click', () => finish('stopped_by_user'));
$('againBtn').addEventListener('click', () => showScreen('start'));

window.__stress.bench = () => B;
// Test hooks (only active with ?autotest=1). They call the REAL interruption path, bypassing the test-mode gate on real long frames.
window.__s26TestHooks = {
  enabled: TEST_MODE,
  injectLongFrame(ms) { if (!TEST_MODE || !S.running) return false; intrBegin((ms || 850) >= 10000 ? 'raf_gap' : 'long_frame', ms || 850); return true; },
  simulateHidden(ms) {
    if (!TEST_MODE || !S.running) return false;
    B.simHiddenForced = true;
    document.dispatchEvent(new Event('visibilitychange'));
    setTimeout(() => { B.simHiddenForced = false; document.dispatchEvent(new Event('visibilitychange')); }, ms || 1200);
    return true;
  },
  scoreWindow: (frames, opts) => HLP.scoreWindow(frames, opts),
  state: () => B && B.vq ? { phase: B.vq.phase, fi: B.vq.fi, windows: B.vq.windows } : null
};
window.__stress.result = () => B ? B.resultObj : null;

if (qs.get('autostart') === '1') start();
// Bridge exposure added for s26-true-test (the v1.1.1 code above is unchanged): lets the
// true-ceiling test start this page and apply the locked preset scene a9aefc18fc714399.
window.__s26BridgeV111 = {
  start: start,
  applyPreset: function(preset, load, bodies){
    clearInterval(S.tick); S.tick = 0;
    B.vq.preset = Object.assign({}, preset);
    B.vq.presetJson = vqPresetJson(B.vq.preset);
    B.vq.presetHash = vqHash(B.vq.presetJson);
    vqApply(B.vq.preset, load);
    glStart(bodies, 'bridge');
    B.vq.phase = 'bridge';
    return { serialized: vqPresetJson(B.vq.preset), hash: vqHash(vqPresetJson(B.vq.preset)), build: BUILD };
  },
  counts: function(){
    if (!C.last) return null;
    const c = countsNow();
    return c ? { draws_total_camera: c.draws_total_camera, triangles_total_camera: c.tris_total_camera, particles: c.particles, lights: c.lights, characters: c.characters } : null;
  },
  stop: function(){ S.running = false; cancelAnimationFrame(S.raf); }
};
})();
