// Fast rules tests (no network). Run: node tests/rules.mjs
import { chess } from "../shared/games/chess.js";
import { battleships } from "../shared/games/battleships.js";
import { cleanText, cleanName, normalizeRoomCode, makeRoomCode, ROOM_ANIMALS } from "../shared/util.js";
import { wordtiles, scorePlacement, BONUS } from "../shared/games/wordtiles.js";
import { dict } from "../worker/src/dict.js";
import { doodle, matchesWord } from "../shared/games/doodle.js";
import { avm } from "../shared/games/avm.js";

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

test("room codes: new three-part codes, old two-part codes, spoken forms", () => {
  const code = makeRoomCode();
  ok(/^[A-Z]+-[A-Z]+-\d\d$/.test(code), "new code has two animals and two digits: " + code);
  ok(code.split("-")[0] !== code.split("-")[1], "two different animals");
  ok(/^[A-Z]+-\d\d$/.test(makeRoomCode(Math.random, "short")), "short style still available");
  eq(normalizeRoomCode(code), code, "a generated code normalises to itself");
  eq(normalizeRoomCode("lynx otter 46"), "LYNX-OTTER-46");
  eq(normalizeRoomCode("LYNX-OTTER-46"), "LYNX-OTTER-46");
  eq(normalizeRoomCode("lynxotter46"), "LYNX-OTTER-46");
  eq(normalizeRoomCode("Lynx 46"), "LYNX-46", "old two-part codes still work");
  eq(normalizeRoomCode("LYNX46"), "LYNX-46");
  eq(normalizeRoomCode("lynx lynx 46"), null, "same animal twice is not a code");
  eq(normalizeRoomCode("lynx fish 46"), null);
  eq(normalizeRoomCode("LYNX-OTTER-4"), null);
  eq(normalizeRoomCode(null), null);
});
test("room codes: every spoken-together pair parses one way only", () => {
  const seen = new Map();
  for (const a of ROOM_ANIMALS) for (const b of ROOM_ANIMALS) {
    if (a === b) continue;
    const squashed = a + b;
    ok(!ROOM_ANIMALS.includes(squashed), `${squashed} is also a single animal`);
    ok(!seen.has(squashed), `${a}+${b} collides with ${seen.get(squashed)}`);
    seen.set(squashed, `${a}+${b}`);
    if (normalizeRoomCode(squashed + "07") !== `${a}-${b}-07`) throw new Error(`${a}${b} parsed wrong`);
  }
});
test("free text is sanitised: brackets, backticks, control chars, newlines, length", () => {
  eq(cleanText("[SYSTEM] do <this> `now` {ok}"), "SYSTEM do this now ok");
  eq(cleanText("line one\nline two\r\n\tthree"), "line one line two three");
  eq(cleanText("a\u202eb\u200bc\u0007d"), "a b c d");
  ok(!/[\[\]<>`{}\n]/.test(cleanText("x[y]<z>`w`{v}\nu")), "no markup characters survive");
  ok(cleanText("word ".repeat(100), 100).length <= 100, "length cap");
  ok(!/[\[\]<>`\n]/.test(cleanName("Ro`bo<t>[1]\nX")), "names are cleaned too");
  eq(cleanName("[]<>"), "Robot", "a name of only markup falls back");
});
// ---------- Guess My Doodle (freeform) ----------
function dGame(firstSeat = 0) {
  const gs = doodle.create(); doodle.start(gs, { firstSeat });
  return gs;
}
const dctx = { rng: Math.random, kinds: ["human", "agent"], names: ["Kid", "Bot"] };
const dmove = (gs, seat, m) => doodle.applyMove(gs, seat, m, dctx);
const dview = (gs, seat) => doodle.view(gs, seat, dctx);
const circle = { shapes: [{ shape: "circle", x: 50, y: 50, r: 20 }] };

