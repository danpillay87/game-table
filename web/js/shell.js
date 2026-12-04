// The frame around every screen that isn't the lobby: the big Back button (top left, in the
// sticky header so it never scrolls away), the kid-friendly "Leave this game?" check, and the
// way back to the lobby with an optional friendly message. Every game gets this for free via
// table.js; nothing here is game-specific.
import { sfx } from "./sound.js";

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
