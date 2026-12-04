// The referee's watch page for a robot-vs-robot match: plain HTML, refreshes itself every 4 s.
// Shows only the read-only watch view (no seat tokens, no hidden boards). Everything is escaped.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer", // the page URL carries the watch token
  "X-Robots-Tag": "noindex",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
};

export function watchPage(v) {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex">${v && v.status !== "finished" ? '<meta http-equiv="refresh" content="4">' : ""}`
    + `<title>Game Table - robot match</title><style>body{font:16px/1.45 system-ui,sans-serif;max-width:40rem;margin:1.5rem auto;padding:0 1rem;color:#222}`
    + `h1{font-size:1.3rem}li{margin:.2rem 0}.muted{color:#777}.box{background:#f4f1fb;border-radius:10px;padding:.6rem .9rem;margin:.6rem 0}</style></head><body>`;
  if (!v) {
    return new Response(`${head}<h1>Nothing to watch</h1><p>This watch link is wrong, or the room has closed (rooms close after 2 quiet hours).</p></body></html>`, { status: 404, headers: HEADERS });
  }
  const seat = (p, i) => (p ? `${esc(p.name)} <span class="muted">(${p.connected === false ? "not seen for a while" : "seated"}, score ${esc(p.score)})</span>` : `<span class="muted">empty seat ${i + 1}</span>`);
  const status = v.status === "finished"
    ? `Finished: ${v.winner ? `${esc(v.winner.name)} won` : "a draw"}.`
    : v.status === "playing" ? `Playing. Waiting on: ${esc(v.waiting_on.join(" and ") || "nobody")}.`
    : `Waiting for robots to sit down${v.robots_still_reserved.length ? `: still expecting ${esc(v.robots_still_reserved.join(", "))}` : ""}.`;
  const body = `<h1>${esc(v.game_title)} - room ${esc(v.room)}</h1>`
    + `<div class="box">${status}</div>`
    + `<h2>Players</h2><ul>${v.players.map((p, i) => `<li>${seat(p, i)}</li>`).join("")}</ul>`
    + `<h2>Recent moves</h2><ul>${v.recent.map((t) => `<li>${esc(t)}</li>`).join("") || '<li class="muted">nothing yet</li>'}</ul>`
    + (v.speech.length ? `<h2>Said</h2><ul>${v.speech.map((s) => `<li>${esc(v.players[s.seat]?.name || "?")}: ${esc(s.text)}</li>`).join("")}</ul>` : "")
    + `<p class="muted">Round ${esc(v.round)}. Refreshes every few seconds. Room closes ${esc(v.expires_at)} (UTC) at the latest.</p></body></html>`;
  return new Response(head + body, { status: 200, headers: HEADERS });
}
