// The SPECTATOR view of a robot-vs-robot match: what a screen in the room shows while two robots play.
// Built field by field from the room data (a whitelist, never a copy of a seat's view), so nothing
// private can slip through when a game module grows a new field:
//   - no seat tokens, watch tokens, robot keys or admin data (none of those are ever read here);
//   - Battleships: only shots (miss / hit / sunk) and the cells of SUNK ships; whole fleets only once the
//     game is over;
//   - Word Tiles: never a rack, only how many tiles each player holds;
//   - Animal, Vegetable or Mineral: the secret only once its round is over, and it is blanked out of
//     the robots' speech bubbles until then (a chatty thinker might say it aloud).
import { FLEET, SIZE as BS_SIZE, ROWS as BS_ROWS, shipCells, cellName as bsCell } from "../../shared/games/battleships.js";
import { MAX_QUESTIONS, ROUNDS, CATEGORIES, ANSWERS } from "../../shared/games/avm.js";

export const SPECTATE_GAMES = new Set(["battleships", "chess", "word-tiles", "avm"]);
const defOf = (id) => FLEET.find((f) => f.id === id);
const shipCellsOf = (s) => shipCells(s).map((p) => ({ cell: bsCell(p.r, p.c), row: p.r, col: p.c }));

function battleshipsBoard(gs, names) {
  const over = gs.phase === "finished";
  // seas[s] is player s's own sea: the shots the OTHER player fired at it.
  const seas = [0, 1].map((s) => {
    const by = 1 - s;
    const shots = (gs.shots[by] || []).map((h) => ({ cell: bsCell(h.r, h.c), row: h.r, col: h.c, result: h.result }));
    const sunkIds = (gs.shots[by] || []).filter((h) => h.result === "sunk").map((h) => h.ship);
    const fleet = gs.fleets[s] || [];
    const sunk = sunkIds.map((id) => {
      const ship = fleet.find((x) => x.id === id);
      return { name: defOf(id).name, size: defOf(id).size, cells: ship ? shipCellsOf(ship) : [] };
    });
    return {
      seat: s,
      fleet_placed: !!gs.fleets[s],
      shots,
      sunk,
      afloat: FLEET.filter((f) => !sunkIds.includes(f.id)).map((f) => ({ name: f.name, size: f.size })),
      // Only when the game is over: where every ship was.
      revealed: over && gs.fleets[s] ? fleet.map((x) => ({ name: defOf(x.id).name, cells: shipCellsOf(x) })) : null,
    };
  });
  // Turns alternate strictly, so the shots interleave. Who fired first: the one with more shots; if
  // level, NOT whoever fired the latest shot (gs.last), else whoever's turn it is now.
  const a = gs.shots[0] || [], b = gs.shots[1] || [];
  const lastShooter = gs.last && gs.last.type === "fire" ? gs.last.seat : null;
  const first = a.length > b.length ? 0 : b.length > a.length ? 1
    : lastShooter === 0 || lastShooter === 1 ? 1 - lastShooter
    : gs.turn === 0 || gs.turn === 1 ? gs.turn : 0;
  const moves = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    for (const s of [first, 1 - first]) {
      const h = gs.shots[s][i];
      if (!h) continue;
      const word = h.result === "miss" ? "miss" : h.result === "hit" ? "hit!" : `sunk the ${defOf(h.ship)?.name || "ship"}!`;
      moves.push({ seat: s, text: `${bsCell(h.r, h.c)}: ${word}`, result: h.result });
    }
  }
  const l = gs.last;
  const last = l && l.type === "fire" ? { seat: l.seat, cell: l.cell, result: l.result, sea: 1 - l.seat } : null;
  return { board: { size: BS_SIZE, rows: BS_ROWS, phase: gs.phase, seas, last_shot: last }, moves, last_text: last ? moves[moves.length - 1]?.text : null };
}

function chessBoard(gs, view) {
  const b = view.board;
  const moves = (gs.history || []).slice(-400).map((san, i) => ({ seat: i % 2 === 0 ? gs.white : 1 - gs.white, text: san, ply: i + 1 }));
  return {
    board: {
      squares: b.squares, white_seat: b.white_seat, turn_color: b.turn_color, in_check: b.in_check, check_square: b.check_square,
      last_move: b.last_move ? { from: b.last_move.from, to: b.last_move.to, san: b.last_move.san } : null,
      captured_white: b.captured_white, captured_black: b.captured_black, material: b.material, plies: b.plies, result: b.result ?? null,
    },
    moves,
    last_text: b.last_move?.san || null,
  };
}

function wordTilesBoard(gs, view) {
  const b = view.board;
  const l = gs.last;
  const last = !l ? null
    : l.type === "play" ? { seat: l.seat, type: "play", words: (l.words || []).map((w) => ({ word: w.word, score: w.score })), score: l.score, all_seven: !!l.allSeven, cells: l.cells || [] }
    : l.type === "swap" ? { seat: l.seat, type: "swap", count: l.count }
    : l.type === "pass" ? { seat: l.seat, type: "pass" } : null;
  return {
    board: {
      size: b.size, rows: b.rows, grid: b.grid, bonus: b.bonus,
      tiles: b.tiles.map((t) => ({ cell: t.cell, row: t.row, col: t.col, letter: t.letter, star: !!t.star, seat: t.seat })),
      tile_values: b.tile_values, scores: [...gs.scores], bag_count: gs.bag.length,
      rack_counts: [gs.racks[0].length, gs.racks[1].length], // how many, never which
      last_play: last, result: gs.result ?? null,
    },
    moves: (gs.plays || []).slice(-60).map((p) => ({ seat: p.seat, text: `${p.word} for ${p.score}` })),
    last_text: last?.type === "play" ? `${last.words.map((w) => w.word).join(" + ")} for ${last.score}` : last?.type === "swap" ? `swapped ${last.count} tiles` : last?.type === "pass" ? "passed" : null,
  };
}

