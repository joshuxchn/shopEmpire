'use strict';
// ============================================================
// data.js — ALL game design data lives here. No DOM access.
// Change numbers here to rebalance; add entries to add content.
// ============================================================

const GAME_TITLE = 'Topfloor';
const GAME_TAGLINE = 'Build the mall everyone talks about';

// ---------- geometry (world pixels) ----------
const CELL = 36;            // width of one grid cell
const FLOOR_H = 120;        // floor-to-floor height
const SLAB = 10;            // thickness of the slab between floors
const ROOM_H = FLOOR_H - SLAB;   // clear room height (110)
const OUTSIDE = 620;        // street drawn on each side of the building
const BUS_STOP_X = -170;    // world x of the bus stop (left side)

// ---------- tuning ----------
const TUNE = {
  OPEN_H: 9, CLOSE_H: 22,          // opening hours
  START_MIN: 8 * 60 + 30,          // a new game starts at 08:30
  MIN_PER_SEC: 3,                  // game minutes per sim second
  NIGHT_SPEED: 20,                 // extra time speed while closed and empty
  WALK: 46,                        // adult walking speed, px per sim second
  NEED_AT: 60,                     // a need above this becomes a desire
  ARR_BASE: 3,                     // arrivals per game hour at 0 popularity
  ARR_PER_POP: 0.45,               // extra arrivals per game hour per popularity point
  BUS_SHARE: 0.3,                  // share of arrivals that come by bus
  MAX_VIS_BASE: 10, MAX_VIS_PER_CELL: 0.3,
  SPEND_MULT: 1.6,                 // fewer, richer visitors: prices and wallets both scale by this
  THIEF_RATE: 0.04, THIEF_MIN_POP: 15,
  GUARD_DETER: 180,                // guard within this many px prevents a theft
  GUARD_CATCH: 14,
  LITTER_MAX: 300,
  BIN_RADIUS: 5 * CELL,
  SELL_REFUND: 0.5,
  UPGRADE_COST: 0.75,              // x item cost x current level
  REPAIR_COST: 0.15,               // x item cost for instant repair
  FLOOR_COST: 2200, FLOOR_COST_MULT: 1.5,   // cost of floor n = FLOOR_COST * MULT^(n-2) * cols/22
  FLOOR_UPKEEP_PER_CELL: 1.2,      // per cell per floor per day
  LOAN_STEP: 5000, LOAN_INTEREST: 0.02,
  BANKRUPT_AT: -10000,
  MAX_LEVEL: 3,
  POP_SMOOTH: 0.015,
  EVENT_CHANCE: 0.4,               // chance of a random event each morning (from day 3)
};

// ---------- what visitors want ----------
// Needs grow over time (rate = points per sim second, 0..100 scale).
const NEEDS = {
  hunger:  { label: 'Food',     rate: 0.22 },
  thirst:  { label: 'Drinks',   rate: 0.30 },
  bladder: { label: 'Restroom', rate: 0.20 },
  fun:     { label: 'Fun',      rate: 0.16 },
  energy:  { label: 'A rest',   rate: 0.14 },
};
// Wishes are one-off shopping list entries.
const WISHES = {
  book:    { label: 'Books' },
  toy:     { label: 'Toys' },
  clothes: { label: 'Clothes' },
  shoes:   { label: 'Shoes' },
  music:   { label: 'Music' },
  flowers: { label: 'Flowers' },
  gadget:  { label: 'Gadgets' },
  jewel:   { label: 'Jewellery' },
  sport:   { label: 'Sports gear' },
  grocery: { label: 'Groceries' },
  beauty:  { label: 'A makeover' },
};

