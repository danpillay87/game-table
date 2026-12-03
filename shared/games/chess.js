// Chess rules via chess.js (BSD-2-Clause). Runs on the Worker only; the browser just renders
// the state it's sent (including legal moves), so it never needs chess.js itself.
import { Chess } from "chess.js";
import { pick } from "../util.js";

const NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const START = new Chess().fen();
const posKey = (fen) => fen.split(" ").slice(0, 4).join(" ");
const colorName = (c) => (c === "w" ? "White" : "Black");

function load(gs) { return new Chess(gs.fen); }

// Performance: chess.js's public moves({verbose:true}) builds a Move object with SAN and two FENs
// for every legal move (about 1.7 ms), which is too slow for a Worker's CPU budget. We use the
// internal generator (_moves, about 40 µs) and _makeMove/_undoMove for the hot paths. These are
// private APIs, so chess.js is pinned to an exact version in package.json.
const sqName = (i) => "abcdefgh"[i & 15] + (8 - (i >> 4));
function fastLegal(c) {
  return c._moves({ legal: true }).map((m) => ({ from: sqName(m.from), to: sqName(m.to), piece: m.piece, captured: m.captured, promotion: m.promotion, raw: m }));
}
function seatOfColor(gs, c) { return c === "w" ? gs.white : 1 - gs.white; }
function colorOfSeat(gs, seat) { return seat === gs.white ? "w" : "b"; }

