// Big-screen spectator for robot matches: /api/watch/live, /api/watch/room/<room>, and the /watch/...
// redirects. Proves the spectator payloads carry PUBLIC information only. LOCAL WORKER ONLY:
//   npx wrangler dev --port 8806 --ip 127.0.0.1 --var TEST_MODE:1 --var ENFORCE_ROBOT_KEY:off \
//     --var ADMIN_KEY:<16+ chars> --var WATCH_IDLE_MS:5000 --var WATCH_MAX_VIEWERS:5
//   BASE=http://127.0.0.1:8806 ADMIN_KEY=<same> IDLE_MS=5000 MAX_VIEWERS=5 node tests/e2e-spectate.mjs
// Checks, per game (Battleships, Chess, Word Tiles, Animal Vegetable or Mineral):
//   - no seat token, watch token or admin key anywhere in any payload, and no key named like a token;
//   - Battleships: before the end only shot cells and SUNK ships' cells appear (never an unhit ship
//     cell), the fleets are revealed only once the game is over;
//   - Word Tiles: no rack letters, only how many tiles each robot holds;
//   - Animal, Vegetable or Mineral: the secret appears nowhere (not even when the thinker SAYS it)
//     until the round is over, then it does;
//   - a child's room (not a robot match) answers exactly like a room that doesn't exist;
//   - /watch/live follows the newest match, wakes early on a move, goes idle when the last match has
//     been over a while; the viewer cap, the rate limit and the /watch redirects.
import { BASE, log, assert, tool, Human, ipHeader, end } from "./lib.mjs";