// ---------- buildable items ----------
// cat: food | shop | fun | service | decor | transport
// w: width in cells.  unlock: popularity needed.  upkeep: per day.
// serves: needs satisfied -> { need: amountRemoved }.   sells: a wish key.
// price: money per customer.  time: seconds of service.  cap: customers at once.
// tier: 1 budget, 2 mid, 3 luxury.  litter: chance a customer drops litter after.
// breakable: chance per day to break down.  hide: customers go out of sight inside.
// sit: customers sit while served.  keeper: shopkeeper x position (0..1 of width) or null.
// action: what customers do inside (eat | drink | browse | play | sing | style | watch).
// appeal: decor value.  art: colour hints for the artist (free to refine).
const ITEMS = {
  // ----- food & drink -----
  vending:  { name: 'Fizz-O-Matic',    cat: 'food', w: 1, cost: 300,  upkeep: 8,   unlock: 0,  serves: { thirst: 70 },  price: 3,  time: 2.5, cap: 1,  tier: 1, litter: 0.30, breakable: 0.10, keeper: null, action: 'drink',
              desc: 'A vending machine. Cheap, quick, and it never takes a lunch break.', art: { wall: '#e9f1f7', accent: '#e84855', sign: '#e84855' } },
  pretzel:  { name: 'Twist & Shout',   cat: 'food', w: 2, cost: 700,  upkeep: 22,  unlock: 0,  serves: { hunger: 55 },  price: 5,  time: 4,   cap: 2,  tier: 1, litter: 0.40, keeper: 0.5, action: 'eat',
              desc: 'A pretzel cart. A small snack for small budgets.', art: { wall: '#fdebc8', accent: '#c9722b', sign: '#b85c1e' } },
  cafe:     { name: 'Drip Drop Café',  cat: 'food', w: 3, cost: 1300, upkeep: 40,  unlock: 0,  serves: { thirst: 100, energy: 25 }, price: 7, time: 7, cap: 4, tier: 2, litter: 0.20, keeper: 0.24, sit: true, action: 'drink',
              desc: 'Coffee, tea and a place to sit. Seniors and office workers love it.', art: { wall: '#efe0cf', accent: '#7b4b2a', sign: '#5a3620' } },
  icecream: { name: 'Brr Bar',         cat: 'food', w: 2, cost: 1100, upkeep: 30,  unlock: 8,  serves: { hunger: 30, fun: 30 }, price: 6, time: 4, cap: 2, tier: 1, litter: 0.35, keeper: 0.5, action: 'eat',
              desc: 'Ice cream. Part snack, part fun. Kids drag their parents here.', art: { wall: '#fde4ef', accent: '#ff7eb6', sign: '#e0569a' } },
  burger:   { name: 'Bun Voyage',      cat: 'food', w: 4, cost: 2600, upkeep: 70,  unlock: 15, serves: { hunger: 100 }, price: 12, time: 10, cap: 6, tier: 2, litter: 0.40, keeper: 0.2, sit: true, action: 'eat',
              desc: 'Burgers and fries. A full meal that fills the till too.', art: { wall: '#fff1d6', accent: '#e4572e', sign: '#d1401b' } },
  juice:    { name: 'Pulp Friction',   cat: 'food', w: 2, cost: 1600, upkeep: 38,  unlock: 22, serves: { thirst: 100 }, price: 9,  time: 4,  cap: 3, tier: 2, litter: 0.25, keeper: 0.5, action: 'drink',
              desc: 'Fresh juice and smoothies. Fast service, healthy margins.', art: { wall: '#eaf7d9', accent: '#ff9f1c', sign: '#3fa34d' } },
  noodle:   { name: 'Oodles',          cat: 'food', w: 4, cost: 3400, upkeep: 85,  unlock: 30, serves: { hunger: 100, thirst: 20 }, price: 16, time: 11, cap: 7, tier: 2, litter: 0.25, keeper: 0.8, sit: true, action: 'eat',
              desc: 'A noodle bar with counter seats. Popular at lunch.', art: { wall: '#f6e7d8', accent: '#c1272d', sign: '#8f1d22' } },
  bistro:   { name: 'Chez Plume',      cat: 'food', w: 6, cost: 9500, upkeep: 210, unlock: 60, serves: { hunger: 100, thirst: 50, fun: 25 }, price: 46, time: 22, cap: 10, tier: 3, litter: 0.05, keeper: 0.1, sit: true, action: 'eat',
              desc: 'Fine dining with white tablecloths. Big spenders only.', art: { wall: '#2f3b52', accent: '#d4af37', sign: '#1f2738' } },

  // ----- stores -----
  flowers:  { name: 'Bloom Room',      cat: 'shop', w: 2, cost: 950,  upkeep: 26,  unlock: 0,  sells: 'flowers', price: 10, time: 5,  cap: 2, tier: 1, keeper: 0.3, action: 'browse',
              desc: 'A flower stall. Cheap to open and brightens the floor (+appeal).', appeal: 3, art: { wall: '#f1f8e9', accent: '#8bc34a', sign: '#4f8a3c' } },
  toys:     { name: 'Toy Burrow',      cat: 'shop', w: 3, cost: 1500, upkeep: 42,  unlock: 0,  sells: 'toy',     price: 13, time: 7,  cap: 4, tier: 1, keeper: 0.82, action: 'browse',
              desc: 'Toys and games. A magnet for kids.', art: { wall: '#fff3b0', accent: '#f25f5c', sign: '#247ba0' } },
  books:    { name: 'Dog-Ear Books',   cat: 'shop', w: 3, cost: 1600, upkeep: 40,  unlock: 5,  sells: 'book',    price: 14, time: 9,  cap: 4, tier: 2, keeper: 0.8, action: 'browse',
              desc: 'A cosy bookshop. Slow browsers, steady sales.', art: { wall: '#e6dccb', accent: '#2a6f5b', sign: '#1e4d40' } },
  clothes:  { name: 'Loom & Lane',     cat: 'shop', w: 4, cost: 2800, upkeep: 75,  unlock: 10, sells: 'clothes', price: 30, time: 10, cap: 5, tier: 2, keeper: 0.85, action: 'browse',
              desc: 'Everyday fashion. The backbone of any mall.', art: { wall: '#f3e9f7', accent: '#9d4edd', sign: '#6a2fa0' } },
  music:    { name: 'Wax Poetic',      cat: 'shop', w: 3, cost: 2100, upkeep: 52,  unlock: 18, sells: 'music',   price: 18, time: 8,  cap: 4, tier: 2, keeper: 0.8, action: 'browse',
              desc: 'Records and instruments. Teens camp out here.', art: { wall: '#22223b', accent: '#f2a541', sign: '#f2a541' } },
  shoes:    { name: 'Sole Story',      cat: 'shop', w: 3, cost: 2400, upkeep: 60,  unlock: 22, sells: 'shoes',   price: 34, time: 9,  cap: 4, tier: 2, keeper: 0.8, action: 'browse',
              desc: 'Shoes for every step. Good money per customer.', art: { wall: '#e8eef5', accent: '#3d5a80', sign: '#293f5c' } },
  grocer:   { name: 'Basket Case',     cat: 'shop', w: 6, cost: 4800, upkeep: 120, unlock: 30, sells: 'grocery', price: 24, time: 10, cap: 10, tier: 1, keeper: 0.9, action: 'browse',
              desc: 'A small supermarket. Serves a crowd at once.', art: { wall: '#eef7ee', accent: '#2a9d8f', sign: '#1f7a6f' } },
  sports:   { name: 'Peak Form',       cat: 'shop', w: 4, cost: 3900, upkeep: 95,  unlock: 35, sells: 'sport',   price: 42, time: 9,  cap: 5, tier: 2, keeper: 0.85, action: 'browse',
              desc: 'Sports gear and outdoor kit.', art: { wall: '#e3f2fd', accent: '#f77f00', sign: '#003049' } },
  gadgets:  { name: 'Volt & Bolt',     cat: 'shop', w: 4, cost: 5400, upkeep: 135, unlock: 42, sells: 'gadget',  price: 70, time: 10, cap: 5, tier: 3, keeper: 0.85, action: 'browse',
              desc: 'Phones, screens and shiny things. Thieves like it too.', art: { wall: '#eceff4', accent: '#00b4d8', sign: '#14213d' } },
  jewel:    { name: 'Karat Patch',     cat: 'shop', w: 3, cost: 7800, upkeep: 170, unlock: 55, sells: 'jewel',   price: 125, time: 11, cap: 3, tier: 3, keeper: 0.5, action: 'browse',
              desc: 'Jewellery. Few customers, huge sales. Hire a guard.', art: { wall: '#2b1f3a', accent: '#e0b84c', sign: '#1c1326' } },

  // ----- fun -----
  arcade:   { name: 'Coin-Op Cave',    cat: 'fun', w: 4, cost: 3100, upkeep: 80,  unlock: 12, serves: { fun: 100 }, price: 8, time: 14, cap: 6, tier: 1, breakable: 0.08, keeper: null, action: 'play',
              desc: 'Arcade cabinets. Kids and teens pour coins in.', art: { wall: '#1b1b3a', accent: '#f72585', sign: '#4cc9f0' } },
  salon:    { name: 'Snip Snap',       cat: 'fun', w: 3, cost: 2700, upkeep: 65,  unlock: 25, sells: 'beauty', price: 28, time: 14, cap: 3, tier: 2, keeper: 0.18, sit: true, action: 'style',
              desc: 'Hair and beauty salon. Slow but well paid.', art: { wall: '#ffe5ec', accent: '#fb6f92', sign: '#c9184a' } },
  karaoke:  { name: 'Echo Echo',       cat: 'fun', w: 4, cost: 4400, upkeep: 105, unlock: 38, serves: { fun: 100, thirst: -10 }, price: 14, time: 16, cap: 5, tier: 2, keeper: null, action: 'sing',
              desc: 'A karaoke stage. Loud, proud and very popular with teens.', art: { wall: '#311847', accent: '#ffd23f', sign: '#ee4266' } },
  cinema:   { name: 'Flicker House',   cat: 'fun', w: 7, cost: 12500, upkeep: 260, unlock: 50, serves: { fun: 100, energy: 40 }, price: 16, time: 32, cap: 18, tier: 2, hide: true, litter: 0.25, keeper: 0.14, action: 'watch',
              desc: 'A cinema. Seats a big crowd and keeps them happy for a long time.', art: { wall: '#3d0c11', accent: '#f4d35e', sign: '#8d0801' } },

  // ----- services -----
  restroom: { name: 'Restroom',        cat: 'service', w: 2, cost: 500, upkeep: 18, unlock: 0, serves: { bladder: 100 }, price: 0, time: 5, cap: 3, tier: 1, hide: true, keeper: null,
              desc: 'Everyone needs one sooner or later. Free to use.', art: { wall: '#dff3f5', accent: '#3a86a8', sign: '#2b6c8a' } },
  atm:      { name: 'Cash Point',      cat: 'service', w: 1, cost: 900, upkeep: 12, unlock: 10, atm: true, price: 0, time: 3, cap: 1, tier: 1, breakable: 0.06, keeper: null,
              desc: 'Visitors who run out of cash top up here and keep shopping.', art: { wall: '#e9f1f7', accent: '#2a9d8f', sign: '#2a9d8f' } },

  // ----- decor -----
  bench:    { name: 'Bench',           cat: 'decor', w: 2, cost: 220, upkeep: 3,  unlock: 0,  serves: { energy: 100 }, price: 0, time: 8, cap: 2, sit: true, appeal: 1, keeper: null,
              desc: 'Tired visitors rest here instead of going home.', art: { accent: '#a9713c' } },
  plant:    { name: 'Potted Palm',     cat: 'decor', w: 1, cost: 140, upkeep: 2,  unlock: 0,  appeal: 3,
              desc: 'A little green makes nearby visitors happier.', art: { accent: '#4caf50' } },
  bin:      { name: 'Trash Bin',       cat: 'decor', w: 1, cost: 90,  upkeep: 1,  unlock: 0,  bin: true,
              desc: 'Visitors nearby use the bin instead of littering.', art: { accent: '#607d8b' } },
  fountain: { name: 'Fountain',        cat: 'decor', w: 3, cost: 1900, upkeep: 18, unlock: 20, appeal: 12,
              desc: 'A splashing centrepiece. Big appeal boost.', art: { accent: '#4cc9f0' } },
  statue:   { name: 'Golden Bag',      cat: 'decor', w: 2, cost: 2800, upkeep: 6,  unlock: 40, appeal: 16,
              desc: 'A golden shopping-bag statue. Pure prestige.', art: { accent: '#e0b84c' } },

  // ----- transport -----
  stairs:    { name: 'Stairs',     cat: 'transport', w: 3, cost: 450,  upkeep: 4,  unlock: 0,  speed: 0.55,
               desc: 'Connects this floor to the one above. Cheap but slow. Press R to flip.' },
  escalator: { name: 'Escalator',  cat: 'transport', w: 4, cost: 2400, upkeep: 30, unlock: 12, speed: 1.6, breakable: 0.07,
               desc: 'Connects this floor to the one above. Fast and never queues. Press R to flip.' },
  elevator:  { name: 'Elevator',   cat: 'transport', w: 2, cost: 1900, upkeep: 26, unlock: 20, speed: 2.4, carCap: 6, breakable: 0.06,
               desc: 'Stack elevator sections above each other to make one shaft that serves all its floors.' },
};

