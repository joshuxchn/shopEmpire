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
    for (let row = 1; row >= 0; row--) for (let i = 0; i < n - row; i++) fruit(c, x + 1.5 + r + row * r + i * (r * 2 - 0.4), y - h + 2.2 - row * 3.2 + r, r, kinds[(i + row) % kinds.length]);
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

  // TEMP stubs
  const CAR = { x: 6, w: 60, h: 98 };
  const _car = new Map();
  function elevatorCar(c, o) {}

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
