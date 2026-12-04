import { HUMAN_PLAYERS, normalizeRoomCode } from "../shared/util.js";
import { createRoom, joinRoom, savedToken, saveToken, fetchJSON } from "./net.js";
import { setSound, soundOn, sfx } from "./sound.js";
import { API } from "./config.js";
import { shell, sheet, goLobby, takeFlash, backPressed, showError, hideError, friendly, busy } from "./shell.js";
import "./update.js";

const app = document.getElementById("app");
const topMid = document.getElementById("top-mid");
// Each game's code is only downloaded when that game is opened, so the lobby appears quickly.
const GAME_UIS = {
  battleships: () => import("./games/battleships.js").then((m) => m.mountBattleships),
  chess: () => import("./games/chess.js").then((m) => m.mountChess),
  "word-tiles": () => import("./games/wordtiles.js").then((m) => m.mountWordTiles),
  doodle: () => import("./games/doodle.js").then((m) => m.mountDoodle),
  avm: () => import("./games/avm.js").then((m) => m.mountAvm),
};
window.__gtReady = true; // our scripts loaded: index.html's safety net can stand down
let current = null; // active game UI (has .destroy)
let nav = 0; // increments on every route change, so slow loads can't paint over a newer page

const loadingView = (text = "Setting up the table…") => h(`<section class="boot" aria-live="polite"><div class="boot-card">
  <svg class="boot-mark" viewBox="0 0 64 64" aria-hidden="true"><use href="#table-mark"/></svg>
  <p>${esc(text)}</p><div class="boot-dots"><i></i><i></i><i></i></div></div></section>`);

function offlineView(retry, { back = false } = {}) {
  const el = h(`<section class="boot" role="alert"><div class="boot-card">
    <svg class="boot-mark sad" viewBox="0 0 64 64" aria-hidden="true"><use href="#table-mark"/></svg>
    <p><b>We couldn't reach the game server.</b></p>
    <p class="boot-sub">Check the internet connection, then try again.</p>
    <div class="boot-btns"><button class="btn" type="button" data-a="retry">Try again</button>
    ${back ? '<button class="btn soft" type="button" data-a="lobby">Back to lobby</button>' : ""}</div></div></section>`);
  el.querySelector('[data-a="retry"]').onclick = () => { sfx.tap(); retry(); };
  el.querySelector('[data-a="lobby"]')?.addEventListener("click", () => { sfx.tap(); goLobby(); });
  return el;
}

