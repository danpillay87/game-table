// The big-screen spectator page for a robot-vs-robot match: #/watch/live (follows the newest match,
// and the next one when it starts) or #/watch/<room>. Read-only: no seat, no token, no controls on the
// game. Built for a TV or spare laptop on the wall, landscape first: big type, the board, whose turn
// it is, the last move, a running move list and the robots' speech bubbles.
//
// It long-polls /api/watch/... (public information only; see worker/src/spectate.js). A wall screen has
// nobody to press buttons, so it reconnects FOREVER, quietly (1 s, 2 s, 4 s, 8 s, then every 15 s),
// says "Reconnecting…" in a small pill, and after 2 minutes adds a "Try now" button; it reconnects at
// once when the screen wakes or comes back online. When there's nothing on, it says it is waiting for
// the next match. A new site build reloads the page by itself (update.js, "watching" mode).
import { API } from "./config.js";
import { avatarSVG } from "./avatar.js";
import { pieceSVG } from "./games/chess.js";
import { normalizeRoomCode } from "../shared/util.js";

const BACKOFF = [1000, 2000, 4000, 8000];
const BACKOFF_MAX = 15000;
const LOUD_AFTER_MS = 120000;
const FEED_MAX = 40;

function viewerId() {
  try {
    let v = sessionStorage.getItem("gt.viewer");
    if (!v) { v = Math.random().toString(36).slice(2, 12); sessionStorage.setItem("gt.viewer", v); }
    return v;
  } catch { return Math.random().toString(36).slice(2, 12); }
}

const ROWS_BS = "ABCDEFGHIJ";
const ROWS_WT = "ABCDEFGHIJK";
const FILES = "abcdefgh";

