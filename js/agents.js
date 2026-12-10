// ============================================================
// Agents: base movement (walk + elevator), visitors, staff
// ============================================================

const SKIN = ['#f5d0b5', '#e0ac8a', '#c68a65', '#8d5a3c', '#5c3a24', '#f1c9a5'];
const SHIRTS = ['#e74c3c', '#3498db', '#2ecc71', '#9b59b6', '#f39c12', '#1abc9c', '#e67e22', '#ecf0f1', '#34495e', '#ff6b9d', '#c0392b', '#16a085'];
const PANTS = ['#2c3e50', '#34495e', '#5d4037', '#1a237e', '#424242', '#6d4c41'];
const HAIR = ['#2b1d0e', '#4a2f1b', '#c9a15b', '#1b1b1b', '#8e5a2b', '#b03a2e', '#ddd'];

class Agent {
  constructor(floor, x) {
    this.id = uid();
    this.floor = floor;
    this.x = x;
    this.y = floorY(floor);
    this.route = [];
    this.hidden = false;
    this.riding = false;
    this.speed = CFG.WALK_SPEED * rand(0.85, 1.15);
    this.dir = 1;
    this.walkPhase = Math.random() * 10;
    this.moving = false;
    this.skin = pick(SKIN);
    this.shirt = pick(SHIRTS);
    this.pants = pick(PANTS);
    this.hair = pick(HAIR);
    this.scale = rand(0.9, 1.08);
  }

  // Plan a path to (floor, x). Uses the elevator if the floor differs.
  goTo(floor, x) {
    this.route = [];
    if (floor !== this.floor) {
      this.route.push({ t: 'walk', x: SHAFT_X + rand(-6, 6) });
      this.route.push({ t: 'wait', time: elevatorWait() });
      this.route.push({ t: 'ride', floor });
    }
    this.route.push({ t: 'walk', x });
  }

  // Advance along the route. Returns true when the route is finished.
  stepRoute(dt) {
    this.moving = false;
    if (!this.route.length) return true;
    const step = this.route[0];
    if (step.t === 'walk') {
      const dx = step.x - this.x;
      const move = this.speed * dt;
      if (Math.abs(dx) <= move) { this.x = step.x; this.route.shift(); }
      else { this.x += Math.sign(dx) * move; this.dir = Math.sign(dx); this.moving = true; this.walkPhase += dt * 10; }
    } else if (step.t === 'wait') {
      step.time -= dt;
      if (step.time <= 0) { this.route.shift(); this.riding = true; }
    } else if (step.t === 'ride') {
      this.riding = true;
      const ty = floorY(step.floor);
      const move = elevatorSpeed() * CFG.FLOOR_H * dt;
      const dy = ty - this.y;
      if (Math.abs(dy) <= move) {
        this.y = ty; this.floor = step.floor; this.riding = false; this.route.shift();
      } else {
        this.y += Math.sign(dy) * move;
      }
    }
    return this.route.length === 0;
  }
}

function elevatorWait() { return ELEVATOR.levels[G.state.elevLevel].wait * rand(0.6, 1.4); }
function elevatorSpeed() { return ELEVATOR.levels[G.state.elevLevel].speed; }

// ------------------------------------------------------------
// Visitor
// ------------------------------------------------------------
class Visitor extends Agent {
  constructor(fromLeft) {
    const x = fromLeft ? -20 : WORLD_W + 20;
    super(0, x);
    this.needs = {};
    for (const k in NEEDS) this.needs[k] = rand(0, 75);
    const goodsKeys = Object.keys(GOODS);
    this.list = [];
    const n = randInt(0, 3);
    for (let i = 0; i < n; i++) {
      const g = pick(goodsKeys);
      if (!this.list.includes(g)) this.list.push(g);
    }
    this.money = Math.round(rand(25, 90) * (1 + G.state.rating * 0.35));
    this.spent = 0;
    this.sat = 60;
    this.thief = Math.random() < CFG.THIEF_CHANCE;
    this.patience = rand(12, 25);
    this.maxStay = rand(90, 220);
    this.timeIn = 0;
    this.mode = 'decide';
    this.target = null;      // shop
    this.desire = null;      // need/goods key being pursued
    this.wait = 0;
    this.timer = 0;
    this.bubble = null;      // { icon, t }
    this.envTimer = rand(0, 1);
    this.leftSide = fromLeft;
    this.done = false;
    this.caught = false;
    this.decideDelay = rand(0.2, 1.0);
  }

