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
//   - has a main button (.btn, .back-btn, .icon-btn) shorter than 48 px.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { log, assert } from "./lib.mjs";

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

const problems = [];
const fail = (msg) => { problems.push(msg); console.log("  FAIL", msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measure(page, boardSel) {
  return page.evaluate((boardSel) => {
    const vis = (e) => { if (!e) return false; const cs = getComputedStyle(e); const b = e.getBoundingClientRect(); return cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 && b.height > 0; };
    const box = (e) => { if (!vis(e)) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
    const small = [...document.querySelectorAll(".btn, .back-btn, .icon-btn")]
      .filter((e) => vis(e) && !e.closest(".overlay.peek .card") && e.getBoundingClientRect().height < 47.5)
      .map((e) => `${e.className.trim().split(/\s+/).join(".")} "${e.textContent.trim().slice(0, 20)}" ${Math.round(e.getBoundingClientRect().height)}px`);
    return {
      vw: innerWidth, vh: innerHeight,
      sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
      back: box(document.getElementById("back-btn")),
      banner: box(document.querySelector(".room .banner")),
      board: box(document.querySelector(boardSel)),
      small,
    };
  }, boardSel);
}

async function checkAll(page, game, state, { board = BOARD[game], landscapeBoard = true } = {}) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(450);
    const file = `${SHOTS}/${game}-${state}-${vp.label}.png`;
    await page.screenshot({ path: file });
    const m = await measure(page, board);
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
    if (m.small.length) fail(`${where}: buttons under 48px: ${m.small.join("; ")}`);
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

async function mcpJoin(code) {
  const r = await fetch(`${API}/mcp`, {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "join_room", arguments: { code, name: "Tester" } } }),
  }).then((x) => x.json());
  const j = r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);
  assert(j.token, "agent joined: " + JSON.stringify(j));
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

async function main() {
  log("Site:", SITE, "API:", API, "Games:", GAMES.join(", "));
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  let conn = null;
  try {
    for (const game of GAMES) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      log(game);
      const code = await openGame(page, game);
      if (game === "avm") {
        await page.waitForSelector(".overlay");
        await checkAll(page, game, "waiting", { board: ".board-wrap" });
        assert(await page.locator(".invite:not(.hidden)").isVisible(), "invite card shows while a seat is empty");
        await mcpJoin(code);
        await page.waitForSelector(".avm-controls .btn, .avm-controls .bigbtn, .avm-controls input", { timeout: 10000 });
      }
      if (game === "battleships") {
        await page.waitForSelector(".tray");
        await checkAll(page, game, "placing", { board: ".board-wrap > .board" });
        await page.click('[data-a="ready"]');
        await page.waitForSelector(".board.armed", { timeout: 20000 });
      }
      await sleep(500);
      if (game !== "avm") assert(!(await page.locator(".invite:not(.hidden)").count()), `${game}: no "Invite a robot" card when both seats are taken (Pebble)`);
      await checkAll(page, game, "playing");
      if (!conn) {
        const token = await page.evaluate((c) => JSON.parse(localStorage.getItem("gt.seats.v1"))[c].token, code);
        conn = { code, token };
      }
      await leaveFlow(page, game);
      await ctx.close();
    }
    if (conn) await connectionFlow(browser, conn.code, conn.token);
    await closedRoomFlow(browser);
  } finally {
    await browser.close();
  }
  if (problems.length) { console.error(`FAIL: ${problems.length} layout problem(s)`); process.exitCode = 1; }
  else log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exitCode = 1; });
