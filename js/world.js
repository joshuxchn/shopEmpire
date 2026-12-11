'use strict';
// ============================================================
// world.js — the building: grid, placement rules, connectors,
// pathfinding and elevator cars. No DOM access (runs under Node).
// Reads Game.s / Game.shafts lazily, so it can load before sim.js.
//
// Everything in SPEC.md section 6.2 is here under the same name. Extras:
//   World.minX(f) / maxX(f) / clampX(f, x)   walkable x range of a floor (the ground floor includes the street)
//   World.queueX(item, i)                    where the i-th person in line stands
//   World.doorX(shaft)                       world x of a shaft's door centre (shaft.x is its left edge)
//   World.appealNear(floor, x, r) / floorAppeal(floor) / binNear(floor, x)
//   World.costsFrom(floor, x).to(floor2, x2) travel time in seconds (Infinity = unreachable)
//   World.path(..., opts)                    opts: { noElev, stairsMult }; the array also carries .cost (seconds)
//   World.conns                              stairs + escalators with world coords of both landings
//   World.invalidate()                       call after flipping an item's `broken` flag by hand
// Shafts (Game.shafts) keep their car object across rebuilds; car.state is one of
// 'idle' | 'moving' | 'opening' | 'open' | 'closing', car.doors goes 0 (shut) .. 1 (open).
// ============================================================

