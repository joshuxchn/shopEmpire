# Topfloor — build spec

Topfloor is an **original** mall-tycoon game for the browser: a side-view cutaway building where the
player places shops on a grid across several floors, connects floors with stairs / escalators /
elevators, hires staff and keeps visitors happy. Plain HTML + JS + Canvas 2D, **no build step, no
libraries, no image files** (all art is drawn in code). It must also run by opening `index.html`
from disk, so use classic `<script>` tags (no ES modules, no fetch).

**Originality rule (hard):** every name, character, sprite, level and sound must be our own. Do not
imitate any existing game's characters, art, names, levels, UI layout or music. Shop names etc. come
from `js/data.js`.

## 1. Files, load order, ownership

Scripts are loaded in this order. Each file defines top-level `const` globals (classic scripts share
them). Owners may only edit their own files.

| # | File | Global(s) | Owner |
|---|------|-----------|-------|
| 1 | `js/util.js` | `rand, pick, clamp, wpick, uid, fmtMoney, ...` | foundation (done) |
| 2 | `js/data.js` | `CELL, FLOOR_H, SLAB, ROOM_H, TUNE, NEEDS, WISHES, ITEMS, VISITOR_TYPES, STAFF, ADS, EVENTS, LEVELS, SANDBOX, ...` | foundation (done) |
| 3 | `js/gfx.js` | `Gfx, FONT, INK, INK_SOFT` | foundation (done) |
| 4 | `js/art.js` | `Art` (icons, people, vehicles, small props) | art agent |
| 5 | `js/shopart.js` | `ShopArt` (every buildable item, sprite cache, thumbnails) | shop-art agent |
| 6 | `js/world.js` | `World` (grid, placement, connectors, pathfinding, elevator cars) | sim agent |
| 7 | `js/agents.js` | `Agent, Visitor, Staff` | sim agent |
| 8 | `js/sim.js` | `Game` (state, economy, events, objectives, save/load, actions) | sim agent |
| 9 | `js/audio.js` | `Sfx` | audio agent |
| 10 | `js/render.js` | `Render` (camera, whole scene) | render agent |
| 11 | `js/ui.js` | `UI` (DOM HUD, menus, input) | UI agent |
| 12 | `js/main.js` | boot + frame loop | UI agent |
| — | `index.html`, `css/style.css` | | UI agent |
| — | `tools/simtest.js` | Node headless sim test | sim agent |

`util.js`, `data.js`, `world.js`, `agents.js`, `sim.js` must not touch `document`/`window` at load
time or in simulation code (guard `localStorage` with `typeof`), so they can run under Node.

## 2. World geometry

- Units are world pixels. `CELL = 36`, `FLOOR_H = 120`, `SLAB = 10`, `ROOM_H = 110`.
- `x = 0` is the building's interior left edge; building width `BW = cols * CELL`.
- Floor `f` (0 = ground) has its walking line at `y = -f * FLOOR_H`. **Up is negative y.**
  A room on floor f spans `y` from `floorY(f)` up to `floorY(f) - ROOM_H`; the slab above is `SLAB` thick.
- The street/sidewalk is at `y = 0`, drawn from `x = -OUTSIDE` to `BW + OUTSIDE`. Road below it.
- An item at `(floor, col)` with width `w` cells covers `x ∈ [col*CELL, (col+w)*CELL)`.
- Adults are about **44 px tall**; kids ~32.

## 3. Visual style (all art code)

- Flat, friendly cartoon shapes with a dark plum outline: `INK` (`#3b2f45`), line width ~1.5
  (1–1.2 on tiny details). Soft two-tone shading (a lighter top / darker side via `Gfx.shade`), small
  highlights, rounded corners. No gradients-as-decoration overload, no emoji, no photographic detail.
- Palette is warm and saturated; each shop has its own `art` colour hints in `ITEMS`.
- Everything must read clearly at zoom 1.0 (36 px cells) and still look good at zoom 2.
- Use `Gfx.*` primitives from `js/gfx.js` (read it first). Text on canvas uses `FONT`.
- Quality bar: this should look like a polished indie game, not programmer art. Give every shop a
  distinct, recognisable interior; give people personality.

## 4. `Art` (js/art.js)