// Order shown in the build menu
const BUILD_CATS = [
  { key: 'food',      label: 'Food',      icon: 'food' },
  { key: 'shop',      label: 'Stores',    icon: 'shop' },
  { key: 'fun',       label: 'Fun',       icon: 'fun' },
  { key: 'service',   label: 'Services',  icon: 'service' },
  { key: 'decor',     label: 'Decor',     icon: 'decor' },
  { key: 'transport', label: 'Transport', icon: 'transport' },
];

// A "business" is anything customers pay at (counts for objectives)
function isBusiness(type) { const d = ITEMS[type]; return !!d && (d.cat === 'food' || d.cat === 'shop' || d.cat === 'fun'); }

// ---------- visitor types ----------
// weight: how common.  minPop: popularity needed before they show up.
// budget: [min,max] cash.  speed/patience: multipliers.  scale: body size.
// wishes: relative interest in each wish (missing = 0).  needs: multiplier on need growth.
// tierLove: mood bonus per shop tier [t1,t2,t3].
const VISITOR_TYPES = {
  kid:     { label: 'Kid',           weight: 16, minPop: 0,  budget: [8, 28],    speed: 1.05, patience: 0.8, scale: 0.72, nWishes: [0, 2],
             wishes: { toy: 6, book: 1, music: 1 }, needs: { fun: 1.8, hunger: 1.2, energy: 0.6 }, tierLove: [2, 0, -2] },
  teen:    { label: 'Teen',          weight: 20, minPop: 0,  budget: [18, 60],   speed: 1.1,  patience: 0.9, scale: 0.9,  nWishes: [0, 2],
             wishes: { music: 5, clothes: 4, shoes: 3, gadget: 2, sport: 2, beauty: 1 }, needs: { fun: 1.6, hunger: 1.2 }, tierLove: [1, 1, -1] },
  adult:   { label: 'Shopper',       weight: 34, minPop: 0,  budget: [40, 150],  speed: 1.0,  patience: 1.0, scale: 1.0,  nWishes: [1, 3],
             wishes: { clothes: 5, shoes: 3, grocery: 5, book: 2, flowers: 2, toy: 2, sport: 2, gadget: 2, beauty: 2, jewel: 0.5 }, needs: {}, tierLove: [0, 1, 1] },
  senior:  { label: 'Senior',        weight: 14, minPop: 0,  budget: [40, 110],  speed: 0.68, patience: 1.4, scale: 0.96, nWishes: [0, 2],
             wishes: { book: 5, flowers: 4, grocery: 4, clothes: 1 }, needs: { energy: 1.9, bladder: 1.4, fun: 0.5 }, tierLove: [1, 1, 0] },
  biz:     { label: 'Office worker', weight: 10, minPop: 15, budget: [90, 260],  speed: 1.18, patience: 0.6, scale: 1.02, nWishes: [0, 2],
             wishes: { gadget: 5, clothes: 3, shoes: 2, jewel: 2, book: 1 }, needs: { thirst: 1.5, fun: 0.5 }, tierLove: [-2, 1, 3] },
  tourist: { label: 'Tourist',       weight: 6,  minPop: 28, budget: [120, 320], speed: 0.9,  patience: 1.1, scale: 1.0,  nWishes: [1, 4],
             wishes: { jewel: 3, clothes: 3, gadget: 2, toy: 2, flowers: 1, music: 2, sport: 1, shoes: 2 }, needs: { hunger: 1.3, fun: 1.3 }, tierLove: [-1, 1, 3] },
};

