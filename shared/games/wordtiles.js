// Word Tiles: our own letter-tile word game on an 11x11 board.
// Original board layout, tile counts and points. The dictionary is injected (ctx.dict) so this
// module also runs in the browser for placement checks and score previews, without a word list.
import { pick } from "../util.js";

export const SIZE = 11;
export const ROWS = "ABCDEFGHIJK";
export const RACK = 7;
export const ALL_SEVEN_BONUS = 30;
export const CENTER = { r: 5, c: 5 };

// [count, points]. "?" is a star tile: it can be any letter and scores 0.
export const TILES = {
  A: [6, 1], B: [2, 3], C: [2, 3], D: [3, 2], E: [9, 1], F: [2, 4], G: [2, 2], H: [2, 4], I: [5, 1],
  J: [1, 8], K: [1, 5], L: [3, 1], M: [2, 3], N: [4, 1], O: [5, 1], P: [2, 3], Q: [1, 10], R: [4, 1],
  S: [3, 1], T: [5, 1], U: [3, 1], V: [1, 4], W: [1, 4], X: [1, 8], Y: [2, 4], Z: [1, 10], "?": [2, 0],
};
export const VALUES = Object.fromEntries(Object.entries(TILES).map(([k, v]) => [k, v[1]]));

// Bonus squares. T = word x3, D = word x2, t = letter x3, d = letter x2, * = start (word x2).
const TOP = ["T...d.d...T", ".D...t...D.", "..D.d.d.D..", "d..D...D..d", "..d.....d..", ".t...*...t."];
export const BONUS = [...TOP, ...TOP.slice(0, 5).reverse()];
export const BONUS_NAMES = { T: "word ×3", D: "word ×2", t: "letter ×3", d: "letter ×2", "*": "start, word ×2" };

export const cellName = (r, c) => ROWS[r] + (c + 1);
export function parseCell(s) {
  const m = String(s ?? "").trim().toUpperCase().match(/^([A-K])\s*-?\s*(1[01]|[1-9])$/);
  return m ? { r: ROWS.indexOf(m[1]), c: Number(m[2]) - 1 } : null;
}
const inBounds = (r, c) => r >= 0 && c >= 0 && r < SIZE && c < SIZE;
const tileValue = (t) => (t.star ? 0 : VALUES[t.l] || 0);
const rackValue = (rack) => rack.reduce((a, l) => a + (VALUES[l] || 0), 0);

