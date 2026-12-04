// Layout + shell check in a real browser, for EVERY game: the Back button, landscape and portrait
// layouts, 48 px touch targets, the "Leave this game?" check, and the shared reconnect behaviour.
//   node tests/e2e-layout.mjs                                   # local site + local worker (default)
//   SITE=https://danpillay87.github.io/game-table/ GAMES=battleships node tests/e2e-layout.mjs   # live
// Needs Chrome (or CHROME=path) and the playwright-core dev dependency. Screenshots go to
// docs/screenshots/layout/<game>-<state>-<viewport>.png (or SHOTS=dir).
//
// Fails if, at any of the five viewports, a game screen:
//   - has no Back button, or it isn't top-left, at least 48x48 and inside the screen;
//   - scrolls sideways;
//   - in landscape, needs scrolling to see the board, the turn banner and the Back button;
//   - has ANY interactive control (button, link, input, select, text-style link buttons...) shorter
//     than 48 px (board squares and rack tiles are pieces, not controls, and are exempt);
//   - in landscape, has a control cut off with nothing to scroll it into view, or one of the game's
//     main actions (PRIMARY below: Play, Swap, Pass, Give up, Finish game...) isn't fully on screen
//     without scrolling (a side panel may scroll for the extras, but never for these);
//   - for the finish card ("Play again", "Home", "Look at the board", then "Show result"):
//     is missing a button, has one under 48 px or off screen, or Play again doesn't restart;
//   - for the "New version ready" bar: doesn't appear when version.json changes, is too small,
//     or its button doesn't reload onto the new build id.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { log, assert, end } from "./lib.mjs";

const SITE = (process.env.SITE || "http://127.0.0.1:5178/").replace(/\/?$/, "/");
const LIVE = !/127\.0\.0\.1|localhost/.test(SITE);
const API = process.env.API || (LIVE ? "https://game-table.danpillay87.workers.dev" : "http://127.0.0.1:8799");
const SHOTS = process.env.SHOTS || "docs/screenshots/layout";
const GAMES = (process.env.GAMES || "battleships,chess,word-tiles,doodle,avm").split(",");
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
mkdirSync(SHOTS, { recursive: true });

export const VIEWPORTS = [
  { label: "tablet-portrait-800x1280", width: 800, height: 1280 },
  { label: "tablet-landscape-1280x800", width: 1280, height: 800 },
  { label: "chromebook-landscape-1024x600", width: 1024, height: 600 },
  { label: "phone-portrait-360x740", width: 360, height: 740 },
  { label: "phone-landscape-740x360", width: 740, height: 360 },
];
// The main thing to see in each game (it must fit on screen in landscape).
const BOARD = { battleships: ".board-wrap > .board", chess: ".cboard", "word-tiles": ".wboard", doodle: ".dpad", avm: ".avmcard" };

// Controls that must be on screen at rest in landscape (no scrolling needed to reach them).
const PRIMARY = {
  battleships: { placing: ['[data-a="ready"]', '[data-a="turn"]', '[data-a="shuffle"]'], playing: [] },
  chess: { playing: [".give-up"] },
  "word-tiles": { playing: ['[data-a="play"]', '[data-a="recall"]', '[data-a="shuffle"]', '[data-a="ideas"]:not([hidden]), [data-a="hint"]:not([hidden])', '[data-a="swap"]', '[data-a="pass"]', ".give-up"] },
  doodle: { playing: [".give-up", '[data-a="undo"]', '[data-a="clear"]', '[data-a="done"]'] },
  avm: { waiting: [".invite-btn"], playing: [".give-up"] },
};

