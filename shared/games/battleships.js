// Battleships: 10x10, classic fleet, alternate shots, hit / miss / sunk.
// Pure rules module: no I/O. The Worker owns the state; the UI only renders views.

import { pick } from "../util.js";

export const SIZE = 10;
export const ROWS = "ABCDEFGHIJ";
export const FLEET = [
  { id: "carrier", name: "Carrier", size: 5 },
  { id: "battleship", name: "Battleship", size: 4 },
  { id: "cruiser", name: "Cruiser", size: 3 },
  { id: "submarine", name: "Submarine", size: 3 },
  { id: "destroyer", name: "Destroyer", size: 2 },
];

export const cellName = (r, c) => ROWS[r] + (c + 1);

export function parseCell(s) {
  if (s && typeof s === "object" && Number.isInteger(s.row) && Number.isInteger(s.col)) {
    return s.row >= 0 && s.row < SIZE && s.col >= 0 && s.col < SIZE ? { r: s.row, c: s.col } : null;
  }
  const m = String(s ?? "").trim().toUpperCase().match(/^([A-J])\s*-?\s*(10|[1-9])$/);
  return m ? { r: ROWS.indexOf(m[1]), c: Number(m[2]) - 1 } : null;
}

export function shipCells({ r, c, dir, size }) {
  const out = [];
  for (let i = 0; i < size; i++) out.push(dir === "down" ? { r: r + i, c } : { r, c: c + i });
  return out;
}

function normDir(d) {
  const s = String(d ?? "across").toLowerCase();
  if (["down", "vertical", "v", "d", "col", "column"].includes(s)) return "down";
  if (["across", "horizontal", "h", "a", "right", "row"].includes(s)) return "across";
  return null;
}

function findShipDef(id) {
  const s = String(id ?? "").toLowerCase().trim();
  return FLEET.find((f) => f.id === s || f.name.toLowerCase() === s || (s.length >= 3 && f.id.startsWith(s)));
}

// ships: [{ ship|id, start|cell|row+col, dir }]  ->  { ships } or { error }
export function buildFleet(input) {
  if (!Array.isArray(input) || input.length !== FLEET.length) {
    return { error: `Place exactly ${FLEET.length} ships: ${FLEET.map((f) => `${f.name} (${f.size})`).join(", ")}.` };
  }
  const occupied = new Set();
  const ships = [];
  for (const item of input) {
    const def = findShipDef(item.ship ?? item.id ?? item.name);
    if (!def) return { error: `Unknown ship "${item.ship ?? item.id}".` };
    if (ships.some((s) => s.id === def.id)) return { error: `${def.name} is placed twice.` };
    const start = parseCell(item.start ?? item.cell ?? item.at ?? item);
    if (!start) return { error: `${def.name} needs a start cell like "A1".` };
    const dir = normDir(item.dir ?? item.direction ?? item.orientation);
    if (!dir) return { error: `${def.name} direction must be "across" or "down".` };
    const cells = shipCells({ ...start, dir, size: def.size });
    for (const p of cells) {
      if (p.r >= SIZE || p.c >= SIZE) return { error: `${def.name} at ${cellName(start.r, start.c)} ${dir} goes off the board.` };
      const k = p.r * SIZE + p.c;
      if (occupied.has(k)) return { error: `${def.name} overlaps another ship at ${cellName(p.r, p.c)}.` };
      occupied.add(k);
    }
    ships.push({ id: def.id, r: start.r, c: start.c, dir, size: def.size });
  }
  ships.sort((a, b) => FLEET.findIndex((f) => f.id === a.id) - FLEET.findIndex((f) => f.id === b.id));
  return { ships };
}

