// Reconnecting, using the site's own live-connection code (web/js/net.js), not a copy of it.
//   node tests/e2e-reconnect.mjs                          # against the live Worker
//   BASE=http://127.0.0.1:8799 node tests/e2e-reconnect.mjs
//
// 1. A room that has gone: it expired after 2 hours of quiet while the page was asleep (laptop lid shut,
//    tab put to sleep), so the page reconnects to a room that no longer exists. A browser can't read the
//    HTTP status of a failed websocket handshake, so the server must say so in the page's own words
//    ({type:"expired"}, close code 4000). It used to answer 404, which the page saw only as "the
//    connection dropped", so it retried every 15 seconds for ever, stuck on "Reconnecting…".
// 2. A live room still comes back after a dropped connection: a child playing Pebble loses the
//    connection for a moment, the page reconnects, gets the board back and the game carries on.
// 3. Backoff: waits grow (1 s, 2 s, 4 s...) up to a cap, then the page gives up after a bounded time
//    ("gaveup": Couldn't reconnect) and stops retrying; retryNow() (the Try again button) recovers.
// 4. Waking up: when the tab becomes visible or the device comes back online, the page reconnects at
//    once instead of waiting out a long backoff.
// (tests/e2e-layout.mjs checks the same in a real browser, with the on-screen cards and buttons.)
import { BASE, log, assert, ipHeader, end } from "./lib.mjs";
import { makeRoomCode } from "../shared/util.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// web/js/config.js reads the backend address from the page URL (?api=...), so give it one.
globalThis.location = { search: `?api=${encodeURIComponent(BASE)}`, hostname: "e2e.test" };
const { Live, backoffDelay, RECONNECT } = await import("../web/js/net.js");

function connect(code, token, opts = {}) {
  const seen = { statuses: [], states: [], errors: [], waits: [] };
  const live = new Live(code, token, {
    onState: (s) => seen.states.push(s),
    onError: (m) => seen.errors.push(m),
    onStatus: (s, x) => { seen.statuses.push(s); if (s === "offline" && x?.attempt) seen.waits.push(x.nextInMs); },
    ...opts,
  });
  const until = async (pred, ms, what) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (pred()) return;
    throw new Error(`timed out waiting for ${what}; statuses so far: ${JSON.stringify(seen.statuses)}`);
  };
  return { live, seen, until, state: () => seen.states.at(-1) };
}

async function goneRoom() {
  let code = null;
  for (let i = 0; i < 20 && !code; i++) {
    const c = makeRoomCode();
    const r = await fetch(`${BASE}/api/rooms/${c}`, { headers: ipHeader() }).then((x) => x.json());
    if (r.error && /no room/i.test(r.error)) code = c;
  }
  assert(code, "found a room code that isn't in use");
  log("Reconnecting to a room that has gone:", code);

  // What the page's socket sees: an open, one "expired" message, then close code 4000.
  const raw = await new Promise((res) => {
    const out = { opened: false, msgs: [] };
    const ws = new WebSocket(BASE.replace(/^http/, "ws") + `/api/rooms/${code}/ws?token=${"0".repeat(36)}`);
    ws.onopen = () => (out.opened = true);
    ws.onmessage = (e) => out.msgs.push(JSON.parse(e.data));
    ws.onclose = (e) => res({ ...out, code: e.code });
    setTimeout(() => res({ ...out, code: "no close within 8 s" }), 8000);
  });
  assert(raw.opened, "the handshake succeeds, so the page can be told what happened (a 404 is invisible to a browser)");
  assert(raw.msgs.length === 1 && raw.msgs[0].type === "expired", "the only message is {type:'expired'}: " + JSON.stringify(raw.msgs));
  assert(raw.code === 4000, "closed with 4000 (room expired), got " + raw.code);

  // The site's own reconnect logic: it must stop and report "expired", not loop on "offline".
  const c = connect(code, "0".repeat(36));
  await c.until(() => c.seen.statuses.includes("expired"), 10000, "the page to be told the room has closed");
  await sleep(3500); // a looping page would have retried twice by now (after 1 s and 2 s)
  assert(!c.seen.statuses.includes("offline"), "never shows Reconnecting…: " + JSON.stringify(c.seen.statuses));
  assert(c.live.closed, "the page stops reconnecting");
  assert(c.seen.states.length === 0, "no board for a room that has gone");
  c.live.close();
  log("Gone room: page told it has closed, no reconnect loop. Statuses:", c.seen.statuses.join(" → "));
}

