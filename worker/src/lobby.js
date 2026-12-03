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
    this.ctx.blockConcurrencyWhile(async () => {
      this.invites = (await this.ctx.storage.get("invites")) || {};
    });
  }

  // The newest invite wins: one pending invite per robot. All state changes happen synchronously on
  // the in-memory copy (a Durable Object runs one request at a time), then are written through.
  async invite(robot, room) {
    this.invites[robot] = { room, robot, created_at: Date.now() };
    const mine = this.waiters.get(robot);
    if (mine) for (const w of [...mine]) w.wake();
    await this.ctx.storage.put("invites", this.invites);
    return { ok: true };
  }

  // Take the live invite for this robot, if there is one. Consumes it.
  take(robot) {
    const inv = this.invites[robot];
    if (!inv) return null;
    delete this.invites[robot];
    this.dirty = true;
    if (Date.now() - inv.created_at > this.ttl) return null; // expired: just drop it
    return inv.room;
  }

  async waitForInvite(robot, timeoutMs) {
    let room = this.take(robot);
    if (room === null && this.invites[robot] === undefined) {
      const wait = Math.min(Math.max(Number(timeoutMs) || MAX_WAIT_MS, 1000), MAX_WAIT_MS);
      await new Promise((resolve) => {
        const set = this.waiters.get(robot) || this.waiters.set(robot, new Set()).get(robot);
        const w = { wake: () => { clearTimeout(t); set.delete(w); resolve(); } };
        const t = setTimeout(w.wake, wait);
        set.add(w);
      });
      room = this.take(robot);
    }
    // Persist a consumption (or the drop of an expired invite); idle polls write nothing.
    if (this.dirty) { this.dirty = false; await this.ctx.storage.put("invites", this.invites); }
    return { room };
  }
}
