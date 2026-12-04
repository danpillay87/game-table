// Word Tiles UI. Spelling is checked on the server; placement and score previews use the shared rules.
import { SIZE, ROWS, BONUS, VALUES, RACK, cellName, scorePlacement } from "../../shared/games/wordtiles.js";
import { API } from "../config.js";
import { createTable } from "../table.js";
import { sfx } from "../sound.js";

const BONUS_LABEL = { T: ["×3", "word"], D: ["×2", "word"], t: ["×3", "letter"], d: ["×2", "letter"], "*": ["★", ""] };
const tileHTML = (l, star, extra = "") =>
  `<span class="tile ${star ? "star" : ""} ${extra}"><b>${l === "?" ? "★" : l}</b>${star || l === "?" ? "" : `<i>${VALUES[l] ?? ""}</i>`}</span>`;

export function mountWordTiles({ app, topMid, code, token, initial, toast, h, esc }) {
  const seat = initial.you?.seat;
  const table = createTable({ app, topMid, h, esc, seat, gameClass: "game-words" });
  const { $, banner, overlay } = table;

  const boardEl = h(`<div class="wboard"><div class="w-grid"><span></span>
      <div class="w-cols">${Array.from({ length: SIZE }, (_, i) => `<span>${i + 1}</span>`).join("")}</div>
      <div class="w-rows">${ROWS.split("").map((r) => `<span>${r}</span>`).join("")}</div>
      <div class="w-squares"></div></div></div>`);
  $(".board-wrap").append(boardEl);
  const squares = boardEl.querySelector(".w-squares");
  const sqs = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    const b = document.createElement("button");
    b.type = "button";
    const bonus = BONUS[r][c];
    b.className = `wsq ${bonus === "." ? "" : "b-" + ({ T: "w3", D: "w2", t: "l3", d: "l2", "*": "star" })[bonus]}`;
    b.dataset.r = r; b.dataset.c = c;
    if (bonus !== ".") b.innerHTML = `<span class="blabel"><b>${BONUS_LABEL[bonus][0]}</b><small>${BONUS_LABEL[bonus][1]}</small></span>`;
    b.setAttribute("aria-label", cellName(r, c));
    squares.append(b);
    sqs.push(b);
  }
  const sqAt = (r, c) => sqs[r * SIZE + c];

  $(".side-main").innerHTML = `
    <div class="rack-card card">
      <div class="rack" role="listbox" aria-label="Your letters"></div>
      <div class="preview" aria-live="polite"></div>
      <div class="w-actions">
        <button class="btn mint" data-a="play" disabled>Play</button>
        <button class="btn soft small" data-a="recall" title="Take your tiles back">↩ <span class="long">Take back</span><span class="short">Undo</span></button>
        <button class="btn soft small" data-a="shuffle" title="Mix up your letters">🔀 <span class="long">Shuffle</span><span class="short">Mix</span></button>
        <button class="btn soft small" data-a="ideas" title="Words you could make">💡 Ideas</button>
        <button class="btn small" data-a="hint" title="Show me one easy word" hidden>⭐ Hint</button>
        <button class="btn soft small" data-a="swap">Swap</button>
        <button class="btn soft small" data-a="pass">Pass</button>
      </div>
      <div class="swap-bar" hidden><span>Tap the letters to swap</span><button class="btn small" data-a="do-swap">Swap</button><button class="btn soft small" data-a="cancel-swap">Cancel</button></div>
    </div>
    <div class="score-card card">
      <div class="scores"></div>
      <div class="bag"></div>
      <div class="plays-title">Words played</div><ol class="plays"></ol>
      <div class="legend"><span class="lg b-l2">letter ×2</span><span class="lg b-l3">letter ×3</span><span class="lg b-w2">word ×2</span><span class="lg b-w3">word ×3</span></div>
      <button class="link-btn give-up">Give up this game</button>
    </div>`;
  const rackEl = $(".rack");

  let state = null, prev = null, pending = false;
  let rack = [];            // [{ id, l }] in display order
  let placed = [];          // tentative: [{ id, r, c, l, star }]
  let sel = null;           // selected rack tile id
  let hintIds = new Set();  // Pebble games: rack tiles that spell the hinted word (glow until a tile moves)
  let swapMode = false, swapSel = new Set();
  let nextId = 1;

  const boardFromState = (st) => {
    const b = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    st.board.tiles.forEach((t) => (b[t.row][t.col] = { l: t.letter, star: t.star }));
    return b;
  };

  // Keep the child's own rack order across updates; only add/remove what changed.
  function syncRack(serverRack) {
    const want = [...serverRack];
    const keep = [];
    for (const t of [...rack, ...placed.map((p) => ({ id: p.id, l: p.star ? "?" : p.l }))]) {
      const i = want.indexOf(t.l);
      if (i !== -1) { want.splice(i, 1); keep.push(t); }
    }
    const inRack = new Set(placed.map((p) => p.id));
    rack = keep.filter((t) => !inRack.has(t.id)).concat(want.map((l) => ({ id: nextId++, l })));
    placed = placed.filter((p) => keep.some((k) => k.id === p.id));
  }

  function renderRack() {
    rackEl.innerHTML = rack.map((t) => `<button class="rtile ${sel === t.id ? "sel" : ""} ${swapSel.has(t.id) ? "swap-sel" : ""} ${hintIds.has(t.id) ? "hint" : ""}" data-id="${t.id}" aria-label="${t.l === "?" ? "star tile" : t.l}">${tileHTML(t.l, false)}</button>`).join("")
      + Array.from({ length: Math.max(0, RACK - rack.length - placed.length) }, () => `<span class="rslot"></span>`).join("");
  }

  function renderBoard(st, freshCells) {
    const tentative = new Map(placed.map((p) => [p.r * SIZE + p.c, p]));
    const recent = new Set(st.board.last_play?.cells || []);
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
      const el = sqAt(r, c);
      const k = r * SIZE + c;
      el.querySelector(".tile")?.remove();
      el.classList.remove("has", "tent");
      const t = st.board.tiles.find((x) => x.row === r && x.col === c);
      const p = tentative.get(k);
      const name = cellName(r, c);
      if (t) {
        el.insertAdjacentHTML("beforeend", tileHTML(t.letter, t.star, `${recent.has(name) ? "recent" : ""} ${freshCells.has(name) ? "drop" : ""}`));
        el.classList.add("has");
        if (freshCells.has(name)) el.querySelector(".tile").style.animationDelay = `${[...freshCells].indexOf(name) * 0.09}s`;
      } else if (p) {
        el.insertAdjacentHTML("beforeend", tileHTML(p.l, p.star, "tentative drop"));
        el.classList.add("has", "tent");
      }
    }
    boardEl.classList.toggle("armed", !!st.your_turn);
  }

  function preview() {
    const pv = $(".preview");
    const playBtn = $('[data-a="play"]');
    if (!placed.length) {
      pv.textContent = state.your_turn ? (state.board.first_move ? "Make a word that covers the ★ in the middle." : "Tap a letter, then tap a square.") : "";
      pv.className = "preview";
      playBtn.disabled = true;
      playBtn.textContent = "Play";
      return;
    }
    const res = scorePlacement(boardFromState(state), placed.map((p) => ({ r: p.r, c: p.c, l: p.l, star: p.star })));
    if (res.error) {
      pv.textContent = res.error;
      pv.className = "preview warn";
      playBtn.disabled = true;
      playBtn.textContent = "Play";
    } else {
      pv.innerHTML = res.words.map((w) => `<b>${esc(w.word)}</b> ${w.score}`).join(" + ") + (res.allSeven ? " + 30 bonus!" : "");
      pv.className = "preview good";
      playBtn.disabled = !state.your_turn || pending;
      playBtn.textContent = `Play · ${res.score} point${res.score === 1 ? "" : "s"}`;
    }
  }

  function renderSide(st) {
    const b = st.board;
    const opp = st.players[1 - seat];
    $(".scores").innerHTML = `<div class="sc me"><span>You</span><b>${b.your_score ?? 0}</b></div><div class="sc"><span>${esc(opp?.name || "Friend")}</span><b>${b.opponent_score ?? 0}</b></div>`;
    $(".bag").textContent = `${b.bag_count} tile${b.bag_count === 1 ? "" : "s"} left in the bag`;
    const plays = b.plays.slice(-4).reverse();
    $(".plays").innerHTML = plays.map((p) => `<li><span class="who">${p.seat === seat ? "You" : esc(opp?.name || "Friend")}</span> <b>${esc(p.word)}</b> <span class="pts">+${p.score}</span></li>`).join("") || `<li class="none">No words yet</li>`;
    $(".give-up").hidden = st.status !== "playing";
    const myTurn = !!st.your_turn;
    for (const a of ["swap", "pass"]) $(`[data-a="${a}"]`).disabled = !myTurn || swapMode;
    $('[data-a="swap"]').disabled = !myTurn || !b.can_swap || swapMode;
    $('[data-a="ideas"]').disabled = st.status !== "playing";
    // Playing Pebble: a big friendly Hint that lights up one easy word in the rack.
    const vsPebble = (st.players || []).some((p) => p && p.seat !== seat && p.kind === "bot");
    $('[data-a="hint"]').hidden = !vsPebble;
    $('[data-a="ideas"]').hidden = vsPebble; // same space: Hint is the easy version of Ideas
    $('[data-a="hint"]').disabled = !myTurn || st.status !== "playing";
    $(".w-actions").hidden = swapMode;
    $(".swap-bar").hidden = !swapMode;
  }

  function render(st) {
    if (st.round !== prev?.round) { prev = null; rack = []; placed = []; sel = null; swapMode = false; swapSel.clear(); }
    const lp = st.board.last_play;
    const changed = prev && JSON.stringify(lp) !== JSON.stringify(prev.board.last_play);
    const fresh = new Set(changed && lp?.type === "play" ? lp.cells : []);
    // our own play or swap went through: those tiles have left the rack for good
    if (changed && lp?.seat === seat && lp.type !== "pass") placed = [];
    // an opponent's tile landed where we had a tentative one: give ours back
    const taken = new Set(st.board.tiles.map((t) => t.row * SIZE + t.col));
    placed = placed.filter((p) => !taken.has(p.r * SIZE + p.c));
    syncRack(st.board.your_rack);
    if (!st.your_turn) hintIds.clear();
    state = st;
    table.renderChrome(st, { thinking: st.status === "playing" && !st.your_turn });
    renderBoard(st, fresh);
    renderRack();
    renderSide(st);
    preview();
    if (fresh.size) [...fresh].forEach((_, i) => setTimeout(sfx.clack, i * 90));
    pending = false;

    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    const me = st.board.your_score ?? 0, them = st.board.opponent_score ?? 0;
    const done = table.finish(st, {
      onAgain: () => live.send({ type: "rematch" }),
      wonText: st.board.result === "resignation" ? `${oppName} gave up. Well played!` : `You scored ${me} to ${oppName}'s ${them}. Brilliant words!`,
      lostText: st.board.result === "resignation" ? "You gave up this one. Ready for another?" : `${oppName} scored ${them} and you scored ${me}. So close!`,
      drawText: `You both scored ${me}!`,
    });
    if (!done) {
      if (st.status === "waiting_for_players") { overlay(table.waitingCard(st)); banner("Waiting for a friend to join", false, true); }
      else {
        if ($(".overlay:not(.confirm-o):not(.ideas-o):not(.letter-o)")) overlay(null);
        const l = st.board.last_play;
        const lastTxt = l && l.seat !== seat ? (l.type === "play" ? `${oppName} played ${l.words[0].word} for ${l.score}! ` : l.type === "swap" ? `${oppName} swapped tiles. ` : `${oppName} passed. `) : "";
        if (st.your_turn) banner(`${lastTxt}Your turn: make a word`, true);
        else banner(`${oppName} is thinking`, false, true);
      }
    }
    prev = st;
  }

  // ---------- interactions ----------
  rackEl.addEventListener("click", (e) => {
    const b = e.target.closest(".rtile");
    if (!b) return;
    const id = +b.dataset.id;
    if (swapMode) { swapSel.has(id) ? swapSel.delete(id) : swapSel.add(id); sfx.tap(); renderRack(); return; }
    sel = sel === id ? null : id;
    sfx.tap();
    renderRack();
  });

  function letterPicker(onPick) {
    const o = overlay(`<div class="card letters"><h2>Star tile</h2><p>Which letter should it be?</p>
      <div class="letter-grid">${"ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => `<button class="lp" data-l="${l}">${l}</button>`).join("")}</div>
      <button class="link-btn" data-a="cancel">Cancel</button></div>`, "letter-o");
    o.querySelectorAll(".lp").forEach((b) => (b.onclick = () => { overlay(null); onPick(b.dataset.l); }));
    o.querySelector('[data-a="cancel"]').onclick = () => overlay(null);
  }

  squares.addEventListener("click", (e) => {
    const sqEl = e.target.closest(".wsq");
    if (!sqEl || !state || state.status !== "playing" || swapMode) return;
    const r = +sqEl.dataset.r, c = +sqEl.dataset.c;
    const p = placed.find((x) => x.r === r && x.c === c);
    if (p) { // take a tentative tile back
      placed = placed.filter((x) => x !== p);
      rack.push({ id: p.id, l: p.star ? "?" : p.l });
      sfx.tap();
      renderBoard(state, new Set()); renderRack(); preview();
      return;
    }
    if (state.board.tiles.some((t) => t.row === r && t.col === c)) return;
    if (sel === null) { if (rack.length) toast("Tap one of your letters first"); return; }
    const t = rack.find((x) => x.id === sel);
    const drop = (letter, star) => {
      rack = rack.filter((x) => x.id !== t.id);
      placed.push({ id: t.id, r, c, l: letter, star });
      sel = null;
      sfx.clack();
      renderBoard(state, new Set()); renderRack(); preview();
    };
    if (t.l === "?") letterPicker((l) => drop(l, true));
    else drop(t.l, false);
  });

  function recall() {
    rack.push(...placed.map((p) => ({ id: p.id, l: p.star ? "?" : p.l })));
    placed = [];
    sel = null;
  }

  $(".rack-card").addEventListener("click", async (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (!a || !state) return;
    if (a !== "hint" && hintIds.size && a !== "ideas") hintIds.clear();
    if (a === "play") {
      if (!state.your_turn) return toast(`It's ${state.players[1 - seat]?.name || "your friend"}'s turn`);
      pending = true;
      $('[data-a="play"]').disabled = true;
      sfx.tap();
      if (!live.send({ type: "move", move: { tiles: placed.map((p) => ({ cell: cellName(p.r, p.c), letter: p.l, star: p.star })) } })) { pending = false; toast("Reconnecting… try again in a moment."); preview(); }
    } else if (a === "recall") { recall(); sfx.tap(); renderBoard(state, new Set()); renderRack(); preview(); }
    else if (a === "shuffle") {
      for (let i = rack.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rack[i], rack[j]] = [rack[j], rack[i]]; }
      sfx.place(); renderRack();
      rackEl.classList.remove("shuffled"); void rackEl.offsetWidth; rackEl.classList.add("shuffled");
    } else if (a === "swap") {
      recall(); swapMode = true; swapSel.clear(); renderBoard(state, new Set()); renderRack(); renderSide(state); preview();
    } else if (a === "cancel-swap") { swapMode = false; swapSel.clear(); renderRack(); renderSide(state); }
    else if (a === "do-swap") {
      if (!swapSel.size) return toast("Tap the letters you want to swap");
      const letters = rack.filter((t) => swapSel.has(t.id)).map((t) => t.l).join("");
      swapMode = false; swapSel.clear();
      live.send({ type: "move", move: { swap: letters } });
      renderSide(state);
    } else if (a === "pass") {
      const o = overlay(`<div class="card"><h2>Pass this turn?</h2><p>You won't score this time, and it'll be your friend's turn.</p>
        <button class="btn" data-a="yes">Yes, pass</button><button class="btn soft" data-a="no">Keep thinking</button></div>`, "confirm-o");
      o.querySelector('[data-a="yes"]').onclick = () => { overlay(null); recall(); live.send({ type: "move", move: "pass" }); };
      o.querySelector('[data-a="no"]').onclick = () => overlay(null);
    } else if (a === "hint") {
      recall();
      const r = await fetch(`${API}/api/rooms/${encodeURIComponent(code)}/ideas?token=${token}`).then((x) => x.json()).catch(() => null);
      const pick = easyWord(r?.words || []);
      hintIds = new Set();
      if (pick) {
        const pool = rack.slice();
        for (const ch of pick.word.toUpperCase()) {
          const i = pool.findIndex((t) => t.l === ch) >= 0 ? pool.findIndex((t) => t.l === ch) : pool.findIndex((t) => t.l === "?");
          if (i >= 0) { hintIds.add(pool[i].id); pool.splice(i, 1); }
        }
        sfx.tap();
        toast(`Try the word ${pick.word.toUpperCase()}! The glowing letters spell it.`, 4500);
      } else toast("No easy word this time. Try swapping some letters!", 4000);
      renderBoard(state, new Set()); renderRack(); preview();
    } else if (a === "ideas") {
      const r = await fetch(`${API}/api/rooms/${encodeURIComponent(code)}/ideas?token=${token}`).then((x) => x.json()).catch(() => null);
      const words = (r?.words || []).filter((w) => w.word.length >= 3 && w.word.length <= 6).sort((x, y) => Math.abs(x.word.length - 4) - Math.abs(y.word.length - 4) || y.points - x.points).slice(0, 6);
      const o = overlay(`<div class="card ideas"><h2>💡 Ideas</h2>
        <p>${words.length ? "Words you could make from your letters. Can you find a place for one?" : "Hmm, no easy words with these letters. Try swapping some!"}</p>
        <div class="idea-row">${words.map((w) => `<span class="idea">${esc(w.word)}</span>`).join("")}</div>
        <button class="btn soft" data-a="close">Thanks!</button></div>`, "ideas-o");
      o.querySelector('[data-a="close"]').onclick = () => overlay(null);
    }
  });

  // One easy word for a 6-year-old: 3 letters first, then 2 or 4, most points among those.
  function easyWord(words) {
    const real = rack.map((t) => t.l).filter((l) => l !== "?").join("");
    const noStar = (w) => { let pool = real; for (const ch of w.toUpperCase()) { const i = pool.indexOf(ch); if (i < 0) return false; pool = pool.slice(0, i) + pool.slice(i + 1); } return true; };
    const short = words.filter((w) => w.word.length >= 2 && w.word.length <= 4);
    const ok = short.filter((w) => noStar(w.word)).length ? short.filter((w) => noStar(w.word)) : short;
    ok.sort((x, y) => Math.abs(x.word.length - 3) - Math.abs(y.word.length - 3) || y.points - x.points);
    return ok[0] || null;
  }

  $(".give-up").onclick = () => {
    const o = overlay(`<div class="card"><h2>Give up?</h2><p>Your friend will win this game. You can start a new one straight after.</p>
      <button class="btn" data-a="yes">Yes, give up</button><button class="btn soft" data-a="no">Keep playing</button></div>`, "confirm-o");
    o.querySelector('[data-a="yes"]').onclick = () => { live.send({ type: "resign" }); overlay(null); };
    o.querySelector('[data-a="no"]').onclick = () => overlay(null);
  };

  const live = table.connect(code, token, {
    onState: render,
    onError: (m) => { pending = false; toast(m, 3800); if (state) preview(); },
  });
  render(initial);
  return { destroy() { table.destroy(); } };
}
