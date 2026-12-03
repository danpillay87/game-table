// End-to-end Chess: an agent creates a room over MCP, a scripted child joins it like the web UI,
// and they play Scholar's Mate. Then a rematch where the agent resigns.
//   node tests/e2e-chess.mjs                      # live
//   BASE=http://127.0.0.1:8799 node tests/e2e-chess.mjs
import { BASE, log, assert, rpc, tool, Human } from "./lib.mjs";

async function agentMove(B, move) {
  const w = await tool("wait_for_turn", { ...B, timeout_seconds: 20 });
  assert(w.ok && !w.timed_out && w.state.your_turn, "agent should have the move: " + JSON.stringify(w).slice(0, 200));
  const r = await tool("make_move", { ...B, move });
  assert(r.ok, `agent move ${move}: ${r.error}`);
  return r;
}
async function humanMove(h, move) {
  await h.until((s) => s.your_turn);
  const before = h.state.board.plies;
  h.send(move);
  return h.until((s) => s.board.plies > before || s.status === "finished");
}

async function main() {
  log("Target:", BASE);
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e-chess", version: "1" } });
  const games = await tool("list_games", {});
  assert(games.games.some((g) => g.id === "chess" && g.status === "live"), "chess is live");
  const rules = await tool("get_rules", { game: "chess" });
  assert(rules.rules.length > 2, "chess rules");

  const created = await tool("create_room", { game: "chess", name: "E2E Knight" });
  assert(created.ok && created.code && created.token, "agent create: " + JSON.stringify(created));
  const B = { code: created.code, token: created.token };
  assert(created.state.status === "waiting_for_players", "room waits for the child");
  const early = await tool("make_move", { ...B, move: "e4" });
  assert(early.error, "no moves before the child sits down");
  log("Agent created", created.code);

  const kid = new Human("chess");
  await kid.join(created.code);
  const s0 = await kid.until((s) => s.status === "playing");
  assert(s0.board.your_color === "white" && s0.your_turn, "the child plays White and moves first");
  assert(s0.legal_moves.length === 20 && s0.board.legal.length === 20, "20 opening moves");
  log("Child joined as White");

  await humanMove(kid, "e4");
  await agentMove(B, "e7e5");                         // UCI
  await humanMove(kid, { from: "f1", to: "c4" });     // object, like the UI sends
  await agentMove(B, "Nc6");                          // SAN
  await humanMove(kid, "Qh5");
  const bad = await tool("make_move", { ...B, move: "Qd5" });
  assert(bad.error && /legal/.test(bad.error), "illegal move rejected");
  const r = await agentMove(B, "Nf6");
  await tool("say", { ...B, text: "Ooh, I'm guarding my king with my knight!" });
  assert(/Material/.test(r.state.summary) || r.state.summary.length > 10, "summary");
  const fin = await humanMove(kid, "Qxf7#");
  assert(fin.status === "finished" && fin.winner?.seat === kid.seat, "child wins by checkmate");
  assert(fin.board.result === "checkmate", "result is checkmate");
  assert(fin.speech.some((b) => /guarding my king/.test(b.text)), "speech bubble reached the child");

  const agentView = await tool("get_state", B);
  assert(/checkmate/.test(agentView.state.summary), "agent summary mentions checkmate: " + agentView.state.summary);
  const spectator = await tool("get_state", { code: B.code });
  assert(spectator.state.you === null && spectator.state.legal_moves.length === 0, "spectator gets no seat and no moves");
  log("Game 1:", agentView.state.summary);

  kid.ws.send(JSON.stringify({ type: "rematch" }));
  const g2 = await kid.until((s) => s.round === 2 && s.status === "playing");
  assert(g2.board.plies === 0 && g2.your_turn, "rematch resets the board, child to move");
  await humanMove(kid, "d4");
  await agentMove(B, "d5");
  const res = await tool("resign", B);
  assert(res.ok && res.state.winner?.seat === kid.seat, "agent resigns, child wins");
  const k2 = await kid.until((s) => s.round === 2 && s.status === "finished");
  const me = k2.players[kid.seat];
  assert(me.score === 2, "score is 2-0 to the child");
  log("Game 2: agent resigned. Score", k2.players.map((p) => `${p.name} ${p.score}`).join(" / "));
  kid.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
