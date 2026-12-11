'use strict';
// ============================================================
// shopart.js — ShopArt: the art of every buildable item, drawn in code.
//
//   ShopArt.draw(c, type, o)            o: { level=1, layer='all'|'back'|'front', flip=false, broken=false, t=0 }
//                                       origin = the item's floor-left corner, y up is negative.
//                                       layer 'all' = back + live overlay at time t + front (a complete picture);
//                                       'back' / 'front' draw only the static art of that layer.
//   ShopArt.sprite(type, level, layer, flip, broken)
//                                       cached 2x canvas of the STATIC art -> { canvas, x, y, w, h }
//                                       use: c.drawImage(s.canvas, s.x, s.y, s.w, s.h) in item space
//   ShopArt.live(c, item, t)            cheap animated overlay, drawn on top of the back layer (item space)
//   ShopArt.elevatorCar(c, o)           o: { doors 0..1, t, layer='all'|'back'|'front' }; car floor-left at (0,0)
//   ShopArt.thumb(type, pxW, pxH)       cached PNG data URL (2x) for build-menu cards
//   ShopArt.escEnds(item)               { x0, y0, x1, y1 } landing feet of stairs / escalators (honours item.flip)
//   ShopArt.clearCache()                drop all cached sprites / thumbnails (call after web fonts load)
//
// Extras: ShopArt.spots(type, level) (customer x positions the art was laid out for, same formula as
// World.spotX), ShopArt.bounds(type) ({x, y, w, h} of the art in item space), ShopArt.CAR (car metrics).
//
// Things a renderer should know:
//   * Rooms (food / shop / fun / restroom) fill x 0..w*CELL, y -ROOM_H..0. Machines and decor are
//     free-standing with a transparent background (the corridor wall shows behind them).
//   * Stairs, escalators AND elevator sections reach up to y = -FLOOR_H: stairs / escalators draw the
//     opening in the slab at their top end, elevator sections draw the shaft through the slab so that
//     stacked sections tile into one continuous shaft. Draw slabs first, then items.
//   * `flip` only mirrors stairs and escalators. Every other item ignores it (the sim's customer spots
//     and keeper positions are not mirrored either).
//   * The shopkeeper stands at ITEMS[type].keeper * width with the feet on y = 0; the service counter
//     in the `front` layer is CH = 21 px tall. Seats are drawn at the customer spots for the item's level.
//   * A broken item shows its "OUT OF ORDER" tag through live() as well, so it is visible even when
//     the renderer blits the normal (non-broken) sprite.
// ============================================================

