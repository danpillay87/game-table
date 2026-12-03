// Word Tiles dictionary: ENABLE (public domain), filtered for children, packed per length.
// has() is a binary search over one fixed-width string, so there is no start-up cost.
import { WORDS } from "./words.generated.js";

export function has(word) {
  const w = String(word).toUpperCase();
  const s = WORDS[w.length];
  if (!s || !/^[A-Z]+$/.test(w)) return false;
  const L = w.length;
  let lo = 0, hi = s.length / L - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x = s.substr(mid * L, L);
    if (x === w) return true;
    if (x < w) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}

// Words that can be made from `letters` ("?" = star tile, any letter), optionally also using every
// letter in `contains` (letters already on the board). Sorted by tile points, then length.
export function find(letters, { contains = "", max = 40, minLen = 2, maxLen = 11, values = {} } = {}) {
  const pool = new Int16Array(26);
  let stars = 0;
  for (const ch of String(letters).toUpperCase()) {
    if (ch === "?" || ch === "*") stars++;
    else if (ch >= "A" && ch <= "Z") pool[ch.charCodeAt(0) - 65]++;
  }
  const must = new Int16Array(26);
  let mustLen = 0;
  for (const ch of String(contains).toUpperCase()) {
    if (ch >= "A" && ch <= "Z") { must[ch.charCodeAt(0) - 65]++; pool[ch.charCodeAt(0) - 65]++; mustLen++; }
  }
  const total = pool.reduce((a, b) => a + b, 0) + stars;
  const need = new Int16Array(26);
  const out = [];
  for (let L = Math.max(2, minLen, mustLen + 1); L <= Math.min(maxLen, total); L++) {
    const s = WORDS[L];
    if (!s) continue;
    const n = s.length / L;
    for (let i = 0; i < n; i++) {
      const off = i * L;
      let used = 0, ok = true;
      for (let j = 0; j < L; j++) {
        const k = s.charCodeAt(off + j) - 65;
        if (++need[k] > pool[k] && ++used > stars) { ok = false; break; }
      }
      if (ok && mustLen) for (let k = 0; k < 26; k++) if (must[k] && need[k] < must[k]) { ok = false; break; }
      for (let j = 0; j < L; j++) need[s.charCodeAt(off + j) - 65] = 0;
      if (ok) out.push(s.substr(off, L));
    }
  }
  const pts = (w) => { let p = 0; for (const ch of w) p += values[ch] || 0; return p; };
  return out
    .map((w) => ({ word: w, points: pts(w) }))
    .sort((a, b) => b.points - a.points || b.word.length - a.word.length || (a.word < b.word ? -1 : 1))
    .slice(0, max);
}

export const dict = { has, find };
