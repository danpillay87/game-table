// The frame around every screen that isn't the lobby: the big Back button (top left, in the
// sticky header so it never scrolls away), the kid-friendly "Leave this game?" check, and the
// way back to the lobby with an optional friendly message. Every game gets this for free via
// table.js; nothing here is game-specific.
import { sfx } from "./sound.js";
import { API } from "./config.js";

export const shell = {
  // Set by the table while a game is on: returns true if leaving should ask first.
  leaveGuard: null,
  // True when we came to this room from our own lobby, so Back can use the browser's own
  // history (then the browser/hardware back button and ours agree, and neither traps the child).
  cameFromLobby: false,
};

const FLASH = "gt.flash";
export function takeFlash() {
  try { const m = sessionStorage.getItem(FLASH); sessionStorage.removeItem(FLASH); return m; } catch { return null; }
}

// Back to the lobby, optionally with a message shown at the top of it.
export function goLobby(message) {
  if (message) try { sessionStorage.setItem(FLASH, message); } catch {}
  if (!/^#\/room\//.test(location.hash)) { location.replace("#/"); return; }
  if (shell.cameFromLobby) { shell.cameFromLobby = false; history.back(); }
  else location.replace("#/");
}

const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
export const BACK_HTML = '<span class="back-arrow" aria-hidden="true">←</span><span>Back</span>';

// A modal card with its own Back button that stays visible while the card's body scrolls.
export function sheet(inner, { onBack } = {}) {
  const s = h(`<div class="scrim"><div class="sheet card" role="dialog" aria-modal="true">
    <div class="sheet-top"><button class="back-btn sheet-back" type="button" aria-label="Back">${BACK_HTML}</button></div>
    <div class="sheet-body">${inner}</div></div></div>`);
  const close = () => { s.remove(); document.removeEventListener("keydown", esc); };
  const back = () => { sfx.tap?.(); close(); onBack?.(); };
  const esc = (e) => { if (e.key === "Escape") back(); };
  s.querySelector(".sheet-back").addEventListener("click", back);
  s.addEventListener("click", (e) => { if (e.target === s) back(); });
  document.addEventListener("keydown", esc);
  document.body.append(s);
  s.close = close;
  return s;
}

// "Leave this game?" Resolves true to leave, false to keep playing.
export function confirmLeave() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; s.close(); resolve(v); };
    const s = sheet(`<div class="leave">
      <div class="leave-face" aria-hidden="true">🙋</div>
      <h2>Leave this game?</h2>
      <p class="sub">Your friend will miss you! You can come back with the room code while the room is open.</p>
      <div class="leave-btns"><button class="btn soft" data-a="stay">Keep playing</button><button class="btn" data-a="leave">Yes, leave</button></div>
    </div>`, { onBack: () => finish(false) });
    s.classList.add("leave-scrim");
    s.querySelector('[data-a="stay"]').onclick = () => { sfx.tap?.(); finish(false); };
    s.querySelector('[data-a="leave"]').onclick = () => { sfx.tap?.(); finish(true); };
    s.querySelector('[data-a="stay"]').focus();
  });
}

// The header Back button (shown on every screen but the lobby).
export async function backPressed() {
  if (document.querySelector(".scrim")) return; // a dialog is open: it has its own Back
  if (shell.leaveGuard?.() && !(await confirmLeave())) return;
  goLobby();
}

// ---------- tiny anonymous beacon (game history) ----------
// Errors, reconnects and the screen size, so Dan can see what went wrong on Isaac's screen. No names,
// no tokens: just the room code (if in a room), the kind, a short scrubbed message and the viewport.
// Rate limited here (at most BEACON_MAX per page load, one per kind every BEACON_GAP_MS, the same
// error text only once) and again on the worker (per IP). Never throws, never blocks the game.
const BEACON_MAX = 15, BEACON_GAP_MS = 5000;
const sent = { n: 0, last: {}, msgs: new Set(), rooms: new Set() };
const roomNow = () => (location.hash.match(/^#\/room\/([^/?]+)/) || [])[1] || null;
export function beacon(kind, msg) {
  try {
    const now = Date.now();
    if (sent.n >= BEACON_MAX) return false;
    if (now - (sent.last[kind] || 0) < BEACON_GAP_MS) return false;
    const m = msg ? String(msg).replace(/https?:\/\/\S+|wss?:\/\/\S+/g, "[url]").replace(/token=[^&\s]+/g, "token=[x]").slice(0, 160) : undefined;
    if (m && kind === "error") { if (sent.msgs.has(m)) return false; sent.msgs.add(m); }
    sent.n++; sent.last[kind] = now;
    const room = roomNow();
    const body = JSON.stringify({ room: room ? decodeURIComponent(room) : null, kind, msg: m, w: innerWidth, h: innerHeight });
    if (navigator.sendBeacon) return navigator.sendBeacon(`${API}/api/beacon`, body);
    fetch(`${API}/api/beacon`, { method: "POST", body, keepalive: true, mode: "no-cors" }).catch(() => {});
    return true;
  } catch { return false; }
}
// Screen size once per room (and once for the lobby), so we can tell which layouts children use.
export function beaconViewport() {
  const key = roomNow() || "-";
  if (sent.rooms.has(key)) return;
  sent.rooms.add(key);
  sent.last.viewport = 0;
  beacon("viewport");
}
if (typeof window !== "undefined" && !/[?&]beacon=off/.test(location.search)) {
  window.addEventListener("error", (e) => beacon("error", `${e.message || "error"} @${String(e.filename || "").split("/").pop()}:${e.lineno || 0}`));
  window.addEventListener("unhandledrejection", (e) => beacon("error", `unhandled: ${e.reason?.message || e.reason || "?"}`));
}
