// Game Table Worker: REST + websocket API for the web UI, and an MCP endpoint for agents.
import { handleMcp, json, cors, TOOLS, callToolPublic } from "./mcp.js";
import { GAMES, CATALOGUE } from "../../shared/games/index.js";
import { makeRoomCode, normalizeRoomCode } from "../../shared/util.js";

export { Room } from "./room.js";
export { Lobby } from "./lobby.js";

function makeApi(env) {
  const stub = (code) => env.ROOMS.get(env.ROOMS.idFromName(code));
  return {
    async create({ game, kind, name, houseBot }) {
      if (!GAMES[game]) return { error: `Unknown game. Try one of: ${Object.keys(GAMES).join(", ")}.` };
      if (houseBot && GAMES[game].noBot) return { error: "Pebble can't play this one yet. Invite a robot friend instead!" };
      for (let i = 0; i < 12; i++) {
        const code = makeRoomCode();
        const r = await stub(code).init({ code, game, houseBot: !!houseBot });
        if (r.ok) {
          const j = await stub(code).join({ kind, name });
          return { ...j, code, play_url: env.SITE_URL ? `${env.SITE_URL}#/room/${code}` : undefined };
        }
        if (r.error !== "exists") return r;
      }
      return { error: "Couldn't find a free room code. Try again." };
    },
    async join(rawCode, opts) {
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
    const api = makeApi(env);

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
      return json(r);
    }

    // Browser (human) endpoints. Humans pick a preset animal name; they never type text.
    if (path === "/api/rooms" && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      return json(await api.create({ game: b.game, kind: "human", name: b.name, houseBot: b.house_bot }));
    }
    let m = path.match(/^\/api\/rooms\/([^/]+)\/join$/);
    if (m && request.method === "POST") {
      const b = await request.json().catch(() => ({}));
      return json(await api.join(decodeURIComponent(m[1]), { kind: "human", name: b.name, token: b.token }));
    }
    m = path.match(/^\/api\/rooms\/([^/]+)$/);
    if (m && request.method === "GET") {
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