const ShopArt = (() => {
  const SS = 2;                  // sprite resolution: device px per world px
  const PAD = 3;                 // transparent margin around sprites (outline bleed)
  const RH = ROOM_H, FH = FLOOR_H, TOP = -ROOM_H;
  const FL = 6;                  // visible depth of the floor strip
  const CH = 21;                 // service counter height
  const CORN = 4;                // cornice thickness
  const SIGN_Y = TOP + CORN + 1.5, SIGN_H = 14.5;

  const sd = Gfx.shade, mix = Gfx.mix, al = Gfx.alpha;
  const CREAM = '#fff7e6', WHITE = '#ffffff', NIGHT = '#2b2230';
  const GOLD = '#edbd4a', GOLD_L = '#ffe58a', GOLD_D = '#b98a2e';
  const WOOD = '#c4976a', WOOD_L = '#e3c093', WOOD_D = '#8f6239';
  const STEEL = '#b8c4d0', STEEL_L = '#e3eaf0', STEEL_D = '#7f8c9b';
  const GLASS = '#cdeefa', LAMP = '#fff3b0';
  const POP = ['#e84855', '#ff8c42', '#ffd23f', '#5cc46b', '#2ec4b6', '#3d8bd9', '#9d4edd', '#ff7eb6'];
  const SOFT = ['#f6b8a8', '#fbd38d', '#fdf0a6', '#b9e4b0', '#a8e0dc', '#b3cdf2', '#d3bdf0', '#f9c0d9'];
  const BOOKS = ['#c0392b', '#e67e22', '#f2c14e', '#3fa34d', '#2a9d8f', '#3d6fb4', '#7b4fa6', '#d1495b', '#8d6e4a', '#f4f1ea', '#22577a', '#b5838d'];

  // ---------- primitives (positional args, cheap to type) ----------
  function paint(c, fill, lw, stroke) {
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (lw !== 0) {
      c.strokeStyle = stroke || INK; c.lineWidth = lw || 1.3;
      c.lineJoin = 'round'; c.lineCap = 'round'; c.stroke();
    }
  }
  function rc(c, x, y, w, h, fill) { c.fillStyle = fill; c.fillRect(x, y, w, h); }
  function bx(c, x, y, w, h, fill, r, lw, stroke) { Gfx.rrPath(c, x, y, w, h, r || 0); paint(c, fill, lw, stroke); }
  function ci(c, x, y, r, fill, lw, stroke) { c.beginPath(); c.arc(x, y, r, 0, TAU); paint(c, fill, lw, stroke); }
  function el(c, x, y, rx, ry, fill, lw, stroke, rot) { c.beginPath(); c.ellipse(x, y, rx, ry, rot || 0, 0, TAU); paint(c, fill, lw, stroke); }
  function pg(c, pts, fill, lw, stroke) {
    c.beginPath(); c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    c.closePath(); paint(c, fill, lw, stroke);
  }
  function ln(c, pts, col, lw) {
    c.beginPath(); c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    c.strokeStyle = col || INK; c.lineWidth = lw || 1.2; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke();
  }
  // half disc: flat side at y, bulging up (dir -1) or down (dir 1)
  function dome(c, x, y, rx, ry, dir, fill, lw, stroke) {
    c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI, dir < 0); c.closePath(); paint(c, fill, lw, stroke);
  }
  function tx(c, s, x, y, size, fill, weight, align) {
    c.font = (weight || 700) + ' ' + size + 'px ' + FONT;
    c.textAlign = align || 'center'; c.textBaseline = 'middle';
    c.fillStyle = fill || WHITE; c.fillText(s, x, y);
  }
  function glow(c, x, y, r, col, a) {
    c.fillStyle = Gfx.rad(c, x, y, 0, r, [[0, al(col, a)], [0.5, al(col, a * 0.4)], [1, al(col, 0)]]);
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }
  function star(c, x, y, R, fill, lw, n, inner) {
    n = n || 5; const r = R * (inner || 0.46);
    c.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const a = -Math.PI / 2 + i * Math.PI / n, q = i % 2 ? r : R;
      if (i) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath(); paint(c, fill, lw === undefined ? 1 : lw);
  }
  function sparkle(c, x, y, r, col) {           // 4-point twinkle, no outline
    const q = r * 0.26;
    c.beginPath();
    c.moveTo(x, y - r); c.lineTo(x + q, y - q); c.lineTo(x + r, y); c.lineTo(x + q, y + q);
    c.lineTo(x, y + r); c.lineTo(x - q, y + q); c.lineTo(x - r, y); c.lineTo(x - q, y - q);
    c.closePath(); c.fillStyle = col || WHITE; c.fill();
  }
  function lum(hex) { const v = Gfx.rgb(hex); return (0.299 * v[0] + 0.587 * v[1] + 0.114 * v[2]) / 255; }
  function shine(c, x, y, w, h, a) {            // two diagonal glass streaks inside a rect
    c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip();
    c.fillStyle = al(WHITE, a || 0.35);
    const s = Math.min(w, h);
    pg(c, [x + w * 0.18, y + h, x + w * 0.18 + s * 0.22, y + h, x + w * 0.18 + s * 0.22 + h * 0.5, y, x + w * 0.18 + h * 0.5, y], al(WHITE, a || 0.35), 0);
    pg(c, [x + w * 0.18 + s * 0.34, y + h, x + w * 0.18 + s * 0.42, y + h, x + w * 0.18 + s * 0.42 + h * 0.5, y, x + w * 0.18 + s * 0.34 + h * 0.5, y], al(WHITE, (a || 0.35) * 0.7), 0);
    c.restore();
  }

  // ---------- customer spots (must mirror World.spotX) ----------
  function capOf(type, level) {
    const d = ITEMS[type];
    if (!d || !d.cap) return 0;
    return Math.max(1, Math.round(d.cap * (1 + 0.4 * ((level || 1) - 1))));
  }
  const _spots = new Map();
  function spots(type, level) {
    const key = type + '|' + level;
    let s = _spots.get(key);
    if (s) return s;
    const d = ITEMS[type] || {}, W = (d.w || 1) * CELL, cap = capOf(type, level);
    s = [];
    if (cap) {
      if (d.hide) {
        const doors = d.w <= 3 ? [0.3, 0.7] : [0.44, 0.56];
        s = [W * doors[0], W * doors[1]];
      } else {
        let a = 9, b = W - 9;
        if (typeof d.keeper === 'number') {
          const k = d.keeper * W;
          if (d.keeper < 0.36) a = Math.min(k + 20, W * 0.5);
          else if (d.keeper > 0.64) b = Math.max(k - 20, W * 0.5);
        }
        if (cap === 1) s = [(a + b) / 2];
        else for (let i = 0; i < cap; i++) s.push(a + (b - a) * (i + 0.5) / cap);
      }
    }
    _spots.set(key, s);
    return s;
  }

  // ============================================================
  // ROOM FRAME
  // ============================================================
  // wall patterns: (c, W) => void, drawn clipped to the wall
  const PAT = {
    stripes: (col, step, w) => (c, W) => { c.fillStyle = col; for (let x = step / 2; x < W; x += step) c.fillRect(x - w / 2, TOP, w, RH); },
    hstripes: (col, step, w, y0) => (c, W) => { c.fillStyle = col; for (let y = TOP + (y0 || step / 2); y < 0; y += step) c.fillRect(0, y, W, w); },
    dots: (col, step, r) => (c, W) => {
      c.fillStyle = col; let row = 0;
      for (let y = TOP + step * 0.6; y < 0; y += step * 0.86, row++) {
        for (let x = row % 2 ? step : step / 2; x < W; x += step) { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); }
      }
    },
    confetti: (cols, n, seed) => (c, W) => {
      const R = mulberry32(seed || 7);
      for (let i = 0; i < n * W / 72; i++) {
        const x = R() * W, y = TOP + 8 + R() * (RH - 44), k = R();
        c.fillStyle = cols[i % cols.length];
        if (k < 0.4) { c.beginPath(); c.arc(x, y, 1.6 + R() * 1.4, 0, TAU); c.fill(); }
        else if (k < 0.7) star(c, x, y, 2.6 + R() * 1.6, cols[i % cols.length], 0);
        else { c.save(); c.translate(x, y); c.rotate(R() * 3); c.fillRect(-2.5, -0.9, 5, 1.8); c.restore(); }
      }
    },
    tiles: (col, step, lw) => (c, W) => {
      c.strokeStyle = col; c.lineWidth = lw || 1; c.beginPath();
      for (let x = step; x < W; x += step) { c.moveTo(x, TOP); c.lineTo(x, 0); }
      for (let y = -FL - step; y > TOP; y -= step) { c.moveTo(0, y); c.lineTo(W, y); }
      c.stroke();
    },
    bricks: (col, bw, bh) => (c, W) => {
      c.strokeStyle = col; c.lineWidth = 0.9; c.beginPath(); let row = 0;
      for (let y = TOP + bh; y < 0; y += bh, row++) {
        c.moveTo(0, y); c.lineTo(W, y);
        for (let x = row % 2 ? bw / 2 : bw; x < W; x += bw) { c.moveTo(x, y - bh); c.lineTo(x, y); }
      }
      c.stroke();
    },
    lattice: (col, step, lw) => (c, W) => {
      c.strokeStyle = col; c.lineWidth = lw || 0.9; c.beginPath();
      for (let x = -RH; x < W + RH; x += step) { c.moveTo(x, 0); c.lineTo(x + RH, TOP); c.moveTo(x, TOP); c.lineTo(x + RH, 0); }
      c.stroke();
    },
    planks: (col, step) => (c, W) => {
      c.strokeStyle = col; c.lineWidth = 0.9; c.beginPath();
      for (let x = step; x < W; x += step) { c.moveTo(x, TOP); c.lineTo(x, 0); }
      c.stroke();
    },
    frames: (col, pw, y0, y1) => (c, W) => {       // moulding rectangles on an upper wall
      const n = Math.max(1, Math.round((W - 8) / pw)), w = (W - 8) / n;
      c.strokeStyle = col; c.lineWidth = 1;
      for (let i = 0; i < n; i++) { Gfx.rrPath(c, 4 + i * w + 3, y0, w - 6, y1 - y0, 2); c.stroke(); }
    },
    peaks: (col, col2) => (c, W) => {              // mountain range silhouette
      const R = mulberry32(11);
      for (let k = 0; k < 2; k++) {
        c.fillStyle = k ? col2 : col; c.beginPath(); c.moveTo(0, -26);
        let x = -10;
        while (x < W + 20) { const w = 26 + R() * 22, h = (k ? 20 : 34) + R() * 16; c.lineTo(x + w / 2, -30 - h); c.lineTo(x + w, -30 - R() * 6); x += w; }
        c.lineTo(W, -26); c.closePath(); c.fill();
      }
    },
    circuit: (col, seed) => (c, W) => {
      const R = mulberry32(seed || 3);
      c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 1;
      for (let i = 0; i < W / 14; i++) {
        let x = 6 + R() * (W - 12), y = TOP + 10 + R() * 60;
        c.beginPath(); c.moveTo(x, y);
        for (let k = 0; k < 3; k++) { if (k % 2) y += (R() < 0.5 ? -1 : 1) * (6 + R() * 10); else x += (R() < 0.5 ? -1 : 1) * (8 + R() * 14); c.lineTo(x, y); }
        c.stroke(); c.beginPath(); c.arc(x, y, 1.5, 0, TAU); c.fill();
      }
    },
    neon: (cols, seed) => (c, W) => {              // loose glowing doodles for dark walls
      const R = mulberry32(seed || 5);
      c.lineWidth = 1.2; c.lineCap = 'round'; c.lineJoin = 'round';
      for (let i = 0; i < W / 16; i++) {
        const x = 8 + R() * (W - 16), y = TOP + 12 + R() * 64, k = R(), s = 3 + R() * 3;
        c.strokeStyle = cols[i % cols.length]; c.beginPath();
        if (k < 0.34) { c.moveTo(x - s, y + s * 0.8); c.lineTo(x, y - s * 0.8); c.lineTo(x + s, y + s * 0.8); c.closePath(); }
        else if (k < 0.67) { c.moveTo(x - s * 1.5, y); c.lineTo(x - s * 0.5, y - s); c.lineTo(x + s * 0.5, y + s); c.lineTo(x + s * 1.5, y); }
        else c.arc(x, y, s * 0.8, 0, TAU);
        c.stroke();
      }
    },
    slices: (col, col2) => (c, W) => {             // big citrus wheels
      const R = mulberry32(21);
      for (let i = 0; i < W / 30; i++) {
        const x = 8 + R() * (W - 16), y = TOP + 16 + R() * 50, r = 7 + R() * 5;
        c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
        c.strokeStyle = col2; c.lineWidth = 1; c.beginPath();
        for (let k = 0; k < 4; k++) { const a = k * Math.PI / 4 + i; c.moveTo(x - Math.cos(a) * r * 0.8, y - Math.sin(a) * r * 0.8); c.lineTo(x + Math.cos(a) * r * 0.8, y + Math.sin(a) * r * 0.8); }
        c.stroke();
      }
    },
    chevron: (col, step) => (c, W) => {
      c.strokeStyle = col; c.lineWidth = 1; c.lineJoin = 'miter'; c.beginPath();
      for (let y = TOP + 6; y < -20; y += step) {
        c.moveTo(0, y);
        for (let x = 0; x < W + 8; x += 8) c.lineTo(x + 4, y + ((x / 8) % 2 ? 4 : -4) * 0 + ((Math.round(x / 8) % 2) ? 3 : -3));
      }
      c.stroke();
    },
    waves: (col, step) => (c, W) => {
      c.strokeStyle = col; c.lineWidth = 1.1; c.beginPath();
      for (let y = TOP + 10; y < -24; y += step) {
        c.moveTo(0, y);
        for (let x = 0; x < W; x += 12) c.quadraticCurveTo(x + 3, y - 3, x + 6, y), c.quadraticCurveTo(x + 9, y + 3, x + 12, y);
      }
      c.stroke();
    },
    starsky: (col, seed) => (c, W) => {
      const R = mulberry32(seed || 9);
      for (let i = 0; i < W / 7; i++) {
        const x = 5 + R() * (W - 10), y = TOP + 8 + R() * 70, r = 1 + R() * 1.8;
        if (R() < 0.35) sparkle(c, x, y, r + 1.4, col); else { c.fillStyle = col; c.beginPath(); c.arc(x, y, r * 0.55, 0, TAU); c.fill(); }
      }
    },
  };

  function wainscot(c, W, col, h, kind, rail, col2) {
    const y = -h, hh = h - FL;
    rc(c, 0, y, W, hh, col);
    const dk = sd(col, -0.16), lt = sd(col, 0.16);
    if (kind === 'panel') {
      const n = Math.max(1, Math.round(W / 18)), w = W / n;
      c.strokeStyle = dk; c.lineWidth = 1;
      for (let i = 0; i < n; i++) { Gfx.rrPath(c, i * w + 2.5, y + 3, w - 5, hh - 6, 1.5); c.stroke(); }
      c.strokeStyle = lt; c.lineWidth = 0.7;
      for (let i = 0; i < n; i++) { c.beginPath(); c.moveTo(i * w + 3.2, y + hh - 3.6); c.lineTo(i * w + w - 3.2, y + hh - 3.6); c.stroke(); }
    } else if (kind === 'bead') {
      c.strokeStyle = dk; c.lineWidth = 0.8; c.beginPath();
      for (let x = 4; x < W; x += 5.5) { c.moveTo(x, y + 1); c.lineTo(x, -FL); }
      c.stroke();
    } else if (kind === 'check') {
      const s = hh / 3;
      for (let r = 0; r < 3; r++) for (let i = 0; i * s < W; i++) if ((i + r) % 2) rc(c, i * s, y + r * s, Math.min(s, W - i * s), s, col2 || WHITE);
    } else if (kind === 'tile') {
      c.strokeStyle = col2 || lt; c.lineWidth = 0.9; c.beginPath();
      for (let x = 8; x < W; x += 8) { c.moveTo(x, y); c.lineTo(x, -FL); }
      for (let yy = y + 8; yy < -FL; yy += 8) { c.moveTo(0, yy); c.lineTo(W, yy); }
      c.stroke();
    } else if (kind === 'stripe') {
      rc(c, 0, y + hh * 0.36, W, hh * 0.24, col2 || lt);
    } else if (kind === 'picket') {
      for (let x = 3; x < W - 3; x += 6) { pg(c, [x, -FL, x, y + 3, x + 2.2, y, x + 4.4, y + 3, x + 4.4, -FL], col2 || WHITE, 0.8, al(INK, 0.5)); }
    }
    if (kind !== 'picket') {
      rc(c, 0, y - 2.5, W, 2.5, rail || lt);
      ln(c, [0, y - 2.5, W, y - 2.5], INK, 1);
      ln(c, [0, y, W, y], al(INK, 0.5), 0.8);
    }
  }
  function floorStrip(c, W, col, kind, col2) {
    rc(c, 0, -FL, W, FL, col);
    const dk = sd(col, -0.14);
    if (kind === 'wood') {
      c.strokeStyle = dk; c.lineWidth = 0.8; c.beginPath();
      c.moveTo(0, -FL / 2); c.lineTo(W, -FL / 2);
      for (let x = 7, i = 0; x < W; x += 13, i++) { const a = i % 2 ? -FL : -FL / 2; c.moveTo(x, a); c.lineTo(x, a + FL / 2); }
      c.stroke();
    } else if (kind === 'tile') {
      c.strokeStyle = dk; c.lineWidth = 0.8; c.beginPath();
      for (let x = 6; x < W; x += 12) { c.moveTo(x, -FL); c.lineTo(x - 2, 0); }
      c.stroke();
    } else if (kind === 'check') {
      const s = FL / 2;
      for (let r = 0; r < 2; r++) for (let i = 0; i * s * 2 < W; i++) if ((i + r) % 2) rc(c, i * s * 2, -FL + r * s, Math.min(s * 2, W - i * s * 2), s, col2 || WHITE);
    } else if (kind === 'foam') {
      const cols = col2 || SOFT;
      for (let i = 0; i * 9 < W; i++) rc(c, i * 9, -FL, Math.min(9, W - i * 9), FL, cols[(i * 3) % cols.length]);
    } else if (kind === 'speck') {
      const R = mulberry32(W);
      for (let i = 0; i < W / 2.5; i++) rc(c, R() * W, -FL + 0.8 + R() * (FL - 2), 1.3, 1, (col2 || POP)[i % (col2 || POP).length]);
    } else if (kind === 'turf') {
      rc(c, 0, -FL + 2.2, W, 1.2, al(WHITE, 0.75));
    }
    rc(c, 0, -FL, W, 1.1, al(WHITE, 0.22));
    ln(c, [0, -FL, W, -FL], INK, 1.1);
    rc(c, 0, -1.3, W, 1.3, al(INK, 0.2));
  }
  function posts(c, W, col) {
    rc(c, 0, TOP, 2.5, RH, col); rc(c, W - 2.5, TOP, 2.5, RH, col);
    rc(c, 0, TOP, 1, RH, al(WHITE, 0.18)); rc(c, W - 2.5, TOP, 1, RH, al(WHITE, 0.18));
    ln(c, [2.5, TOP, 2.5, 0], INK, 1); ln(c, [W - 2.5, TOP, W - 2.5, 0], INK, 1);
    ln(c, [0.4, TOP, 0.4, 0], al(INK, 0.55), 0.8); ln(c, [W - 0.4, TOP, W - 0.4, 0], al(INK, 0.55), 0.8);
  }
  function cornice(c, W, col, gold) {
    rc(c, 0, TOP, W, CORN, gold ? GOLD : col);
    rc(c, 0, TOP, W, 1.3, gold ? GOLD_L : al(WHITE, 0.2));
    if (gold) { c.fillStyle = GOLD_D; for (let x = 6; x < W - 3; x += 7) c.fillRect(x, TOP + 2, 2.4, 1.2); }
    ln(c, [0, TOP + CORN, W, TOP + CORN], INK, 1.1);
  }
  // The shell of a room. o: { wall, pattern, wain, wainH, wainKind, wain2, rail, floor, floorKind, floor2, trim }
  function room(c, W, o, gold) {
    rc(c, 0, TOP, W, RH, o.wall);
    c.save(); c.beginPath(); c.rect(0, TOP, W, RH - FL); c.clip();
    if (o.pattern) o.pattern(c, W);
    c.fillStyle = Gfx.lin(c, 0, TOP, 0, TOP + 32, [[0, al(INK, 0.16)], [1, al(INK, 0)]]);
    c.fillRect(0, TOP, W, 32);
    c.restore();
    if (o.wain) wainscot(c, W, o.wain, o.wainH || 28, o.wainKind, gold ? GOLD : o.rail, o.wain2);
    floorStrip(c, W, o.floor || WOOD, o.floorKind, o.floor2);
  }

  // ---------- hanging things: lamps, bunting, the sign ----------
  // y = how far the bottom of the shade hangs below the cornice
  function lamp(c, x, drop, kind, col) {
    const y0 = TOP + CORN, y = y0 + drop;
    col = col || '#f25f5c';
    if (kind !== 'spot') ln(c, [x, y0, x, y - 6], INK, 1);
    if (kind === 'cone') {
      glow(c, x, y + 2, 17, LAMP, 0.55);
      dome(c, x, y - 0.5, 2.6, 2.6, 1, LAMP, 0.9);
      pg(c, [x - 2.2, y - 7.5, x + 2.2, y - 7.5, x + 6.8, y, x - 6.8, y], col, 1.2);
      ln(c, [x - 3.6, y - 3.6, x - 1.6, y - 6.6], al(WHITE, 0.5), 1);
    } else if (kind === 'dome') {
      glow(c, x, y + 2, 17, LAMP, 0.55);
      dome(c, x, y - 0.5, 2.4, 2.4, 1, LAMP, 0.9);
      dome(c, x, y, 6.5, 6.5, -1, col, 1.2);
      ln(c, [x - 4, y - 2.4, x - 2.2, y - 4.6], al(WHITE, 0.5), 1);
    } else if (kind === 'globe') {
      glow(c, x, y - 4, 16, LAMP, 0.6);
      ci(c, x, y - 4.2, 4.4, '#fff8dc', 1.1);
      bx(c, x - 1.8, y - 10, 3.6, 2.4, col, 0.8, 0.9);
    } else if (kind === 'lantern') {
      glow(c, x, y - 6, 17, '#ffd9a0', 0.5);
      el(c, x, y - 6.5, 5.6, 6.5, col, 1.2);
      c.strokeStyle = al(INK, 0.35); c.lineWidth = 0.7;
      for (const k of [-0.55, 0, 0.55]) { c.beginPath(); c.ellipse(x, y - 6.5, 5.6 * Math.abs(k) + 0.01, 6.5, 0, -Math.PI / 2, Math.PI / 2, k < 0); if (k) c.stroke(); else { c.beginPath(); c.moveTo(x, y - 13); c.lineTo(x, y); c.stroke(); } }
      rc(c, x - 2.4, y - 13.6, 4.8, 1.6, GOLD_D); rc(c, x - 2.4, y - 1, 4.8, 1.6, GOLD_D);
      ln(c, [x, y + 0.6, x, y + 3.5], '#c1272d', 1.1);
    } else if (kind === 'spot') {
      glow(c, x, y + 3, 14, LAMP, 0.45);
      ln(c, [x, y0, x, y - 5], INK, 1.6);
      pg(c, [x - 2.6, y - 5.5, x + 2.6, y - 5.5, x + 3.6, y, x - 3.6, y], col, 1.1);
      rc(c, x - 2.6, y - 0.4, 5.2, 1.2, LAMP);
    } else if (kind === 'tube') {               // fluorescent strip, x = centre, col = half length
      const hw = typeof col === 'number' ? col : 14;
      ln(c, [x - hw + 3, y0, x - hw + 3, y - 3], INK, 1); ln(c, [x + hw - 3, y0, x + hw - 3, y - 3], INK, 1);
      c.fillStyle = Gfx.lin(c, 0, y - 1, 0, y + 12, [[0, al(WHITE, 0.4)], [1, al(WHITE, 0)]]); c.fillRect(x - hw - 2, y, hw * 2 + 4, 12);
      bx(c, x - hw, y - 3.4, hw * 2, 2.2, STEEL, 1, 0.9);
      bx(c, x - hw + 1.5, y - 1.6, hw * 2 - 3, 2, '#fdfdf2', 1, 0.8);
    }
  }
  // a string sagging between two points with flags or bulbs; returns bulb positions
  function swag(c, x0, x1, y, sag, kind, cols, out) {
    c.beginPath(); c.moveTo(x0, y); c.quadraticCurveTo((x0 + x1) / 2, y + 2 * sag, x1, y);
    c.strokeStyle = al(INK, 0.85); c.lineWidth = 0.8; c.stroke();
    const flags = kind === 'flags';
    const n = Math.max(2, Math.round((x1 - x0) / (flags ? 7.2 : 6.4)));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, px = lerp(x0, x1, t), py = y + 4 * sag * t * (1 - t), col = cols[i % cols.length];
      if (flags) pg(c, [px - 2.9, py - 0.3, px + 2.9, py - 0.3, px, py + 6.2], col, 0.8);
      else { ci(c, px, py + 1.7, 1.75, col, 0.7); if (out) out.push(px, py + 1.7); }
    }
  }

  // small original glyphs for signs that have no matching Art icon (24 x 24 box, centred)
  const GLYPH = {
    pretzel(c) {
      c.lineCap = 'round'; c.lineJoin = 'round';
      const p = new Path2D('M-1 8C-9 6-11-3-6-7C-1-10 2-4 0 0C-1 3-4 7-7 9M1 8C9 6 11-3 6-7C1-10-2-4 0 0C1 3 4 7 7 9');
      c.strokeStyle = INK; c.lineWidth = 6; c.stroke(p);
      c.strokeStyle = '#c9722b'; c.lineWidth = 3.2; c.stroke(p);
      c.fillStyle = WHITE; for (const q of [[-6, -4], [6, -4], [0, 3], [-3, 7], [3, 7]]) c.fillRect(q[0] - 0.7, q[1] - 0.7, 1.5, 1.5);
    },
    coffee(c) {
      ln(c, [-4, -9, -2.5, -11.5, -4, -14 + 3], INK, 1.5); ln(c, [2, -9, 3.5, -11.5, 2, -11], INK, 1.5);
      c.beginPath(); c.arc(7, 0, 4, -1.2, 1.4); c.strokeStyle = INK; c.lineWidth = 4.6; c.stroke(); c.strokeStyle = WHITE; c.lineWidth = 2; c.stroke();
      pg(c, [-9, -6, 8, -6, 6, 6, 3, 9, -4, 9, -7, 6], WHITE, 1.6);
      rc(c, -7.6, -4.6, 14.4, 3, '#7b4b2a');
      bx(c, -11, 9, 21, 2.6, '#dfe7ee', 1.2, 1.5);
    },
    cone(c) {
      pg(c, [-6, 0, 6, 0, 0, 11.5], '#e0a458', 1.6);
      ln(c, [-3, 2, 1.5, 7], '#b97a35', 1); ln(c, [3, 2, -1.5, 7], '#b97a35', 1);
      ci(c, -3.4, -3, 5, '#ff9ec7', 1.6); ci(c, 3.6, -3, 5, '#b8f2e6', 1.6); ci(c, 0, -7.6, 4.6, '#fff3c4', 1.6);
      ci(c, 0.6, -11.6, 1.6, '#e84855', 1);
    },
    noodle(c) {
      ln(c, [-2, -11, 4, 0], INK, 3.4); ln(c, [-2, -11, 4, 0], '#e3c093', 1.6);
      ln(c, [2, -11.5, 7, -0.5], INK, 3.4); ln(c, [2, -11.5, 7, -0.5], '#e3c093', 1.6);
      c.beginPath(); c.moveTo(-8, 0); c.quadraticCurveTo(-5, -5, -2, -1); c.quadraticCurveTo(1, -6, 4, -1); c.quadraticCurveTo(7, -5, 9, 0);
      c.closePath(); paint(c, '#ffe08a', 1.4);
      c.beginPath(); c.moveTo(-11, 0); c.lineTo(11, 0); c.quadraticCurveTo(10, 9, 4, 10); c.lineTo(-4, 10); c.quadraticCurveTo(-10, 9, -11, 0); c.closePath(); paint(c, '#c1272d', 1.6);
      rc(c, -9, 1.5, 18, 1.6, al(WHITE, 0.6));
    },
    popcorn(c) {
      for (const q of [[-5, -4, 3.6], [0, -6.5, 4.2], [5, -4, 3.6], [-2.4, -2, 3.2], [2.6, -2, 3.2]]) ci(c, q[0], q[1], q[2], '#fff2b3', 1.4);
      pg(c, [-8, -1, 8, -1, 6, 11, -6, 11], WHITE, 1.6);
      pg(c, [-4.6, -1, -1.6, -1, -1.2, 11, -3.6, 11], '#e84855', 0); pg(c, [1.6, -1, 4.6, -1, 3.6, 11, 1.2, 11], '#e84855', 0);
      pg(c, [-8, -1, 8, -1, 6, 11, -6, 11], null, 1.6);
    },
    mic(c) {
      ln(c, [-2, 1, -8, 10], INK, 5); ln(c, [-2, 1, -8, 10], '#5b6078', 2.6);
      ci(c, 3, -4.5, 6, '#dfe7ee', 1.6);
      ln(c, [-0.8, -8.5, 7, -0.6], al(INK, 0.5), 1); ln(c, [-2.4, -4.6, 3.2, 1.2], al(INK, 0.5), 1);
      sparkle(c, -6.5, -7, 3.4, '#ffd23f');
    },
  };
  function drawIcon(c, name, x, y, size) {
    if (GLYPH[name]) {
      const s = size / 24;
      c.save(); c.translate(x, y); c.scale(s, s); c.lineJoin = 'round'; c.lineCap = 'round';
      GLYPH[name](c); c.restore();
    } else if (typeof Art !== 'undefined' && Art && Art.icon) Art.icon(c, name, x, y, size);
    else star(c, x, y, size * 0.45, GOLD, 1);
  }
  function fitText(c, str, size, weight, maxW, minSize) {
    let s = size, w;
    for (;;) {
      c.font = weight + ' ' + s + 'px ' + FONT; w = c.measureText(str).width;
      if (w <= maxW || s <= minSize) break;
      s -= 0.5;
    }
    return { size: s, w: Math.min(w, maxW) };
  }
  // Hanging sign board with icon badge + the item's name. Returns its rect.
  function signBoard(c, W, e, cx, maxW) {
    const d = e.d, neon = e.L >= 3, col = (d.art && d.art.sign) || '#5b6078';
    const ih = 10.5;
    const f = fitText(c, d.name, 9.5, 700, (maxW || W - 9) - ih - 11.5, 6);
    const bw = f.w + ih + 11.5, h = SIGN_H, y = SIGN_Y;
    const x = clamp((cx === undefined ? W / 2 : cx) - bw / 2, 4.5, Math.max(4.5, W - 4.5 - bw));
    ln(c, [x + 7, TOP + CORN, x + 7, y + 1], INK, 1); ln(c, [x + bw - 7, TOP + CORN, x + bw - 7, y + 1], INK, 1);
    const face = neon ? mix(col, '#1a1226', 0.7) : col;
    rc(c, x + 1, y + h - 0.5, bw - 2, 2, al(INK, 0.18));
    bx(c, x, y, bw, h, face, 4.5, 1.4);
    if (neon) { Gfx.rrPath(c, x + 1.7, y + 1.7, bw - 3.4, h - 3.4, 3); c.strokeStyle = GOLD; c.lineWidth = 1.3; c.stroke(); }
    else { ln(c, [x + 4.5, y + 2, x + bw - 4.5, y + 2], al(WHITE, 0.3), 1); }
    const ix = x + 3.2 + ih / 2, iy = y + h / 2;
    ci(c, ix, iy, ih / 2 + 1, neon ? '#2b2230' : CREAM, 0.9, neon ? GOLD : INK);
    drawIcon(c, e.def.icon || 'shop', ix, iy, ih - 1);
    const tcx = ix + ih / 2 + 2.6 + f.w / 2, tcy = iy + 0.4;
    c.save();
    c.font = '700 ' + f.size + 'px ' + FONT; c.textAlign = 'center'; c.textBaseline = 'middle';
    const light = lum(face) < 0.62;
    if (neon) {
      const g = lum(col) > 0.25 ? mix(col, WHITE, 0.25) : mix((d.art && d.art.accent) || col, WHITE, 0.2);
      c.shadowColor = g; c.shadowBlur = 5; c.fillStyle = g; c.fillText(d.name, tcx, tcy, f.w);
      c.shadowBlur = 0; c.fillStyle = mix(g, WHITE, 0.82); c.fillText(d.name, tcx, tcy, f.w);
    } else {
      c.fillStyle = light ? al(INK, 0.45) : al(WHITE, 0.5); c.fillText(d.name, tcx + 0.5, tcy + 0.7, f.w);
      c.fillStyle = light ? CREAM : INK; c.fillText(d.name, tcx, tcy, f.w);
    }
    c.restore();
    return { x, y, w: bw, h };
  }
  function rosette(c, x, y) {                    // level-3 star emblem
    pg(c, [x - 3.4, y + 2, x - 0.6, y + 2, x - 1.4, y + 9, x - 2.8, y + 7.4, x - 4.6, y + 8.6], '#e84855', 0.8);
    pg(c, [x + 3.4, y + 2, x + 0.6, y + 2, x + 1.4, y + 9, x + 2.8, y + 7.4, x + 4.6, y + 8.6], '#e84855', 0.8);
    ci(c, x, y, 5.2, GOLD, 1.1); ci(c, x, y, 3.9, GOLD_L, 0);
    star(c, x, y + 0.2, 3.4, GOLD_D, 0);
  }
  const _meta = new Map();          // per type|level: { sign: rect, bulbs: [x,y,...] } remembered for live()
  // cornice + level decor + sign. o: { cx, maxW, bunt: 'flags'|'lights'|null, cols }
  function roomTop(c, W, e, o) {
    o = o || {};
    const L = e.L, meta = { sign: null, bulbs: [] };
    cornice(c, W, e.trim, L >= 3);
    if (L >= 2 && o.bunt !== null) {
      const n = Math.max(1, Math.round(W / 66)), w = (W - 6) / n, kind = o.bunt || 'flags';
      for (let i = 0; i < n; i++) swag(c, 3 + i * w, 3 + (i + 1) * w, TOP + CORN + 0.6, kind === 'flags' ? 16.5 : 18.5, kind, o.cols || POP, meta.bulbs);
    }
    if (o.sign !== false) {
      meta.sign = signBoard(c, W, e, o.cx, o.maxW);
      if (L >= 3) rosette(c, meta.sign.x + meta.sign.w / 2, meta.sign.y + meta.sign.h + 2.2);
    }
    _meta.set(e.type + '|' + L, meta);
    return meta;
  }

  // ============================================================
  // PROPS — reusable pieces. Unless noted: x = centre or left as named, y = base line, drawn upwards.
  // ============================================================
  function bottle(c, x, y, h, col, w) {
    w = w || 3.4;
    bx(c, x - 0.9, y - h, 1.8, h * 0.45, sd(col, -0.22), 0.3, 0.6);
    bx(c, x - w / 2, y - h * 0.68, w, h * 0.68, col, 1, 0.7);
    rc(c, x - w / 2 + 0.5, y - h * 0.44, w - 1, h * 0.2, al(WHITE, 0.6));
  }
  function jar(c, x, y, w, h, col, lid) {
    bx(c, x - w / 2, y - h, w, h, col, 1.2, 0.7);
    rc(c, x - w / 2 + 0.7, y - h + 1.2, 0.9, h - 2.4, al(WHITE, 0.55));
    bx(c, x - w / 2 - 0.3, y - h - 1.3, w + 0.6, 1.8, lid || WOOD_D, 0.5, 0.6);
  }
  function mug(c, x, y, col) {
    c.beginPath(); c.arc(x + 2.1, y - 1.9, 1.15, -1.5, 1.5); c.strokeStyle = INK; c.lineWidth = 0.8; c.stroke();
    bx(c, x - 2, y - 3.8, 4, 3.8, col, [0.4, 0.4, 1.5, 1.5], 0.7);
  }
  function boxI(c, x, y, w, h, col) {
    bx(c, x - w / 2, y - h, w, h, col, 0.6, 0.7);
    rc(c, x - w / 2 + 0.8, y - h * 0.74, w - 1.6, h * 0.32, al(WHITE, 0.62));
  }
  function can(c, x, y, col, h) {
    h = h || 4.6;
    bx(c, x - 1.6, y - h, 3.2, h, col, 0.8, 0.6);
    rc(c, x - 1.6, y - h * 0.7, 3.2, h * 0.28, al(WHITE, 0.6));
  }
  // small plant in a pot: x centre, y base, s scale
  function potPlant(c, x, y, s, kind, pot, leaf) {
    pot = pot || '#d9824a'; leaf = leaf || '#4caf50';
    const lw = 0.9, dk = sd(leaf, -0.18);
    if (kind === 'fern') {
      for (const a of [-1.15, -0.6, 0, 0.6, 1.15]) {
        c.save(); c.translate(x, y - 5 * s); c.rotate(a);
        c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(-2.6 * s, -5 * s, 0, -10 * s); c.quadraticCurveTo(2.6 * s, -5 * s, 0, 0);
        paint(c, Math.abs(a) > 0.9 ? dk : leaf, lw); c.restore();
      }
    } else if (kind === 'cactus') {
      bx(c, x + 1.4 * s, y - 10 * s, 3.4 * s, 2.2 * s, leaf, 1.1 * s, lw); bx(c, x + 3 * s, y - 12.5 * s, 2.2 * s, 4 * s, leaf, 1.1 * s, lw);
      bx(c, x - 2.2 * s, y - 15 * s, 4.4 * s, 11 * s, leaf, 2.2 * s, lw);
      ln(c, [x, y - 13 * s, x, y - 6 * s], dk, 0.7);
      ci(c, x, y - 15.4 * s, 1.2 * s, '#ff7eb6', 0.6);
    } else if (kind === 'tulip') {
      const cols = ['#e84855', '#ffd23f', '#ff7eb6'];
      for (let i = -1; i <= 1; i++) {
        ln(c, [x + i * 1.2 * s, y - 5 * s, x + i * 3.4 * s, y - (12 + (i ? 0 : 2.4)) * s], dk, 0.9);
        ci(c, x + i * 3.4 * s, y - (13 + (i ? 0 : 2.4)) * s, 1.9 * s, cols[i + 1], 0.7);
      }
    } else if (kind === 'snake') {
      for (const q of [[-2.2, 11, -0.25], [0, 14, 0], [2.2, 11.5, 0.25]]) {
        c.save(); c.translate(x + q[0] * s, y - 5 * s); c.rotate(q[2]);
        pg(c, [-1.5 * s, 0, 1.5 * s, 0, 1.1 * s, -q[1] * s + 2.5 * s, 0, -q[1] * s, -1.1 * s, -q[1] * s + 2.5 * s], q[0] ? dk : leaf, lw);
        c.restore();
      }
    } else {                                     // bush
      ci(c, x - 2.6 * s, y - 7.4 * s, 3 * s, dk, lw); ci(c, x + 2.6 * s, y - 7.6 * s, 3 * s, dk, lw); ci(c, x, y - 9.6 * s, 3.6 * s, leaf, lw);
    }
    pg(c, [x - 3.6 * s, y - 5.4 * s, x + 3.6 * s, y - 5.4 * s, x + 2.6 * s, y, x - 2.6 * s, y], pot, lw);
    rc(c, x - 3.2 * s, y - 5 * s, 6.4 * s, 1.1 * s, al(WHITE, 0.3));
  }

  // ---------- shelf fillers: (c, x, y, w, h, R, full) fill a row standing on y ----------
  const FILL = {
    books(c, x, y, w, h, R, full) {
      let px = x + 0.3;
      while (px < x + w - 1.8) {
        if (R() > full) {
          if (R() < 0.5 && px + 7 < x + w) { for (let k = 0; k < 3; k++) rc(c, px, y - 1.9 * (k + 1), 6 - k * 0.6, 1.6, BOOKS[(R() * BOOKS.length) | 0]); px += 7.4; }
          else px += 2.5 + R() * 3;
          continue;
        }
        const bw = 2 + R() * 1.6, bh = h * (0.68 + R() * 0.32), col = BOOKS[(R() * BOOKS.length) | 0];
        if (px + bw > x + w) break;
        rc(c, px, y - bh, bw - 0.3, bh, col);
        rc(c, px + bw - 0.9, y - bh, 0.6, bh, al(INK, 0.16));
        if (R() < 0.5) rc(c, px, y - bh * 0.82, bw - 0.3, 0.9, al(WHITE, 0.55));
        px += bw;
      }
    },
    boxes(c, x, y, w, h, R, full) {
      let px = x + 0.5;
      while (px < x + w - 4) {
        const bw = 4.6 + R() * 2.6, bh = h * (0.6 + R() * 0.4);
        if (px + bw > x + w) break;
        if (R() <= full) boxI(c, px + bw / 2, y, bw, bh, POP[(R() * POP.length) | 0]);
        px += bw + 0.9;
      }
    },
    cans(c, x, y, w, h, R, full) {
      const n = Math.floor(w / 3.9), col0 = (R() * POP.length) | 0, hh = Math.min(5, h / 2 - 0.4), rows = h >= 9 ? 2 : 1;
      for (let i = 0; i < n; i++) for (let r = 0; r < rows; r++) {
        if (R() > full + (r ? -0.25 : 0.1)) continue;
        can(c, x + 2 + i * 3.9, y - r * (hh + 0.3), POP[(col0 + ((i / 3) | 0) + r * 2) % POP.length], hh);
      }
    },
    bottles(c, x, y, w, h, R, full) {
      const n = Math.floor(w / 4.6), o = (R() * POP.length) | 0;
      for (let i = 0; i < n; i++) if (R() <= full + 0.1) bottle(c, x + 2.4 + i * 4.6, y, Math.min(h, 11) * (0.82 + R() * 0.18), POP[(o + i) % POP.length]);
    },
    jars(c, x, y, w, h, R, full) {
      const n = Math.floor(w / 6.2), o = (R() * SOFT.length) | 0;
      for (let i = 0; i < n; i++) if (R() <= full + 0.1) jar(c, x + 3.2 + i * 6.2, y, 4.6, Math.min(h - 1.5, 7), SOFT[(o + i * 3) % SOFT.length], POP[(o + i) % POP.length]);
    },
    mugs(c, x, y, w, h, R, full) {
      const n = Math.floor(w / 6), o = (R() * SOFT.length) | 0;
      for (let i = 0; i < n; i++) if (R() <= full + 0.1) mug(c, x + 3 + i * 6, y, i % 3 === 1 ? SOFT[(o + i) % SOFT.length] : WHITE);
    },
    folded(c, x, y, w, h, R, full) {
      const n = Math.floor(w / 9.4);
      for (let i = 0; i < n; i++) {
        const k = Math.max(1, Math.min(Math.floor(h / 2.4), Math.round(1 + R() * 3 * full + full)));
        for (let j = 0; j < k; j++) bx(c, x + 0.8 + i * 9.4, y - (j + 1) * 2.4, 8, 2.4, (j % 2 ? SOFT : POP)[(R() * 8) | 0], 0.9, 0.6);
      }
    },
    mixed(c, x, y, w, h, R, full) {
      let px = x + 0.5;
      while (px < x + w - 4) {
        const k = R(), col = POP[(R() * POP.length) | 0], show = R() <= full;
        if (k < 0.34) { if (show) boxI(c, px + 3, y, 5.4, h * (0.6 + R() * 0.4), col); px += 6.6; }
        else if (k < 0.67) { if (show) bottle(c, px + 2, y, Math.min(h, 10) * (0.8 + R() * 0.2), col); px += 4.6; }
        else { if (show) jar(c, px + 2.6, y, 4.4, Math.min(h - 1.5, 6.5), SOFT[(R() * 8) | 0], col); px += 6; }
      }
    },
  };
  // free-standing or wall shelf unit. o: { col, back, rows, fill (fn | [fn]), seed, full, top }
  function shelves(c, x, y, w, h, o) {
    const col = o.col || WOOD, R = mulberry32(o.seed || 1), rows = o.rows || 3, full = o.full === undefined ? 0.85 : o.full;
    bx(c, x, y - h, w, h, o.back || sd(col, -0.34), 1.5, 1.3);
    const rh = (h - 2) / rows;
    for (let i = 0; i < rows; i++) {
      const by = y - 2 - i * rh, f = Array.isArray(o.fill) ? o.fill[i % o.fill.length] : o.fill;
      if (f) f(c, x + 2.4, by, w - 4.8, rh - 3.2, R, full);
      rc(c, x + 1, by, w - 2, 1.7, col); rc(c, x + 1, by + 1.7, w - 2, 0.7, al(INK, 0.3));
    }
    rc(c, x + 0.6, y - h + 0.6, 1.8, h - 1.2, col); rc(c, x + w - 2.4, y - h + 0.6, 1.8, h - 1.2, col);
    rc(c, x + 0.6, y - h + 0.6, w - 1.2, 1.8, sd(col, 0.12));
    Gfx.rrPath(c, x, y - h, w, h, 1.5); paint(c, null, 1.3);
  }
  // plank on the wall with things standing on it; y = top of the plank
  function wallShelf(c, x, y, w, col, fill, h, seed, full) {
    if (fill) fill(c, x + 1, y, w - 2, h || 9, mulberry32(seed || 2), full === undefined ? 0.9 : full);
    bx(c, x, y, w, 2.2, col || WOOD, 0.8, 1);
    pg(c, [x + 3, y + 2.2, x + 6, y + 2.2, x + 3, y + 5], sd(col || WOOD, -0.25), 0.7);
    pg(c, [x + w - 3, y + 2.2, x + w - 6, y + 2.2, x + w - 3, y + 5], sd(col || WOOD, -0.25), 0.7);
  }

  // ---------- counters ----------
  // service counter in the FRONT layer, centred on cx, standing on y = 0. o: { col, top, style, emblem, col2 }
  function counter(c, cx, w, o) {
    const x = cx - w / 2, col = o.col, top = o.top || sd(col, 0.62), h = o.h || CH, y = -h;
    c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(cx, -0.4, w / 2 + 2, 1.8, 0, 0, TAU); c.fill();
    bx(c, x + 1, y + 2.5, w - 2, h - 2.5, col, [0, 0, 2, 2], 1.3);
    c.save(); Gfx.rrPath(c, x + 1, y + 2.5, w - 2, h - 2.5, [0, 0, 2, 2]); c.clip();
    const s = o.style;
    if (s === 'stripes') { c.fillStyle = o.col2 || WHITE; for (let px = x + 3; px < x + w; px += 7) c.fillRect(px, y, 3.5, h); }
    else if (s === 'band') rc(c, x, y + h * 0.42, w, h * 0.2, o.col2 || sd(col, 0.3));
    else if (s === 'panel') { c.strokeStyle = sd(col, -0.2); c.lineWidth = 1; const n = Math.max(1, Math.round(w / 15)), pw = (w - 4) / n; for (let i = 0; i < n; i++) { Gfx.rrPath(c, x + 3.5 + i * pw, y + 6.5, pw - 3, h - 11, 1.5); c.stroke(); } }
    else if (s === 'slats') { c.strokeStyle = sd(col, -0.2); c.lineWidth = 0.9; c.beginPath(); for (let px = x + 4; px < x + w - 2; px += 4) { c.moveTo(px, y + 5); c.lineTo(px, -3); } c.stroke(); }
    else if (s === 'check') { const q = 4; for (let r = 0; r * q < h; r++) for (let i = 0; i * q < w; i++) if ((i + r) % 2) rc(c, x + i * q, y + 4 + r * q, q, q, o.col2 || WHITE); }
    else if (s === 'glow') { rc(c, x, -4.4, w, 1.6, o.col2 || '#7df9ff'); }
    rc(c, x, -3, w, 3, al(INK, 0.22));
    rc(c, x + 1, y + 4, w - 2, 1.6, al(INK, 0.16));
    c.restore();
    if (o.emblem) { ci(c, cx, y + h * 0.58, 5.2, CREAM, 0.9); drawIcon(c, o.emblem, cx, y + h * 0.58, 8.4); }
    bx(c, x, y, w, 4, top, 1.6, 1.3);
    rc(c, x + 1.5, y + 0.8, w - 3, 1, al(WHITE, 0.45));
  }
  function register(c, x, y) {                  // x centre, y = counter top
    bx(c, x - 2.6, y - 9.4, 5.6, 4, GLASS, 0.8, 0.8);
    bx(c, x - 4.6, y - 6, 9.2, 6, '#5b6078', 1.2, 1);
    rc(c, x - 3.4, y - 4.6, 6.8, 1.2, '#8d93ad'); rc(c, x - 3.4, y - 2.4, 6.8, 1, '#3f4358');
  }

  // ---------- seating ----------
  function stool(c, x, y, col, w) {
    w = w || 10;
    c.fillStyle = al(INK, 0.14); c.beginPath(); c.ellipse(x, y, w * 0.48, 1.4, 0, 0, TAU); c.fill();
    ln(c, [x, y - 8, x, y - 1], INK, 3); ln(c, [x, y - 8, x, y - 1], STEEL, 1.4);
    bx(c, x - w * 0.36, y - 1.8, w * 0.72, 1.8, STEEL_D, 0.9, 0.8);
    bx(c, x - w / 2, y - 11.6, w, 3.8, col, 1.9, 1.1);
    rc(c, x - w / 2 + 1.6, y - 10.9, w - 3.2, 0.9, al(WHITE, 0.4));
  }
  // face: +1 looks right (back rest on the left)
  function chair(c, x, y, col, face, frame, w) {
    w = w || 10; frame = frame || WOOD_D;
    const bxp = x - face * (w / 2 - 1);
    ln(c, [x - w / 2 + 1.4, y - 8, x - w / 2 + 1, y], INK, 2.6); ln(c, [x - w / 2 + 1.4, y - 8, x - w / 2 + 1, y], frame, 1.2);
    ln(c, [x + w / 2 - 1.4, y - 8, x + w / 2 - 1, y], INK, 2.6); ln(c, [x + w / 2 - 1.4, y - 8, x + w / 2 - 1, y], frame, 1.2);
    bx(c, bxp - 1.7, y - 27, 3.4, 18, frame, 1.5, 1);
    bx(c, bxp - 1.2 + (face > 0 ? 0.6 : -0.6) - 0.6, y - 25.4, 2.6, 11, col, 1.2, 0.7);
    bx(c, x - w / 2, y - 11.6, w, 3.6, col, 1.6, 1.1);
    rc(c, x - w / 2 + 1.6, y - 10.9, w - 3.2, 0.9, al(WHITE, 0.35));
  }
  function booth(c, x0, x1, y, col, tuft) {
    const w = x1 - x0;
    bx(c, x0, y - 31, w, 25, col, [4, 4, 0, 0], 1.3);
    rc(c, x0 + 1, y - 30, w - 2, 1.4, al(WHITE, 0.28));
    c.strokeStyle = sd(col, -0.22); c.lineWidth = 0.9; c.beginPath();
    for (let x = x0 + (tuft || 12); x < x1 - 4; x += (tuft || 12)) { c.moveTo(x, y - 29); c.lineTo(x, y - 12); }
    c.stroke();
    bx(c, x0 - 1, y - 12, w + 2, 4.6, sd(col, 0.16), 2, 1.2);
    bx(c, x0, y - 7.4, w, 7.4, sd(col, -0.3), 0, 1.1);
  }
  // small table seen from the side. x centre. kind 'round' | 'cloth' | 'wood'
  function table(c, x, y, w, kind, col) {
    const top = y - 20.5;
    if (kind === 'cloth') {
      c.beginPath(); c.moveTo(x - w / 2, top + 1.5); c.lineTo(x + w / 2, top + 1.5); c.lineTo(x + w / 2 + 1.2, y - 6.5);
      c.quadraticCurveTo(x + w / 4, y - 4.2, x, y - 6.5); c.quadraticCurveTo(x - w / 4, y - 4.2, x - w / 2 - 1.2, y - 6.5); c.closePath();
      paint(c, col || WHITE, 1.1);
      ln(c, [x - w / 4, top + 4, x - w / 4 - 0.6, y - 7.5], al(INK, 0.16), 0.9); ln(c, [x + w / 4, top + 4, x + w / 4 + 0.6, y - 7.5], al(INK, 0.16), 0.9);
      ln(c, [x, y - 6, x, y - 1], INK, 2.4); bx(c, x - 3.4, y - 1.6, 6.8, 1.6, WOOD_D, 0.8, 0.8);
      bx(c, x - w / 2 - 0.8, top, w + 1.6, 2.4, col || WHITE, 1.2, 1.1);
    } else {
      c.fillStyle = al(INK, 0.14); c.beginPath(); c.ellipse(x, y, w * 0.36, 1.3, 0, 0, TAU); c.fill();
      ln(c, [x, top + 2, x, y - 1], INK, 3); ln(c, [x, top + 2, x, y - 1], kind === 'wood' ? WOOD_D : STEEL, 1.4);
      bx(c, x - w * 0.3, y - 1.8, w * 0.6, 1.8, kind === 'wood' ? WOOD_D : STEEL_D, 0.9, 0.8);
      bx(c, x - w / 2, top, w, 2.8, col || WOOD_L, 1.4, 1.1);
      rc(c, x - w / 2 + 1.4, top + 0.6, w - 2.8, 0.8, al(WHITE, 0.4));
    }
  }
  // seats at every customer spot + tables between pairs. o: { seat:'stool'|'chair'|null, col, frame, table, tcol, deco(c,x,y,i), y }
  function seating(c, e, o) {
    const S = e.spots, n = S.length;
    if (!n) return;
    const gap = n > 1 ? S[1] - S[0] : 24, y = o.y === undefined ? -3 : o.y;
    const face = e.kx !== null && e.kx > S[0] ? 1 : -1;
    const tw = clamp(gap * 0.95, 8, o.tw || 13), sw = clamp(gap - 2.5, 6, 10.5);
    if (o.table) {
      for (let i = 0; i + 1 < n; i += 2) {
        const tx0 = (S[i] + S[i + 1]) / 2;
        table(c, tx0, y - 1.5, tw, o.table, o.tcol);
        if (o.deco) o.deco(c, tx0, y - 22, i / 2);
      }
      if (n % 2) {
        const tx0 = S[n - 1] - face * Math.min(gap / 2, 9);
        table(c, tx0, y - 1.5, tw * 0.8, o.table, o.tcol);
        if (o.deco) o.deco(c, tx0, y - 22, n);
      }
    }
    for (let i = 0; i < n; i++) {
      if (o.seat === 'chair') chair(c, S[i], y, o.col, face, o.frame, sw);
      else if (o.seat === 'stool') stool(c, S[i], y, o.col, sw);
    }
  }

  // ---------- clothes ----------
  const GARM = {
    tee: [-2, 0, 2, 0, 6.2, 2.6, 4.8, 5.4, 3.1, 4.4, 3.1, 11.5, -3.1, 11.5, -3.1, 4.4, -4.8, 5.4, -6.2, 2.6],
    dress: [-1.8, 0, 1.8, 0, 3.2, 4, 2.3, 6.4, 5.4, 17, -5.4, 17, -2.3, 6.4, -3.2, 4],
    pants: [-3.2, 0, 3.2, 0, 3.8, 16, 0.9, 16, 0, 5, -0.9, 16, -3.8, 16],
    coat: [-2.2, 0, 2.2, 0, 6.2, 3, 5.2, 10, 3.5, 9, 3.8, 18, -3.8, 18, -3.5, 9, -5.2, 10, -6.2, 3],
    jersey: [-2.4, 0, 2.4, 0, 5.6, 1.6, 3.6, 5.4, 3.4, 12.5, -3.4, 12.5, -3.6, 5.4, -5.6, 1.6],
  };
  // garment on a hanger: x centre, y = rail
  function garment(c, x, y, kind, col, s) {
    s = s || 1;
    c.beginPath(); c.arc(x, y + 1.3, 1.3, Math.PI, Math.PI * 2.3); c.strokeStyle = INK; c.lineWidth = 0.8; c.stroke();
    const p = GARM[kind] || GARM.tee, q = [];
    for (let i = 0; i < p.length; i += 2) q.push(x + p[i] * s, y + 2.6 + p[i + 1] * s);
    pg(c, q, col, 0.9);
    if (kind === 'coat') { ln(c, [x, y + 3, x, y + 2.6 + 18 * s], al(INK, 0.5), 0.8); rc(c, x + 0.9, y + 8, 1, 1, WHITE); rc(c, x + 0.9, y + 12, 1, 1, WHITE); }
    else if (kind === 'tee') rc(c, x - 1.6 * s, y + 2.6 + 5.4 * s, 3.2 * s, 2.4 * s, al(WHITE, 0.6));
    else if (kind === 'jersey') { rc(c, x - 3.2 * s, y + 2.6 + 6 * s, 6.4 * s, 1.6 * s, al(WHITE, 0.75)); }
    else if (kind === 'dress') ln(c, [x - 2.4 * s, y + 2.6 + 6.6 * s, x + 2.4 * s, y + 2.6 + 6.6 * s], al(WHITE, 0.7), 1);
  }
  function rail(c, x, y, w, kinds, cols, seed, full) {
    const R = mulberry32(seed || 4);
    ln(c, [x, y, x + w, y], INK, 2.6); ln(c, [x, y, x + w, y], STEEL_L, 1.2);
    ln(c, [x + 1, y, x + 1, y - 3.4], INK, 1.4); ln(c, [x + w - 1, y, x + w - 1, y - 3.4], INK, 1.4);
    const step = 8.2, n = Math.floor((w - 6) / step);
    for (let i = 0; i <= n; i++) {
      if (R() > (full === undefined ? 0.9 : full)) continue;
      garment(c, x + 5 + i * step + (w - 10 - n * step) / 2, y, kinds[(R() * kinds.length) | 0], cols[(R() * cols.length) | 0]);
    }
  }
  function mannequin(c, x, y, outfit, col, col2) {
    const sk = '#f3e6d6';
    c.fillStyle = al(INK, 0.14); c.beginPath(); c.ellipse(x, y, 6, 1.5, 0, 0, TAU); c.fill();
    bx(c, x - 4.6, y - 2.2, 9.2, 2.2, STEEL_D, 1, 0.9);
    ln(c, [x, y - 2, x, y - 16], INK, 2.6); ln(c, [x, y - 2, x, y - 16], STEEL, 1.2);
    if (outfit === 'dress') {
      pg(c, [x - 3.4, y - 37, x + 3.4, y - 37, x + 4.2, y - 32, x + 2.8, y - 27, x + 7, y - 12, x - 7, y - 12, x - 2.8, y - 27, x - 4.2, y - 32], col, 1.1);
      ln(c, [x - 3, y - 27, x + 3, y - 27], col2 || al(WHITE, 0.7), 1.4);
    } else {
      pg(c, [x - 3.4, y - 24, x + 3.4, y - 24, x + 3.8, y - 6, x + 0.9, y - 6, x, y - 18, x - 0.9, y - 6, x - 3.8, y - 6], col2 || '#3d5a80', 1);
      pg(c, [x - 3.6, y - 37, x + 3.6, y - 37, x + 6.6, y - 34.4, x + 5.6, y - 28.5, x + 4, y - 30, x + 4, y - 22.5, x - 4, y - 22.5, x - 4, y - 30, x - 5.6, y - 28.5, x - 6.6, y - 34.4], col, 1.1);
      ln(c, [x, y - 36, x, y - 23], al(INK, 0.4), 0.8);
    }
    rc(c, x - 1.2, y - 39.4, 2.4, 3, sk); ln(c, [x - 1.2, y - 39.4, x - 1.2, y - 37], INK, 0.8); ln(c, [x + 1.2, y - 39.4, x + 1.2, y - 37], INK, 0.8);
    el(c, x, y - 43.2, 3.6, 4.3, sk, 1.1);
  }

  // ---------- glass things ----------
  // fridge with glass doors. x = left. o: { col, doors, fill, seed, full, glow }
  function fridge(c, x, y, w, h, o) {
    const R = mulberry32(o.seed || 6), n = o.doors || 2, col = o.col || STEEL_L;
    bx(c, x, y - h, w, h, col, 2, 1.3);
    bx(c, x + 1.6, y - h + 1.6, w - 3.2, 5.4, o.head || '#2a9d8f', 1, 0.8);
    rc(c, x + 3, y - h + 3.2, w - 6, 1.2, al(WHITE, 0.5));
    rc(c, x + 1.5, y - 4.4, w - 3, 2.6, sd(col, -0.25));
    const dw = (w - 4) / n, dy = y - h + 8.4, dh = h - 14;
    for (let i = 0; i < n; i++) {
      const dx = x + 2 + i * dw + 0.6;
      bx(c, dx, dy, dw - 1.2, dh, o.inner || '#e9fbff', 1, 1);
      const rows = Math.max(2, Math.round(dh / 14)), rh = dh / rows;
      for (let r = 0; r < rows; r++) {
        const by = dy + (r + 1) * rh - 1;
        (Array.isArray(o.fill) ? o.fill[r % o.fill.length] : (o.fill || FILL.bottles))(c, dx + 1, by, dw - 3.2, rh - 3.4, R, o.full === undefined ? 0.9 : o.full);
        rc(c, dx + 0.5, by, dw - 2.2, 1, STEEL);
      }
      shine(c, dx + 0.5, dy + 0.5, dw - 2.2, dh - 1, 0.3);
      rc(c, i % 2 ? dx + 1.4 : dx + dw - 3.6, dy + dh / 2 - 5, 1.2, 10, STEEL_D);
    }
  }
  // low glass display case (front layer). x = left. items(c, x0, y0, w) draws what lies inside.
  function displayCase(c, x, w, h, o) {
    const col = o.col, bh = o.base || 11, gy = -h;
    c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(x + w / 2, -0.4, w / 2 + 2, 1.8, 0, 0, TAU); c.fill();
    bx(c, x + 1, -bh, w - 2, bh, col, [0, 0, 2, 2], 1.3);
    rc(c, x + 1.6, -3, w - 3.2, 2.4, al(INK, 0.22));
    if (o.trim) rc(c, x + 1.6, -bh + 2.2, w - 3.2, 1.3, o.trim);
    bx(c, x, gy, w, h - bh, o.bed || '#f4ecf7', 1.6, 1.3);
    if (o.items) o.items(c, x + 2.5, -bh - 1, w - 5);
    c.fillStyle = al(GLASS, 0.5); Gfx.rrPath(c, x, gy, w, h - bh, 1.6); c.fill();
    shine(c, x + 1, gy + 1, w - 2, h - bh - 2, 0.42);
    Gfx.rrPath(c, x, gy, w, h - bh, 1.6); paint(c, null, 1.3);
    rc(c, x + 1, gy + 0.8, w - 2, 1.1, al(WHITE, 0.7));
  }

  // ---------- pictures ----------
  const PIC = {
    cup(c, w, h) { rc(c, 0, 0, w, h, '#f6e7d8'); bx(c, w * 0.28, h * 0.48, w * 0.4, h * 0.3, '#7b4b2a', 1, 0.8); ln(c, [w * 0.4, h * 0.38, w * 0.46, h * 0.26, w * 0.4, h * 0.16], INK_SOFT, 0.9); ln(c, [w * 0.56, h * 0.38, w * 0.62, h * 0.26, w * 0.56, h * 0.16], INK_SOFT, 0.9); rc(c, w * 0.2, h * 0.8, w * 0.6, 1.2, '#b98a5e'); },
    bean(c, w, h) { rc(c, 0, 0, w, h, '#e9d5bd'); el(c, w / 2, h / 2, w * 0.24, h * 0.32, '#5a3620', 0.8, INK, 0.5); c.beginPath(); c.moveTo(w * 0.42, h * 0.24); c.quadraticCurveTo(w * 0.62, h * 0.5, w * 0.5, h * 0.78); c.strokeStyle = '#e9d5bd'; c.lineWidth = 1; c.stroke(); },
    burger(c, w, h) { rc(c, 0, 0, w, h, '#ffe9b0'); burgerSm(c, w / 2, h * 0.84, Math.min(w, h) / 11); },
    fries(c, w, h) { rc(c, 0, 0, w, h, '#ffd9c7'); for (let i = 0; i < 4; i++) rc(c, w * 0.3 + i * w * 0.11, h * (0.2 + (i % 2) * 0.07), w * 0.08, h * 0.4, '#ffd23f'); pg(c, [w * 0.24, h * 0.5, w * 0.76, h * 0.5, w * 0.68, h * 0.88, w * 0.32, h * 0.88], '#e4572e', 0.8); },
    soda(c, w, h) { rc(c, 0, 0, w, h, '#cdeefa'); ln(c, [w * 0.56, h * 0.36, w * 0.66, h * 0.1], '#e84855', 1.3); pg(c, [w * 0.3, h * 0.36, w * 0.7, h * 0.36, w * 0.64, h * 0.88, w * 0.36, h * 0.88], WHITE, 0.8); rc(c, w * 0.33, h * 0.52, w * 0.34, h * 0.14, '#e84855'); },
    landscape(c, w, h) { rc(c, 0, 0, w, h, '#9fd3e6'); ci(c, w * 0.74, h * 0.3, h * 0.13, '#ffe58a', 0); pg(c, [0, h, 0, h * 0.62, w * 0.3, h * 0.36, w * 0.56, h * 0.66, w * 0.76, h * 0.5, w, h * 0.72, w, h], '#5c9d6b', 0); rc(c, 0, h * 0.84, w, h * 0.16, '#3f7d58'); },
    still(c, w, h) { rc(c, 0, 0, w, h, '#5a3a4a'); rc(c, 0, h * 0.72, w, h * 0.28, '#8a5a2b'); ci(c, w * 0.36, h * 0.6, h * 0.16, '#e84855', 0.7); ci(c, w * 0.56, h * 0.62, h * 0.14, '#ffb703', 0.7); bottle(c, w * 0.76, h * 0.74, h * 0.52, '#3fa34d', w * 0.14); },
    portrait(c, w, h) { rc(c, 0, 0, w, h, '#40516e'); dome(c, w / 2, h, w * 0.34, h * 0.36, -1, '#d4af37', 0.7); ci(c, w / 2, h * 0.42, h * 0.17, '#f2bd92', 0.7); dome(c, w / 2, h * 0.38, h * 0.18, h * 0.16, -1, '#3f2a22', 0); },
    rocket(c, w, h) { rc(c, 0, 0, w, h, '#22305c'); for (const q of [[0.2, 0.2], [0.8, 0.3], [0.7, 0.7], [0.16, 0.62]]) sparkle(c, w * q[0], h * q[1], 1.6, '#ffe58a'); c.save(); c.translate(w * 0.5, h * 0.52); c.rotate(0.5); pg(c, [-3, 5, 3, 5, 3, -3, 0, -8, -3, -3], WHITE, 0.8); pg(c, [-3, 5, -6, 8, -3, 0], '#e84855', 0.6); pg(c, [3, 5, 6, 8, 3, 0], '#e84855', 0.6); ci(c, 0, -1.5, 1.5, '#4cc9f0', 0.6); pg(c, [-2, 5, 2, 5, 0, 10], '#ffb703', 0); c.restore(); },
    heart(c, w, h) { rc(c, 0, 0, w, h, '#ffd0dc'); const s = Math.min(w, h) * 0.3, x = w / 2, y = h * 0.46; c.beginPath(); c.moveTo(x, y + s); c.bezierCurveTo(x - s * 1.6, y - s * 0.2, x - s * 0.8, y - s * 1.3, x, y - s * 0.4); c.bezierCurveTo(x + s * 0.8, y - s * 1.3, x + s * 1.6, y - s * 0.2, x, y + s); paint(c, '#e84855', 0.8); },
    ghost(c, w, h) { rc(c, 0, 0, w, h, '#4b3a78'); ci(c, w * 0.78, h * 0.22, h * 0.1, '#ffe58a', 0); const x = w / 2, y = h * 0.5, s = Math.min(w, h) * 0.26; c.beginPath(); c.moveTo(x - s, y + s * 1.3); c.lineTo(x - s, y); c.arc(x, y, s, Math.PI, 0); c.lineTo(x + s, y + s * 1.3); c.lineTo(x + s * 0.5, y + s); c.lineTo(x, y + s * 1.3); c.lineTo(x - s * 0.5, y + s); c.closePath(); paint(c, '#eef6ff', 0.8); rc(c, x - s * 0.5, y - s * 0.2, 1.4, 2, INK); rc(c, x + s * 0.2, y - s * 0.2, 1.4, 2, INK); },
    note(c, w, h) { rc(c, 0, 0, w, h, '#f2a541'); ln(c, [w * 0.42, h * 0.7, w * 0.42, h * 0.24, w * 0.7, h * 0.18, w * 0.7, h * 0.62], INK, 1.2); el(c, w * 0.34, h * 0.72, w * 0.1, h * 0.08, INK, 0); el(c, w * 0.62, h * 0.64, w * 0.1, h * 0.08, INK, 0); },
    leaf(c, w, h) { rc(c, 0, 0, w, h, '#eaf4d8'); c.save(); c.translate(w / 2, h * 0.56); c.rotate(-0.5); el(c, 0, 0, w * 0.2, h * 0.34, '#5cc46b', 0.8); ln(c, [0, h * 0.34, 0, -h * 0.3], '#3f8f4d', 0.9); c.restore(); },
    shoe(c, w, h) { rc(c, 0, 0, w, h, '#dbe6f2'); shoe(c, w / 2, h * 0.72, 'sneaker', '#e84855', Math.min(w / 13, h / 8)); },
    abstract(c, w, h) { rc(c, 0, 0, w, h, '#fdf0d5'); ci(c, w * 0.36, h * 0.4, h * 0.2, '#e84855', 0); rc(c, w * 0.48, h * 0.42, w * 0.34, h * 0.36, '#3d8bd9'); pg(c, [w * 0.16, h * 0.86, w * 0.4, h * 0.56, w * 0.62, h * 0.86], '#ffd23f', 0); },
    peak(c, w, h) { rc(c, 0, 0, w, h, '#bfe3f2'); pg(c, [0, h, w * 0.36, h * 0.2, w * 0.6, h * 0.62, w * 0.76, h * 0.42, w, h], '#5b7fa3', 0); pg(c, [w * 0.25, h * 0.42, w * 0.36, h * 0.2, w * 0.46, h * 0.4, w * 0.36, h * 0.5], WHITE, 0); },
    scissors(c, w, h) { rc(c, 0, 0, w, h, '#fff0f4'); ln(c, [w * 0.3, h * 0.2, w * 0.62, h * 0.66], INK, 1.2); ln(c, [w * 0.7, h * 0.2, w * 0.38, h * 0.66], INK, 1.2); ci(c, w * 0.34, h * 0.76, h * 0.1, null, 1.2, '#c9184a'); ci(c, w * 0.66, h * 0.76, h * 0.1, null, 1.2, '#c9184a'); },
    lines(c, w, h) { rc(c, 0, 0, w, h, '#2f3e46'); for (let i = 0; i < Math.floor(h / 3.2) - 1; i++) rc(c, 2, 2.4 + i * 3.2, (w - 4) * (0.5 + ((i * 37) % 5) / 10), 1.1, i ? al(WHITE, 0.75) : '#ffd23f'); },
  };
  // framed picture on the wall; x, y = top-left
  function picture(c, x, y, w, h, kind, frame) {
    rc(c, x + 0.8, y + h, w - 0.6, 1.4, al(INK, 0.18));
    bx(c, x, y, w, h, frame || WOOD_D, 1.2, 1.2);
    c.save(); c.translate(x + 2, y + 2); c.beginPath(); c.rect(0, 0, w - 4, h - 4); c.clip();
    (PIC[kind] || PIC.abstract)(c, w - 4, h - 4);
    c.restore();
    c.strokeStyle = al(INK, 0.55); c.lineWidth = 0.7; c.strokeRect(x + 2, y + 2, w - 4, h - 4);
  }
  // flat screen; x, y = top-left. kind picks the content
  function screen(c, x, y, w, h, kind, off) {
    bx(c, x, y, w, h, '#2b2230', 1.6, 1.3);
    const sx = x + 1.6, sy = y + 1.6, sw = w - 3.2, sh2 = h - 3.2;
    c.save(); c.beginPath(); c.rect(sx, sy, sw, sh2); c.clip();
    if (off) rc(c, sx, sy, sw, sh2, '#3a3346');
    else if (kind === 'bars') { const cols = ['#4cc9f0', '#5cc46b', '#ffd23f', '#ff8c42', '#e84855', '#9d4edd']; for (let i = 0; i < 6; i++) rc(c, sx + i * sw / 6, sy, sw / 6 + 0.5, sh2, cols[i]); }
    else if (kind === 'sunset') { c.fillStyle = Gfx.lin(c, 0, sy, 0, sy + sh2, [[0, '#3d5a80'], [0.6, '#ff8c42'], [1, '#ffd23f']]); c.fillRect(sx, sy, sw, sh2); ci(c, sx + sw * 0.5, sy + sh2 * 0.72, sh2 * 0.24, '#fff3b0', 0); pg(c, [sx, sy + sh2, sx, sy + sh2 * 0.8, sx + sw * 0.3, sy + sh2 * 0.6, sx + sw * 0.55, sy + sh2 * 0.86, sx + sw * 0.8, sy + sh2 * 0.66, sx + sw, sy + sh2 * 0.82, sx + sw, sy + sh2], '#22223b', 0); }
    else if (kind === 'wave') { rc(c, sx, sy, sw, sh2, '#14213d'); c.strokeStyle = '#00d4ff'; c.lineWidth = 1.2; c.beginPath(); for (let i = 0; i <= sw; i += 2) { const yy = sy + sh2 / 2 + Math.sin(i * 0.5) * sh2 * 0.28 * Math.sin(i * 0.11 + 1); if (i) c.lineTo(sx + i, yy); else c.moveTo(sx + i, yy); } c.stroke(); }
    else if (kind === 'lyrics') { rc(c, sx, sy, sw, sh2, '#1c1030'); for (let i = 0; i < 3; i++) rc(c, sx + sw * 0.12, sy + sh2 * (0.24 + i * 0.22), sw * (0.76 - i * 0.14), sh2 * 0.1, al(WHITE, 0.55)); }
    else rc(c, sx, sy, sw, sh2, '#4cc9f0');
    c.restore();
    if (!off) shine(c, sx, sy, sw, sh2, 0.16);
  }

  // ---------- food bits ----------
  function pretzel(c, x, y, s, col) {
    c.save(); c.translate(x, y); c.scale(s / 10, s / 10); c.lineCap = 'round'; c.lineJoin = 'round';
    const p = new Path2D('M-1 8C-9 6-11-3-6-7C-1-10 2-4 0 0C-1 3-4 7-7 9M1 8C9 6 11-3 6-7C1-10-2-4 0 0C1 3 4 7 7 9');
    c.strokeStyle = INK; c.lineWidth = 5.6; c.stroke(p);
    c.strokeStyle = col || '#c9722b'; c.lineWidth = 3; c.stroke(p);
    c.strokeStyle = al(WHITE, 0.3); c.lineWidth = 0.9; c.stroke(new Path2D('M-6.6-5.4C-3-8.6 0-5 -0.6-1.6'));
    c.fillStyle = WHITE; for (const q of [[-6, -3], [6, -4], [0, 2.4], [-3.4, 6.6], [3.4, 6.6], [4.4, -7.4]]) c.fillRect(q[0] - 0.8, q[1] - 0.8, 1.6, 1.6);
    c.restore();
  }
  function burgerSm(c, x, y, s) {                // x centre, y base, ~11 x 8 at s = 1
    s = s || 1;
    bx(c, x - 5 * s, y - 2.4 * s, 10 * s, 2.4 * s, '#e9a646', s, 0.8);
    bx(c, x - 5.4 * s, y - 4.2 * s, 10.8 * s, 2.2 * s, '#7a4526', s, 0.7);
    rc(c, x - 5.6 * s, y - 5 * s, 11.2 * s, 1.2 * s, '#ffd23f');
    c.beginPath(); c.moveTo(x - 5.8 * s, y - 5 * s);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(x - 5.8 * s + (i + 0.5) * 2.32 * s, y - 6.6 * s, x - 5.8 * s + (i + 1) * 2.32 * s, y - 5 * s);
    paint(c, '#5cc46b', 0.6);
    dome(c, x, y - 5.6 * s, 5.4 * s, 3.6 * s, -1, '#f2b25c', 0.8);
    c.fillStyle = CREAM; for (const q of [[-2.4, -7.4], [0.4, -8.2], [2.6, -7.2]]) c.fillRect(x + q[0] * s, y + q[1] * s, 1 * s, 0.7 * s);
  }
  function bowl(c, x, y, col, s, noodles) {       // x centre, y base
    s = s || 1;
    if (noodles) { dome(c, x, y - 4.6 * s, 4.6 * s, 2.2 * s, -1, '#ffe08a', 0.7); ln(c, [x + 1.6 * s, y - 5 * s, x + 5.4 * s, y - 10 * s], INK, 1.5); ln(c, [x + 1.6 * s, y - 5 * s, x + 5.4 * s, y - 10 * s], WOOD_L, 0.7); ln(c, [x + 2.8 * s, y - 5 * s, x + 6.8 * s, y - 9.4 * s], INK, 1.5); ln(c, [x + 2.8 * s, y - 5 * s, x + 6.8 * s, y - 9.4 * s], WOOD_L, 0.7); }
    c.beginPath(); c.moveTo(x - 5.6 * s, y - 4.6 * s); c.lineTo(x + 5.6 * s, y - 4.6 * s); c.quadraticCurveTo(x + 5 * s, y - 0.6 * s, x + 2.4 * s, y - 0.6 * s);
    c.lineTo(x - 2.4 * s, y - 0.6 * s); c.quadraticCurveTo(x - 5 * s, y - 0.6 * s, x - 5.6 * s, y - 4.6 * s); c.closePath(); paint(c, col, 0.9);
    rc(c, x - 4.6 * s, y - 3.8 * s, 9.2 * s, 0.9 * s, al(WHITE, 0.55));
    rc(c, x - 2.2 * s, y - 0.8 * s, 4.4 * s, 0.8 * s, sd(col, -0.3));
  }
  function scoop(c, x, y, r, col) { ci(c, x, y, r, col, 1); c.beginPath(); c.arc(x - r * 0.3, y - r * 0.3, r * 0.45, Math.PI, Math.PI * 1.6); c.strokeStyle = al(WHITE, 0.7); c.lineWidth = 0.9; c.stroke(); }
  function bigCone(c, x, y, s) {                 // x centre, y = tip of the cone
    pg(c, [x - 7 * s, y - 19 * s, x + 7 * s, y - 19 * s, x, y], '#e6ac5a', 1.3);
    c.save(); c.beginPath(); c.moveTo(x - 7 * s, y - 19 * s); c.lineTo(x + 7 * s, y - 19 * s); c.lineTo(x, y); c.closePath(); c.clip();
    c.strokeStyle = '#b97a35'; c.lineWidth = 0.8; c.beginPath();
    for (let i = -6; i < 7; i++) { c.moveTo(x + i * 4 * s, y - 20 * s); c.lineTo(x + i * 4 * s + 12 * s, y); c.moveTo(x + i * 4 * s, y - 20 * s); c.lineTo(x + i * 4 * s - 12 * s, y); }
    c.stroke(); c.restore();
    scoop(c, x - 4.4 * s, y - 22.5 * s, 5.8 * s, '#ff9ec7'); scoop(c, x + 4.6 * s, y - 22.5 * s, 5.8 * s, '#b8f2e6'); scoop(c, x, y - 29 * s, 5.8 * s, '#fff3c4');
    ci(c, x + 0.8 * s, y - 35 * s, 2 * s, '#e84855', 0.9); ln(c, [x + 0.8 * s, y - 36.6 * s, x + 2.6 * s, y - 39 * s], INK, 0.8);
    bx(c, x - 7.6 * s, y - 20.6 * s, 15.2 * s, 2.6 * s, '#f2c078', 1.3, 1);
  }
  function fruit(c, x, y, r, kind) {
    if (kind === 'orange') { ci(c, x, y - r, r, '#ff9f1c', 0.8); rc(c, x - 0.5, y - 2 * r - 0.4, 1, 1, '#3fa34d'); }
    else if (kind === 'apple') { ci(c, x, y - r, r, '#e84855', 0.8); ln(c, [x, y - 2 * r + 0.4, x + 0.8, y - 2 * r - 1.4], '#6b4f3a', 0.8); }
    else if (kind === 'lime') ci(c, x, y - r, r, '#8fdc7a', 0.8);
    else if (kind === 'lemon') el(c, x, y - r * 0.9, r * 1.2, r * 0.9, '#ffe14d', 0.8);
    else if (kind === 'tomato') { ci(c, x, y - r, r, '#f25f5c', 0.8); star(c, x, y - 2 * r + 0.6, 1.3, '#3fa34d', 0); }
    else if (kind === 'lettuce') { ci(c, x, y - r, r * 1.15, '#7bcf6e', 0.8); c.beginPath(); c.arc(x, y - r, r * 0.6, 0.4, 3.6); c.strokeStyle = '#4c9f50'; c.lineWidth = 0.8; c.stroke(); }
    else if (kind === 'plum') ci(c, x, y - r, r, '#9d4edd', 0.8);
    else if (kind === 'carrot') pg(c, [x - r * 0.5, y - r * 2, x + r * 0.5, y - r * 2, x, y], '#ff8c42', 0.8);
    else if (kind === 'melon') { el(c, x, y - r, r * 1.3, r, '#5cc46b', 0.8); ln(c, [x - r * 0.5, y - r * 1.8, x - r * 0.5, y - r * 0.2], '#3f8f4d', 0.8); ln(c, [x + r * 0.5, y - r * 1.8, x + r * 0.5, y - r * 0.2], '#3f8f4d', 0.8); }
  }
  function pineapple(c, x, y, s) {
    for (const a of [-0.5, 0, 0.5]) { c.save(); c.translate(x, y - 8 * s); c.rotate(a); pg(c, [-1.4 * s, 0, 1.4 * s, 0, 0, -6 * s], '#3fa34d', 0.7); c.restore(); }
    el(c, x, y - 4.6 * s, 3.4 * s, 4.6 * s, '#f2b632', 0.9);
    ln(c, [x - 2.4 * s, y - 6 * s, x + 2 * s, y - 2 * s], '#c98a1e', 0.6); ln(c, [x + 2.4 * s, y - 6 * s, x - 2 * s, y - 2 * s], '#c98a1e', 0.6);
  }
  // slanted produce crate; x = left
  function crate(c, x, y, w, h, kinds, seed, col) {
    const R = mulberry32(seed || 8), r = 2.6, n = Math.floor((w - 2) / (r * 2 - 0.4));
    for (let row = 1; row >= 0; row--) for (let i = 0; i < n - row; i++) fruit(c, x + 1.5 + r + row * r + i * (r * 2 - 0.4), y - h + 1.6 - row * 3.6, r, kinds[(i + row) % kinds.length]);
    void R;
    bx(c, x, y - h, w, h, col || WOOD, 1, 1.1);
    rc(c, x + 1, y - h * 0.55, w - 2, 1, sd(col || WOOD, -0.25));
    rc(c, x + 1, y - h + 1, w - 2, 1, al(WHITE, 0.3));
  }

  // ---------- music ----------
  function guitar(c, x, y, kind, col) {         // x centre, y = top of the head stock; hangs ~37 px down
    bx(c, x - 2, y, 4, 6, kind === 'electric' ? col : WOOD_D, 1, 1);
    bx(c, x - 1.1, y + 5, 2.2, 17, '#5a3d28', 0.4, 0.9);
    if (kind === 'electric') {
      c.beginPath(); c.moveTo(x - 1.6, y + 20); c.quadraticCurveTo(x - 4.6, y + 16.5, x - 5.8, y + 20.5); c.quadraticCurveTo(x - 5, y + 24, x - 6.4, y + 28);
      c.quadraticCurveTo(x - 7.4, y + 36.5, x, y + 37); c.quadraticCurveTo(x + 7.4, y + 36.5, x + 6.4, y + 28); c.quadraticCurveTo(x + 5.2, y + 24, x + 4.6, y + 21);
      c.quadraticCurveTo(x + 3.6, y + 18.6, x + 1.6, y + 21); c.closePath(); paint(c, col, 1.1);
      pg(c, [x - 0.4, y + 23, x + 3.8, y + 25.5, x + 3.6, y + 32.5, x - 2.4, y + 31], WHITE, 0.6);
      rc(c, x - 2.2, y + 26, 4.4, 1.3, INK); rc(c, x - 2.2, y + 29.6, 4.4, 1.3, INK);
    } else {
      ci(c, x, y + 23.5, 4.8, col, 1.1); ci(c, x, y + 31, 6.6, col, 1.1); rc(c, x - 3.6, y + 24.5, 7.2, 4, col);
      ci(c, x, y + 28, 2.1, '#3a2a22', 0.7); rc(c, x - 2.6, y + 33, 5.2, 1.3, '#5a3d28');
      c.beginPath(); c.arc(x - 1.4, y + 30, 4.2, 2.2, 3.6); c.strokeStyle = al(WHITE, 0.4); c.lineWidth = 0.9; c.stroke();
    }
    ln(c, [x - 0.5, y + 3, x - 0.5, y + 33], al(WHITE, 0.6), 0.5); ln(c, [x + 0.5, y + 3, x + 0.5, y + 33], al(WHITE, 0.6), 0.5);
  }
  function vinyl(c, x, y, r, label) {
    ci(c, x, y, r, '#2b2230', 1.1);
    c.strokeStyle = al(WHITE, 0.16); c.lineWidth = 0.7;
    c.beginPath(); c.arc(x, y, r * 0.78, 0, TAU); c.stroke(); c.beginPath(); c.arc(x, y, r * 0.58, 0, TAU); c.stroke();
    ci(c, x, y, r * 0.36, label || '#f2a541', 0.7); ci(c, x, y, 0.8, INK, 0);
  }
  function speaker(c, x, y, w, h, col) {         // x = left
    bx(c, x, y - h, w, h, col || '#3a3346', 2, 1.3);
    rc(c, x + 1.2, y - h + 1.2, w - 2.4, 1.2, al(WHITE, 0.14));
    const r = Math.min(w * 0.34, h * 0.24);
    ci(c, x + w / 2, y - h * 0.3, r, '#231d2b', 1); ci(c, x + w / 2, y - h * 0.3, r * 0.45, '#5b536b', 0.7);
    ci(c, x + w / 2, y - h * 0.72, r * 0.62, '#231d2b', 1); ci(c, x + w / 2, y - h * 0.72, r * 0.26, '#5b536b', 0.6);
  }

  // ---------- sport, shoes, toys ----------
  function ball(c, x, y, r, kind) {
    if (kind === 'basket') { ci(c, x, y, r, '#f77f00', 1); c.strokeStyle = INK; c.lineWidth = 0.7; c.beginPath(); c.moveTo(x - r, y); c.lineTo(x + r, y); c.moveTo(x, y - r); c.lineTo(x, y + r); c.stroke(); c.beginPath(); c.arc(x - r * 1.3, y, r, -0.9, 0.9); c.stroke(); c.beginPath(); c.arc(x + r * 1.3, y, r, Math.PI - 0.9, Math.PI + 0.9); c.stroke(); }
    else if (kind === 'foot') { ci(c, x, y, r, WHITE, 1); star(c, x, y, r * 0.46, INK, 0, 5, 0.8); c.fillStyle = INK; for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * TAU / 5 + 0.63; c.beginPath(); c.arc(x + Math.cos(a) * r * 0.86, y + Math.sin(a) * r * 0.86, r * 0.2, 0, TAU); c.fill(); } ci(c, x, y, r, null, 1); }
    else if (kind === 'tennis') { ci(c, x, y, r, '#d6f24a', 0.9); c.strokeStyle = WHITE; c.lineWidth = 0.8; c.beginPath(); c.arc(x - r * 1.1, y, r, -0.8, 0.8); c.stroke(); c.beginPath(); c.arc(x + r * 1.1, y, r, Math.PI - 0.8, Math.PI + 0.8); c.stroke(); }
    else if (kind === 'beach') { ci(c, x, y, r, WHITE, 1); const cols = ['#e84855', '#ffd23f', '#3d8bd9']; for (let i = 0; i < 3; i++) { c.beginPath(); c.moveTo(x, y); c.arc(x, y, r, i * TAU / 3, i * TAU / 3 + TAU / 6); c.closePath(); c.fillStyle = cols[i]; c.fill(); } ci(c, x, y, r, null, 1); ci(c, x, y, r * 0.2, WHITE, 0); }
    else { ci(c, x, y, r, '#3d8bd9', 1); c.strokeStyle = '#ffd23f'; c.lineWidth = 1; c.beginPath(); c.arc(x, y - r * 1.2, r * 1.3, 0.6, 2.54); c.stroke(); c.beginPath(); c.arc(x, y + r * 1.2, r * 1.3, 3.74, 5.68); c.stroke(); }
  }
  // side view shoe: x centre, y = sole bottom, ~12 x 7 at s = 1, toe to the right
  function shoe(c, x, y, kind, col, s) {
    s = s || 1;
    c.save(); c.translate(x, y); c.scale(s, s);
    if (kind === 'boot') {
      c.beginPath(); c.moveTo(-5, -1.4); c.lineTo(-5, -9.5); c.lineTo(-0.6, -9.5); c.lineTo(-0.4, -5); c.quadraticCurveTo(4.8, -4.6, 5.6, -1.4); c.closePath(); paint(c, col, 0.9);
      rc(c, -5, -9.5, 4.4, 1.6, sd(col, 0.3));
      bx(c, -5.6, -1.8, 11.6, 1.8, '#5a4636', 0.6, 0.8);
    } else if (kind === 'heel') {
      c.beginPath(); c.moveTo(-5, -6.6); c.quadraticCurveTo(-3.4, -3, 1.6, -2); c.quadraticCurveTo(5, -1.8, 5.8, -0.2); c.lineTo(0.6, -0.2); c.quadraticCurveTo(-2, -1, -3.4, -3.2); c.lineTo(-4, -0.1); c.lineTo(-5.2, -0.1); c.closePath(); paint(c, col, 0.9);
    } else if (kind === 'loafer') {
      c.beginPath(); c.moveTo(-5.4, -1.4); c.lineTo(-5.4, -4.6); c.quadraticCurveTo(-2, -5.4, -0.6, -3.6); c.quadraticCurveTo(4.8, -3.6, 5.8, -1.4); c.closePath(); paint(c, col, 0.9);
      bx(c, -5.8, -1.6, 12, 1.6, '#3a2a22', 0.6, 0.8);
    } else {
      c.beginPath(); c.moveTo(-5.4, -1.6); c.lineTo(-5.6, -6.4); c.lineTo(-2.6, -6.6); c.quadraticCurveTo(-1.6, -4.4, 1, -4); c.quadraticCurveTo(5.2, -3.6, 6, -1.6); c.closePath(); paint(c, col, 0.9);
      pg(c, [-0.6, -4.2, 1, -4, 2.6, -1.8, -0.4, -1.8], al(WHITE, 0.75), 0);
      rc(c, -3.6, -4, 2.4, 1, al(WHITE, 0.8));
      bx(c, -5.9, -1.9, 12.2, 1.9, WHITE, 0.9, 0.8);
    }
    c.restore();
  }
  function teddy(c, x, y, s) {
    const f = '#c98a4b', d = '#a86e3a';
    ci(c, x - 4 * s, y - 2 * s, 2.2 * s, d, 0.8); ci(c, x + 4 * s, y - 2 * s, 2.2 * s, d, 0.8);
    el(c, x, y - 4.6 * s, 4.4 * s, 4.8 * s, f, 0.9); el(c, x, y - 4 * s, 2.4 * s, 2.8 * s, '#f0d2a8', 0);
    ci(c, x - 3.4 * s, y - 12.6 * s, 1.6 * s, d, 0.8); ci(c, x + 3.4 * s, y - 12.6 * s, 1.6 * s, d, 0.8);
    ci(c, x, y - 10.6 * s, 3.8 * s, f, 0.9); el(c, x, y - 9.6 * s, 1.7 * s, 1.3 * s, '#f0d2a8', 0);
    c.fillStyle = INK; c.fillRect(x - 1.9 * s, y - 11.6 * s, 0.9 * s, 0.9 * s); c.fillRect(x + 1 * s, y - 11.6 * s, 0.9 * s, 0.9 * s); c.fillRect(x - 0.5 * s, y - 10.2 * s, 1 * s, 0.7 * s);
  }
  function robot(c, x, y, s) {
    rc(c, x - 2.6 * s, y - 3 * s, 1.8 * s, 3 * s, '#7f8c9b'); rc(c, x + 0.8 * s, y - 3 * s, 1.8 * s, 3 * s, '#7f8c9b');
    bx(c, x - 3.6 * s, y - 9 * s, 7.2 * s, 6.4 * s, '#4cc9f0', 1, 0.9); rc(c, x - 2 * s, y - 7.6 * s, 4 * s, 2 * s, '#ffd23f');
    ln(c, [x - 3.6 * s, y - 7.6 * s, x - 5.4 * s, y - 5 * s], INK, 1.1); ln(c, [x + 3.6 * s, y - 7.6 * s, x + 5.4 * s, y - 5 * s], INK, 1.1);
    bx(c, x - 3 * s, y - 13.6 * s, 6 * s, 4.6 * s, STEEL_L, 1, 0.9);
    c.fillStyle = INK; c.fillRect(x - 1.8 * s, y - 12.2 * s, 1.1 * s, 1.1 * s); c.fillRect(x + 0.7 * s, y - 12.2 * s, 1.1 * s, 1.1 * s);
    ln(c, [x, y - 13.6 * s, x, y - 15.4 * s], INK, 0.8); ci(c, x, y - 15.8 * s, 0.9 * s, '#e84855', 0.5);
  }
  function rocketToy(c, x, y, s) {
    pg(c, [x - 2.8 * s, y - 3 * s, x - 5.4 * s, y, x - 2.8 * s, y - 7 * s], '#e84855', 0.8); pg(c, [x + 2.8 * s, y - 3 * s, x + 5.4 * s, y, x + 2.8 * s, y - 7 * s], '#e84855', 0.8);
    c.beginPath(); c.moveTo(x - 3 * s, y - 1 * s); c.lineTo(x - 3 * s, y - 9 * s); c.quadraticCurveTo(x - 2.6 * s, y - 14 * s, x, y - 16 * s); c.quadraticCurveTo(x + 2.6 * s, y - 14 * s, x + 3 * s, y - 9 * s); c.lineTo(x + 3 * s, y - 1 * s); c.closePath(); paint(c, WHITE, 0.9);
    ci(c, x, y - 9 * s, 1.6 * s, '#4cc9f0', 0.7); rc(c, x - 2.6 * s, y - 4 * s, 5.2 * s, 1.2 * s, '#e84855');
  }
  function duck(c, x, y, s) {
    el(c, x - 0.6 * s, y - 3.4 * s, 4.6 * s, 3.4 * s, '#ffd23f', 0.9); ci(c, x + 2.6 * s, y - 7.4 * s, 2.8 * s, '#ffd23f', 0.9);
    pg(c, [x + 4.8 * s, y - 7.6 * s, x + 7.2 * s, y - 6.8 * s, x + 4.8 * s, y - 6 * s], '#ff8c42', 0.7);
    c.fillStyle = INK; c.fillRect(x + 2.8 * s, y - 8.4 * s, 0.9 * s, 0.9 * s);
  }
  function blocks(c, x, y, s) {
    bx(c, x - 6 * s, y - 5 * s, 5.6 * s, 5 * s, '#e84855', 0.6, 0.8); bx(c, x + 0.4 * s, y - 5 * s, 5.6 * s, 5 * s, '#3d8bd9', 0.6, 0.8);
    bx(c, x - 2.8 * s, y - 10 * s, 5.6 * s, 5 * s, '#ffd23f', 0.6, 0.8);
    star(c, x, y - 7.4 * s, 1.6 * s, WHITE, 0); ci(c, x - 3.2 * s, y - 2.5 * s, 1.2 * s, WHITE, 0); rc(c, x + 2.2 * s, y - 3.6 * s, 2 * s, 2 * s, WHITE);
  }
  function rings(c, x, y, s) {
    ln(c, [x, y, x, y - 12 * s], INK, 1.6);
    const cols = ['#9d4edd', '#3d8bd9', '#5cc46b', '#ffd23f', '#e84855'];
    for (let i = 0; i < 5; i++) bx(c, x - (5.4 - i * 0.8) * s, y - (i + 1) * 2.2 * s, (10.8 - i * 1.6) * s, 2.2 * s, cols[i], 1.1 * s, 0.7);
    ci(c, x, y - 12.4 * s, 1.3 * s, '#ff8c42', 0.7);
  }
  function toyCar(c, x, y, s, col) {
    bx(c, x - 6 * s, y - 4.6 * s, 12 * s, 3.4 * s, col || '#e84855', 1.4, 0.9);
    pg(c, [x - 3.4 * s, y - 4.4 * s, x - 2 * s, y - 7.4 * s, x + 2.6 * s, y - 7.4 * s, x + 4 * s, y - 4.4 * s], col || '#e84855', 0.9);
    rc(c, x - 1.6 * s, y - 6.8 * s, 3.8 * s, 2 * s, GLASS);
    ci(c, x - 3.4 * s, y - 1.4 * s, 1.5 * s, INK, 0); ci(c, x + 3.4 * s, y - 1.4 * s, 1.5 * s, INK, 0);
  }
  function horse(c, x, y, s) {                   // rocking horse, x centre, y floor
    c.beginPath(); c.moveTo(x - 11 * s, y - 3.4 * s); c.quadraticCurveTo(x, y + 2.4 * s, x + 11 * s, y - 3.4 * s);
    c.strokeStyle = INK; c.lineWidth = 3.4; c.stroke(); c.strokeStyle = '#e84855'; c.lineWidth = 1.8; c.stroke();
    ln(c, [x - 5 * s, y - 10 * s, x - 6.4 * s, y - 2 * s], INK, 3); ln(c, [x - 5 * s, y - 10 * s, x - 6.4 * s, y - 2 * s], '#e3c093', 1.6);
    ln(c, [x + 4 * s, y - 10 * s, x + 5.6 * s, y - 2 * s], INK, 3); ln(c, [x + 4 * s, y - 10 * s, x + 5.6 * s, y - 2 * s], '#e3c093', 1.6);
    bx(c, x - 7.6 * s, y - 14.6 * s, 14 * s, 6 * s, '#e3c093', 3 * s, 1.1);
    pg(c, [x + 3 * s, y - 13 * s, x + 6 * s, y - 21 * s, x + 11.4 * s, y - 18.6 * s, x + 10.6 * s, y - 15.6 * s, x + 7.6 * s, y - 16.4 * s, x + 6.4 * s, y - 10.4 * s], '#e3c093', 1.1);
    pg(c, [x + 3.4 * s, y - 14 * s, x + 5.6 * s, y - 21.4 * s, x + 7 * s, y - 20.4 * s, x + 5.4 * s, y - 13.4 * s], '#8f6239', 0.7);
    c.fillStyle = INK; c.fillRect(x + 8.6 * s, y - 18.8 * s, 1 * s, 1 * s);
    bx(c, x - 3.4 * s, y - 15.6 * s, 5.6 * s, 2.6 * s, '#3d8bd9', 1, 0.8);
    c.beginPath(); c.moveTo(x - 7.4 * s, y - 13 * s); c.quadraticCurveTo(x - 11.6 * s, y - 12 * s, x - 10.6 * s, y - 7.4 * s); c.strokeStyle = INK; c.lineWidth = 2.6; c.stroke(); c.strokeStyle = '#8f6239'; c.lineWidth = 1.2; c.stroke();
  }

  // ---------- misc furniture ----------
  function mirror(c, x, y, w, h, frame, bulbs) {  // x, y = top-left
    bx(c, x, y, w, h, frame || GOLD, 3, 1.2);
    bx(c, x + 1.8, y + 1.8, w - 3.6, h - 3.6, '#d9f1f8', 2, 0.8);
    shine(c, x + 2, y + 2, w - 4, h - 4, 0.6);
    if (bulbs) for (let i = 0; i < bulbs; i++) ci(c, x + (i + 0.5) * w / bulbs, y - 2.4, 1.5, LAMP, 0.7);
  }
  function curtain(c, x, y, w, h, col, side) {    // x = left, y = top; side -1 gathers left, +1 right
    const dk = sd(col, -0.2);
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + w, y);
    if (side < 0) { c.quadraticCurveTo(x + w * 0.9, y + h * 0.5, x + w * 0.35, y + h * 0.66); c.quadraticCurveTo(x + w * 0.7, y + h * 0.82, x + w * 0.75, y + h); c.lineTo(x, y + h); }
    else { c.lineTo(x + w, y + h); c.lineTo(x + w * 0.25, y + h); c.quadraticCurveTo(x + w * 0.3, y + h * 0.82, x + w * 0.65, y + h * 0.66); c.quadraticCurveTo(x + w * 0.1, y + h * 0.5, x, y); }
    c.closePath(); paint(c, col, 1.2);
    c.strokeStyle = dk; c.lineWidth = 0.9; c.beginPath();
    for (let i = 1; i < 4; i++) { const px = side < 0 ? x + w * 0.2 * i : x + w - w * 0.2 * i; c.moveTo(px, y + 2); c.quadraticCurveTo(px + side * 1.5, y + h * 0.35, side < 0 ? x + w * 0.3 : x + w * 0.7, y + h * 0.64); }
    c.stroke();
    bx(c, side < 0 ? x + w * 0.2 : x + w * 0.5, y + h * 0.63, w * 0.3, 2.6, GOLD, 1, 0.8);
  }
  // a door leaf with frame; x = left, y = floor. o: { col, frame, win: 'port'|'panel'|null, knob: side }
  function door(c, x, y, w, h, o) {
    const col = o.col, fr = o.frame || sd(col, -0.3);
    bx(c, x - 2, y - h - 2, w + 4, h + 2, fr, [2.5, 2.5, 0, 0], 1.2);
    bx(c, x, y - h, w, h, col, [1.5, 1.5, 0, 0], 1.1);
    rc(c, x + 1, y - h + 1, 1.2, h - 2, al(WHITE, 0.18));
    if (o.win === 'port') { ci(c, x + w / 2, y - h * 0.72, Math.min(w * 0.3, 6.5), o.glass || '#1f2a4a', 1.1, o.rim || INK); }
    else if (o.win === 'panel') { c.strokeStyle = sd(col, -0.2); c.lineWidth = 1; Gfx.rrPath(c, x + 3, y - h + 4, w - 6, h * 0.4, 1.5); c.stroke(); Gfx.rrPath(c, x + 3, y - h * 0.5, w - 6, h * 0.36, 1.5); c.stroke(); }
    rc(c, x + 0.8, y - 4.6, w - 1.6, 3.6, o.kick || STEEL);
    const kx = o.knob > 0 ? x + w - 3.6 : x + 3.6;
    if (o.bar) bx(c, kx - 1, y - h * 0.56, 2, h * 0.3, o.bar, 1, 0.8);
    else ci(c, kx, y - h * 0.45, 1.5, o.knobCol || GOLD, 0.8);
  }
  function clock(c, x, y, r, col) {
    ci(c, x, y, r, col || WOOD_D, 1.1); ci(c, x, y, r - 1.7, CREAM, 0.7);
    ln(c, [x, y, x, y - r * 0.56], INK, 1); ln(c, [x, y, x + r * 0.42, y + r * 0.14], INK, 1);
  }
  function trophy(c, x, y, s) {
    bx(c, x - 2.6 * s, y - 2 * s, 5.2 * s, 2 * s, WOOD_D, 0.5, 0.7); rc(c, x - 0.8 * s, y - 4.4 * s, 1.6 * s, 2.6 * s, GOLD_D);
    c.beginPath(); c.arc(x - 3.2 * s, y - 7.6 * s, 1.7 * s, 0.6, TAU - 1.4); c.strokeStyle = INK; c.lineWidth = 0.9; c.stroke();
    c.beginPath(); c.arc(x + 3.2 * s, y - 7.6 * s, 1.7 * s, Math.PI + 1.4, Math.PI - 0.6 + TAU); c.stroke();
    c.beginPath(); c.moveTo(x - 3.2 * s, y - 10.4 * s); c.lineTo(x + 3.2 * s, y - 10.4 * s); c.quadraticCurveTo(x + 3 * s, y - 4.4 * s, x, y - 4.2 * s); c.quadraticCurveTo(x - 3 * s, y - 4.4 * s, x - 3.2 * s, y - 10.4 * s); c.closePath(); paint(c, GOLD, 0.9);
    rc(c, x - 1.8 * s, y - 9.6 * s, 1 * s, 3.4 * s, GOLD_L);
  }
  function ladder(c, x0, y0, x1, y1, col) {       // leaning ladder between the foot (x0,y0) and top (x1,y1)
    const dx = 5;
    for (const o of [0, dx]) { ln(c, [x0 + o, y0, x1 + o, y1], INK, 2.6); ln(c, [x0 + o, y0, x1 + o, y1], col || WOOD_L, 1.2); }
    const n = Math.round((y0 - y1) / 8);
    for (let i = 1; i < n; i++) { const t = i / n; ln(c, [lerp(x0, x1, t), lerp(y0, y1, t), lerp(x0, x1, t) + dx, lerp(y0, y1, t)], INK, 1.3); }
  }
  // "OUT OF ORDER" tag hanging from (x, y)
  function oooTag(c, x, y, rot) {
    c.save(); c.translate(x, y); c.rotate(rot === undefined ? -0.08 : rot);
    ln(c, [-7, 0, 0, -6, 7, 0], INK, 0.9);
    ci(c, 0, -6, 1.1, STEEL_D, 0.6);
    bx(c, -15, 0, 30, 15, '#ffd23f', 2, 1.3);
    rc(c, -13.6, 1.4, 27.2, 2, '#e84855');
    c.font = '700 5px ' + FONT; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = INK;
    c.fillText('OUT OF', 0, 6.6); c.fillText('ORDER', 0, 11.6);
    c.restore();
  }

  // ============================================================
  // SHOPS — one entry per ITEMS key.
  //   room: true  -> drawn inside the shared room frame (frame = room() options)
  //   back(c, e) / front(c, e) / hang(c, e) (lamps etc., after the sign) / live(c, e, t, it)
  //   e = { type, d, a (art colours), W, L (level), kx (keeper x | null), spots, trim, full, def }
  // ============================================================
  function awning(c, x, y, w, h, cols) {         // x = left, y = top
    const n = Math.max(3, Math.round(w / 7)), sw = w / n, vy = y + h * 0.58;
    for (let i = 0; i < n; i++) {
      const a = x + i * sw, col = cols[i % cols.length], t0 = i / n, t1 = (i + 1) / n;
      pg(c, [x + 4 + (w - 8) * t0, y, x + 4 + (w - 8) * t1, y, a + sw, vy, a, vy], col, 0);
      c.beginPath(); c.moveTo(a, vy); c.lineTo(a + sw, vy); c.lineTo(a + sw, vy + h * 0.14); c.arc(a + sw / 2, vy + h * 0.14, sw / 2, 0, Math.PI); c.closePath();
      paint(c, sd(col, -0.08), 0.9);
    }
    pg(c, [x + 4, y, x + w - 4, y, x + w, vy, x, vy], null, 1.2);
    rc(c, x + 5, y + 0.7, w - 10, 1, al(WHITE, 0.35));
  }
  function wheel(c, x, y, r, col) {
    ci(c, x, y, r, '#4a4058', 1.2); ci(c, x, y, r - 1.9, col || WOOD_L, 0.8);
    c.strokeStyle = sd(col || WOOD_L, -0.3); c.lineWidth = 0.9; c.beginPath();
    for (let i = 0; i < 4; i++) { const a = i * Math.PI / 4 + 0.3; c.moveTo(x - Math.cos(a) * (r - 2), y - Math.sin(a) * (r - 2)); c.lineTo(x + Math.cos(a) * (r - 2), y + Math.sin(a) * (r - 2)); }
    c.stroke(); ci(c, x, y, 1.5, GOLD, 0.7);
  }
  function espresso(c, x, y) {                   // x = left, y = counter top
    rc(c, x + 2.5, y - 16.4, 2.6, 2.4, WHITE); rc(c, x + 6.4, y - 16.4, 2.6, 2.4, WHITE);
    bx(c, x - 0.6, y - 14.4, 14.2, 2.4, STEEL_L, 1, 0.9);
    bx(c, x, y - 12.4, 13, 12.4, '#c94b4b', 1.6, 1.2);
    rc(c, x + 1.2, y - 11.2, 10.6, 1.2, al(WHITE, 0.3));
    bx(c, x + 1.6, y - 8, 9.8, 4.6, '#3a3346', 0.8, 0.7);
    rc(c, x + 3, y - 4.6, 2, 1.6, STEEL_L); rc(c, x + 7.6, y - 4.6, 2, 1.6, STEEL_L);
    ci(c, x + 10.4, y - 10, 1.2, CREAM, 0.6);
    bx(c, x + 0.8, y - 1.8, 11.4, 1.8, STEEL_D, 0.6, 0.7);
  }
  function cakeDome(c, x, y) {                   // x centre, y = counter top
    rc(c, x - 0.9, y - 2.6, 1.8, 2.6, STEEL_D); bx(c, x - 5.6, y - 3.8, 11.2, 1.6, STEEL_L, 0.8, 0.8);
    pg(c, [x - 3.6, y - 3.8, x + 3.4, y - 3.8, x + 3.4, y - 7.8, x - 1.6, y - 7.8], '#ffc2d4', 0.7); rc(c, x - 2.6, y - 6.2, 6, 1, '#fff3c4');
    ci(c, x + 1.4, y - 8.4, 1, '#e84855', 0.5);
    dome(c, x, y - 3.8, 5.2, 7.2, -1, al(GLASS, 0.45), 0.9); ln(c, [x - 3, y - 7.4, x - 1.6, y - 9.4], al(WHITE, 0.8), 0.9);
    ci(c, x, y - 11.4, 1, STEEL_D, 0.6);
  }
  function steamPuffs(c, x, y, t, n, rise, col) {
    c.fillStyle = col || WHITE;
    for (let i = 0; i < n; i++) {
      const p = (t * 0.45 + i / n) % 1;
      c.globalAlpha = (1 - p) * 0.55 * Math.min(1, p * 6);
      c.beginPath(); c.arc(x + Math.sin(p * 7 + i * 2.4) * 2.2, y - p * (rise || 15), 1.5 + p * 2.6, 0, TAU); c.fill();
    }
    c.globalAlpha = 1;
  }
  function candle(c, x, y, lit) {                // x centre, y base
    rc(c, x - 2, y - 1.2, 4, 1.2, GOLD_D); bx(c, x - 0.9, y - 6, 1.8, 5, CREAM, 0.4, 0.6);
    if (lit !== false) { glow(c, x, y - 7.6, 6, LAMP, 0.6); el(c, x, y - 7.6, 1, 1.7, '#ffb703', 0); }
  }
  function wineGlass(c, x, y) {
    ln(c, [x, y, x, y - 3.4], al(INK, 0.8), 0.8); ln(c, [x - 1.5, y, x + 1.5, y], al(INK, 0.8), 0.8);
    dome(c, x, y - 6.4, 1.9, 3, 1, al('#b03a48', 0.9), 0.6);
  }
  function sconce(c, x, y, col) {                // wall lamp, x centre, y = lamp centre
    glow(c, x, y - 2, 13, LAMP, 0.5);
    bx(c, x - 1.2, y, 2.4, 5, col || GOLD_D, 0.6, 0.7);
    pg(c, [x - 3.6, y - 5.4, x + 3.6, y - 5.4, x + 2.2, y + 0.6, x - 2.2, y + 0.6], '#fff3c4', 0.9);
  }
  function chandelier(c, x, drop, arms) {
    const y0 = TOP + CORN, y = y0 + drop;
    ln(c, [x, y0, x, y - 8], INK, 2.2); ln(c, [x, y0, x, y - 8], GOLD, 1);
    glow(c, x, y - 6, 24, LAMP, 0.5);
    ci(c, x, y - 8, 2.4, GOLD, 0.9);
    for (let i = 0; i < arms; i++) {
      const dx = (i - (arms - 1) / 2) * 8.4;
      c.beginPath(); c.moveTo(x, y - 7); c.quadraticCurveTo(x + dx * 0.6, y + 1.5, x + dx, y - 3.4);
      c.strokeStyle = INK; c.lineWidth = 2.4; c.stroke(); c.strokeStyle = GOLD; c.lineWidth = 1.1; c.stroke();
      rc(c, x + dx - 1.7, y - 4.2, 3.4, 1.2, GOLD_D); bx(c, x + dx - 0.8, y - 8.4, 1.6, 4.4, CREAM, 0.3, 0.5);
      el(c, x + dx, y - 9.8, 0.9, 1.5, '#ffb703', 0);
    }
    pg(c, [x - 1.6, y - 5.6, x + 1.6, y - 5.6, x, y - 1], GLASS, 0.7);
  }
  function blender(c, x, y, col) {               // x centre, y = counter top
    bx(c, x - 3.8, y - 5, 7.6, 5, '#5b6078', 1, 0.9); ci(c, x, y - 2.4, 1.1, '#ffd23f', 0.5);
    pg(c, [x - 3.8, y - 15.4, x + 3.8, y - 15.4, x + 2.8, y - 5, x - 2.8, y - 5], al(GLASS, 0.9), 0.9);
    pg(c, [x - 3.4, y - 11.6, x + 3.4, y - 11.6, x + 2.8, y - 5.4, x - 2.8, y - 5.4], col, 0);
    bx(c, x - 4.2, y - 17, 8.4, 2, '#3a3346', 0.8, 0.7); ln(c, [x - 2.4, y - 13.6, x - 2, y - 7], al(WHITE, 0.7), 0.8);
  }
  function dispenser(c, x, y, col) {             // juice tank, x centre
    bx(c, x - 4.6, y - 4.6, 9.2, 4.6, STEEL, 0.8, 0.9); rc(c, x - 0.8, y - 3, 1.6, 2.4, STEEL_D);
    bx(c, x - 4.2, y - 17, 8.4, 12.6, al(GLASS, 0.9), 1.6, 0.9);
    bx(c, x - 3.6, y - 13.4, 7.2, 8.6, col, 1.2, 0);
    ci(c, x - 1.4, y - 10, 0.8, al(WHITE, 0.7), 0); ci(c, x + 1.4, y - 7.6, 0.6, al(WHITE, 0.7), 0);
    bx(c, x - 4.8, y - 18.6, 9.6, 2.2, STEEL_D, 0.8, 0.7);
  }
  function pot(c, x, y) {                        // big stock pot, x centre, y = counter top
    rc(c, x - 8.4, y - 8.6, 2.2, 1.4, STEEL_D); rc(c, x + 6.2, y - 8.6, 2.2, 1.4, STEEL_D);
    bx(c, x - 6.4, y - 11, 12.8, 11, STEEL, 1.6, 1.1);
    rc(c, x - 5.2, y - 9.6, 1.4, 8, al(WHITE, 0.5));
    bx(c, x - 7, y - 12.4, 14, 2.4, STEEL_L, 1, 0.9);
  }
  function lectern(c, x) {                       // maitre d' stand, x centre, front layer
    c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(x, -0.4, 11, 1.7, 0, 0, TAU); c.fill();
    bx(c, x - 8, -2.6, 16, 2.6, '#3a2430', 1, 1);
    bx(c, x - 6, -22, 12, 20, '#5a3040', 1, 1.2);
    Gfx.rrPath(c, x - 4, -19.6, 8, 14, 1); c.strokeStyle = GOLD; c.lineWidth = 0.9; c.stroke();
    c.save(); c.translate(x, -12.6); c.rotate(-0.5); el(c, 0, 0, 1.5, 4.2, GOLD_L, 0.6); ln(c, [0, 4.4, 0, -4], GOLD_D, 0.6); c.restore();
    pg(c, [x - 9, -22, x + 9, -25.6, x + 9, -23.2, x - 9, -19.6], '#7a4658', 1.1);
    pg(c, [x - 6, -23.4, x + 6, -25.8, x + 6, -27, x - 6, -24.6], CREAM, 0.7);
  }
  // the fill density of shelves by level
  const FULL = [0, 0.7, 0.88, 1];

  const DEFS = {};

  // ------------------------------------------------------------ FOOD
  DEFS.pretzel = {
    room: true, icon: 'pretzel',
    frame: { wall: '#fdebc8', pattern: PAT.stripes('#f9ddb0', 12, 6), wain: '#b8693a', wainKind: 'bead', floor: '#dcb98d', floorKind: 'wood' },
    back(c, e) {
      const x = e.kx, L = e.L, ac = e.a.accent;
      picture(c, 5.5, -60, 12, 17, 'lines', WOOD_D);
      wallShelf(c, 54.5, -46, 13, WOOD, (cc, sx, sy) => { bottle(cc, sx + 3.4, sy, 9.5, '#ffd23f'); bottle(cc, sx + 8.4, sy, 9.5, '#e84855'); });
      if (L >= 2) { potPlant(c, 11.5, -66, 0.72, 'bush'); jar(c, 61, -55, 5, 6.4, '#fff3c4', '#e84855'); }
      ln(c, [x - 20, -62, x - 20, -FL], INK, 2.6); ln(c, [x - 20, -62, x - 20, -FL], STEEL_L, 1.2);
      ln(c, [x + 20, -62, x + 20, -FL], INK, 2.6); ln(c, [x + 20, -62, x + 20, -FL], STEEL_L, 1.2);
      ln(c, [x - 20, -60, x + 20, -60], INK, 2.2); ln(c, [x - 20, -60, x + 20, -60], WOOD_D, 1);
      const hang = L >= 2 ? [-13.5, -4.5, 4.5, 13.5] : [-11, 0, 11];
      for (const dx of hang) { ln(c, [x + dx, -60, x + dx, -57], INK, 0.9); pretzel(c, x + dx, -52.4, L >= 2 ? 7.4 : 8.4, L >= 3 && dx > 0 && dx < 6 ? '#e3a02f' : ac); }
      awning(c, x - 27, -77, 54, 14.5, [ac, CREAM]);
    },
    front(c, e) {
      const x = e.kx, ac = e.a.accent;
      c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(x, -0.4, 21, 1.8, 0, 0, TAU); c.fill();
      ln(c, [x - 17, -17.5, x - 23, -24], INK, 2.6); ln(c, [x - 17, -17.5, x - 23, -24], WOOD_D, 1.2);
      bx(c, x - 17, -21, 34, 14.5, ac, [0, 0, 2.5, 2.5], 1.3);
      bx(c, x - 13.5, -17.6, 27, 8, CREAM, 2, 0.9);
      pretzel(c, x, -13.6, 5.6, ac);
      wheel(c, x - 11, -6.6, 6.6); wheel(c, x + 11, -6.6, 6.6);
      bx(c, x - 18.5, -23.6, 37, 3.6, WOOD_L, 1.4, 1.3);
      bx(c, x + 3, -32.5, 14, 9, al(GLASS, 0.7), 1.4, 1);
      pretzel(c, x + 7, -27.4, 4.6, ac); pretzel(c, x + 13, -27.4, 4.6, ac);
      ln(c, [x + 4.6, -31, x + 6.8, -25.4], al(WHITE, 0.8), 0.9);
      if (e.L >= 2) { bottle(c, x - 12.5, -23.6, 8, '#ffd23f'); bottle(c, x - 8.4, -23.6, 8, '#e84855'); }
      else jar(c, x - 11.5, -23.6, 5, 5.4, '#fff3c4', '#b8693a');
    },
  };

  DEFS.cafe = {
    room: true, icon: 'coffee', bunt: 'lights',
    frame: { wall: '#efe0cf', pattern: PAT.bricks('#e3cdb6', 14, 7), wain: '#7b4b2a', wainKind: 'panel', floor: '#c79a6b', floorKind: 'wood' },
    back(c, e) {
      const L = e.L, f = e.full;
      picture(c, 5.5, -76, 24, 26, 'lines', WOOD_D);
      wallShelf(c, 32, -57, 15, WOOD_L, FILL.mugs, 6, 3, 1);
      if (L >= 2) wallShelf(c, 32, -70, 15, WOOD_L, FILL.jars, 8, 5, 1);
      picture(c, 52, -72, 17, 19, 'cup', '#5a3620');
      picture(c, 80, -72, 17, 19, L >= 2 ? 'bean' : 'leaf', '#5a3620');
      if (L >= 2) potPlant(c, 74.5, -42, 0.8, 'fern', '#f4f1ea');
      if (L >= 3) clock(c, 74.5, -64, 5.4, GOLD_D);
      void f;
      seating(c, e, { seat: 'stool', col: '#c94b4b', table: 'round', tcol: WOOD_L, deco: (cc, tx0, ty) => { mug(cc, tx0 - 2.4, ty + 1.5, WHITE); mug(cc, tx0 + 3, ty + 1.5, '#f6b8a8'); } });
    },
    hang(c, e) {
      lamp(c, 61, 26, 'dome', '#3f7d6a'); if (e.L >= 2) lamp(c, 89, 26, 'dome', '#3f7d6a');
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 40, { col: '#8a5a38', top: WOOD_L, style: 'panel' });
      espresso(c, x - 19, -CH);
      cakeDome(c, x + 13.5, -CH);
    },
    live(c, e, t) { steamPuffs(c, e.kx - 12, -39, t, 3, 14); },
  };

  DEFS.icecream = {
    room: true, icon: 'cone', bunt: 'lights',
    frame: { wall: '#fde4ef', pattern: PAT.dots('#fbcfe2', 11, 2), wain: '#b8f2e6', wainKind: 'stripe', wain2: WHITE, wainH: 26, floor: '#f6f1e6', floorKind: 'check', floor2: '#ffb3d1' },
    back(c, e) {
      const L = e.L;
      bigCone(c, 13.5, -38, 0.95);
      // flavour board
      bx(c, 46, -77, 21, 33, WHITE, 2, 1.2);
      const fl = ['#ff9ec7', '#b8f2e6', '#fff3c4', '#8d5a3b', '#c9a0ff', '#ffb347'];
      for (let i = 0; i < 6; i++) { const px = 51 + (i % 2) * 10.5, py = -70.5 + ((i / 2) | 0) * 9.6; scoop(c, px, py, 3.1, fl[i]); rc(c, px - 3, py + 4.2, 6, 0.9, al(INK, 0.3)); }
      wallShelf(c, 26, -48, 18, '#ff9ec7', (cc, sx, sy) => { for (let i = 0; i < (L >= 2 ? 4 : 3); i++) pg(cc, [sx + 1 + i * 4, sy - 7.4, sx + 4.4 + i * 4, sy - 7.4, sx + 2.7 + i * 4, sy], '#e6ac5a', 0.7); });
      if (L >= 2) { ci(c, 35, -64, 6.4, '#ff7eb6', 1.1); ci(c, 35, -64, 4.6, CREAM, 0.7); drawIcon(c, 'cone', 35, -64, 8); }
    },
    front(c, e) {
      const x = e.kx, fl = ['#ff9ec7', '#b8f2e6', '#fff3c4', '#8d5a3b', '#c9a0ff', '#ffb347'];
      displayCase(c, x - 23, 46, 27, { col: '#ff8fbf', base: 14, bed: '#eafcff', items: (cc, x0, y0, w) => { for (let i = 0; i < 6; i++) { bx(cc, x0 + i * w / 6 + 0.4, y0 - 6.4, w / 6 - 0.8, 6.4, STEEL_L, 0.8, 0.6); el(cc, x0 + (i + 0.5) * w / 6, y0 - 6.2, w / 12 - 0.6, 2.4, fl[i], 0.7); } } });
      c.save(); c.beginPath(); c.rect(x - 21.5, -13.5, 43, 10.5); c.clip();
      c.fillStyle = WHITE; for (let px = x - 21; px < x + 22; px += 8) c.fillRect(px, -14, 4, 12);
      c.restore();
      if (e.L >= 2) { for (let i = 0; i < 3; i++) pg(c, [x + 12 + i * 3.4, -34, x + 15 + i * 3.4, -34, x + 13.5 + i * 3.4, -27.4], '#e6ac5a', 0.7); }
    },
  };

  DEFS.burger = {
    room: true, icon: 'hunger', bunt: 'flags',
    frame: { wall: '#fff1d6', pattern: PAT.hstripes('#f9dcae', 200, 5, 26), wain: '#e4572e', wainKind: 'check', wain2: CREAM, wainH: 27, floor: '#e9d7b8', floorKind: 'tile' },
    back(c, e) {
      const L = e.L;
      // menu boards over the counter
      const kinds = ['burger', 'fries', 'soda'];
      for (let i = 0; i < 3; i++) picture(c, 5.5 + i * 14.6, -78, 13.6, 17, kinds[i], '#3a3346');
      // pass shelf with heat lamp
      c.fillStyle = Gfx.lin(c, 0, -60, 0, -46, [[0, al('#ff8c42', 0.5)], [1, al('#ff8c42', 0)]]); c.fillRect(8, -59, 38, 13);
      bx(c, 6, -47, 42, 2.6, STEEL_L, 1, 1); bx(c, 6, -60.5, 42, 2.4, STEEL_D, 1, 0.9);
      burgerSm(c, 13.5, -47, 0.74); if (L >= 2) burgerSm(c, 41, -47, 0.74);
      // booths
      const a = e.spots[0] - 9, b = e.spots[e.spots.length - 1] + 9;
      booth(c, a, Math.min(b, e.W - 4), -2, '#d8432b', 11);
      seating(c, e, { seat: null, table: 'round', tcol: CREAM, deco: (cc, tx0, ty, i) => { if (i % 2 === 0) burgerSm(cc, tx0 - 1.6, ty + 1.5, 0.6); else { pg(cc, [tx0 - 2.2, ty - 4.6, tx0 + 2.2, ty - 4.6, tx0 + 1.6, ty + 1.5, tx0 - 1.6, ty + 1.5], WHITE, 0.7); rc(cc, tx0 - 1.7, ty - 2.6, 3.4, 1.4, '#e84855'); ln(cc, [tx0 + 0.6, ty - 4.6, tx0 + 1.8, ty - 8], '#e84855', 0.9); } } });
      // big round emblem
      const ex = 97;
      ci(c, ex, -61, 13, '#e4572e', 1.3); ci(c, ex, -61, 10.6, '#ffe9b0', 0.9); burgerSm(c, ex, -55, 1.45);
      picture(c, 58, -72, 15, 19, 'fries', '#8f1d22');
      if (L >= 2) picture(c, 121, -72, 15, 19, 'soda', '#8f1d22');
    },
    hang(c, e) { lamp(c, 76, 24, 'cone', '#e4572e'); lamp(c, 119, 24, 'cone', '#e4572e'); if (e.L >= 2) lamp(c, 51, 24, 'cone', '#ffd23f'); },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 38, { col: '#d8432b', top: CREAM, style: 'band', col2: CREAM });
      register(c, x - 12, -CH);
      bx(c, x + 5, -CH - 1.4, 13, 1.6, '#8d5a3b', 0.8, 0.8); burgerSm(c, x + 9, -CH - 1.4, 0.7);
      pg(c, [x + 13, -CH - 8, x + 17, -CH - 8, x + 16.4, -CH - 1.4, x + 13.6, -CH - 1.4], WHITE, 0.7); rc(c, x + 13.6, -CH - 6, 2.8, 1.4, '#e84855');
    },
  };

  DEFS.juice = {
    room: true, icon: 'thirst', bunt: 'flags',
    frame: { wall: '#eaf7d9', pattern: PAT.slices('#dff0c4', '#eaf7d9'), wain: '#fff7e6', wainKind: 'bead', rail: '#8fdc7a', floor: '#d7e8c0', floorKind: 'tile' },
    back(c, e) {
      const L = e.L;
      wallShelf(c, 6, -48, 60, '#f2b25c', (cc, sx, sy) => {
        pineapple(cc, sx + 5, sy, 1);
        fruit(cc, sx + 12.5, sy, 2.7, 'orange'); fruit(cc, sx + 18, sy, 2.7, 'orange'); fruit(cc, sx + 15.2, sy - 4.6, 2.7, 'orange');
        fruit(cc, sx + 37, sy, 2.6, 'apple'); fruit(cc, sx + 42.4, sy, 2.6, 'lime'); fruit(cc, sx + 47.8, sy, 2.6, 'lemon');
        fruit(cc, sx + 54, sy, 3, 'melon');
        if (L >= 2) { fruit(cc, sx + 39.6, sy - 4.6, 2.6, 'lime'); fruit(cc, sx + 45, sy - 4.6, 2.6, 'apple'); }
      });
      wallShelf(c, 6, -65, 60, '#f2b25c', (cc, sx, sy) => {
        const cols = ['#ff9f1c', '#e84855', '#8fdc7a', '#ffd23f', '#ff7eb6', '#9d4edd', '#ff9f1c', '#5cc46b', '#e84855', '#ffd23f'];
        const n = L >= 2 ? 10 : 6, st = L >= 2 ? 5.8 : 9.4;
        for (let i = 0; i < n; i++) bottle(cc, sx + 4 + i * st, sy, 10.5, cols[i], 3.8);
      });
      // half citrus wheel on the wall
      if (L >= 2) { dome(c, 36, -68.5, 9, 9, -1, '#ff9f1c', 1.1); dome(c, 36, -68.5, 7.2, 7.2, -1, '#ffd98a', 0); for (const a of [0.52, 1.05, 1.57, 2.09, 2.62]) ln(c, [36, -68.5, 36 - Math.cos(a) * 7, -68.5 - Math.sin(a) * 7], '#ff9f1c', 0.9); }
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 48, { col: '#5cc46b', top: '#fff3c4', style: 'slats' });
      ci(c, x, -9.6, 6.4, '#ff9f1c', 1.1); ci(c, x, -9.6, 5, '#ffd98a', 0);
      for (let i = 0; i < 4; i++) { const a = i * Math.PI / 4; ln(c, [x - Math.cos(a) * 4.8, -9.6 - Math.sin(a) * 4.8, x + Math.cos(a) * 4.8, -9.6 + Math.sin(a) * 4.8], '#ff9f1c', 0.9); }
      blender(c, x - 18, -CH, '#ff7eb6');
      dispenser(c, x + 17.5, -CH, '#ff9f1c');
      if (e.L >= 2) dispenser(c, x + 8, -CH, '#8fdc7a');
    },
  };

  DEFS.noodle = {
    room: true, icon: 'noodle', bunt: null,
    frame: { wall: '#f6e7d8', pattern: PAT.planks('#ead5bf', 7), wain: '#7a3b2e', wainKind: 'bead', floor: '#8f6239', floorKind: 'wood' },
    back(c, e) {
      const L = e.L, x = e.kx, S = e.spots, a = S[0] - 8, b = S[S.length - 1] + 8;
      // menu plaques
      const n = L >= 2 ? 9 : 6, st = (b - a - 4) / n;
      ln(c, [a, -66, b, -66], INK, 2); ln(c, [a, -66, b, -66], WOOD_D, 0.9);
      for (let i = 0; i < n; i++) {
        const px = a + 2 + i * st + st / 2;
        bx(c, px - 3.4, -65, 6.8, 17, i % 3 === 1 ? '#c1272d' : WOOD_L, 1, 0.9);
        for (let k = 0; k < 4; k++) rc(c, px - 1.2, -62.4 + k * 3.6, 2.4 + (k % 2) * 0.6 - 0.6, 1.6, i % 3 === 1 ? CREAM : al(INK, 0.6));
      }
      // eating counter along the wall
      bx(c, a - 1, -21.5, b - a + 2, 15.5, '#a8683c', 1, 1.2);
      c.strokeStyle = '#8a5230'; c.lineWidth = 0.9; c.beginPath(); for (let px = a + 4; px < b; px += 5) { c.moveTo(px, -17); c.lineTo(px, -7); } c.stroke();
      bx(c, a - 2.5, -24, b - a + 5, 3.4, WOOD_L, 1.4, 1.2);
      for (let i = 0; i < S.length; i += 2) bowl(c, S[i] + 1, -24, i % 4 ? '#f4f1ea' : '#c1272d', 0.9, true);
      seating(c, e, { seat: 'stool', col: '#c1272d' });
      // kitchen wall behind the cook
      wallShelf(c, x - 17, -50, 34, WOOD, (cc, sx, sy) => { for (let k = 0; k < 3; k++) bowl(cc, sx + 6, sy - k * 2.4, k % 2 ? '#f4f1ea' : '#c1272d', 0.82); for (let k = 0; k < (L >= 2 ? 3 : 2); k++) bowl(cc, sx + 17, sy - k * 2.4, '#f4f1ea', 0.82); bottle(cc, sx + 26, sy, 9, '#3a2a22'); bottle(cc, sx + 30.4, sy, 8, '#c1272d'); });
      if (L >= 2) { bx(c, x - 15, -76, 30, 14, STEEL, [1, 1, 3, 3], 1.1); rc(c, x - 13.6, -66, 27.2, 1.4, STEEL_D); rc(c, x - 13.6, -74.6, 27.2, 1.2, al(WHITE, 0.5)); }
    },
    hang(c, e) {
      const S = e.spots, a = S[0], b = S[S.length - 1], n = e.L >= 2 ? 3 : 2;
      for (let i = 0; i < n; i++) lamp(c, lerp(a + 6, b - 6, n === 1 ? 0.5 : i / (n - 1)), 23, 'lantern', '#e0473f');
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 36, { col: '#c1272d', top: '#3a2a22', style: 'band', col2: '#e8b04a' });
      pot(c, x - 9.5, -CH);
      for (let k = 0; k < 3; k++) bowl(c, x + 11, -CH - k * 2.3, k % 2 ? '#c1272d' : '#f4f1ea', 0.85);
    },
    live(c, e, t) { steamPuffs(c, e.kx - 9.5, -36, t, 4, 17); },
  };

  DEFS.bistro = {
    room: true, icon: 'food', bunt: null,
    frame: { wall: '#2f3b52', pattern: PAT.frames(al('#d4af37', 0.5), 34, -80, -36), wain: '#4a2f3a', wainKind: 'panel', rail: '#d4af37', floor: '#7a2e3a', floorKind: 'speck', floor2: ['#93414d', '#93414d', '#d4af37'] },
    back(c, e) {
      const L = e.L;
      // wine rack behind the host
      bx(c, 5.5, -80, 31, 34, '#3a2430', 1.5, 1.2);
      c.save(); c.beginPath(); c.rect(7, -78.5, 28, 31); c.clip();
      c.strokeStyle = '#8a5a48'; c.lineWidth = 1.2; c.beginPath();
      for (let i = -4; i < 9; i++) { c.moveTo(7 + i * 7, -47.5); c.lineTo(7 + i * 7 + 31, -78.5); c.moveTo(7 + i * 7, -78.5); c.lineTo(7 + i * 7 + 31, -47.5); }
      c.stroke(); c.restore();
      const R = mulberry32(31);
      for (let r = 0; r < 4; r++) for (let i = 0; i < 4; i++) if (R() < e.full) ci(c, 10.5 + i * 7 + (r % 2) * 3.5 - (r % 2 && i === 3 ? 7 : 0), -75 + r * 7.75, 1.9, ['#3f7d58', '#5a3040', '#2b2230'][(R() * 3) | 0], 0.7);
      // paintings and a tall arched window
      picture(c, 52, -74, 27, 21, 'landscape', GOLD);
      picture(c, 146, -74, 23, 25, 'still', GOLD);
      const wx = 97;
      c.beginPath(); c.moveTo(wx, -40); c.lineTo(wx, -64); c.arc(wx + 11, -64, 11, Math.PI, 0); c.lineTo(wx + 22, -40); c.closePath(); paint(c, '#18233f', 1.3, INK);
      sparkle(c, wx + 6, -62, 1.8, '#ffe58a'); sparkle(c, wx + 15, -52, 1.4, '#ffe58a'); ci(c, wx + 15, -66, 2.4, '#fff3c4', 0);
      ln(c, [wx + 11, -75, wx + 11, -40], GOLD, 1.2); ln(c, [wx, -56, wx + 22, -56], GOLD, 1.2);
      c.beginPath(); c.moveTo(wx, -40); c.lineTo(wx, -64); c.arc(wx + 11, -64, 11, Math.PI, 0); c.lineTo(wx + 22, -40); c.closePath(); paint(c, null, 1.3, GOLD_D);
      bx(c, wx - 2, -41, 26, 2.6, GOLD, 1, 0.9);
      if (L >= 2) { picture(c, 182, -72, 19, 23, 'portrait', GOLD); sconce(c, 87, -60); sconce(c, 131, -60); }
      else { sconce(c, 87, -60); sconce(c, 176, -60); }
      // tables with white cloths, velvet chairs
      seating(c, e, { seat: 'chair', col: '#b03a48', frame: GOLD_D, table: 'cloth', tcol: '#fbf7ef', tw: 14, y: -2.5,
        deco: (cc, tx0, ty, i) => { candle(cc, tx0, ty + 1.5); wineGlass(cc, tx0 - 4, ty + 1.5); wineGlass(cc, tx0 + 4, ty + 1.5); void i; } });
      if (L >= 2) { curtain(c, 2.5, TOP + CORN, 13, 40, '#8f2d3c', -1); curtain(c, e.W - 15.5, TOP + CORN, 13, 40, '#8f2d3c', 1); }
    },
    hang(c, e) {
      chandelier(c, e.W / 2, 34, e.L >= 2 ? 5 : 3);
      if (e.L >= 3) { chandelier(c, e.W * 0.24, 30, 3); chandelier(c, e.W * 0.76, 30, 3); }
    },
    front(c, e) { lectern(c, e.kx); },
    live(c, e, t) {
      const S = e.spots, y = -2.5 - 22 + 1.5 - 7.6;
      c.fillStyle = '#fff3b0';
      for (let i = 0; i + 1 < S.length; i += 2) {
        const x = (S[i] + S[i + 1]) / 2, k = Math.sin(t * 9 + i * 1.7) * 0.35 + Math.sin(t * 5.3 + i);
        c.beginPath(); c.ellipse(x + k * 0.25, y - 0.4, 0.7, 1.3 + k * 0.25, 0, 0, TAU); c.fill();
      }
    },
  };

  // ------------------------------------------------------------ helpers for stores / fun / decor
  function bloom(c, x, y, r, col, mid) {          // five-petal flower, outlined as one shape
    c.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = i * TAU / 5 - Math.PI / 2, px = x + Math.cos(a) * r * 0.58, py = y + Math.sin(a) * r * 0.58;
      c.moveTo(px + r * 0.5, py); c.arc(px, py, r * 0.5, 0, TAU);
    }
    c.strokeStyle = INK; c.lineWidth = 1.2; c.stroke(); c.fillStyle = col; c.fill();
    c.fillStyle = mid || '#ffd23f'; c.beginPath(); c.arc(x, y, r * 0.3, 0, TAU); c.fill();
  }
  // a bucket of cut flowers standing on y
  function bucket(c, x, y, cols, n, col, seed) {
    const h = 8.5, R = mulberry32(seed || 3);
    const tips = [];
    for (let i = 0; i < n; i++) { const dx = (i - (n - 1) / 2) * 3.1; tips.push(x + dx + (R() - 0.5), y - h - 8.5 - (i % 2) * 3.4 - R() * 1.5); }
    for (let i = 0; i < n; i++) ln(c, [x + (i - (n - 1) / 2) * 1.2, y - h + 1, tips[i * 2], tips[i * 2 + 1]], '#3f8f4d', 0.9);
    for (let i = 0; i < n; i++) { el(c, tips[i * 2] - 1.6, tips[i * 2 + 1] + 3.4, 1.6, 0.8, '#5cc46b', 0.6, INK, -0.5); }
    for (let i = 0; i < n; i++) bloom(c, tips[i * 2], tips[i * 2 + 1], 2.7, cols[(i + (seed | 0)) % cols.length]);
    pg(c, [x - 5.2, y - h, x + 5.2, y - h, x + 4.2, y, x - 4.2, y], col || STEEL, 1.1);
    rc(c, x - 4.8, y - h + 1.4, 9.6, 1, al(WHITE, 0.55));
    ln(c, [x - 4.7, y - 2.6, x + 4.7, y - 2.6], al(INK, 0.3), 0.8);
  }
  FILL.toys = function (c, x, y, w, h, R, full) {
    const k = clamp(h / 14, 0.85, 1.3);
    c.save(); c.translate(x, y); c.scale(k, k); x = 0; y = 0; w /= k;
    const T = [
      (cc, px, py) => teddy(cc, px, py, 0.62), (cc, px, py) => robot(cc, px, py, 0.62), (cc, px, py) => rocketToy(cc, px, py, 0.56),
      (cc, px, py) => duck(cc, px - 0.6, py, 0.74), (cc, px, py) => blocks(cc, px, py, 0.62), (cc, px, py) => rings(cc, px, py, 0.66),
      (cc, px, py) => toyCar(cc, px, py, 0.64, POP[(R() * 8) | 0]), (cc, px, py) => ball(cc, px, py - 3.6, 3.6, 'beach'),
    ];
    let px = x + 5;
    while (px < x + w - 4) { const q = (R() * T.length) | 0; if (R() <= full + 0.12) T[q](c, px, y); px += 9.2 + R() * 1.2; }
    c.restore();
  };
  FILL.shoes = function (c, x, y, w, h, R, full) {
    const kinds = ['sneaker', 'boot', 'heel', 'loafer', 'sneaker'], cols = ['#e84855', '#3d5a80', '#f2a541', '#2b2230', '#ff7eb6', '#5cc46b', '#8f6239', '#f4f1ea', '#9d4edd'];
    const n = Math.floor(w / 14);
    for (let i = 0; i < n; i++) if (R() <= full + 0.1) shoe(c, x + 7 + i * 14 + (w - n * 14) / 2, y, kinds[(R() * kinds.length) | 0], cols[(R() * cols.length) | 0], 1.12);
  };
  function headphones(c, x, y, col) {             // standing on y
    c.beginPath(); c.arc(x, y - 5, 4.6, Math.PI * 1.05, Math.PI * 1.95); c.strokeStyle = INK; c.lineWidth = 2.4; c.stroke(); c.strokeStyle = col; c.lineWidth = 1.1; c.stroke();
    bx(c, x - 6, y - 6, 3, 5.6, col, 1.2, 0.8); bx(c, x + 3, y - 6, 3, 5.6, col, 1.2, 0.8);
  }
  function phone(c, x, y, col, w, h) {            // upright phone / tablet on a little stand, x centre, y base
    w = w || 5; h = h || 9;
    pg(c, [x - 2.4, y, x + 2.4, y, x + 1.2, y - 2.4, x - 1.2, y - 2.4], STEEL_D, 0.7);
    bx(c, x - w / 2, y - h - 1.6, w, h, '#2b2230', 1.2, 0.9);
    rc(c, x - w / 2 + 0.8, y - h - 0.8, w - 1.6, h - 1.8, col);
    rc(c, x - w / 2 + 0.8, y - h - 0.8, (w - 1.6) * 0.45, h - 1.8, al(WHITE, 0.28));
  }
  function sleeve(c, x, y, s, col, k) {           // record sleeve, x, y = top-left
    bx(c, x, y, s, s, col, 0.8, 1);
    c.save(); c.beginPath(); c.rect(x + 0.6, y + 0.6, s - 1.2, s - 1.2); c.clip();
    if (k % 4 === 0) ci(c, x + s * 0.5, y + s * 0.5, s * 0.3, al(WHITE, 0.75), 0);
    else if (k % 4 === 1) { for (let i = 0; i < 3; i++) rc(c, x, y + s * (0.2 + i * 0.25), s, s * 0.1, al(WHITE, 0.5)); }
    else if (k % 4 === 2) pg(c, [x, y + s, x + s * 0.5, y + s * 0.3, x + s, y + s], al(INK, 0.35), 0);
    else { ci(c, x + s * 0.3, y + s * 0.35, s * 0.18, '#ffd23f', 0); ci(c, x + s * 0.68, y + s * 0.66, s * 0.24, al(WHITE, 0.6), 0); }
    c.restore();
  }
  function recordBin(c, x, w, seed, cols) {      // floor crate with records sticking up, x = left
    const R = mulberry32(seed || 2), y = -FL + 0.5;
    for (let px = x + 2.5; px < x + w - 2.5; px += 2.3) {
      const h = 7.5 + R() * 3.5;
      c.save(); c.translate(px, y - 9); c.rotate(-0.12 + R() * 0.06);
      bx(c, -0.1, -h, 2.6, h + 2, cols[(R() * cols.length) | 0], 0.4, 0.7);
      c.restore();
    }
    bx(c, x, y - 11, w, 11, WOOD, 1.2, 1.2);
    rc(c, x + 1, y - 10, w - 2, 1, al(WHITE, 0.3));
    ln(c, [x + 1.5, y - 5.5, x + w - 1.5, y - 5.5], WOOD_D, 0.9);
    bx(c, x + w / 2 - 6, y - 9, 12, 3.4, CREAM, 0.6, 0.7);
  }
  function turntable(c, x, y) {                  // x centre, y = counter top
    bx(c, x - 9, y - 3.8, 18, 3.8, '#3a3346', 1, 1);
    rc(c, x - 7.8, y - 2.6, 2, 1, '#ff8c42');
    el(c, x - 1.5, y - 4.6, 7, 1.5, '#2b2230', 0.8);
    el(c, x - 1.5, y - 4.7, 2.2, 0.6, '#f2a541', 0);
    ln(c, [x + 7, y - 4, x + 6.4, y - 8, x + 1.8, y - 5.4], STEEL_L, 1);
  }
  function racket(c, x, y, col, rot) {            // x, y = top of the head
    c.save(); c.translate(x, y); c.rotate(rot || 0);
    ln(c, [0, 9, 0, 19], INK, 2.6); ln(c, [0, 9, 0, 19], '#f4f1ea', 1.2);
    el(c, 0, 4.6, 4, 5.2, null, 2.4, INK); el(c, 0, 4.6, 4, 5.2, null, 1.2, col);
    c.strokeStyle = al(INK, 0.4); c.lineWidth = 0.4; c.beginPath();
    for (let i = -2; i <= 2; i++) { c.moveTo(i * 1.4, 0.2); c.lineTo(i * 1.4, 9); c.moveTo(-3.6, 4.6 + i * 1.6); c.lineTo(3.6, 4.6 + i * 1.6); }
    c.stroke(); c.restore();
  }
  function skateboard(c, x, y, w, col) {         // x = left, y = deck top, wheels below
    c.beginPath(); c.moveTo(x, y - 2); c.quadraticCurveTo(x + 1.5, y + 1.8, x + 5, y + 1.8); c.lineTo(x + w - 5, y + 1.8); c.quadraticCurveTo(x + w - 1.5, y + 1.8, x + w, y - 2);
    c.lineTo(x + w - 1, y - 2.4); c.quadraticCurveTo(x + w - 2, y, x + w - 5, y); c.lineTo(x + 5, y); c.quadraticCurveTo(x + 2, y, x + 1, y - 2.4); c.closePath(); paint(c, col, 1);
    for (const wx of [x + 7, x + w - 7]) { rc(c, wx - 2, y + 1.8, 4, 1.4, STEEL_D); ci(c, wx - 1.6, y + 4.4, 1.6, '#ffd23f', 0.7); ci(c, wx + 1.6, y + 4.4, 1.6, '#ffd23f', 0.7); }
  }
  function bike(c, x, y, col) {                   // x = rear wheel centre, y = wheel centre
    const r = 6.6, fx = x + 21;
    for (const wx of [x, fx]) { ci(c, wx, y, r, null, 2.2); ci(c, wx, y, r - 1.6, null, 0.6, STEEL_D); ci(c, wx, y, 1, INK, 0); }
    ln(c, [x, y, x + 8, y, x + 6, y - 8, x, y], INK, 2.6); ln(c, [x + 8, y, x + 17, y - 8, x + 6, y - 8], INK, 2.6); ln(c, [x + 17, y - 8, fx, y], INK, 2.6);
    ln(c, [x, y, x + 8, y, x + 6, y - 8, x, y], col, 1.3); ln(c, [x + 8, y, x + 17, y - 8, x + 6, y - 8], col, 1.3); ln(c, [x + 17, y - 8, fx, y], col, 1.3);
    ln(c, [x + 17, y - 8, x + 18, y - 11, x + 15.5, y - 12], INK, 1.2);
    bx(c, x + 3.4, y - 10.6, 6, 2, '#2b2230', 0.8, 0.7); ln(c, [x + 6, y - 8, x + 6.4, y - 9.4], INK, 1);
  }
  function pennant(c, x, y, col, col2) {         // x, y = top-left
    pg(c, [x, y, x + 22, y + 4.5, x, y + 9], col, 1); rc(c, x, y, 2, 9, WOOD_D); ln(c, [x + 4, y + 4.5, x + 14, y + 4.5], col2 || WHITE, 1.2);
  }
  function gem(c, x, y, r, col) {                // faceted stone seen from the side, centre x, y
    pg(c, [x - r, y - r * 0.2, x - r * 0.55, y - r * 0.75, x + r * 0.55, y - r * 0.75, x + r, y - r * 0.2, x, y + r], col, 0.8);
    ln(c, [x - r, y - r * 0.2, x + r, y - r * 0.2], al(INK, 0.45), 0.5);
    pg(c, [x - r * 0.4, y - r * 0.62, x, y - r * 0.2, x - r * 0.75, y - r * 0.2], al(WHITE, 0.6), 0);
  }
  function necklaceBust(c, x, y, col, stone) {   // velvet bust, x centre, y base
    c.beginPath(); c.moveTo(x - 7, y); c.quadraticCurveTo(x - 7.5, y - 8, x - 3, y - 10); c.lineTo(x - 2, y - 15); c.quadraticCurveTo(x, y - 17, x + 2, y - 15);
    c.lineTo(x + 3, y - 10); c.quadraticCurveTo(x + 7.5, y - 8, x + 7, y); c.closePath(); paint(c, col, 1);
    c.beginPath(); c.moveTo(x - 4.2, y - 10); c.quadraticCurveTo(x, y - 3.4, x + 4.2, y - 10); c.strokeStyle = GOLD; c.lineWidth = 1.1; c.stroke();
    gem(c, x, y - 5.4, 2, stone || '#e84855');
    bx(c, x - 8, y, 16, 2.4, GOLD_D, 0.6, 0.8);
  }
  function ringBox(c, x, y, stone) {             // open ring box, x centre, y base
    bx(c, x - 3.4, y - 3, 6.8, 3, '#7a2e4a', 0.6, 0.7);
    bx(c, x - 3.4, y - 7.4, 6.8, 2.6, '#7a2e4a', 0.6, 0.7);
    c.beginPath(); c.arc(x, y - 3.3, 1.8, Math.PI, 0); c.strokeStyle = GOLD; c.lineWidth = 0.9; c.stroke();
    gem(c, x, y - 5.6, 1.3, stone);
  }
  function salonChair(c, x, y, col, face) {      // seat top 12 above y
    c.fillStyle = al(INK, 0.15); c.beginPath(); c.ellipse(x, y, 6.4, 1.5, 0, 0, TAU); c.fill();
    el(c, x, y - 1, 5.6, 1.4, STEEL_D, 0.9);
    ln(c, [x, y - 2, x, y - 8.5], INK, 3); ln(c, [x, y - 2, x, y - 8.5], STEEL_L, 1.4);
    const bxp = x - face * 5.6;
    bx(c, bxp - 2.2, y - 30, 4.4, 20, col, 2, 1.1);
    rc(c, bxp - 1.2, y - 28.6, 1, 16, al(WHITE, 0.3));
    bx(c, x - 6.6, y - 12.6, 13.2, 4.4, col, 2, 1.1);
    rc(c, x - 5, y - 11.9, 10, 0.9, al(WHITE, 0.35));
    ln(c, [x + face * 5, y - 9, x + face * 8.5, y - 4.4, x + face * 11, y - 4.4], STEEL_D, 1.2);
  }
  function balloons(c, x, y, cols) {             // a small bunch tied at (x, y)
    const P = [[-4.5, -15], [0.5, -19], [5, -14], [-0.5, -11]];
    for (let i = 0; i < P.length; i++) { c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + P[i][0] * 0.3, y - 5, x + P[i][0], y + P[i][1] + 4); c.strokeStyle = al(INK, 0.6); c.lineWidth = 0.6; c.stroke(); }
    for (let i = 0; i < P.length; i++) {
      el(c, x + P[i][0], y + P[i][1], 3.4, 4.2, cols[i % cols.length], 0.9);
      el(c, x + P[i][0] - 1.1, y + P[i][1] - 1.5, 0.8, 1.3, al(WHITE, 0.6), 0, null, 0.4);
      pg(c, [x + P[i][0] - 0.9, y + P[i][1] + 4.9, x + P[i][0] + 0.9, y + P[i][1] + 4.9, x + P[i][0], y + P[i][1] + 3.9], cols[i % cols.length], 0.5);
    }
  }
  function trainToy(c, x, y) {                    // x = left, standing on y, ~44 wide
    const cols = ['#e84855', '#ffd23f', '#3d8bd9', '#5cc46b'];
    ln(c, [x - 1, y - 0.3, x + 46, y - 0.3], INK, 1.2);
    bx(c, x + 30, y - 9, 13, 7, '#e84855', 1.2, 0.9); bx(c, x + 30, y - 13, 6, 5, '#e84855', 0.8, 0.9); rc(c, x + 31, y - 12, 4, 2.5, GLASS);
    bx(c, x + 39, y - 12.4, 2.6, 3.6, '#3a3346', 0.6, 0.7);
    for (let i = 0; i < 3; i++) { bx(c, x + i * 10, y - 7, 8.6, 5, cols[(i + 1) % 4], 1, 0.9); ln(c, [x + i * 10 + 8.6, y - 4, x + i * 10 + 10, y - 4], INK, 0.8); }
    for (let i = 0; i < 6; i++) ci(c, x + 2.5 + i * 7.6, y - 1.6, 1.5, INK, 0);
  }
  function bankerLamp(c, x, y) {                 // x centre, y = surface
    glow(c, x + 1, y - 4, 16, LAMP, 0.55);
    el(c, x, y - 0.8, 4, 1, GOLD_D, 0.8);
    ln(c, [x - 1.5, y - 1, x - 1.5, y - 8.5], INK, 2); ln(c, [x - 1.5, y - 1, x - 1.5, y - 8.5], GOLD, 0.9);
    dome(c, x + 1, y - 8.2, 6, 3.6, -1, '#2a8a5b', 1);
    rc(c, x - 4.6, y - 8.2, 11.2, 0.9, LAMP);
  }
  function bookStack(c, x, y, n) {               // x centre, y base
    const cols = ['#c0392b', '#3d6fb4', '#f2c14e', '#2a9d8f', '#7b4fa6'];
    for (let i = 0; i < n; i++) { const w = 11 - (i % 2) * 2; bx(c, x - w / 2 + (i % 2) * 0.8, y - (i + 1) * 2.6, w, 2.6, cols[i % cols.length], 0.6, 0.7); rc(c, x - w / 2 + 1 + (i % 2) * 0.8, y - (i + 1) * 2.6 + 0.9, w - 2, 0.6, al(WHITE, 0.6)); }
  }
  function shopBag(c, x, y, col) {               // paper bag, x centre, y base
    c.beginPath(); c.arc(x, y - 7.6, 2.2, Math.PI, 0); c.strokeStyle = INK; c.lineWidth = 0.9; c.stroke();
    pg(c, [x - 3.8, y - 7.6, x + 3.8, y - 7.6, x + 4.2, y, x - 4.2, y], col, 0.9);
    rc(c, x - 3.4, y - 6.8, 6.8, 1, al(WHITE, 0.4));
  }
  function stanchion(c, x) {                    // velvet rope post on the floor
    el(c, x, -1, 3.6, 1.1, GOLD_D, 0.8);
    ln(c, [x, -1.6, x, -18], INK, 2.4); ln(c, [x, -1.6, x, -18], GOLD, 1.1);
    ci(c, x, -19, 1.8, GOLD_L, 0.8);
  }
  function rope(c, x0, x1) {
    c.beginPath(); c.moveTo(x0, -17); c.quadraticCurveTo((x0 + x1) / 2, -9, x1, -17);
    c.strokeStyle = INK; c.lineWidth = 2.6; c.stroke(); c.strokeStyle = '#c1272d'; c.lineWidth = 1.4; c.stroke();
  }
  function picto(c, x, y, woman, col) {          // restroom pictogram centred on (x, y)
    c.fillStyle = col;
    c.beginPath(); c.arc(x, y - 4.2, 1.6, 0, TAU); c.fill();
    if (woman) { c.beginPath(); c.moveTo(x - 1.4, y - 2.2); c.lineTo(x + 1.4, y - 2.2); c.lineTo(x + 3, y + 2.4); c.lineTo(x - 3, y + 2.4); c.closePath(); c.fill(); c.fillRect(x - 1.5, y + 2.4, 1.1, 2.6); c.fillRect(x + 0.4, y + 2.4, 1.1, 2.6); }
    else { Gfx.rrPath(c, x - 2, y - 2.2, 4, 4.8, 1); c.fill(); c.fillRect(x - 1.8, y + 2.4, 1.4, 2.8); c.fillRect(x + 0.4, y + 2.4, 1.4, 2.8); }
  }

  // ------------------------------------------------------------ STORES
  DEFS.flowers = {
    room: true, icon: 'flowers', bunt: 'flags',
    frame: { wall: '#f1f8e9', pattern: PAT.lattice('#dcedc8', 12), wain: '#8bc34a', wainKind: 'picket', wain2: CREAM, wainH: 27, floor: '#d9a07a', floorKind: 'tile' },
    back(c, e) {
      const L = e.L, cols = ['#e84855', '#ffd23f', '#ff7eb6', '#9d4edd', '#ff8c42', '#ffffff'];
      // chalkboard behind the florist
      bx(c, 5, -86, 29, 22, WOOD_D, 2, 1.2); bx(c, 7.4, -83.6, 24.2, 17.2, '#33483c', 1, 0.8);
      tx(c, 'FRESH', 19.5, -79, 5.8, CREAM, 700);
      ln(c, [11, -74.2, 27, -74.2], al(CREAM, 0.55), 0.8); ln(c, [11, -71.2, 23, -71.2], al(CREAM, 0.55), 0.8);
      bloom(c, 27.5, -71, 2, '#ff7eb6');
      // wall shelf of potted plants
      wallShelf(c, 38, -64, 31, WOOD, (cc, sx, sy) => {
        potPlant(cc, sx + 5, sy, 0.62, 'cactus', '#e07a5f'); potPlant(cc, sx + 15, sy, 0.62, 'fern', '#f4f1ea');
        potPlant(cc, sx + 25, sy, 0.62, L >= 2 ? 'tulip' : 'snake', '#7ec4cf');
      });
      // tiered stand with buckets
      bx(c, 45, -33, 25, 13, WOOD_D, 1, 1.1);
      const top = L >= 2 ? [50, 59.5] : [55];
      top.forEach((x, i) => bucket(c, x, -33, cols, 4, i ? '#7ec4cf' : STEEL, 3 + i));
      bx(c, 37, -20, 33, 14, WOOD, 1, 1.1); rc(c, 38, -19, 31, 1.2, al(WHITE, 0.3));
      const low = L >= 2 ? [41.5, 52, 62.5] : [43, 60];
      low.forEach((x, i) => bucket(c, x, -20, cols, L >= 2 ? 5 : 4, i % 2 ? '#e07a5f' : STEEL, 7 + i * 2));
      if (L >= 3) { for (let i = 0; i < 3; i++) bloom(c, 40 + i * 2.2, -21.5 + (i % 2), 1.6, '#ffffff'); }
    },
    hang(c, e) {
      if (e.L < 2) return;
      c.beginPath(); c.moveTo(5, -86); c.quadraticCurveTo(19.5, -80, 34, -86); c.strokeStyle = '#3f8f4d'; c.lineWidth = 1.2; c.stroke();
      const cols = ['#ff7eb6', '#ffd23f', '#e84855', '#ffffff', '#9d4edd'];
      for (let i = 0; i < 6; i++) { const t = (i + 0.5) / 6, x = lerp(5, 34, t), y = -86 + 12 * t * (1 - t); el(c, x + 1.6, y + 1.2, 1.5, 0.8, '#5cc46b', 0.5, INK, 0.5); bloom(c, x, y, 1.9, cols[i % cols.length]); }
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 28, { col: '#4f8a3c', top: WOOD_L, style: 'slats' });
      // a roll of kraft paper and a vase
      bx(c, x - 12.5, -CH - 5.4, 11, 5.4, '#d9b382', 2.7, 1); el(c, x - 1.5, -CH - 2.7, 1.3, 2.7, '#c49a6a', 0.8);
      const vx = x + 7.5;
      for (const q of [[-2.6, -14, '#e84855'], [0.6, -17, '#ffd23f'], [3.2, -13.6, '#ff7eb6']]) { ln(c, [vx, -CH - 6, vx + q[0], -CH + q[1] + 3], '#3f8f4d', 0.8); }
      for (const q of [[-2.6, -14, '#e84855'], [0.6, -17, '#ffd23f'], [3.2, -13.6, '#ff7eb6']]) bloom(c, vx + q[0], -CH + q[1], 2.2, q[2]);
      pg(c, [vx - 2.6, -CH - 7, vx + 2.6, -CH - 7, vx + 3.2, -CH, vx - 3.2, -CH], al(GLASS, 0.85), 0.9);
      rc(c, vx - 2.4, -CH - 3.6, 4.8, 3, al('#7fd4f0', 0.6));
    },
  };

  DEFS.toys = {
    room: true, icon: 'toy', bunt: 'flags',
    frame: { wall: '#fff3b0', pattern: PAT.confetti(['#f25f5c', '#247ba0', '#70c1b3', '#ffb703'], 9, 5), wain: '#70c1b3', wainKind: 'panel', floor: '#ffe08a', floorKind: 'foam' },
    back(c, e) {
      const L = e.L, f = e.full;
      shelves(c, 4, -6, 64, 64, { col: '#f25f5c', back: '#ffe3c2', rows: 3, fill: FILL.toys, seed: 12, full: f });
      rc(c, 35, -68.6, 2, 61.6, '#f25f5c'); ln(c, [35, -68.6, 35, -7], al(INK, 0.5), 0.8); ln(c, [37, -68.6, 37, -7], al(INK, 0.5), 0.8);
      picture(c, 76, -88, 22, 20, 'rocket', '#247ba0');
      wallShelf(c, 72, -58, 33, WOOD, (cc, sx, sy) => { teddy(cc, sx + 7, sy, 0.8); blocks(cc, sx + 18, sy, 0.72); if (L >= 2) robot(cc, sx + 27, sy, 0.78); else duck(cc, sx + 26, sy, 0.8); });
      if (L >= 2) { balloons(c, 12, -70, ['#f25f5c', '#ffd23f', '#70c1b3', '#247ba0']); balloons(c, 62, -70, ['#ff7eb6', '#3d8bd9', '#ffb703', '#5cc46b']); }
      if (L >= 3) trainToy(c, 20, -70);
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 32, { col: '#247ba0', top: '#ffd23f', style: 'check', col2: '#3a92bd' });
      register(c, x + 7, -CH);
      // jack-in-the-box
      bx(c, x - 13, -CH - 6.4, 7, 6.4, '#f25f5c', 0.8, 0.9); star(c, x - 9.5, -CH - 3.2, 1.8, '#ffd23f', 0);
      ln(c, [x - 9.5, -CH - 6.4, x - 8.4, -CH - 8, x - 10.6, -CH - 9.6, x - 9.5, -CH - 11], INK, 1);
      ci(c, x - 9.5, -CH - 13.2, 2.6, '#ffe0b8', 0.9); pg(c, [x - 12, -CH - 14.6, x - 7, -CH - 14.6, x - 9.5, -CH - 19], '#5cc46b', 0.8);
    },
  };

  DEFS.books = {
    room: true, icon: 'book', bunt: 'lights',
    frame: { wall: '#e6dccb', pattern: PAT.stripes('#ddd0b9', 10, 4), wain: '#2a6f5b', wainKind: 'panel', floor: '#a8794e', floorKind: 'wood' },
    back(c, e) {
      const L = e.L, f = e.full;
      shelves(c, 4, -6, 30, 82, { col: WOOD_D, back: '#5a3d2b', rows: 5, fill: FILL.books, seed: 3, full: f });
      shelves(c, 36, -6, 30, 82, { col: WOOD_D, back: '#5a3d2b', rows: 5, fill: FILL.books, seed: 8, full: f });
      ladder(c, 39, -6, 51, -86, WOOD_L);
      picture(c, 74, -88, 27, 20, 'peak', WOOD_D);
      wallShelf(c, 71, -58, 34, WOOD, FILL.books, 10, 21, f);
      if (L >= 2) {
        // a globe on the shelf end and a floor reading lamp
        ci(c, 99, -66, 4.4, '#4cc9f0', 1); pg(c, [96.4, -68, 99, -69.4, 101, -66.4, 98.4, -64.6], '#5cc46b', 0); ci(c, 99, -66, 4.4, null, 1);
        c.beginPath(); c.arc(99, -66, 5.6, Math.PI * 0.75, Math.PI * 1.9); c.strokeStyle = GOLD_D; c.lineWidth = 1; c.stroke();
        ln(c, [99, -60.4, 99, -61.6], INK, 1.4);
        glow(c, 69, -58, 18, LAMP, 0.45);
        ln(c, [69, -6, 69, -56], INK, 2.4); ln(c, [69, -6, 69, -56], GOLD_D, 1);
        el(c, 69, -6.6, 4, 1.2, GOLD_D, 0.8);
        pg(c, [66, -64, 72, -64, 74.5, -56, 63.5, -56], '#2a8a5b', 1.1); rc(c, 64, -56.4, 10, 1, LAMP);
      }
      if (L >= 3) clock(c, 88, -68, 4.6, GOLD_D);
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 34, { col: '#2a6f5b', top: WOOD_L, style: 'panel' });
      bankerLamp(c, x - 9, -CH);
      bookStack(c, x + 8, -CH, e.L >= 2 ? 4 : 3);
    },
  };

  DEFS.clothes = {
    room: true, icon: 'clothes', bunt: 'lights',
    frame: { wall: '#f3e9f7', pattern: PAT.stripes('#ecdcf3', 16, 7), wain: '#6a2fa0', wainKind: 'stripe', wain2: '#8a4fc0', floor: '#e6d5c3', floorKind: 'wood' },
    back(c, e) {
      const L = e.L, f = e.full, cols = ['#9d4edd', '#ff7eb6', '#2ec4b6', '#ffd23f', '#e84855', '#3d8bd9', '#f4f1ea', '#2b2230'];
      rail(c, 6, -86, 94, ['tee', 'dress', 'coat'], cols, 41, f);
      rail(c, 22, -54, 78, ['pants', 'tee', 'jersey'], cols, 43, f);
      for (const x of [7, 99]) { ln(c, [x, -88, x, -84], INK, 1.2); }
      mannequin(c, 11, -6, 'dress', '#ff7eb6', '#ffd23f');
      shelves(c, 105, -50, 34, 38, { rows: 3, fill: FILL.folded, col: WOOD_L, back: '#dccbe6', seed: 44, full: f });
      if (L >= 2) mannequin(c, 98, -6, 'suit', '#3d8bd9', '#2b2230');
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 34, { col: '#6a2fa0', top: '#f3e9f7', style: 'band', col2: '#c9a0ff' });
      register(c, x + 8, -CH);
      for (let i = 0; i < 3; i++) bx(c, x - 13 + (i % 2) * 0.6, -CH - (i + 1) * 2.4, 9, 2.4, ['#ff7eb6', '#2ec4b6', '#ffd23f'][i], 0.9, 0.6);
      shopBag(c, x - 3, -CH, '#c9a0ff');
    },
  };

  DEFS.music = {
    room: true, icon: 'music', bunt: 'lights',
    frame: { wall: '#22223b', pattern: PAT.waves(al('#f2a541', 0.16), 12), wain: '#3a3346', wainKind: 'bead', rail: '#f2a541', floor: '#4a4458', floorKind: 'check', floor2: '#2b2230' },
    back(c, e) {
      const L = e.L, cols = ['#f2a541', '#e84855', '#4cc9f0', '#9d4edd', '#5cc46b', '#ff7eb6', '#f4f1ea'];
      const rows = L >= 2 ? 3 : 2;
      for (let r = 0; r < rows; r++) for (let i = 0; i < 3; i++) {
        const k = r * 3 + i, x = 6 + i * 13.5, y = -87 + r * 14.5;
        if (k % 2 === 0) { c.save(); c.beginPath(); c.rect(x + 6, y - 2, 12, 16); c.clip(); vinyl(c, x + 9, y + 6.25, 5.8, cols[(k + 3) % cols.length]); c.restore(); }
        sleeve(c, x, y, 12.5, cols[k % cols.length], k);
      }
      guitar(c, 54, -87, 'electric', '#e84855');
      if (L >= 2) guitar(c, 64.5, -82, 'acoustic', '#d9824a');
      recordBin(c, 5, 29, 7, cols); recordBin(c, 37, 29, 8, cols);
      picture(c, 76, -88, 20, 24, 'note', '#f2a541');
      speaker(c, 90, -6, 15, 34, '#3a3346');
      if (L >= 3) {
        const nx = 82, ny = -52;
        glow(c, nx, ny - 4, 16, '#ff7eb6', 0.5);
        ln(c, [nx - 3, ny + 2, nx - 3, ny - 10, nx + 4, ny - 12, nx + 4, ny], '#ffc2e0', 1.6);
        ci(c, nx - 4.6, ny + 2, 2, null, 1.6, '#ffc2e0'); ci(c, nx + 2.4, ny, 2, null, 1.6, '#ffc2e0');
      }
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 34, { col: '#3a3346', top: '#5b536b', style: 'glow', col2: '#f2a541' });
      turntable(c, x - 6, -CH);
      sleeve(c, x + 6, -CH - 9, 8.5, '#4cc9f0', 1);
    },
    live(c, e, t) {
      const x = e.kx - 7;
      for (let i = 0; i < 2; i++) {
        const p = (t * 0.35 + i * 0.5) % 1, nx = x + Math.sin(p * 6 + i * 2) * 3.5 - p * 4, ny = -CH - 8 - p * 22;
        c.globalAlpha = (1 - p) * Math.min(1, p * 5);
        c.strokeStyle = '#f2a541'; c.fillStyle = '#f2a541'; c.lineWidth = 1;
        c.beginPath(); c.ellipse(nx, ny, 1.6, 1.15, -0.4, 0, TAU); c.fill();
        c.beginPath(); c.moveTo(nx + 1.4, ny); c.lineTo(nx + 1.4, ny - 5.5); c.lineTo(nx + 3.4, ny - 4.2); c.stroke();
      }
      c.globalAlpha = 1;
    },
  };

  DEFS.shoes = {
    room: true, icon: 'shoes', bunt: 'flags',
    frame: { wall: '#e8eef5', pattern: PAT.hstripes('#dce5ef', 12, 5), wain: '#3d5a80', wainKind: 'panel', floor: '#c9d5e2', floorKind: 'tile' },
    back(c, e) {
      const L = e.L, f = e.full;
      for (let r = 0; r < 3; r++) wallShelf(c, 5, -38 - r * 16, 59, '#f4f1ea', FILL.shoes, 9, 50 + r, f);
      if (L >= 2) { bx(c, 8, -88, 22, 12, '#e84855', 2, 1); tx(c, 'NEW', 19, -81.8, 6.4, CREAM, 700); }
      // try-on seat with an open box
      bx(c, 17, -10.5, 4, 4.5, WOOD_D, 0.5, 0.9); bx(c, 45, -10.5, 4, 4.5, WOOD_D, 0.5, 0.9);
      bx(c, 14, -16.5, 38, 6.5, '#3d5a80', 3, 1.2); rc(c, 17, -15.6, 32, 1.1, al(WHITE, 0.3));
      bx(c, 38, -22, 11, 5.5, '#e84855', 0.6, 0.9); bx(c, 36.8, -26.8, 7, 4.6, '#e84855', 0.6, 0.9, INK);
      shoe(c, 43.6, -22, 'sneaker', WHITE, 0.6);
      // floor mirror
      mirror(c, 64, -66, 7, 60, WOOD_D);
      // boxes behind the counter
      const bc = ['#e84855', '#3d5a80', '#f2a541', '#2a9d8f', '#ff7eb6', '#8f6239'];
      for (let r = 0; r < (L >= 2 ? 5 : 4); r++) for (let i = 0; i < 2; i++) {
        const bx0 = 75 + i * 15, by = -50 - r * 7.4;
        bx(c, bx0, by - 7, 14, 7, bc[(r * 2 + i) % bc.length], 0.6, 0.9);
        rc(c, bx0 + 0.6, by - 6.4, 12.8, 1.4, al(WHITE, 0.25)); rc(c, bx0 + 4.5, by - 4.2, 5, 2.4, CREAM);
      }
      bx(c, 73, -50, 34, 2.4, WOOD, 0.8, 1);
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 32, { col: '#293f5c', top: '#e8eef5', style: 'panel' });
      register(c, x - 8, -CH);
      bx(c, x + 1.5, -CH - 5, 13, 5, '#f2a541', 0.6, 0.9); shoe(c, x + 8, -CH - 4.4, 'heel', '#e84855', 0.7);
    },
  };

  DEFS.grocer = {
    room: true, icon: 'grocery', bunt: 'flags',
    frame: { wall: '#eef7ee', pattern: PAT.tiles('#dcefdc', 12), wain: '#2a9d8f', wainKind: 'tile', wain2: '#48b3a6', floor: '#d6e0d2', floorKind: 'tile' },
    back(c, e) {
      const L = e.L, f = e.full;
      fridge(c, 4, -6, 44, 82, { doors: 2, fill: [FILL.bottles, FILL.cans, FILL.jars, FILL.bottles], seed: 61, full: f, head: '#2a9d8f' });
      shelves(c, 52, -6, 84, 78, { col: '#dfe7ee', back: '#b9cbc8', rows: 4, fill: [FILL.cans, FILL.boxes, FILL.jars, FILL.mixed], seed: 62, full: f });
      // produce stand
      const px = 140;
      bx(c, px + 2, -24, 37, 18, WOOD_D, 1, 1.2);
      rc(c, px + 3, -23, 35, 1.2, al(WHITE, 0.25));
      if (L >= 2) {
        rc(c, px + 6, -44, 2.2, 20, WOOD_D); rc(c, px + 32, -44, 2.2, 20, WOOD_D);
        crate(c, px + 4, -42, 16, 7.5, ['lemon', 'lime'], 3, WOOD);
        crate(c, px + 21, -42, 16, 7.5, ['plum', 'orange'], 4, WOOD);
      }
      crate(c, px + 1, -24, 19, 9, ['apple', 'orange'], 1, WOOD);
      crate(c, px + 20.5, -24, 19, 9, ['lettuce', 'tomato'], 2, WOOD);
      bx(c, px + 4, -71, 32, 11, '#3fa34d', 2, 1.1); tx(c, 'FRESH', px + 20, -65.3, 6.4, CREAM, 700);
      ln(c, [px + 9, -71, px + 12, -78], INK, 0.8); ln(c, [px + 31, -71, px + 28, -78], INK, 0.8); ci(c, px + 20, -78, 1, STEEL_D, 0.6);
      // specials board behind the till
      bx(c, 182, -88, 28, 30, WOOD_D, 2, 1.2); bx(c, 184.4, -85.6, 23.2, 25.2, CREAM, 1, 0.8);
      tx(c, 'DEALS', 196, -81, 5.4, '#e84855', 700);
      for (let i = 0; i < 3; i++) { rc(c, 187, -76 + i * 4.6, 10, 1.3, al(INK, 0.5)); rc(c, 200, -76 + i * 4.6, 5, 1.3, '#2a9d8f'); }
    },
    hang(c, e) { for (const x of [28, 184]) lamp(c, x, 12, 'tube', 15); },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 36, { col: '#2a9d8f', top: '#3a3346', style: 'band', col2: '#e9c46a' });
      rc(c, x - 16, -CH + 0.8, 22, 1, '#5b536b');
      boxI(c, x - 12, -CH, 5, 6, '#ff8c42'); can(c, x - 6, -CH, '#e84855');
      register(c, x + 9, -CH);
      // a red basket by the till
      const bx0 = x - 22;
      bx(c, bx0 - 6, -8, 12, 8, '#e84855', [0, 0, 2, 2], 1.1);
      ln(c, [bx0 - 4, -8, bx0 - 4, -1], al(WHITE, 0.55), 0.8); ln(c, [bx0, -8, bx0, -1], al(WHITE, 0.55), 0.8); ln(c, [bx0 + 4, -8, bx0 + 4, -1], al(WHITE, 0.55), 0.8);
      c.beginPath(); c.arc(bx0, -8, 4.6, Math.PI, 0); c.strokeStyle = INK; c.lineWidth = 1.1; c.stroke();
    },
  };

  DEFS.sports = {
    room: true, icon: 'sport', bunt: 'flags',
    frame: { wall: '#e3f2fd', pattern: PAT.peaks('#cfe5f7', '#bfdcf3'), wain: '#003049', wainKind: 'stripe', wain2: '#f77f00', floor: '#5cc46b', floorKind: 'turf' },
    back(c, e) {
      const L = e.L, f = e.full;
      // ball cage
      const kinds = ['basket', 'foot', 'beach', 'volley', 'tennis', 'basket', 'foot'];
      const balls = [[11, -10.5, 4.4], [20, -10.5, 4.4], [29, -10.5, 4.4], [15.5, -18.5, 4.4], [24.5, -18.5, 4.4], [20, -26, 4.2], [11.5, -25.6, 3]];
      const nb = f >= 0.85 ? 7 : 5;
      for (let i = 0; i < nb; i++) ball(c, balls[i][0], balls[i][1], balls[i][2], kinds[i]);
      c.strokeStyle = INK; c.lineWidth = 1; c.beginPath();
      for (let x = 6; x <= 34; x += 4.67) { c.moveTo(x, -6); c.lineTo(x, -24); }
      c.stroke();
      bx(c, 5, -25, 30, 2.2, STEEL_D, 1, 1); bx(c, 5, -7.4, 30, 2, STEEL_D, 1, 1);
      // jerseys
      rail(c, 40, -86, 60, ['jersey'], ['#f77f00', '#003049', '#e84855', '#2ec4b6', '#ffd23f'], 71, f);
      racket(c, 44, -60, '#e84855', -0.2); racket(c, 53, -60, '#3d8bd9', 0.2);
      skateboard(c, 64, -50, 32, '#9d4edd');
      bx(c, 66, -46, 2, 3, STEEL_D, 0.5, 0.6); bx(c, 92, -46, 2, 3, STEEL_D, 0.5, 0.6);
      if (L >= 2) { bike(c, 11, -71, '#e84855'); ln(c, [11, -79, 11, -84], INK, 0.9); ln(c, [32, -79, 32, -84], INK, 0.9); }
      // trophies behind the counter
      wallShelf(c, 106, -62, 34, WOOD, (cc, sx, sy) => { trophy(cc, sx + 6, sy, 1); trophy(cc, sx + 16, sy, 1.25); if (L >= 2) trophy(cc, sx + 26, sy, 1); });
      pennant(c, 108, -86, '#f77f00', '#003049');
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 34, { col: '#003049', top: '#f77f00', style: 'band', col2: '#f77f00' });
      ball(c, x + 9, -CH - 4.4, 4.4, 'basket');
      bottle(c, x - 10, -CH, 10, '#2ec4b6', 4);
      ball(c, x - 3, -CH - 2.8, 2.8, 'tennis');
    },
  };

  function gadgetScreens(e) {
    return e.L >= 2 ? [[8, -88, 38, 26, 'sunset'], [50, -86, 28, 21, 'wave'], [82, -86, 18, 21, 'bars']] : [[10, -88, 40, 26, 'sunset'], [56, -86, 30, 22, 'wave']];
  }
  DEFS.gadgets = {
    room: true, icon: 'gadget', bunt: 'lights',
    frame: { wall: '#eceff4', pattern: PAT.circuit(al('#00b4d8', 0.24), 7), wain: '#14213d', wainKind: 'stripe', wain2: '#00b4d8', floor: '#d5dbe4', floorKind: 'tile' },
    back(c, e) {
      const L = e.L;
      for (const s of gadgetScreens(e)) screen(c, s[0], s[1], s[2], s[3], s[4]);
      wallShelf(c, 8, -52, 92, '#dfe7ee', (cc, sx, sy) => {
        const cols = ['#00b4d8', '#e84855', '#ffd23f', '#5cc46b', '#9d4edd', '#ff8c42', '#2b2230'];
        for (let i = 0; i < 8; i++) {
          const px = sx + 6 + i * 11;
          if (i % 3 === 0) headphones(cc, px, sy, cols[i % cols.length]);
          else if (i % 3 === 1) { bx(cc, px - 4, sy - 9, 8, 9, WHITE, 1, 0.9); bx(cc, px - 2, sy - 7.6, 4, 6.6, cols[(i + 2) % cols.length], 0.8, 0.6); }
          else speaker(cc, px - 3.4, sy, 6.8, 9, cols[(i + 4) % cols.length]);
        }
      });
      // display plinths with phones and tablets
      for (const p of [[12, 34], [56, 36]]) {
        bx(c, p[0], -22, p[1], 16, WHITE, 1.5, 1.2); rc(c, p[0] + 1, -21, p[1] - 2, 1.2, al('#00b4d8', 0.5));
        rc(c, p[0] + 1.5, -9.5, p[1] - 3, 2.6, al(INK, 0.12));
        const n = Math.floor(p[1] / 9);
        for (let i = 0; i < n; i++) phone(c, p[0] + 5 + i * 9, -22, ['#4cc9f0', '#5cc46b', '#ff7eb6', '#ffd23f'][i % 4], i === 1 ? 7.4 : 4.6, i === 1 ? 8 : 9);
      }
      // logo panel behind the counter
      bx(c, 107, -88, 32, 26, '#14213d', 3, 1.2);
      glow(c, 123, -75, 18, '#00d4ff', 0.35);
      pg(c, [125, -85, 116, -74, 122, -74, 119.5, -65, 130, -77, 124, -77], '#ffd23f', 1);
      if (L >= 3) { for (let i = 0; i < 3; i++) phone(c, 112 + i * 11, -50, '#00d4ff', 5, 9); bx(c, 106, -50, 34, 2.4, STEEL_L, 0.8, 1); }
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 34, { col: '#14213d', top: '#eceff4', style: 'glow', col2: '#00d4ff' });
      // a laptop
      pg(c, [x - 15, -CH, x - 1, -CH, x - 2, -CH - 1.4, x - 14, -CH - 1.4], STEEL, 0.8);
      pg(c, [x - 13.6, -CH - 1.4, x - 3, -CH - 1.4, x - 1.4, -CH - 11, x - 12, -CH - 11], '#2b2230', 0.9);
      pg(c, [x - 12.6, -CH - 2.6, x - 3.8, -CH - 2.6, x - 2.6, -CH - 9.8, x - 11.2, -CH - 9.8], '#4cc9f0', 0);
      phone(c, x + 9, -CH, '#5cc46b', 5, 9);
    },
    live(c, e, t) {
      const S = gadgetScreens(e);
      // the wave screen
      const w = S[1], sx = w[0] + 1.6, sy = w[1] + 1.6, sw = w[2] - 3.2, sh = w[3] - 3.2;
      c.save(); c.beginPath(); c.rect(sx, sy, sw, sh); c.clip();
      c.strokeStyle = '#7df9ff'; c.lineWidth = 1.2; c.beginPath();
      for (let i = 0; i <= sw; i += 2) { const yy = sy + sh / 2 + Math.sin(i * 0.45 - t * 5) * sh * 0.26 * Math.sin(i * 0.1 + t); if (i) c.lineTo(sx + i, yy); else c.moveTo(sx + i, yy); }
      c.stroke(); c.restore();
      if (S[2]) {                                   // equaliser
        const b = S[2], bx0 = b[0] + 2.4, by = b[1] + b[3] - 2.4, bw = (b[2] - 4.8) / 4;
        c.fillStyle = '#2b2230'; c.fillRect(b[0] + 1.6, b[1] + 1.6, b[2] - 3.2, b[3] - 3.2);
        for (let i = 0; i < 4; i++) { const h = (b[3] - 6) * (0.35 + 0.65 * Math.abs(Math.sin(t * (2.6 + i * 0.7) + i))); c.fillStyle = ['#4cc9f0', '#5cc46b', '#ffd23f', '#ff8c42'][i]; c.fillRect(bx0 + i * bw + 0.4, by - h, bw - 0.8, h); }
      }
      const s0 = S[0], q = (t * 0.25) % 1;                   // a glint across the big screen
      c.fillStyle = al(WHITE, 0.18 * Math.sin(q * Math.PI));
      c.fillRect(s0[0] + 1.6 + (s0[2] - 6) * q, s0[1] + 1.6, 3, s0[3] - 3.2);
    },
  };

  DEFS.jewel = {
    room: true, icon: 'jewel', bunt: 'lights',
    frame: { wall: '#2b1f3a', pattern: PAT.lattice(al('#e0b84c', 0.14), 14), wain: '#1c1326', wainKind: 'panel', rail: '#e0b84c', floor: '#4a2340', floorKind: 'speck', floor2: ['#6a3360', '#6a3360', '#e0b84c'] },
    back(c, e) {
      const L = e.L, x = e.kx;
      // velvet drape behind the jeweller with a big stone emblem
      bx(c, x - 17, -90, 34, 84, '#5a2050', 2, 1.2);
      c.strokeStyle = '#47183f'; c.lineWidth = 1; c.beginPath(); for (let px = x - 12; px < x + 16; px += 6) { c.moveTo(px, -88); c.lineTo(px, -8); } c.stroke();
      glow(c, x, -72, 16, '#ff7eb6', 0.35);
      gem(c, x, -72, 8, '#7df9ff');
      // two lit niches
      for (const nx of [19, 89]) {
        c.beginPath(); c.moveTo(nx - 12, -36); c.lineTo(nx - 12, -72); c.arc(nx, -72, 12, Math.PI, 0); c.lineTo(nx + 12, -36); c.closePath();
        paint(c, GOLD, 1.3);
        c.beginPath(); c.moveTo(nx - 10, -38); c.lineTo(nx - 10, -72); c.arc(nx, -72, 10, Math.PI, 0); c.lineTo(nx + 10, -38); c.closePath();
        c.fillStyle = Gfx.lin(c, 0, -82, 0, -38, [[0, '#ffe9b0'], [1, '#c98a6a']]); c.fill(); paint(c, null, 0.9);
        necklaceBust(c, nx, -39, '#3a1d33', nx < 50 ? '#e84855' : '#3d8bd9');
        bx(c, nx - 13, -37, 26, 3, GOLD_D, 1, 1);
      }
      if (L >= 2) { sconce(c, 41, -62, GOLD_D); sconce(c, 67, -62, GOLD_D); }
    },
    hang(c, e) { if (e.L >= 3) chandelier(c, e.W / 2, 22, 3); },
    front(c, e) {
      const x = e.kx, stones = ['#e84855', '#7df9ff', '#5cc46b', '#9d4edd', '#ffd23f'];
      displayCase(c, x - 26, 52, 27, { col: '#5a3040', base: 13, bed: '#3a1d33', trim: GOLD, items: (cc, x0, y0, w) => {
        for (let i = 0; i < 5; i++) ringBox(cc, x0 + 5 + i * (w - 10) / 4, y0, stones[i]);
      } });
    },
    live(c, e, t) {
      const P = [[19, -44.4], [89, -44.4], [e.kx, -72], [e.kx - 2, -78]];
      for (let i = 0; i < P.length; i++) {
        const k = Math.sin(t * 2.3 + i * 1.9);
        if (k > 0.2) sparkle(c, P[i][0] + 2, P[i][1] - 2, 1.2 + 2.6 * (k - 0.2), WHITE);
      }
    },
  };

  // ------------------------------------------------------------ FUN
  function arcadeSlots(e) {
    const n = [0, 4, 5, 6][e.L], a = 17, b = e.W - 17, out = [];
    for (let i = 0; i < n; i++) out.push(lerp(a, b, i / (n - 1)));
    return out;
  }
  const CABCOL = ['#f72585', '#4361ee', '#ff8c42', '#2ec4b6', '#9d4edd', '#ffd23f'];
  function cabinet(c, x, kind, col) {            // x centre, standing on the floor
    const y = -3;
    c.fillStyle = al(INK, 0.25); c.beginPath(); c.ellipse(x, y + 0.6, 11, 1.6, 0, 0, TAU); c.fill();
    if (kind === 'claw') {
      bx(c, x - 11, y - 30, 22, 30, col, [0, 0, 2, 2], 1.3);
      rc(c, x + 6, y - 29, 4, 28, sd(col, -0.18));
      bx(c, x - 3.5, y - 16, 7, 9, '#2b2230', 1, 0.9); rc(c, x - 2, y - 14, 4, 1.2, '#ffd23f');
      bx(c, x - 10, y - 33, 20, 3.4, sd(col, 0.3), 1, 1);
      ci(c, x - 4.5, y - 30, 1.6, '#e84855', 0.7); ln(c, [x + 3, y - 32, x + 3, y - 36], INK, 1.2); ci(c, x + 3, y - 37, 1.6, '#ffd23f', 0.8);
      bx(c, x - 11, y - 62, 22, 29, al('#e9fbff', 0.9), 1, 1.2);
      const toys = [['#ff7eb6', -6], ['#ffd23f', -1], ['#4cc9f0', 4.4], ['#5cc46b', 7.4], ['#ff8c42', -3.4]];
      toys.forEach((q, i) => { ci(c, x + q[1], y - 36.5 - (i > 2 ? 4 : 0), 3, q[0], 0.8); c.fillStyle = INK; c.fillRect(x + q[1] - 1.1, y - 37.6 - (i > 2 ? 4 : 0), 0.7, 0.7); c.fillRect(x + q[1] + 0.5, y - 37.6 - (i > 2 ? 4 : 0), 0.7, 0.7); });
      shine(c, x - 10.5, y - 61.5, 21, 28, 0.32);
      bx(c, x - 12, y - 68, 24, 7, col, [3, 3, 0, 0], 1.3); rc(c, x - 9, y - 66, 18, 2.6, '#ffe58a');
      return;
    }
    bx(c, x - 9.5, y - 62, 19, 62, col, [3, 3, 1, 1], 1.3);
    rc(c, x + 5.8, y - 60, 3, 58, sd(col, -0.2));
    rc(c, x - 8.4, y - 60, 1.2, 58, al(WHITE, 0.25));
    bx(c, x - 8.4, y - 61, 16.8, 7.4, '#fff3b0', 1.5, 1);
    rc(c, x - 6.4, y - 58.6, 12.8, 1.2, col); rc(c, x - 4.4, y - 56.2, 8.8, 1.2, col);
    bx(c, x - 7.6, y - 52.5, 15.2, 14.5, '#1b1b3a', 1.6, 1.1);
    rc(c, x - 6, y - 51, 12, 11.5, '#2b3a7a');
    pg(c, [x - 9.5, y - 37, x + 9.5, y - 37, x + 11, y - 31, x - 11, y - 31], sd(col, 0.3), 1.1);
    ln(c, [x - 5, y - 34, x - 5, y - 38.6], INK, 1.2); ci(c, x - 5, y - 39.4, 1.5, '#e84855', 0.7);
    ci(c, x + 1.6, y - 34.4, 1.2, '#ffd23f', 0.6); ci(c, x + 5, y - 34.4, 1.2, '#4cc9f0', 0.6);
    bx(c, x - 4.6, y - 24, 9.2, 11, '#2b2230', 1, 0.9);
    rc(c, x - 2.8, y - 21.5, 1.6, 3, '#ff8c42'); rc(c, x + 1.2, y - 21.5, 1.6, 3, '#ff8c42');
    rc(c, x - 9, y - 4, 18, 3.4, sd(col, -0.35));
  }
  DEFS.arcade = {
    room: true, icon: 'fun', bunt: 'lights',
    frame: { wall: '#1b1b3a', pattern: PAT.neon(['#f72585', '#4cc9f0', '#ffd23f', '#7df9ff'], 5), wain: '#2c2a5a', wainKind: 'stripe', wain2: '#f72585', rail: '#4cc9f0', floor: '#2b2450', floorKind: 'speck', floor2: ['#f72585', '#4cc9f0', '#ffd23f'] },
    back(c, e) {
      arcadeSlots(e).forEach((x, i) => cabinet(c, x, e.L >= 2 && i === 1 ? 'claw' : 'game', CABCOL[i % CABCOL.length]));
    },
    hang(c, e) { lamp(c, 10, 6, 'spot', '#f72585'); lamp(c, e.W - 10, 6, 'spot', '#4cc9f0'); },
    live(c, e, t, it) {
      const S = arcadeSlots(e);
      for (let i = 0; i < S.length; i++) {
        const x = S[i], claw = e.L >= 2 && i === 1;
        if (claw) {
          const cx = x + Math.sin(t * 0.9 + i) * 6.5, drop = Math.max(0, Math.sin(t * 0.45 + i) - 0.6) * 18;
          ln(c, [x - 10, -63.6, x + 10, -63.6], STEEL_D, 1.2);
          ln(c, [cx, -63, cx, -57 + drop], INK, 0.8);
          ln(c, [cx - 2.8, -53.4 + drop, cx - 1.6, -57 + drop, cx + 1.6, -57 + drop, cx + 2.8, -53.4 + drop], STEEL_D, 1.1);
          continue;
        }
        const sx = x - 6, sy = -54, sw = 12, sh = 11.5;
        if (it.broken) {
          const r = mulberry32(((t * 12) | 0) + i * 31);
          c.fillStyle = '#3a3346'; c.fillRect(sx, sy, sw, sh);
          c.fillStyle = al(WHITE, 0.4); for (let k = 0; k < 5; k++) c.fillRect(sx + r() * 11, sy + r() * 10.5, 1, 1);
          continue;
        }
        const g = ['#1b2a6b', '#3a1450', '#0f3b3a', '#4a2a10'][i % 4];
        c.fillStyle = g; c.fillRect(sx, sy, sw, sh);
        c.fillStyle = al(WHITE, 0.6); for (let k = 0; k < 3; k++) c.fillRect(sx + ((k * 4.3 + t * 6 * (k + 1)) % sw), sy + 1.5 + k * 3.4, 0.9, 0.9);
        const px = sx + 2 + (Math.sin(t * 2 + i * 1.3) * 0.5 + 0.5) * (sw - 5);
        c.fillStyle = CABCOL[(i + 2) % CABCOL.length]; c.fillRect(px, sy + sh - 3.2, 3, 2);
        const ex = sx + 1 + ((t * 4 + i * 3) % (sw - 2.5));
        c.fillStyle = '#ffd23f'; c.fillRect(ex, sy + 2 + (i % 3) * 1.4, 2, 2);
        c.fillStyle = al(CABCOL[i % CABCOL.length], 0.18 + 0.1 * Math.sin(t * 3 + i));
        c.beginPath(); c.ellipse(x, -38, 12, 5, 0, 0, TAU); c.fill();
      }
    },
    dim(c, e) { c.beginPath(); c.rect(0, TOP, e.W, RH); },
    spark: (e) => [arcadeSlots(e)[0], -46],
    tag: (e) => [arcadeSlots(e)[0] + 4, -70],
  };

  DEFS.salon = {
    room: true, icon: 'beauty', bunt: 'lights',
    frame: { wall: '#ffe5ec', pattern: PAT.dots('#ffd0dc', 12, 2.2), wain: '#f7f1f3', wainKind: 'tile', wain2: '#f3d3dc', rail: '#fb6f92', floor: '#f4f1ea', floorKind: 'check', floor2: '#3a3346' },
    back(c, e) {
      const S = e.spots, L = e.L, gap = S.length > 1 ? S[1] - S[0] : 20, mw = Math.min(gap - 3, 15);
      const face = e.kx < S[0] ? -1 : 1;
      picture(c, 6, -88, 18, 18, 'scissors', '#c9184a');
      wallShelf(c, 4, -60, 30, '#fb6f92', (cc, sx, sy) => { const cols = ['#9d4edd', '#2ec4b6', '#ffd23f', '#fb6f92', '#5cc46b']; for (let i = 0; i < 5; i++) bottle(cc, sx + 3 + i * 5.6, sy, 8 + (i % 2) * 1.6, cols[i], 3.4); });
      for (let i = 0; i < S.length; i++) {
        const x = S[i];
        mirror(c, x - mw / 2, -82, mw, 30, '#fb6f92', L >= 2 ? 3 : 0);
        bx(c, x - mw / 2 - 1, -51, mw + 2, 2.4, CREAM, 1, 0.9);
        bottle(c, x - mw / 2 + 3, -51, 6.5, ['#9d4edd', '#2ec4b6', '#ffd23f'][i % 3], 2.6);
      }
      if (L >= 2) {
        const x = S[S.length - 1] + 2;
        ln(c, [x + 6, -6, x + 6, -46], INK, 2.6); ln(c, [x + 6, -6, x + 6, -46], STEEL_L, 1.2);
        el(c, x + 6, -6.4, 4.4, 1.2, STEEL_D, 0.8);
        c.beginPath(); c.ellipse(x, -42, 7.4, 8, 0.2, Math.PI * 0.85, Math.PI * 2.2); c.closePath(); paint(c, '#c9184a', 1.1);
        ln(c, [x - 5, -38, x + 5.6, -36], al(WHITE, 0.6), 1);
      }
      for (let i = 0; i < S.length; i++) salonChair(c, S[i], -3, '#3a3346', face);
    },
    front(c, e) {
      const x = e.kx;
      counter(c, x, 26, { col: '#fb6f92', top: CREAM, style: 'stripes', col2: '#ffc2d1' });
      bottle(c, x - 7, -CH, 9, '#9d4edd', 3.6);
      // a comb and scissors on the desk
      bx(c, x - 2, -CH - 2.2, 9, 2.2, '#2ec4b6', 0.6, 0.7);
      c.strokeStyle = INK; c.lineWidth = 0.5; c.beginPath(); for (let i = 0; i < 6; i++) { c.moveTo(x - 1 + i * 1.4, -CH - 2.2); c.lineTo(x - 1 + i * 1.4, -CH - 0.6); } c.stroke();
    },
  };

  const KARA = { scr: [46, -90, 52, 28] };
  DEFS.karaoke = {
    room: true, icon: 'mic', bunt: 'lights',
    frame: { wall: '#311847', pattern: PAT.starsky(al('#ffd23f', 0.55), 9), wain: '#4a2563', wainKind: 'stripe', wain2: '#ee4266', rail: '#ffd23f', floor: '#3a2350', floorKind: 'check', floor2: '#5a3570' },
    back(c, e) {
      const L = e.L, W = e.W;
      curtain(c, 3, TOP + CORN, 20, 98, '#ee4266', -1);
      curtain(c, W - 23, TOP + CORN, 20, 98, '#ee4266', 1);
      const s = KARA.scr;
      bx(c, s[0] - 3, s[1] - 2, s[2] + 6, s[3] + 4, '#1b1028', 2, 1.2);
      screen(c, s[0], s[1], s[2], s[3], 'lyrics');
      speaker(c, 25, -6, 13, 32, '#2b2230'); speaker(c, W - 38, -6, 13, 32, '#2b2230');
      // a mic stand and a little drinks table
      ln(c, [59, -6, 59, -38], INK, 2.2); ln(c, [59, -6, 59, -38], STEEL, 1);
      ln(c, [59, -38, 63, -42], INK, 1.6); bx(c, 62, -45, 3, 5, '#5b6078', 1.4, 0.8);
      ln(c, [55, -6, 59, -10, 63, -6], INK, 1.4);
      if (L >= 2) { table(c, 85, -3, 10, 'round', '#ffd23f'); bottle(c, 83, -23.5, 7, '#4cc9f0', 2.8); bottle(c, 87.4, -23.5, 7, '#ff7eb6', 2.8); }
      // stage edge lights along the floor
      for (let x = 8; x < W - 4; x += 9) ci(c, x, -FL - 1.6, 1.1, '#ffd23f', 0.6);
    },
    hang(c, e) {
      lamp(c, 30, 6, 'spot', '#ffd23f'); lamp(c, e.W - 30, 6, 'spot', '#ee4266');
      if (e.L >= 2) discoBall(c, 112, 20);
      if (e.L >= 3) discoBall(c, 32, 22);
    },
    live(c, e, t) {
      const s = KARA.scr, sx = s[0] + 1.6, sy = s[1] + 1.6, sw = s[2] - 3.2, sh = s[3] - 3.2;
      const line = Math.floor(t * 0.4) % 3, p = (t * 0.4) % 1;
      c.fillStyle = '#ffd23f';
      c.fillRect(sx + sw * 0.12, sy + sh * (0.24 + line * 0.22), sw * (0.76 - line * 0.14) * p, sh * 0.1);
      ci(c, sx + sw * 0.12 + sw * (0.76 - line * 0.14) * p, sy + sh * (0.29 + line * 0.22) - 3, 1.3, '#ee4266', 0);
      // two sweeping beams
      const beams = [[30, '#ffd23f', 0], [e.W - 30, '#ee4266', 2]];
      for (const b of beams) {
        const a = Math.sin(t * 0.8 + b[2]) * 0.5, x0 = b[0], y0 = TOP + CORN + 6, len = 100;
        c.fillStyle = al(b[1], 0.13);
        c.beginPath(); c.moveTo(x0 - 2, y0); c.lineTo(x0 + 2, y0);
        c.lineTo(x0 + Math.sin(a + 0.16) * len, y0 + Math.cos(a + 0.16) * len); c.lineTo(x0 + Math.sin(a - 0.16) * len, y0 + Math.cos(a - 0.16) * len); c.closePath(); c.fill();
      }
      if (e.L >= 2) for (let i = 0; i < 4; i++) {
        const k = (t * 0.6 + i * 0.25) % 1, r = mulberry32((((t * 0.6 + i * 0.25) | 0) * 13 + i) | 0);
        const x = 10 + r() * (e.W - 20), y = -88 + r() * 70;
        sparkle(c, x, y, 2.6 * Math.sin(k * Math.PI), al(WHITE, 0.8));
      }
    },
  };
  function discoBall(c, x, drop) {
    const y = TOP + CORN + drop;
    ln(c, [x, TOP + CORN, x, y - 6], INK, 1);
    ci(c, x, y, 6, '#c9d3dd', 1.1);
    c.save(); c.beginPath(); c.arc(x, y, 6, 0, TAU); c.clip();
    c.strokeStyle = al(INK, 0.35); c.lineWidth = 0.5; c.beginPath();
    for (let k = -2; k <= 2; k++) { c.moveTo(x - 7, y + k * 2.4); c.lineTo(x + 7, y + k * 2.4); c.moveTo(x + k * 2.6, y - 7); c.lineTo(x + k * 2.6, y + 7); }
    c.stroke();
    rc(c, x - 3.6, y - 3.6, 2.4, 2.4, WHITE); rc(c, x + 1.2, y + 1.2, 2.4, 2.4, '#7df9ff'); rc(c, x - 1.2, y + 2.4, 2.4, 2.4, '#ff7eb6');
    c.restore(); ci(c, x, y, 6, null, 1.1);
  }

  function marqueeBulbs() {
    const out = [], x0 = 88, x1 = 164, y0 = -83, y1 = -63;
    for (let x = x0 + 3; x <= x1 - 3; x += 5.4) { out.push(x, y0 + 2.4); out.push(x, y1 - 2.4); }
    for (let y = y0 + 7.6; y <= y1 - 7; y += 5.2) { out.push(x0 + 2.4, y); out.push(x1 - 2.4, y); }
    return out;
  }
  const MBULBS = marqueeBulbs();
  DEFS.cinema = {
    room: true, icon: 'popcorn', bunt: null,
    frame: { wall: '#3d0c11', pattern: PAT.stripes(al('#f4d35e', 0.08), 18, 2), wain: '#5a1018', wainKind: 'panel', rail: '#f4d35e', floor: '#8d0801', floorKind: 'speck', floor2: ['#a8323a', '#a8323a', '#f4d35e'] },
    back(c, e) {
      const L = e.L, kx = e.kx;
      // ticket booth (back half: dome, side walls and the warm interior)
      bx(c, kx - 20, -64, 40, 58, '#c1272d', 2, 1.2);
      dome(c, kx, -64, 20, 12, -1, '#c1272d', 1.2);
      dome(c, kx, -64.5, 14, 8, -1, GOLD, 0.9);
      star(c, kx, -68.5, 3.2, CREAM, 0.8);
      c.fillStyle = Gfx.lin(c, 0, -58, 0, -20, [[0, '#6a3a24'], [1, '#3a1c12']]); c.fillRect(kx - 14, -58, 28, 38);
      glow(c, kx, -52, 14, LAMP, 0.6); ci(c, kx, -55.5, 1.8, '#fff3b0', 0.7);
      bx(c, kx - 13, -86, 26, 12, '#2b0a0e', 2, 1); tx(c, 'OPEN', kx, -79.8, 6, '#ffd23f', 700);
      ln(c, [kx - 8, -74, kx - 8, -70], INK, 0.8); ln(c, [kx + 8, -74, kx + 8, -70], INK, 0.8);
      // posters
      picture(c, 60, -86, 24, 34, 'rocket', GOLD);
      picture(c, 170, -86, 24, 34, 'ghost', GOLD);
      // doors
      bx(c, 96, -60, 60, 60, '#2b0a0e', [3, 3, 0, 0], 1.3);
      door(c, 99.5, 0, 26, 56, { col: '#7a1420', frame: '#5a1018', win: 'port', glass: '#ffd98a', rim: GOLD, knob: 1, bar: GOLD, kick: GOLD_D });
      door(c, 126.5, 0, 26, 56, { col: '#7a1420', frame: '#5a1018', win: 'port', glass: '#ffd98a', rim: GOLD, knob: -1, bar: GOLD, kick: GOLD_D });
      // marquee over the doors
      bx(c, 88, -83, 76, 20, GOLD, 3, 1.3);
      bx(c, 93, -78, 66, 10, CREAM, 1.5, 1);
      tx(c, 'NOW SHOWING', 126, -72.8, 6.2, '#8d0801', 700);
      c.fillStyle = '#b98a2e';
      for (let i = 0; i < MBULBS.length; i += 2) { c.beginPath(); c.arc(MBULBS[i], MBULBS[i + 1], 1.3, 0, TAU); c.fill(); }
      // popcorn machine on the right
      const px = 228;
      bx(c, px - 14, -30, 28, 24, '#c1272d', 2, 1.2); rc(c, px - 12, -26, 24, 2.4, GOLD);
      wheel(c, px - 9, -6, 4.2, GOLD_L); wheel(c, px + 9, -6, 4.2, GOLD_L);
      bx(c, px - 12, -56, 24, 26, al('#fff8dc', 0.95), 1, 1.2);
      for (let i = 0; i < 14; i++) ci(c, px - 9 + (i % 7) * 3, -33.5 - ((i / 7) | 0) * 3 - (i % 2), 1.9, '#fff2b3', 0.6);
      shine(c, px - 11.5, -55.5, 23, 25, 0.35);
      pg(c, [px - 15, -56, px + 15, -56, px + 11, -63, px - 11, -63], '#c1272d', 1.2);
      ci(c, px, -63, 2.2, GOLD, 0.9);
      if (L >= 2) {
        picture(c, 214, -88, 28, 22, 'heart', GOLD);
        rc(c, 98, -FL, 56, FL, '#c1272d'); rc(c, 98, -FL, 56, 1, al(WHITE, 0.3));
        stanchion(c, 76); stanchion(c, 92); rope(c, 76, 92);
        stanchion(c, 160); stanchion(c, 176); rope(c, 160, 176);
      }
    },
    hang(c, e) { if (e.L >= 3) { lamp(c, 70, 10, 'spot', GOLD); lamp(c, 182, 10, 'spot', GOLD); } },
    front(c, e) {
      const kx = e.kx;
      c.fillStyle = al('#cdeefa', 0.16); c.fillRect(kx - 14, -58, 28, 38);
      shine(c, kx - 14, -58, 28, 38, 0.16);
      c.strokeStyle = GOLD; c.lineWidth = 1.6; c.strokeRect(kx - 14, -58, 28, 38);
      ci(c, kx + 9, -25, 2.2, null, 1, GOLD_D);
      bx(c, kx - 21, -64, 7, 58, '#c1272d', [2, 0, 0, 2], 1.2); bx(c, kx + 14, -64, 7, 58, '#c1272d', [0, 2, 2, 0], 1.2);
      bx(c, kx - 22, -18, 44, 18, '#a51d24', [2, 2, 0, 0], 1.3);
      bx(c, kx - 19, -21, 38, 3.6, GOLD_L, 1.2, 1.1);
      bx(c, kx - 14, -14, 28, 9, GOLD, 1.5, 1);
      tx(c, 'TICKETS', kx, -9.3, 5.6, '#5a1018', 700);
    },
    live(c, e, t) {
      const k = Math.floor(t * 7) % 3;
      c.fillStyle = '#fff3b0';
      c.beginPath();
      for (let i = 0, j = 0; i < MBULBS.length; i += 2, j++) if ((j + k) % 3 === 0) { c.moveTo(MBULBS[i] + 1.5, MBULBS[i + 1]); c.arc(MBULBS[i], MBULBS[i + 1], 1.5, 0, TAU); }
      c.fill();
      c.globalAlpha = 0.25; c.beginPath();
      for (let i = 0, j = 0; i < MBULBS.length; i += 2, j++) if ((j + k) % 3 === 0) { c.moveTo(MBULBS[i] + 3.6, MBULBS[i + 1]); c.arc(MBULBS[i], MBULBS[i + 1], 3.6, 0, TAU); }
      c.fill(); c.globalAlpha = 1;
    },
  };

  // ------------------------------------------------------------ SERVICES
  DEFS.restroom = {
    room: true, icon: 'bladder', bunt: null,
    frame: { wall: '#dff3f5', pattern: PAT.tiles('#c9e8ec', 9, 0.9), wain: '#3a86a8', wainKind: 'tile', wain2: '#5aa3c2', floor: '#eef6f7', floorKind: 'check', floor2: '#bcdde4' },
    back(c, e) {
      const L = e.L, S = e.spots;
      S.forEach((x, i) => {
        door(c, x - 10, 0, 20, 58, { col: i ? '#e88a98' : '#5aa3c2', frame: i ? '#b85466' : '#2b6c8a', knob: i ? -1 : 1, kick: STEEL });
        ci(c, x, -42, 6.2, L >= 3 ? GOLD_L : WHITE, 1.1, L >= 3 ? GOLD_D : INK);
        picto(c, x, -41.6, i === 1, i ? '#c9184a' : '#2b6c8a');
      });
      if (L >= 2) { potPlant(c, 4.6, -6, 0.5, 'snake', '#f4f1ea'); potPlant(c, 67.4, -6, 0.5, 'snake', '#f4f1ea'); picture(c, 28, -78, 16, 14, 'leaf', '#2b6c8a'); }
    },
  };

  // ------------------------------------------------------------ MACHINES
  DEFS.vending = {
    icon: 'thirst', box: [1, -92, 34, 92],
    back(c, e) {
      const L = e.L, col = '#e84855', x = 4, w = 28, top = -84;
      c.fillStyle = al(INK, 0.18); c.beginPath(); c.ellipse(18, -0.6, 16, 2, 0, 0, TAU); c.fill();
      bx(c, 6.5, -3, 4, 3, '#3a3346', 0.5, 0.8); bx(c, 25.5, -3, 4, 3, '#3a3346', 0.5, 0.8);
      bx(c, x, top, w, 82, col, 3, 1.4);
      rc(c, x + w - 4.8, top + 3, 3.4, 76, sd(col, -0.16));
      rc(c, x + 1.4, top + 3, 1.3, 76, al(WHITE, 0.25));
      bx(c, x + 2.5, top + 3, w - 5, 11, CREAM, 2, 1);
      tx(c, 'FIZZ', 18, top + 8.8, 7.6, col, 700);
      // window full of cans
      bx(c, x + 2.5, -67, 17, 40, '#e9fbff', 1.5, 1.1);
      const R = mulberry32(5);
      for (let r = 0; r < 4; r++) {
        const by = -67 + (r + 1) * 10 - 1.2;
        FILL.cans(c, x + 3, by, 15, 8, R, e.full + 0.1);
        rc(c, x + 3, by, 16, 1, STEEL);
      }
      shine(c, x + 3, -66.5, 16, 39, 0.32);
      // controls
      bx(c, 24.3, -67, 5.6, 7, '#2b2230', 1, 0.8);
      for (let i = 0; i < 4; i++) bx(c, 25.4, -57 + i * 4.4, 3.4, 2.8, POP[(i * 2) % 8], 0.6, 0.6);
      bx(c, 25.4, -38, 3.4, 7, '#5b6078', 0.8, 0.7); rc(c, 26.7, -36.6, 0.8, 4, '#2b2230');
      // pickup flap
      bx(c, x + 3, -23, w - 6, 9, '#2b2230', 1.5, 1.1); rc(c, x + 4.2, -22, w - 8.4, 2.4, '#4a4058');
      if (L >= 2) { bx(c, x + 3, -11.5, w - 6, 5, CREAM, 1.5, 0.8); drawIcon(c, 'snow', 10.5, -9, 5); tx(c, 'COLD', 20, -8.8, 4.4, '#3d8bd9', 700); }
      if (L >= 3) { Gfx.rrPath(c, x + 0.9, top + 0.9, w - 1.8, 80.2, 2.4); c.strokeStyle = GOLD; c.lineWidth = 1.2; c.stroke(); star(c, 18, top - 1.5, 4.2, GOLD, 1); }
    },
    live(c, e, t, it) {
      if (it.broken) return;
      c.fillStyle = al(WHITE, 0.08 + 0.07 * Math.sin(t * 2.2));
      c.fillRect(7, -66.5, 16, 39);
      c.fillStyle = Math.sin(t * 4) > 0 ? '#7df9ff' : '#2ec4b6';
      c.fillRect(25.3, -65.8, 3.6, 1.6);
    },
    dim(c) { Gfx.rrPath(c, 4, -84, 28, 82, 3); },
    tag: () => [18, -58], spark: () => [24, -60],
  };

  DEFS.atm = {
    icon: 'cash', box: [1, -86, 34, 86],
    back(c, e) {
      const L = e.L, col = '#2a9d8f', dk = '#1f7a6f';
      c.fillStyle = al(INK, 0.18); c.beginPath(); c.ellipse(18, -0.6, 16, 2, 0, 0, TAU); c.fill();
      if (L >= 2) { bx(c, 1.5, -66, 4, 40, sd(col, -0.25), 1.5, 1); bx(c, 30.5, -66, 4, 40, sd(col, -0.25), 1.5, 1); }
      bx(c, 5, -70, 26, 68, col, [2, 2, 3, 3], 1.4);
      rc(c, 26.4, -68, 3, 64, sd(col, -0.16)); rc(c, 6.4, -68, 1.2, 64, al(WHITE, 0.25));
      bx(c, 3, -82, 30, 13, dk, 3, 1.3);
      ci(c, 10.6, -75.5, 4.6, CREAM, 0.9); drawIcon(c, 'cash', 10.6, -75.5, 7.6);
      tx(c, 'ATM', 23.4, -75.2, 7, CREAM, 700);
      bx(c, 8, -64, 20, 16, '#1b2540', 2, 1.1);
      pg(c, [6.5, -45, 29.5, -45, 31.5, -38, 4.5, -38], sd(col, 0.3), 1.1);
      for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) rc(c, 9 + i * 3.4 - r * 0.6, -43.6 + r * 2.6, 2.6, 1.6, r || i ? '#f4f1ea' : '#5cc46b');
      bx(c, 21, -43.6, 6.6, 2.6, '#2b2230', 0.6, 0.7);
      bx(c, 9, -32, 18, 4.4, '#2b2230', 1.2, 1); rc(c, 10.5, -30.6, 15, 1, '#5b536b');
      bx(c, 4, -7, 28, 6, dk, 1, 1.2);
      if (L >= 3) { Gfx.rrPath(c, 5.8, -69.2, 24.4, 61, 2); c.strokeStyle = GOLD; c.lineWidth = 1.1; c.stroke(); star(c, 18, -86, 3.6, GOLD, 1); }
    },
    live(c, e, t, it) {
      const sx = 9.6, sy = -62.4, sw = 16.8, sh = 12.8;
      if (it.broken) {
        c.fillStyle = '#5a1a28'; c.fillRect(sx, sy, sw, sh);
        if (Math.sin(t * 5) > -0.3) { ln(c, [sx + 5, sy + 3, sx + sw - 5, sy + sh - 3], '#ff6b6b', 1.4); ln(c, [sx + sw - 5, sy + 3, sx + 5, sy + sh - 3], '#ff6b6b', 1.4); }
        return;
      }
      c.fillStyle = '#2a6f9e'; c.fillRect(sx, sy, sw, sh);
      c.fillStyle = al('#7df9ff', 0.16 + 0.08 * Math.sin(t * 2)); c.fillRect(sx, sy, sw, sh);
      c.fillStyle = al(WHITE, 0.85); c.fillRect(sx + 2, sy + 2, sw * 0.6, 1.4);
      const k = Math.floor(t * 0.7) % 3;
      for (let i = 0; i < 3; i++) { c.fillStyle = i === k ? '#ffd23f' : al(WHITE, 0.5); c.fillRect(sx + 2, sy + 5 + i * 2.5, sw - 4 - i * 2, 1.4); }
      c.fillStyle = Math.sin(t * 6) > 0 ? '#5cc46b' : '#2b2230'; c.fillRect(22, -43, 1.6, 1.4);
    },
    dim(c) { Gfx.rrPath(c, 3, -82, 30, 80, 3); },
    tag: () => [18, -56], spark: () => [20, -66],
  };

  // ------------------------------------------------------------ DECOR
  DEFS.bench = {
    icon: 'energy', box: [2, -40, 68, 40],
    back(c, e) {
      const L = e.L, wood = L >= 2 ? '#b8703f' : '#c4976a', iron = '#3f4a5e', cap = L >= 3 ? GOLD : '#5b6b8c';
      c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(36, -0.6, 34, 2.2, 0, 0, TAU); c.fill();
      // backrest posts and slats
      for (const x of [9, 36, 63]) { ln(c, [x, -10, x, -35], INK, 3.2); ln(c, [x, -10, x, -35], iron, 1.6); }
      for (let k = 0; k < 3; k++) { bx(c, 4, -36 + k * 6.6, 64, 4.4, wood, 1.6, 1.1); rc(c, 6, -35.3 + k * 6.6, 60, 1, al(WHITE, 0.3)); }
      // legs
      for (const x of [8, 36, 64]) {
        c.beginPath(); c.moveTo(x - 4, 0); c.quadraticCurveTo(x - 1, -4, x - 1.2, -10); c.lineTo(x + 1.2, -10); c.quadraticCurveTo(x + 1, -4, x + 4, 0); c.closePath(); paint(c, iron, 1.1);
      }
      // two seats
      for (const s of [[5, 30], [38, 30]]) {
        bx(c, s[0], -13, s[1], 4.4, wood, 1.6, 1.2); rc(c, s[0] + 1.6, -12.3, s[1] - 3.2, 1, al(WHITE, 0.35));
        if (L >= 2) { bx(c, s[0] + 2.5, -16.4, s[1] - 5, 3.8, '#2ec4b6', 1.9, 1); rc(c, s[0] + 4.5, -15.6, s[1] - 9, 0.9, al(WHITE, 0.45)); }
      }
      // armrests
      for (const x of [5, 36, 67]) {
        c.beginPath(); c.moveTo(x, -12); c.quadraticCurveTo(x - 2.5, -17, x, -21); c.strokeStyle = INK; c.lineWidth = 3; c.stroke(); c.strokeStyle = iron; c.lineWidth = 1.5; c.stroke();
        bx(c, x - 4.5, -23, 9, 2.8, cap, 1.4, 1);
      }
    },
  };

  function frond(c, x0, y0, ang, len, droop, col) {
    const ex = x0 + Math.cos(ang) * len, ey = y0 + Math.sin(ang) * len + droop;
    const cx = x0 + Math.cos(ang) * len * 0.55, cy = y0 + Math.sin(ang) * len * 0.55 - Math.abs(Math.cos(ang)) * 6;
    const P = [], N = 9;
    for (let i = 0; i <= N; i++) {
      const t = i / N, u = 1 - t;
      const px = u * u * x0 + 2 * u * t * cx + t * t * ex, py = u * u * y0 + 2 * u * t * cy + t * t * ey;
      const tx0 = 2 * u * (cx - x0) + 2 * t * (ex - cx), ty0 = 2 * u * (cy - y0) + 2 * t * (ey - cy), l = Math.hypot(tx0, ty0) || 1;
      P.push([px, py, -ty0 / l, tx0 / l, Math.sin(Math.PI * Math.min(1, t * 1.2)) * 4.6 * (i % 2 ? 1 : 0.62)]);
    }
    c.beginPath(); c.moveTo(P[0][0], P[0][1]);
    for (const p of P) c.lineTo(p[0] + p[2] * p[4], p[1] + p[3] * p[4]);
    for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; c.lineTo(p[0] - p[2] * p[4], p[1] - p[3] * p[4]); }
    c.closePath(); paint(c, col, 1);
    c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo(cx, cy, ex, ey); c.strokeStyle = sd(col, -0.25); c.lineWidth = 0.8; c.stroke();
  }
  DEFS.plant = {
    icon: 'decor', box: [-2, -88, 40, 88],
    back(c, e) {
      const L = e.L, leaf = '#4caf50', dk = '#3a8f3f';
      c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(18, -0.6, 12, 2, 0, 0, TAU); c.fill();
      // trunk
      for (let i = 0; i < 6; i++) { const y = -24 - i * 6.4, x = 18 + i * 0.5; bx(c, x - 2.8 + i * 0.12, y - 6.8, 5.6 - i * 0.24, 7.2, i % 2 ? '#a0703f' : '#b07d48', 2, 0.9); }
      const tx0 = 20.6, ty0 = -64;
      for (const q of [[-2.7, 20, 10, dk], [-0.4, 20, 10, dk], [-2.2, 22, 5, leaf], [-0.9, 22, 5, leaf], [-1.6, 17, -2, leaf], [-3.05, 17, 13, dk], [-0.05, 17, 13, dk]]) frond(c, tx0, ty0, q[0], q[1], q[2], q[3]);
      ci(c, tx0, ty0 + 1, 2.4, '#8a5a2b', 0.8);
      // pot
      const pot = L >= 3 ? '#f4f1ea' : L >= 2 ? '#2a9d8f' : '#d9824a';
      pg(c, [7.5, -22, 28.5, -22, 25.5, 0, 10.5, 0], pot, 1.3);
      rc(c, 10, -18, 2, 16, al(WHITE, 0.25));
      if (L >= 2) rc(c, 8.6, -12, 19, 2.4, L >= 3 ? GOLD : '#ffd23f');
      bx(c, 5.5, -25.5, 25, 5, sd(pot, 0.12), 1.6, 1.2);
      dome(c, 18, -25.4, 10, 1.8, -1, '#5a3d28', 0);
    },
  };

  DEFS.bin = {
    icon: 'trash', box: [4, -42, 28, 42],
    back(c, e) {
      const L = e.L, col = '#607d8b';
      c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(18, -0.6, 11, 1.8, 0, 0, TAU); c.fill();
      pg(c, [8.6, -29, 27.4, -29, 26, 0, 10, 0], col, 1.3);
      c.strokeStyle = sd(col, -0.2); c.lineWidth = 0.9; c.beginPath(); for (let x = 12.5; x < 25; x += 3.6) { c.moveTo(x, -26); c.lineTo(x, -3); } c.stroke();
      rc(c, 9.4, -20, 17.2, 6, L >= 3 ? GOLD : '#5cc46b');
      ln(c, [9.4, -20, 26.6, -20], INK, 0.8); ln(c, [9.4, -14, 26.6, -14], INK, 0.8);
      // little cycling arrows
      c.strokeStyle = WHITE; c.lineWidth = 1; c.beginPath(); c.arc(18, -17, 2, 0.3, 2.4); c.stroke(); c.beginPath(); c.arc(18, -17, 2, 3.4, 5.5); c.stroke();
      pg(c, [19.8, -15.4, 21, -17.2, 18.6, -17.4], WHITE, 0); pg(c, [16.2, -18.6, 15, -16.8, 17.4, -16.6], WHITE, 0);
      rc(c, 10.6, -27.5, 1.4, 24, al(WHITE, 0.22));
      dome(c, 18, -29, 10.6, 7.4, -1, sd(col, -0.12), 1.3);
      bx(c, 12.4, -33.2, 11.2, 2.8, '#2b2230', 1.2, 0.9);
      bx(c, 7.4, -30.4, 21.2, 2.4, sd(col, 0.2), 1, 1);
      if (L >= 2) { pg(c, [12.6, -31.6, 14.6, -31.6, 13.6, -29.8], '#3a3346', 0); }
      ci(c, 18, -37, 1.3, L >= 3 ? GOLD : STEEL_L, 0.8);
    },
  };

  const FOUNT = { top: [54, -71], ub: [43, 65, -64], mb: [31, 77, -47], basin: -24 };
  DEFS.fountain = {
    icon: 'decor', box: [0, -86, 108, 86],
    back(c, e) {
      const L = e.L, stone = L >= 2 ? '#ece5f0' : '#d9d3e0', sdk = sd(stone, -0.14), water = '#7fd4f0';
      c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(54, -0.6, 54, 2.4, 0, 0, TAU); c.fill();
      // basin water seen over the rim, then the basin wall
      el(c, 54, -23, 47, 3.4, water, 1);
      el(c, 54, -23.6, 40, 1.6, al(WHITE, 0.45), 0);
      bx(c, 4, -21, 100, 21, stone, [3, 3, 3, 3], 1.4);
      c.save(); Gfx.rrPath(c, 4, -21, 100, 21, 3); c.clip();
      if (L >= 2) { for (let x = 4, i = 0; x < 104; x += 6, i++) rc(c, x + 0.6, -14, 4.8, 4.8, i % 2 ? '#2ec4b6' : '#4cc9f0'); }
      else { c.strokeStyle = sdk; c.lineWidth = 0.9; c.beginPath(); for (let x = 12; x < 104; x += 12) { c.moveTo(x, -17); c.lineTo(x, -2); } c.stroke(); }
      rc(c, 4, -4, 100, 4, sdk);
      c.restore();
      bx(c, 2, -24, 104, 4.4, sd(stone, 0.35), 2, 1.3);
      if (L >= 3) rc(c, 4, -21.4, 100, 1.4, GOLD);
      // pedestal and lower bowl
      bx(c, 48.5, -46, 11, 24, stone, 1.5, 1.2); rc(c, 50, -44, 2, 20, al(WHITE, 0.4));
      bx(c, 46, -30, 16, 4, sd(stone, 0.2), 1.5, 1.1); bx(c, 46.5, -40, 15, 3.4, sd(stone, 0.2), 1.5, 1.1);
      const mb = FOUNT.mb;
      el(c, 54, mb[2], (mb[1] - mb[0]) / 2, 2.6, water, 1);
      c.beginPath(); c.moveTo(mb[0] - 1, mb[2]); c.lineTo(mb[1] + 1, mb[2]); c.quadraticCurveTo(mb[1] - 4, mb[2] + 9, 54, mb[2] + 9); c.quadraticCurveTo(mb[0] + 4, mb[2] + 9, mb[0] - 1, mb[2]); c.closePath(); paint(c, stone, 1.2);
      rc(c, mb[0] + 4, mb[2] + 1.2, mb[1] - mb[0] - 8, 1, al(WHITE, 0.5));
      // upper column and bowl
      bx(c, 51, -64, 6, 17, stone, 1.2, 1.1);
      const ub = FOUNT.ub;
      el(c, 54, ub[2], (ub[1] - ub[0]) / 2, 1.8, water, 0.9);
      c.beginPath(); c.moveTo(ub[0] - 1, ub[2]); c.lineTo(ub[1] + 1, ub[2]); c.quadraticCurveTo(ub[1] - 3, ub[2] + 6, 54, ub[2] + 6); c.quadraticCurveTo(ub[0] + 3, ub[2] + 6, ub[0] - 1, ub[2]); c.closePath(); paint(c, stone, 1.1);
      // finial
      bx(c, 52.4, -70, 3.2, 6, sd(stone, 0.1), 1, 0.9);
      if (L >= 3) star(c, 54, -73, 3.6, GOLD, 1); else ci(c, 54, -71.4, 2.6, sd(stone, 0.2), 1);
      // coins in the basin
      for (const q of [[30, -22], [70, -21.6], [84, -22.6]]) el(c, q[0], q[1], 1.4, 0.6, GOLD, 0);
    },
    live(c, e, t) {
      const [fx, fy] = FOUNT.top, ub = FOUNT.ub, mb = FOUNT.mb, B = FOUNT.basin;
      const streams = [
        [fx, fy - 1, fx - 5, fy - 13, ub[0] + 2, ub[2] - 0.5], [fx, fy - 1, fx + 5, fy - 13, ub[1] - 2, ub[2] - 0.5],
        [ub[0], ub[2], ub[0] - 6, ub[2] + 2, mb[0] + 4, mb[2] - 1], [ub[1], ub[2], ub[1] + 6, ub[2] + 2, mb[1] - 4, mb[2] - 1],
        [mb[0], mb[2], mb[0] - 8, mb[2] + 3, mb[0] - 6, B], [mb[1], mb[2], mb[1] + 8, mb[2] + 3, mb[1] + 6, B],
      ];
      c.lineCap = 'round';
      c.strokeStyle = al('#bfeefc', 0.85); c.lineWidth = 2.4; c.beginPath();
      for (const s of streams) { c.moveTo(s[0], s[1]); c.quadraticCurveTo(s[2], s[3], s[4], s[5]); }
      c.stroke();
      c.strokeStyle = al(WHITE, 0.9); c.lineWidth = 1.2; c.setLineDash([2.5, 4]); c.lineDashOffset = -t * 22;
      c.beginPath();
      for (const s of streams) { c.moveTo(s[0], s[1]); c.quadraticCurveTo(s[2], s[3], s[4], s[5]); }
      c.stroke(); c.setLineDash([]);
      // ripples where the water lands
      c.strokeStyle = al(WHITE, 0.7); c.lineWidth = 0.8;
      for (let i = 0; i < 4; i++) {
        const p = (t * 0.8 + i * 0.25) % 1, x = i < 2 ? mb[0] - 6 : mb[1] + 6, xx = x + (i % 2 ? 3 : -3);
        c.globalAlpha = 1 - p; c.beginPath(); c.ellipse(xx, B + 0.6, 2 + p * 7, 0.6 + p * 1.2, 0, 0, TAU); c.stroke();
      }
      c.globalAlpha = 1;
      const d = (t * 1.3) % 1;
      c.fillStyle = al(WHITE, 0.9);
      c.beginPath(); c.arc(fx + 2 - d * 6, fy - 12 + d * d * 10, 0.9, 0, TAU); c.arc(fx - 1 + d * 7, fy - 13 + d * d * 12, 0.8, 0, TAU); c.fill();
    },
  };

  const BAG = [20, -70, 52, -70, 56, -31, 16, -31];
  DEFS.statue = {
    icon: 'star', box: [6, -84, 60, 84],
    back(c, e) {
      const L = e.L, marble = '#efe9f3';
      c.fillStyle = al(INK, 0.16); c.beginPath(); c.ellipse(36, -0.6, 28, 2.2, 0, 0, TAU); c.fill();
      if (L >= 3) bx(c, 6, -5, 60, 5, sd(marble, -0.08), 1.5, 1.2);
      bx(c, 10, L >= 3 ? -10 : -6, 52, 6, sd(marble, -0.04), 1.5, 1.2);
      bx(c, 14, -28, 44, 19, marble, 1, 1.2);
      rc(c, 15.5, -27, 2, 17, al(WHITE, 0.6)); rc(c, 53, -27, 3.6, 17, al(INK, 0.08));
      bx(c, 25, -23, 22, 9, GOLD, 1.5, 1); rc(c, 28, -20, 16, 1, GOLD_D); rc(c, 30, -17.4, 12, 1, GOLD_D);
      bx(c, 11, -32.5, 50, 5, sd(marble, 0.3), 1.5, 1.2);
      if (L >= 2) rc(c, 12, -29.5, 48, 1.3, GOLD);
      // handles (back one first)
      c.beginPath(); c.arc(41, -70, 7, Math.PI, 0); c.strokeStyle = INK; c.lineWidth = 4.6; c.stroke(); c.strokeStyle = GOLD_D; c.lineWidth = 2.4; c.stroke();
      pg(c, BAG, GOLD, 1.4);
      c.save(); pg(c, BAG, null, 0); c.clip();
      pg(c, [44, -70, 52, -70, 56, -31, 47, -31], GOLD_D, 0);
      pg(c, [22, -70, 26, -70, 24, -31, 19, -31], GOLD_L, 0);
      rc(c, 16, -70, 42, 5, sd(GOLD, -0.12));
      c.restore(); pg(c, BAG, null, 1.4);
      ln(c, [16, -65, 56, -65], INK, 1);
      c.beginPath(); c.arc(31, -70, 7, Math.PI, 0); c.strokeStyle = INK; c.lineWidth = 4.6; c.stroke(); c.strokeStyle = GOLD; c.lineWidth = 2.4; c.stroke();
      ci(c, 24, -68, 1.3, GOLD_D, 0.8); ci(c, 38, -68, 1.3, GOLD_D, 0.8);
      if (L >= 2) { c.beginPath(); c.arc(36, -48, 10, 0.6, Math.PI - 0.6, false); c.strokeStyle = GOLD_D; c.lineWidth = 1; c.stroke(); for (let a = 0.8; a < 2.4; a += 0.38) { el(c, 36 + Math.cos(a) * 10, -48 + Math.sin(a) * 10, 1.1, 2.2, GOLD_L, 0.6, INK, a); } }
      star(c, 36, -49, 8.4, GOLD_L, 1.2);
      star(c, 36, -48.6, 4.2, al(WHITE, 0.55), 0);
      if (L >= 3) { pg(c, [27.5, -73.6, 33.5, -70.6, 27.5, -67.6], '#e84855', 0.9); pg(c, [39.5, -73.6, 33.5, -70.6, 39.5, -67.6], '#e84855', 0.9); ci(c, 33.5, -70.6, 1.8, '#c1272d', 0.8); }
    },
    live(c, e, t) {
      const q = (t * 0.22) % 1;
      if (q < 0.45) {
        const p = q / 0.45, x = 6 + p * 64;
        c.save(); pg(c, BAG, null, 0); c.clip();
        c.fillStyle = al(WHITE, 0.45 * Math.sin(p * Math.PI));
        c.beginPath(); c.moveTo(x, -72); c.lineTo(x + 6, -72); c.lineTo(x - 8, -29); c.lineTo(x - 14, -29); c.closePath(); c.fill();
        c.restore();
      }
      for (let i = 0; i < 2; i++) { const k = Math.sin(t * 1.7 + i * 2.6); if (k > 0.3) sparkle(c, i ? 50 : 22, i ? -58 : -42, 1 + 3 * (k - 0.3), WHITE); }
    },
  };

  // ------------------------------------------------------------ TRANSPORT
  // stairs: feet from (10, 0) to (98, -120); 12 steps of 10 px
  DEFS.stairs = {
    tall: true, icon: 'transport', box: [0, -124, 108, 124],
    back(c, e) {
      const L = e.L, W = e.W, x0 = 10, x1 = W - 10, n = 12, run = (x1 - x0) / n, rise = FH / n;
      const tread = L >= 2 ? '#c94b4b' : WOOD_L, riser = L >= 2 ? '#9e3434' : WOOD, str = '#5b6b8c', rail = L >= 3 ? GOLD : WOOD_D;
      rc(c, 56, -FH, x1 - 56, SLAB, '#2b2230');
      rc(c, 56, -FH + SLAB - 2, x1 - 56, 2, al(WHITE, 0.08));
      // the steps
      for (let i = 0; i < n; i++) {
        const a = x0 + i * run, top = -(i + 0.5) * rise;
        rc(c, a, top, run + 0.5, rise + 4, riser);
        rc(c, a, top, run + 0.5, 2.6, tread);
        rc(c, a, top, run + 0.5, 0.8, al(WHITE, 0.4));
        ln(c, [a, top, a, top + rise], al(INK, 0.45), 0.8);
      }
      rc(c, x1, -FH, W - x1, 2.6, tread);
      c.beginPath(); c.moveTo(x0 - 3, 0);
      for (let i = 0; i < n; i++) { const a = x0 + i * run, top = -(i + 0.5) * rise; c.lineTo(a, top + (i ? rise : rise * 0.5)); c.lineTo(a, top); c.lineTo(a + run, top); }
      c.lineTo(x1, -FH); c.lineTo(W, -FH);
      c.strokeStyle = INK; c.lineWidth = 1.2; c.stroke();
      // stringer (side board) in front of the step blocks
      const k = (x1 - x0) / FH, t0 = rise / 2 + 0.5, t1 = t0 + 12;
      pg(c, [x0 + t0 * k, 0, x1, -FH + t0, W, -FH + t0, W, -FH + t1, x1, -FH + t1, x0 + t1 * k - t1 * k + (t1 - 0) * k, 0], str, 1.2);
      ln(c, [x0 + t0 * k + 3, -1.6, x1, -FH + t0 + 1.4], al(WHITE, 0.25), 1);
      if (L >= 3) ln(c, [x0 + t0 * k + 10, -5, x1, -FH + t0 + 5], GOLD, 1.2);
      // railing: newel, balusters, handrail
      const hy = 30, xEnd = x0 + (FH - 2 - hy) * (x1 - x0) / FH, yAt = x => -FH * (x - x0) / (x1 - x0);
      for (let i = 1; i < n; i += 2) {
        const x = x0 + (i + 0.5) * run;
        if (x > xEnd - 2) break;
        ln(c, [x, -(i + 0.5) * rise, x, yAt(x) - hy], INK, 2); ln(c, [x, -(i + 0.5) * rise, x, yAt(x) - hy], STEEL_L, 0.9);
      }
      ln(c, [x0 - 1, 0, x0 - 1, -hy - 4], INK, 3.6); ln(c, [x0 - 1, 0, x0 - 1, -hy - 4], rail, 2);
      ci(c, x0 - 1, -hy - 5, 2.2, rail, 1);
      ln(c, [x0 - 1, -hy - 1, xEnd, yAt(xEnd) - hy], INK, 3.8); ln(c, [x0 - 1, -hy - 1, xEnd, yAt(xEnd) - hy], rail, 2);
      ln(c, [x0, -hy + 1.4, xEnd, yAt(xEnd) - hy + 1.4], al(WHITE, 0.3), 0.7);
    },
    dim(c, e) { c.beginPath(); c.rect(0, -FH, e.W, FH); },
  };

  // escalator: feet from (10, 0) to (134, -120)
  const ES = { x0: 10, x1: 134 };
  function escY(x) { return -FH * (x - ES.x0) / (ES.x1 - ES.x0); }
  function escTruss(c, W) {
    const x0 = ES.x0, x1 = ES.x1, xb = x0 + 18 * (x1 - x0) / FH;
    c.beginPath(); c.moveTo(x0 + 2, 0); c.lineTo(x1, -FH + 2); c.lineTo(W, -FH + 2);
    c.lineTo(W, -FH + 16); c.lineTo(x1 + 4, -FH + 18); c.lineTo(xb, 0); c.closePath();
  }
  DEFS.escalator = {
    tall: true, icon: 'transport', box: [0, -124, 144, 124],
    back(c, e) {
      const L = e.L, W = e.W, x0 = ES.x0, x1 = ES.x1, side = L >= 3 ? '#d7dee6' : '#c9d3dd';
      rc(c, 76, -FH, x1 - 76, SLAB, '#2b2230');
      // glass balustrade + handrail
      const xt = x0 + (FH - 1 - 30) * (x1 - x0) / FH, xl = x0 + (FH - 1 - 3) * (x1 - x0) / FH;
      const glass = () => { c.beginPath(); c.moveTo(x0 - 8, -4); c.lineTo(x0 - 8, -22); c.quadraticCurveTo(x0 - 8, -30, x0, -30); c.lineTo(xt, -FH + 1); c.lineTo(xl, -FH + 1); c.lineTo(x0 + 3, -4); c.closePath(); };
      glass(); c.fillStyle = al('#cdeefa', 0.5); c.fill();
      c.save(); glass(); c.clip();
      c.strokeStyle = al(WHITE, 0.55); c.lineWidth = 2.2; c.beginPath();
      for (let x = x0 + 4; x < x1; x += 26) { c.moveTo(x, escY(x) - 6); c.lineTo(x + 8, escY(x) - 30); }
      c.stroke();
      c.strokeStyle = al('#7f8c9b', 0.5); c.lineWidth = 0.8; c.beginPath();
      for (let x = x0 + 16; x < x1; x += 22) { c.moveTo(x, escY(x) - 2); c.lineTo(x, escY(x) - 32); }
      c.stroke();
      c.restore();
      glass(); paint(c, null, 1, al(INK, 0.7));
      if (L >= 2) { c.strokeStyle = al('#4cc9f0', 0.9); c.lineWidth = 1.4; c.beginPath(); c.moveTo(x0 - 2, -6); c.lineTo(xl - 1, -FH + 2); c.stroke(); }
      c.beginPath(); c.moveTo(x0 - 3, -6); c.quadraticCurveTo(x0 - 11, -6, x0 - 11, -19); c.quadraticCurveTo(x0 - 11, -31, x0, -31); c.lineTo(xt + 1, -FH + 0.4);
      c.strokeStyle = INK; c.lineWidth = 3.2; c.stroke(); c.strokeStyle = '#4a4058'; c.lineWidth = 1.7; c.stroke();
      // step channel (live draws the moving steps in it; the truss in the front layer hides their lower half)
      pg(c, [x0 - 2, -3, x1, -FH - 3, x1 + 8, -FH + 10, x0 + 10, 0], '#3a3346', 0);
    },
    front(c, e, broken) {
      const L = e.L, W = e.W, x0 = ES.x0, x1 = ES.x1, side = L >= 3 ? '#d7dee6' : '#c9d3dd';
      escTruss(c, W); c.fillStyle = side; c.fill();
      c.save(); escTruss(c, W); c.clip();
      c.strokeStyle = sd(side, -0.16); c.lineWidth = 0.9; c.beginPath();
      for (let x = x0 + 14; x < W; x += 16) { c.moveTo(x, escY(x) + 20); c.lineTo(x + 4, escY(x) - 4); }
      c.stroke();
      c.beginPath(); c.moveTo(x0 + 4, 0); c.lineTo(x1 + 2, -FH + 4.5); c.strokeStyle = al(WHITE, 0.5); c.lineWidth = 1.2; c.stroke();
      c.beginPath(); c.moveTo(x0 + 14, 0); c.lineTo(x1 + 6, -FH + 14.5); c.strokeStyle = al(INK, 0.15); c.lineWidth = 1.2; c.stroke();
      if (L >= 3) { c.beginPath(); c.moveTo(x0 + 9, 0); c.lineTo(x1 + 4, -FH + 9.5); c.strokeStyle = GOLD; c.lineWidth = 1.6; c.stroke(); }
      if (broken) { c.fillStyle = al('#241a2e', 0.34); c.fillRect(0, -FH, W, FH); }
      c.restore();
      escTruss(c, W); paint(c, null, 1.3);
      // comb plates at both landings
      bx(c, 0, -2.4, x0 + 5, 2.4, STEEL, 0.6, 1); bx(c, x1 - 5, -FH - 2.4, W - x1 + 5, 2.4, STEEL, 0.6, 1);
      for (const q of [[2.5, -1.4], [x1 + 1, -FH - 1.4]]) for (let k = 0; k < 3; k++) rc(c, q[0] + k * 3, q[1], 1.6, 0.8, '#ffd23f');
    },
    live(c, e, t, it) {
      const x0 = ES.x0, x1 = ES.x1, run = 6.2, rise = run * FH / (x1 - x0), sp = it.broken ? 0 : 13;
      const ph = (t * sp) % run;
      c.save(); c.beginPath(); c.rect(x0 - 2, -FH - 4, x1 - x0 + 4, FH + 4); c.clip();
      c.beginPath();
      for (let x = x0 - run + ph; x < x1; x += run) { const y = escY(x + run / 2) - 1; c.rect(x, y, run, rise + 4); }
      c.fillStyle = '#9aa7b6'; c.fill();
      c.beginPath();
      for (let x = x0 - run + ph; x < x1; x += run) { const y = escY(x + run / 2) - 1; c.moveTo(x, y); c.lineTo(x + run, y); }
      c.strokeStyle = '#e3eaf0'; c.lineWidth = 1; c.stroke();
      c.beginPath();
      for (let x = x0 - run + ph; x < x1; x += run) { const y = escY(x + run / 2) - 1; c.moveTo(x, y + 0.6); c.lineTo(x, y + rise); }
      c.strokeStyle = '#3a3346'; c.lineWidth = 0.8; c.stroke();
      c.restore();
    },
    dim(c, e) { escTruss(c, e.W); },
    tag: () => [52, -76], spark: () => [24, -6],
  };

  // elevator section: shaft (tiles vertically through the slab) + landing portal
  const SHAFT = '#4f5b78';
  function shaftOf(it) {
    if (typeof Game === 'undefined' || !Game || !Game.shafts) return null;
    for (const sh of Game.shafts) if (sh && sh.items && sh.items.indexOf(it) >= 0) return sh;
    return null;
  }
  DEFS.elevator = {
    tall: true, icon: 'transport', box: [0, -122, 72, 122],
    back(c, e) {
      const W = e.W;
      rc(c, 4, -FH, W - 8, FH, SHAFT);
      c.strokeStyle = sd(SHAFT, -0.2); c.lineWidth = 1; c.beginPath();
      for (let y = -FH + 15; y < 0; y += 30) { c.moveTo(4, y); c.lineTo(W - 4, y); }
      c.moveTo(22, -FH); c.lineTo(22, 0); c.moveTo(50, -FH); c.lineTo(50, 0);
      c.stroke();
      c.strokeStyle = al(WHITE, 0.07); c.beginPath();
      for (let y = -FH + 16; y < 0; y += 30) { c.moveTo(4, y); c.lineTo(W - 4, y); }
      c.stroke();
      for (const x of [9.5, W - 9.5]) {
        rc(c, x - 1.8, -FH, 3.6, FH, STEEL_D); rc(c, x - 0.6, -FH, 1, FH, STEEL_L);
        for (let y = -FH + 20; y < 0; y += 40) bx(c, x - 3, y - 2, 6, 4, '#3a4258', 1, 0.8);
      }
      ln(c, [33, -FH, 33, 0], '#2b2230', 1); ln(c, [39, -FH, 39, 0], '#2b2230', 1);
      rc(c, 4, -FH, 3, FH, al(INK, 0.3)); rc(c, W - 7, -FH, 3, FH, al(INK, 0.2));
      ln(c, [4, -FH, 4, 0], INK, 1.1); ln(c, [W - 4, -FH, W - 4, 0], INK, 1.1);
      // indicator window (digits are drawn by live, the lintel frames it)
      bx(c, W / 2 - 9, -RH + 1.6, 18, 6.4, '#1b1626', 1, 0);
    },
    live(c, e, t, it) {
      const W = e.W, sh = shaftOf(it);
      let f = it.floor || 0, dir = 0;
      if (sh && sh.car) { f = sh.car.floor; dir = sh.car.dir || 0; }
      const cy = -RH + 4.9;
      if (it.broken) {
        if (Math.sin(t * 4) > 0) { c.fillStyle = '#ff6b6b'; c.fillRect(W / 2 - 5, cy - 0.6, 3.4, 1.2); c.fillRect(W / 2 + 1.6, cy - 0.6, 3.4, 1.2); }
        return;
      }
      c.font = '700 5.6px ' + FONT; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#ffb347';
      c.fillText(f === 0 ? 'G' : String(f), W / 2 - 2.2, cy + 0.3);
      c.fillStyle = dir ? '#ffb347' : al('#ffb347', 0.25);
      const ax = W / 2 + 4.2;
      if (dir >= 0) pg(c, [ax - 2, cy + 1.2, ax + 2, cy + 1.2, ax, cy - 1.6], c.fillStyle, 0);
      if (dir < 0) pg(c, [ax - 2, cy - 1.2, ax + 2, cy - 1.2, ax, cy + 1.6], c.fillStyle, 0);
    },
    front(c, e) {
      const W = e.W, L = e.L, fr = L >= 3 ? GOLD : L >= 2 ? '#c9d3dd' : '#dfe7ee', iw = W / 2 - 9;
      bx(c, 0, -RH, 6.5, RH, fr, 0, 1.2); bx(c, W - 6.5, -RH, 6.5, RH, fr, 0, 1.2);
      // lintel with a hole for the indicator
      c.beginPath(); c.rect(0, -RH, W, 9.6); c.rect(iw + 18, -RH + 1.6, -18, 6.4);
      c.fillStyle = fr; c.fill('evenodd'); c.strokeStyle = INK; c.lineWidth = 1.2; c.stroke();
      rc(c, 1.2, -RH + 0.8, W - 2.4, 0.9, al(WHITE, 0.5));
      rc(c, 1.2, -RH + 9.6, 1.2, RH - 10, al(WHITE, 0.45));
      if (L >= 3) { star(c, 7, -RH + 4.8, 2.6, GOLD_L, 0.8); star(c, W - 7, -RH + 4.8, 2.6, GOLD_L, 0.8); }
      // call buttons on the right post
      bx(c, W - 5.6, -54, 4.6, 12, '#3a3346', 1, 0.8);
      pg(c, [W - 4.9, -48.8, W - 1.7, -48.8, W - 3.3, -51.6], '#ffd23f', 0);
      pg(c, [W - 4.9, -46.6, W - 1.7, -46.6, W - 3.3, -43.8], '#ffd23f', 0);
      rc(c, 6.5, -1.8, W - 13, 1.8, STEEL_D);
    },
    dim(c, e) { c.beginPath(); c.rect(4, -FH, e.W - 8, FH); },
    tag: () => [36, -66], spark: () => [36, -100],
  };

  // ------------------------------------------------------------ ELEVATOR CAR
  // Car floor-left at (0,0) of the shaft; cabin spans x 6..66, 98 tall. Riders go between 'back' and 'front'.
  const CAR = { x: 6, w: 60, h: 98, doorL: 10, doorR: 62 };
  const _car = new Map();
  function carLeaf(c, x, w, h) {
    if (w < 0.6) return;
    const y = -h + 8.5, hh = h - 11.5;
    c.fillStyle = '#c9d3dd';
    c.fillRect(x, y, w, 5); c.fillRect(x, y + hh - 14, w, 14);
    if (w > 5) { c.fillRect(x, y, 2.4, hh); c.fillRect(x + w - 2.4, y, 2.4, hh); c.fillStyle = al('#cdeefa', 0.42); c.fillRect(x + 2.4, y + 5, w - 4.8, hh - 19); }
    else { c.fillRect(x, y, w, hh); }
    c.strokeStyle = INK; c.lineWidth = 1; c.strokeRect(x, y, w, hh);
    if (w > 5) { c.strokeStyle = al(INK, 0.6); c.lineWidth = 0.7; c.strokeRect(x + 2.4, y + 5, w - 4.8, hh - 19); rc(c, x + 3.2, y + 6, 1, hh - 22, al(WHITE, 0.6)); }
  }
  function elevatorCar(c, o) {
    o = o || {};
    const layer = o.layer || 'all', d = clamp(+o.doors || 0, 0, 1), x = CAR.x, w = CAR.w, h = CAR.h;
    if (layer !== 'front') {
      bx(c, x + 16, -h - 3, w - 32, 3.4, '#3a4258', 1, 1);
      rc(c, x, -h, w, h, al('#e9f6fb', 0.34));
      c.strokeStyle = al(WHITE, 0.55); c.lineWidth = 1; c.beginPath();
      c.moveTo(x + w / 3, -h + 7); c.lineTo(x + w / 3, -4); c.moveTo(x + w * 2 / 3, -h + 7); c.lineTo(x + w * 2 / 3, -4); c.stroke();
      c.strokeStyle = al(WHITE, 0.35); c.lineWidth = 2.4; c.beginPath(); c.moveTo(x + 6, -22); c.lineTo(x + 16, -60); c.moveTo(x + 34, -30); c.lineTo(x + 42, -62); c.stroke();
      rc(c, x, -h, w, 7.5, '#dfe7ee');
      c.fillStyle = Gfx.lin(c, 0, -h + 7, 0, -h + 40, [[0, al(LAMP, 0.5)], [1, al(LAMP, 0)]]); c.fillRect(x, -h + 7, w, 33);
      rc(c, x + 12, -h + 7.5, w - 24, 1.8, LAMP);
      ln(c, [x + 2, -36, x + w - 2, -36], INK, 2.6); ln(c, [x + 2, -36, x + w - 2, -36], STEEL_L, 1.2);
      rc(c, x, -4.5, w, 4.5, '#8d99ae'); rc(c, x, -4.5, w, 1, al(WHITE, 0.4));
    }
    if (layer !== 'back') {
      const lw = (CAR.doorR - CAR.doorL) / 2 * (1 - d);
      carLeaf(c, CAR.doorL, lw, h); carLeaf(c, CAR.doorR - lw, lw, h);
      bx(c, x, -h, 4.5, h, '#b8c4d0', 0, 1.1); bx(c, x + w - 4.5, -h, 4.5, h, '#b8c4d0', 0, 1.1);
      bx(c, x, -h, w, 8.5, '#9aa7b6', [2, 2, 0, 0], 1.1);
      rc(c, x + 1, -h + 1, w - 2, 1, al(WHITE, 0.4));
      bx(c, x + w / 2 - 5, -h + 2.4, 10, 3.8, '#2b2230', 1, 0.7);
      ci(c, x + w / 2, -h + 4.3, 1.2, d > 0.05 ? '#5cc46b' : '#ffb347', 0);
      bx(c, x - 1, -3, w + 2, 3.4, '#5b6078', 0.6, 1.1);
      Gfx.rrPath(c, x, -h, w, h, 2); paint(c, null, 1.4);
    }
  }

  // ============================================================
  // DRIVER + PUBLIC API
  // ============================================================
  DEFS._unknown = {
    box: [3, -40, 30, 40],
    back(c, e) { bx(c, 4, -36, e.W - 8, 36, '#d9d3e0', 4, 1.3); tx(c, '?', e.W / 2, -18, 18, INK); },
  };
  const FLIPPABLE = { stairs: true, escalator: true };
  const _env = new Map();
  function envOf(type, level) {
    level = clamp((level | 0) || 1, 1, 3);
    const key = type + '|' + level;
    let e = _env.get(key);
    if (!e) {
      const d = ITEMS[type] || { w: 1, name: String(type) }, a = d.art || {}, def = DEFS[type] || DEFS._unknown;
      const W = (d.w || 1) * CELL;
      e = {
        type, d, a, def, W, L: level, full: FULL[level],
        kx: typeof d.keeper === 'number' ? d.keeper * W : null,
        spots: spots(type, level),
        trim: (def.frame && def.frame.trim) || mix(a.sign || a.accent || '#8d99ae', INK, 0.28),
      };
      _env.set(key, e);
    }
    return e;
  }
  function tagPos(e, flipped) {
    const p = e.def.tag ? e.def.tag(e) : [e.W / 2, e.def.room ? -70 : -52];
    return flipped ? [e.W - p[0], p[1]] : p;
  }
  // static art of one layer ('back' | 'front'), in item space
  function drawStatic(c, type, level, layer, flip, broken) {
    const e = envOf(type, level), def = e.def, fl = !!flip && !!FLIPPABLE[type];
    c.save();
    c.lineJoin = 'round'; c.lineCap = 'round';
    if (fl) { c.translate(e.W, 0); c.scale(-1, 1); }
    if (layer === 'back') {
      if (def.room) {
        room(c, e.W, def.frame, e.L >= 3);
        def.back(c, e, broken);
        posts(c, e.W, e.trim);
        roomTop(c, e.W, e, { bunt: def.bunt, cx: def.signX, maxW: def.signW, sign: def.sign });
        if (def.hang) def.hang(c, e, broken);
      } else if (def.back) def.back(c, e, broken);
      if (broken && def.dim) { def.dim(c, e); c.fillStyle = al('#241a2e', 0.34); c.fill(); }
    } else if (def.front) def.front(c, e, broken);
    c.restore();
    if (broken && layer === (def.tagLayer || 'back')) { const p = tagPos(e, fl); oooTag(c, p[0], p[1]); }
  }

  function roomLive(c, e, t, it) {
    const m = _meta.get(e.type + '|' + e.L);
    if (!m) return;
    const ph = (it.id || 0) * 1.3;
    if (m.bulbs.length) {                         // string lights: one in three glows brighter, chasing along
      const k = Math.floor(t * 3 + ph) % 3, b = m.bulbs;
      c.fillStyle = al(WHITE, 0.85);
      c.beginPath();
      for (let i = k * 2; i < b.length; i += 6) { c.moveTo(b[i] + 2.6, b[i + 1]); c.arc(b[i], b[i + 1], 2.6, 0, TAU); }
      c.globalAlpha = 0.4; c.fill(); c.globalAlpha = 1;
    }
    if (e.L >= 3 && m.sign && !it.broken) {       // neon sign breathing + a rare flicker
      const s = m.sign, fl = Math.sin(t * 13 + ph * 3) > 0.985 ? 0 : 1;
      c.globalAlpha = (0.1 + 0.07 * Math.sin(t * 2.6 + ph)) * fl;
      Gfx.rrPath(c, s.x + 2, s.y + 2, s.w - 4, s.h - 4, 3); c.fillStyle = LAMP; c.fill();
      c.globalAlpha = 1;
      const q = (t * 0.7 + ph) % 1;
      sparkle(c, s.x + s.w / 2 + 3.4, s.y + s.h - 0.6, 1.2 + 2.2 * Math.sin(q * Math.PI), WHITE);
    }
  }
  function brokenLive(c, e, t, it, fl) {
    const p = tagPos(e, fl), ph = (it.id || 0) * 2.1;
    if ((e.def.tagLayer || 'back') === 'back') oooTag(c, p[0], p[1]);
    const sp = e.def.spark ? e.def.spark(e) : [e.W / 2, -30];
    const sx = fl ? e.W - sp[0] : sp[0], sy = sp[1];
    // smoke: three puffs rising and fading
    c.fillStyle = '#6b5b78';
    for (let i = 0; i < 3; i++) {
      const q = (t * 0.33 + i / 3 + ph) % 1;
      c.globalAlpha = 0.34 * (1 - q) * Math.min(1, q * 5);
      c.beginPath(); c.arc(sx + Math.sin(q * 5 + i * 2) * 3.4, sy - 4 - q * 26, 2.4 + q * 4.6, 0, TAU); c.fill();
    }
    c.globalAlpha = 1;
    // sparks: short bursts
    const k = Math.floor(t * 9 + ph * 3), r = mulberry32(k * 7919 + 13);
    if (r() < 0.42) {
      const n = 1 + ((r() * 3) | 0);
      for (let i = 0; i < n; i++) sparkle(c, sx + (r() - 0.5) * 16, sy + (r() - 0.5) * 12, 2 + r() * 2.6, r() < 0.5 ? '#ffd23f' : WHITE);
    }
  }
  function liveDraw(c, it, t) {
    const e = envOf(it.type, it.level), def = e.def, fl = !!it.flip && !!FLIPPABLE[it.type];
    if (!def.live && !def.room && !it.broken) return;
    if (def.live || def.room) {
      if (fl) { c.save(); c.translate(e.W, 0); c.scale(-1, 1); }
      if (def.live) def.live(c, e, t + (it.id || 0) * 0.37, it);
      if (def.room) roomLive(c, e, t, it);
      if (fl) c.restore();
    }
    if (it.broken) brokenLive(c, e, t, it, fl);
  }

  // ---------- sprites ----------
  const _sprites = new Map(), _thumbs = new Map();
  let _blank = null;
  function boundsOf(type) {
    const e = envOf(type, 1), top = e.def.tall ? -FH : -RH;
    return { x: 0, y: top, w: e.W, h: -top };
  }
  function sprite(type, level, layer, flip, broken) {
    level = clamp((level | 0) || 1, 1, 3); layer = layer === 'back' || layer === 'front' ? layer : 'all';
    flip = !!flip && !!FLIPPABLE[type]; broken = !!broken;
    const key = type + '|' + level + '|' + layer + '|' + (flip ? 1 : 0) + '|' + (broken ? 1 : 0);
    let s = _sprites.get(key);
    if (s) return s;
    const b = boundsOf(type), def = envOf(type, level).def;
    s = { canvas: null, x: b.x - PAD, y: b.y - PAD, w: b.w + PAD * 2, h: b.h + PAD * 2, empty: false };
    if (layer === 'front' && !def.front && !(broken && def.tagLayer === 'front')) {
      if (!_blank) _blank = Gfx.canvas(2, 2, 1).canvas;
      s.canvas = _blank; s.empty = true;
    } else {
      const g = Gfx.canvas(s.w, s.h, SS);
      g.c.translate(-s.x, -s.y);
      if (layer !== 'front') drawStatic(g.c, type, level, 'back', flip, broken);
      if (layer !== 'back') drawStatic(g.c, type, level, 'front', flip, broken);
      s.canvas = g.canvas;
    }
    _sprites.set(key, s);
    return s;
  }
  function draw(c, type, o) {
    o = o || {};
    const level = clamp((o.level | 0) || 1, 1, 3), layer = o.layer || 'all', flip = !!o.flip, broken = !!o.broken;
    if (layer === 'back' || layer === 'front') { drawStatic(c, type, level, layer, flip, broken); return; }
    drawStatic(c, type, level, 'back', flip, broken);
    liveDraw(c, { type, level, flip, broken, id: 0 }, o.t || 0);
    drawStatic(c, type, level, 'front', flip, broken);
  }
  function live(c, item, t) {
    if (!item || !item.type) return;
    liveDraw(c, item, t || 0);
  }
  function thumb(type, pxW, pxH) {
    pxW = pxW || 96; pxH = pxH || 72;
    const key = type + '@' + pxW + 'x' + pxH;
    let u = _thumbs.get(key);
    if (u) return u;
    const e = envOf(type, 1), bb = e.def.box, b = bb ? { x: bb[0], y: bb[1], w: bb[2], h: bb[3] } : boundsOf(type);
    const g = Gfx.canvas(pxW, pxH, 2), c = g.c, m = 3;
    const sc = Math.min((pxW - m * 2) / b.w, (pxH - m * 2) / b.h, 2.4);
    c.translate(pxW / 2, pxH / 2); c.scale(sc, sc); c.translate(-(b.x + b.w / 2), -(b.y + b.h / 2));
    if (e.def.thumb) e.def.thumb(c, e);
    else draw(c, type, { level: 1, layer: 'all', t: 1.3 });
    u = g.canvas.toDataURL('image/png');
    _thumbs.set(key, u);
    return u;
  }
  const END = 10;                                 // landing feet: this far in from each end
  function escEnds(item) {
    const d = (item && ITEMS[item.type]) || {}, W = ((item && item.w) || d.w || 1) * CELL;
    return item && item.flip ? { x0: W - END, y0: 0, x1: END, y1: -FH } : { x0: END, y0: 0, x1: W - END, y1: -FH };
  }
  function clearCache() {
    _sprites.clear(); _thumbs.clear(); _meta.clear();
    if (typeof _car !== 'undefined') _car.clear();
  }

  return {
    draw, sprite, live, elevatorCar, thumb, escEnds, clearCache,
    spots: (type, level) => spots(type, clamp((level | 0) || 1, 1, 3)).slice(),
    bounds: boundsOf,
    CAR, COUNTER_H: CH, FLOOR_STRIP: FL,
  };
})();