export function mountWatch({ app, topMid, target, h, esc }) {
  const live = target === "live";
  const room = live ? null : normalizeRoomCode(target);
  const viewer = viewerId();
  let stopped = false, timer = null, ctl = null, inFlight = false;
  let since = -1, curRoom = null, lastVersion = -1, fails = 0, failingSince = 0;
  let feed = []; // [{id, seat, text, at}]
  let lastState = null;

  topMid.textContent = "";
  const root = h(`<section class="watch" aria-live="off">
    <div class="w-status">
      <span class="w-live" data-k="waiting"><i></i><b>Connecting</b></span>
      <span class="w-title"></span>
      <span class="w-room"></span>
      <span class="w-conn" hidden><span class="w-conn-text"></span><button class="btn small w-try" type="button" hidden>Try now</button></span>
    </div>
    <div class="w-body"></div>
  </section>`);
  app.replaceChildren(root);
  const $ = (s) => root.querySelector(s);
  const body = $(".w-body");
  $(".w-try").onclick = () => now();

  // ---------- connection state ----------
  function setLive(kind, text) {
    const el = $(".w-live");
    el.dataset.k = kind;
    el.querySelector("b").textContent = text;
  }
  function setConn(text, loud) {
    const c = $(".w-conn");
    c.hidden = !text;
    c.querySelector(".w-conn-text").textContent = text || "";
    c.classList.toggle("loud", !!loud);
    $(".w-try").hidden = !loud;
  }

  function schedule(ms) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(tick, ms);
  }
  function now() { if (!inFlight) schedule(0); }
  const wake = () => { if (document.visibilityState === "visible") { fails = Math.min(fails, 1); now(); } };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);

  function failed(retryMs) {
    fails++;
    if (!failingSince) failingSince = Date.now();
    const loud = Date.now() - failingSince > LOUD_AFTER_MS;
    setConn(loud ? "Can't reach the game server. Still trying…" : "Reconnecting…", loud);
    setLive("stale", lastState ? "Reconnecting" : "Connecting");
    if (!body.dataset.view) {
      body.dataset.view = "connecting";
      body.replaceChildren(h(`<div class="w-idle">${idleRobots()}<h1>Connecting to the game table…</h1>
        <p class="w-idle-sub">This screen keeps trying by itself. Check the internet connection if it takes a while.</p></div>`));
    }
    schedule(retryMs ?? (BACKOFF[fails - 1] ?? BACKOFF_MAX));
  }

  async function tick() {
    if (stopped || inFlight) return;
    inFlight = true;
    ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 35000);
    const url = live
      ? `${API}/api/watch/live?since=${since}&room=${encodeURIComponent(curRoom || "")}&viewer=${viewer}`
      : `${API}/api/watch/room/${encodeURIComponent(room)}?since=${since}&viewer=${viewer}`;
    let res = null, data = null;
    try {
      res = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      data = await res.json().catch(() => null);
    } catch { res = null; }
    clearTimeout(to);
    inFlight = false;
    if (stopped) return;
    if (res && res.status === 429) return failed(Math.max(2000, (data?.retry_after_s || 10) * 1000));
    if (data && data.mode === "busy") { setConn("Lots of screens are watching. Trying again shortly…", false); return schedule(20000); }
    if (res && res.status === 404 && !live) { fails = 0; failingSince = 0; setConn(""); return showGone(); }
    if (!res || !res.ok || !data) return failed();
    fails = 0; failingSince = 0; setConn("");
    if (data.mode === "idle") {
      since = -1; curRoom = null; lastVersion = -1; lastState = null; feed = [];
      showIdle(data.last);
      return schedule(5000);
    }
    const s = data.state;
    if (s.room !== curRoom) { curRoom = s.room; feed = []; lastVersion = -1; }
    since = s.version;
    if (s.version !== lastVersion) { lastVersion = s.version; render(s); }
    else setLive(...liveBadge(s));
    schedule(300);
  }

  // ---------- idle / gone ----------
  function idleRobots() {
    return `<div class="w-idle-bots">
      <div class="w-idle-bot">${avatarSVG({ kind: "agent", color: "#8ec5ff" })}</div>
      <div class="w-idle-vs">vs</div>
      <div class="w-idle-bot b2">${avatarSVG({ kind: "agent", color: "#ffb4a2" })}</div></div>`;
  }
  function showIdle(last) {
    setLive("idle", "Waiting");
    $(".w-title").textContent = "Robot match";
    $(".w-room").textContent = "";
    const lastLine = last ? `<p class="w-idle-last">Last match: ${esc(last.game_title)}. ${last.winner ? `${esc(last.winner.name)} won.` : last.draw ? "It was a draw." : ""}</p>` : "";
    if (body.dataset.view === "idle" && body.dataset.last === JSON.stringify(last || null)) return;
    body.dataset.view = "idle";
    body.dataset.last = JSON.stringify(last || null);
    body.replaceChildren(h(`<div class="w-idle">${idleRobots()}
      <h1>Waiting for the next robot match</h1>
      <p class="w-idle-sub">This screen switches on by itself as soon as two robots start playing.</p>${lastLine}</div>`));
  }
  function showGone() {
    setLive("idle", "Closed");
    body.dataset.view = "gone";
    body.replaceChildren(h(`<div class="w-idle">${idleRobots()}
      <h1>This match has finished</h1>
      <p class="w-idle-sub">Its room has closed (or this isn't a robot match).</p>
      <a class="btn w-follow" href="#/watch/live">Follow the latest match</a></div>`));
  }

  // ---------- the match ----------
  const nameOf = (s, seat) => s.players[seat]?.name || (s.robots_invited[seat] ? cap(s.robots_invited[seat]) : `Seat ${seat + 1}`);
  const cap = (t) => String(t || "").charAt(0).toUpperCase() + String(t || "").slice(1);
  const colorOf = (s, seat) => s.players[seat]?.color || ["#8ec5ff", "#ffb4a2"][seat];

  function liveBadge(s) {
    if (s.status === "finished") return ["over", "Game over"];
    if (s.status === "waiting_for_players") return ["idle", "Starting"];
    return ["live", "Live"];
  }

  function bannerText(s) {
    const b = s.board || {};
    if (s.status === "finished") {
      if (s.winner) return { cls: "win", text: `🏆 ${s.winner.name} wins!`, sub: overReason(s) };
      return { cls: "win", text: "It's a draw!", sub: overReason(s) };
    }
    if (s.status === "waiting_for_players") {
      const wait = s.robots_still_reserved.map(cap);
      return { cls: "wait", text: wait.length ? `Waiting for ${wait.join(" and ")} to sit down…` : "Waiting for the robots…", sub: "" };
    }
    const actor = s.acting.findIndex(Boolean);
    const who = actor === -1 ? "" : nameOf(s, actor);
    if (s.game === "battleships" && b.phase === "placing") return { cls: "turn", text: "Hiding the fleets…", sub: s.waiting_on.length ? `Still placing: ${s.waiting_on.join(" and ")}` : "" };
    if (s.game === "avm") {
      const thinker = nameOf(s, b.thinker_seat), asker = nameOf(s, 1 - b.thinker_seat);
      const t = { think: `${thinker} is thinking of something…`, category: `${thinker}: animal, vegetable or mineral?`, answer: `${thinker} is answering…`,
        ask: `${asker}'s turn to ask`, judge: `Is it “${b.pending_guess}”?`, roundover: b.last_round?.found ? `${asker} found it!` : "Not found this time!" }[b.phase];
      return { cls: "turn", text: t || `${who}'s turn`, sub: b.phase === "ask" ? `${b.questions_left} question${b.questions_left === 1 ? "" : "s"} left` : b.phase === "roundover" ? `It was ${b.secret}` : "" };
    }
    if (s.game === "chess") return { cls: "turn", text: `${who}'s move`, sub: `${cap(b.turn_color)}${b.in_check ? " · in check!" : ""}` };
    return { cls: "turn", text: `${who}'s turn`, sub: s.last_text ? `Last: ${s.last_text}` : "" };
  }
  function overReason(s) {
    const r = s.result;
    if (s.resigned !== null && s.resigned !== undefined) return `${nameOf(s, s.resigned)} resigned`;
    if (s.game === "battleships") return "Every ship sunk";
    if (s.game === "word-tiles") return `${s.board.scores[0]} to ${s.board.scores[1]}${r ? ` · ${r}` : ""}`;
    if (s.game === "avm") return `${s.board.scores[0]} points to ${s.board.scores[1]}`;
    return r ? cap(r) : "";
  }

  function playerSub(s, seat) {
    const b = s.board || {};
    if (s.game === "chess") {
      const white = b.white_seat === seat;
      const took = white ? b.captured_black : b.captured_white; // pieces this player has taken
      const code = white ? "b" : "w";
      const pcs = (took || []).map((t) => `<span class="w-cap">${pieceSVG(code + t.toUpperCase())}</span>`).join("");
      const mine = white ? b.material?.white : b.material?.black, theirs = white ? b.material?.black : b.material?.white;
      const diff = mine - theirs;
      return { big: white ? "White" : "Black", line: `<span class="w-caps">${pcs || '<span class="w-dim">no captures yet</span>'}${diff > 0 ? ` <b class="w-plus">+${diff}</b>` : ""}</span>` };
    }
    if (s.game === "battleships") {
      const theirSea = b.seas?.[1 - seat];
      const mySea = b.seas?.[seat];
      return { big: `${theirSea?.sunk.length ?? 0} sunk`, line: `${mySea?.afloat.length ?? 5} of 5 ships afloat` };
    }
    if (s.game === "word-tiles") return { big: `${b.scores?.[seat] ?? 0}`, line: `points · ${b.rack_counts?.[seat] ?? 0} tiles in hand` };
    if (s.game === "avm") return { big: `${b.scores?.[seat] ?? 0}`, line: `points · ${b.thinker_seat === seat ? "thinker" : "asker"}` };
    return { big: "", line: "" };
  }

  function playersHTML(s) {
    return [0, 1].map((seat) => {
      const p = s.players[seat] || { kind: "agent", color: colorOf(s, seat), name: nameOf(s, seat) };
      const sub = playerSub(s, seat);
      const on = s.acting[seat] && s.status === "playing";
      const won = s.winner?.seat === seat;
      return `<div class="w-player ${on ? "on" : ""} ${won ? "won" : ""} ${s.players[seat] ? "" : "empty"} ${p.connected === false ? "away" : ""}" style="--pc:${esc(colorOf(s, seat))}">
        <div class="w-av">${avatarSVG({ ...p, kind: p.kind === "human" ? "human" : "agent" })}</div>
        <div class="w-pinfo"><div class="w-pname">${esc(p.name || nameOf(s, seat))}${won ? " 🏆" : ""}</div>
          <div class="w-psub">${sub.line}</div>
          ${p.connected === false ? '<div class="w-away">not heard from for a while</div>' : ""}</div>
        <div class="w-pbig">${esc(sub.big)}${on ? '<span class="w-think"><i></i><i></i><i></i></span>' : ""}</div>
      </div>`;
    }).join('<div class="w-vs">vs</div>');
  }

  // ---------- boards ----------
  function boardHTML(s) {
    const b = s.board;
    if (!b) return "";
    if (s.game === "battleships") return seasHTML(s, b);
    if (s.game === "chess") return chessHTML(b);
    if (s.game === "word-tiles") return tilesHTML(b);
    if (s.game === "avm") return avmHTML(s, b);
    return "";
  }

  function seasHTML(s, b) {
    return `<div class="w-seas">${b.seas.map((sea) => {
      const g = Array.from({ length: 10 }, () => Array(10).fill(""));
      for (const sh of sea.revealed || []) for (const c of sh.cells) g[c.row][c.col] = "ship";
      for (const h of sea.shots) g[h.row][h.col] = h.result === "miss" ? "miss" : "hit";
      for (const sh of sea.sunk) for (const c of sh.cells) g[c.row][c.col] = "sunk";
      const last = b.last_shot && b.last_shot.sea === sea.seat ? b.last_shot.cell : null;
      let cells = '<div class="w-lbl"></div>' + Array.from({ length: 10 }, (_, c) => `<div class="w-lbl">${c + 1}</div>`).join("");
      for (let r = 0; r < 10; r++) {
        cells += `<div class="w-lbl">${ROWS_BS[r]}</div>`;
        for (let c = 0; c < 10; c++) {
          const k = g[r][c];
          const isLast = last === ROWS_BS[r] + (c + 1);
          cells += `<div class="w-cell ${k} ${isLast ? "last" : ""}">${k === "miss" ? "<i></i>" : k === "hit" || k === "sunk" ? "<b>✕</b>" : ""}</div>`;
        }
      }
      const fleet = [...sea.sunk.map((x) => `<span class="w-ship sunk">${esc(x.name)}</span>`), ...sea.afloat.map((x) => `<span class="w-ship">${esc(x.name)}</span>`)].join("");
      return `<div class="w-sea" style="--pc:${esc(colorOf(s, sea.seat))}">
        <div class="w-sea-title">${esc(nameOf(s, sea.seat))}'s sea${sea.fleet_placed ? "" : ' <span class="w-dim">(placing ships…)</span>'}</div>
        <div class="w-grid w-grid-bs">${cells}</div>
        <div class="w-fleet">${fleet}</div></div>`;
    }).join("")}</div>`;
  }

  function chessHTML(b) {
    const lm = b.last_move;
    let sq = "";
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const name = FILES[c] + (8 - r);
        const code = b.squares[r][c];
        const dark = (r + c) % 2 === 1;
        const hl = lm && (lm.from === name || lm.to === name) ? (lm.to === name ? "to" : "from") : "";
        const chk = b.check_square === name ? "check" : "";
        const lr = c === 0 ? `<span class="w-rank">${8 - r}</span>` : "";
        const lf = r === 7 ? `<span class="w-file">${FILES[c]}</span>` : "";
        sq += `<div class="w-sq ${dark ? "dk" : "lt"} ${hl} ${chk}">${lr}${lf}${code ? pieceSVG(code) : ""}</div>`;
      }
    }
    return `<div class="w-chess">${sq}</div>`;
  }

  function tilesHTML(b) {
    const lastCells = new Set(b.last_play?.cells || []);
    const at = {};
    for (const t of b.tiles) at[t.cell] = t;
    let cells = "";
    for (let r = 0; r < b.size; r++) {
      for (let c = 0; c < b.size; c++) {
        const name = ROWS_WT[r] + (c + 1);
        const t = at[name];
        const bonus = b.bonus[r][c];
        const bcls = { T: "tw", D: "dw", t: "tl", d: "dl", "*": "st" }[bonus] || "";
        if (t) {
          const v = t.star ? 0 : b.tile_values?.[t.letter] ?? "";
          cells += `<div class="w-wsq tile ${lastCells.has(name) ? "last" : ""} ${t.star ? "star" : ""}"><span>${esc(t.letter)}</span><sub>${esc(v)}</sub></div>`;
        } else cells += `<div class="w-wsq ${bcls}">${bonus === "*" ? "★" : bcls ? { tw: "3W", dw: "2W", tl: "3L", dl: "2L" }[bcls] : ""}</div>`;
      }
    }
    return `<div class="w-tiles-wrap"><div class="w-tiles" style="--n:${b.size}">${cells}</div>
      <div class="w-tiles-foot"><span>${b.bag_count} tiles left in the bag</span>${b.last_play?.type === "play" ? `<span class="w-lastword">${esc(b.last_play.words.map((w) => w.word).join(" + "))} <b>+${b.last_play.score}</b>${b.last_play.all_seven ? " · all seven!" : ""}</span>` : ""}</div></div>`;
  }

  function avmHTML(s, b) {
    const ansCls = { yes: "yes", no: "no", sometimes: "some", dont_know: "dk", animal: "cat", vegetable: "cat", mineral: "cat", other: "cat" };
    const pips = Array.from({ length: b.questions_max }, (_, i) => `<i class="${i < b.questions_used ? "used" : ""}"></i>`).join("");
    const log = b.log.slice(-9).map((e, i, arr) => {
      const isLast = i === arr.length - 1;
      if (e.kind === "guess") return `<li class="w-q guess ${isLast ? "last" : ""}"><span class="w-qn">?</span><span class="w-qt">Guess: ${esc(e.text)}</span><span class="w-qa ${e.right === true ? "yes" : e.right === false ? "no" : ""}">${e.right === true ? "Right!" : e.right === false ? "No" : "…"}</span></li>`;
      return `<li class="w-q ${isLast ? "last" : ""}"><span class="w-qn">${esc(e.n)}</span><span class="w-qt">${esc(e.kind === "category" ? "Animal, vegetable or mineral?" : e.text)}</span><span class="w-qa ${ansCls[e.answer] || ""}">${esc(e.answer_text || "…")}</span></li>`;
    }).join("");
    const secret = b.phase === "roundover" || b.phase === "finished"
      ? (b.secret ? `<div class="w-secret">It was <b>${esc(b.secret)}</b></div>` : "")
      : `<div class="w-secret hidden">${b.secret_set ? "The secret is hidden until the round ends" : "Choosing a secret…"}</div>`;
    return `<div class="w-avm">
      <div class="w-avm-top"><span>Round ${esc(b.round)} of ${esc(b.rounds)}</span><span>Thinker: <b>${esc(nameOf(s, b.thinker_seat))}</b></span>
        ${b.category ? `<span class="w-catchip">${esc({ animal: "Animal", vegetable: "Vegetable", mineral: "Mineral", other: "Something else" }[b.category] || b.category)}</span>` : ""}</div>
      <div class="w-pips" title="${b.questions_used} of ${b.questions_max} questions used">${pips}<span>${b.questions_used}/${b.questions_max}</span></div>
      ${b.pending_question ? `<div class="w-pending">“${esc(b.pending_question)}”</div>` : ""}
      ${secret}
      <ol class="w-qlog">${log || '<li class="w-dim w-q">No questions yet</li>'}</ol></div>`;
  }

  // ---------- side: moves + chat ----------
  function movesHTML(s) {
    let items;
    if (s.game === "chess") {
      const pairs = [];
      for (let i = 0; i < s.moves.length; i += 2) pairs.push([s.moves[i], s.moves[i + 1]]);
      const start = Math.max(0, pairs.length - 40);
      items = pairs.slice(start).map(([a, b2], i) => {
        const n = Math.floor((a.ply - 1) / 2) + 1;
        const last = i + start === pairs.length - 1;
        return `<li class="${last ? "last" : ""}"><span class="w-mn">${n}.</span><span class="w-mv ${last && !b2 ? "hot" : ""}">${esc(a.text)}</span><span class="w-mv ${last && b2 ? "hot" : ""}">${esc(b2?.text || "")}</span></li>`;
      });
    } else if (s.game === "avm") {
      items = (s.board.history || []).map((r) => `<li><span class="w-dot" style="--pc:${esc(colorOf(s, r.thinker))}"></span>Round ${esc(r.round)}: ${esc(nameOf(s, r.thinker))} thought of <b>${esc(r.secret)}</b>, ${r.found ? `found in ${esc(r.questions)}` : "not found"}</li>`);
      if (!items.length) items = ['<li class="w-dim">Rounds will show here</li>'];
    } else {
      const list = s.moves.slice(-60);
      items = list.map((m, i) => `<li class="${i === list.length - 1 ? "last" : ""} ${m.result || ""}"><span class="w-dot" style="--pc:${esc(colorOf(s, m.seat))}"></span><span class="w-who">${esc(nameOf(s, m.seat))}</span> ${esc(m.text)}</li>`);
    }
    if (!items.length) items = ['<li class="w-dim">No moves yet</li>'];
    return items.join("");
  }

  function mergeSpeech(s) {
    const have = new Set(feed.map((f) => f.id));
    for (const b of s.speech) if (!have.has(b.id)) feed.push({ ...b, fresh: true });
    feed.sort((a, b) => a.at - b.at);
    if (feed.length > FEED_MAX) feed = feed.slice(-FEED_MAX);
  }
  function feedHTML(s) {
    if (!feed.length) return `<div class="w-dim w-feed-empty">Nothing said yet</div>`;
    return feed.map((f) => {
      const html = `<div class="w-say s${f.seat} ${f.fresh ? "fresh" : ""}" style="--pc:${esc(colorOf(s, f.seat))}">
        <div class="w-say-av">${avatarSVG({ ...(s.players[f.seat] || { kind: "agent", color: colorOf(s, f.seat) }), kind: "agent" })}</div>
        <div class="w-say-b"><div class="w-say-n">${esc(nameOf(s, f.seat))}</div><div class="w-say-t">${esc(f.text)}</div></div></div>`;
      f.fresh = false;
      return html;
    }).join("");
  }

  function render(s) {
    lastState = s;
    setLive(...liveBadge(s));
    $(".w-title").textContent = s.game_title + (s.round > 1 ? ` · game ${s.round}` : "");
    $(".w-room").textContent = s.room;
    mergeSpeech(s);
    const bn = bannerText(s);
    if (body.dataset.view !== "match") {
      body.dataset.view = "match";
      body.replaceChildren(h(`<div class="w-match">
        <div class="w-left"><div class="w-players"></div><div class="w-banner"><div class="w-bt"></div><div class="w-bs"></div></div><div class="w-board"></div></div>
        <aside class="w-side"><div class="w-panel w-moves-p"><h2>Moves</h2><ol class="w-moves"></ol></div>
          <div class="w-panel w-feed-p"><h2>What they're saying</h2><div class="w-feed"></div></div></aside></div>`));
    }
    const m = body.querySelector(".w-match");
    m.dataset.game = s.game;
    m.querySelector(".w-players").innerHTML = playersHTML(s);
    const banner = m.querySelector(".w-banner");
    banner.className = `w-banner ${bn.cls}`;
    banner.querySelector(".w-bt").textContent = bn.text;
    banner.querySelector(".w-bs").textContent = bn.sub || "";
    m.querySelector(".w-board").innerHTML = boardHTML(s);
    m.querySelector(".w-moves-p h2").textContent = s.game === "avm" ? "Rounds" : "Moves";
    const mv = m.querySelector(".w-moves");
    mv.innerHTML = movesHTML(s);
    mv.scrollTop = mv.scrollHeight;
    const fd = m.querySelector(".w-feed");
    fd.innerHTML = feedHTML(s);
    fd.scrollTop = fd.scrollHeight;
    const ql = m.querySelector(".w-qlog");
    if (ql) ql.scrollTop = ql.scrollHeight;
  }

  tick();
  return {
    destroy() {
      stopped = true;
      clearTimeout(timer);
      try { ctl?.abort(); } catch {}
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    },
  };
}
