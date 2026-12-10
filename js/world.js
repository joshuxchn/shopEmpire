// ============================================================
// World geometry + shared helpers
// ============================================================

const BX = CFG.STREET;                                  // building left x
const BW = CFG.COLS * CFG.SLOT_W;                       // building width
const WORLD_W = BX + BW + CFG.STREET;
const SHAFT_X = BX + CFG.SHAFT_COL * CFG.SLOT_W + CFG.SLOT_W / 2;

// y of the floor line (where feet stand). Ground floor = 0, upward is negative.
function floorY(f) { return -f * CFG.FLOOR_H; }
function slotX(col) { return BX + col * CFG.SLOT_W; }
function colAt(x) { return Math.floor((x - BX) / CFG.SLOT_W); }
function floorAt(y) { return Math.floor(-y / CFG.FLOOR_H); }

function rand(a, b) { return a + Math.random() * (b - a); }
function randInt(a, b) { return Math.floor(rand(a, b + 1)); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function fmtMoney(n) { return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString(); }
function fmtTime(min) {
  const h = Math.floor(min / 60) % 24, m = Math.floor(min % 60);
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

let _uid = 1;
function uid() { return _uid++; }

// Center x of a shop's door
function shopDoorX(shop) {
  return slotX(shop.col) + SHOPS[shop.type].w * CFG.SLOT_W / 2;
}

// Is a range of columns free on a floor?
function canPlace(state, type, floor, col) {
  const def = SHOPS[type];
  if (floor < 0 || floor >= state.floors) return false;
  if (col < 0 || col + def.w > CFG.COLS) return false;
  for (let c = col; c < col + def.w; c++) {
    if (c === CFG.SHAFT_COL) return false;
    if (shopAt(state, floor, c)) return false;
  }
  return true;
}

function shopAt(state, floor, col) {
  for (const s of state.shops) {
    if (s.floor === floor && col >= s.col && col < s.col + SHOPS[s.type].w) return s;
  }
  return null;
}

function shopPrice(shop) {
  return Math.round(SHOPS[shop.type].price * (1 + 0.3 * (shop.level - 1)));
}
function shopCap(shop) {
  return SHOPS[shop.type].cap + Math.floor((shop.level - 1) * SHOPS[shop.type].cap * 0.5);
}
function shopServiceTime(shop) {
  return SHOPS[shop.type].time * (1 - 0.12 * (shop.level - 1));
}
function upgradeCost(shop) {
  return Math.round(SHOPS[shop.type].cost * 0.8 * shop.level);
}
function floorCost(state) {
  return Math.round(CFG.FLOOR_BASE_COST * Math.pow(CFG.FLOOR_COST_MULT, state.floors - 1));
}
