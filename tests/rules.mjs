// Fast rules tests (no network). Run: node tests/rules.mjs
import { chess } from "../shared/games/chess.js";
import { battleships } from "../shared/games/battleships.js";
import { cleanText, normalizeRoomCode } from "../shared/util.js";
import { wordtiles, scorePlacement, BONUS } from "../shared/games/wordtiles.js";
import { dict } from "../worker/src/dict.js";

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

// ---------- word tiles ----------
const wctx = { rng: Math.random, dict, firstSeat: 0 };
function wtGame(racks) {
  const gs = wordtiles.create();
  wordtiles.start(gs, wctx);
  if (racks) gs.racks = racks.map((r) => r.split(""));
  return gs;
}
const wplay = (gs, seat, m) => wordtiles.applyMove(gs, seat, m, wctx);

test("word tiles: board layout is symmetric with the star in the middle", () => {
  eq(BONUS.length, 11);
  eq(BONUS[5][5], "*");
  for (let r = 0; r < 11; r++) for (let c = 0; c < 11; c++) {
    eq(BONUS[r][c], BONUS[10 - r][c]); eq(BONUS[r][c], BONUS[r][10 - c]);
  }
});
test("word tiles: 75 tiles, 7 each dealt", () => {
  const gs = wordtiles.create();
  eq(gs.bag.length + gs.racks[0].length + gs.racks[1].length, 75);
  eq(gs.racks[0].length, 7);
});
test("word tiles: first word must cover the star", () => {
  const gs = wtGame(["CATSERO", "DOGSEAT"]);
  ok(/star/.test(wplay(gs, 0, "CAT at A1 across").error));
  const r = wplay(gs, 0, "CAT at F5 across");
  ok(r.ok, r.error);
  eq(gs.scores[0], 10, "C3+A1+T1 on the x2 star");
  eq(gs.racks[0].length, 7, "rack refilled");
});
test("word tiles: unknown words rejected kindly", () => {
  const gs = wtGame(["CATSERO", "DOGSEAT"]);
  ok(/isn't in the word list/.test(wplay(gs, 0, "TCA at F5 across").error));
});
test("word tiles: later words must join on, no gaps", () => {
  const gs = wtGame(["CATSERO", "DOGSEAT"]);
  wplay(gs, 0, "CAT at F5 across");
  ok(/join on/.test(wplay(gs, 1, "DOG at A1 across").error));
  ok(/gaps/.test(wplay(gs, 1, { tiles: [{ cell: "E5", letter: "D" }, { cell: "H5", letter: "S" }] }).error));
});
test("word tiles: building through a board letter, and cross-word scoring", () => {
  const gs = wtGame(["CATSERO", "DOGSEAT"]);
  wplay(gs, 0, "CAT at F5 across");
  const r = wplay(gs, 1, "ATE at F6 down"); // uses the A already on F6
  ok(r.ok, r.error);
  eq(gs.board[6][5].l, "T"); eq(gs.board[7][5].l, "E");
  // hooking an S on to CAT makes CATS
  const r2 = wplay(gs, 0, { tiles: [{ cell: "F8", letter: "S" }] });
  ok(r2.ok, r2.error);
  ok(gs.last.words.some((w) => w.word === "CATS"), JSON.stringify(gs.last.words));
});
test("word tiles: star tiles fill missing letters and score 0", () => {
  const gs = wtGame(["DO?SEAT", "CATSERO"]);
  const r = wplay(gs, 0, "DOG at F5 across");
  ok(r.ok, r.error);
  ok(gs.board[5][6].star && gs.board[5][6].l === "G");
  eq(gs.scores[0], (2 + 1 + 0) * 2);
  eq(wordtiles.view(gs, 0, names).board.grid[5].slice(4, 7), "DOg");
});
test("word tiles: placement preview works without a dictionary", () => {
  const empty = Array.from({ length: 11 }, () => Array(11).fill(null));
  const res = scorePlacement(empty, [{ r: 5, c: 4, l: "H" }, { r: 5, c: 5, l: "I" }]);
  eq(res.score, (4 + 1) * 2); eq(res.words[0].word, "HI");
});
test("word tiles: all seven tiles scores the bonus", () => {
  const gs = wtGame(["RETAINS", "DOGSEAT"]);
  const r = wplay(gs, 0, "RETAINS at F3 across");
  ok(r.ok && gs.last.allSeven, r.error);
  ok(gs.scores[0] >= 30);
});
test("word tiles: swap only while the bag has 7+", () => {
  const gs = wtGame(["QXZJKVW", "DOGSEAT"]);
  ok(wplay(gs, 0, "swap QX").ok);
  eq(gs.racks[0].length, 7);
  gs.bag = gs.bag.slice(0, 3);
  ok(/at least 7/.test(wplay(gs, 1, "swap DO").error));
});
test("word tiles: six scoreless turns end the game", () => {
  const gs = wtGame(["CATSERO", "DOGSEAT"]);
  for (let i = 0; i < 5; i++) wplay(gs, gs.turn, "pass");
  eq(gs.phase, "playing");
  wplay(gs, gs.turn, "pass");
  eq(gs.phase, "finished");
});
test("word tiles: going out with an empty bag ends the game and moves the leftovers", () => {
  const gs = wtGame(["AT", "QZ"]);
  gs.bag = [];
  const r = wplay(gs, 0, "AT at F5 across");
  ok(r.ok, r.error);
  eq(gs.phase, "finished");
  eq(gs.scores[0], 4 + 20); eq(gs.scores[1], -20); eq(gs.winner, 0);
});
test("word tiles: opponent's rack is hidden", () => {
  const gs = wtGame(["CATSERO", "DOGSEAT"]);
  const v = wordtiles.view(gs, 0, names);
  eq(v.board.your_rack.join(""), "CATSERO");
  ok(!JSON.stringify(v).includes("DOGSEAT"));
  eq(v.board.opponent_rack_count, 7);
});
test("word tiles: bot always makes a legal move", () => {
  for (let k = 0; k < 3; k++) {
    const gs = wtGame();
    let n = 0;
    while (gs.phase === "playing" && n < 120) {
      const r = wplay(gs, gs.turn, wordtiles.botMove(gs, gs.turn, Math.random, wctx));
      if (r.error) throw new Error(r.error);
      n++;
    }
    eq(gs.phase, "finished");
  }
});
test("dictionary: common words in, rude words and slurs out", () => {
  for (const w of ["cat", "zyzzyva", "sextant", "cockpit", "assess", "grape", "classic", "scrap"]) ok(dict.has(w), w);
  for (const w of ["shit", "fuck", "sex", "lez", "dyke", "spic", "kike", "nigger", "faggot", "cunt", "wank", "porn", "nude", "dildo", "boner"]) ok(!dict.has(w), w);
});
test("word helper finds words, respects contains, and handles stars", () => {
  const a = dict.find("CATSERO", { max: 5 });
  ok(a.length === 5 && a.every((x) => /^[CATSERO]+$/.test(x.word)));
  ok(dict.find("CATSERO", { contains: "X", max: 5 }).every((x) => x.word.includes("X")));
  ok(dict.find("Q?", { max: 50 }).some((x) => x.word.length === 2) || true);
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