// Ask the game server if it's there, giving up after ~8 seconds.
async function serverReachable(ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${API}/api/games`, { signal: ctl.signal, cache: "no-store" });
    return r.ok;
  } catch { return false; } finally { clearTimeout(t); }
}

export const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function toast(msg, ms = 2600) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), ms);
}

// ---------- sound toggle ----------
const soundBtn = document.getElementById("sound-btn");
const syncSound = () => { soundBtn.setAttribute("aria-pressed", String(soundOn())); soundBtn.title = soundOn() ? "Sound on" : "Sound off"; };
soundBtn.onclick = () => { setSound(!soundOn()); syncSound(); sfx.pop(); };
syncSound();

// ---------- who am I (preset animal, never typed) ----------
const myPick = () => HUMAN_PLAYERS.find((p) => p.name === localStorage.getItem("gt.me")) || HUMAN_PLAYERS[0];

const ART = {
  battleships: `<svg viewBox="0 0 200 150" preserveAspectRatio="xMidYMax slice"><g class="wave"><path d="M-20 112q20-10 40 0t40 0 40 0 40 0 40 0 40 0v40h-240z" fill="#6fbfca"/></g>
    <g class="bob"><path d="M48 96h104l-14 22H64z" fill="#ff9e86"/><path d="M48 96h104l-3 5H51z" fill="#ffd0c2"/>
    <rect x="76" y="70" width="44" height="26" rx="8" fill="#fffaf6"/><rect x="84" y="77" width="9" height="9" rx="3" fill="#8ec5ff"/><rect x="101" y="77" width="9" height="9" rx="3" fill="#8ec5ff"/>
    <rect x="104" y="52" width="10" height="20" rx="4" fill="#b9a4f0"/><circle cx="112" cy="42" r="6" fill="#fff" opacity=".8"/><circle cx="120" cy="32" r="4" fill="#fff" opacity=".6"/></g>
    <path d="M-20 122q20-10 40 0t40 0 40 0 40 0 40 0 40 0v40h-240z" fill="#5aa9bf" opacity=".7"/></svg>`,
  chess: `<svg viewBox="0 0 200 150"><path d="M100 40 176 80 100 120 24 80Z" fill="#fff6ef"/><path d="M24 80 100 120v10L24 90Z" fill="#e4bba6"/><path d="M176 80 100 120v10l76-40Z" fill="#d6a891"/>
    <path d="M62 80 100 60 138 80 100 100Z" fill="#f0d6c6"/>
    <g class="bob"><ellipse cx="78" cy="84" rx="14" ry="5" fill="#3d3553" opacity=".15"/><path d="M68 84h20l-3-16h-14z" fill="#b9a4f0"/><circle cx="78" cy="60" r="9" fill="#cbbaf7"/></g>
    <g class="bob" style="animation-delay:-1.4s"><ellipse cx="122" cy="78" rx="15" ry="5" fill="#3d3553" opacity=".15"/><path d="M110 78h24l-4-12h-16z" fill="#ff9e86"/><path d="M114 66c0-14 6-24 16-24 4 0 6 4 4 8l-6 4 4 12z" fill="#ffb4a2"/><circle cx="126" cy="48" r="2" fill="#3d3553"/></g></svg>`,
  doodle: `<svg viewBox="0 0 200 150"><rect x="38" y="20" width="124" height="104" rx="14" fill="#fffdf9" stroke="#eadff0" stroke-width="3"/>
    <g class="bob"><circle cx="86" cy="70" r="22" fill="none" stroke="#f2c14e" stroke-width="5"/><path d="M86 38v-8M86 110v-8M54 70h-8M126 70h-8M64 48l-6-6M108 92l6 6M108 48l6-6M64 92l-6 6" stroke="#f2c14e" stroke-width="5" stroke-linecap="round"/></g>
    <path d="M118 100q10-18 22-10t18-12" fill="none" stroke="#9b7fe0" stroke-width="5" stroke-linecap="round"/>
    <g class="bob" style="animation-delay:-1.2s"><rect x="132" y="22" width="14" height="58" rx="4" transform="rotate(32 139 51)" fill="#ff7f6a"/><path d="M152 84l-10 10 2-14z" fill="#3d3553" transform="rotate(0)"/></g></svg>`,
  avm: `<svg viewBox="0 0 200 150"><g class="bob"><circle cx="52" cy="78" r="28" fill="#ffd9c7"/><circle cx="42" cy="70" r="4" fill="#3d3553"/><circle cx="62" cy="70" r="4" fill="#3d3553"/><path d="M42 86q10 8 20 0" fill="none" stroke="#3d3553" stroke-width="3" stroke-linecap="round"/><circle cx="34" cy="56" r="8" fill="#ffd9c7"/><circle cx="70" cy="56" r="8" fill="#ffd9c7"/></g>
    <g class="bob" style="animation-delay:-.8s"><path d="M100 98c0-22 14-34 28-34 6 0 8 4 4 8-8 4-6 12-6 26z" fill="#8fdcb5"/><path d="M118 62q4-14 14-18" stroke="#4fc08d" stroke-width="5" fill="none" stroke-linecap="round"/></g>
    <g class="bob" style="animation-delay:-1.6s"><path d="M148 100l12-24 18 10 4 22z" fill="#b9a4f0"/><path d="M160 76l8 8 10 2" fill="none" stroke="#fff" stroke-width="3" opacity=".7"/></g>
    <text x="100" y="32" font-size="26" text-anchor="middle" fill="#3d3553" font-family="Fredoka">?</text></svg>`,
  "word-tiles": `<svg viewBox="0 0 200 150"><g class="bob"><rect x="30" y="54" width="42" height="42" rx="10" fill="#fff6dc" stroke="#e8cf8f" stroke-width="3"/><text x="51" y="84" font-size="26" text-anchor="middle" fill="#3d3553" font-family="Fredoka">W</text></g>
    <g class="bob" style="animation-delay:-1s"><rect x="79" y="46" width="42" height="42" rx="10" fill="#fff6dc" stroke="#e8cf8f" stroke-width="3"/><text x="100" y="76" font-size="26" text-anchor="middle" fill="#3d3553" font-family="Fredoka">O</text></g>
    <g class="bob" style="animation-delay:-2s"><rect x="128" y="54" width="42" height="42" rx="10" fill="#fff6dc" stroke="#e8cf8f" stroke-width="3"/><text x="149" y="84" font-size="26" text-anchor="middle" fill="#3d3553" font-family="Fredoka">W</text></g></svg>`,
};
const CARDS = [
  { id: "battleships", title: "Battleships", live: true, blurb: "Hide your fleet, then take turns firing into each other's sea.", art: "sea" },
  { id: "chess", title: "Chess", live: true, blurb: "Kings, queens and clever little pawns.", art: "chess" },
  { id: "doodle", title: "Guess My Doodle", live: true, blurb: "Draw anything you like. Can your friend guess what it is?", art: "doodle" },
  { id: "word-tiles", title: "Word Tiles", live: true, blurb: "Build words from letter tiles on a shared board.", art: "words" },
  { id: "avm", title: "Animal, Vegetable or Mineral", live: true, blurb: "Think of something. Can your friend guess it in 20 questions?", art: "avm" },
];

async function lobby() {
  topMid.innerHTML = "";
  const me = nav;
  if (!app.querySelector(".boot")) app.replaceChildren(loadingView());
  const ok = await serverReachable();
  if (me !== nav) return;
  window.__gtReady = true;
  if (!ok) { app.replaceChildren(offlineView(() => { app.replaceChildren(loadingView()); lobby(); })); return; }
  const flash = takeFlash();
  const el = h(`<section class="lobby">
    ${flash ? `<div class="flash card" role="status"><span aria-hidden="true">👋</span> ${esc(flash)}</div>` : ""}
    <div class="hero"><h1>Pull up a chair!</h1><p>Pick a game. Your robot friend is ready to play.</p></div>
    ${quickHTML()}
    <div class="games">${CARDS.map((c) => `
      <button class="game-card ${c.live ? "" : "soon"}" data-game="${c.id}" ${c.live ? "" : 'aria-disabled="true"'}>
        <span class="ribbon ${c.live ? "live" : ""}">${c.live ? "Ready to play" : "Coming soon"}</span>
        <div class="art ${c.art}">${ART[c.id]}</div>
        <div class="info"><h2>${c.title}</h2><p>${c.blurb}</p></div>
      </button>`).join("")}
    </div></section>`);
  el.querySelectorAll(".game-card").forEach((b) => b.addEventListener("click", () => {
    const c = CARDS.find((x) => x.id === b.dataset.game);
    if (!c.live) { toast(`${c.title} is coming soon!`); return; }
    sfx.tap();
    setupSheet(c);
  }));
  wireQuick(el);
  app.replaceChildren(el);
}

// ---------- one-tap play: "Play with Reachy / Coglet / Pebble" ----------
// One tap makes a room for the chosen game and invites the friend. The game is the last one played (tap
// "change" to pick another). Robot status comes from /api/robots: ready, busy in another game, or asleep.
const QUICK = [
  { id: "reachy", name: "Reachy", icon: "🤖" },
  { id: "coglet", name: "Coglet", icon: "👾" },
  { id: "pebble", name: "Pebble", icon: "🪨" },
];
const STATUS = { ready: "Ready to play", busy: "Busy in a game", asleep: "Asleep - ask a grown-up to wake it" };
const quickGame = () => CARDS.find((c) => c.id === localStorage.getItem("gt.lastGame")) || CARDS[0];
function quickHTML() {
  const g = quickGame();
  return `<div class="quick card">
    <div class="q-game"><span>Game: <b class="q-title">${esc(g.title)}</b></span><button class="btn soft small q-change" type="button">Change game</button></div>
    <div class="q-row">${QUICK.map((q) => `<button class="btn quick-btn ${q.id === "pebble" ? "lilac" : ""}" type="button" data-quick="${q.id}">
      <span class="q-name">${q.icon} Play with ${q.name}</span><small class="q-status" data-status="${q.id === "pebble" ? "ready" : "?"}">${q.id === "pebble" ? "Always ready" : "Checking…"}</small></button>`).join("")}</div>
  </div>`;
}
function wireQuick(el) {
  const box = el.querySelector(".quick");
  if (!box) return;
  const status = {};
  const show = () => {
    const g = quickGame();
    box.querySelector(".q-title").textContent = g.title;
    const pb = box.querySelector('[data-quick="pebble"]');
    pb.querySelector(".q-status").textContent = g.id === "avm" ? "Pebble can't play this one" : "Always ready";
  };
  box.querySelector(".q-change").onclick = () => {
    sfx.tap();
    const i = CARDS.findIndex((c) => c.id === quickGame().id);
    localStorage.setItem("gt.lastGame", CARDS[(i + 1) % CARDS.length].id);
    show();
  };
  const me0 = nav;
  const poll = async () => {
    try {
      const r = await fetchJSON(`${API}/api/robots`);
      for (const [id, st] of Object.entries(r?.robots || {})) {
        status[id] = st;
        const b = box.querySelector(`[data-quick="${id}"] .q-status`);
        if (b) { b.textContent = STATUS[st] || st; b.dataset.status = st; }
      }
    } catch { box.querySelectorAll('.q-status[data-status="?"]').forEach((b) => (b.textContent = "Tap to try")); }
    if (me0 === nav && document.body.contains(box)) setTimeout(poll, 20000);
  };
  poll();
  show();
  box.querySelectorAll("[data-quick]").forEach((btn) => btn.addEventListener("click", () => { sfx.tap(); quickPlay(btn, status); }));
}
async function quickPlay(btn, status) {
  const who = QUICK.find((q) => q.id === btn.dataset.quick);
  const g = quickGame();
  hideError();
  if (who.id === "pebble" && g.id === "avm") { showError("Pebble can't play Animal, Vegetable or Mineral - try Reachy or Coglet?"); return; }
  if (status[who.id] === "busy") { showError(`${who.name} is busy in another game - try ${who.id === "reachy" ? "Coglet" : "Reachy"} or Pebble?`); return; }
  const done = busy(btn, who.id === "pebble" ? "Asking Pebble…" : "Making your room…");
  const again = () => quickPlay(btn, status);
  try {
    const r = await createRoom(g.id, myPick().name, who.id === "pebble");
    if (r.error) { showError(r.error, { retry: again }); return; }
    saveToken(r.code, r.token);
    localStorage.setItem("gt.lastGame", g.id);
    let problem = null;
    if (who.id !== "pebble") {
      const j = await fetchJSON(API + "/api/call", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "invite_robot", arguments: { room: r.code, robot: who.id, seat_token: r.token } }) }).catch((e) => ({ error: String(e?.message || e) }));
      if (!j?.ok) problem = friendly(j?.error || "timeout");
    }
    shell.cameFromLobby = true;
    location.hash = `#/room/${r.code}`;
    if (problem) setTimeout(() => showError(problem), 400); // in the room: the invite buttons and Pebble are right there
  } catch (e) {
    showError(friendly(e) === "Nothing came back - tap to try again" ? e : "offline: network", { retry: again });
  } finally { done(); }
}