const VISITOR_NAMES = ['Ada', 'Bo', 'Cleo', 'Dax', 'Edie', 'Finn', 'Gus', 'Hana', 'Ivo', 'Juno', 'Kai', 'Lola', 'Milo', 'Nell', 'Otis', 'Pia', 'Quin', 'Remy',
  'Sol', 'Tess', 'Uma', 'Vik', 'Wren', 'Xan', 'Yuki', 'Zed', 'Aldo', 'Bea', 'Cy', 'Dot', 'Enzo', 'Fay', 'Gia', 'Hal', 'Ines', 'Jax', 'Kit', 'Lux', 'Moe', 'Nia',
  'Oz', 'Peg', 'Rue', 'Sid', 'Tam', 'Ulf', 'Val', 'Wes', 'Yara', 'Zoe'];

// ---------- staff ----------
// hire: one-off cost.  salary: per day (x1.2 per extra level).  train: cost to reach level 2 and 3.
const STAFF = {
  janitor: { name: 'Janitor',    hire: 150, salary: 70,  train: [400, 900],  unlock: 0,  desc: 'Sweeps up litter.' },
  guard:   { name: 'Guard',      hire: 250, salary: 95,  train: [500, 1100], unlock: 10, desc: 'Scares off and chases thieves.' },
  tech:    { name: 'Technician', hire: 300, salary: 110, train: [500, 1100], unlock: 12, desc: 'Repairs machines, escalators and elevators.' },
  mascot:  { name: 'Mascot',     hire: 300, salary: 80,  train: [450, 1000], unlock: 25, desc: 'Cheers up everyone nearby.' },
};