  say(icon, t = 2.5) { this.bubble = { icon, t }; }

  update(dt) {
    this.timeIn += dt;
    if (this.bubble) { this.bubble.t -= dt; if (this.bubble.t <= 0) this.bubble = null; }

    if (this.mode !== 'inside' && this.mode !== 'leave') {
      for (const k in NEEDS) this.needs[k] = Math.min(100, this.needs[k] + NEEDS[k].rate * dt);
    }

    // Surroundings affect happiness once a second
    this.envTimer -= dt;
    if (this.envTimer <= 0 && !this.riding && !this.hidden && this.x > BX && this.x < BX + BW) {
      this.envTimer = 1;
      let dirty = 0;
      for (const tr of G.trash) if (tr.floor === this.floor && Math.abs(tr.x - this.x) < 130) dirty++;
      if (dirty) { this.sat -= Math.min(3, dirty * 0.6); if (dirty >= 3 && Math.random() < 0.15) this.say('🤢'); }
      const appeal = G.floorAppeal[this.floor] || 0;
      if (appeal > 0) this.sat += Math.min(0.6, appeal * 0.04);
      this.sat = clamp(this.sat, 0, 100);
    }

    switch (this.mode) {
      case 'decide':
        this.decideDelay -= dt;
        if (this.decideDelay <= 0) this.decide();
        break;
      case 'move':
        if (!this.target || this.target.removed) { this.mode = 'decide'; break; }
        if (this.stepRoute(dt)) this.arrive();
        break;
      case 'queue': {
        const shop = this.target;
        if (!shop || shop.removed) { this.mode = 'decide'; break; }
        this.wait += dt;
        const idx = shop.queue.indexOf(this);
        const qx = shopDoorX(shop) + (this.id % 2 ? 1 : -1) * (14 + Math.floor(idx / 2) * 11);
        if (Math.abs(qx - this.x) > 1) { this.x += Math.sign(qx - this.x) * Math.min(Math.abs(qx - this.x), this.speed * dt); this.moving = true; this.walkPhase += dt * 10; }
        else this.moving = false;
        if (this.wait > this.patience) {
          shop.queue.splice(idx, 1);
          this.sat -= 10;
          this.say('😤');
          this.drop(this.desire);
          this.mode = 'decide'; this.decideDelay = 0.5;
        }
        break;
      }
      case 'inside':
        this.timer -= dt;
        if (this.timer <= 0) this.finishShop();
        break;
      case 'leave':
        if (this.stepRoute(dt)) this.done = true;
        break;
    }
  }

  wants() {
    const out = [];
    for (const k in NEEDS) if (this.needs[k] >= CFG.NEED_THRESHOLD) out.push({ key: k, u: this.needs[k] + rand(0, 15) });
    for (const g of this.list) out.push({ key: g, u: 55 + rand(0, 20) });
    out.sort((a, b) => b.u - a.u);
    return out;
  }

  decide() {
    if (!G.isOpen() || this.timeIn > this.maxStay) return this.leave();
    const wants = this.wants();
    if (!wants.length) {
      // Nothing urgent: browse a bit or go home
      if (this.timeIn < 30 && Math.random() < 0.5) {
        const f = randInt(0, G.state.floors - 1);
        this.goTo(f, rand(BX + 10, BX + BW - 10));
        this.mode = 'move'; this.target = { removed: false, wander: true };
        return;
      }
      return this.leave();
    }
    for (const w of wants) {
      const shop = this.chooseShop(w.key);
      if (shop) {
        this.target = shop; this.desire = w.key;
        this.goTo(shop.floor, shopDoorX(shop) + rand(-6, 6));
        this.mode = 'move';
        if (Math.random() < 0.35) this.say(iconFor(w.key), 2);
        return;
      }
      // Nobody sells this — disappointed
      this.sat -= w.key === 'bladder' ? 12 : 6;
      this.say('❓' + iconFor(w.key), 2.5);
      G.noteMissing(w.key);
      this.drop(w.key);
      this.decideDelay = 1.2;
      return;
    }
  }

  drop(key) {
    if (!key) return;
    if (key in NEEDS) this.needs[key] = 20;
    else this.list = this.list.filter(g => g !== key);
  }

