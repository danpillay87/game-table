import { API } from "./config.js";

const KEY = "gt.seats.v1";
// Seat tokens are stored per room so a refresh keeps your place. Nothing personal.
export function savedToken(code) {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}")[code]?.token || null; } catch { return null; }
}
export function saveToken(code, token) {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) || "{}");
    all[code] = { token, at: Date.now() };
    for (const k of Object.keys(all)) if (Date.now() - all[k].at > 864e5) delete all[k];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {}
}

// Every request gives up after 10 s (TIMEOUT_MS) with Error("timeout"), so a button never just hangs.
export let TIMEOUT_MS = 10000;
try { const v = Number(new URLSearchParams(globalThis.location?.search || "").get("timeout_ms")); if (v >= 200 && v <= 60000) TIMEOUT_MS = v; } catch {}
export async function fetchJSON(url, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    return await r.json();
  } catch (e) {
    if (ctl.signal.aborted) throw new Error("timeout");
    throw e;
  } finally { clearTimeout(t); }
}
async function post(path, body) {
  return fetchJSON(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
export const createRoom = (game, name, houseBot) => post("/api/rooms", { game, name, house_bot: houseBot });
export const joinRoom = (code, name, token) => post(`/api/rooms/${encodeURIComponent(code)}/join`, { name, token });

// Reconnect timing. Waits double from `baseMs` up to `maxMs` (with a little jitter so many pages
// don't all retry at once), and the page gives up after `giveUpMs` without a connection, showing
// "Couldn't reconnect" with Try again / Back to lobby instead of spinning for ever.
export const RECONNECT = { baseMs: 1000, maxMs: 10000, giveUpMs: 120000, pongWaitMs: 4000 };
// Tests can shorten or stretch the timing from the page address (?reconnect_base_ms=...&reconnect_giveup_ms=...).
try {
  const q = new URLSearchParams(globalThis.location?.search || "");
  for (const [k, key] of [["reconnect_base_ms", "baseMs"], ["reconnect_giveup_ms", "giveUpMs"]]) {
    const v = Number(q.get(k));
    if (v >= 200 && v <= 600000) RECONNECT[key] = v;
  }
  if (RECONNECT.baseMs > RECONNECT.maxMs) RECONNECT.maxMs = RECONNECT.baseMs;
} catch {}
export function backoffDelay(tries, { baseMs, maxMs } = RECONNECT, rand = Math.random) {
  return Math.round(Math.min(baseMs * 2 ** tries, maxMs) * (0.85 + 0.3 * rand()));
}

// Live connection with gentle reconnects. Statuses passed to onStatus:
//   "online"   connected (again)
//   "offline"  connection lost, retrying by itself (extra: { attempt, nextInMs })
//   "gaveup"   no connection for RECONNECT.giveUpMs; call retryNow() to try again
//   "expired"  the room has closed (server said so); never retried
// It also retries straight away when the tab becomes visible, the window gets focus or the
// device comes back online, instead of waiting out the backoff (a laptop waking from sleep).
export class Live {
  constructor(code, token, { onState, onError, onStatus, timing = {}, events } = {}) {
    Object.assign(this, { code, token, onState, onError, onStatus, closed: false, gaveUp: false, tries: 0, queue: [] });
    this.timing = { ...RECONNECT, ...timing };
    this.downSince = null; // when the connection was first lost (null while connected)
    this.wake = () => this.onWake();
    this.vis = () => { if (typeof document === "undefined" || document.visibilityState !== "hidden") this.onWake(); };
    const win = events ?? (typeof window !== "undefined" ? window : null);
    this.win = win?.addEventListener ? win : null;
    this.doc = !events && typeof document !== "undefined" && document.addEventListener ? document : null;
    this.win?.addEventListener("online", this.wake);
    this.win?.addEventListener("focus", this.wake);
    this.win?.addEventListener("pageshow", this.wake);
    if (events) this.win?.addEventListener("visibilitychange", this.vis); // tests pass their own event target
    this.doc?.addEventListener("visibilitychange", this.vis);
    this.open();
  }
  status(s, extra) { this.state = s; this.onStatus?.(s, extra); }
  open() {
    clearTimeout(this.timer);
    const url = API.replace(/^http/, "ws") + `/api/rooms/${encodeURIComponent(this.code)}/ws?token=${this.token}`;
    const ws = (this.ws = new WebSocket(url));
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.tries = 0;
      this.downSince = null;
      this.gaveUp = false;
      this.status("online");
      // Deliver anything the child tapped while we were still connecting.
      for (const m of this.queue.splice(0)) ws.send(m);
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      const m = JSON.parse(e.data);
      clearTimeout(this.pongTimer);
      if (m.type === "state") this.onState(m.state);
      else if (m.type === "error") this.onError?.(m.message);
      else if (m.type === "expired") { this.closed = true; this.stopListening(); this.status("expired"); }
    };
    ws.onclose = (e) => {
      if (ws !== this.ws || this.closed) return;
      if (e.code === 4000) { this.closed = true; this.stopListening(); this.status("expired"); return; }
      this.lost();
    };
    clearInterval(this.ping);
    this.ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: "ping" })), 25000);
  }
  // The connection dropped (or never came up): wait a bit longer each time, then give up.
  lost() {
    if (this.closed || this.gaveUp) return;
    clearTimeout(this.timer);
    this.downSince ??= Date.now();
    const left = this.timing.giveUpMs - (Date.now() - this.downSince);
    if (left <= 0) { this.gaveUp = true; this.status("gaveup"); return; }
    const wait = Math.min(backoffDelay(this.tries++, this.timing), left);
    this.status("offline", { attempt: this.tries, nextInMs: wait });
    this.timer = setTimeout(() => !this.closed && this.open(), wait);
  }
  // Try again now: the child pressed "Try again", or the page woke up. Starts a fresh give-up window.
  retryNow() {
    if (this.closed) return;
    clearTimeout(this.timer);
    clearTimeout(this.pongTimer);
    this.tries = 0;
    if (this.gaveUp) { this.gaveUp = false; this.downSince = Date.now(); }
    this.downSince ??= Date.now();
    const old = this.ws;
    if (old && old.readyState <= 1) { old.onclose = old.onmessage = old.onopen = null; try { old.close(); } catch {} }
    this.status("offline", { attempt: 0, nextInMs: 0 });
    this.open();
  }
  onWake() {
    if (this.closed) return;
    const ws = this.ws;
    if (!ws || ws.readyState >= 2 || this.gaveUp) { this.retryNow(); return; }
    if (ws.readyState === 1) {
      // Looks connected, but after a sleep the socket is often dead without knowing it. Ask for a
      // pong; if nothing comes back quickly, reconnect.
      try { ws.send(JSON.stringify({ type: "ping" })); } catch { this.retryNow(); return; }
      clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => { if (this.ws === ws && !this.closed) this.retryNow(); }, this.timing.pongWaitMs);
    }
  }
  stopListening() {
    clearInterval(this.ping);
    clearTimeout(this.timer);
    clearTimeout(this.pongTimer);
    for (const t of ["online", "focus", "pageshow"]) this.win?.removeEventListener(t, this.wake);
    this.win?.removeEventListener("visibilitychange", this.vis);
    this.doc?.removeEventListener("visibilitychange", this.vis);
  }
  // Never drop a tap: if the connection is still opening (slow network) or reconnecting,
  // hold the message and send it the moment we're connected.
  send(obj) {
    if (this.closed) return false;
    const msg = JSON.stringify(obj);
    if (this.ws.readyState === 1) this.ws.send(msg);
    else if (this.queue.length < 20) this.queue.push(msg);
    else return false;
    return true;
  }
  close() { this.closed = true; this.stopListening(); try { this.ws.close(); } catch {} }
}