// ---------- marketing ----------
const ADS = {
  flyers:    { name: 'Flyers',      cost: 400,  boost: 0.20, days: 2, unlock: 0,  desc: '+20% visitors for 2 days' },
  radio:     { name: 'Radio Jingle',cost: 1500, boost: 0.45, days: 3, unlock: 20, desc: '+45% visitors for 3 days' },
  billboard: { name: 'Billboard',   cost: 3200, boost: 0.70, days: 4, unlock: 35, desc: '+70% visitors for 4 days' },
  tv:        { name: 'TV Spot',     cost: 7500, boost: 1.20, days: 4, unlock: 55, desc: '+120% visitors for 4 days' },
};

// ---------- random daily events ----------
// Each lasts one day. Fields are multipliers / flags read by the simulation.
const EVENTS = {
  rain:      { title: 'Rainy Day',        text: 'People duck inside to stay dry. More visitors, muddier floors.', weather: 'rain', arrivals: 1.2, litter: 1.6 },
  heat:      { title: 'Heatwave',         text: 'It is boiling outside. Everyone is thirsty.', needMult: { thirst: 2.2 }, arrivals: 1.1 },
  payday:    { title: 'Payday',           text: 'Wallets are full today. Visitors carry more cash.', budget: 1.6 },
  school:    { title: 'School Holiday',   text: 'No school today. Expect kids and teens everywhere.', typeMult: { kid: 3, teen: 3 }, arrivals: 1.15 },
  tourbus:   { title: 'Tour Group',       text: 'A coach of tourists is in town with money to spend.', typeMult: { tourist: 6 }, arrivals: 1.1, minPop: 20 },
  crime:     { title: 'Sticky Fingers',   text: 'Word is out that pickpockets are about. Keep guards close.', thief: 3.5, minPop: 20 },
  gremlins:  { title: 'Gremlins',         text: 'Machines are acting up today. Breakdowns are more likely.', breakdown: 5 },
  critic:    { title: 'Mall Critic',      text: 'A famous critic will tour the mall today. Keep it clean!', critic: true, minPop: 15 },
};

