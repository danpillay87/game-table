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

// Per client IP, per minute. Generous for a family (a child makes a handful of calls a minute) but
// stops a script. [limit, window ms]. RATE_LIMIT_SCALE multiplies every limit (tests / emergencies).
const LIMITS = {
  create_room: [20, 60000],
  join_room: [40, 60000],
  invite_robot: [20, 60000],
  get_state: [120, 60000],
  wait_for_invite: [40, 60000],
  admin: [6, 60000], // counted BEFORE the key check, so the admin key can't be guessed by brute force
};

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
        const r = await stub(code).init({ code, game, houseBot: !!houseBot });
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
