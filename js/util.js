'use strict';
// ============================================================
// util.js — small helpers shared by every file. No DOM access.
// ============================================================

const TAU = Math.PI * 2;

function rand(a, b) {
  if (a === undefined) return Math.random();
  if (b === undefined) return Math.random() * a;
  return a + Math.random() * (b - a);
}
function randInt(a, b) { return Math.floor(a + Math.random() * (b - a + 1)); }
function chance(p) { return Math.random() < p; }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
// Move v towards target by at most delta
function approach(v, target, delta) {
  return v < target ? Math.min(target, v + delta) : Math.max(target, v - delta);
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
// Weighted pick. Accepts {key: weight} (returns key) or [[item, weight], ...] (returns item).
function wpick(table) {
  const entries = Array.isArray(table) ? table : Object.entries(table);
  let total = 0;
  for (const e of entries) total += Math.max(0, e[1]);
  if (total <= 0) return entries.length ? entries[0][0] : undefined;
  let r = Math.random() * total;
  for (const e of entries) { r -= Math.max(0, e[1]); if (r <= 0) return e[0]; }
  return entries[entries.length - 1][0];
}

// Deterministic RNG for decoration that must look the same every frame
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

let _uid = 1;
function uid() { return _uid++; }
function setUidFloor(n) { if (n >= _uid) _uid = n + 1; }

function fmtMoney(n) {
  n = Math.round(n);
  return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');
}
// minutes since midnight -> "09:05"
function fmtClock(min) {
  const h = Math.floor(min / 60) % 24, m = Math.floor(min % 60);
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}
function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

// Easing
function easeOut(t) { return 1 - (1 - t) * (1 - t); }
function easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
