// Animal, Vegetable or Mineral UI. The thinker types a secret (or takes an idea) and answers with big buttons;
// the asker types yes/no questions and can make a final guess any time. The secret never reaches the asker's screen.
import { Live } from "../net.js";
import { createTable } from "../table.js";
import { sfx } from "../sound.js";
import { IDEAS, MAX_QUESTIONS } from "../../shared/games/avm.js";

const CATS = [
  { id: "animal", em: "🐾", label: "Animal", hint: "alive and moves" },
  { id: "vegetable", em: "🥕", label: "Vegetable", hint: "a plant or food" },
  { id: "mineral", em: "💎", label: "Mineral", hint: "rock, metal or made" },
  { id: "other", em: "✨", label: "Something else", hint: "anything else" },
];
const ANS = [
  { id: "yes", em: "✅", label: "Yes", cls: "a-yes" },
  { id: "no", em: "❌", label: "No", cls: "a-no" },
  { id: "sometimes", em: "🤷", label: "Sometimes", cls: "a-some" },
  { id: "dont_know", em: "❓", label: "Don't know", cls: "a-dk" },
];
const STARTERS = ["Is it bigger than a cat?", "Can you eat it?", "Is it alive?", "Would you find it at home?", "Is it a toy?", "Can it fly?", "Is it made by people?", "Is it found outside?"];
const catLabel = (id) => CATS.find((c) => c.id === id)?.label || id;

