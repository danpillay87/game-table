// Fast rules tests (no network). Run: node tests/rules.mjs
import { chess } from "../shared/games/chess.js";
import { battleships } from "../shared/games/battleships.js";
import { cleanText, normalizeRoomCode } from "../shared/util.js";

let passed = 0;
const fails = [];
function test(name, fn) {
  try { fn(); passed++; } catch (e) { fails.push(`${name}: ${e.message}`); }
}
const eq = (a, b, msg = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, msg) => { if (!v) throw new Error(msg || "expected truthy"); };
const names = { names: ["Kid", "Bot"] };

function chessGame(fen) {
  const gs = chess.create();
  chess.start(gs, { firstSeat: 0 });
  if (fen) { gs.fen = fen; gs.turn = fen.split(" ")[1] === "w" ? gs.white : 1 - gs.white; gs.positions = {}; }
  return gs;
}
function play(gs, ...moves) {
  for (const m of moves) {
    const r = chess.applyMove(gs, gs.turn, m);
    if (r.error) throw new Error(`${m}: ${r.error}`);
  }
  return gs;
}

// ---------- chess ----------
test("child is White and moves first", () => {
  const gs = chess.create();
  chess.start(gs, { firstSeat: 1 });
  eq(gs.white, 1); eq(gs.turn, 1);
  eq(chess.view(gs, 1, names).board.your_color, "white");
});
test("SAN, UCI, dashed and object moves all work", () => {
  const gs = play(chessGame(), "e4", "e7e5", "g1-f3", { from: "b8", to: "c6" });
  eq(gs.history, ["e4", "e5", "Nf3", "Nc6"]);
});
test("illegal move is rejected with suggestions", () => {
  const gs = chessGame();
  const r = chess.applyMove(gs, 0, "e5");
  ok(r.error && /Try one of/.test(r.error), r.error);
});
test("not your turn", () => {
  const gs = chessGame();
  ok(chess.applyMove(gs, 1, "e5").error);
});
test("castling both ways, including 0-0 spelling", () => {
  const gs = chessGame("r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1");
  play(gs, "0-0", "O-O-O");
  const sq = chess.view(gs, 0, names).board.squares;
  eq(sq[7][6], "wK"); eq(sq[7][5], "wR"); eq(sq[0][2], "bK"); eq(sq[0][3], "bR");
});
test("en passant", () => {
  const gs = chessGame("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1");
  play(gs, "exd6");
  const v = chess.view(gs, 0, names);
  eq(v.board.squares[3][3], null, "captured pawn gone");
  eq(v.board.squares[2][3], "wP");
});
test("promotion defaults to queen, can choose knight", () => {
  const a = play(chessGame("8/4P3/8/8/8/8/1k6/7K w - - 0 1"), "e7e8");
  eq(chess.view(a, 0, names).board.squares[0][4], "wQ");
  const b = play(chessGame("8/4P3/8/8/8/8/1k6/7K w - - 0 1"), "e8=N");
  eq(chess.view(b, 0, names).board.squares[0][4], "wN");
});
test("scholar's mate ends the game", () => {
  const gs = play(chessGame(), "e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#");
  eq(gs.phase, "finished"); eq(gs.winner, 0); eq(gs.result, "checkmate");
  ok(/won by checkmate/.test(chess.view(gs, 0, names).summary));
});
test("check is reported", () => {
  const gs = play(chessGame(), "e4", "f5", "Qh5+");
  const v = chess.view(gs, 1, names);
  ok(v.board.in_check); eq(v.board.check_square, "e8");
  ok(/in check/.test(v.summary), v.summary);
});
test("stalemate is a draw", () => {
  // White: Qb6, Kc6. Black: Ka8. After Kc7 Black has no legal move and is not in check.
  const gs = play(chessGame("k7/8/1QK5/8/8/8/8/8 w - - 0 1"), "Kc7");
  eq(gs.phase, "finished"); eq(gs.winner, null); eq(gs.result, "stalemate");
});
test("threefold repetition is a draw", () => {
  const gs = play(chessGame(), "Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8");
  eq(gs.phase, "finished"); eq(gs.winner, null);
});
test("legal moves only listed for the player to move", () => {
  const gs = chessGame();
  eq(chess.view(gs, 0, names).legal_moves.length, 20);
  eq(chess.view(gs, 1, names).legal_moves.length, 0);
});
test("bot always plays legal moves and takes a free queen", () => {
  const gs = chessGame("4k3/8/8/8/8/8/3q4/3RK3 w - - 0 1");
  const m = chess.botMove(gs, 0, () => 0.9);
  eq([m.from, m.to], ["d1", "d2"]);
});
test("bot finds mate in one", () => {
  const gs = chessGame("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1");
  const m = chess.botMove(gs, 0, () => 0.1);
  eq(m.to, "a8");
});
test("resign", () => {
  const gs = chessGame();
  chess.resign(gs, 0);
  eq(gs.winner, 1); eq(gs.result, "resignation");
});

// ---------- battleships ----------
test("battleships: overlapping placement rejected", () => {
  const gs = battleships.create();
  const r = battleships.applyMove(gs, 0, "carrier A1 across, battleship A2 down, cruiser E5 across, submarine G1 down, destroyer J9 across", { full: true, rng: Math.random });
  ok(r.error && /overlaps/.test(r.error), r.error);
});
test("battleships: off-board placement rejected", () => {
  const r = battleships.applyMove(battleships.create(), 0, "carrier A8 across, battleship C3 down, cruiser E5 across, submarine G1 down, destroyer J9 across", { full: true, rng: Math.random });
  ok(r.error && /off the board/.test(r.error), r.error);
});
test("battleships: firing twice at a cell rejected, sunk reported", () => {
  const gs = battleships.create();
  const ctx = { full: true, firstSeat: 0, rng: Math.random };
  const fleet = "carrier A1 across, battleship C1 across, cruiser E1 across, submarine G1 across, destroyer J1 across";
  battleships.applyMove(gs, 0, fleet, ctx);
  battleships.applyMove(gs, 1, fleet, ctx);
  eq(battleships.applyMove(gs, 0, "J1", ctx).event.result, "hit");
  battleships.applyMove(gs, 1, "A10", ctx);
  ok(battleships.applyMove(gs, 0, "J1", ctx).error);
  eq(battleships.applyMove(gs, 0, "J2", ctx).event.result, "sunk");
});

// ---------- safety helpers ----------
test("say filter strips links and blocks rude words", () => {
  eq(cleanText("go to https://x.y now"), "go to now");
  eq(cleanText("you sh1t"), "");
  eq(cleanText("Great scrap, Sussex!"), "Great scrap, Sussex!");
  ok(cleanText("a".repeat(300)).length <= 140);
});
test("room codes are forgiving", () => {
  eq(normalizeRoomCode("otter 37"), "OTTER-37");
  eq(normalizeRoomCode("Otter-37"), "OTTER-37");
  eq(normalizeRoomCode("nope 99"), null);
});

console.log(`${passed} passed, ${fails.length} failed`);
if (fails.length) { console.log(fails.join("\n")); process.exit(1); }