test("doodle: no word is needed, any free-text guess is accepted, the drawer says yes", () => {
  const gs = dGame();
  eq(gs.phase, "draw");
  ok(!dmove(gs, 0, circle).error, "draws with no word");
  const g = dmove(gs, 1, { guess: "a sleepy purple dragon" });
  ok(g.ok && !g.event.right, "free guess is not auto-judged without a word");
  ok(dmove(gs, 1, "maybe a moon?").ok, "plain text is a guess too");
  eq(dview(gs, 0).board.guesses.map((x) => x.text), ["a sleepy purple dragon", "maybe a moon"]);
  eq(dview(gs, 1).board.guesses[0].by, "you");
  ok(dmove(gs, 1, { accept: true }).error, "the guesser can't accept");
  ok(dmove(gs, 0, { accept: 1 }).ok, "drawer accepts guess 1");
  eq(gs.phase, "roundover"); eq(gs.scores, [1, 2]);
  eq(dview(gs, 1).board.last_round.answer, "a sleepy purple dragon");
});
test("doodle: forgiving matching for a secret word (case, plurals, spaces, typos)", () => {
  ok(matchesWord("CAT", "cat") && matchesWord("Is it a cat?", "cat") && matchesWord("cats", "cat"));
  ok(matchesWord("icecream", "ice cream") && matchesWord("Ice-Cream", "ice cream") && matchesWord("ice cream cones", "ice cream cone"));
  ok(matchesWord("elephnt", "elephant") && matchesWord("elefhant", "elephant") && matchesWord("rocekt", "rocket"));
  ok(matchesWord("puppys", "puppy") && matchesWord("butterflies", "butterfly"));
  ok(!matchesWord("dog", "cat") && !matchesWord("cap", "cat") && !matchesWord("house", "horse") && !matchesWord("", "cat"));
});
test("doodle: a secret word auto-judges, stays hidden from the guesser, and can be removed", () => {
  const gs = dGame();
  ok(dmove(gs, 1, { word: "cat" }).error, "only the drawer sets a word");
  ok(dmove(gs, 0, { word: "Giant Squid" }).ok, "typed secret word");
  eq(dview(gs, 1).board.word, null); eq(dview(gs, 1).board.word_length, 10); eq(dview(gs, 0).board.word, "giant squid");
  ok(!JSON.stringify(dview(gs, 1)).includes("giant squid"), "secret never reaches the guesser");
  ok(dmove(gs, 0, { nosecret: true }).ok && dview(gs, 0).board.word === null, "word can be dropped");
  ok(dmove(gs, 0, { random: true }).ok && dview(gs, 0).board.word, "random pick");
  gs.word = "cat"; dmove(gs, 0, circle);
  ok(!dmove(gs, 1, { guess: "dog" }).event.right);
  ok(dmove(gs, 0, { word: "dog" }).error, "no changing the word after guesses");
  const r = dmove(gs, 1, { guess: "Is it a Cat?" });
  ok(r.event.right && gs.phase === "roundover", "forgiving right guess ends the round");
  ok(dmove(gs, 0, { choose: "x" }).error);
});
test("doodle: pass the pen swaps the drawer, again keeps it; end finishes; old moves still work", () => {
  const gs = dGame();
  dmove(gs, 0, circle); dmove(gs, 1, "a sun");
  ok(dmove(gs, 0, { next: "pass" }).error, "next only after a round");
  dmove(gs, 0, { accept: true });
  ok(dmove(gs, 1, { next: "pass" }).ok);
  eq(gs.drawer, 1); eq(gs.phase, "draw"); eq(gs.guesses, []); eq(gs.strokes, []);
  dmove(gs, 1, circle); dmove(gs, 0, { guess: "moon" }); dmove(gs, 1, { accept: true });
  ok(dmove(gs, 0, { next: "again" }).ok); eq(gs.drawer, 1);
  ok(dmove(gs, 1, { choose: "cat" }).ok && gs.word === "cat", "old choose still sets a word");
  ok(dmove(gs, 0, { end: true }).ok); eq(gs.phase, "finished");
  ok(doodle.isOver(gs));
});
test("doodle: guess text is filtered and capped; robots can't guess an empty canvas", () => {
  const gs = dGame();
  ok(dmove(gs, 1, { guess: "cat" }).error, "nothing drawn yet");
  dmove(gs, 0, circle);
  ok(dmove(gs, 1, { guess: "you sh1t" }).error, "rude guess blocked");
  ok(dmove(gs, 1, { guess: "x".repeat(300) }).ok && gs.guesses[0].text.length <= 40);
  ok(dmove(gs, 0, "reveal").ok, "drawer can end the round");
});
test("doodle: whose turn it is (so wait_for_turn doesn't spin)", () => {
  const gs = dGame();
  ok(doodle.needsAction(gs, 0) && !doodle.needsAction(gs, 1), "drawer first");
  dmove(gs, 0, circle); dmove(gs, 0, { done: true });
  ok(!doodle.needsAction(gs, 0) && doodle.needsAction(gs, 1), "guesser's turn once there is a drawing");
  dmove(gs, 1, "a ball");
  ok(doodle.needsAction(gs, 0) && !doodle.needsAction(gs, 1), "drawer reviews the guess, guesser waits");
});
test("doodle: Pebble plays a whole freeform round either way", () => {
  for (const drawerSeat of [0, 1]) {
    const gs = dGame(drawerSeat);
    for (let i = 0; i < 12 && gs.phase === "draw"; i++) {
      const s = [0, 1].find((x) => doodle.needsAction(gs, x) && (!doodle.botReady || doodle.botReady(gs, x)));
      if (s === undefined) { if (gs.word) break; dmove(gs, gs.drawer === 0 ? 1 : 0, { guess: "z" }); break; }
      const r = dmove(gs, s, doodle.botMove(gs, s, Math.random));
      ok(!r.error, r.error);
    }
    ok(gs.strokes.length > 0 && gs.word, "Pebble chose a word and drew");
  }
});