```js
Art.icon(c, name, x, y, size)      // draw icon centred at (x,y), fitting a size×size box
Art.iconURL(name, size)            // cached PNG data URL of the icon (for DOM <img>), 2x resolution
Art.ICONS                          // array of all icon names
Art.makeLook(kind)                 // random appearance for kind: a VISITOR_TYPES key, a STAFF key,
                                   // 'keeper', 'vip'. Returns a plain JSON-safe object.
Art.person(c, look, pose)          // feet at (0,0), facing +x. Caller translates/scales/flips.
Art.bubble(c, x, y, iconName, alpha)   // thought bubble, its tail tip at (x,y), icon inside
Art.litter(c, kind)                // kind 0..3, centred on (0,0) lying on the floor
Art.makeCar()                      // random car look
Art.car(c, look, t)                // side view, wheels' bottom centre at (0,0), facing +x, ~84 px long
Art.bus(c, t, doorOpen)            // same convention, ~170 px long, door on the near side
```

- **Icon names** (all required): needs `hunger thirst bladder fun energy`; wishes `book toy clothes
  shoes music flowers gadget jewel sport grocery beauty`; UI `coin cash heart star visitor clock food
  shop decor service transport staff ads finance goal bulldoze upgrade wrench broom shield mask alert
  question angry happy sad zzz lock floor play pause fast faster sound mute musicnote gear save home
  info rain snow sun trash check cross arrowup arrowdown flip camera`.
  (`fun` doubles as the Fun category icon, `musicnote` is the music toggle.)
- **pose**: `{ phase, moving, sit, mood (0..100), bags (0..3), carry: null|'swag'|'broom'|'wrench',
  action: null|'eat'|'drink'|'browse'|'play'|'sing'|'style'|'watch'|'cheer'|'work', t }`.
  `phase` advances while walking (legs/arms swing, slight bob); `t` is seconds for idle animation.
- Visitor kinds must be visibly different (kid: small, big head, cap or pigtails; teen: hoodie,
  headphones or backpack; adult: varied casual; senior: grey hair, cane or cardigan; biz: suit and
  briefcase; tourist: sunhat and camera). Random skin tones, hair styles/colours, outfits.
  Staff: janitor (overalls, cap), guard (uniform, peaked cap, badge), tech (hi-vis vest, hard hat),
  mascot (a big friendly original costume character — e.g. a round blue creature with a shopping-bag
  hat — NOT any known character), keeper (apron), vip (trench coat, notepad, monocle or shades).
- Mood shows on the face (smile / flat / frown). `bags` draws shopping bags in hand.

## 5. `ShopArt` (js/shopart.js)

```js
ShopArt.draw(c, type, o)     // o: { level=1, layer='all'|'back'|'front', flip=false, broken=false, t=0 }
                             // Origin (0,0) = item's floor-left corner. Draw within x∈[0, w*CELL],
                             // y∈[-ROOM_H, 0]. (Stairs/escalator may reach y = -FLOOR_H at their top end.)
ShopArt.sprite(type, level, layer, flip)   // cached offscreen canvas of the STATIC art:
                             // returns { canvas, x, y, w, h } -> drawImage(canvas, x, y, w, h) in item space
ShopArt.live(c, item, t)     // animated overlay drawn every frame on top of the back layer
                             // (fountain water, escalator moving steps, neon flicker, screens, broken sparks/smoke)
ShopArt.elevatorCar(c, o)    // o: { doors (0 closed..1 open), t }. Car floor-left at (0,0), car is 2 cells wide
                             // (72) and ~100 tall, glass-backed so riders drawn before `front` stay visible.
                             // layer option as in draw(): 'back' behind riders, 'front' = door leaves + frame.
ShopArt.thumb(type, pxW, pxH)   // cached PNG data URL preview for build-menu cards (item fitted + centred)
ShopArt.escEnds(item)        // { x0, y0, x1, y1 } foot of the lower and upper landing, relative to item origin,
                             // honouring item.flip. Used by sim + render so riders follow the art exactly.
```

- **Layers**: `back` = everything behind people (walls, wallpaper, shelves, machines, back counters,
  sign). `front` = things in front of the shopkeeper but behind customers (service counter, low
  display fronts). The renderer draws: back → live → shopkeeper → front → customers → passers-by.
