'use strict';
// ============================================================
// agents.js — everybody who walks around: visitors and staff.
// No DOM access (runs under Node). Needs World (world.js) and
// Game (sim.js, referenced lazily at run time).
//
// Every agent carries the render fields from SPEC.md 6.1:
//   id, kind ('visitor' | 'staff'), type, look, name, floor, x, y, dir (+1 / -1), moving, phase, scale,
//   hidden, depth (0 corridor / 1 inside a shop), sit, action, bubble (null | { icon, t }), mood, bags,
//   carry, riding (null | 'esc' | 'elev'), fleeing
//   visitors: cash, wishes [], needs {}, thief, vip      staff: level, assign, task (a short phrase)
// Handy extras: visitor.state ('arrive' | 'think' | 'go' | 'queue' | 'enter' | 'serve' | 'stroll' |
//   'leave' | 'caught' | 'tourGo' | 'tourLook'), visitor.target (the Item they are heading to / using),
//   visitor.want (the need / wish key behind it), visitor.spent, staff.mode, agent.gone.
// While somebody climbs stairs or rides an escalator, `floor` stays the floor they left until they
// arrive; `y` is always the real height of their feet. `phase` advances ~0.21 rad per px walked.
// ============================================================

// Only `Agent`, `Visitor` and `Staff` become globals; everything else stays private to this file.
const { Agent, Visitor, Staff } = (function () {
  // Behaviour tuning that belongs to the agents (design data stays in data.js).
  const AG = {
    PHASE_PER_PX: 0.21,          // walk-cycle phase per pixel walked
    THINK: [0.3, 0.8],           // pause before each decision (s)
    QUEUE_PATIENCE: [15, 26],    // seconds in a line before giving up (x type patience)
    ELEV_PATIENCE: 22,           // seconds at an elevator door before giving up (x type patience)
    MAX_STAY: [115, 200],        // seconds inside before heading home
    MOOD_START: 60,
    BUDGET_BASE: 0.9, BUDGET_PER_POP: 0.004,   // cash multiplier: 0.9 at popularity 0, 1.3 at 100
    BLADDER_GO_HOME: 72,         // no restroom and the need is this high: leave at once
    PREMIUM_REFUSE: 0.3,         // share of visitors who will not pay premium prices (less at luxury shops)
  BARGAIN: 0.45, BARGAIN_REACH: 14,   // idle visitors pop into a cheap-priced store within this many seconds' walk
  NO_REPEAT: 30,               // seconds before a visitor returns to the shop they just used
    DRINK_BLADDER: 26, FOOD_BLADDER: 10,   // a full drink / meal adds this much to the bladder need
    IMPULSE: 0.75, IMPULSE_AT: 36,   // with nothing urgent, chance to treat the strongest need above this
    DONE_LEAVE: 0.6, MAX_STROLLS: 2, // shopping list done: chance to head home at each decision; window-shopping limit
    MISS: { hunger: 8, thirst: 8, bladder: 14, fun: 4, energy: 5 }, MISS_WISH: 2.5,   // mood lost when nothing serves a desire
    QUEUE_QUIT: 6,
    LITTER_RADIUS: 90, LITTER_MOOD: 0.11, LITTER_CAP: 5,     // mood per second per litter item nearby
    DECOR_RADIUS: 130, DECOR_MOOD: 0.011, DECOR_CAP: 18,
    MASCOT_RADIUS: 115, MASCOT_MOOD: 0.55,
    BROKEN_RADIUS: 110, BROKEN_MOOD: 0.45,
    NEED_PAIN_AT: 88, NEED_PAIN: 0.28,
    THIEF_SPEED: 1.7, GUARD_CHASE: 1.95,
    REPAIR_TIME: 8, SWEEP_TIME: 0.9,
  };

  function makeLookSafe(kind) {
    if (typeof Art !== 'undefined' && Art && typeof Art.makeLook === 'function') {
      try { const l = Art.makeLook(kind); if (l) return l; } catch (e) { /* default below */ }
    }
    return { kind, seed: Math.floor(Math.random() * 1e9) };
  }

  // ------------------------------------------------------------
  // Agent — shared body, route following, elevator hooks
  // ------------------------------------------------------------
  class Agent {
    constructor(kind, type) {
      this.id = uid();
      this.kind = kind; this.type = type;
      this.look = null; this.name = '';
      this.floor = 0; this.x = 0; this.y = 0; this.dir = 1;
      this.moving = false; this.phase = Math.random() * TAU; this.scale = 1;
      this.hidden = false; this.depth = 0; this.sit = false; this.action = null;
      this.bubble = null; this.mood = AG.MOOD_START; this.bags = 0; this.carry = null;
      this.riding = null; this.fleeing = false;
      // internals
      this.gone = false;
      this.speed = TUNE.WALK;
      this.route = null; this.ri = 0; this.navDest = null; this.navCost = 0; this.navFail = false;
      this.onConn = null; this.rideS = 0;
      this.elev = null; this.elevWait = null; this.elevWaitT = 0; this.elevDest = 0; this.elevSlot = 0;
      this.elevGaveUp = false; this.noElevUntil = 0; this.stairsMult = 1;
      this.t = 0;
    }

    curSpeed() { return this.speed; }
    elevPatience() { return AG.ELEV_PATIENCE; }
    pathOpts() {
      const noElev = this.noElevUntil > Game.time;
      if (!noElev && this.stairsMult === 1) return null;
      return { noElev, stairsMult: this.stairsMult };
    }
    say(icon, secs) { this.bubble = { icon, t: secs || 2.2 }; }

    // Walk along the current floor towards tx. True once there.
    walkTo(tx, dt) {
      const step = this.curSpeed() * dt, dx = tx - this.x;
      if (Math.abs(dx) <= step) { this.x = tx; return true; }
      this.dir = dx > 0 ? 1 : -1;
      this.x += this.dir * step;
      this.moving = true;
      this.phase += step * AG.PHASE_PER_PX;
      return false;
    }

    // Plan a route. False when the place cannot be reached (any ride in progress still finishes).
    goTo(floor, x) {
      x = World.clampX(floor, x);
      let bf = this.floor, bx = this.x, head = null;
      if (this.onConn) { head = this.onConn; bf = head.to; bx = head.x1; }
      else if (this.elev) {
        const sh = this.elev;
        head = this.route && this.route[this.ri];
        if (!head || head.kind !== 'elev' || head.shaft !== sh) {
          head = { kind: 'elev', shaft: sh, col: sh.col, from: this.floor, to: this.elevDest, x: World.doorX(sh) };
        }
        bf = this.elevDest; bx = World.doorX(sh);
      } else if (this.elevWait) World.leaveShaft(this);
      this.navFail = false;
      const p = World.path(bf, bx, floor, x, this.pathOpts());
      if (!p) {
        this.route = head ? [head] : null; this.ri = 0; this.navDest = null;
        return false;
      }
      // wait beside an elevator door, not all on the same pixel
      let cx = bx;
      for (let k = 0; k < p.length; k++) {
        const st = p[k];
        if (st.kind === 'elev') {
          const w = p[k - 1];
          if (w && w.kind === 'walk') {
            const side = cx < st.x ? -1 : cx > st.x ? 1 : (chance(0.5) ? 1 : -1);
            w.x = World.clampX(w.floor, st.x + side * rand(4, 40));
          }
          cx = st.x;
        } else if (st.kind === 'walk') cx = st.x;
        else cx = st.x1;
      }
      this.route = head ? [head].concat(p) : p;
      this.ri = 0;
      this.navDest = { floor, x };
      this.navCost = (p.cost || 0) + (head ? 8 : 0);
      return true;
    }

    // Drop the plan but finish any ride that is under way.
    stopNav() {
      if (this.elevWait) World.leaveShaft(this);
      if ((this.onConn || this.elev) && this.route && this.route[this.ri]) { this.route = [this.route[this.ri]]; this.ri = 0; }
      else if (!this.onConn && !this.elev) this.route = null;
      this.navDest = null; this.navFail = false;
      if (!this.onConn && !this.elev) this.moving = false;
    }
    inTransit() { return !!(this.onConn || this.elev); }

    // Advance along the route. 'go' | 'done' | 'fail' | 'idle'
    stepNav(dt) {
      if (this.navFail) {
        this.navFail = false;
        if (!this.onConn && !this.elev) { this.route = null; this.moving = false; return 'fail'; }
      }
      const r = this.route;
      if (!r) { this.moving = false; return 'idle'; }
      const st = r[this.ri];
      if (!st) return this.navDone();

      if (st.kind === 'walk') {
        if (st.floor !== this.floor) { this.route = null; this.moving = false; return 'fail'; }
        this.y = World.floorY(this.floor);
        if (this.walkTo(st.x, dt)) {
          this.ri++;
          if (this.ri >= r.length) return this.navDone();
        }
        return 'go';
      }

      if (st.kind === 'elev') {
        const sh = st.shaft;
        if (this.elev === sh) {                         // riding
          this.riding = 'elev'; this.moving = false;
          this.y = sh.car.y;
          this.x = approach(this.x, sh.x + 14 + (this.elevSlot % 6) * 8.8, 130 * dt);
          return 'go';
        }
        if (this.elevWait === sh) {                     // waiting at the door
          this.moving = false;
          this.elevWaitT += dt;
          const dx = World.doorX(sh) - this.x;
          if (Math.abs(dx) > 1) this.dir = dx > 0 ? 1 : -1;
          if (this.elevWaitT > this.elevPatience()) {
            World.leaveShaft(this);
            this.route = null; this.elevGaveUp = true;
            return 'fail';
          }
          return 'go';
        }
        if (this.floor !== st.from || sh.broken || !World.hasShaft(sh) ||
            st.from < sh.lo || st.from > sh.hi || st.to < sh.lo || st.to > sh.hi || st.from === st.to) {
          this.route = null; this.moving = false;
          return 'fail';
        }
        World.callElevator(sh, this, st.from, st.to);
        this.elevWait = sh; this.elevWaitT = 0; this.moving = false;
        return 'go';
      }

      // stairs / escalator
      if (!this.onConn) {
        if (this.floor !== st.from || st.item._dead) { this.route = null; this.moving = false; return 'fail'; }
        this.y = World.floorY(this.floor);
        if (Math.abs(this.x - st.x0) > 2) { this.walkTo(st.x0, dt); return 'go'; }
        this.onConn = st; this.rideS = 0;
      }
      let v;
      if (st.kind === 'esc' && !st.item.broken) {
        v = Math.max(TUNE.WALK * ITEMS.escalator.speed, this.fleeing ? this.curSpeed() : 0);
        this.riding = 'esc'; this.moving = false;
      } else {
        v = this.curSpeed() * (st.kind === 'stairs' ? ITEMS.stairs.speed : World.BROKEN_ESC_SPEED);
        this.riding = null; this.moving = true;
        this.phase += v * dt * AG.PHASE_PER_PX * 1.7;
      }
      this.rideS += v * dt;
      const t = clamp(this.rideS / st.len, 0, 1);
      this.x = st.x0 + (st.x1 - st.x0) * t;
      this.y = st.y0 + (st.y1 - st.y0) * t;
      if (st.x1 !== st.x0) this.dir = st.x1 > st.x0 ? 1 : -1;
      if (t >= 1) {
        this.floor = st.to; this.y = World.floorY(st.to);
        this.onConn = null; this.riding = null;
        if (Game.stats) { if (st.kind === 'esc') Game.stats.escRides++; else Game.stats.stairRides++; }
        this.ri++;
        if (this.ri >= r.length) return this.navDone();
      }
      return 'go';
    }
    navDone() {
      this.route = null; this.navDest = null; this.moving = false;
      return 'done';
    }

    // ---- called by the elevator car ----
    elevBoard(sh, dest, slot) {
      this.elevWait = null; this.elev = sh; this.elevDest = dest; this.elevSlot = slot;
      this.riding = 'elev'; this.moving = false;
      if (Game.stats) Game.stats.elevRides++;
    }
    elevArrive(sh, floor, forced) {
      this.elev = null; this.elevWait = null; this.riding = null;
      this.floor = floor; this.y = World.floorY(floor);
      this.x = clamp(this.x, sh.x + 8, sh.x + 2 * CELL - 8);
      const st = this.route && this.route[this.ri];
      if (!forced && st && st.kind === 'elev' && st.shaft === sh) this.ri++;
      else { this.route = null; this.navFail = true; }
    }
    elevFail(sh) {
      if (this.elevWait === sh) this.elevWait = null;
      if (!this.onConn && !this.elev) this.route = null;
      this.navFail = true;
    }

    // The building changed (something built / demolished / a floor added). True if the plan survived.
    onWorldChange() {
      if (this.onConn && this.onConn.item._dead) {
        const st = this.onConn, t = st.len > 0 ? this.rideS / st.len : 1;
        if (t < 0.5) { this.floor = st.from; this.x = st.x0; } else { this.floor = st.to; this.x = st.x1; }
        this.y = World.floorY(this.floor);
        this.onConn = null; this.riding = null; this.route = null;
      }
      if (this.elevWait && !World.hasShaft(this.elevWait)) this.elevWait = null;
      if (this.elev && !World.hasShaft(this.elev)) {
        this.elev = null; this.riding = null; this.route = null;
        this.y = World.floorY(this.floor);
      }
      const d = this.navDest;
      if (d) return this.goTo(d.floor, d.x);
      return true;
    }

    // Leave every shared structure (queues, cars) — used when the agent is removed.
    detach() {
      if (this.elevWait) World.leaveShaft(this);
      if (this.elev) {
        const riders = this.elev.car.riders, i = riders.indexOf(this);
        if (i >= 0) riders.splice(i, 1);
        this.elev = null;
      }
      this.onConn = null; this.riding = null; this.route = null; this.navDest = null;
    }

    teleport(floor, x) {
      this.detach();
      this.floor = floor; this.x = x; this.y = World.floorY(floor);
      this.moving = false;
    }

    fixNaN() {
      if (isFinite(this.x) && isFinite(this.y) && isFinite(this.mood) && isFinite(this.phase)) return;
      if (Game.stats) Game.stats.nan++;
      this.detach();
      if (!(this.floor >= 0 && this.floor < Game.s.floors)) this.floor = 0;
      this.x = 30; this.y = World.floorY(this.floor);
      if (!isFinite(this.mood)) this.mood = 50;
      if (!isFinite(this.phase)) this.phase = 0;
    }
  }

  // ------------------------------------------------------------
  // Visitor
  // ------------------------------------------------------------
  const VIS_NAV_STATES = { arrive: 1, go: 1, stroll: 1, leave: 1, tourGo: 1 };

  class Visitor extends Agent {
    // opts: { thief, vip, side (-1 | 1), x }
    constructor(type, opts) {
      super('visitor', type);
      opts = opts || {};
      const T = VISITOR_TYPES[type] || VISITOR_TYPES.adult;
      const ev = Game.eventDef();
      this.vip = !!opts.vip;
      this.thief = !!opts.thief;
      this.look = makeLookSafe(this.vip ? 'vip' : type);
      this.name = this.vip ? 'The Critic' : pick(VISITOR_NAMES);
      this.scale = T.scale;
      this.speed = TUNE.WALK * T.speed * rand(0.93, 1.07);
      this.patience = T.patience;
      this.stairsMult = type === 'senior' ? 1.8 : 1;
      // a mall people talk about draws bigger spenders
      this.cash = Math.round(rand(T.budget[0], T.budget[1]) * TUNE.SPEND_MULT * (ev.budget || 1) * (AG.BUDGET_BASE + AG.BUDGET_PER_POP * Game.s.popularity));
      this.needs = {
        hunger: rand(12, 72), thirst: rand(18, 74), bladder: rand(4, 55),
        fun: rand(22, 72), energy: rand(4, 44),
      };
      this.needRate = {};
      for (const k in NEEDS) {
        const m = T.needs && T.needs[k] !== undefined ? T.needs[k] : 1;
        this.needRate[k] = NEEDS[k].rate * m * ((ev.needMult && ev.needMult[k]) || 1);
      }
      this.wishes = this.vip || this.thief ? [] : Visitor.drawWishes(T);
      this.mood = clamp(AG.MOOD_START + rand(-8, 8), 0, 100);

      // internals
      this.state = 'arrive'; this.stateT = 0; this.timer = 0;
      this.target = null; this.want = null; this.spot = 0; this.spotPx = 0;
      this.waitT = 0; this.queuePatience = 0;
      this.stay = 0; this.maxStay = rand(AG.MAX_STAY[0], AG.MAX_STAY[1]) * (0.8 + 0.2 * T.patience);
      this.done = 0; this.strolls = 0; this.atmUses = 0; this.spent = 0;
      this.skip = {}; this.avoid = {}; this.missed = {}; this.refuse = {}; this.bargains = 0;
      this.ambT = rand(0, 1); this.wd = 0;
      this.stranded = false; this.strandT = 0; this.exitX = 0; this.leaveWhy = '';
      this.loot = 0; this.foiled = false; this.caught = false;
      this.tour = null; this.tourSeen = null; this.tourDone = false;
      this.atmScale = clamp((T.budget[0] + T.budget[1]) / 190, 0.35, 1.4);

      const bw = World.BW();
      const side = opts.side || (chance(0.5) ? -1 : 1);
      this.floor = 0; this.y = 0;
      this.x = opts.x !== undefined ? opts.x : (side < 0 ? -OUTSIDE - 30 - rand(0, 20) : bw + OUTSIDE + 30 + rand(0, 20));
      this.dir = side < 0 ? 1 : -1;
      this.enterSide = this.x < bw / 2 ? -1 : 1;
      const doorX = this.enterSide < 0 ? rand(16, 70) : bw - rand(16, 70);
      this.goTo(0, doorX);
    }

    // Shopping list: a few wishes by type taste; things this mall cannot sell are rarer.
    static drawWishes(T) {
      const n = randInt(T.nWishes[0], T.nWishes[1]);
      const table = [];
      for (const k in T.wishes) {
        const have = World.providers[k] && World.providers[k].length;
        table.push([k, T.wishes[k] * (have ? 1 : 0.28)]);
      }
      const out = [];
      for (let i = 0; i < n && table.length; i++) {
        const k = wpick(table);
        out.push(k);
        table.splice(table.findIndex(e => e[0] === k), 1);
      }
      return out;
    }

    curSpeed() { return this.speed * (this.fleeing ? AG.THIEF_SPEED : 1); }
    elevPatience() { return AG.ELEV_PATIENCE * this.patience * (this.fleeing ? 0.4 : 1); }
    setState(s) { this.state = s; this.stateT = 0; }
    addMood(d) { this.mood = clamp(this.mood + d, 0, 100); }
    outside() { return this.floor === 0 && (this.x < 0 || this.x > World.BW()); }

    pause(secs) {
      this.stopNav();
      this.timer = secs === undefined ? rand(AG.THINK[0], AG.THINK[1]) : secs;
      this.setState('think');
    }

    // ---------- per tick ----------
    tick(dt) {
      if (this.gone) return;
      this.t += dt; this.stateT += dt;
      if (this.bubble) { this.bubble.t -= dt; if (this.bubble.t <= 0) this.bubble = null; }
      const out = this.outside();
      if (!out) {
        this.stay += dt;
        const n = this.needs, r = this.needRate;
        for (const k in n) { const v = n[k] + r[k] * dt; n[k] = v > 100 ? 100 : v; }
        this.ambT -= dt;
        if (this.ambT <= 0) { this.ambT += 1; this.ambient(); }
      }

      // a ride in progress always finishes first
      if ((this.onConn || this.elev) && !VIS_NAV_STATES[this.state]) { this.stepNav(dt); this.fixNaN(); return; }

      switch (this.state) {
        case 'arrive': {
          const r = this.stepNav(dt);
          if (r === 'done' || r === 'idle') this.pause(rand(0.2, 0.7));
          else if (r === 'fail') this.pause(0.4);
          break;
        }
        case 'think': {
          this.moving = false;
          this.timer -= dt;
          if (this.timer <= 0) this.decide();
          break;
        }
        case 'go': {
          const it = this.target;
          if (!it || it._dead || it.broken) { this.target = null; this.pause(0.5); break; }
          const r = this.stepNav(dt);
          if (r === 'done' || r === 'idle') this.arriveAtItem();
          else if (r === 'fail') this.navFailed();
          break;
        }
        case 'queue': this.tickQueue(dt); break;
        case 'enter': {
          const it = this.target;
          if (!it || it._dead || it.broken) { this.eject(); break; }
          this.y = World.floorY(this.floor);
          if (this.walkTo(this.spotPx, dt)) this.startService();
          break;
        }
        case 'serve': {
          const it = this.target;
          if (!it || it._dead || it.broken) { this.eject(); break; }
          this.moving = false;
          this.timer -= dt;
          if (this.timer <= 0) this.finishService();
          break;
        }
        case 'stroll': {
          const r = this.stepNav(dt);
          if (r !== 'go') {
            if (r === 'fail') this.elevGaveUp = false;
            this.pause(rand(0.8, 2.4));
          }
          break;
        }
        case 'leave': this.tickLeave(dt); break;
        case 'caught': {
          this.moving = false;
          this.timer -= dt;
          if (this.timer <= 0) this.leave('caught');
          break;
        }
        case 'tourGo': {
          const r = this.stepNav(dt);
          if (r === 'done' || r === 'idle') { this.timer = 2.6; this.action = 'browse'; this.say(chance(0.5) ? 'question' : 'star', 2.2); this.setState('tourLook'); }
          else if (r === 'fail') { this.elevGaveUp = false; this.pause(0.3); }
          break;
        }
        case 'tourLook': {
          this.moving = false;
          this.timer -= dt;
          if (this.timer <= 0) { this.action = null; this.tourObserve(); this.pause(0.2); }
          break;
        }
        default: this.pause(0.3);
      }
      this.watchdog();
      this.fixNaN();
    }

    // Once a second: how does the place feel right here?
    ambient() {
      let m = 0;
      const f = this.floor, x = this.x;
      if (!this.hidden) {
        let n = 0;
        const L = Game.litter;
        for (let i = 0; i < L.length && n < AG.LITTER_CAP; i++) {
          const l = L[i];
          if (l.floor === f && Math.abs(l.x - x) < AG.LITTER_RADIUS) n++;
        }
        m -= n * AG.LITTER_MOOD;
        m += Math.min(AG.DECOR_CAP, World.appealNear(f, x, AG.DECOR_RADIUS)) * AG.DECOR_MOOD;
        const mas = Game.mascotNear(f, x, AG.MASCOT_RADIUS);
        if (mas) m += AG.MASCOT_MOOD * mas * (this.type === 'kid' ? 2 : 1);
        if (Game.brokenNear(f, x, AG.BROKEN_RADIUS)) m -= AG.BROKEN_MOOD;
      }
      const nd = this.needs;
      for (const k in nd) if (nd[k] > AG.NEED_PAIN_AT) m -= AG.NEED_PAIN * (k === 'bladder' ? 2 : 1);
      if (this.elevWait && this.elevWaitT > 7) m -= 0.6;
      if (this.state === 'queue' && this.waitT > 8) m -= 0.2;
      if (m) this.addMood(m);
    }

    // No progress for far too long -> replan, then go home, then vanish.
    watchdog() {
      let limit;
      switch (this.state) {
        case 'think': limit = 12; break;
        case 'go': case 'stroll': case 'tourGo': limit = this.navCost * 2.5 + 30 + AG.ELEV_PATIENCE * 2; break;
        case 'queue': limit = this.queuePatience + 15; break;
        case 'enter': limit = 14; break;
        case 'serve': limit = 60; break;
        case 'arrive': limit = 70; break;
        case 'leave': limit = this.navCost * 2.5 + 60 + AG.ELEV_PATIENCE * 2; break;
        default: limit = 30;
      }
      if (this.stateT > limit) {
        if (Game.stats) Game.stats.watchdog++;
        this.wd++;
        if (this.state === 'leave' || this.state === 'arrive' || this.wd > 3) { this.emergencyExit(); return; }
        this.eject();
        if (this.wd >= 2) this.leave('lost');
        return;
      }
      if (this.t > 1500) { if (Game.stats) Game.stats.watchdog++; this.emergencyExit(); }
    }

    // ---------- deciding ----------
    decide() {
      if (this.inTransit()) { this.timer = 0.2; return; }
      if (this.thief) return this.thiefPlan();
      if (this.vip) return this.tourDone ? this.leave('done') : this.tourNext();
      if (!Game.isOpen()) return this.leave('closing');
      if (this.mood < 12) return this.leave('unhappy');
      if (this.stay > this.maxStay) return this.leave('late');
      if (this.needs.energy > 95 && !(World.providers.energy && World.providers.energy.length)) return this.leave('tired');
      // looked twice for something basic and still nothing: go home for it
      for (const k in this.missed) if (this.missed[k] >= 2 && NEEDS[k] && this.needs[k] >= TUNE.NEED_AT) return this.leave('unserved');

      const des = [];
      for (const k in this.needs) {
        const v = this.needs[k];
        if (v >= TUNE.NEED_AT && !(this.skip[k] > Game.time)) des.push({ key: k, need: true, u: v + rand(-10, 10) + (k === 'bladder' ? 10 : 0) });
      }
      for (const w of this.wishes) des.push({ key: w, need: false, u: 64 + rand(-14, 14) });
      des.sort((a, b) => b.u - a.u);

      const costs = World.costsFrom(this.floor, this.x, this.pathOpts());

      // nearly broke but still shopping: top up first
      if (this.cash < 14 * TUNE.SPEND_MULT && this.wishes.length && this.atmUses < 2 && chance(0.8)) {
        const atm = this.chooseAtm(costs);
        if (atm) return this.head(atm, 'atm');
      }

      // Weigh the most pressing desires against how far away their shops are,
      // so errands are run in a sensible order instead of zig-zagging across the mall.
      let best = null, bestKey = null, bestScore = -Infinity, pricey = false, missed = null;
      const n = Math.min(des.length, 5);
      for (let i = 0; i < n; i++) {
        const d = des[i];
        const r = this.choose(d, costs);
        if (r.item) {
          const sc = r.score + (d.u - 60) * 0.55;
          if (sc > bestScore) { bestScore = sc; best = r.item; bestKey = d.key; }
        } else if (r.pricey) { pricey = true; d.pricey = true; }
        else if (r.busy) { if (d.need) this.skip[d.key] = Game.time + 12; }   // exists, but we just walked away from it
        else if (r.refused) {                                                  // "not at that price"
          if (d.need) this.skip[d.key] = Game.time + 45; else this.dropWish(d.key);
          this.addMood(-1.5);
          if (!this.bubble) this.say('cash', 1.8);
        } else if (!missed) missed = d;
      }
      // the most urgent thing cannot be had here at all: look around, confused
      if (missed && (missed === des[0] || !best)) { this.miss(missed); return this.pause(1.3); }
      if (pricey) {
        const atm = this.atmUses < 2 ? this.chooseAtm(costs) : null;
        if (atm) return this.head(atm, 'atm');
        for (const d of des) {
          if (!d.pricey) continue;
          if (d.need) this.skip[d.key] = Game.time + 45;
          else { this.dropWish(d.key); this.addMood(-1.5); }
        }
      }
      if (best) return this.head(best, bestKey);
      this.nothingToDo(costs);
    }

    // Best item for a desire. { item, score } | { pricey: true } | { busy: true } | {}
    choose(d, costs) {
      const res = { item: null, score: 0, pricey: false, busy: false, refused: false };
      const list = World.providers[d.key];
      if (!list || !list.length) return res;
      const T = VISITOR_TYPES[this.type] || VISITOR_TYPES.adult;
      let best = -Infinity;
      for (const it of list) {
        if (it.broken || it._dead) continue;
        if (this.avoid[it.id] > Game.time) { res.busy = true; continue; }
        const def = ITEMS[it.type];
        const price = Game.priceOf(it);
        if (price > this.cash) { res.pricey = true; continue; }
        // premium prices put some people off for good (each visitor makes up their mind once per shop)
        if (it.policy > 0) {
          let no = this.refuse[it.id];
          if (no === undefined) no = this.refuse[it.id] = chance(AG.PREMIUM_REFUSE * (def.tier === 3 ? 0.6 : 1));
          if (no) { res.refused = true; continue; }
        }
        const c = costs.to(it.floor, World.itemCX(it));
        if (!isFinite(c)) continue;
        const cap = Game.capOf(it), load = it.inside.length + it.queue.length;
        let sc = 40 - c * 1.1;
        if (d.need) sc += Math.min(100, def.serves[d.key]) * 0.22;
        sc += (it.level - 1) * 7;
        sc += (T.tierLove[(def.tier || 1) - 1] || 0) * 4;
        sc -= it.policy * 7;
        if (load >= cap) sc -= (load - cap + 1) / cap * Game.timeOf(it) * 1.2;
        sc += Math.min(20, World.floorAppeal(it.floor)) * 0.3;
        if (price > 0) sc -= price / Math.max(8, this.cash) * 14;
        sc += rand(0, 10);
        if (sc > best) { best = sc; res.item = it; res.score = sc; }
      }
      return res;
    }
    chooseAtm(costs) {
      const list = World.providers.atm;
      if (!list) return null;
      let best = null, bc = Infinity;
      for (const it of list) {
        if (it.broken || it._dead || this.avoid[it.id] > Game.time) continue;
        const c = costs.to(it.floor, World.itemCX(it)) + it.queue.length * 3;
        if (c < bc) { bc = c; best = it; }
      }
      return best;
    }

    miss(d) {
      const first = !this.missed[d.key];
      this.missed[d.key] = (this.missed[d.key] || 0) + 1;
      let pen = d.need ? (AG.MISS[d.key] || 6) : AG.MISS_WISH;
      if (!first) pen *= 0.5;
      this.addMood(-pen);
      if (first) Game.noteMissing(d.key);
      this.say('question', 2.4);
      if (d.need) this.skip[d.key] = Game.time + 25;
      else this.dropWish(d.key);
      // a full bladder and no restroom: that is the end of this shopping trip
      if (d.key === 'bladder' && this.needs.bladder >= AG.BLADDER_GO_HOME) this.missed.bladder = 2;
    }
    dropWish(key) {
      const i = this.wishes.indexOf(key);
      if (i >= 0) this.wishes.splice(i, 1);
    }

    nothingToDo(costs) {
      const broke = this.cash < 4 && (this.atmUses >= 2 || !(World.providers.atm && World.providers.atm.length));
      if (broke && this.done > 0) return this.leave('broke');
      // nothing urgent: maybe a treat on impulse (the strongest mild need)
      if (costs && chance(AG.IMPULSE)) {
        let bk = null, bv = AG.IMPULSE_AT;
        for (const k in this.needs) {
          const v = this.needs[k] - (k === 'bladder' || k === 'energy' ? 8 : 0);
          if (v > bv && !(this.skip[k] > Game.time)) { bv = v; bk = k; }
        }
        if (bk) {
          const r = this.choose({ key: bk, need: true }, costs);
          if (r.item) return this.head(r.item, bk);
        }
      }
      // a bargain nearby is hard to walk past
      if (costs && this.bargains < 2 && chance(AG.BARGAIN)) {
        const it = this.findBargain(costs);
        if (it) { this.bargains++; this.wishes.push(ITEMS[it.type].sells); return this.head(it, ITEMS[it.type].sells); }
      }
      if (!this.wishes.length && (this.strolls >= AG.MAX_STROLLS || (this.done >= 1 && chance(AG.DONE_LEAVE)) || (this.done < 1 && this.strolls >= 1 && chance(0.5)))) {
        return this.leave('done');
      }
      if (this.strolls >= AG.MAX_STROLLS + 2) return this.leave('done');
      // window-shop for a bit
      this.strolls++;
      const s = Game.s, bw = World.BW();
      let f = this.floor;
      if (s.floors > 1 && chance(0.3)) {
        const opts = [];
        for (let i = 0; i < s.floors; i++) if (i !== this.floor && World.reachable(i) === World.reachable(this.floor)) opts.push(i);
        if (opts.length) f = pick(opts);
      }
      const tx = clamp(this.x + rand(-200, 200), 24, bw - 24);
      if (this.goTo(f, f === this.floor ? tx : rand(24, bw - 24)) || this.goTo(this.floor, tx)) this.setState('stroll');
      else this.pause(1);
    }

    // A cheap-priced store close by that sells something not on the list.
    findBargain(costs) {
      let best = null, bc = AG.BARGAIN_REACH;
      for (const it of Game.s.items) {
        const d = ITEMS[it.type];
        if (it.policy >= 0 || !d.sells || it.broken || it._dead || this.avoid[it.id] > Game.time) continue;
        if (Game.priceOf(it) > this.cash * 0.6 || it.inside.length + it.queue.length >= Game.capOf(it)) continue;
        const c = costs.to(it.floor, World.itemCX(it));
        if (c < bc) { bc = c; best = it; }
      }
      return best;
    }

    head(item, key) {
      const w = item.w * CELL;
      const ex = World.itemX(item) + (item.w <= 1 ? w * 0.5 : w * rand(0.3, 0.7));
      if (!this.goTo(item.floor, ex)) {
        this.avoid[item.id] = Game.time + 30;
        return this.pause(0.6);
      }
      this.target = item; this.want = key;
      this.setState('go');
      if (!this.thief && chance(0.5)) this.say(key === 'atm' ? 'cash' : key, 2.2);
    }

    navFailed() {
      if (this.elevGaveUp) {
        this.elevGaveUp = false;
        this.addMood(-4);
        this.say('angry', 1.8);
        this.noElevUntil = Game.time + 50;
      }
      const it = this.target;
      if (this.state === 'go' && it && !it._dead && !it.broken && this.goTo(it.floor, World.itemCX(it))) return;
      if (it) this.avoid[it.id] = Game.time + 30;
      this.target = null;
      this.pause(0.5);
    }

    arriveAtItem() {
      const it = this.target;
      if (!it || it._dead || it.broken) { this.target = null; return this.pause(0.4); }
      const cap = Game.capOf(it);
      if (it.inside.length < cap && it.queue.length === 0) return this.enter();
      if (it.queue.length >= cap * 2 + 3) {
        this.avoid[it.id] = Game.time + 40;
        this.addMood(-1);
        this.target = null;
        return this.pause(0.5);
      }
      it.queue.push(this);
      this.waitT = 0;
      this.queuePatience = rand(AG.QUEUE_PATIENCE[0], AG.QUEUE_PATIENCE[1]) * this.patience;
      this.setState('queue');
    }

    tickQueue(dt) {
      const it = this.target;
      if (!it || it._dead || it.broken) { this.leaveQueue(); this.target = null; this.pause(0.5); return; }
      const idx = it.queue.indexOf(this);
      if (idx < 0) { this.target = null; this.pause(0.4); return; }
      const tx = World.queueX(it, idx);
      this.y = World.floorY(this.floor);
      if (this.walkTo(tx, dt)) {
        this.moving = false;
        const cx = World.itemCX(it);
        if (Math.abs(cx - this.x) > 2) this.dir = cx > this.x ? 1 : -1;
      }
      this.waitT += dt;
      if (idx === 0 && it.inside.length < Game.capOf(it) && Math.abs(this.x - tx) < 46) {
        it.queue.shift();
        this.enter();
        return;
      }
      if (this.waitT > this.queuePatience) {
        this.leaveQueue();
        this.addMood(-AG.QUEUE_QUIT);
        this.say('angry', 2);
        this.avoid[it.id] = Game.time + 45;
        Game.noteQueueQuit(it);
        this.target = null;
        this.pause(0.5);
      }
    }
    leaveQueue() {
      const it = this.target;
      if (it && it.queue) {
        const i = it.queue.indexOf(this);
        if (i >= 0) it.queue.splice(i, 1);
      }
    }

    enter() {
      const it = this.target;
      const used = [];
      for (const v of it.inside) used.push(v.spot);
      let sp = 0;
      while (used.indexOf(sp) >= 0) sp++;
      it.inside.push(this);
      this.spot = sp;
      this.spotPx = World.spotX(it, sp);
      this.depth = 1;
      this.stopNav();
      this.setState('enter');
    }

    startService() {
      const it = this.target, d = ITEMS[it.type];
      this.moving = false;
      this.sit = !!d.sit && !this.thief;
      this.action = this.thief ? 'browse' : (d.action || null);
      this.hidden = !!d.hide;
      this.timer = this.thief ? rand(3.5, 6) : Game.timeOf(it) * rand(0.9, 1.15);
      if (typeof d.keeper === 'number') {
        const kx = World.itemX(it) + d.keeper * it.w * CELL;
        if (Math.abs(kx - this.x) > 4) this.dir = kx > this.x ? 1 : -1;
      }
      if (it.type === 'bench') this.say('zzz', 2.5);
      this.setState('serve');
    }

    finishService() {
      const it = this.target, d = ITEMS[it.type];
      if (this.thief) return this.thiefAct();
      const T = VISITOR_TYPES[this.type] || VISITOR_TYPES.adult;
      const price = Math.max(0, Math.min(Game.priceOf(it), Math.floor(this.cash)));
      this.cash -= price; this.spent += price;
      if (d.serves) {
        for (const k in d.serves) this.needs[k] = clamp(this.needs[k] - d.serves[k], 0, 100);
        // what goes in must come out: food and (especially) drinks bring the restroom closer
        if (d.serves.thirst > 0) this.needs.bladder = Math.min(100, this.needs.bladder + AG.DRINK_BLADDER * d.serves.thirst / 100);
        if (d.serves.hunger > 0) this.needs.bladder = Math.min(100, this.needs.bladder + AG.FOOD_BLADDER * d.serves.hunger / 100);
      }
      if (d.sells) this.dropWish(d.sells);
      if (d.cat === 'shop' && this.bags < 3) this.bags++;
      let m;
      if (d.atm) {
        this.cash += Math.round(rand(40, 120) * TUNE.SPEND_MULT * this.atmScale);
        this.atmUses++;
        m = 1;
      } else if (isBusiness(it.type)) {
        m = 4.5 + (it.level - 1) * 2.5 + (T.tierLove[(d.tier || 1) - 1] || 0) * 1.5 - it.policy * 2.5;
      } else if (it.type === 'bench') m = 2.5;
      else m = 4 + (it.level - 1);
      this.addMood(m);
      this.done++;
      Game.sale(it, price, this);
      if (d.litter) {
        let p = d.litter * (Game.eventDef().litter || 1);
        if (World.binNear(it.floor, this.x)) p *= 0.2;
        if (chance(p)) Game.dropLitter(it.floor, this.x + rand(-28, 28));
      }
      if (m >= 8 && chance(0.6)) Game.addFx('heart', this.x, this.y - 46 * this.scale);
      this.avoid[it.id] = Game.time + AG.NO_REPEAT;     // nobody buys three ice creams in a row
      this.exitItem();
      this.pause(rand(0.3, 0.8));
    }

    // Step back into the corridor.
    exitItem() {
      const it = this.target;
      if (it && it.inside) {
        const i = it.inside.indexOf(this);
        if (i >= 0) it.inside.splice(i, 1);
      }
      this.depth = 0; this.sit = false; this.hidden = false; this.action = null;
      this.target = null;
    }

    // Thrown out of whatever we were doing (item demolished / broken, watchdog).
    eject() {
      this.leaveQueue();
      this.exitItem();
      if (this.state === 'leave' || this.state === 'caught') return;
      this.pause(0.5);
    }

    // ---------- thieves ----------
    thiefPlan() {
      if (this.foiled || this.loot > 0 || this.caught) return this.leave('done');
      const costs = World.costsFrom(this.floor, this.x, null);
      const table = [];
      for (const it of Game.s.items) {
        const d = ITEMS[it.type];
        if (!d || d.cat !== 'shop' || it.broken || it._dead || this.avoid[it.id] > Game.time) continue;
        if (!isFinite(costs.to(it.floor, World.itemCX(it)))) continue;
        table.push([it, 4 + Game.priceOf(it)]);
      }
      if (!table.length || this.stay > 90) { this.foiled = true; return this.leave('done'); }
      this.head(wpick(table), 'steal');
    }
    thiefAct() {
      const it = this.target;
      this.exitItem();
      if (!it || Game.guardNear(this.floor, this.x, TUNE.GUARD_DETER)) {
        this.foiled = true;
        this.say('sad', 1.8);
        if (Game.stats) Game.stats.deterred++;
        return this.leave('foiled');
      }
      this.loot = Game.steal(it, this);
      this.fleeing = true;
      this.carry = 'swag';
      this.leave('flee');
    }
    // Called by Game.catchThief
    getCaught() {
      this.caught = true; this.fleeing = false; this.carry = null; this.loot = 0;
      this.leaveQueue(); this.exitItem(); this.stopNav();
      this.say('sad', 2);
      this.timer = 1.4;
      this.setState('caught');
    }

    // ---------- the critic ----------
    tourNext() {
      if (!this.tour) {
        const pool = shuffle(Game.s.items.filter(it => isBusiness(it.type) && !it._dead && World.reachable(it.floor)));
        const picks = [], floors = {};
        for (const it of pool) if (!floors[it.floor]) { floors[it.floor] = 1; picks.push(it); }
        for (const it of pool) if (picks.length < 5 && picks.indexOf(it) < 0) picks.push(it);
        this.tour = picks.slice(0, 5);
        this.tourSeen = { litter: 0, broken: {}, stops: 0 };
      }
      while (this.tour.length) {
        const it = this.tour.shift();
        if (it._dead) continue;
        if (this.goTo(it.floor, World.itemCX(it) + rand(-16, 16))) { this.setState('tourGo'); return; }
      }
      Game.criticVerdict(this);
      this.tourSeen = null;
      this.tourDone = true;
      this.leave('done');
    }
    tourObserve() {
      const seen = this.tourSeen;
      if (!seen) return;
      seen.stops++;
      let n = 0;
      for (const l of Game.litter) if (l.floor === this.floor && Math.abs(l.x - this.x) < 230) n++;
      seen.litter += n;
      for (const it of Game.s.items) if (it.broken && it.floor === this.floor) seen.broken[it.id] = 1;
    }

    // ---------- leaving ----------
    leave(reason) {
      if (this.state === 'leave') return;
      this.leaveQueue();
      if (this.target) this.exitItem();
      this.leaveWhy = reason;
      this.setState('leave');
      const bw = World.BW();
      let side;
      if (this.floor === 0) side = this.x < bw / 2 ? -1 : 1;
      else {
        const c = World.costsFrom(this.floor, this.x, this.pathOpts());
        const l = c.to(0, 0), r = c.to(0, bw);
        side = l < r ? -1 : r < l ? 1 : this.enterSide;
      }
      if (!this.fleeing && chance(0.18)) side = -side;
      this.exitX = side < 0 ? -OUTSIDE - 45 : bw + OUTSIDE + 45;
      this.stranded = !this.goTo(0, this.exitX);
      this.strandT = 0;
      if (reason === 'done' && !this.thief) this.addMood(3);
      // wear the verdict on the way out, so the player can read the crowd at the doors
      if (!this.thief && !this.vip && chance(0.5)) {
        if (this.mood >= 82) this.say('happy', 2.6);
        else if (this.mood <= 38) this.say(this.mood <= 22 ? 'angry' : 'sad', 2.6);
      }
    }

    tickLeave(dt) {
      if (this.stranded) {
        if (this.inTransit()) { this.stepNav(dt); return; }
        this.moving = false;
        this.strandT += dt;
        this.timer -= dt;
        if (this.timer <= 0) {
          this.timer = 1.5;
          if (this.goTo(0, this.exitX)) { this.stranded = false; return; }
          if (this.noElevUntil > Game.time) { this.noElevUntil = 0; if (this.goTo(0, this.exitX)) { this.stranded = false; return; } }
          if (!this.bubble) this.say('question', 1.4);
        }
        if (this.strandT > 9) { this.addMood(-12); this.emergencyExit(); }
        return;
      }
      const r = this.stepNav(dt);
      if (r === 'done') {
        if (this.floor === 0 && this.outside()) this.finishVisit();
        else { this.stranded = !this.goTo(0, this.exitX); this.strandT = 0; }
      } else if (r === 'fail' || r === 'idle') {
        if (this.elevGaveUp) { this.elevGaveUp = false; this.addMood(-4); this.noElevUntil = Game.time + 40; }
        if (!this.goTo(0, this.exitX)) {
          this.noElevUntil = 0;
          this.stranded = !this.goTo(0, this.exitX);
          this.strandT = 0; this.timer = 1;
        }
      }
    }

    // Trapped with no way down: slip out through the fire exit.
    emergencyExit() {
      if (this.gone) return;
      if (!this.outside()) Game.addFx('puff', this.x, this.y - 22);
      if (Game.stats) Game.stats.emergency++;
      this.finishVisit();
    }

    finishVisit() {
      if (this.gone) return;
      this.leaveQueue();
      if (this.target) this.exitItem();
      this.detach();
      this.gone = true;
      if (Game.stats && !this.thief && !this.vip) {
        const st = Game.stats;
        st.why[this.leaveWhy || 'gone'] = (st.why[this.leaveWhy || 'gone'] || 0) + 1;
        st.staySum += this.stay; st.spendSum += this.spent; st.doneSum += this.done;
        if (!this.spent) st.zeroSpend++;
      }
      Game.visitorLeft(this);
    }

    onWorldChange() {
      const ok = super.onWorldChange();
      const it = this.target;
      if (it && it._dead) { this.eject(); return ok; }
      if (!ok || this.navFail) {
        this.navFail = false;
        if (this.state === 'leave') { this.stranded = !this.goTo(0, this.exitX); this.strandT = 0; this.timer = 1; }
        else if (VIS_NAV_STATES[this.state]) { this.target = null; this.pause(0.4); }
      } else if (this.state === 'leave' && this.stranded) {
        this.stranded = !this.goTo(0, this.exitX);
      }
      return ok;
    }
  }

  // ------------------------------------------------------------
  // Staff
  // ------------------------------------------------------------
  const STAFF_SPEED = { janitor: 1.0, guard: 1.1, tech: 1.0, mascot: 0.8 };
  const STAFF_TASKS = {
    janitor: { idle: 'looking for litter', walk: 'off to sweep', work: 'sweeping' },
    guard: { idle: 'patrolling', walk: 'patrolling', work: 'keeping watch', chase: 'chasing a thief' },
    tech: { idle: 'on standby', walk: 'off to a repair', work: 'repairing' },
    mascot: { idle: 'strolling', walk: 'strolling', work: 'cheering people up' },
  };

  class Staff extends Agent {
    // rec: the saved record { id, kind, name, level, assign, look }
    constructor(rec, opts) {
      super('staff', rec.kind);
      opts = opts || {};
      this.id = rec.id;
      this.rec = rec;
      if (!rec.look) rec.look = makeLookSafe(rec.kind);
      this.look = rec.look;
      this.name = rec.name;
      this.mood = 72;
      this.carry = rec.kind === 'janitor' ? 'broom' : rec.kind === 'tech' ? 'wrench' : null;
      this.mode = 'idle'; this.task = STAFF_TASKS[rec.kind] ? STAFF_TASKS[rec.kind].idle : 'idle';
      this.timer = rand(0.4, 1.6);
      this.job = null;            // litter record / broken item / thief
      this.chaseT = 0; this.chaseFloor = -1; this.lostT = 0; this.fxT = rand(1, 3);
      this.skipJob = {}; this.skipClearT = 120;
      const s = Game.s, bw = World.BW();
      if (opts.walkIn) { this.floor = 0; this.x = -26; this.dir = 1; }      // new hires come in through the left door
      else {
        let f = rec.assign !== null && rec.assign !== undefined && rec.assign < s.floors ? rec.assign : 0;
        if (rec.assign === null || rec.assign === undefined) {
          const fl = [];
          for (let i = 0; i < s.floors; i++) if (World.reachable(i)) fl.push(i);
          f = pick(fl);
        }
        this.floor = f; this.x = rand(30, Math.max(40, bw - 30));
      }
      this.y = World.floorY(this.floor);
    }
    get level() { return this.rec.level; }
    get assign() { return this.rec.assign === undefined ? null : this.rec.assign; }
    eff() { return 1 + 0.25 * (this.rec.level - 1); }
    curSpeed() {
      return TUNE.WALK * (STAFF_SPEED[this.type] || 1) * this.eff() * (this.mode === 'chase' ? AG.GUARD_CHASE / STAFF_SPEED.guard : 1);
    }
    elevPatience() { return this.mode === 'chase' ? 5 : 26; }
    setMode(m) {
      this.mode = m;
      const t = STAFF_TASKS[this.type];
      this.task = (t && (t[m] || t.idle)) || m;
    }
    idle(secs) {
      this.stopNav();
      this.job = null; this.action = null;
      this.timer = secs === undefined ? rand(0.6, 1.8) : secs;
      this.setMode('idle');
    }
    homeFloorOk(f) { const a = this.assign; return a === null || a === f; }

    tick(dt) {
      if (this.gone) return;
      this.t += dt;
      if (this.bubble) { this.bubble.t -= dt; if (this.bubble.t <= 0) this.bubble = null; }

      if (this.type === 'guard') this.guardWatch(dt);

      switch (this.mode) {
        case 'idle': {
          if (this.inTransit()) { this.stepNav(dt); break; }
          this.moving = false;
          this.timer -= dt;
          if (this.timer <= 0) this.pickJob();
          break;
        }
        case 'walk': {
          if (!this.jobValid()) { this.idle(0.2); break; }
          const r = this.stepNav(dt);
          if (r === 'done' || r === 'idle') this.startWork();
          else if (r === 'fail') this.jobUnreachable();
          break;
        }
        case 'wander': {
          const r = this.stepNav(dt);
          if (r !== 'go') {
            if (r === 'fail' && this.elevGaveUp) { this.elevGaveUp = false; this.noElevUntil = Game.time + 30; }
            if (this.type === 'mascot') { this.setMode('work'); this.action = 'cheer'; this.timer = rand(2.5, 5); this.job = null; this.stopNav(); }
            else this.idle(rand(0.8, 2.6));
          } else if (this.type !== 'guard' && this.type !== 'mascot') {
            // keep an eye out for work while strolling
            this.timer -= dt;
            if (this.timer <= 0) { this.timer = 1.2; if (this.findJob()) this.pickJob(); }
          }
          break;
        }
        case 'work': {
          this.moving = false;
          if (this.inTransit()) { this.stepNav(dt); break; }
          if (this.type !== 'mascot' && !this.jobValid()) { this.idle(0.2); break; }
          this.timer -= dt;
          if (this.type === 'mascot') {
            this.fxT -= dt;
            if (this.fxT <= 0) { this.fxT = rand(1.2, 2.6); Game.addFx('heart', this.x + rand(-14, 14), this.y - 52); }
          }
          if (this.timer <= 0) this.finishWork();
          break;
        }
        case 'chase': this.tickChase(dt); break;
        default: this.idle(0.5);
      }
      this.fixNaN();
    }

    jobValid() {
      const j = this.job;
      if (!j) return false;
      if (this.type === 'janitor') return Game.litter.indexOf(j) >= 0;
      if (this.type === 'tech') return !j._dead && j.broken;
      return true;
    }

    // Nearest piece of work for this kind of staff that nobody else is on (or null).
    findJob() {
      const costs = World.costsFrom(this.floor, this.x, this.pathOpts());
      let best = null, bc = Infinity, blocked = false;
      if (this.type === 'janitor') {
        for (const l of Game.litter) {
          if (!this.homeFloorOk(l.floor)) continue;
          if (this.takenByOther(l)) continue;
          if (this.skipJob[l.id] > Game.time) continue;
          const c = costs.to(l.floor, l.x);
          if (!isFinite(c)) { blocked = true; continue; }
          if (c < bc) { bc = c; best = l; }
        }
      } else if (this.type === 'tech') {
        for (const it of Game.s.items) {
          if (!it.broken || it._dead || !this.homeFloorOk(it.floor)) continue;
          if (this.takenByOther(it)) continue;
          if (this.skipJob[it.id] > Game.time) continue;
          const c = costs.to(it.floor, World.itemCX(it));
          if (!isFinite(c)) { blocked = true; continue; }
          if (c < bc) { bc = c; best = it; }
        }
      }
      this._blocked = blocked;
      return best;
    }
    // Is a colleague of the same trade already on this job?
    takenByOther(job) {
      const all = Game.staff;
      for (let i = 0; i < all.length; i++) {
        const a = all[i];
        if (a !== this && a.type === this.type && a.job === job && !a.gone) return true;
      }
      return false;
    }

    pickJob() {
      if (this.inTransit()) { this.timer = 0.2; return; }
      if (this.t > this.skipClearT) { this.skipJob = {}; this.skipClearT = this.t + 120; }   // forget old grudges
      if (this.type === 'janitor' || this.type === 'tech') {
        const j = this.findJob();
        if (j) {
          const tx = this.type === 'janitor' ? j.x : World.itemCX(j) + rand(-8, 8);
          if (this.goTo(j.floor, tx)) { this.job = j; this.setMode('walk'); this.lostT = 0; return; }
          this.skipJob[j.id] = Game.time + 15;
        } else if (this._blocked && !World.reachable(this.floor)) {
          // cut off from the rest of the mall with work waiting elsewhere: take the service door
          this.lostT += 1.5;
          if (this.lostT > 6) {
            Game.addFx('puff', this.x, this.y - 22);
            this.teleport(0, rand(20, 70));
            Game.addFx('puff', this.x, this.y - 22);
            this.lostT = 0;
          }
        }
      }
      this.wander();
    }

    wander() {
      const s = Game.s, bw = World.BW();
      let f = this.floor, tx;
      const a = this.assign;
      if (a !== null && a < s.floors) f = a;
      else if (this.type === 'mascot') {
        const table = [];
        for (let i = 0; i < s.floors; i++) table.push([i, 1 + Game.crowd(i).n * (World.reachable(i) ? 1 : 0)]);
        f = wpick(table);
      } else if (s.floors > 1 && chance(this.type === 'guard' ? 0.35 : 0.22)) f = randInt(0, s.floors - 1);
      if (this.type === 'mascot') {
        const c = Game.crowd(f);
        tx = clamp((c.n ? c.x : bw / 2) + rand(-110, 110), 24, bw - 24);
      } else if (f === this.floor) tx = clamp(this.x + rand(-320, 320), 24, bw - 24);
      else tx = rand(24, bw - 24);
      if (!this.goTo(f, tx) && !this.goTo(this.floor, clamp(this.x + rand(-200, 200), 24, bw - 24))) { this.idle(1.5); return; }
      this.job = null; this.action = null;
      this.timer = 1.2;
      this.setMode('wander');
      if (this.type === 'janitor' || this.type === 'tech') this.task = STAFF_TASKS[this.type].idle;
    }

    jobUnreachable() {
      if (this.elevGaveUp) { this.elevGaveUp = false; this.noElevUntil = Game.time + 30; }
      const j = this.job;
      if (j && this.goTo(j.floor, this.type === 'janitor' ? j.x : World.itemCX(j))) return;
      if (j) this.skipJob[j.id] = Game.time + 15;
      this.idle(0.4);
    }

    startWork() {
      this.stopNav();
      this.setMode('work');
      this.action = 'work';
      if (this.type === 'janitor') this.timer = AG.SWEEP_TIME / this.eff();
      else if (this.type === 'tech') {
        this.timer = AG.REPAIR_TIME / this.eff();
        const cx = World.itemCX(this.job);
        if (Math.abs(cx - this.x) > 2) this.dir = cx > this.x ? 1 : -1;
      } else this.timer = 2;
    }

    finishWork() {
      const j = this.job;
      if (this.type === 'janitor' && j) Game.removeLitter(j, this);
      else if (this.type === 'tech' && j) Game.fixItem(j, this);
      this.idle(this.type === 'mascot' ? rand(0.5, 1.5) : 0.15);
    }

    // ---- guards ----
    guardWatch(dt) {
      this.chaseT -= dt;
      if (this.mode === 'chase') return;
      if (this.chaseT > 0 || this.inTransit()) return;
      this.chaseT = 0.4;
      const th = Game.thieves;
      if (!th.length) return;
      const costs = World.costsFrom(this.floor, this.x, null);
      let best = null, bc = Infinity;
      for (const v of th) {
        if (v.gone || !v.fleeing) continue;
        const c = costs.to(v.floor, v.x);
        if (c < bc) { bc = c; best = v; }
      }
      if (best) {
        this.stopNav();
        this.job = best; this.action = null;
        this.setMode('chase');
        this.say('alert', 1.4);
        this.chaseT = 0;
      }
    }
    tickChase(dt) {
      const v = this.job;
      if (!v || v.gone || !v.fleeing) { this.idle(0.6); return; }
      if (this.chaseT <= 0 && !this.inTransit()) {
        this.chaseT = 0.35;
        const tf = v.onConn ? v.onConn.to : v.elev ? v.elevDest : v.floor;
        const tx = v.onConn ? v.onConn.x1 : v.x;
        // already waiting for the lift to that floor: stay in line instead of re-queueing
        if (!(this.elevWait && tf === this.chaseFloor)) {
          this.chaseFloor = tf;
          if (!this.goTo(tf, tx)) this.chaseT = 1;
        }
      }
      const r = this.stepNav(dt);
      if (r === 'fail' && this.elevGaveUp) { this.elevGaveUp = false; this.noElevUntil = Game.time + 20; }
      if (r !== 'go') this.chaseT = Math.min(this.chaseT, 0.1);
    }

    onWorldChange() {
      const ok = super.onWorldChange();
      if (!ok || this.navFail) {
        this.navFail = false;
        if (this.mode === 'walk' || this.mode === 'wander') this.idle(0.3);
      }
      return ok;
    }
  }

  Agent.makeLook = makeLookSafe;   // Art.makeLook with a Node-safe fallback
  Agent.TUNING = AG;               // behaviour numbers, exposed for tests and tweaking
  return { Agent, Visitor, Staff };
})();
