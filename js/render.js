// ============================================================
// Canvas renderer
// ============================================================

const R = {
  canvas: null, ctx: null,
  scale: 1,
  camY: 0,          // world y shown at the top of the canvas
  camX: 0,          // world x shown at the left of the canvas
  hover: null,      // { floor, col }
  placing: null,    // shop type being placed
  selected: null,   // selected shop
  time: 0,
  skyline: [],
  clouds: [],

  init(canvas) {
    R.canvas = canvas;
    R.ctx = canvas.getContext('2d');
    // Background city (seeded once)
    let x = -50;
    while (x < WORLD_W + 50) {
      const w = rand(40, 110);
      R.skyline.push({ x, w, h: rand(80, 360), shade: rand(0.75, 1), win: Math.random() });
      x += w + rand(-10, 15);
    }
    for (let i = 0; i < 7; i++) R.clouds.push({ x: rand(0, WORLD_W), y: rand(-900, -250), s: rand(0.6, 1.4), v: rand(4, 12) });
    R.resize();
  },

  resize() {
    const c = R.canvas;
    const r = c.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(r.width * dpr);
    c.height = Math.round(r.height * dpr);
    c.style.width = r.width + 'px';
    c.style.height = r.height + 'px';
    R.dpr = dpr;
    // Fit the building (plus a little street) to the canvas width
    const viewW = BW + 90;
    R.scale = (r.width / viewW) * dpr;
    R.camX = BX - 45;
    R.viewH = c.height / R.scale;   // visible world height
    R.clampCam();
  },

  // Camera limits: from above the roof down to the street
  camLimits() {
    const top = floorY(G.state.floors) - 260;
    const bottom = 110 - R.viewH;
    return { min: Math.min(top, bottom), max: bottom };
  },
  clampCam() {
    if (!G.state) return;
    const l = R.camLimits();
    R.camY = clamp(R.camY, l.min, l.max);
  },
  scrollToBottom() { R.camY = R.camLimits().max; },

  toWorld(px, py) {
    return { x: px * R.dpr / R.scale + R.camX, y: py * R.dpr / R.scale + R.camY };
  },

  draw(dt) {
    R.time += dt;
    const ctx = R.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, R.canvas.width, R.canvas.height);
    ctx.setTransform(R.scale, 0, 0, R.scale, -R.camX * R.scale, -R.camY * R.scale);

    R.drawSky();
    R.drawStreet();
    R.drawBuilding();
    R.drawTrash();
    R.drawAgents();
    R.drawPlacement();
    R.drawPopups();
    R.drawNightTint();
  },

  // ---------------------------------------------------------
  daylight() {
    const h = G.hour();
    if (h < 5 || h >= 21) return 0;
    if (h < 7) return (h - 5) / 2;
    if (h < 19) return 1;
    return 1 - (h - 19) / 2;
  },

  drawSky() {
    const ctx = R.ctx;
    const d = R.daylight();
    const top = R.camY, h = R.viewH;
    const g = ctx.createLinearGradient(0, top, 0, top + h);
    const mix = (a, b) => a.map((v, i) => Math.round(v * d + b[i] * (1 - d)));
    const c1 = mix([88, 170, 235], [12, 18, 45]);
    const c2 = mix([190, 228, 250], [40, 40, 85]);
    g.addColorStop(0, `rgb(${c1})`);
    g.addColorStop(1, `rgb(${c2})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, top, WORLD_W, h + 2);

    // Stars at night
    if (d < 0.5) {
      ctx.fillStyle = `rgba(255,255,255,${(0.5 - d) * 1.6})`;
      for (let i = 0; i < 60; i++) {
        const sx = (i * 137.5) % WORLD_W, sy = top + ((i * 71.3) % (h * 0.6));
        ctx.fillRect(sx, sy, 1.5, 1.5);
      }
    }

    // Sun / moon arc
    const hr = G.hour();
    const t = ((hr - 6) / 14);
    if (t > 0 && t < 1) {
      const sx = WORLD_W * 0.1 + t * WORLD_W * 0.8;
      const sy = top + 60 + Math.pow((t - 0.5) * 2, 2) * 120;
      ctx.fillStyle = 'rgba(255,230,120,0.35)';
      ctx.beginPath(); ctx.arc(sx, sy, 34, 0, 7); ctx.fill();
      ctx.fillStyle = '#ffe066';
      ctx.beginPath(); ctx.arc(sx, sy, 22, 0, 7); ctx.fill();
    } else {
      const mt = ((hr + 24 - 20) % 24) / 10;
      const sx = WORLD_W * 0.15 + mt * WORLD_W * 0.7;
      ctx.fillStyle = '#f4f1de';
      ctx.beginPath(); ctx.arc(sx, top + 80, 18, 0, 7); ctx.fill();
      ctx.fillStyle = `rgb(${mix([88, 170, 235], [12, 18, 45])})`;
      ctx.beginPath(); ctx.arc(sx + 8, top + 75, 15, 0, 7); ctx.fill();
    }

    // Clouds
    ctx.fillStyle = `rgba(255,255,255,${0.35 + d * 0.5})`;
    for (const c of R.clouds) {
      c.x += c.v * (G.paused ? 0 : 0.016 * G.speed);
      if (c.x > WORLD_W + 120) c.x = -120;
      const cy = top + 40 + ((c.y % 300) + 300) % 300 * 0.6;
      for (const [ox, oy, rx, ry] of [[0, 0, 40, 14], [25, -8, 26, 14], [-22, -4, 20, 11]]) {
        ctx.beginPath();
        ctx.ellipse(c.x + ox * c.s, cy + oy * c.s, rx * c.s, ry * c.s, 0, 0, 7);
        ctx.fill();
      }
    }

    // Distant skyline
    for (const b of R.skyline) {
      const v = Math.round((60 + 50 * d) * b.shade);
      ctx.fillStyle = `rgb(${v - 10},${v},${v + 25})`;
      ctx.fillRect(b.x, -b.h, b.w, b.h);
      if (d < 0.6) {
        ctx.fillStyle = 'rgba(255,220,120,0.55)';
        for (let wy = -b.h + 10; wy < -10; wy += 18)
          for (let wx = b.x + 6; wx < b.x + b.w - 8; wx += 14)
            if (((wx * 7 + wy * 13 + b.win * 100) | 0) % 5 === 0) ctx.fillRect(wx, wy, 5, 7);
      }
    }
  },

  drawStreet() {
    const ctx = R.ctx;
    // Sidewalk
    ctx.fillStyle = '#b8b2a7';
    ctx.fillRect(0, 0, WORLD_W, 14);
    ctx.fillStyle = '#9d978c';
    for (let x = 0; x < WORLD_W; x += 40) ctx.fillRect(x, 0, 2, 14);
    // Road
    ctx.fillStyle = '#3d3d44';
    ctx.fillRect(0, 14, WORLD_W, 80);
    ctx.fillStyle = '#e6c84a';
    for (let x = 10; x < WORLD_W; x += 60) ctx.fillRect(x, 52, 30, 4);
    ctx.fillStyle = '#2e2e34';
    ctx.fillRect(0, 94, WORLD_W, 400);

    // Street lamps & trees outside
    for (const lx of [20, 92, WORLD_W - 92, WORLD_W - 20]) {
      ctx.fillStyle = '#555';
      ctx.fillRect(lx - 2, -70, 4, 70);
      ctx.fillRect(lx - 10, -72, 20, 4);
      ctx.fillStyle = R.daylight() < 0.5 ? '#ffe9a0' : '#ddd';
      ctx.fillRect(lx - 8, -68, 16, 4);
      if (R.daylight() < 0.5) {
        ctx.fillStyle = 'rgba(255,230,150,0.15)';
        ctx.beginPath(); ctx.moveTo(lx - 8, -66); ctx.lineTo(lx + 8, -66); ctx.lineTo(lx + 30, 0); ctx.lineTo(lx - 30, 0); ctx.fill();
      }
    }
    for (const tx of [56, WORLD_W - 56]) {
      ctx.fillStyle = '#6b4226'; ctx.fillRect(tx - 3, -30, 6, 30);
      ctx.fillStyle = '#2f8f46';
      ctx.beginPath(); ctx.arc(tx, -42, 20, 0, 7); ctx.fill();
      ctx.fillStyle = '#3aa457';
      ctx.beginPath(); ctx.arc(tx - 7, -48, 12, 0, 7); ctx.fill();
    }
  },

  drawBuilding() {
    const ctx = R.ctx;
    const s = G.state;
    const topY = floorY(s.floors);

    // Outer walls
    ctx.fillStyle = '#d9cbb3';
    ctx.fillRect(BX - 10, topY - 8, BW + 20, -topY + 8);

    for (let f = 0; f < s.floors; f++) {
      const y = floorY(f);
      // Interior back wall
      ctx.fillStyle = f % 2 ? '#f3ead8' : '#efe3cc';
      ctx.fillRect(BX, y - CFG.FLOOR_H + 8, BW, CFG.FLOOR_H - 8);
      // Wall trim
      ctx.fillStyle = 'rgba(0,0,0,0.06)';
      ctx.fillRect(BX, y - 18, BW, 18);
      // Ceiling lights
      ctx.fillStyle = '#fff8dc';
      for (let c = 0; c < CFG.COLS; c++) if (c !== CFG.SHAFT_COL) ctx.fillRect(slotX(c) + 26, y - CFG.FLOOR_H + 8, 20, 3);
      // Floor slab
      ctx.fillStyle = '#8b7d6b';
      ctx.fillRect(BX - 10, y, BW + 20, f === 0 ? 0 : 0);
      ctx.fillStyle = '#a89a85';
      ctx.fillRect(BX - 10, y - CFG.FLOOR_H, BW + 20, 8);
      // Floor tiles
      ctx.fillStyle = '#cbbfa8';
      ctx.fillRect(BX, y - 4, BW, 4);

      // Floor number
      ctx.fillStyle = '#2c3e50';
      ctx.beginPath(); ctx.arc(BX - 4, y - CFG.FLOOR_H + 22, 8, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(f === 0 ? 'G' : String(f), BX - 4, y - CFG.FLOOR_H + 25);
    }

    // Entrances on the ground floor (glass doors at both ends)
    for (const ex of [BX - 10, BX + BW + 4]) {
      ctx.fillStyle = 'rgba(150,200,230,0.7)';
      ctx.fillRect(ex, -60, 6, 60);
    }

    // Roof
    ctx.fillStyle = '#7a6a55';
    ctx.fillRect(BX - 16, topY - 14, BW + 32, 14);
    ctx.fillStyle = '#5d5040';
    ctx.fillRect(BX - 16, topY - 18, BW + 32, 4);
    // Roof sign
    const signW = 300;
    ctx.fillStyle = '#2c3e50';
    ctx.fillRect(WORLD_W / 2 - signW / 2, topY - 58, signW, 38);
    ctx.fillStyle = '#555';
    ctx.fillRect(WORLD_W / 2 - signW / 2 + 30, topY - 20, 6, 6);
    ctx.fillRect(WORLD_W / 2 + signW / 2 - 36, topY - 20, 6, 6);
    ctx.fillStyle = R.daylight() < 0.5 ? '#ffd86b' : '#f5c242';
    ctx.font = 'bold 20px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText(s.mallName, WORLD_W / 2, topY - 32);

    R.drawShaft();
    for (const shop of s.shops) R.drawShop(shop);

    // Empty slot hints while placing
    if (R.placing) {
      ctx.strokeStyle = 'rgba(0,0,0,0.15)';
      ctx.setLineDash([4, 4]);
      for (let f = 0; f < s.floors; f++)
        for (let c = 0; c < CFG.COLS; c++)
          if (c !== CFG.SHAFT_COL && !shopAt(s, f, c))
            ctx.strokeRect(slotX(c) + 3, floorY(f) - CFG.FLOOR_H + 12, CFG.SLOT_W - 6, CFG.FLOOR_H - 16);
      ctx.setLineDash([]);
    }
  },

  drawShaft() {
    const ctx = R.ctx;
    const s = G.state;
    const x = slotX(CFG.SHAFT_COL);
    const topY = floorY(s.floors);
    ctx.fillStyle = '#5a6773';
    ctx.fillRect(x + 6, topY, CFG.SLOT_W - 12, -topY);
    ctx.fillStyle = 'rgba(180,220,240,0.25)';
    ctx.fillRect(x + 10, topY, CFG.SLOT_W - 20, -topY);
    ctx.fillStyle = '#3d4852';
    ctx.fillRect(x + 20, topY, 3, -topY);
    ctx.fillRect(x + CFG.SLOT_W - 23, topY, 3, -topY);
    for (let f = 0; f < s.floors; f++) {
      const y = floorY(f);
      ctx.fillStyle = '#8395a7';
      ctx.fillRect(x + 4, y - 66, CFG.SLOT_W - 8, 4);
      ctx.fillStyle = '#ff6b6b';
      ctx.fillRect(x + CFG.SLOT_W / 2 - 6, y - 76, 12, 6);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 6px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(f === 0 ? 'G' : f, x + CFG.SLOT_W / 2, y - 71);
    }
    // Elevator car (animated) – purely visual, follows riders
    const riders = [...G.visitors, ...G.staff].filter(a => a.riding);
    const cy = riders.length ? riders[0].y : floorY(0);
    ctx.strokeStyle = '#bdc3c7';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 12, cy - 60, CFG.SLOT_W - 24, 60);
    ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(x + 12, cy - 60, CFG.SLOT_W - 24, 60);
    // Label
    ctx.fillStyle = '#ecf0f1';
    ctx.font = '9px sans-serif';
    ctx.fillText('LIFT L' + s.elevLevel, x + CFG.SLOT_W / 2, topY + 12);
  },

  drawShop(shop) {
    const ctx = R.ctx;
    const def = SHOPS[shop.type];
    const x = slotX(shop.col) + 2, w = def.w * CFG.SLOT_W - 4;
    const fy = floorY(shop.floor);
    const top = fy - CFG.FLOOR_H + 8;
    const h = CFG.FLOOR_H - 12;

    if (def.cat === 'decor') return R.drawDecor(shop, x, w, fy);

    // Body
    ctx.fillStyle = shade(def.color, 0.75);
    ctx.fillRect(x, top, w, h);
    // Interior / window
    ctx.fillStyle = shade(def.color, 1.7);
    ctx.fillRect(x + 5, top + 32, w - 10, h - 36);
    // Counter
    ctx.fillStyle = shade(def.color, 0.55);
    ctx.fillRect(x + 8, fy - 22, w - 16, 10);
    // Shelves / stuff in window
    ctx.font = (def.w === 1 ? 14 : 16) + 'px sans-serif';
    ctx.textAlign = 'center';
    const icons = Math.max(1, def.w * 2 - 1);
    for (let i = 0; i < icons; i++) {
      ctx.globalAlpha = 0.85;
      ctx.fillText(def.icon, x + (i + 0.5) * w / icons, top + 52);
    }
    ctx.globalAlpha = 1;
    // Glass shine
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.moveTo(x + 10, top + 32); ctx.lineTo(x + 24, top + 32); ctx.lineTo(x + 10, top + 60); ctx.fill();

    // Awning
    const aw = top + 22;
    const stripes = Math.max(4, Math.round(w / 12));
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 ? '#fff' : def.color;
      ctx.beginPath();
      const sx = x + i * w / stripes, ex = x + (i + 1) * w / stripes;
      ctx.moveTo(sx, aw); ctx.lineTo(ex, aw); ctx.lineTo(ex, aw + 8);
      ctx.quadraticCurveTo((sx + ex) / 2, aw + 13, sx, aw + 8);
      ctx.fill();
    }
    // Sign
    ctx.fillStyle = def.color;
    ctx.fillRect(x, top, w, 22);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold ' + (def.w === 1 ? 8 : 10) + 'px sans-serif';
    ctx.fillText(fitText(ctx, def.name, w - 6), x + w / 2, top + 11);
    // Level stars
    ctx.fillStyle = '#ffe066';
    ctx.font = '7px sans-serif';
    ctx.fillText('★'.repeat(shop.level), x + w / 2, top + 19);

    // Occupancy badge
    const occ = shop.inside.length, cap = shopCap(shop);
    if (occ || shop.queue.length) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x + w - 30, top + 34, 27, 11);
      ctx.fillStyle = occ >= cap ? '#ff7675' : '#fff';
      ctx.font = 'bold 8px sans-serif';
      ctx.fillText(occ + '/' + cap, x + w - 16.5, top + 42);
    }
    // Shadows of people inside
    for (let i = 0; i < Math.min(occ, def.w * 3); i++) {
      const px = x + 12 + ((i * 23 + shop.id * 7) % Math.max(1, w - 24));
      const p = shop.inside[i];
      ctx.fillStyle = p ? p.shirt : '#666';
      ctx.fillRect(px - 4, fy - 30, 8, 10);
      ctx.fillStyle = p ? p.skin : '#caa';
      ctx.beginPath(); ctx.arc(px, fy - 34, 4, 0, 7); ctx.fill();
    }

    if (R.selected === shop) {
      ctx.strokeStyle = '#f1c40f'; ctx.lineWidth = 3;
      ctx.strokeRect(x - 1, top - 1, w + 2, h + 2);
      ctx.lineWidth = 1;
    }
  },

  drawDecor(shop, x, w, fy) {
    const ctx = R.ctx;
    const cx = x + w / 2;
    const t = shop.type;
    if (t === 'planter') {
      ctx.fillStyle = '#8d5524'; ctx.fillRect(cx - 12, fy - 18, 24, 16);
      ctx.fillStyle = '#2e8b57';
      for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.ellipse(cx + i * 5, fy - 30 - Math.abs(i) * -2, 5, 14, i * 0.3, 0, 7); ctx.fill(); }
      ctx.fillStyle = '#e84393'; ctx.beginPath(); ctx.arc(cx + 4, fy - 40, 3, 0, 7); ctx.fill();
    } else if (t === 'bench') {
      ctx.fillStyle = '#8b5a2b';
      ctx.fillRect(cx - 24, fy - 16, 48, 4);
      ctx.fillRect(cx - 24, fy - 28, 48, 4);
      ctx.fillStyle = '#444';
      ctx.fillRect(cx - 22, fy - 12, 3, 12); ctx.fillRect(cx + 19, fy - 12, 3, 12);
    } else if (t === 'bin') {
      ctx.fillStyle = '#5f6a6a'; ctx.fillRect(cx - 8, fy - 22, 16, 22);
      ctx.fillStyle = '#7f8c8d'; ctx.fillRect(cx - 10, fy - 25, 20, 4);
      ctx.fillStyle = '#2ecc71'; ctx.font = '8px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('♻', cx, fy - 9);
    } else if (t === 'fountain') {
      ctx.fillStyle = '#95a5a6';
      ctx.beginPath(); ctx.ellipse(cx, fy - 8, w / 2 - 6, 9, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#5dade2';
      ctx.beginPath(); ctx.ellipse(cx, fy - 10, w / 2 - 12, 5, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#7f8c8d'; ctx.fillRect(cx - 3, fy - 38, 6, 28);
      ctx.strokeStyle = 'rgba(133,193,233,0.9)'; ctx.lineWidth = 2;
      const ph = R.time * 3;
      for (let i = -2; i <= 2; i++) {
        if (!i) continue;
        ctx.beginPath(); ctx.moveTo(cx, fy - 40);
        ctx.quadraticCurveTo(cx + i * 14, fy - 58 - Math.sin(ph + i) * 3, cx + i * 22, fy - 12);
        ctx.stroke();
      }
      ctx.lineWidth = 1;
    }
    if (R.selected === shop) {
      ctx.strokeStyle = '#f1c40f'; ctx.lineWidth = 2;
      ctx.strokeRect(x, fy - 60, w, 58); ctx.lineWidth = 1;
    }
  },

  drawTrash() {
    const ctx = R.ctx;
    const cols = ['#a0522d', '#e74c3c', '#f1c40f', '#ecf0f1'];
    for (const t of G.trash) {
      const y = floorY(t.floor) - 3;
      ctx.fillStyle = cols[t.kind];
      if (t.kind === 0) { ctx.beginPath(); ctx.ellipse(t.x, y, 5, 2.5, 0, 0, 7); ctx.fill(); }
      else if (t.kind === 1) { ctx.fillRect(t.x - 3, y - 6, 5, 7); }
      else { ctx.beginPath(); ctx.arc(t.x, y - 1, 3, 0, 7); ctx.fill(); }
    }
  },

  drawAgents() {
    const all = [...G.visitors, ...G.staff];
    all.sort((a, b) => (a.riding ? 1 : 0) - (b.riding ? 1 : 0));
    for (const a of all) if (!a.hidden) R.drawPerson(a);
    for (const a of all) if (!a.hidden && a.bubble) R.drawBubble(a);
  },

  drawPerson(a) {
    const ctx = R.ctx;
    const s = a.scale;
    const x = a.x, y = a.y - 4;
    const swing = a.moving ? Math.sin(a.walkPhase) * 3 : 0;
    // Legs
    ctx.fillStyle = a.pants;
    ctx.fillRect(x - 3 * s + swing * 0.5, y - 9 * s, 2.5 * s, 9 * s);
    ctx.fillRect(x + 0.5 * s - swing * 0.5, y - 9 * s, 2.5 * s, 9 * s);
    // Body
    ctx.fillStyle = a.shirt;
    ctx.fillRect(x - 4 * s, y - 19 * s, 8 * s, 11 * s);
    // Arms
    ctx.fillStyle = shade(a.shirt, 0.8);
    ctx.fillRect(x - 5.5 * s - swing * 0.3, y - 18 * s, 2 * s, 8 * s);
    ctx.fillRect(x + 3.5 * s + swing * 0.3, y - 18 * s, 2 * s, 8 * s);
    // Head
    ctx.fillStyle = a.skin;
    ctx.beginPath(); ctx.arc(x, y - 23 * s, 4 * s, 0, 7); ctx.fill();
    // Hair / hat
    ctx.fillStyle = a.kind === 'guard' ? '#1b2631' : a.kind === 'janitor' ? '#27ae60' : a.hair;
    ctx.beginPath(); ctx.arc(x, y - 24.5 * s, 4 * s, Math.PI, 0); ctx.fill();
    if (a.kind === 'guard') ctx.fillRect(x - 5 * s, y - 25.5 * s, 10 * s, 1.5 * s);
    // Eye
    ctx.fillStyle = '#222';
    ctx.fillRect(x + a.dir * 1.5 * s - 0.5, y - 23.5 * s, 1, 1);
    // Tools
    if (a.kind === 'janitor') {
      ctx.strokeStyle = '#8b5a2b'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x + 5 * a.dir, y - 15); ctx.lineTo(x + 9 * a.dir, y); ctx.stroke();
      ctx.fillStyle = '#f1c40f'; ctx.fillRect(x + 7 * a.dir - 3, y - 2, 6, 2);
      ctx.lineWidth = 1;
    }
    // Shopping bag for visitors who bought things
    if (a.spent > 0 && !a.kind) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(x + 5 * a.dir - 2, y - 12, 5, 6);
      ctx.fillStyle = '#e17055';
      ctx.fillRect(x + 5 * a.dir - 2, y - 12, 5, 2);
    }
  },

  drawBubble(a) {
    const ctx = R.ctx;
    const x = a.x, y = a.y - 44;
    const text = a.bubble.icon;
    ctx.font = '11px sans-serif';
    const w = Math.max(18, ctx.measureText(text).width + 8);
    ctx.globalAlpha = Math.min(1, a.bubble.t * 2);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#555';
    roundRect(ctx, x - w / 2, y - 9, w, 16, 6);
    ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 3, y + 7); ctx.lineTo(x, y + 11); ctx.lineTo(x + 3, y + 7); ctx.fill();
    ctx.fillStyle = '#000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1;
  },

  drawPlacement() {
    if (!R.placing || !R.hover) return;
    const ctx = R.ctx;
    const def = SHOPS[R.placing];
    const { floor, col } = R.hover;
    if (floor < 0 || floor >= G.state.floors) return;
    const ok = canPlace(G.state, R.placing, floor, col) && G.state.money >= def.cost && G.state.rating + 0.001 >= def.unlock;
    const x = slotX(col), w = def.w * CFG.SLOT_W, fy = floorY(floor);
    ctx.fillStyle = ok ? 'rgba(46,204,113,0.35)' : 'rgba(231,76,60,0.35)';
    ctx.fillRect(x, fy - CFG.FLOOR_H + 8, w, CFG.FLOOR_H - 8);
    ctx.strokeStyle = ok ? '#27ae60' : '#c0392b';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, fy - CFG.FLOOR_H + 8, w, CFG.FLOOR_H - 8);
    ctx.lineWidth = 1;
    ctx.font = '26px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(def.icon, x + w / 2, fy - 40);
  },

  drawPopups() {
    const ctx = R.ctx;
    ctx.textAlign = 'center';
    ctx.font = 'bold 11px sans-serif';
    for (const p of G.popups) {
      ctx.globalAlpha = Math.min(1, p.t);
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillText(p.text, p.x + 1, p.y + 1);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, p.x, p.y);
    }
    ctx.globalAlpha = 1;
  },

  drawNightTint() {
    const d = R.daylight();
    if (d >= 1) return;
    const ctx = R.ctx;
    // Darken only the outside (street area); the mall interior stays lit.
    ctx.fillStyle = `rgba(10,15,40,${(1 - d) * 0.35})`;
    ctx.fillRect(0, 0, BX - 10, 500);
    ctx.fillRect(BX + BW + 10, 0, WORLD_W, 500);
  },
};

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (f > 1) { const k = f - 1; r += (255 - r) * k * 0.6; g += (255 - g) * k * 0.6; b += (255 - b) * k * 0.6; }
  else { r *= f; g *= f; b *= f; }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  while (text.length > 3 && ctx.measureText(text + '…').width > maxW) text = text.slice(0, -1);
  return text + '…';
}