- **Businesses / services**: a cutaway room: back wall with pattern, wainscot, hanging sign board with
  the item's `name` (from data) and a matching icon, lights, and props that make the trade obvious
  (e.g. bookshop: tall shelves, ladder, reading lamp; arcade: glowing cabinets; cinema: façade with
  doors, poster frames, ticket window, marquee bulbs; restroom: tiled wall, two doors with pictograms).
  `hide: true` items (cinema, restroom) show a closed front with doors since customers vanish inside.
- **Levels 1–3** must be visibly different (lvl 2: extra decor such as bunting, string lights, a
  second lamp, fuller shelves; lvl 3: gold trim, neon/glow sign, star emblem).
- **Decor**: bench (2 seats), potted palm, trash bin, fountain (static basin in sprite, water in `live`),
  golden shopping-bag statue.
- **Machines**: vending machine, ATM (screen glow in `live`).
- **Transport**: stairs (3 cells, straight flight with railing), escalator (4 cells, moving steps in
  `live`, glass balustrade, handrail), elevator (2 cells: shaft back wall + rails in `back`; door
  frame + floor indicator in `front`; doors themselves belong to the car drawing). Lower landing is at
  the left unless `flip`.
- `broken: true` → visibly out of order (dim, "OUT OF ORDER" tag); `live` adds sparks/smoke.
- Sprites are cached per (type, level, layer, flip, broken) at 2× resolution. Text needs `FONT` loaded;
  expose `ShopArt.clearCache()` so the UI can call it after web fonts load.

## 6. Simulation (`World`, `Agent/Visitor/Staff`, `Game`)

### 6.1 State shapes (render and UI read these — keep the names)

```js
Game.s = {                      // everything that is saved
  levelKey, mallName, demo,     // demo:true = title-screen attract mode (never saved)
  money, loan, day, minute,     // minute: 0..1440 since midnight
  cols, floors, maxFloors, theme,
  popularity,                   // 0..100
  items: [Item], staff: [StaffRec], ads: [{ key, daysLeft }],
  weather,                      // 'clear' | 'rain' | 'snow'
  event,                        // null | { key }   (today's event, see EVENTS)
  today: { income, visitors, theft, caught, spent }, history: [DayReport],
  objectives: [{ type, target, done }], completed, stars,
  moodLog: [numbers], totals: {...}, sandbox,
}
Item = { id, type, floor, col, w, level, flip, policy,   // policy: -1 cheap | 0 normal | 1 premium
         broken, incomeToday, incomeTotal, servedToday, servedTotal,
         /* runtime, not saved: */ inside: [Visitor], queue: [Visitor], keeperLook }
Game.visitors : Visitor[]      Game.staff : Staff[]
Game.litter   : [{ id, floor, x, kind }]
Game.shafts   : [{ col, x, lo, hi, broken, car: { y, floor, state, doors, riders: [Agent] }, waiting: [...] }]
Game.bus      : null | { x, state: 'arriving'|'stopped'|'leaving' }   // drives along the road, stops at BUS_STOP_X
Game.fx       : [{ kind, x, y, text, color, t, life }]   // kind: 'money' | 'text' | 'coin' | 'heart' | 'spark' | 'smoke' | 'star' | 'puff'
                                                         // sim pushes, sim ages (t += dt) and removes when t > life; render only draws
```

Every agent (visitor or staff) exposes for rendering:
`id, kind ('visitor'|'staff'), type (visitor type or staff kind), look, name, floor, x, y, dir (±1),
moving, phase, scale, hidden, depth (0 = corridor, 1 = inside a shop → drawn slightly higher/smaller),
sit, action, bubble (null | { icon, t }), mood, bags, carry, riding (null|'esc'|'elev'), fleeing`.
Visitors also expose `cash, wishes (array), needs (object), thief, vip`. Staff: `level, assign (floor|null), task`.

### 6.2 `World`

```js
World.floorY(f)  World.cellX(col)  World.colAt(x)  World.floorAt(y)  World.BW()
World.itemX(item) World.itemCX(item)            // left edge / centre in world px
World.itemAt(floor, col)                         // Item | null
World.canPlace(type, floor, col, flip)           // { ok, reason }
World.backAt(f, c) / World.frontAt(f, c)        // stairs and escalators sit on a front layer: they may stand in front of shops (not elevators); itemAt returns back || front
World.spotX(item, i)                             // world x of customer spot i (0..cap-1) inside a shop
World.path(fromFloor, fromX, toFloor, toX)       // array of steps or null if unreachable
World.reachable(floor)                           // can a visitor get from the ground floor to `floor`?
World.rebuild()                                  // recompute grid, connectors, shafts after any change
```

