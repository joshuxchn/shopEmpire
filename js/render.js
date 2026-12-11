'use strict';
// ============================================================
// render.js — Render: the camera and the whole picture, drawn from Game state every frame.
//
//   Render.init(canvas)  Render.resize()  Render.draw(dt)
//   Render.cam = { x, y, zoom }            world point at the screen centre
//   Render.screenToWorld(px, py) / worldToScreen(x, y)   CSS pixels relative to the canvas' top-left
//   Render.pan(dx, dy)  Render.zoomAt(px, py, factor)  Render.fit()  Render.focus(x, y)
//   Render.pick(px, py) -> { kind: 'visitor'|'staff'|'litter'|'item'|'cell'|'none', ref, floor, col }
//   Render.ghost = null | { type, floor, col, flip }   placement preview (colour from World.canPlace)
//   Render.selected = null | { kind, ref }             highlighted thing
//   Render.cinematic = false                           title screen: slow automatic camera, no markers
//
// Extras: Render.margins { top, bottom, left, right } (CSS px hidden under HUD; fit() and the camera
// clamp respect them), Render.stats { ms, avg } (draw time), Render.light (current lighting numbers),
// Render.clearCache() (drop pre-rendered backdrops / floors / roof, e.g. after web fonts load).
//
// Frame order: sky (gradient, stars, sun, moon, clouds) -> parallax backdrop (pre-rendered strips,
// tinted for the time of day, lit windows on a separate strip) -> street (ground, sidewalk, road,
// ambient cars, bus, bus stop, lamps, trees) -> building (floor backgrounds + slabs, outer walls and
// entrances, roof, items: back sprite -> live -> keeper -> front, elevator cars with riders) ->
// customers inside shops -> litter -> corridor people (sorted by x) -> bubbles -> fx -> overlays
// (ghost, selection, broken / thief markers) -> weather particles -> lamp glow.
// ============================================================

