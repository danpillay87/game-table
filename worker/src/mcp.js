// Minimal MCP server over Streamable HTTP (JSON responses, stateless).
// Spec: https://modelcontextprotocol.io/specification (2025-06-18 / 2025-03-26 compatible)
import { GAMES, CATALOGUE } from "../../shared/games/index.js";
import { SAY_MAX } from "../../shared/util.js";
import { find as findWords } from "./dict.js";
import { VALUES as TILE_VALUES } from "../../shared/games/wordtiles.js";
import { ROBOTS } from "./lobby.js";
import { normalizeRoomCode } from "../../shared/util.js";

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = `Game Table: friendly board games for a child and an AI friend.
You are a guest at a child's game table. Be warm, encouraging and brief. Never ask for personal information.
Flow: join_room(code) with the code the child reads out (or create_room and tell them the code),
then loop: wait_for_update(since = state.version) -> react to what changed (comment on the child's move with
say, or make your move when state.turn_signal.whose is "you") -> repeat. wait_for_turn is a simpler loop that only
returns on your turn. say() shows a short, kind bubble (max ${SAY_MAX} chars); a new say replaces the last one.
A change of type "hush" means the child tapped your bubble: stop speaking aloud and listen (stop_talking takes the
bubble down). Always pass the token from join_room/create_room.`;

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
    name: "wait_for_update",
    description: "Wait (up to 25 s) for ANYTHING to change since `since` (the `version` from your last state): the child moved, joined, left, or tapped your speech bubble (change type \"hush\": stop talking and listen). Returns the changes and the new state. Use it to react to the board, not only on your turn.",
    inputSchema: {
      type: "object",
      properties: {
        code: codeProp, token: tokenProp,
        since: { type: "number", description: "The version from your last state. Omit to wait for the next change." },
        timeout_seconds: { type: "number", default: 20 },
      },
      required: ["code", "token"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "invite_robot",
    description: "Invite a robot to a room (the child's Invite button uses this). The invite lasts 10 minutes; one pending invite per robot, newest wins.",
    inputSchema: {
      type: "object",
      properties: { room: codeProp, robot: { type: "string", enum: ROBOTS, description: "Which robot to invite." } },
      required: ["room", "robot"],
    },
  },
  {
    name: "wait_for_invite",
    description: "Robots: wait (long-poll, up to 25 s) for someone to invite you to a room. Returns {room: \"LYNX-46\"} the moment an invite exists and consumes it (delivered once), or {room: null} on timeout: just call again. Then join_room with that code.",
    inputSchema: {
      type: "object",
      properties: { robot: { type: "string", enum: ROBOTS }, timeout_s: { type: "number", default: 25, description: "Seconds to wait, max 25." } },
      required: ["robot"],
    },
  },
  {
    name: "make_move",
    description: 'Make your move. Battleships: "random" or a placement, then a cell like "B7". Chess: "e4", "Nf3" or "e2e4". Word Tiles: "CAT at F5 across", "swap QX" or "pass". Guess My Doodle (freeform): {"guess":"any words"} (or plain text), the drawer says {"accept":true}, optional {"word":"cat"}, {"next":"pass"} passes the pen. Animal, Vegetable or Mineral: thinker {"secret":"a giraffe"}, {"category":"animal"}, {"answer":"yes|no|sometimes|dont_know"}, {"verdict":"right|wrong"}; asker {"ask":"Is it big?"}, {"guess":"a giraffe"}; either {"next":true}. See get_rules for every move.',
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
    name: "get_drawing",
    description: "Guess My Doodle: look at the drawing on the canvas. Returns a small PNG image plus the stroke list (points on a 0-100 canvas).",
    inputSchema: { type: "object", properties: { code: codeProp, token: tokenProp }, required: ["code", "token"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "stop_talking",
    description: "Take your speech bubble down right away (for example when the child starts talking). A new say() also replaces the old bubble.",
    inputSchema: { type: "object", properties: { code: codeProp, token: tokenProp }, required: ["code", "token"] },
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
        if (r && r.png) {
          // Image content for vision models, plus the same data as text for everyone else.
          const { png, ...rest } = r;
          return ok(m.id, { content: [{ type: "image", data: png, mimeType: "image/png" }, { type: "text", text: JSON.stringify(rest) }], structuredContent: rest, isError: false });
        }
        return ok(m.id, toolResult(r, !!r.error));
      } catch (e) {
        return ok(m.id, toolResult({ error: String(e?.message || e) }, true));
      }
    }
    default: return err(m.id, -32601, `Method not found: ${m.method}`);
  }
}

// Function-calling models (e.g. Gemini) send object moves as JSON text: accept both.
function parseMoveArg(move) {
  if (typeof move === "string" && /^\s*[[{]/.test(move)) {
    try { return JSON.parse(move); } catch { /* fall through: treat as plain text */ }
  }
  return move;
}

export async function callToolPublic(name, a, api) {
  return callTool(name, a, api);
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
    case "wait_for_update": return api.call(a.code, (r) => r.waitForUpdate(a.token, a.since, (Number(a.timeout_seconds) || 20) * 1000));
    case "stop_talking": return api.call(a.code, (r) => r.stopTalking(a.token));
    case "get_drawing": return api.call(a.code, (r) => r.drawing(a.token));
    case "make_move": return api.call(a.code, (r) => r.move(a.token, parseMoveArg(a.move)));
    case "say": return api.call(a.code, (r) => r.say(a.token, a.text));
    case "resign": return api.call(a.code, (r) => r.resign(a.token));
    case "word_helper": {
      if (a.code && a.token && !a.letters) return api.call(a.code, (r) => r.ideas(a.token, { contains: a.contains || "", max: Number(a.max) || 30 }));
      const letters = String(a.letters || "").toUpperCase().replace(/[^A-Z?*]/g, "").slice(0, 12);
      if (!letters) return { error: "Pass letters (like CATSERO), or code and token to use your rack." };
      return { letters, contains: String(a.contains || "").toUpperCase(), words: findWords(letters, { contains: String(a.contains || "").replace(/[^A-Za-z]/g, "").slice(0, 4), max: Math.min(Number(a.max) || 30, 60), values: TILE_VALUES }) };
    }
    case "invite_robot": {
      const robot = String(a.robot || "").toLowerCase();
      if (!ROBOTS.includes(robot)) return { error: `Unknown robot. Try one of: ${ROBOTS.join(", ")}.` };
      const code = normalizeRoomCode(a.room);
      if (!code) return { error: "No room with that code" };
      const there = await api.call(code, (r) => r.exists());
      if (!there || !there.ok) return { error: "No room with that code" };
      return api.lobby().invite(robot, code);
    }
    case "wait_for_invite": {
      const robot = String(a.robot || "").toLowerCase();
      if (!ROBOTS.includes(robot)) return { error: `Unknown robot. Try one of: ${ROBOTS.join(", ")}.` };
      const t = Number(a.timeout_s);
      return api.lobby().waitForInvite(robot, (Number.isFinite(t) && t > 0 ? t : 25) * 1000);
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