// Find the legal move the player meant: UCI ("e2e4", "e7e8q"), SAN ("Nf3", "O-O"),
// "e2-e4", or {from, to, promotion}.
function resolve(chess, move) {
  const legal = fastLegal(chess);
  let from, to, promo, san;
  if (move && typeof move === "object") {
    from = move.from; to = move.to; promo = move.promotion; san = move.san;
  } else if (typeof move === "string") {
    const s = move.trim();
    const m = s.match(/^([a-h][1-8])\s*(?:-|x|to)?\s*([a-h][1-8])\s*=?\s*([qrbnQRBN])?$/i);
    if (m) { from = m[1]; to = m[2]; promo = m[3]; } else san = s;
  }
  if (from && to) {
    from = String(from).toLowerCase(); to = String(to).toLowerCase();
    const cands = legal.filter((x) => x.from === from && x.to === to);
    if (!cands.length) return null;
    const p = promo ? String(promo).toLowerCase() : "q";
    return cands.find((x) => !x.promotion || x.promotion === p) || cands[0];
  }
  if (san) {
    const norm = (x) => x.replace(/[+#!?]/g, "").replace(/0/g, "O").replace(/^o-o/i, "O-O");
    const want = norm(String(san));
    const sans = chess.moves(); // same order as the internal generator
    const i = sans.findIndex((x) => norm(x) === want);
    const j = i !== -1 ? i : sans.findIndex((x) => norm(x).toLowerCase() === want.toLowerCase());
    if (j !== -1 && legal[j]) return legal[j];
    try {
      const c2 = new Chess(chess.fen());
      const r = c2.move(String(san), { strict: false });
      return legal.find((x) => x.from === r.from && x.to === r.to && x.promotion === r.promotion) || null;
    } catch { return null; }
  }
  return null;
}

function describe(m) {
  if (!m) return "";
  if (m.flags?.includes("k")) return "castled on the king's side";
  if (m.flags?.includes("q")) return "castled on the queen's side";
  let t = `moved ${NAMES[m.piece]} ${m.from} to ${m.to}`;
  if (m.captured) t += `, taking a ${NAMES[m.captured]}`;
  if (m.promotion) t += `, and it became a ${NAMES[m.promotion]}`;
  return t;
}

function material(board) {
  const sum = { w: 0, b: 0 };
  for (const row of board) for (const sq of row) if (sq) sum[sq.color] += VALUE[sq.type];
  return sum;
}

export const chess = {
  id: "chess",
  title: "Chess",
  blurb: "Kings, queens and clever little pawns.",
  seats: 2,
  rules: [
    "Standard chess rules (castling, en passant, promotion, check, checkmate, stalemate and draws).",
    "The child plays White and moves first, unless both players are agents (then seat 0 is White).",
    'Move with SAN ("e4", "Nf3", "O-O", "exd5", "e8=Q") or from-to squares ("e2e4", "e7e8q"). Promotion defaults to a queen.',
    "state.legal_moves lists every legal move in SAN when it's your turn; state.board.legal has from/to pairs.",
    "board.squares is 8 rows from rank 8 (top, Black's side) down to rank 1; each cell is like \"wP\" (white pawn) or null.",
  ],

  create() {
    return { phase: "waiting", fen: START, white: 0, turn: null, winner: null, result: null, history: [], positions: { [posKey(START)]: 1 }, last: null, moves: 0 };
  },

  start(gs, ctx) {
    if (gs.phase !== "waiting") return;
    gs.white = ctx.firstSeat ?? 0;
    gs.phase = "playing";
    gs.turn = gs.white;
  },

  applyMove(gs, seat, move) {
    if (gs.phase === "finished") return { error: "The game is over." };
    if (gs.phase !== "playing") return { error: "Waiting for a second player to sit down." };
    if (gs.turn !== seat) return { error: "It's not your turn." };
    const c = load(gs);
    const m = resolve(c, move);
    if (!m) {
      const some = c.moves().slice(0, 12).join(", ");
      return { error: `"${String(typeof move === "string" ? move : JSON.stringify(move)).slice(0, 30)}" isn't a legal move here. Try one of: ${some}${c.moves().length > 12 ? "…" : ""}` };
    }
    const done = c.move({ from: m.from, to: m.to, promotion: m.promotion });
    Object.assign(m, { san: done.san, flags: done.flags });
    gs.fen = c.fen();
    gs.history.push(m.san);
    gs.moves++;
    const key = posKey(gs.fen);
    gs.positions[key] = (gs.positions[key] || 0) + 1;
    gs.last = { seat, type: "move", san: m.san, from: m.from, to: m.to, piece: m.piece, captured: m.captured, promotion: m.promotion, flags: m.flags, check: c.inCheck() };

    let result = null;
    if (c.isCheckmate()) result = { winner: seat, reason: "checkmate" };
    else if (c.isStalemate()) result = { winner: null, reason: "stalemate" };
    else if (c.isInsufficientMaterial()) result = { winner: null, reason: "not enough pieces left to checkmate" };
    else if (gs.positions[key] >= 3) result = { winner: null, reason: "the same position three times" };
    else if (c.isDrawByFiftyMoves()) result = { winner: null, reason: "fifty moves with no capture or pawn move" };
    if (result) {
      gs.phase = "finished";
      gs.turn = null;
      gs.winner = result.winner;
      gs.result = result.reason;
    } else gs.turn = 1 - seat;

    const text = `${describe(m)} (${m.san})${result?.reason === "checkmate" ? ": checkmate!" : c.inCheck() ? ": check!" : ""}`;
    return { ok: true, event: { kind: "move", san: m.san, captured: m.captured, check: c.inCheck(), mate: result?.reason === "checkmate", text } };
  },

  resign(gs, seat) {
    gs.phase = "finished";
    gs.winner = 1 - seat;
    gs.turn = null;
    gs.resigned = seat;
    gs.result = "resignation";
  },

  isOver: (gs) => gs.phase === "finished",
  needsAction: (gs, seat) => gs.phase === "playing" && gs.turn === seat,

  view(gs, seat, ctx) {
    const names = ctx.names;
    const me = seat === 0 || seat === 1 ? seat : null;
    const c = load(gs);
    const myColor = me === null ? null : colorOfSeat(gs, me);
    const board = c.board();
    const squares = board.map((row) => row.map((sq) => (sq ? sq.color + sq.type.toUpperCase() : null)));
    const mat = material(board);
    // captured pieces = starting set minus what's on the board
    const startCount = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
    const captured = { w: [], b: [] };
    for (const col of ["w", "b"]) {
      const have = {};
      board.flat().forEach((sq) => sq && sq.color === col && (have[sq.type] = (have[sq.type] || 0) + 1));
      for (const t of ["q", "r", "b", "n", "p"]) for (let i = (have[t] || 0); i < startCount[t]; i++) captured[col].push(t);
    }
    const yourTurn = me !== null && gs.phase === "playing" && gs.turn === me;
    const fast = yourTurn ? fastLegal(c) : [];
    const sans = yourTurn ? c.moves() : [];
    let checkSquare = null;
    if (c.inCheck()) {
      const k = board.flat().find((sq) => sq && sq.type === "k" && sq.color === c.turn());
      checkSquare = k?.square ?? null;
    }

    const parts = [];
    const opp = me === null ? null : 1 - me;
    const oppName = opp === null ? "" : names[opp] || "the other player";
    if (gs.phase === "waiting") parts.push("Chess: waiting for both players.");
    else {
      if (me !== null) parts.push(`You're ${colorName(myColor)}.`);
      const l = gs.last;
      if (l && l.type === "move") {
        const who = l.seat === me ? "You" : names[l.seat] || "They";
        parts.push(`${who} ${describe(l)} (${l.san}).`);
      }
      if (gs.phase === "playing") {
        if (c.inCheck()) parts.push(gs.turn === me ? "Your king is in check!" : `${names[gs.turn]}'s king is in check.`);
        parts.push(gs.turn === me ? "Your move." : `${names[gs.turn] || "Their"} move.`);
        if (me !== null) {
          const mine = mat[myColor], theirs = mat[myColor === "w" ? "b" : "w"];
          parts.push(mine === theirs ? "Material is even." : mine > theirs ? `You're ahead by ${mine - theirs} in material.` : `You're behind by ${theirs - mine} in material.`);
        }
      } else if (gs.phase === "finished") {
        if (gs.resigned !== undefined) parts.push(`${gs.resigned === me ? "You" : names[gs.resigned]} resigned.`);
        if (gs.winner === null) parts.push(`It's a draw (${gs.result}).`);
        else parts.push(gs.winner === me ? `You won by ${gs.result}!` : `${gs.winner === opp ? oppName : names[gs.winner]} won by ${gs.result}.`);
      }
    }

    return {
      phase: gs.phase,
      legal_moves: sans,
      summary: parts.join(" "),
      board: {
        fen: gs.fen,
        squares,
        your_color: myColor === null ? null : colorName(myColor).toLowerCase(),
        white_seat: gs.white,
        turn_color: gs.phase === "playing" ? colorName(c.turn()).toLowerCase() : null,
        in_check: c.inCheck(),
        check_square: checkSquare,
        last_move: gs.last ? { from: gs.last.from, to: gs.last.to, san: gs.last.san, flags: gs.last.flags } : null,
        legal: fast.map((m, i) => ({ from: m.from, to: m.to, san: sans[i], promotion: m.promotion || undefined })),
        captured_white: captured.w, // white pieces that have been taken
        captured_black: captured.b,
        material: { white: mat.w, black: mat.b },
        move_number: Math.floor(gs.history.length / 2) + 1,
        history: gs.history.slice(-40),
        plies: gs.history.length,
        result: gs.result,
      },
    };
  },

  // Pebble's gentle bot: grabs free material, delivers mate, avoids obvious blunders,
  // but plays a random sensible move fairly often so a child can win.
  botMove(gs, seat, rng = Math.random) {
    const c = load(gs);
    const me = colorOfSeat(gs, seat);
    const them = me === "w" ? "b" : "w";
    const moves = fastLegal(c);
    const scored = moves.map((m) => {
      let s = (m.captured ? VALUE[m.captured] * 10 : 0) + (m.promotion ? (m.promotion === "q" ? 80 : -20) : 0) + rng() * 4;
      c._makeMove(m.raw);
      if (c.inCheck()) {
        s += 2;
        if (c._moves({ legal: true }).length === 0) s += 1000; // checkmate
      }
      if (s < 1000 && c.isAttacked(m.to, them)) s -= VALUE[m.piece] * 8;
      c._undoMove();
      return { m, s };
    }).sort((a, b) => b.s - a.s);
    const safe = scored.filter((x) => x.s > -5);
    const choice = scored[0].s >= 1000 || rng() > 0.35 || !safe.length ? scored[0] : pick(safe, rng);
    return { from: choice.m.from, to: choice.m.to, promotion: choice.m.promotion };
  },

  botLine(event, bySelf, rng = Math.random) {
    if (!event || event.kind !== "move") return null;
    if (event.mate) return bySelf ? "Checkmate! That was a fun game." : "Checkmate! You got me. Brilliant!";
    if (bySelf) {
      if (event.captured) return pick([`I took your ${NAMES[event.captured]}!`, `Got your ${NAMES[event.captured]}. Sorry!`], rng);
      if (event.check) return pick(["Check! Watch your king!", "Check!"], rng);
      return rng() < 0.2 ? pick(["Hmm, let me try this.", "Your move!", "I like this square."], rng) : null;
    }
    if (event.captured) return pick([`Oh no, my ${NAMES[event.captured]}!`, `You took my ${NAMES[event.captured]}! Nice.`], rng);
    if (event.check) return pick(["Eek, check! Let me think...", "Ooh, check!"], rng);
    return rng() < 0.15 ? pick(["Good move!", "Interesting...", "Hmm, what are you planning?"], rng) : null;
  },
};
