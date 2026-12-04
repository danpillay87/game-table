// Game Table Worker: REST + websocket API for the web UI, and an MCP endpoint for agents.
import { handleMcp, json, cors, TOOLS, callToolPublic } from "./mcp.js";
import { GAMES, CATALOGUE } from "../../shared/games/index.js";
import { makeRoomCode, normalizeRoomCode, makeToken } from "../../shared/util.js";
import { clientIp, ipTag, logEvent, robotAllowed, adminStatus } from "./security.js";
import { ROBOTS } from "./lobby.js";
import { watchPage } from "./watch.js";

export { Room } from "./room.js";
export { Lobby } from "./lobby.js";
export { Limiter } from "./limiter.js";
export { History } from "./history.js";

// Per client IP, per minute. Generous for a family (a child makes a handful of calls a minute) but
// stops a script. [limit, window ms]. RATE_LIMIT_SCALE multiplies every limit (tests / emergencies).
const LIMITS = {
  create_room: [20, 60000],
  join_room: [40, 60000],
  invite_robot: [20, 60000],
  get_state: [120, 60000],
  wait_for_invite: [40, 60000],
  admin: [6, 60000], // counted BEFORE the key check, so the admin key can't be guessed by brute force
  admin_read: [30, 60000], // history reads (GET only), also counted before the key check
  beacon: [20, 60000], // anonymous page beacons (errors, reconnects, viewport size)
  watch: [150, 60000], // spectator screens: one long-poll every few seconds each; room for a few screens per home
};
const WATCH_IDLE_MS = 10 * 60 * 1000; // /watch/live: a finished match stays on screen this long, then "waiting"

// Robots can't draw, so a robot-vs-robot Guess My Doodle would stall: not offered for referee matches.
const NO_ROBOT_MATCH = new Set(["doodle"]);

