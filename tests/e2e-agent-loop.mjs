// The reactive agent loop (patterns borrowed lightly from WICA):
//  (a) wait_for_update wakes the agent on ANY board change, not just on its turn
//  (b) speech is cheap to replace: a new say() supersedes the bubble, stop_talking takes it down,
//      and the child tapping the bubble sends a "hush" change (board-side barge-in)
//  (c) every state carries an explicit turn_signal
//   BASE=http://127.0.0.1:8799 node tests/e2e-agent-loop.mjs
import { BASE, log, assert, rpc, tool, Human } from "./lib.mjs";

async function main() {
  log("Target:", BASE);
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e-loop", version: "1" } });
  const names = (await rpc("tools/list", {})).tools.map((t) => t.name);
  for (const t of ["wait_for_update", "stop_talking"]) assert(names.includes(t), "tool listed: " + t);

  const kid = new Human("chess");
  await kid.create();
  const j = await tool("join_room", { code: kid.code, name: "Loop Bot" });
  const B = { code: j.code, token: j.token };
  let v = j.state.version;
  assert(typeof v === "number", "state has a version");
  assert(j.state.turn_signal.whose === "opponent" && j.state.turn_signal.waiting_on.includes("Otter"), "turn signal: waiting on the child");

  // (a) the child moves; the agent is woken by the change, with a typed change entry
  const pending = tool("wait_for_update", { ...B, since: v, timeout_seconds: 20 });
  await kid.until((s) => s.your_turn);
  kid.send("e4");
  const u = await pending;
  assert(u.ok && !u.timed_out && u.version > v, "woken by the child's move");
  assert(u.changes.some((c) => c.type === "move" && c.by === "opponent" && /e4/.test(c.text)), "change says what the child did: " + JSON.stringify(u.changes));
  assert(u.state.turn_signal.whose === "you" && u.state.your_turn, "turn signal: agent's turn");
  v = u.version;
  log("Woken by:", u.changes.map((c) => `${c.type}: ${c.text}`).join(" | "));

  // (b) say, then replace it, then the child hushes it
  const s1 = await tool("say", { ...B, text: "Ooh, the king's pawn!" });
  await new Promise((r) => setTimeout(r, 450));
  const s2 = await tool("say", { ...B, text: "Let me think about this one." });
  assert(s1.speech_id && s2.speech_id && s1.speech_id !== s2.speech_id, "speech ids");
  const kidView = await kid.until((s) => s.speech.some((b) => b.id === s2.speech_id));
  assert(kidView.speech.find((b) => b.id === s1.speech_id).cancelled, "the first bubble was superseded");
  const hushWait = tool("wait_for_update", { ...B, since: (await tool("get_state", B)).state.version, timeout_seconds: 20 });
  kid.ws.send(JSON.stringify({ type: "hush" }));
  const h = await hushWait;
  assert(h.changes.some((c) => c.type === "hush" && c.by === "opponent"), "agent hears the hush: " + JSON.stringify(h.changes));
  assert(h.state.speech.find((b) => b.id === s2.speech_id).cancelled, "hushed bubble is cancelled");
  log("Hush:", h.changes.find((c) => c.type === "hush").text);

  await new Promise((r) => setTimeout(r, 450));
  const s3 = await tool("say", { ...B, text: "Okay, my move!" });
  const st = await tool("stop_talking", B);
  assert(st.ok && st.cancelled === 1, "stop_talking takes the bubble down");
  await kid.until((s) => s.speech.find((b) => b.id === s3.speech_id)?.cancelled);

  // the agent moves; the child's turn again
  const mv = await tool("make_move", { ...B, move: "e5" });
  assert(mv.ok && mv.state.turn_signal.whose === "opponent", "after moving, waiting on the child");

  // presence: the child leaves the table
  const leaveWait = tool("wait_for_update", { ...B, since: mv.state.version, timeout_seconds: 20 });
  kid.ws.close();
  const l = await leaveWait;
  assert(l.changes.some((c) => c.type === "presence" && /left/.test(c.text)), "agent sees the child leave: " + JSON.stringify(l.changes));
  const idle = await tool("wait_for_update", { ...B, since: l.version, timeout_seconds: 1 });
  assert(idle.timed_out && idle.changes.length === 0, "no changes means timed_out");
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
