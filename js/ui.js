// ============================================================
// DOM UI: top bar, side panel tabs, shop info, toasts, modals, input
// ============================================================

const $ = sel => document.querySelector(sel);

const UI = {
  tab: 'build',
  buildCat: 'food',

  init() {
    // Speed buttons
    document.querySelectorAll('[data-speed]').forEach(b => b.addEventListener('click', () => UI.setSpeed(+b.dataset.speed)));
    $('#btn-save').addEventListener('click', () => { G.save() ? UI.toast('💾 Game saved') : UI.toast('Could not save'); });
    $('#btn-menu').addEventListener('click', () => UI.showMenu());
    document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => { UI.tab = t.dataset.tab; UI.renderPanel(); }));

    G.on((type, data) => {
      if (type === 'toast') UI.toast(data);
      if (type === 'change' || type === 'reset') UI.renderPanel();
      if (type === 'dayEnd') UI.showReport(data);
      if (type === 'bankrupt') UI.showBankrupt();
      if (type === 'win') UI.showWin();
    });

    UI.bindCanvas();
    UI.bindKeys();
    setInterval(() => { UI.renderTop(); if (UI.tab === 'finance' || UI.tab === 'goals' || UI.tab === 'build' || UI.tab === 'staff' || UI.tab === 'ads') UI.refreshDynamic(); }, 250);
  },

  setSpeed(n) {
    if (n === 0) G.paused = !G.paused;
    else { G.speed = n; G.paused = false; }
    document.querySelectorAll('[data-speed]').forEach(b => {
      const v = +b.dataset.speed;
      b.classList.toggle('on', v === 0 ? G.paused : (!G.paused && G.speed === v));
    });
  },

  // ----------------------------------------------------------
  renderTop() {
    const s = G.state;
    $('#money').textContent = fmtMoney(s.money);
    $('#money').classList.toggle('neg', s.money < 0);
    $('#day').textContent = 'Day ' + s.day;
    $('#clock').textContent = fmtTime(s.minute) + (G.isOpen() ? '' : ' 🌙');
    $('#stars').innerHTML = starsHtml(G.starRating());
    $('#visitors').textContent = '👥 ' + G.visitors.filter(v => !v.thief || !v.caught).length;
    $('#sat').textContent = '😊 ' + Math.round(s.avgSat || 50) + '%';
  },

  refreshDynamic() {
    // Cheap refresh: enable/disable buttons by money
    document.querySelectorAll('[data-cost]').forEach(el => {
      const cost = +el.dataset.cost, unlock = +(el.dataset.unlock || 0);
      el.classList.toggle('poor', G.state.money < cost);
      el.classList.toggle('locked', G.state.rating + 0.001 < unlock);
    });
    if (UI.tab === 'finance') UI.renderFinanceToday();
    if (R.selected) UI.renderInfo();
  },

  renderPanel() {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.tab === UI.tab));
    const el = $('#panel-body');
    const fn = { build: UI.panelBuild, staff: UI.panelStaff, ads: UI.panelAds, finance: UI.panelFinance, goals: UI.panelGoals }[UI.tab];
    el.innerHTML = '';
    fn(el);
    UI.refreshDynamic();
    UI.renderTop();
  },

  panelBuild(el) {
    const s = G.state;
    const cats = h('div', 'cats');
    for (const c of SHOP_CATS) {
      const b = h('button', 'cat' + (UI.buildCat === c.key ? ' on' : ''), c.label);
      b.onclick = () => { UI.buildCat = c.key; UI.renderPanel(); };
      cats.appendChild(b);
    }
    el.appendChild(cats);

    const list = h('div', 'items');
    for (const [key, def] of Object.entries(SHOPS)) {
      if (def.cat !== UI.buildCat) continue;
      const it = h('div', 'item' + (R.placing === key ? ' on' : ''));
      it.dataset.cost = def.cost; it.dataset.unlock = def.unlock;
      const serves = def.serves ? `${iconFor(def.serves)} ${(NEEDS[def.serves] || GOODS[def.serves]).label}` : def.appeal ? `✨ Appeal +${def.appeal}` : '♻ Less litter on floor';
      it.innerHTML = `
        <div class="ic">${def.icon}</div>
        <div class="meta">
          <div class="nm">${def.name}</div>
          <div class="sub">${serves} · ${def.w} slot${def.w > 1 ? 's' : ''}${def.price ? ' · $' + def.price + '/sale' : ''}</div>
          <div class="sub">Upkeep $${def.upkeep}/day</div>
        </div>
        <div class="cost">${fmtMoney(def.cost)}${def.unlock ? `<div class="lock">🔒 ${def.unlock}★</div>` : ''}</div>`;
      it.onclick = () => {
        if (s.rating + 0.001 < def.unlock) return UI.toast(`🔒 ${def.name} needs a ${def.unlock}-star rating`);
        UI.startPlacing(R.placing === key ? null : key);
      };
      list.appendChild(it);
    }
    el.appendChild(list);

    const extra = h('div', 'extra');
    if (s.floors < CFG.MAX_FLOORS) {
      const fc = floorCost(s);
      const b = h('button', 'big', `🏗️ Build floor ${s.floors + 1} — ${fmtMoney(fc)}`);
      b.dataset.cost = fc;
      b.onclick = () => { if (G.addFloor()) { R.clampCam(); } };
      extra.appendChild(b);
    } else extra.appendChild(h('div', 'note', 'All floors built!'));
    if (s.elevLevel < ELEVATOR.maxLevel) {
      const ec = ELEVATOR.levels[s.elevLevel + 1].cost;
      const b = h('button', 'big', `🛗 Faster elevator (L${s.elevLevel + 1}) — ${fmtMoney(ec)}`);
      b.dataset.cost = ec;
      b.onclick = () => G.upgradeElevator();
      extra.appendChild(b);
    }
    extra.appendChild(h('div', 'note', 'Tip: click a slot to build, right-click or Esc to stop. Click a shop to upgrade or demolish it.'));
    el.appendChild(extra);
  },

  panelStaff(el) {
    for (const [key, def] of Object.entries(STAFF)) {
      const it = h('div', 'item');
      it.dataset.cost = def.hire;
      const desc = key === 'janitor' ? 'Picks up litter so visitors stay happy.' : 'Patrols floors and catches shoplifters nearby.';
      it.innerHTML = `<div class="ic">${def.icon}</div><div class="meta"><div class="nm">Hire ${def.name}</div><div class="sub">${desc}</div><div class="sub">Salary $${def.salary}/day</div></div><div class="cost">${fmtMoney(def.hire)}</div>`;
      it.onclick = () => G.hire(key);
      el.appendChild(it);
    }
    el.appendChild(h('h4', '', `Your staff (${G.staff.length})`));
    if (!G.staff.length) el.appendChild(h('div', 'note', 'No staff yet. Litter will pile up and thieves go free.'));
    for (const a of G.staff) {
      const row = h('div', 'row');
      row.innerHTML = `<span>${STAFF[a.kind].icon} ${STAFF[a.kind].name} #${a.id}</span><span class="muted">Floor ${a.floor === 0 ? 'G' : a.floor}</span>`;
      const b = h('button', 'small danger', 'Fire');
      b.onclick = () => G.fire(a.id);
      row.appendChild(b);
      el.appendChild(row);
    }
    el.appendChild(h('div', 'note', `Litter on floors: ${G.trash.length}`));
  },

  panelAds(el) {
    el.appendChild(h('div', 'note', 'Advertising brings more visitors for a few days.'));
    for (const [key, ad] of Object.entries(ADS)) {
      const running = G.state.ads.find(a => a.key === key);
      const it = h('div', 'item' + (running ? ' on' : ''));
      it.dataset.cost = ad.cost; it.dataset.unlock = ad.unlock;
      it.innerHTML = `<div class="ic">${ad.icon}</div><div class="meta"><div class="nm">${ad.name}</div><div class="sub">+${Math.round(ad.boost * 100)}% visitors for ${ad.days} days</div>${running ? `<div class="sub good">Running — ${running.daysLeft} day(s) left</div>` : ''}</div><div class="cost">${fmtMoney(ad.cost)}${ad.unlock ? `<div class="lock">🔒 ${ad.unlock}★</div>` : ''}</div>`;
      it.onclick = () => G.runAd(key);
      el.appendChild(it);
    }
  },

  panelFinance(el) {
    el.appendChild(h('div', '', '<div id="fin-today"></div>'));
    const hist = G.state.history.slice(-7).reverse();
    el.appendChild(h('h4', '', 'Past days'));
    if (!hist.length) el.appendChild(h('div', 'note', 'No days finished yet.'));
    else {
      const t = h('table', 'fin');
      t.innerHTML = '<tr><th>Day</th><th>Income</th><th>Costs</th><th>Profit</th><th>👥</th></tr>' +
        hist.map(r => `<tr><td>${r.day}</td><td>${fmtMoney(r.income)}</td><td>${fmtMoney(r.expenses + r.theft)}</td><td class="${r.profit - r.theft >= 0 ? 'good' : 'bad'}">${fmtMoney(r.profit - r.theft)}</td><td>${r.visitors}</td></tr>`).join('');
      el.appendChild(t);
    }
    // Top shops
    const top = [...G.state.shops].filter(s => SHOPS[s.type].price).sort((a, b) => b.incomeTotal - a.incomeTotal).slice(0, 5);
    if (top.length) {
      el.appendChild(h('h4', '', 'Best earners (all time)'));
      for (const s of top) el.appendChild(h('div', 'row', `<span>${SHOPS[s.type].icon} ${SHOPS[s.type].name} (F${s.floor === 0 ? 'G' : s.floor})</span><span>${fmtMoney(s.incomeTotal)}</span>`));
    }
  },

  renderFinanceToday() {
    const el = $('#fin-today');
    if (!el) return;
    const s = G.state, t = s.today;
    const upkeep = s.shops.reduce((a, x) => a + SHOPS[x.type].upkeep * x.level, 0);
    const salaries = G.staff.reduce((a, x) => a + STAFF[x.kind].salary, 0);
    const building = s.floors * CFG.FLOOR_UPKEEP + s.elevLevel * ELEVATOR.upkeepPerLevel;
    el.innerHTML = `<h4>Today (day ${s.day})</h4>
      <div class="row"><span>Sales</span><span class="good">${fmtMoney(t.income)}</span></div>
      <div class="row"><span>Stolen</span><span class="bad">${fmtMoney(-t.theft)}</span></div>
      <div class="row"><span>Visitors served</span><span>${t.visitors}</span></div>
      <h4>Bills at midnight</h4>
      <div class="row"><span>Shop upkeep</span><span>${fmtMoney(upkeep)}</span></div>
      <div class="row"><span>Salaries</span><span>${fmtMoney(salaries)}</span></div>
      <div class="row"><span>Building & elevator</span><span>${fmtMoney(building)}</span></div>`;
  },

  panelGoals(el) {
    for (const g of GOALS) {
      const done = G.state.goalsDone[g.id];
      el.appendChild(h('div', 'row goal' + (done ? ' done' : ''), `<span>${done ? '✅' : '⬜'} ${g.text}</span><span class="muted">${g.reward ? '+' + fmtMoney(g.reward) : '🏁'}</span>`));
    }
  },

  // ----------------------------------------------------------
  // Shop info box
  // ----------------------------------------------------------
  renderInfo() {
    const box = $('#info');
    const shop = R.selected;
    if (!shop || !G.state.shops.includes(shop)) { box.hidden = true; R.selected = null; return; }
    const def = SHOPS[shop.type];
    box.hidden = false;
    const isDecor = def.cat === 'decor';
    const key = shop.id + ':' + shop.level + ':' + shop.incomeToday + ':' + shop.inside.length + ':' + shop.queue.length + ':' + Math.floor(G.state.money / 50);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    let html = `<div class="ih"><span class="ic">${def.icon}</span><div><b>${def.name}</b><div class="muted">Floor ${shop.floor === 0 ? 'G' : shop.floor}${isDecor ? '' : ' · Level ' + shop.level + '/' + MAX_SHOP_LEVEL}</div></div><button class="x" id="info-close">✕</button></div>`;
    if (!isDecor) {
      html += `<div class="row"><span>Price</span><span>${def.price ? '$' + shopPrice(shop) : 'Free'}</span></div>
        <div class="row"><span>Inside / queue</span><span>${shop.inside.length}/${shopCap(shop)} · ${shop.queue.length}</span></div>
        <div class="row"><span>Visits today</span><span>${shop.visitsToday}</span></div>
        <div class="row"><span>Income today</span><span class="good">${fmtMoney(shop.incomeToday)}</span></div>
        <div class="row"><span>Income total</span><span>${fmtMoney(shop.incomeTotal)}</span></div>
        <div class="row"><span>Upkeep</span><span>$${def.upkeep * shop.level}/day</span></div>`;
    } else {
      html += `<div class="note">${def.appeal ? 'Makes this floor nicer (+' + def.appeal + ' appeal).' : 'Visitors on this floor litter much less.'}</div>`;
    }
    html += '<div class="btns">';
    if (!isDecor && shop.level < MAX_SHOP_LEVEL) {
      const c = upgradeCost(shop);
      html += `<button id="info-up" class="${G.state.money < c ? 'poor' : ''}">⬆ Upgrade ${fmtMoney(c)}</button>`;
    }
    html += `<button id="info-del" class="danger">🗑 Demolish</button></div>`;
    box.innerHTML = html;
    $('#info-close').onclick = () => { R.selected = null; box.hidden = true; };
    if ($('#info-up')) $('#info-up').onclick = () => { G.upgrade(shop); box.dataset.key = ''; UI.renderInfo(); };
    $('#info-del').onclick = () => {
      UI.confirm(`Demolish ${def.name}? You get back half of what you spent.`, () => { G.demolish(shop); R.selected = null; box.hidden = true; });
    };
  },

  // ----------------------------------------------------------
  startPlacing(type) {
    R.placing = type;
    R.selected = null;
    $('#info').hidden = true;
    R.canvas.style.cursor = type ? 'crosshair' : 'default';
    UI.renderPanel();
  },

  bindCanvas() {
    const c = R.canvas;
    let drag = null;
    c.addEventListener('contextmenu', e => { e.preventDefault(); UI.startPlacing(null); });
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      drag = { y: e.clientY, cam: R.camY, moved: false };
    });
    window.addEventListener('pointerup', e => {
      if (!drag) return;
      const wasDrag = drag.moved;
      drag = null;
      if (wasDrag || e.target !== c) return;
      UI.clickWorld(e);
    });
    c.addEventListener('pointermove', e => {
      const r = c.getBoundingClientRect();
      const w = R.toWorld(e.clientX - r.left, e.clientY - r.top);
      R.hover = { floor: floorAt(w.y - 0.01), col: colAt(w.x) };
      if (R.placing) {
        // Center wider items on the cursor
        R.hover.col = colAt(w.x - (SHOPS[R.placing].w - 1) * CFG.SLOT_W / 2);
      }
      if (drag && Math.abs(e.clientY - drag.y) > 5) {
        drag.moved = true;
        R.camY = drag.cam - (e.clientY - drag.y) * R.dpr / R.scale;
        R.clampCam();
      }
    });
    c.addEventListener('pointerleave', () => { R.hover = null; });
    c.addEventListener('wheel', e => { e.preventDefault(); R.camY += e.deltaY * 0.6; R.clampCam(); }, { passive: false });
    window.addEventListener('resize', () => R.resize());
  },

  clickWorld(e) {
    const r = R.canvas.getBoundingClientRect();
    const w = R.toWorld(e.clientX - r.left, e.clientY - r.top);
    const floor = floorAt(w.y - 0.01);
    if (R.placing) {
      const col = R.hover ? R.hover.col : colAt(w.x);
      if (G.build(R.placing, floor, col)) {
        if (!e.shiftKey && G.state.money < SHOPS[R.placing].cost) UI.startPlacing(null);
      } else if (floor >= 0 && floor < G.state.floors && !canPlace(G.state, R.placing, floor, col)) {
        UI.toast('That spot is taken.');
      }
      return;
    }
    const shop = floor >= 0 && floor < G.state.floors ? shopAt(G.state, floor, colAt(w.x)) : null;
    R.selected = shop;
    $('#info').dataset.key = '';
    UI.renderInfo();
  },

  bindKeys() {
    window.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      if (e.key === 'Escape') { UI.startPlacing(null); R.selected = null; $('#info').hidden = true; }
      if (e.key === ' ') { e.preventDefault(); UI.setSpeed(0); }
      if (e.key === '1') UI.setSpeed(1);
      if (e.key === '2') UI.setSpeed(2);
      if (e.key === '3') UI.setSpeed(4);
      if (e.key === '4') UI.setSpeed(8);
    });
  },

  // ----------------------------------------------------------
  toast(msg) {
    const t = h('div', 'toast', msg);
    $('#toasts').appendChild(t);
    setTimeout(() => t.classList.add('out'), 3200);
    setTimeout(() => t.remove(), 3800);
    while ($('#toasts').children.length > 5) $('#toasts').firstChild.remove();
  },

  modal(html, buttons) {
    const m = $('#modal');
    m.innerHTML = `<div class="card">${html}<div class="btns"></div></div>`;
    const bb = m.querySelector('.btns');
    for (const [label, fn, cls] of buttons) {
      const b = h('button', cls || '', label);
      b.onclick = () => { m.hidden = true; if (fn) fn(); };
      bb.appendChild(b);
    }
    m.hidden = false;
  },

  confirm(text, yes) {
    const was = G.paused; G.paused = true;
    UI.modal(`<p>${text}</p>`, [['Cancel', () => { G.paused = was; }], ['Yes', () => { G.paused = was; yes(); }, 'danger']]);
  },

  showReport(r) {
    if (!UI.reportsOn) return;
    const was = G.paused; G.paused = true;
    const missing = r.missing.length ? `<p class="muted">Visitors looked for but couldn't find: ${r.missing.map(([k, n]) => iconFor(k) + ' ' + (NEEDS[k] || GOODS[k]).label + ' (' + n + ')').join(', ')}</p>` : '';
    UI.modal(`<h2>📊 Day ${r.day} report</h2>
      <div class="row"><span>Sales</span><span class="good">${fmtMoney(r.income)}</span></div>
      <div class="row"><span>Stolen goods</span><span class="bad">${fmtMoney(-r.theft)}</span>${r.caught ? ` <span class="muted">(${r.caught} thief/thieves caught)</span>` : ''}</div>
      <div class="row"><span>Shop upkeep</span><span class="bad">${fmtMoney(-r.upkeep)}</span></div>
      <div class="row"><span>Salaries</span><span class="bad">${fmtMoney(-r.salaries)}</span></div>
      <div class="row"><span>Building & elevator</span><span class="bad">${fmtMoney(-r.building)}</span></div>
      <div class="row total"><span>Profit</span><span class="${r.profit - r.theft >= 0 ? 'good' : 'bad'}">${fmtMoney(r.profit - r.theft)}</span></div>
      <div class="row"><span>Visitors</span><span>${r.visitors}</span></div>
      <div class="row"><span>Avg. happiness</span><span>${r.sat}%</span></div>
      <div class="row"><span>Rating</span><span>${starsHtml(Math.round(r.rating * 2) / 2)}</span></div>
      ${missing}
      <label class="chk"><input type="checkbox" id="rep-off"> Don't show daily reports</label>`,
      [['Next day ▶', () => { G.paused = was; if ($('#rep-off') && $('#rep-off').checked) UI.reportsOn = false; }]]);
    const cb = $('#rep-off');
    if (cb) cb.onchange = () => { UI.reportsOn = !cb.checked; };
  },
  reportsOn: true,

  showBankrupt() {
    G.paused = true;
    UI.modal(`<h2>💥 Bankrupt!</h2><p>Your debt passed ${fmtMoney(CFG.BANKRUPT_AT)}. The bank has taken the mall.</p>`,
      [['Start over', () => { localStorage.removeItem(SAVE_KEY); G.start(true); R.scrollToBottom(); UI.setSpeed(1); }]]);
  },

  showWin() {
    UI.modal(`<h2>🏆 You're a plaza mogul!</h2><p>You saved up $100,000. Keep playing to finish every goal.</p>`, [['Keep playing', null]]);
  },

  showMenu() {
    const was = G.paused; G.paused = true;
    UI.modal(`<h2>🏬 Plaza Builder</h2>
      <p>Build shops, keep visitors happy, and grow your mall to 8 floors and a 5-star rating.</p>
      <ul class="help">
        <li>Visitors get <b>hungry, thirsty</b>, need the <b>restroom</b>, want <b>fun</b>, and come with a <b>shopping list</b>.</li>
        <li>If nothing in your mall meets a need, they get unhappy. Check the daily report to see what they were missing.</li>
        <li>Food makes <b>litter</b> — hire janitors and place trash bins. <b>Thieves</b> steal — hire guards.</li>
        <li>Happy visitors + variety + clean floors = higher <b>star rating</b> → more visitors and new shops unlocked.</li>
        <li>Bills are paid every midnight. Don't fall below ${fmtMoney(CFG.BANKRUPT_AT)}!</li>
        <li>Keys: <b>Space</b> pause, <b>1–4</b> speed, <b>Esc</b> cancel, mouse wheel / drag to scroll.</li>
      </ul>`,
      [['New game', () => UI.confirm('Start a new game? Your current mall will be lost.', () => { localStorage.removeItem(SAVE_KEY); G.start(true); R.scrollToBottom(); UI.setSpeed(1); })],
       ['Resume', () => { G.paused = was; }]]);
  },
};

function h(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

function starsHtml(v) {
  let out = '';
  for (let i = 1; i <= 5; i++) out += `<span class="${v >= i ? 'st full' : v >= i - 0.5 ? 'st half' : 'st'}">★</span>`;
  return out;
}
