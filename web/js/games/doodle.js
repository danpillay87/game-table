// Guess My Doodle UI. The child draws on a canvas or guesses by tapping a picture; never types.
import { Live } from "../net.js";
import { createTable } from "../table.js";
import { sfx } from "../sound.js";

const COLORS = { ink: "#3d3553", coral: "#ff7f6a", sky: "#5aa9e6", mint: "#4fc08d", butter: "#f2c14e", lilac: "#9b7fe0", brown: "#a0714f" };

export function mountDoodle({ app, topMid, code, token, initial, toast, h, esc }) {
  const seat = initial.you?.seat;
  const table = createTable({ app, topMid, h, esc, seat, gameClass: "game-doodle" });
  const { $, banner, overlay } = table;

  const pad = h(`<div class="dpad"><canvas class="dcanvas" aria-label="Drawing canvas"></canvas><div class="dguesses" aria-live="polite"></div></div>`);
  $(".board-wrap").append(pad);
  $(".stage-extra").innerHTML = `<div class="dtools"></div>`;
  $(".side-main").innerHTML = `<div class="dscore card"><div class="dround"></div><div class="scores"></div><div class="plays-title">Rounds</div><ol class="dhist"></ol><button class="link-btn give-up">Give up this game</button></div>`;
  const canvas = pad.querySelector("canvas");
  const g = canvas.getContext("2d");

  let state = null, prev = null, color = "ink", thick = false;
  let drawn = [];        // strokes from the server
  let pending = [];      // our strokes sent but not yet confirmed
  let live = null, cur = null, anim = null, revealTimer = null;

  // ---------- canvas ----------
  let size = 0, dpr = 1;
  function fit() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    size = r.width;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.width * dpr);
    paint();
  }
  const ro = new ResizeObserver(fit);
  ro.observe(canvas);

  function strokePath(s, upto = s.p.length) {
    const k = size / 100;
    g.strokeStyle = COLORS[s.c] || COLORS.ink;
    g.lineWidth = (s.w === 2 ? 3.4 : 2.1) * k;
    g.lineCap = "round"; g.lineJoin = "round";
    g.beginPath();
    const p = s.p;
    if (p.length === 1 || upto === 1) { g.arc(p[0][0] * k, p[0][1] * k, g.lineWidth / 2, 0, Math.PI * 2); g.fillStyle = g.strokeStyle; g.fill(); return; }
    g.moveTo(p[0][0] * k, p[0][1] * k);
    for (let i = 1; i < upto; i++) g.lineTo(p[i][0] * k, p[i][1] * k);
    g.stroke();
  }
  function paint(partial) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size, size);
    const all = [...drawn, ...pending, ...(cur ? [cur] : [])];
    all.forEach((s, i) => {
      if (partial && i === partial.index) strokePath(s, partial.upto);
      else if (!partial || i < partial.index) strokePath(s);
    });
  }
  // Animate strokes the other player added, one after another.
  function animateFrom(start) {
    cancelAnimationFrame(anim);
    let index = start, upto = 1;
    const step = () => {
      if (index >= drawn.length) { paint(); return; }
      const n = drawn[index].p.length;
      upto = Math.min(n, upto + Math.max(1, Math.ceil(n / 14)));
      paint({ index, upto });
      if (upto >= n) { index++; upto = 1; }
      anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }

  const amDrawer = () => state && state.board.you_are === "drawer";
  const canDraw = () => amDrawer() && state.phase === "draw" && state.status === "playing";
  const toXY = (e) => { const r = canvas.getBoundingClientRect(); return [Math.round(((e.clientX - r.left) / r.width) * 1000) / 10, Math.round(((e.clientY - r.top) / r.height) * 1000) / 10]; };

  canvas.addEventListener("pointerdown", (e) => {
    if (!canDraw()) { if (state?.phase === "draw" && !amDrawer()) toast("Watch the drawing and tap a picture to guess!"); return; }
    canvas.setPointerCapture(e.pointerId);
    cur = { c: color, w: thick ? 2 : 1, p: [toXY(e)] };
    paint();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!cur) return;
    const [x, y] = toXY(e);
    const [lx, ly] = cur.p[cur.p.length - 1];
    if (Math.hypot(x - lx, y - ly) < 0.7) return;
    cur.p.push([x, y]);
    // draw just the new segment (cheap on slow laptops)
    const k = size / 100;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.strokeStyle = COLORS[cur.c]; g.lineWidth = (cur.w === 2 ? 3.4 : 2.1) * k; g.lineCap = "round";
    g.beginPath(); g.moveTo(lx * k, ly * k); g.lineTo(x * k, y * k); g.stroke();
  });
  const endStroke = () => {
    if (!cur) return;
    let p = cur.p;
    if (p.length > 240) { const step = p.length / 240; p = Array.from({ length: 240 }, (_, i) => p[Math.floor(i * step)]).concat([cur.p.at(-1)]); }
    const s = { ...cur, p };
    cur = null;
    pending.push(s);
    paint();
    live.send({ type: "move", move: { stroke: s } });
  };
  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);

  // ---------- tools / choices ----------
  function renderTools(st) {
    const tools = $(".dtools");
    const b = st.board;
    if (st.status !== "playing" || st.phase === "choose") { tools.innerHTML = ""; tools.dataset.mode = ""; return; }
    if (amDrawer()) {
      if (tools.dataset.mode !== "draw") {
        tools.dataset.mode = "draw";
        tools.innerHTML = `<div class="crayons">${Object.entries(COLORS).map(([k, v]) => `<button class="crayon" data-c="${k}" style="--c:${v}" aria-label="${k}"></button>`).join("")}
          <button class="crayon thick" data-thick aria-label="thick line"><span></span></button></div>
          <div class="dbtns"><button class="btn soft small" data-a="undo">↩ Undo</button><button class="btn soft small" data-a="clear">🧽 Clear</button>
          <button class="btn mint small" data-a="done">I'm done!</button><button class="link-btn" data-a="reveal">Show the answer</button></div>`;
      }
      tools.querySelectorAll(".crayon[data-c]").forEach((x) => x.classList.toggle("on", x.dataset.c === color));
      tools.querySelector("[data-thick]").classList.toggle("on", thick);
      tools.querySelector('[data-a="done"]').disabled = b.done_drawing || !(drawn.length + pending.length);
      tools.querySelector('[data-a="done"]').textContent = b.done_drawing ? "Guessing time!" : "I'm done!";
    } else {
      const key = "guess:" + st.round + ":" + b.round + ":" + (b.choices || []).map((c) => c.word).join(",");
      if (tools.dataset.mode !== key) {
        tools.dataset.mode = key;
        tools.innerHTML = b.choices
          ? `<div class="choices4">${b.choices.map((c) => `<button class="pick" data-w="${esc(c.word)}"><span class="em">${c.emoji}</span><span>${esc(c.word)}</span></button>`).join("")}</div><div class="tries"></div>`
          : `<div class="tries"></div>`;
      }
      const wrong = new Set(b.guesses.filter((x) => x.by === "you" && !x.right).map((x) => x.text));
      tools.querySelectorAll(".pick").forEach((x) => { x.disabled = !st.your_turn || wrong.has(x.dataset.w); x.classList.toggle("wrong", wrong.has(x.dataset.w)); });
      tools.querySelector(".tries").textContent = b.choices ? (drawn.length ? `${b.tries_left} guess${b.tries_left === 1 ? "" : "es"} left` : "Wait for the drawing to start…") : "";
    }
  }
  $(".dtools").addEventListener("click", (e) => {
    const c = e.target.closest(".crayon[data-c]");
    if (c) { color = c.dataset.c; sfx.tap(); return renderTools(state); }
    if (e.target.closest("[data-thick]")) { thick = !thick; sfx.tap(); return renderTools(state); }
    const pk = e.target.closest(".pick");
    if (pk) { sfx.tap(); live.send({ type: "move", move: { guess: pk.dataset.w } }); pk.disabled = true; return; }
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "undo") { sfx.tap(); pending = []; live.send({ type: "move", move: { undo: true } }); }
    else if (a === "clear") { sfx.tap(); pending = []; live.send({ type: "move", move: { clear: true } }); }
    else if (a === "done") { sfx.pop(); live.send({ type: "move", move: { done: true } }); }
    else if (a === "reveal") { live.send({ type: "move", move: "reveal" }); }
  });

  function renderSide(st) {
    const b = st.board;
    const opp = st.players[1 - seat];
    $(".dround").textContent = st.status === "playing" ? `Round ${b.round} of ${b.rounds}` : st.status === "finished" ? "All rounds done!" : "";
    $(".scores").innerHTML = `<div class="sc me"><span>You</span><b>${b.scores[seat] ?? 0}</b></div><div class="sc"><span>${esc(opp?.name || "Friend")}</span><b>${b.scores[1 - seat] ?? 0}</b></div>`;
    $(".dhist").innerHTML = b.history.slice(-6).reverse().map((r) => `<li><span class="who">${r.drawer === seat ? "You drew" : `${esc(opp?.name || "Friend")} drew`}</span> <b>${esc(r.word)}</b> ${r.guessed ? "✓" : "✗"}</li>`).join("") || `<li class="none">No rounds yet</li>`;
    $(".give-up").hidden = st.status !== "playing";
    const gl = pad.querySelector(".dguesses");
    gl.innerHTML = b.guesses.filter((x) => x.by === "opponent").map((x) => `<span class="gchip ${x.right ? "right" : ""}">${esc(x.text)}?</span>`).join("");
  }

  function reveal(lr, st) {
    const opp = st.players[1 - seat];
    const drewIt = lr.drawer === seat ? "You" : opp?.name || "Your friend";
    const guesser = lr.drawer === seat ? opp?.name || "Your friend" : "You";
    const msg = lr.guessed ? `${guesser} guessed it! ${guesser === "You" ? "+2 for you" : `+2 for ${guesser}`}, +1 for ${drewIt === "You" ? "you" : drewIt}.` : lr.how === "revealed" ? `${drewIt} showed the answer.` : "Nobody guessed it this time.";
    const o = overlay(`<div class="card reveal"><div class="big-emoji">${lr.emoji || "🎨"}</div><h2>It was ${/^[aeiou]/.test(lr.word) ? "an" : "a"} ${esc(lr.word)}!</h2><p>${esc(msg)}</p><button class="btn" data-a="ok">Next round</button></div>`, "reveal-o");
    o.querySelector('[data-a="ok"]').onclick = () => overlay(null);
    lr.guessed ? (sfx.win(), lr.drawer !== seat && table.confetti()) : sfx.place();
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => { if ($(".reveal-o")) overlay(null); }, 4200);
  }

  function render(st) {
    if (st.round !== prev?.round) { prev = null; pending = []; }
    const b = st.board;
    const newRound = prev && prev.board.round !== b.round;
    const before = newRound ? 0 : drawn.length;
    drawn = b.strokes;
    // our pending strokes are confirmed once the server has as many strokes as we've sent
    if (amDrawerFor(st)) pending = pending.slice(Math.max(0, drawn.length - (prev ? prev.board.strokes.length : drawn.length)));
    else pending = [];
    if (newRound || !prev) pending = [];
    state = st;
    table.renderChrome(st, { thinking: st.status === "playing" && !st.your_turn && st.board.you_are === "guesser" });
    if (!amDrawerFor(st) && drawn.length > before && prev) animateFrom(before); else paint();
    renderTools(st);
    renderSide(st);
    pad.classList.toggle("can-draw", canDraw());

    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    const lr = b.last_round;
    const fresh = prev && lr && JSON.stringify(lr) !== JSON.stringify(prev.board.last_round);
    const lastGuess = b.guesses.at(-1);
    if (prev && lastGuess && JSON.stringify(b.guesses) !== JSON.stringify(prev.board.guesses) && !lastGuess.right && lastGuess.by === "you") { sfx.lose(); pad.classList.add("nope"); setTimeout(() => pad.classList.remove("nope"), 500); }

    const done = table.finish(st, {
      onAgain: () => live.send({ type: "rematch" }),
      wonText: `You scored ${b.scores[seat]} to ${oppName}'s ${b.scores[1 - seat]}. Super drawing!`,
      lostText: `${oppName} scored ${b.scores[1 - seat]} and you scored ${b.scores[seat]}. Great doodles!`,
      drawText: `You both scored ${b.scores[seat]}! What a team.`,
    });
    if (done) { if (fresh) reveal(lr, st); prev = st; return; }
    if (st.status === "waiting_for_players") { overlay(table.waitingCard(st)); banner("Waiting for a friend to join", false, true); prev = st; return; }
    if ($(".overlay:not(.reveal-o):not(.confirm-o)")) overlay(null);

    if (st.phase === "choose") {
      if (amDrawer()) {
        banner("Your turn to draw! Pick something", true);
        if (!$(".choose-o")) {
          const o = overlay(`<div class="card choose"><h2>What will you draw?</h2><p>${esc(oppName)} will try to guess it.</p>
            <div class="choose-row">${b.options.map((w) => `<button class="pick big" data-w="${esc(w.word)}"><span class="em">${w.emoji}</span><span>${esc(w.word)}</span></button>`).join("")}</div></div>`, "choose-o");
          o.querySelectorAll(".pick").forEach((x) => (x.onclick = () => { sfx.pop(); overlay(null); live.send({ type: "move", move: { choose: x.dataset.w } }); }));
        }
      } else banner(`${oppName} is picking something to draw`, false, true);
    } else if (st.phase === "draw") {
      $(".choose-o") && overlay(null);
      if (amDrawer()) banner(b.done_drawing ? `${oppName} is guessing… you can add more` : `Draw ${b.word_emoji || ""} ${/^[aeiou]/.test(b.word) ? "an" : "a"} ${b.word}! No letters!`, !b.done_drawing, b.done_drawing);
      else if (!drawn.length) banner(`${oppName} is drawing…`, false, true);
      else banner(b.choices ? "What is it? Tap a picture!" : `${oppName} is drawing. What is it?`, true);
    }
    if (fresh) reveal(lr, st);
    prev = st;
  }
  const amDrawerFor = (st) => st.board.you_are === "drawer";

  $(".give-up").onclick = () => {
    const o = overlay(`<div class="card"><h2>Give up?</h2><p>Your friend will win this game. You can start a new one straight after.</p>
      <button class="btn" data-a="yes">Yes, give up</button><button class="btn soft" data-a="no">Keep playing</button></div>`, "confirm-o");
    o.querySelector('[data-a="yes"]').onclick = () => { live.send({ type: "resign" }); overlay(null); };
    o.querySelector('[data-a="no"]').onclick = () => overlay(null);
  };

  live = new Live(code, token, {
    onState: render,
    onError: (m) => { pending = []; paint(); toast(m); },
    onStatus: (s) => {
      if (s === "offline") banner("Reconnecting…", false, true);
      if (s === "expired") { toast("This room has closed. Start a new game!", 4000); setTimeout(() => (location.hash = "#/"), 1500); }
    },
  });
  table.onHush = () => live.send({ type: "hush" });
  render(initial);
  requestAnimationFrame(fit);
  return { destroy() { live.close(); ro.disconnect(); cancelAnimationFrame(anim); clearTimeout(revealTimer); table.destroy(); } };
}