Placement rules: inside bounds; all cells free; `floor < floors`. Stairs/escalators need
`floor + 1 < floors` (a floor above to arrive on) and connect `floor` ↔ `floor+1` in both directions.
Elevator sections in the same column on consecutive floors merge into one shaft with one car.
Pathfinding is a small Dijkstra over floors using connectors (cost = walking + riding + expected
waiting, elevators with long queues cost more). A broken escalator still works as slow stairs; a
broken elevator is unusable.

Elevator car: real simulation — capacity `ITEMS.elevator.carCap`, moves between floors at
`ITEMS.elevator.speed` floors/s, SCAN-style: keeps direction while there are calls ahead, stops where
riders get off or people wait, doors open ~1 s (`car.doors` animates 0→1→0). Waiting agents stand by
the door; riders stand inside the car and move with `car.y`.

### 6.3 Visitors

Lifecycle: arrive on the street (walk in from either side, or hop off the bus) → enter → repeat
{ decide → travel → queue if full → take a spot inside → be served → pay } → leave.

- Each has `needs` (0..100, growing at `NEEDS[k].rate × type multiplier × event multiplier`) and a
  `wishes` shopping list drawn from the type's `wishes` weights (`nWishes` range), a cash budget,
  `mood` (starts ~60) and patience.
- **Decide**: desires = needs above `TUNE.NEED_AT` + remaining wishes, most urgent first (with a
  little randomness). For a desire, candidate items are those whose `serves`/`sells` matches, are
  not broken, affordable, and reachable (`World.path`). Score by closeness, level, tier fit
  (`tierLove`), price policy, queue length, floor appeal. No candidate → mood drops (more for
  `bladder`), show a `question` bubble, record it in `Game.missing[key]++`, drop that desire.
- Low on cash and wants more → use a reachable ATM once or twice (`+rand(40,120)`).
- `energy` high and a free bench → sit and rest.
- **Queue**: if the shop is full, line up beside its entrance; give up after patience runs out (mood −).
- **Inside**: walk to `World.spotX`, set `depth = 1`, `action` from the item, `sit` if the item says so,
  `hidden` if `hide`. After `time` seconds (faster at higher level): pay `Game.priceOf(item)`, reduce
  the needs in `serves` / remove the wish, mood up (level, tier fit, policy), `bags++` for stores,
  maybe drop litter (`litter` chance × event multiplier; a bin within `TUNE.BIN_RADIUS` on that floor
  prevents ~80 %). Push a `money` fx (`+$12`) and call `Game.earn`.
- Mood also reacts to surroundings about once a second: nearby litter (−), decor appeal nearby (+),
  mascot nearby (+), long elevator waits (−), broken things (−).
- **Leave** when: nothing left to want, out of cash, stayed too long, mood very low, or the mall is
  closing. On exit record mood in `Game.s.moodLog` (keep last 80) and count the visit.
- **Thieves** (`TUNE.THIEF_RATE`, only above `THIEF_MIN_POP`, × event): look normal, go to a store,
  "browse", then: guard within `GUARD_DETER` px on that floor → give up and leave; else steal the
  item price (money −, `today.theft +=`), set `fleeing = true`, `carry = 'swag'`, run for the exit at
  1.7× speed. Caught if a guard gets within `GUARD_CATCH` px, or the player clicks them
  (`Game.catchThief`): money back + $50, small popularity bump, `star` fx.
- **Critic** (`EVENTS.critic`): one `vip` visitor arrives around noon, tours 4–5 spots across floors,
  then leaves; result depends on average mood, litter and broken items seen → popularity +6 / 0 / −4
  with a toast.
- Cap concurrent visitors at `MAX_VIS_BASE + cols*floors*MAX_VIS_PER_CELL`.

### 6.4 Staff

- **Janitor**: walks to the nearest litter (within its assigned floor, if any) and removes it; idles by wandering.
- **Guard**: patrols; deters theft nearby; chases any fleeing thief it can reach.
- **Technician**: walks to broken items and repairs them (takes ~8 s, faster per level).
- **Mascot**: wanders where the crowds are; visitors nearby get a mood trickle (kids double), shows `cheer`.
- Levels 1–3 (`Game.train`): +25 % speed / effect per level, salary ×1.2 per level.
  `assign` restricts a staff member to one floor (`null` = whole mall).

