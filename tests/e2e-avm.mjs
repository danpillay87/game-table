// End-to-end Animal, Vegetable or Mineral: the child (websocket, like the UI) and a robot (MCP tools only),
// in both roles. Checks the secret never leaks to the asker (state, wait_for_update, spectator), the category
// question, the 20-question counter, the final guess, the reveal, the role swap and the wait_for_turn messages.
//   BASE=http://127.0.0.1:8799 node tests/e2e-avm.mjs
import { BASE, log, assert, rpc, tool, Human } from "./lib.mjs";

const SECRET1 = "Zanzibar Zebra";
const SECRET2 = "Wibbly Wobbly Cheese";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const leak1 = (o) => JSON.stringify(o).toLowerCase().includes("zanzibar");
const leak2 = (o) => JSON.stringify(o).toLowerCase().includes("wibbly");

async function main() {
  log("Target:", BASE);
  const list = await tool("list_games", {});
  assert(list.games.some((g) => g.id === "avm" && g.status === "live" && /Animal, Vegetable or Mineral/.test(g.title)), "avm in the game list");
  const rules = (await tool("get_rules", { game: "avm" })).rules.join(" ");
  assert(/"secret"/.test(rules) && /"ask"/.test(rules) && /"answer"/.test(rules) && /"verdict"/.test(rules) && /"guess"/.test(rules) && /"next"/.test(rules) && /Your answer\./.test(rules), "rules text documents every move and the wait_for_turn message");
  const noBot = await fetch(`${BASE}/api/rooms`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ game: "avm", name: "Otter", house_bot: true }) }).then((r) => r.json());
  assert(noBot.error, "Pebble can't play this one, kindly refused: " + JSON.stringify(noBot));

  const kid = new Human("avm");
  await kid.create();
  const j = await tool("join_room", { code: kid.code, name: "Reachy" });
  const B = { code: j.code, token: j.token };

  // ---- round 1: the child thinks, the robot asks ----
  await kid.until((st) => st.phase === "think" && st.board.you_are === "thinker");
  const w0 = await tool("wait_for_turn", { ...B, timeout_seconds: 1 });
  assert(w0.timed_out && /Waiting/.test(w0.message), "robot waits while the child thinks: " + w0.message);
  kid.send({ secret: SECRET1 });
  await kid.until((st) => st.phase === "category");
  const wake = tool("wait_for_update", { ...B, timeout_seconds: 10 });
  kid.send({ category: "animal" });
  const u = await wake;
  assert(!leak1(u), "no secret in wait_for_update");
  const spectator = (await tool("get_state", { code: kid.code })).state;
  assert(!leak1(await tool("get_state", B)) && !leak1(spectator), "no secret in the asker's or a spectator's get_state");
  const turn = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(!turn.timed_out && /Otter answered: Animal/.test(turn.message) && /ask/i.test(turn.message), "category message: " + turn.message);
  assert(turn.state.board.category === "animal" && turn.state.board.questions_used === 1 && turn.state.board.questions_left === 19, "question 1 was the category");
  assert(turn.state.board.secret === null && turn.state.board.secret_set === true, "asker knows a secret exists, not what");

  assert((await tool("make_move", { ...B, move: { ask: "Is it bigger than a cat?" } })).ok, "robot asks");
  const q = await kid.until((st) => st.phase === "answer");
  assert(q.board.pending_question === "Is it bigger than a cat?" && q.board.answer_options.length === 4, "child sees the question and four answers");
  assert(q.board.secret === SECRET1, "thinker sees their own secret");
  kid.send({ answer: "yes" });
  const a1 = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(/answered: Yes/.test(a1.message) && /Your turn to ask \(18 questions left\)/.test(a1.message), "answer message: " + a1.message);
  for (const [ans, label] of [["no", "No"], ["sometimes", "Sometimes"], ["dont_know", "Don't know"]]) {
    await tool("make_move", { ...B, move: "Question for " + label + "?" });
    await kid.until((st) => st.phase === "answer");
    kid.send({ answer: ans });
    const m = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
    assert(m.message.includes("answered: " + label), "answer " + ans + ": " + m.message);
  }
  assert((await tool("make_move", { ...B, move: { guess: "a lion" } })).ok, "final guess any time");
  const jv = await kid.until((st) => st.phase === "judge" && st.board.pending_guess === "a lion");
  assert(jv.legal_moves.includes('{"verdict":"right"}'), "child confirms right/wrong");
  kid.send({ verdict: "wrong" });
  await kid.until((st) => st.phase === "ask");
  const wj = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(/isn't "a lion"/.test(wj.message), "wrong-guess message: " + wj.message);
  assert(!leak1(await tool("get_state", B)), "still no leak after a wrong guess");
  assert((await tool("make_move", { ...B, move: { guess: SECRET1 } })).ok, "second guess");
  await kid.until((st) => st.phase === "judge");
  kid.send({ verdict: "right" });
  const end1 = await kid.until((st) => st.phase === "roundover");
  assert(end1.board.last_round.found && end1.board.secret === SECRET1, "secret revealed to the child");
  const rev = (await tool("get_state", B)).state;
  assert(rev.board.secret === SECRET1, "and to the robot, once the round is over");
  assert(rev.board.scores[1] === 2 && rev.board.scores[0] === 1, "asker 2, thinker 1");

  // ---- round 2: roles swap; the robot thinks, the child asks and uses all 20 questions ----
  kid.send({ next: true });
  const r2 = await kid.until((st) => st.board.round === 2 && st.phase === "think");
  assert(r2.board.you_are === "asker", "roles swapped");
  const tt = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(tt.state.board.you_are === "thinker" && /think of something/i.test(tt.message), "robot told to think: " + tt.message);
  assert((await tool("make_move", { ...B, move: { secret: SECRET2 } })).ok, "robot sets a secret");
  const cat = await kid.until((st) => st.phase === "category");
  assert(!leak2(cat), "child doesn't see the robot's secret");
  const c = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(/animal, vegetable, mineral or other/.test(c.message), "robot told the category question: " + c.message);
  assert(!(await tool("make_move", { ...B, move: { category: "other" } })).error, "robot answers the category");
  await kid.until((st) => st.phase === "ask");
  for (let n = 2; n <= 20; n++) {
    kid.send({ ask: `Is it thing number ${n}?` });
    const w = await tool("wait_for_turn", { ...B, timeout_seconds: 8 });
    assert(!w.timed_out && w.message === `Otter asked: Is it thing number ${n}? Your answer.`, "question message: " + w.message);
    assert(w.state.board.pending_question === `Is it thing number ${n}?` && w.state.board.secret === SECRET2, "thinker robot sees question and own secret");
    assert((await tool("make_move", { ...B, move: { answer: n % 2 ? "no" : "sometimes" } })).ok, "robot answers");
    const st = await kid.until((s) => s.phase === "ask" && s.board.questions_used === n);
    assert(!leak2(st), "no leak to the child at question " + n);
  }
  kid.errors.length = 0;
  kid.send({ ask: "A 21st question?" });
  await sleep(400);
  assert(kid.errors.some((e) => /all 20 questions/.test(e)), "21st question refused: " + kid.errors);
  kid.send({ guess: "a tasty cheese" });
  const jm = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(/guessed: a tasty cheese/.test(jm.message) && /verdict/.test(jm.message), "judge message: " + jm.message);
  assert((await tool("make_move", { ...B, move: { verdict: "wrong" } })).ok, "robot says wrong");
  const e2 = await kid.until((st) => st.phase === "roundover");
  assert(!e2.board.last_round.found && e2.board.secret === SECRET2, "thinker wins when questions run out; secret revealed");
  assert(e2.board.scores[1] === 2 + 2 && e2.board.scores[0] === 1 + 1, "scores add up: " + e2.board.scores);

  kid.send({ end: true });
  const fin = await kid.until((st) => st.status === "finished");
  assert(fin.board.history.length === 2 && fin.winner, "game finished with a winner");
  assert((await tool("rematch", B)).ok, "rematch");
  kid.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
