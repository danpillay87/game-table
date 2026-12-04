// Home screen one-tap play + the grown-ups' history page (LOCAL worker + local site).
//   API=http://127.0.0.1:8797 ADMIN_KEY=<same as worker> node tests/e2e-home.mjs     (site: npm run dev:site, 5178)
// Checks, in a real browser:
//   - "Play with Reachy / Coglet / Pebble" are big (>= 48 px) at phone, tablet and landscape sizes, show robot status
//   - Play with Pebble: one tap -> a room where Pebble is already playing
//   - Play with Coglet (asleep locally): one tap -> a room with Coglet invited
//   - Play with Reachy while "Reachy" is busy in another game: the friendly busy message, no room
//   - #/history: locked without the key; a wrong key is refused; the right key shows games, big cards, the
//     shown messages and the robot hiccups copied in by the nightly ingest
import { chromium } from "playwright-core";
import { log, assert, end } from "./lib.mjs";

const SITE = (process.env.SITE || "http://127.0.0.1:5178/").replace(/\/?$/, "/");
const API = process.env.API || "http://127.0.0.1:8797";
const KEY = process.env.ADMIN_KEY || "";
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ip = () => ({ "X-Test-Ip": `h${Math.random().toString(36).slice(2, 9)}` });
const post = (path, body, headers = {}) => fetch(API + path, { method: "POST", headers: { "Content-Type": "application/json", ...ip(), ...headers }, body: JSON.stringify(body) });
const tool = async (name, args) => {
  const r = await fetch(`${API}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...ip() },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }).then((x) => x.json());
  return r.result?.structuredContent ?? JSON.parse(r.result.content[0].text);
};

async function main() {
  if (!/127\.0\.0\.1|localhost/.test(API)) throw new Error("local worker only");
  assert(KEY.length >= 16, "set ADMIN_KEY");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const q = `?api=${encodeURIComponent(API)}&pebble_after_ms=600000`;
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 600 } });
    page.on("pageerror", (e) => { throw new Error("page error: " + e.message); });
    // ---- sizes
    for (const [w, hgt] of [[390, 844], [1024, 600], [740, 360], [1280, 800]]) {
      await page.setViewportSize({ width: w, height: hgt });
      await page.goto(SITE + q);
      await page.waitForSelector(".quick-btn");
      const bs = await page.$$eval(".quick button", (b) => b.map((x) => x.getBoundingClientRect()).map((r) => ({ h: r.height, w: r.width })));
      assert(bs.length === 4 && bs.every((b) => b.h >= 48 && b.w >= 48), `quick buttons >= 48 px at ${w}x${hgt}: ${JSON.stringify(bs)}`);
    }
    await page.waitForFunction(() => document.querySelector('[data-quick="reachy"] .q-status')?.dataset.status !== "?", null, { timeout: 8000 });
    const st = await page.locator('[data-quick="coglet"] .q-status').textContent();
    assert(/Asleep|Ready|Busy/.test(st), "robot status shown: " + st);
    log("home: three big one-tap buttons at 4 sizes, status", JSON.stringify(st));

    // ---- Play with Pebble
    await page.setViewportSize({ width: 1024, height: 600 });
    await page.goto(SITE + q);
    await page.evaluate(() => localStorage.setItem("gt.lastGame", "chess"));
    await page.reload();
    await page.waitForSelector('[data-quick="pebble"]');
    await page.click('[data-quick="pebble"]');
    await page.waitForURL(/#\/room\//, { timeout: 10000 });
    await page.waitForFunction(() => /Pebble/.test(document.querySelector(".room")?.textContent || ""), null, { timeout: 10000 });
    log("Play with Pebble: one tap, room", page.url().split("#/room/")[1], "with Pebble");

    // ---- Play with Coglet (asleep locally): room + invite
    await page.goto(SITE + q);
    await page.waitForSelector('[data-quick="coglet"]');
    await page.click('[data-quick="coglet"]');
    await page.waitForURL(/#\/room\//, { timeout: 10000 });
    const code = decodeURIComponent(page.url().split("#/room/")[1]);
    const inv = await tool("wait_for_invite", { robot: "coglet", timeout_seconds: 2 });
    assert(inv.room === code, "coglet got the invite: " + JSON.stringify(inv));
    const cj = await tool("join_room", { code, name: "Coglet" });
    assert(cj.token, "coglet sat down: " + JSON.stringify(cj).slice(0, 200));
    log("Play with Coglet: one tap, room", code, "with Coglet invited");

    // ---- Play with Reachy while busy
    const other = await post("/api/rooms", { game: "chess", name: "Otter" }).then((r) => r.json());
    const rj = await tool("join_room", { code: other.code, name: "Reachy" });
    await tool("make_move", { code: other.code, token: other.token, move: "e2e4" });
    await tool("make_move", { code: other.code, token: rj.token, move: "e7e5" });
    await sleep(800);
    await page.goto(SITE + q);
    await page.waitForFunction(() => document.querySelector('[data-quick="reachy"] .q-status')?.dataset.status === "busy", null, { timeout: 8000 });
    await page.click('[data-quick="reachy"]');
    await page.waitForSelector(".err-card");
    const msg = (await page.locator(".err-card .err-msg").textContent()).trim();
    assert(msg === "Reachy is busy in another game - try Coglet or Pebble?" && !/#\/room\//.test(page.url()), "busy: " + msg);
    log("Play with Reachy while busy:", msg);

    // ---- nightly robot-log ingest (what the linode cron sends) for the Coglet room above
    const now = Date.now();
    const ing = await post("/api/admin/ingest", { events: [
      { robot: "coglet", at: now - 1000, kind: "session_close", text: "gemini closed: 1011 internal error" },
      { robot: "coglet", at: now - 900, kind: "game", text: "game_invite_joined" },
      { robot: "coglet", at: now - 800, kind: "bogus", text: "x" },
    ] }, { Authorization: `Bearer ${KEY}` }).then((r) => r.json());
    assert(ing.ok && ing.added === 2 && ing.skipped === 1, "ingest: " + JSON.stringify(ing));
    const again = await post("/api/admin/ingest", { events: [{ robot: "coglet", at: now - 1000, kind: "session_close", text: "gemini closed: 1011 internal error" }] }, { Authorization: `Bearer ${KEY}` }).then((r) => r.json());
    assert(again.added === 0, "repeat ignored");
    assert((await post("/api/admin/ingest", { events: [] }, { Authorization: "Bearer wrong-wrong-wrong-wrong" })).status === 403, "ingest needs the key");
    log("ingest: 2 added, junk skipped, repeats ignored, key required");

    // ---- history page
    const hp = await browser.newPage({ viewport: { width: 1024, height: 600 } });
    hp.on("pageerror", (e) => { throw new Error("page error: " + e.message); });
    await hp.goto(SITE + q + "#/history");
    await hp.waitForSelector(".hist-key");
    await hp.fill(".hist-key", "wrong-key-wrong-key-123");
    await hp.click(".hist-open");
    await hp.waitForFunction(() => /didn't work/.test(document.querySelector(".hist-msg")?.textContent || ""), null, { timeout: 8000 });
    await hp.fill(".hist-key", KEY);
    await hp.click(".hist-open");
    await hp.waitForSelector(`.hist-room[data-room="${code}"]`, { timeout: 8000 });
    const card = hp.locator(`.hist-room[data-room="${code}"]`);
    assert(/robot hiccup/.test(await card.textContent()), "hiccup flag on the Coglet room: " + (await card.textContent()));
    await card.click();
    await hp.waitForFunction((c) => /Robot hiccups/.test(document.querySelector(`.hist-room[data-room="${c}"] .hist-detail`)?.textContent || ""), code, { timeout: 8000 });
    const big = await hp.$eval(".hist-game", (e) => parseFloat(getComputedStyle(e).fontSize));
    assert(big >= 20, "big text: " + big);
    // the key is remembered (localStorage), never in the URL
    await hp.reload();
    await hp.waitForSelector(".hist-room", { timeout: 8000 });
    assert(!hp.url().includes(KEY), "key not in URL");
    log("history page: wrong key refused, right key opens, remembered; hiccups + detail shown");
    log("PASS");
    end(0);
  } finally {
    await Promise.race([browser.close(), sleep(4000)]);
  }
}
main().catch((e) => { console.error("FAIL", e); end(1); });
