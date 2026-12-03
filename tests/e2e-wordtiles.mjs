// End-to-end Word Tiles: a scripted child (websocket, sending tiles like the UI) plays a whole game
// against an agent that uses only MCP tools (word_helper + "WORD at F5 across" moves).
//   node tests/e2e-wordtiles.mjs                      # live
//   BASE=http://127.0.0.1:8799 node tests/e2e-wordtiles.mjs
// Both sides pick moves with the shared rules + dictionary, the way an agent "brings its own play".
import { BASE, log, assert, rpc, tool, Human } from "./lib.mjs";
import { wordtiles, parseMove, SIZE, cellName } from "../shared/games/wordtiles.js";
import { dict } from "../worker/src/dict.js";

function choose(state) {
  const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  state.board.tiles.forEach((t) => (board[t.row][t.col] = { l: t.letter, star: t.star }));
  const gs = { board, racks: [state.board.your_rack, []], bag: Array(state.board.bag_count).fill("E") };
  return wordtiles.botMove(gs, 0, Math.random, { dict });
}

async function main() {
  log("Target:", BASE);
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e-words", version: "1" } });
  const tools = (await rpc("tools/list", {})).tools.map((t) => t.name);
  assert(tools.includes("word_helper"), "word_helper tool listed");
  const free = await tool("word_helper", { letters: "CATSERO", max: 5 });
  assert(free.words.length === 5 && free.words.every((w) => /^[CATSERO]+$/.test(w.word)), "word_helper from letters");
  const rude = await tool("word_helper", { letters: "SHITXYZ", max: 60 });
  assert(!rude.words.some((w) => w.word === "SHIT"), "rude words are not in the list");

  const kid = new Human("word-tiles");
  await kid.create();
  const join = await tool("join_room", { code: kid.code, name: "E2E Wordsmith" });
  assert(join.ok, "agent join: " + JSON.stringify(join));
  const B = { code: join.code, token: join.token };
  const s0 = await kid.until((s) => s.status === "playing");
  assert(s0.your_turn && s0.board.first_move && s0.board.your_rack.length === 7, "child goes first with 7 tiles");
  const agentView = await tool("get_state", B);
  assert(!JSON.stringify(agentView.state).includes(`"your_rack":${JSON.stringify(s0.board.your_rack)}`), "agent can't see the child's rack");
  assert(agentView.state.board.opponent_rack_count === 7, "agent sees only the child's tile count");
  log("Room", kid.code, "child rack", s0.board.your_rack.join(""));

  let kidMoves = 0, agentMoves = 0, plays = 0, said = 0;
  const kidLoop = (async () => {
    for (let guard = 0; guard < 120; guard++) {
      const s = await kid.until((st) => st.your_turn || st.status === "finished", 60000);
      if (s.status === "finished") return s;
      const mv = choose(s);
      const m = parseMove(mv, s.board.tiles.reduce((b, t) => ((b[t.row][t.col] = { l: t.letter }), b), Array.from({ length: SIZE }, () => Array(SIZE).fill(null))));
      const send = m.type === "play" ? { tiles: m.tiles.map((t) => ({ cell: cellName(t.r, t.c), letter: t.l })) } : m.type === "swap" ? { swap: m.letters.join("") } : "pass";
      const before = s.board.bag_count + ":" + s.board.tiles.length + ":" + JSON.stringify(s.board.last_play);
      kid.send(send);
      kidMoves++;
      await kid.until((st) => st.status === "finished" || `${st.board.bag_count}:${st.board.tiles.length}:${JSON.stringify(st.board.last_play)}` !== before, 30000);
      if (kid.errors.length) throw new Error("child move rejected: " + kid.errors.join("; "));
    }
    throw new Error("child loop ran too long");
  })();

  const agentLoop = (async () => {
    let checkedErrors = false;
    for (let guard = 0; guard < 150; guard++) {
      const w = await tool("wait_for_turn", { ...B, timeout_seconds: 20 });
      assert(w.ok, "wait_for_turn: " + w.error);
      if (w.state.status === "finished") return w.state;
      if (w.timed_out) continue;
      if (!checkedErrors) {
        checkedErrors = true;
        const bad = await tool("make_move", { ...B, move: "QZXJ at A1 across" });
        assert(bad.error, "nonsense rejected");
        const helper = await tool("word_helper", B);
        assert(helper.ok && helper.letters.length === 7, "word_helper uses the agent's own rack");
      }
      const mv = choose(w.state);
      const r = await tool("make_move", { ...B, move: mv });
      assert(r.ok, `agent move "${mv}": ${r.error}`);
      agentMoves++;
      if (r.event.kind === "play") plays++;
      if (r.event.kind === "play" && r.event.score >= 20 && said < 2) { said++; await tool("say", { ...B, text: `${r.event.word}! That was a good one.` }); }
    }
    throw new Error("agent loop ran too long");
  })();

  const [final] = await Promise.all([agentLoop, kidLoop]);
  const kf = await kid.until((s) => s.status === "finished");
  assert(final.status === "finished", "agent sees the game finish");
  const sum = kf.board.scores;
  assert(final.board.your_score === sum[final.you.seat] && kf.board.your_score === sum[kid.seat], "both sides agree on scores");
  const winner = sum[0] === sum[1] ? null : sum[0] > sum[1] ? 0 : 1;
  assert((final.winner?.seat ?? null) === winner, "winner matches the scores");
  log(`Finished (${kf.board.result}) after ${kidMoves} child moves and ${agentMoves} agent moves; ${kf.board.tiles.length} tiles on the board.`);
  log("Scores:", kf.players.map((p) => `${p.name} ${sum[p.seat]}`).join(", "), "| winner:", final.winner?.name ?? "draw");
  log("Agent summary:", final.summary);
  assert(final.board.grid.length === 11 && final.board.grid.every((r) => r.length === 11), "grid shape");
  kid.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
