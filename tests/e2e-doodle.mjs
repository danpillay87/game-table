// End-to-end Guess My Doodle (freeform): the child (websocket, like the UI) and an agent (MCP only).
// No word is needed; guesses are free text; the drawer says yes; the pen passes; an optional secret word is
// matched forgivingly and never reaches the guesser. The agent looks at the drawing with get_drawing (a real PNG).
//   BASE=http://127.0.0.1:8799 node tests/e2e-doodle.mjs
import { BASE, log, assert, rpc, tool, Human } from "./lib.mjs";
import { WORDS, shapesToStrokes } from "../shared/games/doodle.js";

const recipe = (w) => WORDS.find((x) => x.word === w).recipe;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  log("Target:", BASE);
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e-doodle", version: "1" } });
  const tools = (await rpc("tools/list", {})).tools.map((t) => t.name);
  assert(tools.includes("get_drawing"), "get_drawing listed");
  assert((await tool("list_games", {})).games.some((g) => g.id === "doodle" && g.status === "live"), "doodle is live");
  const rules = (await tool("get_rules", { game: "doodle" })).rules.join(" ");
  assert(/ANYTHING/.test(rules) && /can't draw/.test(rules) && /"guess"/.test(rules) && /PASS THE PEN/.test(rules), "rules text covers freeform, robots can't draw, guess format, pass the pen");

  const kid = new Human("doodle");
  await kid.create();
  const j = await tool("join_room", { code: kid.code, name: "Doodle Bot" });
  const B = { code: j.code, token: j.token };

  // ---- round 1: the child draws anything (no word), the robot guesses in free text ----
  const s0 = await kid.until((st) => st.phase === "draw" && st.board.you_are === "drawer");
  assert(s0.board.options.length === 3, "optional word ideas on offer");
  assert(!s0.board.has_word && s0.board.word === null, "no word is required");
  const v0 = (await tool("get_state", B)).state;
  const wake = tool("wait_for_update", { ...B, since: v0.version, timeout_seconds: 20 });
  for (const st of shapesToStrokes(recipe("house")).strokes) kid.send({ stroke: st });
  kid.send({ done: true });
  assert((await wake).changes.some((c) => c.type === "draw" && c.by === "opponent"), "agent is woken by the child drawing");
  const turn = await tool("wait_for_turn", { ...B, timeout_seconds: 10 });
  assert(!turn.timed_out && /guess/i.test(turn.message), "wait_for_turn message tells the robot to guess: " + turn.message);
  const pic = await rpc("tools/call", { name: "get_drawing", arguments: B });
  const img = pic.content.find((c) => c.type === "image");
  assert(img && img.mimeType === "image/png" && Buffer.from(img.data, "base64").subarray(1, 4).toString() === "PNG", "get_drawing returns a real PNG");
  const g1 = await tool("make_move", { ...B, move: { guess: "a little purple castle" } });
  assert(g1.ok && !g1.event.right, "any free-text guess is allowed: " + JSON.stringify(g1.error || g1.event));
  const g2 = await tool("make_move", { ...B, move: "maybe a tiny house?" });
  assert(g2.ok, "plain text works as a guess too");
  const seen = await kid.until((st) => st.board.guesses.length === 2);
  assert(seen.board.guesses[0].text === "a little purple castle" && seen.board.guesses[1].by === "opponent", "the child sees every guess live");
  assert(seen.legal_moves.includes('{"accept":true}'), "drawer is offered 'that's it'");
  assert(!(await tool("make_move", { ...B, move: { accept: true } })).ok, "the guesser can't accept their own guess");
  kid.send({ accept: 2 });
  const over = await kid.until((st) => st.phase === "roundover");
  assert(over.board.last_round.guessed && over.board.last_round.answer === "maybe a tiny house", "the drawer's 'yes' ends the round: " + JSON.stringify(over.board.last_round));
  assert(over.board.scores[0] === 1 && over.board.scores[1] === 2, "guesser 2, drawer 1");

  // ---- pass the pen: the robot draws (agents may use shapes), the child guesses by typing ----
  const w1 = await tool("wait_for_turn", { ...B, timeout_seconds: 1 });
  assert(/Pass the pen|pass the pen/.test(w1.message), "robot told how to move on: " + w1.message);
  kid.send({ next: "pass" });
  const r2 = await kid.until((st) => st.board.round === 2 && st.phase === "draw");
  assert(r2.board.you_are === "guesser", "pen passed: the child now guesses");
  const dw = await tool("wait_for_turn", { ...B, timeout_seconds: 5 });
  assert(dw.state.board.you_are === "drawer", "robot holds the pen");
  assert((await tool("make_move", { ...B, move: { shapes: recipe("sun"), done: true } })).ok, "agent can draw with shapes");
  await kid.until((st) => st.board.done_drawing);
  kid.send({ guess: "A shiny yellow thing!" });
  const kg = await kid.until((st) => st.board.guesses.length === 1);
  assert(kg.board.guesses[0].by === "you" && kg.board.guesses[0].text === "A shiny yellow thing", "child's free-text guess is cleaned and shown");
  kid.send({ guess: "you sh1t" });
  await sleep(300);
  assert(kid.errors.length > 0, "rude guesses refused: " + kid.errors);
  kid.errors.length = 0;
  assert((await tool("make_move", { ...B, move: { accept: true } })).ok, "the robot drawer says yes");
  await kid.until((st) => st.phase === "roundover");

  // ---- round 3: keep the pen; child sets a secret word; forgiving match; the robot never sees it ----
  kid.send({ next: "pass" }); // pen goes back to the child
  await kid.until((st) => st.board.round === 3 && st.phase === "draw");
  assert((await tool("make_move", { ...B, move: { next: "again" } })).error, "next only works between rounds");
  kid.send({ word: "Ice Cream" });
  const w = await kid.until((st) => st.board.has_word && st.board.word === "ice cream");
  const rv = (await tool("get_state", B)).state;
  assert(rv.board.word === null && rv.board.word_length === 8, "robot sees only the word length");
  assert(!JSON.stringify(rv).toLowerCase().includes("ice cream"), "the secret word never reaches the guesser");
  for (const st of shapesToStrokes(recipe("ice cream")).strokes) kid.send({ stroke: st });
  kid.send({ done: true });
  await kid.until((st) => st.board.done_drawing);
  const bad = await tool("make_move", { ...B, move: { guess: "pizza" } });
  assert(bad.ok && !bad.event.right, "wrong word guess");
  const good = await tool("make_move", { ...B, move: { guess: "Is it an icecreem?" } });
  assert(good.ok && good.event.right, "typo + spaces + wording still match: " + JSON.stringify(good));
  const fin1 = await kid.until((st) => st.phase === "roundover");
  assert(fin1.board.last_round.word === "ice cream", "word revealed at the end");

  kid.send({ end: true });
  const fin = await kid.until((st) => st.status === "finished");
  assert(fin.board.history.length === 3, "three rounds recorded");
  kid.ws.send(JSON.stringify({ type: "rematch" }));
  const r4 = await kid.until((st) => st.round === 2 && st.phase === "draw");
  assert(r4.board.you_are === "drawer", "rematch: child draws first again");
  kid.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
