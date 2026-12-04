// Big-screen spectator page (#/watch/live, #/watch/<room>) in a real browser, for every robot game
// (Battleships, Chess, Word Tiles, Animal Vegetable or Mineral) at 1920x1080 (TV), 1280x800 (laptop /
// tablet landscape) and 800x1280 (tablet portrait), mid-game and finished. LOCAL ONLY:
//   worker:  npx wrangler dev --port 8806 --ip 127.0.0.1 --var TEST_MODE:1 --var ENFORCE_ROBOT_KEY:off \
//              --var ADMIN_KEY:<16+ chars> --var WATCH_IDLE_MS:5000
//   site:    PORT=5188 node scripts/serve.mjs
//   run:     SITE=http://127.0.0.1:5188/ API=http://127.0.0.1:8806 ADMIN_KEY=<same> IDLE_MS=5000 node tests/e2e-watch-layout.mjs
// Fails if, at any size: the page scrolls sideways; in landscape it needs any scrolling (the board,
// banner, players, move list and chat must all be on screen); the board is small for the screen; the
// turn banner or speech text is too small to read across a room; any control is under 48 px; there is
// no Back button top-left; the live badge is missing. Also: /watch/live shows "waiting" when idle and
// switches on by itself when a match starts; a closed room offers "Follow the latest match"; with the
// server unreachable it shows a small "Reconnecting…" pill (never a dead end) and after 2 minutes a
// "Try now" button, and keeps trying. Screenshots: docs/screenshots/watch/ (or SHOTS=dir).
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { log, assert, end } from "./lib.mjs";