function makeApi(env, request) {
  const ip = clientIp(request, env);
  const stub = (code) => env.ROOMS.get(env.ROOMS.idFromName(code));
  return {
    // null = fine; otherwise a friendly "slow down" error to return as the tool result.
    async limit(action) {
      const [limit, windowMs] = LIMITS[action];
      try {
        const scale = Number(env.RATE_LIMIT_SCALE) > 0 ? Number(env.RATE_LIMIT_SCALE) : 1;
        const r = await env.LIMITER.get(env.LIMITER.idFromName(ip)).hit(action, Math.round(limit * scale), windowMs);
        if (r.ok) return null;
        logEvent("rate_limited", { action, ip: await ipTag(ip) });
        return { error: `Too many requests: slow down a little and try again in ${r.retry_after_s} seconds.`, rate_limited: true, retry_after_s: r.retry_after_s };
      } catch (e) {
        logEvent("limiter_error", { action, message: String(e?.message || e).slice(0, 120) });
        return null; // fail open: a broken limiter must never stop a child playing
      }
    },
    robotAllowed: (robot, key) => robotAllowed(env, robot, key),
    async create({ game, kind, name, houseBot }) {
      const lim = await this.limit("create_room");
      if (lim) return lim;
      if (!GAMES[game]) return { error: `Unknown game. Try one of: ${Object.keys(GAMES).join(", ")}.` };
      if (houseBot && GAMES[game].noBot) return { error: "Pebble can't play this one yet. Invite a robot friend instead!" };
      for (let i = 0; i < 12; i++) {
        const code = makeRoomCode(Math.random, String(env.ROOM_CODE_STYLE || "").toLowerCase() === "short" ? "short" : "long");
        const r = await stub(code).init({ code, game, houseBot: !!houseBot, mode: kind });
        if (r.ok) {
          const j = await stub(code).join({ kind, name });
          return { ...j, code, play_url: env.SITE_URL ? `${env.SITE_URL}#/room/${code}` : undefined };
        }
        if (r.error !== "exists") return r;
      }
      return { error: "Couldn't find a free room code. Try again." };
    },
    // Admin: a room with no referee seat; both seats held for the named robots; each robot gets an
    // invite marked from "referee" so its existing invite watcher joins. Rooms still expire as usual.
    async startMatch({ game, robots }) {
      if (!GAMES[game]) return { error: `Unknown game. Try one of: ${Object.keys(GAMES).join(", ")}.` };
      if (NO_ROBOT_MATCH.has(game)) return { error: "Robots can't draw, so Guess My Doodle needs a person. Pick another game." };
      const list = Array.isArray(robots) ? robots.map((r) => String(r || "").toLowerCase()) : [];
      if (list.length !== 2 || new Set(list).size !== 2 || !list.every((r) => ROBOTS.includes(r))) {
        return { error: `A robot match needs exactly two different robots from: ${ROBOTS.join(", ")}.` };
      }
      const watchToken = makeToken();
      for (let i = 0; i < 12; i++) {
        const code = makeRoomCode(Math.random, String(env.ROOM_CODE_STYLE || "").toLowerCase() === "short" ? "short" : "long");
        const r = await stub(code).initMatch({ code, game, robots: list, watchToken });
        if (r.ok) {
          for (const robot of list) await this.lobby().invite(robot, code, "referee");
          try { await this.lobby().recordMatch({ room: code, game, robots: list }); } catch {} // for /watch/live
          logEvent("robot_match_started", { game, robots: list.join("+") });
          const origin = new URL(request.url).origin;
          return {
            ok: true, room: code, game, robots: list, invites_expire_in_s: r.expires_in_s,
            watch_token: watchToken,
            watch_url: `${origin}/watch/${code}?t=${watchToken}`,
            watch_json: `${origin}/api/rooms/${code}?token=${watchToken}`,
          };
        }
        if (r.error !== "exists") return r;
      }
      return { error: "Couldn't find a free room code. Try again." };
    },
    async join(rawCode, opts) {
      const lim = await this.limit("join_room");
      if (lim) return lim;
      const code = normalizeRoomCode(rawCode);
      if (!code) return { error: 'Room codes look like "OTTER-37".' };
      const j = await stub(code).join(opts);
      return j.error ? j : { ...j, code };
    },
    async call(rawCode, fn) {
      const code = normalizeRoomCode(rawCode);
      if (!code) return { error: 'Room codes look like "OTTER-37".' };
      return fn(stub(code));
    },
    stub,
    lobby: () => env.LOBBY.get(env.LOBBY.idFromName("lobby")),
    history: () => env.HISTORY.get(env.HISTORY.idFromName("history")),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors() });
    const api = makeApi(env, request);
    // 429 for a rate-limited reply, 200 otherwise.
    const reply = (r) => json(r, r && r.rate_limited ? 429 : 200);

    if (path === "/mcp") {
      if (request.method === "POST") return handleMcp(request, api);
      if (request.method === "DELETE") return new Response(null, { status: 204, headers: cors() });
      return new Response("This MCP endpoint speaks Streamable HTTP: POST JSON-RPC here.", { status: 405, headers: cors({ Allow: "POST" }) });
    }

    // A person opening the backend in a browser gets sent to the game; agents and curl still get JSON.
    if (path === "/" && request.method === "GET" && (request.headers.get("Accept") || "").includes("text/html") && env.SITE_URL) {
      return new Response(null, { status: 302, headers: { Location: env.SITE_URL, "Cache-Control": "no-store" } });
    }
    if (path === "/" && request.method === "GET") {
      return json({
        name: "Game Table",
        about: "Friendly board games for a child and an AI friend. Agents connect over MCP.",
        mcp: `${url.origin}/mcp`,
        site: env.SITE_URL || null,
        source: env.REPO_URL || null,
        games: CATALOGUE,
        tools: TOOLS.map((t) => t.name),
      });
    }

    if (path === "/api/games") return json({ games: CATALOGUE });

    // Robot status for the home screen: "busy" (in a game someone is playing), "ready" (listening for invites
    // in the last 45 s), else "asleep". No rooms or names are returned.
    if (path === "/api/robots" && request.method === "GET") {
      const lim = await api.limit("get_state");
      if (lim) return reply(lim);
      const pres = await api.lobby().presence().catch(() => ({}));
      const out = {};
      for (const r of ROBOTS) {
        const busy = await api.history().robotBusy(r).catch(() => null);
        out[r] = busy ? "busy" : pres[r] !== null && pres[r] !== undefined && pres[r] < 45000 ? "ready" : "asleep";
      }
      return json({ robots: out });
    }

    // Admin: start a robot-vs-robot match. Not an MCP tool (robots load the public tool list into their
    // brains), so it lives here, behind a Bearer key. No ADMIN_KEY secret set = 404, as if absent.
    if (path === "/api/admin/robot-match") {
      if (!env.ADMIN_KEY) return json({ error: "Not found" }, 404);
      if (request.method !== "POST") return json({ error: "POST only" }, 405);
      const lim = await api.limit("admin");
      if (lim) return reply(lim);
      const auth = await adminStatus(env, request);
      if (auth === "disabled") return json({ error: "Not found" }, 404);
      if (auth !== "ok") { logEvent("admin_denied", { ip: await ipTag(clientIp(request, env)) }); return json({ error: "Forbidden" }, 403); }
      const b = await request.json().catch(() => ({}));
      return reply(await api.startMatch({ game: b.game, robots: b.robots }));
    }

    // Admin: READ-ONLY game history. GET /api/admin/history (recent rooms) and /api/admin/history/<ROOM>.
    // Same Bearer ADMIN_KEY as the robot-match route; no secret set = 404.
    const ah = path.match(/^\/api\/admin\/history(?:\/([^/]+))?$/);
    if (ah) {
      if (!env.ADMIN_KEY) return json({ error: "Not found" }, 404);
      if (request.method !== "GET") return json({ error: "GET only" }, 405);
      const lim = await api.limit("admin_read");
      if (lim) return reply(lim);
      const auth = await adminStatus(env, request);
      if (auth === "disabled") return json({ error: "Not found" }, 404);
      if (auth !== "ok") { logEvent("admin_denied", { ip: await ipTag(clientIp(request, env)) }); return json({ error: "Forbidden" }, 403); }
      const h = api.history();
      if (ah[1]) {
        const code = normalizeRoomCode(decodeURIComponent(ah[1]));
        if (!code) return json({ error: 'Room codes look like "OTTER-37".' }, 400);
        const r = await h.detail(code);
        return json(r, r.ok ? 200 : 404);
      }
      return json(await h.list({ limit: url.searchParams.get("limit") }));
    }

    // Admin: the nightly robot-log copy from the linode (POST {events:[{robot, at, kind, text, room?}]}).
    // The only write into history from outside; same Bearer ADMIN_KEY. The history read route stays GET-only.
    if (path === "/api/admin/ingest") {
      if (!env.ADMIN_KEY) return json({ error: "Not found" }, 404);
      if (request.method !== "POST") return json({ error: "POST only" }, 405);
      const lim = await api.limit("admin_read");
      if (lim) return reply(lim);
      const auth = await adminStatus(env, request);
      if (auth === "disabled") return json({ error: "Not found" }, 404);
      if (auth !== "ok") { logEvent("admin_denied", { ip: await ipTag(clientIp(request, env)) }); return json({ error: "Forbidden" }, 403); }
      const text = await request.text();
      if (text.length > 600000) return json({ error: "Too big: send at most 2000 events at a time." }, 413);
      let b; try { b = JSON.parse(text); } catch { return json({ error: "Send JSON." }, 400); }
      return json(await api.history().ingest(b.events));
    }

    // Anonymous page beacon from shell.js: {room?, kind: error|reconnect|gaveup|viewport, msg?, w?, h?}.
    // Sent with navigator.sendBeacon (text/plain, so no CORS preflight). Rate limited per IP; always 204.
    if (path === "/api/beacon" && request.method === "POST") {
      const lim = await api.limit("beacon");
      if (lim) return new Response(null, { status: 429, headers: cors() });
      const text = (await request.text().catch(() => "")).slice(0, 2000);
      let b = {};
      try { b = JSON.parse(text) || {}; } catch {}
      const code = b.room ? normalizeRoomCode(String(b.room)) : null;
      try { await api.history().beacon(code, { kind: String(b.kind || ""), msg: b.msg, w: b.w, h: b.h }); } catch {}
      return new Response(null, { status: 204, headers: cors() });
    }

    // Spectator screen data (the site's #/watch/live and #/watch/<room> pages). Robot matches only,
    // public information only, no token needed. Long-polls; ?since=<version>&viewer=<random id>.
    if (path === "/api/watch/live" && request.method === "GET") {
      const lim = await api.limit("watch");
      if (lim) return reply(lim);
      const latest = await api.lobby().latestMatch().catch(() => null);
      if (!latest) return json({ mode: "idle", last: null });
      const same = url.searchParams.get("room") === latest.room;
      const r = await api.stub(latest.room).spectate({
        since: same ? url.searchParams.get("since") : -1, timeoutMs: 10000, viewer: url.searchParams.get("viewer"),
      }).catch(() => ({ error: "gone" }));
      const idleAfter = Number(env.WATCH_IDLE_MS) > 0 ? Number(env.WATCH_IDLE_MS) : WATCH_IDLE_MS;
      if (r.busy) {
        const done = (r.status === "finished" && Date.now() - Date.parse(r.updated_at) > idleAfter) || (r.status === "waiting_for_players" && !r.reserved);
        return done ? json({ mode: "idle", last: null }) : json({ mode: "busy", error: r.error }, 503);
      }
      if (!r.ok) return json({ mode: "idle", last: null });
      const s = r.state;
      const stale = s.status === "finished" && Date.now() - Date.parse(s.updated_at) > idleAfter;
      const neverStarted = s.status === "waiting_for_players" && !s.robots_still_reserved.length;
      if (stale || neverStarted) {
        return json({ mode: "idle", last: stale ? { room: s.room, game_title: s.game_title, winner: s.winner, draw: s.draw, players: s.players.map((p) => p && p.name) } : null });
      }
      return json({ mode: "match", room: s.room, viewers: r.viewers, state: s });
    }
    let wr = path.match(/^\/api\/watch\/room\/([^/]+)$/);
    if (wr && request.method === "GET") {
      const lim = await api.limit("watch");
      if (lim) return reply(lim);
      const r = await api.call(decodeURIComponent(wr[1]), (rm) => rm.spectate({
        since: url.searchParams.get("since"), timeoutMs: 20000, viewer: url.searchParams.get("viewer"),
      })).catch(() => ({ error: "gone" }));
      if (r.busy) return json({ mode: "busy", error: r.error }, 503);
      if (!r.ok) return json({ error: "Nothing to watch here: the match has finished and its room has closed, or this isn't a robot match." }, 404);
      return json({ mode: "match", room: r.state.room, viewers: r.viewers, state: r.state });
    }
    // /watch/live and /watch/<room> with no watch token: the big-screen spectator page on the site.
    if (request.method === "GET" && env.SITE_URL && !url.searchParams.get("t")) {
      const sw = path.match(/^\/watch\/([^/]+)$/);
      if (sw) {
        const target = sw[1].toLowerCase() === "live" ? "live" : encodeURIComponent(normalizeRoomCode(decodeURIComponent(sw[1])) || "live");
        return new Response(null, { status: 302, headers: { Location: `${env.SITE_URL}#/watch/${target}`, "Cache-Control": "no-store" } });
      }
    }

    // The referee's read-only watch page for a robot match (needs the match's watch token).
    let w = path.match(/^\/watch\/([^/]+)$/);
    if (w && request.method === "GET") {
      const lim = await api.limit("get_state");
      if (lim) return new Response("Slow down a little.", { status: 429, headers: { "Content-Type": "text/plain" } });
      const t = url.searchParams.get("t") || "";
      const r = t ? await api.call(decodeURIComponent(w[1]), (rm) => rm.getState(t)) : { error: "no token" };
      return watchPage(r && r.state && r.state.watching ? r.state : null);
    }

    // The MCP tools as plain function definitions, for voice models / bridges that call functions
    // rather than speaking MCP (e.g. Gemini Live). POST /api/call {name, arguments} runs one.
    if (path === "/api/tools") {
      const fmt = url.searchParams.get("format") || "mcp";
      const strip = (schema) => JSON.parse(JSON.stringify(schema, (k, v) => (k === "default" || k === "maxLength" ? undefined : v)));
      if (fmt === "openai") return json({ tools: TOOLS.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.inputSchema })) });
      if (fmt === "gemini") {
        // Gemini function declarations use a subset of OpenAPI schema: no anyOf, no empty objects.
        const decl = TOOLS.map((t) => {
          const params = strip(t.inputSchema);
          for (const [k, v] of Object.entries(params.properties || {})) {
            if (v.anyOf) params.properties[k] = { type: "string", description: `${v.description || ""} Plain text like "B7" or "e4", or JSON text for object moves, e.g. {"guess":"cat"}.`.trim() };
          }
          const d = { name: t.name, description: t.description };
          if (Object.keys(params.properties || {}).length) d.parameters = params;
          return d;
        });
        return json({ function_declarations: decl });
      }
      return json({ tools: TOOLS });
    }
    if (path === "/api/call" && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      const r = await callToolPublic(b.name, b.arguments || {}, api);
      if (r && r.png) { const { png, ...rest } = r; return json({ ...rest, png_base64: png }); }
      return reply(r);
    }

    // Browser (human) endpoints. Humans pick a preset animal name; they never type text.
    if (path === "/api/rooms" && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      return reply(await api.create({ game: b.game, kind: "human", name: b.name, houseBot: b.house_bot }));
    }
    let m = path.match(/^\/api\/rooms\/([^/]+)\/join$/);
    if (m && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      return reply(await api.join(decodeURIComponent(m[1]), { kind: "human", name: b.name, token: b.token }));
    }
    m = path.match(/^\/api\/rooms\/([^/]+)$/);
    if (m && request.method === "GET") {
      const lim = await api.limit("get_state");
      if (lim) return reply(lim);
      return json(await api.call(decodeURIComponent(m[1]), (r) => r.getState(url.searchParams.get("token"))));
    }
    m = path.match(/^\/api\/rooms\/([^/]+)\/ideas$/);
    if (m && request.method === "GET") {
      return json(await api.call(decodeURIComponent(m[1]), (r) => r.ideas(url.searchParams.get("token"), { max: 60, maxLen: 6 })));
    }
    m = path.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (m) {
      const code = normalizeRoomCode(decodeURIComponent(m[1]));
      if (!code) return new Response("Bad room code", { status: 400 });
      return api.stub(code).fetch(request);
    }

    return json({ error: "Not found" }, 404);
  },
};
