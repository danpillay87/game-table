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
    const m = msg ? String(msg).replace(/https?:\/\/\S+|wss?:\/\/\S+/g, "[url]").replace(/token=[^&\s]+/g, "token=[x]").slice(0, 160) : undefined;
    // Shown messages: each different message once per room (a quick second, different one still counts).
    const gapKey = kind === "shown_error" ? `${kind}:${m}:${roomNow() || "-"}` : kind;
    if (now - (sent.last[gapKey] || 0) < BEACON_GAP_MS) return false;
    if (m && kind === "error") { if (sent.msgs.has(m)) return false; sent.msgs.add(m); }
    sent.n++; sent.last[gapKey] = now;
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

// ---------- friendly errors ----------
// Every refusal the server can give, in plain words for a 6-year-old's parent, with a next step. Anything we
// don't recognise is shown as the server said it (those are already written for children).
export const MSG = {
  full: "That room is full - make a new one?",
  missing: "Room not found - check the code",
  reserved: "That seat is saved for a robot friend - make a new room?",
  timeout: "Nothing came back - tap to try again",
  offline: "Can't reach the game - check Wi-Fi, trying again...",
  slow: "Whoa, too fast! Wait a moment, then try again.",
  word: "That word isn't in the dictionary",
};
export function friendly(raw) {
  const m = String(raw?.message ?? raw ?? "");
  if (/^timeout$|aborted|abort/i.test(m)) return MSG.timeout;
  if (/failed to fetch|networkerror|load failed|network/i.test(m)) return MSG.offline;
  if (/busy in another game/i.test(m)) return m;
  if (/full/i.test(m)) return MSG.full;
  if (/no room|expired|room codes look like|not found/i.test(m)) return MSG.missing;
  if (/reserved for a robot/i.test(m)) return MSG.reserved;
  if (/too many requests|slow down/i.test(m)) return MSG.slow;
  if (/in the word list/i.test(m)) return MSG.word;
  return m || MSG.timeout;
}

// A big card with the message and a next step: "Try again" (when there is something to retry) and "OK".
// Every message shown is also logged (anonymously) into the game history, so Dan can see what Isaac hit.
let errCard = null;
export function showError(raw, { retry, label = "Try again" } = {}) {
  const msg = friendly(raw);
  beacon("shown_error", msg);
  errCard?.remove();
  const el = document.createElement("div");
  el.className = "err-card card";
  el.setAttribute("role", "alertdialog");
  el.innerHTML = `<div class="err-face" aria-hidden="true">🙈</div><p class="err-msg"></p>
    <div class="err-btns">${retry ? `<button class="btn err-retry" type="button"></button>` : ""}<button class="btn soft err-ok" type="button">OK</button></div>`;
  el.querySelector(".err-msg").textContent = msg;
  const close = () => { el.remove(); if (errCard === el) errCard = null; };
  if (retry) { const b = el.querySelector(".err-retry"); b.textContent = label; b.onclick = () => { sfx.tap?.(); close(); retry(); }; }
  el.querySelector(".err-ok").onclick = () => { sfx.tap?.(); close(); };
  document.body.append(el);
  errCard = el;
  return el;
}
export const hideError = () => { errCard?.remove(); errCard = null; };

// A big button says what it's doing while it works ("Joining…") and can't be pressed twice.
export function busy(btn, text) {
  if (!btn) return () => {};
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.classList.add("busy");
  btn.innerHTML = `<span class="spin" aria-hidden="true"></span>${text}`;
  return () => { btn.disabled = false; btn.classList.remove("busy"); btn.innerHTML = old; };
}
