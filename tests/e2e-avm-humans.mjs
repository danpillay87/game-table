// Animal, Vegetable or Mineral between two HUMAN players (no robots, no invites): one in a real browser
// (clicking the real buttons, exactly as a child would), the other a scripted human on the websocket.
// Plays rounds both ways round to the end of the game and Play again, checking at the five usual screen
// sizes, in every phase, that the Back button is big and top-left, nothing scrolls sideways, every
// control is at least 48 px tall and (in landscape) nothing is cut off; also "Leave this game?" and
// the finish card. Runs against a LOCAL dev worker and site only:
//   npm run dev:worker   (another terminal: npm run dev:site)
//   BASE=http://127.0.0.1:8799 node tests/e2e-avm-humans.mjs
// Screenshots: docs/screenshots/avm/ (or SHOTS=dir).
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { BASE, log, assert, Human, end } from "./lib.mjs";

const SITE = (process.env.SITE || "http://127.0.0.1:5178/").replace(/\/?$/, "/");
const API = BASE;
assert(/127\.0\.0\.1|localhost/.test(API) && /127\.0\.0\.1|localhost/.test(SITE), "this test only runs against a local worker and site");
const SHOTS = process.env.SHOTS || "docs/screenshots/avm";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = [
  ["tablet-portrait-800x1280", 800, 1280], ["tablet-landscape-1280x800", 1280, 800], ["chromebook-landscape-1024x600", 1024, 600],
  ["phone-portrait-360x740", 360, 740], ["phone-landscape-740x360", 740, 360],
];
const problems = [];
const fail = (m) => { problems.push(m); console.log("  FAIL", m); };

// ---------- the layout audit, at all five sizes ----------
async function audit(page, state, { must = [], primary = [] } = {}) {
  for (const [label, width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(400);
    await page.screenshot({ path: `${SHOTS}/avm-${state}-${label}.png` });
    const m = await page.evaluate(([must, primary]) => {
      const vis = (e) => { if (!e) return false; if (e.closest("details:not([open])") && e.tagName !== "SUMMARY") return false; const cs = getComputedStyle(e); const b = e.getBoundingClientRect(); return cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 && b.height > 0; };
      const scroller = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight + 1) return true; } return false; };
      const controls = [...document.querySelectorAll('button, a[href], summary, input:not([type="hidden"]), select, textarea')].filter((e) => vis(e) && !e.closest(".overlay.peek .card, .sky, .confetti"));
      const nm = (e) => `${e.className.toString().trim().split(/\s+/).join(".") || e.tagName.toLowerCase()} "${(e.textContent || e.getAttribute("aria-label") || e.placeholder || "").trim().slice(0, 22)}"`;
      const off = (e) => { const b = e.getBoundingClientRect(); return b.top < -1 || b.bottom > innerHeight + 1 || b.left < -1 || b.right > innerWidth + 1; };
      const back = document.getElementById("back-btn").getBoundingClientRect();
      return {
        vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
        back: { x: back.x, y: back.y, w: back.width, h: back.height },
        small: controls.filter((e) => e.getBoundingClientRect().height < 47.5).map((e) => `${nm(e)} ${Math.round(e.getBoundingClientRect().height)}px`),
        cut: controls.filter((e) => off(e) && !scroller(e)).map(nm),
        missing: must.filter((q) => !vis(document.querySelector(q))),
        notOnScreen: primary.filter((q) => { const els = [...document.querySelectorAll(q)].filter(vis); return !els.length || els.some(off); }),
      };
    }, [must, primary]);
    const w = `avm/${state} @ ${label}`;
    const landscape = width > height;
    if (m.back.w < 48 || m.back.h < 48 || m.back.x > m.vw / 3 || m.back.y > 90) fail(`${w}: Back button wrong (${Math.round(m.back.w)}x${Math.round(m.back.h)} at ${Math.round(m.back.x)},${Math.round(m.back.y)})`);
    if (m.sw > m.vw + 1) fail(`${w}: scrolls sideways (${m.sw} > ${m.vw})`);
    if (landscape && m.sh > m.vh + 1) fail(`${w}: page scrolls in landscape (${m.sh} > ${m.vh})`);
    if (m.small.length) fail(`${w}: controls under 48px: ${m.small.join("; ")}`);
    if (landscape && m.cut.length) fail(`${w}: controls cut off with no scrolling to reach them: ${m.cut.join("; ")}`);
    if (m.missing.length) fail(`${w}: missing ${m.missing.join(", ")}`);
    if (landscape && m.notOnScreen.length) fail(`${w}: must be on screen without scrolling: ${m.notOnScreen.join(", ")}`);
  }
  log(`  layout "${state}" checked at five sizes`);
}