function shuffle(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
function draw(gs, seat) {
  while (gs.racks[seat].length < RACK && gs.bag.length) gs.racks[seat].push(gs.bag.pop());
}
const boardEmpty = (board) => board.every((row) => row.every((x) => !x));

// ---------- placement ----------
// tiles: [{r, c, l, star}] (new tiles only). Returns { words, score, allSeven } or { error }.
// Checks shape and connection; spelling is checked separately against the dictionary.
export function scorePlacement(board, tiles) {
  if (!tiles.length) return { error: "Put some tiles on the board first." };
  const seen = new Set();
  for (const t of tiles) {
    if (!inBounds(t.r, t.c)) return { error: "That goes off the board." };
    if (board[t.r][t.c]) return { error: `There's already a tile on ${cellName(t.r, t.c)}.` };
    const k = t.r * SIZE + t.c;
    if (seen.has(k)) return { error: "Two tiles on the same square." };
    seen.add(k);
  }
  const sameRow = tiles.every((t) => t.r === tiles[0].r);
  const sameCol = tiles.every((t) => t.c === tiles[0].c);
  if (!sameRow && !sameCol) return { error: "Tiles must all be in one line, across or down." };
  const at = (r, c) => (inBounds(r, c) ? board[r][c] || tiles.find((t) => t.r === r && t.c === c) || null : null);
  const isNew = (r, c) => tiles.some((t) => t.r === r && t.c === c);

  let dir;
  if (tiles.length > 1) dir = sameRow ? [0, 1] : [1, 0];
  else {
    const { r, c } = tiles[0];
    dir = at(r, c - 1) || at(r, c + 1) ? [0, 1] : [1, 0];
  }
  // main line: must be gap-free between the first and last new tile
  const along = (t) => (dir[1] ? t.c : t.r);
  const lo = Math.min(...tiles.map(along)), hi = Math.max(...tiles.map(along));
  const fixed = dir[1] ? tiles[0].r : tiles[0].c;
  for (let i = lo; i <= hi; i++) {
    const [r, c] = dir[1] ? [fixed, i] : [i, fixed];
    if (!at(r, c)) return { error: "Leave no gaps: the tiles in your word must touch." };
  }

  const first = boardEmpty(board);
  if (first) {
    if (!tiles.some((t) => t.r === CENTER.r && t.c === CENTER.c)) return { error: `The first word must cover the star in the middle (${cellName(CENTER.r, CENTER.c)}).` };
    if (tiles.length < 2) return { error: "The first word needs at least 2 letters." };
  } else {
    const touches = tiles.some(({ r, c }) => [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dr, dc]) => inBounds(r + dr, c + dc) && board[r + dr][c + dc]));
    if (!touches) return { error: "Your word must join on to a word that's already on the board." };
  }

  const wordFrom = (r, c, [dr, dc]) => {
    while (at(r - dr, c - dc)) { r -= dr; c -= dc; }
    const cells = [];
    while (at(r, c)) { cells.push({ r, c }); r += dr; c += dc; }
    return cells;
  };
  const scoreWord = (cells) => {
    let sum = 0, mult = 1;
    for (const { r, c } of cells) {
      const t = at(r, c);
      let v = tileValue(t);
      if (isNew(r, c)) {
        const b = BONUS[r][c];
        if (b === "d") v *= 2;
        else if (b === "t") v *= 3;
        else if (b === "D" || b === "*") mult *= 2;
        else if (b === "T") mult *= 3;
      }
      sum += v;
    }
    return sum * mult;
  };
  const words = [];
  const main = wordFrom(tiles[0].r, tiles[0].c, dir);
  if (main.length >= 2) words.push(main);
  const cross = [dir[1], dir[0]];
  for (const t of tiles) {
    const w = wordFrom(t.r, t.c, cross);
    if (w.length >= 2) words.push(w);
  }
  if (!words.length) return { error: "Make a word of at least 2 letters." };
  const out = words.map((cells) => ({ word: cells.map(({ r, c }) => at(r, c).l).join(""), cells: cells.map(({ r, c }) => cellName(r, c)), score: scoreWord(cells) }));
  const allSeven = tiles.length === RACK;
  const score = out.reduce((a, w) => a + w.score, 0) + (allSeven ? ALL_SEVEN_BONUS : 0);
  return { words: out, score, allSeven };
}

// Match the letters a play needs against the rack, using star tiles for anything missing.
// Returns { tiles (with star flags), used } or { error }.
function takeFromRack(rack, tiles) {
  const left = [...rack];
  const out = [];
  // explicit stars first, then real letters, then stars for whatever is still missing
  for (const t of tiles) if (t.star) {
    const i = left.indexOf("?");
    if (i === -1) return { error: "You don't have a star tile." };
    left.splice(i, 1);
    out.push({ ...t });
  }
  const pending = [];
  for (const t of tiles) if (!t.star) {
    const i = left.indexOf(t.l);
    if (i !== -1) { left.splice(i, 1); out.push({ ...t }); } else pending.push(t);
  }
  for (const t of pending) {
    const i = left.indexOf("?");
    if (i === -1) return { error: `You don't have the letter ${t.l}.` };
    left.splice(i, 1);
    out.push({ ...t, star: true });
  }
  return { tiles: out, left };
}

