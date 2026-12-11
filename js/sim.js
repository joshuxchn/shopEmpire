'use strict';
// ============================================================
// sim.js — Game: state, clock, arrivals, economy, popularity,
// events, objectives, staff, save/load and every player action.
// No DOM access (runs under Node); localStorage only behind
// typeof checks and try/catch.
//
// Everything in SPEC.md section 6.6 is here under the same name.
// A few extras that the UI / renderer may find handy:
//   Game.time                 sim seconds since this game was started / loaded
//   Game.missing              today's unmet desires so far: { needOrWishKey: count }
//   Game.thieves              visitors currently fleeing with loot
//   Game.canUpgrade(item)     false for decor / transport and at the top level (upgradeCost is 0 then)
//   Game.popBreakdown()       { target, score, cap, mood, moodPart, variety, decor, quality, litter, broken, complaints, buzz }
//   Game.popTarget()          the number popularity is drifting towards
//   Game.arrivalRate()        visitors per game hour right now
//   Game.avgMood()            average mood of recent leavers
//   Game.lastSave()           level key of the most recent save (or null) for a "Continue" button
//   Game.levelDef()           the LEVELS / SANDBOX entry of the running game
//   Game.eventDef()           today's EVENTS entry ({} when there is none)
//   Game.on(fn)               returns a function that removes the listener again
// Action results carry a little more than { ok, reason }: build -> item, demolish -> refund, hire -> staff.
//
// Notes for whoever draws this:
//   * 'change' is emitted for player actions and discrete state changes (unlocks, breakdowns, day end,
//     opening / closing ...), NOT for every sale: poll money, popularity, clock and visitor counts per frame.
//   * In demo mode only 'change' is ever emitted (no toasts, tips, reports or sounds).
//   * fx: { kind, x, y, text, color, t, life } in world px; they age in REAL seconds (also while paused) and
//     floating kinds (money, text, heart, star, smoke) already drift upwards a little as they age.
//   * bubble.t on agents counts DOWN in seconds; the sim clears the bubble at 0.
// ============================================================