export function randomFleet(rng = Math.random) {
  for (;;) {
    const occupied = new Set();
    const ships = [];
    let ok = true;
    for (const def of FLEET) {
      let placed = false;
      for (let tries = 0; tries < 200 && !placed; tries++) {
        const dir = rng() < 0.5 ? "across" : "down";
        const r = Math.floor(rng() * (dir === "down" ? SIZE - def.size + 1 : SIZE));
        const c = Math.floor(rng() * (dir === "across" ? SIZE - def.size + 1 : SIZE));
        const cells = shipCells({ r, c, dir, size: def.size });
        if (cells.some((p) => occupied.has(p.r * SIZE + p.c))) continue;
        cells.forEach((p) => occupied.add(p.r * SIZE + p.c));
        ships.push({ id: def.id, r, c, dir, size: def.size });
        placed = true;
      }
      if (!placed) { ok = false; break; }
    }
    if (ok) return ships;
  }
}

// "carrier A1 across, battleship C3 down, ..." -> array for buildFleet
function parsePlacementText(text) {
  const parts = text.split(/[;,\n]+/).map((s) => s.trim()).filter(Boolean);
  return parts.map((p) => {
    const m = p.match(/^([a-z]+)\s*(?:at\s*)?([a-j]\s*-?\s*(?:10|[1-9]))\s*(\w+)?$/i);
    return m ? { ship: m[1], start: m[2], dir: m[3] ?? "across" } : { ship: p };
  });
}

// Normalise any accepted move form into { type: "place", ships } | { type: "fire", r, c } | { error }
export function parseMove(move) {
  if (typeof move === "string") {
    const s = move.trim();
    if (/^(place\s*)?(random|auto|shuffle|randomly|surprise me)$/i.test(s)) return { type: "random" };
    const cell = parseCell(s.replace(/^(fire|shoot|attack)\s*(at\s*)?/i, ""));
    if (cell) return { type: "fire", ...cell };
    if (/^place\b/i.test(s) || /(carrier|battleship|cruiser|submarine|destroyer)/i.test(s)) {
      return { type: "place", ships: parsePlacementText(s.replace(/^place\s*:?\s*/i, "")) };
    }
    return { error: `Couldn't understand "${s.slice(0, 40)}". Fire with a cell like "B7", or place with "random".` };
  }
  if (move && typeof move === "object") {
    const t = String(move.type ?? move.action ?? "").toLowerCase();
    if (t === "random" || move.random === true) return { type: "random" };
    const ships = move.ships ?? move.place ?? (Array.isArray(move) ? move : null);
    if (ships === "random") return { type: "random" };
    if (Array.isArray(ships)) return { type: "place", ships };
    const target = move.fire ?? move.target ?? move.cell ?? (Number.isInteger(move.row) ? move : null);
    const cell = parseCell(target);
    if (cell) return { type: "fire", ...cell };
  }
  return { error: 'Move must be a cell like "B7", "random" to place your fleet, or {"ships":[...]}.' };
}

function cellsOf(ship) { return shipCells(ship); }

function shipAt(fleet, r, c) {
  return fleet.find((s) => cellsOf(s).some((p) => p.r === r && p.c === c));
}

function isSunk(ship, incoming) {
  return cellsOf(ship).every((p) => incoming.some((h) => h.r === p.r && h.c === p.c));
}

const defOf = (id) => FLEET.find((f) => f.id === id);

