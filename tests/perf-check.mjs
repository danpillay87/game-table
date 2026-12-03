// Rough frame-rate check with the CPU slowed down 4x (a stand-in for a cheap Chromebook).
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROME=/path/to/chrome node tests/perf-check.mjs [siteUrl]
// Not part of CI: it needs a local Chromium. Run it against the local dev servers or the live site.
const { chromium } = await import(process.env.PLAYWRIGHT_CORE ? new URL("file:///" + process.env.PLAYWRIGHT_CORE.replace(/\\/g, "/") + "/index.mjs").href : "playwright-core");
const SITE = process.argv[2] || "http://127.0.0.1:5178/";

const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const results = [];
for (const [w, h, label] of [[375, 812, "phone"], [1366, 768, "chromebook"]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const fps = () => page.evaluate(() => new Promise((res) => {
    let n = 0, worst = 0, last = performance.now();
    const t0 = last;
    const f = (t) => { n++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 2000) requestAnimationFrame(f); else res({ fps: Math.round(n / 2), worstFrameMs: Math.round(worst) }); };
    requestAnimationFrame(f);
  }));
  await page.goto(SITE);
  await page.waitForTimeout(800);
  results.push([label, "lobby", await fps()]);
  await page.click(".game-card[data-game=battleships]");
  await page.waitForTimeout(600);
  await page.click("[data-act=pebble]");
  await page.waitForSelector(".tray");
  await page.waitForTimeout(800);
  results.push([label, "placing", await fps()]);
  await page.click("[data-a=ready]");
  for (const i of [11, 22, 33, 44, 45]) {
    await page.waitForSelector(".board.armed", { timeout: 20000 });
    await page.locator(".board:not(.small) .cell").nth(i).click();
    await page.waitForTimeout(300);
  }
  await page.waitForSelector(".board.armed", { timeout: 20000 });
  results.push([label, "playing", await fps()]);
  await page.close();
}
await browser.close();
for (const r of results) console.log(r[0].padEnd(11), r[1].padEnd(8), JSON.stringify(r[2]));
