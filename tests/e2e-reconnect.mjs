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
import { BASE, log, assert, ipHeader } from "./lib.mjs";
import { makeRoomCode } from "../shared/util.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// web/js/config.js reads the backend address from the page URL (?api=...), so give it one.
globalThis.location = { search: `?api=${encodeURIComponent(BASE)}`, hostname: "e2e.test" };
const { Live } = await import("../web/js/net.js");

function connect(code, token) {
  const seen = { statuses: [], states: [], errors: [] };
  const live = new Live(code, token, {
    onState: (s) => seen.states.push(s),
    onError: (m) => seen.errors.push(m),
    onStatus: (s) => seen.statuses.push(s),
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

async function main() {
  log("Target:", BASE);
  await goneRoom();
  await pebbleDroppedConnection();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
