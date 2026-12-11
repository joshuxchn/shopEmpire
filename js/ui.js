'use strict';
// ============================================================
// ui.js — UI: every DOM screen, panel and dialog, plus all input
// (pointer, wheel, pinch, keyboard). Reads Game state, calls Game
// actions, drives Render.ghost / Render.selected / camera.
//
//   UI.init()            build the DOM pieces, hook Game events and input (once)
//   UI.update(dt)        per frame: HUD numbers, held-key panning, follow cam, 2 Hz refreshes
//   UI.showTitle()       title screen over the live demo mall
//   UI.play(levelKey, fresh)   load (or start fresh) a level and enter the game
//   UI.toast(text, kind) kind: 'info' | 'good' | 'bad' | 'goal'
//   UI.tip(text)         advisor message
//   UI.inGame()          true while a real (non-demo) game is on screen
// ============================================================

const UI = (function () {
  const $ = id => document.getElementById(id);
  const ICON_PX = 32;

  // ---------- tiny DOM helpers ----------
  // h('div.cls1.cls2', { attr / on* handlers / text / html }, children...)
  function h(sel, props, ...kids) {
    const parts = sel.split('.');
    const e = document.createElement(parts[0] || 'div');
    if (parts.length > 1) e.className = parts.slice(1).join(' ');
    if (props) {
      for (const k in props) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'text') e.textContent = v;
        else if (k === 'html') e.innerHTML = v;
        else if (k === 'style' && typeof v === 'object') { for (const sk in v) { if (sk.startsWith('--')) e.style.setProperty(sk, v[sk]); else e.style[sk] = v[sk]; } }
        else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
        else if (k === 'tip') e.dataset.tip = v;
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  function iconURL(name, size) {
    try { return Art.iconURL(name, size || ICON_PX); } catch (e) { return ''; }
  }
  function img(name, cls, size) {
    size = size || ICON_PX;
    return h('img' + (cls ? '.' + cls : ''), { src: iconURL(name, size), alt: '', draggable: 'false', width: size, height: size });
  }
  function thumbURL(type, w, hh) {
    try { return ShopArt.thumb(type, w, hh); } catch (e) { return ''; }
  }
  function setText(node, str) { if (node && node.textContent !== str) node.textContent = str; }
  function setCls(node, cls, on) { if (node && node.classList.contains(cls) !== !!on) node.classList.toggle(cls, !!on); }
  // same labels as the renderer draws beside each floor: G, 1, 2, ...
  function floorName(f) { return f === 0 ? 'Ground floor' : 'Floor ' + f; }
  function floorShort(f) { return f === 0 ? 'G' : String(f); }
  function wantLabel(k) { return (NEEDS[k] && NEEDS[k].label) || (WISHES[k] && WISHES[k].label) || k; }
  function catLabel(cat) { const c = BUILD_CATS.find(b => b.key === cat); return c ? c.label : cat; }
  function catIcon(cat) { const c = BUILD_CATS.find(b => b.key === cat); return c ? c.icon : 'shop'; }

  // ---------- state ----------
  const st = {
    inited: false, screen: 'title',
    cat: null, placing: null, flip: false, ghostSet: false,
    panel: null, panelObj: null,
    insp: null,
    modal: null, modalQueue: [],
    keys: {}, lastSpeed: 1,
    moneyShown: 0, moneyLast: null, moneyFlashT: 0,
    refreshT: 0, dirty: true, hud: {},
    follow: null,
    floorConfirmT: 0,
    tipTimer: 0, bannerTimer: 0,
    advisorLook: null,
    sfxLast: {},
    pointers: new Map(), drag: null, pinch: null, hoverT: 0,
  };

  // ---------- sound ----------
  function sfx(name) {
    if (typeof Sfx === 'undefined' || !Sfx) return;
    const now = performance.now();
    if (st.sfxLast[name] && now - st.sfxLast[name] < 70) return;   // the sim and the UI may both ask for 'error'
    st.sfxLast[name] = now;
    try { Sfx.play(name); } catch (e) { /* never let audio break the UI */ }
  }
  // Run a Game action; show its reason when it fails.
  function act(res, okMsg) {
    if (!res || res.ok === false) {
      toast((res && res.reason) || 'That did not work', 'bad');
      sfx('error');
      return false;
    }
    if (okMsg) toast(okMsg, 'good');
    return true;
  }

  // ==========================================================
  // custom tooltips ([data-tip])
  // ==========================================================
  let tipEl = null, tipFor = null;
  function initTooltips() {
    tipEl = h('div.tooltip.hidden');
    $('ui').append(tipEl);
    // turn native title attributes inside the UI into our styled tooltips
    for (const e of document.querySelectorAll('#ui [title]')) { e.dataset.tip = e.getAttribute('title'); e.removeAttribute('title'); }
    document.addEventListener('pointerover', ev => {
      if (ev.pointerType === 'touch') return;
      const t = ev.target.closest && ev.target.closest('[data-tip]');
      if (t === tipFor) return;
      tipFor = t;
      if (!t || !t.dataset.tip) { tipEl.classList.add('hidden'); return; }
      tipEl.textContent = t.dataset.tip;
      tipEl.classList.remove('hidden');
      const r = t.getBoundingClientRect(), tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
      let x = r.left + r.width / 2 - tw / 2, y = r.bottom + 8;
      if (y + th > window.innerHeight - 6) y = r.top - th - 8;
      x = clamp(x, 6, window.innerWidth - tw - 6);
      tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
    });
    document.addEventListener('pointerdown', () => { tipEl.classList.add('hidden'); tipFor = null; }, true);
  }

  // ==========================================================
  // portraits (Art.person on a little canvas)
  // ==========================================================
  // o: { head (true = head-and-shoulders crop), zoom, mood, action, carry, bags, t, flip }
  function drawPortrait(cv, look, o) {
    o = o || {};
    const w = cv.width, hh = cv.height;
    const c = cv.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, w, hh);
    try {
      let ht = 44;
      try { if (Art.heightOf) ht = Art.heightOf(look) || 44; } catch (e) { /* default */ }
      let k, feet;
      if (o.head) { k = hh / (ht * 0.56); feet = hh * 0.07 + ht * k; }        // head and shoulders
      else { k = hh * 0.86 / Math.max(ht, 40) * (o.zoom || 1); feet = hh * 0.95; }   // whole figure
      c.translate(w / 2, feet);
      c.scale(k * (o.flip ? -1 : 1), k);
      Art.person(c, look, { phase: 0, moving: false, sit: false, mood: o.mood === undefined ? 75 : o.mood, bags: o.bags || 0,
        carry: o.carry || null, action: o.action || null, t: o.t || 0.6 });
    } catch (e) { /* missing art should not break panels */ }
  }
  function portrait(look, css, o) {
    const cv = h('canvas', { width: css * 2, height: css * 2 });
    drawPortrait(cv, look, o);
    return cv;
  }
  function advisorLook() {
    if (!st.advisorLook) {
      // the same friendly face every time: pick a seeded look once
      const keep = Math.random;
      try { Math.random = mulberry32(20261); st.advisorLook = Art.makeLook('keeper'); } catch (e) { st.advisorLook = { kind: 'keeper', seed: 7 }; }
      Math.random = keep;
    }
    return st.advisorLook;
  }

  // ==========================================================
  // toasts, advisor tips, event banner
  // ==========================================================
  const TOAST_ICON = { info: 'info', good: 'check', bad: 'alert', goal: 'goal' };
  function toast(text, kind) {
    kind = kind || 'info';
    const box = $('toasts');
    const t = h('div.toast.' + kind, null, img(TOAST_ICON[kind] || 'info'), h('span', { text }));
    box.append(t);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, kind === 'bad' ? 3200 : 4200);
  }
  function tip(text, title) {
    const el = $('tip');
    el.innerHTML = '';
    const cv = portrait(advisorLook(), 54, { head: true, mood: 85 });
    const close = () => { el.classList.add('out'); setTimeout(() => { el.classList.add('hidden'); el.classList.remove('out'); }, 300); st.tipTimer = 0; };
    el.append(cv, h('div.tt', null, h('b', { text: title || 'Advisor Pip says' }), h('div', { text }),
      h('button.btn.small.teal', { onclick: () => { sfx('click'); close(); } }, img('check'), 'Got it')));
    el.classList.remove('hidden', 'out');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    st.tipTimer = 16;
    st.tipClose = close;
    layout();
  }
  const EVENT_ICON = { rain: 'rain', heat: 'sun', payday: 'cash', school: 'visitor', tourbus: 'camera', crime: 'mask', gremlins: 'wrench', critic: 'star' };
  function banner(title, text, iconName, kicker) {
    const el = $('banner');
    el.innerHTML = '';
    el.append(h('div', null, h('span.kicker', { text: kicker || 'Today' })),
      h('div.rib', null, img(iconName || 'star', '', 40), h('span', { text: title })),
      text ? h('div', null, h('div.txt', { text })) : null);
    el.classList.remove('hidden', 'out');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    st.bannerTimer = 6;
  }

  // ==========================================================
  // modals (queued; game pauses while one is open)
  // ==========================================================
  // o: { name, title, sub, color, body: Node, foot: [buttons], closable, pause, wide, onClose }
  function showModal(o, force) {
    if (st.modal && !force) { st.modalQueue.push(o); return; }
    if (st.modal) closeModal(true);
    const wrap = $('modalWrap'), m = $('modal');
    m.innerHTML = '';
    m.className = 'modal' + (o.wide ? ' wide' : '');
    const head = h('div.modal-head', { style: { '--hd': o.color || 'var(--teal)' } },
      h('h2', { text: o.title }), o.sub ? h('div.sub', { text: o.sub }) : null);
    if (o.closable !== false) head.append(h('button.btn.close-x', { tip: 'Close (Esc)', onclick: () => { sfx('click'); closeModal(); } }, img('cross')));
    m.append(head);
    if (o.body) m.append(h('div.modal-body', null, o.body));
    if (o.foot && o.foot.length) m.append(h('div.modal-foot', null, o.foot));
    wrap.classList.remove('hidden');
    st.modal = o;
    if (o.pause !== false && Game.s && !Game.s.demo && Game.speed > 0) { o._resume = Game.speed; Game.speed = 0; }
  }
  function closeModal(silent) {
    const o = st.modal;
    if (!o) return;
    st.modal = null;
    $('modalWrap').classList.add('hidden');
    $('modal').innerHTML = '';
    if (o._resume && Game.s && Game.speed === 0 && !Game.s.bankrupt) Game.speed = o._resume;
    if (o.onClose && !silent) { try { o.onClose(); } catch (e) { console.error(e); } }
    if (!silent && st.modalQueue.length) showModal(st.modalQueue.shift());
  }
  function confirmModal(title, text, yesLabel, onYes, color) {
    showModal({ name: 'confirm', title, color: color || 'var(--coral)', body: h('p', { text, style: { fontSize: '17px', textAlign: 'center', margin: '6px 0' } }),
      foot: [
        h('button.btn', { onclick: () => { sfx('click'); closeModal(); } }, 'Cancel'),
        h('button.btn.coral', { onclick: () => { sfx('click'); closeModal(true); onYes(); } }, yesLabel),
      ] }, true);
  }

  function howToBody() {
    const rows = [
      ['food', 'Open the build bar at the bottom, pick a shop and click inside the mall to place it. Each shop needs free cells on one floor.'],
      ['transport', 'Stairs, escalators and elevators connect a floor with the one above. Floors nobody can reach stay empty.'],
      ['visitor', 'Visitors arrive by foot and by bus with needs (food, drinks, restroom, fun, a rest) and a shopping list. Give them what they want.'],
      ['heart', 'Happy visitors raise popularity, which brings more people and unlocks new shops, staff and adverts.'],
      ['staff', 'Janitors sweep litter, guards stop thieves, technicians repair breakdowns and the mascot cheers everyone up.'],
      ['finance', 'Bills are paid at midnight: upkeep, salaries, the building and loan interest. Go below -$10,000 and you are out of business.'],
      ['info', 'Click anything to inspect it: upgrade shops, change prices, train staff. Click litter to sweep it and fleeing thieves to catch them.'],
    ];
    const grid = h('div.howto');
    for (const r of rows) grid.append(img(r[0], '', 44), h('div', { text: r[1] }));
    const K = [['Drag', 'Pan the view'], ['Wheel', 'Zoom'], ['WASD', 'Pan'], ['F', 'Fit the mall'], ['Space', 'Pause'],
      ['1 2 3', 'Game speed'], ['R', 'Flip stairs'], ['Esc', 'Cancel / close']];
    const keys = h('div.keys');
    for (const k of K) keys.append(h('span.kbd', { text: k[0] }), h('span', { text: k[1] }));
    return h('div', null, grid, keys);
  }
  function showHowTo() {
    const fromMenu = !!(st.modal && st.modal.name === 'menu');
    showModal({ name: 'howto', title: 'How to play', sub: GAME_TAGLINE, color: 'var(--teal)', wide: true, body: howToBody(),
      onClose: fromMenu ? () => showMenu() : null,
      foot: [h('button.btn.teal', { onclick: () => { sfx('click'); closeModal(); } }, img('check'), fromMenu ? 'Back' : 'Got it')] }, fromMenu);
  }

  // ==========================================================
  // TITLE SCREEN
  // ==========================================================
  function soundToggles(cls) {
    const sb = h('button.btn.icon-btn' + (cls || ''), { tip: 'Sound effects' }), mb = h('button.btn.icon-btn' + (cls || ''), { tip: 'Music' });
    const paint = () => {
      const so = typeof Sfx !== 'undefined' && Sfx.soundOn, mo = typeof Sfx !== 'undefined' && Sfx.musicOn;
      sb.innerHTML = ''; sb.append(img(so ? 'sound' : 'mute')); setCls(sb, 'off', !so);
      mb.innerHTML = ''; mb.append(img(mo ? 'musicnote' : 'mute')); setCls(mb, 'off', !mo);
    };
    sb.onclick = () => { try { Sfx.unlock(); Sfx.setSound(!Sfx.soundOn); } catch (e) { /* ignore */ } paint(); sfx('click'); };
    mb.onclick = () => { try { Sfx.unlock(); Sfx.setMusic(!Sfx.musicOn); } catch (e) { /* ignore */ } paint(); sfx('click'); };
    paint();
    return [sb, mb];
  }
  function showTitle() {
    st.screen = 'title';
    resetGameUI();
    hideGameChrome();
    $('campaign').classList.add('hidden');
    try { Render.cinematic = true; Render.selected = null; Render.ghost = null; } catch (e) { /* ignore */ }
    layout();
    const el = $('title');
    el.innerHTML = '';
    const word = h('div.word');
    for (const ch of GAME_TITLE) word.append(h('span', { text: ch, style: { animationDelay: (Math.random() * 1.5).toFixed(2) + 's' } }));
    const bulbs = h('div.bulbs');
    for (let i = 0; i < 14; i++) bulbs.append(h('i'));
    const logo = h('div.logo', null, h('div.roof'), h('div.sign', null, word, bulbs), h('div', null, h('span.tag', { text: GAME_TAGLINE })));
    const btns = h('div.title-btns');
    const last = Game.lastSave();
    if (last) {
      const def = levelByKey(last);
      btns.append(h('button.btn.big.teal.has-sub', { onclick: () => { sfx('click'); play(last, false); } },
        h('span.lbl', null, img('play', '', 28), 'Continue'), h('span.cont-sub', { text: def ? def.name : '' })));
    }
    btns.append(
      h('button.btn.big' + (last ? '.sun' : '.teal'), { onclick: () => { sfx('click'); showCampaign(); } }, img('goal', '', 28), 'Campaign'),
      h('button.btn.big', { onclick: () => { sfx('click'); play('sandbox', !Game.hasSave('sandbox')); } }, img('upgrade', '', 28), 'Free Build'),
      h('button.btn.big', { onclick: () => { sfx('click'); showHowTo(); } }, img('question', '', 28), 'How to play'));
    el.append(logo, btns, h('div.corner', null, soundToggles()), h('div.corner-l', { text: 'An original mall tycoon. Click anywhere to wake the music.' }));
    el.classList.remove('hidden');
  }

  // ==========================================================
  // CAMPAIGN SELECT
  // ==========================================================
  const THEME_COL = { meadow: '#5cc46b', harbor: '#3d8bd9', desert: '#ff8c42', snow: '#7fb8d8', city: '#9d4edd' };
  function objText(o) {
    const t = o.target;
    switch (o.type) {
      case 'shops': return ['shop', 'Open ' + t + ' businesses'];
      case 'pop': return ['heart', 'Reach popularity ' + t];
      case 'dayIncome': return ['coin', 'Earn ' + fmtMoney(t) + ' in one day'];
      case 'dayVisitors': return ['visitor', t + ' visitors in one day'];
      case 'floors': return ['floor', 'Grow to ' + t + ' floors'];
      case 'cash': return ['cash', 'Bank ' + fmtMoney(t) + ', no loans'];
      default: return ['goal', o.type];
    }
  }
  // A little painted postcard of the level's town.
  function drawScene(cv, def) {
    const W = 300, H = 136, c = cv.getContext('2d');
    c.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    const R = mulberry32(hashStr(def.key));
    const th = def.theme;
    const SK = { meadow: ['#7ec8f0', '#d4f1ff'], harbor: ['#6fb6ea', '#dff4ff'], desert: ['#ff9a5a', '#ffe0a3'], snow: ['#9fc8e6', '#eef7ff'], city: ['#3a2b63', '#ff8fa3'] }[th] || ['#7ec8f0', '#d4f1ff'];
    c.fillStyle = Gfx.lin(c, 0, 0, 0, H, [[0, SK[0]], [1, SK[1]]]); c.fillRect(0, 0, W, H);
    const gy = 110;
    if (th === 'city') {
      for (let i = 0; i < 24; i++) Gfx.circ(c, R() * W, R() * 50, R() * 0.9 + 0.4, { fill: '#fff', stroke: null });
      Gfx.circ(c, 200, 26, 11, { fill: '#fff4d6', stroke: null });
    } else {
      Gfx.circ(c, th === 'desert' ? 70 : 214, th === 'desert' ? 46 : 52, 12, { fill: th === 'desert' ? '#fff1b8' : '#ffe066', stroke: null });
      for (let i = 0; i < 3; i++) { const x = R() * W, y = 14 + R() * 28; Gfx.ell(c, x, y, 16, 6, { fill: 'rgba(255,255,255,.85)', stroke: null }); Gfx.ell(c, x + 10, y - 4, 10, 6, { fill: 'rgba(255,255,255,.85)', stroke: null }); }
    }
    // backdrop
    if (th === 'meadow') {
      Gfx.ell(c, 40, gy + 6, 110, 44, { fill: '#8fd18a', stroke: null }); Gfx.ell(c, 220, gy + 10, 120, 50, { fill: '#7cc47a', stroke: null });
      for (let i = 0; i < 6; i++) { const x = 10 + R() * W, y = gy - 4 - R() * 10; c.fillStyle = '#7a5532'; c.fillRect(x - 1.5, y, 3, 8); Gfx.circ(c, x, y - 3, 7, { fill: '#3f9a4b', lw: 1.2 }); }
    } else if (th === 'harbor') {
      c.fillStyle = '#3d8bd9'; c.fillRect(0, 70, W, gy - 70);
      c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 1.5;
      for (let i = 0; i < 8; i++) { const x = R() * W, y = 76 + R() * 22; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + 5, y - 3, x + 10, y); c.stroke(); }
      Gfx.poly(c, [244, 82, 274, 82, 270, 88, 248, 88], { fill: "#fff", lw: 1.2 }); Gfx.poly(c, [258, 81, 258, 58, 272, 80], { fill: '#ff6b6b', lw: 1.2 });
      Gfx.poly(c, [26, gy, 30, 52, 40, 52, 44, gy], { fill: '#fff', lw: 1.3 });
      for (let y = 60; y < gy; y += 14) { c.fillStyle = '#e84855'; c.fillRect(29 + (y - 52) * 0.04, y, 14 - (y - 52) * 0.08, 6); }
      Gfx.box(c, 28, 44, 14, 9, { fill: '#ffd23f', lw: 1.3, r: 2 }); Gfx.poly(c, [26, 44, 35, 36, 44, 44], { fill: '#3b2f45', lw: 1.2 });
    } else if (th === 'desert') {
      Gfx.poly(c, [0, gy, 10, 62, 60, 62, 72, gy], { fill: '#d8653a', lw: 1.3 }); Gfx.poly(c, [170, gy, 182, 54, 226, 54, 240, gy], { fill: '#c9542d', lw: 1.3 });
      for (const x of [96, 248]) { Gfx.box(c, x - 3, gy - 24, 6, 24, { fill: '#4f9a4b', lw: 1.2, r: 3 }); Gfx.box(c, x - 10, gy - 18, 5, 10, { fill: '#4f9a4b', lw: 1.2, r: 2.5 }); Gfx.box(c, x + 5, gy - 21, 5, 9, { fill: '#4f9a4b', lw: 1.2, r: 2.5 }); }
    } else if (th === 'snow') {
      Gfx.poly(c, [-10, gy, 50, 34, 110, gy], { fill: '#e8f2fb', lw: 1.3 }); Gfx.poly(c, [130, gy, 200, 26, 270, gy], { fill: '#dbe9f6', lw: 1.3 });
      Gfx.poly(c, [36, 47, 50, 34, 64, 47, 56, 44, 50, 48, 44, 44], { fill: '#fff', stroke: null });
      for (let i = 0; i < 7; i++) { const x = R() * W, y = gy - R() * 6; Gfx.poly(c, [x, y - 20, x - 7, y, x + 7, y], { fill: '#2e7d5b', lw: 1.1 }); }
      for (let i = 0; i < 30; i++) Gfx.circ(c, R() * W, R() * gy, 1.2, { fill: '#fff', stroke: null });
    } else if (th === 'city') {
      for (let i = 0; i < 16; i++) {
        const x = i * 20 - 6 + R() * 6, bh = 24 + R() * 56, bw = 16 + R() * 8;
        Gfx.box(c, x, gy - bh, bw, bh, { fill: i % 2 ? '#4a3a78' : '#3a2d60', lw: 1.1 });
        for (let wy = gy - bh + 5; wy < gy - 6; wy += 7) for (let wx = x + 3; wx < x + bw - 3; wx += 5) if (R() < 0.45) { c.fillStyle = '#ffd86b'; c.fillRect(wx, wy, 2.5, 3); }
      }
      Gfx.box(c, 182, 40, 40, 12, { fill: '#ff4fa3', lw: 1.2, r: 4 });
    }
    // ground + the mall
    c.fillStyle = { meadow: '#6dbb5e', harbor: '#e9d8a6', desert: '#e8b86a', snow: '#f4f8fc', city: '#5b5470' }[th] || '#6dbb5e';
    c.fillRect(0, gy, W, H - gy);
    c.fillStyle = '#b9b0a3'; c.fillRect(0, gy, W, 4);
    const floors = Math.min(def.maxFloors, 6), fh = Math.min(13, 60 / floors), bw = 96 + def.cols * 1.1, bx = 150 - bw / 2;
    const top = gy - floors * fh;
    Gfx.box(c, bx - 3, top - 4, bw + 6, floors * fh + 4, { fill: '#fff7e6', lw: 1.6, r: 2 });
    const SH = ['#ff6b6b', '#ffd23f', '#2ec4b6', '#9d4edd', '#ff8c42', '#4cc9f0', '#5cc46b', '#ff7eb6'];
    for (let f = 0; f < floors; f++) {
      const y = gy - (f + 1) * fh;
      let x = bx + 2;
      while (x < bx + bw - 6) {
        const w = 8 + Math.floor(R() * 3) * 6;
        const ww = Math.min(w, bx + bw - 2 - x);
        c.fillStyle = SH[Math.floor(R() * SH.length)]; c.fillRect(x, y + 2, ww - 2, fh - 4);
        c.fillStyle = 'rgba(255,255,255,.5)'; c.fillRect(x + 1, y + 3, ww - 4, 2);
        x += ww;
      }
      c.fillStyle = '#3b2f45'; c.fillRect(bx - 3, y - 1, bw + 6, 1.6);
    }
    Gfx.box(c, 150 - 28, top - 16, 56, 11, { fill: THEME_COL[th] || '#2ec4b6', lw: 1.4, r: 3 });
    Gfx.text(c, def.name.toUpperCase(), 150, top - 10.3, { size: 6.5, weight: 700, fill: '#fff', maxW: 48 });
    if (th === 'city') { c.fillStyle = 'rgba(40,20,70,.18)'; c.fillRect(0, 0, W, H); }
    if (th === 'snow') { c.fillStyle = '#fff'; c.fillRect(bx - 4, top - 6, bw + 8, 3); }
  }
  function sceneCanvas(def) {
    const cv = h('canvas', { width: 600, height: 272 });
    try { drawScene(cv, def); } catch (e) { /* plain card is fine */ }
    return cv;
  }
  function starRow(n, max, size) {
    const r = h('div.stars');
    for (let i = 0; i < (max || 3); i++) r.append(img('star', i < n ? '' : 'off', size || 22));
    return r;
  }
  function showCampaign() {
    st.screen = 'campaign';
    $('title').classList.add('hidden');
    const el = $('campaign');
    el.innerHTML = '';
    const prog = Game.progress();
    const grid = h('div.levels');
    const all = LEVELS.concat([SANDBOX]);
    all.forEach((def, i) => {
      const unlocked = Game.levelUnlocked(def.key), p = prog[def.key], has = Game.hasSave(def.key);
      const card = h('div.lvl' + (unlocked ? '' : '.locked') + (p ? '.done' : ''), { style: { animationDelay: (i * 0.06) + 's' } });
      const scene = h('div.scene', null, sceneCanvas(def), h('div.num', { text: def.sandbox ? '' : String(i + 1) }));
      if (def.sandbox) scene.querySelector('.num').append(img('upgrade', '', 20));
      if (!def.sandbox) scene.append(starRow(p ? p.stars : 0, 3, 20));
      if (!unlocked) scene.append(h('div.lockcov', null, img('lock', '', 40), 'Finish ' + LEVELS[i - 1].name + ' first'));
      const info = h('div.info', null, h('h3', { text: def.name }), h('div.blurb', { text: def.blurb }));
      info.append(h('div.facts', null,
        h('span.chip', null, img('cash', '', 16), fmtMoney(def.money)),
        h('span.chip', null, img('floor', '', 16), def.maxFloors + ' floors'),
        def.par ? h('span.chip', { tip: 'Finish by this day for three stars' }, img('clock', '', 16), 'Par day ' + def.par) : null));
      if (def.objectives.length) {
        const ul = h('ul');
        for (const o of def.objectives) { const t = objText(o); ul.append(h('li', null, img(t[0], '', 16), t[1])); }
        info.append(ul);
      }
      const acts = h('div.acts');
      if (unlocked) {
        if (has) {
          acts.append(h('button.btn.teal', { onclick: () => { sfx('click'); play(def.key, false); } }, img('play', '', 20), 'Continue'));
          acts.append(h('button.btn.coral.small', { tip: 'Start this town again from day 1', onclick: () => {
            sfx('click');
            confirmModal('Start over?', 'Your saved progress in ' + def.name + ' will be lost.', 'Start over', () => { Game.deleteSave(def.key); play(def.key, true); });
          } }, 'Restart'));
        } else {
          acts.append(h('button.btn.teal', { onclick: () => { sfx('click'); play(def.key, true); } }, img('play', '', 20), p ? 'Play again' : 'Play'));
        }
      } else acts.append(h('button.btn', { disabled: true }, img('lock', '', 20), 'Locked'));
      info.append(acts);
      card.append(scene, info);
      grid.append(card);
    });
    const total = LEVELS.reduce((a, l) => a + ((prog[l.key] && prog[l.key].stars) || 0), 0);
    el.append(h('div.camp-head', null,
      h('button.btn', { onclick: () => { sfx('click'); el.classList.add('hidden'); showTitle(); } }, img('home', '', 22), 'Back'),
      h('h1', null, 'Campaign', h('small', { text: 'Five towns, each a little bigger. Stars earned: ' + total + ' / ' + LEVELS.length * 3 })),
      h('div.corner-inline', null, soundToggles())),
    grid);
    el.classList.remove('hidden');
    el.scrollTop = 0;
  }

  // ==========================================================
  // entering / leaving a game
  // ==========================================================
  function play(key, fresh) {
    try { Sfx.unlock(); } catch (e) { /* ignore */ }
    let ok = false;
    if (!fresh && Game.hasSave(key)) ok = Game.load(key);
    if (!ok) ok = Game.newGame(key);
    if (!ok || !Game.s) { toast('Could not start that level', 'bad'); return; }
    enterGame(!!fresh || !Game.s.history.length && Game.s.day === 1 && !Game.s.items.length);
  }
  function enterGame(isNew) {
    st.screen = 'game';
    closeModal(true); st.modalQueue = [];
    $('title').classList.add('hidden');
    $('campaign').classList.add('hidden');
    resetGameUI();
    try { Render.cinematic = false; Render.selected = null; Render.ghost = null; Render.resize(); Render.fit(); } catch (e) { console.error(e); }
    $('hud').classList.remove('hidden');
    $('buildbar').classList.remove('hidden');
    st.moneyShown = Game.s.money; st.moneyLast = Game.s.money;
    st.hud = {};
    st.lastSpeed = 1;
    buildDock();
    layout();
    try { Render.fit(); } catch (e) { /* ignore */ }
    const def = Game.levelDef();
    banner(Game.s.mallName, def && def.blurb, 'home', isNew ? (def && def.sandbox ? 'Free build' : 'New mall') : 'Day ' + Game.s.day);
    if (isNew && def && !def.sandbox) {
      setTimeout(() => {
        if (st.screen === 'game' && Game.s && Game.s.day === 1 && Game.s.items.length === 0)
          tip('Welcome to ' + def.name + '! Open Food or Stores below and click inside the mall to place your first shop. A restroom keeps visitors happy, too.', 'Advisor Pip');
      }, 1400);
    }
  }
  function quitToTitle() {
    try { Game.save(); } catch (e) { /* ignore */ }
    closeModal(true); st.modalQueue = [];
    try { Game.startDemo(); } catch (e) { console.error(e); }
    showTitle();
  }
  function hideGameChrome() {
    for (const id of ['hud', 'buildbar', 'panel', 'inspector', 'tip', 'banner', 'placeHint']) $(id).classList.add('hidden');
    $('toasts').innerHTML = '';
  }
  function resetGameUI() {
    cancelPlacing(true);
    closeTray();
    closePanel();
    closeInspector();
    st.follow = null;
    st.keys = {};
  }

  // ==========================================================
  // HUD (top bar)
  // ==========================================================
  function initHUD() {
    for (const im of document.querySelectorAll('#ui img[data-icon]')) im.src = iconURL(im.dataset.icon, 32);
    for (const b of $('speedGroup').querySelectorAll('button')) {
      b.addEventListener('click', () => { const n = +b.dataset.speed; setSpeed(n); });
    }
    $('btnGoals').onclick = () => { sfx('click'); togglePanel('goals'); };
    $('btnFinance').onclick = () => { sfx('click'); togglePanel('finance'); };
    $('btnMenu').onclick = () => { sfx('click'); showMenu(); };
    $('hudEvent').onclick = () => {
      const ev = Game.eventDef();
      if (ev && ev.title) banner(ev.title, ev.text, EVENT_ICON[Game.s.event.key], 'Today');
    };
  }
  function setSpeed(n) {
    if (!Game.s || Game.s.demo) return;
    if (n > 0) st.lastSpeed = n;
    if (Game.speed === n) { sfx('click'); return; }
    Game.setSpeed(n);
  }
  function updateHUD(dt) {
    const s = Game.s, H = st.hud;
    if (!s) return;
    // money ticks towards the real value
    const m = s.money;
    if (st.moneyLast === null) { st.moneyLast = m; st.moneyShown = m; }
    if (m !== st.moneyLast) {
      const d = m - st.moneyLast;
      if (Math.abs(d) >= 1) {
        const pill = $('hudMoney');
        pill.classList.remove('up', 'down'); pill.classList.add(d > 0 ? 'up' : 'down');
        st.moneyFlashT = 0.5;
        if (Math.abs(d) >= 100) { const v = $('hudMoneyVal'); v.classList.remove('bump'); void v.offsetWidth; v.classList.add('bump'); }
      }
      st.moneyLast = m;
    }
    if (st.moneyFlashT > 0) { st.moneyFlashT -= dt; if (st.moneyFlashT <= 0) $('hudMoney').classList.remove('up', 'down'); }
    const diff = m - st.moneyShown;
    st.moneyShown = Math.abs(diff) < 1 ? m : st.moneyShown + diff * Math.min(1, dt * 7);
    const ms = fmtMoney(st.moneyShown);
    if (H.money !== ms) { H.money = ms; $('hudMoneyVal').textContent = ms; setCls($('hudMoney'), 'neg', m < 0); }
    const pop = Math.floor(s.popularity);
    if (H.pop !== pop) { H.pop = pop; $('hudPopVal').textContent = pop; $('hudPopFill').style.width = clamp(s.popularity, 0, 100) + '%'; }
    const vis = Game.visitors.length;
    if (H.vis !== vis) { H.vis = vis; $('hudVisVal').textContent = vis; }
    const day = 'Day ' + s.day;
    if (H.day !== day) { H.day = day; $('hudDay').textContent = day; }
    const tm = fmtClock(s.minute);
    if (H.time !== tm) { H.time = tm; $('hudTime').textContent = tm; }
    const open = Game.isOpen();
    if (H.open !== open) {
      H.open = open;
      const b = $('hudOpen');
      b.textContent = open ? 'Open' : 'Closed';
      b.className = 'badge ' + (open ? 'open' : 'closed');
    }
    const wx = s.weather === 'rain' ? 'rain' : s.weather === 'snow' ? 'snow' : (s.minute < 6 * 60 || s.minute > 20.5 * 60 ? 'zzz' : 'sun');
    if (H.wx !== wx) { H.wx = wx; $('hudWeather').src = iconURL(wx, 32); }
    const evk = s.event ? s.event.key : '';
    if (H.ev !== evk) {
      H.ev = evk;
      const e = $('hudEvent');
      if (evk && EVENTS[evk]) {
        e.classList.remove('hidden');
        e.querySelector('img').src = iconURL(EVENT_ICON[evk] || 'star', 32);
        $('hudEventVal').textContent = EVENTS[evk].title;
        e.dataset.tip = EVENTS[evk].title + ': ' + EVENTS[evk].text;
      } else e.classList.add('hidden');
    }
    const sp = Game.speed;
    if (H.speed !== sp) {
      H.speed = sp;
      for (const b of $('speedGroup').querySelectorAll('button')) setCls(b, 'active', +b.dataset.speed === sp);
    }
  }

  // ==========================================================
  // BUILD BAR + TRAY
  // ==========================================================
  function buildDock() {
    const d = $('dock');
    d.innerHTML = '';
    BUILD_CATS.forEach(cat => {
      d.append(h('button.btn', { 'data-cat': cat.key, tip: cat.label, onclick: () => { sfx('click'); toggleTray(cat.key); } },
        img(cat.icon, '', 40), h('span', { text: cat.label })));
    });
    d.append(h('div.sep'));
    d.append(h('button.btn', { 'data-panel': 'staff', tip: 'Hire and manage staff', onclick: () => { sfx('click'); togglePanel('staff'); } }, img('staff', '', 40), h('span', { text: 'Staff' })));
    d.append(h('button.btn', { 'data-panel': 'ads', tip: 'Advertise to bring more visitors', onclick: () => { sfx('click'); togglePanel('ads'); } }, img('ads', '', 40), h('span', { text: 'Marketing' })));
    const fb = h('button.btn.floor-btn', { id: 'btnFloor', onclick: onAddFloor }, img('floor', '', 40), h('span.lbl', { text: 'Add Floor' }), h('span.cost', { text: '' }));
    d.append(fb);
    refreshDock();
  }
  function refreshDock() {
    const s = Game.s;
    if (!s) return;
    for (const b of $('dock').querySelectorAll('[data-cat]')) setCls(b, 'active', st.cat === b.dataset.cat);
    for (const b of $('dock').querySelectorAll('[data-panel]')) setCls(b, 'active', st.panel === b.dataset.panel);
    const fb = $('btnFloor');
    if (!fb) return;
    const max = s.floors >= s.maxFloors, cost = Game.floorCost();
    const confirm = st.floorConfirmT > 0;
    setText(fb.querySelector('.lbl'), max ? 'Top floor' : confirm ? 'Sure?' : 'Add Floor');
    setText(fb.querySelector('.cost'), max ? s.floors + ' / ' + s.maxFloors : fmtMoney(cost));
    fb.disabled = max;
    setCls(fb, 'sun', confirm);
    setCls(fb, 'pulse', confirm);
    setCls(fb, 'poor', !max && s.money < cost);
    fb.dataset.tip = max ? 'This building cannot go any higher' : 'Grow to ' + (s.floors + 1) + ' of ' + s.maxFloors + ' floors for ' + fmtMoney(cost) + ' (click twice)';
  }
  function onAddFloor() {
    const s = Game.s;
    if (!s) return;
    if (st.floorConfirmT <= 0) { sfx('click'); st.floorConfirmT = 3; refreshDock(); return; }
    st.floorConfirmT = 0;
    if (act(Game.addFloor())) {
      toast(floorName(s.floors - 1) + ' is ready. Connect it with stairs!', 'good');
      try { Render.fit(); } catch (e) { /* ignore */ }
    }
    refreshDock();
  }

  function toggleTray(cat) {
    if (st.cat === cat) { closeTray(); return; }
    openTray(cat);
  }
  function openTray(cat) {
    closePanel();
    st.cat = cat;
    const def = BUILD_CATS.find(b => b.key === cat);
    setText($('trayTitle'), def ? def.label : cat);
    $('trayDesc').innerHTML = '';
    $('trayDesc').append(h('span', { text: 'Hover a card for details. Click it, then click in the mall to build.' }));
    const box = $('trayCards');
    box.innerHTML = '';
    const types = Object.keys(ITEMS).filter(t => ITEMS[t].cat === cat).sort((a, b) => (ITEMS[a].unlock - ITEMS[b].unlock) || (ITEMS[a].cost - ITEMS[b].cost));
    for (const t of types) box.append(makeCard(t));
    $('tray').classList.remove('hidden');
    refreshTray();
    refreshDock();
    layout();
    keepMallInView();
  }
  // Slide the camera up when the tray would hide the ground floor.
  function keepMallInView() {
    try {
      const tray = $('tray');
      if (tray.classList.contains('hidden') || !Game.s) return;
      const bb = $('buildbar');      // layout box, not the tray's (it is still animating in)
      const top = bb.offsetTop - 16;
      const street = Render.worldToScreen(World.BW() / 2, 0).y;
      if (street > top) Render.pan(0, top - street);
      // the camera clamp may stop the pan short: then frame the whole mall above the tray
      if (Render.worldToScreen(World.BW() / 2, 0).y > top + 12) Render.fit();
    } catch (e) { /* ignore */ }
  }
  function closeTray() {
    if (!st.cat) return;
    st.cat = null;
    $('tray').classList.add('hidden');
    cancelPlacing(true);
    refreshDock();
    layout();
  }
  function servesInfo(d) {
    const out = [];
    if (d.serves) for (const k in d.serves) if (d.serves[k] > 0) out.push([k, NEEDS[k] ? NEEDS[k].label : k]);
    if (d.sells) out.push([d.sells, WISHES[d.sells] ? WISHES[d.sells].label : d.sells]);
    if (d.atm) out.push(['cash', 'Cash']);
    if (d.bin) out.push(['trash', 'Less litter']);
    if (d.appeal && !d.serves && !d.sells) out.push(['happy', 'Appeal +' + d.appeal]);
    if (d.cat === 'transport') out.push(['arrowup', 'Up one floor']);
    return out;
  }
  function makeCard(type) {
    const d = ITEMS[type];
    const size = h('span.size', { tip: d.w + ' cells wide' });
    for (let i = 0; i < d.w; i++) size.append(h('i'));
    const sv = servesInfo(d);
    const serves = h('div.serves');
    for (const [k] of sv.slice(0, 3)) serves.append(img(k, '', 20));
    if (sv.length) serves.append(h('span', { text: sv.map(x => x[1]).join(', ') }));
    const card = h('button.card', { 'data-type': type },
      h('div.thumb', null, h('img', { src: thumbURL(type, 120, 78), alt: '' })),
      h('div.nm', { text: d.name }),
      h('div.row', null, h('span.price', { text: fmtMoney(d.cost) }), size),
      serves);
    card.addEventListener('pointerenter', () => showDesc(type));
    card.addEventListener('focus', () => showDesc(type));
    card.addEventListener('pointerdown', () => showDesc(type));
    card.addEventListener('click', () => {
      if (!Game.isUnlocked('item', type)) { sfx('error'); toast(d.name + ' unlocks at popularity ' + d.unlock + '.', 'bad'); return; }
      if (st.placing === type) { sfx('click'); cancelPlacing(); return; }
      sfx('click');
      startPlacing(type);
    });
    return card;
  }
  function showDesc(type) {
    const d = ITEMS[type], el = $('trayDesc');
    el.innerHTML = '';
    const bits = [];
    if (d.price) bits.push(fmtMoney(d.price) + ' per visit');
    if (d.cap) bits.push(plural(d.cap, 'customer') + ' at once');
    bits.push(fmtMoney(d.upkeep || 0) + '/day upkeep');
    el.append(h('b', { text: d.name + ': ' }), h('span', { text: d.desc + ' ' }), h('span.muted', { text: '(' + bits.join(' · ') + ')' }));
    if (!Game.isUnlocked('item', type)) el.append(h('b', { text: ' Unlocks at popularity ' + d.unlock + '.' }));
  }
  function refreshTray() {
    if (!st.cat || !Game.s) return;
    const money = Game.s.money;
    for (const card of $('trayCards').children) {
      const type = card.dataset.type, d = ITEMS[type];
      const unl = Game.isUnlocked('item', type);
      setCls(card, 'locked', !unl);
      setCls(card, 'poor', unl && money < d.cost);
      setCls(card, 'selected', st.placing === type);
      let lk = card.querySelector('.lock');
      if (!unl && !lk) {
        lk = h('div.lock', null, img('lock', '', 30), h('span.need', null, img('heart', '', 16), 'Popularity ' + d.unlock));
        card.append(lk);
      } else if (unl && lk) lk.remove();
      card.dataset.tip = unl ? (money < d.cost ? 'Not enough money yet' : '') : 'Needs popularity ' + d.unlock;
      if (!card.dataset.tip) delete card.dataset.tip;
    }
  }

  // ---------- placement ----------
  function startPlacing(type) {
    st.placing = type;
    st.flip = false;
    st.ghostSet = false;
    closeInspector();
    try { Render.ghost = null; } catch (e) { /* ignore */ }
    if (st.lastPointer && st.lastPointer.type === 'mouse') updateGhost(st.lastPointer.x, st.lastPointer.y);
    $('game').classList.add('placing');
    document.body.classList.add('placing');
    showPlaceHint();
    refreshTray();
  }
  function cancelPlacing(silent) {
    if (!st.placing) return;
    st.placing = null;
    try { Render.ghost = null; } catch (e) { /* ignore */ }
    $('game').classList.remove('placing');
    document.body.classList.remove('placing');
    $('placeHint').classList.add('hidden');
    if (!silent) refreshTray();
    if (!silent) sfx('click');
  }
  function showPlaceHint() {
    const type = st.placing, d = ITEMS[type], el = $('placeHint');
    el.innerHTML = '';
    const touch = st.lastPointer && st.lastPointer.type === 'touch';
    el.append(h('span', null, touch ? 'Tap to aim, tap again to build ' : 'Click to build ', h('b', { text: d.name }), ' for ' + fmtMoney(d.cost)));
    if (d.cat === 'transport' && type !== 'elevator') el.append(h('span', null, h('span.k', { text: 'R' }), 'flip'));
    el.append(h('span', null, h('span.k', { text: 'Esc' }), 'cancel'));
    if (d.cat === 'transport' && type !== 'elevator') el.append(h('button.btn.small', { onclick: () => { flipGhost(); } }, img('flip', '', 18), 'Flip'));
    el.append(h('button.btn.small.coral', { onclick: () => cancelPlacing() }, img('cross', '', 18), 'Cancel'));
    el.classList.remove('hidden');
  }
  function flipGhost() {
    if (!st.placing) return;
    const t = st.placing;
    if (t !== 'stairs' && t !== 'escalator') return;
    st.flip = !st.flip;
    sfx('click');
    try { if (Render.ghost) Render.ghost.flip = st.flip; } catch (e) { /* ignore */ }
  }
  // Where would the item go for a pointer at (px, py)?
  function placeAt(px, py) {
    const s = Game.s, type = st.placing, d = ITEMS[type];
    let p;
    try { p = Render.screenToWorld(px, py); } catch (e) { return null; }
    let floor = clamp(World.floorAt(p.y), 0, s.floors - 1);
    let col = Math.round(p.x / CELL - d.w / 2);
    col = clamp(col, 0, Math.max(0, s.cols - d.w));
    if (type === 'elevator') {
      // snap to a shaft right above or below so sections stack into one shaft
      for (const it of s.items) {
        if (it.type === 'elevator' && Math.abs(it.floor - floor) === 1 && Math.abs(it.col - col) <= 1) { col = it.col; break; }
      }
    }
    return { type, floor, col, flip: st.flip };
  }
  function updateGhost(px, py) {
    if (!st.placing || !Game.s) return;
    const g = placeAt(px, py);
    if (!g) return;
    try { Render.ghost = g; } catch (e) { /* ignore */ }
    st.ghostSet = true;
  }
  function placeGhost() {
    const g = Render.ghost;
    if (!g || !st.placing) return;
    const res = Game.build(g.type, g.floor, g.col, g.flip);
    if (act(res)) {
      // stay in placement mode so several can be placed
      if (Game.s.money < ITEMS[g.type].cost) { toast('Out of money for another ' + ITEMS[g.type].name + '.', 'info'); cancelPlacing(true); refreshTray(); }
    }
  }

  // ==========================================================
  // INSPECTOR (items, visitors, staff)
  // ==========================================================
  function closeInspector() {
    st.insp = null;
    st.follow = null;
    $('inspector').classList.add('hidden');
    $('inspector').innerHTML = '';
    try { Render.selected = null; } catch (e) { /* ignore */ }
    layout();
  }
  function panelHead(title, sub, iconNode, color, onClose) {
    const ic = iconNode && iconNode.tagName === 'CANVAS' ? iconNode : iconNode;
    if (ic) ic.classList.add('p-ico');
    const t = h('h2', { text: title }), sb = h('div.sub', { text: sub || '' });
    const head = h('div.p-head', { style: { '--hd': color || 'var(--teal)' } }, ic, h('div', { style: { minWidth: 0 } }, t, sb),
      h('button.btn.close-x', { tip: 'Close (Esc)', onclick: () => { sfx('click'); onClose(); } }, img('cross')));
    head._t = t; head._sub = sb;
    return head;
  }
  function kv(label, iconName) {
    const v = h('span.v');
    const row = h('div.kv', null, h('span.k', null, iconName ? img(iconName, '', 18) : null, label), v);
    row._v = v;
    return row;
  }
  function openInspector(kind, ref) {
    if (!ref) return;
    st.follow = null;
    const el = $('inspector');
    el.innerHTML = '';
    el.classList.remove('hidden');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    st.insp = { kind, ref, r: {} };
    try { Render.selected = { kind, ref }; } catch (e) { /* ignore */ }
    if (kind === 'item') buildItemInspector(el, ref);
    else if (kind === 'visitor') buildVisitorInspector(el, ref);
    else if (kind === 'staff') buildStaffInspector(el, ref);
    refreshInspector();
    layout();
  }
  function stillThere() {
    const I = st.insp;
    if (!I || !Game.s) return false;
    if (I.kind === 'item') return Game.s.items.indexOf(I.ref) >= 0;
    if (I.kind === 'visitor') return !I.ref.gone && Game.visitors.indexOf(I.ref) >= 0;
    if (I.kind === 'staff') return !I.ref.gone && Game.staff.indexOf(I.ref) >= 0;
    return false;
  }

  // ----- item -----
  function buildItemInspector(el, it) {
    const d = ITEMS[it.type], R = st.insp.r;
    const isBiz = d.price > 0 || d.cap !== undefined;
    el.append(panelHead(d.name, catLabel(d.cat) + ' · ' + floorName(it.floor), img(catIcon(d.cat)), 'var(--teal)', closeInspector));
    const body = h('div.p-body');
    el.append(body);
    const pic = h('div.ins-pic', null, h('img', { src: thumbURL(it.type, 96, 80), alt: '' }));
    R.stars = h('div.stars');
    R.chips = h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } });
    const meta = h('div.ins-meta', null, Game.canUpgrade(it) || it.level > 1 ? R.stars : null, R.chips);
    body.append(h('div.sec', null, h('div.ins-top', null, pic, meta)));
    // broken
    R.broken = h('div.sec.hidden', null, h('div.thief-alert', { text: 'Out of order! Visitors cannot use it until it is repaired.' }));
    R.repair = h('button.btn.sun.wide', { onclick: () => { act(Game.repair(it)); refreshInspector(); } }, img('wrench'), h('span', { text: 'Repair' }));
    R.broken.append(R.repair);
    body.append(R.broken);
    // numbers
    const box = h('div.box');
    R.kv = {};
    const rows = [];
    if (d.cat === 'transport') {
      rows.push(['conn', 'Connects', 'arrowup']);
      if (it.type === 'elevator') rows.push(['wait', 'Waiting', 'visitor'], ['ride', 'Riding', 'transport']);
    } else if (isBiz) {
      if (d.price) rows.push(['inc', 'Income today', 'coin'], ['tot', 'Income all time', 'cash']);
      rows.push(['srv', 'Customers today', 'visitor'], ['in', 'Inside now', 'shop'], ['q', 'In line', 'clock']);
      if (d.price) rows.push(['price', 'Price per visit', 'coin']);
    } else {
      rows.push(['eff', 'Effect', d.bin ? 'trash' : 'happy']);
    }
    rows.push(['up', 'Upkeep per day', 'finance']);
    for (const r of rows) { const row = kv(r[1], r[2]); R.kv[r[0]] = row._v; box.append(row); }
    body.append(h('div.sec', null, h('div.sec-t', null, img('info', '', 18), 'Numbers'), box));
    // price policy
    if (d.price > 0) {
      R.seg = h('div.seg');
      [[-1, 'Cheap', 'cheap'], [0, 'Normal', ''], [1, 'Premium', 'prem']].forEach(([p, label, cls]) => {
        const b = h('button' + (cls ? '.' + cls : ''), { 'data-p': p, text: label, onclick: () => { act(Game.setPolicy(it, p)); refreshInspector(); } });
        R.seg.append(b);
      });
      R.policyNote = h('div.note');
      body.append(h('div.sec', null, h('div.sec-t', null, img('coin', '', 18), 'Prices'), R.seg, R.policyNote));
    }
    // actions
    const acts = h('div.sec');
    if (Game.canUpgrade(it) || (d.cap !== undefined && d.cat !== 'decor' && d.cat !== 'transport')) {
      R.upg = h('button.btn.teal.wide', { onclick: () => { act(Game.upgrade(it)); refreshInspector(); } }, img('upgrade'), h('span', { text: 'Upgrade' }));
      R.upgNote = h('div.note');
      acts.append(R.upg, R.upgNote);
    }
    R.demo = h('div', { style: { marginTop: '10px' } });
    acts.append(R.demo);
    body.append(acts);
    demolishButton(it);
  }
  function demolishButton(it) {
    const R = st.insp.r, box = R.demo;
    box.innerHTML = '';
    R.demoConfirm = false;
    const b = h('button.btn.coral.wide', { onclick: () => {
      sfx('click');
      R.demoConfirm = true;
      box.innerHTML = '';
      R.demoQ = h('span.q');
      box.append(h('div.confirm', null, R.demoQ,
        h('button.btn.small', { onclick: () => { sfx('click'); demolishButton(it); } }, 'Keep'),
        h('button.btn.small.coral', { onclick: () => { const res = Game.demolish(it); if (act(res)) { toast('Demolished. ' + fmtMoney(res.refund || 0) + ' refunded.', 'info'); closeInspector(); } } }, img('bulldoze', '', 18), 'Demolish')));
      refreshInspector();
    } }, img('bulldoze'), h('span', { text: 'Demolish' }));
    R.demoBtn = b;
    box.append(b);
  }
  function refreshItem(it) {
    const d = ITEMS[it.type], R = st.insp.r, s = Game.s;
    // stars
    if (R.stars) {
      const sig = 'L' + it.level;
      if (R.stars._sig !== sig) { R.stars._sig = sig; R.stars.innerHTML = ''; for (let i = 0; i < TUNE.MAX_LEVEL; i++) R.stars.append(img('star', i < it.level ? '' : 'off', 22)); }
    }
    const chipSig = [it.broken, it.policy, it.level].join();
    if (R.chips._sig !== chipSig) {
      R.chips._sig = chipSig; R.chips.innerHTML = '';
      if (it.broken) R.chips.append(h('span.chip.bad', null, img('alert', '', 16), 'Broken'));
      else if (d.cat !== 'decor') R.chips.append(h('span.chip.good', null, img('check', '', 16), 'Working'));
      if (d.price > 0 && it.policy) R.chips.append(h('span.chip.sun', { text: it.policy < 0 ? 'Cheap prices' : 'Premium prices' }));
      if (d.tier) R.chips.append(h('span.chip', { text: ['Budget', 'Mid-range', 'Luxury'][d.tier - 1] }));
      if (d.w) R.chips.append(h('span.chip', { text: d.w + ' wide' }));
    }
    R.broken.classList.toggle('hidden', !it.broken);
    if (it.broken) {
      setText(R.repair.querySelector('span'), 'Repair now (' + fmtMoney(Game.repairCost(it)) + ')');
      R.repair.disabled = s.money < Game.repairCost(it);
    }
    const K = R.kv;
    if (K.conn) setText(K.conn, it.type === 'elevator' ? shaftText(it) : floorShort(it.floor) + ' and ' + floorShort(it.floor + 1));
    if (K.wait || K.ride) {
      const sh = Game.shafts.find(x => x.items ? x.items.indexOf(it) >= 0 : x.col === it.col);
      setText(K.wait, sh ? String(sh.waiting.length) : '0');
      setText(K.ride, sh && sh.car ? sh.car.riders.length + ' / ' + ITEMS.elevator.carCap : '0');
    }
    if (K.inc) setText(K.inc, fmtMoney(it.incomeToday));
    if (K.tot) setText(K.tot, fmtMoney(it.incomeTotal));
    if (K.srv) setText(K.srv, String(it.servedToday));
    if (K.in) setText(K.in, it.inside.length + ' / ' + Game.capOf(it));
    if (K.q) setText(K.q, String(it.queue.length));
    if (K.price) setText(K.price, fmtMoney(Game.priceOf(it)));
    if (K.eff) setText(K.eff, d.bin ? 'Fewer litter drops nearby' : d.serves ? 'Rest for ' + plural(d.cap, 'visitor') : 'Appeal +' + (d.appeal || 0));
    if (K.up) setText(K.up, fmtMoney((d.upkeep || 0) * (1 + 0.5 * (it.level - 1))));
    if (R.seg) {
      for (const b of R.seg.children) setCls(b, 'on', +b.dataset.p === (it.policy || 0));
      setText(R.policyNote, it.policy < 0 ? 'Cheap: 20% lower prices. Happier visitors and impulse buys.' :
        it.policy > 0 ? 'Premium: 25% higher prices. Some visitors refuse to pay that much.' : 'Normal prices.');
    }
    if (R.upg) {
      const can = Game.canUpgrade(it), cost = Game.upgradeCost(it);
      setText(R.upg.querySelector('span'), can ? 'Upgrade to level ' + (it.level + 1) + ' (' + fmtMoney(cost) + ')' : 'Top level reached');
      R.upg.disabled = !can || s.money < cost;
      setText(R.upgNote, can ? 'More customers at once, faster service, higher prices' + (s.money < cost ? ' — need ' + fmtMoney(cost - s.money) + ' more.' : '.') : 'This shop is as good as it gets.');
    }
    if (R.demoConfirm && R.demoQ) setText(R.demoQ, 'Get back ' + fmtMoney(Game.sellValue(it)) + '?');
  }
  function shaftText(it) {
    const s = Game.s;
    let lo = it.floor, hi = it.floor;
    while (s.items.some(o => o.type === 'elevator' && o.col === it.col && o.floor === lo - 1)) lo--;
    while (s.items.some(o => o.type === 'elevator' && o.col === it.col && o.floor === hi + 1)) hi++;
    return lo === hi ? 'Add a section above or below' : 'Floors ' + floorShort(lo) + ' to ' + floorShort(hi);
  }

  // ----- visitor -----
  const STATE_TEXT = { arrive: 'Just arrived', think: 'Deciding what to do next', stroll: 'Window shopping', leave: 'Heading home',
    caught: 'Caught red-handed!', tourGo: 'Inspecting the mall', tourLook: 'Taking notes' };
  function visitorStatus(v) {
    if (v.fleeing) return 'Running off with stolen goods!';
    const t = v.target && ITEMS[v.target.type] ? ITEMS[v.target.type].name : null;
    if (v.riding === 'elev') return 'Riding the elevator';
    if (v.riding === 'esc') return 'Riding the escalator';
    if (v.state === 'go' && t) return 'Heading to ' + t + (v.want ? ' for ' + wantLabel(v.want).toLowerCase() : '');
    if (v.state === 'queue' && t) return 'Waiting in line at ' + t;
    if ((v.state === 'enter' || v.state === 'serve') && t) return (v.sit ? 'Sitting at ' : 'At ') + t;
    return STATE_TEXT[v.state] || 'Looking around';
  }
  function buildVisitorInspector(el, v) {
    const R = st.insp.r, T = VISITOR_TYPES[v.type];
    st.insp.wishAll = v.wishes.slice();
    R.pic = portrait(v.look, 40, { head: true, mood: v.mood });
    const head = panelHead(v.name, (v.vip ? 'Mall critic' : T ? T.label : v.type), R.pic, v.vip ? '#9d4edd' : 'var(--sky)', closeInspector);
    R.sub = head._sub;
    el.append(head);
    const body = h('div.p-body');
    el.append(body);
    R.thief = h('div.sec.hidden', null, h('div.thief-alert', { text: 'Thief! Catch them before they reach the street.' }),
      h('button.btn.coral.wide', { onclick: () => { act(Game.catchThief(v)); } }, img('shield'), 'Catch the thief'));
    body.append(R.thief);
    R.status = h('div.note', { style: { fontSize: '15px', color: 'var(--plum)', margin: '0 0 10px' } });
    body.append(R.status);
    R.moodIco = img('happy', '', 30);
    R.moodBar = h('div.pbar', null, h('i'));
    R.moodTxt = h('span.v');
    body.append(h('div.sec', null, h('div.sec-t', null, 'Mood'), h('div.mood-row', null, R.moodIco, R.moodBar, R.moodTxt)));
    const box = h('div.box');
    const cash = kv('Cash', 'cash'), spent = kv('Spent here', 'coin'), fl = kv('Where', 'floor');
    R.cash = cash._v; R.spent = spent._v; R.where = fl._v;
    box.append(cash, spent, fl);
    body.append(h('div.sec', null, box));
    const needs = h('div.needs');
    R.needs = {};
    for (const k in NEEDS) {
      const bar = h('div.pbar', null, h('i'));
      R.needs[k] = bar;
      needs.append(h('div.nrow', null, img(k, '', 22), h('span', { text: NEEDS[k].label }), bar));
    }
    body.append(h('div.sec', null, h('div.sec-t', null, 'Needs'), needs));
    R.wishes = h('div.wishes');
    body.append(h('div.sec', null, h('div.sec-t', null, 'Shopping list'), R.wishes));
    R.followBtn = h('button.btn.wide', { onclick: () => { sfx('click'); st.follow = st.follow === v ? null : v; refreshInspector(); } }, img('camera'), h('span', { text: 'Follow' }));
    body.append(h('div.sec', null, R.followBtn));
  }
  function moodIcon(m) { return m >= 62 ? 'happy' : m >= 35 ? 'sad' : 'angry'; }
  function refreshVisitor(v) {
    const R = st.insp.r;
    R.thief.classList.toggle('hidden', !v.fleeing);
    setText(R.status, visitorStatus(v));
    const mi = moodIcon(v.mood);
    if (R.moodIco._k !== mi) { R.moodIco._k = mi; R.moodIco.src = iconURL(mi, 32); }
    const mb = R.moodBar;
    mb.firstChild.style.width = clamp(v.mood, 0, 100) + '%';
    setCls(mb, 'bad', v.mood < 35); setCls(mb, 'warn', v.mood >= 35 && v.mood < 62); setCls(mb, 'done', v.mood >= 62);
    setText(R.moodTxt, Math.round(v.mood) + '%');
    setText(R.cash, fmtMoney(v.cash));
    setText(R.spent, fmtMoney(v.spent || 0));
    setText(R.where, v.floor === 0 && (v.x < 0 || v.x > World.BW()) ? 'Outside' : floorName(v.floor));
    for (const k in R.needs) {
      const n = clamp((v.needs && v.needs[k]) || 0, 0, 100), bar = R.needs[k];
      bar.firstChild.style.width = n + '%';
      setCls(bar, 'bad', n >= 80); setCls(bar, 'warn', n >= TUNE.NEED_AT && n < 80);
    }
    for (const w of v.wishes) if (st.insp.wishAll.indexOf(w) < 0) st.insp.wishAll.push(w);
    const sig = st.insp.wishAll.join() + '|' + v.wishes.join();
    if (R.wishes._sig !== sig) {
      R.wishes._sig = sig;
      R.wishes.innerHTML = '';
      if (!st.insp.wishAll.length) R.wishes.append(h('span.muted', { text: v.thief ? 'Nothing honest, anyway.' : v.vip ? 'Judging everything.' : 'Just here for a look around.' }));
      for (const w of st.insp.wishAll) R.wishes.append(h('span.chip' + (v.wishes.indexOf(w) < 0 ? '.done' : ''), null, img(w, '', 16), wantLabel(w)));
    }
    if (R.pic && st.refreshCount % 2 === 0) drawPortrait(R.pic, v.look, { head: true, mood: v.mood, carry: v.carry, t: performance.now() / 1000 });
    setText(R.followBtn.querySelector('span'), st.follow === v ? 'Stop following' : 'Follow');
    setCls(R.followBtn, 'active', st.follow === v);
  }

  // ----- staff -----
  function buildStaffInspector(el, a) {
    const R = st.insp.r, d = STAFF[a.type];
    R.pic = portrait(a.look, 40, { head: true, mood: 80 });
    el.append(panelHead(a.name, d ? d.name : a.type, R.pic, 'var(--coral)', closeInspector));
    const body = h('div.p-body');
    el.append(body);
    R.stars = h('div.stars');
    R.task = h('div.note', { style: { fontSize: '15px', color: 'var(--plum)', margin: '0' } });
    body.append(h('div.sec', null, h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, R.stars, R.task)));
    body.append(h('div.note', { text: d ? d.desc : '', style: { margin: '-6px 2px 12px' } }));
    const box = h('div.box');
    const sal = kv('Salary per day', 'cash'), fl = kv('Now on', 'floor');
    R.sal = sal._v; R.fl = fl._v;
    box.append(sal, fl);
    body.append(h('div.sec', null, box));
    R.train = h('button.btn.teal.wide', { onclick: () => { act(Game.train(a.id)); refreshInspector(); } }, img('upgrade'), h('span', { text: 'Train' }));
    R.trainNote = h('div.note');
    body.append(h('div.sec', null, h('div.sec-t', null, img('star', '', 18), 'Training'), R.train, R.trainNote));
    R.assign = h('div.seg');
    body.append(h('div.sec', null, h('div.sec-t', null, img('floor', '', 18), 'Works on'), R.assign));
    R.followBtn = h('button.btn.wide', { onclick: () => { sfx('click'); st.follow = st.follow === a ? null : a; refreshInspector(); } }, img('camera'), h('span', { text: 'Follow' }));
    R.fire = h('div', { style: { marginTop: '8px' } });
    body.append(h('div.sec', null, R.followBtn, R.fire));
    fireButton(a);
  }
  function fireButton(a) {
    const R = st.insp.r, box = R.fire;
    box.innerHTML = '';
    box.append(h('button.btn.coral.wide', { onclick: () => {
      sfx('click');
      box.innerHTML = '';
      box.append(h('div.confirm', null, h('span.q', { text: 'Let ' + a.name + ' go?' }),
        h('button.btn.small', { onclick: () => { sfx('click'); fireButton(a); } }, 'Keep'),
        h('button.btn.small.coral', { onclick: () => { if (act(Game.fire(a.id))) { toast(a.name + ' has left the team.', 'info'); closeInspector(); } } }, 'Fire')));
    } }, img('cross'), 'Fire'));
  }
  function refreshStaff(a) {
    const R = st.insp.r, s = Game.s, d = STAFF[a.type];
    const lv = a.level;
    if (R.stars._sig !== lv) { R.stars._sig = lv; R.stars.innerHTML = ''; for (let i = 0; i < TUNE.MAX_LEVEL; i++) R.stars.append(img('star', i < lv ? '' : 'off', 22)); }
    setText(R.task, a.task ? a.task.charAt(0).toUpperCase() + a.task.slice(1) : '');
    setText(R.sal, fmtMoney(d.salary * Math.pow(1.2, lv - 1)));
    setText(R.fl, floorName(a.floor));
    if (lv >= TUNE.MAX_LEVEL) {
      setText(R.train.querySelector('span'), 'Fully trained'); R.train.disabled = true;
      setText(R.trainNote, 'Works 50% faster than a new hire.');
    } else {
      const cost = d.train[lv - 1];
      setText(R.train.querySelector('span'), 'Train to level ' + (lv + 1) + ' (' + fmtMoney(cost) + ')');
      R.train.disabled = s.money < cost;
      setText(R.trainNote, '+25% speed and effect. Salary rises 20%.');
    }
    const asg = a.assign;
    const sig = s.floors + ':' + asg;
    if (R.assign._sig !== sig) {
      R.assign._sig = sig;
      R.assign.innerHTML = '';
      const opts = [[null, 'All']];
      for (let f = 0; f < s.floors; f++) opts.push([f, floorShort(f)]);
      for (const [f, label] of opts) {
        R.assign.append(h('button' + (asg === f ? '.on' : ''), { text: label, tip: f === null ? 'Whole mall' : floorName(f), onclick: () => { act(Game.assign(a.id, f)); refreshInspector(); } }));
      }
    }
    if (R.pic && st.refreshCount % 2 === 0) drawPortrait(R.pic, a.look, { head: true, mood: 80, t: performance.now() / 1000 });
    setText(R.followBtn.querySelector('span'), st.follow === a ? 'Stop following' : 'Follow');
    setCls(R.followBtn, 'active', st.follow === a);
  }
  function refreshInspector() {
    const I = st.insp;
    if (!I) return;
    if (!stillThere()) {
      if (I.kind === 'visitor' && I.ref.gone) toast(I.ref.name + ' has gone home.', 'info');
      closeInspector();
      return;
    }
    try {
      if (I.kind === 'item') refreshItem(I.ref);
      else if (I.kind === 'visitor') refreshVisitor(I.ref);
      else if (I.kind === 'staff') refreshStaff(I.ref);
    } catch (e) { console.error(e); }
  }

  // ==========================================================
  // SIDE PANELS: staff, marketing, finance, goals
  // ==========================================================
  function togglePanel(name) {
    if (st.panel === name) { closePanel(); return; }
    openPanel(name);
  }
  function closePanel() {
    st.panel = null; st.panelObj = null;
    $('panel').classList.add('hidden');
    $('panel').innerHTML = '';
    if (Game.s) refreshDock();
    layout();
  }
  function openPanel(name) {
    if (st.cat) closeTray();
    const el = $('panel');
    el.innerHTML = '';
    el.classList.remove('hidden');
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
    st.panel = name;
    const P = { staff: staffPanel, ads: adsPanel, finance: financePanel, goals: goalsPanel }[name];
    st.panelObj = P ? P(el) : null;
    if (st.panelObj && st.panelObj.refresh) st.panelObj.refresh();
    refreshDock();
    layout();
  }
  function bodyOf(el) { const b = h('div.p-body'); el.append(b); return b; }

  function staffPanel(el) {
    el.append(panelHead('Staff', 'Hire a team to keep the mall running', img('staff'), 'var(--coral)', closePanel));
    const body = bodyOf(el);
    const grid = h('div.hire-grid'), cards = {};
    for (const k in STAFF) {
      const d = STAFF[k];
      let look; try { look = Art.makeLook(k); } catch (e) { look = { kind: k }; }
      const btn = h('button.btn.small.teal', { onclick: () => {
        const res = Game.hire(k);
        if (act(res)) toast((res.staff ? res.staff.name : 'A new ' + d.name.toLowerCase()) + ' joins as ' + d.name.toLowerCase() + '.', 'good');
      } }, img('staff', '', 18), h('span', { text: 'Hire ' + fmtMoney(d.hire) }));
      const card = h('div.hire', null, portrait(look, 64, { mood: 85, carry: k === 'janitor' ? 'broom' : k === 'tech' ? 'wrench' : null }),
        h('div.nm', { text: d.name }), h('div.ds', { text: d.desc }), h('div.sal', { text: fmtMoney(d.salary) + ' a day' }), btn);
      cards[k] = { card, btn };
      grid.append(card);
    }
    body.append(h('div.sec', null, h('div.sec-t', null, img('staff', '', 18), 'Hire'), grid));
    const rosterT = h('div.sec-t', null, img('visitor', '', 18), 'Your team');
    const roster = h('div.roster');
    body.append(h('div.sec', null, rosterT, roster));
    let sig = '';
    return {
      refresh() {
        const s = Game.s;
        for (const k in cards) {
          const unl = Game.isUnlocked('staff', k), c = cards[k];
          setCls(c.card, 'locked', !unl);
          c.btn.disabled = !unl || s.money < STAFF[k].hire;
          setText(c.btn.querySelector('span'), unl ? 'Hire ' + fmtMoney(STAFF[k].hire) : 'Popularity ' + STAFF[k].unlock);
        }
        const nsig = s.staff.map(r => r.id + ':' + r.level + ':' + r.assign).join();
        const bills = Game.bills();
        setText(rosterT.lastChild, 'Your team (' + s.staff.length + ') · ' + fmtMoney(bills.salaries) + ' a day');
        if (nsig === sig) {
          for (const row of roster.children) if (row._a) setText(row._task, (STAFF[row._r.kind] ? STAFF[row._r.kind].name : '') + ' · ' + (row._a.task || '') + ' · ' + (row._r.assign === null ? 'all floors' : floorName(row._r.assign)));
          return;
        }
        sig = nsig;
        roster.innerHTML = '';
        if (!s.staff.length) roster.append(h('div.muted', { text: 'Nobody yet. A janitor is a good first hire.' }));
        for (const r of s.staff) {
          const a = Game.staff.find(x => x.id === r.id);
          const task = h('span');
          const row = h('div.rrow', { onclick: () => {
            sfx('click');
            const ag = Game.staff.find(x => x.id === r.id);
            if (ag) { openInspector('staff', ag); try { Render.focus(ag.x, ag.y - 30); } catch (e) { /* ignore */ } }
          } }, portrait(r.look, 40, { head: true, mood: 80 }), h('div.who', null, h('b', { text: r.name }), task), starRow(r.level, 3, 14));
          row._a = a; row._r = r; row._task = task;
          setText(task, (STAFF[r.kind] ? STAFF[r.kind].name : '') + ' · ' + ((a && a.task) || '') + ' · ' + (r.assign === null ? 'all floors' : floorName(r.assign)));
          roster.append(row);
        }
      },
    };
  }

  const AD_COL = { flyers: '#ffd23f', radio: '#4cc9f0', billboard: '#ff8c42', tv: '#ff7eb6' };
  const AD_ICON = { flyers: 'ads', radio: 'musicnote', billboard: 'star', tv: 'camera' };
  function adsPanel(el) {
    el.append(panelHead('Marketing', 'Bring more visitors through the doors', img('ads'), '#ff8c42', closePanel));
    const body = bodyOf(el);
    const boost = h('div.box', { style: { marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15px' } });
    const boostV = h('b');
    boost.append(img('visitor', '', 24), h('span', { text: 'Advert boost right now:' }), boostV);
    body.append(boost);
    const rows = {};
    for (const k in ADS) {
      const d = ADS[k];
      const btn = h('button.btn.small.teal', { onclick: () => { if (act(Game.runAd(k))) toast(d.name + ' campaign launched!', 'good'); } }, h('span', { text: fmtMoney(d.cost) }));
      const state = h('div');
      const row = h('div.ad', null, h('div.ad-ico', { style: { background: AD_COL[k] || '#ffd23f' } }, img(AD_ICON[k] || 'ads', '', 32)),
        h('div.ad-t', null, h('b', { text: d.name }), h('span', { text: d.desc })), state);
      rows[k] = { row, btn, state };
      body.append(row);
    }
    body.append(h('div.note', { text: 'Only one of each campaign can run at a time. More visitors also means more litter and longer lines.' }));
    return {
      refresh() {
        const s = Game.s;
        setText(boostV, '+' + Math.round(Game.adBoost() * 100) + '%');
        for (const k in rows) {
          const R = rows[k], run = s.ads.find(a => a.key === k), unl = Game.isUnlocked('ad', k);
          setCls(R.row, 'locked', !unl);
          const mode = run ? 'run' + run.daysLeft : unl ? 'buy' : 'lock';
          if (R.state._m !== mode) {
            R.state._m = mode;
            R.state.innerHTML = '';
            if (run) R.state.append(h('div.run', null, 'On air', h('br'), plural(run.daysLeft, 'day') + ' left'));
            else if (unl) R.state.append(R.btn);
            else R.state.append(h('span.chip', null, img('lock', '', 16), 'Pop ' + ADS[k].unlock));
          }
          R.btn.disabled = s.money < ADS[k].cost;
        }
      },
    };
  }

  function financePanel(el) {
    el.append(panelHead('Finance', 'Money in, money out', img('finance'), 'var(--green)', closePanel));
    const body = bodyOf(el);
    const today = h('div.box'), T = {};
    for (const [k, label, ic] of [['inc', 'Income so far', 'coin'], ['spent', 'Spent on building', 'upgrade'], ['theft', 'Stolen', 'mask'], ['vis', 'Visitors', 'visitor']]) {
      const row = kv(label, ic); T[k] = row._v; today.append(row);
    }
    body.append(h('div.sec', null, h('div.sec-t', null, img('clock', '', 18), 'Today'), today));
    const bills = h('div.box'), B = {};
    for (const [k, label, ic] of [['upkeep', 'Shop upkeep', 'shop'], ['salaries', 'Salaries', 'staff'], ['building', 'Building', 'floor'], ['interest', 'Loan interest', 'finance'], ['total', 'Total at midnight', 'cash']]) {
      const row = kv(label, ic); if (k === 'total') row.classList.add('total'); B[k] = row._v; bills.append(row);
    }
    body.append(h('div.sec', null, h('div.sec-t', null, img('coin', '', 18), 'Tonight\'s bills'), bills));
    const loan = h('div.box'), L = {};
    for (const [k, label, ic] of [['loan', 'Loan', 'finance'], ['limit', 'Bank will lend up to', 'cash']]) { const row = kv(label, ic); L[k] = row._v; loan.append(row); }
    const step = TUNE.LOAN_STEP;
    const borrow = h('button.btn.small.teal', { onclick: () => { if (act(Game.borrow(step))) toast('Borrowed ' + fmtMoney(step) + '. Interest is ' + Math.round(TUNE.LOAN_INTEREST * 100) + '% a day.', 'info'); } }, img('arrowup', '', 18), 'Borrow ' + fmtMoney(step));
    const repay = h('button.btn.small', { onclick: () => { if (act(Game.repay(step))) toast('Loan repaid a little.', 'good'); } }, img('arrowdown', '', 18), 'Repay ' + fmtMoney(step));
    body.append(h('div.sec', null, h('div.sec-t', null, img('finance', '', 18), 'Bank loan'), loan, h('div.btn-row', null, borrow, repay),
      h('div.note', { text: 'Interest of ' + Math.round(TUNE.LOAN_INTEREST * 100) + '% of the loan is charged every night. Below ' + fmtMoney(TUNE.BANKRUPT_AT) + ' at midnight, the mall goes bust.' })));
    const cv = h('canvas.chart', { width: 640, height: 300 });
    body.append(h('div.sec', null, h('div.sec-t', null, img('arrowup', '', 18), 'Last 14 days'), h('div.box', null, cv,
      h('div.legend', null, h('span', null, h('i', { style: { background: 'var(--teal)' } }), 'Income'), h('span', null, h('i', { style: { background: 'var(--coral)' } }), 'Expenses'), h('span', null, h('i', { style: { background: 'var(--sun)' } }), 'Today')))));
    let chartSig = '';
    return {
      refresh() {
        const s = Game.s, b = Game.bills();
        setText(T.inc, fmtMoney(s.today.income)); setText(T.spent, fmtMoney(s.today.spent)); setText(T.theft, fmtMoney(s.today.theft)); setText(T.vis, String(s.today.visitors));
        T.theft.className = 'v' + (s.today.theft > 0 ? ' neg' : '');
        for (const k in B) setText(B[k], fmtMoney(b[k]));
        setText(L.loan, fmtMoney(s.loan)); setText(L.limit, fmtMoney(Game.loanLimit()));
        borrow.disabled = s.loan + step > Game.loanLimit();
        repay.disabled = s.loan <= 0 || s.money <= 0;
        const sig = s.history.length + ':' + (s.history.length ? s.history[s.history.length - 1].day : 0) + ':' + Math.round(s.today.income / 25);
        if (sig !== chartSig) { chartSig = sig; drawChart(cv); }
      },
    };
  }
  function drawChart(cv) {
    const s = Game.s, c = cv.getContext('2d'), W = 320, H = 150;
    c.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    c.clearRect(0, 0, W, H);
    const hist = s.history.slice(-13);
    const days = hist.map(r => ({ label: String(r.day), inc: r.income, exp: r.expenses + (r.theft || 0), today: false }));
    days.push({ label: 'Now', inc: s.today.income, exp: 0, today: true });
    let max = 100;
    for (const d of days) max = Math.max(max, d.inc, d.exp);
    const nice = Math.pow(10, Math.floor(Math.log10(max)));
    max = Math.ceil(max / nice) * nice;
    const L = 34, B = 18, top = 8, ch = H - B - top, slot = (W - L - 4) / 14;
    c.font = '500 9px ' + FONT; c.fillStyle = '#6b5b78'; c.textAlign = 'right'; c.textBaseline = 'middle';
    for (let i = 0; i <= 2; i++) {
      const v = max * i / 2, y = top + ch - ch * i / 2;
      c.strokeStyle = i ? '#eadcc4' : '#3b2f45'; c.lineWidth = i ? 1 : 1.5;
      c.beginPath(); c.moveTo(L, y); c.lineTo(W - 2, y); c.stroke();
      c.fillText(v >= 1000 ? '$' + (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : '$' + v, L - 4, y);
    }
    c.textAlign = 'center';
    days.forEach((d, i) => {
      const x = L + 4 + i * slot + (14 - days.length) * slot, bw = slot * 0.36;
      const hi = ch * d.inc / max, he = ch * d.exp / max;
      if (d.inc > 0) Gfx.box(c, x, top + ch - hi, bw, hi, { fill: d.today ? '#ffd23f' : '#2ec4b6', lw: 1.1, r: [3, 3, 0, 0] });
      if (d.exp > 0) Gfx.box(c, x + bw + 1, top + ch - he, bw, he, { fill: '#ff6b6b', lw: 1.1, r: [3, 3, 0, 0] });
      c.fillStyle = '#6b5b78';
      c.fillText(d.label, x + bw, H - 8);
    });
    if (days.length === 1) { c.fillStyle = '#6b5b78'; c.font = '500 11px ' + FONT; c.fillText('Past days show up here after midnight.', W / 2 + 10, top + ch / 2); }
  }

  function goalsPanel(el) {
    const s = Game.s, def = Game.levelDef() || {};
    el.append(panelHead('Goals', def.name || s.mallName, img('goal'), '#9d4edd', closePanel));
    const body = bodyOf(el);
    const list = h('div');
    const parNote = h('div.note');
    body.append(h('div.sec', null, h('div.sec-t', null, img('goal', '', 18), s.sandbox ? 'Free build' : 'Objectives'), list, parNote));
    const pb = h('div.box'), P = {};
    for (const [k, label, ic] of [['moodPart', 'Visitor mood', 'happy'], ['variety', 'Variety of shops', 'shop'], ['decor', 'Decor', 'decor'], ['quality', 'Shop quality', 'star'],
      ['litter', 'Litter', 'trash'], ['broken', 'Broken things', 'wrench'], ['complaints', 'Unmet needs', 'angry'], ['buzz', 'Buzz', 'ads'], ['cap', 'Mall size limit', 'floor'], ['target', 'Heading towards', 'heart']]) {
      const row = kv(label, ic); if (k === 'target') row.classList.add('total'); P[k] = row._v; pb.append(row);
    }
    body.append(h('div.sec', null, h('div.sec-t', null, img('heart', '', 18), 'Popularity'), pb,
      h('div.note', { text: 'Popularity drifts slowly towards its target while the mall is open. A bigger mall can grow more popular.' })));
    let sig = '';
    return {
      refresh() {
        const s2 = Game.s, objs = Game.objectives();
        const nsig = objs.map(o => o.done).join() + s2.completed;
        if (nsig !== sig) {
          sig = nsig;
          list.innerHTML = '';
          if (!objs.length) list.append(h('div.muted', { text: 'No goals here. Build whatever you like!' }));
          for (const o of objs) {
            const bar = h('div.pbar' + (o.done ? '.done' : ''), null, h('i'));
            const gv = h('span.gv');
            const g = h('div.goal' + (o.done ? '.done' : ''), null, h('div.gt', null, img(o.done ? 'check' : 'goal', '', 24), h('span', { text: o.text }), gv), bar);
            g._bar = bar; g._gv = gv; g._o = o;
            list.append(g);
          }
        }
        [...list.children].forEach((g, i) => { if (!g._bar || !objs[i]) return; g._bar.firstChild.style.width = Math.round(objs[i].progress * 100) + '%'; setText(g._gv, objs[i].valueText); });
        if (def.par) setText(parNote, s2.completed ? 'Completed with ' + plural(s2.stars, 'star') + '. Keep playing as long as you like.' :
          'Day ' + s2.day + '. Finish by day ' + def.par + ' for three stars, by day ' + Math.floor(def.par * 1.5) + ' for two.');
        let b = null;
        try { b = Game.popBreakdown(); } catch (e) { b = null; }
        if (b) {
          for (const k in P) {
            const v = b[k];
            if (k === 'cap' || k === 'target') { setText(P[k], String(Math.round(v))); continue; }
            const r = Math.round(v * 10) / 10;
            setText(P[k], (r > 0 ? '+' : '') + r.toFixed(1));
            P[k].className = 'v' + (r < -0.05 ? ' neg' : r > 0.05 ? ' pos' : '');
          }
        }
      },
    };
  }

  // ==========================================================
  // GAME EVENT DIALOGS
  // ==========================================================
  function dayReport(rep) {
    const tiles = h('div.stat-tiles');
    const tile = (ic, v, l, cls) => h('div.tile' + (cls ? '.' + cls : ''), null, img(ic, '', 28), h('div.tv', { text: v }), h('div.tl', { text: l }));
    tiles.append(tile('coin', fmtMoney(rep.income), 'Income'), tile('cash', fmtMoney(rep.expenses), 'Bills'), tile('visitor', String(rep.visitors), 'Visitors'));
    const pos = rep.profit >= 0;
    tiles.append(h('div.tile.profit-tile.' + (pos ? 'up' : 'down'), null, img(pos ? 'arrowup' : 'arrowdown', '', 28),
      h('div.tv', { text: (pos ? '+' : '') + fmtMoney(rep.profit) }), h('div.tl', { text: 'Profit' })));
    const left = h('div.box');
    for (const [label, v, ic] of [['Shop upkeep', rep.upkeep, 'shop'], ['Salaries', rep.salaries, 'staff'], ['Building', rep.building, 'floor'], ['Loan interest', rep.interest, 'finance'], ['Stolen', rep.theft, 'mask']]) {
      if (label === 'Stolen' && !rep.theft) continue;
      const row = kv(label, ic); row._v.textContent = fmtMoney(v); left.append(row);
    }
    const right = h('div.box');
    const mood = kv('Average mood', moodIcon(rep.mood)); mood._v.textContent = rep.mood + '%';
    const pop = kv('Popularity', 'heart'); pop._v.textContent = String(rep.popularity);
    const th = kv('Thieves caught', 'shield'); th._v.textContent = String(rep.caught || 0);
    right.append(mood, pop, th);
    const body = h('div', null, tiles, h('div.report-grid', null, h('div', null, h('div.sec-t', null, 'Expenses'), left), h('div', null, h('div.sec-t', null, 'Visitors'), right)));
    if (rep.missing && rep.missing.length) {
      const ml = h('div.miss-list');
      for (const [k, n] of rep.missing) ml.append(h('div.miss', null, img(k, '', 24), h('span', { text: wantLabel(k) }), h('b', { text: '×' + n })));
      body.append(h('div.sec', { style: { marginTop: '12px' } }, h('div.sec-t', null, img('question', '', 18), 'Visitors could not find'), ml));
    } else body.append(h('div.note', { text: 'Visitors found everything they were looking for. Nice!', style: { marginTop: '12px', textAlign: 'center' } }));
    showModal({ name: 'day', title: 'Day ' + rep.day + ' report', sub: Game.s ? Game.s.mallName : '', color: '#5b4a68', wide: true, body,
      foot: [h('button.btn.teal.big', { onclick: () => { sfx('click'); closeModal(); } }, img('sun', '', 26), 'Start day ' + (rep.day + 1))] });
  }
  function levelComplete(d) {
    const def = Game.levelDef() || {};
    const i = LEVELS.findIndex(l => l.key === Game.s.levelKey), next = LEVELS[i + 1];
    const stars = h('div.big-stars');
    for (let k = 0; k < 3; k++) stars.append(img('star', k < d.stars ? '' : 'off', 86));
    const body = h('div', { style: { textAlign: 'center' } }, stars,
      h('p', { style: { fontSize: '18px', margin: '4px 0 6px' }, text: def.name + ' is the talk of the town! Finished on day ' + d.day + '.' }),
      h('p.muted', { text: d.stars < 3 && def.par ? 'Finish by day ' + def.par + ' for all three stars.' : 'A perfect run. Bravo!' }));
    const foot = [h('button.btn', { onclick: () => { sfx('click'); closeModal(); } }, img('play', '', 22), 'Keep playing')];
    if (next) foot.push(h('button.btn.teal', { onclick: () => { sfx('click'); Game.save(); closeModal(true); play(next.key, !Game.hasSave(next.key)); } }, img('arrowup', '', 22), 'Next: ' + next.name));
    else foot.push(h('button.btn.teal', { onclick: () => { sfx('click'); closeModal(true); Game.save(); quitToTitle(); showCampaign(); } }, img('goal', '', 22), 'Campaign'));
    showModal({ name: 'win', title: 'Level complete!', sub: def.name, color: '#f4a20c', body, foot });
  }
  function bankrupt() {
    // the bankrupt screen replaces whatever else was waiting
    st.modalQueue = [];
    const s = Game.s, key = s.levelKey;
    const body = h('div', { style: { textAlign: 'center' } },
      h('div', null, img('sad', '', 80)),
      h('p', { style: { fontSize: '18px', margin: '6px 0' }, text: s.mallName + ' ran out of money on day ' + (s.day - 1) + '.' }),
      h('p.muted', { text: 'The bank has closed the doors. Keep an eye on the bills in the Finance panel next time, and build what visitors ask for.' }));
    showModal({ name: 'bankrupt', title: 'Out of business', color: 'var(--coral)', closable: false, pause: false, body,
      foot: [h('button.btn', { onclick: () => { sfx('click'); closeModal(true); quitToTitle(); } }, img('home', '', 22), 'Title screen'),
        h('button.btn.teal', { onclick: () => { sfx('click'); closeModal(true); play(key, true); } }, img('play', '', 22), 'Try again')] }, true);
  }
  function showMenu() {
    if (st.modal) return;
    const s = Game.s;
    const nameIn = h('input.text-in', { type: 'text', maxlength: '24', value: s ? s.mallName : '', 'aria-label': 'Mall name' });
    const doRename = () => { if (act(Game.rename(nameIn.value))) toast('Renamed to ' + Game.s.mallName + '.', 'good'); };
    nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doRename(); } e.stopPropagation(); });
    const [sb, mb] = soundToggles();
    sb.classList.remove('icon-btn'); mb.classList.remove('icon-btn');
    sb.append(h('span', { text: 'Sound' })); mb.append(h('span', { text: 'Music' }));
    const fixLabels = () => { sb.querySelector('span') || sb.append(h('span', { text: 'Sound' })); mb.querySelector('span') || mb.append(h('span', { text: 'Music' })); };
    sb.addEventListener('click', fixLabels); mb.addEventListener('click', fixLabels);
    const body = h('div.menu-list',
      null,
      h('button.btn.big.teal', { onclick: () => { sfx('click'); closeModal(); } }, img('play', '', 28), 'Resume'),
      h('button.btn', { onclick: () => { sfx('click'); toast(Game.save() ? 'Game saved.' : 'Could not save right now.', Game.s && !Game.s.bankrupt ? 'good' : 'bad'); } }, img('save', '', 22), 'Save game'),
      h('div.toggles', null, sb, mb),
      h('button.btn', { onclick: () => { sfx('click'); showHowTo(); } }, img('question', '', 22), 'How to play'),
      h('div', null, h('div.sec-t', { style: { marginTop: '4px' } }, 'Mall name'), h('div.rename', null, nameIn, h('button.btn.sun', { onclick: () => { sfx('click'); doRename(); } }, img('check', '', 20), 'Rename'))),
      h('button.btn.coral', { onclick: () => { sfx('click'); quitToTitle(); } }, img('home', '', 22), 'Save and quit to title'));
    showModal({ name: 'menu', title: 'Paused', sub: s ? s.mallName + ' · Day ' + s.day : '', color: '#5b4a68', body });
  }

  // ==========================================================
  // Game events
  // ==========================================================
  function onGame(type, data) {
    // only the running game talks to the player; the title-screen mall stays quiet
    if (type !== 'change' && st.screen !== 'game') return;
    switch (type) {
      case 'change': st.dirty = true; break;
      case 'sfx': sfx(data); break;
      case 'toast': if (data && data.text) toast(data.text, data.kind); break;
      case 'tip': if (data && data.text) tip(data.text); break;
      case 'event': if (data) { banner(data.title, data.text, EVENT_ICON[data.key], 'Today'); sfx('alert'); } break;
      case 'objective': if (data) toast('Goal reached: ' + data.text, 'goal'); break;
      case 'dayEnd': if (data && st.screen === 'game') dayReport(data); break;
      case 'levelComplete': if (data && st.screen === 'game') levelComplete(data); break;
      case 'bankrupt': if (st.screen === 'game') { cancelPlacing(true); closeInspector(); bankrupt(); } break;
    }
  }

  // ==========================================================
  // INPUT
  // ==========================================================
  function canvasPos(e) {
    const r = $('game').getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function gameInputOn() { return st.screen === 'game' && !st.modal && Game.s && !Game.s.demo; }
  function initInput() {
    const cv = $('game');
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('pointerdown', e => {
      try { Sfx.unlock(); } catch (err) { /* ignore */ }
      if (!gameInputOn()) return;
      const p = canvasPos(e);
      st.lastPointer = { x: p.x, y: p.y, type: e.pointerType };
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      st.pointers.set(e.pointerId, { x: p.x, y: p.y, sx: p.x, sy: p.y, button: e.button, type: e.pointerType });
      if (st.pointers.size === 2) {
        const [a, b] = [...st.pointers.values()];
        st.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        st.drag = null;
      } else if (st.pointers.size === 1) {
        st.drag = { id: e.pointerId, moved: false, button: e.button };
      }
    });
    cv.addEventListener('pointermove', e => {
      const p = canvasPos(e);
      if (!gameInputOn()) return;
      st.lastPointer = { x: p.x, y: p.y, type: e.pointerType };
      const ptr = st.pointers.get(e.pointerId);
      if (ptr) {
        const dx = p.x - ptr.x, dy = p.y - ptr.y;
        ptr.x = p.x; ptr.y = p.y;
        if (st.pinch && st.pointers.size >= 2) {
          const [a, b] = [...st.pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          try {
            if (st.pinch.d > 10 && d > 10) Render.zoomAt(mx, my, d / st.pinch.d);
            Render.pan(mx - st.pinch.mx, my - st.pinch.my);
          } catch (err) { /* ignore */ }
          st.pinch.d = d; st.pinch.mx = mx; st.pinch.my = my;
          return;
        }
        if (st.drag && st.drag.id === e.pointerId) {
          if (!st.drag.moved && Math.hypot(p.x - ptr.sx, p.y - ptr.sy) > (e.pointerType === 'touch' ? 10 : 5)) {
            st.drag.moved = true; st.follow = null;
            cv.classList.add('dragging');
          }
          if (st.drag.moved) { try { Render.pan(dx, dy); } catch (err) { /* ignore */ } }
        }
      }
      if (st.placing && e.pointerType === 'mouse') updateGhost(p.x, p.y);
      else if (!ptr && e.pointerType === 'mouse') hoverCursor(p);
    });
    const end = e => {
      const ptr = st.pointers.get(e.pointerId);
      st.pointers.delete(e.pointerId);
      if (st.pointers.size < 2) st.pinch = null;
      cv.classList.remove('dragging');
      if (!ptr || !gameInputOn()) { st.drag = null; return; }
      const drag = st.drag;
      if (drag && drag.id === e.pointerId) {
        st.drag = null;
        if (e.type === 'pointerup' && !drag.moved) {
          const p = canvasPos(e);
          if (drag.button === 2) onRightClick();
          else if (drag.button === 0 || e.pointerType !== 'mouse') onTap(p.x, p.y, e.pointerType);
        }
      }
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') cv.classList.remove('pointing'); });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      if (!gameInputOn()) return;
      const p = canvasPos(e);
      const dy = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      try { Render.zoomAt(p.x, p.y, Math.exp(-clamp(dy, -200, 200) * 0.0016)); } catch (err) { /* ignore */ }
      if (st.placing) updateGhost(p.x, p.y);
    }, { passive: false });
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', e => { st.keys[e.key.toLowerCase()] = false; });
    window.addEventListener('blur', () => { st.keys = {}; });
    window.addEventListener('resize', () => { layout(); });
    // first gesture anywhere unlocks audio
    const unlock = () => { try { Sfx.unlock(); } catch (e) { /* ignore */ } };
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
  }
  function hoverCursor(p) {
    const now = performance.now();
    if (now - st.hoverT < 90) return;
    st.hoverT = now;
    let k = 'none';
    try { k = Render.pick(p.x, p.y).kind; } catch (e) { /* ignore */ }
    setCls($('game'), 'pointing', k !== 'none' && k !== 'cell');
  }
  function onRightClick() {
    if (st.placing) { cancelPlacing(); return; }
    if (st.insp) { sfx('click'); closeInspector(); }
  }
  function onTap(x, y, ptype) {
    if (st.placing) {
      if (ptype === 'mouse' || ptype === 'pen') { updateGhost(x, y); placeGhost(); return; }
      // touch: first tap aims, a second tap on the same spot builds
      const g = placeAt(x, y), cur = Render.ghost;
      if (cur && g && cur.floor === g.floor && Math.abs(cur.col - g.col) <= 1 && st.ghostSet) { placeGhost(); return; }
      updateGhost(x, y);
      return;
    }
    let p;
    try { p = Render.pick(x, y); } catch (e) { p = { kind: 'none' }; }
    if (!p) return;
    switch (p.kind) {
      case 'litter': act(Game.cleanLitter(p.ref.id !== undefined ? p.ref.id : p.ref)); break;
      case 'visitor':
        if (p.ref && p.ref.fleeing) { act(Game.catchThief(p.ref)); break; }
        sfx('click'); openInspector('visitor', p.ref); break;
      case 'staff': sfx('click'); openInspector('staff', p.ref); break;
      case 'item': sfx('click'); openInspector('item', p.ref); break;
      default: if (st.insp) closeInspector(); break;
    }
  }
  function onKey(e) {
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = e.key.toLowerCase();
    if (k === 'escape') {
      e.preventDefault();
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae.blur && ae.closest && ae.closest('#ui')) ae.blur();
      onEscape();
      return;
    }
    if (st.modal) {
      if (k === 'enter' && st.modal.name !== 'menu') { /* let the focused button handle it */ }
      return;
    }
    if (st.screen !== 'game' || !Game.s) return;
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].indexOf(k) >= 0) {
      st.keys[k] = true; st.follow = null;
      if (k.startsWith('arrow')) e.preventDefault();
      return;
    }
    if (e.repeat) return;
    if (k === ' ' || e.code === 'Space') { e.preventDefault(); setSpeed(Game.speed > 0 ? 0 : (st.lastSpeed || 1)); return; }
    if (k === '1') setSpeed(1);
    else if (k === '2') setSpeed(2);
    else if (k === '3') setSpeed(4);
    else if (k === 'f') { try { Render.fit(); } catch (err) { /* ignore */ } st.follow = null; }
    else if (k === 'r') flipGhost();
    else if (k === 'g') togglePanel('goals');
    else if (k === 'm') togglePanel('finance');
  }
  function onEscape() {
    if (st.modal) { if (st.modal.closable !== false) { sfx('click'); closeModal(); } return; }
    if (st.screen === 'campaign') { sfx('click'); showTitle(); return; }
    if (st.screen !== 'game') return;
    if (st.placing) { cancelPlacing(); return; }
    if (st.cat) { sfx('click'); closeTray(); return; }
    if (st.insp) { sfx('click'); closeInspector(); return; }
    if (st.panel) { sfx('click'); closePanel(); return; }
    if (!$('tip').classList.contains('hidden') && st.tipClose) { st.tipClose(); return; }
    sfx('click');
    showMenu();
  }

  // ==========================================================
  // layout: keep panels clear of the HUD, the dock and the tray
  // ==========================================================
  function layout() {
    const vh = window.innerHeight;
    const bb = $('buildbar');
    let bottom = 96;
    if (!bb.classList.contains('hidden')) {
      const r = bb.getBoundingClientRect();
      if (r.height > 0) bottom = vh - r.top + 10;
    }
    const top = 58 + 12;
    const panel = $('panel'), ins = $('inspector'), tipEl2 = $('tip');
    panel.style.bottom = bottom + 'px';
    panel.style.maxHeight = Math.max(200, vh - top - bottom) + 'px';
    ins.style.maxHeight = Math.max(200, vh - top - bottom) + 'px';
    tipEl2.style.bottom = bottom + 'px';
    // the tip and the side panel share the left edge: lift the tip over the panel's area if both are open
    const pOpen = !panel.classList.contains('hidden'), iOpen = !ins.classList.contains('hidden');
    // tell the camera which screen edges the UI covers (fit() and the pan clamp respect them)
    try {
      if (Render.margins) {
        const M = Render.margins;
        if (st.screen === 'game') {
          M.top = top - 4; M.bottom = bottom; M.left = pOpen ? panel.offsetWidth + 16 : 12; M.right = iOpen ? ins.offsetWidth + 16 : 12;
        } else { M.top = 0; M.bottom = 0; M.left = 0; M.right = 0; }
      }
    } catch (e) { /* ignore */ }
    if (pOpen && !iOpen) { tipEl2.style.left = 'auto'; tipEl2.style.right = '12px'; }
    else if (pOpen && iOpen) { tipEl2.style.left = 'auto'; tipEl2.style.right = (ins.offsetWidth + 24) + 'px'; }
    else { tipEl2.style.left = '12px'; tipEl2.style.right = 'auto'; }
  }

  // ==========================================================
  // per-frame update
  // ==========================================================
  function update(dt) {
    if (!st.inited) return;
    if (st.bannerTimer > 0) {
      // keep the banner below the toast stack so the two never overlap
      const b = $('banner'), tb = $('toasts');
      let y = Math.max((st.hudH || (st.hudH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hud-h')) || 58)) + 80, window.innerHeight * 0.27);
      if (tb.children.length) y = Math.max(y, tb.getBoundingClientRect().bottom + 12);
      y = Math.round(y);
      if (st.bannerY !== y) { st.bannerY = y; b.style.top = y + 'px'; }
      st.bannerTimer -= dt;
      if (st.bannerTimer <= 0) { const b = $('banner'); b.classList.add('out'); setTimeout(() => { if (st.bannerTimer <= 0) b.classList.add('hidden'); }, 400); }
    }
    if (st.screen !== 'game' || !Game.s) return;
    updateHUD(dt);
    if (st.tipTimer > 0 && !st.modal) { st.tipTimer -= dt; if (st.tipTimer <= 0 && st.tipClose) st.tipClose(); }
    if (st.floorConfirmT > 0) { st.floorConfirmT -= dt; if (st.floorConfirmT <= 0) refreshDock(); }
    // held-key panning
    if (!st.modal) {
      const K = st.keys, sp = 620 * dt;
      let px = 0, py = 0;
      if (K.a || K.arrowleft) px += sp;
      if (K.d || K.arrowright) px -= sp;
      if (K.w || K.arrowup) py += sp;
      if (K.s || K.arrowdown) py -= sp;
      if (px || py) {
        try { Render.pan(px, py); } catch (e) { /* ignore */ }
        if (st.placing && st.lastPointer && st.lastPointer.type === 'mouse') updateGhost(st.lastPointer.x, st.lastPointer.y);
      }
    }
    // follow cam
    const f = st.follow;
    if (f) {
      if (f.gone) st.follow = null;
      else { try { Render.focus(f.x, f.y - 30); } catch (e) { /* ignore */ } }
    }
    st.refreshT -= dt;
    if (st.refreshT <= 0 || st.dirty) {
      const tick = st.refreshT <= 0;
      if (tick) { st.refreshT = 0.5; st.refreshCount = (st.refreshCount || 0) + 1; }
      st.dirty = false;
      refreshDock();
      refreshTray();
      refreshInspector();
      if (st.panelObj && st.panelObj.refresh) { try { st.panelObj.refresh(); } catch (e) { console.error(e); } }
    }
  }

  // ==========================================================
  // init
  // ==========================================================
  function init() {
    if (st.inited) return;
    st.inited = true;
    initHUD();
    initTooltips();
    initInput();
    $('trayClose').onclick = () => { sfx('click'); closeTray(); };
    $('modalWrap').addEventListener('pointerdown', e => {
      if (e.target === $('modalWrap') && st.modal && st.modal.closable !== false && st.modal.name !== 'day') { sfx('click'); closeModal(); }
    });
    Game.on(onGame);
    document.addEventListener('visibilitychange', () => { if (document.hidden) st.keys = {}; });
  }

  return {
    init, update, showTitle, showCampaign, play, toast, tip, banner,
    inGame: () => st.screen === 'game' && !!Game.s && !Game.s.demo,
    openInspector, closeInspector, openPanel, closePanel, openTray, closeTray, showMenu, startPlacing, cancelPlacing,
    get state() { return st; },
  };
})();