### 6.5 Economy and time

- Time: `minute += dt * TUNE.MIN_PER_SEC`. Open `OPEN_H`–`CLOSE_H`. After closing nobody arrives and
  visitors head home. While closed and empty, time runs `NIGHT_SPEED` × faster. Midnight = day end.
- **Arrivals per game hour** = `(ARR_BASE + popularity × ARR_PER_POP) × dayCurve(hour) × (1 + ad boosts)
  × event.arrivals`; lunch and early-evening peaks. A share (`BUS_SHARE`) arrives in groups by bus.
  Type picked by `weight` (respecting `minPop`, × event `typeMult`).
- **Price**: `price × (1 + 0.25 (level−1)) × policy factor` (cheap 0.8 / normal 1 / premium 1.25).
  Capacity `× (1 + 0.4 (level−1))`, service time `× (1 − 0.1 (level−1))`.
- **Popularity** moves slowly (`POP_SMOOTH`) towards a target built from: average mood of recent
  leavers (largest part), variety of needs/wishes covered, decor appeal, minus litter and broken
  items, capped by mall size (`12 + businesses×5 + floors×3`, max 100).
- **Unlocks**: an item/staff/ad is available when `popularity ≥ unlock` (once unlocked it stays
  unlocked for that save — keep a `s.unlocked` map). Sandbox: everything unlocked.
- **Midnight bills**: item upkeep (`× (1 + 0.5 (level−1))`), salaries, building upkeep
  (`floors × cols × FLOOR_UPKEEP_PER_CELL`), loan interest. Build a `DayReport`
  `{ day, income, upkeep, salaries, building, interest, theft, caught, expenses, profit, visitors, mood, popularity, missing: [[key,count]...top 3] }`,
  push to history (keep 30), reset daily counters, tick ads, roll tomorrow's event
  (`EVENT_CHANCE` from day 3, respecting `minPop`; `snow` theme has snow weather most days), autosave.
- **Loans**: `Game.borrow` in `LOAN_STEP` steps up to `Game.loanLimit()` (10 000 + 5 000 × level index).
- **Bankrupt** when `money < BANKRUPT_AT` at day end.
- **Breakdowns**: breakable items roll `breakable × event.breakdown` per day (spread over open hours).
- **Objectives** (`LEVELS[i].objectives`): `shops` = number of businesses, `pop`, `dayIncome` (best
  single-day income incl. today so far), `dayVisitors`, `floors`, `cash`. When all are done →
  `completed = true`, stars: 3 if `day ≤ par`, 2 if `≤ par × 1.5`, else 1; saved to campaign progress;
  the player may keep playing.
- **Advisor tips** (emit `'tip'`, each key at most once per game day): floor with shops but no way
  up; litter piling up with no janitor; thefts with no guard; something broken with no technician;
  many visitors missing a need (name it); queues too long somewhere (suggest upgrade); money low.

### 6.6 `Game` API (used by UI / render)

```js
Game.newGame(levelKey)        Game.startDemo()            // demo = prebuilt lively mall for the title screen
Game.save()  Game.load(levelKey) -> bool  Game.hasSave(levelKey)  Game.deleteSave(levelKey)
Game.progress()               // { [levelKey]: { stars, days } }  campaign progress
Game.levelUnlocked(levelKey)  // first level always; next unlocks when the previous is completed
Game.tick(realDt)             Game.speed (0 paused, 1, 2, 4)   Game.setSpeed(n)
Game.isOpen()  Game.hour()
Game.on(fn)                   // fn(type, data). Types: 'change' (state changed, refresh panels), 'toast' {text, kind:'info'|'good'|'bad'},
                              // 'tip' {key, text}, 'event' {key, title, text}, 'dayEnd' report, 'objective' {text},
                              // 'levelComplete' {stars, day}, 'bankrupt', 'sfx' name
// queries
Game.isUnlocked(kind, key)    // kind: 'item' | 'staff' | 'ad'  -> bool
Game.priceOf(item)  Game.capOf(item)  Game.timeOf(item)
Game.upgradeCost(item)  Game.sellValue(item)  Game.repairCost(item)
Game.floorCost()  Game.loanLimit()  Game.bills()   // { upkeep, salaries, building, interest, total }
Game.objectives()             // [{ text, valueText, progress (0..1), done }]
Game.adBoost()  Game.maxVisitors()
// actions -> { ok, reason }   (they spend money, emit 'change' and 'sfx')
Game.build(type, floor, col, flip)   Game.demolish(item)   Game.upgrade(item)
Game.setPolicy(item, p)  Game.repair(item)  Game.addFloor()
Game.hire(kind)  Game.fire(staffId)  Game.train(staffId)  Game.assign(staffId, floorOrNull)
Game.runAd(key)  Game.borrow(amount)  Game.repay(amount)
Game.cleanLitter(id)  Game.catchThief(visitor)  Game.rename(name)
```

