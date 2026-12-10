// ============================================================
// Boot + main loop
// ============================================================
(function () {
  const firstTime = !G.hasSave();
  G.start(false);
  R.init(document.getElementById('view'));
  R.scrollToBottom();
  UI.init();
  UI.renderPanel();
  if (firstTime) UI.showMenu();
  else UI.toast('📂 Loaded your saved mall');

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    G.tick(dt);
    R.draw(dt);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Autosave every 30 seconds and when leaving
  setInterval(() => G.save(), 30000);
  window.addEventListener('beforeunload', () => G.save());

  // Expose for debugging in the console
  window.G = G; window.R = R; window.UI = UI;
})();
