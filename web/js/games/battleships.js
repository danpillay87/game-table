// Battleships UI. The server is authoritative; this file only renders state and sends moves.
import { FLEET, SIZE, ROWS, shipCells, randomFleet, cellName } from "../../shared/games/battleships.js";
import { Live } from "../net.js";
import { avatarSVG } from "../avatar.js";
import { sfx } from "../sound.js";

const COLORS = {
  carrier: ["#ff9e86", "#ffd3c7", "#e9806a"],
  battleship: ["#b9a4f0", "#e2d8fb", "#9a84de"],
  cruiser: ["#ffd37a", "#fff0c4", "#e8b552"],
  submarine: ["#8fdcb5", "#d3f5e3", "#69c296"],
  destroyer: ["#8ec5ff", "#d6eaff", "#69a9ee"],
};

// Top-down toy ship, drawn horizontally (bow to the right).
function shipSVG(id, n) {
  const W = n * 100, [base, light, dark] = COLORS[id] || COLORS.destroyer;
  const hull = id === "submarine"
    ? `M 12 52 Q 12 16 60 16 L ${W - 70} 16 Q ${W - 4} 18 ${W - 4} 52 Q ${W - 4} 86 ${W - 70} 88 L 60 88 Q 12 88 12 52 Z`
    : `M 8 28 Q 8 12 26 12 L ${W - 76} 12 Q ${W - 12} 14 ${W - 2} 52 Q ${W - 12} 90 ${W - 76} 92 L 26 92 Q 8 92 8 76 Z`;
  let deck = "";
  if (id === "carrier") {
    deck = `<rect x="26" y="28" width="${W - 110}" height="48" rx="14" fill="${light}"/>
      <path d="M 44 52 H ${W - 96}" stroke="${base}" stroke-width="4" stroke-dasharray="16 14" stroke-linecap="round"/>
      <rect x="${W - 170}" y="16" width="46" height="24" rx="8" fill="#fffaf6" stroke="${dark}" stroke-width="3"/>`;
  } else if (id === "submarine") {
    deck = `<ellipse cx="${W / 2}" cy="52" rx="${W / 2 - 60}" ry="14" fill="${light}"/>
      <rect x="${W / 2 - 22}" y="36" width="44" height="32" rx="14" fill="#fffaf6" stroke="${dark}" stroke-width="3"/>
      <circle cx="${W / 2}" cy="52" r="6" fill="${dark}"/>`;
  } else {
    const cabins = [];
    for (let i = 0; i < n - 1; i++) {
      const x = 46 + i * 100;
      cabins.push(i === Math.floor((n - 2) / 2)
        ? `<rect x="${x}" y="30" width="68" height="44" rx="14" fill="#fffaf6" stroke="${dark}" stroke-width="3"/><rect x="${x + 14}" y="42" width="16" height="16" rx="5" fill="#8ec5ff"/><rect x="${x + 38}" y="42" width="16" height="16" rx="5" fill="#8ec5ff"/>`
        : `<circle cx="${x + 34}" cy="52" r="13" fill="${light}" stroke="${dark}" stroke-width="3"/><path d="M ${x + 34} 52 L ${x + 64} 52" stroke="${dark}" stroke-width="6" stroke-linecap="round"/>`);
    }
    deck = cabins.join("");
  }
  return `<svg viewBox="0 0 ${W} 100" preserveAspectRatio="none"><path d="${hull}" fill="${base}"/><path d="${hull}" fill="none" stroke="${dark}" stroke-width="3" opacity=".5"/>${deck}
    <path d="M 28 20 L ${W - 96} 20" stroke="#fff" stroke-width="4" opacity=".45" stroke-linecap="round"/></svg>`;
}

