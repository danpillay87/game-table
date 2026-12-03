// A tiny per-client rate limiter. One Durable Object per client IP keeps fixed-window counters in
// MEMORY ONLY (no storage writes, so no storage cost; if it is evicted the counters just reset).
// Chosen over Cloudflare's rate-limit binding because it is exact, shared across locations and
// testable on a local `wrangler dev`; the binding is per-location and approximate.
import { DurableObject } from "cloudflare:workers";

export class Limiter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.buckets = new Map(); // action -> { start, count }
  }

  // Count one call. Returns { ok:true } or { ok:false, retry_after_s }.
  async hit(action, limit, windowMs) {
    const now = Date.now();
    let b = this.buckets.get(action);
    if (!b || now - b.start >= windowMs) { b = { start: now, count: 0 }; this.buckets.set(action, b); }
    b.count++;
    if (b.count <= limit) return { ok: true };
    return { ok: false, retry_after_s: Math.max(1, Math.ceil((b.start + windowMs - now) / 1000)) };
  }
}
