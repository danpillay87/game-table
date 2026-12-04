// The table around every game: friend card, speech bubble, turn banner, board overlays,
// the room-code chip in the header, and confetti. Each game UI fills in .side-main and .board-wrap.
import { avatarSVG } from "./avatar.js";
import { sfx } from "./sound.js";
import { API } from "./config.js";
import { savedToken, Live, fetchJSON } from "./net.js";
import { shell, goLobby, beacon, beaconViewport, friendly, showError, busy } from "./shell.js";

// Pebble fallback: if nobody has sat in the empty seat after this long, offer to play Pebble instead.
// Tests can shorten it from the page address (?pebble_after_ms=...).
export const PEBBLE_AFTER_MS = (() => {
  try { const v = Number(new URLSearchParams(location.search).get("pebble_after_ms")); if (v >= 200 && v <= 600000) return v; } catch {}
  return 60000;
})();
const NO_PEBBLE = new Set(["avm"]); // games Pebble can't play

let activeTable = null;
export function createTable({ app, topMid, h, esc, seat, gameClass = "" }) {
  const root = h(`<section class="room ${gameClass}">
    <aside class="side">
      <div class="friend card"><div class="avatar"></div><div class="who"><div class="name"></div><div class="status"><span class="dot"></span><span class="st"></span></div></div></div>
      <div class="bubble hidden" aria-live="polite"></div>
      <div class="invite card hidden">
        <div class="invite-title">Invite a robot friend</div>
        <div class="invite-btns"><button class="btn invite-btn" data-robot="reachy">🤖 <span class="inv">Invite </span>Reachy</button><button class="btn invite-btn" data-robot="coglet">🤖 <span class="inv">Invite </span>Coglet</button></div>
        <div class="invite-msg" aria-live="polite"></div>
      </div>
      <div class="side-main"></div>
    </aside>
    <div class="stage">
      <div class="banner" aria-live="polite"></div>
      <div class="board-wrap" style="position:relative"></div>
      <div class="stage-extra"></div>
    </div></section>`);
  app.replaceChildren(root);
  const $ = (s) => root.querySelector(s);
  // A panel that scrolls by itself shows a "More" pill while there's more below (class has-more).
  function watchMore(el) {
    if (!el) return;
    const upd = () => el.classList.toggle("has-more", getComputedStyle(el).overflowY !== "visible" && el.scrollHeight - el.clientHeight - el.scrollTop > 8);
    el.addEventListener("scroll", upd, { passive: true });
    new ResizeObserver(upd).observe(el);
    new MutationObserver(upd).observe(el, { childList: true, subtree: true, characterData: true });
    upd();
  }
  watchMore($(".side")); watchMore($(".stage-extra"));
  const shownSpeech = new Set();
  const api = {};
  activeTable = api;
  let currentRoom = null;
  let bubbleTimer = null, talkTimer = null, seenFirst = false, lastStatus = null;

  // Speech bubbles. Only agents (and the built-in practice friend) can make these, and the
  // text is always set with textContent so it can never become HTML.
  function showSpeech(st) {
    const opp = 1 - seat;
    // The agent took its bubble down (stop_talking, or a newer say replaced it and was cancelled).
    const latest = st.speech.filter((b) => b.seat === opp).at(-1);
    if (latest?.cancelled) {
      const el = $(".bubble");
      if (!el.classList.contains("quiet")) el.classList.add("hidden");
      $(".friend .avatar").classList.remove("talking");
    }
    const fresh = st.speech.filter((b) => b.seat === opp && !shownSpeech.has(b.id));
    st.speech.forEach((b) => shownSpeech.add(b.id));
    const first = !seenFirst;
    seenFirst = true;
    const b = fresh.filter((x) => !x.cancelled).at(-1);
    if (!b || (first && Date.now() - b.at > 20000)) return;
    const el = $(".bubble");
    el.classList.remove("hidden", "quiet");
    el.textContent = b.text;
    el.style.animation = "none"; void el.offsetWidth; el.style.animation = "";
    const av = $(".friend .avatar");
    av.classList.add("talking");
    clearTimeout(talkTimer);
    talkTimer = setTimeout(() => av.classList.remove("talking"), Math.min(400 + b.text.length * 45, 3500));
    sfx.pop();
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => el.classList.add("hidden"), 6000 + b.text.length * 60);
  }

  function renderChrome(st, { thinking = false } = {}) {
    const opp = st.players[1 - seat];
    const me = st.players[seat];
    lastState = st;
    topMid.innerHTML = `<span class="code-chip">Room <b>${esc(st.room)}</b>${opp ? `<span class="score">${esc(me.name)} ${me.score} · ${opp.score} ${esc(opp.name)}</span>` : ""}</span>`;
    currentRoom = st.room;
    // Show the invite buttons only while there is an empty seat for a robot to take
    // (never once both seats are taken, e.g. playing Pebble).
    $(".invite").classList.toggle("hidden", !!opp);
    const av = $(".friend .avatar");
    const key = opp ? `${opp.name}|${opp.color}|${opp.kind}` : "empty";
    if (av.dataset.key !== key) { av.innerHTML = avatarSVG(opp); av.dataset.key = key; }
    av.classList.toggle("empty", !opp);
    av.classList.toggle("thinking", !!opp && thinking);
    $(".friend .name").textContent = opp ? opp.name : "Waiting for a friend";
    $(".friend .dot").classList.toggle("on", !!opp?.connected);
    $(".friend .st").textContent = !opp ? `Room code ${st.room}` : opp.kind === "bot" ? "Practice friend" : opp.connected ? "At the table" : "Away";
    const bubble = $(".bubble");
    if (!opp && bubble.classList.contains("hidden")) {
      bubble.classList.remove("hidden");
      bubble.classList.add("quiet");
      bubble.textContent = `Tell your robot friend: “Join room ${st.room.replace("-", " ")}”`;
    } else if (opp && bubble.classList.contains("quiet")) bubble.classList.add("hidden");
    showSpeech(st);
    pebbleCheck(st);
  }

  // ---------- "Play with Pebble instead?" ----------
  let pebbleTimer = null, pebbleCard = null;
  function hidePebble() { pebbleCard?.remove(); pebbleCard = null; }
  function pebbleCheck(st) {
    const waiting = !st.players[1 - seat] && st.status !== "finished" && !NO_PEBBLE.has(st.game);
    if (!waiting) { clearTimeout(pebbleTimer); pebbleTimer = null; hidePebble(); return; }
    if (!pebbleTimer && !pebbleCard) pebbleTimer = setTimeout(showPebble, PEBBLE_AFTER_MS);
  }
  function showPebble() {
    pebbleTimer = null;
    if (pebbleCard || !lastState || lastState.players[1 - seat]) return;
    pebbleCard = h(`<div class="pebble-offer card" role="dialog" aria-labelledby="pebble-offer-t">
      <div class="po-face" aria-hidden="true">🪨</div>
      <div class="po-text"><h2 id="pebble-offer-t">No friend yet?</h2><p>Pebble would love to play with you!</p></div>
      <div class="po-btns"><button class="btn lilac po-yes" data-a="pebble-yes">Play with Pebble instead?</button>
      <button class="btn soft po-wait" data-a="pebble-wait">Keep waiting</button></div></div>`);
    pebbleCard.querySelector('[data-a="pebble-yes"]').onclick = () => {
      sfx.tap();
      busy(pebbleCard.querySelector('[data-a="pebble-yes"]'), "Asking Pebble…");
      if (!live?.send({ type: "add_pebble" })) { hidePebble(); showError("network", { retry: showPebble }); return; }
      // Pebble sits down within a second; if nothing comes back, say so and offer again.
      clearTimeout(pebbleTimer);
      pebbleTimer = setTimeout(() => { pebbleTimer = null; if (pebbleCard && !lastState?.players[1 - seat]) { hidePebble(); showError("timeout", { retry: showPebble }); } }, 10000);
    };
    pebbleCard.querySelector('[data-a="pebble-wait"]').onclick = () => {
      sfx.tap();
      hidePebble();
      pebbleTimer = setTimeout(showPebble, PEBBLE_AFTER_MS); // ask again later if still nobody
    };
    root.append(pebbleCard);
    sfx.pop?.();
  }

  // Tapping the bubble hushes the friend: the bubble goes, and the agent hears about it.
  $(".bubble").addEventListener("click", () => {
    const el = $(".bubble");
    if (el.classList.contains("quiet") || el.classList.contains("hidden")) return;
    el.classList.add("hidden");
    $(".friend .avatar").classList.remove("talking");
    api.onHush?.();
  });

  // Invite buttons: ask the backend to tell a robot about this room.
  const inviteMsg = $(".invite-msg");
  root.querySelectorAll(".invite-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!currentRoom) return;
      const robot = btn.dataset.robot;
      const name = robot === "reachy" ? "Reachy" : "Coglet";
      sfx.tap();
      const done = busy(btn, `Asking ${name}…`);
      inviteMsg.classList.remove("bad");
      inviteMsg.textContent = `Asking ${name}…`;
      const again = () => btn.click();
      try {
        const j = await fetchJSON(API + "/api/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "invite_robot", arguments: { room: currentRoom, robot, seat_token: savedToken(currentRoom) } }) });
        if (j && j.ok) inviteMsg.textContent = `${name} has been invited. Say hi!`;
        else {
          // The server answered but said no: plain words and a next step, never silence.
          const why = String((j && j.error) || "");
          const msg = /full/i.test(why) ? "That room is full - make a new one?"
            : /seat_token|seat token|person sitting/i.test(why) ? `${name} can't be invited from here - go back and make a new room?`
            : friendly(why || "timeout");
          inviteMsg.classList.add("bad");
          inviteMsg.textContent = msg;
          showError(msg, /busy|full|seat/i.test(msg) ? {} : { retry: again });
        }
      } catch (e) {
        inviteMsg.classList.add("bad");
        inviteMsg.textContent = friendly(e.message === "timeout" ? e : "network");
        showError(inviteMsg.textContent, { retry: again });
      }
      setTimeout(done, 800);
    });
  });

  function banner(text, go = false, thinking = false) {
    const b = $(".banner");
    b.classList.toggle("go", go);
    b.innerHTML = esc(text) + (thinking ? ' <span class="dots"><i></i><i></i><i></i></span>' : "");
  }

  function overlay(html, cls = "") {
    $(".board-wrap .overlay")?.remove();
    if (!html) return null;
    const o = h(`<div class="overlay ${cls}">${html}</div>`);
    $(".board-wrap").append(o);
    return o;
  }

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

  // Shared waiting card: shown until a second player sits down.
  function waitingCard(st, title = "Ready to play!") {
    return `<div class="card"><h2>${esc(title)}</h2><p>Tell your robot friend to join this room:</p><div class="big-code">${esc(st.room)}</div><p>Or say: “Join room ${esc(st.room.replace("-", " "))}”</p></div>`;
  }

  // Shared finish card. Returns true while the game is finished (so the caller can stop).
  function finish(st, { onAgain, wonText, lostText, drawText }) {
    const over = st.status === "finished";
    const prevStatus = lastStatus;
    lastStatus = st.status;
    if (!over) { $(".overlay.finish-o")?.remove(); return false; }
    const opp = st.players[1 - seat];
    const oppName = opp?.name || "your friend";
    const draw = !st.winner;
    const won = st.winner?.seat === seat;
    banner(draw ? "It's a draw!" : won ? "You won! 🎉" : `${oppName} won this time`, won);
    if (!$(".overlay.finish-o")) {
      const o = overlay(`<div class="card finish"><h2>${draw ? "It's a draw!" : won ? "You won! 🎉" : "Good game!"}</h2>
        <p>${esc(draw ? drawText : won ? wonText : lostText)}</p>
        <button class="btn" data-a="again">Play again</button><button class="btn soft" data-a="home">Home</button>
        <button class="link-btn" data-a="look">Look at the board</button></div>
        <button class="btn soft small peek-btn" data-a="show">Show result</button>`, "finish-o");
      o.querySelector('[data-a="again"]').onclick = () => { sfx.tap(); onAgain(); };
      o.querySelector('[data-a="home"]').onclick = () => { sfx.tap(); goLobby(); };
      o.querySelector('[data-a="look"]').onclick = () => o.classList.add("peek");
      o.querySelector('[data-a="show"]').onclick = () => o.classList.remove("peek");
      // Celebrate only when the game ends while we're watching, not when reopening a finished room.
      if (prevStatus && prevStatus !== "finished") { draw ? sfx.place() : won ? (sfx.win(), confetti()) : sfx.lose(); }
    }
    return true;
  }

  // ---------- the live connection, shared by every game ----------
  // Games call table.connect() instead of new Live(): the table shows "Reconnecting…", the
  // "Couldn't reconnect" card (Try again / Back to lobby), and takes the child back to the lobby
  // with a friendly message when the room has closed.
  let live = null, lastState = null, connCard = null;
  function connLost(show) {
    if (!show) { connCard?.remove(); connCard = null; return; }
    if (connCard) { connCard.classList.remove("trying"); return; }
    connCard = h(`<div class="conn-lost" role="alertdialog" aria-modal="true" aria-labelledby="conn-lost-title"><div class="card">
      <svg class="boot-mark sad" viewBox="0 0 64 64" aria-hidden="true"><use href="#table-mark"/></svg>
      <h2 id="conn-lost-title">Couldn't reconnect</h2>
      <p>We lost the game table. Check the internet, then try again.</p>
      <p class="trying-msg" aria-live="polite">Trying again…</p>
      <div class="conn-btns"><button class="btn" data-a="retry">Try again</button><button class="btn soft" data-a="lobby">Back to lobby</button></div></div></div>`);
    connCard.querySelector('[data-a="retry"]').onclick = () => { sfx.tap(); connCard.classList.add("trying"); live?.retryNow(); };
    connCard.querySelector('[data-a="lobby"]').onclick = () => { sfx.tap(); goLobby(); };
    document.body.append(connCard);
    connCard.querySelector('[data-a="retry"]').focus();
  }
  function connect(code, token, { onState, onError, timing } = {}) {
    beaconViewport();
    let wasOnline = false, down = false;
    live = new Live(code, token, {
      timing,
      onState: (st) => { lastState = st; connLost(false); onState(st); },
      // Every refusal from the table, in plain words, and logged into the game history.
      onError: (m) => { const f = friendly(m); beacon("shown_error", f); onError?.(f); },
      onStatus: (s) => {
        root.dataset.conn = s;
        // History beacons: one "reconnect" per outage, and "gaveup" if it never came back.
        if (s === "online") { if (down) beacon("reconnect"); wasOnline = true; down = false; }
        else if (s === "offline" && wasOnline) down = true;
        else if (s === "gaveup") beacon("gaveup");
        if (s === "online") connLost(false);
        else if (s === "offline") { if (!connCard) banner("Can't reach the game - check Wi-Fi, trying again...", false, true); }
        else if (s === "gaveup") connLost(true);
        else if (s === "expired") { connLost(false); goLobby("That room has closed, so the game is over. Pick a game to play again!"); }
      },
    });
    api.onHush ??= () => live.send({ type: "hush" });
    api.live = live;
    return live;
  }
  // Leaving mid-game asks first; leaving a waiting room or a finished game doesn't.
  shell.leaveGuard = () => !!lastState && lastState.status === "playing" && !!lastState.players?.[1 - seat];

  return Object.assign(api, {
    root, $, renderChrome, banner, overlay, confetti, waitingCard, finish, connect,
    destroy() {
      clearTimeout(bubbleTimer); clearTimeout(talkTimer); clearTimeout(pebbleTimer); hidePebble(); topMid.innerHTML = "";
      live?.close(); connLost(false);
      if (shell.leaveGuard && api === activeTable) shell.leaveGuard = null;
    },
  });
}
