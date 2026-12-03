// HTTP front door: browsers opening the backend are sent to the game; agents and curl get JSON.
//   BASE=https://game-table.danpillay87.workers.dev node tests/http.mjs
import { BASE, log, assert, rpc } from "./lib.mjs";

const SITE = "https://danpillay87.github.io/game-table/";
const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

async function main() {
  log("Target:", BASE);
  const browser = await fetch(BASE + "/", { headers: { Accept: BROWSER_ACCEPT }, redirect: "manual" });
  assert(browser.status === 302, `browser gets a redirect, got ${browser.status}`);
  assert(browser.headers.get("location") === SITE, "redirects to the game: " + browser.headers.get("location"));

  for (const accept of [null, "*/*", "application/json"]) {
    const r = await fetch(BASE + "/", { headers: accept ? { Accept: accept } : {}, redirect: "manual" });
    assert(r.status === 200, `Accept ${accept ?? "(none)"} gets 200, got ${r.status}`);
    const j = await r.json();
    assert(j.mcp && j.mcp.endsWith("/mcp") && j.games?.length >= 4, "agents still get the JSON description");
  }

  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "http-test", version: "1" } });
  assert(init.serverInfo?.name === "game-table", "MCP endpoint unchanged");
  const mcpGet = await fetch(BASE + "/mcp", { headers: { Accept: BROWSER_ACCEPT }, redirect: "manual" });
  assert(mcpGet.status === 405, "a browser opening /mcp is not redirected");
  log("PASS");
}
main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