`'sfx'` names: `click build demolish upgrade coin error hire alert day win lose repair catch tick open close`.

Saves: `localStorage['topfloor.save.' + levelKey]` and `localStorage['topfloor.progress']`, always in
try/catch. Runtime agents are not saved (visitors are simply re-spawned; staff rebuilt from `s.staff`).

### 6.7 `tools/simtest.js`

A Node script (`node tools/simtest.js`) that loads util/data/world/agents/sim into one `vm`
context with tiny stubs for `Art.makeLook` and `ShopArt.escEnds`, runs an auto-builder for ~15 game
days on two levels, and asserts: no exceptions, no NaN in money/popularity/positions, visitors get
served, popularity rises, the level-1 objectives are reachable with sensible play, elevators and
escalators move people, save → load round-trips.

## 7. `Sfx` (js/audio.js)

WebAudio only, everything synthesised. `Sfx.unlock()` (call on first user gesture), `Sfx.play(name)`
(names above; `coin` must be throttled and pitch-varied so 20 sales/second is pleasant),
`Sfx.setSound(bool)`, `Sfx.setMusic(bool)`, `Sfx.soundOn`, `Sfx.musicOn` (persist both in
localStorage, try/catch). Music: a gentle, original generative loop (soft mallet/electric-piano
tones over a slow chord cycle, light percussion), quiet by default, different feel at night.
Never throw if WebAudio is unavailable.

## 8. `Render` (js/render.js)

```js
Render.init(canvas)  Render.resize()  Render.draw(dt)       // draw() renders the whole frame from Game state
Render.cam = { x, y, zoom }          // world point at the screen centre
Render.screenToWorld(px, py) -> { x, y }     Render.worldToScreen(x, y) -> { x, y }   // CSS pixels
Render.pan(dxCss, dyCss)  Render.zoomAt(pxCss, pyCss, factor)  Render.fit()  Render.focus(x, y)
Render.pick(px, py)                  // -> { kind: 'visitor'|'staff'|'litter'|'item'|'cell'|'none', ref, floor, col }
                                     //    priority: fleeing thief > litter > staff > visitor > item > empty cell
Render.ghost = null | { type, floor, col, flip }   // placement preview (render asks World.canPlace for colour)
Render.selected = null | { kind, ref }             // highlighted thing
Render.cinematic = false             // true on the title screen: slow automatic pan, no HUD markers
```

Frame layers, back to front:
1. Sky gradient by time of day (dawn / day / dusk / night) and theme; sun and moon on arcs; stars;
   drifting clouds.
2. Themed backdrop with parallax: `meadow` (rolling hills, trees, cottages), `harbor` (sea horizon,
   sailboats, lighthouse), `desert` (mesas, cacti, warm haze), `snow` (white peaks, pines, snowy
   ground), `city` (layered skyline with lit windows at night, a few neon signs).
3. Street: ground, sidewalk, road with lane marks, ambient cars (`Art.car`) driving both ways, the bus
   (`Game.bus`), bus stop shelter at `BUS_STOP_X`, lamp posts (lit at night), trees/bushes per theme.
4. Building: side walls with glass entrance doors on the ground floor, slabs, per-floor back wall
   and corridor floor tiles for empty cells, floor numbers at the left; then per item: `back` sprite →
   `ShopArt.live` → shopkeeper (`Art.person` with `item.keeperLook`, at `ITEMS[type].keeper`) → `front`
   sprite. Elevator cars with riders inside. Then customers inside shops (`depth = 1`), litter,
   corridor agents sorted by x, thought bubbles, fx (floating `+$` text, coins, hearts, smoke…).
   Roof: parapet, a sign with `mallName`, rooftop units; when another floor can be added, a faint
   dashed outline of the next floor.