// Turn any accepted move form into { type: "play", tiles } | { type: "swap", letters } | { type: "pass" } | { error }.
export function parseMove(move, board) {
  if (typeof move === "string") {
    const s = move.trim();
    if (/^pass$/i.test(s)) return { type: "pass" };
    const sw = s.match(/^(?:swap|exchange)\s+([a-z?*\s]+)$/i);
    if (sw) return { type: "swap", letters: sw[1].toUpperCase().replace(/\s/g, "").replace(/\*/g, "?").split("") };
    const m = s.match(/^(?:play\s+)?([a-z]+)\s+(?:at\s+|from\s+)?([a-k]\s*-?\s*(?:1[01]|[1-9]))\s*(across|down|right|horizontal|vertical|h|v|a|d)?$/i);
    if (m) return wordToTiles(m[1], m[2], m[3] || "across", board);
    return { error: 'Try "CAT at F5 across", "swap QX" or "pass".' };
  }
  if (move && typeof move === "object") {
    if (move.pass || move.type === "pass") return { type: "pass" };
    if (move.swap) return { type: "swap", letters: String(Array.isArray(move.swap) ? move.swap.join("") : move.swap).toUpperCase().replace(/\*/g, "?").split("") };
    if (Array.isArray(move.tiles)) {
      const tiles = [];
      for (const t of move.tiles) {
        const p = parseCell(t.cell ?? t.at) || (Number.isInteger(t.row) && Number.isInteger(t.col) ? { r: t.row, c: t.col } : null);
        const l = String(t.letter ?? t.l ?? "").toUpperCase();
        if (!p || !/^[A-Z]$/.test(l)) return { error: 'Each tile needs a cell like "F6" and a letter.' };
        tiles.push({ ...p, l, star: !!(t.star || t.blank) });
      }
      return { type: "play", tiles };
    }
    if (move.word) return wordToTiles(move.word, move.start ?? move.at ?? move.cell, move.dir ?? move.direction ?? "across", board);
  }
  return { error: 'Try "CAT at F5 across", {"tiles":[{"cell":"F5","letter":"C"}]}, "swap QX" or "pass".' };
}

// "CAT" at F5 across: letters already on the board are skipped; the rest become new tiles.
// Lowercase letters in a mixed-case word mean "use a star tile for this letter".
function wordToTiles(word, start, dirRaw, board) {
  const p = parseCell(start);
  if (!p) return { error: 'Start cell should look like "F5" (row letter A-K, column number 1-11).' };
  const d = String(dirRaw).toLowerCase();
  const down = ["down", "vertical", "v", "d"].includes(d);
  const w = String(word);
  const mixed = w !== w.toUpperCase() && w !== w.toLowerCase();
  const tiles = [];
  for (let i = 0; i < w.length; i++) {
    const r = p.r + (down ? i : 0), c = p.c + (down ? 0 : i);
    if (!inBounds(r, c)) return { error: `"${w.toUpperCase()}" runs off the board.` };
    const L = w[i].toUpperCase();
    const existing = board[r][c];
    if (existing) {
      if (existing.l !== L) return { error: `${cellName(r, c)} already has ${existing.l}, not ${L}.` };
      continue;
    }
    tiles.push({ r, c, l: L, star: mixed && w[i] === w[i].toLowerCase() });
  }
  if (!tiles.length) return { error: "Those letters are all on the board already. Add a new tile!" };
  return { type: "play", tiles };
}