function makeBoard(h, { small = false, buttons = true } = {}) {
  const el = h(`<div class="board ${small ? "small" : ""}"><div class="grid-area"><span></span>
    <div class="col-labels">${Array.from({ length: SIZE }, (_, i) => `<span>${i + 1}</span>`).join("")}</div>
    <div class="row-labels">${ROWS.split("").map((r) => `<span>${r}</span>`).join("")}</div>
    <div class="sea"></div></div></div>`);
  const sea = el.querySelector(".sea");
  const cells = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    const cell = document.createElement(buttons ? "button" : "div");
    cell.className = "cell";
    cell.dataset.r = r; cell.dataset.c = c;
    if (buttons) { cell.type = "button"; cell.setAttribute("aria-label", cellName(r, c)); }
    sea.append(cell);
    cells.push(cell);
  }
  const ships = document.createElement("div");
  ships.className = "ships";
  sea.append(ships);
  return {
    el, sea, cells,
    cell: (r, c) => cells[r * SIZE + c],
    setShips(list) {
      ships.replaceChildren(...list.map((s) => {
        const d = document.createElement("div");
        d.className = `ship ${s.dir === "down" ? "down" : ""} ${s.cls || ""}`;
        d.style.cssText = `--r:${s.r};--c:${s.c};--n:${s.size};`;
        d.innerHTML = `<div class="hull" style="animation-delay:${(-(s.r * 7 + s.c) % 30) / 10}s">${shipSVG(s.id, s.size)}</div>`;
        return d;
      }));
    },
  };
}

function fx(cell, kind) {
  const e = document.createElement("div");
  if (kind === "miss") { e.className = "splash"; e.innerHTML = "<i class=ring></i><i class=drop></i><i class=drop></i><i class=drop></i><i class=drop></i>"; }
  else if (kind === "sunk-bubbles") { e.className = "bubbles"; e.innerHTML = [10, 40, 70, 25, 55].map((x, i) => `<i style="left:${x}%;animation-delay:${i * 0.15}s"></i>`).join(""); }
  else { e.className = "boom"; e.innerHTML = "<b></b><i></i><i></i><i></i><i></i><i></i>"; }
  cell.append(e);
  setTimeout(() => e.remove(), 1900);
}

function setPegs(board, shots, fresh) {
  for (const cell of board.cells) { cell.classList.remove("shot"); cell.querySelector(".peg")?.remove(); }
  for (const s of shots) {
    const cell = board.cell(s.row, s.col);
    cell.classList.add("shot");
    const p = document.createElement("span");
    p.className = `peg ${s.result}`;
    if (fresh.has(s.cell)) { p.classList.add("fresh"); fx(cell, s.result === "miss" ? "miss" : "hit"); }
    cell.append(p);
  }
}

const shipPos = (s) => ({ id: s.id, r: s.row ?? s.r, c: s.col ?? s.c, dir: s.dir, size: s.size });

