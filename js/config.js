// ============================================================
// Plaza Builder — game data. Tweak numbers here to rebalance.
// ============================================================

const CFG = {
  // World layout (world pixels)
  SLOT_W: 72,          // width of one building slot
  COLS: 13,            // slots per floor (one is the elevator shaft)
  SHAFT_COL: 6,        // column used by the elevator shaft
  FLOOR_H: 100,        // height of one floor
  STREET: 110,         // street width on each side of the building
  MAX_FLOORS: 8,

  // Economy
  START_MONEY: 6000,
  FLOOR_BASE_COST: 2500,
  FLOOR_COST_MULT: 1.7,
  FLOOR_UPKEEP: 40,     // per floor per day
  REFUND: 0.5,          // share of build cost returned when demolishing
  BANKRUPT_AT: -5000,

  // Time
  OPEN_HOUR: 8,
  CLOSE_HOUR: 22,
  MIN_PER_SEC: 4,       // game minutes per real second at 1x speed
  NIGHT_FAST: 12,       // extra speed while closed and empty

  // Visitors
  BASE_SPAWN: 0.22,     // visitors per second at 1x, before modifiers
  WALK_SPEED: 55,       // pixels per second
  NEED_THRESHOLD: 60,
  THIEF_CHANCE: 0.05,
  GUARD_RANGE: 280,
  MAX_VISITORS_BASE: 40,
  MAX_VISITORS_PER_FLOOR: 25,
};

// Visitor needs (grow over time) and goods (shopping list items)
const NEEDS = {
  hunger:  { label: 'Hunger',  icon: '🍔', rate: 0.35 },
  thirst:  { label: 'Thirst',  icon: '🥤', rate: 0.45 },
  bladder: { label: 'Restroom', icon: '🚻', rate: 0.30 },
  fun:     { label: 'Fun',     icon: '🎈', rate: 0.25 },
};
const GOODS = {
  clothes: { label: 'Clothes', icon: '👕' },
  toys:    { label: 'Toys',    icon: '🧸' },
  books:   { label: 'Books',   icon: '📚' },
  gifts:   { label: 'Gifts',   icon: '🎁' },
  gadgets: { label: 'Gadgets', icon: '📱' },
  shoes:   { label: 'Shoes',   icon: '👟' },
};

// Every buildable thing. `serves` is a need or goods key.
// cat: food | shop | fun | facility | decor
// unlock: rating stars needed to build
const SHOPS = {
  kiosk:   { name: 'Snack Kiosk',     icon: '🌭', cat: 'food', w: 1, cost: 500,  upkeep: 25, price: 6,  time: 4,  cap: 2, serves: 'hunger',  color: '#e8743b', unlock: 0, litter: 0.35 },
  cafe:    { name: 'Bean Café',       icon: '☕', cat: 'food', w: 1, cost: 600,  upkeep: 30, price: 5,  time: 5,  cap: 3, serves: 'thirst',  color: '#8a5a3c', unlock: 0, litter: 0.25 },
  smoothie:{ name: 'Smoothie Bar',    icon: '🍹', cat: 'food', w: 1, cost: 900,  upkeep: 40, price: 8,  time: 4,  cap: 3, serves: 'thirst',  color: '#e35d9a', unlock: 1, litter: 0.25 },
  noodle:  { name: 'Noodle House',    icon: '🍜', cat: 'food', w: 2, cost: 1800, upkeep: 70, price: 14, time: 10, cap: 6, serves: 'hunger',  color: '#c0392b', unlock: 1, litter: 0.30 },
  grill:   { name: 'Grill House',     icon: '🍔', cat: 'food', w: 2, cost: 3200, upkeep: 110,price: 20, time: 12, cap: 8, serves: 'hunger',  color: '#d35400', unlock: 2.5, litter: 0.35 },

  threads: { name: 'Threads',         icon: '👕', cat: 'shop', w: 2, cost: 1500, upkeep: 60, price: 28, time: 9,  cap: 5, serves: 'clothes', color: '#8e44ad', unlock: 0 },
  toybox:  { name: 'Toy Box',         icon: '🧸', cat: 'shop', w: 1, cost: 900,  upkeep: 35, price: 15, time: 6,  cap: 3, serves: 'toys',    color: '#f1c40f', unlock: 0 },
  pages:   { name: 'Page Turner',     icon: '📚', cat: 'shop', w: 1, cost: 1100, upkeep: 40, price: 14, time: 8,  cap: 3, serves: 'books',   color: '#2e86c1', unlock: 1 },
  giftnook:{ name: 'Gift Nook',       icon: '🎁', cat: 'shop', w: 1, cost: 1300, upkeep: 45, price: 18, time: 6,  cap: 3, serves: 'gifts',   color: '#e74c3c', unlock: 1.5 },
  stride:  { name: 'Stride Shoes',    icon: '👟', cat: 'shop', w: 2, cost: 2200, upkeep: 80, price: 35, time: 9,  cap: 5, serves: 'shoes',   color: '#16a085', unlock: 2 },
  gadget:  { name: 'Gadget Hub',      icon: '📱', cat: 'shop', w: 2, cost: 4000, upkeep: 140,price: 60, time: 10, cap: 5, serves: 'gadgets', color: '#34495e', unlock: 3 },

  arcade:  { name: 'Pixel Arcade',    icon: '🕹️', cat: 'fun',  w: 2, cost: 2500, upkeep: 90, price: 12, time: 14, cap: 6, serves: 'fun',     color: '#6c3483', unlock: 1 },
  cinema:  { name: 'Starlight Cinema',icon: '🎬', cat: 'fun',  w: 3, cost: 7000, upkeep: 220,price: 22, time: 25, cap: 14,serves: 'fun',     color: '#1b2631', unlock: 3.5 },

  restroom:{ name: 'Restroom',        icon: '🚻', cat: 'facility', w: 1, cost: 400, upkeep: 20, price: 0, time: 4, cap: 3, serves: 'bladder', color: '#5dade2', unlock: 0 },
  bin:     { name: 'Trash Bin',       icon: '🗑️', cat: 'decor', w: 1, cost: 120, upkeep: 2,  appeal: 0, binFloor: true, color: '#7f8c8d', unlock: 0 },
  planter: { name: 'Planter',         icon: '🪴', cat: 'decor', w: 1, cost: 200, upkeep: 4,  appeal: 3, color: '#27ae60', unlock: 0 },
  bench:   { name: 'Bench',           icon: '🪑', cat: 'decor', w: 1, cost: 250, upkeep: 3,  appeal: 2, color: '#a0522d', unlock: 0 },
  fountain:{ name: 'Fountain',        icon: '⛲', cat: 'decor', w: 2, cost: 1500, upkeep: 20, appeal: 8, color: '#3498db', unlock: 2 },
};