const SITE = (process.env.SITE || "http://127.0.0.1:5188/").replace(/\/?$/, "/");
const API = (process.env.API || "http://127.0.0.1:8806").replace(/\/$/, "");
const KEY = process.env.ADMIN_KEY || "";
const IDLE_MS = Number(process.env.IDLE_MS || 0);
const SHOTS = process.env.SHOTS || "docs/screenshots/watch";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const GAMES = (process.env.GAMES || "battleships,chess,word-tiles,avm").split(",");
mkdirSync(SHOTS, { recursive: true });
const VIEWPORTS = [
  { label: "tv-1920x1080", width: 1920, height: 1080 },
  { label: "landscape-1280x800", width: 1280, height: 800 },
  { label: "portrait-800x1280", width: 800, height: 1280 },
];
const BOARD = { battleships: ".w-seas", chess: ".w-chess", "word-tiles": ".w-tiles", avm: ".w-avm" };
const problems = [];
const fail = (m) => { problems.push(m); console.log("  FAIL", m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipn = 0;
const hdr = () => ({ "Content-Type": "application/json", "X-Test-Ip": `wl${process.pid}-${++ipn % 7}` });

async function call(name, args) {
  const r = await fetch(`${API}/api/call`, { method: "POST", headers: hdr(), body: JSON.stringify({ name, arguments: args }) });
  return r.json();
}
async function startMatch(game) {
  const r = await fetch(`${API}/api/admin/robot-match`, {
    method: "POST", headers: { ...hdr(), Authorization: `Bearer ${KEY}`, "X-Test-Ip": `adm${Math.random().toString(36).slice(2, 9)}` },
    body: JSON.stringify({ game, robots: ["reachy", "coglet"] }),
  }).then((x) => x.json());
  assert(r.ok, "start match: " + JSON.stringify(r));
  const a = await call("join_room", { code: r.room, name: "Reachy" });
  const b = await call("join_room", { code: r.room, name: "Coglet" });
  assert(a.ok && b.ok, "robots sit");
  return { room: r.room, by: { [a.seat]: a.token, [b.seat]: b.token } };
}
const move = async (m, seat, mv) => { const r = await call("make_move", { code: m.room, token: m.by[seat], move: mv }); assert(r.ok, `move ${JSON.stringify(mv)}: ${r.error}`); return r; };
const say = (m, seat, text) => call("say", { code: m.room, token: m.by[seat], text });
const state = async (m, seat) => (await call("get_state", { code: m.room, token: m.by[seat] })).state;

// Play each game to an interesting mid-point, with some chat.
const SETUP = {
  async battleships(m) {
    await move(m, 0, "random"); await move(m, 1, "random");
    for (let i = 0; i < 14; i++) {
      const seat = i % 2;
      const st = await state(m, seat);
      const pick = st.legal_moves[Math.floor(Math.random() * st.legal_moves.length)];
      await move(m, seat, pick);
      if (i === 5) await say(m, 0, "Splash! I'll find your ships soon, Coglet.");
      if (i === 8) await say(m, 1, "Ha, missed again! My fleet is very sneaky.");
    }
    await say(m, 0, "Ooh, this is getting exciting!");
  },
  async chess(m) {
    const seq = ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3", "Nf6", "d4", "exd4", "cxd4", "Bb4+"];
    for (let i = 0; i < seq.length; i++) {
      await move(m, i % 2, seq[i]);
      if (i === 3) await say(m, 1, "The Italian Game! A classic choice, Reachy.");
    }
    await say(m, 1, "Check! Your king needs a bodyguard.");
    await say(m, 0, "Hmm, I'll block with my bishop.");
  },
  async "word-tiles"(m) {
    const st = await state(m, 0);
    const mover = st.your_turn ? 0 : 1;
    const ideas = await call("word_helper", { code: m.room, token: m.by[mover], max: 20 });
    const word = (ideas.words || []).map((x) => x.word || x).find((x) => x.length >= 3 && x.length <= 5);
    if (word) await move(m, mover, `${word} at F${6 - Math.floor(word.length / 2)} across`);
    else await move(m, mover, "pass");
    await say(m, mover, word ? `${word}! Not bad for a first word.` : "I'll pass this time.");
    await move(m, 1 - mover, "pass");
    await say(m, 1 - mover, "My letters are terrible, I'm passing.");
  },
  async avm(m) {
    const st = await state(m, 0);
    const thinker = st.board.thinker_seat, asker = 1 - thinker;
    await move(m, thinker, { secret: "a hedgehog", category: "animal" });
    await say(m, thinker, "I've got one! It's an animal.");
    const qa = [["Is it bigger than a cat?", "no"], ["Does it live in water?", "no"], ["Is it a pet?", "sometimes"], ["Can it fly?", "no"]];
    for (const [q, a] of qa) { await move(m, asker, { ask: q }); await move(m, thinker, { answer: a }); }
    await say(m, asker, "Small, not a swimmer, sometimes a pet... a mouse?");
    await move(m, asker, { guess: "a mouse" });
  },
};

async function check(page, vp, game, phase) {
  const r = await page.evaluate((boardSel) => {
    const vis = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 && b.height > 0 ? { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom } : null; };
    const q = (s) => vis(document.querySelector(s));
    const small = [...document.querySelectorAll("button, a[href], input, select, summary")].map((e) => [e, vis(e)]).filter(([, b]) => b && b.h < 47.5).map(([e, b]) => `${e.className || e.tagName}:${Math.round(b.h)}`);
    const fs = (s) => { const e = document.querySelector(s); return e ? parseFloat(getComputedStyle(e).fontSize) : 0; };
    return {
      W: innerWidth, H: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
      watchOverflow: (() => { const w = document.querySelector(".watch"); return w ? w.scrollHeight - w.clientHeight : 0; })(),
      board: q(boardSel), banner: q(".w-banner"), players: q(".w-players"), feed: q(".w-feed-p"), moves: q(".w-moves-p"),
      back: q("#back-btn"), live: q(".w-live"), small, bannerFs: fs(".w-bt"), sayFs: fs(".w-say-t"), nameFs: fs(".w-pname"),
    };
  }, BOARD[game]);
  const tag = `${game}/${phase}/${vp.label}`;
  const land = vp.width > vp.height;
  if (r.sw > r.W + 1) fail(`${tag}: scrolls sideways (${r.sw} > ${r.W})`);
  if (land && (r.sh > r.H + 1 || r.watchOverflow > 1)) fail(`${tag}: needs scrolling in landscape (${r.sh}/${r.watchOverflow})`);
  for (const k of ["board", "banner", "players", "feed", "moves", "back", "live"]) {
    if (!r[k]) { fail(`${tag}: ${k} missing`); continue; }
    if (land && (r[k].b > r.H + 1 || r[k].y < -1 || r[k].r > r.W + 1)) fail(`${tag}: ${k} off screen`);
  }
  if (r.back && (r.back.x > 40 || r.back.y > 40 || r.back.h < 48 || r.back.w < 48)) fail(`${tag}: Back button not top-left / 48 px`);
  if (r.small.length) fail(`${tag}: controls under 48 px: ${r.small.join(", ")}`);
  const big = vp.width >= 1900;
  if (r.bannerFs < (big ? 40 : 26)) fail(`${tag}: turn banner text too small (${r.bannerFs}px)`);
  if (r.sayFs && r.sayFs < (big ? 22 : 15)) fail(`${tag}: speech text too small (${r.sayFs}px)`);
  if (r.nameFs < (big ? 26 : 18)) fail(`${tag}: robot names too small (${r.nameFs}px)`);
  if (r.board) {
    const minSide = Math.min(r.board.w, r.board.h);
    const want = game === "battleships" ? 0.3 : game === "avm" ? 0.25 : 0.45;
    if (minSide < want * Math.min(r.W, r.H)) fail(`${tag}: board too small (${Math.round(r.board.w)}x${Math.round(r.board.h)})`);
  }
  await page.screenshot({ path: `${SHOTS}/${game}-${phase}-${vp.label}.png` });
}

async function openWatch(page, target) {
  await page.goto(`${SITE}?api=${encodeURIComponent(API)}#/watch/${target}`);
}

async function main() {
  assert(/127\.0\.0\.1|localhost/.test(API), "e2e-watch-layout runs against a LOCAL worker only");
  assert(KEY.length >= 16, "set ADMIN_KEY (the local worker's test value)");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    for (const game of GAMES) {
      log(`-- ${game}`);
      const m = await startMatch(game);
      await SETUP[game](m);
      const pages = [];
      for (const vp of VIEWPORTS) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await ctx.newPage();
        await openWatch(page, m.room);
        await page.waitForSelector(`.w-match ${BOARD[game]}`, { timeout: 15000 });
        await sleep(700);
        await check(page, vp, game, "playing");
        pages.push({ page, ctx, vp });
      }
      // The game ends while the screens are open: they must show it by themselves (long-poll).
      await call("resign", { code: m.room, token: m.by[1] });
      for (const { page, ctx, vp } of pages) {
        try { await page.waitForSelector(".w-banner.win", { timeout: 25000 }); } catch { fail(`${game}/${vp.label}: the finish didn't reach an open screen`); }
        await sleep(500);
        await check(page, vp, game, "finished");
        await ctx.close();
      }
    }

    // ---- /watch/live: idle, then switches on by itself when a match starts
    if (IDLE_MS) {
      await sleep(IDLE_MS + 1000);
      const ctxs = [];
      for (const vp of VIEWPORTS) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await ctx.newPage();
        await openWatch(page, "live");
        try { await page.waitForSelector(".w-idle h1", { timeout: 15000 }); } catch { fail(`live/${vp.label}: no waiting screen`); }
        const txt = await page.textContent(".w-body");
        if (!/Waiting for the next robot match/.test(txt || "")) fail(`live/${vp.label}: waiting text missing`);
        await page.screenshot({ path: `${SHOTS}/live-idle-${vp.label}.png` });
        ctxs.push({ page, ctx, vp });
      }
      const m = await startMatch("chess");
      await move(m, 0, "d4");
      await say(m, 0, "Hello Coglet! Ready for a game?");
      for (const { page, ctx, vp } of ctxs) {
        try { await page.waitForSelector(".w-match .w-chess", { timeout: 20000 }); } catch { fail(`live/${vp.label}: didn't switch on to the new match`); }
        await sleep(400);
        if (vp.width === 1920) await page.screenshot({ path: `${SHOTS}/live-switched-on-${vp.label}.png` });
        await ctx.close();
      }
      await call("resign", { code: m.room, token: m.by[1] });
    } else log("(idle screen skipped: set IDLE_MS to the worker's WATCH_IDLE_MS)");

    // ---- a closed room: a way out, not a dead end
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await openWatch(page, "NONE-SUCH-11");
      await page.waitForSelector(".w-follow", { timeout: 15000 });
      const h = await page.evaluate(() => document.querySelector(".w-follow").getBoundingClientRect().height);
      if (h < 48) fail(`gone: Follow the latest match button only ${h}px`);
      await page.screenshot({ path: `${SHOTS}/room-closed-landscape-1280x800.png` });
      await ctx.close();
    }

    // ---- server unreachable: a quiet pill, then after 2 minutes "Try now"; it never stops trying
    {
      const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
      const page = await ctx.newPage();
      await page.clock.install();
      let hits = 0;
      await page.route("http://127.0.0.1:9/**", (route) => { hits++; route.abort(); });
      await page.goto(`${SITE}?api=${encodeURIComponent("http://127.0.0.1:9")}#/watch/live`);
      try { await page.waitForSelector(".w-conn:not([hidden])", { timeout: 15000 }); } catch {}
      const pill = await page.evaluate(() => { const c = document.querySelector(".w-conn"); return c && !c.hidden ? c.textContent : null; });
      if (!/Reconnecting/.test(pill || "")) fail(`unreachable: no Reconnecting pill (${pill})`);
      await page.screenshot({ path: `${SHOTS}/reconnecting-tv-1920x1080.png` });
      // Fake time jumps 2+ minutes; each retry's failed fetch then settles in real time.
      for (let i = 0; i < 14; i++) { await page.clock.runFor(10000); await sleep(150); }
      try { await page.waitForSelector(".w-try:not([hidden])", { timeout: 5000 }); } catch {}
      const loud = await page.evaluate(() => { const b = document.querySelector(".w-try"); const r = b && !b.hidden ? b.getBoundingClientRect() : null; return { text: document.querySelector(".w-conn")?.textContent, h: r?.height || 0 }; });
      if (!/Still trying/.test(loud.text || "") || loud.h < 48) fail(`unreachable: no "Still trying" + 48 px Try now after 2 min (${JSON.stringify(loud)})`);
      const before = hits;
      for (let i = 0; i < 6; i++) { await page.clock.runFor(10000); await sleep(150); }
      if (hits <= before) fail("unreachable: stopped retrying after 2 minutes");
      await page.screenshot({ path: `${SHOTS}/unreachable-tv-1920x1080.png` });
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  if (problems.length) { console.log(`\n${problems.length} layout problem(s)`); end(1); }
  else { log("SPECTATOR LAYOUT OK"); end(0); }
}

main().catch((e) => { console.error(e); end(1); });
