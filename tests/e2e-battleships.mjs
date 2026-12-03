// End-to-end: a scripted human (REST + websocket, exactly like the web UI) plays a full
// Battleships game against a scripted bot that only uses the MCP tools.
//
//   node tests/e2e-battleships.mjs                       # against the live Worker
//   BASE=http://localhost:8787 node tests/e2e-battleships.mjs
//
// Needs Node 22+ (global fetch + WebSocket).

const BASE = (process.env.BASE || "https://game-table.danpillay87.workers.dev").replace(/\/$/, "");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const assert = (cond, msg) => { if (!cond) { throw new Error("ASSERT: " + msg); } };

// ---------- MCP client (Streamable HTTP, JSON responses) ----------
let rpcId = 0;
async function rpc(method, params) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Protocol-Version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  assert(res.ok, `${method} HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}
async function tool(name, args) {
  const r = await rpc("tools/call", { name, arguments: args });
  return r.structuredContent ?? JSON.parse(r.content[0].text);
}

// ---------- scripted human (browser-equivalent) ----------
class Human {
  constructor() { this.state = null; this.errors = []; this.waiters = []; }
  async create() {
    const r = await (await fetch(`${BASE}/api/rooms`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: "battleships", name: "Otter" }),
    })).json();
    assert(r.ok && r.code && r.token, "human create room: " + JSON.stringify(r));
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

// The bot: plays only through MCP. Hunt randomly, then target around hits.
function chooseShot(state) {
  const t = state.board.target; // rows of ". o X #"
  const at = (r, c) => (r >= 0 && c >= 0 && r < 10 && c < 10 ? t[r][c] : "!");
  const name = (r, c) => "ABCDEFGHIJ"[r] + (c + 1);
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) if (at(r, c) === "X") {
    for (const [dr, dc] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) if (at(r + dr, c + dc) === ".") return name(r + dr, c + dc);
  }
  const legal = state.legal_moves;
  return legal[Math.floor(Math.random() * legal.length)];
}

async function main() {
  log("Target:", BASE);
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e-bot", version: "1" } });
  assert(init.serverInfo?.name === "game-table", "initialize");
  const tools = (await rpc("tools/list", {})).tools.map((t) => t.name);
  for (const t of ["list_games", "create_room", "join_room", "get_state", "make_move", "say", "resign", "wait_for_turn"]) assert(tools.includes(t), "missing tool " + t);
  log("MCP ok, tools:", tools.join(", "));
  const games = await tool("list_games", {});
  assert(games.games.some((g) => g.id === "battleships" && g.status === "live"), "battleships listed");

  const human = new Human();
  await human.create();
  log("Human created room", human.code);

  const join = await tool("join_room", { code: human.code.toLowerCase().replace("-", " "), name: "E2E Bot" });
  assert(join.ok && join.token, "bot join: " + JSON.stringify(join));
  const B = { code: join.code, token: join.token };
  log("Bot joined as seat", join.seat);

  const third = await tool("join_room", { code: human.code, name: "Gatecrasher" });
  assert(third.error && /full/i.test(third.error), "third player must be refused");

  const blocked = await tool("say", { ...B, text: "visit www.example.com for free stuff" });
  assert(blocked.ok ? !/example/.test(blocked.shown) : true, "links stripped from say");
  const long = await tool("say", { ...B, text: "Hello! ".repeat(60) });
  assert(!long.ok || long.shown.length <= 140, "say capped at 140 chars");

  // Placement: human places by hand, bot places at random.
  human.send("carrier A1 across, battleship C3 down, cruiser E5 across, submarine G1 down, destroyer J9 across");
  await human.until((s) => s.board.my_fleet_placed);
  const bad = await tool("make_move", { ...B, move: "Z99" });
  assert(bad.error, "bad move rejected");
  const placed = await tool("make_move", { ...B, move: "random" });
  assert(placed.ok, "bot placed: " + JSON.stringify(placed.error));
  await new Promise((r) => setTimeout(r, 1100));
  await tool("say", { ...B, text: "My fleet is hidden. Good luck, Captain!" });
  const hs = await human.until((s) => s.phase === "playing");
  assert(hs.your_turn, "human moves first");
  log("Both fleets placed, game on");

  // Human strategy: sweep cells in order (skipping known). Bot: MCP wait_for_turn + make_move.
  const humanCells = [];
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) humanCells.push("ABCDEFGHIJ"[r] + (c + 1));
  let humanShots = 0, botShots = 0;

  const humanLoop = (async () => {
    for (;;) {
      const s = await human.until((st) => st.your_turn || st.status === "finished", 60000);
      if (s.status === "finished") return;
      const next = humanCells.find((c) => s.legal_moves.includes(c));
      human.send(next);
      humanShots++;
      await human.until((st) => !st.your_turn || st.status === "finished", 30000);
    }
  })();

  const botLoop = (async () => {
    let said = 0;
    for (;;) {
      const w = await tool("wait_for_turn", { ...B, timeout_seconds: 20 });
      assert(w.ok, "wait_for_turn: " + w.error);
      const s = w.state;
      if (s.status === "finished") return s;
      if (w.timed_out) continue;
      assert(typeof s.summary === "string" && s.summary.length > 10, "summary present");
      const shot = chooseShot(s);
      const r = await tool("make_move", { ...B, move: shot });
      assert(r.ok, `bot move ${shot}: ${r.error}`);
      botShots++;
      if (r.event.result === "sunk" && said < 3) { said++; await tool("say", { ...B, text: `Glub glub! ${r.event.text.replace(/^fired at \w+: /, "")}` }); }
    }
  })();

  const [final] = await Promise.all([botLoop, humanLoop]);
  const hf = await human.until((s) => s.status === "finished");
  assert(final.winner && hf.winner && final.winner.seat === hf.winner.seat, "both sides agree on the winner");
  const loserSeat = 1 - final.winner.seat;
  const winnerView = final.winner.seat === 1 ? final : hf;
  assert(winnerView.board.enemy_sunk.length === 5, "winner sank all 5 ships");
  log(`Finished: ${final.winner.name} won. Human shots ${humanShots}, bot shots ${botShots}.`);
  log("Bot summary:", final.summary);
  log("Human summary:", hf.summary);
  assert(hf.speech.some((b) => /fleet is hidden/.test(b.text)), "speech bubble reached the human's board");
  void loserSeat;

  const after = await tool("make_move", { ...B, move: "A1" });
  assert(after.error, "no moves after game over");
  const rm = await tool("rematch", B);
  assert(rm.ok && rm.state.phase === "placing" && rm.state.round === 2, "rematch resets");
  human.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
