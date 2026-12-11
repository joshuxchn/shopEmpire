#!/usr/bin/env node
'use strict';
// ============================================================
// simtest.js — headless test of the Topfloor simulation.
//
//   node tools/simtest.js                 full run (unit checks, maple + harbor, demo, careless play)
//   node tools/simtest.js --levels all    every campaign level
//   node tools/simtest.js --days 25       longer games
//   node tools/simtest.js --seed 7        another random stream
//   node tools/simtest.js --quick         unit checks + short games
//   node tools/simtest.js --only campaign one part only: units | campaign | demo | careless
//   node tools/simtest.js --cadence 15    a slower auto-builder (seconds between its moves)
//   node tools/simtest.js --verbose       every check and every move of the auto-builder
//
// Loads util/data/world/agents/sim into one vm context (with tiny stubs for
// Art.makeLook and ShopArt.escEnds), lets an auto-builder play like a sensible
// human and checks that the numbers stay sane. Exit code 1 on any failure.
// ============================================================
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const args = process.argv.slice(2);
const argOf = (name, dflt) => { const i = args.indexOf('--' + name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt; };
const QUICK = args.includes('--quick');
const VERBOSE = args.includes('--verbose');
const DAYS = Number(argOf('days', QUICK ? 8 : 16));
const CADENCE = Number(argOf('cadence', 1.5));      // sim seconds between two moves of the auto-builder
const SEED = Number(argOf('seed', 1));
let LEVEL_KEYS = String(argOf('levels', 'maple,harbor')).split(',');

// ------------------------------------------------------------
// environment
// ------------------------------------------------------------
function makeEnv(seed) {
  const sandbox = { console };
  const ctx = vm.createContext(sandbox);
  // deterministic random numbers + the two art stubs the simulation may call
  vm.runInContext(`
    (function () {
      let a = ${seed >>> 0} || 1;
      Math.random = function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    })();
    var localStorage_stub = { _d: {}, getItem: function (k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
      setItem: function (k, v) { this._d[k] = String(v); }, removeItem: function (k) { delete this._d[k]; } };
    var localStorage = localStorage_stub;
    var Art = { makeLook: function (kind) { return { kind: kind, tone: Math.floor(Math.random() * 6) }; } };
    var ShopArt = { escEnds: function (item) {
      var w = item.w * 36;
      return item.flip ? { x0: w - 12, y0: 0, x1: 12, y1: -120 } : { x0: 12, y0: 0, x1: w - 12, y1: -120 };
    } };
  `, ctx);
  const dir = path.join(__dirname, '..', 'js');
  for (const f of ['util.js', 'data.js', 'world.js', 'agents.js', 'sim.js']) {
    vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
  }
  const get = name => vm.runInContext(name, ctx);
  const env = { ctx, get };
  for (const n of ['Game', 'World', 'ITEMS', 'STAFF', 'ADS', 'TUNE', 'LEVELS', 'NEEDS', 'WISHES', 'EVENTS', 'CELL', 'FLOOR_H',
    'OUTSIDE', 'Visitor', 'Staff', 'Agent', 'isBusiness', 'levelByKey']) env[n] = get(n);
  return env;
}

// ------------------------------------------------------------
// tiny assertion kit
// ------------------------------------------------------------
let failures = 0, checks = 0;
function ok(cond, msg) {
  checks++;
  if (cond) { if (VERBOSE) console.log('  ok   ' + msg); }
  else { failures++; console.log('  FAIL ' + msg); }
  return !!cond;
}
function section(title) { console.log('\n== ' + title + ' =='); }

// Advance the simulation by `secs` sim seconds (speed 4, quarter-second frames).
function advance(env, secs, each) {
  const G = env.Game;
  G.setSpeed(4);
  let left = secs;
  while (left > 1e-9) {
    const real = Math.min(0.25, left / 4);
    G.tick(real);
    left -= real * 4;
    if (each) each();
  }
}

// Any NaN / out-of-range value anywhere that matters?
function sanity(env) {
  const G = env.Game, s = G.s, W = env.World;
  const bad = [];
  const num = (v, name) => { if (typeof v !== 'number' || !isFinite(v)) bad.push(name + '=' + v); };
  num(s.money, 'money'); num(s.popularity, 'popularity'); num(s.minute, 'minute'); num(s.loan, 'loan');
  if (s.popularity < 0 || s.popularity > 100) bad.push('popularity range ' + s.popularity);
  if (s.minute < 0 || s.minute >= 1440) bad.push('minute range ' + s.minute);
  const lo = -env.OUTSIDE - 120, hi = W.BW() + env.OUTSIDE + 120;
  const top = W.floorY(s.floors - 1) - 1;
  for (const a of G.visitors.concat(G.staff)) {
    num(a.x, a.kind + '.x'); num(a.y, a.kind + '.y'); num(a.mood, a.kind + '.mood'); num(a.phase, a.kind + '.phase');
    if (a.x < lo || a.x > hi) bad.push(a.kind + ' x out of range ' + a.x);
    if (a.y > 0.5 || a.y < top) bad.push(a.kind + ' y out of range ' + a.y);
    if (!(a.floor >= 0 && a.floor < s.floors)) bad.push(a.kind + ' floor ' + a.floor);
    if (a.kind === 'visitor') { num(a.cash, 'cash'); for (const k in a.needs) num(a.needs[k], 'need.' + k); }
    if (a.dir !== 1 && a.dir !== -1) bad.push(a.kind + ' dir ' + a.dir);
  }
  for (const sh of G.shafts) {
    num(sh.car.y, 'car.y'); num(sh.car.doors, 'car.doors');
    if (sh.car.doors < 0 || sh.car.doors > 1) bad.push('car.doors range');
    if (sh.car.y > W.floorY(sh.lo) + 0.5 || sh.car.y < W.floorY(sh.hi) - 0.5) bad.push('car outside its shaft');
    if (sh.car.riders.length > env.ITEMS.elevator.carCap) bad.push('car over capacity');
  }
  for (const f of G.fx) { num(f.x, 'fx.x'); num(f.y, 'fx.y'); num(f.t, 'fx.t'); }
  for (const l of G.litter) num(l.x, 'litter.x');
  for (const it of s.items) {
    if (it.inside.length > G.capOf(it)) bad.push(it.type + ' over capacity ' + it.inside.length + '/' + G.capOf(it));
  }
  return bad;
}

// ------------------------------------------------------------
// the auto-builder: plays like a sensible (not optimal) human
// ------------------------------------------------------------
function makeBot(env, opts) {
  opts = opts || {};
  const G = env.Game, W = env.World, ITEMS = env.ITEMS, STAFF = env.STAFF, ADS = env.ADS, isBusiness = env.isBusiness;
  const careless = opts.careless || {};
  const STAIR_COL = 8;                       // cols 8..11 on every floor are kept for stairs / escalators
  const log = [];
  const rnd = env.get('Math.random');        // the seeded generator inside the sim context
  let saving = 0;                            // putting money aside for something big
  let packedFor = 0;
  const note = t => { log.push('d' + G.s.day + ' ' + t); if (VERBOSE) console.log('   bot: d' + G.s.day + ' ' + t); };

  const elevCol = () => G.s.cols - 3;       // two cells kept for the elevator shaft
  const reserved = (c, forTransport) => {
    if (forTransport) return false;
    if (c >= STAIR_COL && c < STAIR_COL + 4) return true;
    if (G.s.maxFloors >= 4 && (c === elevCol() || c === elevCol() + 1)) return true;
    return false;
  };
  function freeRun(floor, w, forTransport) {
    const s = G.s;
    for (let c = 0; c + w <= s.cols; c++) {
      let good = true;
      for (let k = c; k < c + w; k++) if (W.itemAt(floor, k) || reserved(k, forTransport)) { good = false; break; }
      if (good) return c;
    }
    return -1;
  }
  function spotFor(type) {
    const s = G.s, w = ITEMS[type].w;
    for (let f = 0; f < s.floors; f++) {
      if (!W.reachable(f)) continue;
      const c = freeRun(f, w, false);
      if (c >= 0) return { f, c };
    }
    return null;
  }
  const count = () => { const n = {}; for (const it of G.s.items) n[it.type] = (n[it.type] || 0) + 1; return n; };
  const serves = key => G.s.items.some(it => { const d = ITEMS[it.type]; return (d.serves && d.serves[key] > 0) || d.sells === key; });
  const nBiz = () => G.s.items.filter(it => isBusiness(it.type)).length;
  const reserve = () => Math.max(350, G.bills().total * 1.15);
  const spare = () => G.s.money - reserve();
  const hasStaff = kind => G.s.staff.filter(r => r.kind === kind).length;
  const objective = type => G.s.objectives.find(o => o.type === type && !o.done);

  function wants() {
    const s = G.s, have = count(), list = [];
    const add = (t, p) => { if (ITEMS[t] && G.isUnlocked('item', t)) list.push({ t, p }); };
    // the basics every mall needs
    if (!have.restroom && !careless.noRestroom) add('restroom', 100);
    if (!serves('hunger')) add('pretzel', 96);
    if (!serves('thirst')) add('vending', 92);
    if (!have.toys) add('toys', 84);
    if (!have.bench) add('bench', 80);
    if (!have.bin && !careless.noBins) add('bin', 78);
    if (!have.flowers) add('flowers', 70);
    if (!serves('fun')) add('icecream', 68);
    if (!have.cafe) add('cafe', 56);
    // what visitors asked for today / yesterday
    const miss = Object.assign({}, G.missing);
    const last = s.history[s.history.length - 1];
    if (last) for (const m of last.missing) miss[m[0]] = (miss[m[0]] || 0) + m[1] * 0.6;
    for (const key in miss) {
      if (miss[key] < 4 || serves(key)) continue;
      if (key === 'bladder' && careless.noRestroom) continue;
      let best = null;
      for (const t in ITEMS) {
        const d = ITEMS[t];
        if (!((d.serves && d.serves[key] > 0) || d.sells === key) || !G.isUnlocked('item', t)) continue;
        if (!best || d.cost < ITEMS[best].cost) best = t;
      }
      if (best) add(best, 50 + Math.min(28, miss[key]));
    }
    // more variety: every kind of business once, cheaper ones first
    for (const t in ITEMS) {
      if (!isBusiness(t) || have[t]) continue;
      add(t, 40 - ITEMS[t].cost / 1000 + (objective('shops') ? 8 : 0));
    }
    // comfort per floor: restrooms, benches, bins, greenery
    const floors = s.floors;
    if (!careless.noRestroom && (have.restroom || 0) < Math.ceil(floors / 2) && nBiz() >= 4 * (have.restroom || 0) + 1) add('restroom', 58);
    if ((have.bench || 0) < floors) add('bench', 44);
    if (!careless.noBins && (have.bin || 0) < floors * 2) add('bin', 46);
    let appeal = 0;
    for (const it of s.items) appeal += ITEMS[it.type].appeal || 0;
    if (appeal < floors * 14) {
      add(appeal < floors * 8 ? 'plant' : 'fountain', 42);
      add('plant', 41);
      add('statue', 30);
    }
    if (!have.atm && nBiz() >= 5) add('atm', 48);
    // a second copy of anything people keep giving up on
    for (const it of s.items) {
      if ((it._quits || 0) >= 4 && it.level >= 2 && isBusiness(it.type) && (have[it.type] || 0) < 2) add(it.type, 45);
    }
    list.sort((a, b) => b.p - a.p);
    return list;
  }

  function tryBuild() {
    const list = wants();
    let savingUp = false;
    for (const w of list) {
      const d = ITEMS[w.t];
      if (savingUp && w.p < 60) return null;    // no impulse buys while saving for something important
      const spot = spotFor(w.t);
      if (!spot) continue;
      if (d.cost > spare()) {
        if (w.p >= 60) savingUp = true;
        continue;
      }
      const r = G.build(w.t, spot.f, spot.c, false);
      if (r.ok) { note('build ' + w.t + ' f' + spot.f + ' c' + spot.c); return true; }
    }
    return savingUp ? null : false;
  }

  function noRoomLeft() {
    const s = G.s;
    for (let f = 0; f < s.floors; f++) if (W.reachable(f) && freeRun(f, 3, false) >= 0) return false;
    return true;
  }

  function transport() {
    const s = G.s;
    if (careless.noStairs) return false;
    // every floor needs a way up to the next
    for (let f = 0; f + 1 < s.floors; f++) {
      const linked = s.items.some(it => (it.type === 'stairs' || it.type === 'escalator') && it.floor === f) ||
        G.shafts.some(sh => sh.lo <= f && sh.hi >= f + 1);
      if (linked) continue;
      if (s.money < ITEMS.stairs.cost) return false;
      const c = freeRun(f, 3, true) >= 0 && !W.itemAt(f, STAIR_COL) && !W.itemAt(f, STAIR_COL + 1) && !W.itemAt(f, STAIR_COL + 2) ? STAIR_COL : freeRun(f, 3, true);
      if (c < 0) return false;
      const r = G.build('stairs', f, c, f % 2 === 1);
      if (r.ok) { note('stairs f' + f); return true; }
      return false;
    }
    // swap busy stairs for an escalator when money is comfortable
    if (G.isUnlocked('item', 'escalator') && spare() > ITEMS.escalator.cost + 2500) {
      const st = s.items.find(it => it.type === 'stairs' && it.col === STAIR_COL && !W.itemAt(it.floor, STAIR_COL + 3));
      if (st) {
        const f = st.floor, flip = st.flip;
        G.demolish(st);
        const r = G.build('escalator', f, STAIR_COL, flip);
        if (r.ok) { note('escalator f' + f); return true; }
        G.build('stairs', f, STAIR_COL, flip);
      }
    }
    // an elevator once the mall is tall enough
    if (s.maxFloors >= 4 && s.floors >= 3 && G.isUnlocked('item', 'elevator')) {
      const missing = [];
      for (let f = 0; f < s.floors; f++) if (!s.items.some(it => it.type === 'elevator' && it.floor === f && it.col === elevCol())) missing.push(f);
      const started = missing.length < s.floors;
      const calm = !wants().some(w => w.p >= 50 && spotFor(w.t));      // the shops people ask for come first
      saving = missing.length && !started && calm ? ITEMS.elevator.cost * s.floors + 300 : 0;
      if (missing.length && (started ? spare() > ITEMS.elevator.cost : calm && spare() > saving)) {
        const f = missing[0];
        if (!W.itemAt(f, elevCol()) && !W.itemAt(f, elevCol() + 1)) {
          const r = G.build('elevator', f, elevCol(), false);
          if (r.ok) { note('elevator f' + f); return true; }
        }
      }
    }
    return false;
  }

  function grow() {
    const s = G.s;
    if (s.floors >= s.maxFloors || careless.noStairs) return false;
    const wantFloors = objective('floors');
    const full = noRoomLeft();
    if (G.visitors.length >= G.maxVisitors() - 3) packedFor++; else packedFor = Math.max(0, packedFor - 0.25);
    const packed = packedFor > 20;            // "the mall is packed" for a good while
    if (!full && !wantFloors && !packed) return false;
    const need = G.floorCost() + ITEMS.stairs.cost + 300;
    // out of room, or the floor itself is the goal: stop shopping and save for it
    if (spare() < need) { if (full || (wantFloors && !wants().some(w => w.p >= 50 && spotFor(w.t)))) saving = Math.max(saving, need); return false; }
    const r = G.addFloor();
    if (r.ok) { note('add floor -> ' + s.floors); packedFor = 0; transport(); return true; }
    return false;
  }

  function staffing() {
    const s = G.s;
    const hire = kind => { if (G.isUnlocked('staff', kind) && spare() > STAFF[kind].hire + 150) { const r = G.hire(kind); if (r.ok) { note('hire ' + kind); return true; } } return false; };
    const food = s.items.some(it => ITEMS[it.type].litter);
    if (!careless.noJanitor) {
      const need = Math.max(food ? 1 : 0, Math.ceil(G.litter.length / 18), Math.ceil(s.floors / 2));
      if (hasStaff('janitor') < Math.min(need, 5) && hire('janitor')) return true;
    }
    if (!careless.noGuard && (s.today.theft > 0 || s.totals.stolen > 40) && hasStaff('guard') < Math.ceil(s.floors / 2) && hire('guard')) return true;
    const breakables = s.items.filter(it => ITEMS[it.type].breakable).length;
    if (breakables >= 3 && !hasStaff('tech') && hire('tech')) return true;
    if (nBiz() >= 8 && !hasStaff('mascot') && spare() > 2500 && hire('mascot')) return true;
    return false;
  }

  function upgrades() {
    const s = G.s;
    if (spare() < 2200) return false;
    let best = null, bs = 0;
    for (const it of s.items) {
      if (!G.canUpgrade(it)) continue;
      const cost = G.upgradeCost(it);
      if (cost > spare() - 1200) continue;
      const busy = (it.incomeToday + (it._quits || 0) * G.priceOf(it) * 2 + it.servedToday * 2) / cost;
      if (busy > bs) { bs = busy; best = it; }
    }
    if (best && bs > 0.12) {
      const r = G.upgrade(best);
      if (r.ok) { note('upgrade ' + best.type + ' -> ' + best.level); return true; }
    }
    return false;
  }

  function marketing() {
    const s = G.s;
    if (s.ads.length || s.day < 2) return false;
    if (G.visitors.length >= G.maxVisitors() - 4 && G.isOpen()) return false;     // already full
    if (G.hour() > 15) return false;
    let best = null;
    for (const k in ADS) if (G.isUnlocked('ad', k) && spare() > ADS[k].cost * 2.2) best = k;
    if (best) { const r = G.runAd(best); if (r.ok) { note('ad ' + best); return true; } }
    return false;
  }

  function step() {
    const s = G.s;
    if (s.bankrupt) return;
    // fix things by hand when there is no technician
    for (const it of s.items) {
      if (it.broken && !hasStaff('tech') && s.money > G.repairCost(it) + 100) { G.repair(it); note('repair ' + it.type); }
    }
    // chase a thief now and then, like a player who happens to notice
    for (const v of G.thieves.slice()) if (!careless.noGuard && rnd() < 0.05) G.catchThief(v);
    if (s.money < -3000 && s.loan + 5000 <= G.loanLimit()) { G.borrow(5000); note('borrow 5000'); }
    if (s.loan > 0 && s.money > s.loan + 6000) { G.repay(s.loan); note('repay loan'); }
    const cash = objective('cash');
    if (cash && s.objectives.every(o => o.done || o.type === 'cash')) { staffing(); return; }   // nothing left to do but save
    saving = 0;
    if (transport()) return;
    if (staffing()) return;
    if (grow()) return;
    if (saving && spare() < saving) return;                 // a human would stop shopping and save up
    const built = tryBuild();
    if (built) return;
    if (built === null) return;                             // saving for a shop people keep asking for
    if (upgrades()) return;
    marketing();
  }
  return { step, log };
}

// ------------------------------------------------------------
// one full game with the bot
// ------------------------------------------------------------
function playLevel(env, levelKey, days, opts) {
  opts = opts || {};
  const G = env.Game;
  const events = { toast: 0, tip: 0, event: 0, dayEnd: 0, objective: 0, levelComplete: null, bankrupt: 0, sfx: {}, tips: {}, errors: [] };
  const rows = [];
  const off = G.on((type, data) => {
    if (type === 'sfx') events.sfx[data] = (events.sfx[data] || 0) + 1;
    else if (type === 'tip') { events.tip++; events.tips[data.key] = (events.tips[data.key] || 0) + 1; }
    else if (type === 'levelComplete') events.levelComplete = data;
    else if (type === 'dayEnd') { events.dayEnd++; rows.push(row(data)); todayEvent = ''; }
    else if (type === 'event') { events.event++; todayEvent = data.key; }
    else if (events[type] !== undefined) events[type]++;
  });
  G.newGame(levelKey);
  const bot = makeBot(env, opts);
  const bad = [];
  let maxVis = 0, maxQueue = 0, firstBad = null, litSum = 0, litN = 0, todayEvent = '';
  function row(rep) {
    const s = G.s;
    const lit = litN ? Math.round(litSum / litN) : 0;
    litSum = 0; litN = 0;
    return {
      day: rep.day, money: Math.round(s.money), pop: s.popularity.toFixed(1), vis: rep.visitors, income: rep.income,
      profit: rep.profit, mood: rep.mood, litter: lit, items: s.items.length, floors: s.floors,
      staff: s.staff.length, peak: maxVis, theft: rep.theft, event: todayEvent || '-',
      missing: rep.missing.map(m => m[0] + ':' + m[1]).join(' '),
    };
  }
  let botT = 0, saneT = 0;
  const t0 = Date.now();
  let guard = 0;
  try {
    while (G.s.day <= days && !G.s.bankrupt && guard++ < 4e6) {
      G.setSpeed(4);
      G.tick(0.25);
      botT += 1; saneT += 1;
      if (botT >= (opts.cadence || 1.5)) { botT = 0; bot.step(); }
      if (saneT >= 3) {
        saneT = 0;
        const b = sanity(env);
        if (b.length && !firstBad) firstBad = 'day ' + G.s.day + ': ' + b.slice(0, 4).join('; ');
        if (G.visitors.length > maxVis) maxVis = G.visitors.length;
        if (G.isOpen()) { litSum += G.litter.length; litN++; }
        for (const it of G.s.items) if (it.queue.length > maxQueue) maxQueue = it.queue.length;
      }
    }
  } catch (e) {
    events.errors.push(e && e.stack ? e.stack : String(e));
  }
  off();
  return { rows, events, bot, firstBad, maxVis, maxQueue, ms: Date.now() - t0, stats: Object.assign({}, G.stats), state: G.s };
}

function printRows(rows) {
  const cols = [['day', 3], ['money', 7], ['pop', 5], ['vis', 4], ['income', 6], ['profit', 6], ['mood', 4], ['litter', 6],
    ['items', 5], ['floors', 6], ['staff', 5], ['peak', 4], ['theft', 5], ['event', 8]];
  console.log('  ' + cols.map(c => c[0].padStart(c[1])).join(' ') + '  missing');
  for (const r of rows) console.log('  ' + cols.map(c => String(r[c[0]]).padStart(c[1])).join(' ') + '  ' + r.missing);
}

// ------------------------------------------------------------
// unit checks
// ------------------------------------------------------------
function unitTests() {
  const env = makeEnv(SEED);
  const G = env.Game, W = env.World, ITEMS = env.ITEMS, TUNE = env.TUNE;

  section('Game API (spec 6.6)');
  const api = ['newGame', 'startDemo', 'save', 'load', 'hasSave', 'deleteSave', 'progress', 'levelUnlocked', 'tick', 'setSpeed',
    'isOpen', 'hour', 'on', 'isUnlocked', 'priceOf', 'capOf', 'timeOf', 'upgradeCost', 'sellValue', 'repairCost', 'floorCost',
    'loanLimit', 'bills', 'objectives', 'adBoost', 'maxVisitors', 'build', 'demolish', 'upgrade', 'setPolicy', 'repair', 'addFloor',
    'hire', 'fire', 'train', 'assign', 'runAd', 'borrow', 'repay', 'cleanLitter', 'catchThief', 'rename'];
  const missingApi = api.filter(n => typeof G[n] !== 'function');
  ok(missingApi.length === 0, 'every Game function exists' + (missingApi.length ? ' (missing: ' + missingApi.join(', ') + ')' : ''));
  ok(typeof G.speed === 'number', 'Game.speed is a number');
  const wapi = ['floorY', 'cellX', 'colAt', 'floorAt', 'BW', 'itemX', 'itemCX', 'itemAt', 'canPlace', 'spotX', 'path', 'reachable', 'rebuild'];
  ok(wapi.every(n => typeof W[n] === 'function'), 'every World function exists');

  section('geometry + placement');
  G.newGame('sandbox');
  const s = G.s;
  ok(W.floorY(0) === 0 && W.floorY(2) === -240, 'floorY');
  ok(W.cellX(3) === 108 && W.colAt(109) === 3 && W.colAt(-1) === -1, 'cellX / colAt');
  ok(W.floorAt(0) === 0 && W.floorAt(-119) === 0 && W.floorAt(-120) === 1 && W.floorAt(-300) === 2, 'floorAt');
  ok(W.BW() === s.cols * 36, 'BW');
  ok(W.canPlace('cafe', 0, 0).ok, 'can place inside');
  ok(!W.canPlace('cafe', 0, -1).ok && !W.canPlace('cafe', 0, s.cols - 2).ok, 'cannot place out of bounds');
  ok(!W.canPlace('cafe', 1, 0).ok, 'cannot place on a floor that is not built');
  ok(!W.canPlace('nonsense', 0, 0).ok, 'unknown item is rejected');
  ok(!W.canPlace('stairs', 0, 0).ok, 'stairs need a floor above');
  ok(G.build('cafe', 0, 0).ok, 'build cafe');
  ok(!W.canPlace('toys', 0, 2).ok && W.canPlace('toys', 0, 3).ok, 'cells must be free');
  ok(W.itemAt(0, 2) && W.itemAt(0, 2).type === 'cafe' && W.itemAt(0, 3) === null, 'itemAt');
  const cafe = W.itemAt(0, 0);
  ok(W.itemX(cafe) === 0 && W.itemCX(cafe) === 54, 'itemX / itemCX');
  let spotsOk = true;
  for (let i = 0; i < G.capOf(cafe); i++) { const x = W.spotX(cafe, i); if (!(x > 0 && x < 108)) spotsOk = false; }
  ok(spotsOk, 'customer spots lie inside the shop');
  const money0 = s.money;
  ok(G.demolish(cafe).ok && s.money === money0 + ITEMS.cafe.cost, 'instant demolish refunds in full');
  ok(W.itemAt(0, 0) === null, 'demolished cells are free again');

  section('pathfinding');
  G.addFloor(); G.addFloor(); G.addFloor();          // 4 floors
  ok(s.floors === 4, 'floors added');
  ok(!W.reachable(1) && W.path(0, 50, 1, 50) === null, 'upper floor unreachable without connectors');
  ok(W.reachable(0) && W.path(0, 10, 0, 400).length === 1, 'same-floor path is a single walk');
  const st = G.build('stairs', 0, 5, false).item;
  ok(W.reachable(1) && !W.reachable(2), 'stairs reach exactly one floor up');
  let p = W.path(0, 600, 1, 20);
  ok(p && p.some(x => x.kind === 'stairs') && p[p.length - 1].kind === 'walk' && p[p.length - 1].floor === 1, 'path over stairs');
  const sx = p.find(x => x.kind === 'stairs');
  ok(sx.from === 0 && sx.to === 1 && sx.y0 === 0 && sx.y1 === -120 && sx.x0 === 5 * 36 + 12 && sx.x1 === 8 * 36 - 12, 'stairs step follows ShopArt.escEnds');
  p = W.path(1, 20, 0, 600);
  const sd = p && p.find(x => x.kind === 'stairs');
  ok(sd && sd.from === 1 && sd.to === 0 && sd.x0 === sx.x1 && sd.x1 === sx.x0, 'stairs work downwards too');
  const stf = G.build('stairs', 1, 5, true).item;
  ok(W.reachable(2), 'flipped stairs link floor 1 to 2');
  p = W.path(0, 0, 2, 0);
  const flights = p.filter(x => x.kind === 'stairs');
  ok(flights.length === 2 && flights[1].x0 > flights[1].x1, 'two flights, the flipped one runs right-to-left');
  // elevator shaft over floors 1..3 (not touching the ground)
  for (let f = 1; f <= 3; f++) G.build('elevator', f, 20, false);
  ok(G.shafts.length === 1 && G.shafts[0].lo === 1 && G.shafts[0].hi === 3, 'elevator sections merge into one shaft');
  ok(W.reachable(3), 'top floor reachable through the elevator');
  p = W.path(0, 0, 3, 100);
  ok(p && p.some(x => x.kind === 'stairs') && p.some(x => x.kind === 'elev' && x.to === 3), 'multi-floor path: stairs then elevator');
  ok(typeof p.cost === 'number' && p.cost > 0 && isFinite(p.cost), 'path carries a cost');
  const el2 = W.itemAt(2, 20);
  el2.broken = true; W.invalidate(); W.tickShafts(0.05);
  ok(G.shafts[0].broken && !W.reachable(3), 'a broken elevator section takes the shaft out');
  ok(W.path(0, 0, 3, 100) === null, 'no path through a broken elevator');
  ok(W.path(0, 0, 2, 100) !== null, 'stairs still work while the elevator is broken');
  el2.broken = false; W.invalidate(); W.tickShafts(0.05);
  ok(W.reachable(3) && W.path(0, 0, 3, 100) !== null, 'repaired elevator works again');
  // escalator: broken = slow but usable
  const esc = G.build('escalator', 2, 8, false).item;
  const cFast = W.costsFrom(2, 8 * 36 + 12).to(3, 12 * 36 - 12);
  esc.broken = true;
  const cSlow = W.costsFrom(2, 8 * 36 + 12).to(3, 12 * 36 - 12);
  ok(cFast < cSlow && isFinite(cSlow), 'broken escalator still passable, only slower (' + cFast.toFixed(1) + 's vs ' + cSlow.toFixed(1) + 's)');
  esc.broken = false;
  ok(W.path(0, 0, 3, 100, { noElev: true }).some(x => x.kind === 'esc'), 'noElev option routes over the escalator');
  G.demolish(stf);
  ok(W.reachable(2) && W.path(0, 0, 2, 0).some(x => x.kind === 'elev'), 'without the second flight the elevator takes over');
  G.demolish(st);
  ok(!W.reachable(1) && !W.reachable(3) && W.path(0, 0, 3, 0) === null, 'demolishing the only link from the ground cuts the upper floors off');
  ok(W.path(3, 0, 2, 0) !== null, 'cut-off floors still connect to each other');
  // splitting a shaft
  G.demolish(W.itemAt(2, 20));
  ok(G.shafts.length === 2 && G.shafts.every(sh => sh.lo === sh.hi), 'demolishing the middle section splits the shaft');

  section('elevator car');
  G.newGame('sandbox');
  G.addFloor(); G.addFloor(); G.addFloor(); G.addFloor();
  for (let f = 0; f < 5; f++) G.build('elevator', f, 10, false);
  G.build('restroom', 4, 0, false); G.build('cafe', 3, 0, false); G.build('toys', 2, 0, false);
  const sh = G.shafts[0];
  ok(sh && sh.lo === 0 && sh.hi === 4 && sh.car && sh.car.riders.length === 0, 'five-floor shaft with a car');
  // 14 people call the lift from different floors
  const Vis = env.Visitor;
  const riders = [];
  for (let i = 0; i < 14; i++) {
    const v = new Vis('adult', { side: -1, x: 380 });
    v.floor = i % 5; v.y = W.floorY(v.floor); v.x = 380 + (i % 3) * 5;
    const dest = (v.floor + 1 + (i % 4)) % 5;
    v.goTo(dest, 300);
    v.state = 'stroll';
    G.visitors.push(v);
    riders.push({ v, dest });
  }
  let over = false, strand = 0;
  for (let i = 0; i < 40 * 20; i++) {
    W.tickShafts(0.05);
    for (const r of riders) r.v.stepNav(0.05);
    if (sh.car.riders.length > ITEMS.elevator.carCap) over = true;
  }
  for (const r of riders) if (r.v.floor !== r.dest || r.v.elev || r.v.elevWait) strand++;
  ok(!over, 'car never exceeds its capacity');
  ok(strand === 0, 'all 14 riders delivered within 40 s (' + strand + ' not delivered)');
  ok(sh.car.riders.length === 0 && sh.waiting.length === 0 && sh.car.doors <= 1, 'car ends empty with nobody waiting');
  // break it with people inside
  G.visitors.length = 0;
  const trapped = [];
  for (let i = 0; i < 4; i++) {
    const v = new Vis('adult', { side: -1, x: 380 });
    v.x = 380; v.goTo(4, 300); v.state = 'stroll';
    G.visitors.push(v); trapped.push(v);
  }
  let rode = false;
  for (let i = 0; i < 200 && !rode; i++) { W.tickShafts(0.05); for (const v of trapped) v.stepNav(0.05); rode = sh.car.riders.length === 4 && sh.car.state === 'moving'; }
  ok(rode, 'four riders on their way up');
  W.itemAt(2, 10).broken = true;
  for (let i = 0; i < 100; i++) { W.tickShafts(0.05); for (const v of trapped) v.stepNav(0.05); }
  ok(sh.car.riders.length === 0 && trapped.every(v => !v.elev && Math.abs(v.y - W.floorY(v.floor)) < 0.01), 'a breakdown lets riders out at the next floor');
  // demolish a section with people inside
  W.itemAt(2, 10).broken = false; W.invalidate();
  for (const v of trapped) { v.floor = 0; v.y = 0; v.x = 380; v.navFail = false; v.goTo(4, 300); }
  rode = false;
  for (let i = 0; i < 300 && !rode; i++) { W.tickShafts(0.05); for (const v of trapped) v.stepNav(0.05); rode = sh.car.riders.length === 4 && sh.car.state === 'moving'; }
  ok(rode, 'riders back in the car');
  G.demolish(W.itemAt(3, 10));
  ok(trapped.every(v => !v.elev && !v.gone && v.floor >= 0 && v.floor < 5 && Math.abs(v.y - W.floorY(v.floor)) < 0.01),
    'demolishing a section mid-ride releases everybody onto a floor');
  ok(G.shafts.every(x => x.car.riders.length === 0), 'no riders left in any car');
  G.visitors.length = 0;

  section('economy numbers');
  G.newGame('maple');
  const toys = G.build('toys', 0, 0, false).item;
  ok(G.priceOf(toys) === Math.round(13 * TUNE.SPEND_MULT) && G.capOf(toys) === 4 && Math.abs(G.timeOf(toys) - 7) < 1e-9, 'level 1 price / cap / time');
  ok(G.upgradeCost(toys) === Math.round(1500 * 0.75), 'upgrade cost');
  G.s.money += 5000;
  ok(G.upgrade(toys).ok && toys.level === 2, 'upgrade');
  ok(G.priceOf(toys) === Math.round(13 * TUNE.SPEND_MULT * 1.25) && G.capOf(toys) === Math.round(4 * 1.4) && Math.abs(G.timeOf(toys) - 6.3) < 1e-9, 'level 2 price / cap / time');
  G.setPolicy(toys, -1); const cheap = G.priceOf(toys);
  G.setPolicy(toys, 1); const dear = G.priceOf(toys);
  G.setPolicy(toys, 0);
  ok(cheap === Math.round(13 * TUNE.SPEND_MULT * 1.25 * 0.8) && dear === Math.round(13 * TUNE.SPEND_MULT * 1.25 * 1.25), 'price policy');
  ok(!G.build('gadgets', 0, 5, false).ok, 'locked items cannot be built');
  ok(G.isUnlocked('item', 'toys') && !G.isUnlocked('item', 'jewel') && G.isUnlocked('staff', 'janitor') && !G.isUnlocked('ad', 'tv'), 'unlock rules');
  const plant = G.build('plant', 0, 5, false).item;
  ok(!G.upgrade(plant).ok && G.upgradeCost(plant) === 0, 'decor cannot be upgraded');
  const b0 = G.bills();
  ok(b0.total === b0.upkeep + b0.salaries + b0.building + b0.interest && b0.building === Math.round(22 * 1.2), 'bills add up');
  ok(G.floorCost() === 2200, 'second floor costs 2200 on a 22-wide lot');
  ok(G.loanLimit() === 10000, 'loan limit on level 1');
  ok(G.borrow(5000).ok && G.s.loan === 5000 && !G.borrow(10000).ok, 'borrowing respects the limit');
  ok(G.bills().interest === 100, 'loan interest');
  ok(G.repay(5000).ok && G.s.loan === 0, 'repaying');
  const h = G.hire('janitor');
  ok(h.ok && G.staff.length === 1 && G.s.staff.length === 1, 'hire');
  ok(G.train(h.staff.id).ok && G.staff[0].level === 2 && G.bills().salaries === Math.round(70 * 1.2), 'training raises level and salary');
  ok(!G.assign(h.staff.id, 3).ok && G.assign(h.staff.id, 0).ok && G.staff[0].assign === 0 && G.assign(h.staff.id, null).ok, 'assign');
  ok(G.fire(h.staff.id).ok && G.staff.length === 0, 'fire');
  ok(G.runAd('flyers').ok && !G.runAd('flyers').ok && Math.abs(G.adBoost() - 0.2) < 1e-9, 'ads');
  ok(G.rename('  Test   Mall ').ok && G.s.mallName === 'Test Mall', 'rename');
  ok(G.maxVisitors() === Math.floor(TUNE.MAX_VIS_BASE + 22 * TUNE.MAX_VIS_PER_CELL), 'visitor cap');
  const objs = G.objectives();
  ok(objs.length === 3 && objs.every(o => typeof o.text === 'string' && typeof o.valueText === 'string' && o.progress >= 0 && o.progress <= 1 && o.done === false), 'objectives()');
  ok(G.levelUnlocked('maple') && !G.levelUnlocked('harbor') && G.levelUnlocked('sandbox'), 'level unlock chain');

  section('game flow: events, objectives, bankruptcy');
  {
    const e = makeEnv(SEED + 31), g = e.Game;
    ok(g.bills().total === 0 && g.objectives().length === 0 && g.isOpen() === false && g.maxVisitors() === 0 && g.hour() === 0, 'queries are safe before any game exists');
    g.tick(0.1);
    const seen = [];
    g.on((type, data) => { seen.push([type, data]); });
    g.newGame('maple');
    ok(g.s.day === 1 && g.s.minute === 510 && !g.isOpen() && g.s.money === 9000 && g.s.floors === 1 && g.s.cols === 22, 'a new game starts at 08:30 on day 1, closed');
    advance(e, 12);
    ok(g.isOpen() && seen.some(x => x[0] === 'sfx' && x[1] === 'open'), 'the mall opens at 09:00');
    // the three objectives latch one by one and complete the level
    for (const [t, c] of [['pretzel', 0], ['pretzel', 2], ['pretzel', 4], ['vending', 6], ['vending', 7], ['vending', 8]]) g.build(t, 0, c, false);
    ok(g.s.objectives[0].done && seen.some(x => x[0] === 'objective'), 'the "businesses" objective latches and is announced');
    g.s.popularity = 31; g.s.today.income = 2600;
    advance(e, 1);
    const lc = seen.find(x => x[0] === 'levelComplete');
    ok(g.s.completed && lc && lc[1].stars === 3 && lc[1].day === 1, 'all objectives done -> levelComplete with stars');
    ok(g.progress().maple && g.progress().maple.stars === 3 && g.levelUnlocked('harbor') && !g.levelUnlocked('mesa'), 'progress is stored and unlocks the next level');
    ok(seen.filter(x => x[0] === 'levelComplete').length === 1, 'the level completes only once');
    // day end
    seen.length = 0;
    const d0 = g.s.day;
    while (g.s.day === d0) advance(e, 5);
    const rep = seen.find(x => x[0] === 'dayEnd');
    ok(rep && rep[1].day === d0 && rep[1].expenses === rep[1].upkeep + rep[1].salaries + rep[1].building + rep[1].interest &&
      Array.isArray(rep[1].missing) && rep[1].profit === rep[1].income - rep[1].expenses - rep[1].theft, 'dayEnd carries a consistent report');
    ok(g.s.history.length === 1 && g.s.today.income === 0 && g.s.items.every(it => it.incomeToday === 0), 'daily counters reset at midnight');
    ok(g.hasSave('maple'), 'autosave at midnight');
    // an event is announced in the morning
    g.s.event = { key: 'critic' }; g.s.eventShown = false; g.s.criticDone = false;
    seen.length = 0;
    while (g.s.minute < 13 * 60) advance(e, 5);
    ok(seen.some(x => x[0] === 'event' && x[1].key === 'critic' && x[1].title), 'the day\'s event is announced');
    ok(g.visitors.some(v => v.vip) || seen.some(x => x[0] === 'toast' && /critic/i.test(x[1].text)), 'the critic shows up around noon');
    let verdict = null;
    for (let i = 0; i < 120 && !verdict; i++) { advance(e, 2); verdict = seen.find(x => x[0] === 'toast' && /The critic (loved|shrugged|was not|found)/.test(x[1].text)); }
    ok(!!verdict, 'the critic delivers a verdict (' + (verdict ? verdict[1].text.slice(0, 40) + '...' : 'none') + ')');
    // tips: each key at most once per game day
    const tipKeys = {};
    let dup = false;
    g.on((type, d) => { if (type === 'tip') { const k = d.key + '@' + g.s.day; if (tipKeys[k]) dup = true; tipKeys[k] = 1; } });
    g.s.money = -500;
    for (let i = 0; i < 60; i++) advance(e, 5);
    ok(Object.keys(tipKeys).some(k => k.startsWith('money@')) && !dup, 'advisor tips fire, each key at most once per game day');
    // bankruptcy
    g.s.money = -20000;
    seen.length = 0;
    const d1 = g.s.day;
    for (let i = 0; i < 400 && g.s.day === d1 && !g.s.bankrupt; i++) advance(e, 5);
    ok(g.s.bankrupt && seen.some(x => x[0] === 'bankrupt') && seen.some(x => x[0] === 'sfx' && x[1] === 'lose'), 'deep in the red at midnight -> bankrupt');
    const m = g.s.minute;
    g.tick(0.2);
    ok(g.s.minute === m && !g.hasSave('maple'), 'a bankrupt game stops and its save is removed');
    // sandbox: everything unlocked, no objectives
    g.newGame('sandbox');
    ok(g.s.sandbox && g.isUnlocked('item', 'cinema') && g.isUnlocked('staff', 'mascot') && g.isUnlocked('ad', 'tv') && g.objectives().length === 0, 'free build: everything unlocked, no objectives');
    ok(g.build('cinema', 0, 0, false).ok && g.build('jewel', 0, 8, false).ok, 'free build: late-game items can be placed at once');
    const it = g.s.items[0];
    advance(e, 14);
    ok(g.sellValue(it) === Math.round(e.ITEMS.cinema.cost * 0.5), 'after a while demolishing refunds half');
  }

  section('save -> load round trip');
  const env2 = makeEnv(SEED + 5);
  const G2 = env2.Game;
  const res = playLevel(env2, 'maple', 3, {});
  ok(res.events.errors.length === 0, 'three days without exceptions');
  G2.s.items[0].broken = true;
  ok(G2.save() && G2.hasSave('maple'), 'save() reports success');
  const snap = JSON.stringify(G2._serialize());
  const litter1 = JSON.stringify(G2.litter.map(l => [l.id, l.floor, Math.round(l.x * 10) / 10, l.kind]));
  const nStaff = G2.staff.length, nItems = G2.s.items.length;
  G2.newGame('harbor');
  ok(G2.load('maple'), 'load() reports success');
  ok(JSON.stringify(G2._serialize()) === snap, 'state is JSON-identical after load');
  ok(JSON.stringify(G2.litter.map(l => [l.id, l.floor, l.x, l.kind])) === litter1, 'litter survives');
  ok(G2.staff.length === nStaff && G2.s.items.length === nItems && G2.visitors.length === 0, 'staff rebuilt, visitors re-spawn later');
  ok(G2.s.items.every(it => Array.isArray(it.inside) && Array.isArray(it.queue)), 'runtime fields restored');
  const before = G2.s.items.map(i => i.id).concat(G2.s.staff.map(r => r.id));
  G2.s.money += 1000;
  const fresh = G2.hire('janitor');
  ok(fresh.ok && before.indexOf(fresh.staff.id) < 0, 'new ids do not collide after load');
  G2.fire(fresh.staff.id);
  advance(env2, 400);
  ok(G2.visitors.length > 0 || G2.s.today.visitors > 0 || !G2.isOpen(), 'the loaded game keeps running');
  ok(sanity(env2).length === 0, 'loaded game is sane');
  ok(!G2.load('nope') && !G2.hasSave('mesa'), 'loading a missing save fails cleanly');
  // a damaged save must not break the game
  G2.save();
  const store = env2.get('localStorage_stub');
  const raw = JSON.parse(store.getItem('topfloor.save.maple'));
  raw.s.items.push({ id: 99999, type: 'cafe', floor: 7, col: 0, w: 3, level: 1 });           // on a floor that does not exist
  raw.s.items.push({ id: 99998, type: 'nonsense', floor: 0, col: 0, w: 1, level: 1 });      // unknown type
  raw.s.items.push(Object.assign({}, raw.s.items[0], { id: 99997 }));                       // on top of another item
  raw.s.money = 'lots'; raw.s.staff.push({ id: 99996, kind: 'wizard' });
  store.setItem('topfloor.save.maple', JSON.stringify(raw));
  const nBefore = G2.s.items.length;
  ok(G2.load('maple') && G2.s.items.length === nBefore && isFinite(G2.s.money) && G2.s.staff.every(r => r.kind !== 'wizard'), 'a damaged save loads with the nonsense dropped');
  advance(env2, 30);
  ok(sanity(env2).length === 0, 'and the game runs on');
  store.setItem('topfloor.save.maple', '{not json');
  ok(!G2.load('maple') && G2.s && sanity(env2).length === 0, 'unreadable saves are refused without harming the running game');
  G2.deleteSave('maple');
  ok(!G2.hasSave('maple'), 'deleteSave');

  section('robustness: build / demolish / break under load');
  const env3 = makeEnv(SEED + 11);
  const G3 = env3.Game, W3 = env3.World;
  G3.newGame('sandbox');
  G3.s.popularity = 70;
  for (let i = 0; i < 4; i++) G3.addFloor();
  const lay = [['restroom', 0, 0], ['burger', 0, 2], ['toys', 0, 6], ['stairs', 0, 9], ['escalator', 0, 12], ['elevator', 0, 30], ['cafe', 0, 16], ['clothes', 0, 19],
    ['books', 1, 0], ['arcade', 1, 3], ['stairs', 1, 9], ['elevator', 1, 30], ['music', 1, 16], ['bench', 1, 20], ['escalator', 1, 22],
    ['shoes', 2, 0], ['noodle', 2, 3], ['elevator', 2, 30], ['juice', 2, 16], ['restroom', 2, 20], ['stairs', 2, 9],
    ['gadgets', 3, 0], ['cinema', 3, 4], ['elevator', 3, 30], ['salon', 3, 14], ['atm', 3, 18],
    ['jewel', 4, 0], ['karaoke', 4, 4], ['elevator', 4, 30], ['bistro', 4, 12], ['vending', 4, 19]];
  for (const e of lay) { const r = G3.build(e[0], e[1], e[2], false); if (!r.ok) ok(false, 'layout ' + e[0] + ': ' + r.reason); }
  for (const k of ['janitor', 'guard', 'tech', 'mascot']) G3.hire(k);
  G3.s.minute = 11 * 60;
  let errs = 0, firstErr = '', chaosBad = '';
  const rnd = env3.get('Math.random');
  try {
    for (let round = 0; round < 260; round++) {
      advance(env3, 2.5);
      const items = G3.s.items;
      const r = rnd();
      if (r < 0.22 && items.length) {
        const it = items[Math.floor(rnd() * items.length)];
        G3.demolish(it);
      } else if (r < 0.5) {
        const types = Object.keys(env3.ITEMS);
        const t = types[Math.floor(rnd() * types.length)];
        const f = Math.floor(rnd() * G3.s.floors), c = Math.floor(rnd() * G3.s.cols);
        G3.build(t, f, c, rnd() < 0.5);
      } else if (r < 0.62 && items.length) {
        const it = items[Math.floor(rnd() * items.length)];
        if (env3.ITEMS[it.type].breakable) G3._breakItem(it);
      } else if (r < 0.7 && items.length) {
        G3.upgrade(items[Math.floor(rnd() * items.length)]);
      } else if (r < 0.74) G3.addFloor();
      else if (r < 0.8 && G3.s.staff.length) G3.assign(G3.s.staff[Math.floor(rnd() * G3.s.staff.length)].id, rnd() < 0.5 ? null : Math.floor(rnd() * G3.s.floors));
      else if (r < 0.84 && G3.s.staff.length > 2) G3.fire(G3.s.staff[0].id);
      else if (r < 0.9) G3.hire(['janitor', 'guard', 'tech', 'mascot'][Math.floor(rnd() * 4)]);
      if (G3.s.minute > 20 * 60) G3.s.minute = 10 * 60;      // keep it daytime
      G3.s.money = 500000;
      const b = sanity(env3);
      if (b.length && !chaosBad) chaosBad = 'round ' + round + ': ' + b.slice(0, 3).join('; ');
    }
  } catch (e) { errs++; firstErr = e && e.stack ? e.stack : String(e); }
  ok(errs === 0, 'no exception while the mall is rebuilt at random under 100+ visitors' + (firstErr ? '\n' + firstErr : ''));
  ok(!chaosBad, 'state stays sane during the chaos' + (chaosBad ? ' (' + chaosBad + ')' : ''));
  // afterwards: close up and make sure everybody gets out
  for (const it of G3.s.items.slice()) if (it.type === 'stairs' || it.type === 'escalator' || it.type === 'elevator') G3.demolish(it);
  G3.s.minute = 22 * 60 + 1;
  G3._onClose();
  let left = 0;
  for (let i = 0; i < 240 && G3.visitors.length; i++) { advance(env3, 1); left = G3.visitors.length; }
  ok(G3.visitors.length === 0, 'with every connector gone and the mall closed, all visitors still leave (' + left + ' left)');
  ok(G3.s.items.every(it => it.inside.length === 0 && it.queue.length === 0), 'no ghosts left inside shops');
  ok(G3.shafts.every(x => x.car.riders.length === 0 && x.waiting.length === 0), 'no ghosts left in elevators');
  console.log('  chaos stats: ' + JSON.stringify(G3.stats));

  section('shops, queues and staff at work');
  {
    const e = makeEnv(SEED + 41), g = e.Game, w = e.World;
    g.newGame('sandbox');
    g.addFloor();
    const vend = g.build('vending', 0, 10, false).item, cafe = g.build('cafe', 0, 14, false).item;
    const rest = g.build('restroom', 0, 2, false).item;
    g.build('stairs', 0, 5, false);
    g.s.minute = 10 * 60;
    // a thirsty crowd at one vending machine
    const crowd = [];
    for (let i = 0; i < 9; i++) {
      const v = new e.Visitor('adult', { side: -1, x: 300 + i * 6 });
      v.needs.thirst = 95; v.needs.hunger = 0; v.needs.fun = 0; v.needs.bladder = 0; v.needs.energy = 0; v.wishes = [];
      v.avoid[cafe.id] = 1e9;                      // only the machine will do
      v.state = 'think'; v.timer = 0.01; v.route = null;
      g.visitors.push(v); crowd.push(v);
    }
    let maxQ = 0, over = false, spread = true, order = [];
    for (let i = 0; i < 300; i++) {
      advance(e, 0.2);
      if (vend.queue.length > maxQ) maxQ = vend.queue.length;
      if (vend.inside.length > g.capOf(vend)) over = true;
      if (vend.queue.length >= 4 && i > 60) {
        const xs = vend.queue.map((v, k) => w.queueX(vend, k));
        for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k] - xs[k - 1]) < 8) spread = false;
      }
      for (const v of vend.inside) if (order.indexOf(v) < 0) order.push(v);
    }
    ok(maxQ >= 4 && !over, 'a queue forms at a busy machine and capacity is respected (longest line ' + maxQ + ')');
    ok(spread, 'people in line stand apart');
    ok(vend.servedTotal >= 4 && vend.incomeTotal === vend.servedTotal * g.priceOf(vend), 'customers are served one by one and pay (' + vend.servedTotal + ' served)');
    ok(crowd.every(v => v.done > 0 || v.avoid[vend.id] > 0 || v.gone || v.state === 'leave'), 'everybody was served or walked away from the long line');
    // poses inside shops
    const sitter = new e.Visitor('adult', { side: -1, x: 520 });
    sitter.needs.thirst = 95; sitter.needs.bladder = 0; sitter.wishes = []; sitter.avoid[vend.id] = 1e9; sitter.state = 'think'; sitter.timer = 0.01; sitter.route = null;
    g.visitors.push(sitter);
    let sat = false, deep = false;
    for (let i = 0; i < 150 && !sat; i++) { advance(e, 0.2); if (sitter.state === 'serve' && sitter.target === cafe) { sat = sitter.sit && sitter.action === 'drink'; deep = sitter.depth === 1; } }
    ok(sat && deep, 'a café customer sits, drinks and is drawn inside the shop');
    for (let i = 0; i < 100 && sitter.state === 'serve'; i++) advance(e, 0.2);
    ok(!sitter.sit && sitter.depth === 0 && !sitter.action && sitter.needs.thirst < 20 && sitter.needs.bladder > 20, 'afterwards they are back in the corridor, thirst gone, bladder fuller');
    const goer = new e.Visitor('adult', { side: -1, x: 200 });
    goer.needs.bladder = 96; goer.needs.thirst = 0; goer.needs.hunger = 0; goer.needs.fun = 0; goer.wishes = []; goer.state = 'think'; goer.timer = 0.01; goer.route = null;
    g.visitors.push(goer);
    let hid = false;
    for (let i = 0; i < 150 && !hid; i++) { advance(e, 0.2); hid = goer.hidden && goer.target === rest; }
    ok(hid, 'restroom users go out of sight');
    for (let i = 0; i < 100 && goer.hidden; i++) advance(e, 0.2);
    ok(!goer.hidden && goer.needs.bladder < 20, 'and come back relieved');
    // janitor
    for (let i = 0; i < 24; i++) g.dropLitter(i % 2, 60 + i * 28);
    const n0 = g.litter.length;
    const jan = g.hire('janitor').staff;
    g.assign(jan.id, 1);
    advance(e, 90);
    const left0 = g.litter.filter(l => l.floor === 0).length, left1 = g.litter.filter(l => l.floor === 1).length;
    ok(n0 >= 24 && left1 <= 1 && left0 >= 8, 'a janitor assigned to floor 2 cleans only that floor (' + left1 + ' left there, ' + left0 + ' downstairs)');
    ok(g.staff[0].floor === 1 && g.staff[0].assign === 1 && typeof g.staff[0].task === 'string', 'and stays on it');
    g.assign(jan.id, null);
    advance(e, 120);
    ok(g.litter.length <= 4, 'unassigned, the janitor cleans the whole mall (' + g.litter.length + ' left)');
    ok(g.cleanLitter(-5).ok === false, 'cleaning litter that is not there fails quietly');
    g.dropLitter(0, 400);
    ok(g.cleanLitter(g.litter[g.litter.length - 1].id).ok, 'the player can pick litter up by hand');
    // technician
    g._breakItem(vend);
    ok(vend.broken && vend.inside.length === 0 && vend.queue.length === 0, 'a breakdown empties the machine');
    const cost = g.repairCost(vend);
    ok(cost === Math.round(300 * 0.15), 'repair cost');
    g.hire('tech');
    let fixedAt = -1;
    for (let i = 0; i < 300 && fixedAt < 0; i++) { advance(e, 0.2); if (!vend.broken) fixedAt = i * 0.2; }
    ok(fixedAt > 6, 'the technician walks over and repairs it (' + fixedAt.toFixed(0) + ' s)');
    g._breakItem(vend);
    const m0 = g.s.money;
    ok(g.repair(vend).ok && !vend.broken && g.s.money === m0 - cost && !g.repair(vend).ok, 'paying for an instant repair');
    ok(sanity(e).length === 0, 'state is sane afterwards');
    // floaters: world positions, real-time ageing (also while paused)
    g.setSpeed(0);
    g.fx.length = 0;
    const up = g.upgrade(cafe);
    const kinds = g.fx.map(f => f.kind).join(',');
    ok(up.ok && g.fx.length >= 2 && g.fx.every(f => isFinite(f.x) && isFinite(f.y) && f.t === 0 && f.life > 0 && typeof f.text === 'string' && typeof f.color === 'string'),
      'actions push fx with world positions (' + kinds + ')');
    const y0 = g.fx[0].y, min0 = g.s.minute;
    for (let i = 0; i < 10; i++) g.tick(0.05);
    ok(g.s.minute === min0 && g.fx.length && g.fx[0].t > 0.4 && g.fx[0].y <= y0, 'paused: the clock stands still but floaters keep ageing');
    for (let i = 0; i < 60; i++) g.tick(0.05);
    ok(g.fx.length === 0, 'floaters disappear when their life is over');
  }

  section('thieves and guards');
  const env4 = makeEnv(SEED + 3);
  const G4 = env4.Game;
  G4.newGame('sandbox');
  G4.build('gadgets', 0, 4, false); G4.build('jewel', 0, 20, false); G4.build('clothes', 0, 10, false);
  G4.s.minute = 12 * 60;
  const mk = () => { const v = new env4.Visitor('adult', { thief: true, side: -1, x: -60 }); G4.visitors.push(v); return v; };
  const t1 = mk();
  advance(env4, 60);
  ok(G4.stats.thefts === 1 && G4.s.today.theft > 0 && G4.s.totals.stolen === G4.s.today.theft, 'an unguarded store gets robbed (' + G4.s.today.theft + ' lost)');
  ok(t1.gone, 'the thief escaped and left the map');
  const t2 = mk();
  let fled = false;
  for (let i = 0; i < 600 && !fled; i++) { advance(env4, 0.1); fled = t2.fleeing; }
  const mBefore = G4.s.money;
  ok(fled && G4.catchThief(t2).ok, 'clicking a fleeing thief catches them');
  ok(G4.s.money === mBefore + t2.loot + 50 || G4.s.money > mBefore, 'loot returned plus reward');
  ok(!G4.catchThief(t2).ok, 'cannot catch the same thief twice');
  advance(env4, 60);
  ok(t2.gone, 'a caught thief is walked out');
  for (let i = 0; i < 6; i++) G4.hire('guard');
  advance(env4, 15);
  const theftsBefore = G4.stats.thefts;
  for (let i = 0; i < 8; i++) mk();
  advance(env4, 110);
  const stolen = G4.stats.thefts - theftsBefore;
  ok(G4.stats.deterred + G4.s.totals.caught - 1 > 0, 'guards deter or catch thieves (' + G4.stats.deterred + ' deterred, ' + (G4.s.totals.caught - 1) + ' caught by guards, ' + stolen + ' thefts)');
  ok(G4.visitors.filter(v => v.thief).length === 0, 'every thief is gone in the end');
}