const KEY = process.env.ADMIN_KEY || "";
const IDLE_MS = Number(process.env.IDLE_MS || 0);
const MAX_VIEWERS = Number(process.env.MAX_VIEWERS || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secrets = new Set([KEY]); // every token we ever see; none may appear in a spectator payload

async function admin(game) {
  const res = await fetch(`${BASE}/api/admin/robot-match`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}`, ...ipHeader(`a${Math.random().toString(36).slice(2, 10)}`) },
    body: JSON.stringify({ game, robots: ["reachy", "coglet"] }),
  });
  const b = await res.json();
  assert(b.ok && b.room, `start ${game} match: ${JSON.stringify(b)}`);
  secrets.add(b.watch_token);
  return b.room;
}
async function seat(room) {
  const r = await tool("join_room", { code: room, name: "Reachy" });
  const c = await tool("join_room", { code: room, name: "Coglet" });
  assert(r.ok && c.ok, `robots sit: ${JSON.stringify(r)} ${JSON.stringify(c)}`);
  secrets.add(r.token); secrets.add(c.token);
  const by = { [r.seat]: r.token, [c.seat]: c.token };
  return { reachy: r.token, coglet: c.token, by, seats: { reachy: r.seat, coglet: c.seat } };
}
let vn = 0;
async function watchRoom(room, { since = -1, viewer = `v${++vn}`, ip } = {}) {
  const res = await fetch(`${BASE}/api/watch/room/${encodeURIComponent(room)}?since=${since}&viewer=${viewer}`, { headers: ipHeader(ip) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}
async function watchLive({ since = -1, room = "", viewer = `v${++vn}` } = {}) {
  const res = await fetch(`${BASE}/api/watch/live?since=${since}&room=${encodeURIComponent(room)}&viewer=${viewer}`, { headers: ipHeader() });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

// The generic no-leak check, run on EVERY spectator payload this test receives.
const BAD_KEY = /token|key$|^key|admin|referee|rack(?!_counts)|^racks?$|^fleets?$|my_ocean|my_ships|legal|lastSay|lastSeen/i;
function noLeak(text, what) {
  for (const s of secrets) if (s) assert(!text.includes(s), `${what}: a token/key leaked into the spectator payload`);
  const walk = (o, path) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      assert(!BAD_KEY.test(k), `${what}: forbidden field "${path}${k}"`);
      walk(v, `${path}${k}.`);
    }
  };
  walk(JSON.parse(text), "");
}

async function battleships() {
  log("-- Battleships");
  const room = await admin("battleships");
  const t = await seat(room);
  const fleet = "carrier A1 across, battleship C1 across, cruiser E1 across, submarine G1 across, destroyer I1 across";
  assert((await tool("make_move", { code: room, token: t.reachy, move: fleet })).ok, "reachy places");
  assert((await tool("make_move", { code: room, token: t.coglet, move: fleet })).ok, "coglet places");
  const first = (await tool("get_state", { code: room, token: t.reachy })).state.your_turn ? "reachy" : "coglet";
  const second = first === "reachy" ? "coglet" : "reachy";
  // first player sinks the destroyer (I1, I2) and hits the carrier (A1); second player misses.
  const fire = async (who, cell) => { const r = await tool("make_move", { code: room, token: t[who], move: cell }); assert(r.ok, `${who} fires ${cell}: ${JSON.stringify(r.error)}`); };
  await fire(first, "I1"); await fire(second, "J10");
  await fire(first, "I2"); await fire(second, "J9");
  await fire(first, "A1"); await fire(second, "J8");
  await tool("say", { code: room, token: t[first], text: "Got your destroyer!" });
  const w = await watchRoom(room);
  assert(w.status === 200 && w.body.mode === "match", "battleships spectator view: " + w.text.slice(0, 200));
  noLeak(w.text, "battleships");
  const s = w.body.state;
  const fs = t.seats[first], ss = t.seats[second];
  const target = s.board.seas[ss]; // the sea `first` has been firing at
  assert(target.shots.length === 3 && target.sunk.length === 1 && target.sunk[0].name === "Destroyer", "the first player's shots and the sunk destroyer show");
  assert(target.revealed === null && s.board.seas[fs].revealed === null, "fleets not revealed while playing");
  for (const sea of s.board.seas) {
    const shot = new Set(sea.shots.map((h) => `${h.row},${h.col}`));
    const sunk = new Set(sea.sunk.flatMap((x) => x.cells.map((c) => `${c.row},${c.col}`)));
    const mentioned = JSON.stringify(sea).match(/"row":\d+,"col":\d+/g) || [];
    for (const m of mentioned) {
      const [, r, c] = m.match(/"row":(\d+),"col":(\d+)/);
      assert(shot.has(`${r},${c}`) || sunk.has(`${r},${c}`), `battleships: an unhit ship cell (${r},${c}) leaked`);
    }
  }
  // The carrier's unhit cells (A2..A5) and every other ship (C1, E1, G1) must not appear at all.
  const t2 = JSON.stringify(target);
  for (const cell of ["A2", "A5", "C1", "E1", "G1"]) assert(!t2.includes(`"${cell}"`), `battleships: ship cell ${cell} leaked`);
  assert(s.board.last_shot && s.board.last_shot.cell === "J8" && s.board.last_shot.sea === fs, "last shot highlighted on the right sea");
  assert(s.moves.length === 6 && s.moves[0].seat === fs && /I1: hit/.test(s.moves[0].text) && /sunk the Destroyer/.test(s.moves[2].text), "move list in order: " + JSON.stringify(s.moves));
  assert(s.speech.some((b) => /destroyer/i.test(b.text)), "speech reaches the spectator");
  assert(s.players.every((p) => p.kind === "agent" && p.avatar === "robot") && s.acting[fs] && !s.acting[ss], "players and whose turn");
  await tool("resign", { code: room, token: t[second] });
  const w2 = await watchRoom(room);
  noLeak(w2.text, "battleships finished");
  assert(w2.body.state.status === "finished" && w2.body.state.winner.seat === fs, "finished, winner named");
  assert(w2.body.state.board.seas.every((x) => Array.isArray(x.revealed) && x.revealed.length === 5), "fleets revealed once it is over");
  log("battleships ok");
  return room;
}

async function chess() {
  log("-- Chess");
  const room = await admin("chess");
  const t = await seat(room);
  const white = t.by[0], black = t.by[1];
  for (const [tok, mv] of [[white, "e4"], [black, "e5"], [white, "Nf3"]]) assert((await tool("make_move", { code: room, token: tok, move: mv })).ok, `chess ${mv}`);
  const w = await watchRoom(room);
  noLeak(w.text, "chess");
  const s = w.body.state;
  assert(s.board.squares[4][4] === "wP" && s.board.squares[5][5] === "wN", "chess board shows the moves");
  assert(s.board.last_move.to === "f3" && s.moves.map((m) => m.text).join(" ") === "e4 e5 Nf3", "chess last move + move list");
  assert(s.acting[1] && !s.acting[0], "black to move");
  log("chess ok");
  return { room, t };
}

async function wordTiles() {
  log("-- Word Tiles");
  const room = await admin("word-tiles");
  const t = await seat(room);
  const st0 = (await tool("get_state", { code: room, token: t.by[0] })).state;
  const st1 = (await tool("get_state", { code: room, token: t.by[1] })).state;
  const racks = [st0.board.your_rack.join(""), st1.board.your_rack.join("")];
  const mover = st0.your_turn ? 0 : 1;
  const ideas = await tool("word_helper", { code: room, token: t.by[mover], max: 20 });
  const word = (ideas.words || []).map((x) => x.word || x).find((x) => x.length >= 2 && x.length <= 5);
  if (word) {
    const start = 6 - Math.floor(word.length / 2);
    const r = await tool("make_move", { code: room, token: t.by[mover], move: `${word} at F${start} across` });
    assert(r.ok, `word tiles play ${word}: ${r.error}`);
  } else assert((await tool("make_move", { code: room, token: t.by[mover], move: "pass" })).ok, "word tiles pass");
  const w = await watchRoom(room);
  noLeak(w.text, "word tiles");
  const s = w.body.state;
  assert(Array.isArray(s.board.rack_counts) && s.board.rack_counts.every((n) => n === 7), "rack counts only: " + JSON.stringify(s.board.rack_counts));
  // No rack, in any order, as an array of letters anywhere in the payload.
  const arrays = [];
  const walk = (o) => { if (Array.isArray(o)) { if (o.every((x) => typeof x === "string" && x.length === 1)) arrays.push([...o].sort().join("")); o.forEach(walk); } else if (o && typeof o === "object") Object.values(o).forEach(walk); };
  walk(s);
  for (const rk of racks) assert(!arrays.includes([...rk].sort().join("")), "a rack leaked as a letter list");
  if (word) assert(s.board.tiles.length === word.length && s.moves.length === 1 && s.board.last_play.cells.length === word.length, "word tiles board, move list and last play");
  log("word tiles ok", word || "(passed)");
}

async function avm() {
  log("-- Animal, Vegetable or Mineral");
  const room = await admin("avm");
  const t = await seat(room);
  const st0 = (await tool("get_state", { code: room, token: t.by[0] })).state;
  const thinker = st0.board.thinker_seat, asker = 1 - thinker;
  assert((await tool("make_move", { code: room, token: t.by[thinker], move: { secret: "a purple giraffe", category: "animal" } })).ok, "secret set");
  assert((await tool("say", { code: room, token: t.by[thinker], text: "Hehe, my secret is a purple giraffe, shh!" })).ok, "thinker blurts the secret");
  assert((await tool("make_move", { code: room, token: t.by[asker], move: { ask: "Is it bigger than a cat?" } })).ok, "ask");
  let w = await watchRoom(room);
  noLeak(w.text, "avm");
  assert(!/giraffe/i.test(w.text), "the secret appears nowhere before the round ends (not even in speech)");
  assert(w.body.state.board.pending_question === "Is it bigger than a cat?" && w.body.state.board.secret === null && w.body.state.board.secret_set, "pending question shows, secret hidden");
  assert(w.body.state.speech.some((b) => /my secret is/.test(b.text)), "the rest of the bubble still shows");
  assert((await tool("make_move", { code: room, token: t.by[thinker], move: { answer: "yes" } })).ok, "answer");
  w = await watchRoom(room);
  assert(!/giraffe/i.test(w.text) && w.body.state.board.log.at(-1).answer === "yes", "answer shows, secret still hidden");
  assert((await tool("make_move", { code: room, token: t.by[asker], move: { giveup: true } })).ok, "give up");
  w = await watchRoom(room);
  noLeak(w.text, "avm roundover");
  assert(w.body.state.board.secret === "a purple giraffe" && w.body.state.board.phase === "roundover", "secret shown once the round is over");
  log("avm ok");
}

async function main() {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error("e2e-spectate runs against a LOCAL worker only");
  assert(KEY.length >= 16, "set ADMIN_KEY (the local worker's 16+ char test value)");
  log("Target:", BASE);

  // A child's room is not watchable: same answer as a room that doesn't exist.
  const kid = new Human("chess");
  await kid.create();
  secrets.add(kid.token);
  const wk = await watchRoom(kid.code);
  const wn = await watchRoom("NONE-SUCH-11");
  assert(wk.status === 404 && wn.status === 404 && wk.text === wn.text, "a child's room answers like a missing one");
  kid.ws.close();

  await battleships();
  await wordTiles();
  await avm();
  const { room: chessRoom, t: ct } = await chess();

  // ---- live: follows the newest match, wakes early on a move
  let l = await watchLive();
  noLeak(l.text, "live");
  assert(l.body.mode === "match" && l.body.room === chessRoom, "live shows the newest match: " + l.text.slice(0, 160));
  const v = l.body.state.version;
  const t0 = Date.now();
  const pending = watchLive({ since: v, room: chessRoom, viewer: "longpoll" });
  await sleep(1200);
  await tool("make_move", { code: chessRoom, token: ct.by[1], move: "Nc6" });
  l = await pending;
  const took = Date.now() - t0;
  assert(l.body.mode === "match" && l.body.state.version > v && took >= 1000 && took < 6000, `live long-poll wakes on a move (${took} ms)`);
  const next = await admin("battleships");
  l = await watchLive({ since: l.body.state.version, room: chessRoom });
  assert(l.body.room === next && l.body.state.status === "waiting_for_players" && l.body.state.robots_still_reserved.length === 2, "live switches to the next match at once");
  const nt = await seat(next);

  // ---- viewer cap (needs a worker started with WATCH_MAX_VIEWERS)
  if (MAX_VIEWERS) {
    // (the live checks above already count as a screen or two on this room)
    const first = await watchRoom(next, { viewer: "cap0" });
    assert(first.status === 200 && first.body.viewers <= MAX_VIEWERS, "a viewer under the cap");
    let over = null, n = first.body.viewers;
    for (let i = 1; i <= MAX_VIEWERS + 1 && !over; i++) {
      const r = await watchRoom(next, { viewer: `cap${i}` });
      if (r.status === 200) n = r.body.viewers; else over = r;
    }
    assert(over && over.status === 503 && over.body.mode === "busy" && n === MAX_VIEWERS, `one screen too many is told to wait (served ${n})`);
    assert((await watchRoom(next, { viewer: "cap0" })).status === 200, "an existing screen keeps watching");
  } else log("(viewer cap skipped: set MAX_VIEWERS to the worker's WATCH_MAX_VIEWERS)");

  // ---- idle: the newest match ends; after WATCH_IDLE_MS live says "waiting"
  await tool("resign", { code: next, token: nt.reachy });
  l = await watchLive({ room: next, viewer: "cap0" });
  assert(l.body.mode === "match" && l.body.state.status === "finished" && l.body.state.winner, "a just-finished match stays on screen with its winner");
  if (IDLE_MS) {
    await sleep(IDLE_MS + 1200);
    l = await watchLive({ room: next, viewer: "cap0" });
    assert(l.body.mode === "idle" && l.body.last && l.body.last.winner && l.body.last.winner.name === "Coglet", "then live goes idle, with the last result: " + l.text);
    noLeak(l.text, "idle");
  } else log("(idle skipped: set IDLE_MS to the worker's WATCH_IDLE_MS)");

  // ---- redirects to the site page; the token page is untouched
  const r1 = await fetch(`${BASE}/watch/live`, { redirect: "manual", headers: ipHeader() });
  assert(r1.status === 302 && /#\/watch\/live$/.test(r1.headers.get("location")), "/watch/live -> the site's #/watch/live");
  const r2 = await fetch(`${BASE}/watch/${chessRoom.toLowerCase()}`, { redirect: "manual", headers: ipHeader() });
  assert(r2.status === 302 && r2.headers.get("location").endsWith(`#/watch/${chessRoom}`), "/watch/<room> -> the site's #/watch/<ROOM>");

  // ---- rate limit (150 a minute per IP)
  const ip = `rl${Math.random().toString(36).slice(2, 8)}`;
  let limited = 0;
  for (let i = 0; i < 160; i++) {
    const res = await fetch(`${BASE}/api/watch/room/NONE-SUCH-11?since=-1&viewer=x`, { headers: ipHeader(ip) });
    if (res.status === 429) limited++;
    await res.arrayBuffer();
  }
  assert(limited >= 5, `spectator calls are rate limited (${limited} of 160 refused)`);

  log("ALL SPECTATOR CHECKS PASSED");
}

main().then(() => end(0)).catch((e) => { console.error(e); end(1); });