const send = (h, move) => h.send(move);
const rematch = (h) => h.ws.send(JSON.stringify({ type: "rematch" }));

// ---------- part 1: two scripted humans, whole game + rematch (rules, no browser) ----------
async function scripted() {
  const a = new Human("avm"); await a.create();
  const b = new Human("avm"); await b.join(a.code);
  await a.until((s) => s.phase === "think" && s.board.you_are === "thinker");
  send(a, { secret: "Giraffe" });
  await a.until((s) => s.phase === "category");
  send(a, { category: "animal" });
  await b.until((s) => s.phase === "ask");
  send(b, { ask: "Is it tall?" });
  await a.until((s) => s.phase === "answer");
  send(a, { answer: "yes" });
  await b.until((s) => s.phase === "ask" && s.board.questions_used === 2);
  assert(!JSON.stringify(b.state).includes("Giraffe"), "the asker never sees the secret");
  send(b, { guess: "Giraffe" });
  await a.until((s) => s.phase === "judge");
  send(a, { verdict: "right" });
  await b.until((s) => s.phase === "roundover");
  send(a, { next: true });
  await a.until((s) => s.board.round === 2 && s.phase === "think" && s.board.you_are === "asker");
  send(b, { secret: "Teapot" });
  await b.until((s) => s.phase === "category");
  send(b, { category: "mineral" });
  await a.until((s) => s.phase === "ask");
  send(a, { giveup: true });
  await a.until((s) => s.phase === "roundover");
  send(a, { end: true });
  const fin = await a.until((s) => s.status === "finished");
  assert(fin.winner, "scripted game finished with a winner");
  rematch(b);
  const again = await a.until((s) => s.status === "playing" && s.board.round === 1 && s.phase === "think");
  assert(again.status === "playing", "Play again starts a new game for both humans");
  a.ws.close(); b.ws.close();
  log("part 1: two scripted humans played two rounds, finished, and Play again restarted (no secret leaked to the asker)");
}

