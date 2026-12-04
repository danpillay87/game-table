// Grown-ups' history page: #/history. Recent games, big and readable: who played, what, the result, how long,
// any messages the child saw, and robot hiccups (from the nightly robot-log copy). Read-only.
// Unlocked by typing the admin key once; it is kept in this browser's localStorage (never in the URL, never sent
// anywhere but the game worker's history route). "Lock" forgets it.
import { API } from "./config.js";

const KEY = "gt_admin_key";
const GAME = {
  battleships: ["🚢", "Battleships"], chess: ["♟️", "Chess"], "word-tiles": ["🔤", "Word Tiles"],
  doodle: ["🎨", "Guess My Doodle"], avm: ["🦁", "Animal, Vegetable or Mineral"],
};
const ROLE = { human: "", pebble: "🪨 ", reachy: "🤖 ", coglet: "🤖 ", agent: "🤖 " };
const HICCUP = ["session_close", "session_error", "interrupted", "error", "stall"];

const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(iso), now = new Date();
  const opts = { timeZone: "Europe/London" };
  const day = d.toLocaleDateString("en-GB", { ...opts, weekday: "short", day: "numeric", month: "short" });
  const today = now.toLocaleDateString("en-GB", { ...opts, weekday: "short", day: "numeric", month: "short" });
  return `${day === today ? "Today" : day} ${d.toLocaleTimeString("en-GB", { ...opts, hour: "2-digit", minute: "2-digit" })}`;
};
const fmtDur = (a, b) => {
  if (!a || !b) return "";
  const m = Math.round((new Date(b) - new Date(a)) / 60000);
  return m < 1 ? "under a minute" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export function mountHistory({ app, h, esc }) {
  let dead = false;
  const root = h(`<section class="history"><h1>Game history</h1><div class="hist-body"></div></section>`);
  app.replaceChildren(root);
  const body = root.querySelector(".hist-body");
  const get = async (path) => {
    const r = await fetch(`${API}/api/admin/history${path}`, { headers: { Authorization: `Bearer ${localStorage.getItem(KEY) || ""}` } });
    if (r.status === 403) { const e = new Error("locked"); e.locked = true; throw e; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };

  function unlock(msg = "") {
    body.innerHTML = `<div class="card hist-lock">
      <p class="hist-big">🔒 For grown-ups</p>
      <p>Type the admin key once. This browser will remember it.</p>
      <input class="code-input hist-key" type="password" autocomplete="off" aria-label="Admin key" placeholder="Admin key">
      <p class="hist-msg" role="alert">${esc(msg)}</p>
      <button class="btn hist-open" type="button">Open history</button></div>`;
    const input = body.querySelector(".hist-key");
    const go = () => {
      const v = input.value.trim();
      if (v.length < 16) { body.querySelector(".hist-msg").textContent = "That key is too short."; return; }
      localStorage.setItem(KEY, v);
      load();
    };
    body.querySelector(".hist-open").onclick = go;
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    input.focus();
  }

  function card(r) {
    const [emoji, title] = GAME[r.game] || ["🎲", r.game];
    const who = (r.players || []).filter(Boolean).map((p) => `${ROLE[p.role] ?? ""}${esc(p.name)}`).join(" vs ") || "nobody joined";
    const flags = [];
    if (r.shown_errors) flags.push(`<span class="hist-flag warn">${r.shown_errors} message${r.shown_errors === 1 ? "" : "s"} shown</span>`);
    if (r.robot_hiccups) flags.push(`<span class="hist-flag warn">${r.robot_hiccups} robot hiccup${r.robot_hiccups === 1 ? "" : "s"}</span>`);
    if (r.reconnects) flags.push(`<span class="hist-flag">${r.reconnects} reconnect${r.reconnects === 1 ? "" : "s"}</span>`);
    if (r.errors) flags.push(`<span class="hist-flag">${r.errors} refused move${r.errors === 1 ? "" : "s"}</span>`);
    const dur = fmtDur(r.created_at, r.ended_at || r.closed_at || r.updated_at);
    return `<div class="card hist-room" role="button" tabindex="0" aria-expanded="false" data-room="${esc(r.room)}">
      <span class="hist-top"><span class="hist-game">${emoji} ${esc(title)}</span><span class="hist-when">${esc(fmtTime(r.created_at))}</span></span>
      <span class="hist-who">${who}</span>
      <span class="hist-res"><b>${esc(r.result)}</b>${dur ? ` · ${esc(dur)}` : ""} · ${r.moves} move${r.moves === 1 ? "" : "s"}</span>
      ${flags.length ? `<span class="hist-flags">${flags.join("")}</span>` : ""}
      <div class="hist-detail" hidden></div></div>`;
  }

  async function detail(btn) {
    const box = btn.querySelector(".hist-detail");
    if (!box.hidden) { box.hidden = true; btn.setAttribute("aria-expanded", "false"); return; }
    box.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    box.textContent = "Loading…";
    try {
      const d = await get(`/${encodeURIComponent(btn.dataset.room)}`);
      const shown = d.client.filter((c) => c.kind === "shown_error" || c.kind === "error");
      const hic = (d.robot_log || []).filter((e) => HICCUP.includes(e.kind));
      const line = (t, s) => `<li><span class="hist-t">${esc(fmtTime(t).split(" ").pop())}</span> ${esc(s)}</li>`;
      box.innerHTML = `<span class="hist-sub">Room ${esc(d.room)}</span>`
        + (shown.length ? `<span class="hist-sub">What the screen showed</span><ul>${shown.map((c) => line(c.at, c.msg || c.kind)).join("")}</ul>` : "")
        + (hic.length ? `<span class="hist-sub">Robot hiccups</span><ul>${hic.map((e) => line(e.at, `${e.robot}: ${e.text}`)).join("")}</ul>` : "")
        + (d.error_log.length ? `<span class="hist-sub">Refused moves</span><ul>${d.error_log.map((e) => line(e.at, e.msg)).join("")}</ul>` : "")
        + (!shown.length && !hic.length && !d.error_log.length ? `<span class="hist-sub">No problems in this game 🎉</span>` : "");
    } catch (e) { box.textContent = e.locked ? "The key stopped working." : "Couldn't load that game - tap to try again."; }
  }

  async function load() {
    body.innerHTML = `<p class="hist-big">Loading…</p>`;
    try {
      const l = await get("?limit=60");
      if (dead) return;
      // Skip rooms nobody played in and nothing went wrong in (a page opened and closed again).
      const rooms = l.rooms.filter((r) => r.moves > 0 || (r.players || []).filter(Boolean).length === 2 || r.shown_errors || r.robot_hiccups);
      const robots = l.robot_events?.last_at ? `Robot logs copied up to ${fmtTime(l.robot_events.last_at)}.` : "No robot logs copied yet (they come in each night).";
      body.innerHTML = `<p class="hist-note">Last ${l.retention.days} days. ${esc(robots)} <button class="link-btn hist-lockit" type="button">Lock</button></p>
        <div class="hist-list">${rooms.map(card).join("") || `<p class="hist-big">No games yet.</p>`}</div>`;
      body.querySelector(".hist-lockit").onclick = () => { localStorage.removeItem(KEY); unlock(); };
      const list = body.querySelector(".hist-list");
      list.addEventListener("click", (e) => { const b = e.target.closest(".hist-room"); if (b) detail(b); });
      list.addEventListener("keydown", (e) => { const b = e.target.closest(".hist-room"); if (b && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); detail(b); } });
    } catch (e) {
      if (dead) return;
      if (e.locked) { localStorage.removeItem(KEY); unlock("That key didn't work."); return; }
      body.innerHTML = `<div class="card"><p class="hist-big">Can't reach the game - check Wi-Fi.</p><button class="btn hist-retry" type="button">Try again</button></div>`;
      body.querySelector(".hist-retry").onclick = load;
    }
  }

  if (localStorage.getItem(KEY)) load(); else unlock();
  return { destroy() { dead = true; } };
}
