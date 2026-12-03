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

async function post(path, body) {
  const r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}
export const createRoom = (game, name, houseBot) => post("/api/rooms", { game, name, house_bot: houseBot });
export const joinRoom = (code, name, token) => post(`/api/rooms/${encodeURIComponent(code)}/join`, { name, token });

// Live connection with gentle reconnects.
export class Live {
  constructor(code, token, { onState, onError, onStatus }) {
    Object.assign(this, { code, token, onState, onError, onStatus, closed: false, tries: 0, queue: [] });
    this.open();
  }
  open() {
    const url = API.replace(/^http/, "ws") + `/api/rooms/${encodeURIComponent(this.code)}/ws?token=${this.token}`;
    const ws = (this.ws = new WebSocket(url));
    ws.onopen = () => {
      this.tries = 0;
      this.onStatus?.("online");
      // Deliver anything the child tapped while we were still connecting.
      for (const m of this.queue.splice(0)) ws.send(m);
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "state") this.onState(m.state);
      else if (m.type === "error") this.onError?.(m.message);
      else if (m.type === "expired") { this.closed = true; this.onStatus?.("expired"); }
    };
    ws.onclose = (e) => {
      if (this.closed) return;
      if (e.code === 4000) { this.onStatus?.("expired"); return; }
      this.onStatus?.("offline");
      const wait = Math.min(1000 * 2 ** this.tries++, 15000);
      setTimeout(() => !this.closed && this.open(), wait);
    };
    clearInterval(this.ping);
    this.ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: "ping" })), 25000);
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
  close() { this.closed = true; clearInterval(this.ping); this.ws.close(); }
}