// ---------- part 2: one human in a real browser ----------
async function browserGame(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(SITE + `?api=${encodeURIComponent(API)}`);
  await page.click('.game-card[data-game="avm"]');
  await page.click('[data-act="robot"]'); // opens a room and waits for a friend: here the friend is our scripted human
  await page.waitForSelector(".room");
  const code = decodeURIComponent(page.url().split("#/room/")[1]);
  const friend = new Human("avm");
  await friend.join(code);

  // round 1: the browser child thinks, the scripted friend asks
  await page.waitForSelector(".avm-form .avm-in");
  await audit(page, "think", { primary: [".give-up"] });
  await page.fill(".avm-in", "Zanzibar Zebra");
  await page.click('.avm-form button[type="submit"]');
  await page.waitForSelector("[data-cat]");
  await audit(page, "category", { must: ["[data-cat]"], primary: [".give-up"] });
  await page.click('[data-cat="animal"]');
  await friend.until((s) => s.phase === "ask");
  send(friend, { ask: "Is it bigger than a cat?" });
  await page.waitForSelector("[data-ans]");
  await audit(page, "answer", { must: ["[data-ans]"] });
  await page.click('[data-ans="yes"]');
  await friend.until((s) => s.phase === "ask" && s.board.questions_used === 2);
  send(friend, { guess: "a lion" });
  await page.waitForSelector("[data-v]");
  await audit(page, "judge", { must: ["[data-v]"] });
  await page.click('[data-v="wrong"]');
  await friend.until((s) => s.phase === "ask" && s.board.questions_used === 2);
  send(friend, { guess: "Zanzibar Zebra" });
  await page.waitForSelector("[data-v]");
  await page.click('[data-v="right"]');
  await page.waitForSelector(".reveal-o");
  await sleep(700);
  await audit(page, "roundover", { must: ['.reveal-o [data-a="next"]', '.reveal-o [data-a="end"]'] });

  // Back mid-game asks first (the game is still on)
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.click("#back-btn");
  await page.waitForSelector(".leave-scrim");
  await sleep(700);
  assert((await page.locator(".leave-scrim h2").textContent()) === "Leave this game?", "Back asks 'Leave this game?'");
  await page.screenshot({ path: `${SHOTS}/avm-leave-confirm-chromebook-landscape-1024x600.png` });
  const kh = await page.$$eval(".leave-scrim .btn", (bs) => bs.map((b) => b.getBoundingClientRect().height));
  assert(kh.length === 2 && kh.every((h) => h >= 48), "leave buttons are big: " + kh);
  await page.click('.leave-scrim [data-a="stay"]');
  assert(await page.locator(".reveal-o").isVisible(), "Keep playing stays in the game");
  log("  Back -> 'Leave this game?' -> Keep playing stayed put");

  // round 2: roles swap; the scripted friend thinks, the browser child asks
  await page.click('.reveal-o [data-a="next"]');
  await friend.until((s) => s.board.round === 2 && s.phase === "think");
  send(friend, { secret: "Teapot" });
  await friend.until((s) => s.phase === "category");
  send(friend, { category: "mineral" });
  await page.waitForSelector('.avm-form[data-f="ask"]');
  await audit(page, "ask", { must: ['.avm-form[data-f="ask"] .avm-in', ".starters .chip", '[data-a="giveup"]'], primary: [".give-up"] });
  await page.fill('.avm-form[data-f="ask"] .avm-in', "Is it kept in a kitchen?");
  await page.click('.avm-form[data-f="ask"] button[type="submit"]');
  await friend.until((s) => s.phase === "answer");
  await audit(page, "asker-waiting");
  send(friend, { answer: "yes" });
  await page.waitForSelector('.avm-form[data-f="ask"]');
  await page.click('[data-a="giveup"]');
  await page.waitForSelector(".reveal-o");
  await sleep(500);

  // finish the game: the finish card, "Look at the board", "Show result", Play again
  await page.click('.reveal-o [data-a="end"]');
  await page.waitForSelector(".overlay.finish-o .finish");
  await sleep(800);
  const card = ['.finish-o [data-a="again"]', '.finish-o [data-a="home"]', '.finish-o [data-a="look"]'];
  await audit(page, "finished", { must: card, primary: card });
  await page.click('.finish-o [data-a="look"]');
  await page.waitForSelector(".finish-o.peek");
  await audit(page, "finished-peek", { must: ['.finish-o [data-a="show"]'] });
  await page.click('.finish-o [data-a="show"]');
  await page.waitForSelector(".finish-o:not(.peek)");
  await page.click('.finish-o [data-a="again"]');
  await page.waitForFunction(() => !document.querySelector(".overlay.finish-o"), null, { timeout: 10000 });
  await page.waitForFunction(() => /Round 1/.test(document.querySelector(".dround")?.textContent || ""), null, { timeout: 10000 });
  assert(await page.locator("#back-btn").isVisible(), "Back still there after Play again");
  log("  Play again: new game, round 1, both players back at the start");
  await audit(page, "after-play-again");

  // Yes, leave goes to the lobby
  await page.click("#back-btn");
  await page.waitForSelector(".leave-scrim");
  await page.click('.leave-scrim [data-a="leave"]');
  await page.waitForSelector(".lobby");
  assert(!(await page.locator("#back-btn").isVisible()), "no Back button on the lobby");
  friend.ws.close();
  await ctx.close();
  log("  'Yes, leave' returned to the lobby");
}

async function main() {
  log("Local worker:", API, "site:", SITE);
  await scripted();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try { await browserGame(browser); } finally { await Promise.race([browser.close(), sleep(5000)]); }
  if (problems.length) { console.error(`FAIL: ${problems.length} problem(s)`); end(1); } else { log("PASS"); end(0); }
}
main().catch((e) => { console.error("FAIL", e); end(1); });
