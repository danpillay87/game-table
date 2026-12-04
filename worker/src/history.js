// Game history: one shared Durable Object (SQLite) holding a SHORT record of each room, for Dan to read
// back through the admin route (GET /api/admin/history, Bearer ADMIN_KEY). Read-only from outside.
//
// What a room record holds: game, room code, created / ended times, players as display name + role
// (human, pebble, reachy, coglet, agent), move count and the time of each move, the result of each
// round, reconnect count, a few error lines, and the tiny anonymous client beacons (errors, reconnects,
// viewport size) sent by the page. Nothing else: no seat tokens, no keys, no IPs, no board contents.
// The only names are the preset animal names children pick and the robots' names.
//
// Retention: rooms older than RETAIN_MS are dropped, and never more than MAX_ROOMS are kept (oldest go
// first). Room-less beacons (e.g. the lobby) go in a small capped site_events table.
import { DurableObject } from "cloudflare:workers";

export const RETAIN_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_ROOMS = 500;
const MAX_MOVE_TIMES = 600;
const MAX_ERRORS = 20;
const MAX_CLIENT = 40;
const MAX_SITE_EVENTS = 500;

// Strip anything that could carry a secret or be long and noisy: URLs, token=..., long ids.
export function scrub(s, max = 160) {
  return String(s ?? "")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/wss?:\/\/\S+/gi, "[url]")
    .replace(/(token|key|t)=([^&\s"']+)/gi, "$1=[x]")
    .replace(/Bearer\s+\S+/gi, "Bearer [x]")
    .replace(/[A-Za-z0-9_-]{20,}/g, "[id]")
    .replace(/[\u0000-\u001f]+/g, " ")
    .trim()
    .slice(0, max);
}

// Role of a seat from what the Room knows about it.
export function roleOf(seat) {
  if (!seat) return null;
  if (seat.kind === "human") return "human";
  if (seat.kind === "bot") return "pebble";
  const n = String(seat.name || "").toLowerCase();
  if (n.startsWith("reachy")) return "reachy";
  if (n.startsWith("coglet")) return "coglet";
  return "agent";
}

export class History extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, created_at INTEGER, updated_at INTEGER, doc TEXT)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS rooms_created ON rooms(created_at)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS site_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, kind TEXT, detail TEXT)`);
  }

  get retainMs() { return Number(this.env.HISTORY_RETAIN_MS) > 0 ? Number(this.env.HISTORY_RETAIN_MS) : RETAIN_MS; }
  get maxRooms() { return Number(this.env.HISTORY_MAX_ROOMS) > 0 ? Number(this.env.HISTORY_MAX_ROOMS) : MAX_ROOMS; }

  load(code) {
    const row = this.sql.exec(`SELECT doc FROM rooms WHERE code = ?`, code).toArray()[0];
    return row ? JSON.parse(row.doc) : null;
  }
  store(doc) {
    doc.updated_at = Date.now();
    this.sql.exec(`INSERT INTO rooms (code, created_at, updated_at, doc) VALUES (?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET updated_at = excluded.updated_at, doc = excluded.doc`,
      doc.room, doc.created_at, doc.updated_at, JSON.stringify(doc));
  }
  prune() {
    this.sql.exec(`DELETE FROM rooms WHERE created_at < ?`, Date.now() - this.retainMs);
    this.sql.exec(`DELETE FROM rooms WHERE code NOT IN (SELECT code FROM rooms ORDER BY created_at DESC LIMIT ?)`, this.maxRooms);
    this.sql.exec(`DELETE FROM site_events WHERE at < ?`, Date.now() - this.retainMs);
    this.sql.exec(`DELETE FROM site_events WHERE id NOT IN (SELECT id FROM site_events ORDER BY id DESC LIMIT ?)`, MAX_SITE_EVENTS);
  }

  // One call per room event, from the Room Durable Object. `ev` is one of:
  //   {type:"created", game, mode}           mode: "human" | "pebble" | "robot_match" | "agent"
  //   {type:"player", seat, name, role}
  //   {type:"move", seat}
  //   {type:"finished", round, winner_seat, winner, draw}
  //   {type:"rematch", round}
  //   {type:"reconnect", seat, via}
  //   {type:"error", src, msg}
  //   {type:"closed", why}
  async record(code, ev) {
    const now = Date.now();
    let doc = this.load(code);
    if (!doc) {
      if (ev.type !== "created") return { ok: false, unknown: true }; // only a create starts a record
      doc = {
        room: code, game: ev.game, mode: ev.mode || null, created_at: now, ended_at: null, closed_at: null,
        players: [null, null], moves: 0, move_times: [], rounds: [], round: 1,
        reconnects: 0, errors: [], error_count: 0, client: [],
      };
      this.store(doc);
      this.prune();
      return { ok: true };
    }
    switch (ev.type) {
      case "player":
        if (ev.seat === 0 || ev.seat === 1) doc.players[ev.seat] = { name: scrub(ev.name, 24), role: ev.role || null };
        break;
      case "move":
        doc.moves++;
        if (doc.move_times.length < MAX_MOVE_TIMES) doc.move_times.push([now - doc.created_at, ev.seat ?? null]);
        break;
      case "finished":
        doc.ended_at = now;
        doc.rounds.push({ round: ev.round, ended_at: now, moves: doc.moves, winner_seat: ev.winner_seat ?? null, winner: ev.winner ? scrub(ev.winner, 24) : null, draw: !!ev.draw });
        if (doc.rounds.length > 20) doc.rounds.splice(0, doc.rounds.length - 20);
        break;
      case "rematch":
        doc.round = ev.round;
        break;
      case "reconnect":
        doc.reconnects++;
        break;
      case "error":
        doc.error_count++;
        if (doc.errors.length < MAX_ERRORS) doc.errors.push({ at: now, src: scrub(ev.src, 16), msg: scrub(ev.msg) });
        break;
      case "closed":
        doc.closed_at = now;
        doc.closed_why = scrub(ev.why, 40);
        break;
      default:
        return { ok: false };
    }
    this.store(doc);
    return { ok: true };
  }

  // Anonymous page beacon. Goes on the room's record only if that room is already recorded (so a beacon
  // can never create a row), otherwise into site_events.
  async beacon(code, b) {
    const now = Date.now();
    const kind = ["error", "reconnect", "gaveup", "viewport", "shown_error"].includes(b.kind) ? b.kind : null;
    if (!kind) return { ok: false };
    const item = { at: now, kind };
    if (b.msg) item.msg = scrub(b.msg, 160);
    if (kind === "viewport" || b.w) { item.w = clampInt(b.w); item.h = clampInt(b.h); }
    const doc = code ? this.load(code) : null;
    if (doc) {
      if (doc.client.length >= MAX_CLIENT) return { ok: true, dropped: true };
      doc.client.push(item);
      if (kind === "reconnect") doc.client_reconnects = (doc.client_reconnects || 0) + 1;
      this.store(doc);
      return { ok: true };
    }
    this.sql.exec(`INSERT INTO site_events (at, kind, detail) VALUES (?, ?, ?)`, now, kind, JSON.stringify(item));
    this.prune();
    return { ok: true };
  }

  // Is this robot in a game someone is actively playing (a move in the last `activeMs`, not finished since)?
  // Returns the room code or null. Used to answer "Reachy is busy in another game" instead of an invite that
  // would just sit unanswered. Only robot names and timing: nothing about who is playing.
  async robotBusy(robot, { exceptCode = null, activeMs = 120000 } = {}) {
    const now = Date.now();
    const rows = this.sql.exec(`SELECT doc FROM rooms WHERE updated_at > ? ORDER BY updated_at DESC LIMIT 50`, now - 15 * 60000).toArray();
    for (const r of rows) {
      const d = JSON.parse(r.doc);
      if (d.room === exceptCode || !d.players.some((p) => p && p.role === robot)) continue;
      const last = d.move_times.length ? d.created_at + d.move_times[d.move_times.length - 1][0] : 0;
      const endedAfter = d.ended_at && d.ended_at >= last;
      if (last && now - last < activeMs && !endedAfter && !d.closed_at) return d.room;
    }
    return null;
  }

  // ----- admin reads -----
  async list({ limit = 50 } = {}) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const rows = this.sql.exec(`SELECT doc FROM rooms ORDER BY created_at DESC LIMIT ?`, n).toArray();
    const total = this.sql.exec(`SELECT COUNT(*) AS c FROM rooms`).toArray()[0].c;
    const site = this.sql.exec(`SELECT detail FROM site_events ORDER BY id DESC LIMIT 30`).toArray().map((r) => withIso(JSON.parse(r.detail)));
    return {
      ok: true, total_rooms: total, retention: { days: Math.round(this.retainMs / 864e5), max_rooms: this.maxRooms },
      rooms: rows.map((r) => summary(JSON.parse(r.doc))),
      site_events: site,
    };
  }

  async detail(code) {
    const doc = this.load(code);
    if (!doc) return { ok: false, error: "No history for that room (never recorded, or older than the retention window)." };
    const t0 = doc.created_at;
    return {
      ok: true,
      ...summary(doc),
      rounds: doc.rounds.map((r) => ({ ...r, ended_at: iso(r.ended_at) })),
      move_times: doc.move_times.map(([dt, seat]) => ({ at: iso(t0 + dt), seat, player: doc.players[seat]?.name ?? null })),
      error_log: doc.errors.map((e) => ({ ...e, at: iso(e.at) })),
      client: doc.client.map(withIso),
      closed_why: doc.closed_why || null,
    };
  }
}

function clampInt(v) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, 0), 20000) : null; }
function iso(ms) { return ms ? new Date(ms).toISOString() : null; }
function withIso(e) { return { ...e, at: iso(e.at) }; }

function summary(doc) {
  const last = doc.rounds[doc.rounds.length - 1] || null;
  const result = last ? (last.draw ? "draw" : last.winner ? `${last.winner} won` : "finished") : doc.closed_at ? "abandoned" : "in progress";
  return {
    room: doc.room, game: doc.game, mode: doc.mode,
    created_at: iso(doc.created_at), ended_at: iso(doc.ended_at), closed_at: iso(doc.closed_at), updated_at: iso(doc.updated_at),
    players: doc.players.map((p) => p && { name: p.name, role: p.role }),
    moves: doc.moves, rounds_played: doc.rounds.length, result,
    reconnects: doc.reconnects, client_reconnects: doc.client_reconnects || 0, errors: doc.error_count,
  };
}