const SHOP_CATS = [
  { key: 'food',     label: 'Food & Drink' },
  { key: 'shop',     label: 'Stores' },
  { key: 'fun',      label: 'Fun' },
  { key: 'facility', label: 'Facilities' },
  { key: 'decor',    label: 'Decor' },
];

const MAX_SHOP_LEVEL = 3;

const STAFF = {
  janitor: { name: 'Janitor', icon: '🧹', hire: 200, salary: 60, color: '#27ae60' },
  guard:   { name: 'Guard',   icon: '👮', hire: 350, salary: 90, color: '#2c3e50' },
};

const ADS = {
  flyers: { name: 'Flyers',     icon: '📄', cost: 300,  boost: 0.3, days: 3, unlock: 0 },
  radio:  { name: 'Radio Spot', icon: '📻', cost: 1200, boost: 0.8, days: 4, unlock: 2 },
  tv:     { name: 'TV Commercial', icon: '📺', cost: 4000, boost: 1.5, days: 5, unlock: 3 },
};

const ELEVATOR = {
  maxLevel: 4,
  // per level: floors per second, base waiting time (s), upgrade cost to reach this level
  levels: [
    null,
    { speed: 1.0, wait: 3.0, cost: 0 },
    { speed: 1.6, wait: 2.0, cost: 1500 },
    { speed: 2.4, wait: 1.2, cost: 4000 },
    { speed: 3.5, wait: 0.6, cost: 9000 },
  ],
  upkeepPerLevel: 15,
};

const GOALS = [
  { id: 'shops3',    text: 'Open 3 shops',                    reward: 500,   check: s => countBusinesses(s) >= 3 },
  { id: 'rest',      text: 'Build a restroom',                reward: 300,   check: s => s.shops.some(x => x.type === 'restroom') },
  { id: 'vis50',     text: 'Welcome 50 visitors',             reward: 600,   check: s => s.totalVisitors >= 50 },
  { id: 'floor2',    text: 'Build a second floor',            reward: 800,   check: s => s.floors >= 2 },
  { id: 'janitor',   text: 'Hire a janitor',                  reward: 300,   check: s => s.staff.some(x => x.kind === 'janitor') },
  { id: 'star2',     text: 'Reach a 2-star rating',           reward: 1000,  check: s => s.rating >= 2 },
  { id: 'day2k',     text: 'Earn $2,000 in one day',          reward: 1500,  check: s => s.bestDay >= 2000 },
  { id: 'floor4',    text: 'Grow to 4 floors',                reward: 3000,  check: s => s.floors >= 4 },
  { id: 'star3',     text: 'Reach a 3-star rating',           reward: 3000,  check: s => s.rating >= 3 },
  { id: 'vis200d',   text: 'Get 200 visitors in one day',     reward: 4000,  check: s => s.bestVisitors >= 200 },
  { id: 'star4',     text: 'Reach a 4-star rating',           reward: 6000,  check: s => s.rating >= 4 },
  { id: 'floor8',    text: 'Build all 8 floors',              reward: 10000, check: s => s.floors >= 8 },
  { id: 'star5',     text: 'Reach a 5-star rating',           reward: 15000, check: s => s.rating >= 5 },
  { id: 'rich',      text: 'Hold $100,000 cash',              reward: 0,     check: s => s.money >= 100000 },
];

function countBusinesses(s) {
  return s.shops.filter(x => SHOPS[x.type].cat !== 'decor' && SHOPS[x.type].cat !== 'facility').length;
}
