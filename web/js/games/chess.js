// Chess UI. Rules live on the server; the state carries legal moves, so the browser needs no chess engine.
import { Live } from "../net.js";
import { createTable } from "../table.js";
import { sfx } from "../sound.js";

const FILES = "abcdefgh";
const NAMES = { P: "pawn", N: "knight", B: "bishop", R: "rook", Q: "queen", K: "king" };

// Original toy-like pieces, drawn on a 100x100 canvas.
const SHAPES = {
  P: `<path d="M38 76 Q40 60 44 50 Q36 46 37 38 Q38 27 50 26 Q62 27 63 38 Q64 46 56 50 Q60 60 62 76Z"/>`,
  R: `<path d="M34 76 L37 44 L33 40 V24 H41 V30 H46 V24 H54 V30 H59 V24 H67 V40 L63 44 L66 76Z"/>`,
  N: `<path d="M35 76 Q36 62 42 54 Q34 52 31 46 Q29 40 36 34 Q44 22 54 20 L57 13 Q61 17 62 22 Q74 28 72 46 Q71 58 64 64 L66 76Z"/><circle class="eye" cx="51" cy="32" r="3.2"/>`,
  B: `<path d="M38 76 Q40 64 38 56 Q31 46 35 34 Q40 22 50 16 Q60 22 65 34 Q69 46 62 56 Q60 64 62 76Z"/><circle cx="50" cy="12" r="5"/><path class="cut" d="M46 30 L57 41" />`,
  Q: `<path d="M35 76 Q37 62 38 52 L28 30 L41 41 L44 22 L50 38 L56 22 L59 41 L72 30 L62 52 Q63 62 65 76Z"/><circle cx="28" cy="27" r="5"/><circle cx="44" cy="19" r="5"/><circle cx="56" cy="19" r="5"/><circle cx="72" cy="27" r="5"/>`,
  K: `<path d="M35 76 Q38 62 40 50 Q32 46 34 38 Q36 32 44 32 H56 Q64 32 66 38 Q68 46 60 50 Q62 62 65 76Z"/><rect x="46.5" y="10" width="7" height="22" rx="3"/><rect x="40" y="15" width="20" height="7" rx="3"/>`,
};
function pieceSVG(code) {
  const white = code[0] === "w";
  const t = code[1];
  return `<svg viewBox="11 5 78 89" class="pc ${white ? "pw" : "pb"}" aria-hidden="true">
    <ellipse cx="50" cy="86" rx="24" ry="6" class="shadow"/>
    <rect x="27" y="72" width="46" height="12" rx="6" class="base"/>
    <g class="body">${SHAPES[t]}</g>
    <path d="M42 70 Q42 60 46 52" class="shine"/></svg>`;
}

