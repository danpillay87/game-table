// Friendly errors: nothing ever fails silently. LOCAL worker + local site (it pretends a robot is busy).
//   npx wrangler dev --port 8797 --ip 127.0.0.1 --var TEST_MODE:1 --var ENFORCE_ROBOT_KEY:off --var ADMIN_KEY:<16+>
//   API=http://127.0.0.1:8797 ADMIN_KEY=<same> node tests/e2e-errors.mjs      (site: npm run dev:site, port 5178)
// Checks, in a real browser:
//   - join-missing: a code for a room that doesn't exist -> "Room not found - check the code"
//   - join-full: a room with both seats taken -> "That room is full - make a new one?"
//   - robot-busy: inviting a robot that is in another game -> "Reachy is busy in another game - try Coglet or Pebble?"
//   - timeout: no answer within the (shortened) timeout -> "Nothing came back - tap to try again", and Try again works
//   - while working the button says so ("Joining…"), every card's buttons are >= 48 px at a small landscape size
//   - each shown message is logged into the game history (shown_error)
import { chromium } from "playwright-core";
import { log, assert, end } from "./lib.mjs";

const SITE = (process.env.SITE || "http://127.0.0.1:5178/").replace(/\/?$/, "/");
const API = process.env.API || "http://127.0.0.1:8797";
const KEY = process.env.ADMIN_KEY || "";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ip = () => ({ "X-Test-Ip": `e${Math.random().toString(36).slice(2, 9)}` });
const post = (path, body) => fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json", ...ip() }, body: JSON.stringify(body) }).then((r) => r.json());
const tool = async (name, args) => {
  const r = await fetch(`${API}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...ip() },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }).then((x) => x.json());
  return r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);
};

async function errText(page) {
  await page.waitForSelector(".err-card", { timeout: 15000 });
  return (await page.locator(".err-card .err-msg").textContent()).trim();
}
async function bigButtons(page, where) {
  await page.setViewportSize({ width: 740, height: 360 });
  await sleep(300);
  const bs = await page.$$eval(".err-card button", (b) => b.map((x) => { const r = x.getBoundingClientRect(); return { h: r.height, t: r.top, b: r.bottom, vh: innerHeight }; }));
  assert(bs.length && bs.every((b) => b.h >= 48 && b.t >= 0 && b.b <= b.vh), `${where}: error card buttons big and on screen at 740x360: ${JSON.stringify(bs)}`);
  await page.setViewportSize({ width: 1024, height: 600 });
}

async function main() {
  if (!/127\.0\.0\.1|localhost/.test(API)) throw new Error("local worker only");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => { throw new Error("page error: " + e.message); });
  const q = `?api=${encodeURIComponent(API)}&timeout_ms=1500&pebble_after_ms=600000`;
  const openJoin = async () => {
    await page.goto(SITE + q);
    await page.click('.game-card[data-game="chess"]');
    await page.waitForSelector(".sheet .code-input");
  };
  try {
    // ---- join-missing (with a slowed answer so we can see "Joining…")
    await openJoin();
    await page.route(/\/join$/, async (route) => { await sleep(700); await route.continue(); });
    await page.fill(".code-input", "MOTH-ROBIN-11");
    await page.click('[data-act="join"]');
    await page.waitForFunction(() => /Joining/.test(document.querySelector('[data-act="join"]')?.textContent || ""), null, { timeout: 2000 });
    log("join: button says 'Joining…' while it works");
    assert((await errText(page)) === "Room not found - check the code", "join-missing message");
    await bigButtons(page, "join-missing");
    await page.unroute(/\/join$/);
    log("join-missing: 'Room not found - check the code'");

    // ---- join-full
    const a = await post("/api/rooms", { game: "chess", name: "Otter" });
    const b = await post(`/api/rooms/${a.code}/join`, { name: "Fox" });
    assert(b.ok, "second human joined");
    await openJoin();
    await page.fill(".code-input", a.code);
    await page.click('[data-act="join"]');
    assert((await errText(page)) === "That room is full - make a new one?", "join-full message");
    log("join-full: 'That room is full - make a new one?'");

    // ---- timeout: create never answers, then Try again works
    await openJoin();
    let hang = true;
    await page.route(/\/api\/rooms$/, async (route) => { if (hang) return; await route.continue(); });
    await page.click('[data-act="robot"]');
    assert((await errText(page)) === "Nothing came back - tap to try again", "timeout message");
    hang = false;
    await page.click(".err-card .err-retry");
    await page.waitForSelector(".room", { timeout: 10000 });
    await page.unroute(/\/api\/rooms$/);
    log("timeout: 'Nothing came back - tap to try again'; Try again made the room");

    // ---- robot-busy: "Reachy" is playing someone else right now
    const other = await post("/api/rooms", { game: "chess", name: "Otter" });
    const rj = await tool("join_room", { code: other.code, name: "Reachy" });
    assert(rj.token, "a 'Reachy' agent joined another room");
    await tool("make_move", { code: other.code, token: other.token, move: "e2e4" });
    await tool("make_move", { code: other.code, token: rj.token, move: "e7e5" });
    await sleep(800); // history is written just after the move
    await page.waitForSelector('.invite-btn[data-robot="reachy"]');
    await page.click('.invite-btn[data-robot="reachy"]');
    assert((await errText(page)) === "Reachy is busy in another game - try Coglet or Pebble?", "robot-busy message");
    await bigButtons(page, "robot-busy");
    const room = decodeURIComponent(page.url().split("#/room/")[1]);
    log("robot-busy: 'Reachy is busy in another game - try Coglet or Pebble?'");

    // ---- shown errors are in the game history
    if (KEY) {
      await sleep(1200);
      const d = await fetch(`${API}/api/admin/history/${room}`, { headers: { Authorization: `Bearer ${KEY}`, ...ip() } }).then((r) => r.json());
      assert(d.client.some((c) => c.kind === "shown_error" && /busy/.test(c.msg)), "busy message logged on the room: " + JSON.stringify(d.client));
      const l = await fetch(`${API}/api/admin/history`, { headers: { Authorization: `Bearer ${KEY}`, ...ip() } }).then((r) => r.json());
      assert(l.site_events.some((e) => e.kind === "shown_error"), "lobby messages logged as site events");
      log("history: shown errors logged (room + site)");
    }
    log("PASS");
    end(0);
  } finally {
    await Promise.race([browser.close(), sleep(4000)]);
  }
}
main().catch((e) => { console.error("FAIL", e); end(1); });