// ---------- campaign levels ----------
// theme: meadow | harbor | desert | snow | city  (backdrop art + weather)
// objectives: { type, target }  types: shops | pop | dayIncome | dayVisitors | floors | cash
// par: finish by this day for 3 stars (x1.5 for 2 stars).
const LEVELS = [
  { key: 'maple',   name: 'Maple Corner',  theme: 'meadow', cols: 22, maxFloors: 3,  money: 9000,  par: 8,
    blurb: 'A sleepy town with one empty lot. Start small.',
    objectives: [{ type: 'shops', target: 6 }, { type: 'pop', target: 30 }, { type: 'dayIncome', target: 2500 }] },
  { key: 'harbor',  name: 'Harbor Point',  theme: 'harbor', cols: 26, maxFloors: 5,  money: 14000, par: 12,
    blurb: 'Sea air and day-trippers. Build upward.',
    objectives: [{ type: 'floors', target: 3 }, { type: 'pop', target: 50 }, { type: 'dayVisitors', target: 80 }] },
  { key: 'mesa',    name: 'Sunset Mesa',   theme: 'desert', cols: 30, maxFloors: 6,  money: 18000, par: 16,
    blurb: 'A hot highway stop. Thirsty travellers, long days.',
    objectives: [{ type: 'shops', target: 15 }, { type: 'pop', target: 65 }, { type: 'dayIncome', target: 9000 }] },
  { key: 'frost',   name: 'Frostpeak',     theme: 'snow',   cols: 30, maxFloors: 8,  money: 22000, par: 20,
    blurb: 'A ski town. Tourists with deep pockets and cold toes.',
    objectives: [{ type: 'floors', target: 6 }, { type: 'pop', target: 78 }, { type: 'cash', target: 80000 }] },
  { key: 'neon',    name: 'Neon Bay',      theme: 'city',   cols: 36, maxFloors: 10, money: 30000, par: 25,
    blurb: 'The big city. Go tall or go home.',
    objectives: [{ type: 'pop', target: 92 }, { type: 'dayIncome', target: 25000 }, { type: 'dayVisitors', target: 170 }] },
];
// Free play: everything unlocked, no objectives.
const SANDBOX = { key: 'sandbox', name: 'Free Build', theme: 'meadow', cols: 36, maxFloors: 10, money: 250000, par: 0,
  blurb: 'Lots of money, no goals. Build whatever you like.', objectives: [], sandbox: true };

function levelByKey(key) { return key === 'sandbox' ? SANDBOX : LEVELS.find(l => l.key === key); }
