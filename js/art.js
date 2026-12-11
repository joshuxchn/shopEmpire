'use strict';
// ============================================================
// art.js — Art: icons, people, thought bubbles, litter, cars, bus.
// Everything is drawn in code (Gfx helpers + raw canvas calls).
// Nothing here touches the DOM at load time.
//
//   Art.icon(c, name, x, y, size)         icon centred at (x,y) in a size x size box (unknown name -> "question")
//   Art.iconURL(name, size)               cached 2x PNG data URL for <img>
//   Art.ICONS                             all 66 icon names
//   Art.makeLook(kind)                    random JSON-safe look: kid teen adult senior biz tourist
//                                         janitor guard tech mascot keeper vip
//   Art.person(c, look, pose)             feet at (0,0), facing +x
//   Art.bubble(c, x, y, iconName, alpha)  thought bubble, tail tip at (x,y)
//   Art.litter(c, kind)                   kind 0..3, on the floor at (0,0)
//   Art.makeCar() / Art.car(c, look, t)   ~84 px long, wheels' bottom centre at (0,0), facing +x
//   Art.bus(c, t, doorOpen)               ~170 px long; doorOpen: boolean or 0..1
//
// Extras: Art.KINDS, Art.heightOf(look), Art.BUS {len,h,doorX}, Art.SEAT_H, Art.STRIDE.
//
// Things a caller of Art.person should know:
//   * Every kind is drawn at a NOMINAL adult size (about 44 px, the mascot about 52). The caller
//     multiplies by the agent's scale (VISITOR_TYPES[type].scale), so a kid ends up about 32 px.
//   * pose.phase is in radians and is expected to advance by about Art.STRIDE (0.21) per WORLD
//     pixel walked, which is what agents.js does. Smaller kinds automatically take quicker steps.
//   * pose.t (seconds) drives blinking, breathing and all action animations; different looks are
//     de-synchronised by their seed.
//   * A sitting figure keeps the origin on the floor; the seat is assumed to be about
//     Art.SEAT_H (8.5) world px above it. Bags of a seated shopper stand on the floor.
//   * carry 'swag' also puts a burglar mask on the face; action 'work' without carry gives
//     janitors a broom and technicians a wrench.
//   * A look only needs to be a plain object made by Art.makeLook. A stub such as {kind, seed}
//     (or null) is replaced by a random look of that kind, so nothing ever throws.
// ============================================================