const Render = (() => {
  const R = {
    cam: { x: 430, y: -170, zoom: 1 },
    ghost: null,
    selected: null,
    cinematic: false,
    margins: { top: 64, bottom: 118, left: 12, right: 12 },
    stats: { ms: 0, avg: 0, frames: 0 },
    light: null,
  };

  // ---------- geometry constants of the scene ----------
  const WALL = 14;                 // outer wall thickness (world px)
  const SW_TOP = -2, CURB = 12, ROAD0 = 17, ROAD1 = 94;   // sidewalk / curb / road bands (y down)
  const LANE_FAR = 50, LANE_NEAR = 86, LANE_MID = 68;
  const DOOR_H = 80;               // entrance opening height
  const BG_SCALE = 1.5;            // backdrop strip resolution (device px per strip unit)
  const PW = 1800;                 // backdrop strip period (strip units)

  let cv = null, c = null, dpr = 1, W = 960, H = 600;   // CSS size
  let T = 0;                       // real seconds since init
  let K = 1;                       // device px per world px (dpr * zoom)
  let view = { l: 0, r: 0, t: 0, b: 0 };   // visible world rect (with a margin)
  let camTarget = null;
  let lastFit = 1;
  let Wd = 960, Hd = 600, OX = 0, OY = 0;   // device size, device position of world (0,0)
  let KC = 1, _kcT = 0, _frame = 0;          // the scale caches are built at (follows K once zooming stops)

  const sd = (h, a) => Gfx.shade(h, a), mix = (a, b, t) => Gfx.mix(a, b, t), al = (h, a) => Gfx.alpha(h, a);
  function ss(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function bell(x, cx, w) { const d = (x - cx) / w; return Math.max(0, 1 - d * d); }

  // ============================================================
  // LIGHTING
  // ============================================================
  const DAY_SKY = {
    meadow: ['#58aef0', '#cdeeff'], harbor: ['#3f9fe8', '#c4ebff'], desert: ['#5fa8e0', '#ffe3b3'],
    snow: ['#86b2dc', '#eaf3fb'], city: ['#62a0d8', '#dbe8f3'],
  };
  const NIGHT_SKY = ['#0b1030', '#2a2f62'];
  const DAWN_SKY = ['#6e74bf', '#ffbb8f'], DUSK_SKY = ['#4b3b8a', '#ff8e66'];
  const DARK = '#141a40', WARM = '#ff9466';

  function computeLight() {
    const s = Game.s, minute = s ? s.minute : 12 * 60, theme = (s && s.theme) || 'meadow', weather = (s && s.weather) || 'clear';
    const h = minute / 60;
    const day = Math.min(ss(5.0, 7.3, h), 1 - ss(18.2, 20.7, h));
    const dawnW = bell(h, 6.3, 1.3), duskW = bell(h, 19.3, 1.5);
    const warm = Math.max(dawnW, duskW) * (weather === 'clear' ? 1 : 0.45);
    const dp = DAY_SKY[theme] || DAY_SKY.meadow;
    let top = mix(NIGHT_SKY[0], dp[0], day), bot = mix(NIGHT_SKY[1], dp[1], day);
    const wp = duskW > dawnW ? DUSK_SKY : DAWN_SKY;
    top = mix(top, wp[0], warm * 0.6); bot = mix(bot, wp[1], warm * 0.8);
    if (weather === 'rain') { top = mix(top, mix('#1d2233', '#7d8796', day), 0.62); bot = mix(bot, mix('#2b3042', '#aab3bf', day), 0.55); }
    if (weather === 'snow') { top = mix(top, mix('#232a40', '#aebccc', day), 0.5); bot = mix(bot, mix('#353b55', '#e3e9f0', day), 0.5); }
    const over = weather === 'clear' ? 0 : 1;
    const darkA = (1 - day) * 0.62 + over * 0.1 * day;
    const key = theme + '|' + weather + '|' + Math.round(day * 24) + '|' + Math.round(warm * 10) + '|' + (duskW > dawnW ? 1 : 0);
    return { h, day, night: 1 - day, warm, top, bot, darkA, warmA: warm * 0.22, theme, weather, over, key, dusk: duskW > dawnW };
  }
  let L = computeLight();
  const _out = new Map(); let _outKey = '';
  // an outdoor colour under the current light
  function O(hex) {
    if (_outKey !== L.key) { _out.clear(); _outKey = L.key; }
    let v = _out.get(hex);
    if (!v) { v = mix(mix(hex, WARM, L.warmA), DARK, L.darkA); _out.set(hex, v); }
    return v;
  }

  // ============================================================
  // OFFSCREEN HELPERS
  // ============================================================
  function mk(w, h) {
    const cn = Gfx.watch(document.createElement('canvas'));
    cn.width = Math.max(1, Math.ceil(w)); cn.height = Math.max(1, Math.ceil(h));
    return cn;
  }
  // copy src into dst with the outdoor light applied (source-atop fills keep transparency)
  function tintCopy(dst, src, haze, hazeA) {
    const g = dst.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, dst.width, dst.height);
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    if (haze && hazeA > 0) { g.fillStyle = al(haze, hazeA); g.fillRect(0, 0, dst.width, dst.height); }
    if (L.warmA > 0.005) { g.fillStyle = al(WARM, L.warmA); g.fillRect(0, 0, dst.width, dst.height); }
    if (L.darkA > 0.005) { g.fillStyle = al(DARK, L.darkA); g.fillRect(0, 0, dst.width, dst.height); }
    g.globalCompositeOperation = 'source-over';
  }

  // ============================================================
  // BACKDROP STRIPS (one set per theme, periodic in x)
  // strip coords: x 0..PW, y 0 = horizon/base, negative up; canvas holds HH units above the base + 2 below
  // ============================================================
  const LAYERS = {
    meadow: [{ p: 0.12, hh: 200, haze: 0.42 }, { p: 0.3, hh: 170, haze: 0.2 }, { p: 0.55, hh: 150, haze: 0.06 }],
    harbor: [{ p: 0.1, hh: 190, haze: 0.4 }, { p: 0.28, hh: 220, haze: 0.18 }, { p: 0.55, hh: 170, haze: 0.06 }],
    desert: [{ p: 0.1, hh: 230, haze: 0.45 }, { p: 0.3, hh: 200, haze: 0.22 }, { p: 0.55, hh: 160, haze: 0.06 }],
    snow:   [{ p: 0.1, hh: 280, haze: 0.38 }, { p: 0.3, hh: 200, haze: 0.18 }, { p: 0.55, hh: 170, haze: 0.05 }],
    city:   [{ p: 0.1, hh: 310, haze: 0.42 }, { p: 0.28, hh: 270, haze: 0.2 }, { p: 0.52, hh: 190, haze: 0.05 }],
  };
  const BELOW = 2;
  let _bd = null;     // { theme, layers: [{ cfg, base, tint, lights, tintKey }] }

  function ridge(x, parts) { let y = 0; for (const p of parts) y += p[0] * Math.sin(TAU * p[1] * x / PW + p[2]); return y; }
  // fill the area under a periodic ridge line
  function fillRidge(g, base, parts, col, step) {
    g.beginPath(); g.moveTo(0, BELOW);
    for (let x = 0; x <= PW; x += step || 8) g.lineTo(x, base + ridge(x, parts));
    g.lineTo(PW, BELOW); g.closePath();
    g.fillStyle = col; g.fill();
  }
  function strokeRidge(g, base, parts, col, lw, dy) {
    g.beginPath();
    for (let x = 0; x <= PW; x += 8) { const y = base + ridge(x, parts) + (dy || 0); if (x === 0) g.moveTo(x, y); else g.lineTo(x, y); }
    g.strokeStyle = col; g.lineWidth = lw; g.stroke();
  }
  // run fn at x and at its wrapped copies near the strip edges
  function wrap(x, half, fn) { fn(x); if (x - half < 0) fn(x + PW); if (x + half > PW) fn(x - PW); }
  function inkLine(g, w) { g.strokeStyle = INK; g.lineWidth = w || 1.2; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke(); }
  function roundTree(g, x, y, r, col, trunk) {
    g.fillStyle = trunk || '#7a5236'; g.fillRect(x - r * 0.12, y - r * 0.9, r * 0.24, r * 0.9);
    g.beginPath(); g.arc(x, y - r * 1.5, r, 0, TAU); g.arc(x - r * 0.6, y - r * 1.05, r * 0.7, 0, TAU); g.arc(x + r * 0.62, y - r * 1.1, r * 0.66, 0, TAU);
    g.fillStyle = col; g.fill();
    g.beginPath(); g.arc(x - r * 0.3, y - r * 1.85, r * 0.42, 0, TAU); g.fillStyle = sd(col, 0.18); g.fill();
  }
  function pine(g, x, y, h, col, snow) {
    const w = h * 0.42;
    g.fillStyle = '#6b4a35'; g.fillRect(x - h * 0.04, y - h * 0.2, h * 0.08, h * 0.2);
    for (let i = 0; i < 3; i++) {
      const by = y - h * 0.15 - i * h * 0.26, ww = w * (1 - i * 0.24), th = h * 0.42;
      g.beginPath(); g.moveTo(x - ww, by); g.lineTo(x, by - th); g.lineTo(x + ww, by); g.closePath();
      g.fillStyle = col; g.fill();
      if (snow) {
        g.beginPath(); g.moveTo(x - ww * 0.45, by - th * 0.55); g.lineTo(x, by - th); g.lineTo(x + ww * 0.45, by - th * 0.55);
        g.quadraticCurveTo(x, by - th * 0.42, x - ww * 0.45, by - th * 0.55); g.fillStyle = '#ffffff'; g.fill();
      }
    }
  }
  function win(g, lg, x, y, w, h, frame, lit, litCol) {
    g.fillStyle = frame; g.fillRect(x, y, w, h);
    if (lit && lg) {
      lg.fillStyle = al(litCol || '#ffd88a', 0.22); lg.fillRect(x - w * 0.5, y - h * 0.4, w * 2, h * 1.8);
      lg.fillStyle = litCol || '#ffd88a'; lg.fillRect(x, y, w, h);
    }
  }
  function house(g, lg, x, y, w, h, wall, roof, rnd, opts) {
    opts = opts || {};
    const rh = opts.roofH || h * 0.55;
    g.fillStyle = wall; g.fillRect(x, y - h, w, h);
    g.fillStyle = sd(wall, -0.12); g.fillRect(x + w - w * 0.12, y - h, w * 0.12, h);
    g.beginPath(); g.moveTo(x - 4, y - h); g.lineTo(x + w / 2, y - h - rh); g.lineTo(x + w + 4, y - h); g.closePath();
    g.fillStyle = roof; g.fill();
    if (opts.snowRoof) { g.beginPath(); g.moveTo(x - 5, y - h + 1); g.lineTo(x + w / 2, y - h - rh - 2); g.lineTo(x + w + 5, y - h + 1); g.lineTo(x + w + 2, y - h + 4); g.lineTo(x + w / 2, y - h - rh + 3); g.lineTo(x - 2, y - h + 4); g.closePath(); g.fillStyle = '#ffffff'; g.fill(); }
    if (opts.chimney) { g.fillStyle = sd(roof, -0.2); g.fillRect(x + w * 0.68, y - h - rh * 0.8, w * 0.1, rh * 0.5); }
    g.fillStyle = sd(wall, -0.35); g.fillRect(x + w * 0.42, y - h * 0.48, w * 0.16, h * 0.48);
    const ww = Math.max(4, w * 0.16), wh = Math.max(4, h * 0.22);
    for (const fx of [0.14, 0.7]) win(g, lg, x + w * fx, y - h * 0.72, ww, wh, '#4f5f7a', rnd() < 0.75, opts.lit);
    if (h > 50) for (const fx of [0.14, 0.42, 0.7]) win(g, lg, x + w * fx, y - h * 0.38 - (fx === 0.42 ? h * 0.42 : 0), ww, wh, '#4f5f7a', rnd() < 0.6, opts.lit);
  }

  const GEN = {
    meadow(i, g, lg, rnd, hh) {
      if (i === 0) {
        fillRidge(g, -112, [[18, 2, 1], [10, 5, 2], [5, 11, 0.4]], '#b9d9c2');
        fillRidge(g, -70, [[22, 3, 0.2], [9, 7, 1.7], [4, 13, 2]], '#9fcaa8');
        for (let k = 0; k < 70; k++) { const x = rnd() * PW, y = -70 + ridge(x, [[22, 3, 0.2], [9, 7, 1.7], [4, 13, 2]]); g.fillStyle = '#86b693'; g.beginPath(); g.arc(x, y + 3, 3 + rnd() * 3, 0, TAU); g.fill(); }
        // a windmill on a far hill
        const mx = 1210, my = -70 + ridge(1210, [[22, 3, 0.2], [9, 7, 1.7], [4, 13, 2]]);
        g.fillStyle = '#cfe0d2'; g.beginPath(); g.moveTo(mx - 6, my + 4); g.lineTo(mx - 3, my - 34); g.lineTo(mx + 3, my - 34); g.lineTo(mx + 6, my + 4); g.fill();
        g.strokeStyle = '#cfe0d2'; g.lineWidth = 2.2; g.beginPath();
        for (let a = 0; a < 4; a++) { const an = a * Math.PI / 2 + 0.3; g.moveTo(mx, my - 34); g.lineTo(mx + Math.cos(an) * 22, my - 34 + Math.sin(an) * 22); }
        g.stroke();
      } else if (i === 1) {
        const P1 = [[16, 2, 2.2], [11, 4, 0.5], [5, 9, 1.1]];
        fillRidge(g, -58, P1, '#8ccc6e');
        // patchwork fields clipped to the hill
        g.save(); g.beginPath(); g.moveTo(0, BELOW); for (let x = 0; x <= PW; x += 8) g.lineTo(x, -58 + ridge(x, P1)); g.lineTo(PW, BELOW); g.clip();
        const cols = ['#9bd67b', '#7fc163', '#e6d97c', '#a7db86', '#86c768'];
        for (let x = 0; x < PW; x += 90 + rnd() * 70) {
          const w = 90 + rnd() * 90, cc = cols[(rnd() * cols.length) | 0];
          g.fillStyle = cc; g.beginPath(); g.moveTo(x, BELOW); g.lineTo(x + 30, -90); g.lineTo(x + w + 30, -90); g.lineTo(x + w, BELOW); g.fill();
          g.strokeStyle = al('#5e9e4c', 0.5); g.lineWidth = 2; g.beginPath(); g.moveTo(x, BELOW); g.lineTo(x + 30, -90); g.stroke();
        }
        g.restore();
        strokeRidge(g, -58, P1, al('#ffffff', 0.25), 2, 1.5);
        for (let k = 0; k < 26; k++) { const x = rnd() * PW, y = -58 + ridge(x, P1) + 3; wrap(x, 14, xx => roundTree(g, xx, y, 6 + rnd() * 4, rnd() < 0.5 ? '#4f9e4e' : '#5aa957')); }
        for (const bx of [420, 1330]) {
          const y = -58 + ridge(bx, P1) + 6;
          g.fillStyle = '#c8553d'; g.fillRect(bx, y - 22, 30, 22);
          g.beginPath(); g.moveTo(bx - 3, y - 22); g.lineTo(bx + 15, y - 34); g.lineTo(bx + 33, y - 22); g.fillStyle = '#8a3b2c'; g.fill();
          g.fillStyle = '#f4e6c8'; g.fillRect(bx + 11, y - 14, 8, 14);
          win(g, lg, bx + 4, y - 18, 5, 5, '#5b4a3a', true);
        }
      } else {
        const P2 = [[6, 3, 0.7], [4, 8, 2.1], [2, 17, 0.3]];
        fillRidge(g, -20, P2, '#74c05e');
        strokeRidge(g, -20, P2, al('#ffffff', 0.22), 2, 1.2);
        const roofs = ['#d9534f', '#e07a3f', '#4b7fbf', '#5c9e72', '#9b5fb5'];
        let x = 40;
        while (x < PW - 80) {
          const r = rnd();
          if (r < 0.32) { const w = 44 + rnd() * 26, h = 34 + rnd() * 16; house(g, lg, x, -16, w, h, '#fff1d6', roofs[(rnd() * roofs.length) | 0], rnd, { chimney: rnd() < 0.7 }); x += w + 30 + rnd() * 60; }
          else if (r < 0.75) { roundTree(g, x + 14, -14, 12 + rnd() * 8, rnd() < 0.5 ? '#4aa24a' : '#5fb152'); x += 40 + rnd() * 50; }
          else { g.strokeStyle = '#f4efe6'; g.lineWidth = 2; g.beginPath(); for (let k = 0; k < 8; k++) { g.moveTo(x + k * 9, -12); g.lineTo(x + k * 9, -24); } g.moveTo(x, -21); g.lineTo(x + 63, -21); g.moveTo(x, -15); g.lineTo(x + 63, -15); g.stroke(); x += 80 + rnd() * 40; }
        }
      }
    },
    harbor(i, g, lg, rnd) {
      if (i === 0) {
        g.fillStyle = Gfx.lin(g, 0, -36, 0, 0, [[0, '#8fcbe8'], [1, '#5aa2cf']]); g.fillRect(0, -36, PW, 36 + BELOW);
        for (const isl of [[260, 90, 16], [980, 140, 22], [1500, 70, 12]]) {
          g.beginPath(); g.moveTo(isl[0] - isl[1] / 2, -35); g.quadraticCurveTo(isl[0] - isl[1] * 0.2, -35 - isl[2] * 1.6, isl[0], -35 - isl[2]);
          g.quadraticCurveTo(isl[0] + isl[1] * 0.3, -35 - isl[2] * 1.3, isl[0] + isl[1] / 2, -35); g.fillStyle = '#93b8bd'; g.fill();
        }
        g.strokeStyle = al('#ffffff', 0.35); g.lineWidth = 1.4; g.beginPath();
        for (let k = 0; k < 90; k++) { const x = rnd() * PW, y = -30 + rnd() * 28, w = 6 + rnd() * 18; g.moveTo(x, y); g.lineTo(x + w, y); }
        g.stroke();
      } else if (i === 1) {
        g.fillStyle = '#4f98c6'; g.fillRect(0, -18, PW, 18 + BELOW);
        g.strokeStyle = al('#ffffff', 0.3); g.lineWidth = 1.6; g.beginPath();
        for (let k = 0; k < 60; k++) { const x = rnd() * PW, y = -15 + rnd() * 14, w = 10 + rnd() * 20; g.moveTo(x, y); g.lineTo(x + w, y); }
        g.stroke();
        // headland with a lighthouse
        const hx = 380;
        g.beginPath(); g.moveTo(hx - 220, -4); g.quadraticCurveTo(hx - 150, -40, hx - 70, -58); g.lineTo(hx + 90, -64); g.quadraticCurveTo(hx + 160, -50, hx + 210, -4); g.closePath();
        g.fillStyle = '#a88f72'; g.fill();
        g.beginPath(); g.moveTo(hx - 150, -40); g.quadraticCurveTo(hx - 100, -58, hx - 70, -58); g.lineTo(hx + 90, -64); g.quadraticCurveTo(hx + 130, -58, hx + 150, -46); g.quadraticCurveTo(hx, -50, hx - 150, -40); g.fillStyle = '#7fb36a'; g.fill();
        g.fillStyle = '#8f775c'; for (let k = 0; k < 8; k++) g.fillRect(hx - 160 + k * 44, -26 + rnd() * 10, 18, 3);
        const lx = hx + 30, ly = -62;
        g.beginPath(); g.moveTo(lx - 11, ly); g.lineTo(lx - 7, ly - 70); g.lineTo(lx + 7, ly - 70); g.lineTo(lx + 11, ly); g.closePath(); g.fillStyle = '#fbf7ef'; g.fill();
        g.save(); g.clip(); g.fillStyle = '#e04f4f'; for (let k = 0; k < 3; k++) g.fillRect(lx - 14, ly - 18 - k * 22, 28, 10); g.restore();
        g.fillStyle = '#3b3f5c'; g.fillRect(lx - 10, ly - 73, 20, 4);
        g.fillStyle = '#fff3b0'; g.fillRect(lx - 6, ly - 84, 12, 11);
        g.beginPath(); g.moveTo(lx - 9, ly - 84); g.lineTo(lx, ly - 94); g.lineTo(lx + 9, ly - 84); g.fillStyle = '#e04f4f'; g.fill();
        g.fillStyle = '#ffffff'; g.fillRect(lx + 16, ly - 14, 18, 14); g.beginPath(); g.moveTo(lx + 14, ly - 14); g.lineTo(lx + 25, ly - 22); g.lineTo(lx + 36, ly - 14); g.fillStyle = '#e04f4f'; g.fill();
        if (lg) { lg.fillStyle = Gfx.rad(lg, lx, ly - 78, 0, 34, [[0, al('#fff3b0', 0.9)], [0.3, al('#ffe08a', 0.35)], [1, al('#ffe08a', 0)]]); lg.fillRect(lx - 40, ly - 120, 80, 80); }
        _lighthouse = { x: lx, y: ly - 78 };
      } else {
        // quay wall + a row of tall narrow harbour houses
        const cols = ['#f28b6b', '#3fb6a8', '#f2c14e', '#6fa8dc', '#f6efe2', '#e86a8a', '#8fc07a'];
        let x = 20;
        while (x < PW - 60) {
          if (rnd() < 0.3) { x += 90 + rnd() * 150; continue; }   // open quay: the sea shows through
          if (rnd() < 0.18) {   // a moored boat mast
            g.strokeStyle = '#6b5b4b'; g.lineWidth = 2; g.beginPath(); g.moveTo(x + 20, -14); g.lineTo(x + 20, -100); g.stroke();
            g.strokeStyle = '#6b5b4b'; g.lineWidth = 1; g.beginPath(); g.moveTo(x + 20, -96); g.lineTo(x + 2, -16); g.moveTo(x + 20, -96); g.lineTo(x + 46, -16); g.stroke();
            g.fillStyle = '#f2ead8'; g.fillRect(x + 12, -60, 16, 4);
            x += 50; continue;
          }
          const n = 2 + ((rnd() * 3) | 0);
          for (let k = 0; k < n; k++) {
            const w = 28 + rnd() * 14, h = 40 + rnd() * 40, col = cols[(rnd() * cols.length) | 0];
            g.fillStyle = col; g.fillRect(x, -14 - h, w, h);
            g.beginPath(); g.moveTo(x, -14 - h); g.lineTo(x + w / 2, -14 - h - 16); g.lineTo(x + w, -14 - h); g.fillStyle = sd(col, -0.25); g.fill();
            g.fillStyle = sd(col, -0.12); g.fillRect(x + w - 3, -14 - h, 3, h);
            for (let yy = -14 - h + 10; yy < -26; yy += 18) for (let xx = x + 5; xx < x + w - 8; xx += 11) win(g, lg, xx, yy, 6, 8, '#465a78', rnd() < 0.55);
            x += w;
          }
          x += 14 + rnd() * 30;
        }
        g.fillStyle = '#b7a994'; g.fillRect(0, -14, PW, 14 + BELOW);
        g.fillStyle = '#a39581'; for (let xx = 0; xx < PW; xx += 22) g.fillRect(xx, -14, 1.5, 14);
        g.fillStyle = '#cfc3ae'; g.fillRect(0, -15, PW, 2.5);
        for (let xx = 30; xx < PW; xx += 160) { g.fillStyle = '#4a4458'; g.fillRect(xx, -21, 7, 7); g.fillRect(xx - 1, -22, 9, 2); }
      }
    },
    desert(i, g, lg, rnd) {
      if (i === 0) {
        const mesa = (x, w, h, col, top) => { g.beginPath(); g.moveTo(x - w / 2 - h * 0.5, BELOW); g.lineTo(x - w / 2, -h); g.lineTo(x + w / 2, -h); g.lineTo(x + w / 2 + h * 0.6, BELOW); g.closePath(); g.fillStyle = col; g.fill(); g.fillStyle = top; g.fillRect(x - w / 2, -h, w, 4); };
        for (const m of [[150, 160, 120], [620, 260, 150], [1080, 120, 100], [1450, 300, 135]]) wrap(m[0], m[1] + 120, xx => mesa(xx, m[1], m[2], '#e3b6b0', '#efc9bf'));
        fillRidge(g, -18, [[5, 3, 0.4], [3, 9, 1]], '#eec7a4');
      } else if (i === 1) {
        const butte = (x, w, h) => {
          g.beginPath(); g.moveTo(x - w / 2 - 30, BELOW); g.lineTo(x - w / 2, -h + 10); g.lineTo(x - w / 2 + 6, -h); g.lineTo(x + w / 2 - 4, -h); g.lineTo(x + w / 2 + 2, -h + 14); g.lineTo(x + w / 2 + 40, BELOW); g.closePath();
          g.fillStyle = '#d98552'; g.fill();
          g.save(); g.clip();
          g.fillStyle = '#c46f42'; for (let y = -h + 16; y < 0; y += 15) g.fillRect(x - w, y, w * 2, 4);
          g.fillStyle = al('#7a3d2a', 0.25); g.beginPath(); g.moveTo(x + w * 0.15, -h); g.lineTo(x + w / 2 + 2, -h); g.lineTo(x + w / 2 + 40, BELOW); g.lineTo(x + w * 0.3, BELOW); g.fill();
          g.restore();
          g.fillStyle = '#eba071'; g.fillRect(x - w / 2 + 6, -h, w - 10, 3);
        };
        for (const b of [[300, 110, 110], [820, 70, 80], [1240, 150, 125], [1640, 60, 70]]) wrap(b[0], b[1] + 60, xx => butte(xx, b[1], b[2]));
        fillRidge(g, -14, [[6, 4, 2], [3, 11, 0.2]], '#e9b479');
      } else {
        const P = [[5, 3, 1.3], [3, 7, 0.1], [2, 15, 2]];
        fillRidge(g, -16, P, '#f0c98c');
        strokeRidge(g, -16, P, al('#ffffff', 0.3), 2, 1.4);
        const cactus = (x, y, h) => {
          g.fillStyle = '#5c9c5a';
          const r = h * 0.11;
          Gfx.rrPath(g, x - r, y - h, r * 2, h, r); g.fill();
          Gfx.rrPath(g, x - r * 3.4, y - h * 0.68, r * 1.6, h * 0.34, r * 0.8); g.fill(); g.fillRect(x - r * 3.4, y - h * 0.4, r * 3, r * 1.3);
          Gfx.rrPath(g, x + r * 1.8, y - h * 0.82, r * 1.6, h * 0.36, r * 0.8); g.fill(); g.fillRect(x, y - h * 0.5, r * 3.4, r * 1.3);
          g.fillStyle = '#76b571'; g.fillRect(x - r * 0.4, y - h + r, r * 0.5, h - r * 2);
        };
        let x = 30;
        while (x < PW - 60) {
          const r = rnd();
          if (r < 0.5) { cactus(x, -12, 26 + rnd() * 26); x += 40 + rnd() * 70; }
          else if (r < 0.7) { g.fillStyle = '#c99a6b'; g.beginPath(); g.ellipse(x, -12, 12 + rnd() * 10, 7 + rnd() * 5, 0, Math.PI, TAU); g.fill(); x += 50; }
          else if (r < 0.82 && x < PW - 200) {   // roadside diner with a star sign
            g.fillStyle = '#f5ebda'; g.fillRect(x, -48, 90, 36);
            g.fillStyle = '#e07a5f'; Gfx.rrPath(g, x - 4, -54, 98, 9, 4); g.fill();
            g.fillStyle = '#5c8fa3'; g.fillRect(x, -16, 90, 4);
            for (let k = 0; k < 4; k++) win(g, lg, x + 8 + k * 20, -40, 13, 13, '#5f7ea0', true, '#ffe0a0');
            g.fillStyle = '#7c6a5a'; g.fillRect(x + 104, -86, 4, 74);
            g.fillStyle = '#f2c14e'; starPath(g, x + 106, -92, 13); g.fill();
            if (lg) { lg.fillStyle = al('#ff7eb6', 0.9); starPath(lg, x + 106, -92, 13); lg.lineWidth = 2.4; lg.strokeStyle = '#ff7eb6'; lg.stroke(); lg.fillStyle = al('#ff7eb6', 0.18); lg.beginPath(); lg.arc(x + 106, -92, 26, 0, TAU); lg.fill(); }
            x += 150;
          } else { // water tower
            g.strokeStyle = '#8a7a6c'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, -12); g.lineTo(x + 8, -62); g.moveTo(x + 30, -12); g.lineTo(x + 22, -62); g.moveTo(x + 4, -36); g.lineTo(x + 26, -36); g.stroke();
            g.fillStyle = '#b9c4cc'; Gfx.rrPath(g, x - 2, -84, 34, 24, 6); g.fill(); g.fillStyle = '#9aa7b3'; g.fillRect(x - 2, -66, 34, 4);
            x += 80;
          }
        }
      }
    },
    snow(i, g, lg, rnd) {
      if (i === 0) {
        const peak = (x, w, h) => {
          g.beginPath(); g.moveTo(x - w, BELOW); g.lineTo(x, -h); g.lineTo(x + w, BELOW); g.closePath(); g.fillStyle = '#dde8f3'; g.fill();
          g.beginPath(); g.moveTo(x, -h); g.lineTo(x + w, BELOW); g.lineTo(x + w * 0.1, BELOW); g.lineTo(x + w * 0.18, -h * 0.5); g.closePath(); g.fillStyle = '#b4c7dd'; g.fill();
          g.beginPath(); g.moveTo(x - w * 0.3, -h * 0.7); g.lineTo(x, -h); g.lineTo(x + w * 0.3, -h * 0.7); g.lineTo(x + w * 0.12, -h * 0.76); g.lineTo(x, -h * 0.66); g.lineTo(x - w * 0.14, -h * 0.76); g.closePath(); g.fillStyle = '#ffffff'; g.fill();
        };
        for (const p of [[120, 170, 200], [430, 140, 150], [760, 210, 250], [1100, 150, 170], [1380, 190, 225], [1650, 130, 140]]) wrap(p[0], p[1], xx => peak(xx, p[1], p[2]));
      } else if (i === 1) {
        const P = [[14, 2, 0.8], [9, 5, 2.4], [4, 11, 1]];
        fillRidge(g, -60, P, '#eef4fa');
        strokeRidge(g, -60, P, al('#c5d6e8', 0.9), 3, 4);
        for (let k = 0; k < 160; k++) { const x = rnd() * PW, y = -60 + ridge(x, P) + 8 + rnd() * 40; if (rnd() < 0.55) wrap(x, 8, xx => pine(g, xx, y, 12 + rnd() * 10, rnd() < 0.5 ? '#3d6b5b' : '#4b7d68', true)); }
        // ski lift line
        g.strokeStyle = '#5d6473'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(1100, -40); g.lineTo(1500, -140); g.stroke();
        for (let k = 0; k <= 4; k++) { const x = 1100 + k * 100, y = -40 - k * 25; g.fillStyle = '#5d6473'; g.fillRect(x - 1, y, 2, 30); }
        for (let k = 0; k < 6; k++) { const x = 1130 + k * 64, y = -47 - k * 16; g.fillStyle = '#e05a4f'; g.fillRect(x - 3, y + 5, 7, 5); }
        house(g, lg, 520, -40, 40, 24, '#9a6a48', '#f7fbff', rnd, { snowRoof: true, roofH: 16 });
      } else {
        const P = [[5, 3, 1.1], [3, 8, 0.4], [2, 16, 2.2]];
        fillRidge(g, -18, P, '#ffffff');
        strokeRidge(g, -18, P, '#dbe7f2', 3, 3.5);
        let x = 20;
        while (x < PW - 70) {
          const r = rnd();
          if (r < 0.5) { const n = 1 + ((rnd() * 3) | 0); for (let k = 0; k < n; k++) pine(g, x + k * 18, -12, 44 + rnd() * 30, rnd() < 0.5 ? '#2f5e4e' : '#3c6e5a', true); x += 30 + n * 18 + rnd() * 30; }
          else if (r < 0.75) { const w = 54 + rnd() * 20; house(g, lg, x, -12, w, 34 + rnd() * 10, '#8f5f40', '#7a4a32', rnd, { snowRoof: true, roofH: 22, chimney: true, lit: '#ffc978' }); x += w + 40; }
          else { g.fillStyle = '#ffffff'; g.beginPath(); g.ellipse(x + 20, -12, 26, 10, 0, Math.PI, TAU); g.fill(); g.fillStyle = '#e3edf6'; g.beginPath(); g.ellipse(x + 26, -12, 16, 5, 0, Math.PI, TAU); g.fill(); x += 60; }
        }
      }
    },
    city(i, g, lg, rnd) {
      const tower = (x, w, h, col, winCol, litP, opts) => {
        opts = opts || {};
        g.fillStyle = col; g.fillRect(x, -h, w, h + BELOW);
        g.fillStyle = sd(col, -0.12); g.fillRect(x + w - Math.max(3, w * 0.14), -h, Math.max(3, w * 0.14), h + BELOW);
        if (opts.roof === 1) { g.fillStyle = col; g.fillRect(x + w * 0.3, -h - 12, w * 0.4, 12); g.fillRect(x + w / 2 - 1, -h - 34, 2, 22); }
        else if (opts.roof === 2) { g.beginPath(); g.moveTo(x, -h); g.lineTo(x + w / 2, -h - w * 0.4); g.lineTo(x + w, -h); g.fillStyle = col; g.fill(); }
        else if (opts.roof === 3) { g.fillStyle = '#8a6a55'; g.fillRect(x + w * 0.6, -h - 14, 12, 10); g.fillRect(x + w * 0.6 + 2, -h - 4, 2, 4); g.fillRect(x + w * 0.6 + 8, -h - 4, 2, 4); }
        const cw = opts.cw || 7, ch = opts.ch || 9, gx = opts.gx || 5, gy = opts.gy || 6;
        for (let yy = -h + 8; yy < -10; yy += ch + gy) for (let xx = x + 5; xx < x + w - cw - 3; xx += cw + gx) win(g, lg, xx, yy, cw, ch, winCol, rnd() < litP, opts.lit);
      };
      if (i === 0) {
        let x = 0;
        while (x < PW) { const w = 34 + rnd() * 46, h = 90 + rnd() * 190; tower(x, w, h, rnd() < 0.5 ? '#b9c8da' : '#aebfd3', '#c9d6e4', 0.12, { roof: rnd() < 0.25 ? 1 : 0, cw: 4, ch: 5, gx: 5, gy: 6, lit: '#ffe6a8' }); x += w + rnd() * 10; }
      } else if (i === 1) {
        let x = 0;
        const cols = ['#7f93b3', '#7287a8', '#8c9cbb', '#6d7ea0'];
        while (x < PW) {
          const w = 40 + rnd() * 56, h = 70 + rnd() * 170;
          tower(x, w, h, cols[(rnd() * cols.length) | 0], '#5d6d8c', 0.32, { roof: rnd() < 0.3 ? (rnd() < 0.5 ? 1 : 2) : 0 });
          if (rnd() < 0.22 && lg) {   // neon shape on the side
            const nx = x + w / 2, ny = -h * 0.6, nc = pick2(rnd, ['#ff4f9a', '#3ee6ff', '#ffe14d', '#7cff6b']);
            g.fillStyle = '#4a4f66'; g.fillRect(nx - 12, ny - 9, 24, 18);
            lg.fillStyle = al(nc, 0.16); lg.beginPath(); lg.arc(nx, ny, 26, 0, TAU); lg.fill();
            lg.strokeStyle = nc; lg.lineWidth = 2.2; lg.beginPath();
            const sh = (rnd() * 3) | 0;
            if (sh === 0) { lg.arc(nx, ny, 6, 0, TAU); } else if (sh === 1) { starPath(lg, nx, ny, 7); } else { lg.moveTo(nx - 8, ny + 4); lg.lineTo(nx - 3, ny - 5); lg.lineTo(nx + 2, ny + 4); lg.lineTo(nx + 8, ny - 5); }
            lg.stroke();
          }
          x += w + rnd() * 6;
        }
      } else {
        const cols = ['#c9806a', '#a7718f', '#6f8fa8', '#d6a75c', '#8b9e7a', '#b5655b'];
        let x = 0;
        while (x < PW - 40) {
          const w = 60 + rnd() * 60, h = 50 + rnd() * 80, col = cols[(rnd() * cols.length) | 0];
          tower(x, w, h, col, '#4b5873', 0.5, { roof: rnd() < 0.4 ? 3 : 0, cw: 9, ch: 11, gx: 7, gy: 8, lit: '#ffd27a' });
          // shop front with an awning
          const aw = pick2(rnd, ['#e84855', '#2ec4b6', '#ffd23f', '#5b6ee1']);
          g.fillStyle = '#3c3f52'; g.fillRect(x + 6, -22, w - 12, 18);
          win(g, lg, x + 9, -20, w - 18, 13, '#56637e', rnd() < 0.8, '#ffe3a3');
          g.fillStyle = aw; g.beginPath(); g.moveTo(x + 3, -28); g.lineTo(x + w - 3, -28); g.lineTo(x + w + 1, -20); g.lineTo(x - 1, -20); g.fill();
          g.fillStyle = al('#ffffff', 0.5); for (let k = x + 6; k < x + w - 4; k += 12) g.fillRect(k, -28, 5, 8);
          if (rnd() < 0.4 && lg) {
            const nc = pick2(rnd, ['#ff4f9a', '#3ee6ff', '#ffe14d']);
            g.fillStyle = '#3c3f52'; g.fillRect(x + w / 2 - 14, -h + 10, 28, 12);
            lg.fillStyle = al(nc, 0.18); lg.fillRect(x + w / 2 - 22, -h + 4, 44, 24);
            lg.fillStyle = nc; for (let k = 0; k < 4; k++) lg.fillRect(x + w / 2 - 11 + k * 6, -h + 13, 4, 6);
          }
          x += w + 4 + rnd() * 16;
        }
      }
    },
  };
  let _lighthouse = null;
  function pick2(rnd, arr) { return arr[(rnd() * arr.length) | 0]; }
  function starPath(g, x, y, r) {
    g.beginPath();
    for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
    g.closePath();
  }

  const GROUND_COL = {
    meadow: ['#9fcaa8', '#8ccc6e', '#74c05e'], harbor: ['#5aa2cf', '#4f98c6', '#b7a994'], desert: ['#eec7a4', '#e9b479', '#f0c98c'],
    snow: ['#cfdceb', '#eef4fa', '#ffffff'], city: ['#aebfd3', '#7287a8', '#6b6f80'],
  };
  function buildBackdrop(theme) {
    const cfgs = LAYERS[theme] || LAYERS.meadow, gen = GEN[theme] || GEN.meadow;
    const layers = [];
    _lighthouse = null;
    cfgs.forEach((cfg, i) => {
      const w = PW * BG_SCALE, h = (cfg.hh + BELOW) * BG_SCALE;
      const base = mk(w, h), lights = mk(w, h);
      const g = base.getContext('2d'), lg = lights.getContext('2d');
      g.setTransform(BG_SCALE, 0, 0, BG_SCALE, 0, cfg.hh * BG_SCALE);
      lg.setTransform(BG_SCALE, 0, 0, BG_SCALE, 0, cfg.hh * BG_SCALE);
      const rnd = mulberry32(hashStr(theme) + i * 977);
      gen(i, g, lg, rnd, cfg.hh);
      cfg.ground = (GROUND_COL[theme] || GROUND_COL.meadow)[i];
      layers.push({ cfg, base, lights, disp: null, dkey: '', lighthouse: i === 1 ? _lighthouse : null });
    });
    return { theme, layers };
  }

  // ============================================================
  // CLOUDS, STARS
  // ============================================================
  let _clouds = null;   // { sprites: [{ base, tint, key }], list: [...] }
  function buildClouds() {
    const rnd = mulberry32(4242), sprites = [];
    for (let v = 0; v < 5; v++) {
      const cw = 120 + v * 22, ch = 50, sc = 1.5;
      const base = mk((cw + 20) * sc, (ch + 20) * sc), g = base.getContext('2d');
      g.setTransform(sc, 0, 0, sc, 10 * sc, (ch + 10) * sc);
      const puffs = [];
      const n = 4 + ((rnd() * 3) | 0);
      for (let k = 0; k < n; k++) { const x = cw * (0.15 + 0.7 * k / (n - 1)) + (rnd() - 0.5) * 10, r = 14 + rnd() * 16 * Math.sin(Math.PI * (k + 0.5) / n) + 6; puffs.push([x, -r * 0.55, r]); }
      g.fillStyle = '#dfe3f2';
      g.beginPath(); for (const p of puffs) { g.moveTo(p[0] + p[2], p[1]); g.arc(p[0], p[1], p[2], 0, TAU); } g.rect(puffs[0][0], -12, puffs[n - 1][0] - puffs[0][0], 12); g.fill();
      g.fillStyle = '#ffffff';
      g.beginPath(); for (const p of puffs) { g.moveTo(p[0] + p[2], p[1] - 4); g.arc(p[0] - 1, p[1] - 4, p[2] * 0.92, 0, TAU); } g.fill();
      sprites.push({ base, tint: mk(base.width, base.height), key: '', w: cw + 20, h: ch + 20 });
    }
    const list = [];
    for (let k = 0; k < 14; k++) list.push({ x: rnd() * 3000, y: 0.06 + rnd() * 0.38, s: 0.55 + rnd() * 0.7, v: (rnd() * 5) | 0, sp: 4 + rnd() * 6, rain: k >= 8 });
    _clouds = { sprites, list };
  }
  let _stars = null;
  function buildStars() {
    const rnd = mulberry32(777); _stars = [];
    for (let k = 0; k < 160; k++) _stars.push([rnd(), rnd() * 0.75, 0.5 + rnd() * 1.3, rnd() * TAU]);
  }

  // ============================================================
  // FLOOR BACKGROUNDS (corridor wall + tiles + slab), ROOF, SMALL PROPS
  // ============================================================
  const WALLS = [
    { wall: '#f7e8cf', stripe: '#f1dcbc', wain: '#e2b98c', floor: ['#f4ecdf', '#e4d6c2'] },
    { wall: '#e2f0ee', stripe: '#d3e8e4', wain: '#93c5bd', floor: ['#eef1f4', '#d8dee6'] },
    { wall: '#f5e3ea', stripe: '#eed4de', wain: '#d79bb0', floor: ['#f6efe8', '#e6d9cf'] },
    { wall: '#e8e6f6', stripe: '#dcd9f0', wain: '#a9a3d6', floor: ['#f0eff6', '#dcdae8'] },
  ];
  const _floorBg = new Map();
  function floorBg(cols, v, S) {
    S = S || 2;
    const key = cols + '|' + v + '|' + S;
    let fb = _floorBg.get(key);
    if (fb) return fb;
    const P = WALLS[v % WALLS.length], BW = cols * CELL;
    const cn = mk(BW * S, FLOOR_H * S), g = cn.getContext('2d');
    g.setTransform(S, 0, 0, S, 0, FLOOR_H * S);   // y 0 = walking line, -120 = top of the slab above
    // wall
    g.fillStyle = P.wall; g.fillRect(0, -ROOM_H, BW, ROOM_H);
    g.fillStyle = P.stripe; for (let x = 0; x < BW; x += 18) g.fillRect(x + 6, -ROOM_H, 6, ROOM_H);
    // soft light from the ceiling lamps
    for (let x = CELL * 1.5; x < BW; x += CELL * 4) {
      g.fillStyle = Gfx.rad(g, x, -ROOM_H + 8, 0, 60, [[0, al('#fff6d8', 0.75)], [1, al('#fff6d8', 0)]]);
      g.fillRect(x - 60, -ROOM_H, 120, 80);
    }
    // wainscot
    g.fillStyle = P.wain; g.fillRect(0, -36, BW, 30);
    g.fillStyle = sd(P.wain, 0.25); g.fillRect(0, -38, BW, 3);
    g.fillStyle = sd(P.wain, -0.12); for (let x = 0; x < BW; x += CELL) { g.fillRect(x + 4, -31, CELL - 8, 1.2); g.fillRect(x + 4, -31, 1.2, 20); }
    g.fillStyle = al('#ffffff', 0.25); for (let x = 0; x < BW; x += CELL) g.fillRect(x + 5.2, -29.8, CELL - 10, 1);
    g.fillStyle = sd(P.wain, -0.3); g.fillRect(0, -10, BW, 4);
    // pilasters every 6 cells
    for (let x = 0; x <= BW; x += CELL * 6) {
      g.fillStyle = sd(P.wall, -0.06); g.fillRect(x - 3, -ROOM_H, 6, ROOM_H - 6);
      g.fillStyle = al('#ffffff', 0.4); g.fillRect(x - 3, -ROOM_H, 1.5, ROOM_H - 6);
    }
    // floor tiles with a little perspective
    const FL = 6;
    for (let x = 0, k = 0; x < BW; x += 18, k++) {
      g.fillStyle = P.floor[k & 1];
      g.beginPath(); g.moveTo(x, -FL); g.lineTo(x + 18, -FL); g.lineTo(x + 18 + 2, 0); g.lineTo(x + 2, 0); g.fill();
    }
    g.fillStyle = al('#ffffff', 0.5); g.fillRect(0, -FL, BW, 1);
    g.fillStyle = al(INK, 0.5); g.fillRect(0, -0.6, BW, 1.2);
    // ceiling shadow + slab above
    g.fillStyle = Gfx.lin(g, 0, -ROOM_H, 0, -ROOM_H + 10, [[0, al('#3b2f45', 0.28)], [1, al('#3b2f45', 0)]]);
    g.fillRect(0, -ROOM_H, BW, 10);
    g.fillStyle = '#8c7f9c'; g.fillRect(0, -FLOOR_H, BW, SLAB);
    g.fillStyle = '#a597b6'; g.fillRect(0, -FLOOR_H, BW, 2.4);
    g.fillStyle = '#6f6383'; g.fillRect(0, -ROOM_H - 2, BW, 2);
    g.fillStyle = al('#ffffff', 0.12); for (let x = 30; x < BW; x += 72) g.fillRect(x, -FLOOR_H + 4, 20, 1.2);
    g.fillStyle = INK; g.fillRect(0, -ROOM_H - 0.6, BW, 1.2);
    // pendant lamps
    for (let x = CELL * 1.5; x < BW; x += CELL * 4) {
      g.fillStyle = INK; g.fillRect(x - 0.5, -ROOM_H, 1, 6);
      g.beginPath(); g.moveTo(x - 7, -ROOM_H + 11); g.quadraticCurveTo(x, -ROOM_H + 2, x + 7, -ROOM_H + 11); g.closePath();
      g.fillStyle = '#ffd56b'; g.fill(); inkLine(g, 1);
      g.fillStyle = '#fff6c9'; g.fillRect(x - 4, -ROOM_H + 10.5, 8, 1.6);
    }
    fb = { canvas: cn, w: BW, h: FLOOR_H };
    _floorBg.set(key, fb);
    return fb;
  }

  const FACADE = {
    meadow: { wall: '#e8c89e', trim: '#b9875a', roof: '#c96a4b', awn: ['#ff6b6b', '#fff7e6'] },
    harbor: { wall: '#e7eef3', trim: '#6fa8dc', roof: '#4a6b8a', awn: ['#2ec4b6', '#fff7e6'] },
    desert: { wall: '#e9b98c', trim: '#b96f45', roof: '#b25b3d', awn: ['#ff8c42', '#fff7e6'] },
    snow:   { wall: '#b98d6a', trim: '#7d5338', roof: '#6b4a3a', awn: ['#e84855', '#fff7e6'] },
    city:   { wall: '#a7b2c6', trim: '#5f6b84', roof: '#525c74', awn: ['#9d4edd', '#fff7e6'] },
  };
  let _roof = null;
  function fontsReady() {
    try { return !document.fonts || document.fonts.check('700 20px Fredoka'); } catch (e) { return true; }
  }
  let _fontOk = false, _fontT = -1;
  function roofCache(s, S) {
    if (T - _fontT > 1) { _fontT = T; _fontOk = fontsReady(); }
    const key = s.cols + '|' + s.theme + '|' + s.mallName + '|' + (_fontOk ? 1 : 0) + '|' + S;
    if (_roof && _roof.key === key) return _roof;
    const BW = s.cols * CELL, F = FACADE[s.theme] || FACADE.meadow;
    const x0 = -WALL - 20, w = BW + 2 * WALL + 40, top = 150;
    const cn = mk(w * S, (top + 4) * S), g = cn.getContext('2d');
    g.setTransform(S, 0, 0, S, -x0 * S, top * S);   // y 0 = roof deck surface
    g.lineJoin = 'round'; g.lineCap = 'round';
    const rnd = mulberry32(s.cols * 31 + hashStr(s.theme));
    // rooftop units
    const unit = (x, kind) => {
      if (kind === 0) {        // AC box with fan
        Gfx.box(g, x, -22, 34, 22, { fill: '#cfd8e0', r: 2, lw: 1.3 });
        g.fillStyle = '#b8c4d0'; g.fillRect(x + 1, -6, 32, 5);
        Gfx.circ(g, x + 12, -12, 7, { fill: '#8d99ae', lw: 1.1 });
        g.strokeStyle = INK; g.lineWidth = 0.9; g.beginPath(); g.moveTo(x + 6, -12); g.lineTo(x + 18, -12); g.moveTo(x + 12, -18); g.lineTo(x + 12, -6); g.stroke();
        for (let k = 0; k < 4; k++) g.fillRect(x + 23, -18 + k * 3.4, 8, 1.4);
      } else if (kind === 1) { // water tank on legs
        g.strokeStyle = INK; g.lineWidth = 2; g.beginPath(); g.moveTo(x + 4, 0); g.lineTo(x + 7, -22); g.moveTo(x + 26, 0); g.lineTo(x + 23, -22); g.moveTo(x + 6, -10); g.lineTo(x + 24, -10); g.stroke();
        Gfx.box(g, x, -46, 30, 26, { fill: '#c98a4b', r: 3, lw: 1.3 });
        g.fillStyle = '#a8703b'; g.fillRect(x + 1, -38, 28, 2); g.fillRect(x + 1, -29, 28, 2);
        Gfx.poly(g, [x - 2, -46, x + 15, -56, x + 32, -46], { fill: '#8a5a2b', lw: 1.3 });
      } else if (kind === 2) { // solar panels
        for (let k = 0; k < 3; k++) {
          Gfx.poly(g, [x + k * 22, -4, x + k * 22 + 20, -4, x + k * 22 + 16, -16, x + k * 22 - 2, -16], { fill: '#3d5a80', lw: 1.1 });
          g.strokeStyle = al('#ffffff', 0.35); g.lineWidth = 0.8; g.beginPath(); g.moveTo(x + k * 22 + 9, -4); g.lineTo(x + k * 22 + 7, -16); g.stroke();
          g.fillStyle = INK; g.fillRect(x + k * 22 + 8, -4, 2, 4);
        }
      } else if (kind === 3) { // vent pipes
        Gfx.box(g, x, -16, 8, 16, { fill: '#b8c4d0', lw: 1.2 });
        Gfx.box(g, x - 2, -19, 12, 4, { fill: '#8d99ae', r: 1, lw: 1.1 });
        Gfx.box(g, x + 14, -10, 6, 10, { fill: '#b8c4d0', lw: 1.1 });
      } else if (kind === 4) { // little roof garden
        Gfx.box(g, x, -10, 40, 10, { fill: '#a0704a', r: 2, lw: 1.2 });
        for (let k = 0; k < 4; k++) Gfx.circ(g, x + 6 + k * 9.5, -13 - (k % 2) * 3, 6, { fill: k % 2 ? '#5cc46b' : '#4caf50', lw: 1.1 });
        Gfx.circ(g, x + 14, -20, 2, { fill: '#ff7eb6', stroke: null }); Gfx.circ(g, x + 30, -19, 2, { fill: '#ffd23f', stroke: null });
      }
    };
    const signW = Math.min(BW * 0.62, 300);
    const cxs = BW / 2, free = [];
    for (let x = 16; x < BW - 50; x += 20) if (Math.abs(x + 20 - cxs) > signW / 2 + 30) free.push(x);
    const kinds = s.theme === 'city' || s.theme === 'harbor' ? [0, 1, 3, 0, 2] : s.theme === 'meadow' ? [0, 4, 3, 2, 0] : s.theme === 'snow' ? [0, 3, 1, 0] : [0, 2, 3, 0, 1];
    let used = -999, k = 0;
    for (const x of free) { if (x < used) continue; if (rnd() < 0.55) { const kind = kinds[k++ % kinds.length]; unit(x, kind); used = x + 60 + rnd() * 30; } }
    // antenna (its light blinks live)
    const ax = BW - 26;
    g.strokeStyle = INK; g.lineWidth = 3.4; g.beginPath(); g.moveTo(ax, -14); g.lineTo(ax, -78); g.stroke();
    g.strokeStyle = '#b8c4d0'; g.lineWidth = 1.8; g.stroke();
    g.strokeStyle = INK; g.lineWidth = 1.1; g.beginPath(); g.moveTo(ax - 8, -58); g.lineTo(ax + 8, -58); g.moveTo(ax - 5, -68); g.lineTo(ax + 5, -68); g.stroke();
    // parapet
    g.fillStyle = F.wall; g.fillRect(-WALL, -14, BW + 2 * WALL, 14);
    g.fillStyle = sd(F.wall, -0.1); g.fillRect(-WALL, -5, BW + 2 * WALL, 5);
    Gfx.box(g, -WALL - 3, -18, BW + 2 * WALL + 6, 5, { fill: sd(F.wall, 0.3), r: 1.5, lw: 1.3 });
    g.strokeStyle = INK; g.lineWidth = 1.3; g.strokeRect(-WALL, -14, BW + 2 * WALL, 14);
    if (s.theme === 'snow') { g.fillStyle = '#ffffff'; Gfx.rrPath(g, -WALL - 4, -22, BW + 2 * WALL + 8, 6, 3); g.fill(); inkLine(g, 1); }
    // sign: board on two posts
    const sw = signW, sh = 34, sx = cxs - sw / 2, sy = -18 - 12 - sh;
    for (const px of [sx + 18, sx + sw - 18]) { Gfx.box(g, px - 3, sy + sh - 2, 6, 16, { fill: '#5b6078', lw: 1.2 }); }
    Gfx.box(g, sx, sy, sw, sh, { fill: '#ff6b6b', r: 8, lw: 1.8 });
    Gfx.box(g, sx + 4, sy + 4, sw - 8, sh - 8, { fill: null, stroke: al('#ffffff', 0.6), r: 6, lw: 1 });
    g.fillStyle = al('#ffffff', 0.25); Gfx.rrPath(g, sx + 6, sy + 3, sw - 12, 6, 3); g.fill();
    for (let bx = sx + 10; bx < sx + sw - 6; bx += 12) { Gfx.circ(g, bx, sy - 0.5, 2.3, { fill: '#ffd23f', lw: 0.9 }); Gfx.circ(g, bx, sy + sh + 0.5, 2.3, { fill: '#ffd23f', lw: 0.9 }); }
    let fs = 21;
    g.font = '700 ' + fs + 'px ' + FONT;
    const tw = g.measureText(s.mallName).width;
    if (tw > sw - 26) fs = Math.max(10, fs * (sw - 26) / tw);
    Gfx.text(g, s.mallName, cxs, sy + sh / 2 + 1, { size: fs, weight: 700, fill: '#fff7e6', stroke: INK, lw: 3.4, maxW: sw - 20 });
    _roof = { key, canvas: cn, x0, w, top, k: S, sign: { x: sx, y: sy, w: sw, h: sh }, ax };
    return _roof;
  }

  // ============================================================
  // AMBIENT TRAFFIC
  // ============================================================
  // background traffic was removed: only the bus (which brings visitors) drives on the road
  const cars = [];
  function tickCars() {}

  // ============================================================
  // CAMERA
  // ============================================================
  function roofY() { return Game.s ? -Game.s.floors * FLOOR_H : -FLOOR_H; }
  function clampZoom(z) { return clamp(z, 0.45, 2.5); }
  function camBounds() {
    const s = Game.s, BW = s ? s.cols * CELL : 800, z = R.cam.zoom, m = R.margins;
    const more = s && s.floors < s.maxFloors ? FLOOR_H * 0.6 : 0;
    return {
      l: -OUTSIDE + 60 - m.left / z, r: BW + OUTSIDE - 60 + m.right / z,
      t: roofY() - 140 - more - m.top / z, b: 118 + m.bottom / z,
    };
  }
  function clampCam() {
    const cam = R.cam;
    cam.zoom = clampZoom(cam.zoom || 1);
    if (!isFinite(cam.x)) cam.x = 0;
    if (!isFinite(cam.y)) cam.y = -150;
    const b = camBounds(), hw = W / 2 / cam.zoom, hh = H / 2 / cam.zoom;
    // a view larger than the scene is centred horizontally and keeps the ground low on screen
    if (b.l + hw > b.r - hw) cam.x = (b.l + b.r) / 2; else cam.x = clamp(cam.x, b.l + hw, b.r - hw);
    if (b.t + hh > b.b - hh) cam.y = b.b - hh; else cam.y = clamp(cam.y, b.t + hh, b.b - hh);
  }
  function fitParams() {
    const s = Game.s, BW = s ? s.cols * CELL : 800, m = R.margins;
    const x0 = -WALL - 40, x1 = BW + WALL + 40, y0 = roofY() - 80 - (s && s.floors < s.maxFloors ? 30 : 0), y1 = 60;
    const aw = Math.max(100, W - m.left - m.right), ah = Math.max(100, H - m.top - m.bottom);
    const z = clampZoom(Math.min(aw / (x1 - x0), ah / (y1 - y0), 1.6));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    return { z, x: cx - ((m.left + W - m.right) / 2 - W / 2) / z, y: cy - ((m.top + H - m.bottom) / 2 - H / 2) / z };
  }

  R.fit = function () {
    const f = fitParams();
    R.cam.zoom = f.z; R.cam.x = f.x; R.cam.y = f.y; camTarget = null; lastFit = f.z;
    clampCam();
  };
  R.focus = function (x, y) { camTarget = { x, y }; };
  R.pan = function (dx, dy) {
    camTarget = null;
    R.cam.x -= dx / R.cam.zoom; R.cam.y -= dy / R.cam.zoom;
    clampCam();
  };
  R.screenToWorld = function (px, py) {
    const cam = R.cam;
    return { x: cam.x + (px - W / 2) / cam.zoom, y: cam.y + (py - H / 2) / cam.zoom };
  };
  R.worldToScreen = function (x, y) {
    const cam = R.cam;
    return { x: (x - cam.x) * cam.zoom + W / 2, y: (y - cam.y) * cam.zoom + H / 2 };
  };
  R.zoomAt = function (px, py, factor) {
    const before = R.screenToWorld(px, py);
    R.cam.zoom = clampZoom(R.cam.zoom * (factor || 1));
    const after = R.screenToWorld(px, py);
    R.cam.x += before.x - after.x; R.cam.y += before.y - after.y;
    if (camTarget) { camTarget.x += before.x - after.x; camTarget.y += before.y - after.y; }
    clampCam();
  };

  function updateCamera(dt) {
    const cam = R.cam;
    if (R.cinematic && Game.s) {
      const f = fitParams(), BW = World.BW();
      const z = clampZoom(Math.max(0.6, Math.min(1.5, f.z * 1.3)));
      const k = 1 - Math.exp(-dt * 0.6);
      cam.zoom += (z - cam.zoom) * k;
      const tx = BW / 2 + Math.sin(T * 0.045) * BW * 0.3;
      const ty = roofY() * 0.5 + 10 + Math.sin(T * 0.031 + 1) * 40;
      cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k;
      camTarget = null;
    } else if (camTarget) {
      const k = 1 - Math.exp(-dt * 6);
      cam.x += (camTarget.x - cam.x) * k; cam.y += (camTarget.y - cam.y) * k;
      if (Math.abs(camTarget.x - cam.x) < 0.5 && Math.abs(camTarget.y - cam.y) < 0.5) camTarget = null;
    }
    clampCam();
  }

  // ============================================================
  // INIT / RESIZE
  // ============================================================
  R.init = function (canvas) {
    cv = canvas; c = cv.getContext('2d', { alpha: false });
    R.resize();
    if (typeof window !== 'undefined') window.addEventListener('resize', () => R.resize());
    if (Game.s) R.fit();
  };
  R.resize = function () {
    if (!cv) return;
    // the backing store is capped at 1.5x: sharp enough on retina, and about half the pixels of 2x
    dpr = Math.min(R.maxDpr || 1.5, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const r = cv.getBoundingClientRect ? cv.getBoundingClientRect() : null;
    W = Math.max(1, Math.round((r && r.width) || cv.clientWidth || window.innerWidth));
    H = Math.max(1, Math.round((r && r.height) || cv.clientHeight || window.innerHeight));
    const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    if (cv.width !== bw) cv.width = bw;
    if (cv.height !== bh) cv.height = bh;
    Wd = bw; Hd = bh;
    clampCam();
  };
  R.clearCache = function () {
    _bd = null; _floorBg.clear(); _roof = null; _ghostTint.clear(); _clouds = null;
    _kc.clear(); _kcPx = 0; _pbase.clear(); _floorC.length = 0;
  };

  // ---------- transforms (the world maps to whole device pixels) ----------
  function setWorld() { c.setTransform(K, 0, 0, K, OX, OY); }
  function setAt(x, y, sx, sy) { c.setTransform(K * sx, 0, 0, K * sy, Math.round(x * K) + OX, Math.round(y * K) + OY); }
  function setScreen() { c.setTransform(dpr, 0, 0, dpr, 0, 0); }
  function setDev() { c.setTransform(1, 0, 0, 1, 0, 0); }

  // ---------- caches built at the device scale, blitted 1:1 ----------
  // entry: { cn, ex, ey, ew, eh, k }: a box in world units (relative to the anchor) rendered at k device px per unit
  const _kc = new Map();
  let _kcPx = 0, _miss = 0;
  function kget(key) { const e = _kc.get(key); if (e) e.used = _frame; return e; }
  function kmake(key, ex, ey, ew, eh, k, draw) {
    const old = _kc.get(key); if (old) _kcPx -= old.px;
    const cn = mk(ew * k, eh * k), g = cn.getContext('2d') || Gfx.noCtx();
    g.setTransform(k, 0, 0, k, -ex * k, -ey * k);
    g.lineJoin = 'round'; g.lineCap = 'round';
    draw(g);
    const e = { cn, ex, ey, ew, eh, k, used: _frame, px: cn.width * cn.height };
    _kc.set(key, e); _kcPx += e.px; _miss++;
    return e;
  }
  function sweepK() {
    if (_frame % 30) return;
    const old = _kcPx > 20e6 ? 12 : _kcPx > 9e6 ? 180 : 900;
    for (const [k, e] of _kc) if (_frame - e.used > old) { _kc.delete(k); _kcPx -= e.px; }
  }
  // shrink an entry's canvas to its visible pixels (fewer pixels to blend on every blit)
  function cropEntry(e) {
    const cn = e.cn, w = cn.width, h = cn.height;
    if (w < 4 || h < 4) return;
    const d = cn.getContext('2d').getImageData(0, 0, w, h).data;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) if (d[row + x * 4 + 3] > 2) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
    }
    if (x1 < 0) { x0 = y0 = 0; x1 = y1 = 0; }
    const nw = x1 - x0 + 1, nh = y1 - y0 + 1;
    if (nw * nh > w * h * 0.85) return;
    const nc = mk(nw, nh); nc.getContext('2d').drawImage(cn, -x0, -y0);
    _kcPx += nw * nh - e.px; e.px = nw * nh;
    e.cn = nc; e.ex += x0 / e.k; e.ey += y0 / e.k; e.ew = nw / e.k; e.eh = nh / e.k;
  }
  // draw an entry with its anchor at world (wx, wy); identity transform must be set
  function blit(e, wx, wy) {
    const X = Math.round((wx + e.ex) * K) + OX, Y = Math.round((wy + e.ey) * K) + OY;
    if (e.k === K) c.drawImage(e.cn, X, Y);
    else c.drawImage(e.cn, X, Y, e.ew * K, e.eh * K);
  }
  // the scale caches are built at: follows K once the zoom has settled
  function capK(max) { return Math.min(KC, max); }

  // ============================================================
  // SKY
  // ============================================================
  const _bandCols = []; let _bandKey = '';
  function drawSky() {
    setDev();
    const groundY = Math.round(OY + 0 * K);
    const hz = clamp(groundY, Hd * 0.35, Hd * 1.6);
    // gradient as solid bands (much cheaper than a full-screen gradient fill)
    const NB = 72;
    if (_bandKey !== L.key) {
      _bandKey = L.key; _bandCols.length = 0;
      for (let i = 0; i < NB; i++) _bandCols.push(mix(L.top, L.bot, Math.pow(i / (NB - 1), 1.15)));
    }
    const bh = hz / NB;
    const bottom = Math.min(Hd, groundY + 4 * K);
    for (let i = 0; i < NB; i++) {
      const y0 = Math.floor(i * bh); if (y0 > bottom) break;
      c.fillStyle = _bandCols[i]; c.fillRect(0, y0, Wd, Math.floor((i + 1) * bh) - y0 + 1);
    }
    if (hz < bottom) { c.fillStyle = L.bot; c.fillRect(0, Math.floor(hz), Wd, bottom - Math.floor(hz)); }
    const hzc = hz / dpr;
    setScreen();
    // stars
    const sa = clamp((L.night - 0.35) / 0.5, 0, 1) * (1 - L.over * 0.85);
    if (sa > 0.01) {
      if (!_stars) buildStars();
      c.fillStyle = '#ffffff';
      for (const st of _stars) {
        c.globalAlpha = sa * (0.55 + 0.45 * Math.sin(T * st[2] * 1.7 + st[3]));
        const x = (st[0] * W * 1.3 - R.cam.x * 0.02 * R.cam.zoom) % W;
        c.fillRect(x < 0 ? x + W : x, st[1] * hzc * 0.9, st[2], st[2]);
      }
      c.globalAlpha = 1;
    }
    // sun and moon on arcs (screen space, tied loosely to the horizon)
    const arcH = Math.min(hzc * 0.78, H * 0.8);
    const sunT = (L.h - 5.6) / (20.4 - 5.6);
    if (sunT > -0.05 && sunT < 1.05 && L.over < 1) {
      const x = W * (0.08 + 0.84 * sunT), y = hzc - Math.sin(clamp(sunT, 0, 1) * Math.PI) * arcH + 18;
      const low = 1 - Math.sin(clamp(sunT, 0, 1) * Math.PI);
      const col = mix('#fff4c2', '#ffb070', low), r = 22 + low * 6;
      c.fillStyle = Gfx.rad(c, x, y, r * 0.6, r * 3.2, [[0, al(col, 0.5)], [1, al(col, 0)]]);
      c.fillRect(x - r * 3.2, y - r * 3.2, r * 6.4, r * 6.4);
      c.beginPath(); c.arc(x, y, r, 0, TAU); c.fillStyle = col; c.fill();
      c.beginPath(); c.arc(x - r * 0.25, y - r * 0.25, r * 0.55, 0, TAU); c.fillStyle = al('#ffffff', 0.45); c.fill();
    }
    const mt = (L.h >= 12 ? L.h - 19.2 : L.h + 4.8) / 11;
    if (mt > -0.05 && mt < 1.05) {
      const x = W * (0.1 + 0.8 * mt), y = hzc - Math.sin(clamp(mt, 0, 1) * Math.PI) * arcH * 0.92 + 16, r = 17;
      const a = clamp(L.night * 1.4, 0, 1) * (1 - L.over * 0.6);
      if (a > 0.02) {
        c.globalAlpha = a;
        c.fillStyle = Gfx.rad(c, x, y, r, r * 3.4, [[0, al('#dfe7ff', 0.35)], [1, al('#dfe7ff', 0)]]);
        c.fillRect(x - r * 3.4, y - r * 3.4, r * 6.8, r * 6.8);
        c.beginPath(); c.arc(x, y, r, 0, TAU); c.fillStyle = '#f3f1e2'; c.fill();
        c.fillStyle = '#dcd8c2';
        c.beginPath(); c.arc(x - 5, y - 4, 4, 0, TAU); c.arc(x + 6, y + 5, 3, 0, TAU); c.arc(x + 2, y - 8, 2, 0, TAU); c.fill();
        c.globalAlpha = 1;
      }
    }
    // clouds (each one cached at its on-screen size)
    if (!_clouds) buildClouds();
    const cl = _clouds, period = 3000, zz = Math.pow(R.cam.zoom, 0.25);
    setDev();
    for (let i = 0; i < cl.list.length; i++) {
      const o = cl.list[i];
      if (o.rain && L.over < 0.5) continue;
      let x = (o.x + T * o.sp - R.cam.x * 0.08 * R.cam.zoom) % period;
      if (x < 0) x += period;
      x = x / period * (W + 900) - 300;
      if (x > W + 260) continue;
      const sp = cl.sprites[o.v], sc = o.s * zz * (L.over ? 1.25 : 1) * dpr;
      const key = 'cl|' + i + '|' + Math.round(sc * 50) + '|' + L.key;
      let e = kget(key);
      if (!e) {
        const cw = Math.ceil(sp.w * sc), ch = Math.ceil(sp.h * sc);
        e = kmake(key, 0, 0, cw, ch, 1, g => {
          g.drawImage(sp.base, 0, 0, cw, ch);
          g.globalCompositeOperation = 'source-atop';
          g.fillStyle = al(L.bot, 0.15 + L.over * 0.25); g.fillRect(0, 0, cw, ch);
          if (L.warmA > 0.005) { g.fillStyle = al(WARM, L.warmA * 1.5); g.fillRect(0, 0, cw, ch); }
          if (L.darkA > 0.005) { g.fillStyle = al(DARK, L.darkA * 0.9); g.fillRect(0, 0, cw, ch); }
        });
      }
      c.globalAlpha = L.over ? 0.96 : 0.92;
      c.drawImage(e.cn, Math.round(x * dpr), Math.round(o.y * hz * 0.9));
    }
    c.globalAlpha = 1;
  }

  // ============================================================
  // BACKDROP
  // ============================================================
  function drawBackdrop() {
    const s = Game.s, theme = (s && s.theme) || 'meadow';
    if (!_bd || _bd.theme !== theme) _bd = buildBackdrop(theme);
    const cam = R.cam, z = cam.zoom, zc = KC / dpr;
    const streetTop = Math.round(SW_TOP * K) + OY;
    let rebuilt = 0;
    setDev();
    const la = L.night > 0.05 ? clamp(L.night * 1.3, 0, 1) : 0;
    for (let i = 0; i < _bd.layers.length; i++) {
      const ly = _bd.layers[i], cfg = ly.cfg, p = cfg.p;
      const ls = Math.pow(z, 0.35 + 0.65 * p) * dpr;              // device px per strip unit now
      const lsc = Math.min(3, Math.pow(zc, 0.35 + 0.65 * p) * dpr);   // ... the cache is built at
      const twc = Math.round(PW * lsc), thc = Math.ceil((cfg.hh + BELOW) * lsc);
      const dkey = L.key + '|' + twc;
      if (ly.dkey !== dkey && (rebuilt === 0 || !ly.disp)) {
        // rescale + tint (+ lit windows at night) into a display canvas, at most one layer per frame
        if (!ly.disp || ly.disp.width !== twc || ly.disp.height !== thc) ly.disp = mk(twc, thc);
        const g = ly.disp.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, twc, thc);
        g.drawImage(ly.base, 0, 0, twc, thc);
        g.globalCompositeOperation = 'source-atop';
        const hz = cfg.haze * (1 + L.over * 0.8);
        g.fillStyle = al(L.bot, hz); g.fillRect(0, 0, twc, thc);
        if (L.warmA > 0.005) { g.fillStyle = al(WARM, L.warmA); g.fillRect(0, 0, twc, thc); }
        if (L.darkA > 0.005) { g.fillStyle = al(DARK, L.darkA); g.fillRect(0, 0, twc, thc); }
        g.globalCompositeOperation = 'source-over';
        if (la > 0.02) { g.globalAlpha = la; g.drawImage(ly.lights, 0, 0, twc, thc); g.globalAlpha = 1; }
        ly.dkey = dkey; ly.gcol = O(mix(cfg.ground, L.bot, hz));
        rebuilt++;
      }
      const refY = -150, pv = 0.25 + 0.6 * p;
      const baseY = Math.round(Hd / 2 + (0 - (cam.y * pv + refY * (1 - pv))) * K);   // device y of the strip base
      const exact = Math.abs(ls - lsc) < 1e-6;
      const tw = exact ? twc : PW * ls, th = (cfg.hh + BELOW) * ls;
      let x0 = Wd / 2 - cam.x * p * ls;
      x0 = Math.round(((x0 % tw) + tw) % tw - tw);
      const top = Math.round(baseY - cfg.hh * ls);
      if (top > streetTop) continue;
      for (let x = x0; x < Wd; x += tw) {
        if (exact) c.drawImage(ly.disp, Math.round(x), top);
        else c.drawImage(ly.disp, x, top, tw, th);
      }
      const fy = Math.round(baseY + BELOW * ls) - 1;
      if (fy < streetTop) { c.fillStyle = ly.gcol || O(cfg.ground); c.fillRect(0, fy, Wd, streetTop - fy + 1); }
      if (theme === 'harbor' && i === 1) harborLive(ly, x0, top, ls, tw, la);
    }
  }
  function harborLive(ly, x0, top, ls, tw, la) {
    // sailboats gliding on the sea of the middle layer (device px)
    const lh = ly.lighthouse;
    for (let k = 0; k < 3; k++) {
      const bx = ((k * 610 + T * (6 + k * 2)) % PW), by = -6 - k * 3;
      for (let x = x0; x < Wd; x += tw) {
        const sx = x + bx * ls, sy = top + (ly.cfg.hh + by + Math.sin(T * 1.3 + k) * 0.8) * ls;
        if (sx < -60 * ls || sx > Wd + 60 * ls) continue;
        c.setTransform(ls, 0, 0, ls, sx, sy); c.rotate(Math.sin(T * 1.1 + k * 2) * 0.04);
        c.beginPath(); c.moveTo(-16, -6); c.lineTo(16, -6); c.lineTo(11, 0); c.lineTo(-11, 0); c.closePath(); c.fillStyle = O(k === 1 ? '#e84855' : '#3d5a80'); c.fill();
        c.fillStyle = O('#6b5b4b'); c.fillRect(-1, -36, 1.6, 30);
        c.beginPath(); c.moveTo(1, -35); c.lineTo(14, -9); c.lineTo(1, -9); c.closePath(); c.fillStyle = O('#fff7e6'); c.fill();
        c.beginPath(); c.moveTo(-1.5, -30); c.lineTo(-12, -9); c.lineTo(-1.5, -9); c.closePath(); c.fillStyle = O(k === 2 ? '#ffd23f' : '#f2ead8'); c.fill();
      }
    }
    // the lighthouse beam sweeps at night
    if (lh && la > 0.05) {
      for (let x = x0; x < Wd; x += tw) {
        const sx = x + lh.x * ls, sy = top + (ly.cfg.hh + lh.y) * ls;
        if (sx < -400 * ls || sx > Wd + 400 * ls) continue;
        const sw = Math.cos(T * 0.7);            // the beam sweeps round: long when side-on, short when facing us
        c.setTransform(ls, 0, 0, ls, sx, sy); c.globalAlpha = la * 0.45;
        c.fillStyle = Gfx.lin(c, 0, 0, 170 * sw, 0, [[0, al('#fff3b0', 0.6)], [1, al('#fff3b0', 0)]]);
        c.beginPath(); c.moveTo(0, -2.5); c.lineTo(170 * sw, -12); c.lineTo(170 * sw, 12); c.lineTo(0, 2.5); c.fill();
        c.globalAlpha = 1;
      }
    }
    setDev();
  }

  // ============================================================
  // STREET
  // ============================================================
  const GROUND = {
    meadow: { verge: '#7cc46a', earth: '#9c7653', side: '#e6ddd0', seam: '#cfc3b3' },
    harbor: { verge: '#c9b99d', earth: null, side: '#e9e2d6', seam: '#d0c6b6' },
    desert: { verge: '#f0c98c', earth: '#d9a56b', side: '#efe0c8', seam: '#d8c4a4' },
    snow:   { verge: '#ffffff', earth: '#e4edf6', side: '#eef3f8', seam: '#d4dee9' },
    city:   { verge: '#b9b4ab', earth: '#8f8a84', side: '#dcd8d2', seam: '#c3bdb5' },
  };
  // apply the outdoor light to everything drawn so far in g (keeps transparency)
  function tintCtx(g) {
    if (L.warmA < 0.005 && L.darkA < 0.005) return;
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    if (L.warmA > 0.005) { g.fillStyle = al(WARM, L.warmA); g.fillRect(0, 0, g.canvas.width, g.canvas.height); }
    if (L.darkA > 0.005) { g.fillStyle = al(DARK, L.darkA); g.fillRect(0, 0, g.canvas.width, g.canvas.height); }
    g.restore();
  }
  function propEntry(kind, theme) {
    const k = capK(3), key = 'prop|' + kind + '|' + theme + '|' + L.key + '|' + k;
    return kget(key) || kmake(key, -56, -128, 112, 134, k, g => { drawProp(g, kind, theme); tintCtx(g); });
  }
  function drawProp(g, kind, theme) {
    if (kind === 'lamp') {
      Gfx.box(g, -4, -6, 8, 6, { fill: '#4a4458', r: 1, lw: 1.2 });
      Gfx.box(g, -1.8, -92, 3.6, 87, { fill: '#5b6078', lw: 1.1 });
      g.strokeStyle = INK; g.lineWidth = 3.4; g.beginPath(); g.moveTo(0, -90); g.quadraticCurveTo(0, -100, 12, -100); g.stroke();
      g.strokeStyle = '#5b6078'; g.lineWidth = 1.8; g.stroke();
      Gfx.poly(g, [6, -100, 22, -100, 19, -94, 9, -94], { fill: '#5b6078', lw: 1.2 });
      Gfx.box(g, 10, -94.5, 8, 2.5, { fill: '#fff3b0', r: 1, lw: 0.9 });
    } else if (kind === 'tree') {
      const col = theme === 'desert' ? '#6a9e4f' : theme === 'snow' ? '#2f5e4e' : theme === 'city' ? '#5a9e52' : '#4ea64c';
      if (theme === 'snow') { pine(g, 0, 0, 82, col, true); g.strokeStyle = al(INK, 0.6); }
      else if (theme === 'desert') {   // a palm
        g.strokeStyle = INK; g.lineWidth = 6; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(6, -40, 2, -78); g.stroke();
        g.strokeStyle = '#a7835a'; g.lineWidth = 4; g.stroke();
        for (let k = 0; k < 6; k++) {
          const a = -Math.PI / 2 + (k - 2.5) * 0.55;
          g.beginPath(); g.moveTo(2, -78); g.quadraticCurveTo(2 + Math.cos(a) * 22, -78 + Math.sin(a) * 22 - 6, 2 + Math.cos(a) * 34, -78 + Math.sin(a) * 30 + 10);
          g.strokeStyle = INK; g.lineWidth = 6; g.stroke(); g.strokeStyle = col; g.lineWidth = 4; g.stroke();
        }
      } else {
        Gfx.box(g, -3.5, -34, 7, 34, { fill: '#8a5a2b', lw: 1.2 });
        g.beginPath(); g.arc(0, -56, 24, 0, TAU); g.arc(-17, -40, 15, 0, TAU); g.arc(17, -42, 16, 0, TAU);
        g.fillStyle = col; g.fill(); g.strokeStyle = INK; g.lineWidth = 1.4; g.stroke();
        g.beginPath(); g.arc(0, -56, 24, 0, TAU); g.arc(-17, -40, 15, 0, TAU); g.arc(17, -42, 16, 0, TAU); g.fillStyle = col; g.fill();
        g.beginPath(); g.arc(-7, -64, 10, 0, TAU); g.arc(-20, -45, 6, 0, TAU); g.fillStyle = sd(col, 0.2); g.fill();
        if (theme === 'meadow') for (const q of [[8, -50], [-10, -52], [14, -38], [-2, -40]]) Gfx.circ(g, q[0], q[1], 2.3, { fill: '#ff6b6b', lw: 0.8 });
      }
    } else if (kind === 'bush') {
      const col = theme === 'desert' ? '#8fae5a' : theme === 'snow' ? '#ffffff' : '#5cb85c';
      g.beginPath(); g.arc(-10, -9, 10, 0, TAU); g.arc(4, -13, 12, 0, TAU); g.arc(15, -8, 8, 0, TAU); g.rect(-18, -8, 40, 8);
      g.fillStyle = col; g.fill(); g.strokeStyle = INK; g.lineWidth = 1.3; g.stroke();
      g.beginPath(); g.arc(-10, -9, 10, 0, TAU); g.arc(4, -13, 12, 0, TAU); g.arc(15, -8, 8, 0, TAU); g.rect(-18, -8, 40, 8); g.fillStyle = col; g.fill();
      g.beginPath(); g.arc(1, -18, 5, 0, TAU); g.fillStyle = sd(col, 0.25); g.fill();
      if (theme === 'snow') { g.fillStyle = '#dbe7f2'; g.fillRect(-18, -3, 40, 3); }
    } else if (kind === 'stop') {
      // bus stop shelter (origin = middle of the shelter)
      Gfx.box(g, -44, -66, 4, 66, { fill: '#5b6078', lw: 1.1 });
      Gfx.box(g, 40, -66, 4, 66, { fill: '#5b6078', lw: 1.1 });
      g.fillStyle = al('#cdeefa', 0.45); g.fillRect(-40, -60, 80, 46);
      g.strokeStyle = al('#ffffff', 0.6); g.lineWidth = 2; g.beginPath(); g.moveTo(-30, -24); g.lineTo(-18, -54); g.moveTo(4, -26); g.lineTo(12, -44); g.stroke();
      g.strokeStyle = INK; g.lineWidth = 1; g.strokeRect(-40, -60, 80, 46);
      Gfx.box(g, -50, -72, 100, 8, { fill: '#2ec4b6', r: 3, lw: 1.3 });
      g.fillStyle = al('#ffffff', 0.4); g.fillRect(-46, -71, 92, 2);
      Gfx.box(g, -30, -20, 60, 4, { fill: '#c98a4b', r: 1.5, lw: 1.1 });
      g.fillStyle = INK; g.fillRect(-26, -16, 2, 10); g.fillRect(24, -16, 2, 10);
      // poster
      Gfx.box(g, 14, -56, 20, 28, { fill: '#fff7e6', r: 1.5, lw: 1 });
      Gfx.box(g, 17, -52, 14, 10, { fill: '#ffd23f', r: 1, lw: 0.8 });
      Gfx.box(g, 17, -39, 14, 2, { fill: '#ff6b6b', stroke: null });
      Gfx.box(g, 17, -35, 10, 2, { fill: '#ff6b6b', stroke: null });
      // stop sign pole
      Gfx.box(g, 49, -84, 3, 84, { fill: '#8d99ae', lw: 1 });
      Gfx.circ(g, 50.5, -88, 10, { fill: '#2ec4b6', lw: 1.4 });
      Gfx.circ(g, 50.5, -88, 7, { fill: '#fff7e6', lw: 0.8 });
      g.fillStyle = '#2ec4b6'; Gfx.rrPath(g, 45.5, -92.5, 10, 7, 1.6); g.fill(); g.fillStyle = '#fff7e6'; g.fillRect(46.8, -91.2, 7.4, 2.6);
      g.fillStyle = INK; g.fillRect(47, -86, 2, 1.6); g.fillRect(52, -86, 2, 1.6);
    }
  }
  let _lamps = [];   // world x of lamp posts in view (for the night glow)
  function drawStreet() {
    const s = Game.s, theme = s.theme || 'meadow', G = GROUND[theme] || GROUND.meadow, BW = World.BW();
    setWorld();
    const l = view.l - 40, r = view.r + 40, bot = view.b + 40;
    // verge + earth below the road
    if (bot > ROAD1) {
      if (theme === 'harbor') {
        c.fillStyle = O('#bfb3a0'); c.fillRect(l, ROAD1, r - l, 16);
        c.fillStyle = O('#a59885'); for (let x = Math.floor(l / 24) * 24; x < r; x += 24) c.fillRect(x, ROAD1, 1.5, 16);
        c.fillStyle = O('#4f98c6'); c.fillRect(l, ROAD1 + 16, r - l, bot - ROAD1 - 16);
        c.strokeStyle = O('#8cc6e4'); c.lineWidth = 1.5; c.beginPath();
        for (let x = Math.floor(l / 70) * 70; x < r; x += 70) for (let k = 0; k < 4; k++) { const yy = ROAD1 + 30 + k * 26 + ((x / 70) % 2) * 8, ox = Math.sin(T * 0.8 + x + k) * 6; c.moveTo(x + ox, yy); c.lineTo(x + ox + 22, yy); }
        c.stroke();
      } else {
        c.fillStyle = O(G.verge); c.fillRect(l, ROAD1, r - l, 14);
        c.fillStyle = O(G.earth); c.fillRect(l, ROAD1 + 14, r - l, bot - ROAD1 - 14);
        // soil layers with pebbles
        c.fillStyle = O(sd(G.earth, -0.07)); c.fillRect(l, ROAD1 + 46, r - l, Math.max(0, bot - ROAD1 - 46));
        c.fillStyle = O(sd(G.earth, -0.14)); c.fillRect(l, ROAD1 + 120, r - l, Math.max(0, bot - ROAD1 - 120));
        c.fillStyle = O(sd(G.earth, 0.12));
        for (let x = Math.floor(l / 90) * 90; x < r; x += 90) {
          const h1 = ((x * 7919) >>> 0) % 37;
          c.beginPath();
          c.moveTo(x + 17 + h1, ROAD1 + 30); c.ellipse(x + 12 + h1, ROAD1 + 30, 5, 3, 0, 0, TAU);
          c.moveTo(x + 67 - h1 * 0.5, ROAD1 + 78); c.ellipse(x + 60 - h1 * 0.5, ROAD1 + 78, 7, 4, 0, 0, TAU);
          c.moveTo(x + 36 + h1, ROAD1 + 140); c.ellipse(x + 30 + h1, ROAD1 + 140, 6, 3.5, 0, 0, TAU); c.fill();
        }
        if (theme === 'meadow') {
          c.fillStyle = O('#66b257'); for (let x = Math.floor(l / 14) * 14; x < r; x += 14) c.fillRect(x, ROAD1 + 12, 6, 3);
          for (let x = Math.floor(l / 46) * 46; x < r; x += 46) { const h1 = ((x * 2654435761) >>> 0); c.fillStyle = O(['#ffd23f', '#ff7eb6', '#ffffff'][h1 % 3]); c.beginPath(); c.arc(x + (h1 % 30), ROAD1 + 6, 1.8, 0, TAU); c.fill(); }
        }
      }
    }
    // road
    c.fillStyle = O('#5a5568'); c.fillRect(l, ROAD0, r - l, ROAD1 - ROAD0);
    c.fillStyle = O('#4e4a5c'); c.fillRect(l, ROAD1 - 6, r - l, 6);
    c.fillStyle = O('#efe6d2');
    for (let x = Math.floor(l / 60) * 60; x < r; x += 60) c.fillRect(x, LANE_MID - 1.5, 30, 3);
    c.fillStyle = O('#6a6578'); c.fillRect(l, ROAD0 + 3, r - l, 1.5);
    // zebra crossings in front of both entrances, manhole covers
    c.fillStyle = O('#f4efe4');
    for (const zx of [-WALL - 70, BW + WALL + 22]) for (let k = 0; k < 6; k++) { const yy = ROAD0 + 6 + k * 12.2; c.beginPath(); c.moveTo(zx + 6, yy); c.lineTo(zx + 54, yy); c.lineTo(zx + 48, yy + 7); c.lineTo(zx, yy + 7); c.fill(); }
    c.fillStyle = O('#4a4657');
    for (let x = Math.floor(l / 420) * 420 + 200; x < r; x += 420) { c.beginPath(); c.ellipse(x, LANE_MID + 14, 14, 3.4, 0, 0, TAU); c.fill(); }
    if (L.weather === 'rain') {   // wet sheen
      c.fillStyle = al('#ffffff', 0.08 + 0.05 * L.day);
      for (let x = Math.floor(l / 130) * 130; x < r; x += 130) c.fillRect(x + 20, ROAD0 + 12 + ((x / 130) & 1) * 30, 60, 3);
    }
    // curb + sidewalk
    c.fillStyle = O('#b5aca2'); c.fillRect(l, CURB, r - l, ROAD0 - CURB);
    c.fillStyle = O('#8d857c'); c.fillRect(l, ROAD0 - 1.5, r - l, 1.5);
    c.fillStyle = O(G.side); c.fillRect(l, SW_TOP, r - l, CURB - SW_TOP);
    c.fillStyle = O(G.seam); for (let x = Math.floor(l / 26) * 26; x < r; x += 26) c.fillRect(x, SW_TOP + 2, 1.4, CURB - SW_TOP - 2);
    c.fillStyle = O('#ffffff'); c.globalAlpha = 0.35; c.fillRect(l, SW_TOP, r - l, 1.5); c.globalAlpha = 1;
    if (L.weather === 'snow' || theme === 'snow') { c.fillStyle = O('#ffffff'); c.fillRect(l, CURB - 3, r - l, 3); }
    // entrance mats
    c.fillStyle = O('#c84b4b'); c.fillRect(-WALL - 34, -1, 30, 3); c.fillRect(BW + WALL + 4, -1, 30, 3);

    // back row of street props: trees / bushes, lamps, bus stop (skip the building span)
    setDev();
    const step = 150;
    _lamps.length = 0;
    for (let i = Math.floor((l - 60) / step); i * step < r + 60; i++) {
      const x = i * step + 40;
      if (x > -WALL - 50 && x < BW + WALL + 50) continue;
      if (Math.abs(x - BUS_STOP_X) < 90) continue;
      const hsh = mulberry32(i * 7919 + 17)();
      if (i % 2 === 0) { blit(propEntry('lamp', theme), x, 2); _lamps.push(x); }
      else blit(propEntry(hsh < 0.6 ? 'tree' : 'bush', theme), x, 1);
    }
    blit(propEntry('stop', theme), BUS_STOP_X + 12, 1);

    // vehicles: far lane (driving left), then near lane (driving right) incl. the bus
    drawVehicles(-1);
    drawVehicles(1);
  }
  let _busDoor = 0;
  function drawVehicles(dir) {
    const yL = dir > 0 ? LANE_NEAR : LANE_FAR, k = capK(3);
    for (const o of cars) {
      if (o.dir !== dir || o.x < view.l - 60 || o.x > view.r + 60) continue;
      const fr = Math.floor((((o.t * 9) % (Math.PI / 2)) / (Math.PI / 2)) * 4) & 3;
      const key = 'car|' + lookId(o.look) + '|' + fr + '|' + dir + '|' + L.key + '|' + k;
      const e = kget(key) || kmake(key, -50, -46, 100, 50, k, g => {
        if (dir < 0) g.scale(-1, 1);
        Art.car(g, o.look, fr * (Math.PI / 8) / 9 - (o.look.seed || 0) / 9);
        tintCtx(g);
      });
      setDev(); blit(e, o.x, yL);
      if (L.night > 0.3) headlights(o.x, yL, dir, 42);
    }
    const b = Game.bus;
    if (dir > 0 && b) {
      _busDoor = approach(_busDoor, b.state === 'stopped' ? 1 : 0, 0.05);
      if (b.x > view.l - 120 && b.x < view.r + 120) {
        const dq = Math.round(_busDoor * 4), fr = Math.floor(((T * 7 % (Math.PI / 2)) / (Math.PI / 2)) * 4) & 3, moving = b.state !== 'stopped';
        const key = 'bus|' + dq + '|' + (moving ? fr : 9) + '|' + L.key + '|' + k;
        const e = kget(key) || kmake(key, -94, -78, 188, 84, k, g => { Art.bus(g, moving ? fr * (Math.PI / 8) / 7 : 0, dq / 4); tintCtx(g); });
        setDev(); blit(e, b.x, LANE_NEAR + 4);
        if (L.night > 0.3) headlights(b.x, LANE_NEAR + 4, 1, 86);
      }
    }
  }
  function headlights(x, y, dir, half) {
    setWorld();
    const a = clamp((L.night - 0.3) * 1.6, 0, 1);
    const hx = x + dir * half, hy = y - 15;
    c.globalCompositeOperation = 'lighter';
    c.fillStyle = Gfx.lin(c, hx, hy, hx + dir * 90, hy, [[0, al('#fff1b8', 0.4 * a)], [1, al('#fff1b8', 0)]]);
    c.beginPath(); c.moveTo(hx, hy - 3); c.lineTo(hx + dir * 90, hy - 14); c.lineTo(hx + dir * 90, hy + 18); c.lineTo(hx, hy + 3); c.fill();
    c.fillStyle = al('#ff4d4d', 0.5 * a); c.beginPath(); c.arc(x - dir * half, hy + 1, 4, 0, TAU); c.fill();
    c.globalCompositeOperation = 'source-over';
  }

  // ============================================================
  // BUILDING
  // ============================================================
  let _doorL = 0, _doorR = 0;
  const _floorC = [];            // per floor: { sig, e } composite of the corridor + every item's back layer
  const TYPE_IX = {}; Object.keys(ITEMS).forEach((k, i) => { TYPE_IX[k] = i + 1; });
  const _sig = [];
  function floorSigs(s) {
    _sig.length = s.floors;
    for (let f = 0; f < s.floors; f++) _sig[f] = (s.cols * 7919 + f * 31 + hashStr(s.theme)) | 0;
    for (const it of s.items) {
      const f = it.floor; if (f < 0 || f >= s.floors) continue;
      _sig[f] = (Math.imul(_sig[f], 31) + TYPE_IX[it.type] * 1009 + it.col * 37 + it.level * 7 + (it.flip ? 3 : 0) + (it.broken ? 5 : 0) + it.w * 101) | 0;
    }
  }
  function floorComposite(s, f, budget) {
    const k = capK(3), sig = _sig[f] + '|' + k;
    const fc = _floorC[f];
    if (fc && _kc.get('floor|' + f) !== fc.e) _floorC[f] = null;
    else if (fc && fc.sig === sig) { fc.e.used = _frame; return fc.e; }
    if (_floorC[f] && budget.n <= 0) return fc.e;   // rebuild later, show the old one meanwhile
    budget.n--;
    const BW = s.cols * CELL;
    const e = kmake('floor|' + f, -4, -FLOOR_H - 6, BW + 8, FLOOR_H + 8, k, g => {
      const fb = floorBg(s.cols, f === 0 ? 0 : f % 4, k);
      g.drawImage(fb.canvas, 0, -FLOOR_H, fb.w, fb.h);
      for (const it of s.items) {
        if (it.floor !== f || World.isFrontType(it.type)) continue;
        const ox = it.col * CELL;
        if (k > 2) { g.save(); g.translate(ox, 0); ShopArt.draw(g, it.type, { level: it.level, layer: 'back', flip: it.flip, broken: it.broken }); g.restore(); }
        else { const sb = ShopArt.sprite(it.type, it.level, 'back', it.flip, it.broken); g.drawImage(sb.canvas, ox + sb.x, sb.y, sb.w, sb.h); }
      }
    });
    _floorC[f] = { sig, e };
    return e;
  }
  const _noFront = new Set();
  function frontEntry(it) { return layerEntry(it, 'front'); }
  function layerEntry(it, layer) {
    const k = capK(3), key = layer + '|' + it.type + '|' + it.level + '|' + (it.flip ? 1 : 0) + '|' + (it.broken ? 1 : 0) + '|' + k;
    if (_noFront.has(key)) return null;
    let e = kget(key);
    if (!e) {
      const sf = ShopArt.sprite(it.type, it.level, layer, it.flip, it.broken);
      if (sf.empty) { _noFront.add(key); return null; }
      e = kmake(key, sf.x, sf.y, sf.w, sf.h, k, g => {
        if (k > 2) ShopArt.draw(g, it.type, { level: it.level, layer, flip: it.flip, broken: it.broken });
        else g.drawImage(sf.canvas, sf.x, sf.y, sf.w, sf.h);
      });
    }
    return e;
  }
  // stairs and escalators: drawn after the shops and the people inside them, so they stand in front
  function drawConns(s) {
    for (const it of s.items) {
      if (!World.isFrontType(it.type) || !itemVisible(it)) continue;
      const ox = it.col * CELL, oy = -it.floor * FLOOR_H;
      setDev();
      const eb = layerEntry(it, 'back'); if (eb) blit(eb, ox, oy);
      setAt(ox, oy, 1, 1);
      ShopArt.live(c, it, T);
      setDev();
      const ef = layerEntry(it, 'front'); if (ef) blit(ef, ox, oy);
    }
  }
  function itemVisible(it) {
    const ox = it.col * CELL, oy = -it.floor * FLOOR_H;
    return !(ox > view.r || ox + it.w * CELL < view.l || oy - FLOOR_H > view.b || oy < view.t);
  }
  function drawBuilding(s) {
    setWorld();
    // foundation under the building
    c.fillStyle = O('#8d8296'); c.fillRect(-WALL, 0, s.cols * CELL + 2 * WALL, 7);
    c.fillStyle = O('#a79cb0'); c.fillRect(-WALL, 0, s.cols * CELL + 2 * WALL, 2);
    floorSigs(s);
    const budget = { n: 2 };
    // plain wall under the floor images, so a missing image never leaves old frames smeared on screen
    {
      const fy0 = Math.max(view.t, -s.floors * FLOOR_H), fy1 = Math.min(view.b, 0);
      if (fy1 > fy0) { c.fillStyle = '#f3e9dc'; c.fillRect(0, fy0, s.cols * CELL, fy1 - fy0); }
    }
    setDev();
    for (let f = 0; f < s.floors; f++) {
      const y = -f * FLOOR_H;
      if (y < view.t - 10 || y - FLOOR_H > view.b + 10) continue;
      blit(floorComposite(s, f, budget), 0, y);
    }
    // per item: live overlay -> shopkeeper -> front layer
    for (const it of s.items) {
      if (!itemVisible(it) || World.isFrontType(it.type)) continue;
      const ox = it.col * CELL, oy = -it.floor * FLOOR_H;
      setAt(ox, oy, 1, 1);
      ShopArt.live(c, it, T);
      const d = ITEMS[it.type];
      if (typeof d.keeper === 'number' && it.keeperLook) figure(it.keeperLook, ox + d.keeper * it.w * CELL, oy, d.keeper <= 0.5 ? 1 : -1, 1, false, 0, false, 82, 0, null, null);
      if (it.type !== 'elevator') { const e = frontEntry(it); if (e) { setDev(); blit(e, ox, oy); } }
    }
  }
  function drawWalls(s) {
    const BW = s.cols * CELL, F = FACADE[s.theme] || FACADE.meadow, top = roofY();
    setWorld();
    const wallC = mix(F.wall, DARK, L.darkA * 0.45), trimC = mix(F.trim, DARK, L.darkA * 0.45);
    for (const side of [0, 1]) {
      const x = side ? BW : -WALL;
      c.fillStyle = wallC; c.fillRect(x, top, WALL, -top);
      c.fillStyle = sd(wallC, side ? -0.1 : 0.12); c.fillRect(side ? x + WALL - 3 : x, top, 3, -top);
      // bands at every slab
      for (let f = 1; f <= s.floors; f++) { c.fillStyle = trimC; c.fillRect(x - 1.5, -f * FLOOR_H, WALL + 3, SLAB); }
      // the entrance on the ground floor
      c.fillStyle = mix('#3a3346', DARK, L.darkA * 0.3); c.fillRect(x, -DOOR_H, WALL, DOOR_H);
      const open = side ? _doorR : _doorL;
      c.fillStyle = al('#cdeefa', 0.55 - open * 0.4); c.fillRect(x + 2, -DOOR_H + 4, WALL - 4, DOOR_H - 4);
      c.fillStyle = al('#ffffff', 0.5 - open * 0.35); c.fillRect(x + 4, -DOOR_H + 10, 2, DOOR_H - 24);
      c.strokeStyle = INK; c.lineWidth = 1.2; c.strokeRect(x + 2, -DOOR_H + 4, WALL - 4, DOOR_H - 4);
      c.strokeStyle = INK; c.lineWidth = 1.4; c.strokeRect(x, top, WALL, -top);
      // open / closed light
      const isOpen = Game.isOpen ? Game.isOpen() : true;
      c.fillStyle = isOpen || s.demo ? '#5cc46b' : '#ff6b6b';
      c.beginPath(); c.arc(x + WALL / 2, -DOOR_H - 5, 2.2, 0, TAU); c.fill(); c.lineWidth = 0.8; c.stroke();
      // awning over the entrance
      const ax0 = side ? x + WALL : x - 46, ax1 = side ? x + WALL + 46 : x;
      const ay = -DOOR_H - 14;
      const stripes = 6, sw = (ax1 - ax0) / stripes;
      for (let k = 0; k < stripes; k++) {
        c.fillStyle = O(F.awn[k & 1]);
        const xa = ax0 + k * sw;
        c.beginPath(); c.moveTo(xa, ay + (side ? k : stripes - k) * 1.2); c.lineTo(xa + sw, ay + (side ? k + 1 : stripes - k - 1) * 1.2); c.lineTo(xa + sw, ay + 16); c.lineTo(xa, ay + 16); c.closePath(); c.fill();
      }
      c.beginPath(); c.moveTo(ax0, ay + (side ? 0 : stripes * 1.2)); c.lineTo(ax1, ay + (side ? stripes * 1.2 : 0)); c.lineTo(ax1, ay + 16); c.lineTo(ax0, ay + 16); c.closePath();
      c.strokeStyle = INK; c.lineWidth = 1.3; c.stroke();
      c.fillStyle = O(F.awn[0]);
      for (let k = 0; k < stripes; k++) { c.beginPath(); c.arc(ax0 + k * sw + sw / 2, ay + 16, sw / 2, 0, Math.PI); c.fill(); c.stroke(); }
    }
    // floor numbers on the left wall
    for (let f = 0; f < s.floors; f++) {
      const y = -f * FLOOR_H - ROOM_H + 22;
      if (y < view.t - 20 || y > view.b + 20) continue;
      c.beginPath(); c.arc(-WALL / 2, y, 8.5, 0, TAU); c.fillStyle = '#fff7e6'; c.fill(); c.strokeStyle = INK; c.lineWidth = 1.4; c.stroke();
      Gfx.text(c, f === 0 ? 'G' : String(f), -WALL / 2, y + 0.5, { size: 10, weight: 700, fill: INK });
    }
  }
  function drawRoof(s) {
    const rc = roofCache(s, capK(3)), top = roofY(), BW = s.cols * CELL;
    setWorld();
    // next floor hint
    if (s.floors < s.maxFloors && !R.cinematic) {
      c.save();
      c.setLineDash([7, 6]); c.lineDashOffset = -T * 8;
      c.fillStyle = al('#ffffff', 0.08); c.fillRect(0, top - FLOOR_H, BW, FLOOR_H - 18);
      c.strokeStyle = al('#ffffff', 0.7); c.lineWidth = 1.6; c.strokeRect(0, top - FLOOR_H, BW, FLOOR_H - 18);
      c.restore();
    }
    setDev();
    { const X = Math.round(rc.x0 * K) + OX, Y = Math.round((top - rc.top) * K) + OY;
      if (rc.k === K) c.drawImage(rc.canvas, X, Y); else c.drawImage(rc.canvas, X, Y, rc.w * K, (rc.top + 4) * K); }
    setWorld();
    if (L.darkA > 0.02) {
      c.globalAlpha = L.darkA * 0.4; c.fillStyle = DARK;
      c.fillRect(-WALL - 4, top - 18, BW + 2 * WALL + 8, 18);
      c.globalAlpha = 1;
    }
    // sign bulbs + antenna light
    const sg = rc.sign, n = L.night;
    if (n > 0.2) {
      c.globalCompositeOperation = 'lighter';
      c.fillStyle = Gfx.rad(c, sg.x + sg.w / 2, top + sg.y + sg.h / 2, 0, sg.w * 0.7, [[0, al('#ff9a8a', 0.22 * n)], [1, al('#ff9a8a', 0)]]);
      c.fillRect(sg.x - sg.w * 0.2, top + sg.y - sg.w * 0.5, sg.w * 1.4, sg.w * 1.1);
      c.globalCompositeOperation = 'source-over';
    }
    c.fillStyle = '#fff3b0';
    const ph = Math.floor(T * 4);
    for (let bx = sg.x + 10, k = 0; bx < sg.x + sg.w - 6; bx += 12, k++) {
      if ((k + ph) % 3 !== 0) continue;
      c.globalAlpha = 0.5 + 0.5 * n;
      c.beginPath(); c.arc(bx, top + sg.y - 0.5, 2, 0, TAU); c.arc(bx, top + sg.y + sg.h + 0.5, 2, 0, TAU); c.fill();
    }
    c.globalAlpha = 1;
    if (Math.sin(T * 3) > 0.2) { c.fillStyle = '#ff4d4d'; c.beginPath(); c.arc(rc.ax, top - 80, 2.4, 0, TAU); c.fill(); if (n > 0.2) { c.fillStyle = al('#ff4d4d', 0.25 * n); c.beginPath(); c.arc(rc.ax, top - 80, 8, 0, TAU); c.fill(); } }
    if (L.weather === 'snow' && s.theme !== 'snow') { c.fillStyle = '#ffffff'; Gfx.rrPath(c, -WALL - 4, top - 21, BW + 2 * WALL + 8, 5, 2.5); c.fill(); }
  }

  // ---------- people (sprite cache) ----------
  // Art.person is rich but costly, so every figure is drawn once into a small canvas at the device
  // scale per (look, direction, size, walk frame, idle/action time frame, sit, action, mood bucket,
  // bags, carry) and blitted 1:1 afterwards. Unused sprites are dropped after a few seconds.
  const pose = { phase: 0, moving: false, sit: false, mood: 70, bags: 0, carry: null, action: null, t: 0 };
  const PB = { x: -28, y: -68, w: 56, h: 76 };          // sprite box in nominal person units (symmetric in x)
  const ACTS = { eat: 1, drink: 2, browse: 3, play: 4, sing: 5, style: 6, watch: 7, cheer: 8, work: 9 };
  const CARRY = { swag: 1, broom: 2, wrench: 3 };
  const MOOD_T = [16, 34, 40, 66, 80, 88], MOOD_V = [8, 25, 37, 53, 73, 84, 94];
  const _lookIds = new WeakMap(), _pbase = new Map();
  let _lookN = 1;
  R.personCache = true;
  R.cacheInfo = () => ({ entries: _kc.size, px: _kcPx, miss: _miss });
  function lookId(look) { let id = _lookIds.get(look); if (!id) { id = _lookN++; _lookIds.set(look, id); } return id; }
  function walkPeriod(kind) { return TAU / (kind === 'mascot' ? 1.5 : 1.18 / Math.pow((VISITOR_TYPES[kind] && VISITOR_TYPES[kind].scale) || 1, 0.7)); }
  function noBlink(t, seed) {
    for (let i = 0; i < 4; i++) { const q = t + seed * 0.37; if ((q % 3.6) < 0.16 || (q % 3.4) < 0.17) t += 0.21; else break; }
    return t;
  }
  function figure(look, x, y, dir, sc, moving, phase, sit, mood, bags, carry, action) {
    if (mood === undefined || mood === null) mood = 70;
    moving = !!moving && !sit;
    const k = KC;
    if (!look || !R.personCache || k > 6.5) {
      pose.phase = phase || 0; pose.moving = moving; pose.sit = !!sit; pose.mood = mood;
      pose.bags = bags || 0; pose.carry = carry || null; pose.action = action || null; pose.t = T;
      setAt(x, y, sc * dir, sc);
      Art.person(c, look, pose);
      return;
    }
    const id = lookId(look);
    let walkF = 8;
    if (moving) { const P = walkPeriod(look.kind); walkF = Math.round((((phase % P) + P) % P) / P * 8) % 8; }
    const act = action ? (ACTS[action] || 0) : 0;
    let tF = 0;
    if (act) tF = Math.floor(T * 5 + id * 0.7) % 8;
    else if (!moving) tF = Math.floor(T * 0.9 + id * 0.37) % 2;
    let mb = 0; while (mb < MOOD_T.length && mood >= MOOD_T[mb]) mb++;
    const nb = clamp(bags | 0, 0, 3), ca = carry ? (CARRY[carry] || 0) : 0;
    const base = ((((((((id * 2 + (dir < 0 ? 1 : 0)) * 9 + walkF) * 12 + tF) * 2 + (sit ? 1 : 0)) * 10 + act) * 7 + mb) * 4 + nb) * 4 + ca) * 128 + Math.round(sc * 100);
    const key = base * 64 + Math.round(k * 8);
    let e = _kc.get(key);
    if (!e && _miss > 10 && walkF < 8) {   // busy frame: borrow a neighbouring walk frame that is already cached
      const kq = Math.round(k * 8);
      for (let d = 1; d < 8 && !e; d++) {
        const wf = (walkF + (d & 1 ? (d + 1) >> 1 : -(d >> 1)) + 8) % 8;
        e = _kc.get((base + (wf - walkF) * 3440640) * 64 + kq);
      }
    }
    if (!e && _miss > 24) {          // too many new sprites this frame: reuse one at another scale, or draw directly
      const old = _pbase.get(base);
      if (old && _kc.get(old.key) === old.e) e = old.e;
      else {
        pose.phase = phase || 0; pose.moving = moving; pose.sit = !!sit; pose.mood = mood;
        pose.bags = nb; pose.carry = carry || null; pose.action = action || null; pose.t = T;
        setAt(x, y, sc * dir, sc); Art.person(c, look, pose);
        return;
      }
    }
    if (!e) {
      e = kmake(key, PB.x * sc, PB.y * sc, PB.w * sc, PB.h * sc, k, g => {
        g.scale(sc * dir, sc);
        const seed = look.seed || 0;
        pose.phase = walkF < 8 ? walkF / 8 * walkPeriod(look.kind) : 0; pose.moving = moving; pose.sit = !!sit;
        pose.mood = MOOD_V[mb]; pose.bags = nb; pose.carry = carry || null; pose.action = action || null;
        pose.t = act ? tF / 5 : moving ? noBlink(1.3, seed) : noBlink(tF * 1.43, seed);
        Art.person(g, look, pose);
      });
      cropEntry(e);
      if (R.missLog) { const m = (walkF < 8 ? 'walk' : act ? 'act' + act : sit ? 'sit' : 'idle') + (look.kind === 'keeper' ? '-keeper' : '') + '|k' + k.toFixed(2); R.missLog[m] = (R.missLog[m] || 0) + 1; if (walkF < 8 && R.missList && R.missList.length < 40) R.missList.push([id, dir, walkF, mb, nb, ca, Math.round(sc * 100), sit ? 1 : 0, act].join(',')); }
      _pbase.set(base, { key, e });
    }
    e.used = _frame;
    setDev(); blit(e, x, y);
  }
  function drawPerson(a, x, y, sc) {
    figure(a.look, x, y, a.dir < 0 ? -1 : 1, sc, a.moving, a.phase, a.sit, a.mood, a.bags, a.carry, a.action);
  }

  const _inside = [], _corr = [], _riders = new Set();
  function visible(a, pad) {
    return a.x > view.l - pad && a.x < view.r + pad && a.y > view.t - pad && a.y < view.b + 80;
  }
  function drawPeople(s) {
    // elevator cars with their riders, then the landing portals in front of them
    _riders.clear();
    for (const sh of Game.shafts) {
      const car = sh.car; if (!car) continue;
      for (const a of car.riders) _riders.add(a);
      if (sh.x > view.r || sh.x + 72 < view.l || car.y - 100 > view.b || car.y < view.t) continue;
      setAt(sh.x, car.y, 1, 1);
      ShopArt.elevatorCar(c, { doors: car.doors, t: T, layer: 'back' });
      for (const a of car.riders) if (!a.hidden) drawPerson(a, a.x, a.y, a.scale || 1);
      setAt(sh.x, car.y, 1, 1);
      ShopArt.elevatorCar(c, { doors: car.doors, t: T, layer: 'front' });
    }
    setDev();
    for (const it of s.items) if (it.type === 'elevator' && itemVisible(it)) { const e = frontEntry(it); if (e) blit(e, it.col * CELL, -it.floor * FLOOR_H); }

    _inside.length = 0; _corr.length = 0;
    const lists = [Game.visitors, Game.staff];
    for (const arr of lists) for (const a of arr) {
      if (a.hidden || a.gone || _riders.has(a) || !visible(a, 60)) continue;
      if (a.depth === 1) _inside.push(a); else _corr.push(a);
    }
    for (const a of _inside) drawPerson(a, a.x, a.y - 3, (a.scale || 1) * 0.94);
    drawConns(s);
    // litter
    const lk = capK(3);
    setDev();
    for (const l of Game.litter) {
      const y = -l.floor * FLOOR_H;
      if (l.x < view.l - 20 || l.x > view.r + 20 || y < view.t || y > view.b + 20) continue;
      const kind = (l.kind | 0) & 3, key = 'litter|' + kind + '|' + lk;
      blit(kget(key) || kmake(key, -14, -14, 28, 18, lk, g => Art.litter(g, kind)), l.x, y - 1);
    }
    _corr.sort((a, b) => a.x - b.x);
    for (const a of _corr) drawPerson(a, a.x, a.y, a.scale || 1);
    // entrance doors react to people nearby
    let nl = false, nr = false;
    const BW = World.BW();
    for (const a of _corr) if (a.floor === 0 && a.y > -5) { if (Math.abs(a.x) < 34) nl = true; if (Math.abs(a.x - BW) < 34) nr = true; }
    _doorL = approach(_doorL, nl ? 1 : 0, 0.08); _doorR = approach(_doorR, nr ? 1 : 0, 0.08);
  }
  function drawBubbles() {
    if (R.cam.zoom < 0.5) return;
    const k = capK(3);
    setDev();
    const lists = [Game.visitors, Game.staff];
    for (const arr of lists) for (const a of arr) {
      if (!a.bubble || a.hidden || !visible(a, 40)) continue;
      const sc = (a.scale || 1) * (a.depth === 1 ? 0.94 : 1);
      const al2 = clamp(a.bubble.t / 0.35, 0, 1), icon = a.bubble.icon;
      const key = 'bub|' + icon + '|' + k;
      const e = kget(key) || kmake(key, -17, -40, 34, 42, k, g => Art.bubble(g, 0, 0, icon, 1));
      c.globalAlpha = al2;
      blit(e, a.x + 5 * (a.dir < 0 ? -1 : 1), a.y - (a.depth === 1 ? 3 : 0) - 47 * sc);
      c.globalAlpha = 1;
    }
  }
  function drawFx() {
    setWorld();
    const zs = 1 / Math.sqrt(R.cam.zoom);
    for (const f of Game.fx) {
      if (f.x < view.l - 40 || f.x > view.r + 40 || f.y < view.t - 40 || f.y > view.b + 40) continue;
      const p = clamp(f.t / (f.life || 1), 0, 1), fade = p > 0.7 ? 1 - (p - 0.7) / 0.3 : 1, pop = Math.min(1, f.t / 0.12);
      c.globalAlpha = fade;
      switch (f.kind) {
        case 'money': case 'text': {
          const size = (f.kind === 'money' ? 12 : 10.5) * zs * (0.6 + 0.4 * easeOut(pop));
          Gfx.text(c, f.text, f.x, f.y, { size, weight: 700, fill: f.color || '#ffe066', stroke: INK, lw: 3 * zs });
          break;
        }
        case 'coin': {
          const y = f.y - easeOut(p) * 20, sx = Math.abs(Math.cos(f.t * 9)) * 0.85 + 0.15;
          c.save(); c.translate(f.x, y); c.scale(sx, 1); Art.icon(c, 'coin', 0, 0, 13); c.restore();
          break;
        }
        case 'heart': Art.icon(c, 'heart', f.x + Math.sin(f.t * 6) * 2.5, f.y, 11 * (0.6 + 0.4 * pop)); break;
        case 'star': {
          c.save(); c.translate(f.x, f.y); c.rotate(Math.sin(f.t * 5) * 0.25); const k = 0.5 + 0.7 * easeOut(pop) - 0.2 * p; c.scale(k, k);
          Art.icon(c, 'star', 0, 0, 18); c.restore(); break;
        }
        case 'spark': {
          c.strokeStyle = '#ffd23f'; c.lineWidth = 1.6; c.lineCap = 'round'; c.beginPath();
          for (let k = 0; k < 7; k++) { const a = k * TAU / 7 + 0.3, r0 = 3 + p * 10, r1 = r0 + 5 * (1 - p); c.moveTo(f.x + Math.cos(a) * r0, f.y + Math.sin(a) * r0); c.lineTo(f.x + Math.cos(a) * r1, f.y + Math.sin(a) * r1); }
          c.stroke(); break;
        }
        case 'smoke': {
          c.fillStyle = '#7a6f86';
          for (let k = 0; k < 3; k++) { const q = p + k * 0.12; c.globalAlpha = fade * 0.4 * (1 - k * 0.25); c.beginPath(); c.arc(f.x + Math.sin(f.t * 2 + k * 2) * 4, f.y - k * 6, 4 + q * 9, 0, TAU); c.fill(); }
          break;
        }
        case 'puff': {
          c.fillStyle = '#fff7e6'; c.strokeStyle = al(INK, 0.5); c.lineWidth = 1;
          for (let k = 0; k < 6; k++) { const a = k * TAU / 6, r = 4 + easeOut(p) * 14; c.beginPath(); c.arc(f.x + Math.cos(a) * r, f.y + Math.sin(a) * r * 0.6, 4.5 * (1 - p) + 1, 0, TAU); c.fill(); c.stroke(); }
          break;
        }
        default: Art.icon(c, f.kind, f.x, f.y, 12);
      }
      c.globalAlpha = 1;
    }
  }

  // ============================================================
  // OVERLAYS
  // ============================================================
  const _ghostTint = new Map();
  function ghostSprite(type, flip, ok) {
    const key = type + '|' + (flip ? 1 : 0) + '|' + (ok ? 1 : 0);
    let g = _ghostTint.get(key);
    if (g) return g;
    const s = ShopArt.sprite(type, 1, 'all', flip, false);
    const cn = mk(s.canvas.width, s.canvas.height), x = cn.getContext('2d');
    x.drawImage(s.canvas, 0, 0);
    x.globalCompositeOperation = 'source-atop';
    x.fillStyle = ok ? 'rgba(80,220,140,0.42)' : 'rgba(255,80,90,0.55)'; x.fillRect(0, 0, cn.width, cn.height);
    g = { canvas: cn, x: s.x, y: s.y, w: s.w, h: s.h };
    _ghostTint.set(key, g);
    return g;
  }
  function radiusBand(floor, cx, r, col) {
    const y = -floor * FLOOR_H, BW = World.BW();
    const x0 = Math.max(0, cx - r), x1 = Math.min(BW, cx + r);
    c.fillStyle = Gfx.lin(c, 0, y - ROOM_H, 0, y, [[0, al(col, 0)], [1, al(col, 0.22)]]);
    c.fillRect(x0, y - ROOM_H * 0.7, x1 - x0, ROOM_H * 0.7);
    c.save(); c.setLineDash([5, 4]); c.strokeStyle = al(col, 0.9); c.lineWidth = 1.6;
    c.beginPath(); c.moveTo(x0, y - 2); c.lineTo(x1, y - 2);
    if (cx - r >= 0) { c.moveTo(x0, y); c.lineTo(x0, y - ROOM_H * 0.7); }
    if (cx + r <= BW) { c.moveTo(x1, y); c.lineTo(x1, y - ROOM_H * 0.7); }
    c.stroke(); c.restore();
  }
  function drawGhost() {
    const gh = R.ghost;
    if (!gh || !ITEMS[gh.type] || R.cinematic) return;
    const d = ITEMS[gh.type], res = World.canPlace(gh.type, gh.floor, gh.col, !!gh.flip), ok = res && res.ok;
    const ox = gh.col * CELL, oy = -gh.floor * FLOOR_H, w = d.w * CELL;
    setWorld();
    // radius hints
    if (d.bin) {
      for (const it of Game.s.items) if (ITEMS[it.type].bin && it.floor === gh.floor) radiusBand(it.floor, World.itemCX(it), TUNE.BIN_RADIUS, '#8d99ae');
      radiusBand(gh.floor, ox + w / 2, TUNE.BIN_RADIUS, ok ? '#2ec4b6' : '#ff6b6b');
    } else if (d.appeal && d.cat === 'decor') radiusBand(gh.floor, ox + w / 2, 130, ok ? '#ffd23f' : '#ff6b6b');
    // footprint
    const top = d.cat === 'transport' ? FLOOR_H : ROOM_H;
    c.fillStyle = ok ? 'rgba(46,196,182,0.16)' : 'rgba(255,107,107,0.2)';
    c.fillRect(ox, oy - top, w, top);
    const gs = ghostSprite(gh.type, !!gh.flip, ok);
    c.globalAlpha = 0.5 + 0.12 * Math.sin(T * 5);
    c.drawImage(gs.canvas, ox + gs.x, oy + gs.y, gs.w, gs.h);
    c.globalAlpha = 1;
    c.save(); c.setLineDash([6, 4]); c.lineDashOffset = -T * 14;
    c.strokeStyle = ok ? '#2ec4b6' : '#ff6b6b'; c.lineWidth = 2.2;
    c.strokeRect(ox + 1, oy - top + 1, w - 2, top - 2);
    c.restore();
    if (!ok && res && res.reason) {
      const zs = 1 / Math.sqrt(R.cam.zoom);
      c.font = '700 ' + (11 * zs) + 'px ' + FONT;
      const tw = c.measureText(res.reason).width + 14 * zs, ty = oy - top - 12 * zs;
      Gfx.box(c, ox + w / 2 - tw / 2, ty - 8 * zs, tw, 16 * zs, { fill: '#ff6b6b', r: 8 * zs, lw: 1.6 * zs });
      Gfx.text(c, res.reason, ox + w / 2, ty + 0.5 * zs, { size: 11 * zs, weight: 700, fill: '#fff7e6' });
    }
  }
  function drawSelection() {
    const sel = R.selected;
    if (!sel || !sel.ref || R.cinematic) return;
    setWorld();
    const pulse = 0.5 + 0.5 * Math.sin(T * 5);
    if (sel.kind === 'item') {
      const it = sel.ref;
      if (Game.s.items.indexOf(it) < 0) return;
      const ox = it.col * CELL, oy = -it.floor * FLOOR_H, w = it.w * CELL, top = ITEMS[it.type].cat === 'transport' ? FLOOR_H : ROOM_H;
      Gfx.box(c, ox - 2, oy - top - 2, w + 4, top + 4, { fill: null, stroke: INK, lw: 5, r: 6 });
      Gfx.box(c, ox - 2, oy - top - 2, w + 4, top + 4, { fill: null, stroke: mix('#ffd23f', '#fff7e6', pulse * 0.6), lw: 2.6, r: 6 });
    } else if (sel.kind === 'visitor' || sel.kind === 'staff') {
      const a = sel.ref;
      if (a.gone || a.hidden) return;
      const sc = (a.scale || 1) * (a.depth === 1 ? 0.94 : 1), y = a.y - (a.depth === 1 ? 3 : 0);
      c.beginPath(); c.ellipse(a.x, y, 12 * sc + 2, 3.6, 0, 0, TAU);
      c.strokeStyle = INK; c.lineWidth = 4; c.stroke(); c.strokeStyle = '#ffd23f'; c.lineWidth = 2.2; c.stroke();
      const ty = y - 50 * sc - 6 - pulse * 4;
      Gfx.poly(c, [a.x - 6, ty - 8, a.x + 6, ty - 8, a.x, ty], { fill: '#ffd23f', lw: 1.6 });
    } else if (sel.kind === 'litter') {
      const l = sel.ref, y = -l.floor * FLOOR_H;
      c.beginPath(); c.arc(l.x, y - 3, 10 + pulse * 2, 0, TAU); c.strokeStyle = '#ffd23f'; c.lineWidth = 2; c.stroke();
    }
  }
  function drawMarkers(s) {
    if (R.cinematic) return;
    setWorld();
    const zs = Math.max(1, 0.9 / Math.sqrt(R.cam.zoom));
    for (const it of s.items) {
      if (!it.broken) continue;
      const ox = it.col * CELL, oy = -it.floor * FLOOR_H, w = it.w * CELL;
      if (ox > view.r || ox + w < view.l) continue;
      const bob = Math.sin(T * 4 + it.id) * 2.5, x = ox + w / 2, y = oy - ROOM_H - 6 + bob;
      c.save(); c.translate(x, y); c.scale(zs, zs);
      Gfx.poly(c, [0, -14, 13, 8, -13, 8], { fill: '#ffd23f', lw: 1.8 });
      Gfx.text(c, '!', 0, 1.5, { size: 13, weight: 700, fill: INK });
      c.restore();
    }
    for (const v of Game.visitors) {
      if (!v.fleeing || v.hidden || v.gone || !visible(v, 30)) continue;
      const sc = v.scale || 1, p = 0.5 + 0.5 * Math.sin(T * 8);
      c.beginPath(); c.ellipse(v.x, v.y, 14 + p * 4, 4 + p, 0, 0, TAU);
      c.strokeStyle = al('#ff3b4a', 0.9); c.lineWidth = 2.4; c.stroke();
      c.save(); c.translate(v.x, v.y - 52 * sc - 8 - p * 3); c.scale(zs, zs);
      Gfx.circ(c, 0, 0, 9, { fill: '#ff4d5a', lw: 1.8 });
      Gfx.text(c, '!', 0, 1, { size: 13, weight: 700, fill: '#fff7e6' });
      c.restore();
    }
  }

  // ============================================================
  // WEATHER, NIGHT GLOW
  // ============================================================
  let _drops = null;
  function drawWeather(s) {
    const w = L.weather;
    if (w !== 'rain' && w !== 'snow') return;
    if (!_drops) { const r = mulberry32(99); _drops = []; for (let k = 0; k < 260; k++) _drops.push([r(), r(), 0.6 + r() * 0.8, r() * TAU]); }
    setScreen();
    // keep particles out of the cutaway interior
    const a = R.worldToScreen(-WALL, roofY() - 18), b = R.worldToScreen(World.BW() + WALL, 0);
    c.save();
    c.beginPath(); c.rect(0, 0, W, H); c.rect(a.x, a.y, b.x - a.x, b.y - a.y); c.clip('evenodd');
    const zf = Math.sqrt(R.cam.zoom);
    if (w === 'rain') {
      c.strokeStyle = al('#d8e6f5', 0.55); c.lineWidth = 1.2; c.beginPath();
      for (const d of _drops) {
        const x = ((d[0] * W + T * 60 * d[2] - R.cam.x * R.cam.zoom * 0.5) % W + W) % W;
        const y = ((d[1] * H + T * 620 * d[2]) % (H + 40)) - 20, len = 14 * d[2] * zf;
        c.moveTo(x, y); c.lineTo(x - len * 0.18, y + len);
      }
      c.stroke();
    } else {
      c.fillStyle = al('#ffffff', 0.9); c.beginPath();
      for (const d of _drops) {
        const fall = T * 34 * d[2];
        const x = ((d[0] * W + Math.sin(T * 0.9 + d[3]) * 14 + T * 10 - R.cam.x * R.cam.zoom * 0.5) % W + W) % W;
        const y = ((d[1] * H + fall) % (H + 20)) - 10, r = 1.2 + d[2] * 1.4 * zf;
        c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU);
      }
      c.fill();
    }
    c.restore();
  }
  function drawGlow(s) {
    const n = L.night;
    if (n < 0.08) return;
    setWorld();
    const BW = s.cols * CELL;
    c.globalCompositeOperation = 'lighter';
    // lamp posts
    for (const x of _lamps) {
      const lx = x + 14, ly = -95;
      c.fillStyle = Gfx.rad(c, lx, ly, 0, 30, [[0, al('#fff1b8', 0.55 * n)], [1, al('#fff1b8', 0)]]);
      c.fillRect(lx - 30, ly - 30, 60, 60);
      c.fillStyle = Gfx.lin(c, 0, ly, 0, 8, [[0, al('#ffdf8a', 0.18 * n)], [1, al('#ffdf8a', 0.05 * n)]]);
      c.beginPath(); c.moveTo(lx - 4, ly); c.lineTo(lx + 4, ly); c.lineTo(lx + 38, 10); c.lineTo(lx - 38, 10); c.fill();
    }
    // the mall spills warm light onto the sidewalk
    for (const ex of [-WALL, BW + WALL]) {
      c.fillStyle = Gfx.rad(c, ex, -30, 0, 120, [[0, al('#ffcf86', 0.3 * n)], [1, al('#ffcf86', 0)]]);
      c.fillRect(ex - 120, -150, 240, 170);
    }
    c.globalCompositeOperation = 'source-over';
  }

  // ============================================================
  // PICK
  // ============================================================
  function hitPerson(a, x, y, pad) {
    if (a.hidden || a.gone) return Infinity;
    const sc = (a.scale || 1) * (a.depth === 1 ? 0.94 : 1), fy = a.y - (a.depth === 1 ? 3 : 0);
    const hw = 10 * sc + pad, top = fy - 47 * sc - pad;
    if (x < a.x - hw || x > a.x + hw || y < top || y > fy + 4 + pad) return Infinity;
    return Math.abs(x - a.x);
  }
  R.pick = function (px, py) {
    const w = R.screenToWorld(px, py), s = Game.s;
    let floor = World.floorAt(w.y);
    if (w.y > 0 && w.y < 16) floor = 0;
    const col = World.colAt(w.x);
    if (!s) return { kind: 'none', ref: null, floor, col };
    const pad = 3 / Math.min(1, R.cam.zoom);
    let best = null, bd = Infinity;
    for (const v of Game.visitors) if (v.fleeing) { const d = hitPerson(v, w.x, w.y, pad + 6); if (d < bd) { bd = d; best = v; } }
    if (best) return { kind: 'visitor', ref: best, floor: best.floor, col: World.colAt(best.x) };
    for (const l of Game.litter) {
      const ly = -l.floor * FLOOR_H;
      const d = Math.abs(w.x - l.x);
      if (d < 11 + pad && w.y > ly - 16 - pad && w.y < ly + 6 + pad && d < bd) { bd = d; best = l; }
    }
    if (best) return { kind: 'litter', ref: best, floor: best.floor, col: World.colAt(best.x) };
    for (const a of Game.staff) { const d = hitPerson(a, w.x, w.y, pad); if (d < bd) { bd = d; best = a; } }
    if (best) return { kind: 'staff', ref: best, floor: best.floor, col: World.colAt(best.x) };
    for (const v of Game.visitors) { const d = hitPerson(v, w.x, w.y, pad); if (d < bd) { bd = d; best = v; } }
    if (best) return { kind: 'visitor', ref: best, floor: best.floor, col: World.colAt(best.x) };
    if (floor >= 0 && floor < s.floors && col >= 0 && col < s.cols) {
      const back = World.backAt(floor, col), fr = World.frontAt(floor, col);
      let it = back || fr;
      if (back && fr) {   // pick the stairs when the click lands near their slope
        const e = ShopArt.escEnds(fr), lx = w.x - fr.col * CELL, ly = w.y + floor * FLOOR_H;
        const dx = e.x1 - e.x0, dy = e.y1 - e.y0, t = clamp(((lx - e.x0) * dx + (ly - e.y0) * dy) / (dx * dx + dy * dy), 0, 1);
        if (Math.hypot(lx - (e.x0 + t * dx), ly - (e.y0 + t * dy)) < 24) it = fr;
      }
      if (it) return { kind: 'item', ref: it, floor, col };
      return { kind: 'cell', ref: null, floor, col };
    }
    return { kind: 'none', ref: null, floor, col };
  };

  // ============================================================
  // FRAME
  // ============================================================
  R.draw = function (dt) {
    if (!c) return;
    if (Gfx.lost) {   // the browser wiped or refused a cached canvas: rebuild everything
      Gfx.lost = false;
      R.clearCache();
      try { ShopArt.clearCache(); } catch (e) { /* ignore */ }
    }
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    dt = clamp(+dt || 0, 0, 0.25);
    T += dt;
    L = computeLight(); R.light = L;
    updateCamera(dt);
    K = dpr * R.cam.zoom;
    _frame++; _miss = 0;
    if (Math.abs(K - KC) > 1e-9) { _kcT += dt; if (_kcT > 0.22 || _frame < 3) { KC = K; _kcT = 0; } } else _kcT = 0;
    OX = Math.round(Wd / 2 - R.cam.x * K); OY = Math.round(Hd / 2 - R.cam.y * K);
    sweepK();
    const hw = W / 2 / R.cam.zoom, hh = H / 2 / R.cam.zoom;
    view.l = R.cam.x - hw - 10; view.r = R.cam.x + hw + 10; view.t = R.cam.y - hh - 10; view.b = R.cam.y + hh + 10;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.imageSmoothingEnabled = true;
    const pf = R.profile ? (R.prof || (R.prof = {})) : null;
    let tp = pf ? performance.now() : 0;
    const lap = pf ? (name => { if (R.profile === 'flush') c.getImageData(0, 0, 1, 1); const n = performance.now(); pf[name] = (pf[name] || 0) + n - tp; tp = n; }) : null;
    const s = Game.s;
    // the building interior is opaque: keep sky and backdrop out of it
    let clipped = false;
    if (s) {
      const bx0 = Math.max(0, Math.round(-WALL * K) + OX), bx1 = Math.min(Wd, Math.round((s.cols * CELL + WALL) * K) + OX);
      const by0 = Math.max(0, Math.round((roofY() + 2) * K) + OY), by1 = Math.min(Hd, Math.round(-2 * K) + OY);
      if (bx1 > bx0 && by1 > by0) {
        setDev(); c.save(); clipped = true;
        c.beginPath(); c.rect(0, 0, Wd, by0); c.rect(0, by0, bx0, Hd - by0); c.rect(bx1, by0, Wd - bx1, Hd - by0); c.rect(bx0, by1, bx1 - bx0, Hd - by1);
        c.clip();
      }
    }
    drawSky(); if (pf) lap('sky');
    if (s) {
      drawBackdrop(); if (pf) lap('backdrop');
      if (clipped) { c.restore(); clipped = false; }
      tickCars(dt * (R.cinematic ? 1 : clamp(Game.speed || 0, 0, 1.5)));
      drawStreet(); if (pf) lap('street');
      drawBuilding(s); if (pf) lap('building');
      drawWalls(s);
      drawRoof(s); if (pf) lap('wallsroof');
      drawPeople(s); if (pf) lap('people');
      drawBubbles();
      drawFx(); if (pf) lap('bubblesfx');
      drawGhost();
      drawSelection();
      drawMarkers(s); if (pf) lap('overlays');
      drawWeather(s);
      drawGlow(s); if (pf) lap('weatherglow');
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
    const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    const st = R.stats;
    st.ms = ms; st.frames++;
    st.avg = st.frames < 2 ? ms : st.avg * 0.95 + ms * 0.05;
  };

  return R;
})();
