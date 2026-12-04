// Checks the site build's cache busting, with no deployed server needed.
//   node tests/build-site.mjs
// 1. Builds the site into a temp folder and checks that EVERY local URL carries the build id:
//    index.html (css, js, modulepreload, font, icon), every import / dynamic import in every JS
//    module, and the css url()s; that the same sources give the same id; that version.json and the
//    <meta name="gt-build"> agree.
// 2. Serves the build the way GitHub Pages does (Cache-Control: max-age=600 on everything) and loads
//    it in Chrome: the app starts, every script/css/font request carries the id, and no "new version"
//    bar shows. Then a "new deploy" goes up (every id changes): the open page shows the bar, tapping it
//    reloads onto the new build, and the page then runs ONLY new-id files (nothing mixed from the cache).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync, existsSync, cpSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, extname, normalize, dirname, resolve } from "node:path";
import { chromium } from "playwright-core";
import { log, end } from "./lib.mjs";

const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const work = mkdtempSync(join(tmpdir(), "gt-build-test-"));
const A = join(work, "a"), A2 = join(work, "a2"), B = join(work, "b");
const build = (out) => execFileSync(process.execPath, ["scripts/build-site.mjs"], { env: { ...process.env, OUT: out }, stdio: "pipe" }).toString();
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const bad = [];
const check = (cond, msg) => { if (!cond) { bad.push(msg); console.log("  FAIL", msg); } };

// ---------- 1. static checks ----------
build(A); build(A2);
const id = JSON.parse(readFileSync(join(A, "version.json"), "utf8")).build;
check(/^[0-9a-f]{10}$/.test(id), `build id looks like a hash: ${id}`);
check(JSON.parse(readFileSync(join(A2, "version.json"), "utf8")).build === id, "same sources give the same build id");
const html = readFileSync(join(A, "index.html"), "utf8");
check(html.includes(`<meta name="gt-build" content="${id}">`), "index.html carries the build id in a meta tag");
let urls = 0;
for (const m of html.matchAll(/\b(?:href|src)="([^"#]+)"/g)) {
  const u = m[1];
  if (/^(https?:|data:|#|mailto:)/.test(u)) continue;
  urls++;
  check(u.endsWith(`?v=${id}`), `index.html URL is stamped: ${u}`);
  check(existsSync(join(A, u.split("?")[0])), `index.html URL exists: ${u}`);
}
const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\2/g;
for (const f of walk(A).filter((x) => extname(x) === ".js")) {
  const src = readFileSync(f, "utf8");
  for (const m of src.matchAll(IMPORT)) {
    const spec = m[3];
    if (!spec.startsWith(".")) continue;
    urls++;
    check(spec.endsWith(`?v=${id}`), `${f.slice(A.length + 1)}: import not stamped: ${spec}`);
    check(existsSync(resolve(dirname(f), spec.split("?")[0])), `${f.slice(A.length + 1)}: import target missing: ${spec}`);
  }
}
for (const f of walk(A).filter((x) => extname(x) === ".css")) {
  for (const m of readFileSync(f, "utf8").matchAll(/url\(\s*["']?(\.{1,2}\/[^)"']+)["']?\s*\)/g)) { urls++; check(m[1].endsWith(`?v=${id}`), `${f.slice(A.length + 1)}: url() not stamped: ${m[1]}`); }
}
check(urls > 25, `a realistic number of local URLs checked (${urls})`);
log(`build ${id}: ${urls} local URLs all stamped and present`);

// ---------- 2. a Pages-like server and a real browser ----------
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" };
let root = A;
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = join(root, normalize(p));
  try {
    const body = readFileSync(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Cache-Control": "max-age=600" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const SITE = `http://127.0.0.1:${server.address().port}/`;
const API = process.env.API || "http://127.0.0.1:8799"; // local dev worker (npm run dev:worker)

// "A new deploy": same site, every id changed.
const NEW = "feedfacec0";
cpSync(A, B, { recursive: true });
for (const f of walk(B)) {
  if (![".js", ".css", ".html", ".json"].includes(extname(f))) continue;
  writeFileSync(f, readFileSync(f, "utf8").replaceAll(id, NEW));
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
  const page = await ctx.newPage();
  const seen = [];
  page.on("request", (r) => { if (r.url().startsWith(SITE)) seen.push(r.url().slice(SITE.length)); });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${SITE}?api=${encodeURIComponent(API)}`);
  await page.waitForFunction(() => window.__gtReady === true, null, { timeout: 15000 });
  await page.waitForSelector(".game-card");
  // Open a Pebble game: this pulls in a dynamically imported game module (needs the local worker on :8799).
  await page.click('.game-card[data-game="chess"]');
  await page.click('[data-act="pebble"]');
  await page.waitForSelector(".room", { timeout: 15000 });
  await page.waitForTimeout(800);
  const assets = seen.filter((u) => /\.(js|css|woff2|svg)(\?|$)/.test(u));
  check(assets.length >= 8, `the page loaded its assets (${assets.length})`);
  check(assets.every((u) => u.endsWith(`?v=${id}`)), `every asset request carries ?v=${id}: ${assets.filter((u) => !u.endsWith(`?v=${id}`)).join(", ")}`);
  check(assets.some((u) => u.startsWith("js/games/")), "a dynamically imported game module was loaded (and stamped)");
  check(assets.some((u) => u.startsWith("shared/")), "shared rules modules were loaded (and stamped)");
  check(errors.length === 0, `no page errors: ${errors.join("; ")}`);
  check((await page.evaluate(() => document.querySelector('meta[name="gt-build"]').content)) === id, "page reports its own build id");
  await page.waitForTimeout(2500);
  check(!(await page.locator("#update-bar").count()), "no update bar when the served build matches");
  log("  build A loads clean: every request versioned, no update bar");

  // deploy build B, then the open page notices when it is next looked at
  root = B;
  seen.length = 0;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForSelector("#update-bar", { timeout: 8000 });
  const vReq = seen.filter((u) => u.startsWith("version.json"));
  check(vReq.length >= 1 && vReq.every((u) => /version\.json\?t=\d+/.test(u)), "version check uses a unique URL (and fetch cache:no-store)");
  const hgt = await page.locator("#update-bar button").evaluate((b) => b.getBoundingClientRect().height);
  check(hgt >= 48, `refresh button is big enough (${hgt}px)`);
  seen.length = 0;
  await Promise.all([page.waitForURL(/[?&]b=feedfacec0/, { timeout: 8000 }), page.click("#update-bar button")]);
  await page.waitForFunction(() => window.__gtReady === true, null, { timeout: 15000 });
  await page.waitForTimeout(1000);
  const after = seen.filter((u) => /\.(js|css|woff2|svg)(\?|$)/.test(u));
  check(after.length >= 8 && after.every((u) => u.endsWith(`?v=${NEW}`)), `after refresh every asset is the new build: ${after.filter((u) => !u.endsWith(`?v=${NEW}`)).join(", ")}`);
  check((await page.evaluate(() => document.querySelector('meta[name="gt-build"]').content)) === NEW, "page now reports the new build id");
  await page.waitForTimeout(2500);
  check(!(await page.locator("#update-bar").count()), "update bar is gone after refreshing");
  log("  new deploy: bar appeared, tap reloaded onto the new build, only new files were used");
} finally {
  await browser.close();
  server.closeAllConnections?.();
  server.close();
}
if (bad.length) { console.error(`FAIL: ${bad.length} problem(s)`); end(1); } else { log("PASS"); end(0); }
