// Word Tiles help for a 6-year-old (LOCAL worker + local site):
//   - a robot asked for help gets the CHILD's letters and 2-4 letter words (word_helper friend:true),
//     only when it plays a person (refused robot-vs-robot)
//   - playing Pebble, the page shows a big Hint button that lights up one easy word in the rack
//   BASE=http://127.0.0.1:8797 node tests/e2e-word-help.mjs        (site: npm run dev:site, port 5178)
import { chromium } from "playwright-core";
import { BASE, log, assert, tool, Human, ipHeader, end } from "./lib.mjs";

const SITE = (process.env.SITE || "http://127.0.0.1:5178/").replace(/\/?$/, "/");
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";

async function main() {
  // ---- robot helps the child
  const h = new Human("word-tiles");
  await h.create();
  const r = await tool("join_room", { code: h.code, name: "Robo" });
  assert(r.token, "robot joined");
  await h.until((s) => s.status === "playing", 8000);
  const help = await tool("word_helper", { code: h.code, token: r.token, friend: true });
  assert(help.ok && help.friend === "Otter", "friend help: " + JSON.stringify(help));
  assert(help.their_letters.split(", ").length === 7, "seven letters read out: " + help.their_letters);
  assert(help.short_words.length <= 4 && help.short_words.every((w) => w.length >= 2 && w.length <= 4), "2-4 letter words: " + help.short_words);
  log("robot help: their letters", help.their_letters, "| words", help.short_words.join(" "));
  // robot-vs-robot: refused
  const a = await tool("create_room", { game: "word-tiles", name: "Robo A" });
  const b = await tool("join_room", { code: a.code, name: "Robo B" });
  const no = await tool("word_helper", { code: a.code, token: b.token, friend: true });
  assert(no.error && /only for a robot playing a person/.test(no.error), "refused robot-vs-robot: " + JSON.stringify(no));
  log("robot help refused in a robot-vs-robot room");
  h.ws.close();

  // ---- Pebble hint in the browser
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 600 } });
    page.on("pageerror", (e) => { throw new Error("page error: " + e.message); });
    await page.goto(`${SITE}?api=${encodeURIComponent(BASE)}&pebble_after_ms=600000`);
    await page.click('.game-card[data-game="word-tiles"]');
    await page.click('[data-act="pebble"]');
    await page.waitForSelector('[data-a="hint"]:not([hidden])', { timeout: 15000 });
    await page.waitForSelector('[data-a="hint"]:not([disabled])', { timeout: 15000 });
    const box = await page.locator('[data-a="hint"]').boundingBox();
    assert(box.height >= 48, "Hint button is big: " + box.height);
    await page.click('[data-a="hint"]');
    await page.waitForSelector(".rtile.hint", { timeout: 8000 });
    const n = await page.locator(".rtile.hint").count();
    const toast = await page.locator(".toast").last().textContent();
    const word = (toast.match(/word ([A-Z]+)/) || [])[1] || "";
    assert(word.length >= 2 && word.length <= 4 && n === word.length, `hint lights ${n} tiles for "${word}" (${toast})`);
    log(`pebble hint: "${word}", ${n} glowing tiles`);
    // not shown against a person
    const p2 = await browser.newPage({ viewport: { width: 1024, height: 600 } });
    await p2.goto(`${SITE}?api=${encodeURIComponent(BASE)}&pebble_after_ms=600000`);
    await p2.click('.game-card[data-game="word-tiles"]');
    await p2.click('[data-act="robot"]');
    await p2.waitForSelector(".rack-card", { timeout: 15000 });
    assert(await p2.locator('[data-a="hint"]').isHidden(), "no Hint button without Pebble");
    log("no Hint button in a robot-friend room");
  } finally {
    await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 4000))]);
  }
  log("PASS");
  end(0);
}
main().catch((e) => { console.error("FAIL", e); end(1); });