export function mountAvm({ app, topMid, code, token, initial, toast, h, esc }) {
  const seat = initial.you?.seat;
  const table = createTable({ app, topMid, h, esc, seat, gameClass: "game-avm" });
  const { $, banner, overlay } = table;

  $(".board-wrap").append(h(`<div class="avmcard card">
    <div class="avm-head"><div class="qcount"></div><div class="qbar"><i></i></div><div class="avm-chips"></div></div>
    <ol class="avm-log" aria-live="polite"></ol>
    <div class="avm-controls"></div></div>`));
  $(".side-main").innerHTML = `<div class="dscore card"><div class="dround"></div><div class="scores"></div><div class="plays-title">Rounds</div><ol class="dhist"></ol><button class="link-btn give-up">Finish game</button></div>`;

  let state = null, prev = null, live = null, ideaN = Math.floor(Math.random() * IDEAS.length);
  const send = (move) => live.send({ type: "move", move });

  function logHTML(st) {
    const b = st.board;
    const rows = b.log.map((e) => {
      if (e.kind === "guess") return `<li class="gl ${e.right === true ? "ok" : e.right === false ? "bad" : ""}"><span class="n">🎯</span><span class="qt">Guess: <b>${esc(e.text)}</b></span><span class="ans ${e.right ? "a-yes" : e.right === false ? "a-no" : ""}">${e.right === true ? "Right!" : e.right === false ? "Not quite" : "…"}</span></li>`;
      const a = ANS.find((x) => x.id === e.answer);
      const cls = e.kind === "category" ? "a-cat" : a?.cls || "";
      return `<li><span class="n">${e.n}</span><span class="qt">${e.kind === "category" ? "Is it an animal, a vegetable, a mineral or something else?" : esc(e.text)}</span><span class="ans ${cls}">${e.answer ? esc(e.answer_text || a?.label || "") : "…"}</span></li>`;
    });
    return rows.join("") || `<li class="none">Questions will show up here.</li>`;
  }

  function controls(st) {
    const b = st.board;
    const c = $(".avm-controls");
    const thinking = b.you_are === "thinker";
    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    const key = [st.phase, b.round, b.questions_used, thinking ? "t" : "a", b.pending_guess || ""].join("|");
    if (c.dataset.k === key) return;
    c.dataset.k = key;
    const wait = (msg) => `<div class="avm-wait">${esc(msg)} <span class="dots"><i></i><i></i><i></i></span></div>`;
    if (st.status !== "playing") { c.innerHTML = ""; return; }

    if (st.phase === "think") {
      if (!thinking) { c.innerHTML = wait(`${oppName} is thinking of something`); return; }
      c.innerHTML = `<form class="avm-form"><label class="avm-label">Think of something. Type it here, but don't tell! 🤫</label>
        <div class="row"><input class="avm-in" maxlength="40" placeholder="Something real, like a giraffe" aria-label="Your secret" autocomplete="off" spellcheck="false">
        <button class="btn soft small" type="button" data-a="idea">🎲 Give me an idea</button></div>
        <button class="btn mint" type="submit">I've thought of one!</button></form>`;
      const f = c.querySelector("form"), inp = c.querySelector(".avm-in");
      c.querySelector('[data-a="idea"]').onclick = () => { sfx.pop(); inp.value = IDEAS[ideaN++ % IDEAS.length][0]; };
      f.onsubmit = (e) => { e.preventDefault(); const v = inp.value.trim(); if (!v) return toast("Type something to think of, or tap Give me an idea"); sfx.pop(); send({ secret: v }); };
    } else if (st.phase === "category") {
      if (!thinking) { c.innerHTML = wait(`Is it an animal, a vegetable, a mineral or something else? ${oppName} will tell you`); return; }
      c.innerHTML = `<p class="avm-label">Question 1: is your secret an animal, a vegetable, a mineral or something else?</p>
        <div class="bigbtns four">${CATS.map((x) => `<button class="bigbtn" data-cat="${x.id}"><span class="em">${x.em}</span><b>${x.label}</b><small>${x.hint}</small></button>`).join("")}</div>`;
      c.querySelectorAll("[data-cat]").forEach((x) => (x.onclick = () => { sfx.pop(); send({ category: x.dataset.cat }); }));
    } else if (st.phase === "answer") {
      if (!thinking) { c.innerHTML = wait(`${oppName} is answering “${b.pending_question}”`); return; }
      c.innerHTML = `<p class="avm-q">“${esc(b.pending_question)}”</p><p class="avm-label">Your answer?</p>
        <div class="bigbtns four">${ANS.map((x) => `<button class="bigbtn ${x.cls}" data-ans="${x.id}"><span class="em">${x.em}</span><b>${x.label}</b></button>`).join("")}</div>`;
      c.querySelectorAll("[data-ans]").forEach((x) => (x.onclick = () => { sfx.pop(); send({ answer: x.dataset.ans }); }));
    } else if (st.phase === "judge") {
      if (!thinking) { c.innerHTML = wait(`${oppName} is checking your guess “${b.pending_guess}”`); return; }
      c.innerHTML = `<p class="avm-q">They think it's: <b>${esc(b.pending_guess)}</b></p><p class="avm-label">Is that right?</p>
        <div class="bigbtns two"><button class="bigbtn a-yes" data-v="right"><span class="em">✅</span><b>Yes, you got it!</b></button><button class="bigbtn a-no" data-v="wrong"><span class="em">❌</span><b>Not quite</b></button></div>`;
      c.querySelectorAll("[data-v]").forEach((x) => (x.onclick = () => { sfx.pop(); send({ verdict: x.dataset.v }); }));
    } else if (st.phase === "ask") {
      if (thinking) { c.innerHTML = wait(`${oppName} is thinking of a question`); return; }
      const left = b.questions_left;
      c.innerHTML = `<form class="avm-form" data-f="ask"><label class="avm-label">${left > 0 ? `Ask a yes or no question (${left} left)` : "No questions left! Time for a final guess."}</label>
        <div class="row"><input class="avm-in" maxlength="100" placeholder="Is it bigger than a cat?" aria-label="Your question" autocomplete="off" spellcheck="false" enterkeyhint="send" ${left > 0 ? "" : "disabled"}>
        <button class="btn mint" type="submit" ${left > 0 ? "" : "disabled"}>Ask</button></div>
        ${left > 0 ? `<div class="starters">${STARTERS.slice(0, 5).map((s) => `<button type="button" class="chip" data-s="${esc(s)}">${esc(s)}</button>`).join("")}</div>` : ""}</form>
        <form class="avm-form final" data-f="guess"><label class="avm-label">Think you know? Make a final guess!</label>
        <div class="row"><input class="avm-in" maxlength="40" placeholder="I think it's…" aria-label="Your final guess" autocomplete="off" spellcheck="false" enterkeyhint="send"><button class="btn lilac" type="submit">Guess!</button></div></form>
        <button class="link-btn" data-a="giveup">I give up. Show me!</button>`;
      const [fa, fg] = c.querySelectorAll("form");
      fa.onsubmit = (e) => { e.preventDefault(); const v = fa.querySelector("input").value.trim(); if (!v) return; sfx.tap(); send({ ask: v }); };
      fg.onsubmit = (e) => { e.preventDefault(); const v = fg.querySelector("input").value.trim(); if (!v) return; sfx.pop(); send({ guess: v }); };
      c.querySelectorAll(".chip").forEach((x) => (x.onclick = () => { sfx.tap(); const i = fa.querySelector("input"); i.value = x.dataset.s; i.focus(); }));
      c.querySelector('[data-a="giveup"]').onclick = () => { sfx.tap(); send({ giveup: true }); };
    } else c.innerHTML = "";
  }

  function roundOver(st) {
    const b = st.board, lr = b.last_round;
    const opp = st.players[1 - seat];
    const iThought = lr.thinker === seat;
    const askerName = iThought ? opp?.name || "Your friend" : "You";
    const msg = lr.found ? `${askerName} found it in ${lr.questions} question${lr.questions === 1 ? "" : "s"}!` : lr.how === "gave up" ? `${askerName} gave up.` : "Nobody found it this time.";
    const o = overlay(`<div class="card reveal"><div class="big-emoji">${lr.found ? "🎉" : "🕵️"}</div><h2>It was ${esc(lr.secret)}!</h2><p>${esc(msg)}</p>
      <button class="btn" data-a="next">Next round (swap roles) 🔄</button><button class="link-btn" data-a="end">Finish game</button></div>`, "reveal-o");
    o.querySelector('[data-a="next"]').onclick = () => { sfx.tap(); send({ next: true }); };
    o.querySelector('[data-a="end"]').onclick = () => { sfx.tap(); send({ end: true }); };
    lr.found ? (sfx.win(), askerName === "You" && table.confetti()) : sfx.place();
  }

  function render(st) {
    const b = st.board;
    state = st;
    table.renderChrome(st, { thinking: st.status === "playing" && !st.your_turn });
    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    const thinking = b.you_are === "thinker";
    // header
    const used = b.questions_used;
    $(".qcount").innerHTML = st.status === "waiting_for_players" ? "" : `<b>Question ${Math.min(used, MAX_QUESTIONS)}</b> of ${MAX_QUESTIONS}`;
    $(".qbar i").style.width = `${Math.round((used / MAX_QUESTIONS) * 100)}%`;
    const chips = [];
    if (b.category) chips.push(`<span class="chip cat">${CATS.find((x) => x.id === b.category)?.em || ""} ${esc(catLabel(b.category))}</span>`);
    if (thinking && b.secret) chips.push(`<span class="chip secret">🤫 Your secret: <b>${esc(b.secret)}</b></span>`);
    $(".avm-chips").innerHTML = chips.join("");
    $(".avm-log").innerHTML = logHTML(st);
    const logEl = $(".avm-log"); logEl.scrollTop = logEl.scrollHeight;
    controls(st);
    // side
    $(".dround").textContent = st.status === "playing" ? `Round ${b.round} of ${b.rounds}` : st.status === "finished" ? "All done!" : "";
    $(".scores").innerHTML = `<div class="sc me"><span>You</span><b>${b.scores[seat] ?? 0}</b></div><div class="sc"><span>${esc(opp?.name || "Friend")}</span><b>${b.scores[1 - seat] ?? 0}</b></div>`;
    $(".dhist").innerHTML = b.history.slice(-6).reverse().map((r) => `<li><span class="who">${r.thinker === seat ? "You thought of" : `${esc(opp?.name || "Friend")} thought of`}</span> <b>${esc(r.secret)}</b> ${r.found ? "✓" : "–"}</li>`).join("") || `<li class="none">No rounds yet</li>`;
    $(".give-up").hidden = st.status !== "playing";

    const done = table.finish(st, {
      onAgain: () => live.send({ type: "rematch" }),
      wonText: `You scored ${b.scores[seat]} to ${oppName}'s ${b.scores[1 - seat]}. Great detective work!`,
      lostText: `${oppName} scored ${b.scores[1 - seat]} and you scored ${b.scores[seat]}. Good game!`,
      drawText: `You both scored ${b.scores[seat]}! What a team.`,
    });
    if (done) { prev = st; return; }
    if (st.status === "waiting_for_players") { overlay(table.waitingCard(st)); banner("Waiting for a friend to join", false, true); prev = st; return; }
    if (st.phase === "roundover") {
      if (!$(".reveal-o")) roundOver(st);
      banner("Round over!", true);
      prev = st;
      return;
    }
    if ($(".overlay:not(.confirm-o)")) overlay(null);
    const ph = st.phase;
    if (ph === "think") banner(thinking ? "Your turn to think of something!" : `${oppName} is thinking of something`, thinking, !thinking);
    else if (ph === "category") banner(thinking ? "Is it an animal, vegetable, mineral or something else?" : `${oppName} is picking a category`, thinking, !thinking);
    else if (ph === "answer") banner(thinking ? `${oppName} asked a question!` : `${oppName} is answering…`, thinking, !thinking);
    else if (ph === "judge") banner(thinking ? `${oppName} made a guess!` : `${oppName} is checking your guess…`, thinking, !thinking);
    else if (ph === "ask") banner(thinking ? `${oppName} is thinking of a question…` : "Your turn: ask a question or make a guess!", !thinking, thinking);
    if (prev && ph === "ask" && prev.phase === "judge" && !thinking) { sfx.lose(); toast("Not quite! Keep asking."); }
    prev = st;
  }

  $(".give-up").onclick = () => {
    const o = overlay(`<div class="card"><h2>Finish the game?</h2><p>The scores so far will be the final result. You can start a new game straight after.</p>
      <button class="btn" data-a="yes">Yes, finish</button><button class="btn soft" data-a="no">Keep playing</button></div>`, "confirm-o");
    o.querySelector('[data-a="yes"]').onclick = () => { send({ end: true }); overlay(null); };
    o.querySelector('[data-a="no"]').onclick = () => overlay(null);
  };

  live = new Live(code, token, {
    onState: render,
    onError: (m) => toast(m),
    onStatus: (s) => {
      if (s === "offline") banner("Reconnecting…", false, true);
      if (s === "expired") { toast("This room has closed. Start a new game!", 4000); setTimeout(() => (location.hash = "#/"), 1500); }
    },
  });
  table.onHush = () => live.send({ type: "hush" });
  render(initial);
  return { destroy() { live.close(); table.destroy(); } };
}