async function pebbleDroppedConnection() {
  const r = await fetch(`${BASE}/api/rooms`, {
    method: "POST", headers: { "Content-Type": "application/json", ...ipHeader() },
    body: JSON.stringify({ game: "battleships", name: "Otter", house_bot: true }),
  }).then((x) => x.json());
  assert(r.ok && r.code && r.token, "practice room with Pebble: " + JSON.stringify(r));
  log("Playing Pebble in", r.code);
  const c = connect(r.code, r.token);
  await c.until(() => c.state(), 10000, "the first board");
  assert(c.state().players[1]?.name === "Pebble" && c.state().players[1].kind === "bot", "Pebble is at the table");

  c.live.send({ move: "random", type: "move" });
  await c.until(() => c.state().phase === "playing" && c.state().your_turn, 15000, "both fleets placed, child's turn");
  const fire = async () => {
    const shots = c.state().board.my_shots.length;
    assert(c.live.send({ type: "move", move: c.state().legal_moves[0] }), "move accepted by the page");
    await c.until(() => c.state().board.my_shots.length > shots, 10000, "the child's shot");
    await c.until(() => c.state().your_turn && c.state().last_move?.seat === 1, 10000, "Pebble's answer");
  };
  await fire();

  // The connection drops without a goodbye (network blip, laptop sleep): the browser reports close code
  // 1006 to the page's handler. The page must reconnect by itself with the same seat.
  const before = c.seen.states.length;
  const dead = c.live.ws, pageOnClose = dead.onclose;
  dead.onclose = dead.onmessage = dead.onopen = null; // that socket is gone as far as the page knows
  pageOnClose.call(dead, { code: 1006, reason: "", wasClean: false });
  dead.close();
  await c.until(() => c.seen.statuses.includes("offline"), 5000, "the drop to be noticed");
  await c.until(() => c.seen.statuses.at(-1) === "online" && c.seen.states.length > before, 10000, "the page to reconnect and get the board back");
  assert(c.state().you?.seat === r.seat && c.state().board.my_shots.length === 1, "same seat, same game after reconnecting");
  await fire();
  await fire();
  assert(!c.seen.statuses.includes("expired"), "a live room never reports expired");
  c.live.close();
  log("Pebble room: reconnected after a drop and kept playing. Statuses:", c.seen.statuses.join(" → "));
}

function backoffMaths() {
  const mid = () => 0.5; // no jitter
  const seq = [0, 1, 2, 3, 4, 5, 6].map((n) => backoffDelay(n, RECONNECT, mid));
  assert(JSON.stringify(seq) === JSON.stringify([1000, 2000, 4000, 8000, 10000, 10000, 10000]), "doubles from 1 s, capped at 10 s: " + seq);
  for (let n = 0; n < 8; n++) for (const r of [0, 0.999]) {
    const d = backoffDelay(n, RECONNECT, () => r), base = Math.min(1000 * 2 ** n, 10000);
    assert(d >= base * 0.85 - 1 && d <= base * 1.15 + 1, `jitter stays within 15%: try ${n} → ${d}`);
  }
  assert(RECONNECT.giveUpMs === 120000, "gives up after 2 minutes by default");
  log("Backoff: 1 s, 2 s, 4 s, 8 s, then every 10 s (±15%), giving up after 2 minutes");
}

// A WebSocket that can't connect (network down): it closes at once with 1006, like a browser's.
const RealWS = globalThis.WebSocket;
let opens = 0;
class DeadWS {
  constructor() { opens++; this.readyState = 0; setTimeout(() => { this.readyState = 3; this.onclose?.({ code: 1006, reason: "", wasClean: false }); }, 5); }
  send() { throw new Error("not open"); }
  close() { this.readyState = 3; }
}