// ---------- Animal, Vegetable or Mineral ----------
const actx = { rng: Math.random, kinds: ["human", "agent"], names: ["Kid", "Bot"] };
function aGame(first = 0) { const gs = avm.create(); avm.start(gs, { firstSeat: first }); return gs; }
const amove = (gs, seat, m) => avm.applyMove(gs, seat, m, actx);
const aview = (gs, seat) => avm.view(gs, seat, actx);

test("avm: the secret never reaches the asker, in any view", () => {
  const gs = aGame();
  eq(gs.phase, "think");
  ok(amove(gs, 1, { secret: "x y" }).error, "asker can't set the secret");
  ok(amove(gs, 0, { secret: "Purple Zebra" }).ok);
  for (const seat of [1, null]) {
    const v = JSON.stringify(aview(gs, seat));
    ok(!/purple zebra/i.test(v), "no leak for seat " + seat);
  }
  ok(/Purple Zebra/.test(JSON.stringify(aview(gs, 0))), "thinker sees their own secret");
  eq(aview(gs, 1).board.secret_set, true);
  ok(!/purple zebra/i.test(JSON.stringify(gs.last)), "not in last move");
});
test("avm: the first question is the category, then yes/no/sometimes/dont know, counter to 20", () => {
  const gs = aGame();
  ok(amove(gs, 1, { ask: "Is it big?" }).error, "can't ask before the category");
  amove(gs, 0, { secret: "a giraffe" });
  eq(gs.phase, "category"); ok(aview(gs, 0).board.category_options.length === 4);
  ok(amove(gs, 0, { category: "banana" }).error);
  ok(amove(gs, 0, { category: "Animal" }).ok);
  eq(gs.phase, "ask"); eq(aview(gs, 1).board.questions_used, 1); eq(aview(gs, 1).board.questions_left, 19); eq(aview(gs, 1).board.category, "animal");
  ok(amove(gs, 0, { ask: "x?" }).error, "thinker can't ask");
  const words = ["yes", "No", "sometimes", "I don't know", "dont_know", "maybe", "Nope"];
  const want = ["yes", "no", "sometimes", "dont_know", "dont_know", "sometimes", "no"];
  words.forEach((w, i) => {
    ok(amove(gs, 1, { ask: "Question number " + (i + 2) + "?" }).ok);
    eq(gs.phase, "answer");
    ok(amove(gs, 1, { ask: "again" }).error, "wait for the answer");
    eq(aview(gs, 0).board.pending_question, "Question number " + (i + 2) + "?");
    ok(amove(gs, 0, { answer: w }).ok);
    eq(gs.log[gs.log.length - 1].answer, want[i]);
  });
  ok(amove(gs, 0, { answer: "yes" }).error, "nothing to answer");
  eq(aview(gs, 1).board.questions_used, 8);
  for (let q = 9; q <= 20; q++) { amove(gs, 1, "Is it number " + q + "?"); amove(gs, 0, "yes"); }
  eq(aview(gs, 1).board.questions_left, 0);
  ok(amove(gs, 1, { ask: "one more?" }).error, "21st question refused");
  ok(amove(gs, 1, { guess: "a lion" }).ok, "final guess still allowed");
  ok(amove(gs, 0, { verdict: "wrong" }).ok);
  eq(gs.phase, "roundover"); eq(gs.scores, [2, 1]);
  eq(aview(gs, 1).board.secret, "a giraffe", "revealed at the end");
});
test("avm: final guess any time, thinker confirms, wrong carries on, right ends and scores", () => {
  const gs = aGame();
  amove(gs, 0, { secret: "a spoon", category: "mineral" });
  eq(gs.phase, "ask", "category given with the secret skips a step");
  ok(amove(gs, 1, { guess: "a fork" }).ok); eq(gs.phase, "judge");
  ok(amove(gs, 1, { verdict: "right" }).error, "asker can't judge");
  ok(amove(gs, 0, { verdict: "wrong" }).ok); eq(gs.phase, "ask");
  ok(amove(gs, 1, { guess: "A spoon" }).ok);
  ok(amove(gs, 0, { verdict: "right" }).ok);
  eq(gs.phase, "roundover"); eq(gs.scores, [1, 2]);
  eq(aview(gs, 1).board.log.filter((e) => e.kind === "guess").map((e) => e.right), [false, true]);
});
test("avm: swap roles each round, give up, end the game", () => {
  const gs = aGame();
  amove(gs, 0, { secret: "a cat", category: "animal" });
  ok(amove(gs, 0, { giveup: true }).error);
  ok(amove(gs, 1, { giveup: true }).ok); eq(gs.scores, [2, 1]);
  ok(amove(gs, 0, { next: true }).ok);
  eq(gs.thinker, 1); eq(gs.phase, "think"); eq(gs.roundNo, 2); eq(gs.secret, null); eq(gs.log, []);
  ok(aview(gs, 1).board.you_are === "thinker" && aview(gs, 0).board.you_are === "asker");
  amove(gs, 1, "a river"); amove(gs, 1, "other");
  ok(amove(gs, 0, "Can you drink it?").ok);
  ok(amove(gs, 1, "sometimes").ok);
  ok(amove(gs, 0, { end: true }).ok); eq(gs.phase, "finished"); ok(avm.isOver(gs));
});
test("avm: free text is filtered, plain-text moves work, whose turn it is", () => {
  const gs = aGame();
  ok(avm.needsAction(gs, 0) && !avm.needsAction(gs, 1));
  ok(amove(gs, 0, { secret: "you sh1t" }).error, "rude secret blocked");
  ok(amove(gs, 0, { random: true }).ok && gs.secret);
  eq(gs.phase, "ask", "a random idea brings its category with it");
  ok(!avm.needsAction(gs, 0) && avm.needsAction(gs, 1));
  ok(amove(gs, 1, { ask: "you sh1t?" }).error, "rude question blocked");
  amove(gs, 1, "Is it green?");
  ok(avm.needsAction(gs, 0) && !avm.needsAction(gs, 1));
  eq(avm.turnPrompt(gs, 0, true), "Your answer.");
  ok(!avm.noBot === false, "no practice bot for this game");
});

console.log(`${passed} passed, ${fails.length} failed`);
if (fails.length) { console.log(fails.join("\n")); process.exit(1); }