// ------------------------------------------------------------
// long games
// ------------------------------------------------------------
function campaign() {
  const results = {};
  if (LEVEL_KEYS.length === 1 && LEVEL_KEYS[0] === 'all') LEVEL_KEYS = ['maple', 'harbor', 'mesa', 'frost', 'neon'];
  for (const key of LEVEL_KEYS) {
    const env = makeEnv(SEED + key.length);
    const def = env.levelByKey(key);
    if (!def) { ok(false, 'unknown level ' + key); continue; }
    const days = Math.max(DAYS, key === 'maple' || QUICK ? DAYS : Math.round(def.par * 1.3));
    section(def.name + ' (' + key + '), ' + days + ' days with the auto-builder');
    const r = playLevel(env, key, days, { cadence: CADENCE });
    results[key] = r;
    printRows(r.rows);
    const s = r.state, st = r.stats, G = env.Game;
    console.log('  stats ' + JSON.stringify(st));
    if (st.left) console.log('  per visitor: stay ' + (st.staySum / st.left).toFixed(0) + ' s, spend $' + (st.spendSum / st.left).toFixed(1) + ', ' + (st.doneSum / st.left).toFixed(1) + ' services, ' +
      (100 * st.zeroSpend / st.left).toFixed(0) + '% spent nothing; why they left: ' + JSON.stringify(st.why));
    const byType = {};
    for (const it of s.items) { const b = byType[it.type] || (byType[it.type] = { n: 0, served: 0, income: 0, lvl: 0 }); b.n++; b.served += it.servedTotal; b.income += it.incomeTotal; b.lvl = Math.max(b.lvl, it.level); }
    console.log('  items: ' + Object.keys(byType).filter(t => byType[t].served).sort((a, b) => byType[b].income - byType[a].income)
      .map(t => t + (byType[t].n > 1 ? 'x' + byType[t].n : '') + ' L' + byType[t].lvl + ' ' + byType[t].served + '/$' + byType[t].income).join(', '));
    const perFloor = [];
    for (let f = 0; f < s.floors; f++) perFloor.push({ n: 0, served: 0, income: 0 });
    for (const it of s.items) { const b = perFloor[it.floor]; if (env.isBusiness(it.type)) b.n++; b.served += it.servedTotal; b.income += it.incomeTotal; }
    console.log('  floors: ' + perFloor.map((b, f) => 'F' + f + ' ' + b.n + ' shops ' + b.served + '/$' + b.income).join(' | '));
    console.log('  events: toasts ' + r.events.toast + ', tips ' + JSON.stringify(r.events.tips) + ', day events ' + r.events.event +
      ', sfx ' + JSON.stringify(r.events.sfx));
    console.log('  completed: ' + (s.completed ? 'day ' + (r.events.levelComplete && r.events.levelComplete.day) + ', ' + s.stars + ' star(s)' : 'no') +
      '   objectives: ' + G.objectives().map(o => o.text + ' [' + o.valueText + (o.done ? ' done' : '') + ']').join('; '));
    console.log('  peak visitors ' + r.maxVis + '/' + G.maxVisitors() + ', longest queue ' + r.maxQueue + ', ' + r.ms + ' ms');
    ok(r.events.errors.length === 0, 'no exceptions' + (r.events.errors[0] ? '\n' + r.events.errors[0] : ''));
    ok(!r.firstBad, 'no NaN / out-of-range values' + (r.firstBad ? ' (' + r.firstBad + ')' : ''));
    ok(st.nan === 0, 'no agent ever needed a NaN rescue');
    ok(r.rows.length >= days, 'all ' + days + ' days were played (' + r.rows.length + ')');
    ok(!s.bankrupt, 'the bot did not go bankrupt');
    ok(st.served > st.left * 1.5, 'visitors get served (' + st.served + ' services for ' + st.left + ' visitors)');
    ok(st.zeroSpend < st.left * 0.2, 'few visitors leave without buying anything (' + (100 * st.zeroSpend / st.left).toFixed(0) + '%)');
    const first = r.rows[0], last = r.rows[r.rows.length - 1];
    ok(Number(last.pop) > Number(first.pop) + 10, 'popularity rises (' + first.pop + ' -> ' + last.pop + ')');
    ok(last.income > first.income * 1.5, 'daily income grows (' + first.income + ' -> ' + last.income + ')');
    ok(last.mood >= 55, 'visitors leave reasonably happy (mood ' + last.mood + ')');
    ok(st.emergency <= st.left * 0.01 + 2, 'hardly anybody needed the fire exit (' + st.emergency + ')');
    ok(st.watchdog <= st.left * 0.02 + 3, 'the watchdog rarely fires (' + st.watchdog + ')');
    ok(r.events.dayEnd === r.rows.length && r.events.sfx.coin > 0 && r.events.sfx.build > 0 && r.events.sfx.day > 0, 'events and sounds are emitted');
    if (key === 'maple') {
      const day = r.events.levelComplete ? r.events.levelComplete.day : 99;
      ok(s.completed, 'level 1 objectives are reachable with sensible play');
      ok(day >= 4 && day <= 11, 'level 1 takes roughly 6-10 days, never under 4 (took ' + day + ')');
      ok(first.money > 0 && first.money < 9000, 'money is tight but positive after day 1 (' + first.money + ')');
      ok(st.stairRides > 0, 'stairs carry people (' + st.stairRides + ')');
    }
    if (key === 'harbor') {
      ok(s.floors >= 3, 'the bot built upwards (' + s.floors + ' floors)');
      ok(st.stairRides + st.escRides > 50, 'stairs / escalators carry people (' + st.stairRides + ' + ' + st.escRides + ')');
      if (days >= 14) {
        ok(st.escRides > 0, 'escalators move people (' + st.escRides + ')');
        ok(st.elevRides > 0, 'elevators move people (' + st.elevRides + ')');
        ok(s.completed, 'harbor objectives reached (' + (s.completed ? 'day ' + r.events.levelComplete.day : 'not yet') + ')');
      }
    }
  }
  return results;
}