export const battleships = {
  id: "battleships",
  title: "Battleships",
  blurb: "Hide your fleet, then take turns firing at each other's sea.",
  seats: 2,
  rules: [
    "Each player hides 5 ships on their own 10x10 sea: Carrier (5), Battleship (4), Cruiser (3), Submarine (3), Destroyer (2).",
    "Ships go across or down, can't overlap, and can touch.",
    "Rows are letters A-J (top to bottom), columns are numbers 1-10 (left to right). A1 is top-left.",
    "Players take turns firing one shot at a cell. The result is miss, hit, or sunk (when every cell of a ship is hit).",
    "First to sink the whole enemy fleet wins.",
    'Place your fleet with make_move("random"), or a list like "carrier A1 across, battleship C3 down, cruiser E5 across, submarine G1 down, destroyer J9 across".',
    'Fire with make_move("B7").',
  ],

  create() {
    return { phase: "placing", fleets: [null, null], shots: [[], []], turn: null, winner: null, moves: 0, last: null };
  },

  // ctx: { full: bool, firstSeat: number, rng }
  applyMove(gs, seat, move, ctx) {
    if (gs.phase === "finished") return { error: "The game is over." };
    const m = parseMove(move);
    if (m.error) return { error: m.error };

    if (m.type === "random" || m.type === "place") {
      if (gs.phase !== "placing") return { error: "Ships are already placed. Fire at a cell like \"B7\"." };
      let ships;
      if (m.type === "random") ships = randomFleet(ctx.rng);
      else {
        const b = buildFleet(m.ships);
        if (b.error) return { error: b.error };
        ships = b.ships;
      }
      gs.fleets[seat] = ships;
      gs.last = { seat, type: "place" };
      if (gs.fleets[0] && gs.fleets[1] && ctx.full) this.start(gs, ctx);
      return { ok: true, event: { kind: "place", text: "placed their fleet" } };
    }

    // fire
    if (gs.phase !== "playing") {
      return { error: gs.fleets[seat] ? "Waiting for the other player to place their fleet." : "Place your fleet first, e.g. make_move(\"random\")." };
    }
    if (gs.turn !== seat) return { error: "It's not your turn." };
    const opp = 1 - seat;
    if (gs.shots[seat].some((s) => s.r === m.r && s.c === m.c)) return { error: `You already fired at ${cellName(m.r, m.c)}.` };
    const target = shipAt(gs.fleets[opp], m.r, m.c);
    const shot = { r: m.r, c: m.c, result: "miss" };
    gs.shots[seat].push(shot);
    if (target) {
      shot.result = "hit";
      shot.ship = target.id;
      if (isSunk(target, gs.shots[seat])) shot.result = "sunk";
    }
    gs.moves++;
    const cell = cellName(m.r, m.c);
    gs.last = { seat, type: "fire", cell, result: shot.result, ship: shot.result === "sunk" ? target.id : undefined };
    const allSunk = gs.fleets[opp].every((s) => isSunk(s, gs.shots[seat]));
    if (allSunk) {
      gs.phase = "finished";
      gs.winner = seat;
      gs.turn = null;
    } else {
      gs.turn = opp;
    }
    const text =
      shot.result === "miss" ? `fired at ${cell}: miss` :
      shot.result === "hit" ? `fired at ${cell}: hit!` :
      `fired at ${cell}: sunk the ${defOf(target.id).name}!`;
    return { ok: true, event: { kind: "fire", cell, result: shot.result, text } };
  },

  // Called when the room fills after both fleets were already placed.
  start(gs, ctx) {
    if (gs.phase === "placing" && gs.fleets[0] && gs.fleets[1]) {
      gs.phase = "playing";
      gs.turn = ctx.firstSeat ?? 0;
    }
  },

  resign(gs, seat) {
    gs.phase = "finished";
    gs.winner = 1 - seat;
    gs.turn = null;
    gs.resigned = seat;
  },

  isOver: (gs) => gs.phase === "finished",

  // Is the game waiting on this seat to act?
  needsAction(gs, seat) {
    if (gs.phase === "placing") return !gs.fleets[seat];
    if (gs.phase === "playing") return gs.turn === seat;
    return false;
  },

  view(gs, seat, ctx) {
    const me = seat === 0 || seat === 1 ? seat : null;
    const names = ctx.names; // [name0, name1]
    const persp = me ?? 0;
    const opp = 1 - persp;
    const myFleet = gs.fleets[persp] || [];
    const incoming = gs.shots[opp];
    const outgoing = gs.shots[persp];

    const myShips = me === null ? [] : myFleet.map((s) => {
      const cells = cellsOf(s);
      const hits = cells.filter((p) => incoming.some((h) => h.r === p.r && h.c === p.c)).length;
      return { id: s.id, name: defOf(s.id).name, size: s.size, start: cellName(s.r, s.c), dir: s.dir, row: s.r, col: s.c,
        cells: cells.map((p) => cellName(p.r, p.c)), hits, sunk: hits === s.size };
    });

    const grid = () => Array.from({ length: SIZE }, () => Array(SIZE).fill("."));
    const ocean = grid();
    if (me !== null) myFleet.forEach((s) => cellsOf(s).forEach((p) => (ocean[p.r][p.c] = "S")));
    incoming.forEach((h) => (ocean[h.r][h.c] = h.result === "miss" ? "o" : "X"));
    const target = grid();
    outgoing.forEach((h) => (target[h.r][h.c] = h.result === "miss" ? "o" : "X"));

    const sunkIds = outgoing.filter((s) => s.result === "sunk").map((s) => s.ship);
    const enemySunk = sunkIds.map((id) => {
      const s = (gs.fleets[opp] || []).find((x) => x.id === id);
      const cells = cellsOf(s);
      cells.forEach((p) => (target[p.r][p.c] = "#"));
      return { id, name: defOf(id).name, size: s.size, row: s.r, col: s.c, dir: s.dir, cells: cells.map((p) => cellName(p.r, p.c)) };
    });
    // When the game ends, reveal the enemy fleet so the child can see where it was.
    const revealed = gs.phase === "finished" && gs.fleets[opp]
      ? gs.fleets[opp].map((s) => ({ id: s.id, name: defOf(s.id).name, size: s.size, row: s.r, col: s.c, dir: s.dir }))
      : undefined;

    const shotList = (arr) => arr.map((s) => ({ cell: cellName(s.r, s.c), row: s.r, col: s.c, result: s.result, ship: s.ship && s.result === "sunk" ? defOf(s.ship).name : undefined }));
    const enemyRemaining = FLEET.filter((f) => !sunkIds.includes(f.id)).map((f) => f.name);
    const myAfloat = myShips.filter((s) => !s.sunk).length;

    const board = {
      size: SIZE,
      rows: ROWS,
      fleet: FLEET,
      legend: { my_ocean: "S ship, X hit on your ship, o their miss, . water", target: "X hit, # sunk ship, o miss, . not fired yet" },
      my_fleet_placed: me !== null && !!gs.fleets[me],
      opponent_fleet_placed: !!gs.fleets[opp],
      my_ships: myShips,
      my_ocean: me === null ? undefined : ocean.map((r) => r.join("")),
      target: target.map((r) => r.join("")),
      my_shots: shotList(outgoing),
      incoming_shots: shotList(incoming),
      enemy_sunk: enemySunk,
      enemy_remaining: enemyRemaining,
      enemy_revealed: revealed,
    };

    let legal = [];
    if (me !== null && gs.phase === "placing" && !gs.fleets[me]) legal = ["random", "<ship> <cell> <across|down>, ... for all 5 ships"];
    if (me !== null && gs.phase === "playing" && gs.turn === me) {
      for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) if (target[r][c] === ".") legal.push(cellName(r, c));
    }

    // Plain-English summary, written from the viewer's point of view.
    const oppName = names[opp] || "the other player";
    const parts = [];
    const lastText = (l) => {
      if (!l || l.type !== "fire") return null;
      const who = l.seat === me ? "You" : names[l.seat] || "They";
      const res = l.result === "miss" ? "missed" : l.result === "hit" ? "hit a ship" : `sank ${l.seat === me ? "their" : "your"} ${defOf(l.ship).name}`;
      return `${who} fired at ${l.cell} and ${res}.`;
    };
    if (gs.phase === "placing") {
      if (me !== null && !gs.fleets[me]) parts.push("Battleships: place your fleet to begin (make_move \"random\" is fine).");
      else if (!gs.fleets[opp]) parts.push(`Your fleet is ready. Waiting for ${oppName} to place theirs.`);
      else parts.push("Both fleets are placed. Waiting for both players to arrive.");
    } else if (gs.phase === "playing") {
      const lt = lastText(gs.last);
      if (lt) parts.push(lt);
      parts.push(gs.turn === me ? "Your turn to fire." : `${names[gs.turn] || "Their"} turn to fire.`);
      if (me !== null) {
        const hits = outgoing.filter((s) => s.result !== "miss").length;
        parts.push(`You've fired ${outgoing.length} shots (${hits} hits) and sunk ${enemySunk.length} of 5 ships.`);
        parts.push(`${myAfloat} of your 5 ships are still afloat.`);
      }
    } else if (gs.phase === "finished") {
      const lt = lastText(gs.last);
      if (lt && gs.resigned === undefined) parts.push(lt);
      if (gs.resigned !== undefined) parts.push(`${gs.resigned === me ? "You" : names[gs.resigned]} resigned.`);
      parts.push(gs.winner === me ? "You won the game!" : me === null ? `${names[gs.winner]} won.` : `${oppName} won the game.`);
    }

    return { board, legal_moves: legal, summary: parts.join(" "), phase: gs.phase };
  },

  // Simple hunt-and-target bot used for the built-in practice friend.
  botMove(gs, seat, rng = Math.random) {
    if (gs.phase === "placing") return "random";
    const shots = gs.shots[seat];
    const tried = new Set(shots.map((s) => s.r * SIZE + s.c));
    // Hits that aren't part of a sunk ship are "live": keep hunting around them.
    const sunkCells = new Set();
    for (const s of shots) if (s.result === "sunk") {
      const ship = gs.fleets[1 - seat].find((x) => x.id === s.ship);
      cellsOf(ship).forEach((p) => sunkCells.add(p.r * SIZE + p.c));
    }
    const live = shots.filter((s) => s.result !== "miss" && !sunkCells.has(s.r * SIZE + s.c));
    const ok = (r, c) => r >= 0 && c >= 0 && r < SIZE && c < SIZE && !tried.has(r * SIZE + c);
    if (live.length) {
      const cands = [];
      if (live.length >= 2) {
        const sameRow = live.every((h) => h.r === live[0].r);
        const sameCol = live.every((h) => h.c === live[0].c);
        if (sameRow) {
          const cs = live.map((h) => h.c);
          cands.push([live[0].r, Math.min(...cs) - 1], [live[0].r, Math.max(...cs) + 1]);
        } else if (sameCol) {
          const rs = live.map((h) => h.r);
          cands.push([Math.min(...rs) - 1, live[0].c], [Math.max(...rs) + 1, live[0].c]);
        }
      }
      for (const h of live) cands.push([h.r - 1, h.c], [h.r + 1, h.c], [h.r, h.c - 1], [h.r, h.c + 1]);
      const good = cands.filter(([r, c]) => ok(r, c));
      if (good.length) { const [r, c] = good[0]; return cellName(r, c); }
    }
    const parity = [];
    const any = [];
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) if (ok(r, c)) { any.push([r, c]); if ((r + c) % 2 === 0) parity.push([r, c]); }
    const [r, c] = pick(parity.length ? parity : any, rng);
    return cellName(r, c);
  },

  // Friendly canned lines for the built-in practice friend.
  botLine(event, bySelf, rng = Math.random) {
    if (!event || event.kind !== "fire") return null;
    if (bySelf) {
      if (event.result === "sunk") return pick(["Got one! Sorry, little ship!", "Glub glub... that one's sunk!", "I sank one! Your turn."], rng);
      if (event.result === "hit") return pick(["Ooh, a hit!", "Bullseye!", "I think I found something..."], rng);
      return rng() < 0.4 ? pick(["Splash! Missed.", "Hmm, just water.", "Nothing there!"], rng) : null;
    }
    if (event.result === "sunk") return pick(["Oh no, you sank my ship!", "Wow, great shot! That one's gone.", "You found it! Well done!"], rng);
    if (event.result === "hit") return pick(["Ouch! You hit me!", "Nice shot!", "Eek, a hit!"], rng);
    return rng() < 0.35 ? pick(["Phew, a miss!", "Splash! Keep looking.", "Not there!"], rng) : null;
  },
};