// ---------- game ----------
export const wordtiles = {
  id: "word-tiles",
  title: "Word Tiles",
  blurb: "Build words from letter tiles on a shared board.",
  seats: 2,
  rules: [
    "An 11x11 board. Each player has 7 letter tiles. Rows are A-K (top to bottom), columns 1-11 (left to right). The middle square F6 is the star.",
    "The first word must cover the star. After that, every word must join on to tiles already on the board.",
    "All new tiles go in one line, across or down, with no gaps. Every word formed (including short cross words) must be in the word list.",
    "Score = letter points, with bonus squares: letter x2, letter x3, word x2, word x3. Bonuses only count on the turn you cover them. Using all 7 tiles in one turn scores +30.",
    "Star tiles (?) can be any letter and are worth 0.",
    "Instead of playing you can swap tiles (while the bag has at least 7) or pass. Six scoreless turns in a row (passes or swaps) end the game.",
    "When the bag is empty and someone uses their last tile, the game ends. Leftover tiles are taken off their owner's score and given to the player who finished.",
    'Move formats: "CAT at F5 across" (include letters already on the board; the server works out which tiles are new; lowercase letters in a mixed-case word mean "use a star"), {"tiles":[{"cell":"F5","letter":"C"}]}, "swap QX", "pass".',
    "Use the word_helper tool to list words you can make from your letters.",
  ],

  create(rng = Math.random) {
    const bag = [];
    for (const [l, [n]] of Object.entries(TILES)) for (let i = 0; i < n; i++) bag.push(l);
    shuffle(bag, rng);
    const gs = {
      phase: "waiting", board: Array.from({ length: SIZE }, () => Array(SIZE).fill(null)),
      bag, racks: [[], []], scores: [0, 0], turn: null, winner: null, scoreless: 0, last: null, plays: [], moves: 0,
    };
    draw(gs, 0); draw(gs, 1);
    return gs;
  },

  start(gs, ctx) {
    if (gs.phase !== "waiting") return;
    gs.phase = "playing";
    gs.turn = ctx.firstSeat ?? 0;
  },

  applyMove(gs, seat, move, ctx) {
    if (gs.phase === "finished") return { error: "The game is over." };
    if (gs.phase !== "playing") return { error: "Waiting for a second player to sit down." };
    if (gs.turn !== seat) return { error: "It's not your turn." };
    const m = parseMove(move, gs.board);
    if (m.error) return { error: m.error };
    const rack = gs.racks[seat];
    let event;

    if (m.type === "pass") {
      gs.scoreless++;
      gs.last = { seat, type: "pass" };
      event = { kind: "pass", text: "passed" };
    } else if (m.type === "swap") {
      if (gs.bag.length < RACK) return { error: `You can only swap while the bag has at least ${RACK} tiles. Try playing a word or passing.` };
      if (!m.letters.length || m.letters.length > RACK) return { error: "Say which tiles to swap, like \"swap QX\"." };
      const left = [...rack];
      for (const l of m.letters) { const i = left.indexOf(l); if (i === -1) return { error: `You don't have ${l === "?" ? "a star tile" : l} to swap.` }; left.splice(i, 1); }
      gs.racks[seat] = left;
      draw(gs, seat);
      gs.bag.push(...m.letters);
      shuffle(gs.bag, ctx.rng);
      gs.scoreless++;
      gs.last = { seat, type: "swap", count: m.letters.length };
      event = { kind: "swap", text: `swapped ${m.letters.length} tile${m.letters.length === 1 ? "" : "s"}` };
    } else {
      const take = takeFromRack(rack, m.tiles);
      if (take.error) return { error: take.error };
      const res = scorePlacement(gs.board, take.tiles);
      if (res.error) return { error: res.error };
      const bad = res.words.filter((w) => !ctx.dict.has(w.word)).map((w) => w.word);
      if (bad.length) return { error: `${bad.join(", ")} ${bad.length === 1 ? "isn't" : "aren't"} in the word list. Try another word!` };
      for (const t of take.tiles) gs.board[t.r][t.c] = { l: t.l, star: !!t.star, seat };
      gs.racks[seat] = take.left;
      gs.scores[seat] += res.score;
      draw(gs, seat);
      gs.scoreless = 0;
      const main = res.words[0];
      gs.last = { seat, type: "play", words: res.words.map((w) => ({ word: w.word, score: w.score })), score: res.score, allSeven: res.allSeven, cells: take.tiles.map((t) => cellName(t.r, t.c)) };
      gs.plays.push({ seat, word: main.word, score: res.score });
      event = { kind: "play", word: main.word, score: res.score, allSeven: res.allSeven, text: `played ${res.words.map((w) => w.word).join(" + ")} for ${res.score} point${res.score === 1 ? "" : "s"}${res.allSeven ? " (all seven tiles!)" : ""}` };
    }
    gs.moves++;

    // end of game?
    const out = gs.racks[seat].length === 0 && gs.bag.length === 0;
    if (out || gs.scoreless >= 6) {
      const adjust = [rackValue(gs.racks[0]), rackValue(gs.racks[1])];
      if (out) { gs.scores[seat] += adjust[1 - seat]; gs.scores[1 - seat] -= adjust[1 - seat]; }
      else { gs.scores[0] -= adjust[0]; gs.scores[1] -= adjust[1]; }
      gs.phase = "finished";
      gs.turn = null;
      gs.winner = gs.scores[0] === gs.scores[1] ? null : gs.scores[0] > gs.scores[1] ? 0 : 1;
      gs.result = out ? "all tiles used" : "six turns without a score";
    } else gs.turn = 1 - seat;
    return { ok: true, event };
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
    const opp = me === null ? null : 1 - me;
    const grid = gs.board.map((row) => row.map((t) => (t ? (t.star ? t.l.toLowerCase() : t.l) : ".")).join(""));
    const tiles = [];
    gs.board.forEach((row, r) => row.forEach((t, c) => t && tiles.push({ cell: cellName(r, c), row: r, col: c, letter: t.l, star: t.star, seat: t.seat })));
    const parts = [];
    const nm = (s) => (s === me ? "You" : names[s] || "They");
    if (gs.phase === "waiting") parts.push("Word Tiles: waiting for both players.");
    else {
      if (me !== null) parts.push(`Score: you ${gs.scores[me]}, ${names[opp] || "them"} ${gs.scores[opp]}.`);
      else parts.push(`Score: ${names[0]} ${gs.scores[0]}, ${names[1]} ${gs.scores[1]}.`);
      const l = gs.last;
      if (l?.type === "play") parts.push(`${nm(l.seat)} played ${l.words.map((w) => w.word).join(" + ")} for ${l.score}${l.allSeven ? ", using all seven tiles" : ""}.`);
      else if (l?.type === "swap") parts.push(`${nm(l.seat)} swapped ${l.count} tiles.`);
      else if (l?.type === "pass") parts.push(`${nm(l.seat)} passed.`);
      if (gs.phase === "playing") {
        if (me !== null) parts.push(`Your letters: ${gs.racks[me].map((x) => (x === "?" ? "star" : x)).join(" ")}.`);
        parts.push(gs.turn === me ? "Your turn." : `${names[gs.turn] || "Their"} turn.`);
        if (boardEmpty(gs.board)) parts.push(`The first word must cover the star at ${cellName(CENTER.r, CENTER.c)}.`);
        parts.push(`${gs.bag.length} tiles left in the bag.`);
      } else if (gs.phase === "finished") {
        if (gs.resigned !== undefined) parts.push(`${nm(gs.resigned)} resigned.`);
        parts.push(gs.winner === null ? "It's a draw!" : gs.winner === me ? "You won!" : `${names[gs.winner]} won.`);
      }
    }
    const yourTurn = me !== null && gs.phase === "playing" && gs.turn === me;
    return {
      phase: gs.phase,
      legal_moves: yourTurn ? ["<WORD> at <cell> across|down", ...(gs.bag.length >= RACK ? ["swap <letters>"] : []), "pass"] : [],
      summary: parts.join(" "),
      board: {
        size: SIZE, rows: ROWS, center: cellName(CENTER.r, CENTER.c),
        grid, // "." empty, uppercase letter, lowercase = star tile standing for that letter
        bonus: BONUS, bonus_legend: BONUS_NAMES,
        tiles,
        your_rack: me === null ? [] : gs.racks[me],
        opponent_rack_count: opp === null ? null : gs.racks[opp].length,
        bag_count: gs.bag.length,
        scores: gs.scores,
        your_score: me === null ? null : gs.scores[me],
        opponent_score: opp === null ? null : gs.scores[opp],
        tile_values: VALUES,
        all_seven_bonus: ALL_SEVEN_BONUS,
        can_swap: yourTurn && gs.bag.length >= RACK,
        first_move: boardEmpty(gs.board),
        last_play: gs.last,
        plays: gs.plays.slice(-12),
        result: gs.result ?? null,
      },
    };
  },

  // Pebble: finds real plays by trying words through letters on the board, then picks one of the
  // better ones (not always the best) so a child can keep up.
  botMove(gs, seat, rng = Math.random, ctx) {
    const rack = gs.racks[seat];
    const letters = rack.join("");
    const plays = [];
    const tryPlay = (word, r, c, down) => {
      const m = wordToTiles(word, cellName(r, c), down ? "down" : "across", gs.board);
      if (m.error) return;
      const take = takeFromRack(rack, m.tiles);
      if (take.error) return;
      const res = scorePlacement(gs.board, take.tiles);
      if (res.error || !res.words.every((w) => ctx.dict.has(w.word))) return;
      plays.push({ move: `${word} at ${cellName(r, c)} ${down ? "down" : "across"}`, score: res.score });
    };
    if (boardEmpty(gs.board)) {
      for (const { word } of ctx.dict.find(letters, { max: 30, values: VALUES })) {
        const start = Math.max(0, Math.min(CENTER.c, SIZE - word.length, CENTER.c - Math.floor(word.length / 2)));
        tryPlay(word, CENTER.r, start, false);
        if (plays.length >= 12) break;
      }
    } else {
      const anchors = [];
      gs.board.forEach((row, r) => row.forEach((t, c) => t && anchors.push({ r, c, l: t.l })));
      shuffle(anchors, rng);
      // One search: words from the rack plus any one extra letter (the board letter we build through).
      const cands = ctx.dict.find(letters + "?", { max: 1500, values: VALUES, maxLen: 8, minLen: 2 }).map((x) => x.word);
      let attempts = 0;
      outer: for (const a of anchors.slice(0, 24)) {
        for (const word of cands) {
          const i = word.indexOf(a.l);
          if (i === -1) continue;
          for (const down of [false, true]) {
            if (++attempts > 900 || plays.length >= 12) break outer;
            tryPlay(word, down ? a.r - i : a.r, down ? a.c : a.c - i, down);
          }
        }
      }
      // Second pass, only if that found little: rack-only words laid next to the board (hooks and
      // parallel plays), covering an empty square that touches a tile.
      if (plays.length < 3) {
        const own = ctx.dict.find(letters, { max: 200, values: VALUES, maxLen: 7 }).map((x) => x.word);
        const spots = [];
        for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
          if (gs.board[r][c]) continue;
          if ([[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dr, dc]) => inBounds(r + dr, c + dc) && gs.board[r + dr][c + dc])) spots.push({ r, c });
        }
        shuffle(spots, rng);
        let more = 0;
        hooks: for (const sp of spots.slice(0, 30)) {
          for (const word of own) {
            for (let i = 0; i < word.length; i++) {
              for (const down of [false, true]) {
                if (++more > 900 || plays.length >= 8) break hooks;
                tryPlay(word, down ? sp.r - i : sp.r, down ? sp.c : sp.c - i, down);
              }
            }
          }
        }
      }
    }
    if (plays.length) {
      // A friend at a child's table: prefer short, familiar-looking words over obscure long ones.
      const friendly = (p) => p.score - 4 * Math.max(0, p.move.split(" ")[0].length - 5);
      plays.sort((x, y) => friendly(y) - friendly(x));
      return pick(plays.slice(0, 4), rng).move;
    }
    if (gs.bag.length >= RACK) {
      const hard = rack.filter((l) => "QZXJKVWY".includes(l));
      const swap = (hard.length ? hard : rack.slice(0, 3)).join("");
      return `swap ${swap}`;
    }
    return "pass";
  },

  botLine(event, bySelf, rng = Math.random) {
    if (!event) return null;
    if (bySelf) {
      if (event.kind === "play") return event.allSeven ? "WOW, all seven tiles!" : event.score >= 20 ? pick([`${event.word}! That's ${event.score} points!`, `Ooh, ${event.word} for ${event.score}!`], rng) : rng() < 0.5 ? pick([`I made ${event.word}!`, `${event.word}. Your turn!`], rng) : null;
      if (event.kind === "swap") return "My letters were tricky, so I swapped some.";
      if (event.kind === "pass") return "Hmm, I'll pass this time.";
      return null;
    }
    if (event.kind === "play") return event.allSeven ? "ALL SEVEN TILES?! Amazing!" : event.score >= 15 ? pick([`${event.word}! Great word!`, `${event.score} points! Brilliant!`], rng) : rng() < 0.4 ? pick([`Nice, ${event.word}!`, `Ooh, I like ${event.word}.`], rng) : null;
    return null;
  },
};
