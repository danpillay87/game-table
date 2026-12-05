// One-off live proof: play a short chess game against Pebble on the LIVE site in a headless browser,
// then read it back from the admin history route. ADMIN_KEY from the environment (never printed).
import { chromium } from "playwright-core";
const SITE = "https://danpillay87.github.io/game-table/";
const API = "https://game-table.danpillay87.workers.dev";
const KEY = process.env.ADMIN_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
const page = await (await browser.newContext({ viewport: { width: 1024, height: 600 } })).newPage();
await page.goto(SITE);
await page.click('.game-card[data-game="chess"]');
await page.click('[data-act="pebble"]');
await page.waitForSelector(".cboard");
const code = decodeURIComponent(page.url().split("#/room/")[1]);
console.log("room", code);
const moves = [["e2", "e4"], ["d2", "d3"], ["g1", "f3"]];
for (const [a, b] of moves) {
  await page.waitForFunction(() => /your move|check!/i.test(document.querySelector(".banner")?.textContent || ""), null, { timeout: 20000 });
  await page.click(`.sq[data-sq="${a}"]`); await sleep(250);
  await page.click(`.sq[data-sq="${b}"]`); await sleep(2500);
}
await page.waitForFunction(() => /your move|check!/i.test(document.querySelector(".banner")?.textContent || ""), null, { timeout: 20000 });
await page.click(".give-up"); await sleep(500);
const yes = page.locator('.scrim .btn:not(.soft)').first();
if (await yes.count()) await yes.click();
await page.waitForSelector(".overlay.finish-o", { timeout: 15000 }).catch(() => console.log("no finish card seen"));
await sleep(3000);
await browser.close();
const h = (p) => fetch(API + "/api/admin/history" + p, { headers: { Authorization: `Bearer ${KEY}` } }).then((r) => r.json());
const d = await h("/" + code);
console.log(JSON.stringify({ room: d.room, game: d.game, mode: d.mode, players: d.players, moves: d.moves, result: d.result, created_at: d.created_at, ended_at: d.ended_at, reconnects: d.reconnects, errors: d.errors, client: d.client, first_moves: d.move_times?.slice(0, 4) }, null, 1));
const l = await h("?limit=3");
console.log("list:", l.rooms.map((r) => `${r.room} ${r.game} ${r.mode} ${r.moves} moves, ${r.result}`).join(" | "));
