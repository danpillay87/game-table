// Game history + admin read route + page beacon + the Pebble fallback seat, against a worker.
//   LOCAL:  npx wrangler dev --port 8799 --ip 127.0.0.1 --var TEST_MODE:1 --var ADMIN_KEY:<16+ chars>
//           BASE=http://127.0.0.1:8799 ADMIN_KEY=<same> node tests/e2e-history.mjs
//   LIVE (read-only proof, plays ONE short Pebble game): BASE=https://game-table.danpillay87.workers.dev
//           ADMIN_KEY=<the real key> LIVE_OK=1 node tests/e2e-history.mjs
// Checks:
//   - admin history: no key / wrong key = 403, POST = 405, GET with the key = the room list and one room
//   - a Pebble game is recorded: game, created time, players with roles (human + pebble), move count with a
//     time per move, a rejected move as an error, a page reconnect, the result when it ends
//   - the beacon lands on the room's record (viewport size), and a beacon can never CREATE a room record
//   - add_pebble: a robot-friend room nobody joined gets Pebble in the empty seat; never in AVM
//   - nothing secret in the history (no seat tokens)
import { BASE, log, assert, Human, ipHeader, end } from "./lib.mjs";

const KEY = process.env.ADMIN_KEY || "";
const LIVE = !/^http:\/\/(127\.0\.0\.1|localhost)/.test(BASE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const aip = () => `h${Math.random().toString(36).slice(2, 10)}`;

async function admin(path, { key = KEY, method = "GET" } = {}) {
  const res = await fetch(`${BASE}/api/admin/history${path}`, {
    method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...ipHeader(aip()) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(300);
  }
}
const detail = (code) => admin(`/${encodeURIComponent(code)}`).then((r) => r.body);

async function pebbleRoom(game, name = "Otter") {
  const r = await (await fetch(`${BASE}/api/rooms`, {
    method: "POST", headers: { "Content-Type": "application/json", ...ipHeader() },
    body: JSON.stringify({ game, name, house_bot: true }),
  })).json();
  assert(r.ok, "create pebble room: " + JSON.stringify(r));
  const h = new Human(game);
  Object.assign(h, { code: r.code, token: r.token, seat: r.seat });
  await h.connect();
  return h;
}

async function main() {
  if (LIVE && process.env.LIVE_OK !== "1") throw new Error("Against the live worker set LIVE_OK=1 (it plays one short Pebble game).");
  assert(KEY.length >= 16, "set ADMIN_KEY (16+ chars, same as the worker's)");
  log("Target:", BASE);

  // ---- auth
  assert((await admin("", { key: "" })).status === 403, "no key = 403");
  assert((await admin("", { key: "wrong-key-wrong-key-wrong" })).status === 403, "wrong key = 403");
  assert((await admin("", { method: "POST" })).status === 405, "POST = 405 (read-only)");
  const list0 = await admin("");
  assert(list0.status === 200 && list0.body.ok && Array.isArray(list0.body.rooms), "list works: " + JSON.stringify(list0.body).slice(0, 200));
  assert(list0.body.retention.days === 30, "retention 30 days");
  log("auth: 403 without/with wrong key, 405 on POST, list ok");

  // ---- a Pebble chess game: human moves, Pebble replies, one illegal move, a reconnect, then resign
  const h = await pebbleRoom("chess");
  log("pebble room", h.code);
  await h.until((s) => s.your_turn, 15000);
  h.send("e2e4");
  await h.until((s) => s.your_turn && s.recent.some((t) => /Pebble/.test(t)) && s.last_move, 15000);
  h.send("e1e5"); // illegal
  await until(() => h.errors.length > 0, 5000);
  assert(h.errors.length > 0, "illegal move rejected");
  // beacon: viewport, on this room (sent the way sendBeacon does: text/plain)
  const b = await fetch(`${BASE}/api/beacon`, { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8", ...ipHeader() },
    body: JSON.stringify({ room: h.code, kind: "viewport", w: 1024, h: 600 }) });
  assert(b.status === 204, "beacon 204: " + b.status);
  // reconnect: close the page socket and open it again
  h.ws.close();
  await sleep(500);
  await h.connect();
  await sleep(500);
  h.ws.send(JSON.stringify({ type: "resign" }));
  await h.until((s) => s.status === "finished", 10000);

  const d = await until(async () => { const x = await detail(h.code); return x.ok && x.ended_at && x.reconnects >= 1 && x.client.length ? x : null; });
  assert(d, "room recorded with end, reconnect and beacon: " + JSON.stringify(await detail(h.code)).slice(0, 600));
  assert(d.game === "chess" && d.mode === "pebble", "game + mode: " + d.game + " " + d.mode);
  assert(d.players[0]?.role === "human" && d.players[0]?.name === "Otter", "human player: " + JSON.stringify(d.players));
  assert(d.players[1]?.role === "pebble" && d.players[1]?.name === "Pebble", "pebble player: " + JSON.stringify(d.players));
  assert(d.moves >= 2 && d.move_times.length === d.moves && d.move_times.every((m) => /^\d{4}-/.test(m.at)), "moves with times: " + JSON.stringify(d.move_times));
  assert(d.move_times.some((m) => m.player === "Pebble") && d.move_times.some((m) => m.player === "Otter"), "both players' moves timed");
  assert(d.errors >= 1 && d.error_log.length >= 1, "error counted: " + JSON.stringify(d.error_log));
  assert(d.client.some((c) => c.kind === "viewport" && c.w === 1024 && c.h === 600), "viewport beacon on the room: " + JSON.stringify(d.client));
  assert(/won/.test(d.result) && d.rounds[0].winner === "Pebble", "result: " + d.result);
  assert(!JSON.stringify(d).includes(h.token), "no seat token in history");
  log(`recorded: ${d.moves} moves, result "${d.result}", reconnects ${d.reconnects}, errors ${d.errors}, beacon ok`);

  const list = await admin("?limit=5");
  assert(list.body.rooms.some((r) => r.room === h.code), "room in the recent list");

  if (!LIVE) {
    // ---- a beacon for a room that was never recorded does not create a record
    await fetch(`${BASE}/api/beacon`, { method: "POST", body: JSON.stringify({ room: "MOTH-ROBIN-11", kind: "error", msg: "boom https://x.y/?token=abc" }), headers: ipHeader() });
    const none = await detail("MOTH-ROBIN-11");
    assert(!none.ok, "beacon can't create a room record");
    const site = (await admin("")).body.site_events;
    assert(site.some((e) => e.kind === "error" && e.msg && !e.msg.includes("token=abc") && !e.msg.includes("https://")), "room-less beacon goes to site events, scrubbed: " + JSON.stringify(site.slice(0, 3)));
    // junk kinds are ignored
    await fetch(`${BASE}/api/beacon`, { method: "POST", body: "not json", headers: ipHeader() });

    // ---- add_pebble: robot-friend room with nobody coming
    const w = new Human("chess");
    await w.create();
    await w.until((s) => s.status === "waiting_for_players", 5000);
    w.ws.send(JSON.stringify({ type: "add_pebble" }));
    const st = await w.until((s) => s.players[1]?.name === "Pebble", 8000);
    assert(st.status === "playing", "game starts with Pebble");
    w.ws.send(JSON.stringify({ type: "add_pebble" }));
    await until(() => w.errors.some((e) => /already taken/.test(e)), 4000);
    assert(w.errors.some((e) => /already taken/.test(e)), "second add_pebble refused: " + JSON.stringify(w.errors));
    const wd = await until(async () => { const x = await detail(w.code); return x.ok && x.players[1]?.role === "pebble" ? x : null; });
    assert(wd && wd.mode === "human", "fallback recorded: mode human, pebble seated");
    // AVM: never
    const a = new Human("avm");
    await a.create();
    a.ws.send(JSON.stringify({ type: "add_pebble" }));
    await until(() => a.errors.length, 4000);
    assert(a.errors.some((e) => /can't play/.test(e)), "AVM refuses Pebble: " + JSON.stringify(a.errors));
    log("add_pebble: seats Pebble in an empty robot-friend seat, refuses when full and in AVM; recorded");
    for (const x of [w, a]) x.ws.close();
  }
  h.ws.close();
  log("PASS");
  end(0);
}

main().catch((e) => { console.error("FAIL", e); end(1); });