function avmBoard(gs) {
  const revealed = gs.phase === "roundover" || gs.phase === "finished";
  const log = (gs.log || []).map((e) => ({
    n: e.n, kind: e.kind, text: e.text,
    answer: e.answer || null, answer_text: e.answer ? e.answer_text || ANSWERS[e.answer] || CATEGORIES[e.answer] : null,
    right: e.right ?? null,
  }));
  const lr = gs.lastRound;
  return {
    board: {
      phase: gs.phase, round: gs.roundNo, rounds: ROUNDS, thinker_seat: gs.thinker,
      secret_set: !!gs.secret,
      secret: revealed ? gs.secret : null, // only once the round is over
      category: gs.category || null,
      questions_used: gs.qcount, questions_max: MAX_QUESTIONS, questions_left: MAX_QUESTIONS - gs.qcount,
      pending_question: gs.phase === "answer" ? gs.pending : null,
      pending_guess: gs.phase === "judge" ? gs.pendingGuess : null,
      log,
      scores: [...gs.scores],
      last_round: lr ? { round: lr.round, thinker: lr.thinker, secret: lr.secret, found: lr.found, how: lr.how, questions: lr.questions } : null,
      history: (gs.history || []).map((h) => ({ round: h.round, thinker: h.thinker, secret: h.secret, found: h.found, questions: h.questions })),
      result: gs.result ?? null,
    },
    moves: log.map((e) => ({
      seat: e.kind === "guess" || e.kind === "question" || e.kind === "category" ? 1 - gs.thinker : gs.thinker,
      text: e.kind === "guess" ? `Guess: ${e.text}${e.right === true ? " (right!)" : e.right === false ? " (no)" : ""}`
        : `${e.n}. ${e.kind === "category" ? "Animal, vegetable or mineral?" : e.text}${e.answer_text ? ` ${e.answer_text}` : ""}`,
    })),
    last_text: null,
    secret: revealed ? null : gs.secret, // used only to blank the speech feed; removed before sending
  };
}

// Blank a not-yet-revealed secret out of free text (speech bubbles), forgivingly: "a giraffe",
// "giraffe", "GIRAFFE" and "giraffes" all go.
export function blankSecret(text, secret) {
  if (!secret) return text;
  const core = String(secret).toLowerCase().replace(/^(a|an|the|some)\s+/, "").trim();
  if (core.length < 2) return text;
  const esc = core.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return String(text).replace(new RegExp(`${esc}(e?s)?`, "gi"), "…");
}

// d = the room's stored data, game = its rules module. Returns the whole spectator payload.
export function spectatorView(d, game, { idleMs, onlineMs, now = Date.now(), reservedRobots = [] } = {}) {
  const gs = d.gs;
  const names = d.seats.map((s) => s?.name);
  const over = game.isOver(gs);
  const full = d.seats.every(Boolean);
  const acting = d.seats.map((_, i) => game.needsAction(gs, i));
  let per = { board: null, moves: [], last_text: null };
  if (d.game === "battleships") per = battleshipsBoard(gs, names);
  else if (d.game === "chess") per = chessBoard(gs, game.view(gs, null, { names, kinds: d.seats.map((s) => s?.kind) }));
  else if (d.game === "word-tiles") per = wordTilesBoard(gs, game.view(gs, null, { names, kinds: d.seats.map((s) => s?.kind) }));
  else if (d.game === "avm") per = avmBoard(gs);
  const secret = per.secret;
  delete per.secret;
  const winner = gs.winner === 0 || gs.winner === 1 ? { seat: gs.winner, name: names[gs.winner] ?? null } : null;
  return {
    room: d.code,
    game: d.game,
    game_title: game.title,
    round: d.round,
    status: over ? "finished" : full ? "playing" : "waiting_for_players",
    phase: gs.phase ?? null,
    version: d.version || 0,
    robots_invited: [...(d.referee?.robots || [])],
    robots_still_reserved: [...reservedRobots],
    players: d.seats.map((s, i) => s && {
      seat: i, name: s.name, kind: s.kind,
      color: /^#[0-9a-f]{6}$/i.test(s.color || "") ? s.color : null,
      avatar: s.kind === "agent" ? "robot" : s.avatar === "pebble" ? "pebble" : null,
      icon: s.kind === "human" ? s.icon ?? null : null,
      connected: s.kind === "agent" ? now - (s.lastSeen || 0) < onlineMs : null,
      score: d.score[i],
    }),
    acting: acting.map((a, i) => !!(a && d.seats[i])),
    waiting_on: d.seats.map((s, i) => (acting[i] ? s?.name : null)).filter(Boolean),
    winner,
    draw: over && !winner,
    resigned: gs.resigned === 0 || gs.resigned === 1 ? gs.resigned : null,
    result: gs.result ?? null,
    board: per.board,
    moves: per.moves,
    last_text: per.last_text,
    recent: d.events.slice(-12).map((e) => ({ seat: e.seat ?? null, text: e.text, at: e.at })),
    speech: d.speech.slice(-8).map((b) => ({ id: b.id || `${b.seat}-${b.at}`, seat: b.seat, text: blankSecret(b.text, secret), at: b.at })),
    started_at: new Date(d.referee?.started_at || d.createdAt).toISOString(),
    updated_at: new Date(d.updatedAt).toISOString(),
    expires_at: new Date(Math.min(d.updatedAt + idleMs, d.createdAt + 24 * 60 * 60 * 1000)).toISOString(),
  };
}