5. Overlays: placement ghost (the item's own sprite, tinted green/red, plus bin/decor radius hint),
   selection outline, broken-item warning markers, queue visualisation is just the people.
6. Weather particles (rain / snow) and night lighting (darken outside, warm glow from the mall, lit
   lamp posts). The mall interior stays bright at night.

Camera: zoom 0.45–2.5, clamped so the building stays in view; `fit()` frames the whole building.
Sharp on HiDPI (`devicePixelRatio`). Must hold 60 fps with ~250 agents (cache static sprites).

## 9. UI (index.html, css/style.css, js/ui.js, js/main.js)

DOM overlays above a full-window canvas. Font: Fredoka from Google Fonts (with fallbacks). Chunky,
rounded, friendly: cream panels (`#fff7e6`), plum outlines (`#3b2f45`), teal `#2ec4b6`, coral
`#ff6b6b`, sunny yellow `#ffd23f`; buttons with a darker bottom edge that depress on click. Icons via
`Art.iconURL`, item previews via `ShopArt.thumb`. Works from 1024×640 up; usable on a tablet.

Screens / pieces:
- **Title** (over the live demo mall, `Render.cinematic = true`): logo, Continue (if any save),
  Campaign, Free Build, How to play, sound + music toggles.
- **Campaign select**: one card per level (theme-coloured, name, blurb, objectives, stars earned,
  locked state), Continue / Restart per level.
- **HUD top**: money (animates on change), popularity bar (0–100), visitors now, day + clock +
  open/closed + weather/event chip, speed buttons (pause, 1×, 2×, 4×), buttons for Goals, Finance,
  Menu.
- **Build bar bottom**: category buttons (Food, Stores, Fun, Services, Decor, Transport) + Staff +
  Marketing + Add Floor (shows cost). Opening a category shows a tray of cards: thumbnail, name,
  cost, size, what it serves, lock with required popularity. Hover/long-press shows the description.
- **Placement**: pick a card → ghost follows the pointer; click to place (stays in placement mode so
  several can be placed; Esc / right-click / tapping the card again cancels); `R` flips stairs/escalators.
- **Inspector** (click things): item → name, level stars, today's income and customers, people inside
  / queue, price with policy toggle (Cheap / Normal / Premium), Upgrade (cost), Repair if broken,
  Demolish (refund shown, confirm). Visitor → name, type, mood face, cash, needs bars, wish list.
  Staff → level, Train, floor assignment, Fire. Clicking litter cleans it; clicking a fleeing thief
  catches them.
- **Panels / modals**: Staff (hire cards + roster), Marketing (ads), Finance (today, bills forecast,
  loan borrow/repay, 14-day income bar chart drawn on a small canvas), Goals (objectives with progress
  bars), Day report (income/expenses/profit, visitors, mood, what visitors could not find), Level
  complete (stars, Next level / Keep playing), Bankrupt, Menu (resume, save, sound, music, how to
  play, quit to title).
- **Toasts & tips**: stack of short messages; advisor tips show with a small advisor portrait
  (use `Art.person` with a `keeper` look on a tiny canvas); event banner at day start.
- **Input**: drag to pan (mouse or one finger), wheel / pinch to zoom at the pointer, WASD/arrows pan,
  `Space` pause, `1 2 3` speed, `Esc` cancel/close, `F` fit view.
- All sounds through `Sfx.play` (listen to Game `'sfx'` plus UI clicks). Call `Sfx.unlock()` on first click.
- `main.js`: wait for fonts (max ~1.5 s) → `ShopArt.clearCache()` → `Game.startDemo()` → title;
  `requestAnimationFrame` loop calling `Game.tick(dt)` (dt clamped to 0.1) and `Render.draw(dt)`.
  Autosave on `visibilitychange`/`beforeunload` (never in demo). No `alert/confirm/prompt` — use
  in-page dialogs. `localStorage` always in try/catch. Expose `window.Game/Render/UI` for debugging.
- `index.html` head must keep: `<title>Topfloor</title>` followed by a
  `<meta name="claude:search" content="...">` describing the game in 2–4 plain sentences.
