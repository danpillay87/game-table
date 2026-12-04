// Admin "start a robot match": POST /api/admin/robot-match creates a room with no referee seat, holds BOTH
// seats for the named robots and sends each an invite marked from "referee". LOCAL WORKER ONLY.
//   npx wrangler dev --port 8799 --ip 127.0.0.1 --var TEST_MODE:1 --var ENFORCE_ROBOT_KEY:off --var ADMIN_KEY:<a 16+ char test value>
//   BASE=http://127.0.0.1:8799 ADMIN_KEY=<same test value> node tests/e2e-robot-match.mjs
// Refuses to run against the live Worker (it would create real invites for the real robots).
import { BASE, log, assert, tool, Human, ipHeader, end } from "./lib.mjs";

const KEY = process.env.ADMIN_KEY || "";
// Robot keys, for a local worker started with --var ENFORCE_ROBOT_KEY:on --var ROBOT_KEY_REACHY:.. --var ROBOT_KEY_COGLET:..
const RK = { reachy: process.env.TEST_KEY_REACHY || "", coglet: process.env.TEST_KEY_COGLET || "" };
const inv = (robot) => tool("wait_for_invite", { robot, timeout_s: 1, ...(RK[robot] ? { key: RK[robot] } : {}) });
const rjoin = (code, name, robot) => tool("join_room", { code, name, ...(robot && RK[robot] ? { robot_key: RK[robot] } : {}) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each call gets its own fake client IP (local TEST_MODE only) unless one is given, so the admin rate limit
// (6 a minute per IP) is only hit by the block that tests it.
async function admin(body, { key = KEY, ip = `a${Math.random().toString(36).slice(2, 10)}`, method = "POST" } = {}) {
  const res = await fetch(`${BASE}/api/admin/robot-match`, {
    method,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}), ...ipHeader(ip) },
    body: method === "POST" ? JSON.stringify(body || {}) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function restJoin(code, name = "Fox") {
  return (await fetch(`${BASE}/api/rooms/${encodeURIComponent(code)}/join`, {
    method: "POST", headers: { "Content-Type": "application/json", ...ipHeader() }, body: JSON.stringify({ name }),
  })).json();
}

async function main() {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error("e2e-robot-match runs against a LOCAL worker only (BASE=http://127.0.0.1:8799)");
  assert(KEY.length >= 16, "set ADMIN_KEY (the same 16+ char test value the local worker was started with)");
  log("Target:", BASE);

  // drain anything stale
  for (const robot of ["reachy", "coglet"]) await inv(robot);

  // ---- auth
  assert((await admin({ game: "chess", robots: ["reachy", "coglet"] }, { key: "" })).status === 403, "no key -> 403");
  assert((await admin({ game: "chess", robots: ["reachy", "coglet"] }, { key: "x".repeat(32) })).status === 403, "wrong key -> 403");
  assert((await admin(null, { method: "GET" })).status === 405, "GET -> 405");
  assert((await inv("reachy")).room === null, "a refused admin call sends no invite");
  // not an MCP tool: robots load the public tool list into their brains
  const pub = await (await fetch(`${BASE}/api/tools?format=gemini`)).json();
  assert(!JSON.stringify(pub).includes("robot_match"), "admin route is not in the public tool list");

  // ---- validation
  const bads = [
    [{ game: "snap", robots: ["reachy", "coglet"] }, /Unknown game/],
    [{ game: "doodle", robots: ["reachy", "coglet"] }, /draw/],
    [{ game: "chess", robots: ["reachy"] }, /exactly two/],
    [{ game: "chess", robots: ["reachy", "reachy"] }, /exactly two/],
    [{ game: "chess", robots: ["reachy", "wall-e"] }, /exactly two/],
    [{ game: "chess", robots: "reachy,coglet" }, /exactly two/],
  ];
  for (const [b, re] of bads) {
    const r = await admin(b);
    assert(r.status === 200 && r.body.error && re.test(r.body.error), `rejected ${JSON.stringify(b)}: ${JSON.stringify(r.body)}`);
  }

  // ---- start a match
  const m = await admin({ game: "chess", robots: ["Reachy", "coglet"] });
  assert(m.status === 200 && m.body.ok && m.body.room && m.body.watch_url && m.body.watch_token, "match started: " + JSON.stringify(m.body));
  const { room, watch_token: wt } = m.body;
  assert(m.body.invites_expire_in_s > 0 && m.body.robots.join() === "reachy,coglet", "robots normalised, invite lifetime given");

  // both robots get an invite marked from the referee (delivered once)
  const ir = await inv("reachy");
  const ic = await inv("coglet");
  assert(ir.room === room && ir.from === "referee", "reachy invited by the referee: " + JSON.stringify(ir));
  assert(ic.room === room && ic.from === "referee", "coglet invited by the referee: " + JSON.stringify(ic));
  assert((await inv("reachy")).room === null, "invite consumed");

  // a person's ordinary invite carries no `from` (older robots see exactly what they saw before)
  const kid = new Human("battleships");
  await kid.create();
  assert((await tool("invite_robot", { room: kid.code, robot: "reachy", seat_token: kid.token })).ok, "human invite ok");
  const hi = await inv("reachy");
  assert(hi.room === kid.code && !("from" in hi), "a person's invite has no from: " + JSON.stringify(hi));
  kid.ws.close();

  // ---- both seats are held: a person, a stranger agent, are turned away
  const hj = await restJoin(room);
  assert(hj.error && /reserved/.test(hj.error), "a person can't take a robot-match seat: " + JSON.stringify(hj));
  const sj = await tool("join_room", { code: room, name: "Bob" });
  assert(sj.error && /reserved/.test(sj.error), "a stranger agent can't either");

  // watch view before anyone sits
  const w0 = await (await fetch(`${BASE}/api/rooms/${room}?token=${wt}`, { headers: ipHeader() })).json();
  assert(w0.ok && w0.state.watching && w0.state.status === "waiting_for_players", "watch view works before anyone sits");
  assert(w0.state.robots_still_reserved.sort().join() === "coglet,reachy", "both seats reserved");

  // ---- Reachy sits; Coglet's seat is still held
  const rj = await rjoin(room, "Reachy", "reachy");
  assert(rj.ok && rj.token, "reachy joins: " + JSON.stringify(rj));
  const again = await rjoin(room, "Reachy", "reachy");
  assert(again.error && /reserved/.test(again.error), "the same robot can't take the second seat too");
  const hj2 = await restJoin(room);
  assert(hj2.error && /reserved/.test(hj2.error), "coglet's seat still held after reachy sat");
  // a robot's seat token can't invite anyone (invite_robot needs a person)
  const ri = await tool("invite_robot", { room, robot: "coglet", seat_token: rj.token });
  assert(ri.error, "robot seat can't invite");

  // ---- Coglet sits: the game starts
  const cj = await rjoin(room, "Coglet", "coglet");
  assert(cj.ok && cj.token, "coglet joins: " + JSON.stringify(cj));
  const full = await rjoin(room, "Coglet", "coglet");
  assert(full.error && /full/.test(full.error), "room is full after two robots (still 2 seats)");

  const seats = { [rj.seat]: rj.token, [cj.seat]: cj.token };
  let st = (await tool("get_state", { code: room, token: rj.token })).state;
  assert(st.status === "playing" && st.players.every((p) => p.kind === "agent"), "robot-vs-robot game is on");
  const mover = st.your_turn ? rj.token : cj.token;
  const mv = await tool("make_move", { code: room, token: mover, move: "e4" });
  assert(mv.ok, "first chess move works: " + JSON.stringify(mv));

  // ---- the watch view and page
  const w1 = (await (await fetch(`${BASE}/api/rooms/${room}?token=${wt}`, { headers: ipHeader() })).json()).state;
  assert(w1.status === "playing" && w1.players.map((p) => p.name).sort().join() === "Coglet,Reachy", "watch sees both robots");
  assert(w1.recent.some((t) => /e4/.test(t)), "watch sees the move");
  const raw = JSON.stringify(w1);
  assert(!raw.includes(rj.token) && !raw.includes(cj.token) && !raw.includes(wt) && !("board" in w1) && !("legal_moves" in w1), "watch view leaks no tokens or boards");
  const page = await fetch(`${BASE}/watch/${room}?t=${wt}`, { headers: ipHeader() });
  const html = await page.text();
  assert(page.status === 200 && html.includes(room) && html.includes("Reachy") && !html.includes(wt), "watch page renders, no token in the HTML");
  assert(page.headers.get("referrer-policy") === "no-referrer", "watch page sends no referrer");
  const bad = await fetch(`${BASE}/watch/${room}?t=${"0".repeat(36)}`, { headers: ipHeader() });
  assert(bad.status === 404, "wrong watch token -> 404");
  const seatAsWatch = await fetch(`${BASE}/watch/${room}?t=${rj.token}`, { headers: ipHeader() });
  assert(seatAsWatch.status === 404, "a seat token is not a watch token");
  const wtMove = await tool("make_move", { code: room, token: wt, move: "e5" });
  assert(wtMove.error, "the watch token can't move");
  void seats;

  // ---- rate limit on the admin route (counted before the key check)
  const ip = `adm${Math.random().toString(36).slice(2, 8)}`;
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await admin({ game: "chess", robots: ["reachy", "coglet"] }, { key: "y".repeat(32), ip })).status);
  assert(codes.slice(0, 6).every((c) => c === 403) && codes.slice(6).every((c) => c === 429), "admin route rate limited: " + codes.join(","));

  for (const robot of ["reachy", "coglet"]) await inv(robot);
  await sleep(50);
  log("e2e-robot-match: ALL PASS");
}

main().then(() => end(0)).catch((e) => { console.error(e); end(1); });
