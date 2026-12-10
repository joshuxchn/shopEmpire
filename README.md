# Plaza Builder

An original mall-management game for the browser (plain HTML/JS, no build step).
Build shops on several floors, keep visitors happy, hire staff, and grow to a 5-star rating.

## Run it

```bash
cd plaza
python3 -m http.server 8000
```

Then open http://localhost:8000. (Opening `index.html` directly also works.)

## How it plays

- Visitors arrive from the street with **needs** (hunger, thirst, restroom, fun) and a **shopping list**.
- They walk to shops, use the elevator, queue, pay, and leave with a happiness score.
- Food makes **litter** (janitors and trash bins help). Some visitors are **thieves** (guards catch them nearby).
- Happiness, shop variety, decor and clean floors set the **star rating**, which brings more visitors and unlocks shops.
- Bills (upkeep, salaries, building) are paid at midnight. A daily report shows what visitors couldn't find.
- Saves to the browser automatically (every 30 s, each midnight, and on close).

Keys: `Space` pause, `1`–`4` speed, `Esc` cancel building, mouse wheel / drag to scroll.

## Where to change things

| File | What's in it |
|---|---|
| `js/config.js` | All numbers: shops, prices, costs, unlocks, staff, ads, elevator, goals. Start here to rebalance or add a shop. |
| `js/world.js` | Grid layout and helper functions (prices by level, floor cost). |
| `js/agents.js` | Visitor and staff behaviour (needs, choosing shops, queues, elevator rides). |
| `js/game.js` | Main simulation: spawning, money, rating, day end, saving/loading. |
| `js/render.js` | Everything drawn on the canvas. |
| `js/ui.js` | Side panel, shop info box, pop-ups, mouse and keyboard. |

To add a new shop, add an entry to `SHOPS` in `js/config.js`. If it serves something new, add that to `NEEDS` or `GOODS` too.
The debug console has `G` (game), `R` (renderer) and `UI` available, e.g. `G.state.money = 99999`.