function demoRun() {
  section('demo mall, 3 days');
  const env = makeEnv(SEED + 2);
  const G = env.Game;
  let emitted = 0;
  G.on(type => { if (type !== 'change') emitted++; });
  const t0 = Date.now();
  G.startDemo();
  const ms = Date.now() - t0;
  const s = G.s;
  const kinds = {};
  for (const it of s.items) kinds[it.type] = 1;
  ok(s.demo === true && s.floors === 3 && Object.keys(kinds).length >= 12, 'prebuilt: 3 floors, ' + Object.keys(kinds).length + ' kinds of item, ' + s.items.length + ' items');
  ok(kinds.stairs && kinds.escalator && kinds.elevator && G.staff.length >= 4, 'stairs, escalator, elevator and staff present');
  ok(G.visitors.length >= 20, 'busy from the first frame (' + G.visitors.length + ' visitors, warm-up ' + ms + ' ms)');
  ok(Math.abs(s.popularity - 60) < 6 && s.minute >= 10 * 60 && s.minute <= 12 * 60, 'popularity ~60, late morning');
  ok(!G.save() && !G.hasSave('demo'), 'the demo never saves');
  let minVis = 1e9, maxVis = 0, bad = '', err = '';
  const day0 = s.day;
  const hours = [];
  try {
    let lastH = -1;
    while (G.s.day < day0 + 3) {
      advance(env, 5);
      const n = G.visitors.length;
      if (n < minVis) minVis = n;
      if (n > maxVis) maxVis = n;
      const b = sanity(env);
      if (b.length && !bad) bad = b.slice(0, 3).join('; ');
      const h = Math.floor(G.hour());
      if (h !== lastH && h % 4 === 0) { lastH = h; hours.push(String(h).padStart(2, '0') + 'h:' + n); }
    }
  } catch (e) { err = e && e.stack ? e.stack : String(e); }
  console.log('  visitors through the days: ' + hours.join(' '));
  console.log('  stats ' + JSON.stringify(G.stats));
  ok(!err, 'three demo days without exceptions' + (err ? '\n' + err : ''));
  ok(!bad, 'demo stays sane' + (bad ? ' (' + bad + ')' : ''));
  ok(minVis >= 18, 'the demo mall never empties, even at night (min ' + minVis + ', max ' + maxVis + ')');
  ok(Math.abs(G.s.popularity - 60) < 6, 'demo popularity stays put (' + G.s.popularity.toFixed(1) + ')');
  ok(emitted === 0, 'the demo emits no toasts, tips or sounds');
  ok(G.stats.elevRides > 20 && G.stats.escRides > 20 && G.stats.stairRides > 20, 'all three kinds of transport are used');
  ok(G.stats.emergency <= 2 && G.stats.nan === 0, 'nobody gets stuck in the demo');
  ok(G.isOpen(), 'the demo mall is always open');
}

