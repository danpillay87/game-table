// "New version ready" bar. (Any change to a file under web/ or shared/ gives the next build a new id.) The page knows its own build id (<meta name="gt-build">, stamped in by
// scripts/build-site.mjs). version.json is tiny and fetched with no-store so it is always fresh;
// if its build id differs from ours, a big friendly refresh bar appears. Tapping it reloads the
// page on a new URL (?b=<new id>) so neither the page nor its scripts can come from an old cache.
// No service worker, nothing clever. Skipped on the unbuilt dev site (build id "dev") unless the
// page URL has ?build_check=1 (the tests use that).
const mine = document.querySelector('meta[name="gt-build"]')?.content || "dev";
const forced = new URLSearchParams(location.search).has("build_check");
const EVERY_MS = 5 * 60 * 1000;

export const buildId = mine;

async function latest() {
  try {
    const r = await fetch(new URL(`version.json?t=${Date.now()}`, document.baseURI), { cache: "no-store" });
    if (!r.ok) return null;
    const j = await r.json();
    return typeof j.build === "string" && j.build ? j.build : null;
  } catch { return null; }
}

function showBar(id) {
  if (document.getElementById("update-bar")) return;
  // A spectator screen on a wall has nobody to tap the bar: it just reloads onto the new build.
  if (document.body.classList.contains("watching")) {
    try { // never a reload loop: at most one automatic reload every 2 minutes
      const lastAt = Number(sessionStorage.getItem("gt.autoreload") || 0);
      if (Date.now() - lastAt < 120000) return;
      sessionStorage.setItem("gt.autoreload", String(Date.now()));
    } catch {}
    const u = new URL(location.href);
    u.searchParams.set("b", id);
    location.replace(u.toString());
    return;
  }
  const bar = document.createElement("div");
  bar.id = "update-bar";
  bar.className = "update-bar";
  bar.setAttribute("role", "status");
  bar.innerHTML = '<span>New version ready</span><button class="btn small" type="button" data-a="refresh">Tap to refresh</button>';
  bar.querySelector("button").onclick = () => {
    const u = new URL(location.href);
    u.searchParams.set("b", id);
    location.replace(u.toString());
  };
  document.body.append(bar);
}

let checking = false;
export async function checkForUpdate() {
  if (checking || document.getElementById("update-bar")) return;
  if (mine === "dev" && !forced) return;
  checking = true;
  try {
    const id = await latest();
    if (id && id !== mine) showBar(id);
  } finally { checking = false; }
}

setTimeout(checkForUpdate, 1500);
setInterval(checkForUpdate, EVERY_MS);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkForUpdate(); });
window.addEventListener("online", checkForUpdate);