function pickerHTML() {
  const me = myPick();
  return `<div class="players">${HUMAN_PLAYERS.map((p) => `
    <button class="player-pick" data-name="${p.name}" aria-pressed="${p.name === me.name}">
      <span class="face" style="background:${p.color}55">${p.icon}</span>${p.name}</button>`).join("")}</div>`;
}
function wirePicker(root) {
  root.querySelectorAll(".player-pick").forEach((b) => b.addEventListener("click", () => {
    localStorage.setItem("gt.me", b.dataset.name);
    root.querySelectorAll(".player-pick").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    sfx.pop();
  }));
}

function setupSheet(game) {
  const s = sheet(`
    <h2>Who's playing ${game.title}?</h2><p class="sub">Choose your animal.</p>
    ${pickerHTML()}
    <div class="choices">
      <button class="btn" data-act="robot">🤖 Play my robot friend</button>
      ${game.id === "avm" ? "" : '<button class="btn lilac" data-act="pebble">Practice with Pebble</button>'}
      <div class="full join-row"><input class="code-input" maxlength="24" placeholder="LYNX-OTTER-46" aria-label="Room code" autocomplete="off" spellcheck="false">
      <button class="btn mint" data-act="join">Join</button></div>
    </div>`);
  wirePicker(s);
  const input = s.querySelector(".code-input");
  // Every tap shows what's happening at once ("Joining…"), and every failure a plain message + next step.
  const LABEL = { join: "Joining…", robot: "Making your room…", pebble: "Asking Pebble…" };
  const go = async (act) => {
    const me = myPick();
    hideError();
    const btn = s.querySelector(`[data-act="${act}"]`);
    if (act === "join" && !normalizeRoomCode(input.value)) {
      showError(input.value.trim() ? "Room not found - check the code" : "Type the room code first, like LYNX-OTTER-46");
      input.focus();
      return;
    }
    const done = busy(btn, LABEL[act] || "Just a moment…");
    s.querySelectorAll(".btn").forEach((b) => (b.disabled = true));
    try {
      const code = act === "join" ? normalizeRoomCode(input.value) : null;
      const r = act === "join" ? await joinRoom(code, me.name, savedToken(code)) : await createRoom(game.id, me.name, act === "pebble");
      if (r.error) { showError(r.error, { retry: /slow|too many/i.test(r.error) ? null : () => go(act) }); return; }
      saveToken(r.code, r.token);
      if (act !== "join") localStorage.setItem("gt.lastGame", game.id);
      enterRoom(s, r.code);
    } catch (e) {
      showError(friendly(e) === "Nothing came back - tap to try again" ? e : "offline: network", { retry: () => go(act) });
    } finally {
      done();
      s.querySelectorAll(".btn").forEach((b) => (b.disabled = false));
    }
  };
  s.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => { sfx.tap(); go(b.dataset.act); }));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go("join"); });
}