const problems = [];
const fail = (msg) => { problems.push(msg); console.log("  FAIL", msg); };
// Any uncaught error in the page is a failure: a throw inside a render stops the game updating for the
// child ("it kept dying", 4 Dec 2026: Guess My Doodle threw on every update once a guess came in).
function watchErrors(page, label) {
  page.on("pageerror", (e) => fail(`${label}: uncaught page error: ${String(e.message || e).slice(0, 200)}`));
  return page;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measure(page, boardSel, must = [], primary = []) {
  return page.evaluate(([boardSel, must, primary]) => {
    const vis = (e) => { if (!e) return false; if (e.closest("details:not([open])") && e.tagName !== "SUMMARY" && !e.closest("summary")) return false; const cs = getComputedStyle(e); const b = e.getBoundingClientRect(); return cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 && b.height > 0; };
    const box = (e) => { if (!vis(e)) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
    const PIECE = ".cell, .sq, .wsq, .rtile, .rslot"; // board squares and rack tiles: pieces, not controls
    const controls = [...document.querySelectorAll('button, a[href], summary, input:not([type="hidden"]), select, textarea, [role="button"]')]
      .filter((e) => vis(e) && !e.matches(PIECE) && !e.closest(".overlay.peek .card, .sky, .confetti"));
    const nameOf = (e) => `${e.className.toString().trim().split(/\s+/).join(".") || e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute("aria-label") || e.placeholder || "").trim().slice(0, 24)}"`;
    const small = controls.filter((e) => e.getBoundingClientRect().height < 47.5)
      .map((e) => `${nameOf(e)} ${Math.round(e.getBoundingClientRect().height)}px`);
    const scroller = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight + 1) return true; } return false; };
    const off = controls.filter((e) => { const b = e.getBoundingClientRect(); return b.top < -1 || b.bottom > innerHeight + 1 || b.left < -1 || b.right > innerWidth + 1; })
      .filter((e) => !scroller(e))
      .map((e) => { const b = e.getBoundingClientRect(); return `${nameOf(e)} at y ${Math.round(b.top)}-${Math.round(b.bottom)} (screen ${innerHeight})`; });
    const inview = (sel) => { const els = [...document.querySelectorAll(sel)].filter(vis); if (!els.length) return "missing"; const bad = els.filter((e) => { const b = e.getBoundingClientRect(); return b.top < -1 || b.bottom > innerHeight + 1 || b.left < -1 || b.right > innerWidth + 1; }); return bad.length ? `off screen (${bad.map((e) => Math.round(e.getBoundingClientRect().top) + "-" + Math.round(e.getBoundingClientRect().bottom)).join(",")} of ${innerHeight})` : "ok"; };
    const have = (sel) => { const e = document.querySelector(sel); return !!e && vis(e); };
    return {
      vw: innerWidth, vh: innerHeight,
      sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
      back: box(document.getElementById("back-btn")),
      banner: box(document.querySelector(".room .banner")),
      board: box(document.querySelector(boardSel)),
      small, off,
      have: Object.fromEntries(must.map((q) => [q, have(q)])),
      prim: Object.fromEntries(primary.map((q) => [q, inview(q)])),
    };
  }, [boardSel, must, primary]);
}

async function checkAll(page, game, state, { board = BOARD[game.replace(/-vs-robot$/, "")], landscapeBoard = true, must = [], primary = [], reach = true, prep = null } = {}) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(450);
    if (prep) { await prep(page); await sleep(250); }
    const file = `${SHOTS}/${game}-${state}-${vp.label}.png`;
    await page.screenshot({ path: file });
    const m = await measure(page, board, must, primary);
    const where = `${game}/${state} @ ${vp.label}`;
    const before = problems.length;
    const landscape = vp.width > vp.height;
    if (!m.back) fail(`${where}: no visible Back button`);
    else {
      if (m.back.w < 48 || m.back.h < 48) fail(`${where}: Back button is ${Math.round(m.back.w)}x${Math.round(m.back.h)}, needs 48x48`);
      if (m.back.x < 0 || m.back.y < 0 || m.back.x > m.vw / 3 || m.back.y > 90) fail(`${where}: Back button isn't top-left (${Math.round(m.back.x)},${Math.round(m.back.y)})`);
    }
    if (m.sw > m.vw + 1) fail(`${where}: scrolls sideways (${m.sw} > ${m.vw})`);
    if (!m.banner) fail(`${where}: no turn banner`);
    if (!m.board) fail(`${where}: board ${board} not visible`);
    if (landscape) {
      if (m.sh > m.vh + 1) fail(`${where}: page scrolls in landscape (${m.sh} > ${m.vh})`);
      for (const [name, b] of [["banner", m.banner], ["board", landscapeBoard && m.board]]) {
        if (b && (b.y < -1 || b.b > m.vh + 1 || b.x < -1 || b.r > m.vw + 1)) fail(`${where}: ${name} is off screen (${Math.round(b.x)},${Math.round(b.y)} to ${Math.round(b.r)},${Math.round(b.b)})`);
      }
    } else if (m.board && (m.board.x < -1 || m.board.r > m.vw + 1)) fail(`${where}: board wider than the screen`);
    if (m.small.length) fail(`${where}: controls under 48px: ${m.small.join("; ")}`);
    if (landscape && reach && m.off.length) fail(`${where}: controls cut off with no way to scroll to them: ${m.off.join("; ")}`);
    if (landscape) for (const [q, v] of Object.entries(m.prim)) if (v !== "ok") fail(`${where}: main control ${q} must be on screen without scrolling: ${v}`);
    for (const [q, ok] of Object.entries(m.have)) if (!ok) fail(`${where}: missing ${q}`);
    log(`  ${where}: ${problems.length > before ? "PROBLEM" : "ok"} ${file}`);
  }
}