export function mountChess({ app, topMid, code, token, initial, toast, h, esc }) {
  const seat = initial.you?.seat;
  const table = createTable({ app, topMid, h, esc, seat, gameClass: "game-chess" });
  const { $, banner, overlay } = table;

  const boardEl = h(`<div class="cboard"><div class="c-grid">
      <div class="c-ranks"></div><div class="c-squares"><div class="c-pieces"></div></div><span></span><div class="c-files"></div>
    </div></div>`);
  $(".board-wrap").append(boardEl);
  const squaresEl = boardEl.querySelector(".c-squares");
  const piecesEl = boardEl.querySelector(".c-pieces");
  const sq = {};
  for (let i = 0; i < 64; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sq";
    squaresEl.insertBefore(b, piecesEl);
    sq[i] = b;
  }

  let state = null, prev = null, flip = false, sel = null, pending = false;

  // display index (0..63, top-left first) <-> square name, depending on orientation
  const nameAt = (i) => { const r = Math.floor(i / 8), c = i % 8; return flip ? FILES[7 - c] + (r + 1) : FILES[c] + (8 - r); };
  const posOf = (name) => { const f = FILES.indexOf(name[0]), rk = +name[1]; return flip ? { x: 7 - f, y: rk - 1 } : { x: f, y: 8 - rk }; };
  const pieceAt = (st, name) => { const f = FILES.indexOf(name[0]), rk = +name[1]; return st.board.squares[8 - rk][f]; };

  function layoutStatic() {
    for (let i = 0; i < 64; i++) {
      const r = Math.floor(i / 8), c = i % 8;
      sq[i].classList.toggle("dark", (r + c) % 2 === 1);
      sq[i].dataset.sq = nameAt(i);
    }
    boardEl.querySelector(".c-ranks").innerHTML = Array.from({ length: 8 }, (_, r) => `<span>${flip ? r + 1 : 8 - r}</span>`).join("");
    boardEl.querySelector(".c-files").innerHTML = Array.from({ length: 8 }, (_, c) => `<span>${flip ? FILES[7 - c] : FILES[c]}</span>`).join("");
  }

  function renderPieces(st, animate) {
    const lm = st.board.last_move;
    const moves = [];
    if (animate && lm) {
      moves.push([lm.from, lm.to]);
      if (lm.flags?.includes("k")) moves.push([lm.to[1] === "1" ? "h1" : "h8", lm.to[1] === "1" ? "f1" : "f8"]);
      if (lm.flags?.includes("q")) moves.push([lm.to[1] === "1" ? "a1" : "a8", lm.to[1] === "1" ? "d1" : "d8"]);
    }
    const frag = document.createDocumentFragment();
    const gliders = [];
    st.board.squares.forEach((row, ri) => row.forEach((p, fi) => {
      if (!p) return;
      const name = FILES[fi] + (8 - ri);
      const { x, y } = posOf(name);
      const d = document.createElement("div");
      d.className = "piece";
      d.dataset.sq = name;
      d.style.cssText = `--x:${x};--y:${y}`;
      d.innerHTML = pieceSVG(p);
      const mv = moves.find((m) => m[1] === name);
      if (mv) {
        const f = posOf(mv[0]);
        d.style.transform = `translate(calc(${f.x - x} * var(--sq)), calc(${f.y - y} * var(--sq)))`;
        d.classList.add("moving");
        gliders.push(d);
      }
      frag.append(d);
    }));
    // a captured piece pops away where it was taken
    if (animate && lm && prev) {
      const victim = pieceAt(prev, lm.to);
      const enPassant = lm.flags?.includes("e");
      const where = enPassant ? lm.to[0] + lm.from[1] : lm.to;
      const v = enPassant ? pieceAt(prev, where) : victim;
      if (v) {
        const { x, y } = posOf(where);
        const g = document.createElement("div");
        g.className = "piece taken";
        g.style.cssText = `--x:${x};--y:${y}`;
        g.innerHTML = pieceSVG(v);
        frag.prepend(g);
        setTimeout(() => g.remove(), 700);
      }
    }
    piecesEl.replaceChildren(frag);
    if (gliders.length) requestAnimationFrame(() => requestAnimationFrame(() => gliders.forEach((d) => { d.style.transform = ""; })));
  }

  function renderMarks(st) {
    const b = st.board;
    const lm = b.last_move;
    const targets = sel ? b.legal.filter((m) => m.from === sel) : [];
    const movable = new Set(st.your_turn ? b.legal.map((m) => m.from) : []);
    for (let i = 0; i < 64; i++) {
      const n = nameAt(i), el = sq[i];
      const p = pieceAt(st, n);
      el.classList.toggle("last", !!lm && (lm.from === n || lm.to === n));
      el.classList.toggle("sel", sel === n);
      el.classList.toggle("check", b.check_square === n);
      const t = targets.find((m) => m.to === n);
      el.classList.toggle("target", !!t && !p);
      el.classList.toggle("capture", !!t && !!p);
      el.classList.toggle("can", movable.has(n));
      el.setAttribute("aria-label", `${n}${p ? `, ${p[0] === "w" ? "white" : "black"} ${NAMES[p[1]]}` : ""}`);
    }
    piecesEl.querySelectorAll(".piece").forEach((d) => d.classList.toggle("lifted", d.dataset.sq === sel));
    boardEl.classList.toggle("armed", !!st.your_turn);
  }

  function renderSide(st) {
    const b = st.board;
    const sm = $(".side-main");
    if (!sm.querySelector(".chess-info")) {
      sm.innerHTML = `<div class="chess-info card">
        <div class="cap-row"><span class="cap-label">You took</span><span class="caps caps-mine"></span><span class="lead lead-mine"></span></div>
        <div class="cap-row"><span class="cap-label them-label">They took</span><span class="caps caps-theirs"></span><span class="lead lead-theirs"></span></div>
        <div class="moves-title">Moves</div><ol class="move-list"></ol>
        <button class="link-btn give-up">Give up this game</button></div>`;
      sm.querySelector(".give-up").onclick = () => {
        const o = overlay(`<div class="card"><h2>Give up?</h2><p>Your friend will win this game. You can start a new one straight after.</p>
          <button class="btn" data-a="yes">Yes, give up</button><button class="btn soft" data-a="no">Keep playing</button></div>`, "confirm-o");
        o.querySelector('[data-a="yes"]').onclick = () => { live.send({ type: "resign" }); overlay(null); };
        o.querySelector('[data-a="no"]').onclick = () => overlay(null);
      };
    }
    const mine = b.your_color === "black" ? "w" : "b"; // pieces I captured are the other colour
    const theirs = mine === "w" ? "b" : "w";
    const list = (arr, col) => arr.map((t) => `<span class="cap">${pieceSVG(col + t.toUpperCase())}</span>`).join("") || `<span class="none">nothing yet</span>`;
    sm.querySelector(".caps-mine").innerHTML = list(mine === "w" ? b.captured_white : b.captured_black, mine);
    sm.querySelector(".caps-theirs").innerHTML = list(theirs === "w" ? b.captured_white : b.captured_black, theirs);
    const myMat = b.your_color === "black" ? b.material.black : b.material.white;
    const thMat = b.your_color === "black" ? b.material.white : b.material.black;
    sm.querySelector(".lead-mine").textContent = myMat > thMat ? `+${myMat - thMat}` : "";
    sm.querySelector(".lead-theirs").textContent = thMat > myMat ? `+${thMat - myMat}` : "";
    const opp = st.players[1 - seat];
    sm.querySelector(".them-label").textContent = `${opp?.name || "They"} took`;
    // number the moves: history holds the last few plies of b.plies in total
    const rows = [];
    const offset = b.plies - b.history.length;
    b.history.forEach((san, i) => {
      const ply = offset + i;
      if (ply % 2 === 0 || !rows.length) rows.push({ no: Math.floor(ply / 2) + 1, w: ply % 2 === 0 ? san : "…", b: ply % 2 === 0 ? "" : san });
      else rows.at(-1).b = san;
    });
    const ol = sm.querySelector(".move-list");
    ol.innerHTML = rows.slice(-8).map((r) => `<li><b>${r.no}.</b> <span>${esc(r.w)}</span> <span>${esc(r.b)}</span></li>`).join("") || `<li class="none">White moves first</li>`;
    sm.querySelector(".give-up").hidden = st.status !== "playing";
  }

  function render(st) {
    const roundChanged = st.round !== prev?.round;
    if (roundChanged) { prev = null; sel = null; }
    state = st;
    const newFlip = st.board.your_color === "black";
    if (newFlip !== flip || !prev) { flip = newFlip; layoutStatic(); }
    const moved = prev && st.board.last_move && JSON.stringify(st.board.last_move) !== JSON.stringify(prev.board.last_move);
    if (!st.your_turn) sel = null;
    if (sel && !st.board.legal.some((m) => m.from === sel)) sel = null;
    table.renderChrome(st, { thinking: st.status === "playing" && !st.your_turn });
    renderPieces(st, moved);
    renderMarks(st);
    renderSide(st);
    if (moved) {
      st.last_move?.captured ? sfx.boom() : sfx.place();
      if (st.board.in_check) setTimeout(sfx.pop, 200);
    }
    pending = false;

    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    const done = table.finish(st, {
      onAgain: () => live.send({ type: "rematch" }),
      wonText: st.board.result === "resignation" ? `${oppName} gave up. Well played!` : `Checkmate! You trapped ${oppName}'s king.`,
      lostText: st.board.result === "resignation" ? "You gave up this one. Ready for another?" : `${oppName} got checkmate this time. You'll get them next game!`,
      drawText: `Nobody can win from here (${st.board.result}).`,
    });
    if (!done) {
      if (st.status === "waiting_for_players") { overlay(table.waitingCard(st)); banner("Waiting for a friend to join", false, true); }
      else {
        if ($(".overlay:not(.confirm-o):not(.promo-o)")) overlay(null);
        const colour = st.board.your_color === "black" ? "Black" : "White";
        if (st.your_turn) banner(st.board.in_check ? "Check! Keep your king safe" : `Your move (you're ${colour})`, true);
        else banner(`${oppName} is thinking`, false, true);
      }
    }
    prev = st;
  }

  function send(move) {
    pending = true;
    sel = null;
    sfx.tap();
    if (!live.send({ type: "move", move })) { pending = false; toast("Reconnecting… try again in a moment."); }
    renderMarks(state);
  }

  function promotionPicker(from, to) {
    const white = state.board.your_color !== "black";
    const o = overlay(`<div class="card promo"><h2>Your pawn made it!</h2><p>What should it become?</p>
      <div class="promo-row">${["q", "r", "b", "n"].map((t) => `<button class="promo-pick" data-p="${t}" aria-label="${NAMES[t.toUpperCase()]}">${pieceSVG((white ? "w" : "b") + t.toUpperCase())}</button>`).join("")}</div></div>`, "promo-o");
    o.querySelectorAll(".promo-pick").forEach((b) => (b.onclick = () => { overlay(null); send({ from, to, promotion: b.dataset.p }); }));
  }

  squaresEl.addEventListener("click", (e) => {
    const el = e.target.closest(".sq");
    if (!el || !state || pending) return;
    const n = el.dataset.sq;
    if (state.status !== "playing") return;
    if (!state.your_turn) { toast(`It's ${state.players[1 - seat]?.name || "your friend"}'s turn`); return; }
    const legal = state.board.legal;
    if (sel) {
      const opts = legal.filter((m) => m.from === sel && m.to === n);
      if (opts.length) {
        if (opts.some((m) => m.promotion)) return promotionPicker(sel, n);
        return send({ from: sel, to: n });
      }
    }
    if (legal.some((m) => m.from === n)) { sel = sel === n ? null : n; sfx.tap(); renderMarks(state); return; }
    const p = pieceAt(state, n);
    if (p && p[0] === (state.board.your_color === "black" ? "b" : "w")) toast("That piece can't move right now");
    sel = null;
    renderMarks(state);
  });

  const live = new Live(code, token, {
    onState: render,
    onError: (m) => { pending = false; toast(m); },
    onStatus: (s) => {
      if (s === "offline") banner("Reconnecting…", false, true);
      if (s === "expired") { toast("This room has closed. Start a new game!", 4000); setTimeout(() => (location.hash = "#/"), 1500); }
    },
  });
  table.onHush = () => live.send({ type: "hush" });
  render(initial);
  return { destroy() { live.close(); table.destroy(); } };
}

