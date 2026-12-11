'use strict';
// ============================================================
// main.js — boot and frame loop.
//   wait for web fonts (at most ~1.5 s) -> ShopArt.clearCache() -> Game.startDemo() -> title screen;
//   requestAnimationFrame loop: Game.tick(dt) + Render.draw(dt) + UI.update(dt).
//   Autosave when the tab is hidden or closed (never in the demo).
// ============================================================

(function () {
  window.Game = Game;
  window.Render = Render;
  window.UI = UI;

  function waitFonts(maxMs) {
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      setTimeout(finish, maxMs);
      try {
        if (document.fonts && document.fonts.load) {
          Promise.all([
            document.fonts.load('600 16px "Fredoka"'),
            document.fonts.load('700 16px "Fredoka"'),
          ]).then(() => (document.fonts.ready || Promise.resolve())).then(finish, finish);
        } else finish();
      } catch (e) { finish(); }
    });
  }

  function autosave() {
    try { if (Game.s && !Game.s.demo && !Game.s.bankrupt) Game.save(); } catch (e) { /* never block unload */ }
  }

  let last = 0, running = false;
  function frame(now) {
    requestAnimationFrame(frame);
    let dt = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    if (!(dt > 0)) dt = 1 / 60;
    dt = Math.min(dt, 0.1);
    try { Game.tick(dt); } catch (e) { console.error(e); }
    try { Render.draw(dt); } catch (e) { console.error(e); }
    try { UI.update(dt); } catch (e) { console.error(e); }
  }

  async function boot() {
    const canvas = document.getElementById('game');
    try { Render.init(canvas); } catch (e) { console.error(e); }
    UI.init();
    await waitFonts(1500);
    try { ShopArt.clearCache(); } catch (e) { /* ignore */ }
    try { if (Render.clearCache) Render.clearCache(); } catch (e) { /* ignore */ }
    try { Game.startDemo(); } catch (e) { console.error(e); }
    try { Render.resize(); Render.fit(); } catch (e) { console.error(e); }
    UI.showTitle();
    if (!running) { running = true; requestAnimationFrame(frame); }
  }

  window.addEventListener('resize', () => { try { Render.resize(); } catch (e) { /* ignore */ } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') autosave(); });
  window.addEventListener('beforeunload', autosave);
  window.addEventListener('pagehide', autosave);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