async function openGame(page, game) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(SITE + (LIVE ? "" : `?api=${encodeURIComponent(API)}`));
  await page.click(`.game-card[data-game="${game}"]`);
  // The setup dialog has its own Back button too.
  assert(await page.locator(".sheet .sheet-back").isVisible(), "setup dialog has a Back button");
  await page.click(game === "avm" ? '[data-act="robot"]' : '[data-act="pebble"]');
  await page.waitForSelector(".room");
  await sleep(600);
  return decodeURIComponent(page.url().split("#/room/")[1]);
}

async function mcpTool(name, args) {
  const r = await fetch(`${API}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }).then((x) => x.json());
  return r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);
}
async function mcpJoin(code) {
  const j = await mcpTool("join_room", { code, name: "Tester" });
  assert(j.token, "agent joined: " + JSON.stringify(j));
}

// The game ends (our seat resigns through the same seat token the page uses); then the finish card
// must have big, reachable buttons at every screen size, "Look at the board" must peek and "Show
// result" must come back, and "Play again" must start a fresh game.
async function finishFlow(page, game, code) {
  const token = await page.evaluate((c) => JSON.parse(localStorage.getItem("gt.seats.v1"))[c].token, code);
  const r = await mcpTool("resign", { code, token });
  assert(r.ok, `${game}: resign to end the game: ${JSON.stringify(r)}`);
  await page.waitForSelector(".overlay.finish-o .finish", { timeout: 10000 });
  await sleep(900);
  const card = ['.finish-o [data-a="again"]', '.finish-o [data-a="home"]', '.finish-o [data-a="look"]'];
  await checkAll(page, game, "finished", { must: card });
  await page.click('.finish-o [data-a="look"]');
  await page.waitForSelector(".finish-o.peek");
  await checkAll(page, game, "finished-peek", { must: ['.finish-o [data-a="show"]'] });
  await page.click('.finish-o [data-a="show"]');
  await page.waitForSelector(".finish-o:not(.peek)");
  assert(await page.locator('.finish-o [data-a="again"]').isVisible(), `${game}: Show result brings the finish card back`);
  await page.setViewportSize({ width: 740, height: 360 });
  await sleep(300);
  await page.click('.finish-o [data-a="again"]');
  await page.waitForFunction(() => !document.querySelector(".overlay.finish-o"), null, { timeout: 10000 });
  assert(await page.locator("#back-btn").isVisible(), `${game}: Back still there after Play again`);
  log(`  ${game}: finish card ok at five sizes (Play again / Home / Look at the board / Show result); Play again started a new game`);
}

// The "New version ready" bar: appears when version.json carries a different build id, is big and
// on screen at every size, stays away when the ids match, and its button reloads onto the new id.
async function updateBarFlow(browser, conn) {
  const mk = async (id) => {
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
    if (conn) await ctx.addInitScript(([c, t]) => { localStorage.setItem("gt.seats.v1", JSON.stringify({ [c]: { token: t, at: Date.now() } })); }, [conn.code, conn.token]);
    const page = await ctx.newPage();
    let build = id;
    await page.route(/version\.json/, (route) => route.fulfill({ contentType: "application/json", headers: { "Cache-Control": "no-store" }, body: JSON.stringify({ build: build === "same" ? mine : build }) }));
    return { ctx, page };
  };
  let mine = null;
  const q = `?${LIVE ? "" : `api=${encodeURIComponent(API)}&`}build_check=1`;
  for (const where of ["lobby", ...(conn ? ["room"] : [])]) {
    const { ctx, page } = await mk("same");
    await page.goto(SITE + q + (where === "room" ? `#/room/${conn.code}` : ""));
    await page.waitForSelector(where === "room" ? ".room" : ".lobby");
    mine = await page.evaluate(() => document.querySelector('meta[name="gt-build"]')?.content || "dev");
    await sleep(3500);
    assert(!(await page.locator("#update-bar").count()), `update bar must NOT show when the build ids match (${where})`);
    await ctx.close();
    const n = await mk("zz-new-build");
    await n.page.goto(SITE + q + (where === "room" ? `#/room/${conn.code}` : ""));
    await n.page.waitForSelector("#update-bar", { timeout: 8000 });
    for (const vp of VIEWPORTS) {
      await n.page.setViewportSize({ width: vp.width, height: vp.height });
      await sleep(300);
      await n.page.screenshot({ path: `${SHOTS}/update-bar-${where}-${vp.label}.png` });
      const m = await n.page.evaluate(() => {
        const b = document.querySelector("#update-bar").getBoundingClientRect();
        const k = document.querySelector("#update-bar button").getBoundingClientRect();
        return { b: { x: b.x, y: b.y, r: b.right, bt: b.bottom }, k: { w: k.width, h: k.height, x: k.x, r: k.right }, vw: innerWidth, vh: innerHeight, text: document.querySelector("#update-bar").textContent };
      });
      const w = `update bar (${where}) @ ${vp.label}`;
      if (m.k.h < 48 || m.k.w < 48) fail(`${w}: refresh button is ${Math.round(m.k.w)}x${Math.round(m.k.h)}, needs 48px`);
      if (m.b.x < -1 || m.b.r > m.vw + 1 || m.b.y < -1 || m.b.bt > m.vh + 1) fail(`${w}: bar is off screen`);
      if (!/New version ready/.test(m.text) || !/Tap to refresh/.test(m.text)) fail(`${w}: wrong wording: ${m.text}`);
    }
    await Promise.all([n.page.waitForURL(/[?&]b=zz-new-build/, { timeout: 8000 }), n.page.click("#update-bar button")]);
    assert(/#\/room\//.test(n.page.url()) === (where === "room"), "refresh keeps the screen (hash) you were on");
    log(`  update bar (${where}): hidden when ids match; shown with 'New version ready' + big button when they differ; tap reloads onto ?b=<new id>`);
    await n.ctx.close();
  }
}

async function leaveFlow(page, game) {
  // Mid-game, Back asks first. "Keep playing" stays; "Yes, leave" goes to the lobby.
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.click("#back-btn");
  await page.waitForSelector(".leave-scrim");
  await sleep(700); // let the dialog finish its entrance animation before the screenshot
  assert(await page.locator(".leave-scrim h2").textContent() === "Leave this game?", "kid-friendly leave question");
  await page.screenshot({ path: `${SHOTS}/${game}-leave-confirm-chromebook-landscape-1024x600.png` });
  await page.click('.leave-scrim [data-a="stay"]');
  assert(await page.locator(".room").isVisible(), "Keep playing stays in the game");
  await page.click("#back-btn");
  await page.click('.leave-scrim [data-a="leave"]');
  await page.waitForSelector(".lobby");
  assert(!(await page.locator("#back-btn").isVisible()), "no Back button on the lobby");
  // The browser's own back/forward don't trap the child either: forward re-opens the room, back returns.
  await page.goForward();
  await page.waitForSelector(".room");
  await page.goBack();
  await page.waitForSelector(".lobby");
  log(`  ${game}: Back asks "Leave this game?", Keep playing stays, Yes leave returns to the lobby; browser back/forward work`);
}

async function connectionFlow(browser, code, token) {
  // Shared reconnect: drop the connection, block reconnects, and the page gives up (shortened to
  // 3 s here) with "Couldn't reconnect"; Try again recovers. Then: the tab becoming visible
  // reconnects at once instead of waiting out a long backoff.
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
  await ctx.addInitScript(([c, t]) => { localStorage.setItem("gt.seats.v1", JSON.stringify({ [c]: { token: t, at: Date.now() } })); }, [code, token]);
  const page = await ctx.newPage();
  let block = false;
  const socks = [];
  await page.routeWebSocket(/\/ws\?token=/, (ws) => {
    if (block) { ws.close({ code: 4001, reason: "test: blocked" }); return; }
    ws.connectToServer();
    socks.push(ws);
  });
  const q = `?${LIVE ? "" : `api=${encodeURIComponent(API)}&`}reconnect_base_ms=20000&reconnect_giveup_ms=3000`;
  await page.goto(SITE + q + `#/room/${code}`);
  await page.waitForSelector('.room[data-conn="online"]');
  const drop = async () => { block = true; for (const s of socks.splice(0)) await s.close({ code: 4001, reason: "test: dropped" }); };

  await drop();
  await page.waitForSelector('.room[data-conn="offline"]', { timeout: 3000 });
  await page.waitForSelector(".conn-lost", { timeout: 8000 });
  const btns = await page.$$eval(".conn-lost .btn", (bs) => bs.map((b) => ({ t: b.textContent.trim(), h: b.getBoundingClientRect().height })));
  assert(btns.some((b) => b.t === "Try again" && b.h >= 48) && btns.some((b) => b.t === "Back to lobby" && b.h >= 48), "big Try again + Back to lobby: " + JSON.stringify(btns));
  assert(await page.locator("#back-btn").isVisible(), "header Back still visible over the Couldn't reconnect card");
  await page.screenshot({ path: `${SHOTS}/connection-gaveup-chromebook-landscape-1024x600.png` });
  block = false;
  await page.click('.conn-lost [data-a="retry"]');
  await page.waitForSelector('.room[data-conn="online"]', { timeout: 5000 });
  assert(!(await page.locator(".conn-lost").count()), "card goes once reconnected");
  log("  connection: gave up after the (test) limit with Try again / Back to lobby; Try again reconnected");

  await drop();
  await page.waitForSelector('.room[data-conn="offline"]', { timeout: 3000 });
  block = false; // the next automatic retry is ~20 s away; waking the tab must not wait for it
  const t0 = Date.now();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForSelector('.room[data-conn="online"]', { timeout: 4000 });
  log(`  connection: tab became visible → reconnected in ${Date.now() - t0} ms (backoff would have waited ~20 s)`);

  await drop();
  await page.waitForSelector('.room[data-conn="offline"]', { timeout: 3000 });
  block = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForSelector('.room[data-conn="online"]', { timeout: 4000 });
  log("  connection: device back online → reconnected at once");
  await ctx.close();
}

async function closedRoomFlow(browser) {
  // A room that has gone: straight to the lobby with a friendly message (no endless Reconnecting…).
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const page = await ctx.newPage();
  const code = "MOTH-ROBIN-11";
  await ctx.addInitScript((c) => { localStorage.setItem("gt.seats.v1", JSON.stringify({ [c]: { token: "0".repeat(36), at: Date.now() } })); }, code);
  await page.goto(SITE + (LIVE ? "" : `?api=${encodeURIComponent(API)}`) + `#/room/${code}`);
  await page.waitForSelector(".lobby .flash", { timeout: 10000 });
  assert(/closed/i.test(await page.locator(".flash").textContent()), "friendly 'room has closed' message");
  await page.screenshot({ path: `${SHOTS}/closed-room-lobby-phone-portrait-360x740.png` });
  log("  closed room: back to the lobby with a friendly message");
  // Server unreachable inside a room: the error card has a big Back to lobby.
  await page.goto(SITE + "?api=http://127.0.0.1:9" + `#/room/${code}`);
  await page.waitForSelector('.boot [data-a="lobby"]', { timeout: 15000 });
  const hgt = await page.locator('.boot [data-a="lobby"]').evaluate((b) => b.getBoundingClientRect().height);
  assert(hgt >= 48, "Back to lobby on the error card is big: " + hgt);
  assert(await page.locator("#back-btn").isVisible(), "header Back on the error card too");
  await page.screenshot({ path: `${SHOTS}/server-unreachable-phone-portrait-360x740.png` });
  log("  error card: Try again + Back to lobby");
  await ctx.close();
}

// "Play with Pebble instead?": a robot-friend room nobody joins offers Pebble after a while (shortened to
// 0.8 s here with ?pebble_after_ms). The offer's buttons must be big and on screen at all five sizes;
// "Keep waiting" hides it and it comes back later; "Play with Pebble" seats Pebble and starts the game.
// Animal, Vegetable or Mineral (Pebble can't play it) never offers.
async function pebbleOfferFlow(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = watchErrors(await ctx.newPage(), "pebble-offer");
  const q = `?${LIVE ? "" : `api=${encodeURIComponent(API)}&`}pebble_after_ms=800`;
  await page.goto(SITE + q);
  await page.click('.game-card[data-game="chess"]');
  await page.click('[data-act="robot"]');
  await page.waitForSelector(".room");
  await page.waitForSelector(".pebble-offer", { timeout: 5000 });
  const must = [".pebble-offer .po-yes", ".pebble-offer .po-wait"];
  await checkAll(page, "chess", "pebble-offer", { primary: must, must });
  const txt = await page.locator(".pebble-offer .po-yes").textContent();
  assert(/Play with Pebble instead\?/.test(txt), "offer wording: " + txt);
  await page.click(".pebble-offer .po-wait");
  assert(!(await page.locator(".pebble-offer").count()), "Keep waiting hides the offer");
  await page.waitForSelector(".pebble-offer", { timeout: 5000 });
  log("  pebble offer: Keep waiting hides it, and it comes back later");
  await page.click(".pebble-offer .po-yes");
  await page.waitForFunction(() => document.querySelector(".friend .name")?.textContent === "Pebble", null, { timeout: 8000 });
  await sleep(400);
  assert(!(await page.locator(".pebble-offer").count()), "offer gone once Pebble sits down");
  assert(!(await page.locator(".invite:not(.hidden)").count()), "invite card gone once Pebble sits down");
  await page.waitForSelector(".cboard");
  log("  pebble offer: Play with Pebble seated Pebble and the game started");
  // AVM: Pebble can't play, so no offer even after waiting.
  await page.goto(SITE + q);
  await page.click('.game-card[data-game="avm"]');
  await page.click('[data-act="robot"]');
  await page.waitForSelector(".room");
  await sleep(2000);
  assert(!(await page.locator(".pebble-offer").count()), "no Pebble offer in Animal, Vegetable or Mineral");
  log("  pebble offer: never shown in Animal, Vegetable or Mineral");
  await ctx.close();
}

// Against a ROBOT (an MCP agent) in every game: the agent joins and moves, then Back ("Leave this game?",
// Keep playing / Yes leave, browser back/forward) and the finish card (Play again / Home / Look / Show result)
// must all work at the five sizes, and the room must stay open for the robot (it can still read the state).
async function robotPass(browser, game) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = watchErrors(await ctx.newPage(), `${game} vs robot`);
  await page.goto(SITE + (LIVE ? "" : `?api=${encodeURIComponent(API)}&pebble_after_ms=600000`));
  await page.click(`.game-card[data-game="${game}"]`);
  await page.click('[data-act="robot"]');
  await page.waitForSelector(".room");
  const code = decodeURIComponent(page.url().split("#/room/")[1]);
  const human = await page.evaluate((c) => JSON.parse(localStorage.getItem("gt.seats.v1"))[c].token, code);
  const agent = await mcpTool("join_room", { code, name: "Tester" });
  assert(agent.token, `${game}: robot joined`);
  await page.waitForFunction(() => document.querySelector(".friend .name")?.textContent === "Tester", null, { timeout: 10000 });
  // Make the robot actually do something the page has to render.
  if (game === "doodle") {
    const d = await mcpTool("make_move", { code, token: human, move: { stroke: { p: [[10, 10], [60, 60], [80, 20]] } } });
    assert(d.ok, "human stroke: " + JSON.stringify(d).slice(0, 200));
    const g = await mcpTool("make_move", { code, token: agent.token, move: { guess: "a cat" } });
    assert(g.ok, "robot guess: " + JSON.stringify(g).slice(0, 200));
    await page.waitForFunction(() => /cat/.test(document.body.textContent), null, { timeout: 8000 });
  } else if (game === "chess") {
    await mcpTool("make_move", { code, token: human, move: "e2e4" });
    const m = await mcpTool("make_move", { code, token: agent.token, move: "e7e5" });
    assert(m.ok, "robot chess move: " + JSON.stringify(m).slice(0, 200));
  } else if (game === "battleships") {
    await page.waitForSelector(".tray");
    await page.click('[data-a="ready"]');
    const st = await mcpTool("get_state", { code, token: agent.token });
    const lm = st.state?.legal_moves || st.legal_moves || [];
    if (lm.length) await mcpTool("make_move", { code, token: agent.token, move: lm[0] });
  }
  await sleep(1200);
  await checkAll(page, game, "vs-robot-playing", { board: BOARD[game] === ".avmcard" ? ".board-wrap" : BOARD[game], reach: false });
  await leaveFlow(page, `${game}-vs-robot`);
  // The robot can still see the room after the child left (leaving never closes it).
  const after = await mcpTool("get_state", { code, token: agent.token });
  assert(after.ok !== false && !after.error, `${game}: room still open for the robot after the child left: ${JSON.stringify(after).slice(0, 160)}`);
  await page.evaluate((c) => { location.hash = "#/room/" + c; }, code);
  await page.waitForSelector('.room[data-conn="online"]');
  await finishFlow(page, `${game}-vs-robot`, code);
  const again = await mcpTool("get_state", { code, token: agent.token });
  assert(!again.error && (again.state || again).status !== "finished", `${game}: Play again started a new game for the robot too`);
  log(`  ${game} vs robot: moves rendered, Back/Leave, room kept for the robot, finish card, Play again restarted it for both`);
  await ctx.close();
}