async function pebbleRoom() {
  const r = await fetch(`${BASE}/api/rooms`, {
    method: "POST", headers: { "Content-Type": "application/json", ...ipHeader() },
    body: JSON.stringify({ game: "chess", name: "Otter", house_bot: true }),
  }).then((x) => x.json());
  assert(r.ok && r.code && r.token, "practice room: " + JSON.stringify(r));
  return r;
}

async function backoffThenGiveUp() {
  const r = await pebbleRoom();
  globalThis.WebSocket = DeadWS;
  opens = 0;
  const c = connect(r.code, r.token, { timing: { baseMs: 40, maxMs: 160, giveUpMs: 900 }, events: new EventTarget() });
  await c.until(() => c.seen.statuses.includes("gaveup"), 4000, "the page to give up");
  const w = c.seen.waits;
  assert(w.length >= 4, "retried several times before giving up: " + w);
  assert(w[1] > w[0] * 1.4 && w[2] > w[1] * 1.4, "waits grow: " + w);
  assert(Math.max(...w) <= 160 * 1.15 + 1, "waits are capped: " + w);
  const n = opens;
  await sleep(700);
  assert(opens === n, `no more tries after giving up (${opens - n} extra)`);
  assert(!c.live.closed, "not closed for good: Try again still works");
  globalThis.WebSocket = RealWS;
  c.live.retryNow(); // the "Try again" button
  await c.until(() => c.seen.statuses.at(-1) === "online" && c.seen.states.length > 0, 10000, "Try again to reconnect");
  c.live.close();
  log(`Give up: waits ${w.join(", ")} ms, then "gaveup" and no more tries; Try again reconnected`);
}

async function wakeReconnects() {
  const r = await pebbleRoom();
  const events = new EventTarget();
  for (const ev of ["visibilitychange", "online", "focus"]) {
    globalThis.WebSocket = RealWS;
    const c = connect(r.code, r.token, { timing: { baseMs: 60000, maxMs: 60000 }, events });
    await c.until(() => c.seen.statuses.at(-1) === "online", 10000, "first connection");
    // The connection drops while the network is down: the next automatic try is a minute away.
    globalThis.WebSocket = DeadWS;
    const dead = c.live.ws, onclose = dead.onclose;
    dead.onclose = dead.onmessage = dead.onopen = null;
    onclose.call(dead, { code: 1006, reason: "", wasClean: false });
    dead.close();
    await c.until(() => c.seen.statuses.at(-1) === "offline", 3000, "the drop");
    globalThis.WebSocket = RealWS; // network back
    const t0 = Date.now();
    events.dispatchEvent(new Event(ev));
    await c.until(() => c.seen.statuses.at(-1) === "online", 5000, `reconnect on ${ev}`);
    log(`Wake: "${ev}" reconnected in ${Date.now() - t0} ms (backoff would have waited 60 s)`);
    c.live.close();
  }
  // A tab waking with a socket that looks open but is dead: a ping that gets no pong forces a reconnect.
  const c = connect(r.code, r.token, { timing: { pongWaitMs: 300 }, events });
  await c.until(() => c.seen.statuses.at(-1) === "online", 10000, "connection");
  const zombie = c.live.ws;
  zombie.send = () => {}; // its pings go nowhere
  zombie.onmessage = null;
  events.dispatchEvent(new Event("visibilitychange"));
  await c.until(() => c.live.ws !== zombie && c.seen.statuses.at(-1) === "online", 5000, "a fresh connection after no pong");
  c.live.close();
  log("Wake: a silently dead socket (no pong) was replaced");
}

async function main() {
  log("Target:", BASE);
  backoffMaths();
  await goneRoom();
  await pebbleDroppedConnection();
  await backoffThenGiveUp();
  await wakeReconnects();
  log("PASS");
}

main().then(() => end(0), (e) => { console.error("FAIL", e); end(1); });