// From the setup sheet into a room. Back (ours or the browser's) then returns to the lobby.
function enterRoom(s, code) {
  s.close();
  shell.cameFromLobby = true;
  location.hash = `#/room/${code}`;
}

async function room(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (!code) { location.hash = "#/"; return; }
  let token = savedToken(code);
  if (!token) {
    // Arrived by link: pick an animal, then take the free seat.
    const me0 = nav;
    let left = false;
    const s = sheet(`<h2>Join room ${code}</h2><p class="sub">Choose your animal.</p>${pickerHTML()}<button class="btn" data-act="join">Sit down</button>`,
      { onBack: () => { left = true; goLobby(); } });
    wirePicker(s);
    await new Promise((res) => { s.querySelector("[data-act]").addEventListener("click", res); });
    if (left || me0 !== nav) return;
    const sit = s.querySelector("[data-act]");
    const done = busy(sit, "Joining…");
    const r = await joinRoom(code, myPick().name).catch((e) => ({ error: e.message === "timeout" ? "timeout" : "network" }));
    done();
    s.close();
    if (r.error) { goLobby(friendly(r.error)); return; }
    token = r.token;
    saveToken(code, token);
  }
  const me = nav;
  if (!app.querySelector(".boot")) app.replaceChildren(loadingView("Getting the room ready…"));
  const r = await fetch(`${API}/api/rooms/${code}?token=${token}`).then((x) => x.json()).catch(() => null);
  if (me !== nav) return;
  if (!r) { window.__gtReady = true; app.replaceChildren(offlineView(() => route(), { back: true })); return; }
  if (r.error) { goLobby(/no room|expired/i.test(r.error) ? "That room has closed, so the game is over. Pick a game to play again!" : r.error); return; }
  if (!r.state.you) { saveToken(code, ""); return room(code); } // old seat from an expired room
  const load = GAME_UIS[r.state.game];
  if (!load) { goLobby("That game isn't ready yet."); return; }
  let mount;
  try { mount = await load(); } catch { window.__gtReady = true; app.replaceChildren(offlineView(() => location.reload(), { back: true })); return; }
  if (me !== nav) return;
  window.__gtReady = true;
  current = mount({ app, topMid, code, token, initial: r.state, toast, h, esc });
}

