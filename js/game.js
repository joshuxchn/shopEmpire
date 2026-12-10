// ============================================================
// Game state, simulation loop, economy, save/load
// ============================================================

const SAVE_KEY = 'plaza-builder-save-v1';

const G = {
  state: null,
  visitors: [],
  staff: [],
  trash: [],
  popups: [],
  floorAppeal: [],
  binFloors: [],
  speed: 1,
  paused: false,
  missing: {},        // key -> count of visitors who wanted it today but found none
  listeners: [],

  newState() {
    return {
      version: 1,
      money: CFG.START_MONEY,
      day: 1,
      minute: CFG.OPEN_HOUR * 60 - 20,
      floors: 1,
      shops: [],
      staff: [],
      elevLevel: 1,
      ads: [],
      satHistory: [],
      rating: 1,
      totalVisitors: 0,
      bestDay: 0,
      bestVisitors: 0,
      goalsDone: {},
      today: G.blankDay(),
      history: [],
      mallName: 'Plaza Builder Mall',
    };
  },

  blankDay() { return { income: 0, visitors: 0, theft: 0, caught: 0, building: 0, satSum: 0, satN: 0 }; },

  start(fresh) {
    const saved = !fresh && G.load();
    G.state = saved || G.newState();
    G.visitors = []; G.trash = []; G.popups = []; G.missing = {};
    // Rebuild runtime fields
    for (const s of G.state.shops) { s.inside = []; s.queue = []; s.removed = false; }
    G.staff = G.state.staff.map(st => { const a = new Staff(st.kind, 0); a.id = st.id; return a; });
    _uid = Math.max(1000, ...G.state.shops.map(s => s.id), ...G.state.staff.map(s => s.id)) + 1;
    G.recalcFloors();
    G.emit('reset');
  },

  // ----------------------------------------------------------
  // Persistence
  // ----------------------------------------------------------
  save() {
    const s = G.state;
    const data = Object.assign({}, s, {
      shops: s.shops.map(({ id, type, floor, col, level, incomeToday, incomeTotal, visitsToday }) =>
        ({ id, type, floor, col, level, incomeToday, incomeTotal, visitsToday })),
      staff: G.staff.map(a => ({ id: a.id, kind: a.kind })),
    });
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); return true; } catch (e) { return false; }
  },

  load() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || s.version !== 1) return null;
      return Object.assign(G.newState(), s);
    } catch (e) { return null; }
  },

  hasSave() { try { return !!localStorage.getItem(SAVE_KEY); } catch (e) { return false; } },
  clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* storage blocked */ } },

  // ----------------------------------------------------------
  // Events for the UI
  // ----------------------------------------------------------
  on(fn) { G.listeners.push(fn); },
  emit(type, data) { for (const fn of G.listeners) fn(type, data); },

  // ----------------------------------------------------------
  // Time helpers
  // ----------------------------------------------------------
  hour() { return (G.state.minute / 60) % 24; },
  isOpen() { const h = G.hour(); return h >= CFG.OPEN_HOUR && h < CFG.CLOSE_HOUR; },

  // Visitor flow across the day: two peaks (lunch, evening)
  dayCurve() {
    const h = G.hour();
    if (!G.isOpen()) return 0;
    return 0.45 + 0.55 * Math.exp(-Math.pow((h - 12.5) / 2, 2)) + 0.6 * Math.exp(-Math.pow((h - 18) / 2, 2));
  },

  adBoost() { return G.state.ads.reduce((a, ad) => a + ad.boost, 0); },

  maxVisitors() { return CFG.MAX_VISITORS_BASE + CFG.MAX_VISITORS_PER_FLOOR * G.state.floors; },

  // ----------------------------------------------------------
  // Main tick
  // ----------------------------------------------------------
  spawnAcc: 0,
  tick(realDt) {
    if (G.paused || !G.state) return;
    let mult = G.speed;
    if (!G.isOpen() && G.visitors.length === 0) mult *= CFG.NIGHT_FAST;
    // Sub-step to keep movement stable at high speed
    let remaining = realDt * mult;
    while (remaining > 0) {
      const dt = Math.min(remaining, 0.1);
      remaining -= dt;
      G.step(dt);
    }
  },

  step(dt) {
    const s = G.state;
    const prevMin = s.minute;
    s.minute += dt * CFG.MIN_PER_SEC;
    if (s.minute >= 1440) { s.minute -= 1440; G.endDay(); }

    // Spawning
    if (G.isOpen()) {
      const rate = CFG.BASE_SPAWN * (0.35 + s.rating * 0.4) * (1 + G.adBoost()) * G.dayCurve()
        * Math.min(1, 0.3 + G.state.shops.length * 0.12);
      G.spawnAcc += rate * dt;
      while (G.spawnAcc >= 1) {
        G.spawnAcc -= 1;
        if (G.visitors.length < G.maxVisitors()) G.visitors.push(new Visitor(Math.random() < 0.5));
      }
    }

    // Shops: let queued people in
    for (const shop of s.shops) {
      while (shop.queue.length && shop.inside.length < shopCap(shop)) {
        const v = shop.queue.shift();
        v.enter(shop);
      }
    }

    for (const v of G.visitors) v.update(dt);
    for (const a of G.staff) a.update(dt);

    // Remove visitors who left
    if (G.visitors.some(v => v.done)) {
      G.visitors = G.visitors.filter(v => {
        if (!v.done) return true;
        if (!v.thief || !v.caught) G.recordVisit(v);
        return false;
      });
    }

    for (const p of G.popups) { p.t -= dt; p.y -= 18 * dt; }
    G.popups = G.popups.filter(p => p.t > 0);

    // Throttled checks
    G._slow = (G._slow || 0) + dt;
    if (G._slow > 1) { G._slow = 0; G.updateRating(); G.checkGoals(); }

    // Notify UI when the in-game hour changes
    if (Math.floor(prevMin / 60) !== Math.floor(s.minute / 60)) {
      const h = Math.floor(s.minute / 60);
      if (h === CFG.OPEN_HOUR) G.emit('toast', '🌅 The mall is open!');
      if (h === CFG.CLOSE_HOUR) G.emit('toast', '🌙 Closing time — visitors are heading home.');
    }
  },

  recordVisit(v) {
    const s = G.state;
    if (v.thief) return;
    s.totalVisitors++;
    s.today.visitors++;
    s.today.satSum += v.sat; s.today.satN++;
    s.satHistory.push(Math.round(v.sat));
    if (s.satHistory.length > 60) s.satHistory.shift();
  },

  updateRating() {
    const s = G.state;
    const avg = s.satHistory.length ? s.satHistory.reduce((a, b) => a + b, 0) / s.satHistory.length : 50;
    const served = new Set(s.shops.map(x => SHOPS[x.type].serves).filter(Boolean));
    const variety = served.size;                      // up to 10
    const decor = s.shops.filter(x => SHOPS[x.type].cat === 'decor').length;
    const trashPenalty = Math.min(1.5, G.trash.length / (s.floors * 8));
    const raw = avg / 100 * 5;
    const cap = 0.5 + variety * 0.45 + Math.min(0.5, decor * 0.05) + s.floors * 0.1;
    const target = clamp(Math.min(raw, cap) - trashPenalty, 0, 5);
    // Move slowly towards the target
    s.rating += (target - s.rating) * 0.02;
    s.rating = clamp(s.rating, 0, 5);
    s.avgSat = avg;
  },

  starRating() { return Math.round(G.state.rating * 2) / 2; },

  checkGoals() {
    const s = G.state;
    for (const g of GOALS) {
      if (s.goalsDone[g.id]) continue;
      if (g.check(s)) {
        s.goalsDone[g.id] = true;
        s.money += g.reward;
        G.emit('toast', `🏆 Goal complete: ${g.text}` + (g.reward ? ` (+${fmtMoney(g.reward)})` : ''));
        if (g.id === 'rich') G.emit('win');
        G.emit('change');
      }
    }
  },

  endDay() {
    const s = G.state;
    const upkeep = s.shops.reduce((a, x) => a + SHOPS[x.type].upkeep * x.level, 0);
    const salaries = G.staff.reduce((a, x) => a + STAFF[x.kind].salary, 0);
    const building = s.floors * CFG.FLOOR_UPKEEP + s.elevLevel * ELEVATOR.upkeepPerLevel;
    const expenses = upkeep + salaries + building;
    s.money -= expenses;
    const report = {
      day: s.day,
      income: s.today.income,
      theft: s.today.theft,
      caught: s.today.caught,
      upkeep, salaries, building,
      construction: s.today.building,
      expenses,
      profit: s.today.income - expenses,
      visitors: s.today.visitors,
      sat: s.today.satN ? Math.round(s.today.satSum / s.today.satN) : 0,
      rating: s.rating,
      missing: Object.entries(G.missing).sort((a, b) => b[1] - a[1]).slice(0, 3),
    };
    s.history.push(report);
    if (s.history.length > 30) s.history.shift();
    s.bestDay = Math.max(s.bestDay, s.today.income);
    s.bestVisitors = Math.max(s.bestVisitors, s.today.visitors);
    s.today = G.blankDay();
    for (const sh of s.shops) { sh.incomeToday = 0; sh.visitsToday = 0; }
    for (const ad of s.ads) ad.daysLeft--;
    s.ads = s.ads.filter(a => a.daysLeft > 0);
    G.missing = {};
    s.day++;
    G.save();
    G.emit('dayEnd', report);
    if (s.money < CFG.BANKRUPT_AT) G.emit('bankrupt');
  },

  // ----------------------------------------------------------
  // Money events
  // ----------------------------------------------------------
  earn(amount, shop) {
    G.state.money += amount;
    G.state.today.income += amount;
    shop.incomeToday += amount;
    shop.incomeTotal += amount;
    G.popup(shopDoorX(shop), floorY(shop.floor) - 60, '+$' + amount, '#2ecc71');
  },

  theft(v, shop, price) {
    const s = G.state;
    const guard = G.staff.find(a => a.kind === 'guard' && a.floor === v.floor && !a.riding && Math.abs(a.x - v.x) < CFG.GUARD_RANGE);
    if (guard) {
      v.caught = true;
      v.say('🚨', 3);
      guard.goTo(v.floor, v.x);
      s.today.caught++;
      s.money += 25;
      G.popup(v.x, floorY(v.floor) - 50, 'Thief caught! +$25', '#f1c40f');
      v.target = null;
      v.speed *= 1.6;
      v.leave();
    } else {
      const loss = Math.round(price * 0.8);
      s.money -= loss;
      s.today.theft += loss;
      G.popup(shopDoorX(shop), floorY(shop.floor) - 60, '-$' + loss + ' stolen!', '#e74c3c');
    }
  },

  spend(amount) {
    if (G.state.money < amount) { G.emit('toast', '💸 Not enough money!'); return false; }
    G.state.money -= amount;
    G.state.today.building += amount;
    return true;
  },

  popup(x, y, text, color) { G.popups.push({ x, y, text, color, t: 1.6 }); },

  noteMissing(key) { G.missing[key] = (G.missing[key] || 0) + 1; },

  // ----------------------------------------------------------
  // Trash
  // ----------------------------------------------------------
  dropTrash(floor, x) {
    if (G.trash.length > 250) return;
    x = clamp(x, BX + 8, BX + BW - 8);
    if (Math.abs(x - SHAFT_X) < CFG.SLOT_W / 2) x += CFG.SLOT_W * (x < SHAFT_X ? -0.6 : 0.6);
    G.trash.push({ floor, x, kind: randInt(0, 3), gone: false, claimed: null });
  },
  removeTrash(tr) {
    tr.gone = true;
    G.trash = G.trash.filter(t => t !== tr);
  },

  // ----------------------------------------------------------
  // Building actions
  // ----------------------------------------------------------
  build(type, floor, col) {
    const def = SHOPS[type];
    if (!canPlace(G.state, type, floor, col)) return false;
    if (G.state.rating + 0.001 < def.unlock) { G.emit('toast', `🔒 Needs a ${def.unlock}-star rating`); return false; }
    if (!G.spend(def.cost)) return false;
    const shop = { id: uid(), type, floor, col, level: 1, incomeToday: 0, incomeTotal: 0, visitsToday: 0, inside: [], queue: [], removed: false };
    G.state.shops.push(shop);
    G.popup(shopDoorX(shop), floorY(floor) - 50, '-' + fmtMoney(def.cost), '#e67e22');
    G.recalcFloors();
    G.emit('change');
    return true;
  },

  demolish(shop) {
    const def = SHOPS[shop.type];
    let invested = def.cost;
    for (let l = 1; l < shop.level; l++) invested += Math.round(def.cost * 0.8 * l);
    const refund = Math.round(invested * CFG.REFUND);
    shop.removed = true;
    for (const v of [...shop.inside, ...shop.queue]) { v.hidden = false; v.mode = 'decide'; v.target = null; v.decideDelay = 0.5; }
    shop.inside = []; shop.queue = [];
    G.state.shops = G.state.shops.filter(s => s !== shop);
    G.state.money += refund;
    G.popup(shopDoorX(shop), floorY(shop.floor) - 50, '+' + fmtMoney(refund), '#2ecc71');
    G.recalcFloors();
    G.emit('change');
  },

  upgrade(shop) {
    if (shop.level >= MAX_SHOP_LEVEL || SHOPS[shop.type].cat === 'decor') return false;
    if (!G.spend(upgradeCost(shop))) return false;
    shop.level++;
    G.popup(shopDoorX(shop), floorY(shop.floor) - 60, '⭐ Level ' + shop.level, '#f1c40f');
    G.emit('change');
    return true;
  },

  addFloor() {
    if (G.state.floors >= CFG.MAX_FLOORS) return false;
    if (!G.spend(floorCost(G.state))) return false;
    G.state.floors++;
    G.recalcFloors();
    G.emit('toast', `🏗️ Floor ${G.state.floors} built!`);
    G.emit('change');
    return true;
  },

  upgradeElevator() {
    const s = G.state;
    if (s.elevLevel >= ELEVATOR.maxLevel) return false;
    if (!G.spend(ELEVATOR.levels[s.elevLevel + 1].cost)) return false;
    s.elevLevel++;
    G.emit('toast', `🛗 Elevator upgraded to level ${s.elevLevel}`);
    G.emit('change');
    return true;
  },

  hire(kind) {
    if (!G.spend(STAFF[kind].hire)) return false;
    const a = new Staff(kind, 0);
    a.x = Math.random() < 0.5 ? BX + 10 : BX + BW - 10;
    G.staff.push(a);
    G.state.staff = G.staff.map(x => ({ id: x.id, kind: x.kind }));
    G.emit('change');
    return true;
  },

  fire(id) {
    const a = G.staff.find(x => x.id === id);
    if (!a) return;
    if (a.task && a.task.trash) a.task.trash.claimed = null;
    G.staff = G.staff.filter(x => x !== a);
    G.state.staff = G.staff.map(x => ({ id: x.id, kind: x.kind }));
    G.emit('change');
  },

  runAd(key) {
    const ad = ADS[key];
    if (G.state.rating + 0.001 < ad.unlock) return false;
    if (G.state.ads.some(a => a.key === key)) { G.emit('toast', 'That campaign is already running.'); return false; }
    if (!G.spend(ad.cost)) return false;
    G.state.ads.push({ key, boost: ad.boost, daysLeft: ad.days });
    G.emit('toast', `${ad.icon} ${ad.name} campaign started!`);
    G.emit('change');
    return true;
  },

  recalcFloors() {
    G.floorAppeal = []; G.binFloors = [];
    for (const s of G.state.shops) {
      const def = SHOPS[s.type];
      if (def.appeal) G.floorAppeal[s.floor] = (G.floorAppeal[s.floor] || 0) + def.appeal;
      if (def.binFloor) G.binFloors[s.floor] = true;
    }
  },
};
