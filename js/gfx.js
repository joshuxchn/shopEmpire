'use strict';
// ============================================================
// gfx.js — canvas drawing primitives used by all art code.
// Style: flat cartoon shapes with a dark plum outline (INK).
// Every function takes the 2D context `c` first.
// ============================================================

const FONT = '"Fredoka","Baloo 2","Nunito","Trebuchet MS",system-ui,sans-serif';
const INK = '#3b2f45';        // outline colour used everywhere
const INK_SOFT = '#6b5b78';   // softer outline for small details

const Gfx = {
  _shade: new Map(),

  // '#rgb' or '#rrggbb' -> [r,g,b]
  rgb(hex) {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  },
  hex(r, g, b) {
    const f = v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
    return '#' + f(r) + f(g) + f(b);
  },
  // amt in [-1,1]: positive mixes towards white, negative towards black
  shade(hex, amt) {
    const key = hex + amt;
    let v = Gfx._shade.get(key);
    if (v) return v;
    const [r, g, b] = Gfx.rgb(hex);
    const t = amt < 0 ? 0 : 255, k = Math.abs(amt);
    v = Gfx.hex(r + (t - r) * k, g + (t - g) * k, b + (t - b) * k);
    Gfx._shade.set(key, v);
    return v;
  },
  mix(a, b, t) {
    const A = Gfx.rgb(a), B = Gfx.rgb(b);
    return Gfx.hex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  },
  alpha(hex, a) {
    const [r, g, b] = Gfx.rgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  },

  // ---- paths --------------------------------------------------
  // r may be a number or [tl, tr, br, bl]
  rrPath(c, x, y, w, h, r) {
    let tl, tr, br, bl;
    if (Array.isArray(r)) [tl, tr, br, bl] = r; else tl = tr = br = bl = r || 0;
    const m = Math.min(Math.abs(w), Math.abs(h)) / 2;
    tl = Math.min(tl, m); tr = Math.min(tr, m); br = Math.min(br, m); bl = Math.min(bl, m);
    c.beginPath();
    c.moveTo(x + tl, y);
    c.lineTo(x + w - tr, y); c.quadraticCurveTo(x + w, y, x + w, y + tr);
    c.lineTo(x + w, y + h - br); c.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
    c.lineTo(x + bl, y + h); c.quadraticCurveTo(x, y + h, x, y + h - bl);
    c.lineTo(x, y + tl); c.quadraticCurveTo(x, y, x + tl, y);
    c.closePath();
  },
  _paint(c, o) {
    o = o || {};
    if (o.fill) { c.fillStyle = o.fill; c.fill(); }
    const stroke = o.stroke === undefined ? INK : o.stroke;
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = o.lw === undefined ? 1.5 : o.lw;
      c.lineJoin = 'round'; c.lineCap = o.cap || 'round';
      c.stroke();
    }
  },
  // o: { fill, stroke (default INK, null = none), lw (default 1.5), r (corner radius) }
  box(c, x, y, w, h, o) { Gfx.rrPath(c, x, y, w, h, o && o.r); Gfx._paint(c, o); },
  circ(c, x, y, r, o) { c.beginPath(); c.arc(x, y, r, 0, TAU); Gfx._paint(c, o); },
  ell(c, x, y, rx, ry, o, rot) { c.beginPath(); c.ellipse(x, y, rx, ry, rot || 0, 0, TAU); Gfx._paint(c, o); },
  // pts: flat array [x0,y0,x1,y1,...]; closed unless o.open
  poly(c, pts, o) {
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    if (!(o && o.open)) c.closePath();
    Gfx._paint(c, o);
  },
  // stroke-only polyline; o: { stroke, lw, cap }
  line(c, pts, o) {
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    c.strokeStyle = (o && o.stroke) || INK;
    c.lineWidth = (o && o.lw) || 1.5;
    c.lineCap = (o && o.cap) || 'round'; c.lineJoin = 'round';
    c.stroke();
  },
  // o: { size=12, weight=600, fill='#fff', align='center', base='middle', stroke, lw, font, maxW }
  text(c, str, x, y, o) {
    o = o || {};
    c.font = `${o.weight || 600} ${o.size || 12}px ${o.font || FONT}`;
    c.textAlign = o.align || 'center';
    c.textBaseline = o.base || 'middle';
    if (o.stroke) {
      c.strokeStyle = o.stroke; c.lineWidth = o.lw || 3; c.lineJoin = 'round';
      c.strokeText(str, x, y, o.maxW);
    }
    c.fillStyle = o.fill || '#fff';
    c.fillText(str, x, y, o.maxW);
  },
  // gradients; stops: [[0,'#fff'],[1,'#000']]
  lin(c, x0, y0, x1, y1, stops) {
    const g = c.createLinearGradient(x0, y0, x1, y1);
    for (const s of stops) g.addColorStop(s[0], s[1]);
    return g;
  },
  rad(c, x, y, r0, r1, stops) {
    const g = c.createRadialGradient(x, y, r0, x, y, r1);
    for (const s of stops) g.addColorStop(s[0], s[1]);
    return g;
  },
  // The browser can wipe offscreen canvases (GPU memory pressure) or refuse new ones (canvas memory cap).
  // Either sets Gfx.lost; the renderer then drops every cache and redraws from scratch.
  lost: false,
  watch(cn) {
    if (cn && cn.addEventListener) {
      cn.addEventListener('contextlost', () => { Gfx.lost = true; });
      cn.addEventListener('contextrestored', () => { Gfx.lost = true; });
    }
    return cn;
  },
  noCtx() {
    Gfx.lost = true;
    const cn = document.createElement('canvas'); cn.width = cn.height = 1;
    return cn.getContext('2d');
  },
  // Offscreen canvas of logical size w x h rendered at `scale` device pixels per unit.
  // Returns { canvas, c } with c already scaled.
  canvas(w, h, scale) {
    scale = scale || 1;
    const canvas = Gfx.watch(document.createElement('canvas'));
    canvas.width = Math.ceil(w * scale);
    canvas.height = Math.ceil(h * scale);
    const c = canvas.getContext('2d') || Gfx.noCtx();
    c.scale(scale, scale);
    return { canvas, c };
  },
};
