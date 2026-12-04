// One Durable Object per room. Holds game state, seats, speech bubbles and websockets.
import { DurableObject } from "cloudflare:workers";
import { GAMES } from "../../shared/games/index.js";
import { dict } from "./dict.js";
import { renderPNG } from "./png.js";
import { COLORS as DOODLE_COLORS } from "../../shared/games/doodle.js";
import { VALUES as TILE_VALUES } from "../../shared/games/wordtiles.js";
import { HUMAN_PLAYERS, AGENT_COLORS, cleanText, cleanName, makeToken, SAY_MAX } from "../../shared/util.js";
import { claimsReservation, GENERIC_NO_SEAT, logEvent } from "./security.js";
import { INVITE_TTL_MS } from "./lobby.js";
import { spectatorView, SPECTATE_GAMES } from "./spectate.js";
import { roleOf } from "./history.js";

const IDLE_MS = 2 * 60 * 60 * 1000; // rooms vanish after 2 hours without activity
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // and always within a day
const AGENT_ONLINE_MS = 90 * 1000;
const BOT = { name: "Pebble", color: "#c9b8f5", avatar: "pebble" };

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.waiters = new Set();
    this.botTimer = null;
    this.ctx.blockConcurrencyWhile(async () => {
      this.data = (await this.ctx.storage.get("room")) || null;
    });
  }

  // ---------- persistence ----------
  async save() {
    const now = Date.now();
    this.data.updatedAt = now;
    this.data.version = (this.data.version || 0) + 1;
    // Turn signal: remember when the "who needs to act" picture last changed.
    const key = this.data.seats.map((_, i) => (this.game.needsAction(this.data.gs, i) ? "1" : "0")).join("") + (this.game.isOver(this.data.gs) ? "F" : "");
    if (key !== this.data.turnKey) { this.data.turnKey = key; this.data.turnSince = now; }
    await this.ctx.storage.put("room", this.data);
    await this.ctx.storage.setAlarm(Math.min(now + IDLE_MS, this.data.createdAt + MAX_AGE_MS));
  }

  async alarm() {
    if (!this.data) return this.ctx.storage.deleteAll();
    const expiry = Math.min(this.data.updatedAt + IDLE_MS, this.data.createdAt + MAX_AGE_MS);
    if (Date.now() < expiry) return this.ctx.storage.setAlarm(expiry);
    this.hist({ type: "closed", why: "expired" });
    await this.histChain;
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(JSON.stringify({ type: "expired" })); ws.close(4000, "Room expired"); } catch {}
    }
    this.data = null;
    await this.ctx.storage.deleteAll();
  }

  get game() { return GAMES[this.data.game]; }

  seatOf(token) {
    if (!token || !this.data) return null;
    const i = this.data.seats.findIndex((s) => s && s.token === token);
    return i === -1 ? null : i;
  }

  // Game history (history.js): fire-and-forget, in order, never blocks or breaks a game.
  hist(ev) {
    if (!this.env.HISTORY || !this.data) return;
    const code = this.data.code;
    const stub = this._hist || (this._hist = this.env.HISTORY.get(this.env.HISTORY.idFromName("history")));
    this.histChain = (this.histChain || Promise.resolve()).then(() => stub.record(code, ev)).catch(() => {});
  }
  histPlayer(seat) { const s = this.data.seats[seat]; if (s) this.hist({ type: "player", seat, name: s.name, role: roleOf(s) }); }

  // ---------- RPC methods called by the Worker ----------
  async init({ code, game, houseBot, mode }) {
    if (this.data) return { error: "exists" };
    if (!GAMES[game]) return { error: `Unknown game "${game}".` };
    const now = Date.now();
    this.data = {
      code, game, createdAt: now, updatedAt: now,
      seats: [null, null],
      gs: GAMES[game].create(),
      speech: [],
      events: [],
      changes: [], // [{ v, type, seat, at, text }] for wait_for_update
      version: 0,
      round: 1,
      score: [0, 0],
    };
    if (houseBot) this.data.seats[1] = { token: makeToken(), name: BOT.name, kind: "bot", color: BOT.color, avatar: BOT.avatar };
    await this.save();
    this.hist({ type: "created", game, mode: houseBot ? "pebble" : mode || null });
    if (houseBot) this.histPlayer(1);
    if (houseBot) this.scheduleBot();
    return { ok: true };
  }

  // Admin-only (start_robot_match): an empty room for a robot-vs-robot match. Nobody sits for the
  // referee; BOTH seats are held for the named robots for the invite lifetime, and a watch token lets
  // the referee follow the game read-only. Never reachable from the public API or MCP tools.
  async initMatch({ code, game, robots, watchToken }) {
    if (this.data) return { error: "exists" };
    if (!GAMES[game]) return { error: `Unknown game "${game}".` };
    const now = Date.now();
    this.data = {
      code, game, createdAt: now, updatedAt: now,
      seats: [null, null],
      gs: GAMES[game].create(),
      speech: [], events: [], changes: [], version: 0, round: 1, score: [0, 0],
      referee: { watch_token: watchToken, robots: [...robots], started_at: now },
      reservation: { seat: "all", robots: Object.fromEntries(robots.map((r) => [r, now + this.reserveMs])) },
    };
    await this.save();
    this.hist({ type: "created", game, mode: "robot_match" });
    return { ok: true, expires_in_s: Math.round(this.reserveMs / 1000) };
  }

  isWatcher(token) {
    const w = this.data?.referee?.watch_token;
    return !!(w && typeof token === "string" && token === w);
  }

  // The invite lifetime, which is also how long an invited robot's seat is held for it.
  get reserveMs() { return Number(this.env.INVITE_TTL_MS) || INVITE_TTL_MS; }

  // Live reservation, or null. Drops an expired one.
  activeReservation() {
    const r = this.data?.reservation;
    if (!r) return null;
    const robots = Object.fromEntries(Object.entries(r.robots || {}).filter(([, until]) => until > Date.now()));
    if (!Object.keys(robots).length) { delete this.data.reservation; return null; }
    r.robots = robots;
    return r;
  }

  // Called by invite_robot AFTER it has been given a seat token: only a HUMAN already sitting here may
  // invite, and the empty seat is then held for the invited robot(s) for the invite lifetime.
  // Every refusal about who the caller is returns the same generic text (no room-code probing).
  async reserve(token, robot) {
    if (!this.data) return { ok: false, denied: true, error: GENERIC_NO_SEAT };
    const seat = this.seatOf(token);
    if (seat === null || this.data.seats[seat].kind !== "human") return { ok: false, denied: true, error: GENERIC_NO_SEAT };
    const free = this.data.seats.findIndex((s) => s === null);
    if (free === -1) return { ok: false, error: "This table is already full, so there is no seat to hold for a robot." };
    const cur = this.activeReservation();
    const res = cur && cur.seat === free ? cur : (this.data.reservation = { seat: free, robots: {} });
    res.robots[robot] = Date.now() + this.reserveMs;
    await this.save();
    return { ok: true, expires_in_s: Math.round(this.reserveMs / 1000) };
  }

  async join({ kind, name, icon, color, token, robot_key }) {
    if (!this.data) return { error: "No room with that code. Rooms expire after 2 hours of quiet." };
    const existing = this.seatOf(token);
    if (existing !== null) return { ok: true, token, seat: existing, state: this.viewFor(existing) };
    const seat = this.data.seats.findIndex((s) => s === null);
    if (seat === -1) return { error: "This room is full. Ask for a new room code." };
    // An invited robot's seat is held for it. Anyone else is turned away until the invite runs out.
    const hold = this.activeReservation();
    if (hold && (hold.seat === seat || hold.seat === "all")) {
      let claimed = null;
      for (const robot of Object.keys(hold.robots)) {
        if (await claimsReservation(this.env, robot, { kind, name, robot_key })) { claimed = robot; break; }
      }
      if (!claimed) {
        logEvent("join_reserved_refused", { kind });
        return { error: "That seat is reserved for a robot friend who was invited. Try again in a few minutes, or ask for a new room." };
      }
      // A referee match holds every seat: release only this robot's hold, the other stays reserved.
      if (hold.seat === "all") { delete hold.robots[claimed]; if (!Object.keys(hold.robots).length) delete this.data.reservation; }
      else delete this.data.reservation;
    }
    let player;
    if (kind === "human") {
      const preset = HUMAN_PLAYERS.find((p) => p.name === name) || HUMAN_PLAYERS[seat % HUMAN_PLAYERS.length];
      player = { name: preset.name, icon: preset.icon, color: preset.color, kind: "human" };
      if (this.data.seats.some((s) => s && s.name === player.name)) player.name = `${player.name} 2`;
    } else {
      const c = AGENT_COLORS.includes(color) ? color : AGENT_COLORS[seat % AGENT_COLORS.length];
      player = { name: cleanName(name, "Robot"), kind: "agent", color: c, avatar: "robot", lastSeen: Date.now() };
    }
    player.token = makeToken();
    this.data.seats[seat] = player;
    this.pushEvent(seat, "joined the table", "joined");
    this.maybeStart();
    await this.save();
    this.histPlayer(seat);
    this.broadcast();
    return { ok: true, token: player.token, seat, state: this.viewFor(seat) };
  }

  // Pebble fallback: the person sitting here waited and no friend came, so the practice friend takes
  // the empty seat. Only a seated HUMAN may ask, only while a seat is empty, never in a robot match
  // and never in a game Pebble can't play. Clears a robot's seat hold (the robot didn't come).
  async addPebble(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null || this.data.seats[seat].kind !== "human") return { error: "Only the person at the table can ask Pebble to play." };
    if (this.data.referee) return { error: "Pebble can't join a robot match." };
    if (this.game.noBot) return { error: "Pebble can't play this one yet." };
    const free = this.data.seats.findIndex((s) => s === null);
    if (free === -1) return { error: "Both seats are already taken." };
    delete this.data.reservation;
    this.data.seats[free] = { token: makeToken(), name: BOT.name, kind: "bot", color: BOT.color, avatar: BOT.avatar };
    this.pushEvent(free, "joined the table", "joined");
    this.maybeStart();
    await this.save();
    this.histPlayer(free);
    this.broadcast();
    this.scheduleBot();
    return { ok: true, seat: free };
  }

  async exists() { return { ok: !!this.data }; }

  // Plain-English line a robot can speak from: the opponent's last move, then whose turn / game over.
  turnMessage(seat) {
    const d = this.data;
    const opp = d.seats[1 - seat];
    const skip = new Set(["presence", "speech", "speech_cancelled", "hush", "joined", "rematch", "finished"]);
    const last = [...(d.changes || [])].reverse().find((c) => c.seat === 1 - seat && !skip.has(c.type));
    const parts = [];
    if (last?.text) parts.push(last.text.replace(/[.!]+$/, (m) => (m === "!" ? "!" : "")));
    if (this.game.isOver(d.gs)) {
      const w = d.gs.winner;
      parts.push(w === null || w === undefined ? "Game over: it's a draw." : w === seat ? "Game over: you won!" : `Game over: ${d.seats[w]?.name || "your friend"} won.`);
    } else if (this.game.needsAction(d.gs, seat)) parts.push(this.game.turnPrompt?.(d.gs, seat, true) || "Your turn.");
    else parts.push(this.game.turnPrompt?.(d.gs, seat, false) || `Waiting for ${opp?.name || "a friend"} to move.`);
    return parts.map((p) => (/[.!?]$/.test(p) ? p : p + ".")).join(" ");
  }

  async getState(token) {
    if (!this.data) return { error: "No room with that code. Rooms expire after 2 hours of quiet." };
    if (this.isWatcher(token)) return { ok: true, state: this.watchView() };
    const seat = this.seatOf(token);
    this.touchAgent(seat);
    return { ok: true, state: this.viewFor(seat) };
  }

  // Referee's read-only view of a robot match: who is seated, whose turn, recent moves and speech.
  // No seat tokens and no hidden boards (no ships, racks or secrets).
  watchView() {
    const d = this.data;
    const g = this.game;
    const over = g.isOver(d.gs);
    const full = d.seats.every(Boolean);
    const now = Date.now();
    const hold = this.activeReservation();
    const acting = d.seats.map((_, i) => g.needsAction(d.gs, i));
    return {
      room: d.code,
      game: d.game,
      game_title: g.title,
      round: d.round,
      status: over ? "finished" : full ? "playing" : "waiting_for_players",
      watching: true,
      robots_invited: d.referee?.robots || [],
      robots_still_reserved: hold ? Object.keys(hold.robots) : [],
      players: d.seats.map((s, i) => s && {
        seat: i, name: s.name, kind: s.kind,
        connected: s.kind === "agent" ? now - (s.lastSeen || 0) < AGENT_ONLINE_MS : null,
        score: d.score[i],
      }),
      waiting_on: d.seats.map((s, i) => (acting[i] ? s?.name : null)).filter(Boolean),
      winner: d.gs.winner === null || d.gs.winner === undefined ? null : { seat: d.gs.winner, name: d.seats[d.gs.winner]?.name },
      recent: d.events.slice(-8).map((e) => e.text),
      speech: d.speech.filter((b) => !b.cancelled).slice(-4).map((b) => ({ seat: b.seat, text: b.text })),
      version: d.version || 0,
      expires_at: new Date(Math.min(d.updatedAt + IDLE_MS, d.createdAt + MAX_AGE_MS)).toISOString(),
    };
  }

  // Spectator screen (GET /api/watch/...): robot-match rooms ONLY, no token, public information only
  // (see spectate.js). Long-polls until the version passes `since`. Each screen sends a random viewer
  // id; at most WATCH_MAX_VIEWERS screens per room are served at once. A room that is not a robot match
  // answers exactly like a room that does not exist, so this can't be used to find children's rooms.
  async spectate({ since, timeoutMs = 20000, viewer = "" } = {}) {
    if (!this.data || !this.data.referee || !SPECTATE_GAMES.has(this.data.game)) return { error: "gone" };
    const now = Date.now();
    const viewers = this.viewers || (this.viewers = new Map());
    for (const [id, at] of viewers) if (now - at > 45000) viewers.delete(id);
    const id = String(viewer || "").slice(0, 40) || "anon";
    const max = Number(this.env.WATCH_MAX_VIEWERS) || 30;
    if (!viewers.has(id) && viewers.size >= max) {
      // Enough for /watch/live to tell an over-and-done match (show "waiting") from a busy live one.
      const over = this.game.isOver(this.data.gs), full = this.data.seats.every(Boolean);
      return { busy: true, error: "Lots of screens are watching this match. Trying again shortly.",
        status: over ? "finished" : full ? "playing" : "waiting_for_players", updated_at: new Date(this.data.updatedAt).toISOString(),
        reserved: !!this.activeReservation() };
    }
    viewers.set(id, now);
    const from = Number.isFinite(Number(since)) && since !== null && since !== "" ? Number(since) : -1;
    const ready = () => !this.data || (this.data.version || 0) > from;
    if (!ready()) {
      await new Promise((resolve) => {
        const w = { check: ready, resolve };
        this.waiters.add(w);
        setTimeout(() => { this.waiters.delete(w); resolve(); }, Math.min(Math.max(Number(timeoutMs) || 0, 500), 25000));
      });
      if (ready()) await new Promise((r) => setTimeout(r, 150));
    }
    if (!this.data) return { error: "gone" };
    viewers.set(id, Date.now());
    const hold = this.activeReservation();
    return {
      ok: true,
      viewers: viewers.size,
      state: spectatorView(this.data, this.game, { idleMs: IDLE_MS, onlineMs: AGENT_ONLINE_MS, reservedRobots: hold ? Object.keys(hold.robots) : [] }),
    };
  }

  async move(token, move) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room. Call join_room first and pass the token it returns." };
    this.touchAgent(seat);
    const res = this.game.applyMove(this.data.gs, seat, move, this.ctx_());
    if (res.error) { this.hist({ type: "error", src: `move:${roleOf(this.data.seats[seat])}`, msg: res.error }); return { error: res.error, state: this.viewFor(seat) }; }
    this.hist({ type: "move", seat });
    if (res.quiet) this.change(res.event?.kind || "move", seat, `${this.data.seats[seat].name} ${res.event?.text || "moved"}`);
    else this.afterMove(seat, res.event);
    await this.save();
    this.broadcast();
    this.scheduleBot();
    return { ok: true, event: res.event, state: this.viewFor(seat) };
  }

  async say(token, text) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    const p = this.data.seats[seat];
    if (p.kind === "human") return { error: "Only agents can use speech bubbles." };
    this.touchAgent(seat);
    const now = Date.now();
    if (p.lastSay && now - p.lastSay < 400) return { error: "Slow down a little: one speech bubble at a time." };
    const clean = cleanText(text, SAY_MAX);
    if (!clean) return { error: "That message can't be shown. Keep it short, kind and link-free." };
    p.lastSay = now;
    // A new bubble always replaces the one on screen, like a new utterance cutting off the last.
    const id = this.addSpeech(seat, clean);
    this.change("speech", seat, clean);
    await this.save();
    this.broadcast();
    return { ok: true, shown: clean, speech_id: id };
  }

  // Take the agent's bubble down now (e.g. the child started talking over the robot).
  async stopTalking(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    if (this.data.seats[seat].kind === "human") return { error: "Only agents have speech bubbles." };
    this.touchAgent(seat);
    const n = this.cancelSpeech(seat);
    if (n) { this.change("speech_cancelled", seat, "speech bubble taken down"); await this.save(); this.broadcast(); }
    return { ok: true, cancelled: n };
  }

  // The child tapped the speech bubble: hide it and tell the agent (a board-side barge-in).
  async hush(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "Not seated." };
    const n = this.cancelSpeech(1 - seat);
    this.change("hush", seat, `${this.data.seats[seat].name} tapped the speech bubble: stop talking and listen`);
    await this.save();
    this.broadcast();
    return { ok: true, cancelled: n };
  }

  cancelSpeech(seat) {
    let n = 0;
    for (const b of this.data.speech) if (b.seat === seat && !b.cancelled) { b.cancelled = true; n++; }
    return n;
  }

  async resign(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    if (this.game.isOver(this.data.gs)) return { error: "The game is already over." };
    this.game.resign(this.data.gs, seat);
    this.pushEvent(seat, "resigned", "resigned");
    this.finish();
    await this.save();
    this.broadcast();
    return { ok: true, state: this.viewFor(seat) };
  }

  async rematch(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    if (!this.game.isOver(this.data.gs)) return { error: "Finish (or resign) this game first." };
    this.data.gs = this.game.create();
    this.data.round++;
    this.data.speech = [];
    this.pushEvent(seat, `started game ${this.data.round}`, "rematch");
    this.hist({ type: "rematch", round: this.data.round });
    this.maybeStart();
    await this.save();
    this.broadcast();
    this.scheduleBot();
    return { ok: true, state: this.viewFor(seat) };
  }

  // Guess My Doodle: the strokes on the canvas, for rendering a picture for the agent.
  async drawing(token) {
    if (!this.data) return { error: "No room with that code." };
    if (this.data.game !== "doodle") return { error: "get_drawing is for Guess My Doodle." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    this.touchAgent(seat);
    const gs = this.data.gs;
    const strokes = gs.strokes || [];
    const png = await renderPNG(strokes, DOODLE_COLORS, 192);
    return {
      ok: true, round: gs.roundNo, phase: gs.phase, strokes, png,
      you_are: seat === null ? null : seat === gs.drawer ? "drawer" : "guesser",
      word_length: seat !== gs.drawer && gs.word ? gs.word.replace(/ /g, "").length : undefined,
    };
  }

  // Word Tiles helper: words you could make from your own letters (never the other player's).
  async ideas(token, { contains = "", max = 30, maxLen = 11 } = {}) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    if (this.data.game !== "word-tiles") return { error: "word_helper is for Word Tiles." };
    this.touchAgent(seat);
    const rack = this.data.gs.racks[seat].join("");
    const words = dict.find(rack, { contains, max: Math.min(Math.max(1, max), 60), values: TILE_VALUES, maxLen });
    return { ok: true, letters: rack, contains: contains.toUpperCase(), words };
  }

  // Word Tiles: a robot helping the CHILD it plays (when the child asks): the human's letters and a few short
  // 2-4 letter words. Only an agent seat, only when the other seat is a person (never in robot matches or vs Pebble).
  async friendIdeas(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    if (this.data.game !== "word-tiles") return { error: "word_helper is for Word Tiles." };
    const other = this.data.seats[1 - seat];
    if (this.data.seats[seat]?.kind !== "agent" || other?.kind !== "human") return { error: "friend help is only for a robot playing a person." };
    this.touchAgent(seat);
    const rack = this.data.gs.racks[1 - seat].join("");
    // Real letters first (a star tile makes odd words); the star only if that leaves almost nothing.
    const short = (letters) => dict.find(letters, { max: 60, values: TILE_VALUES, maxLen: 4 }).filter((w) => w.word.length >= 2 && w.word.length <= 4);
    let all = short(rack.replace(/\?/g, ""));
    if (all.length < 2) all = short(rack);
    all.sort((x, y) => Math.abs(x.word.length - 3) - Math.abs(y.word.length - 3) || y.points - x.points);
    return {
      ok: true, friend: other.name, their_letters: rack.split("").map((l) => (l === "?" ? "star" : l)).join(", "),
      short_words: all.slice(0, 4).map((w) => w.word.toUpperCase()),
      how_to_help: "Read their letters out slowly, then suggest one or two of these words. Let them find where it goes. Never move for them.",
    };
  }

  // Long-poll: resolves when it's this seat's turn, the game ends, or timeout.
  async waitForTurn(token, timeoutMs) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    this.touchAgent(seat);
    const ready = () => !this.data || this.game.needsAction(this.data.gs, seat) || this.game.isOver(this.data.gs);
    if (!ready()) {
      await new Promise((resolve) => {
        const w = { check: ready, resolve };
        this.waiters.add(w);
        setTimeout(() => { this.waiters.delete(w); resolve(); }, Math.min(Math.max(timeoutMs, 1000), 25000));
      });
    }
    if (!this.data) return { error: "The room expired." };
    this.touchAgent(seat);
    const state = this.viewFor(seat);
    return { ok: true, timed_out: !ready(), message: this.turnMessage(seat), game_over: this.game.isOver(this.data.gs), state };
  }

  // Long-poll for ANY change after `since` (the version from an earlier state). Lets an agent react
  // to the board, not only on its turn. Bursts of changes are merged for 200 ms.
  async waitForUpdate(token, since, timeoutMs) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    this.touchAgent(seat);
    const from = since === undefined || since === null || since === "" || !Number.isFinite(Number(since)) ? this.data.version || 0 : Number(since);
    const ready = () => !this.data || (this.data.version || 0) > from;
    if (!ready()) {
      await new Promise((resolve) => {
        const w = { check: ready, resolve };
        this.waiters.add(w);
        setTimeout(() => { this.waiters.delete(w); resolve(); }, Math.min(Math.max(timeoutMs, 1000), 25000));
      });
      if (ready()) await new Promise((r) => setTimeout(r, 200));
    }
    if (!this.data) return { error: "The room expired." };
    this.touchAgent(seat);
    const changes = (this.data.changes || []).filter((c) => c.v > from)
      .map((c) => ({ version: c.v, type: c.type, by: c.seat === null ? null : c.seat === seat ? "you" : "opponent", text: c.text }));
    return { ok: true, timed_out: !ready(), since: from, version: this.data.version || 0, changes, state: this.viewFor(seat) };
  }

  // ---------- websockets (browser UI) ----------
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
    if (!this.data) {
      // The room has gone (it expired after a quiet spell, often while the page was asleep) or never
      // existed. A browser can't read the HTTP status of a failed websocket handshake: a 404 here looked
      // like a dropped connection, so the page retried for ever, stuck on "Reconnecting…". Open the
      // socket and say so in the page's own words (what the expiry alarm sends), then close it.
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].send(JSON.stringify({ type: "expired" }));
      pair[1].close(4000, "Room expired");
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    const url = new URL(request.url);
    const seat = this.seatOf(url.searchParams.get("token"));
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ seat, token: seat === null ? null : url.searchParams.get("token") });
    pair[1].send(JSON.stringify({ type: "state", state: this.viewFor(seat) }));
    if (seat !== null) {
      const seen = this.data.wsSeen || (this.data.wsSeen = {});
      if (seen[seat]) this.hist({ type: "reconnect", seat, via: "page" });
      seen[seat] = true;
      this.change("presence", seat, `${this.data.seats[seat].name} is at the table`); await this.save();
    }
    this.broadcast(); // presence changed
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const { token } = ws.deserializeAttachment() || {};
    let res;
    if (msg.type === "move") res = await this.move(token, msg.move);
    else if (msg.type === "resign") res = await this.resign(token);
    else if (msg.type === "rematch") res = await this.rematch(token);
    else if (msg.type === "hush") res = await this.hush(token);
    else if (msg.type === "add_pebble") res = await this.addPebble(token);
    else if (msg.type === "ping") return ws.send(JSON.stringify({ type: "pong" }));
    else return;
    if (res && res.error) {
      if (msg.type !== "move") this.hist({ type: "error", src: `ws:${msg.type}`, msg: res.error }); // move errors are recorded in move()
      ws.send(JSON.stringify({ type: "error", message: res.error }));
    }
  }

  async webSocketClose(ws) {
    const a = ws.deserializeAttachment() || {};
    if (this.data && a.seat !== null && a.seat !== undefined && !this.connectedSeats(ws).has(a.seat)) {
      this.change("presence", a.seat, `${this.data.seats[a.seat]?.name} left the table`);
      await this.save();
    }
    this.broadcast();
  }
  async webSocketError() { this.broadcast(); }

  // ---------- internals ----------
  ctx_() {
    const seats = this.data.seats;
    // Humans go first: it's their game night.
    const humanSeat = seats.findIndex((s) => s && s.kind === "human");
    return { full: seats.every(Boolean), firstSeat: humanSeat === -1 ? 0 : humanSeat, rng: Math.random, dict, kinds: seats.map((s) => s?.kind) };
  }

  maybeStart() {
    const c = this.ctx_();
    if (c.full && this.game.start) this.game.start(this.data.gs, c);
  }

  touchAgent(seat) {
    const p = seat === null ? null : this.data?.seats[seat];
    if (p && p.kind === "agent") {
      const now = Date.now();
      // A robot that had gone quiet for longer than "online" and is back counts as a reconnect.
      if (p.lastSeen && now - p.lastSeen > AGENT_ONLINE_MS) this.hist({ type: "reconnect", seat, via: "agent" });
      p.lastSeen = now;
    }
  }

  afterMove(seat, event) {
    if (event?.text) this.pushEvent(seat, event.text);
    if (this.game.isOver(this.data.gs)) this.finish();
    // The practice friend reacts to what just happened.
    const botSeat = this.data.seats.findIndex((s) => s && s.kind === "bot");
    if (botSeat !== -1 && this.game.botLine) {
      const line = this.game.botLine(event, seat === botSeat, Math.random);
      if (line) this.addSpeech(botSeat, line);
      if (this.game.isOver(this.data.gs)) {
        const w = this.data.gs.winner;
        this.addSpeech(botSeat, w === null || w === undefined ? "A draw! Good game. Want to play again?" : w === botSeat ? "That was fun! Want to play again?" : "You won! Brilliant playing!");
      }
    }
  }

  finish() {
    const w = this.data.gs.winner;
    this.hist({ type: "finished", round: this.data.round, winner_seat: w === 0 || w === 1 ? w : null, winner: w === 0 || w === 1 ? this.data.seats[w]?.name : null, draw: !(w === 0 || w === 1) });
    if (w === 0 || w === 1) { this.data.score[w]++; this.pushEvent(w, "won the game", "finished"); }
    else { this.data.events.push({ seat: null, text: "The game ended in a draw", at: Date.now() }); this.change("finished", null, "The game ended in a draw"); }
  }

  pushEvent(seat, text, type = "move") {
    const name = this.data.seats[seat]?.name ?? "Someone";
    this.data.events.push({ seat, text: `${name} ${text}`, at: Date.now() });
    if (this.data.events.length > 12) this.data.events.splice(0, this.data.events.length - 12);
    this.change(type, seat, `${name} ${text}`);
  }

  // Change log for agents that react to the board (wait_for_update). Each entry carries the
  // version the next save() will produce.
  change(type, seat, text) {
    const c = this.data.changes || (this.data.changes = []);
    c.push({ v: (this.data.version || 0) + 1, type, seat, at: Date.now(), text });
    if (c.length > 30) c.splice(0, c.length - 30);
  }

  addSpeech(seat, text) {
    const id = makeToken().slice(0, 8);
    this.cancelSpeech(seat); // superseded by the new bubble
    this.data.speech.push({ seat, text, at: Date.now(), id });
    if (this.data.speech.length > 6) this.data.speech.splice(0, this.data.speech.length - 6);
    return id;
  }

  scheduleBot() {
    if (!this.data) return;
    const botSeat = this.data.seats.findIndex((s) => s && s.kind === "bot");
    if (botSeat === -1 || this.botTimer) return;
    if (!this.game.needsAction(this.data.gs, botSeat)) return;
    if (this.game.botReady && !this.game.botReady(this.data.gs, botSeat)) return;
    const delay = this.data.gs.phase === "placing" ? 300 : 1100 + Math.random() * 900;
    this.botTimer = setTimeout(async () => {
      this.botTimer = null;
      if (!this.data || !this.game.needsAction(this.data.gs, botSeat)) return;
      const mv = this.game.botMove(this.data.gs, botSeat, Math.random, this.ctx_());
      const res = this.game.applyMove(this.data.gs, botSeat, mv, this.ctx_());
      if (!res.error) {
        this.hist({ type: "move", seat: botSeat });
        this.afterMove(botSeat, res.event);
        await this.save();
        this.broadcast();
      }
      this.scheduleBot();
    }, delay);
  }

  connectedSeats(except = null) {
    const set = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      const a = ws.deserializeAttachment();
      if (a && a.seat !== null && a.seat !== undefined) set.add(a.seat);
    }
    return set;
  }

  // What someone WITHOUT a valid seat token may see: that the room exists and roughly what it is.
  // No names, no board, no speech, no moves.
  publicView() {
    const d = this.data;
    const full = d.seats.every(Boolean);
    const over = this.game.isOver(d.gs);
    return {
      room: d.code,
      game: d.game,
      game_title: this.game.title,
      status: over ? "finished" : full ? "playing" : "waiting_for_players",
      you: null,
      your_turn: false,
      legal_moves: [],
      players: [],
      open_seats: d.seats.filter((s) => !s).length,
      summary: "Join this room (join_room) to see the board.",
    };
  }

  viewFor(seat) {
    if (seat === null) return this.publicView();
    const d = this.data;
    const g = this.game;
    const names = d.seats.map((s) => s?.name);
    const v = g.view(d.gs, seat, { names, kinds: d.seats.map((s) => s?.kind) });
    const online = this.connectedSeats();
    const now = Date.now();
    const players = d.seats.map((s, i) => s && {
      seat: i, name: s.name, kind: s.kind, color: s.color, icon: s.icon, avatar: s.avatar,
      connected: s.kind === "bot" ? true : s.kind === "agent" ? now - (s.lastSeen || 0) < AGENT_ONLINE_MS : online.has(i),
      score: d.score[i],
    });
    const full = d.seats.every(Boolean);
    const over = g.isOver(d.gs);
    const turn = d.gs.turn ?? null;
    const winner = d.gs.winner ?? null;
    const acting = d.seats.map((_, i) => g.needsAction(d.gs, i));
    const since = d.turnSince || d.updatedAt;
    const whose = over ? "nobody" : !full ? "waiting_for_players"
      : acting[0] && acting[1] ? "both"
      : seat !== null && acting[seat] ? "you"
      : seat !== null && acting[1 - seat] ? "opponent"
      : acting[0] ? "seat 0" : acting[1] ? "seat 1" : "nobody";
    return {
      room: d.code,
      game: d.game,
      game_title: g.title,
      round: d.round,
      status: over ? "finished" : full ? "playing" : "waiting_for_players",
      phase: v.phase,
      you: seat === null ? null : { seat, name: d.seats[seat].name, kind: d.seats[seat].kind },
      your_turn: seat === null ? false : g.needsAction(d.gs, seat),
      // Turn-taking signal: whose move it is, who we're waiting on, and for how long.
      turn_signal: {
        whose,
        waiting_on: d.seats.map((s, i) => (acting[i] ? s?.name : null)).filter(Boolean),
        since: new Date(since).toISOString(),
        waiting_seconds: Math.round((now - since) / 1000),
      },
      version: d.version || 0,
      turn,
      turn_name: turn === null ? null : names[turn] ?? null,
      winner: winner === null ? null : { seat: winner, name: names[winner] },
      players,
      summary: (full ? "" : "Waiting for a second player to join. ") + v.summary,
      last_move: d.gs.last ?? null,
      legal_moves: v.legal_moves,
      board: v.board,
      recent: d.events.slice(-8).map((e) => e.text),
      speech: d.speech,
      expires_at: new Date(Math.min(d.updatedAt + IDLE_MS, d.createdAt + MAX_AGE_MS)).toISOString(),
    };
  }

  broadcast() {
    if (!this.data) return;
    for (const w of [...this.waiters]) if (w.check()) { this.waiters.delete(w); w.resolve(); }
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const a = ws.deserializeAttachment() || {};
        ws.send(JSON.stringify({ type: "state", state: this.viewFor(a.seat ?? null) }));
      } catch {}
    }
  }
}