// Only `Game` becomes a global; everything else stays private to this file.
const Game = (function () {
  // Pacing / economy tuning that belongs to the simulation (design data stays in data.js).
  const SIM = {
    STEP: 1 / 20,                 // longest simulation sub-step (s)
    POP_START: 5,                 // a brand-new mall already has a little buzz
    POP_RISE: 4.6, POP_FALL: 9,   // popularity can move at most this much per open day
    OPENING_BOOST: 1.4,           // day-1 curiosity: extra arrivals
  LAST_ENTRY: 20,               // nobody arrives in the last game minutes before closing
    APPEAL_PER_FLOOR: 14,         // decor appeal per floor for full decor marks
    LITTER_FREE: 0.12,            // litter per cell that nobody minds
    LITTER_PEN: 18, LITTER_PEN_MAX: 30,   // popularity lost per (litter per cell), and the most litter can cost
    COMPLAINT_PEN: 30, COMPLAINT_CAP: 10,  // popularity lost per basic need that visitors cannot satisfy ...
    COMPLAINT_BLADDER: 2.4, COMPLAINT_MAX: 26,   // ... a mall without a restroom gets a bad name fast
    ARRIVING_WEIGHT: 0.5,         // share of people still walking in that does NOT count towards the visitor cap
    DEMO_POP: 60,
    DEMO_NIGHT: 0.45,             // demo mall never closes; night arrivals are thinner
  DEMO_FILL: 0.72,              // the title-screen mall is kept lively but not jam-packed
    MAX_STAFF: 40,
    UNDO_SECS: 12,                // full refund when demolishing something just built
    FX_MAX: 160,
  };
  // Arrival multiplier per open hour (09..21): lunch and early-evening peaks.
  const DAY_CURVE = [0.5, 0.8, 1.0, 1.5, 1.4, 1.0, 0.9, 1.0, 1.3, 1.5, 1.2, 0.8, 0.4];
  const OPEN_SECS = (TUNE.CLOSE_H - TUNE.OPEN_H) * 60 / TUNE.MIN_PER_SEC;   // sim seconds in one open day
  const FX_FLOAT = { money: 20, text: 16, heart: 22, star: 14, smoke: 12 };
  const COL_GAIN = '#ffe066', COL_LOSS = '#ff6b6b', COL_NOTE = '#ffffff';

  // localStorage with an in-memory fallback (Node, private mode, blocked storage).
  const Store = {
    mem: {},
    ls() {
      try { if (typeof localStorage !== 'undefined' && localStorage) return localStorage; } catch (e) { /* blocked */ }
      return null;
    },
    get(k) {
      const ls = this.ls();
      if (ls) { try { const v = ls.getItem(k); if (v !== null && v !== undefined) return v; } catch (e) { /* fall back */ } }
      return Object.prototype.hasOwnProperty.call(this.mem, k) ? this.mem[k] : null;
    },
    set(k, v) {
      this.mem[k] = v;
      const ls = this.ls();
      if (ls) { try { ls.setItem(k, v); } catch (e) { /* quota / blocked: memory copy still works */ } }
      return true;
    },
    del(k) {
      delete this.mem[k];
      const ls = this.ls();
      if (ls) { try { ls.removeItem(k); } catch (e) { /* ignore */ } }
    },
  };
  const SAVE_PREFIX = 'topfloor.save.';
  const PROGRESS_KEY = 'topfloor.progress';
  const LAST_KEY = 'topfloor.last';
  const ITEM_SAVE_FIELDS = ['id', 'type', 'floor', 'col', 'w', 'level', 'flip', 'policy', 'broken',
    'incomeToday', 'incomeTotal', 'servedToday', 'servedTotal'];

  function dayCurve(h) {
    if (h < TUNE.OPEN_H || h >= TUNE.CLOSE_H) return 0;
    const i = h - TUNE.OPEN_H - 0.5, n = DAY_CURVE.length - 1;
    const a = clamp(Math.floor(i), 0, n), b = Math.min(n, a + 1);
    return lerp(DAY_CURVE[a], DAY_CURVE[b], clamp(i - a, 0, 1));
  }

  const Game = {
    TUNING: SIM,             // pacing numbers, exposed for tests and tweaking
    s: null,
    visitors: [], staff: [], litter: [], shafts: [], bus: null, fx: [],
    missing: {},             // today's unmet desires: key -> count
    thieves: [],             // visitors currently fleeing with loot
    speed: 1,
    time: 0,                 // sim seconds since this session of the game started
    stats: null,             // debugging / test counters
    _subs: [],
    _silent: false,

    // ==========================================================
    // events
    // ==========================================================
    on(fn) {
      if (typeof fn !== 'function') return function () {};
      this._subs.push(fn);
      return () => { const i = this._subs.indexOf(fn); if (i >= 0) this._subs.splice(i, 1); };
    },
    emit(type, data) {
      if (this._silent) return;
      // the title-screen mall keeps quiet: no toasts, tips, reports or sounds
      if (this.s && this.s.demo && type !== 'change') return;
      const subs = this._subs.slice();
      for (const fn of subs) {
        try { fn(type, data); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
      }
    },
    toast(text, kind) { this.emit('toast', { text, kind: kind || 'info' }); },
    _fail(reason) { this.emit('sfx', 'error'); return { ok: false, reason }; },

    // ==========================================================
    // new game / demo
    // ==========================================================
    _reset() {
      for (const v of this.visitors) v.gone = true;
      for (const a of this.staff) a.gone = true;
      this.visitors = []; this.staff = []; this.litter = []; this.shafts = [];
      this.bus = null; this.fx = []; this.missing = {}; this.thieves = [];
      this.time = 0;
      this.stats = { served: 0, left: 0, spawned: 0, turnedAway: 0, elevRides: 0, escRides: 0, stairRides: 0,
        watchdog: 0, emergency: 0, nan: 0, deterred: 0, queueQuits: 0, thefts: 0, breakdowns: 0,
        staySum: 0, spendSum: 0, doneSum: 0, zeroSpend: 0, why: {} };
      this._arrAcc = 0; this._busQueue = 0; this._busNeed = randInt(3, 6); this._busWait = 0;
      this._secT = 0; this._tipT = 2; this._objT = 0; this._popTarget = null;
      this._broken = []; this._crowd = []; this._undercover = 0; this._lastPopInt = -1;
      this._mascots = []; this._guards = []; this._outLeaving = 0; this._outArriving = 0;
    },

    _freshState(def) {
      return {
        v: 1,
        levelKey: def.key, mallName: def.sandbox ? 'My Mall' : def.name + ' Mall', demo: false,
        money: def.money, loan: 0, day: 1, minute: TUNE.START_MIN,
        cols: def.cols, floors: 1, maxFloors: def.maxFloors, theme: def.theme,
        popularity: SIM.POP_START,
        items: [], staff: [], ads: [],
        weather: 'clear', event: null,
        today: { income: 0, visitors: 0, theft: 0, caught: 0, spent: 0 },
        history: [],
        objectives: (def.objectives || []).map(o => ({ type: o.type, target: o.target, done: false })),
        completed: false, stars: 0,
        moodLog: [],
        totals: { income: 0, visitors: 0, served: 0, built: 0, stolen: 0, caught: 0, days: 0 },
        sandbox: !!def.sandbox,
        unlocked: {}, buzz: 0, best: { income: 0, visitors: 0 },
        tipDay: {}, eventShown: false, criticDone: false, lastEvent: null, bankrupt: false,
        missPrev: {}, visPrev: 0,
      };
    },

    newGame(levelKey) {
      const def = levelByKey(levelKey) || LEVELS[0];
      this._reset();
      const s = this.s = this._freshState(def);
      if (s.theme === 'snow' && chance(0.7)) s.weather = 'snow';
      this._checkUnlocks(false);
      World.rebuild();
      this.speed = 1;
      this.emit('change');
      return true;
    },

    // A prebuilt, busy mall for the title screen. Never saved, never closes, money does not matter.
    startDemo() {
      this._reset();
      const def = { key: 'demo', name: GAME_TITLE, theme: 'meadow', cols: 24, maxFloors: 3, money: 99999, objectives: [] };
      const s = this.s = this._freshState(def);
      s.demo = true; s.mallName = GAME_TITLE; s.floors = 3; s.popularity = SIM.DEMO_POP;
      s.day = 7;
      const L = [
        // ground floor
        ['restroom', 0, 0], ['cafe', 0, 2, 0, 2], ['plant', 0, 5], ['toys', 0, 6, 0, 3], ['stairs', 0, 9],
        ['fountain', 0, 12], ['burger', 0, 15, 0, 2], ['elevator', 0, 19], ['flowers', 0, 21], ['bin', 0, 23],
        // first floor
        ['books', 1, 0], ['clothes', 1, 3, 0, 2], ['bench', 1, 7], ['escalator', 1, 9], ['icecream', 1, 13, 0, 2],
        ['vending', 1, 15], ['music', 1, 16], ['elevator', 1, 19], ['plant', 1, 21], ['atm', 1, 22], ['bin', 1, 23],
        // second floor
        ['arcade', 2, 0, 0, 2], ['shoes', 2, 4], ['plant', 2, 7], ['juice', 2, 8], ['bench', 2, 10], ['salon', 2, 12],
        ['statue', 2, 15], ['pretzel', 2, 17], ['elevator', 2, 19], ['restroom', 2, 21], ['bin', 2, 23],
      ];
      for (const e of L) {
        const d = ITEMS[e[0]];
        s.items.push(this._makeItem({ id: uid(), type: e[0], floor: e[1], col: e[2], w: d.w, level: e[4] || 1, flip: !!e[3] }));
      }
      for (const kind of ['janitor', 'janitor', 'guard', 'tech', 'mascot']) {
        s.staff.push({ id: uid(), kind, name: pick(VISITOR_NAMES), level: kind === 'janitor' ? 2 : 1, assign: null, look: Agent.makeLook(kind) });
      }
      World.rebuild();
      this._spawnStaff();
      this.speed = 1;
      // warm up so the very first frame already shows a busy mall
      this._silent = true;
      s.minute = 10 * 60;
      for (let i = 0; i < 1500; i++) this._step(1 / 15);
      s.minute = 10 * 60 + 40; s.day = 7;
      this.fx = [];
      this._silent = false;
      this.emit('change');
      return true;
    },

    _makeItem(o) {
      const it = {
        id: o.id, type: o.type, floor: o.floor, col: o.col, w: o.w !== undefined ? o.w : ITEMS[o.type].w,
        level: o.level || 1, flip: !!o.flip, policy: o.policy || 0, broken: !!o.broken,
        incomeToday: o.incomeToday || 0, incomeTotal: o.incomeTotal || 0,
        servedToday: o.servedToday || 0, servedTotal: o.servedTotal || 0,
        // runtime, not saved
        inside: [], queue: [], keeperLook: null,
      };
      if (typeof ITEMS[it.type].keeper === 'number') it.keeperLook = Agent.makeLook('keeper');
      return it;
    },
    _spawnStaff() {
      for (const a of this.staff) { a.detach(); a.gone = true; }
      this.staff = [];
      for (const rec of this.s.staff) this.staff.push(new Staff(rec));
      this._staffLists();
    },
    _staffLists() {
      this._mascots = this.staff.filter(a => a.type === 'mascot');
      this._guards = this.staff.filter(a => a.type === 'guard');
    },

    // ==========================================================
    // save / load / campaign progress
    // ==========================================================
    _serialize() {
      const s = this.s;
      const out = {};
      for (const k in s) {
        if (k === 'items') out.items = s.items.map(it => { const o = {}; for (const f of ITEM_SAVE_FIELDS) o[f] = it[f]; return o; });
        else out[k] = s[k];
      }
      return out;
    },
    save() {
      const s = this.s;
      if (!s || s.demo || s.bankrupt) return false;
      try {
        const data = {
          v: 1, s: this._serialize(),
          litter: this.litter.map(l => ({ id: l.id, floor: l.floor, x: Math.round(l.x * 10) / 10, kind: l.kind })),
          missing: this.missing,
        };
        Store.set(SAVE_PREFIX + s.levelKey, JSON.stringify(data));
        Store.set(LAST_KEY, s.levelKey);
        return true;
      } catch (e) { return false; }
    },
    hasSave(levelKey) {
      try { return !!Store.get(SAVE_PREFIX + levelKey); } catch (e) { return false; }
    },
    deleteSave(levelKey) {
      try {
        Store.del(SAVE_PREFIX + levelKey);
        if (Store.get(LAST_KEY) === levelKey) Store.del(LAST_KEY);
      } catch (e) { /* ignore */ }
    },
    // Level key of the most recent save that still exists (or null). Handy for a "Continue" button.
    lastSave() {
      try {
        const k = Store.get(LAST_KEY);
        if (k && this.hasSave(k)) return k;
        for (const l of LEVELS.concat([SANDBOX])) if (this.hasSave(l.key)) return l.key;
      } catch (e) { /* ignore */ }
      return null;
    },
    load(levelKey) {
      let data;
      try {
        const raw = Store.get(SAVE_PREFIX + levelKey);
        if (!raw) return false;
        data = JSON.parse(raw);
      } catch (e) { return false; }
      const def = levelByKey(levelKey);
      if (!data || !data.s || !def || !Array.isArray(data.s.items)) return false;
      try {
        this._reset();
        const base = this._freshState(def);                       // pristine defaults for anything missing or broken
        const s = this.s = Object.assign(this._freshState(def), data.s);
        s.demo = false;
        s.today = Object.assign({ income: 0, visitors: 0, theft: 0, caught: 0, spent: 0 }, data.s.today || {});
        s.totals = Object.assign(base.totals, data.s.totals || {});
        s.best = Object.assign({ income: 0, visitors: 0 }, data.s.best || {});
        for (const k of ['unlocked', 'tipDay', 'missPrev']) if (!s[k] || typeof s[k] !== 'object') s[k] = {};
        for (const k of ['history', 'moodLog', 'ads', 'staff', 'objectives']) if (!Array.isArray(s[k])) s[k] = base[k];
        for (const k of ['money', 'loan', 'day', 'minute', 'popularity', 'buzz', 'cols', 'floors', 'maxFloors', 'visPrev']) {
          if (!Number.isFinite(s[k])) s[k] = base[k];
        }
        s.cols = clamp(s.cols | 0, 4, 80);
        s.maxFloors = clamp(s.maxFloors | 0, 1, 20);
        s.minute = clamp(s.minute, 0, 1439.99);
        s.popularity = clamp(s.popularity, 0, 100);
        s.day = Math.max(1, s.day | 0);
        s.floors = clamp(s.floors | 0, 1, s.maxFloors);
        s.ads = s.ads.filter(a => a && ADS[a.key]);
        s.staff = s.staff.filter(r => r && STAFF[r.kind]);
        if (s.event && !EVENTS[s.event.key]) s.event = null;
        s.levelKey = def.key;
        let maxId = 0;
        const items = [], taken = {};
        for (const o of data.s.items) {
          if (!o || !ITEMS[o.type]) continue;
          if (o.id > maxId) maxId = o.id;
          // drop anything a damaged save put outside the building or on top of something else
          const w = ITEMS[o.type].w;
          if (!(o.floor >= 0 && o.floor < s.floors && o.col >= 0 && o.col + w <= s.cols)) continue;
          let free = true;
          for (let c = o.col; c < o.col + w; c++) if (taken[o.floor + ':' + c]) free = false;
          if (!free) continue;
          for (let c = o.col; c < o.col + w; c++) taken[o.floor + ':' + c] = 1;
          o.w = w;
          o.level = clamp(o.level | 0, 1, TUNE.MAX_LEVEL);
          items.push(this._makeItem(o));
        }
        s.items = items;
        for (const r of s.staff) {
          if (r.id > maxId) maxId = r.id;
          if (r.assign === undefined) r.assign = null;
          if (r.assign !== null && !(r.assign >= 0 && r.assign < s.floors)) r.assign = null;
          if (!r.look) r.look = Agent.makeLook(r.kind);
        }
        this.litter = [];
        if (Array.isArray(data.litter)) {
          for (const l of data.litter) {
            if (!l || !isFinite(l.x) || !(l.floor >= 0 && l.floor < s.floors)) continue;
            this.litter.push({ id: l.id, floor: l.floor, x: l.x, kind: l.kind | 0 });
            if (l.id > maxId) maxId = l.id;
          }
        }
        this.missing = data.missing && typeof data.missing === 'object' ? data.missing : {};
        setUidFloor(maxId);
        World.rebuild();
        this._refreshBroken();
        this._spawnStaff();
        this._checkUnlocks(false);
        this.speed = 1;
        this.emit('change');
        return true;
      } catch (e) {
        if (typeof console !== 'undefined') console.error(e);
        try { this.startDemo(); } catch (e2) { this.s = null; }     // never leave a half-loaded game behind
        return false;
      }
    },

    progress() {
      try {
        const raw = Store.get(PROGRESS_KEY);
        const p = raw ? JSON.parse(raw) : {};
        return p && typeof p === 'object' ? p : {};
      } catch (e) { return {}; }
    },
    _saveProgress(levelKey, stars, days) {
      try {
        const p = this.progress();
        const old = p[levelKey];
        p[levelKey] = old ? { stars: Math.max(old.stars || 0, stars), days: Math.min(old.days || days, days) } : { stars, days };
        Store.set(PROGRESS_KEY, JSON.stringify(p));
      } catch (e) { /* ignore */ }
    },
    levelUnlocked(levelKey) {
      if (levelKey === 'sandbox') return true;
      const i = LEVELS.findIndex(l => l.key === levelKey);
      if (i < 0) return false;
      if (i === 0) return true;
      const p = this.progress();
      return !!p[LEVELS[i - 1].key] || !!p[levelKey];
    },

    // ==========================================================
    // time
    // ==========================================================
    setSpeed(n) {
      n = Number(n);
      if (!(n === 0 || n === 1 || n === 2 || n === 4)) n = 1;
      if (n === this.speed) return;
      this.speed = n;
      this.emit('sfx', 'tick');
      this.emit('change');
    },
    hour() { return this.s ? this.s.minute / 60 : 0; },
    isOpen() {
      const s = this.s;
      if (!s) return false;
      if (s.demo) return true;
      const h = s.minute / 60;
      return h >= TUNE.OPEN_H && h < TUNE.CLOSE_H;
    },
    eventDef() {
      const s = this.s;
      return (s && s.event && EVENTS[s.event.key]) || {};
    },
    levelDef() { return this.s ? (levelByKey(this.s.levelKey) || null) : null; },

    tick(realDt) {
      const s = this.s;
      if (!s || !(realDt > 0)) return;
      realDt = Math.min(realDt, 0.25);
      this._tickFx(realDt);                    // floaters live in real time, even while paused
      if (s.bankrupt || !(this.speed > 0)) return;
      const dt = realDt * this.speed;
      const n = Math.max(1, Math.ceil(dt / SIM.STEP)), h = dt / n;
      for (let i = 0; i < n && !s.bankrupt && this.s === s; i++) this._step(h);
    },

    _tickFx(dt) {
      const fx = this.fx;
      for (let i = fx.length - 1; i >= 0; i--) {
        const f = fx[i];
        f.t += dt;
        const up = FX_FLOAT[f.kind];
        if (up) f.y -= up * dt;
        if (f.t > f.life) fx.splice(i, 1);
      }
    },

    _step(dt) {
      const s = this.s;
      this.time += dt;

      // ---- clock ----
      const open = this.isOpen();
      let mult = 1;
      if (!s.demo && !open && this.visitors.length === 0 && !this.bus) mult = TUNE.NIGHT_SPEED;
      const prev = s.minute;
      s.minute += dt * TUNE.MIN_PER_SEC * mult;
      const crossed = m => prev < m && s.minute >= m;
      if (!s.demo) {
        if (crossed(8 * 60) && s.event && !s.eventShown) {
          s.eventShown = true;
          const ev = EVENTS[s.event.key];
          this.emit('event', { key: s.event.key, title: ev.title, text: ev.text });
        }
        if (crossed(TUNE.OPEN_H * 60)) {
          this._arrAcc += 1.6;                     // a couple of early birds are waiting at the door
          this.emit('sfx', 'open');
          if (s.day === 1 && !s.sandbox) this.toast('The doors are open! The first visitors are on their way.', 'info');
          this.emit('change');
        }
        if (crossed(TUNE.CLOSE_H * 60)) {
          this._onClose();
          if (s.day === 1 && !s.sandbox) this.toast('Closing time. Once the last visitor has left, the night flies by.', 'info');
          this.emit('change');
        }
      }
      if (s.minute >= 1440) {
        s.minute -= 1440;
        this._endDay();
        if (s.bankrupt) return;
      }

      // ---- people ----
      if (this.isOpen()) this._arrivals(dt);
      this._tickBus(dt);
      World.tickShafts(dt);
      const vis = this.visitors;
      let gone = false;
      for (let i = 0; i < vis.length; i++) { vis[i].tick(dt); if (vis[i].gone) gone = true; }
      if (gone) this.visitors = vis.filter(v => !v.gone);
      const staff = this.staff;
      for (let i = 0; i < staff.length; i++) staff[i].tick(dt);
      if (this.thieves.length) this._guardsCatch();

      // ---- slower housekeeping ----
      this._secT -= dt;
      if (this._secT <= 0) { this._secT += 1; this._everySecond(); }
      this._tickPop(dt);
      this._objT -= dt;
      if (this._objT <= 0) { this._objT = 0.5; this._checkObjectives(); }
      if (!s.demo) {
        this._tipT -= dt;
        if (this._tipT <= 0) { this._tipT = 3; this._tips(); }
      }
    },

    _everySecond() {
      const s = this.s;
      // where the crowds are (for the mascot) and how many thieves are still undercover
      const crowd = [];
      for (let f = 0; f < s.floors; f++) crowd.push({ n: 0, x: 0 });
      let under = 0, outLeaving = 0, outArriving = 0;
      const bw = World.BW();
      for (const v of this.visitors) {
        if (v.thief && !v.foiled && !v.caught && !v.fleeing) under++;
        if (v.floor === 0 && (v.x < 0 || v.x > bw)) { if (v.state === 'leave') outLeaving++; else if (v.state === 'arrive') outArriving++; }
        if (v.x < 0 || v.x > bw || !crowd[v.floor]) continue;
        crowd[v.floor].n++; crowd[v.floor].x += v.x;
      }
      for (const c of crowd) if (c.n) c.x /= c.n;
      this._crowd = crowd;
      this._undercover = under;
      this._outLeaving = outLeaving; this._outArriving = outArriving;
      // unlocks follow popularity
      const p = Math.floor(s.popularity);
      if (p !== this._lastPopInt) { this._lastPopInt = p; this._checkUnlocks(true); }
      // breakdowns, spread over the open hours
      if (!s.demo && this.isOpen() && s.day >= 2) this._rollBreakdowns();
      // popularity target is a little expensive: refresh it here
      this._popTarget = this.popTarget();
      // the critic drops in around noon
      if (!s.demo && !s.criticDone && this.eventDef().critic && s.minute >= 12 * 60 && this.isOpen()) {
        s.criticDone = true;
        const v = new Visitor('adult', { vip: true });
        this.visitors.push(v);
        this.toast('The critic has arrived. Best behaviour, everyone!', 'info');
      }
      if (this.fx.length > SIM.FX_MAX) this.fx.splice(0, this.fx.length - SIM.FX_MAX);
    },

    _onClose() {
      this.emit('sfx', 'close');
      for (const v of this.visitors) {
        if (v.state === 'think' || v.state === 'go' || v.state === 'queue' || v.state === 'stroll') v.leave('closing');
      }
    },

    // ==========================================================
    // arrivals
    // ==========================================================
    // Visitors per game hour right now.
    arrivalRate() {
      const s = this.s;
      let curve;
      if (s.demo) { const c = dayCurve(s.minute / 60); curve = c > 0 ? Math.max(c, 0.8) : SIM.DEMO_NIGHT; }
      else curve = s.minute >= TUNE.CLOSE_H * 60 - SIM.LAST_ENTRY ? 0 : dayCurve(s.minute / 60);
      const ev = this.eventDef();
      let r = (TUNE.ARR_BASE + s.popularity * TUNE.ARR_PER_POP) * curve * (1 + this.adBoost()) * (ev.arrivals || 1);
      if (s.day === 1 && !s.demo && !s.sandbox) r *= SIM.OPENING_BOOST;
      return r;
    },
    maxVisitors() {
      const s = this.s;
      if (!s) return 0;
      return Math.floor(TUNE.MAX_VIS_BASE + s.cols * s.floors * TUNE.MAX_VIS_PER_CELL);
    },
    adBoost() {
      const s = this.s;
      let b = 0;
      if (s) for (const a of s.ads) if (ADS[a.key]) b += ADS[a.key].boost;
      return b;
    },

    _arrivals(dt) {
      const perSec = this.arrivalRate() * TUNE.MIN_PER_SEC / 60;
      this._arrAcc += perSec * dt;
      const max = this.maxVisitors() * (this.s.demo ? SIM.DEMO_FILL : 1);
      while (this._arrAcc >= 1) {
        this._arrAcc -= 1;
        // only people inside the building take up room (those still on the way in count half)
        const pending = (this._busQueue + (this.bus ? Math.max(0, this.bus.pax) : 0)) * 0.5;
        if (this.visitors.length - this._outLeaving - this._outArriving * SIM.ARRIVING_WEIGHT + pending >= max) { this.stats.turnedAway++; continue; }
        if (chance(TUNE.BUS_SHARE)) this._busQueue++;
        else this._spawnVisitor(chance(0.5) ? -1 : 1);
      }
      if (this._busQueue > 0) {
        this._busWait += dt;
        if (!this.bus && (this._busQueue >= this._busNeed || this._busWait > 24)) {
          this.bus = { x: -OUTSIDE - 320, state: 'arriving', pax: this._busQueue, timer: 0 };
          this._busQueue = 0; this._busWait = 0; this._busNeed = randInt(3, 7);
        }
      }
    },

    _pickType() {
      const s = this.s, ev = this.eventDef();
      const table = [];
      for (const k in VISITOR_TYPES) {
        const T = VISITOR_TYPES[k];
        const boost = (ev.typeMult && ev.typeMult[k]) || 1;
        // an event that brings a crowd (tour group, school holiday) brings it whatever the mall's fame
        if (!s.demo && !s.sandbox && s.popularity < T.minPop && boost <= 1) continue;
        table.push([k, T.weight * boost]);
      }
      return wpick(table) || 'adult';
    },

    _spawnVisitor(side, x) {
      const s = this.s, ev = this.eventDef();
      let type = this._pickType();
      let thief = false;
      if (!s.demo && s.popularity >= TUNE.THIEF_MIN_POP && this._undercover + this.thieves.length < (ev.thief ? 3 : 2) &&
          chance(TUNE.THIEF_RATE * (ev.thief || 1)) && s.items.some(it => ITEMS[it.type].cat === 'shop' && !it.broken)) {
        thief = true;
        this._undercover++;
        if (type === 'kid' || type === 'senior') type = chance(0.5) ? 'teen' : 'adult';
      }
      const v = new Visitor(type, { thief, side, x });
      this.visitors.push(v);
      this.stats.spawned++;
      return v;
    },

    _tickBus(dt) {
      const b = this.bus;
      if (!b) return;
      if (b.state === 'arriving') {
        const left = BUS_STOP_X - b.x;
        const v = clamp(left * 1.9, 46, 300);
        b.x += v * dt;
        if (b.x >= BUS_STOP_X - 0.5) { b.x = BUS_STOP_X; b.state = 'stopped'; b.timer = 0.5; }
      } else if (b.state === 'stopped') {
        b.timer -= dt;
        if (b.timer <= 0) {
          if (b.pax > 0) {
            b.pax--;
            this._spawnVisitor(-1, BUS_STOP_X + rand(-8, 34));
            b.timer = rand(0.3, 0.5);
          } else if (b.pax === 0) { b.pax = -1; b.timer = 0.9; }
          else { b.state = 'leaving'; b.v = 20; }
        }
      } else {
        b.v = Math.min(320, (b.v || 20) + 190 * dt);
        b.x += b.v * dt;
        if (b.x > World.BW() + OUTSIDE + 320) this.bus = null;
      }
    },

    // ==========================================================
    // hooks used by the agents
    // ==========================================================
    addFx(kind, x, y, text, color, life) {
      if (this._silent) return;
      this.fx.push({ kind, x, y, text: text || '', color: color || COL_NOTE, t: 0, life: life || (kind === 'money' || kind === 'text' ? 1.3 : 0.9) });
    },
    earn(amount) {
      const s = this.s;
      s.money += amount; s.today.income += amount; s.totals.income += amount;
    },
    sale(item, price, v) {
      const s = this.s;
      item.servedToday++; item.servedTotal++;
      s.totals.served++; this.stats.served++;
      if (price > 0) {
        item.incomeToday += price; item.incomeTotal += price;
        this.earn(price);
        this.addFx('money', v.x, v.y - 52 * v.scale, '+$' + price, COL_GAIN);
        if (price >= 25) this.addFx('coin', v.x, v.y - 38 * v.scale);
        this.emit('sfx', 'coin');
      }
    },
    dropLitter(floor, x) {
      if (this.litter.length >= TUNE.LITTER_MAX) return;
      this.litter.push({ id: uid(), floor, x: clamp(x, 14, World.BW() - 14), kind: randInt(0, 3) });
    },
    removeLitter(l, staff) {
      const i = this.litter.indexOf(l);
      if (i < 0) return false;
      this.litter.splice(i, 1);
      this.addFx('puff', l.x, World.floorY(l.floor) - 6);
      return true;
    },
    noteMissing(key) { this.missing[key] = (this.missing[key] || 0) + 1; },
    noteQueueQuit(item) { item._quits = (item._quits || 0) + 1; this.stats.queueQuits++; },
    crowd(f) { return this._crowd[f] || { n: 0, x: World.BW() / 2 }; },
    mascotNear(floor, x, r) {
      let m = 0;
      for (const a of this._mascots) if (a.floor === floor && Math.abs(a.x - x) <= r) m += a.eff();
      return Math.min(m, 2);
    },
    guardNear(floor, x, r) {
      for (const a of this._guards) if (a.floor === floor && Math.abs(a.x - x) <= r * a.eff()) return true;
      return false;
    },
    brokenNear(floor, x, r) {
      for (const it of this._broken) if (it.floor === floor && Math.abs(World.itemCX(it) - x) <= r + it.w * CELL / 2) return true;
      return false;
    },
    _refreshBroken() {
      this._broken = this.s.items.filter(it => it.broken);
      World.invalidate();
    },

    visitorLeft(v) {
      const s = this.s;
      const i = this.thieves.indexOf(v);
      if (i >= 0) this.thieves.splice(i, 1);
      if (v.thief) {
        if (v.fleeing && v.loot > 0) this.toast('The thief got away with ' + fmtMoney(v.loot) + '.', 'bad');
        return;
      }
      if (v.vip) return;
      s.moodLog.push(Math.round(v.mood));
      if (s.moodLog.length > 80) s.moodLog.splice(0, s.moodLog.length - 80);
      s.today.visitors++; s.totals.visitors++;
      this.stats.left++;
    },

    steal(item, thief) {
      const s = this.s;
      const amt = Math.max(5, this.priceOf(item));
      s.money -= amt; s.today.theft += amt; s.totals.stolen += amt;
      this.stats.thefts++;
      if (this.thieves.indexOf(thief) < 0) this.thieves.push(thief);
      this.addFx('money', thief.x, thief.y - 56, '-$' + amt, COL_LOSS);
      this.toast('A thief grabbed ' + fmtMoney(amt) + ' from ' + ITEMS[item.type].name + '! Click the thief to catch them.', 'bad');
      this.emit('sfx', 'alert');
      return amt;
    },

    _guardsCatch() {
      const th = this.thieves;
      for (let i = th.length - 1; i >= 0; i--) {
        const v = th[i];
        if (v.gone || !v.fleeing) { th.splice(i, 1); continue; }
        for (const g of this._guards) {
          if (Math.abs(g.x - v.x) <= TUNE.GUARD_CATCH && Math.abs(g.y - v.y) <= 26) { this.catchThief(v, g); break; }
        }
      }
    },

    criticVerdict(v) {
      const s = this.s;
      const seen = v.tourSeen || { litter: 0, broken: {}, stops: 0 };
      if (seen.stops < 2) {
        this.toast('The critic found too little to review and left without a word.', 'info');
        return;
      }
      let sum = 0, n = 0;
      const bw = World.BW();
      for (const o of this.visitors) if (!o.vip && !o.thief && o.x > 0 && o.x < bw) { sum += o.mood; n++; }
      const mood = n >= 5 ? sum / n : this.avgMood();
      let appeal = 0;
      for (let f = 0; f < s.floors; f++) appeal += World.floorAppeal(f);
      const broken = Object.keys(seen.broken).length;
      const score = mood - seen.litter * 2.5 - broken * 9 + Math.min(8, appeal / 5);
      let delta = 0;
      if (score >= 66) { delta = 6; this.toast('The critic loved it: "A delight from door to rooftop." Popularity +6!', 'good'); this.emit('sfx', 'win'); }
      else if (score >= 50) this.toast('The critic shrugged: "Perfectly adequate." No change in popularity.', 'info');
      else { delta = -4; this.toast('The critic was not impressed: "Grubby and glum." Popularity -4.', 'bad'); this.emit('sfx', 'alert'); }
      if (delta) {
        s.popularity = clamp(s.popularity + delta, 0, 100);
        s.buzz = clamp(s.buzz + delta, -10, 10);
        this.emit('change');
      }
    },

    // ==========================================================
    // popularity
    // ==========================================================
    avgMood() {
      const log = this.s.moodLog;
      let sum = 0;
      for (const m of log) sum += m;
      const pad = Math.max(0, 8 - log.length);        // few leavers yet: lean on a neutral guess
      return (sum + 58 * pad) / (log.length + pad || 1);
    },
    // What popularity is drifting towards, plus its ingredients (handy for a UI breakdown).
    popBreakdown() {
      const s = this.s;
      let biz = 0, lvl = 0, appeal = 0, broken = 0;
      const keys = {};
      for (const it of s.items) {
        const d = ITEMS[it.type];
        if (!d) continue;
        if (it.broken) broken++;
        if (isBusiness(it.type)) { biz++; lvl += it.level - 1; }
        if (it.broken || !World.reachable(it.floor)) continue;
        if (d.appeal) appeal += d.appeal;
        if (d.serves) for (const k in d.serves) if (d.serves[k] > 0) keys[k] = 1;
        if (d.sells) keys[d.sells] = 1;
      }
      let nNeeds = 0, nWishes = 0;
      for (const k in NEEDS) if (keys[k]) nNeeds++;
      for (const k in WISHES) if (keys[k]) nWishes++;
      const variety = 0.45 * nNeeds / Object.keys(NEEDS).length + 0.55 * nWishes / Object.keys(WISHES).length;
      const decor = clamp(appeal / (s.floors * SIM.APPEAL_PER_FLOOR), 0, 1);
      const quality = biz ? lvl / (biz * (TUNE.MAX_LEVEL - 1)) : 0;
      const mood = this.avgMood();
      const moodScore = clamp((mood - 35) / 50, 0, 1) * 100;
      const cells = s.cols * s.floors;
      const litterPen = clamp((this.litter.length - cells * SIM.LITTER_FREE) / cells * SIM.LITTER_PEN, 0, SIM.LITTER_PEN_MAX);
      const brokenPen = Math.min(12, broken * 3);
      // complaints: the share of recent visitors who could not satisfy a basic need
      let complaints = 0;
      const prev = s.missPrev || {}, base = s.today.visitors + 0.5 * (s.visPrev || 0) + 25;
      for (const k in NEEDS) {
        const share = ((this.missing[k] || 0) + 0.5 * (prev[k] || 0)) / base;
        complaints += Math.min(SIM.COMPLAINT_CAP, share * SIM.COMPLAINT_PEN) * (k === 'bladder' ? SIM.COMPLAINT_BLADDER : 1);
      }
      complaints = Math.min(SIM.COMPLAINT_MAX, complaints);
      const score = 0.58 * moodScore + 22 * variety + 12 * decor + 8 * quality;
      const cap = Math.min(100, 12 + biz * 5 + s.floors * 3);
      // what the mall offers is capped by its size; what is wrong with it always counts
      const target = s.demo ? SIM.DEMO_POP : clamp(Math.min(cap, score) - litterPen - brokenPen - complaints + s.buzz, 0, 100);
      return { target, score, cap, mood, moodPart: 0.58 * moodScore, variety: 22 * variety, decor: 12 * decor,
        quality: 8 * quality, litter: -litterPen, broken: -brokenPen, complaints: -complaints, buzz: s.buzz };
    },
    popTarget() { return this.popBreakdown().target; },
    _tickPop(dt) {
      const s = this.s;
      if (!this.isOpen()) return;
      if (this._popTarget === null) this._popTarget = this.popTarget();
      const gap = this._popTarget - s.popularity;
      const d = clamp(gap * TUNE.POP_SMOOTH * dt, -SIM.POP_FALL / OPEN_SECS * dt, SIM.POP_RISE / OPEN_SECS * dt);
      s.popularity = clamp(s.popularity + d, 0, 100);
    },

    // ==========================================================
    // unlocks
    // ==========================================================
    isUnlocked(kind, key) {
      const s = this.s;
      const def = kind === 'item' ? ITEMS[key] : kind === 'staff' ? STAFF[key] : kind === 'ad' ? ADS[key] : null;
      if (!s || !def) return false;
      if (s.sandbox || s.demo) return true;
      if (s.unlocked[kind + ':' + key]) return true;
      return s.popularity >= (def.unlock || 0);
    },
    _checkUnlocks(announce) {
      const s = this.s;
      if (!s || s.sandbox || s.demo) return;
      const fresh = [];
      const scan = (kind, table) => {
        for (const k in table) {
          const id = kind + ':' + k;
          if (!s.unlocked[id] && s.popularity >= (table[k].unlock || 0)) { s.unlocked[id] = true; fresh.push(table[k].name); }
        }
      };
      scan('item', ITEMS); scan('staff', STAFF); scan('ad', ADS);
      if (announce && fresh.length) {
        this.toast('New in the catalogue: ' + fresh.join(', '), 'good');
        this.emit('change');
      }
    },

    // ==========================================================
    // item numbers
    // ==========================================================
    priceOf(item) {
      const d = ITEMS[item.type];
      if (!d || !d.price) return 0;
      const pol = item.policy < 0 ? 0.8 : item.policy > 0 ? 1.25 : 1;
      return Math.max(1, Math.round(d.price * TUNE.SPEND_MULT * (1 + 0.25 * (item.level - 1)) * pol));
    },
    capOf(item) {
      const d = ITEMS[item.type];
      if (!d || !d.cap) return 0;
      return Math.max(1, Math.round(d.cap * (1 + 0.4 * (item.level - 1))));
    },
    timeOf(item) {
      const d = ITEMS[item.type];
      if (!d || !d.time) return 0;
      return d.time * (1 - 0.1 * (item.level - 1));
    },
    // Businesses and services can be upgraded; decor and transport cannot.
    canUpgrade(item) {
      const d = item && ITEMS[item.type];
      return !!d && d.cap !== undefined && d.cat !== 'decor' && d.cat !== 'transport' && item.level < TUNE.MAX_LEVEL;
    },
    upgradeCost(item) {
      const d = item && ITEMS[item.type];
      if (!d || !this.canUpgrade(item)) return 0;
      return Math.round(d.cost * TUNE.UPGRADE_COST * item.level);
    },
    sellValue(item) {
      const d = item && ITEMS[item.type];
      if (!d) return 0;
      let invested = d.cost;
      for (let l = 1; l < item.level; l++) invested += d.cost * TUNE.UPGRADE_COST * l;
      if (item._builtAt !== undefined && this.time - item._builtAt < SIM.UNDO_SECS && !item.servedTotal && item.level === 1) return d.cost;
      return Math.round(invested * TUNE.SELL_REFUND);
    },
    repairCost(item) {
      const d = item && ITEMS[item.type];
      return d ? Math.round(d.cost * TUNE.REPAIR_COST) : 0;
    },
    floorCost() {
      const s = this.s;
      if (!s) return 0;
      const n = s.floors + 1;
      return Math.round(TUNE.FLOOR_COST * Math.pow(TUNE.FLOOR_COST_MULT, n - 2) * s.cols / 22 / 50) * 50;
    },
    loanLimit() {
      const s = this.s;
      if (!s) return 0;
      const i = LEVELS.findIndex(l => l.key === s.levelKey);
      return 10000 + 5000 * Math.max(0, i);
    },
    bills() {
      const s = this.s;
      if (!s) return { upkeep: 0, salaries: 0, building: 0, interest: 0, total: 0 };
      let upkeep = 0, salaries = 0;
      for (const it of s.items) { const d = ITEMS[it.type]; if (d) upkeep += (d.upkeep || 0) * (1 + 0.5 * (it.level - 1)); }
      for (const r of s.staff) { const d = STAFF[r.kind]; if (d) salaries += d.salary * Math.pow(1.2, r.level - 1); }
      upkeep = Math.round(upkeep); salaries = Math.round(salaries);
      const building = Math.round(s.floors * s.cols * TUNE.FLOOR_UPKEEP_PER_CELL);
      const interest = Math.round(s.loan * TUNE.LOAN_INTEREST);
      return { upkeep, salaries, building, interest, total: upkeep + salaries + building + interest };
    },

    // ==========================================================
    // objectives
    // ==========================================================
    _objValue(o) {
      const s = this.s;
      switch (o.type) {
        case 'shops': { let n = 0; for (const it of s.items) if (isBusiness(it.type)) n++; return n; }
        case 'pop': return s.popularity;
        case 'dayIncome': return Math.max(s.best.income, s.today.income);
        case 'dayVisitors': return Math.max(s.best.visitors, s.today.visitors);
        case 'floors': return s.floors;
        case 'cash': return s.money - s.loan;
        default: return 0;
      }
    },
    objectives() {
      const s = this.s;
      if (!s) return [];
      return s.objectives.map(o => {
        const v = this._objValue(o), t = o.target;
        let text, valueText;
        switch (o.type) {
          case 'shops': text = 'Open ' + t + ' businesses'; valueText = Math.min(v, t) + ' / ' + t; break;
          case 'pop': text = 'Reach popularity ' + t; valueText = Math.floor(v) + ' / ' + t; break;
          case 'dayIncome': text = 'Earn ' + fmtMoney(t) + ' in one day'; valueText = fmtMoney(v) + ' / ' + fmtMoney(t); break;
          case 'dayVisitors': text = 'Welcome ' + t + ' visitors in one day'; valueText = Math.floor(v) + ' / ' + t; break;
          case 'floors': text = 'Grow the mall to ' + t + ' floors'; valueText = v + ' / ' + t; break;
          case 'cash': text = 'Have ' + fmtMoney(t) + ' in the bank, loans paid'; valueText = fmtMoney(v) + ' / ' + fmtMoney(t); break;
          default: text = o.type; valueText = String(v);
        }
        return { text, valueText, progress: o.done ? 1 : clamp(v / t, 0, 1), done: !!o.done };
      });
    },
    _checkObjectives() {
      const s = this.s;
      if (!s || s.demo || s.completed || !s.objectives.length) return;
      let all = true, changed = false;
      for (let i = 0; i < s.objectives.length; i++) {
        const o = s.objectives[i];
        if (!o.done && this._objValue(o) >= o.target) {
          o.done = true; changed = true;
          this.emit('objective', { text: this.objectives()[i].text });
        }
        if (!o.done) all = false;
      }
      if (all) {
        const def = this.levelDef() || { par: 0 };
        s.completed = true;
        s.stars = s.day <= def.par ? 3 : s.day <= def.par * 1.5 ? 2 : 1;
        this._saveProgress(s.levelKey, s.stars, s.day);
        this.emit('sfx', 'win');
        this.emit('levelComplete', { stars: s.stars, day: s.day });
        this.save();
      }
      if (changed || all) this.emit('change');
    },

    // ==========================================================
    // day end
    // ==========================================================
    _endDay() {
      const s = this.s;
      if (s.demo) { s.day++; s.today = { income: 0, visitors: 0, theft: 0, caught: 0, spent: 0 }; this.missing = {}; return; }
      this._checkObjectives();
      const b = this.bills();
      s.money -= b.total;
      const top = Object.keys(this.missing).map(k => [k, this.missing[k]]).sort((a, c) => c[1] - a[1]).slice(0, 3);
      const income = Math.round(s.today.income);
      const rep = {
        day: s.day, income, upkeep: b.upkeep, salaries: b.salaries, building: b.building, interest: b.interest,
        theft: s.today.theft, caught: s.today.caught, expenses: b.total, profit: income - b.total - s.today.theft,
        visitors: s.today.visitors, mood: Math.round(this.avgMood()), popularity: Math.round(s.popularity), missing: top,
      };
      s.best.income = Math.max(s.best.income, income);
      s.best.visitors = Math.max(s.best.visitors, s.today.visitors);
      s.history.push(rep);
      if (s.history.length > 30) s.history.splice(0, s.history.length - 30);
      s.totals.days++;
      s.today = { income: 0, visitors: 0, theft: 0, caught: 0, spent: 0 };
      for (const it of s.items) { it.incomeToday = 0; it.servedToday = 0; it._quits = 0; }
      s.missPrev = this.missing; s.visPrev = rep.visitors;
      this.missing = {};
      // marketing runs out
      const ended = [];
      for (const a of s.ads) { a.daysLeft--; if (a.daysLeft <= 0 && ADS[a.key]) ended.push(ADS[a.key].name); }
      s.ads = s.ads.filter(a => a.daysLeft > 0);
      if (ended.length) this.toast('Campaign over: ' + ended.join(', ') + '.', 'info');
      s.buzz = approach(s.buzz, 0, 1.5);
      s.day++;
      this._rollEvent();
      this.emit('sfx', 'day');
      this.emit('dayEnd', rep);
      if (s.money < TUNE.BANKRUPT_AT) {
        s.bankrupt = true;
        this.deleteSave(s.levelKey);
        this.emit('sfx', 'lose');
        this.emit('bankrupt');
        this.emit('change');
        return;
      }
      this.emit('change');
      this.save();
    },

    _rollEvent() {
      const s = this.s;
      s.event = null; s.eventShown = false; s.criticDone = false;
      if (s.day >= 3 && chance(TUNE.EVENT_CHANCE)) {
        let biz = 0;
        for (const it of s.items) if (isBusiness(it.type)) biz++;
        const keys = Object.keys(EVENTS).filter(k => {
          const e = EVENTS[k];
          if ((e.minPop || 0) > s.popularity || k === s.lastEvent) return false;
          if (k === 'critic' && biz < 3) return false;
          if (s.theme === 'snow' && (k === 'rain' || k === 'heat')) return false;
          return true;
        });
        if (keys.length) s.event = { key: pick(keys) };
      }
      if (s.event) s.lastEvent = s.event.key;
      const ev = this.eventDef();
      s.weather = ev.weather || (s.theme === 'snow' && chance(0.72) ? 'snow' : 'clear');
    },

    _rollBreakdowns() {
      const s = this.s, mult = (this.eventDef().breakdown || 1) / OPEN_SECS;
      for (const it of s.items) {
        const d = ITEMS[it.type];
        if (!d.breakable || it.broken || it.type === 'elevator') continue;
        if (chance(d.breakable * mult)) this._breakItem(it);
      }
      for (const sh of this.shafts) {           // one roll per shaft, however tall
        if (sh.broken) continue;
        if (chance(ITEMS.elevator.breakable * mult)) this._breakItem(pick(sh.items));
      }
    },
    _breakItem(item) {
      if (item.broken) return;
      item.broken = true;
      item._brokenAt = this.time;
      this.stats.breakdowns++;
      for (const v of item.inside.slice()) { v.addMood(-3); v.eject(); }
      for (const v of item.queue.slice()) v.eject();
      item.inside.length = 0; item.queue.length = 0;
      this._refreshBroken();
      const x = World.itemCX(item), y = World.floorY(item.floor) - 60;
      this.addFx('spark', x, y); this.addFx('smoke', x, y - 10, '', '', 1.6);
      this.addFx('text', x, y - 24, 'Out of order', COL_LOSS, 1.8);
      this.toast(ITEMS[item.type].name + ' has broken down!', 'bad');
      this.emit('sfx', 'alert');
      this.emit('change');
    },
    fixItem(item, staff) {
      if (!item.broken) return false;
      item.broken = false;
      this._refreshBroken();
      this.addFx('star', World.itemCX(item), World.floorY(item.floor) - 70);
      this.addFx('text', World.itemCX(item), World.floorY(item.floor) - 54, 'Fixed!', COL_GAIN, 1.5);
      if (staff) this.toast(staff.name + ' fixed the ' + ITEMS[item.type].name + '.', 'good');
      this.emit('sfx', 'repair');
      this.emit('change');
      return true;
    },

    // ==========================================================
    // advisor tips (each key at most once per game day)
    // ==========================================================
    _tip(key, text) {
      const s = this.s;
      if (s.tipDay[key] === s.day) return false;
      s.tipDay[key] = s.day;
      this.emit('tip', { key, text });
      return true;
    },
    _tips() {
      const s = this.s;
      if (s.bankrupt) return;
      const has = kind => s.staff.some(r => r.kind === kind);
      // a floor with shops but no way up
      for (let f = 1; f < s.floors; f++) {
        if (World.reachable(f)) continue;
        if (s.items.some(it => it.floor === f && ITEMS[it.type].cat !== 'decor')) {
          if (this._tip('access', 'Nobody can reach floor ' + (f + 1) + '. Build stairs, an escalator or an elevator up to it.')) return;
        }
      }
      // something broken, nobody to fix it
      const br = this._broken.find(it => this.time - (it._brokenAt || 0) > 6);
      if (br && !has('tech')) {
        if (this._tip('broken', ITEMS[br.type].name + ' is out of order. Click it to pay for a repair, or hire a technician.')) return;
      }
      if (s.today.theft > 0 && !has('guard')) {
        if (this._tip('theft', 'Thieves are about! Hire a guard to scare them off, or click a fleeing thief to catch them yourself.')) return;
      }
      const cells = s.cols * s.floors;
      if (this.litter.length > 8 + cells * 0.1 && !has('janitor')) {
        if (this._tip('litter', 'Litter is piling up and visitors hate it. Hire a janitor and put trash bins near the food.')) return;
      } else if (this.litter.length > 25 + cells * 0.25) {
        if (this._tip('litter', 'Your janitors cannot keep up with the litter. Hire another, or add more trash bins.')) return;
      }
      // many visitors missing the same thing
      let mk = null, mc = 0;
      for (const k in this.missing) if (this.missing[k] > mc) { mc = this.missing[k]; mk = k; }
      if (mk && mc >= 6) {
        let text = null;
        // only nag about things the player can actually build right now
        const can = NEEDS[mk] && Object.keys(ITEMS).some(t => ITEMS[t].serves && ITEMS[t].serves[mk] > 0 && this.isUnlocked('item', t));
        if (NEEDS[mk] && !can) text = null;
        else if (mk === 'hunger') text = 'Hungry visitors cannot find anything to eat. Open a food stand.';
        else if (mk === 'thirst') text = 'Visitors are thirsty. Add a drinks machine or a café.';
        else if (mk === 'bladder') text = 'Visitors are desperate for a restroom and leaving upset. Build one!';
        else if (mk === 'fun') text = 'Visitors are bored. Give them something fun to do.';
        else if (mk === 'energy') text = 'Tired visitors have nowhere to sit. A few benches would help.';
        else if (WISHES[mk]) {
          const type = Object.keys(ITEMS).find(t => ITEMS[t].sells === mk);
          if (type && this.isUnlocked('item', type)) text = 'Lots of visitors want ' + WISHES[mk].label.toLowerCase() + ' but nobody sells them here. Open ' + ITEMS[type].name + '.';
        }
        if (text && this._tip('missing', text)) return;
      }
      // queues people give up on
      const q = s.items.find(it => (it._quits || 0) >= 4 || (it.queue.length >= this.capOf(it) + 3 && it.queue.length >= 4));
      if (q) {
        const hint = this.canUpgrade(q) ? 'Upgrade it or build another.' : 'Build another one.';
        if (this._tip('queue', 'The line at ' + ITEMS[q.type].name + ' is too long and people are giving up. ' + hint)) return;
      }
      const jam = this.shafts.find(sh => !sh.broken && sh.waiting.length >= ITEMS.elevator.carCap * 2);
      if (jam) {
        if (this._tip('elevator', 'The elevator cannot keep up with the crowd. Add stairs or an escalator, or build a second shaft.')) return;
      }
      if (s.money < 0) {
        if (this._tip('money', 'The till is empty. A loan from the Finance panel can tide you over; closing what does not pay helps too.')) return;
      }
      if (this.visitors.length - this._outLeaving >= this.maxVisitors() - 2 && s.floors < s.maxFloors && this.isOpen()) {
        if (this._tip('full', 'The mall is packed. Add a floor to welcome more visitors.')) return;
      }
      // popularity has hit the ceiling for a mall of this size
      const pb = this.popBreakdown();
      if (!s.sandbox && pb.cap < 100 && pb.score > pb.cap + 4 && s.popularity > pb.cap - 2.5 && pb.litter + pb.broken + pb.complaints > -3) {
        const how = s.floors < s.maxFloors ? 'Open more businesses or add a floor' : 'Open more businesses';
        if (this._tip('size', 'The mall is about as popular as a place this size can get. ' + how + ' to grow further.')) return;
      }
    },

    // ==========================================================
    // player actions  -> { ok, reason }
    // ==========================================================
    _worldChanged() {
      World.rebuild();
      this._refreshBroken();
      for (const v of this.visitors) v.onWorldChange();
      for (const a of this.staff) a.onWorldChange();
      this._popTarget = null;
    },

    build(type, floor, col, flip) {
      const s = this.s, d = ITEMS[type];
      if (!s || !d) return this._fail('Unknown item');
      if (!this.isUnlocked('item', type)) return this._fail('Needs popularity ' + d.unlock);
      const p = World.canPlace(type, floor, col, flip);
      if (!p.ok) return this._fail(p.reason);
      if (s.money < d.cost) return this._fail('Not enough money');
      s.money -= d.cost; s.today.spent += d.cost; s.totals.built++;
      const item = this._makeItem({ id: uid(), type, floor, col, w: d.w, level: 1,
        flip: !!flip && (type === 'stairs' || type === 'escalator') });
      item._builtAt = this.time;
      s.items.push(item);
      this._worldChanged();
      this.addFx('puff', World.itemCX(item), World.floorY(floor) - 30);
      this.emit('sfx', 'build');
      this._checkObjectives();
      this.emit('change');
      return { ok: true, reason: '', item };
    },

    demolish(item) {
      const s = this.s;
      const i = s && item ? s.items.indexOf(item) : -1;
      if (i < 0) return this._fail('Nothing to demolish');
      const refund = this.sellValue(item);
      item._dead = true;
      for (const v of item.inside.slice()) v.eject();
      for (const v of item.queue.slice()) v.eject();
      item.inside.length = 0; item.queue.length = 0;
      s.items.splice(i, 1);
      s.money += refund;
      this._worldChanged();
      this.addFx('puff', World.itemCX(item), World.floorY(item.floor) - 30);
      this.emit('sfx', 'demolish');
      this.emit('change');
      return { ok: true, reason: '', refund };
    },

    upgrade(item) {
      const s = this.s;
      if (!s || !item || s.items.indexOf(item) < 0) return this._fail('Nothing to upgrade');
      const d = ITEMS[item.type];
      if (d.cap === undefined || d.cat === 'decor' || d.cat === 'transport') return this._fail('This cannot be upgraded');
      if (item.level >= TUNE.MAX_LEVEL) return this._fail('Already at the top level');
      const cost = this.upgradeCost(item);
      if (s.money < cost) return this._fail('Not enough money');
      s.money -= cost; s.today.spent += cost;
      item.level++;
      this._popTarget = null;
      this.addFx('star', World.itemCX(item), World.floorY(item.floor) - 80);
      this.addFx('text', World.itemCX(item), World.floorY(item.floor) - 62, 'Level ' + item.level, COL_GAIN, 1.6);
      this.emit('sfx', 'upgrade');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    setPolicy(item, p) {
      const s = this.s;
      if (!s || !item || s.items.indexOf(item) < 0) return this._fail('Nothing selected');
      if (!ITEMS[item.type].price) return this._fail('Nothing is sold here');
      p = p < 0 ? -1 : p > 0 ? 1 : 0;
      item.policy = p;
      this.emit('sfx', 'click');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    repair(item) {
      const s = this.s;
      if (!s || !item || s.items.indexOf(item) < 0) return this._fail('Nothing to repair');
      if (!item.broken) return this._fail('It is working fine');
      const cost = this.repairCost(item);
      if (s.money < cost) return this._fail('Not enough money');
      s.money -= cost; s.today.spent += cost;
      this.fixItem(item, null);
      return { ok: true, reason: '' };
    },

    addFloor() {
      const s = this.s;
      if (!s) return this._fail('No game');
      if (s.floors >= s.maxFloors) return this._fail('The building cannot go any higher');
      const cost = this.floorCost();
      if (s.money < cost) return this._fail('Not enough money');
      s.money -= cost; s.today.spent += cost;
      s.floors++;
      this._worldChanged();
      this.addFx('star', World.BW() / 2, World.floorY(s.floors - 1) - 50);
      this.emit('sfx', 'build');
      this._checkObjectives();
      this.emit('change');
      return { ok: true, reason: '' };
    },

    hire(kind) {
      const s = this.s, d = STAFF[kind];
      if (!s || !d) return this._fail('Unknown job');
      if (!this.isUnlocked('staff', kind)) return this._fail('Needs popularity ' + d.unlock);
      if (s.staff.length >= SIM.MAX_STAFF) return this._fail('The staff room is full');
      if (s.money < d.hire) return this._fail('Not enough money');
      s.money -= d.hire; s.today.spent += d.hire;
      const rec = { id: uid(), kind, name: pick(VISITOR_NAMES), level: 1, assign: null, look: Agent.makeLook(kind) };
      s.staff.push(rec);
      const a = new Staff(rec, { walkIn: true });
      this.staff.push(a);
      this.addFx('puff', a.x, a.y - 22);
      this._staffLists();
      this.emit('sfx', 'hire');
      this.emit('change');
      return { ok: true, reason: '', staff: rec };
    },

    _staffRec(staffId) {
      const s = this.s;
      if (!s) return null;
      if (staffId && typeof staffId === 'object') staffId = staffId.id;
      return s.staff.find(r => r.id === staffId) || null;
    },

    fire(staffId) {
      const s = this.s, rec = this._staffRec(staffId);
      if (!rec) return this._fail('Nobody by that name works here');
      s.staff.splice(s.staff.indexOf(rec), 1);
      const i = this.staff.findIndex(a => a.id === rec.id);
      if (i >= 0) {
        const a = this.staff[i];
        this.addFx('puff', a.x, a.y - 22);
        a.detach(); a.gone = true;
        this.staff.splice(i, 1);
      }
      this._staffLists();
      this.emit('sfx', 'demolish');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    train(staffId) {
      const s = this.s, rec = this._staffRec(staffId);
      if (!rec) return this._fail('Nobody by that name works here');
      if (rec.level >= TUNE.MAX_LEVEL) return this._fail('Already fully trained');
      const cost = STAFF[rec.kind].train[rec.level - 1];
      if (s.money < cost) return this._fail('Not enough money');
      s.money -= cost; s.today.spent += cost;
      rec.level++;
      const a = this.staff.find(x => x.id === rec.id);
      if (a) { this.addFx('star', a.x, a.y - 56); this.addFx('text', a.x, a.y - 66, 'Level ' + rec.level, COL_GAIN, 1.6); }
      this.emit('sfx', 'upgrade');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    assign(staffId, floorOrNull) {
      const s = this.s, rec = this._staffRec(staffId);
      if (!rec) return this._fail('Nobody by that name works here');
      let f = floorOrNull;
      if (f === undefined || f === null || f === '') f = null;
      else { f = Number(f); if (!Number.isInteger(f) || f < 0 || f >= s.floors) return this._fail('No such floor'); }
      rec.assign = f;
      const a = this.staff.find(x => x.id === rec.id);
      if (a && a.mode !== 'chase') a.idle(0.1);
      this.emit('sfx', 'click');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    runAd(key) {
      const s = this.s, d = ADS[key];
      if (!s || !d) return this._fail('Unknown campaign');
      if (!this.isUnlocked('ad', key)) return this._fail('Needs popularity ' + d.unlock);
      if (s.ads.some(a => a.key === key)) return this._fail('That campaign is already running');
      if (s.money < d.cost) return this._fail('Not enough money');
      s.money -= d.cost; s.today.spent += d.cost;
      s.ads.push({ key, daysLeft: d.days });
      this.emit('sfx', 'upgrade');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    borrow(amount) {
      const s = this.s;
      amount = Math.round(Number(amount));
      if (!s || !(amount > 0)) return this._fail('Pick an amount');
      if (s.loan + amount > this.loanLimit()) return this._fail('The bank will not lend that much');
      s.loan += amount; s.money += amount;
      this.emit('sfx', 'coin');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    repay(amount) {
      const s = this.s;
      amount = Math.round(Number(amount));
      if (!s || !(amount > 0)) return this._fail('Pick an amount');
      if (s.loan <= 0) return this._fail('There is no loan to repay');
      const amt = Math.min(amount, s.loan, Math.floor(Math.max(0, s.money)));
      if (!(amt > 0)) return this._fail('Not enough money');
      s.loan -= amt; s.money -= amt;
      this.emit('sfx', 'coin');
      this._checkObjectives();
      this.emit('change');
      return { ok: true, reason: '' };
    },

    cleanLitter(id) {
      if (id && typeof id === 'object') id = id.id;
      const l = this.litter.find(o => o.id === id);
      if (!l) return { ok: false, reason: 'Already gone' };
      this.removeLitter(l, null);
      this.emit('sfx', 'click');
      return { ok: true, reason: '' };
    },

    catchThief(visitor, guard) {
      const s = this.s;
      if (!s || !visitor || visitor.gone || !visitor.fleeing) return { ok: false, reason: 'Not a thief on the run' };
      const loot = visitor.loot || 0;
      s.money += loot + 50;
      s.today.theft = Math.max(0, s.today.theft - loot);
      s.today.caught++; s.totals.caught++;
      s.popularity = clamp(s.popularity + 0.2, 0, 100);
      const i = this.thieves.indexOf(visitor);
      if (i >= 0) this.thieves.splice(i, 1);
      this.addFx('star', visitor.x, visitor.y - 50);
      this.addFx('coin', visitor.x, visitor.y - 40);
      this.addFx('money', visitor.x, visitor.y - 64, '+$' + (loot + 50), COL_GAIN);
      visitor.getCaught();
      this.toast((guard ? guard.name + ' caught the thief! ' : 'Thief caught! ') + fmtMoney(loot) + ' recovered plus a $50 reward.', 'good');
      this.emit('sfx', 'catch');
      this.emit('change');
      return { ok: true, reason: '' };
    },

    rename(name) {
      const s = this.s;
      name = String(name === undefined || name === null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 24);
      if (!s || !name) return { ok: false, reason: 'Pick a name' };
      s.mallName = name;
      this.emit('change');
      return { ok: true, reason: '' };
    },
  };

  // Methods stay usable when passed around detached (e.g. `button.onclick = Game.save`).
  for (const k of Object.keys(Game)) if (typeof Game[k] === 'function') Game[k] = Game[k].bind(Game);
  return Game;
})();
