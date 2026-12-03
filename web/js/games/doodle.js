// Guess My Doodle UI (freeform). The drawer draws anything on the canvas (a secret word is optional);
// the guesser types any guess; everyone sees the guesses live; the drawer taps "Yes, that's it!"; pass the pen.
import { Live } from "../net.js";
import { createTable } from "../table.js";
import { sfx } from "../sound.js";

const COLORS = { ink: "#3d3553", coral: "#ff7f6a", sky: "#5aa9e6", mint: "#4fc08d", butter: "#f2c14e", lilac: "#9b7fe0", brown: "#a0714f" };

export function mountDoodle({ app, topMid, code, token, initial, toast, h, esc }) {
  const seat = initial.you?.seat;
  const table = createTable({ app, topMid, h, esc, seat, gameClass: "game-doodle" });
  const { $, banner, overlay } = table;

  const pad = h(`<div class="dpad"><canvas class="dcanvas" aria-label="Drawing canvas"></canvas></div>`);
  $(".board-wrap").append(pad);
  $(".stage-extra").innerHTML = `<div class="dtools"></div>`;
  $(".side-main").innerHTML = `<div class="dscore card"><div class="dround"></div><div class="scores"></div>
    <div class="plays-title">Guesses</div><ol class="dguess-list" aria-live="polite"></ol>
    <div class="plays-title">Rounds</div><ol class="dhist"></ol><button class="link-btn give-up">Finish game</button></div>`;
  const canvas = pad.querySelector("canvas");
  const g = canvas.getContext("2d");

  let state = null, prev = null, color = "ink", thick = false;
  let drawn = [];        // strokes from the server
  let pending = [];      // our strokes sent but not yet confirmed
  let live = null, cur = null, anim = null;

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
    if (!canDraw()) { if (state?.phase === "draw" && !amDrawer()) toast("Watch the drawing, then type your guess!"); return; }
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

  // ---------- tools ----------
  const send = (move) => live.send({ type: "move", move });
  function renderTools(st) {
    const tools = $(".dtools");
    const b = st.board;
    if (st.status !== "playing" || st.phase !== "draw") { tools.innerHTML = ""; tools.dataset.mode = ""; return; }
    if (amDrawer()) {
      const mode = "draw:" + b.round;
      if (tools.dataset.mode !== mode) {
        tools.dataset.mode = mode;
        tools.innerHTML = `<div class="crayons">${Object.entries(COLORS).map(([k, v]) => `<button class="crayon" data-c="${k}" style="--c:${v}" aria-label="${k}"></button>`).join("")}
          <button class="crayon thick" data-thick aria-label="thick line"><span></span></button></div>
          <div class="dbtns"><button class="btn soft small" data-a="undo">↩ Undo</button><button class="btn soft small" data-a="clear">🧽 Clear</button>
          <button class="btn mint small" data-a="done">I'm done!</button></div>
          <div class="yesrow"></div>
          <div class="wordrow"></div>`;
      }
      tools.querySelectorAll(".crayon[data-c]").forEach((x) => x.classList.toggle("on", x.dataset.c === color));
      tools.querySelector("[data-thick]").classList.toggle("on", thick);
      tools.querySelector('[data-a="done"]').disabled = b.done_drawing || !(drawn.length + pending.length);
      tools.querySelector('[data-a="done"]').textContent = b.done_drawing ? "Guessing time!" : "I'm done!";
      const last = b.guesses.at(-1);
      const yes = tools.querySelector(".yesrow");
      const yk = last ? `${b.guesses.length}:${last.text}` : "";
      if (yes.dataset.k !== yk) {
        yes.dataset.k = yk;
        yes.innerHTML = last ? `<button class="btn yes-btn" data-a="accept">✅ Yes, that's it! <span class="yes-what">${esc(last.text)}</span></button>` : "";
      }
      // optional secret word
      const wr = tools.querySelector(".wordrow");
      const wk = b.has_word ? `set:${b.word}` : b.guesses.length ? "locked" : "open";
      if (wr.dataset.k !== wk) {
        wr.dataset.k = wk;
        if (b.has_word) wr.innerHTML = `<div class="wordset">🤫 Secret word: <b>${esc(b.word)}</b> <span class="muted">(your friend can't see it)</span>${b.guesses.length ? "" : ` <button class="link-btn" data-a="noword">Don't use a word</button>`}</div>`;
        else if (b.guesses.length) wr.innerHTML = "";
        else wr.innerHTML = `<details class="wordopt"><summary>Want a secret word? (optional)</summary>
            <div class="wordform"><input class="wordin" maxlength="24" placeholder="Type a secret word" aria-label="Secret word" autocomplete="off" spellcheck="false">
            <button class="btn soft small" data-a="setword">Set</button><button class="btn soft small" data-a="randword">🎲 Pick one for me</button></div>
            <p class="muted">Or just draw anything and say "Yes, that's it!" when they get it.</p></details>`;
      }
    } else {
      const mode = "guess:" + b.round;
      if (tools.dataset.mode !== mode) {
        tools.dataset.mode = mode;
        tools.innerHTML = `<form class="guessform"><input class="guessin" maxlength="40" placeholder="Type your guess…" aria-label="Your guess" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send">
          <button class="btn mint" type="submit">Guess!</button></form><div class="tries"></div>`;
        tools.querySelector(".guessform").addEventListener("submit", (e) => {
          e.preventDefault();
          const inp = tools.querySelector(".guessin");
          const v = inp.value.trim();
          if (!v) return;
          sfx.tap(); send({ guess: v }); inp.value = "";
        });
      }
      const empty = !(drawn.length);
      const inp = tools.querySelector(".guessin");
      const bt = tools.querySelector(".guessform .btn");
      inp.disabled = empty; bt.disabled = empty;
      inp.placeholder = empty ? "Wait for the drawing to start…" : "Type your guess…";
      tools.querySelector(".tries").textContent = b.word_length ? `It's a secret word with ${b.word_length} letters.` : "";
    }
  }
  $(".dtools").addEventListener("click", (e) => {
    const c = e.target.closest(".crayon[data-c]");
    if (c) { color = c.dataset.c; sfx.tap(); return renderTools(state); }
    if (e.target.closest("[data-thick]")) { thick = !thick; sfx.tap(); return renderTools(state); }
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (a === "undo") { sfx.tap(); pending = []; send({ undo: true }); }
    else if (a === "clear") { sfx.tap(); pending = []; send({ clear: true }); }
    else if (a === "done") { sfx.pop(); send({ done: true }); }
    else if (a === "accept") { sfx.pop(); send({ accept: true }); }
    else if (a === "setword") { const v = $(".wordin").value.trim(); if (v) { sfx.tap(); send({ word: v }); } else toast("Type a word first, or pick one for me!"); }
    else if (a === "randword") { sfx.tap(); send({ random: true }); }
    else if (a === "noword") { sfx.tap(); send({ nosecret: true }); }
  });

  function renderSide(st) {
    const b = st.board;
    const opp = st.players[1 - seat];
    $(".dround").textContent = st.status === "playing" ? `Round ${b.round}` : st.status === "finished" ? "All done!" : "";
    $(".scores").innerHTML = `<div class="sc me"><span>You</span><b>${b.scores[seat] ?? 0}</b></div><div class="sc"><span>${esc(opp?.name || "Friend")}</span><b>${b.scores[1 - seat] ?? 0}</b></div>`;
    $(".dhist").innerHTML = b.history.slice(-6).reverse().map((r) => `<li><span class="who">${r.drawer === seat ? "You drew" : `${esc(opp?.name || "Friend")} drew`}</span> <b>${esc(r.word || r.answer || "a doodle")}</b> ${r.guessed ? "✓" : "–"}</li>`).join("") || `<li class="none">No rounds yet</li>`;
    $(".give-up").hidden = st.status !== "playing";
    const list = $(".dguess-list");
    const inRound = st.phase === "draw";
    list.innerHTML = b.guesses.length
      ? b.guesses.map((x) => `<li class="${x.right ? "right" : ""}"><span class="gtext"><span class="gwho">${x.by === "you" ? "You" : esc(opp?.name || "Friend")}:</span> ${esc(x.text)}</span>${amDrawer() && inRound && !x.right ? `<button class="mini-yes" data-n="${x.n}" title="That's it!">✅</button>` : x.right ? "✅" : ""}</li>`).join("")
      : `<li class="none">${st.phase === "draw" ? "No guesses yet" : "—"}</li>`;
    list.scrollTop = list.scrollHeight;
  }
  $(".dguess-list").addEventListener("click", (e) => {
    const bt = e.target.closest(".mini-yes");
    if (bt) { sfx.pop(); send({ accept: Number(bt.dataset.n) }); }
  });

  function roundOver(lr, st) {
    const opp = st.players[1 - seat];
    const oppName = opp?.name || "Your friend";
    const iDrew = lr.drawer === seat;
    const guesser = iDrew ? oppName : "You";
    const title = lr.guessed ? `${esc(lr.answer)}! Yes!` : lr.word ? `It was ${/^[aeiou]/.test(lr.word) ? "an" : "a"} ${esc(lr.word)}!` : "Round over";
    const msg = lr.guessed ? `${guesser} guessed it! +2 for ${guesser === "You" ? "you" : guesser}, +1 for ${iDrew ? "you" : oppName}.` : lr.word ? "Nobody guessed it this time." : "Nice doodle!";
    const robot = opp?.kind === "agent";
    const o = overlay(`<div class="card reveal"><div class="big-emoji">${lr.emoji || "🎨"}</div><h2>${title}</h2><p>${esc(msg)}</p>
      ${robot ? `<p class="muted">Robots can't draw, so you keep the pen.</p><button class="btn" data-a="again">Draw again ✏️</button>` : `<button class="btn" data-a="pass">Pass the pen ✏️</button><button class="btn soft" data-a="again">Draw again</button>`}
      <button class="link-btn" data-a="end">Finish game</button></div>`, "reveal-o");
    o.querySelector('[data-a="pass"]')?.addEventListener("click", () => { sfx.tap(); send({ next: "pass" }); });
    o.querySelector('[data-a="again"]').addEventListener("click", () => { sfx.tap(); send({ next: "again" }); });
    o.querySelector('[data-a="end"]').addEventListener("click", () => { sfx.tap(); send({ end: true }); });
    if (lr.guessed) { sfx.win(); if (!iDrew) table.confetti(); } else sfx.place();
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
    const lastGuess = b.guesses.at(-1);
    const newGuess = prev && b.guesses.length > prev.board.guesses.length;
    if (newGuess && lastGuess.by === "opponent" && !lastGuess.right) sfx.pop();

    const done = table.finish(st, {
      onAgain: () => live.send({ type: "rematch" }),
      wonText: `You scored ${b.scores[seat]} to ${oppName}'s ${b.scores[1 - seat]}. Super doodling!`,
      lostText: `${oppName} scored ${b.scores[1 - seat]} and you scored ${b.scores[seat]}. Great doodles!`,
      drawText: `You both scored ${b.scores[seat]}! What a team.`,
    });
    if (done) { prev = st; return; }
    if (st.status === "waiting_for_players") { overlay(table.waitingCard(st)); banner("Waiting for a friend to join", false, true); prev = st; return; }
    if (st.phase === "roundover") {
      if (!$(".reveal-o")) roundOver(lr, st);
      banner(lr.guessed ? "Got it!" : "Round over", true);
      prev = st;
      return;
    }
    if ($(".overlay:not(.confirm-o)")) overlay(null);

    if (st.phase === "draw") {
      if (amDrawer()) {
        if (lastGuess && !lastGuess.right) banner(`${oppName} guessed “${lastGuess.text}”. Is that it?`, true);
        else if (b.done_drawing) banner(`${oppName} is guessing… you can add more`, false, true);
        else banner(b.guesses.length ? "Keep drawing!" : "Draw anything you like! Your friend will guess.", true);
      } else if (!drawn.length) banner(`${oppName} is drawing…`, false, true);
      else banner("What is it? Type your guess!", true);
    }
    prev = st;
  }
  const amDrawerFor = (st) => st.board.you_are === "drawer";

  $(".give-up").onclick = () => {
    const o = overlay(`<div class="card"><h2>Finish the game?</h2><p>The scores so far will be the final result. You can start a new game straight after.</p>
      <button class="btn" data-a="yes">Yes, finish</button><button class="btn soft" data-a="no">Keep playing</button></div>`, "confirm-o");
    o.querySelector('[data-a="yes"]').onclick = () => { send({ end: true }); overlay(null); };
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
  return { destroy() { live.close(); ro.disconnect(); cancelAnimationFrame(anim); table.destroy(); } };
}
