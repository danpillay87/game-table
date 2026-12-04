// One shared Durable Object that holds robot invitations ("please come and play in room X").
// A child taps "Invite Reachy" -> invite_robot stores an invite here; the robot's watcher is long-polling
// wait_for_invite, gets the room code the moment it exists, and the invite is consumed (delivered once).
import { DurableObject } from "cloudflare:workers";

export const ROBOTS = ["reachy", "coglet"];
export const INVITE_TTL_MS = 10 * 60 * 1000;
const MAX_WAIT_MS = 25000;

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ttl = Number(env.INVITE_TTL_MS) || INVITE_TTL_MS; // override only for local tests
    this.waiters = new Map(); // robot -> Set of { resolve }
    this.invites = {}; // robot -> { room, robot, created_at }
    this.lastPoll = {}; // robot -> when it last listened for invites (memory only): "ready" on the home screen
    this.ctx.blockConcurrencyWhile(async () => {
      this.invites = (await this.ctx.storage.get("invites")) || {};
    });
  }

  // The newest invite wins: one pending invite per robot. All state changes happen synchronously on
  // the in-memory copy (a Durable Object runs one request at a time), then are written through.
  // `from` is "referee" when an admin started a robot-vs-robot match (start_robot_match), else absent.
  async invite(robot, room, from) {
    this.invites[robot] = { room, robot, created_at: Date.now(), ...(from === "referee" ? { from } : {}) };
    const mine = this.waiters.get(robot);
    if (mine) for (const w of [...mine]) w.wake();
    await this.ctx.storage.put("invites", this.invites);
    return { ok: true };
  }

  // Robot-vs-robot matches started by the admin route, newest last (only the last 10 are kept), so a
  // spectator screen at /watch/live can find the newest one. Only room code, game and robot names.
  async recordMatch({ room, game, robots }) {
    const list = (await this.ctx.storage.get("matches")) || [];
    list.push({ room, game, robots: [...(robots || [])], at: Date.now() });
    await this.ctx.storage.put("matches", list.slice(-10));
    return { ok: true };
  }

  async latestMatch() {
    const list = (await this.ctx.storage.get("matches")) || [];
    return list.length ? list[list.length - 1] : null;
  }

  // When each robot last listened for invites (ms ago, or null). A long-poll in progress counts as now.
  async presence() {
    const out = {};
    for (const r of ROBOTS) {
      const listening = (this.waiters.get(r)?.size || 0) > 0;
      out[r] = listening ? 0 : this.lastPoll[r] ? Date.now() - this.lastPoll[r] : null;
    }
    return out;
  }

  // Take the live invite for this robot, if there is one. Consumes it.
  take(robot) {
    const inv = this.invites[robot];
    if (!inv) return null;
    delete this.invites[robot];
    this.dirty = true;
    if (Date.now() - inv.created_at > this.ttl) return null; // expired: just drop it
    return inv;
  }

  async waitForInvite(robot, timeoutMs) {
    this.lastPoll[robot] = Date.now();
    let inv = this.take(robot);
    if (inv === null && this.invites[robot] === undefined) {
      const wait = Math.min(Math.max(Number(timeoutMs) || MAX_WAIT_MS, 1000), MAX_WAIT_MS);
      await new Promise((resolve) => {
        const set = this.waiters.get(robot) || this.waiters.set(robot, new Set()).get(robot);
        const w = { wake: () => { clearTimeout(t); set.delete(w); resolve(); } };
        const t = setTimeout(w.wake, wait);
        set.add(w);
      });
      inv = this.take(robot);
    }
    // Persist a consumption (or the drop of an expired invite); idle polls write nothing.
    if (this.dirty) { this.dirty = false; await this.ctx.storage.put("invites", this.invites); }
    // Older robots read only `room`; `from: "referee"` tells newer ones it is a remote robot-vs-robot match.
    return inv ? { room: inv.room, ...(inv.from ? { from: inv.from } : {}) } : { room: null };
  }
}