async function main() {
  log("Site:", SITE, "API:", API, "Games:", GAMES.join(", "));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  let conn = null;
  try {
    if (process.env.PEBBLE !== "off") await pebbleOfferFlow(browser);
    if (process.env.ROBOT_PASS !== "off") for (const game of GAMES) { log(`${game} vs robot`); await robotPass(browser, game); }
    for (const game of GAMES) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = watchErrors(await ctx.newPage(), game);
      log(game);
      const code = await openGame(page, game);
      if (game === "avm") {
        await page.waitForSelector(".overlay");
        await checkAll(page, game, "waiting", { board: ".board-wrap", primary: PRIMARY.avm.waiting });
        assert(await page.locator(".invite:not(.hidden)").isVisible(), "invite card shows while a seat is empty");
        await mcpJoin(code);
        await page.waitForSelector(".avm-controls .btn, .avm-controls .bigbtn, .avm-controls input", { timeout: 10000 });
      }
      if (game === "battleships") {
        await page.waitForSelector(".tray");
        await checkAll(page, game, "placing", { board: ".board-wrap > .board", primary: PRIMARY.battleships.placing });
        await page.click('[data-a="ready"]');
        await page.waitForSelector(".board.armed", { timeout: 20000 });
      }
      await sleep(500);
      if (game !== "avm") assert(!(await page.locator(".invite:not(.hidden)").count()), `${game}: no "Invite a robot" card when both seats are taken (Pebble)`);
      await checkAll(page, game, "playing", { primary: PRIMARY[game].playing });
      if (game === "doodle") {
        // The optional secret word: opening it must leave "Set" and "Pick one for me" on screen.
        const openWord = async (pg) => {
          await pg.evaluate(() => document.querySelector("details.wordopt")?.removeAttribute("open"));
          await pg.click("details.wordopt summary");
          await sleep(200);
        };
        await checkAll(page, game, "secret-word", { primary: ['[data-a="setword"]', '[data-a="randword"]', ".wordin"], prep: openWord });
        await page.evaluate(() => document.querySelector("details.wordopt")?.removeAttribute("open"));
      }
      if (!conn) {
        const token = await page.evaluate((c) => JSON.parse(localStorage.getItem("gt.seats.v1"))[c].token, code);
        conn = { code, token };
      }
      await leaveFlow(page, game);
      await page.evaluate((c) => { location.hash = "#/room/" + c; }, code);
      await page.waitForSelector('.room[data-conn="online"]');
      await finishFlow(page, game, code);
      await ctx.close();
    }
    if (conn) await updateBarFlow(browser, conn);
    if (conn) await connectionFlow(browser, conn.code, conn.token);
    await closedRoomFlow(browser);
  } finally {
    await Promise.race([browser.close(), sleep(5000)]); // closing can stall on open websockets: don't wait for it
  }
  if (problems.length) { console.error(`FAIL: ${problems.length} layout problem(s)`); end(1); }
  else { log("PASS"); end(0); }
}

main().catch((e) => { console.error("FAIL", e); end(1); });
