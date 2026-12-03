// One Durable Object per room. Holds game state, seats, speech bubbles and websockets.
import { DurableObject } from "cloudflare:workers";
import { GAMES } from "../../shared/games/index.js";
import { dict } from "./dict.js";
import { VALUES as TILE_VALUES } from "../../shared/games/wordtiles.js";
import { HUMAN_PLAYERS, AGENT_COLORS, cleanText, cleanName, makeToken, SAY_MAX } from "../../shared/util.js";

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
    await this.ctx.storage.put("room", this.data);
    await this.ctx.storage.setAlarm(Math.min(now + IDLE_MS, this.data.createdAt + MAX_AGE_MS));
  }

  async alarm() {
    if (!this.data) return this.ctx.storage.deleteAll();
    const expiry = Math.min(this.data.updatedAt + IDLE_MS, this.data.createdAt + MAX_AGE_MS);
    if (Date.now() < expiry) return this.ctx.storage.setAlarm(expiry);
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

  // ---------- RPC methods called by the Worker ----------
  async init({ code, game, houseBot }) {
    if (this.data) return { error: "exists" };
    if (!GAMES[game]) return { error: `Unknown game "${game}".` };
    const now = Date.now();
    this.data = {
      code, game, createdAt: now, updatedAt: now,
      seats: [null, null],
      gs: GAMES[game].create(),
      speech: [],
      events: [],
      round: 1,
      score: [0, 0],
    };
    if (houseBot) this.data.seats[1] = { token: makeToken(), name: BOT.name, kind: "bot", color: BOT.color, avatar: BOT.avatar };
    await this.save();
    if (houseBot) this.scheduleBot();
    return { ok: true };
  }

  async join({ kind, name, icon, color, token }) {
    if (!this.data) return { error: "No room with that code. Rooms expire after 2 hours of quiet." };
    const existing = this.seatOf(token);
    if (existing !== null) return { ok: true, token, seat: existing, state: this.viewFor(existing) };
    const seat = this.data.seats.findIndex((s) => s === null);
    if (seat === -1) return { error: "This room is full. Ask for a new room code." };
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
    this.pushEvent(seat, "joined the table");
    this.maybeStart();
    await this.save();
    this.broadcast();
    return { ok: true, token: player.token, seat, state: this.viewFor(seat) };
  }

  async getState(token) {
    if (!this.data) return { error: "No room with that code. Rooms expire after 2 hours of quiet." };
    const seat = this.seatOf(token);
    this.touchAgent(seat);
    return { ok: true, state: this.viewFor(seat) };
  }

  async move(token, move) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room. Call join_room first and pass the token it returns." };
    this.touchAgent(seat);
    const res = this.game.applyMove(this.data.gs, seat, move, this.ctx_());
    if (res.error) return { error: res.error, state: this.viewFor(seat) };
    this.afterMove(seat, res.event);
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
    if (p.lastSay && now - p.lastSay < 1000) return { error: "Slow down a little: one speech bubble per second." };
    const clean = cleanText(text, SAY_MAX);
    if (!clean) return { error: "That message can't be shown. Keep it short, kind and link-free." };
    p.lastSay = now;
    this.addSpeech(seat, clean);
    await this.save();
    this.broadcast();
    return { ok: true, shown: clean };
  }

  async resign(token) {
    if (!this.data) return { error: "No room with that code." };
    const seat = this.seatOf(token);
    if (seat === null) return { error: "You're not seated in this room." };
    if (this.game.isOver(this.data.gs)) return { error: "The game is already over." };
    this.game.resign(this.data.gs, seat);
    this.pushEvent(seat, "resigned");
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
    this.pushEvent(seat, `started game ${this.data.round}`);
    this.maybeStart();
    await this.save();
    this.broadcast();
    this.scheduleBot();
    return { ok: true, state: this.viewFor(seat) };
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
    return { ok: true, timed_out: !ready(), state };
  }

  // ---------- websockets (browser UI) ----------
  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
    if (!this.data) return new Response("No such room", { status: 404 });
    const url = new URL(request.url);
    const seat = this.seatOf(url.searchParams.get("token"));
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ seat, token: seat === null ? null : url.searchParams.get("token") });
    pair[1].send(JSON.stringify({ type: "state", state: this.viewFor(seat) }));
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
    else if (msg.type === "ping") return ws.send(JSON.stringify({ type: "pong" }));
    else return;
    if (res && res.error) ws.send(JSON.stringify({ type: "error", message: res.error }));
  }

  async webSocketClose() { this.broadcast(); }
  async webSocketError() { this.broadcast(); }

  // ---------- internals ----------
  ctx_() {
    const seats = this.data.seats;
    // Humans go first: it's their game night.
    const humanSeat = seats.findIndex((s) => s && s.kind === "human");
    return { full: seats.every(Boolean), firstSeat: humanSeat === -1 ? 0 : humanSeat, rng: Math.random, dict };
  }

  maybeStart() {
    const c = this.ctx_();
    if (c.full && this.game.start) this.game.start(this.data.gs, c);
  }

  touchAgent(seat) {
    const p = seat === null ? null : this.data?.seats[seat];
    if (p && p.kind === "agent") p.lastSeen = Date.now();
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
    if (w === 0 || w === 1) { this.data.score[w]++; this.pushEvent(w, "won the game"); }
    else this.data.events.push({ seat: null, text: "The game ended in a draw", at: Date.now() });
  }

  pushEvent(seat, text) {
    const name = this.data.seats[seat]?.name ?? "Someone";
    this.data.events.push({ seat, text: `${name} ${text}`, at: Date.now() });
    if (this.data.events.length > 12) this.data.events.splice(0, this.data.events.length - 12);
  }

  addSpeech(seat, text) {
    this.data.speech.push({ seat, text, at: Date.now(), id: makeToken().slice(0, 8) });
    if (this.data.speech.length > 6) this.data.speech.splice(0, this.data.speech.length - 6);
  }

  scheduleBot() {
    if (!this.data) return;
    const botSeat = this.data.seats.findIndex((s) => s && s.kind === "bot");
    if (botSeat === -1 || this.botTimer) return;
    if (!this.game.needsAction(this.data.gs, botSeat)) return;
    const delay = this.data.gs.phase === "placing" ? 300 : 1100 + Math.random() * 900;
    this.botTimer = setTimeout(async () => {
      this.botTimer = null;
      if (!this.data || !this.game.needsAction(this.data.gs, botSeat)) return;
      const mv = this.game.botMove(this.data.gs, botSeat, Math.random, this.ctx_());
      const res = this.game.applyMove(this.data.gs, botSeat, mv, this.ctx_());
      if (!res.error) {
        this.afterMove(botSeat, res.event);
        await this.save();
        this.broadcast();
      }
      this.scheduleBot();
    }, delay);
  }

  connectedSeats() {
    const set = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a && a.seat !== null && a.seat !== undefined) set.add(a.seat);
    }
    return set;
  }

  viewFor(seat) {
    const d = this.data;
    const g = this.game;
    const names = d.seats.map((s) => s?.name);
    const v = g.view(d.gs, seat, { names });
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
    return {
      room: d.code,
      game: d.game,
      game_title: g.title,
      round: d.round,
      status: over ? "finished" : full ? "playing" : "waiting_for_players",
      phase: v.phase,
      you: seat === null ? null : { seat, name: d.seats[seat].name, kind: d.seats[seat].kind },
      your_turn: seat === null ? false : g.needsAction(d.gs, seat),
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