export function mountBattleships({ app, topMid, code, token, initial, toast, h, esc }) {
  const root = h(`<section class="room">
    <aside class="side">
      <div class="friend card"><div class="avatar"></div><div class="who"><div class="name"></div><div class="status"><span class="dot"></span><span class="st"></span></div></div></div>
      <div class="bubble hidden" aria-live="polite"></div>
      <div class="side-main"></div>
    </aside>
    <div class="stage">
      <div class="banner" aria-live="polite"></div>
      <div class="board-wrap" style="position:relative"></div>
    </div></section>`);
  app.replaceChildren(root);
  const $ = (s) => root.querySelector(s);
  const big = makeBoard(h);
  const small = makeBoard(h, { small: true, buttons: false });
  $(".board-wrap").append(big.el);

  let state = null, prev = null, mode = null, pending = false;
  let place = { ships: randomFleet(), sel: null };
  const shownSpeech = new Set();
  let bubbleTimer = null;
  const seat = initial.you?.seat;

  // ---------- speech bubbles (only agents can make these) ----------
  function showSpeech(st) {
    const opp = 1 - seat;
    const latest = st.speech.filter((b) => b.seat === opp && !shownSpeech.has(b.id));
    st.speech.forEach((b) => shownSpeech.add(b.id));
    const b = latest.at(-1);
    if (!b) return;
    if (!prev && Date.now() - b.at > 20000) return; // stale on first load
    const el = $(".bubble");
    el.classList.remove("hidden", "quiet");
    el.textContent = b.text; // textContent: never HTML
    el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
    const av = $(".friend .avatar");
    av.classList.add("talking");
    setTimeout(() => av.classList.remove("talking"), Math.min(400 + b.text.length * 45, 3500));
    sfx.pop();
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => el.classList.add("hidden"), 6000 + b.text.length * 60);
  }

  // ---------- header + friend card ----------
  function renderChrome(st) {
    const opp = st.players[1 - seat];
    const me = st.players[seat];
    topMid.innerHTML = `<span class="code-chip">Room <b>${esc(st.room)}</b>${opp ? `<span class="score">${esc(me.name)} ${me.score} · ${opp.score} ${esc(opp.name)}</span>` : ""}</span>`;
    const av = $(".friend .avatar");
    const key = opp ? `${opp.name}|${opp.color}|${opp.kind}` : "empty";
    if (av.dataset.key !== key) { av.innerHTML = avatarSVG(opp); av.dataset.key = key; }
    av.classList.toggle("empty", !opp);
    av.classList.toggle("thinking", !!opp && st.status === "playing" && !st.your_turn && st.phase === "playing");
    $(".friend .name").textContent = opp ? opp.name : "Waiting for a friend";
    $(".friend .dot").classList.toggle("on", !!opp?.connected);
    $(".friend .st").textContent = !opp ? `Room code ${st.room}` : opp.kind === "bot" ? "Practice friend" : opp.connected ? "At the table" : "Away";
    if (!opp && $(".bubble").classList.contains("hidden")) {
      const b = $(".bubble");
      b.classList.remove("hidden"); b.classList.add("quiet");
      b.textContent = `Tell your robot friend: “Join room ${st.room.replace("-", " ")}”`;
    } else if (opp && $(".bubble").classList.contains("quiet")) $(".bubble").classList.add("hidden");
  }

  function banner(text, go = false, thinking = false) {
    const b = $(".banner");
    b.classList.toggle("go", go);
    b.innerHTML = esc(text) + (thinking ? ' <span class="dots"><i></i><i></i><i></i></span>' : "");
  }

  function overlay(html) {
    $(".board-wrap .overlay")?.remove();
    if (!html) return null;
    const o = h(`<div class="overlay">${html}</div>`);
    $(".board-wrap").append(o);
    return o;
  }

  // ---------- placement ----------
  const occupiedBy = (ships, skipId) => {
    const m = new Map();
    ships.forEach((s) => { if (s.id !== skipId) shipCells(s).forEach((p) => m.set(p.r * SIZE + p.c, s.id)); });
    return m;
  };
  const fits = (s, ships) => {
    const occ = occupiedBy(ships, s.id);
    return shipCells(s).every((p) => p.r < SIZE && p.c < SIZE && !occ.has(p.r * SIZE + p.c));
  };

  function renderPlacement() {
    big.el.classList.remove("armed");
    setPegs(big, [], new Set());
    big.setShips(place.ships.map((s) => ({ ...s, cls: s.id === place.sel ? "lifted" : "" })));
    const tray = $(".side-main");
    if (!tray.querySelector(".tray")) {
      tray.innerHTML = `<div class="tray card"><h3>Hide your ships</h3>
        <p>Tap a ship, then tap the sea to move it. Tap it again to turn it.</p>
        <div class="ship-list">${FLEET.map((f) => `<button class="ship-pick" data-id="${f.id}" aria-pressed="false"><span class="mini" style="width:${f.size * 22}px">${shipSVG(f.id, f.size)}</span>${f.name}</button>`).join("")}</div>
        <div class="row"><button class="btn soft small" data-a="turn">↻ Turn</button><button class="btn soft small" data-a="shuffle">🎲 Shuffle</button></div>
        <button class="btn mint" data-a="ready">I'm ready!</button></div>`;
      tray.querySelectorAll(".ship-pick").forEach((b) => b.addEventListener("click", () => { place.sel = place.sel === b.dataset.id ? null : b.dataset.id; sfx.tap(); renderPlacement(); }));
      tray.querySelector('[data-a="turn"]').addEventListener("click", () => rotateSel());
      tray.querySelector('[data-a="shuffle"]').addEventListener("click", () => { place.ships = randomFleet(); place.sel = null; sfx.place(); renderPlacement(); });
      tray.querySelector('[data-a="ready"]').addEventListener("click", () => {
        sfx.tap();
        const ok = live.send({ type: "move", move: { ships: place.ships.map((s) => ({ ship: s.id, start: cellName(s.r, s.c), dir: s.dir })) } });
        if (!ok) toast("Reconnecting… try again in a moment.");
      });
    }
    tray.querySelectorAll(".ship-pick").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === place.sel)));
  }
  function rotateSel() {
    const s = place.ships.find((x) => x.id === place.sel);
    if (!s) { toast("Tap a ship first"); return; }
    const t = { ...s, dir: s.dir === "down" ? "across" : "down" };
    if (fits(t, place.ships)) { Object.assign(s, t); sfx.place(); renderPlacement(); }
    else { big.el.classList.add("shake"); setTimeout(() => big.el.classList.remove("shake"), 450); toast("No room to turn it there"); }
  }
  function placementTap(r, c) {
    const occ = occupiedBy(place.ships);
    const here = occ.get(r * SIZE + c);
    if (here && here === place.sel) return rotateSel();
    if (here && !place.sel) { place.sel = here; sfx.tap(); return renderPlacement(); }
    if (!place.sel) { if (here) { place.sel = here; renderPlacement(); } else toast("Tap a ship first"); return; }
    if (here && here !== place.sel) { place.sel = here; sfx.tap(); return renderPlacement(); }
    const s = place.ships.find((x) => x.id === place.sel);
    // keep the ship on the board: nudge it back if it would hang off the edge
    const t = { ...s, r: s.dir === "down" ? Math.min(r, SIZE - s.size) : r, c: s.dir === "across" ? Math.min(c, SIZE - s.size) : c };
    if (fits(t, place.ships)) { Object.assign(s, t); sfx.place(); renderPlacement(); }
    else { big.el.classList.add("shake"); setTimeout(() => big.el.classList.remove("shake"), 450); toast("It doesn't fit there"); }
  }

  // ---------- playing ----------
  function freshKeys(list, prevList) {
    const before = new Set((prevList || []).map((s) => s.cell));
    return prevList ? new Set(list.filter((s) => !before.has(s.cell)).map((s) => s.cell)) : new Set();
  }

  function renderPlay(st) {
    const b = st.board;
    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    // side: my sea
    const sm = $(".side-main");
    if (!sm.querySelector(".mine")) {
      sm.innerHTML = `<div class="mine card"><div class="board-title"><b>Your sea</b><span class="afloat"></span></div><div class="small-slot"></div><div class="tally" style="margin-top:12px"></div></div>`;
      sm.querySelector(".small-slot").append(small.el);
    }
    const afloat = b.my_ships.filter((s) => !s.sunk).length;
    sm.querySelector(".afloat").textContent = `${afloat} of 5 afloat`;
    sm.querySelector(".tally").innerHTML = `<span style="background:none;padding-left:0;color:var(--ink-soft)">Their ships:</span>` +
      FLEET.map((f) => `<span class="${b.enemy_remaining.includes(f.name) ? "" : "gone"}">${f.name}</span>`).join("");
    small.setShips(b.my_ships.map((s) => ({ ...shipPos(s), cls: s.sunk ? "sunk" : "" })));
    const inFresh = freshKeys(b.incoming_shots, prev?.board?.incoming_shots);
    setPegs(small, b.incoming_shots, inFresh);

    // big: their sea
    const outFresh = freshKeys(b.my_shots, prev?.board?.my_shots);
    const prevSunk = new Set((prev?.board?.enemy_sunk || []).map((s) => s.id));
    const ships = b.enemy_sunk.map((s) => ({ ...shipPos(s), cls: "sunk" }));
    if (b.enemy_revealed) b.enemy_revealed.filter((s) => !b.enemy_sunk.some((x) => x.id === s.id)).forEach((s) => ships.push({ ...shipPos(s), cls: "reveal" }));
    big.setShips(ships);
    setPegs(big, b.my_shots, outFresh);
    b.enemy_sunk.filter((s) => prev && !prevSunk.has(s.id)).forEach((s) => {
      shipCells(shipPos(s)).forEach((p, i) => setTimeout(() => fx(big.cell(p.r, p.c), "sunk-bubbles"), i * 90));
    });
    big.el.classList.toggle("armed", st.your_turn && st.phase === "playing");
    big.cells.forEach((cell) => cell.classList.remove("aim"));

    // sounds for what just happened
    const newest = [...outFresh].length ? b.my_shots.at(-1) : [...inFresh].length ? b.incoming_shots.at(-1) : null;
    if (newest) newest.result === "miss" ? sfx.splash() : newest.result === "sunk" ? (sfx.boom(), setTimeout(sfx.sunk, 250)) : sfx.boom();
    if (inFresh.size && b.incoming_shots.at(-1)?.result !== "miss") { small.el.classList.add("shake"); setTimeout(() => small.el.classList.remove("shake"), 450); }

    // banner + overlays
    const last = st.last_move;
    const lastMine = last?.type === "fire" && last.seat === seat;
    if (st.status === "finished") {
      const won = st.winner?.seat === seat;
      banner(won ? "You won! 🎉" : `${oppName} won this time`, won);
      if (!$(".overlay.finish-o")) {
        const o = overlay(`<div class="card finish"><h2>${won ? "You won! 🎉" : "Good game!"}</h2>
          <p>${won ? `You sank all of ${esc(oppName)}'s ships.` : `${esc(oppName)} found all your ships. You sank ${b.enemy_sunk.length} of theirs!`}</p>
          <button class="btn" data-a="again">Play again</button><button class="btn soft" data-a="home">Home</button></div>`);
        o.classList.add("finish-o");
        o.querySelector('[data-a="again"]').onclick = () => { sfx.tap(); live.send({ type: "rematch" }); };
        o.querySelector('[data-a="home"]').onclick = () => (location.hash = "#/");
        if (prev && prev.status !== "finished") { won ? (sfx.win(), confetti()) : sfx.lose(); }
      }
      return;
    }
    $(".overlay.finish-o")?.remove();
    if (st.phase === "placing") {
      banner(opp ? `Waiting for ${oppName} to hide their ships` : "Waiting for a friend to join", false, true);
      if (!opp) overlay(`<div class="card"><h2>Your fleet is ready!</h2><p>Tell your robot friend to join this room:</p><div class="big-code">${esc(st.room)}</div><p>Or say: “Join room ${esc(st.room.replace("-", " "))}”</p></div>`);
      else overlay(`<div class="card"><h2>Ships hidden!</h2><p>${esc(oppName)} is hiding their ships…</p></div>`);
      return;
    }
    overlay(null);
    if (st.your_turn) {
      const res = last?.type === "fire" && !lastMine ? (last.result === "miss" ? `${oppName} missed! ` : last.result === "hit" ? `${oppName} hit your ship! ` : `${oppName} sank your ${cap(last.ship)}! `) : "";
      banner(`${res}Your turn: tap ${oppName}'s sea`, true);
    } else {
      const res = lastMine ? (last.result === "miss" ? "Splash, a miss. " : last.result === "hit" ? "Hit! " : `You sank the ${cap(last.ship)}! `) : "";
      banner(`${res}${oppName} is aiming`, false, true);
    }
  }
  const cap = (id) => FLEET.find((f) => f.id === id)?.name || "ship";

  function confetti() {
    const box = document.createElement("div");
    box.className = "confetti";
    const cols = ["#ff8f7a", "#ffd37a", "#8fdcb5", "#b9a4f0", "#8ec5ff"];
    for (let i = 0; i < 40; i++) {
      const p = document.createElement("i");
      p.style.cssText = `left:${Math.random() * 100}%;background:${cols[i % 5]};animation-duration:${2.2 + Math.random() * 2}s;animation-delay:${Math.random() * 0.6}s;transform:rotate(${Math.random() * 360}deg)`;
      box.append(p);
    }
    document.body.append(box);
    setTimeout(() => box.remove(), 5000);
  }

  // ---------- main render ----------
  function render(st) {
    state = st;
    if (st.round !== prev?.round) { prev = null; place = { ships: randomFleet(), sel: null }; }
    renderChrome(st);
    showSpeech(st);
    const placing = st.phase === "placing" && !st.board.my_fleet_placed;
    const newMode = placing ? "place" : "play";
    if (newMode !== mode) { $(".side-main").innerHTML = ""; mode = newMode; overlay(null); }
    if (placing) {
      overlay(null);
      renderPlacement();
      banner(st.players[1 - seat] ? "Hide your ships, then tap “I'm ready!”" : "Hide your ships while your friend joins", true);
    } else renderPlay(st);
    pending = false;
    prev = st;
  }

  big.sea.addEventListener("click", (e) => {
    const cell = e.target.closest(".cell");
    if (!cell || !state) return;
    const r = +cell.dataset.r, c = +cell.dataset.c;
    if (mode === "place") return placementTap(r, c);
    if (!state.your_turn || state.phase !== "playing" || pending) return;
    if (cell.classList.contains("shot")) { toast("You already tried there"); return; }
    pending = true;
    cell.classList.add("aim");
    sfx.tap();
    if (!live.send({ type: "move", move: cellName(r, c) })) { pending = false; cell.classList.remove("aim"); toast("Reconnecting… try again in a moment."); }
  });
  // ghost preview while placing (mouse / trackpad)
  big.sea.addEventListener("pointerover", (e) => {
    if (mode !== "place" || !place.sel || e.pointerType === "touch") return;
    const cell = e.target.closest(".cell");
    if (!cell) return;
    const s = place.ships.find((x) => x.id === place.sel);
    const r = +cell.dataset.r, c = +cell.dataset.c;
    const t = { ...s, r: s.dir === "down" ? Math.min(r, SIZE - s.size) : r, c: s.dir === "across" ? Math.min(c, SIZE - s.size) : c };
    big.setShips([...place.ships.map((x) => ({ ...x, cls: x.id === place.sel ? "lifted" : "" })), { ...t, cls: `ghost ${fits(t, place.ships) ? "" : "bad"}` }]);
  });
  big.sea.addEventListener("pointerleave", () => mode === "place" && renderPlacement());

  const live = new Live(code, token, {
    onState: render,
    onError: (m) => { pending = false; big.cells.forEach((c) => c.classList.remove("aim")); toast(m); },
    onStatus: (s) => {
      if (s === "offline") banner("Reconnecting…", false, true);
      if (s === "expired") { toast("This room has closed. Start a new game!", 4000); setTimeout(() => (location.hash = "#/"), 1500); }
    },
  });
  render(initial);

  return { destroy() { live.close(); clearTimeout(bubbleTimer); topMid.innerHTML = ""; } };
}
