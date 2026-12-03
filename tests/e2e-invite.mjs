// Robot invites: invite_robot + wait_for_invite, plus the plain-English wait_for_turn message.
//   BASE=http://127.0.0.1:8799 INVITE_TTL_MS=2000 node tests/e2e-invite.mjs
// Expiry is only tested when the target was started with a short INVITE_TTL_MS (local dev: --var INVITE_TTL_MS:2000).
import { BASE, log, assert, tool, rpc, Human } from "./lib.mjs";

const TTL = Number(process.env.INVITE_TTL_MS) || 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newRoom(game = "battleships") {
  const h = new Human(game);
  await h.create();
  return h;
}

async function main() {
  log("Target:", BASE);
  const list = await rpc("tools/list", {});
  const names = list.tools.map((t) => t.name);
  assert(names.includes("invite_robot") && names.includes("wait_for_invite"), "tools/list has the invite tools");

  const h = await newRoom();
  // drain anything stale for both robots (cheap: 1 s)
  for (const robot of ["reachy", "coglet"]) await tool("wait_for_invite", { robot, timeout_s: 1 });

  // unknown room
  const bad = await tool("invite_robot", { room: "ZZZZ-99", robot: "reachy" });
  assert(bad.error === "No room with that code", "unknown room error: " + JSON.stringify(bad));
  const badRobot = await tool("invite_robot", { room: h.code, robot: "wall-e" });
  assert(badRobot.error, "unknown robot rejected");

  // timeout -> null
  const t0 = Date.now();
  const none = await tool("wait_for_invite", { robot: "reachy", timeout_s: 1 });
  assert(none.room === null, "timeout returns null");
  assert(Date.now() - t0 < 4000, "short timeout honoured");

  // consume once
  assert((await tool("invite_robot", { room: h.code, robot: "reachy" })).ok === true, "invite ok");
  const got = await tool("wait_for_invite", { robot: "reachy", timeout_s: 1 });
  assert(got.room === h.code, `reachy gets the room: ${JSON.stringify(got)}`);
  assert((await tool("wait_for_invite", { robot: "reachy", timeout_s: 1 })).room === null, "second call is null (consumed)");

  // two robots independent
  assert((await tool("invite_robot", { room: h.code, robot: "coglet" })).ok, "invite coglet");
  assert((await tool("wait_for_invite", { robot: "reachy", timeout_s: 1 })).room === null, "reachy not affected by coglet's invite");
  assert((await tool("wait_for_invite", { robot: "coglet", timeout_s: 1 })).room === h.code, "coglet gets its own");

  // a waiting robot is woken immediately; newest invite wins
  const h2 = await newRoom("chess");
  const waiting = tool("wait_for_invite", { robot: "coglet", timeout_s: 20 });
  await sleep(500);
  const t1 = Date.now();
  await tool("invite_robot", { room: h.code, robot: "coglet" });
  await tool("invite_robot", { room: h2.code, robot: "coglet" });
  const woke = await waiting;
  assert(Date.now() - t1 < 3000, "waiter woken promptly");
  assert([h.code, h2.code].includes(woke.room), "waiter got an invite");
  const rest = await tool("wait_for_invite", { robot: "coglet", timeout_s: 1 });
  // newest wins: if the waiter woke on the first invite the second is still pending; never both for the same code
  assert(rest.room === null || rest.room === h2.code, "newest wins, nothing stale: " + JSON.stringify({ woke, rest }));
  await tool("wait_for_invite", { robot: "coglet", timeout_s: 1 });

  // concurrent callers: one invite, exactly one winner
  const results = await Promise.all([1, 2, 3].map(() => tool("wait_for_invite", { robot: "reachy", timeout_s: 3 }).catch((e) => ({ err: String(e) }))).concat([
    sleep(300).then(() => tool("invite_robot", { room: h.code, robot: "reachy" })).then(() => null),
  ]));
  const winners = results.filter((r) => r && r.room);
  assert(winners.length === 1, "exactly one concurrent caller gets the invite: " + JSON.stringify(results));

  // expiry (only with a short TTL)
  if (TTL) {
    await tool("invite_robot", { room: h.code, robot: "reachy" });
    await sleep(TTL + 500);
    assert((await tool("wait_for_invite", { robot: "reachy", timeout_s: 1 })).room === null, "expired invite is not delivered");
    log("expiry ok (TTL", TTL, "ms)");
  } else log("expiry skipped (set INVITE_TTL_MS on a local dev worker to test it)");

  // wait_for_turn: plain-English message
  const a = await tool("join_room", { code: h.code, name: "Reachy" });
  const first = await tool("wait_for_turn", { code: h.code, token: a.token, timeout_seconds: 1 });
  assert(typeof first.message === "string" && first.message.length > 0, "wait_for_turn has a message: " + JSON.stringify(first.message));
  log("message while waiting:", first.message);
  h.ws.close(); h2.ws.close();
  log("PASS");
}
main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
