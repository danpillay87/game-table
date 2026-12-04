// Security helpers for the Worker: per-robot keys, client IP, and safe (secret-free) logging.
// Nothing in here ever logs or returns a seat token, a robot key or a room code.

export const GENERIC_NO_SEAT = "That room code and seat token don't match a person sitting at a table. invite_robot needs the room code AND the seat_token you got when you joined.";

// "on" / "true" / "1" turns robot-key enforcement on. Anything else (the default) leaves it off.
export function enforcing(env) {
  return ["on", "true", "1"].includes(String(env.ENFORCE_ROBOT_KEY || "").toLowerCase());
}

// Constant-time string compare: hash both sides (equal length, so no early exit on length)
// and OR together every byte difference.
export async function ctEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b))),
  ]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

// "ok" (key matches), "bad" (wrong), "missing" (none sent) or "unconfigured" (no secret set on the Worker).
export async function robotKeyStatus(env, robot, key) {
  const secret = env[`ROBOT_KEY_${String(robot).toUpperCase()}`];
  if (!secret) return "unconfigured";
  if (typeof key !== "string" || !key) return "missing";
  return (await ctEqual(key, secret)) ? "ok" : "bad";
}

// Gate for wait_for_invite. With ENFORCE_ROBOT_KEY off everything passes (existing robots keep working).
export async function robotAllowed(env, robot, key) {
  if (!enforcing(env)) return { ok: true };
  const s = await robotKeyStatus(env, robot, key);
  if (s === "ok") return { ok: true };
  return { ok: false, error: "Missing or wrong robot key. Pass the key for this robot (the ROBOT_KEY secret) as `key`.", key_required: true };
}

// Can this join claim a seat reserved for `robot`? Enforcement on: only the right key. Off: the
// reservation is advisory, so a matching key OR an agent whose name starts with the robot's name.
export async function claimsReservation(env, robot, { kind, name, robot_key }) {
  const s = await robotKeyStatus(env, robot, robot_key);
  if (s === "ok") return true;
  if (enforcing(env)) return false;
  return kind === "agent" && String(name || "").trim().toLowerCase().startsWith(robot);
}

// Admin routes (start a robot match). The key is the Wrangler SECRET `ADMIN_KEY`, sent as
// "Authorization: Bearer <key>". No secret set = the admin route does not exist (404).
// "disabled" | "ok" | "bad". Never logs or returns the key.
export async function adminStatus(env, request) {
  const secret = env.ADMIN_KEY;
  if (!secret || String(secret).length < 16) return "disabled";
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("Authorization") || "");
  if (!m) return "bad";
  return (await ctEqual(m[1].trim(), secret)) ? "ok" : "bad";
}

export function clientIp(request, env) {
  if (env.TEST_MODE === "1") { const t = request.headers.get("X-Test-Ip"); if (t) return `test:${t.slice(0, 40)}`; }
  return request.headers.get("CF-Connecting-IP") || "local";
}

// Short, non-reversible-at-a-glance tag for logs (never the raw IP).
export async function ipTag(ip) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`gt:${ip}`)));
  return Array.from(d.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function logEvent(evt, fields = {}) {
  try { console.log(JSON.stringify({ evt, ...fields })); } catch { /* logging must never break a request */ }
}
