// Shared helpers for the end-to-end tests: a tiny MCP client and a scripted "human"
// that talks to the Worker exactly like the web UI does (REST + websocket).
export const BASE = (process.env.BASE || "https://game-table.danpillay87.workers.dev").replace(/\/$/, "");
// Each test process gets its own fake client IP, so per-IP rate limits never leak between suites.
// Only a Worker started with TEST_MODE=1 (local dev) honours the header; production ignores it.
export const TEST_IP = process.env.TEST_IP || `t${Math.random().toString(36).slice(2, 10)}`;
export const ipHeader = (ip = TEST_IP) => ({ "X-Test-Ip": ip });
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
export const assert = (cond, msg) => { if (!cond) { throw new Error("ASSERT: " + msg); } };

// ---------- MCP client (Streamable HTTP, JSON responses) ----------
let rpcId = 0;
export async function rpc(method, params) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18", ...ipHeader() },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  assert(res.ok, `${method} HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}
export async function tool(name, args) {
  const r = await rpc("tools/call", { name, arguments: args });
  return r.structuredContent ?? JSON.parse(r.content[0].text);
}

// ---------- scripted human (browser-equivalent) ----------
export class Human {
  constructor(game = "battleships") { this.game = game; this.state = null; this.errors = []; this.waiters = []; }
  async create() {
    const r = await (await fetch(`${BASE}/api/rooms`, {
      method: "POST", headers: { "Content-Type": "application/json", ...ipHeader() },
      body: JSON.stringify({ game: this.game, name: "Otter" }),
    })).json();
    assert(r.ok && r.code && r.token, "human create room: " + JSON.stringify(r));
    Object.assign(this, { code: r.code, token: r.token, seat: r.seat });
    await this.connect();
    return r;
  }
  async join(code) {
    const r = await (await fetch(`${BASE}/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST", headers: { "Content-Type": "application/json", ...ipHeader() },
      body: JSON.stringify({ name: "Fox" }),
    })).json();
    assert(r.ok && r.token, "human join room: " + JSON.stringify(r));
    Object.assign(this, { code: r.code, token: r.token, seat: r.seat });
    await this.connect();
    return r;
  }
  connect() {
    const wsUrl = BASE.replace(/^http/, "ws") + `/api/rooms/${this.code}/ws?token=${this.token}`;
    this.ws = new WebSocket(wsUrl);
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "state") { this.state = m.state; this.waiters = this.waiters.filter((w) => !w(this.state)); }
      if (m.type === "error") this.errors.push(m.message);
    };
    return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
  }
  until(pred, ms = 30000) {
    if (this.state && pred(this.state)) return Promise.resolve(this.state);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("human timed out waiting")), ms);
      this.waiters.push((s) => { if (pred(s)) { clearTimeout(t); res(s); return true; } return false; });
    });
  }
  send(move) { this.ws.send(JSON.stringify({ type: "move", move })); }
}

// End a test process cleanly. Calling process.exit() straight after fetch() on Node 24 for Windows
// can crash while libuv is still closing keep-alive sockets ("Assertion failed ... UV_HANDLE_CLOSING"),
// which made the npm run test:e2e chain report exit 127 for a test that had passed. Instead: set the
// exit code, let the process end by itself once its handles close, and only force it (later, once
// things have settled) if something such as an open websocket is still holding it.
export function end(code = 0) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1500).unref();
}