// Careless play should visibly hurt.
function carelessRuns() {
  section('careless play: the same two-floor mall run for 7 days, with one thing missing');
  const LAYOUT = [['restroom', 0, 0], ['pretzel', 0, 2], ['cafe', 0, 4], ['toys', 0, 7], ['stairs', 0, 10], ['flowers', 0, 13], ['vending', 0, 15],
    ['bench', 0, 16], ['bin', 0, 18], ['plant', 0, 19], ['icecream', 0, 20], ['books', 1, 0], ['clothes', 1, 3], ['bench', 1, 7], ['plant', 1, 9],
    ['bin', 1, 12], ['burger', 1, 13], ['music', 1, 17]];
  const fixed = (label, opt) => {
    const env = makeEnv(SEED + 21);
    const G = env.Game;
    G.newGame('maple');
    G.s.money = 60000; G.s.popularity = 30;
    if (!opt.noStairs) G.addFloor();
    for (const e of LAYOUT) {
      if ((opt.noRestroom && e[0] === 'restroom') || (opt.noBins && e[0] === 'bin')) continue;
      if (opt.noStairs && (e[1] > 0 || e[0] === 'stairs')) continue;
      G.s.unlocked['item:' + e[0]] = true;
      const r = G.build(e[0], e[1], e[2], false);
      if (!r.ok) ok(false, 'layout ' + e[0] + ': ' + r.reason);
    }
    if (!opt.noJanitor) G.hire('janitor');
    const tips = {};
    let income = 0, days = 0, err = '', bad = '';
    G.on((type, d) => { if (type === 'tip') tips[d.key] = 1; else if (type === 'dayEnd' && d.day > 2) { income += d.income; days++; } });
    try {
      while (G.s.day <= 7) { advance(env, 4); G.s.event = null; const b = sanity(env); if (b.length && !bad) bad = b[0]; }
    } catch (e) { err = e && e.stack ? e.stack : String(e); }
    const st = G.stats;
    const out = { pop: G.s.popularity, mood: G.avgMood(), income: income / Math.max(1, days), litter: G.litter.length, tips, unserved: st.why.unserved || 0 };
    console.log('  ' + label.padEnd(22) + ' pop ' + out.pop.toFixed(1).padStart(5) + '  mood ' + out.mood.toFixed(0).padStart(3) + '  income/day ' + String(Math.round(out.income)).padStart(5) +
      '  litter ' + String(out.litter).padStart(3) + '  left unserved ' + String(out.unserved).padStart(4) + '  tips ' + Object.keys(tips).join(','));
    ok(!err && !bad, label + ': runs clean' + (err ? '\n' + err : '') + bad);
    return out;
  };
  const good = fixed('well run', {});
  const noRest = fixed('no restroom', { noRestroom: true });
  const noJan = fixed('no janitor, no bins', { noJanitor: true, noBins: true });
  const noUp = fixed('ground floor only', { noStairs: true });
  ok(good.pop > 45, 'the well-run mall grows popular (' + good.pop.toFixed(1) + ')');
  ok(noRest.pop < good.pop - 12 && noRest.unserved > 100, 'no restroom: people walk out and popularity suffers');
  ok(noRest.income < good.income * 1.05, 'no restroom: it does not pay either');
  ok(noRest.tips.missing, 'the advisor points out the missing restroom');
  ok(noJan.pop < good.pop - 20 && noJan.income < good.income * 0.92, 'no janitor: popularity collapses and income drops');
  ok(noJan.tips.litter, 'the advisor points out the litter');
  ok(noUp.income < good.income * 0.75 && noUp.pop < good.pop, 'a ground-floor-only mall stays small');

  section('careless play: the auto-builder never builds upwards (Maple Corner, 10 days)');
  const env = makeEnv(SEED + 5);
  const r = playLevel(env, 'maple', 10, { careless: { noStairs: true } });
  const last = r.rows[r.rows.length - 1];
  console.log('  pop ' + last.pop + ', best day ' + Math.max.apply(null, r.rows.map(x => x.income)) + ', completed: ' + r.state.completed + ', tips ' + Object.keys(r.events.tips).join(','));
  console.log('  ' + JSON.stringify(env.Game.popBreakdown(), (k, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v));
  console.log('  ' + r.rows.map(x => x.day + ':' + x.pop + '/' + x.mood + '/' + x.items).join(' ') + '   missing ' + last.missing);
  ok(r.events.errors.length === 0 && !r.firstBad, 'runs clean');
  ok(r.events.tips.full > 0, 'the advisor suggests adding a floor');
}

// ------------------------------------------------------------
const T0 = Date.now();
console.log('Topfloor simulation test (seed ' + SEED + ', ' + DAYS + ' days)');
let crashed = null;
const ONLY = argOf('only', '');                  // units | campaign | demo | careless
try {
  if (!ONLY || ONLY === 'units') unitTests();
  if (!ONLY || ONLY === 'campaign') campaign();
  if (!ONLY || ONLY === 'demo') demoRun();
  if ((!ONLY && !QUICK) || ONLY === 'careless') carelessRuns();
} catch (e) {
  crashed = e;
  console.log('\nCRASH: ' + (e && e.stack ? e.stack : e));
}
console.log('\n' + (failures === 0 && !crashed ? 'ALL GOOD' : 'FAILED') + ': ' + (checks - failures) + '/' + checks + ' checks passed in ' + ((Date.now() - T0) / 1000).toFixed(1) + ' s');
process.exit(failures === 0 && !crashed ? 0 : 1);
