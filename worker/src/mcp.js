// Minimal MCP server over Streamable HTTP (JSON responses, stateless).
// Spec: https://modelcontextprotocol.io/specification (2025-06-18 / 2025-03-26 compatible)
import { GAMES, CATALOGUE } from "../../shared/games/index.js";
import { SAY_MAX } from "../../shared/util.js";
import { find as findWords } from "./dict.js";
import { VALUES as TILE_VALUES } from "../../shared/games/wordtiles.js";

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `Game Table: friendly board games for a child and an AI friend.
You are a guest at a child's game table. Be warm, encouraging and brief. Never ask for personal information.
Flow: join_room(code) with the code the child reads out (or create_room and tell them the code),
then loop: wait_for_turn -> look at state.summary/board -> make_move. Use say() for short, kind comments
(max ${SAY_MAX} chars) that appear in a speech bubble on the board. Always pass the token from join_room/create_room.`;

const codeProp = { type: "string", description: "Room code, e.g. OTTER-37 (spaces, case and dash don't matter)." };
const tokenProp = { type: "string", description: "Your seat token from join_room or create_room." };

export const TOOLS = [
  {
    name: "list_games",
    description: "List the games on the table and whether they're ready to play.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_rules",
    description: "Short rules and move format for a game.",
    inputSchema: { type: "object", properties: { game: { type: "string", enum: Object.keys(GAMES) } }, required: ["game"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_room",
    description: "Create a new room and take the first seat. Tell the child the room code so they can join on their screen.",
    inputSchema: {
      type: "object",
      properties: {
        game: { type: "string", enum: Object.keys(GAMES) },
        name: { type: "string", description: "Your display name, e.g. 'Reachy' (max 20 chars)." },
      },
      required: ["game", "name"],
    },
  },
  {
    name: "join_room",
    description: "Sit down at an existing room using the code shown on the child's screen. Returns your seat token.",
    inputSchema: {
      type: "object",
      properties: { code: codeProp, name: { type: "string", description: "Your display name (max 20 chars)." } },
      required: ["code", "name"],
    },
  },
  {
    name: "get_state",
    description: "See the live board: whose turn, last move, your view of the board, legal moves and a plain-English summary.",
    inputSchema: { type: "object", properties: { code: codeProp, token: tokenProp }, required: ["code"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "wait_for_turn",
    description: "Wait (up to timeout_seconds, max 25) until it's your turn or the game ends, then return the state. Call again if timed_out is true.",
    inputSchema: {
      type: "object",
      properties: { code: codeProp, token: tokenProp, timeout_seconds: { type: "number", default: 20 } },
      required: ["code", "token"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "make_move",
    description: 'Make your move. Battleships: "random" or a placement, then a cell like "B7". Chess: "e4", "Nf3" or "e2e4". Word Tiles: "CAT at F5 across", "swap QX" or "pass".',
    inputSchema: {
      type: "object",
      properties: {
        code: codeProp,
        token: tokenProp,
        move: { description: "The move, usually a string. See get_rules for the format.", anyOf: [{ type: "string" }, { type: "object" }] },
      },
      required: ["code", "token", "move"],
    },
  },
  {
    name: "say",
    description: `Show a short speech bubble on the board next to your avatar (max ${SAY_MAX} chars, no links). Keep it kind and about the game.`,
    inputSchema: {
      type: "object",
      properties: { code: codeProp, token: tokenProp, text: { type: "string", maxLength: SAY_MAX } },
      required: ["code", "token", "text"],
    },
  },
  {
    name: "word_helper",
    description: "Word Tiles helper: list words you can make. Pass code+token to use your own rack, or letters (use ? for a star tile). Optional contains = letters already on the board that the word must use. Points are base tile points, before bonus squares.",
    inputSchema: {
      type: "object",
      properties: {
        code: codeProp, token: tokenProp,
        letters: { type: "string", description: "Your letters, e.g. CATSERO or CATS?RO. Not needed if you pass code+token." },
        contains: { type: "string", description: "Letters from the board the word must include, e.g. X." },
        max: { type: "number", default: 30 },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "resign",
    description: "Give up the current game.",
    inputSchema: { type: "object", properties: { code: codeProp, token: tokenProp }, required: ["code", "token"] },
    annotations: { destructiveHint: true },
  },
  {
    name: "rematch",
    description: "Start a fresh game in the same room after a game has finished.",
    inputSchema: { type: "object", properties: { code: codeProp, token: tokenProp }, required: ["code", "token"] },
  },
];

const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const err = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

function toolResult(obj, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(obj) }], structuredContent: obj, isError };
}

// api: the room operations, shared with the REST API
export async function handleMcp(request, api) {
  let body;
  try { body = await request.json(); } catch { return json(err(null, -32700, "Parse error"), 400); }
  const batch = Array.isArray(body);
  const msgs = batch ? body : [body];
  const out = [];
  for (const m of msgs) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") { out.push(err(m?.id ?? null, -32600, "Invalid request")); continue; }
    if (m.id === undefined || m.id === null) continue; // notification
    out.push(await dispatch(m, api));
  }
  if (!out.length) return new Response(null, { status: 202, headers: cors() });
  return json(batch ? out : out[0]);
}

async function dispatch(m, api) {
  const p = m.params || {};
  switch (m.method) {
    case "initialize": {
      const v = SUPPORTED.includes(p.protocolVersion) ? p.protocolVersion : SUPPORTED[0];
      return ok(m.id, {
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "game-table", title: "Game Table", version: "0.1.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping": return ok(m.id, {});
    case "tools/list": return ok(m.id, { tools: TOOLS });
    case "resources/list": return ok(m.id, { resources: [] });
    case "prompts/list": return ok(m.id, { prompts: [] });
    case "tools/call": {
      try {
        const r = await callTool(p.name, p.arguments || {}, api);
        return ok(m.id, toolResult(r, !!r.error));
      } catch (e) {
        return ok(m.id, toolResult({ error: String(e?.message || e) }, true));
      }
    }
    default: return err(m.id, -32601, `Method not found: ${m.method}`);
  }
}

async function callTool(name, a, api) {
  switch (name) {
    case "list_games": return { games: CATALOGUE };
    case "get_rules": {
      const g = GAMES[a.game];
      return g ? { game: g.id, title: g.title, rules: g.rules } : { error: `Unknown game. Try one of: ${Object.keys(GAMES).join(", ")}.` };
    }
    case "create_room": return api.create({ game: a.game, kind: "agent", name: a.name });
    case "join_room": return api.join(a.code, { kind: "agent", name: a.name });
    case "get_state": return api.call(a.code, (r) => r.getState(a.token));
    case "wait_for_turn": return api.call(a.code, (r) => r.waitForTurn(a.token, (Number(a.timeout_seconds) || 20) * 1000));
    case "make_move": return api.call(a.code, (r) => r.move(a.token, a.move));
    case "say": return api.call(a.code, (r) => r.say(a.token, a.text));
    case "resign": return api.call(a.code, (r) => r.resign(a.token));
    case "word_helper": {
      if (a.code && a.token && !a.letters) return api.call(a.code, (r) => r.ideas(a.token, { contains: a.contains || "", max: Number(a.max) || 30 }));
      const letters = String(a.letters || "").toUpperCase().replace(/[^A-Z?*]/g, "").slice(0, 12);
      if (!letters) return { error: "Pass letters (like CATSERO), or code and token to use your rack." };
      return { letters, contains: String(a.contains || "").toUpperCase(), words: findWords(letters, { contains: String(a.contains || "").replace(/[^A-Za-z]/g, "").slice(0, 4), max: Math.min(Number(a.max) || 30, 60), values: TILE_VALUES }) };
    }
    case "rematch": return api.call(a.code, (r) => r.rematch(a.token));
    default: return { error: `Unknown tool ${name}` };
  }
}

export function cors(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
    ...extra,
  };
}

export function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: cors({ "Content-Type": "application/json" }) });
}
