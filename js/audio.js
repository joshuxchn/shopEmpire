'use strict';
// ============================================================
// audio.js — Sfx: every sound in Topfloor, synthesised live with
// WebAudio. No samples, no files. Everything is a silent no-op until
// Sfx.unlock() is called from a user gesture, and nothing here throws
// when WebAudio is missing or blocked.
//
//   Sfx.unlock()          create / resume the AudioContext (first click)
//   Sfx.play(name)        click build demolish upgrade coin error hire alert
//                         day win lose repair catch tick open close
//   Sfx.setSound(bool)    Sfx.soundOn      (persisted)
//   Sfx.setMusic(bool)    Sfx.musicOn      (persisted)
//   Sfx.setNight(bool)    calmer music variant (null = follow Game clock)
// ============================================================

const Sfx = (function () {
  const LS_SOUND = 'topfloor.sound', LS_MUSIC = 'topfloor.music';
  const SFX_VOL = 0.7, MUSIC_VOL = 0.42;

  function lsGet(k, def) {
    try {
      if (typeof localStorage === 'undefined') return def;
      const v = localStorage.getItem(k);
      return v === null ? def : v === '1';
    } catch (e) { return def; }
  }
  function lsSet(k, v) {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(k, v ? '1' : '0'); } catch (e) { /* ignore */ }
  }
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ----------------------------------------------------------
  // Synth kit. A "kit" binds a context and an output node, so the same
  // voices can render into the live context or an OfflineAudioContext.
  // ----------------------------------------------------------
  function makeKit(ctx, out) {
    const K = { ctx, out, live: 0, noiseBuf: null };

    // release a finished voice: disconnect every node of its little chain
    function track(src, nodes) {
      K.live++;
      src.onended = () => {
        K.live--;
        for (const n of nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
      };
    }
    function panned(node, pan, dest) {
      if (pan && ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = Math.max(-1, Math.min(1, pan));
        node.connect(p); p.connect(dest);
        return p;
      }
      node.connect(dest);
      return null;
    }
    // percussive envelope: quick attack, exponential decay
    function env(param, t, peak, a, d) {
      param.setValueAtTime(0.0001, t);
      param.linearRampToValueAtTime(peak, t + a);
      param.exponentialRampToValueAtTime(0.0001, t + a + d);
    }

    // plain oscillator note. o: { f, f2 (glide target), glide, type, g, a, d, dest, pan, lp, q, detune }
    K.tone = function (t, o) {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      const dest = o.dest || out;
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(o.f, t);
      if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + (o.glide || (o.a || 0.005) + (o.d || 0.2)));
      if (o.detune) osc.detune.value = o.detune;
      const a = o.a || 0.005, d = o.d || 0.2;
      env(g.gain, t, o.g || 0.2, a, d);
      const nodes = [osc, g];
      let head = g;
      if (o.lp) {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass'; f.frequency.value = o.lp; f.Q.value = o.q || 0.7;
        g.connect(f); head = f; nodes.push(f);
      }
      osc.connect(g);
      const p = panned(head, o.pan, dest);
      if (p) nodes.push(p);
      osc.start(t); osc.stop(t + a + d + 0.05);
      track(osc, nodes);
    };

    // two-operator FM voice: soft electric piano (ratio 1) or bell (ratio ~3.5)
    // o: { f, ratio, index, idxDecay, g, a, d, dest, pan, vib }
    K.fm = function (t, o) {
      const car = ctx.createOscillator(), mod = ctx.createOscillator();
      const mg = ctx.createGain(), g = ctx.createGain();
      const dest = o.dest || out;
      const f = o.f, a = o.a || 0.004, d = o.d || 1.2;
      car.frequency.setValueAtTime(f, t);
      mod.frequency.setValueAtTime(f * (o.ratio || 1), t);
      const idx = o.index == null ? 1.6 : o.index;
      mg.gain.setValueAtTime(f * idx, t);
      mg.gain.exponentialRampToValueAtTime(Math.max(0.01, f * idx * 0.08), t + (o.idxDecay || 0.35));
      mod.connect(mg); mg.connect(car.frequency);
      if (o.sus) {
        // electric-piano body: strike, settle to a held level, then fade out
        const pk = o.g || 0.1;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(pk, t + a);
        g.gain.exponentialRampToValueAtTime(pk * o.sus, t + a + 0.35);
        g.gain.exponentialRampToValueAtTime(pk * o.sus * 0.35, t + a + d * 0.75);
        g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
      } else env(g.gain, t, o.g || 0.1, a, d);
      car.connect(g);
      const nodes = [car, mod, mg, g];
      const p = panned(g, o.pan, dest);
      if (p) nodes.push(p);
      const end = t + a + d + 0.05;
      car.start(t); mod.start(t); car.stop(end); mod.stop(end);
      track(car, nodes);
      track(mod, []);
    };

    // wooden mallet: sine fundamental + short bright overtone
    K.mallet = function (t, o) {
      K.tone(t, { f: o.f, g: o.g || 0.12, a: 0.003, d: o.d || 0.7, dest: o.dest, pan: o.pan });
      K.tone(t, { f: o.f * 3.98, g: (o.g || 0.12) * 0.35, a: 0.001, d: 0.07, dest: o.dest, pan: o.pan });
    };

    function noiseBuffer() {
      if (K.noiseBuf) return K.noiseBuf;
      const len = Math.floor(ctx.sampleRate * 1.0);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      K.noiseBuf = buf;
      return buf;
    }
    // filtered noise burst. o: { type ('bandpass'|'lowpass'|'highpass'), freq, freq2, q, g, a, d, dest, pan }
    K.noise = function (t, o) {
      const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      const dest = o.dest || out;
      src.buffer = noiseBuffer();
      f.type = o.type || 'bandpass';
      f.frequency.setValueAtTime(o.freq || 2000, t);
      const a = o.a || 0.002, d = o.d || 0.08;
      if (o.freq2) f.frequency.exponentialRampToValueAtTime(o.freq2, t + a + d);
      f.Q.value = o.q || 1;
      env(g.gain, t, o.g || 0.1, a, d);
      src.connect(f); f.connect(g);
      const nodes = [src, f, g];
      const p = panned(g, o.pan, dest);
      if (p) nodes.push(p);
      src.start(t, Math.random() * 0.5); src.stop(t + a + d + 0.05);
      track(src, nodes);
    };
    return K;
  }

  // ----------------------------------------------------------
  // Sound effects. Each takes (kit, t). Pitches are written as MIDI.
  // ----------------------------------------------------------
  const FX = {
    click(K, t) {
      K.tone(t, { f: 1250, f2: 820, glide: 0.04, type: 'sine', g: 0.22, a: 0.002, d: 0.05 });
      K.noise(t, { type: 'highpass', freq: 4000, g: 0.035, d: 0.015 });
    },
    tick(K, t) {
      K.tone(t, { f: 1900, f2: 1500, glide: 0.03, type: 'triangle', g: 0.169, a: 0.001, d: 0.035 });
      K.noise(t, { type: 'bandpass', freq: 3200, q: 4, g: 0.078, d: 0.02 });
    },
    open(K, t) {
      K.noise(t, { type: 'bandpass', freq: 600, freq2: 3000, q: 1.2, g: 0.075, a: 0.06, d: 0.18 });
      K.mallet(t + 0.02, { f: mtof(76), g: 0.15, d: 0.35, pan: -0.15 });
      K.mallet(t + 0.09, { f: mtof(81), g: 0.165, d: 0.5, pan: 0.15 });
    },
    close(K, t) {
      K.noise(t, { type: 'bandpass', freq: 2600, freq2: 550, q: 1.2, g: 0.068, a: 0.04, d: 0.2 });
      K.mallet(t + 0.02, { f: mtof(81), g: 0.15, d: 0.35, pan: 0.15 });
      K.mallet(t + 0.09, { f: mtof(74), g: 0.15, d: 0.5, pan: -0.15 });
    },
    build(K, t) {
      // soft thud of a block landing, then a rising three-note chime
      K.tone(t, { f: 150, f2: 52, glide: 0.16, type: 'sine', g: 0.5, a: 0.003, d: 0.2 });
      K.noise(t, { type: 'lowpass', freq: 700, freq2: 200, g: 0.22, d: 0.12 });
      [72, 76, 79, 84].forEach((m, i) =>
        K.fm(t + 0.09 + i * 0.06, { f: mtof(m), ratio: 3.5, index: 0.6, g: 0.075, d: 0.45 + i * 0.1, pan: -0.2 + i * 0.13 }));
    },
    demolish(K, t) {
      // a gentle crumble: a low thump and a cascade of little debris taps
      K.tone(t, { f: 110, f2: 38, glide: 0.25, type: 'sine', g: 0.45, a: 0.004, d: 0.28 });
      K.noise(t, { type: 'lowpass', freq: 900, freq2: 150, g: 0.25, a: 0.005, d: 0.35 });
      for (let i = 0; i < 9; i++) {
        const dt = 0.04 + i * 0.045 + rnd(0, 0.03);
        K.noise(t + dt, { type: 'bandpass', freq: rnd(500, 1800), q: rnd(3, 7), g: 0.12 * (1 - i / 11), d: rnd(0.03, 0.07), pan: rnd(-0.5, 0.5) });
      }
      K.tone(t + 0.05, { f: mtof(55), f2: mtof(48), glide: 0.3, type: 'triangle', g: 0.06, d: 0.35, lp: 900 });
    },
    upgrade(K, t) {
      // sparkle arpeggio climbing two octaves, with tiny glints on top
      const notes = [72, 76, 79, 83, 84, 88, 91];
      notes.forEach((m, i) =>
        K.fm(t + i * 0.045, { f: mtof(m), ratio: 3.5, index: 0.8, g: 0.108, d: 0.35 + i * 0.05, pan: -0.45 + i * 0.15 }));
      for (let i = 0; i < 5; i++)
        K.tone(t + 0.12 + i * 0.05 + rnd(0, 0.02), { f: mtof(96 + [0, 4, 7, 12, 7][i]), type: 'sine', g: 0.045, d: 0.12, pan: rnd(-0.7, 0.7) });
    },
    coin(K, t) {
      // bright two-step blip; base pitch picked from a pentatonic set
      const base = 83 + [0, 2, 4, 7, 9, 12][Math.floor(Math.random() * 6)];
      const pan = rnd(-0.35, 0.35);
      K.tone(t, { f: mtof(base), type: 'triangle', g: 0.182, a: 0.002, d: 0.06, pan });
      K.tone(t + 0.055, { f: mtof(base + 5), type: 'triangle', g: 0.182, a: 0.002, d: 0.2, pan });
      K.tone(t + 0.055, { f: mtof(base + 17), type: 'sine', g: 0.042, a: 0.002, d: 0.1, pan });
    },
    error(K, t) {
      // soft low "uh-uh"
      K.tone(t, { f: mtof(57), type: 'triangle', g: 0.2, a: 0.01, d: 0.14, lp: 900 });
      K.tone(t, { f: mtof(45), type: 'sine', g: 0.12, a: 0.01, d: 0.14 });
      K.tone(t + 0.17, { f: mtof(53), type: 'triangle', g: 0.2, a: 0.01, d: 0.22, lp: 800 });
      K.tone(t + 0.17, { f: mtof(41), type: 'sine', g: 0.12, a: 0.01, d: 0.22 });
    },
    hire(K, t) {
      // friendly "hi there!": an upward swoop and a warm electric-piano pair
      K.tone(t, { f: mtof(67), f2: mtof(74), glide: 0.09, type: 'sine', g: 0.126, a: 0.01, d: 0.13 });
      K.fm(t + 0.1, { f: mtof(72), ratio: 1, index: 1.4, g: 0.14, d: 0.4, pan: -0.15 });
      K.fm(t + 0.2, { f: mtof(79), ratio: 1, index: 1.4, g: 0.14, d: 0.6, pan: 0.15 });
      K.fm(t + 0.2, { f: mtof(76), ratio: 1, index: 1.0, g: 0.084, d: 0.6 });
    },
    alert(K, t) {
      // two-tone attention chime, repeated, slightly softer the second time
      for (let r = 0; r < 2; r++) {
        const tt = t + r * 0.3, k = r ? 0.75 : 1;
        K.fm(tt, { f: mtof(81), ratio: 2, index: 0.9, g: 0.16 * k, d: 0.2 });
        K.fm(tt + 0.13, { f: mtof(77), ratio: 2, index: 0.9, g: 0.16 * k, d: 0.28 });
      }
    },
    day(K, t) {
      // gentle morning bell with a soft fifth underneath
      K.fm(t, { f: mtof(79), ratio: 3.51, index: 1.1, idxDecay: 1.0, g: 0.156, d: 2.0 });
      K.fm(t + 0.01, { f: mtof(72), ratio: 2.0, index: 0.5, g: 0.078, d: 1.6 });
      K.fm(t + 0.35, { f: mtof(84), ratio: 3.51, index: 0.8, idxDecay: 0.8, g: 0.078, d: 1.6 });
    },
    win(K, t) {
      // short bright fanfare: pickup triplet, held major chord, sparkle
      const brass = (tt, m, d, g, pan) => {
        K.tone(tt, { f: mtof(m), type: 'sawtooth', g, a: 0.02, d, lp: 2200, pan });
        K.tone(tt, { f: mtof(m), type: 'square', g: g * 0.4, a: 0.02, d, lp: 1600, detune: 7, pan });
      };
      brass(t, 67, 0.12, 0.07, -0.2);
      brass(t + 0.11, 72, 0.12, 0.07, 0);
      brass(t + 0.22, 76, 0.12, 0.07, 0.2);
      [72, 76, 79, 84].forEach((m, i) => brass(t + 0.36, m, 0.75, 0.05, -0.3 + i * 0.2));
      K.tone(t + 0.36, { f: mtof(48), type: 'triangle', g: 0.14, a: 0.01, d: 0.7 });
      [88, 91, 96].forEach((m, i) => K.fm(t + 0.45 + i * 0.07, { f: mtof(m), ratio: 3.5, index: 0.6, g: 0.04, d: 0.5 }));
    },
    lose(K, t) {
      // soft descending minor phrase that settles low
      [[69, 0], [65, 0.22], [62, 0.44]].forEach(([m, dt]) =>
        K.fm(t + dt, { f: mtof(m), ratio: 1, index: 1.0, g: 0.1, d: 0.5 }));
      K.tone(t + 0.68, { f: mtof(57), f2: mtof(56), glide: 1.0, type: 'triangle', g: 0.13, a: 0.03, d: 1.0, lp: 1000 });
      K.tone(t + 0.68, { f: mtof(38), type: 'sine', g: 0.14, a: 0.03, d: 1.0 });
    },
    repair(K, t) {
      // ratchet clicks, then a satisfied little "ting"
      for (let i = 0; i < 5; i++)
        K.noise(t + i * 0.055, { type: 'bandpass', freq: 2600 + i * 120, q: 6, g: 0.12, d: 0.025, pan: 0.1 });
      K.tone(t, { f: 180, f2: 140, glide: 0.25, type: 'triangle', g: 0.05, d: 0.25, lp: 700 });
      K.fm(t + 0.3, { f: mtof(86), ratio: 3.5, index: 0.7, g: 0.08, d: 0.5 });
      K.fm(t + 0.3, { f: mtof(79), ratio: 2, index: 0.4, g: 0.04, d: 0.4 });
    },
    catch(K, t) {
      // quick upward swoop and a bouncy "gotcha" pop
      K.tone(t, { f: 330, f2: 1320, glide: 0.12, type: 'sine', g: 0.14, a: 0.005, d: 0.13 });
      K.noise(t + 0.12, { type: 'bandpass', freq: 1200, q: 2, g: 0.12, d: 0.04 });
      K.tone(t + 0.13, { f: mtof(79), type: 'triangle', g: 0.13, d: 0.12 });
      K.tone(t + 0.21, { f: mtof(84), type: 'triangle', g: 0.13, d: 0.28 });
      K.tone(t + 0.13, { f: 120, f2: 60, glide: 0.1, type: 'sine', g: 0.25, d: 0.12 });
    },
  };

  // ----------------------------------------------------------
  // Generative music
  // ----------------------------------------------------------
  // chords as semitone offsets from the key root (major key)
  const CH = {
    I: [0, 4, 7, 11, 14], ii: [2, 5, 9, 12], iii: [4, 7, 11, 14], IV: [5, 9, 12, 16, 19],
    V: [7, 12, 14, 19], vi: [9, 12, 16, 19, 23], IVm: [5, 8, 12, 15],
  };
  const PROGS = [
    ['I', 'vi', 'IV', 'V'], ['IV', 'iii', 'ii', 'I'], ['vi', 'IV', 'I', 'V'],
    ['I', 'iii', 'IV', 'ii'], ['IV', 'I', 'ii', 'V'], ['I', 'IV', 'vi', 'V'],
  ];
  const NIGHT_PROGS = [['I', 'IV', 'I', 'ii'], ['vi', 'IV', 'I', 'V'], ['IV', 'iii', 'ii', 'I'], ['I', 'vi', 'IV', 'IVm']];
  const SCALE = [0, 2, 4, 5, 7, 9, 11];
  const KEYS = [53, 55, 50, 52];        // F, G, D, E (roots near F3)

  const M = {
    on: false, timer: null, bus: null, nextT: 0, step: 0, bar: 0,
    key: 53, prog: PROGS[0], night: false, barNight: false, level: 1, phrase: true, lastNote: 72,
    melOct: 0,
  };

  function chordNow() { return M.prog[Math.floor(M.bar / 2) % 4]; }
  function voiceChord(name) {
    const out = [];
    for (const off of CH[name]) {
      let n = M.key + off;
      while (n < 53) n += 12;
      while (n > 72) n -= 12;
      if (!out.includes(n)) out.push(n);
    }
    return out.sort((a, b) => a - b);
  }
  function pickMelody(chord) {
    const pcs = CH[chord].map(o => (M.key + o) % 12);
    const lo = 67 + M.melOct, hi = 86 + M.melOct;
    const cands = [], weights = [];
    for (let n = lo; n <= hi; n++) {
      const pc = ((n - M.key) % 12 + 12) % 12;
      if (!SCALE.includes(pc)) continue;
      const iv = Math.abs(n - M.lastNote);
      if (iv > 7 || iv === 6) continue;
      let w = pcs.includes(n % 12) ? 3 : 0.8;
      w *= 1 / (1 + iv * 0.35);
      if (iv === 0) w *= 0.4;
      cands.push(n); weights.push(w);
    }
    if (!cands.length) return M.lastNote = 76;
    let r = Math.random() * weights.reduce((s, w) => s + w, 0);
    for (let i = 0; i < cands.length; i++) { r -= weights[i]; if (r <= 0) return M.lastNote = cands[i]; }
    return M.lastNote = cands[cands.length - 1];
  }
  function autoNight() {
    if (A.nightForced !== null) return A.nightForced;
    try {
      if (typeof Game !== 'undefined' && Game && typeof Game.hour === 'function') {
        const h = Game.hour();
        return h < 6.5 || h >= 20.5;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  // start of each 8-bar section: pick arrangement, sometimes change progression/key
  function newSection() {
    const night = M.night;
    const pool = night ? NIGHT_PROGS : PROGS;
    if (Math.random() < 0.6) M.prog = pool[Math.floor(Math.random() * pool.length)];
    if (Math.random() < 0.18) M.key = KEYS[Math.floor(Math.random() * KEYS.length)];
    const maxL = night ? 1 : 3;
    M.level = Math.max(0, Math.min(maxL, M.level + (Math.random() < 0.5 ? -1 : 1)));
    if (!night && M.level === 0 && Math.random() < 0.5) M.level = 1;
    M.melOct = Math.random() < 0.25 ? -5 : 0;
  }

  function scheduleStep(t) {
    const K = A.kit, bus = M.bus;
    const night = M.night;
    const s = M.step % 8;            // eighth note inside the bar
    if (s === 0) M.barNight = night;  // tempo only changes on a bar line
    const stepLen = 60 / (M.barNight ? 58 : 80) / 2;
    if (s === 0) {
      if (M.bar % 8 === 0 || M.freshSection) {
        M.freshSection = false;
        const n = autoNight();
        if (n !== M.night) { M.night = n; setMusicTone(); }
        newSection();
      }
      if (M.bar % 2 === 0) M.phrase = Math.random() < (night ? 0.55 : 0.7);
    }
    const chord = chordNow();
    const newChord = M.bar % 2 === 0 && s === 0;
    const notes = voiceChord(chord);
    const hum = () => rnd(0, 0.012);

    // electric-piano chord
    if (newChord) {
      notes.forEach((n, i) => K.fm(t + i * (night ? 0.035 : 0.012) + hum(),
        { f: mtof(n), ratio: 1, index: night ? 0.9 : 1.3, g: 0.055, sus: 0.45, a: 0.006, d: night ? 8.5 : 6.2, dest: bus.dry, pan: -0.3 + 0.6 * i / notes.length }));
    } else if (s === 0) {
      // second bar of the chord: a softer re-voicing so the harmony never drops out
      notes.slice(1).forEach((n, i) => K.fm(t + i * 0.03 + hum(),
        { f: mtof(n), ratio: 1, index: 0.8, g: 0.032, sus: 0.5, a: 0.01, d: night ? 5 : 4, dest: bus.dry, pan: 0.3 - 0.6 * i / notes.length }));
    } else if (!night && M.level >= 2 && (s === 3 || s === 6) && Math.random() < 0.5) {
      notes.slice(1).forEach(n => K.fm(t + hum(), { f: mtof(n), ratio: 1, index: 1.0, g: 0.03, d: 0.9, dest: bus.dry }));
    } else if (M.level === 1 && s % 2 === 1 && Math.random() < (night ? 0.25 : 0.35)) {
      // gentle broken-chord murmur
      const n = notes[Math.floor(Math.random() * notes.length)] + 12;
      K.mallet(t + hum(), { f: mtof(n), g: 0.03, d: 0.5, dest: bus.wet, pan: rnd(-0.5, 0.5) });
    }

    // bass
    const root = ((M.key + CH[chord][0]) - 36) % 12 + 36;
    if (s === 0) K.tone(t, { f: mtof(root), type: 'triangle', g: night ? 0.12 : 0.15, a: 0.02, d: night ? 2.8 : 1.4, lp: 500, dest: bus.dry });
    else if (!night && M.level >= 1 && s === 5 && Math.random() < 0.6)
      K.tone(t, { f: mtof(root + (Math.random() < 0.5 ? 7 : 12)), type: 'triangle', g: 0.1, a: 0.02, d: 0.7, lp: 500, dest: bus.dry });

    // melody
    if (M.phrase) {
      const p = night ? (s % 2 ? 0.06 : s % 4 === 0 ? 0.35 : 0.2) : (s % 2 ? 0.22 : s % 4 === 0 ? 0.55 : 0.4);
      if (Math.random() < p) {
        const n = pickMelody(chord);
        K.mallet(t + hum(), { f: mtof(n), g: night ? 0.06 : 0.075, d: night ? 1.4 : 0.9, dest: bus.wet, pan: rnd(-0.25, 0.25) });
      }
    }

    // light percussion
    if (!night) {
      if (M.level >= 1) K.noise(t + hum(), { type: 'highpass', freq: 7000, g: s % 2 ? 0.035 : 0.018, d: 0.035, dest: bus.dry, pan: 0.3 });
      if (M.level >= 2 && (s === 0 || (s === 4 && M.level >= 3)))
        K.tone(t, { f: 110, f2: 45, glide: 0.12, type: 'sine', g: 0.22, a: 0.003, d: 0.16, dest: bus.dry });
      if (M.level >= 3 && (s === 2 || s === 6))
        K.noise(t + hum(), { type: 'bandpass', freq: 1700, q: 3, g: 0.05, d: 0.05, dest: bus.dry, pan: -0.2 });
    } else if (M.level >= 1 && s % 2 === 1 && Math.random() < 0.5) {
      K.noise(t + hum(), { type: 'highpass', freq: 8000, g: 0.012, d: 0.05, dest: bus.dry, pan: rnd(-0.4, 0.4) });
    }

    M.step++;
    if (M.step % 8 === 0) M.bar++;
    return stepLen;
  }

  function setMusicTone() {
    if (!M.bus || !A.ctx) return;
    const t = A.ctx.currentTime;
    M.bus.lp.frequency.setTargetAtTime(M.night ? 1500 : 3800, t, 1.5);
    M.bus.delay.delayTime.setTargetAtTime(M.night ? 0.776 : 0.5625, t, 0.5);
  }

  function buildMusicBus(ctx, dest) {
    const gain = ctx.createGain(), lp = ctx.createBiquadFilter();
    const dry = ctx.createGain(), wet = ctx.createGain();
    const delay = ctx.createDelay(1.5), fb = ctx.createGain(), dlp = ctx.createBiquadFilter(), send = ctx.createGain();
    lp.type = 'lowpass'; lp.frequency.value = M.night ? 1500 : 3800; lp.Q.value = 0.5;
    gain.gain.value = 0;
    dry.connect(lp); wet.connect(lp);
    // echo on melody: dotted-eighth-ish delay, darkened feedback
    wet.connect(send); send.gain.value = 0.35;
    send.connect(delay); delay.delayTime.value = M.night ? 0.776 : 0.5625;   // dotted eighth
    delay.connect(dlp); dlp.type = 'lowpass'; dlp.frequency.value = 2200;
    dlp.connect(fb); fb.gain.value = 0.35; fb.connect(delay);
    dlp.connect(lp);
    lp.connect(gain); gain.connect(dest);
    return { gain, lp, dry, wet, delay, all: [gain, lp, dry, wet, delay, fb, dlp, send] };
  }

  function startMusic() {
    if (M.on || !A.ctx || A.ctx.state !== 'running' || !A.musicOn || A.hidden) return;
    const ctx = A.ctx;
    M.on = true;
    M.night = autoNight();
    M.bus = buildMusicBus(ctx, A.master);
    M.bus.gain.gain.setValueAtTime(0, ctx.currentTime);
    M.bus.gain.gain.linearRampToValueAtTime(MUSIC_VOL, ctx.currentTime + 2.5);
    M.step = 0; M.bar = 0; M.level = 1;
    M.prog = (M.night ? NIGHT_PROGS : PROGS)[Math.floor(Math.random() * 3)];
    M.nextT = ctx.currentTime + 0.1;
    const pump = () => {
      if (!M.on || !A.ctx) return;
      const now = A.ctx.currentTime;
      if (M.nextT < now - 0.3) M.nextT = now + 0.05;      // timer was stalled: skip, don't burst
      let guard = 0;
      while (M.nextT < now + 0.2 && guard++ < 16) {
        try { M.nextT += scheduleStep(M.nextT); } catch (e) { M.nextT += 0.3; A._errors++; A._lastError = e; }
      }
    };
    pump();
    M.timer = setInterval(pump, 40);
  }

  function stopMusic() {
    if (!M.on) return;
    M.on = false;
    if (M.timer) clearInterval(M.timer);
    M.timer = null;
    const bus = M.bus;
    M.bus = null;
    if (!bus) return;
    try {
      const t = A.ctx.currentTime;
      bus.gain.gain.cancelScheduledValues(t);
      bus.gain.gain.setValueAtTime(bus.gain.gain.value, t);
      bus.gain.gain.linearRampToValueAtTime(0, t + 0.35);
    } catch (e) { /* ignore */ }
    setTimeout(() => { for (const n of bus.all) { try { n.disconnect(); } catch (e) { /* ignore */ } } }, 600);
  }

  // ----------------------------------------------------------
  // Public object
  // ----------------------------------------------------------
  const A = {
    soundOn: lsGet(LS_SOUND, true),
    musicOn: lsGet(LS_MUSIC, true),
    ctx: null, master: null, sfxBus: null, kit: null,
    unlocked: false, hidden: false, nightForced: null,
    _lastCoin: 0, _lastPlay: {}, _errors: 0, _lastError: null,

    unlock() {
      try {
        if (!this.ctx) {
          const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
          if (!AC) return;
          const ctx = new AC();
          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = -12; comp.knee.value = 8; comp.ratio.value = 10;
          comp.attack.value = 0.003; comp.release.value = 0.2;
          const master = ctx.createGain();
          master.gain.value = 0.9;
          master.connect(comp); comp.connect(ctx.destination);
          const sfxBus = ctx.createGain();
          sfxBus.gain.value = SFX_VOL;
          sfxBus.connect(master);
          this.ctx = ctx; this.master = master; this.sfxBus = sfxBus;
          this.kit = makeKit(ctx, sfxBus);
        }
        this.unlocked = true;
        const after = () => { if (this.musicOn) startMusic(); };
        if (this.ctx.state !== 'running' && !this.hidden) {
          const p = this.ctx.resume();
          if (p && p.then) p.then(after, () => {});
        } else after();
      } catch (e) { /* audio unavailable: stay silent */ }
    },

    play(name) {
      try {
        if (!this.soundOn || !this.ctx || this.ctx.state !== 'running') return;
        const fx = FX[name];
        if (!fx || !Object.prototype.hasOwnProperty.call(FX, name)) return;
        const now = this.ctx.currentTime;
        if (name === 'coin') {
          if (now - this._lastCoin < 0.125) return;     // at most ~8 per second
          this._lastCoin = now;
        } else {
          // the same effect fired several times in one frame plays once
          if (now - (this._lastPlay[name] || -1) < 0.05) return;
          this._lastPlay[name] = now;
        }
        if (this.kit.live > 400) return;                  // safety valve
        fx(this.kit, now + 0.005);
      } catch (e) { /* never throw */ }
    },

    setSound(on) {
      this.soundOn = !!on;
      lsSet(LS_SOUND, this.soundOn);
    },

    setMusic(on) {
      this.musicOn = !!on;
      lsSet(LS_MUSIC, this.musicOn);
      try { if (this.musicOn) { if (this.unlocked) this.unlock(); } else stopMusic(); } catch (e) { /* ignore */ }
    },

    // true / false forces the calm night variant on or off; null follows the Game clock
    setNight(on) {
      this.nightForced = on === null || on === undefined ? null : !!on;
      const n = autoNight();
      if (M.on && n !== M.night) {
        M.night = n;
        setMusicTone();
        M.freshSection = true;          // new mood takes over at the next bar
      }
    },

    get musicPlaying() { return M.on; },
    get liveVoices() { return this.kit ? this.kit.live : 0; },

    // test hooks: render an effect / a stretch of music into any (offline) context
    _fx: FX,
    _makeKit: makeKit,
    _renderMusic(ctx, dest, seconds, night) {
      const saved = Object.assign({}, M), savedKit = A.kit, savedForced = A.nightForced;
      try {
        A.kit = makeKit(ctx, dest);
        A.nightForced = !!night;
        M.bus = buildMusicBus(ctx, dest);
        M.bus.gain.gain.value = MUSIC_VOL;
        M.night = !!night; M.step = 0; M.bar = 0; M.level = 1;
        let t = 0.05;
        while (t < seconds) t += scheduleStep(t);
        return A.kit;
      } finally {
        Object.assign(M, saved);
        A.kit = savedKit; A.nightForced = savedForced;
      }
    },
  };

  function onVisibility() {
    try {
      A.hidden = document.visibilityState === 'hidden';
      if (!A.ctx) return;
      if (A.hidden) {
        stopMusic();
        setTimeout(() => { try { if (A.hidden && A.ctx.state === 'running') A.ctx.suspend(); } catch (e) { /* ignore */ } }, 450);
      } else if (A.unlocked) {
        A.unlock();
      }
    } catch (e) { /* ignore */ }
  }
  try {
    if (typeof document !== 'undefined' && document.addEventListener) {
      A.hidden = document.visibilityState === 'hidden';
      document.addEventListener('visibilitychange', onVisibility);
    }
  } catch (e) { /* ignore */ }

  return A;
})();