  chooseShop(key) {
    let best = null, bestScore = -Infinity;
    for (const s of G.state.shops) {
      if (SHOPS[s.type].serves !== key || s.removed) continue;
      const price = shopPrice(s);
      if (price > this.money - this.spent) continue;
      const dist = Math.abs(s.floor - this.floor) * 3 + Math.abs(shopDoorX(s) - this.x) / CFG.SLOT_W;
      const score = s.level * 4 - dist - s.queue.length * 3 - s.inside.length + (G.floorAppeal[s.floor] || 0) * 0.3 + rand(0, 6);
      if (score > bestScore) { bestScore = score; best = s; }
    }
    if (!best) {
      // Something exists but too pricey?
      if (G.state.shops.some(s => SHOPS[s.type].serves === key)) { this.say('💸', 2); this.sat -= 3; }
    }
    return best;
  }

  arrive() {
    const shop = this.target;
    if (shop.wander) { this.mode = 'decide'; this.decideDelay = rand(1, 3); return; }
    if (shop.inside.length < shopCap(shop) && shop.queue.length === 0) this.enter(shop);
    else { shop.queue.push(this); this.mode = 'queue'; this.wait = 0; }
  }

  enter(shop) {
    shop.inside.push(this);
    this.hidden = true;
    this.mode = 'inside';
    this.timer = shopServiceTime(shop) * rand(0.8, 1.2);
  }

  finishShop() {
    const shop = this.target;
    this.hidden = false;
    if (shop && !shop.removed) {
      const i = shop.inside.indexOf(this);
      if (i >= 0) shop.inside.splice(i, 1);
      const def = SHOPS[shop.type];
      const price = shopPrice(shop);
      if (this.thief && price > 0) {
        G.theft(this, shop, price);
        if (this.caught) return;
      } else if (price > 0) {
        this.spent += price;
        G.earn(price, shop);
      }
      shop.visitsToday++;
      this.sat += 5 + shop.level * 2.5;
      this.sat = clamp(this.sat, 0, 100);
      this.drop(this.desire);
      if (this.desire in NEEDS) this.needs[this.desire] = 0;
      if (Math.random() < 0.3) this.say(pick(['😊', '😄', '👍', '💖']), 1.8);
      if (def.litter && Math.random() < def.litter * (G.binFloors[shop.floor] ? 0.3 : 1)) {
        G.dropTrash(this.floor, this.x + rand(-30, 30));
      }
    }
    this.target = null; this.desire = null;
    this.mode = 'decide'; this.decideDelay = rand(0.3, 1.2);
  }

  leave() {
    this.mode = 'leave';
    this.target = null;
    this.goTo(0, this.leftSide ? -30 : WORLD_W + 30);
    if (this.sat < 35) this.say('😠', 3);
  }
}

function iconFor(key) { return (NEEDS[key] || GOODS[key] || {}).icon || '?'; }

// ------------------------------------------------------------
// Staff
// ------------------------------------------------------------
class Staff extends Agent {
  constructor(kind, floor) {
    super(floor || 0, BX + rand(20, BW - 20));
    this.kind = kind;
    this.shirt = STAFF[kind].color;
    this.pants = '#222';
    this.task = null;
    this.timer = 0;
    this.speed = CFG.WALK_SPEED * 1.15;
  }

  update(dt) {
    if (this.kind === 'janitor') this.updateJanitor(dt);
    else this.updateGuard(dt);
  }

  updateJanitor(dt) {
    if (this.task && this.task.t === 'clean') {
      const tr = this.task.trash;
      if (tr.gone) { this.task = null; return; }
      if (this.stepRoute(dt)) {
        this.timer += dt;
        if (this.timer > 0.8) { G.removeTrash(tr); this.task = null; this.timer = 0; }
      }
      return;
    }
    // Find the nearest unclaimed trash
    let best = null, bd = Infinity;
    for (const tr of G.trash) {
      if (tr.claimed) continue;
      const d = Math.abs(tr.floor - this.floor) * 500 + Math.abs(tr.x - this.x);
      if (d < bd) { bd = d; best = tr; }
    }
    if (best) {
      best.claimed = this;
      this.task = { t: 'clean', trash: best };
      this.goTo(best.floor, best.x);
      this.timer = 0;
      return;
    }
    this.wander(dt);
  }

  updateGuard(dt) {
    this.wander(dt, true);
  }

  wander(dt, anyFloor) {
    if (this.route.length) { this.stepRoute(dt); return; }
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = rand(2, 6);
      const f = anyFloor && Math.random() < 0.4 ? randInt(0, G.state.floors - 1) : this.floor;
      this.goTo(f, rand(BX + 15, BX + BW - 15));
    }
  }
}