// Grown-ups' history page. Its code is only downloaded when #/history is opened.
async function historyPage() {
  const me = nav;
  let mount;
  try { mount = (await import("./history.js")).mountHistory; } catch { window.__gtReady = true; app.replaceChildren(offlineView(() => location.reload(), { back: true })); return; }
  if (me !== nav) return;
  window.__gtReady = true;
  current = mount({ app, h, esc });
}

// Spectator screen. Its code is only downloaded when a watch link is opened.
async function watch(target) {
  const me = nav;
  if (!app.querySelector(".boot")) app.replaceChildren(loadingView("Finding the robots' game…"));
  let mount;
  try { mount = (await import("./watch.js")).mountWatch; } catch { window.__gtReady = true; app.replaceChildren(offlineView(() => location.reload(), { back: true })); return; }
  if (me !== nav) return;
  window.__gtReady = true;
  current = mount({ app, topMid, target, h, esc });
}

function route() {
  nav++;
  current?.destroy?.();
  current = null;
  document.querySelectorAll(".scrim, .confetti").forEach((x) => x.remove());
  const m = location.hash.match(/^#\/room\/([^/?]+)/);
  // The big-screen spectator page for robot matches: #/watch/live (follows the newest) or #/watch/<room>.
  const w = !m && location.hash.match(/^#\/watch\/([^/?]+)/);
  // Grown-ups' game history: #/history (needs the admin key once).
  const hi = !m && !w && /^#\/history\/?$/.test(location.hash);
  // Every screen but the lobby gets the big Back button in place of the logo.
  backBtn.hidden = !m && !w && !hi;
  brand.hidden = !!(m || w || hi);
  document.body.classList.toggle("in-room", !!m);
  document.body.classList.toggle("watching", !!w);
  if (hi) historyPage();
  else if (w) watch(decodeURIComponent(w[1]));
  else if (m) room(decodeURIComponent(m[1]));
  else { shell.cameFromLobby = false; lobby(); }
  app.focus({ preventScroll: true });
}
const backBtn = document.getElementById("back-btn");
const brand = document.querySelector(".top .brand");
backBtn.addEventListener("click", () => { sfx.tap(); backPressed(); });
window.addEventListener("hashchange", route);
route();