// Only `World` becomes a global; everything else stays private to this file.
const World = (function () {
  // Elevator timing (seconds)
  const ELEV_DOOR_MOVE = 0.35;   // doors opening / closing
  const ELEV_DOOR_HOLD = 1.0;    // doors fully open
  const BROKEN_ESC_SPEED = 0.45; // a broken escalator is walked like slow stairs

  // Landing feet of a stairs / escalator item, relative to the item origin.
  // Uses the art's own numbers when ShopArt is loaded so riders follow the drawing.
  function connEndsLocal(item) {
    if (typeof ShopArt !== 'undefined' && ShopArt && typeof ShopArt.escEnds === 'function') {
      try {
        const e = ShopArt.escEnds(item);
        if (e && isFinite(e.x0) && isFinite(e.y0) && isFinite(e.x1) && isFinite(e.y1) && e.y1 < e.y0) return e;
      } catch (err) { /* fall through to the default */ }
    }
    const W = item.w * CELL;
    return item.flip ? { x0: W - 10, y0: 0, x1: 10, y1: -FLOOR_H } : { x0: 10, y0: 0, x1: W - 10, y1: -FLOOR_H };
  }

  const World = {
    BROKEN_ESC_SPEED,
    grid: [],          // grid[floor][col] -> Item | null   (shops, decor, services, elevators: the back layer)
    front: [],         // front[floor][col] -> stairs / escalator | null  (they stand in front of the back layer)
    conns: [],         // stairs + escalators: { item, kind, lo, hi, xLo, yLo, xHi, yHi, len }
    nodes: [],         // path graph nodes: { i, floor, x, edges: [...] }
    floorNodes: [],    // node indices per floor
    providers: {},     // need / wish key (or 'atm') -> [Item]
    bins: [],          // per floor: [x of each trash bin]
    decor: [],         // per floor: [{ x, a }] appeal sources
    version: 0,        // bumped by every rebuild
    _reach: null,

    // ---------- geometry ----------
    floorY(f) { return -f * FLOOR_H; },
    cellX(col) { return col * CELL; },
    colAt(x) { return Math.floor(x / CELL); },
    floorAt(y) { return Math.floor(-y / FLOOR_H) + 0; },
    BW() { return Game.s ? Game.s.cols * CELL : 0; },
    itemX(item) { return item.col * CELL; },
    itemCX(item) { return (item.col + item.w / 2) * CELL; },
    // stairs and escalators stand in front of shops: a cell can hold one of each
    isFrontType(type) { return type === 'stairs' || type === 'escalator'; },
    backAt(floor, col) { const row = this.grid[floor]; return (row && row[col]) || null; },
    frontAt(floor, col) { const row = this.front[floor]; return (row && row[col]) || null; },
    itemAt(floor, col) { return this.backAt(floor, col) || this.frontAt(floor, col); },
    // Walkable x range of a floor (the ground floor continues onto the street).
    minX(floor) { return floor === 0 ? -OUTSIDE - 60 : 10; },
    maxX(floor) { return floor === 0 ? this.BW() + OUTSIDE + 60 : this.BW() - 10; },
    clampX(floor, x) { return clamp(x, this.minX(floor), this.maxX(floor)); },

    // ---------- placement ----------
    canPlace(type, floor, col, flip) {
      const s = Game.s, d = ITEMS[type];
      if (!s || !d) return { ok: false, reason: 'Unknown item' };
      if (!Number.isInteger(floor) || !Number.isInteger(col)) return { ok: false, reason: 'Outside the building' };
      if (floor < 0) return { ok: false, reason: 'Outside the building' };
      if (floor >= s.floors) return { ok: false, reason: 'That floor is not built yet' };
      if (col < 0 || col + d.w > s.cols) return { ok: false, reason: 'Outside the building' };
      const back = this.grid[floor] || [], front = this.front[floor] || [];
      const isFront = this.isFrontType(type);
      for (let c = col; c < col + d.w; c++) {
        if (isFront) {
          if (front[c]) return { ok: false, reason: 'Stairs are already there' };
          if (back[c] && back[c].type === 'elevator') return { ok: false, reason: 'That would block the elevator' };
        } else {
          if (back[c]) return { ok: false, reason: 'That space is taken' };
          if (type === 'elevator' && front[c]) return { ok: false, reason: 'Stairs are in the way' };
        }
      }
      if ((type === 'stairs' || type === 'escalator') && floor + 1 >= s.floors) {
        return { ok: false, reason: 'Needs a floor above to arrive on' };
      }
      return { ok: true, reason: '' };
    },

    // ---------- spots inside / beside an item ----------
    // World x of customer spot i (0..cap-1). Spots keep clear of the shopkeeper.
    spotX(item, i) {
      const d = ITEMS[item.type] || {};
      const W = item.w * CELL, x0 = item.col * CELL;
      const cap = Math.max(1, Game.capOf(item));
      i = (((i | 0) % cap) + cap) % cap;
      if (d.hide) {
        const doors = item.w <= 3 ? [0.3, 0.7] : [0.44, 0.56];
        return x0 + W * doors[i % 2];
      }
      let a = 9, b = W - 9;
      if (typeof d.keeper === 'number') {
        const k = d.keeper * W;
        if (d.keeper < 0.36) a = Math.min(k + 20, W * 0.5);
        else if (d.keeper > 0.64) b = Math.max(k - 20, W * 0.5);
      }
      if (cap === 1) return x0 + (a + b) / 2;
      return x0 + a + (b - a) * (i + 0.5) / cap;
    },
    // Where the i-th person in line stands (in the corridor, beside the entrance).
    queueX(item, i) {
      const cx = this.itemCX(item), bw = this.BW();
      const side = cx < 170 ? 1 : -1;            // the line grows towards the left unless the wall is close
      return clamp(cx + side * (16 + i * 12), 12, bw - 12);
    },
    // Sum of decor appeal within `radius` px of x on a floor.
    appealNear(floor, x, radius) {
      const list = this.decor[floor];
      if (!list) return 0;
      let a = 0;
      for (const d of list) if (Math.abs(d.x - x) <= radius) a += d.a;
      return a;
    },
    floorAppeal(floor) {
      const list = this.decor[floor];
      if (!list) return 0;
      let a = 0;
      for (const d of list) a += d.a;
      return a;
    },
    binNear(floor, x) {
      const list = this.bins[floor];
      if (!list) return false;
      for (const bx of list) if (Math.abs(bx - x) <= TUNE.BIN_RADIUS) return true;
      return false;
    },
    doorX(sh) { return sh.x + CELL; },             // centre of a shaft's door
    hasShaft(sh) { return Game.shafts.indexOf(sh) >= 0; },

    // ---------- rebuild ----------
    rebuild() {
      const s = Game.s;
      if (!s) return;
      const F = s.floors, C = s.cols;
      this.grid = []; this.front = []; this.bins = []; this.decor = [];
      for (let f = 0; f < F; f++) { this.grid.push(new Array(C).fill(null)); this.front.push(new Array(C).fill(null)); this.bins.push([]); this.decor.push([]); }
      this.providers = {};
      this.conns = [];
      const addProv = (k, it) => { (this.providers[k] || (this.providers[k] = [])).push(it); };
      for (const it of s.items) {
        const d = ITEMS[it.type];
        if (!d || it.floor < 0 || it.floor >= F) continue;
        const layer = this.isFrontType(it.type) ? this.front : this.grid;
        for (let c = it.col; c < it.col + it.w; c++) if (c >= 0 && c < C) layer[it.floor][c] = it;
        if (d.serves) for (const k in d.serves) if (d.serves[k] > 0) addProv(k, it);
        if (d.sells) addProv(d.sells, it);
        if (d.atm) addProv('atm', it);
        if (d.bin) this.bins[it.floor].push(this.itemCX(it));
        if (d.appeal) this.decor[it.floor].push({ x: this.itemCX(it), a: d.appeal });
        if ((it.type === 'stairs' || it.type === 'escalator') && it.floor + 1 < F) {
          const e = connEndsLocal(it), ox = it.col * CELL, oy = this.floorY(it.floor);
          const c = {
            item: it, kind: it.type === 'stairs' ? 'stairs' : 'esc', lo: it.floor, hi: it.floor + 1,
            xLo: ox + e.x0, yLo: oy + e.y0, xHi: ox + e.x1, yHi: oy + e.y1, len: 1,
          };
          c.yLo = oy; c.yHi = oy - FLOOR_H;       // landings always sit exactly on the walking lines
          c.len = Math.max(1, Math.hypot(c.xHi - c.xLo, c.yHi - c.yLo));
          this.conns.push(c);
        }
      }
      this._rebuildShafts();
      this._buildNodes();
      this._reach = null;
      this.version++;
    },

    _newCar(floor) {
      return { y: this.floorY(floor), floor, state: 'idle', doors: 0, riders: [], dir: 0, timer: 0 };
    },

    // Let everybody out of a shaft that is going away or changing shape.
    _releaseShaft(sh) {
      const car = sh.car;
      const f = clamp(Math.round(-car.y / FLOOR_H), sh.lo, sh.hi);
      const riders = car.riders.splice(0);
      for (const a of riders) if (a && a.elev === sh) a.elevArrive(sh, f, true);
      const ws = sh.waiting.splice(0);
      for (const w of ws) if (w.agent && w.agent.elevWait === sh) w.agent.elevFail(sh);
    },

    _rebuildShafts() {
      const s = Game.s;
      const old = Game.shafts || [];
      const byCol = new Map();
      for (const it of s.items) {
        if (it.type !== 'elevator' || it.floor < 0 || it.floor >= s.floors) continue;
        if (!byCol.has(it.col)) byCol.set(it.col, []);
        byCol.get(it.col).push(it);
      }
      const groups = [];
      for (const [col, arr] of byCol) {
        arr.sort((a, b) => a.floor - b.floor);
        let run = [arr[0]];
        for (let i = 1; i < arr.length; i++) {
          if (arr[i].floor === run[run.length - 1].floor + 1) run.push(arr[i]);
          else if (arr[i].floor !== run[run.length - 1].floor) { groups.push({ col, items: run }); run = [arr[i]]; }
        }
        groups.push({ col, items: run });
      }
      const used = new Set();
      const shafts = [];
      for (const g of groups) {
        const lo = g.items[0].floor, hi = g.items[g.items.length - 1].floor;
        let keep = null;
        for (const o of old) {
          if (used.has(o) || o.col !== g.col || o.hi < lo || o.lo > hi) continue;
          if (!keep || (o.car.floor >= lo && o.car.floor <= hi)) keep = o;
        }
        let sh;
        if (keep) {
          used.add(keep);
          sh = keep;
          if (sh.lo !== lo || sh.hi !== hi) {
            this._releaseShaft(sh);
            const f = clamp(Math.round(-sh.car.y / FLOOR_H), lo, hi);
            sh.car.floor = f; sh.car.y = this.floorY(f); sh.car.state = 'idle'; sh.car.doors = 0; sh.car.dir = 0;
            sh.lo = lo; sh.hi = hi;
          }
          sh.items = g.items;
        } else {
          sh = { col: g.col, x: g.col * CELL, lo, hi, broken: false, car: this._newCar(lo), waiting: [], items: g.items };
        }
        sh.broken = g.items.some(it => it.broken);
        shafts.push(sh);
      }
      for (const o of old) if (!used.has(o)) this._releaseShaft(o);
      shafts.sort((a, b) => a.col - b.col || a.lo - b.lo);
      Game.shafts = shafts;
    },

    _buildNodes() {
      const s = Game.s;
      const nodes = [], byFloor = [];
      for (let f = 0; f < s.floors; f++) byFloor.push([]);
      const add = (floor, x) => {
        const n = { i: nodes.length, floor, x, edges: [] };
        nodes.push(n); byFloor[floor].push(n.i);
        return n;
      };
      for (const c of this.conns) {
        const a = add(c.lo, c.xLo), b = add(c.hi, c.xHi);
        a.edges.push({ to: b.i, kind: c.kind, conn: c, up: true });
        b.edges.push({ to: a.i, kind: c.kind, conn: c, up: false });
      }
      for (const sh of Game.shafts) {
        const ns = [];
        for (let f = sh.lo; f <= sh.hi; f++) ns.push(add(f, this.doorX(sh)));
        for (let a = 0; a < ns.length; a++) {
          for (let b = 0; b < ns.length; b++) {
            if (a !== b) ns[a].edges.push({ to: ns[b].i, kind: 'elev', shaft: sh, from: sh.lo + a, dest: sh.lo + b });
          }
        }
      }
      this.nodes = nodes;
      this.floorNodes = byFloor;
    },

    // ---------- reachability ----------
    // Floors a visitor can get to from the ground floor (broken elevators do not count).
    reachable(floor) {
      const s = Game.s;
      if (!s || floor < 0 || floor >= s.floors) return false;
      if (!this._reach) {
        const r = new Array(s.floors).fill(false);
        r[0] = true;
        let changed = true;
        while (changed) {
          changed = false;
          for (const c of this.conns) {
            if (r[c.lo] !== r[c.hi]) { r[c.lo] = r[c.hi] = true; changed = true; }
          }
          for (const sh of Game.shafts) {
            if (sh.broken) continue;
            let any = false, all = true;
            for (let f = sh.lo; f <= sh.hi; f++) { if (r[f]) any = true; else all = false; }
            if (any && !all) { for (let f = sh.lo; f <= sh.hi; f++) r[f] = true; changed = true; }
          }
        }
        this._reach = r;
      }
      return this._reach[floor];
    },
    // Call after an item's `broken` flag changes: refreshes shaft state and reachability.
    invalidate() {
      this._reach = null;
      for (const sh of Game.shafts) sh.broken = sh.items.some(it => it.broken);
    },

    // ---------- pathfinding ----------
    _edgeCost(e, opts) {
      const W = TUNE.WALK;
      if (e.kind === 'stairs') return e.conn.len / (W * ITEMS.stairs.speed) * ((opts && opts.stairsMult) || 1);
      if (e.kind === 'esc') {
        if (e.conn.item.broken) return e.conn.len / (W * BROKEN_ESC_SPEED) * ((opts && opts.stairsMult) || 1);
        return e.conn.len / (W * ITEMS.escalator.speed);
      }
      // elevator
      const sh = e.shaft, D = ITEMS.elevator;
      if (sh.broken || (opts && opts.noElev)) return Infinity;
      const span = sh.hi - sh.lo;
      const wait = 1.6 + 0.6 * span / D.speed + (sh.waiting.length / D.carCap) * (3.5 + 1.6 * span / D.speed);
      return wait + Math.abs(e.dest - e.from) / D.speed + 2.2;
    },

    // Dijkstra from a point; returns distances (seconds) to every graph node.
    _search(fromFloor, fromX, opts) {
      const nodes = this.nodes, n = nodes.length, W = TUNE.WALK;
      const dist = new Array(n).fill(Infinity), prev = new Array(n).fill(-1), via = new Array(n).fill(null);
      const done = new Array(n).fill(false);
      const start = this.floorNodes[fromFloor] || [];
      for (const i of start) dist[i] = Math.abs(nodes[i].x - fromX) / W;
      for (;;) {
        let u = -1, best = Infinity;
        for (let i = 0; i < n; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
        if (u < 0) break;
        done[u] = true;
        const nu = nodes[u];
        for (const v of this.floorNodes[nu.floor]) {
          if (done[v]) continue;
          const alt = best + Math.abs(nodes[v].x - nu.x) / W;
          if (alt < dist[v]) { dist[v] = alt; prev[v] = u; via[v] = null; }
        }
        for (const e of nu.edges) {
          if (done[e.to]) continue;
          const c = this._edgeCost(e, opts);
          if (c === Infinity) continue;
          const alt = best + c;
          if (alt < dist[e.to]) { dist[e.to] = alt; prev[e.to] = u; via[e.to] = e; }
        }
      }
      return { dist, prev, via };
    },

    // Travel-time estimator from one point to many targets (one search, reused).
    // opts: { noElev, stairsMult }
    costsFrom(fromFloor, fromX, opts) {
      const self = this;
      let r = null;
      return {
        to(floor, x) {
          const s = Game.s;
          if (!s || floor < 0 || floor >= s.floors || fromFloor < 0 || fromFloor >= s.floors) return Infinity;
          if (floor === fromFloor) return Math.abs(x - fromX) / TUNE.WALK;
          if (!r) r = self._search(fromFloor, fromX, opts);
          let best = Infinity;
          for (const i of self.floorNodes[floor]) {
            const c = r.dist[i] + Math.abs(self.nodes[i].x - x) / TUNE.WALK;
            if (c < best) best = c;
          }
          return best;
        },
      };
    },

    // Steps: { kind: 'walk', floor, x }
    //        { kind: 'stairs' | 'esc', item, from, to, x0, y0, x1, y1, len }   (world coords, in travel direction)
    //        { kind: 'elev', shaft, col, from, to, x }
    // The returned array also carries `.cost` (estimated seconds). null = unreachable.
    path(fromFloor, fromX, toFloor, toX, opts) {
      const s = Game.s;
      if (!s || !isFinite(fromX) || !isFinite(toX)) return null;
      if (!(fromFloor >= 0 && fromFloor < s.floors && toFloor >= 0 && toFloor < s.floors)) return null;
      const W = TUNE.WALK;
      if (fromFloor === toFloor) {
        const steps = [{ kind: 'walk', floor: toFloor, x: toX }];
        steps.cost = Math.abs(toX - fromX) / W;
        return steps;
      }
      const r = this._search(fromFloor, fromX, opts);
      let best = -1, bestCost = Infinity;
      for (const i of this.floorNodes[toFloor]) {
        const c = r.dist[i] + Math.abs(this.nodes[i].x - toX) / W;
        if (c < bestCost) { bestCost = c; best = i; }
      }
      if (best < 0) return null;
      const chain = [];
      for (let i = best; i >= 0; i = r.prev[i]) { chain.push(i); if (chain.length > this.nodes.length + 2) return null; }
      chain.reverse();
      const steps = [];
      const walk = (floor, x) => {
        const last = steps[steps.length - 1];
        if (last && last.kind === 'walk' && last.floor === floor) last.x = x;
        else steps.push({ kind: 'walk', floor, x });
      };
      walk(fromFloor, this.nodes[chain[0]].x);
      for (let k = 1; k < chain.length; k++) {
        const v = this.nodes[chain[k]], e = r.via[chain[k]];
        if (!e) { walk(v.floor, v.x); continue; }
        if (e.kind === 'elev') {
          steps.push({ kind: 'elev', shaft: e.shaft, col: e.shaft.col, from: e.from, to: e.dest, x: this.doorX(e.shaft) });
        } else {
          const c = e.conn;
          steps.push(e.up
            ? { kind: e.kind, item: c.item, from: c.lo, to: c.hi, x0: c.xLo, y0: c.yLo, x1: c.xHi, y1: c.yHi, len: c.len }
            : { kind: e.kind, item: c.item, from: c.hi, to: c.lo, x0: c.xHi, y0: c.yHi, x1: c.xLo, y1: c.yLo, len: c.len });
        }
      }
      walk(toFloor, toX);
      steps.cost = bestCost;
      return steps;
    },

    // ---------- elevators ----------
    // An agent standing at the door asks for a ride.
    callElevator(sh, agent, from, to) {
      for (const w of sh.waiting) if (w.agent === agent) { w.from = from; w.to = to; return; }
      sh.waiting.push({ agent, from, to, t: 0 });
    },
    // Remove an agent from any waiting list (riders are only released by the car itself).
    leaveShaft(agent) {
      const sh = agent.elevWait;
      if (!sh) return;
      for (let i = sh.waiting.length - 1; i >= 0; i--) if (sh.waiting[i].agent === agent) sh.waiting.splice(i, 1);
      agent.elevWait = null;
    },

    tickShafts(dt) {
      const list = Game.shafts;
      for (let i = 0; i < list.length; i++) this._tickShaft(list[i], dt);
    },

    _waitersAt(sh, f) {
      let n = 0;
      for (const w of sh.waiting) if (w.from === f) n++;
      return n;
    },
    // Is there any reason to go beyond floor f in direction dir?
    _callsBeyond(sh, f, dir) {
      for (const a of sh.car.riders) if ((a.elevDest - f) * dir > 0) return true;
      for (const w of sh.waiting) if ((w.from - f) * dir > 0) return true;
      return false;
    },
    _needStop(sh, f, dir) {
      const car = sh.car;
      for (const a of car.riders) if (a.elevDest === f) return true;
      let here = false, same = false;
      for (const w of sh.waiting) {
        if (w.from !== f) continue;
        here = true;
        if ((w.to - f) * dir > 0) same = true;
      }
      if (!here) return false;
      if (same && car.riders.length < ITEMS.elevator.carCap) return true;
      return !this._callsBeyond(sh, f, dir);      // turn-around pick-up
    },
    _chooseDir(sh) {
      const car = sh.car, f = car.floor;
      if (car.riders.length) {
        if (car.dir) for (const a of car.riders) if ((a.elevDest - f) * car.dir > 0) return car.dir;
        for (const a of car.riders) if (a.elevDest !== f) return a.elevDest > f ? 1 : -1;
        return 0;
      }
      let up = false, down = false, hereUp = false, hereDown = false, first = null, nearest = null;
      for (const w of sh.waiting) {
        if (w.from > f) up = true; else if (w.from < f) down = true;
        else { if (w.to > f) hereUp = true; else if (w.to < f) hereDown = true; if (!first && w.to !== f) first = w; }
        if (w.from !== f && (!nearest || Math.abs(w.from - f) < Math.abs(nearest.from - f))) nearest = w;
      }
      if (car.dir > 0) { if (hereUp || up) return 1; if (hereDown || down) return -1; return 0; }
      if (car.dir < 0) { if (hereDown || down) return -1; if (hereUp || up) return 1; return 0; }
      if (first) return first.to > f ? 1 : -1;
      if (nearest) return nearest.from > f ? 1 : -1;
      return 0;
    },
    // Doors are open at car.floor: people get off, then on. Returns true if anybody moved.
    _exchange(sh) {
      const car = sh.car, f = car.floor, cap = ITEMS.elevator.carCap;
      let moved = false;
      for (let i = car.riders.length - 1; i >= 0; i--) {
        const a = car.riders[i];
        if (sh.broken || a.elevDest === f) {
          car.riders.splice(i, 1);
          a.elevArrive(sh, f, a.elevDest !== f);
          moved = true;
        }
      }
      if (sh.broken) return moved;
      // somebody whose trip ends where it starts needs no ride
      for (let i = sh.waiting.length - 1; i >= 0; i--) {
        const w = sh.waiting[i];
        if (w.from === f && w.to === f) { sh.waiting.splice(i, 1); w.agent.elevArrive(sh, f, false); moved = true; }
      }
      car.dir = this._chooseDir(sh);
      if (!car.dir) return moved;
      for (let i = 0; i < sh.waiting.length && car.riders.length < cap; i++) {
        const w = sh.waiting[i];
        if (w.from !== f || (w.to - f) * car.dir <= 0) continue;
        sh.waiting.splice(i, 1); i--;
        const used = car.riders.map(r => r.elevSlot);
        let slot = 0;
        while (used.indexOf(slot) >= 0) slot++;
        car.riders.push(w.agent);
        w.agent.elevBoard(sh, w.to, slot);
        moved = true;
      }
      return moved;
    },
    _boardableHere(sh) {
      const car = sh.car, f = car.floor;
      if (car.riders.length >= ITEMS.elevator.carCap) return false;
      for (const w of sh.waiting) {
        if (w.from !== f) continue;
        if (!car.dir || (w.to - f) * car.dir > 0) return true;
        if (!car.riders.length && !this._callsBeyond(sh, f, car.dir)) return true;
      }
      return false;
    },

    _tickShaft(sh, dt) {
      const car = sh.car, D = ITEMS.elevator;
      let broken = false;
      for (const it of sh.items) if (it.broken) { broken = true; break; }
      if (broken !== sh.broken) { sh.broken = broken; this._reach = null; }

      // forget agents that are gone or no longer ours
      for (let i = car.riders.length - 1; i >= 0; i--) {
        const a = car.riders[i];
        if (!a || a.gone || a.elev !== sh) car.riders.splice(i, 1);
      }
      for (let i = sh.waiting.length - 1; i >= 0; i--) {
        const w = sh.waiting[i];
        if (!w.agent || w.agent.gone || w.agent.elevWait !== sh || w.from < sh.lo || w.from > sh.hi || w.to < sh.lo || w.to > sh.hi) {
          sh.waiting.splice(i, 1);
          if (w.agent && !w.agent.gone && w.agent.elevWait === sh) w.agent.elevFail(sh);
        } else w.t += dt;
      }
      if (sh.broken && sh.waiting.length) {
        const ws = sh.waiting.splice(0);
        for (const w of ws) w.agent.elevFail(sh);
      }

      switch (car.state) {
        case 'idle': {
          car.doors = approach(car.doors, 0, dt / ELEV_DOOR_MOVE);
          if (sh.broken) {
            if (car.riders.length) car.state = 'opening';   // never keep anybody locked in
            break;
          }
          if (car.riders.length) { car.dir = this._chooseDir(sh); car.state = car.dir ? 'moving' : 'opening'; break; }
          if (!sh.waiting.length) { car.dir = 0; break; }
          if (this._waitersAt(sh, car.floor)) { car.state = 'opening'; break; }
          car.dir = this._chooseDir(sh);
          if (car.dir) car.state = 'moving';
          break;
        }
        case 'moving': {
          car.doors = 0;
          const pos = -car.y / FLOOR_H;
          const dir = car.dir || 1;
          // first floor strictly ahead of where the car is now
          let f = dir > 0 ? Math.floor(pos + 1e-6) + 1 : Math.ceil(pos - 1e-6) - 1;
          let stop = null;
          if (sh.broken) stop = clamp(dir > 0 ? Math.ceil(pos - 1e-6) : Math.floor(pos + 1e-6), sh.lo, sh.hi);
          else {
            for (; f >= sh.lo && f <= sh.hi; f += dir) if (this._needStop(sh, f, dir)) { stop = f; break; }
            if (stop === null) stop = clamp(dir > 0 ? Math.ceil(pos - 1e-6) : Math.floor(pos + 1e-6), sh.lo, sh.hi);
          }
          const ty = this.floorY(stop);
          const left = Math.abs(ty - car.y);
          const v = D.speed * FLOOR_H * clamp(left / 46, 0.3, 1);
          car.y = approach(car.y, ty, v * dt);
          car.floor = clamp(Math.round(-car.y / FLOOR_H), sh.lo, sh.hi);
          if (Math.abs(car.y - ty) < 0.01) {
            car.y = ty; car.floor = stop;
            let open = sh.broken ? car.riders.length > 0 : false;
            if (!sh.broken) {
              for (const a of car.riders) if (a.elevDest === stop) { open = true; break; }
              if (!open && this._waitersAt(sh, stop)) open = true;
            }
            if (open) car.state = 'opening';
            else {
              car.dir = sh.broken ? 0 : this._chooseDir(sh);
              car.state = car.dir && !sh.broken ? 'moving' : 'idle';
            }
          }
          break;
        }
        case 'opening': {
          car.doors = approach(car.doors, 1, dt / ELEV_DOOR_MOVE);
          if (car.doors >= 1) { car.state = 'open'; car.timer = ELEV_DOOR_HOLD; }
          break;
        }
        case 'open': {
          car.doors = 1;
          if (this._exchange(sh)) car.timer = Math.max(car.timer, 0.45);
          car.timer -= dt;
          if (car.timer <= 0) car.state = 'closing';
          break;
        }
        case 'closing': {
          car.doors = approach(car.doors, 0, dt / ELEV_DOOR_MOVE);
          if (!sh.broken && car.doors > 0.25 && this._boardableHere(sh)) { car.state = 'opening'; break; }
          if (sh.broken && car.riders.length) { car.state = 'opening'; break; }
          if (car.doors <= 0) {
            if (sh.broken) { car.state = 'idle'; car.dir = 0; break; }
            car.dir = this._chooseDir(sh);
            if (!car.dir) { car.state = 'idle'; break; }
            if (this._boardableHere(sh)) { car.state = 'opening'; break; }
            car.state = 'moving';
          }
          break;
        }
        default: car.state = 'idle';
      }
      if (!isFinite(car.y)) { car.y = this.floorY(clamp(car.floor | 0, sh.lo, sh.hi)); car.state = 'idle'; }
    },
  };

  // Methods stay usable when passed around detached (e.g. as callbacks).
  for (const k of Object.keys(World)) if (typeof World[k] === 'function') World[k] = World[k].bind(World);
  return World;
})();