const Art = (() => {
  const PI = Math.PI;

  // ---------- shared palette ----------
  const K = {
    red: '#e84855', coral: '#ff6b6b', rose: '#ff5d73', orange: '#ff8c42', amber: '#ffb703', yellow: '#ffd23f',
    lime: '#8fdc7a', green: '#5cc46b', dgreen: '#3fa34d', teal: '#2ec4b6', sky: '#4cc9f0', blue: '#3d8bd9',
    indigo: '#5b6ee1', purple: '#9d4edd', pink: '#ff7eb6', cream: '#fff7e6', white: '#ffffff',
    silver: '#dfe7ee', steel: '#b8c4d0', slate: '#8d99ae', brown: '#8a5a2b', tan: '#c98a4b', bun: '#f2a541',
    dark: '#4a3b5c', night: '#2b2230', glass: '#bfe9f7',
  };

  // darker / lighter variants, cached per colour (no string building per frame)
  const _dk = new Map(), _lt = new Map();
  function dk(col) { if (!col) return INK; let v = _dk.get(col); if (!v) { v = Gfx.shade(col, -0.2); _dk.set(col, v); } return v; }
  const _ck = new Map();
  function cheek(col) { let v = _ck.get(col); if (!v) { v = Gfx.mix(col, '#ff6f91', 0.85); _ck.set(col, v); } return v; }
  function lt(col) { if (!col) return '#ffffff'; let v = _lt.get(col); if (!v) { v = Gfx.shade(col, 0.32); _lt.set(col, v); } return v; }

  // ---------- tiny path helpers (no option objects, cheap to call) ----------
  const _paths = new Map();
  function P(d) { let p = _paths.get(d); if (!p) { p = new Path2D(d); _paths.set(d, p); } return p; }
  function rr(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }
  // fill + ink stroke of the current path
  function fs(c, fill, lw) {
    c.fillStyle = fill; c.fill();
    if (lw) { c.strokeStyle = INK; c.lineWidth = lw; c.stroke(); }
  }
  function dot(c, x, y, r) { c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU); }
  function ink(c, lw, col) { c.strokeStyle = col || INK; c.lineWidth = lw; c.stroke(); }
  // "outlined stroke": the current path as a coloured line with an ink border
  function ostroke(c, w, col, o) {
    c.strokeStyle = INK; c.lineWidth = w + o * 2; c.stroke();
    c.strokeStyle = col; c.lineWidth = w; c.stroke();
  }

  // ============================================================
  // ICONS — drawn in a 24 x 24 box centred on the origin
  // ============================================================
  let IW = 1.4;   // ink width of the icon being drawn, in icon units

  function ip(c, d, fill, lw, stroke) {         // SVG path string: fill + outline
    const p = P(d);
    if (fill) { c.fillStyle = fill; c.fill(p); }
    if (lw !== 0) { c.strokeStyle = stroke || INK; c.lineWidth = lw || IW; c.stroke(p); }
  }
  function il(c, d, lw, col) { c.strokeStyle = col || INK; c.lineWidth = lw || IW; c.stroke(P(d)); }
  function io(c, d, w, col) {                   // outlined coloured stroke
    const p = P(d);
    c.strokeStyle = INK; c.lineWidth = w + IW * 2; c.stroke(p);
    c.strokeStyle = col; c.lineWidth = w; c.stroke(p);
  }
  function ic(c, x, y, r, fill, lw, stroke) {
    c.beginPath(); c.arc(x, y, r, 0, TAU);
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (lw !== 0) { c.strokeStyle = stroke || INK; c.lineWidth = lw || IW; c.stroke(); }
  }
  function ie(c, x, y, rx, ry, rot, fill, lw) {
    c.beginPath(); c.ellipse(x, y, rx, ry, rot || 0, 0, TAU);
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (lw !== 0) { c.strokeStyle = INK; c.lineWidth = lw || IW; c.stroke(); }
  }
  function ir(c, x, y, w, h, r, fill, lw, stroke) {
    rr(c, x, y, w, h, Math.min(r || 0, Math.abs(w) / 2, Math.abs(h) / 2));
    if (fill) { c.fillStyle = fill; c.fill(); }
    if (lw !== 0) { c.strokeStyle = stroke || INK; c.lineWidth = lw || IW; c.stroke(); }
  }
  function starD(cx, cy, R, r, n, rot) {
    let d = '';
    for (let i = 0; i < n * 2; i++) {
      const a = rot + i * PI / n, q = i % 2 ? r : R;
      d += (i ? 'L' : 'M') + (cx + Math.cos(a) * q).toFixed(2) + ' ' + (cy + Math.sin(a) * q).toFixed(2);
    }
    return d + 'Z';
  }
  const STAR = starD(0, 0.8, 10.6, 5.1, 5, -PI / 2);
  const STAR_S = starD(0, 0.3, 4.6, 2.1, 5, -PI / 2);
  function sparkD(x, y, r) {                    // 4-point sparkle
    const q = r * 0.28;
    return `M${x} ${y - r}L${x + q} ${y - q}L${x + r} ${y}L${x + q} ${y + q}L${x} ${y + r}L${x - q} ${y + q}L${x - r} ${y}L${x - q} ${y - q}Z`;
  }
  let _gear = null;
  function gearPath() {
    if (_gear) return _gear;
    const p = new Path2D(), n = 8, R = 10.4, r = 7.6;
    for (let i = 0; i < n; i++) {
      const a = i * TAU / n;
      const pts = [[a - 0.25, r], [a - 0.15, R], [a + 0.15, R], [a + 0.25, r]];
      for (let j = 0; j < 4; j++) {
        const x = Math.cos(pts[j][0]) * pts[j][1], y = Math.sin(pts[j][0]) * pts[j][1];
        if (i === 0 && j === 0) p.moveTo(x, y); else p.lineTo(x, y);
      }
    }
    p.closePath();
    p.moveTo(3.4, 0); p.arc(0, 0, 3.4, 0, TAU, true); p.closePath();
    return (_gear = p);
  }
  // a little bust used by `visitor` and `staff`
  function bust(c, body, hair, capCol) {
    ip(c, 'M-9.5 10.5 C-9.5 4.5 -5.5 2 0 2 C5.5 2 9.5 4.5 9.5 10.5 Z', body);
    ic(c, 0, -3.6, 6.2, '#fbd0ab');
    if (capCol) {
      ip(c, 'M3 -5.6 L10.6 -5.2 Q11 -3.4 9 -3.4 L3 -3.8 Z', dk(capCol));
      ip(c, 'M-6.6 -4.4 C-7 -12.4 6.6 -12.4 6.4 -4.6 Z', capCol);
    } else {
      ip(c, 'M-6.4 -3 C-7.6 -12.6 7.2 -12.4 6.3 -4.4 C3.5 -4.6 1 -5.4 -1.2 -7.4 C-2.4 -5.4 -4.4 -3.6 -6.4 -3 Z', hair);
    }
    c.fillStyle = INK;
    c.beginPath(); c.arc(-1.6, -2.6, 0.95, 0, TAU); c.arc(3, -2.6, 0.95, 0, TAU); c.fill();
    il(c, 'M-1 0 Q0.7 1.5 2.4 0', IW * 0.75);
  }
  function face(c, fill) { ic(c, 0, 0, 10.2, fill); }

  const ICON = {
    // ---------------- needs ----------------
    hunger(c) {
      ip(c, 'M-9.5 5 L9.5 5 L9.5 6.4 Q9.5 10 6 10 L-6 10 Q-9.5 10 -9.5 6.4 Z', K.bun);
      ir(c, -10.2, 1.2, 20.4, 4.2, 2, '#8a4b2a');
      ip(c, 'M-10.6 -1.6 L10.6 -1.6 L10.6 0 Q8.5 3.2 6.3 0.7 Q4.2 3.2 2.1 0.7 Q0 3.2 -2.1 0.7 Q-4.2 3.2 -6.3 0.7 Q-8.5 3.2 -10.6 0 Z', '#7dcc4f');
      ip(c, 'M-9.6 -1.6 C-9.6 -8 -5 -10.6 0 -10.6 C5 -10.6 9.6 -8 9.6 -1.6 Z', K.bun);
      c.fillStyle = K.cream;
      c.beginPath(); c.ellipse(-4, -6, 1.1, 0.7, -0.5, 0, TAU); c.ellipse(0.5, -7.6, 1.1, 0.7, 0, 0, TAU); c.fill();
      c.beginPath(); c.ellipse(4.6, -5.4, 1.1, 0.7, 0.5, 0, TAU); c.ellipse(0.4, -4.2, 1.1, 0.7, 0.2, 0, TAU); c.fill();
    },
    thirst(c) {
      io(c, 'M1.5 -6 L5.6 -10.4', 1.6, K.coral);
      ip(c, 'M-6.8 -6.5 L6.8 -6.5 L5.2 10.4 L-5.2 10.4 Z', '#eaf8fd', 0);
      ip(c, 'M-6.3 -1.8 L6.3 -1.8 L5.2 10.4 L-5.2 10.4 Z', K.sky, 0);
      ip(c, 'M-6.2 -1.8 L6.2 -1.8', null, IW * 0.6, '#2a9cc4');
      ip(c, 'M-6.8 -6.5 L6.8 -6.5 L5.2 10.4 L-5.2 10.4 Z', null);
      c.fillStyle = K.white;
      c.beginPath(); c.arc(-2.2, 2.6, 1.3, 0, TAU); c.fill(); c.beginPath(); c.arc(1.9, 6.2, 1, 0, TAU); c.fill();
    },
    bladder(c) {
      ir(c, -9.6, -10, 6.6, 13, 1.6, '#e7f5fb');                       // tank
      ir(c, -11, -10.6, 9.4, 2.8, 1.2, K.blue);                         // tank lid
      ip(c, 'M-4.6 3 L8.2 3 C8.2 7.6 4.4 8.4 2.6 8.4 L2.6 10.4 L-5.6 10.4 L-5.6 3 Z', '#e7f5fb');   // bowl
      ir(c, -5.6, 0.4, 15.4, 2.9, 1.4, K.blue);                         // seat
      ic(c, -1.4, -6.2, 1.1, K.steel, IW * 0.8);                        // flush button
    },
    fun(c) {
      ir(c, -9.8, 3.6, 19.6, 6.8, 2.6, K.purple);
      ie(c, 5.4, 6.4, 2.3, 1.5, 0, K.yellow, IW * 0.8);
      io(c, 'M-2 4.6 L-2 -3.4', 2, K.steel);
      ic(c, -2, -5.4, 4.9, K.red);
      c.fillStyle = 'rgba(255,255,255,0.75)';
      c.beginPath(); c.ellipse(-3.8, -7.2, 1.6, 1, -0.6, 0, TAU); c.fill();
    },
    energy(c) {
      ip(c, 'M2.6 -11 L-7.4 1.8 L-1.4 1.8 L-3.4 11 L7.4 -2.8 L1.2 -2.8 Z', K.yellow);
      il(c, 'M1.2 -7.4 L-3.6 -0.6', IW * 0.7, '#fff3b0');
    },

    // ---------------- wishes ----------------
    book(c) {
      ip(c, 'M-8 8.4 L-8 -8 Q-8 -10.6 -5.4 -10.6 L8.6 -10.6 L8.6 10.6 L-5.4 10.6 Q-8 10.6 -8 8.4 Z', K.blue);
      ip(c, 'M-5.4 6.4 L8.6 6.4 L8.6 10.6 L-5.4 10.6 Q-7.6 10.6 -7.6 8.5 Q-7.6 6.4 -5.4 6.4 Z', K.cream);
      il(c, 'M-4.6 -10.2 L-4.6 6', IW * 0.7, dk(K.blue));
      ir(c, -1.6, -6.8, 7.4, 4.4, 1, K.yellow, IW * 0.8);
    },
    toy(c) {
      ic(c, -6.6, -6.6, 3.7, K.tan); ic(c, 6.6, -6.6, 3.7, K.tan);
      c.fillStyle = '#f3cfa6'; c.beginPath(); c.arc(-6.6, -6.6, 1.6, 0, TAU); c.arc(6.6, -6.6, 1.6, 0, TAU); c.fill();
      ic(c, 0, 1.2, 9.3, K.tan);
      ie(c, 0, 4.8, 4.4, 3.5, 0, '#f6dcc0', 0);
      c.fillStyle = INK;
      c.beginPath(); c.arc(-3.7, -0.8, 1.25, 0, TAU); c.arc(3.7, -0.8, 1.25, 0, TAU); c.fill();
      c.beginPath(); c.ellipse(0, 3.2, 1.8, 1.25, 0, 0, TAU); c.fill();
      il(c, 'M0 4.2 L0 5.6 M-1.9 5.9 Q0 7.5 1.9 5.9', IW * 0.7);
    },
    clothes(c) {
      ip(c, 'M-4.2 -9.4 Q0 -5.6 4.2 -9.4 L10.6 -5.4 L8 -0.4 L5.6 -1.8 L5.6 9.8 L-5.6 9.8 L-5.6 -1.8 L-8 -0.4 L-10.6 -5.4 Z', K.purple);
      il(c, 'M-4.2 -9.4 Q0 -5.6 4.2 -9.4', IW * 0.7, lt(K.purple));
      ip(c, sparkD(0, 3.4, 3), K.yellow, 0);
    },
    shoes(c) {
      ip(c, 'M-10 5.2 L-10 -5.2 Q-10 -6.8 -8.4 -6.8 L-5.4 -6.8 Q-3.8 -3 0 -1.4 L6.6 1 Q10.6 2.4 10.6 5.2 Z', K.red);
      ip(c, 'M4.6 0.3 L6.6 1 Q10.6 2.4 10.6 5.2 L3.4 5.2 Z', K.cream, IW * 0.7);
      ir(c, -10.6, 5, 21.4, 4.4, 2, K.white);
      il(c, 'M-3.6 -2.4 L-1.6 0.8 M-0.6 -1 L1.2 2', IW * 0.7, K.cream);
      ic(c, -6.8, 0, 1.5, K.yellow, 0);
    },
    music(c) {
      ic(c, 0, 0, 10.2, K.night);
      ic(c, 0, 0, 7.3, null, IW * 0.55, '#6b5b78'); ic(c, 0, 0, 5.4, null, IW * 0.55, '#6b5b78');
      ic(c, 0, 0, 3.7, K.orange, IW * 0.7);
      ic(c, 0, 0, 0.9, K.cream, 0);
      c.strokeStyle = 'rgba(255,255,255,0.55)'; c.lineWidth = 1.3;
      c.beginPath(); c.arc(0, 0, 8.3, PI * 1.12, PI * 1.38); c.stroke();
      c.beginPath(); c.arc(0, 0, 8.3, PI * 0.12, PI * 0.38); c.stroke();
    },
    flowers(c) {
      io(c, 'M0 0 Q0.8 6 0 10.4', 1.5, K.dgreen);
      ip(c, 'M0 7 Q-6.4 6 -7.6 1 Q-2.4 1.4 0 7 Z', K.green, IW * 0.85);
      ip(c, 'M0.2 8.2 Q5.6 7.6 7.4 3.2 Q2.6 3 0.2 8.2 Z', K.green, IW * 0.85);
      for (let i = 0; i < 5; i++) {
        const a = -PI / 2 + i * TAU / 5;
        ic(c, Math.cos(a) * 4.6, -4.6 + Math.sin(a) * 4.6, 3.7, K.pink, IW * 0.85);
      }
      ic(c, 0, -4.6, 2.9, K.yellow, IW * 0.85);
    },
    gadget(c) {
      c.rotate(0.18);
      ir(c, -6.2, -10.4, 12.4, 20.8, 2.6, '#46527a');
      ir(c, -4.3, -7.6, 8.6, 13.4, 0.8, K.sky, 0);
      ip(c, 'M-4.3 -1.6 L1.2 -7.6 L4.3 -7.6 L4.3 -5.6 L-4.3 3.6 Z', '#9be4fa', 0);
      ic(c, 0, 8.1, 1.1, K.silver, 0);
    },
    jewel(c) {
      ip(c, 'M-6.2 -8.2 L6.2 -8.2 L10.6 -2.4 L0 10.2 L-10.6 -2.4 Z', K.sky);
      ip(c, 'M-6.2 -8.2 L6.2 -8.2 L10.6 -2.4 L-10.6 -2.4 Z', '#b3ecfc', 0);
      ip(c, 'M-3.6 -2.4 L3.6 -2.4 L0 10.2 Z', '#7ddcf7', 0);
      il(c, 'M-10.6 -2.4 L10.6 -2.4 M-6.2 -8.2 L-3.6 -2.4 L0 10.2 L3.6 -2.4 L6.2 -8.2 M0 -8.2 L-3.6 -2.4 M0 -8.2 L3.6 -2.4', IW * 0.5, '#2389b0');
      ip(c, 'M-6.2 -8.2 L6.2 -8.2 L10.6 -2.4 L0 10.2 L-10.6 -2.4 Z', null);
      ip(c, sparkD(8.4, -8.4, 3), K.white, IW * 0.6);
    },
    sport(c) {
      ic(c, 0, 0, 10.2, K.orange);
      il(c, 'M0 -10.2 L0 10.2 M-10.2 0 L10.2 0 M-7.2 -7.2 Q-2.4 0 -7.2 7.2 M7.2 -7.2 Q2.4 0 7.2 7.2', IW * 0.75);
      c.fillStyle = 'rgba(255,255,255,0.4)';
      c.beginPath(); c.ellipse(-4.2, -5.8, 2.2, 1.2, -0.7, 0, TAU); c.fill();
    },
    grocery(c) {
      io(c, 'M-6.6 -1.6 Q-6.6 -10 0 -10 Q6.6 -10 6.6 -1.6', 1.6, K.tan);
      ic(c, -3.4, -3.2, 3.4, K.green, IW * 0.85);
      ip(c, 'M-4.6 -5.6 Q-3.4 -8.6 -1.2 -7.6', null, IW * 0.7, K.dgreen);
      ip(c, 'M1.4 -1.4 L5.4 -8.4 Q7.8 -8.2 7.6 -5.6 L4.6 -0.6 Z', K.orange, IW * 0.85);
      ip(c, 'M-9.4 -0.4 L9.4 -0.4 L7.6 10 L-7.6 10 Z', K.red);
      il(c, 'M-3.6 2.6 L-3 7.6 M0 2.6 L0 7.6 M3.6 2.6 L3 7.6', IW * 0.7, '#ffb0a8');
      ir(c, -10.6, -2.2, 21.2, 3.4, 1.5, '#ff7a6b');
    },
    beauty(c) {
      c.rotate(0.3); c.translate(1, 0.4);
      ip(c, 'M-2.6 -2.4 L-2.6 -7.6 Q-1.6 -10.8 2.6 -10.8 L2.6 -2.4 Z', K.rose);
      ir(c, -3.4, -3, 6.8, 5.4, 0.8, '#f6e3a0');
      ir(c, -4.6, 1.6, 9.2, 8.8, 1.2, K.dark);
      ir(c, -4.6, 1.6, 9.2, 2.4, 0.8, K.amber, IW * 0.8);
      c.rotate(-0.3);
      ip(c, sparkD(-8, -6, 3.2), K.yellow, IW * 0.6);
    },

    // ---------------- UI ----------------
    coin(c) {
      ic(c, 0, 0, 10.2, K.yellow);
      ic(c, 0, 0, 7.5, null, IW * 0.6, '#d99a00');
      il(c, 'M3 -2.9 Q2.8 -4.8 0 -4.8 Q-3 -4.8 -3 -2.4 Q-3 -0.4 0 0 Q3 0.4 3 2.4 Q3 4.8 0 4.8 Q-2.8 4.8 -3 2.9 M0 -6.2 L0 6.2', 1.5, '#a8690a');
      c.strokeStyle = 'rgba(255,255,255,0.8)'; c.lineWidth = 1.2;
      c.beginPath(); c.arc(0, 0, 8.7, PI * 1.1, PI * 1.42); c.stroke();
    },
    cash(c) {
      c.rotate(-0.16);
      ir(c, -9.4, -7.4, 19.6, 11.6, 2, '#3f9f58');
      c.rotate(0.16);
      ir(c, -10.4, -3.8, 20.8, 12.4, 2, '#74d680');
      ir(c, -8.2, -1.6, 16.4, 8, 1, null, IW * 0.55, '#3f9f58');
      ic(c, 0, 2.4, 3.1, '#d8f7d4', IW * 0.7);
      c.fillStyle = '#3f9f58';
      c.beginPath(); c.arc(-6.4, 2.4, 0.9, 0, TAU); c.arc(6.4, 2.4, 0.9, 0, TAU); c.fill();
    },
    heart(c) {
      ip(c, 'M0 9.8 C-4 6.2 -10.6 2 -10.6 -3.6 C-10.6 -7.6 -7.6 -9.6 -5 -9.6 C-2.6 -9.6 -0.8 -8 0 -6 C0.8 -8 2.6 -9.6 5 -9.6 C7.6 -9.6 10.6 -7.6 10.6 -3.6 C10.6 2 4 6.2 0 9.8 Z', K.rose);
      c.fillStyle = 'rgba(255,255,255,0.7)';
      c.beginPath(); c.ellipse(-5.4, -5.2, 2.3, 1.3, -0.7, 0, TAU); c.fill();
    },
    star(c) {
      ip(c, STAR, K.yellow);
      c.fillStyle = 'rgba(255,255,255,0.7)';
      c.beginPath(); c.ellipse(-2.6, -2.6, 1.9, 1.1, -0.9, 0, TAU); c.fill();
    },
    visitor(c) { bust(c, K.teal, '#7d4e2a', null); },
    staff(c) {
      bust(c, '#3d5a80', null, '#3d5a80');
      ic(c, 3.6, 6.6, 1.7, K.yellow, IW * 0.7);
    },
    clock(c) {
      ic(c, 0, 0, 10.2, K.coral);
      ic(c, 0, 0, 7.5, K.cream, IW * 0.7);
      il(c, 'M0 0.2 L0 -4.8 M0 0.2 L3.6 2.2', 1.7);
      ic(c, 0, 0.2, 1, INK, 0);
    },
    food(c) {
      ip(c, 'M-9.2 -10.6 L-9.2 -3.4 Q-9.2 0.4 -5.6 0.4 Q-2 0.4 -2 -3.4 L-2 -10.6 L-3.8 -10.6 L-3.8 -4.2 L-4.8 -4.2 L-4.8 -10.6 L-6.4 -10.6 L-6.4 -4.2 L-7.4 -4.2 L-7.4 -10.6 Z', K.silver);
      ir(c, -7.2, 0, 3.2, 10.6, 1.6, K.orange);
      ip(c, 'M3 -10.6 Q9.2 -8 9.2 -1 L9.2 1 L3 1 Z', K.silver);
      ir(c, 3, 0.6, 3.4, 10, 1.6, K.orange);
    },
    shop(c) {
      ir(c, -9, -3, 18, 13.4, 1, K.cream);
      ir(c, -6.4, 2.6, 5.4, 7.8, 0.6, K.blue, IW * 0.8);
      ir(c, 1.4, 2.6, 5.2, 4.4, 0.6, K.sky, IW * 0.8);
      ip(c, 'M-8.6 -10.4 L8.6 -10.4 L10.6 -3.6 L-10.6 -3.6 Z', K.coral);
      ip(c, 'M-4.4 -10.4 L0 -10.4 L0 -3.6 L-5.3 -3.6 Z M4.4 -10.4 L8.6 -10.4 L10.6 -3.6 L5.3 -3.6 Z', K.white, 0);
      ip(c, 'M-10.6 -3.6 Q-10.6 -0.6 -7.95 -0.6 Q-5.3 -0.6 -5.3 -3.6 Z M0 -3.6 Q0 -0.6 2.65 -0.6 Q5.3 -0.6 5.3 -3.6 Z', K.coral, IW * 0.8);
      ip(c, 'M-5.3 -3.6 Q-5.3 -0.6 -2.65 -0.6 Q0 -0.6 0 -3.6 Z M5.3 -3.6 Q5.3 -0.6 7.95 -0.6 Q10.6 -0.6 10.6 -3.6 Z', K.white, IW * 0.8);
      ip(c, 'M-8.6 -10.4 L8.6 -10.4 L10.6 -3.6 L-10.6 -3.6 Z', null);
    },
    decor(c) {
      ip(c, 'M-0.4 3 Q-9.6 2 -10.6 -5.6 Q-3.2 -5 -0.4 3 Z', K.dgreen, IW * 0.9);
      ip(c, 'M0.4 3 Q9.6 2 10.6 -5.6 Q3.2 -5 0.4 3 Z', K.dgreen, IW * 0.9);
      ip(c, 'M0 3 Q-5 -3.6 0 -10.8 Q5 -3.6 0 3 Z', K.green, IW * 0.9);
      ip(c, 'M-5.4 3.6 L5.4 3.6 L4 10.4 L-4 10.4 Z', '#e07a3f');
      ir(c, -6.6, 1.6, 13.2, 3.2, 1.2, '#f09457');
    },
    service(c) {
      ir(c, -1.3, -9.8, 2.6, 4.4, 1, K.steel, IW * 0.85);
      ip(c, 'M-9 5 C-9 -2.6 -5 -6.2 0 -6.2 C5 -6.2 9 -2.6 9 5 Z', K.yellow);
      c.strokeStyle = 'rgba(255,255,255,0.75)'; c.lineWidth = 1.4;
      c.beginPath(); c.arc(0, 4.4, 7.2, PI * 1.14, PI * 1.4); c.stroke();
      ir(c, -10.6, 4.6, 21.2, 4.4, 1.8, K.brown);
      il(c, 'M8.2 -8.2 L10 -10 M9.8 -4.8 L11.4 -5.4', IW * 0.8);
    },
    transport(c) {
      ip(c, 'M-10.6 10.4 L-10.6 5.6 L-5.2 5.6 L-5.2 0.8 L0.2 0.8 L0.2 -4 L5.6 -4 L5.6 -8.8 L10.6 -8.8 L10.6 10.4 Z', K.teal);
      il(c, 'M-10.6 5.6 L-5.2 5.6 M-5.2 0.8 L0.2 0.8 M0.2 -4 L5.6 -4 M5.6 -8.8 L10.6 -8.8', IW * 0.7, '#a6efe6');
      ip(c, 'M-10.6 10.4 L-10.6 5.6 L-5.2 5.6 L-5.2 0.8 L0.2 0.8 L0.2 -4 L5.6 -4 L5.6 -8.8 L10.6 -8.8 L10.6 10.4 Z', null);
      ip(c, 'M-10.4 -2.6 L-5.6 -7.4 L-7.6 -9.4 L-0.6 -10.6 L-1.8 -3.6 L-3.8 -5.6 L-8.6 -0.8 Z', K.yellow, IW * 0.85);
    },
    ads(c) {
      c.rotate(-0.22); c.translate(-0.4, 0.6);
      ir(c, -5.4, 1.6, 3.4, 7.6, 1.2, K.slate, IW * 0.9);
      ir(c, -10.2, -3.6, 4.6, 6.4, 1.4, K.cream);
      ip(c, 'M-6 -3.8 L6.6 -9.6 L6.6 8.6 L-6 2.8 Z', K.coral);
      ie(c, 6.8, -0.5, 1.9, 9.3, 0, K.yellow);
      c.rotate(0.22);
      il(c, 'M9.6 -6.4 L11.2 -7.6 M10.4 -2.6 L11.8 -2.6', IW * 0.8);
    },
    finance(c) {
      ir(c, -9.6, 3.4, 5, 7, 1, K.teal);
      ir(c, -2.5, -0.4, 5, 10.8, 1, K.yellow);
      ir(c, 4.6, -4.4, 5, 14.8, 1, K.coral);
      io(c, 'M-9.4 -3 L-3.6 -6.4 L0.4 -4.6 L5.6 -9', 1.3, K.white);
      ip(c, 'M3.6 -10.6 L9 -11 L8 -5.8 Z', K.white, IW * 0.8);
    },
    goal(c) {
      ic(c, -0.6, 0.6, 9.8, K.rose);
      ic(c, -0.6, 0.6, 6.5, K.white, IW * 0.7);
      ic(c, -0.6, 0.6, 3.2, K.rose, IW * 0.7);
      io(c, 'M-0.6 0.6 L7.4 -7.4', 1.2, K.yellow);
      ip(c, 'M6.4 -10.6 L7.4 -7.4 L10.6 -6.4 L9 -9 Z', K.yellow, IW * 0.75);
    },
    bulldoze(c) {
      ip(c, 'M7.4 -3.4 Q11.4 3 9.6 10.4 L6.6 10.4 Q8.2 3.4 5.4 -2.2 Z', K.steel);
      il(c, 'M3 2.6 L7 3.4', IW * 1.2);
      ip(c, 'M-7.8 -1.6 L-7.8 -9.4 L-1.2 -9.4 L0.6 -1.6 Z', K.amber);
      ip(c, 'M-6 -2.6 L-6 -7.6 L-2.4 -7.6 L-1.3 -2.6 Z', K.glass, IW * 0.7);
      ir(c, 1.6, -5.4, 1.8, 4, 0.6, K.dark, IW * 0.7);
      ir(c, -9, -1.8, 13.6, 6.6, 1.4, K.amber);
      ir(c, -10.2, 4.4, 15.6, 6, 3, K.dark);
      c.fillStyle = K.slate;
      c.beginPath(); c.arc(-7, 7.4, 1.4, 0, TAU); c.arc(-2.4, 7.4, 1.4, 0, TAU); c.arc(2.2, 7.4, 1.4, 0, TAU); c.fill();
    },
    upgrade(c) {
      ip(c, 'M0 -3.2 L9.2 5.4 L9.2 10.2 L0 1.6 L-9.2 10.2 L-9.2 5.4 Z', K.lime);
      ip(c, 'M0 -10.6 L9.2 -2 L9.2 2.8 L0 -5.8 L-9.2 2.8 L-9.2 -2 Z', K.green);
    },
    wrench(c) {
      c.rotate(0.72);
      ip(c, 'M-2.2 8.2 Q-2.2 10.6 0 10.6 Q2.2 10.6 2.2 8.2 L2.2 -2.8 Q5.4 -4 5.4 -7.2 Q5.4 -9.6 3.4 -10.8 L2 -10.8 L2 -6.6 L-2 -6.6 L-2 -10.8 L-3.4 -10.8 Q-5.4 -9.6 -5.4 -7.2 Q-5.4 -4 -2.2 -2.8 Z', K.steel);
      il(c, 'M-0.8 -1 L-0.8 6.4', IW * 0.7, K.white);
      ic(c, 0, 7.8, 0.9, INK, 0);
    },
    broom(c) {
      c.rotate(0.6); c.scale(0.92, 0.92); c.translate(0, -0.4);
      io(c, 'M0 -11.4 L0 2', 1.7, K.tan);
      ip(c, 'M-3.4 3.4 L3.4 3.4 L6.2 11 L-6.2 11 Z', K.yellow);
      il(c, 'M-1.4 5.6 L-2.4 10.6 M1.4 5.6 L2.4 10.6', IW * 0.6, '#d99a00');
      ir(c, -3.6, 1, 7.2, 3, 1, K.red);
    },
    shield(c) {
      ip(c, 'M0 -10.6 L9.2 -7.6 L9.2 -1 C9.2 4.6 5 8.6 0 10.6 C-5 8.6 -9.2 4.6 -9.2 -1 L-9.2 -7.6 Z', K.blue);
      ip(c, 'M0 -10.6 L9.2 -7.6 L9.2 -1 C9.2 4.6 5 8.6 0 10.6 Z', '#77b6f2', 0);
      ip(c, 'M0 -10.6 L9.2 -7.6 L9.2 -1 C9.2 4.6 5 8.6 0 10.6 C-5 8.6 -9.2 4.6 -9.2 -1 L-9.2 -7.6 Z', null);
      ip(c, STAR_S, K.yellow, IW * 0.75);
    },
    mask(c) {
      ic(c, 0, 1.6, 8.9, '#fbd0ab');
      ip(c, 'M-9.4 -1.4 C-9.8 -12.4 9.8 -12.4 9.4 -1.4 Z', K.dark);
      ir(c, -10, -3.6, 20, 3.2, 1.4, K.slate, IW * 0.85);
      ip(c, 'M-8.8 0.2 L8.8 0.2 Q9.2 4.4 7.8 5 L-7.8 5 Q-9.2 4.4 -8.8 0.2 Z', K.night, IW * 0.85);
      c.fillStyle = K.white;
      c.beginPath(); c.ellipse(-3.6, 2.6, 2, 1.5, 0, 0, TAU); c.ellipse(3.6, 2.6, 2, 1.5, 0, 0, TAU); c.fill();
      c.fillStyle = INK;
      c.beginPath(); c.arc(-3.2, 2.7, 0.8, 0, TAU); c.arc(4, 2.7, 0.8, 0, TAU); c.fill();
      il(c, 'M-2.4 7.4 Q0.4 8.8 2.8 7', IW * 0.75);
    },
    alert(c) {
      c.lineJoin = 'round';
      ip(c, 'M0 -9.6 L10 8.4 L-10 8.4 Z', K.yellow, IW * 1.5);
      ip(c, 'M0 -9.6 L10 8.4 L-10 8.4 Z', K.yellow, 0);
      ir(c, -1.4, -4.4, 2.8, 7.4, 1.4, INK, 0);
      ic(c, 0, 5.4, 1.5, INK, 0);
    },
    question(c) {
      io(c, 'M-4.6 -5.6 Q-4.6 -9.6 0 -9.6 Q4.8 -9.6 4.8 -5.6 Q4.8 -3 1.6 -1.6 Q0 -0.8 0 1.8', 3.4, K.indigo);
      ic(c, 0, 7.6, 2.2, K.indigo);
    },
    angry(c) {
      face(c, K.coral);
      il(c, 'M-6.6 -5.4 L-2 -2.8 M6.6 -5.4 L2 -2.8', IW * 1.1);
      c.fillStyle = INK; c.beginPath(); c.arc(-3.8, -0.6, 1.4, 0, TAU); c.arc(3.8, -0.6, 1.4, 0, TAU); c.fill();
      il(c, 'M-4 6.4 Q0 2.6 4 6.4', IW);
    },
    happy(c) {
      face(c, K.yellow);
      c.fillStyle = 'rgba(255,120,90,0.45)';
      c.beginPath(); c.ellipse(-6.4, 1.6, 2, 1.3, 0, 0, TAU); c.ellipse(6.4, 1.6, 2, 1.3, 0, 0, TAU); c.fill();
      c.fillStyle = INK; c.beginPath(); c.ellipse(-3.8, -2.6, 1.4, 1.9, 0, 0, TAU); c.ellipse(3.8, -2.6, 1.4, 1.9, 0, 0, TAU); c.fill();
      ip(c, 'M-5.2 1.6 Q0 9.4 5.2 1.6 Z', '#8f2f3f', IW * 0.9);
    },
    sad(c) {
      face(c, '#8ecdf0');
      il(c, 'M-6.2 -4.2 L-2.4 -5.6 M6.2 -4.2 L2.4 -5.6', IW);
      c.fillStyle = INK; c.beginPath(); c.arc(-3.8, -1.4, 1.4, 0, TAU); c.arc(3.8, -1.4, 1.4, 0, TAU); c.fill();
      il(c, 'M-3.6 5.8 Q0 2.8 3.6 5.8', IW);
      ip(c, 'M5.6 0.8 Q7.6 3.6 5.6 4.4 Q3.6 3.6 5.6 0.8 Z', K.white, IW * 0.6);
    },
    zzz(c) {
      io(c, 'M-10 1.6 L-3.4 1.6 L-10 9.6 L-3.4 9.6', 1.9, K.indigo);
      io(c, 'M-0.8 -4.6 L4.2 -4.6 L-0.8 1.4 L4.2 1.4', 1.5, '#7c8cf0');
      io(c, 'M6 -10.2 L9.8 -10.2 L6 -5.8 L9.8 -5.8', 1.1, '#a3aef7');
    },
    lock(c) {
      io(c, 'M-4.6 -1 L-4.6 -5.2 Q-4.6 -9.6 0 -9.6 Q4.6 -9.6 4.6 -5.2 L4.6 -1', 2, K.steel);
      ir(c, -8.2, -1.8, 16.4, 12.2, 2.6, K.amber);
      ic(c, 0, 3, 1.8, INK, 0);
      ir(c, -0.9, 3, 1.8, 4, 0.6, INK, 0);
    },
    floor(c) {
      ir(c, -8.4, 3.6, 16.8, 6.8, 0.8, K.cream);
      ir(c, -8.4, -3.2, 16.8, 6.8, 0.8, K.cream);
      ir(c, -8.4, -10, 16.8, 6.8, 0.8, K.yellow);
      c.fillStyle = K.blue;
      c.fillRect(-5.8, 5.4, 3, 3.2); c.fillRect(-1.5, 5.4, 3, 3.2); c.fillRect(2.8, 5.4, 3, 3.2);
      c.fillRect(-5.8, -1.4, 3, 3.2); c.fillRect(-1.5, -1.4, 3, 3.2); c.fillRect(2.8, -1.4, 3, 3.2);
      c.fillStyle = K.coral;
      c.fillRect(-5.8, -8.2, 3, 3.2); c.fillRect(-1.5, -8.2, 3, 3.2); c.fillRect(2.8, -8.2, 3, 3.2);
      ir(c, -10.4, 9.4, 20.8, 1.6, 0.8, K.slate, IW * 0.8);
    },
    play(c) { ip(c, 'M-6.4 -9.4 L9.4 0 L-6.4 9.4 Z', K.teal); },
    pause(c) { ir(c, -8.2, -9, 5.8, 18, 1.6, K.coral); ir(c, 2.4, -9, 5.8, 18, 1.6, K.coral); },
    fast(c) { ip(c, 'M-10.2 -8.2 L0 0 L-10.2 8.2 Z', K.teal); ip(c, 'M0.4 -8.2 L10.6 0 L0.4 8.2 Z', K.teal); },
    faster(c) {
      ip(c, 'M-10.8 -7.4 L-3.6 0 L-10.8 7.4 Z', K.teal); ip(c, 'M-3.6 -7.4 L3.6 0 L-3.6 7.4 Z', K.teal);
      ip(c, 'M3.6 -7.4 L10.8 0 L3.6 7.4 Z', K.teal);
    },
    sound(c) {
      ip(c, 'M-10.2 -3.6 L-6 -3.6 L-0.6 -8.8 L-0.6 8.8 L-6 3.6 L-10.2 3.6 Z', K.teal);
      for (let r = 4.6; r < 10; r += 4.2) {
        c.beginPath(); c.arc(0.6, 0, r, -0.8, 0.8);
        c.strokeStyle = INK; c.lineWidth = 1.1 + IW * 2; c.stroke(); c.strokeStyle = K.teal; c.lineWidth = 1.1; c.stroke();
      }
    },
    mute(c) {
      ip(c, 'M-10.2 -3.6 L-6 -3.6 L-0.6 -8.8 L-0.6 8.8 L-6 3.6 L-10.2 3.6 Z', '#b9b2c2');
      io(c, 'M3.4 -3.6 L10 3.6 M10 -3.6 L3.4 3.6', 1.5, K.rose);
    },
    musicnote(c) {
      io(c, 'M-2.6 6.4 L-2.6 -6.4 M8.6 3.8 L8.6 -8.8', 1, K.purple);
      ip(c, 'M-2.6 -8.8 L8.6 -11 L8.6 -6.6 L-2.6 -4.4 Z', K.purple);
      ie(c, -5.6, 6.8, 3.5, 2.7, -0.35, K.purple);
      ie(c, 5.6, 4.2, 3.5, 2.7, -0.35, K.purple);
    },
    gear(c) {
      const g = gearPath();
      c.fillStyle = K.slate; c.fill(g, 'evenodd');
      c.strokeStyle = INK; c.lineWidth = IW; c.stroke(g);
    },
    save(c) {
      ip(c, 'M-9.6 -8 Q-9.6 -9.6 -8 -9.6 L6 -9.6 L9.6 -6 L9.6 8 Q9.6 9.6 8 9.6 L-8 9.6 Q-9.6 9.6 -9.6 8 Z', K.blue);
      ir(c, -5.2, -9.6, 9, 6.2, 0.6, K.silver, IW * 0.85);
      ir(c, 0.6, -8.4, 1.9, 3.8, 0.4, INK, 0);
      ir(c, -6.2, 1, 12.4, 8.6, 0.8, K.cream, IW * 0.85);
      il(c, 'M-3.8 3.8 L3.8 3.8 M-3.8 6.4 L3.8 6.4', IW * 0.6, K.slate);
    },
    home(c) {
      ir(c, 4.4, -9.6, 3, 6, 0.4, K.slate, IW * 0.85);
      ir(c, -7.6, -1.4, 15.2, 11.8, 0.8, K.cream);
      ir(c, -2.1, 3.4, 4.2, 7, 0.6, K.brown, IW * 0.8);
      ip(c, 'M-10.8 0.6 L0 -10.4 L10.8 0.6 L8.8 2.6 L0 -6 L-8.8 2.6 Z', K.coral);
    },
    info(c) {
      ic(c, 0, 0, 10.2, K.blue);
      ic(c, 0, -5, 1.7, K.white, 0);
      ir(c, -1.6, -1.8, 3.2, 8.4, 1.4, K.white, 0);
    },
    rain(c) {
      ip(c, 'M-7 1.4 C-11.4 1.4 -11.6 -4 -7.6 -4.4 C-7.6 -9 -1.6 -10.8 1 -6.8 C4 -9.2 9.6 -7.2 8.6 -2.8 C11.6 -2.2 11.2 1.4 8 1.4 Z', '#cdd8e8');
      il(c, 'M-4.6 4.8 L-6 9.6 M0.4 4.8 L-1 9.6 M5.4 4.8 L4 9.6', 1.7, K.blue);
    },
    snow(c) {
      const d = 'M0 -10 L0 10 M-8.66 -5 L8.66 5 M-8.66 5 L8.66 -5 M-2.4 -8.4 L0 -6 L2.4 -8.4 M-2.4 8.4 L0 6 L2.4 8.4 M-8.5 -2.1 L-5.2 -3 L-6.1 -6.3 M8.5 2.1 L5.2 3 L6.1 6.3 M-6.1 6.3 L-5.2 3 L-8.5 2.1 M6.1 -6.3 L5.2 -3 L8.5 -2.1';
      il(c, d, 3.2); il(c, d, 1.5, '#9be4fa');
    },
    sun(c) {
      const d = 'M0 -10.6 L0 -8.2 M0 10.6 L0 8.2 M-10.6 0 L-8.2 0 M10.6 0 L8.2 0 M-7.5 -7.5 L-5.8 -5.8 M7.5 7.5 L5.8 5.8 M-7.5 7.5 L-5.8 5.8 M7.5 -7.5 L5.8 -5.8';
      il(c, d, 3.2); il(c, d, 1.5, K.amber);
      ic(c, 0, 0, 5.6, K.yellow);
    },
    trash(c) {
      ir(c, -2.4, -10.4, 4.8, 3.6, 1.2, K.slate, IW * 0.9);
      ip(c, 'M-7 -5 L7 -5 L5.8 10.4 L-5.8 10.4 Z', K.slate);
      il(c, 'M-3 -1.6 L-2.6 7.2 M0 -1.6 L0 7.2 M3 -1.6 L2.6 7.2', IW * 0.7, '#5d6a80');
      ir(c, -9, -7.6, 18, 3.4, 1.4, '#a9b4c6');
    },
    check(c) { io(c, 'M-8 0.6 L-3 6.2 L8 -6', 3.6, '#44c767'); },
    cross(c) { io(c, 'M-6.8 -6.8 L6.8 6.8 M6.8 -6.8 L-6.8 6.8', 3.6, K.rose); },
    arrowup(c) { ip(c, 'M0 -10.6 L9.2 -1 L3.6 -1 L3.6 10.2 L-3.6 10.2 L-3.6 -1 L-9.2 -1 Z', K.green); },
    arrowdown(c) { ip(c, 'M0 10.6 L9.2 1 L3.6 1 L3.6 -10.2 L-3.6 -10.2 L-3.6 1 L-9.2 1 Z', K.coral); },
    flip(c) {
      ip(c, 'M-2.6 -7.4 L-2.6 7.4 L-10.6 0 Z', K.teal);
      ip(c, 'M2.6 -7.4 L2.6 7.4 L10.6 0 Z', K.yellow);
      c.setLineDash([2.2, 2.6]); il(c, 'M0 -10.4 L0 10.4', IW * 0.9); c.setLineDash([]);
    },
    camera(c) {
      ip(c, 'M-4.8 -5.4 L-3.2 -8.8 L3.2 -8.8 L4.8 -5.4 Z', '#59607a');
      ir(c, -10.2, -5.6, 20.4, 14.4, 2.6, '#6f7896');
      ir(c, 6, -3.6, 2.6, 1.8, 0.5, K.yellow, IW * 0.6);
      ic(c, 0, 1.6, 5.1, K.silver);
      ic(c, 0, 1.6, 3, K.blue, IW * 0.7);
      ic(c, -1, 0.6, 0.9, K.white, 0);
    },
  };

  const ICONS = ['hunger', 'thirst', 'bladder', 'fun', 'energy',
    'book', 'toy', 'clothes', 'shoes', 'music', 'flowers', 'gadget', 'jewel', 'sport', 'grocery', 'beauty',
    'coin', 'cash', 'heart', 'star', 'visitor', 'clock', 'food', 'shop', 'decor', 'service', 'transport', 'staff', 'ads',
    'finance', 'goal', 'bulldoze', 'upgrade', 'wrench', 'broom', 'shield', 'mask', 'alert', 'question', 'angry', 'happy',
    'sad', 'zzz', 'lock', 'floor', 'play', 'pause', 'fast', 'faster', 'sound', 'mute', 'musicnote', 'gear', 'save', 'home',
    'info', 'rain', 'snow', 'sun', 'trash', 'check', 'cross', 'arrowup', 'arrowdown', 'flip', 'camera'];

  function icon(c, name, x, y, size) {
    const fn = ICON[name] || ICON.question;
    const s = (size || 24) / 24;
    c.save();
    c.translate(x, y); c.scale(s, s);
    c.lineJoin = 'round'; c.lineCap = 'round';
    IW = clamp(1.3 / s, 1.15, 1.9);
    fn(c);
    c.restore();
  }

  const _urls = new Map();
  function iconURL(name, size) {
    size = size || 24;
    const key = name + '@' + size;
    let u = _urls.get(key);
    if (!u) {
      const g = Gfx.canvas(size, size, 2);
      icon(g.c, name, size / 2, size / 2, size);
      u = g.canvas.toDataURL('image/png');
      _urls.set(key, u);
    }
    return u;
  }

  // ============================================================
  // PEOPLE
  // ============================================================
  const SKINS = ['#ffe1c8', '#fbd0ab', '#f2bd92', '#e3a579', '#c98b5f', '#a86e48', '#8f5a38', '#774a2c'];
  const HAIRS = ['#2b2230', '#3f2a22', '#5c3a24', '#7d4e2a', '#a8672f', '#c98a3a', '#e3b45a', '#c2502c'];
  const GREYS = ['#ece9e4', '#d6d3cf', '#bdbabd', '#f7f4ef', '#a9a6ad'];
  const FUNHAIR = ['#ff7eb6', '#4cc9f0', '#9d4edd', '#5cc46b', '#ff8c42'];
  const BRIGHTS = ['#e84855', '#ff8c42', '#ffd23f', '#5cc46b', '#2ec4b6', '#3d8bd9', '#5b6ee1', '#9d4edd', '#ff7eb6', '#00b4d8', '#f77f00', '#ef476f'];
  const SOFTS = ['#f6e7d8', '#dfe7ee', '#cfe8d5', '#f9d5e5', '#d8d0f0', '#fde9a9', '#bfe3f2', '#ffffff'];
  const DARKS = ['#3d5a80', '#293f5c', '#4a4e69', '#5a4636', '#2f3b52', '#3a4d3f', '#5b3a5e', '#22223b'];
  const PANTS = ['#3d5a80', '#293f5c', '#4a4e69', '#6b4f3a', '#7d8597', '#8d6e4a', '#3a4d3f', '#c2b280', '#5b6ee1', '#22223b'];
  const SHOES = ['#3b2f45', '#6b4f3a', '#e84855', '#f4f1ea', '#2a6f5b', '#3d5a80', '#ff8c42'];
  const BAGS = ['#ff6b6b', '#ffd23f', '#2ec4b6', '#ff7eb6', '#9d4edd', '#5cc46b', '#4cc9f0', '#ff8c42', '#fff7e6'];
  const SHADOW = 'rgba(59,47,69,0.16)';
  const BLUSH = 'rgba(255,105,105,0.34)';
  const SEAT_H = 8.5;       // assumed seat height (world px) for the sit pose
  const STRIDE = 0.21;      // phase radians per world pixel the walk cycle is tuned for (AG.PHASE_PER_PX)
  const LOD2 = 0.62 * 0.62;  // below this (device px per unit)² the sub-pixel details of a person are skipped
  const FINK = '#241a2e';   // face ink: a touch darker than INK so eyes read on dark skin

  function kindScale(kind) {
    const v = typeof VISITOR_TYPES !== 'undefined' ? VISITOR_TYPES[kind] : null;
    return (v && v.scale) || 1;
  }
  // nominal body metrics (before the caller's scale). leg: floor→hip, tor: hip→shoulder,
  // tw: half torso width, hr: head radius, arm: length of one arm segment.
  const BODY = {
    kid:     { leg: 10.5, tor: 12.5, tw: 5.8, hr: 10.6, arm: 4.9, lw: 4.2, aw: 3.0, lean: 0.3 },
    teen:    { leg: 13,   tor: 13.5, tw: 5.6, hr: 8.8,  arm: 5.3, lw: 3.9, aw: 2.7, lean: 0.3 },
    adult:   { leg: 12.5, tor: 14,   tw: 6.2, hr: 9,    arm: 5.4, lw: 4.2, aw: 2.9, lean: 0.3 },
    senior:  { leg: 11.5, tor: 14,   tw: 6.3, hr: 8.9,  arm: 5.3, lw: 4.2, aw: 2.9, lean: 1.7 },
    biz:     { leg: 13,   tor: 14.2, tw: 6.4, hr: 8.7,  arm: 5.5, lw: 4.2, aw: 3.0, lean: 0.2 },
    tourist: { leg: 12,   tor: 14.2, tw: 6.6, hr: 9,    arm: 5.4, lw: 4.3, aw: 3.0, lean: 0.3 },
    janitor: { leg: 12.5, tor: 14,   tw: 6.3, hr: 9,    arm: 5.4, lw: 4.3, aw: 2.9, lean: 0.4 },
    guard:   { leg: 13,   tor: 14.4, tw: 6.7, hr: 8.8,  arm: 5.5, lw: 4.3, aw: 3.1, lean: 0.1 },
    tech:    { leg: 12.5, tor: 14,   tw: 6.4, hr: 9,    arm: 5.4, lw: 4.3, aw: 3.0, lean: 0.3 },
    keeper:  { leg: 12.5, tor: 14,   tw: 6.2, hr: 9.1,  arm: 5.4, lw: 4.2, aw: 2.9, lean: 0.3 },
    vip:     { leg: 13.2, tor: 14.4, tw: 6.1, hr: 8.6,  arm: 5.5, lw: 4.0, aw: 2.8, lean: 0.1 },
  };
  for (const k in BODY) {
    const b = BODY[k];
    b.sc = kindScale(k);
    b.ps = 1.18 / Math.pow(b.sc, 0.7);      // phase multiplier: small people step faster
    b.A = k === 'kid' ? 0.7 : k === 'senior' ? 0.5 : 0.6;   // stride half-angle (radians)
  }
  const KINDS = ['kid', 'teen', 'adult', 'senior', 'biz', 'tourist', 'janitor', 'guard', 'tech', 'mascot', 'keeper', 'vip'];

  // ---------- looks ----------
  function makeLook(kind) {
    if (KINDS.indexOf(kind) < 0) kind = 'adult';
    const L = {
      kind, seed: randInt(1, 9999), build: Math.round(rand(-1, 1) * 100) / 100,
      skin: pick(SKINS), hair: pick(HAIRS), hs: 'short', fr: randInt(0, 2), fh: 0, glasses: 0,
      hat: null, hatCol: null, hat2: null,
      top: 'tee', topCol: pick(BRIGHTS), top2: pick(SOFTS), print: 0, sl: 1,
      bot: 'pants', botCol: pick(PANTS), legCol: null, shoe: pick(SHOES),
      pack: null, held: null, cam: false,
      bags: [pick(BAGS), pick(BAGS), pick(BAGS)],
    };
    const fem = chance(0.5);     // only steers hair / clothing choices
    switch (kind) {
      case 'kid':
        L.build = Math.round(rand(-0.5, 0.6) * 100) / 100;
        if (chance(0.42)) { L.hs = 'pigtails'; L.hat2 = pick(BRIGHTS); }
        else { L.hs = pick(['short', 'spiky', 'bob', 'short', 'afro']); L.hat = 'cap'; L.hatCol = pick(BRIGHTS); L.hat2 = pick(BRIGHTS); }
        L.top = 'tee'; L.print = pick([1, 1, 2, 3]); L.top2 = pick(['#ffffff', '#fff7e6', '#ffd23f', '#3b2f45']);
        L.bot = L.hs === 'pigtails' && chance(0.4) ? 'skirt' : chance(0.75) ? 'shorts' : 'pants';
        L.botCol = pick(['#3d5a80', '#5b6ee1', '#e84855', '#3fa34d', '#8d6e4a', '#ff8c42', '#4a4e69']);
        L.shoe = pick(['#e84855', '#f4f1ea', '#3d8bd9', '#ffd23f', '#5cc46b']);
        if (chance(0.25)) L.pack = pick(BRIGHTS);
        break;
      case 'teen': {
        L.build = Math.round(rand(-1, 0.3) * 100) / 100;
        L.hs = pick(fem ? ['long', 'bob', 'pony', 'side', 'bun', 'afro'] : ['short', 'spiky', 'quiff', 'side', 'mohawk', 'afro', 'short']);
        if (chance(0.28)) L.hair = pick(FUNHAIR);
        L.top = 'hoodie'; L.sl = 2; L.topCol = pick(['#e84855', '#5b6ee1', '#2ec4b6', '#9d4edd', '#ff8c42', '#3b2f45', '#ef476f', '#5cc46b', '#ffd23f', '#6c757d']);
        L.top2 = pick(['#ffffff', '#fff7e6', '#ffd23f']);
        const r = Math.random();
        if (r < 0.45) { L.hat = 'phones'; L.hatCol = pick(BRIGHTS); L.hat2 = K.night; }
        else if (r < 0.85) L.pack = pick(BRIGHTS);
        else { L.hat = 'phones'; L.hatCol = pick(BRIGHTS); L.hat2 = K.night; L.pack = pick(BRIGHTS); }
        if (!L.hat && L.hs !== 'mohawk' && L.hs !== 'afro' && chance(0.3)) { L.hat = 'beanie'; L.hatCol = pick(BRIGHTS); L.hat2 = pick(SOFTS); }
        L.bot = fem && chance(0.3) ? 'skirt' : chance(0.25) ? 'shorts' : 'pants';
        L.botCol = pick(['#3d5a80', '#293f5c', '#22223b', '#4a4e69', '#7d8597', '#5a4636']);
        L.shoe = pick(['#f4f1ea', '#e84855', '#3b2f45', '#ffd23f', '#2ec4b6']);
        break;
      }
      case 'senior':
        L.hair = pick(GREYS);
        L.build = Math.round(rand(-0.3, 1) * 100) / 100;
        L.hs = fem ? pick(['bun', 'perm', 'bob', 'bun']) : pick(['balding', 'balding', 'short', 'crop']);
        if (!fem && chance(0.5)) L.fh = pick([1, 2, 2]);
        if (chance(0.6)) L.glasses = 1;
        if (chance(0.62)) L.held = 'cane';
        if (!L.held || chance(0.6)) { L.top = 'cardigan'; L.topCol = pick(['#b56576', '#6d8f71', '#7d6b91', '#c2855a', '#5f7fa3', '#a05c5c', '#8a7f5d']); L.top2 = pick(SOFTS); }
        else { L.top = 'long'; L.topCol = pick(['#b56576', '#6d8f71', '#7d6b91', '#c2855a', '#5f7fa3', '#d9c7a3']); }
        L.sl = 2;
        L.bot = fem && chance(0.5) ? 'skirt' : 'pants';
        L.botCol = pick(['#6b4f3a', '#7d8597', '#4a4e69', '#8d6e4a', '#5a4636', '#3a4d3f']);
        if (L.bot === 'skirt') L.legCol = pick(['#d9c7a3', '#b9b6b8', L.skin]);
        L.shoe = pick(['#6b4f3a', '#3b2f45', '#5a4636']);
        break;
      case 'biz':
        L.build = Math.round(rand(-0.5, 0.7) * 100) / 100;
        L.hs = fem ? pick(['bob', 'bun', 'side', 'pony']) : pick(['short', 'side', 'quiff', 'crop', 'short', 'balding']);
        L.fr = 0;
        if (!fem && chance(0.15)) L.fh = 1;
        if (chance(0.28)) L.glasses = 1;
        L.top = 'suit'; L.sl = 2; L.topCol = pick(['#2f3b52', '#3a3f58', '#4a4e69', '#40354f', '#34495e', '#5a4636', '#2b2d42']);
        L.top2 = pick(['#ffffff', '#eaf4fb', '#fff7e6']);
        L.hat2 = pick(['#e84855', '#ffd23f', '#2ec4b6', '#5b6ee1', '#ff8c42']);   // tie
        L.bot = fem && chance(0.4) ? 'skirt' : 'pants'; L.botCol = L.topCol;
        if (L.bot === 'skirt') L.legCol = pick([L.skin, '#3b2f45']);
        L.shoe = pick(['#3b2f45', '#2b2230', '#5a4636']);
        L.held = 'case';
        break;
      case 'tourist':
        L.build = Math.round(rand(-0.2, 1) * 100) / 100;
        L.hs = fem ? pick(['long', 'bob', 'pony']) : pick(['short', 'crop', 'short']);
        if (!fem && chance(0.3)) L.fh = pick([1, 2]);
        L.hat = 'sunhat'; L.hatCol = pick(['#f3d893', '#efe3c2', '#f7e7b0', '#e9c987']); L.hat2 = pick(BRIGHTS);
        L.cam = true;
        L.top = 'pattern'; L.sl = 1; L.topCol = pick(['#ff8c42', '#00b4d8', '#ef476f', '#5cc46b', '#ffd23f', '#9d4edd', '#2ec4b6']);
        L.top2 = pick(['#ffffff', '#fff7e6', '#ffd23f', '#ff7eb6']);
        L.bot = fem && chance(0.35) ? 'skirt' : 'shorts'; L.botCol = pick(['#c2b280', '#d9c7a3', '#8d6e4a', '#7d8597', '#f4f1ea']);
        L.legCol = null; L.shoe = pick(['#f4f1ea', '#c98a4b', '#8d6e4a']);
        if (chance(0.4)) L.glasses = 2;
        if (chance(0.3)) L.pack = pick(BRIGHTS);
        break;
      case 'janitor':
        L.hs = fem ? pick(['pony', 'bun', 'bob']) : pick(['short', 'crop', 'short', 'balding']);
        if (!fem && chance(0.35)) L.fh = 2;
        L.top = 'overalls'; L.sl = 1;
        L.botCol = pick(['#2a9d8f', '#4f7cac', '#5d8a66', '#3d8bd9', '#6c7fb5']);
        L.topCol = pick(['#f6e7d8', '#fde9a9', '#ffffff', '#dfe7ee', '#f9d5e5']);
        L.hat = 'cap'; L.hatCol = L.botCol; L.hat2 = K.yellow;
        L.shoe = pick(['#3b2f45', '#6b4f3a']);
        break;
      case 'guard':
        L.build = Math.round(rand(0, 1) * 100) / 100;
        L.hs = fem ? pick(['pony', 'bun']) : pick(['short', 'crop', 'crop']);
        if (!fem && chance(0.3)) L.fh = 2;
        if (chance(0.2)) L.glasses = 2;
        L.top = 'uniform'; L.sl = 2; L.topCol = pick(['#2f3e63', '#2f3e63', '#30475e', '#3a3f58']);
        L.top2 = '#e0b84c';
        L.botCol = '#232a45'; L.shoe = '#2b2230';
        L.hat = 'peaked'; L.hatCol = L.topCol; L.hat2 = '#e0b84c';
        break;
      case 'tech':
        L.hs = fem ? pick(['pony', 'bob', 'bun']) : pick(['short', 'crop', 'short']);
        if (!fem && chance(0.3)) L.fh = pick([1, 2]);
        if (chance(0.2)) L.glasses = 1;
        L.top = 'vest'; L.sl = 2; L.topCol = pick(['#ff7a1a', '#ff7a1a', '#f7b500']);
        L.top2 = pick(['#5f7fa3', '#7d8597', '#4f7cac', '#6c757d']);
        L.botCol = pick(['#3d5a80', '#4a4e69', '#5a4636']); L.shoe = pick(['#6b4f3a', '#3b2f45']);
        L.hat = 'hardhat'; L.hatCol = L.topCol === '#f7b500' ? '#ffffff' : pick(['#ffd23f', '#ffd23f', '#ffffff']);
        break;
      case 'mascot':
        L.topCol = pick(['#2ec4b6', '#2ec4b6', '#5b8def', '#ff7eb6', '#ff9f43', '#9d7bea']);
        L.top2 = '#fff7e6'; L.botCol = pick(['#ff6b6b', '#ffd23f', '#ff8c42']); L.hatCol = '#ffd23f';
        if (L.botCol === '#ffd23f') L.hatCol = '#ff6b6b';
        break;
      case 'keeper':
        L.build = Math.round(rand(-0.4, 1) * 100) / 100;
        L.hs = fem ? pick(['bun', 'pony', 'bob', 'long', 'afro']) : pick(['short', 'quiff', 'crop', 'side', 'afro', 'balding']);
        if (!fem && chance(0.4)) L.fh = pick([1, 2]);
        if (chance(0.2)) L.glasses = 1;
        L.top = 'apron'; L.sl = pick([1, 2]); L.topCol = pick(['#ffffff', '#f6e7d8', '#bfe3f2', '#fde9a9', '#f9d5e5', '#cfe8d5', '#ff8c42', '#5b6ee1']);
        L.top2 = pick(['#2a9d8f', '#e4572e', '#6a2fa0', '#3d5a80', '#c9722b', '#e0569a', '#3fa34d', '#c1272d']);
        if (chance(0.5)) { L.hat = pick(['visor', 'kerchief']); L.hatCol = L.top2; }
        L.botCol = pick(['#3d5a80', '#4a4e69', '#6b4f3a', '#293f5c']);
        break;
      case 'vip':
        L.build = Math.round(rand(-1, 0) * 100) / 100;
        L.hs = fem ? pick(['bob', 'bun', 'side']) : pick(['side', 'quiff', 'short']);
        L.hair = pick(['#2b2230', '#3f2a22', '#c2502c', '#d6d3cf', '#7d4e2a']);
        L.glasses = chance(0.5) ? 3 : 2;
        L.top = 'trench'; L.sl = 2; L.topCol = pick(['#d8b98a', '#cfa974', '#c9b79c', '#b8a07a']);
        L.top2 = pick(['#e84855', '#5b6ee1', '#2ec4b6', '#9d4edd']);          // scarf
        L.botCol = pick(['#2f3b52', '#3a3f58', '#40354f']); L.shoe = '#2b2230';
        if (chance(0.55)) { L.hat = 'beret'; L.hatCol = pick(['#c1272d', '#2f3b52', '#40354f', '#2a6f5b']); }
        L.held = 'notepad';
        break;
      default: {   // adult shopper: the most varied group
        L.hs = pick(fem ? ['long', 'bob', 'pony', 'bun', 'side', 'afro', 'long', 'short'] : ['short', 'short', 'crop', 'quiff', 'side', 'afro', 'bald', 'spiky']);
        if (!fem && chance(0.28)) L.fh = pick([1, 1, 2]);
        if (chance(0.16)) L.glasses = pick([1, 1, 2]);
        if (chance(0.06)) L.hair = pick(GREYS);
        const r = Math.random();
        if (fem && r < 0.3) { L.top = 'dress'; L.sl = pick([0, 1]); L.bot = 'skirt'; L.botCol = L.topCol; L.top2 = pick(SOFTS); }
        else if (r < 0.5) { L.top = 'tee'; L.sl = 1; L.print = pick([0, 0, 1, 2, 3]); }
        else if (r < 0.72) { L.top = 'long'; L.sl = 2; L.topCol = pick(BRIGHTS.concat(SOFTS)); }
        else if (r < 0.92) { L.top = 'jacket'; L.sl = 2; L.topCol = pick(DARKS.concat(['#c9722b', '#8d6e4a', '#e84855', '#2a9d8f'])); L.top2 = pick(SOFTS.concat(BRIGHTS)); }
        else { L.top = 'cardigan'; L.sl = 2; L.topCol = pick(['#b56576', '#6d8f71', '#7d6b91', '#c2855a', '#5f7fa3']); }
        if (L.top !== 'dress') {
          L.bot = fem && chance(0.3) ? 'skirt' : chance(0.14) ? 'shorts' : 'pants';
          if (L.bot === 'skirt') L.botCol = pick(PANTS.concat(BRIGHTS));
        }
        if (L.bot === 'skirt' && chance(0.3)) L.legCol = pick(['#3b2f45', '#4a4e69', '#ffffff']);
        if (L.hs !== 'afro' && chance(0.07)) { L.hat = pick(['beanie', 'cap']); L.hatCol = pick(BRIGHTS); L.hat2 = pick(SOFTS); }
        if (chance(0.1)) L.pack = pick(DARKS.concat(BRIGHTS));
      }
    }
    return L;
  }
  const _fb = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  let _fbAny = null;
  function fallbackLook(look) {          // never crash on a stub / missing look
    if (look && typeof look === 'object' && _fb) {
      let v = _fb.get(look);
      if (!v) { v = makeLook(look.kind || 'adult'); _fb.set(look, v); }
      return v;
    }
    return _fbAny || (_fbAny = makeLook('adult'));
  }

  // Nominal height (px, before the caller's scale) from the floor to the top of the hair / hat. Handy for placing bubbles.
  const HAT_TOP = { cap: 13.6, beanie: 16.8, sunhat: 13.8, peaked: 13.8, hardhat: 15.4, phones: 12, visor: 10.4, kerchief: 12.4, beret: 14.8 };
  const HAIR_TOP = { afro: 17.8, perm: 14.6, quiff: 14.2, spiky: 14.2, mohawk: 15.2, bun: 12.8 };
  function heightOf(look) {
    const k = look && look.kind;
    if (k === 'mascot') return 52;
    const B = BODY[k] || BODY.adult;
    const top = Math.max(look && look.hat ? HAT_TOP[look.hat] || 10 : 0, (look && HAIR_TOP[look.hs]) || 10.4);
    return B.leg + B.tor - 2.6 + B.hr + top * B.hr / 9;
  }

  // ---------- body part helpers ----------
  let _hx = 0, _hy = 0;                   // hand position written by armTo()
  function limb(c, x0, y0, x1, y1, x2, y2, w, col) {
    c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.lineTo(x2, y2);
    c.strokeStyle = INK; c.lineWidth = w + 2.3; c.stroke();
    c.strokeStyle = col; c.lineWidth = w; c.stroke();
  }
  // Two-segment arm from the shoulder to a hand target (clamped to reach); the elbow bends back/down.
  // sleeve: 0 bare, 1 short, 2 long
  function armTo(c, sx, sy, tx, ty, U, w, col, skin, sleeve) {
    let dx = tx - sx, dy = ty - sy, d = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const max = U * 2 - 0.05;
    if (d > max) { dx *= max / d; dy *= max / d; d = max; }
    const h = Math.sqrt(Math.max(0, U * U - d * d / 4));
    const ex = sx + dx / 2 - dy / d * h, ey = sy + dy / 2 + dx / d * h;
    const hx = sx + dx, hy = sy + dy;
    if (sleeve === 2) {
      limb(c, sx, sy, ex, ey, hx, hy, w, col);
      c.beginPath(); c.arc(hx, hy, w * 0.58, 0, TAU); c.fillStyle = skin; c.fill();
    } else {
      limb(c, sx, sy, ex, ey, hx, hy, w, skin);
      if (sleeve === 1) {
        c.beginPath(); c.moveTo(sx, sy); c.lineTo(sx + (ex - sx) * 0.55, sy + (ey - sy) * 0.55);
        c.strokeStyle = INK; c.lineWidth = w + 2.9; c.stroke();
        c.strokeStyle = col; c.lineWidth = w + 0.6; c.stroke();
      }
    }
    _hx = hx; _hy = hy;
  }
  // Outlines of simple shapes are painted as two fills (ink silhouette, then the colour inset by the
  // outline width): thin strokes are by far the most expensive thing to rasterise. o = half the outline width.
  function ocirc(c, x, y, r, col, o) {
    c.beginPath(); c.arc(x, y, r + o, 0, TAU); c.fillStyle = INK; c.fill();
    c.beginPath(); c.arc(x, y, r - o, 0, TAU); c.fillStyle = col; c.fill();
  }
  function oell(c, x, y, rx, ry, rot, col, o) {
    c.beginPath(); c.ellipse(x, y, rx + o, ry + o, rot, 0, TAU); c.fillStyle = INK; c.fill();
    c.beginPath(); c.ellipse(x, y, rx - o, ry - o, rot, 0, TAU); c.fillStyle = col; c.fill();
  }
  function orr(c, x, y, w, h, r, col, o) {
    rr(c, x - o, y - o, w + o * 2, h + o * 2, r + o); c.fillStyle = INK; c.fill();
    rr(c, x + o, y + o, w - o * 2, h - o * 2, r > o ? r - o : 0.1); c.fillStyle = col; c.fill();
  }
  function dome(c, cy, r, col, o) {          // half disc centred on x = 0, flat side down at y = cy
    c.beginPath(); c.arc(0, cy, r + o, PI, TAU); c.lineTo(r + o, cy + o); c.lineTo(-r - o, cy + o); c.closePath(); c.fillStyle = INK; c.fill();
    const a = o / (r - o);
    c.beginPath(); c.arc(0, cy, r - o, PI + a, TAU - a); c.closePath(); c.fillStyle = col; c.fill();
  }
  function shoeAt(c, ax, ay, rot, col) {
    const co = Math.cos(rot), si = Math.sin(rot);
    const cx = ax + 1.2 * co - 1.8 * si, cy = ay + 1.2 * si + 1.8 * co;      // middle of the sole
    c.beginPath(); c.ellipse(cx - 0.6 * si, cy + 0.6 * co, 4.1, 4.2, rot, PI, TAU); c.closePath(); c.fillStyle = INK; c.fill();
    c.beginPath(); c.ellipse(cx + 0.6 * si, cy - 0.6 * co, 2.9, 1.8, rot, PI, TAU); c.closePath(); c.fillStyle = col; c.fill();
  }
  // a straight standing leg from the hip down to the ankle at y = -1.8 (same look as leg() at rest)
  function standLeg(c, x, y0, w, col, shoe) {
    c.fillStyle = INK; c.fillRect(x - w / 2 - 1.15, y0, w + 2.3, -1.2 - y0);
    c.fillStyle = col; c.fillRect(x - w / 2, y0, w, -1.2 - y0);
    shoeAt(c, x, -1.8, 0, shoe);
  }
  function leg(c, x0, y0, th, bend, T, w, col, shoe) {
    const a1 = th + bend * 0.5, a2 = a1 - bend;
    const kx = x0 + T * Math.sin(a1), ky = y0 + T * Math.cos(a1);
    const ax = kx + T * Math.sin(a2), ay = ky + T * Math.cos(a2);
    limb(c, x0, y0, kx, ky, ax, ay, w, col);
    shoeAt(c, ax, ay, bend * 0.5, shoe);
  }
  function torsoPath(c, tw, y0, y1, lx, flare, d) {
    const rt = 4.6 + d, rb = 3 + d;
    tw += d; y0 -= d; y1 += d;
    c.beginPath();
    c.moveTo(-tw + lx + rt, y0);
    c.lineTo(tw + lx - rt, y0); c.quadraticCurveTo(tw + lx, y0, tw + lx * 0.8, y0 + rt);
    c.lineTo(tw + flare, y1 - rb); c.quadraticCurveTo(tw + flare, y1, tw + flare - rb, y1);
    c.lineTo(-tw - flare + rb, y1); c.quadraticCurveTo(-tw - flare, y1, -tw - flare, y1 - rb);
    c.lineTo(-tw + lx * 0.8, y0 + rt); c.quadraticCurveTo(-tw + lx, y0, -tw + lx + rt, y0);
    c.closePath();
  }

  // ---------- things people hold ----------
  function bag(c, x, y, col) {              // hangs from a hand at (x, y)
    c.beginPath(); c.moveTo(x - 2.3, y + 3); c.quadraticCurveTo(x, y - 1.8, x + 2.3, y + 3); ink(c, 1);
    rr(c, x - 4.4, y + 2, 8.8, 8.9, 1.6); c.fillStyle = INK; c.fill();
    c.fillStyle = col; c.fillRect(x - 3.2, y + 3.2, 6.4, 6.5);
    c.fillStyle = dk(col); c.fillRect(x - 3.2, y + 3.2, 6.4, 1.6);
  }
  function floorBag(c, x, col) {            // stands on the floor (next to a sitting shopper)
    c.beginPath(); c.moveTo(x - 2.2, -8); c.quadraticCurveTo(x, -12.4, x + 2.2, -8); ink(c, 1);
    rr(c, x - 4.4, -8.9, 8.8, 9.1, 1.6); c.fillStyle = INK; c.fill();
    c.fillStyle = col; c.fillRect(x - 3.2, -7.7, 6.4, 6.7);
    c.fillStyle = dk(col); c.fillRect(x - 3.2, -7.7, 6.4, 1.6);
  }
  function cup(c, x, y) {
    c.beginPath(); c.moveTo(x + 0.4, y - 3.2); c.lineTo(x + 2, y - 7); ink(c, 1.2, K.red);
    c.beginPath(); c.moveTo(x - 2.5, y - 3.4); c.lineTo(x + 2.5, y - 3.4); c.lineTo(x + 1.8, y + 2.8); c.lineTo(x - 1.8, y + 2.8); c.closePath(); fs(c, K.white, 1.1);
    c.fillStyle = K.sky; c.fillRect(x - 2, y - 1.4, 4, 1.9);
  }
  function snack(c, x, y) {
    rr(c, x - 3, y - 0.6, 6, 3.4, 1); fs(c, K.white, 1.1);
    c.beginPath(); c.arc(x, y - 0.4, 3, PI, TAU); c.closePath(); fs(c, K.bun, 1.1);
  }
  function mic(c, x, y) {
    c.beginPath(); c.moveTo(x - 0.4, y + 2.6); c.lineTo(x + 0.6, y - 2); ink(c, 2.2);
    c.beginPath(); c.arc(x + 1, y - 3.6, 2.2, 0, TAU); fs(c, K.slate, 1.1);
  }
  function popcorn(c, x, y) {
    c.beginPath(); c.ellipse(x, y - 3.2, 3.4, 2.2, 0, 0, TAU); fs(c, '#ffe9a3', 1.1);
    c.beginPath(); c.moveTo(x - 3.2, y - 2.6); c.lineTo(x + 3.2, y - 2.6); c.lineTo(x + 2.3, y + 3.4); c.lineTo(x - 2.3, y + 3.4); c.closePath(); fs(c, K.white, 1.1);
    c.fillStyle = K.red; c.fillRect(x - 1.9, y - 2, 1.2, 4.8); c.fillRect(x + 0.7, y - 2, 1.2, 4.8);
  }
  function notepad(c, x, y) {
    orr(c, x - 1.4, y - 5, 5.8, 7.2, 0.8, K.white, 0.55);
    c.fillStyle = K.coral; c.fillRect(x - 0.9, y - 4.5, 4.8, 1.4);
    c.beginPath(); c.moveTo(x - 0.2, y - 1.6); c.lineTo(x + 3.2, y - 1.6); c.moveTo(x - 0.2, y + 0.2); c.lineTo(x + 2.4, y + 0.2); ink(c, 0.6, INK_SOFT);
  }
  function cane(c, x, y, tx, ty) {
    c.beginPath(); c.moveTo(x - 2.8, y - 0.4); c.bezierCurveTo(x - 2.8, y - 3.4, x + 0.5, y - 3.4, x + 0.3, y - 0.6); c.lineTo(tx, ty);
    ostroke(c, 1.3, '#9a6a3c', 0.9);
  }
  function briefcase(c, x, y, col) {
    c.beginPath(); c.moveTo(x - 2, y + 2.2); c.quadraticCurveTo(x, y - 1, x + 2, y + 2.2); ink(c, 1.1);
    orr(c, x - 4.9, y + 1.8, 9.8, 6.8, 1.2, col, 0.6);
    c.fillStyle = K.yellow; c.fillRect(x - 0.9, y + 3.9, 1.8, 1.5);
    c.beginPath(); c.moveTo(x - 4.6, y + 4.3); c.lineTo(x - 1, y + 4.3); c.moveTo(x + 1, y + 4.3); c.lineTo(x + 4.6, y + 4.3); ink(c, 0.7);
  }
  // handle from (x0,y0) down to the bristle tips at (x1,y1)
  function broom(c, x0, y0, x1, y1) {
    let ux = x1 - x0, uy = y1 - y0; const d = Math.sqrt(ux * ux + uy * uy) || 1; ux /= d; uy /= d;
    const bx = x1 - ux * 4.6, by = y1 - uy * 4.6;
    c.beginPath(); c.moveTo(x0, y0); c.lineTo(bx, by); ostroke(c, 1.4, K.tan, 0.9);
    c.beginPath();
    c.moveTo(bx + uy * 2.6, by - ux * 2.6); c.lineTo(bx - uy * 2.6, by + ux * 2.6);
    c.lineTo(x1 - uy * 4.4, y1 + ux * 4.4); c.lineTo(x1 + uy * 4.4, y1 - ux * 4.4);
    c.closePath(); fs(c, K.yellow, 1.2);
    c.beginPath(); c.moveTo(bx + uy * 2.6, by - ux * 2.6); c.lineTo(bx - uy * 2.6, by + ux * 2.6); ink(c, 2.6, K.red);
  }
  function wrench(c, x, y, a) {
    const ex = x + Math.sin(a) * 7.2, ey = y - Math.cos(a) * 7.2;
    c.beginPath(); c.moveTo(x - Math.sin(a) * 1.6, y + Math.cos(a) * 1.6); c.lineTo(ex, ey); ostroke(c, 1.8, K.steel, 0.95);
    c.beginPath(); c.arc(ex, ey, 2.5, 0, TAU); fs(c, K.steel, 1.1);
    c.beginPath(); c.moveTo(ex, ey); c.lineTo(ex + Math.sin(a) * 2.6, ey - Math.cos(a) * 2.6); ink(c, 1.5);
  }
  function sack(c, nx, ny) {                // loot sack, its neck held at (nx, ny)
    c.beginPath(); c.moveTo(nx + 0.6, ny - 1);
    c.bezierCurveTo(nx - 3, ny + 0.6, nx - 13.2, ny + 1.6, nx - 12.4, ny + 9.4);
    c.bezierCurveTo(nx - 11.6, ny + 15.8, nx - 1.2, ny + 15.4, nx - 0.6, ny + 8.6);
    c.quadraticCurveTo(nx - 0.4, ny + 3.4, nx + 0.6, ny - 1); c.closePath();
    fs(c, '#c9ad7c', 1.3);
    const cx = nx - 6.4, cy = ny + 8.6;
    c.beginPath(); c.moveTo(cx + 1.7, cy - 2);
    c.bezierCurveTo(cx - 3, cy - 3.4, cx - 2.6, cy + 0.2, cx, cy);
    c.bezierCurveTo(cx + 2.6, cy - 0.2, cx + 3, cy + 3.4, cx - 1.7, cy + 2);
    c.moveTo(cx, cy - 3.5); c.lineTo(cx, cy + 3.5); ink(c, 1, '#7a5f35');
    c.beginPath(); c.moveTo(nx - 2.6, ny + 1.2); c.lineTo(nx - 0.4, ny + 3); ink(c, 1.2);
  }

  // ---------- head parts (drawn in "head space": centre 0,0, radius 9, facing +x) ----------
  function curls(c, cx, cy, R, rb, n) {      // scalloped blob: n bumps of radius rb on a ring of radius R
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const a = i * TAU / n - PI / 2;
      c.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, rb, a - 1.25, a + 1.25);
    }
    c.closePath();
  }
  function fringe(c, L) {                    // forehead → in front of the ear (appended to the current path)
    if (L.fr === 1) { c.quadraticCurveTo(6, -1.4, 2.8, -3.6); c.quadraticCurveTo(0.8, -1, -1.8, -3); }
    else if (L.fr === 2) { c.lineTo(7.8, -2.8); c.lineTo(-1.4, -2.4); }
    else c.quadraticCurveTo(4.5, -4.6, -1.4, -3.4);
    c.quadraticCurveTo(-4.9, -2.6, -4.7, 3.6);
  }
  function hairBack(c, L, sw) {
    const col = L.hair;
    switch (L.hs) {
      case 'long': orr(c, -10.7, -3, 9.8, 19.6, 4.2, col, 0.65); break;
      case 'pony': oell(c, -10.5 - sw, 2.8, 2.6, 5.5, 0.55 + sw * 0.1, col, 0.65); break;
      case 'bun': ocirc(c, -6.8, -8.4, 4.2, col, 0.65); break;
      case 'pigtails':
        oell(c, 10.2, 3, 2.3, 4.2, -0.4, col, 0.6);
        oell(c, -10.8 - sw * 0.6, 3.8, 3.2, 5.2, 0.45, col, 0.65);
        break;
      case 'afro': curls(c, -0.9, -4.4, 8.9, 4.95, 9); c.fillStyle = INK; c.fill(); curls(c, -0.9, -4.4, 8.9, 3.65, 9); c.fillStyle = col; c.fill(); break;
      case 'perm': curls(c, -0.9, -3.2, 7.4, 4.55, 8); c.fillStyle = INK; c.fill(); curls(c, -0.9, -3.2, 7.4, 3.25, 8); c.fillStyle = col; c.fill(); break;
    }
  }
  function hairFront(c, L) {
    const s = L.hs;
    if (s === 'bald') return;
    c.beginPath();
    if (s === 'mohawk') {
      // a punk crest: spikes from the forehead back to the nape
      c.moveTo(5.9, -6.26); c.lineTo(8.6, -12.2); c.lineTo(3.4, -10.4); c.lineTo(2.2, -15.6); c.lineTo(-1.6, -10.9);
      c.lineTo(-5.4, -14.6); c.lineTo(-6.2, -9.4); c.lineTo(-11.2, -9.6); c.lineTo(-8.8, -5.2); c.lineTo(-8.26, -2.4);
      c.arc(0, 0, 8.6, PI * 1.09, PI * 1.74); c.closePath(); fs(c, L.hair, 1.3);
      return;
    }
    if (s === 'afro' || s === 'perm') {       // part of the curly mass: no outer outline, only the hairline
      c.arc(0, 0, 10.3, PI * 0.84, PI * 1.8); fringe(c, L); c.closePath(); c.fillStyle = L.hair; c.fill();
      c.beginPath(); c.moveTo(9.9 * Math.cos(PI * 1.8), 9.9 * Math.sin(PI * 1.8)); fringe(c, L); ink(c, 1.3);
      return;
    }
    if (s === 'balding') {
      c.arc(0, 0, 9.7, PI * 0.7, PI * 1.24); c.quadraticCurveTo(-3.2, -5.6, -2.6, -1); c.quadraticCurveTo(-2.6, 2.8, -4.6, 4.6);
    } else if (s === 'crop') {
      c.arc(0, 0, 9.6, PI * 0.9, PI * 1.78); c.quadraticCurveTo(1.6, -6.2, -3.6, -4); c.quadraticCurveTo(-6.4, -2.4, -6.4, 2);
    } else if (s === 'spiky') {
      c.moveTo(-8.7, 4.8); c.lineTo(-11.4, 0.4); c.lineTo(-8.8, -2.6); c.lineTo(-10.8, -7.8); c.lineTo(-6.2, -8);
      c.lineTo(-5.8, -13.2); c.lineTo(-1.4, -9.9); c.lineTo(1.8, -14.2); c.lineTo(4.2, -9.7); c.lineTo(8.8, -11.6); c.lineTo(8, -5.8);
      c.quadraticCurveTo(4.5, -4.4, -1.4, -3.4); c.quadraticCurveTo(-4.9, -2.6, -4.7, 3.6);
    } else if (s === 'quiff') {
      c.arc(0, 0, 9.9, PI * 0.84, PI * 1.45); c.bezierCurveTo(1.2, -15, 10.2, -14.2, 9.4, -7);
      c.quadraticCurveTo(5.4, -5.4, -1.4, -3.4); c.quadraticCurveTo(-4.9, -2.6, -4.7, 3.6);
    } else if (s === 'side') {
      c.arc(0, 0, 10.1, PI * 0.72, PI * 1.8); c.quadraticCurveTo(4, -0.4, -1.6, -2.2); c.quadraticCurveTo(-4.6, -0.4, -4.2, 6.6);
    } else if (s === 'bob') {
      c.arc(0, -0.4, 10.5, PI * 0.74, PI * 1.8); c.quadraticCurveTo(5, -2, -1.2, -2.6);
      c.quadraticCurveTo(-4.2, -1, -3.4, 7.4); c.quadraticCurveTo(-5, 10, -7.6, 8.4);
    } else {
      c.arc(0, 0, 9.9, PI * 0.84, PI * 1.8); fringe(c, L);
    }
    c.closePath(); fs(c, L.hair, 1.3);
    if (s === 'long') { c.fillStyle = L.hair; c.fillRect(-9.3, 0.6, 3.6, 6.6); }
    if (s === 'pigtails') {      // bobbles
      c.beginPath(); c.arc(-8.6, 0.6, 1.6, 0, TAU); fs(c, L.hat2 || K.coral, 1);
    }
  }
  function hat(c, L) {
    const col = L.hatCol || K.coral, c2 = L.hat2 || K.cream;
    switch (L.hat) {
      case 'cap':
        orr(c, 5, -5.1, 11.6, 2.8, 1.3, dk(col), 0.6);
        dome(c, -2.7, 9.9, col, 0.65);
        ocirc(c, 0.2, -12.5, 1.2, c2, 0.45);
        break;
      case 'beanie':
        dome(c, -3.4, 10, col, 0.65);
        orr(c, -10.4, -6.3, 20.8, 3.7, 1.6, c2, 0.6);
        ocirc(c, 0, -14.3, 2.4, c2, 0.55);
        break;
      case 'sunhat':
        oell(c, 0.8, -5.2, 15.4, 3.3, -0.05, col, 0.65);
        c.beginPath(); c.moveTo(-7.8, -5.6); c.bezierCurveTo(-8.4, -16.4, 8.8, -16.4, 8.2, -5.9); c.quadraticCurveTo(0.2, -3.9, -7.8, -5.6); c.closePath(); fs(c, col, 1.3);
        c.beginPath(); c.moveTo(-7.7, -7.8); c.quadraticCurveTo(0.2, -6, 8.1, -8); ink(c, 2.1, c2);
        break;
      case 'peaked':
        c.beginPath(); c.moveTo(-9.4, -4.2); c.lineTo(-10.8, -10.4); c.quadraticCurveTo(0, -16.6, 11.2, -10.6); c.lineTo(9.6, -4.2); c.closePath(); fs(c, col, 1.3);
        orr(c, -9.7, -6.5, 19.5, 3, 1, dk(col), 0.55);
        c.beginPath(); c.moveTo(4.4, -3.8); c.lineTo(14.8, -2.5); c.quadraticCurveTo(15.4, -0.4, 12.6, -0.7); c.lineTo(4.4, -1.6); c.closePath(); fs(c, K.night, 1.1);
        ocirc(c, 5.2, -9.8, 1.8, c2, 0.45);
        break;
      case 'hardhat':
        orr(c, -10.6, -5.4, 24.6, 2.9, 1.3, dk(col), 0.6);
        dome(c, -4.2, 10.1, col, 0.65);
        orr(c, -1.9, -15.3, 3.8, 11.1, 1.8, lt(col), 0.5);
        break;
      case 'phones':
        c.beginPath(); c.moveTo(-4.7, 0.2); c.bezierCurveTo(-6.6, -6.4, -3.8, -10.5, 1.9, -10.9); ostroke(c, 1.8, c2, 1);
        oell(c, -4.4, 2.1, 3, 3.6, 0.1, col, 0.6);
        c.beginPath(); c.arc(-4.4, 2.1, 1.2, 0, TAU); c.fillStyle = dk(col); c.fill();
        break;
      case 'visor':
        orr(c, 4, -5.9, 12, 2.6, 1.2, dk(col), 0.6);
        orr(c, -8.7, -7, 17.6, 3, 1.3, col, 0.6);
        break;
      case 'kerchief':
        c.beginPath(); c.moveTo(-9, -1.4); c.lineTo(-13, 1.6); c.lineTo(-12.4, -3.6); c.closePath(); fs(c, dk(col), 1.1);
        dome(c, -2.4, 9.9, col, 0.65);
        break;
      case 'beret':
        c.beginPath(); c.moveTo(-1.2, -12.8); c.lineTo(-0.4, -14.8); ink(c, 1.6);
        oell(c, -1.2, -8.4, 10.8, 4.7, -0.14, col, 0.65);
        break;
    }
  }
  // mouth: 0 by mood, 1 small open (chew), 2 big open (sing / cheer), 3 "o"
  function drawFace(c, L, mood, blink, mouth, shut, masked, fine) {
    const ex1 = 0.5, ex2 = 5.3, ey = 1.1;
    if (fine && mood >= 34 && !masked) {
      c.fillStyle = BLUSH; c.beginPath();
      c.ellipse(-1.3, 4, 1.6, 1, 0, 0, TAU); c.ellipse(7.2, 3.8, 1.2, 0.9, 0, 0, TAU); c.fill();
    }
    if (fine && L.glasses === 1 && !masked) {
      c.beginPath(); dot(c, ex1, ey, 2.4); dot(c, ex2, ey, 2.3); c.fillStyle = 'rgba(255,255,255,0.4)'; c.fill();
    }
    if (masked) {
      rr(c, -3.6, -1.5, 12.4, 5, 2); fs(c, K.night, 1);
      c.fillStyle = K.white; c.beginPath(); c.ellipse(ex1, ey, 1.5, 1.5, 0, 0, TAU); c.ellipse(ex2, ey, 1.4, 1.5, 0, 0, TAU); c.fill();
      c.fillStyle = INK; c.beginPath(); c.arc(ex1 + 0.4, ey, 0.75, 0, TAU); c.arc(ex2 + 0.4, ey, 0.75, 0, TAU); c.fill();
    } else if (shut) {
      c.beginPath(); c.arc(ex1, ey + 0.9, 1.4, PI * 1.15, PI * 1.85);
      c.moveTo(ex2 + 1.3 * Math.cos(PI * 1.15), ey + 0.9 + 1.3 * Math.sin(PI * 1.15)); c.arc(ex2, ey + 0.9, 1.3, PI * 1.15, PI * 1.85); ink(c, 1.1, FINK);
    } else if (blink) {
      c.beginPath(); c.moveTo(ex1 - 1.2, ey + 0.4); c.lineTo(ex1 + 1.2, ey + 0.4); c.moveTo(ex2 - 1.1, ey + 0.4); c.lineTo(ex2 + 1.1, ey + 0.4); ink(c, 1.1, FINK);
    } else {
      c.fillStyle = FINK; c.beginPath(); c.ellipse(ex1, ey, 1.25, 1.75, 0, 0, TAU); c.ellipse(ex2, ey, 1.15, 1.7, 0, 0, TAU); c.fill();
      if (fine) { c.fillStyle = K.white; c.beginPath(); c.arc(ex1 + 0.4, ey - 0.6, 0.45, 0, TAU); c.arc(ex2 + 0.4, ey - 0.6, 0.42, 0, TAU); c.fill(); }
    }
    if (mood < 34 && !masked && !shut) {       // brows: worried, or cross when really low
      c.beginPath();
      if (mood < 16) { c.moveTo(ex1 - 1.6, ey - 3.4); c.lineTo(ex1 + 1.3, ey - 2.3); c.moveTo(ex2 + 1.5, ey - 3.4); c.lineTo(ex2 - 1.2, ey - 2.3); }
      else { c.moveTo(ex1 - 1.5, ey - 2.4); c.lineTo(ex1 + 1.2, ey - 3.3); c.moveTo(ex2 + 1.4, ey - 2.4); c.lineTo(ex2 - 1.1, ey - 3.3); }
      ink(c, 1, FINK);
    }
    const g = fine || L.glasses === 2 ? L.glasses : 0;
    if (g === 1) {
      c.beginPath(); dot(c, ex1, ey, 2.4); dot(c, ex2, ey, 2.3);
      c.moveTo(ex1 + 2.4, ey - 0.3); c.lineTo(ex2 - 2.3, ey - 0.3); c.moveTo(ex1 - 2.4, ey - 0.4); c.lineTo(-4.8, ey - 1);
      ink(c, 0.9);
    } else if (g === 2 && !masked) {
      rr(c, ex1 - 2.5, ey - 1.9, 4.8, 3.7, 1.4); c.fillStyle = K.night; c.fill();
      rr(c, ex2 - 2.2, ey - 1.9, 4.5, 3.7, 1.4); c.fill();
      c.beginPath(); c.moveTo(ex1 + 2, ey - 0.9); c.lineTo(ex2 - 2, ey - 0.9); c.moveTo(ex1 - 2.4, ey - 0.8); c.lineTo(-4.8, ey - 1.2); ink(c, 1);
    } else if (g === 3) {
      c.beginPath(); c.arc(ex2, ey, 2.6, 0, TAU); c.fillStyle = 'rgba(255,255,255,0.35)'; c.fill(); ink(c, 1, '#b8860b');
      c.beginPath(); c.moveTo(ex2 + 1, ey + 2.4); c.quadraticCurveTo(ex2 + 2.4, ey + 6.4, ex2 - 0.6, ey + 8); ink(c, 0.7, '#b8860b');
    }
    let my = 4.9;
    if (L.fh === 1) {          // beard
      c.beginPath(); c.moveTo(-4.8, 1.8); c.quadraticCurveTo(-2.5, 4.3, 0.2, 3.5); c.quadraticCurveTo(2.9, 2.5, 5.6, 3.5); c.quadraticCurveTo(7.4, 4, 8.9, 2.3);
      c.arc(0, 0, 9.25, PI * 0.08, PI * 0.87); c.closePath(); fs(c, L.hair, 1.1);
      my = 5.9;
      c.beginPath(); c.ellipse(2.9, my, 2.3, 1.3, 0, 0, TAU); c.fillStyle = L.skin; c.fill();
    } else if (L.fh === 2) {   // moustache
      c.beginPath(); c.moveTo(0.2, 4.7); c.quadraticCurveTo(1.4, 2.5, 2.9, 3.5); c.quadraticCurveTo(4.4, 2.5, 5.8, 4.7);
      c.quadraticCurveTo(4.2, 5.1, 2.9, 4.5); c.quadraticCurveTo(1.6, 5.1, 0.2, 4.7); c.closePath(); fs(c, L.hair, 0.9);
      my = 6;
    }
    if (mouth === 1) { c.beginPath(); c.ellipse(2.9, my + 0.2, 1.5, 1.3, 0, 0, TAU); fs(c, '#8f2f3f', 0.9); }
    else if (mouth === 2) { c.beginPath(); c.moveTo(0.5, my - 0.9); c.quadraticCurveTo(2.9, my + 4.4, 5.3, my - 0.9); c.closePath(); fs(c, '#8f2f3f', 1); }
    else if (mouth === 3) { c.beginPath(); c.ellipse(2.9, my + 0.3, 1.2, 1.5, 0, 0, TAU); fs(c, '#8f2f3f', 0.9); }
    else if (mood >= 88) { c.beginPath(); c.moveTo(0.7, my - 0.8); c.quadraticCurveTo(2.9, my + 3.4, 5.1, my - 0.8); c.closePath(); fs(c, '#8f2f3f', 1); }
    else if (mood >= 66) { c.beginPath(); c.arc(2.9, my - 1.3, 2.4, PI * 0.16, PI * 0.84); ink(c, 1.15, FINK); }
    else if (mood >= 34) { c.beginPath(); c.moveTo(1.5, my + 0.2); c.lineTo(4.3, my + 0.2); ink(c, 1.15, FINK); }
    else { c.beginPath(); c.arc(2.9, my + 2.2, 2.3, PI * 1.2, PI * 1.8); ink(c, 1.15, FINK); }
  }

  // ---------- the person ----------
  const NOPOSE = {};
  function person(c, look, pose) {
    const L = (look && look.skin) ? look : fallbackLook(look);
    const p = pose || NOPOSE;
    if (L.kind === 'mascot') { mascot(c, L, p); return; }
    const B = BODY[L.kind] || BODY.adult;
    const t = p.t || 0, seed = L.seed || 0, ph = (p.phase || 0) * B.ps, SA = B.A;
    const sit = !!p.sit, moving = !!p.moving && !sit;
    let act = p.action || null, carry = p.carry || null;
    if (act === 'work' && !carry) carry = L.kind === 'janitor' ? 'broom' : L.kind === 'tech' ? 'wrench' : null;
    const mood = (p.mood === undefined || p.mood === null) ? 70 : p.mood;
    let nb = p.bags | 0; if (nb > 3) nb = 3; if (nb < 0) nb = 0;
    const sn = moving ? Math.sin(ph) : 0, cs = moving ? Math.cos(ph) : 0;
    const idle = Math.sin(t * 2.2 + seed);
    const build = L.build || 0;
    const tw = B.tw + build * 0.7, LW = B.lw + build * 0.3, AW = B.aw + build * 0.15, U = B.arm;
    const hr = B.hr, f = hr / 9;
    const legL = B.leg - 1.8, T = legL / 2;
    const skin = L.skin, topC = L.topCol || K.teal, botC = L.botCol || '#3d5a80', top = L.top;
    const BG = L.bags && L.bags.length > 2 ? L.bags : BAGS;

    // level of detail: drawn very small (zoomed far out), details under a pixel are not worth their draw calls
    let fine = true;
    if (c.getTransform) { const m = c.getTransform(); fine = m.a * m.a + m.b * m.b > LOD2; }

    c.save();
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (!sit) { c.fillStyle = SHADOW; c.beginPath(); c.ellipse(0.5, 0, 7.6, 1.9, 0, 0, TAU); c.fill(); }

    // seated shoppers park their bags on the floor (drawn before any body motion)
    if (sit && nb > 0) {
      if (nb > 1) floorBag(c, -9.5, BG[1]);
      if (nb > 2) floorBag(c, 16.5, BG[2]);
      floorBag(c, 11.2, BG[0]);
    }

    // whole-body motion from actions
    if (act === 'cheer') c.translate(0, -Math.abs(Math.sin(t * 6.5 + seed)) * 2.6);
    else if (act === 'sing') c.rotate(Math.sin(t * 3 + seed) * 0.05);

    const hipY = sit ? -(SEAT_H + 2.1) / B.sc : -(1.8 + legL * Math.cos(SA * sn));
    const shY = hipY - B.tor + (moving ? 0 : idle * 0.3);
    const lean = (B.lean || 0) + (moving ? 0.6 : 0);
    const hx = lean, hy = shY - hr + 2.6;
    const mx = hx + 2.9 * f, my = hy + 5 * f;             // mouth in body space
    const lx = lean * 0.7;

    // ---- decide what the hands do ----
    const sNx = -3.1 + lx, sNy = shY + 2.9, sFx = tw - 0.4 + lx, sFy = shY + 3.1;
    const reach = U * 2 - 0.35;
    const nearBusy = !!carry || (act && act !== 'style');
    let held = nearBusy ? null : (L.held || null);
    let nBag = 0, fBag = 0;
    if (!sit && nb > 0) {
      if (nearBusy || held) fBag = nb; else { nBag = nb === 2 ? 1 : nb === 3 ? 2 : 1; fBag = nb - nBag; }
    }
    let nTx, nTy, fTx, fTy, farLate = false, mouth = 0, shut = false, nItem = held;
    let tilt = (!moving && !act) ? Math.sin(t * 0.8 + seed) * 0.035 : 0;
    if (sit) { nTx = sNx + 6.4; nTy = hipY - 3.6; fTx = sFx + 4.4; fTy = hipY - 3.8; }
    else {
      const an = 0.05 - (nBag || held === 'case' ? 0.22 : 0.62) * sn, af = 0.1 + (fBag ? 0.22 : 0.62) * sn;
      nTx = sNx + reach * Math.sin(an); nTy = sNy + reach * Math.cos(an);
      fTx = sFx + reach * Math.sin(af); fTy = sFy + reach * Math.cos(af);
    }
    let caneTx = 0, caneTy = 0, brX0 = 0, brY0 = 0, brX1 = 0, brY1 = 0, wrA = 0.9;
    if (held === 'cane') {
      const lift = Math.max(0, -cs) * 1.5;
      nTx = sNx + 5.6 - 3.2 * sn; nTy = hipY - 2.4 - lift;
      caneTx = nTx + 1.8 - 1.4 * sn; caneTy = -0.5 - lift * 1.3;
    } else if (held === 'notepad') { nTx = sNx + 6.6; nTy = sNy + 5.4 + (moving ? sn * 0.5 : idle * 0.3); }

    if (carry === 'swag') { nTx = sNx + 1.9; nTy = sNy - 2.4; nItem = 'swag'; }
    else if (carry === 'broom') {
      nItem = 'broom';
      if (act === 'work') {
        const sw = Math.sin(t * 5 + seed);
        brX1 = 10 + 4.5 * sw; brY1 = -0.5; brX0 = -1 + 1.6 * sw + lx; brY0 = shY - 2;
        nTx = brX0 + (brX1 - brX0) * 0.52; nTy = brY0 + (brY1 - brY0) * 0.52;
        fTx = brX0 + (brX1 - brX0) * 0.2; fTy = brY0 + (brY1 - brY0) * 0.2; farLate = true;
      } else {
        nTx = sNx + 5.2 - 1.2 * sn; nTy = sNy + 7;
        brX0 = nTx - 1.6; brY0 = nTy - 15.5; brX1 = nTx + 2; brY1 = Math.min(-0.5, nTy + 12.5);
      }
    } else if (carry === 'wrench') {
      nItem = 'wrench';
      if (act === 'work') {
        const sw = Math.sin(t * 7 + seed);
        nTx = sNx + 8.6 + sw * 0.8; nTy = sNy + 3.6 + sw * 1.6; wrA = 0.5 + sw * 0.55;
        fTx = sFx + 6.5; fTy = sFy + 6.5 - sw * 0.6;
      } else wrA = 1.25 - sn * 0.3;
    } else if (act === 'eat') {
      const k = 0.5 + 0.5 * Math.sin(t * 4.2 + seed);
      nTx = lerp(sNx + 6.6, mx + 1.2, k); nTy = lerp(sNy + 6, my + 2, k); nItem = 'snack';
      mouth = k > 0.75 ? 2 : (Math.sin(t * 11 + seed) > 0 ? 1 : 0);
    } else if (act === 'drink') {
      const k = clamp(Math.sin(t * 1.8 + seed) * 2.4 + 0.3, 0, 1);
      nTx = lerp(sNx + 6.8, mx + 2.6, k); nTy = lerp(sNy + 6, my + 3.4, k); nItem = 'cup';
      if (k > 0.9) mouth = 3;
    } else if (act === 'browse') {
      const k = Math.sin(t * 2.3 + seed);
      nTx = sNx + 9; nTy = sNy - 1.6 + k * 2; tilt = -0.07 + k * 0.04;
    } else if (act === 'play') {
      nTx = sNx + 8.6; nTy = sNy + 5 + Math.sin(t * 13 + seed) * 0.9;
      fTx = sFx + 7.4; fTy = sFy + 4.6 + Math.cos(t * 11 + seed) * 0.9; farLate = true;
      tilt = 0.05;
    } else if (act === 'sing') {
      nTx = mx + 2.8; nTy = my + 3.6; nItem = 'mic';
      fTx = sFx + 7 + Math.sin(t * 3.2 + seed) * 2; fTy = sFy - 8.6 + Math.sin(t * 6.4 + seed); farLate = true;
      mouth = Math.sin(t * 7 + seed) > -0.3 ? 2 : 3; tilt = -0.1;
    } else if (act === 'style') { shut = true; }
    else if (act === 'watch') {
      const k = Math.max(0, Math.sin(t * 2.2 + seed));
      nTx = sNx + 7.4; nTy = sNy + 6.4; nItem = 'popcorn';
      fTx = lerp(sFx + 4.4, mx + 1.4, k); fTy = lerp(sFy + 7, my + 1.8, k); farLate = k > 0.05;
      mouth = k > 0.8 ? 1 : 0; tilt = -0.09;
    } else if (act === 'cheer') {
      const w = Math.sin(t * 9 + seed) * 2;
      nTx = sNx - 6 + w; nTy = sNy - 8.4; fTx = sFx + 6.6 - w; fTy = sFy - 8.4; farLate = true; mouth = 2;
    } else if (act === 'work') {
      nTx = sNx + 8 + Math.sin(t * 5 + seed) * 1.4; nTy = sNy + 5;
      fTx = sFx + 6.4 + Math.cos(t * 5 + seed) * 1.4; fTy = sFy + 5.4; farLate = true;
    }

    const sleeveC = top === 'vest' ? L.top2 : topC;
    const sl = L.sl === undefined ? 2 : L.sl;
    const legC = L.bot === 'pants' ? botC : (L.legCol || skin);

    // ---- backpack ----
    if (L.pack) {
      orr(c, -tw - 4.6 + lx, shY + 1, 7, 12, 2.8, L.pack, 0.65);
      if (fine) { rr(c, -tw - 4.6 + lx, shY + 7, 4.6, 4.6, 1.4); fs(c, dk(L.pack), 1); }
    }
    // ---- far arm + what it holds ----
    if (!farLate && act !== 'style' && (fine || moving || fBag > 0)) {
      armTo(c, sFx, sFy, fTx, fTy, U, AW, dk(sleeveC), dk(skin), sl === 1 ? 0 : sl);
      if (fBag > 0) { if (fBag > 2) bag(c, _hx - 3.4, _hy + 0.6, BG[2]); if (fBag > 1) bag(c, _hx + 3, _hy + 0.4, BG[fBag > 2 ? 0 : nBag ? 2 : 0]); bag(c, _hx, _hy, BG[1]); }
    }
    // ---- legs ----
    const hNx = -1.9, hFx = 2.3;
    if (sit) {
      const kx = T * 1.15, ay = Math.min(-1.8, hipY + legL * 0.72);
      const dangle = ay < -3 ? Math.sin(t * 3.6 + seed) * 1.4 : 0;      // feet that do not reach the floor swing a little
      limb(c, hFx, hipY, hFx + kx + 0.8, hipY - 0.6, hFx + kx + 1.6 - dangle, ay, LW, dk(legC)); shoeAt(c, hFx + kx + 1.6 - dangle, ay, 0, dk(L.shoe));
      limb(c, hNx, hipY, hNx + kx + 0.6, hipY - 0.3, hNx + kx + 1.2 + dangle, ay, LW, legC); shoeAt(c, hNx + kx + 1.2 + dangle, ay, 0, L.shoe);
    } else if (!moving) {
      standLeg(c, hFx, hipY, LW, dk(legC), dk(L.shoe));
      standLeg(c, hNx, hipY, LW, legC, L.shoe);
    } else {
      leg(c, hFx, hipY, -SA * sn, Math.max(0, -cs) * 1.15, T, LW, dk(legC), dk(L.shoe));
      leg(c, hNx, hipY, SA * sn, Math.max(0, cs) * 1.15, T, LW, legC, L.shoe);
    }
    // ---- shorts / skirt ----
    if (L.bot === 'shorts') {
      if (sit) orr(c, -tw + 0.3, hipY - 3.4, tw + hFx + T * 1.15 - 1.8, 6.8, 2.6, botC, 0.65); else orr(c, -tw + 0.3, hipY - 1.5, tw * 2 - 0.6, 6.6, 2.2, botC, 0.65);
    } else if (L.bot === 'skirt') {
      if (sit) rr(c, -tw + 0.3, hipY - 3.6, tw + hFx + T * 1.15 + 2.6, 7.6, 2.8);
      else { c.beginPath(); c.moveTo(-tw + 0.4, hipY - 2); c.lineTo(tw - 0.4, hipY - 2); c.lineTo(tw + 2, hipY + 6.4); c.lineTo(-tw - 2, hipY + 6.4); c.closePath(); }
      fs(c, botC, 1.3);
    } else if (top === 'trench' && sit) { rr(c, -tw + 0.3, hipY - 3.6, tw + hFx + T * 1.15 + 2.2, 7.6, 2.8); fs(c, topC, 1.3); }

    // ---- torso ----
    const ty0 = shY - 0.8, ty1 = hipY + 1.7;
    const tyb = top === 'trench' && !sit ? hipY + 8.6 : ty1, tfl = top === 'trench' && !sit ? 1.3 : 0;
    torsoPath(c, tw, ty0, tyb, lx, tfl, 0.65); c.fillStyle = INK; c.fill();
    torsoPath(c, tw, ty0, tyb, lx, tfl, -0.65); c.fillStyle = topC; c.fill();
    switch (top) {
      case 'tee':
        if (L.print === 1) { c.fillStyle = L.top2; c.fillRect(-tw + 0.7, shY + 5.2, tw * 2 - 1.4, 2.4); }
        else if (L.print === 3) { c.fillStyle = L.top2; c.fillRect(-tw + 0.7, shY + 4, tw * 2 - 1.4, 1.6); c.fillRect(-tw + 0.7, shY + 7.4, tw * 2 - 1.4, 1.6); }
        else if (L.print === 2) { c.beginPath(); c.arc(2.2 + lx, shY + 6.2, 2.1, 0, TAU); c.fillStyle = L.top2; c.fill(); }
        break;
      case 'pattern':
        c.fillStyle = L.top2; c.beginPath();
        dot(c, -2.8, shY + 4.4, 1.25); dot(c, 1.8, shY + 7.2, 1.25); dot(c, -2.4, shY + 10.2, 1.15); dot(c, 4.3, shY + 3.4, 1); dot(c, 4.2, shY + 11, 1); c.fill();
        break;
      case 'hoodie':
        if (!fine) break;
        rr(c, -0.6, hipY - 4.6, tw - 0.2, 3.6, 1.4); ink(c, 0.9, dk(topC));
        c.beginPath(); c.moveTo(1.8 + lx, shY + 1.4); c.lineTo(1.6 + lx, shY + 4.4); c.moveTo(4 + lx, shY + 1.4); c.lineTo(4.2 + lx, shY + 4.4); ink(c, 0.9, L.top2);
        break;
      case 'jacket': case 'cardigan':
        c.beginPath(); c.moveTo(0.6 + lx, ty0 + 0.6); c.lineTo(tw - 1.6 + lx, ty0 + 0.6); c.lineTo(tw - 2.2, ty1 - 0.6); c.lineTo(1.6, ty1 - 0.6); c.closePath(); fs(c, L.top2, 1);
        if (fine && top === 'cardigan') { c.fillStyle = INK; c.beginPath(); c.arc(1.2, shY + 6, 0.6, 0, TAU); c.arc(1.5, shY + 9.6, 0.6, 0, TAU); c.fill(); }
        break;
      case 'suit':
        c.beginPath(); c.moveTo(0.4 + lx, ty0 + 0.6); c.lineTo(tw - 0.8 + lx, ty0 + 0.6); c.lineTo(3.3 + lx * 0.5, shY + 7.4); c.closePath(); fs(c, L.top2, 1);
        c.beginPath(); c.moveTo(3.2 + lx, shY + 0.6); c.lineTo(4.2 + lx * 0.6, shY + 6.4); c.lineTo(3.3 + lx * 0.5, shY + 8.2); c.lineTo(2.4 + lx * 0.6, shY + 6.4); c.closePath(); c.fillStyle = L.hat2 || K.red; c.fill();
        if (fine) { c.beginPath(); c.moveTo(3.3, shY + 8.4); c.lineTo(2.9, ty1 - 0.4); ink(c, 0.8); }
        break;
      case 'overalls':
        c.beginPath(); c.moveTo(-tw, shY + 6.4); c.lineTo(-2.9, shY + 6.4); c.lineTo(-2.9, shY + 1.8); c.lineTo(4.9, shY + 1.8); c.lineTo(4.9, shY + 6.4); c.lineTo(tw, shY + 6.4);
        c.lineTo(tw, ty1 - 3); c.quadraticCurveTo(tw, ty1, tw - 3, ty1); c.lineTo(-tw + 3, ty1); c.quadraticCurveTo(-tw, ty1, -tw, ty1 - 3); c.closePath(); fs(c, botC, 1.2);
        if (!fine) break;
        c.fillStyle = K.yellow; c.beginPath(); c.arc(-1.7, shY + 3.2, 0.8, 0, TAU); c.arc(3.7, shY + 3.2, 0.8, 0, TAU); c.fill();
        rr(c, -0.6, shY + 7.6, 3.4, 2.8, 0.8); ink(c, 0.8, dk(botC));
        break;
      case 'uniform':
        c.fillStyle = K.night; c.fillRect(-tw + 0.7, hipY - 2.6, tw * 2 - 1.4, 2.1);
        c.fillStyle = L.top2 || K.yellow; c.fillRect(2, hipY - 2.9, 2.2, 2.7);
        if (!fine) break;
        c.beginPath(); c.moveTo(1.6 + lx, shY + 3.2); c.lineTo(4.8 + lx, shY + 3.2); c.lineTo(4.8 + lx, shY + 5.4); c.lineTo(3.2 + lx, shY + 7); c.lineTo(1.6 + lx, shY + 5.4); c.closePath(); fs(c, L.top2 || K.yellow, 0.9);
        c.beginPath(); c.moveTo(-tw + 1.2, shY + 1.2); c.lineTo(-tw + 4.4, shY + 0.4); ink(c, 1.6, L.top2 || K.yellow);
        break;
      case 'vest':
        c.fillStyle = '#fff59d'; c.fillRect(-tw + 0.7, shY + 4.6, tw * 2 - 1.4, 1.8); c.fillRect(-tw + 0.7, hipY - 4.2, tw * 2 - 1.4, 1.8);
        if (fine) { c.beginPath(); c.moveTo(2.6 + lx, ty0 + 0.6); c.lineTo(2.4, ty1 - 0.6); ink(c, 0.9); }
        break;
      case 'apron':
        if (fine) { c.beginPath(); c.moveTo(-1.2 + lx, ty0 + 0.4); c.lineTo(-tw + 2.6, shY + 5); c.moveTo(3.8 + lx, ty0 + 0.4); c.lineTo(tw - 1.2, shY + 5); ink(c, 1.3, dk(L.top2)); }
        c.beginPath(); c.moveTo(-tw + 1.6, shY + 4.8); c.lineTo(tw - 0.4, shY + 4.8); c.lineTo(tw + 0.3, sit ? ty1 : hipY + 5.6); c.lineTo(-tw + 1.2, sit ? ty1 : hipY + 5.6); c.closePath(); fs(c, L.top2, 1.2);
        if (fine) { rr(c, 0, hipY - 3, 4, 3.2, 0.9); ink(c, 0.8, dk(L.top2)); }
        break;
      case 'trench':
        c.fillStyle = dk(topC); c.fillRect(-tw + 0.7, hipY - 2.6, tw * 2 - 1.4, 2);
        c.fillStyle = K.yellow; c.fillRect(1.9, hipY - 2.9, 2, 2.6);
        if (!fine) break;
        c.beginPath(); c.moveTo(3 + lx, ty0 + 1); c.lineTo(2.6, (sit ? ty1 : hipY + 8.6) - 0.6); ink(c, 0.8);
        c.fillStyle = INK; c.beginPath(); dot(c, 0.9, shY + 6, 0.65); dot(c, 4.9, shY + 6, 0.65); dot(c, 0.9, shY + 9, 0.65); dot(c, 4.9, shY + 9, 0.65); c.fill();
        break;
      case 'dress':
        c.beginPath(); c.moveTo(-tw + 0.8, hipY - 2.2); c.lineTo(tw - 0.8, hipY - 2.2); ink(c, 1.5, L.top2);
        break;
    }
    if (L.pack && fine) { c.beginPath(); c.moveTo(-1.6 + lx, ty0 + 0.4); c.quadraticCurveTo(-0.4, shY + 6, -tw + 1, shY + 9.6); ink(c, 1.8, dk(L.pack)); }
    if (L.cam && act !== 'style') {
      if (fine) { c.beginPath(); c.moveTo(-0.6 + lx, ty0 + 0.6); c.lineTo(3.2, shY + 6.6); c.moveTo(5 + lx, ty0 + 0.6); c.lineTo(5, shY + 6.6); ink(c, 0.9); }
      orr(c, 0.8, shY + 6, 6.8, 4.8, 1.2, '#59607a', 0.55);
      c.beginPath(); c.arc(4.4, shY + 8.4, 1.6, 0, TAU); fs(c, K.glass, 0.8);
    }
    if (act === 'style') {     // salon cape
      c.beginPath(); c.moveTo(-3.6 + lx, ty0 + 0.4); c.lineTo(4.8 + lx, ty0 + 0.4); c.lineTo(tw + 4.2, ty1 + 1.2); c.lineTo(-tw - 2.6, ty1 + 1.2); c.closePath(); fs(c, '#fff0f5', 1.3);
      c.beginPath(); c.moveTo(-1, shY + 4); c.lineTo(-3.2, ty1 + 0.6); c.moveTo(3.6, shY + 4); c.lineTo(5.4, ty1 + 0.6); ink(c, 0.8, '#f3bfd0');
    }

    // ---- head ----
    const blink = ((t + seed * 0.37) % 3.6) < 0.13;
    const sw = moving ? sn * 1.2 : idle * 0.3;
    c.save();
    c.translate(hx, hy); if (tilt) c.rotate(tilt); c.scale(f, f);
    if (top === 'hoodie') oell(c, -6.2, 8.2, 5.4, 3.7, 0.5, topC, 0.65);
    else if (top === 'trench') {
      c.beginPath(); c.moveTo(-8.8, 11); c.lineTo(-7.4, 5.2); c.lineTo(-1.4, 9.8); c.closePath(); fs(c, dk(topC), 1.2);
      rr(c, -3.4, 7.2, 9.6, 3.4, 1.6); fs(c, L.top2, 1.1);
    }
    hairBack(c, L, sw);
    c.beginPath(); c.ellipse(0, 0, 9.85, 9.55, 0, 0, TAU); c.fillStyle = INK; c.fill();
    c.beginPath(); c.ellipse(0, 0, 8.55, 8.25, 0, 0, TAU); c.fillStyle = skin; c.fill();
    const s = L.hs;
    if (fine && (s === 'bald' || s === 'mohawk')) ocirc(c, -5, 1.8, 2, skin, 0.55);
    drawFace(c, L, mood, blink, mouth, shut, carry === 'swag', fine);
    hairFront(c, L);
    if (fine) {                 // ears that sit on the hair, and a little shine
      if (s === 'balding') ocirc(c, -3.4, 2, 2, skin, 0.55);
      else {
        if (s === 'crop' || s === 'bun' || s === 'pony') ocirc(c, -4.9, 2.6, 1.9, skin, 0.55);
        if (s !== 'bald' && s !== 'mohawk' && (!L.hat || L.hat === 'phones' || L.hat === 'visor')) {
          c.beginPath(); c.arc(0, 0, 7.4, PI * 1.3, PI * 1.52); ink(c, 1.5, lt(L.hair));
        }
      }
    }
    if (L.hat) hat(c, L);
    c.restore();

    // ---- loot sack ----
    if (nItem === 'swag') sack(c, sNx + 1.4, sNy - 3 + (moving ? Math.abs(cs) * 0.8 : 0));
    // ---- far arm in front (raised / reaching actions) ----
    if (farLate) armTo(c, sFx, sFy, fTx, fTy, U, AW, dk(sleeveC), dk(skin), sl);
    // ---- near arm + what it holds ----
    if (act !== 'style') {
      if (nItem === 'broom') broom(c, brX0, brY0, brX1, brY1);
      armTo(c, sNx, sNy, nTx, nTy, U, AW, sleeveC, skin, sl);
      const hx2 = _hx, hy2 = _hy;
      switch (nItem) {
        case 'cane': cane(c, hx2, hy2, caneTx, caneTy); c.beginPath(); c.arc(hx2, hy2, AW * 0.56, 0, TAU); fs(c, skin, 1.1); break;
        case 'case': briefcase(c, hx2, hy2, '#7a5236'); break;
        case 'notepad': notepad(c, hx2, hy2); break;
        case 'snack': snack(c, hx2 + 0.6, hy2 - 1.6); break;
        case 'cup': cup(c, hx2 + 0.8, hy2 - 0.6); break;
        case 'mic': mic(c, hx2, hy2); break;
        case 'popcorn': popcorn(c, hx2 + 0.4, hy2 - 1); break;
        case 'wrench': wrench(c, hx2, hy2, wrA); break;
      }
      if (nBag > 0) { if (nBag > 1) bag(c, hx2 + 3.2, hy2 + 0.5, BG[2]); bag(c, hx2, hy2, BG[0]); }
      if (nItem === 'broom' || nItem === 'wrench') { c.beginPath(); c.arc(hx2, hy2, AW * 0.56, 0, TAU); fs(c, skin, 1.1); }
    }
    c.restore();
  }

  // ---------- the mascot: a gumdrop-shaped bag creature with handle "ears", a price tag and a front pocket ----------
  function mascot(c, L, p) {
    const t = p.t || 0, seed = L.seed || 0, ph = (p.phase || 0) * 1.5;
    const moving = !!p.moving, cheer = p.action === 'cheer';
    const sn = moving ? Math.sin(ph) : 0, cs = moving ? Math.cos(ph) : 0;
    const idle = Math.sin(t * 2.4 + seed);
    const mood = (p.mood === undefined || p.mood === null) ? 90 : p.mood;
    const col = L.topCol || K.teal, colD = dk(col), belly = L.top2 || K.cream, feet = L.botCol || K.coral, loop = L.hatCol || K.yellow;
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.fillStyle = SHADOW; c.beginPath(); c.ellipse(0.5, 0, 15.5, 2.6, 0, 0, TAU); c.fill();
    const hop = cheer ? -Math.abs(Math.sin(t * 6 + seed)) * 3.6 : 0;
    // feet
    c.beginPath(); c.ellipse(6.5 - 4.6 * sn, hop - Math.max(0, -cs) * 2.6, 6.2, 4.6, 0, PI, TAU); c.closePath(); fs(c, dk(feet), 1.4);
    c.beginPath(); c.ellipse(-4.5 + 4.6 * sn, hop - Math.max(0, cs) * 2.6, 6.6, 4.8, 0, PI, TAU); c.closePath(); fs(c, feet, 1.4);
    // the body waddles around the feet
    c.translate(0, hop + (moving ? -Math.abs(sn) * 1.1 : idle * 0.5));
    c.rotate(moving ? sn * 0.07 : cheer ? Math.sin(t * 6 + seed) * 0.06 : idle * 0.012);
    // handle ears (behind the body)
    c.beginPath(); c.moveTo(3.2, -40.5); c.bezierCurveTo(2.2, -52, 13.6, -51, 10.2, -37); ostroke(c, 2.7, dk(loop), 1.25);
    c.beginPath(); c.moveTo(-9.4, -36.6); c.bezierCurveTo(-12.4, -51, -1.4, -52.2, -2.4, -40.4); ostroke(c, 2.7, loop, 1.25);
    // far arm
    const wv = cheer ? Math.sin(t * 9 + seed) * 2.2 : 0;
    c.beginPath(); c.moveTo(13.6, -21);
    if (cheer) c.lineTo(20.5 - wv, -34.5); else c.lineTo(19.4 + sn * 2.6, -13.5 + idle * 0.4);
    ostroke(c, 5.6, colD, 1.3);
    // body
    c.beginPath(); c.moveTo(0, -42.6);
    c.bezierCurveTo(8.6, -42.6, 13, -40, 14.2, -32); c.bezierCurveTo(15.4, -24.5, 17.8, -15, 17, -10);
    c.bezierCurveTo(16.2, -4.6, 9.6, -3, 0, -3); c.bezierCurveTo(-9.6, -3, -16.2, -4.6, -17, -10);
    c.bezierCurveTo(-17.8, -15, -15.4, -24.5, -14.2, -32); c.bezierCurveTo(-13, -40, -8.6, -42.6, 0, -42.6);
    c.closePath(); fs(c, col, 1.5);
    c.beginPath(); c.moveTo(-10.4, -36.6); c.quadraticCurveTo(0.4, -39.8, 11, -36.9); ink(c, 1, colD);          // bag rim
    c.strokeStyle = 'rgba(255,255,255,0.45)'; c.lineWidth = 2; c.beginPath(); c.moveTo(-12.6, -27); c.quadraticCurveTo(-11.8, -32.4, -9.4, -34.4); c.stroke();
    // pocket with a heart
    c.beginPath(); c.moveTo(-3.6, -18.6); c.lineTo(13.2, -18.6); c.lineTo(12.8, -11.6); c.quadraticCurveTo(12.6, -7.2, 8, -7.2);
    c.lineTo(1.4, -7.2); c.quadraticCurveTo(-3.2, -7.2, -3.4, -11.6); c.closePath(); fs(c, belly, 1.2);
    c.beginPath(); c.moveTo(4.8, -10); c.bezierCurveTo(0.8, -12.6, 2.4, -16.2, 4.8, -14.2); c.bezierCurveTo(7.2, -16.2, 8.8, -12.6, 4.8, -10); c.closePath();
    c.fillStyle = feet; c.fill();
    // face
    const blink = ((t + seed * 0.37) % 3.4) < 0.14;
    c.fillStyle = cheek(col); c.beginPath(); c.ellipse(-3.6, -24.4, 2.5, 1.6, 0, 0, TAU); c.ellipse(13.4, -24.2, 1.6, 1.5, 0, 0, TAU); c.fill();
    if (blink) { c.beginPath(); c.moveTo(-1.8, -29.2); c.lineTo(3.8, -29.2); c.moveTo(7.6, -29.2); c.lineTo(12.4, -29.2); ink(c, 1.4); }
    else {
      c.beginPath(); c.ellipse(1, -29.6, 3.3, 4.1, 0, 0, TAU); fs(c, K.white, 1.2);
      c.beginPath(); c.ellipse(9.9, -29.4, 2.9, 3.9, 0, 0, TAU); fs(c, K.white, 1.2);
      c.fillStyle = INK; c.beginPath(); c.arc(2, -29.2, 1.9, 0, TAU); c.arc(10.7, -29, 1.8, 0, TAU); c.fill();
      c.fillStyle = K.white; c.beginPath(); c.arc(2.7, -30, 0.7, 0, TAU); c.arc(11.4, -29.8, 0.65, 0, TAU); c.fill();
    }
    if (cheer || mood >= 80) { c.beginPath(); c.moveTo(1.6, -24.4); c.quadraticCurveTo(5.8, -18, 10, -24.4); c.closePath(); fs(c, '#8f2f3f', 1.2); }
    else if (mood >= 40) { c.beginPath(); c.arc(5.8, -26, 4.4, PI * 0.14, PI * 0.86); ink(c, 1.4); }
    else { c.beginPath(); c.moveTo(3.4, -22.8); c.lineTo(8.4, -22.8); ink(c, 1.4); }
    // price tag hanging from the near handle
    c.beginPath(); c.moveTo(-10, -45.2); c.lineTo(-13.4, -40.4); ink(c, 0.9);
    c.beginPath(); c.moveTo(-13.2, -41.6); c.lineTo(-10.4, -38.8); c.lineTo(-13.6, -34); c.lineTo(-17.6, -37.4); c.closePath(); fs(c, K.white, 1.1);
    c.beginPath(); c.arc(-14.6, -37, 1.15, 0, TAU); c.fillStyle = feet; c.fill();
    // near arm
    c.beginPath(); c.moveTo(-11.4, -21.6);
    if (cheer) c.lineTo(-18.4 + wv, -35); else c.lineTo(-15.6 - sn * 2.6, -12.8 + idle * 0.4);
    ostroke(c, 5.8, col, 1.3);
    c.restore();
  }

  // ============================================================
  // THOUGHT BUBBLE, LITTER
  // ============================================================
  function bubble(c, x, y, iconName, alpha) {
    const a = alpha === undefined || alpha === null ? 1 : clamp(alpha, 0, 1);
    if (a <= 0.01) return;
    const k = 0.8 + 0.2 * a;
    c.save();
    c.globalAlpha *= a;
    c.translate(x, y); c.scale(k, k);
    c.lineJoin = 'round'; c.lineCap = 'round';
    c.fillStyle = 'rgba(59,47,69,0.18)';
    rr(c, -13.4, -34.4, 27.6, 25.4, 10.5); c.fill();
    c.beginPath(); c.arc(0.6, -2.2, 1.5, 0, TAU); fs(c, K.white, 1.2);
    c.beginPath(); c.arc(2.4, -6.6, 2.3, 0, TAU); fs(c, K.white, 1.2);
    rr(c, -13.8, -35.6, 27.6, 25.4, 10.5); fs(c, K.white, 1.4);
    icon(c, iconName, 0, -22.9, 16);
    c.restore();
  }

  function litter(c, kind) {
    c.save(); c.lineJoin = 'round'; c.lineCap = 'round'; c.scale(1.15, 1.15);
    switch ((kind | 0) & 3) {
      case 0:   // crumpled paper
        c.beginPath(); c.moveTo(-3.4, -1); c.quadraticCurveTo(-5, -2.8, -3.8, -4.6); c.lineTo(-1.6, -6.8); c.quadraticCurveTo(0.4, -7.8, 1.8, -6.8); c.lineTo(3.9, -5); c.quadraticCurveTo(5, -3.2, 3.8, -1.6); c.lineTo(2, 0); c.lineTo(-1.6, 0); c.closePath();
        fs(c, '#f6f2ea', 1.1);
        c.beginPath(); c.moveTo(-1.6, -6.8); c.lineTo(0.2, -3.6); c.lineTo(4.1, -2); c.moveTo(-4, -4.4); c.lineTo(0.2, -3.6); c.lineTo(-1.6, 0); ink(c, 0.7, INK_SOFT);
        break;
      case 1:   // drink can on its side
        rr(c, -5.2, -5.4, 9.6, 5.4, 1.3); fs(c, K.red, 1.1);
        c.fillStyle = K.white; c.fillRect(-2.6, -4.8, 2.2, 4.2);
        c.beginPath(); c.ellipse(4.5, -2.7, 1.3, 2.7, 0, 0, TAU); fs(c, K.silver, 1);
        break;
      case 2:   // banana peel
        c.beginPath(); c.moveTo(0, -6); c.quadraticCurveTo(-1.3, -5.2, -1.7, -4.2); c.quadraticCurveTo(-4.8, -3.8, -7.2, -0.2);
        c.quadraticCurveTo(-3.6, -0.2, -1.7, -1.7); c.quadraticCurveTo(-1.2, 0, 0.4, 0); c.quadraticCurveTo(1.5, -0.4, 1.6, -1.8);
        c.quadraticCurveTo(3.9, -0.2, 7.2, -0.3); c.quadraticCurveTo(4.7, -4, 1.7, -4.3); c.quadraticCurveTo(1.3, -5.2, 0, -6); c.closePath();
        fs(c, K.yellow, 1.1);
        c.beginPath(); c.arc(0, -6, 0.9, 0, TAU); c.fillStyle = K.brown; c.fill();
        break;
      default:  // tipped cup and a spill
        c.fillStyle = 'rgba(168,105,10,0.5)'; c.beginPath(); c.ellipse(3.4, -0.7, 5.2, 1.3, 0, 0, TAU); c.fill();
        c.beginPath(); c.moveTo(-6, -4.4); c.lineTo(0.8, -5.8); c.lineTo(0.8, -0.2); c.lineTo(-6, -1.4); c.closePath(); fs(c, K.white, 1.1);
        c.fillStyle = K.coral; c.beginPath(); c.moveTo(-3.6, -4.9); c.lineTo(-1.4, -5.4); c.lineTo(-1.4, -0.6); c.lineTo(-3.6, -1); c.closePath(); c.fill();
        c.beginPath(); c.ellipse(0.9, -3, 0.9, 2.8, 0, 0, TAU); fs(c, K.silver, 1);
        c.beginPath(); c.moveTo(1.2, -3.2); c.lineTo(5.4, -4.6); ink(c, 1.1, K.red);
    }
    c.restore();
  }

  // ============================================================
  // VEHICLES — side view, facing +x, wheels' bottom centre at (0,0)
  // ============================================================
  const CAR_COLS = ['#e84855', '#ff8c42', '#ffd23f', '#5cc46b', '#2ec4b6', '#3d8bd9', '#5b6ee1', '#9d4edd', '#ff7eb6', '#f4f1ea', '#8d99ae', '#4a4e69'];
  // body / glass outlines per car type; wheels at xr / xf, body from x0 to x1, driver head at (dx, dy),
  // p: pillar x positions, seam: door seam x, mx: wing mirror x
  const CARS = {
    sedan: {
      body: 'M-41 -9 L-41 -17 Q-41 -21 -37 -21.5 L-27 -22.5 L-19.4 -32.4 Q-18.2 -34 -15.4 -34 L6 -34 Q9 -34 11 -32 L20 -22.5 L36 -20.5 Q42 -19.5 42 -14 L42 -9 Q42 -5.5 38 -5.5 L-37 -5.5 Q-41 -5.5 -41 -9 Z',
      glass: 'M-24.4 -23 L-17.6 -31.6 L7.4 -31.6 L16.4 -23 Z', p: [-4.4], xr: -26, xf: 27, dx: 5, dy: -26.6, seam: -4.4, x0: -41, x1: 42, mx: 18,
    },
    hatch: {
      body: 'M-40 -9 L-40 -19 Q-40 -22 -38.2 -24 L-31.2 -32.5 Q-30 -34 -27 -34 L6 -34 Q9 -34 11 -32 L20.4 -22.5 L36 -20.5 Q42 -19.5 42 -14 L42 -9 Q42 -5.5 38 -5.5 L-36 -5.5 Q-40 -5.5 -40 -9 Z',
      glass: 'M-35.4 -23.4 L-28.8 -31.6 L7.4 -31.6 L16.6 -23 L-35.2 -23 Z', p: [-12], xr: -25, xf: 27, dx: 5, dy: -26.6, seam: -12, x0: -40, x1: 42, mx: 18,
    },
    wagon: {
      body: 'M-41 -9 L-41 -22 L-38.6 -32 Q-38 -34 -35 -34 L5 -34 Q8 -34 10 -32 L19.6 -22.5 L36 -20.5 Q42 -19.5 42 -14 L42 -9 Q42 -5.5 38 -5.5 L-37 -5.5 Q-41 -5.5 -41 -9 Z',
      glass: 'M-38 -23 L-36 -31.6 L6.6 -31.6 L16 -23 Z', p: [-22, -5.4], xr: -26, xf: 27, dx: 4.6, dy: -26.6, seam: -5.4, x0: -41, x1: 42, mx: 18, rack: true,
    },
    van: {
      body: 'M-41 -9 L-41 -35 Q-41 -39 -37 -39 L22 -39 Q26 -39 28.4 -36 L37 -25 Q42 -23 42 -17 L42 -9 Q42 -5.5 38 -5.5 L-37 -5.5 Q-41 -5.5 -41 -9 Z',
      glass: 'M14 -36 L22.4 -36 Q24.4 -36 26 -34 L33.4 -24.6 L14 -24.6 Z', p: [], xr: -26, xf: 27, dx: 21.4, dy: -29.4, seam: 12, x0: -41, x1: 42, mx: 33, van: true,
    },
    pickup: {
      body: 'M-41 -9 L-41 -22 Q-41 -23.6 -39.4 -23.6 L-8 -23.6 L-8 -31 Q-8 -34 -5 -34 L10 -34 Q13 -34 15 -32 L22 -22.5 L36 -20.5 Q42 -19.5 42 -14 L42 -9 Q42 -5.5 38 -5.5 L-37 -5.5 Q-41 -5.5 -41 -9 Z',
      glass: 'M-5.2 -23.6 L-5.2 -31.6 L11 -31.6 L18.6 -23.6 Z', p: [], xr: -26, xf: 27, dx: 6.4, dy: -27, seam: -8, x0: -41, x1: 42, mx: 20, bed: true,
    },
    bug: {
      body: 'M-39 -9 L-39 -15 Q-39 -20 -34 -21.6 Q-28 -35 -8 -35 Q10 -35 18.4 -23.6 L32 -21 Q40 -19.6 40 -14 L40 -9 Q40 -5.5 36 -5.5 L-35 -5.5 Q-39 -5.5 -39 -9 Z',
      glass: 'M-27.4 -23 Q-22 -32.6 -8 -32.6 Q7 -32.6 14.4 -23 Z', p: [-7], xr: -24, xf: 25, dx: 3, dy: -26.8, seam: -7, x0: -39, x1: 40, mx: 15.6,
    },
  };
  function makeCar() {
    return {
      type: wpick([['sedan', 3], ['hatch', 3], ['wagon', 2], ['van', 2], ['pickup', 2], ['bug', 3]]),
      col: pick(CAR_COLS), acc: pick(['#ff6b6b', '#ffd23f', '#2ec4b6', '#5b6ee1', '#ff8c42']), skin: pick(SKINS), hair: pick(HAIRS), seed: randInt(0, 999), stripe: chance(0.25),
    };
  }
  function miniHead(c, x, y, r, skin, hair) {     // tiny version of the people's heads, for windows
    const k = r / 9;
    c.save(); c.translate(x, y); c.scale(k, k);
    c.beginPath(); c.arc(0, 0, 9, 0, TAU); fs(c, skin, 1 / k);
    c.fillStyle = INK; c.beginPath(); c.ellipse(1, 1.4, 1.5, 2, 0, 0, TAU); c.ellipse(5.8, 1.4, 1.4, 1.9, 0, 0, TAU); c.fill();
    if (hair) {
      c.beginPath(); c.arc(0, 0, 9.9, PI * 0.84, PI * 1.8); c.quadraticCurveTo(4.5, -4.6, -1.4, -3.4); c.quadraticCurveTo(-4.9, -2.6, -4.7, 3.6); c.closePath();
      fs(c, hair, 1 / k);
    }
    c.restore();
  }
  function wheel(c, x, r, rot) {
    c.beginPath(); c.arc(x, -r, r, 0, TAU); fs(c, '#3a3340', 1.4);
    c.beginPath(); c.arc(x, -r, r * 0.52, 0, TAU); fs(c, K.silver, 1);
    const co = Math.cos(rot) * r * 0.5, si = Math.sin(rot) * r * 0.5;
    c.beginPath(); c.moveTo(x - co, -r - si); c.lineTo(x + co, -r + si); c.moveTo(x + si, -r - co); c.lineTo(x - si, -r + co); ink(c, 1, K.slate);
    c.beginPath(); c.arc(x, -r, r * 0.16, 0, TAU); c.fillStyle = INK; c.fill();
  }
  function car(c, look, t) {
    const L = look && CARS[look.type] ? look : (car._fb || (car._fb = makeCar()));
    const D = CARS[L.type], col = L.col, seed = L.seed || 0;
    t = t || 0;
    c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
    c.fillStyle = SHADOW; c.beginPath(); c.ellipse(0, 0.4, 44, 2.6, 0, 0, TAU); c.fill();
    const rot = t * 9 + seed;
    c.translate(0, Math.sin(t * 8 + seed) * 0.35);
    if (D.bed) {   // cargo in the pickup bed
      rr(c, -33, -30, 10, 8, 1); fs(c, '#d8b98a', 1.1);
      rr(c, -21.6, -28, 9, 6, 1); fs(c, '#c9a66b', 1.1);
    }
    if (D.rack) { c.beginPath(); c.moveTo(-30, -34); c.lineTo(-30, -36.6); c.moveTo(-2, -34); c.lineTo(-2, -36.6); c.moveTo(-33, -36.8); c.lineTo(1, -36.8); ink(c, 1.4); }
    const body = P(D.body);
    c.fillStyle = col; c.fill(body);
    c.fillStyle = dk(col); c.fillRect(-36, -10.2, 73, 4.7);                   // sill
    if (D.van) { c.fillStyle = L.acc || lt(col); c.fillRect(-40, -24.4, 52, 4.4); c.beginPath(); c.arc(-14, -30.4, 3.4, 0, TAU); c.fill(); }
    else if (L.stripe) { c.fillStyle = lt(col); c.fillRect(-35, -16.6, 70, 2.2); }
    c.strokeStyle = lt(col); c.lineWidth = 1.2; c.beginPath();
    if (D.van) { c.moveTo(-36, -36.4); c.lineTo(20, -36.4); } else { c.moveTo(-34, -19.6); c.lineTo(33, -18.4); }
    c.stroke();
    c.strokeStyle = INK; c.lineWidth = 1.5; c.stroke(body);
    // glass + driver
    const glass = P(D.glass);
    c.fillStyle = K.glass; c.fill(glass);
    miniHead(c, D.dx, D.dy + 0.2, 3.9, L.skin || '#f2bd92', L.hair || '#5c3a24');
    c.strokeStyle = 'rgba(255,255,255,0.6)'; c.lineWidth = 1.2; c.beginPath(); c.moveTo(D.dx + 5.6, D.dy - 3.6); c.lineTo(D.dx + 8.4, D.dy - 0.6); c.stroke();
    c.strokeStyle = INK; c.lineWidth = 1.2; c.stroke(glass);
    for (let i = 0; i < D.p.length; i++) { c.fillStyle = col; c.fillRect(D.p[i] - 1.2, -31.4, 2.4, 8.2); c.beginPath(); c.moveTo(D.p[i] - 1.2, -31.4); c.lineTo(D.p[i] - 1.2, -23.2); c.moveTo(D.p[i] + 1.2, -31.4); c.lineTo(D.p[i] + 1.2, -23.2); ink(c, 0.9); }
    // door seam + handle
    c.beginPath(); c.moveTo(D.seam, D.van ? -36 : -22.6); c.lineTo(D.seam, -10.4); ink(c, 0.9, dk(col));
    c.fillStyle = INK; c.fillRect(D.seam + 2.4, -19, 3.4, 1.3);
    // lights, bumpers, mirror
    const x1 = D.x1, x0 = D.x0;                                              // front and rear end of the body
    rr(c, x1 - 5.4, -10.8, 6.6, 4.4, 1.8); fs(c, K.steel, 1.1);                // bumpers
    rr(c, x0 - 1.2, -10.8, 6.6, 4.4, 1.8); fs(c, K.steel, 1.1);
    c.beginPath(); c.ellipse(x1 - 2.4, D.van ? -18 : -15.6, 1.9, 2.7, 0, 0, TAU); fs(c, '#fff3b0', 1);   // headlight
    rr(c, x0 - 0.6, D.van ? -22 : -18.4, 2.4, 4.6, 1); fs(c, K.red, 1);        // tail light
    c.beginPath(); c.ellipse(D.mx, D.van ? -25.6 : -23.6, 1.9, 1.4, 0, 0, TAU); fs(c, col, 1);          // wing mirror
    // wheels
    c.beginPath(); c.arc(D.xr, -7.6, 9.6, PI, TAU); c.arc(D.xf, -7.6, 9.6, PI, TAU); c.fillStyle = K.night; c.fill();
    wheel(c, D.xr, 7.6, rot); wheel(c, D.xf, 7.6, rot);
    c.restore();
  }

  const BUS = { len: 170, h: 62, doorX: 38 };   // doorX: centre of the door, relative to the bus origin
  function bus(c, t, doorOpen) {
    t = t || 0;
    const open = doorOpen === true ? 1 : !doorOpen ? 0 : clamp(+doorOpen, 0, 1);
    c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
    c.fillStyle = SHADOW; c.beginPath(); c.ellipse(0, 0.5, 88, 3.2, 0, 0, TAU); c.fill();
    c.translate(0, open ? 0 : Math.sin(t * 7) * 0.3);
    // roof unit
    rr(c, -46, -66, 40, 6, 2.4); fs(c, K.steel, 1.3);
    // body
    const body = P('M-85 -12 L-85 -54 Q-85 -62 -77 -62 L66 -62 Q78 -62 82 -51 L85 -40 L85 -12 Q85 -6 79 -6 L-79 -6 Q-85 -6 -85 -12 Z');
    c.fillStyle = K.cream; c.fill(body);
    c.save(); c.clip(body);
    c.fillStyle = K.teal; c.fillRect(-86, -29, 172, 24);
    c.fillStyle = K.yellow; c.fillRect(-86, -32, 172, 3.2);
    c.fillStyle = dk(K.teal); c.fillRect(-86, -10.4, 172, 5);
    c.restore();
    c.strokeStyle = INK; c.lineWidth = 1.6; c.stroke(body);
    // passenger windows
    const heads = [[-70, '#e3a579', '#3f2a22'], [-28, '#fbd0ab', '#c2502c'], [-5, '#a86e48', '#2b2230'], [16, '#f2bd92', '#e3b45a']];
    for (let i = 0; i < 5; i++) { rr(c, -79 + i * 21, -55, 18, 18, 2.6); c.fillStyle = K.glass; c.fill(); }
    for (let i = 0; i < heads.length; i++) {
      const h = heads[i], y = -42.4 + Math.sin(t * 2 + i * 1.7) * 0.3;
      miniHead(c, h[0], y, 4.8, h[1], h[2]);
    }
    c.strokeStyle = 'rgba(255,255,255,0.6)'; c.lineWidth = 1.3; c.beginPath();
    for (let i = 0; i < 5; i++) { c.moveTo(-66 + i * 21, -53); c.lineTo(-63.4 + i * 21, -47.6); }
    c.stroke();
    for (let i = 0; i < 5; i++) { rr(c, -79 + i * 21, -55, 18, 18, 2.6); ink(c, 1.2); }
    // driver's window
    const dw = P('M56 -55 L71.6 -55 Q75.4 -55 76.8 -51.6 L80.6 -41.4 L80.6 -36.4 L56 -36.4 Z');
    c.fillStyle = K.glass; c.fill(dw);
    miniHead(c, 66, -42.8, 4.8, '#f2bd92', null);
    c.beginPath(); c.moveTo(61, -44.4); c.quadraticCurveTo(65.6, -51.6, 71.2, -45.4); c.lineTo(74.2, -44.4); c.closePath(); fs(c, '#3d5a80', 1);
    c.strokeStyle = INK; c.lineWidth = 1.2; c.stroke(dw);
    // door
    const x0 = 27, x1 = 49, y0 = -56, y1 = -9;
    rr(c, x0, y0, x1 - x0, y1 - y0, 2); fs(c, '#4a3b5c', 1.4);
    c.fillStyle = '#6b5b78'; c.fillRect(x0 + 1, y1 - 5, x1 - x0 - 2, 4.2);         // step
    c.beginPath(); c.moveTo(x1 - 3.4, y0 + 8); c.lineTo(x1 - 3.4, y1 - 9); ink(c, 1.5, K.yellow);
    const lw = (x1 - x0) / 2 * (1 - open * 0.78);
    for (let s = 0; s < 2; s++) {
      const lx0 = s ? x1 - lw : x0;
      rr(c, lx0, y0, lw, y1 - y0, 1.4); fs(c, K.cream, 1.2);
      if (lw > 4) { rr(c, lx0 + 1.6, y0 + 3, lw - 3.2, 22, 1.2); fs(c, K.glass, 1); rr(c, lx0 + 1.6, y0 + 28, lw - 3.2, 14, 1.2); fs(c, K.teal, 1); }
    }
    // emblem: a little shopping bag
    c.beginPath(); c.moveTo(-8.4, -21.6); c.quadraticCurveTo(-5.6, -28, -2.8, -21.6); ink(c, 1.3, K.cream);
    rr(c, -10.6, -22, 10, 9.6, 1.4); fs(c, K.cream, 1.2);
    c.beginPath(); c.arc(-5.6, -17.2, 1.9, 0, TAU); c.fillStyle = K.coral; c.fill();
    // destination board, lights, bumpers, mirror
    rr(c, 57, -60.6, 18, 3.6, 1.2); fs(c, K.night, 1);
    c.fillStyle = K.amber; c.fillRect(59.4, -59.6, 2, 1.6); c.fillRect(62.6, -59.6, 5, 1.6); c.fillRect(68.8, -59.6, 3.6, 1.6);
    c.beginPath(); c.ellipse(83, -18, 1.9, 3, 0, 0, TAU); fs(c, '#fff3b0', 1);
    rr(c, -86, -24, 2.6, 6, 1); fs(c, K.red, 1);
    rr(c, 79, -12.4, 8.4, 5, 2); fs(c, K.steel, 1.2);
    rr(c, -87.4, -12.4, 8.4, 5, 2); fs(c, K.steel, 1.2);
    c.beginPath(); c.moveTo(79.6, -52); c.lineTo(86.6, -50.6); ink(c, 1.3);
    rr(c, 85.4, -52.6, 2.8, 7, 1.2); fs(c, K.dark, 1);
    // wheels
    c.beginPath(); c.arc(-50, -9, 11.4, PI, TAU); c.arc(62, -9, 11.4, PI, TAU); c.fillStyle = K.night; c.fill();
    wheel(c, -50, 9, t * 7); wheel(c, 62, 9, t * 7);
    c.restore();
  }

  return {
    icon, iconURL, ICONS, makeLook, person, bubble, litter, makeCar, car, bus,
    // extras (not in the spec, handy for callers)
    KINDS, SEAT_H, STRIDE, BUS, heightOf,
  };
})();
