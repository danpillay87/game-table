// End-to-end Guess My Doodle: the child (websocket, like the UI) and an agent (MCP only) play all
// six rounds. The agent looks at the child's drawing with get_drawing (a real PNG) and draws with shapes.
//   BASE=http://127.0.0.1:8799 node tests/e2e-doodle.mjs
import { BASE, log, assert, rpc, tool, Human } from "./lib.mjs";
import { WORDS, shapesToStrokes } from "../shared/games/doodle.js";

const recipe = (w) => WORDS.find((x) => x.word === w).recipe;

async function main() {
  log("Target:", BASE);
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e-doodle", version: "1" } });
  const tools = (await rpc("tools/list", {})).tools.map((t) => t.name);
  assert(tools.includes("get_drawing"), "get_drawing listed");
  assert((await tool("list_games", {})).games.some((g) => g.id === "doodle" && g.status === "live"), "doodle is live");

  const kid = new Human("doodle");
  await kid.create();
  const j = await tool("join_room", { code: kid.code, name: "Doodle Bot" });
  const B = { code: j.code, token: j.token };
  let rounds = 0, agentDrew = 0, kidDrew = 0;

  for (let guard = 0; guard < 12; guard++) {
    const s = await kid.until((st) => st.status === "finished" || st.phase === "choose" || (st.phase === "draw" && st.board.you_are === "guesser" && st.board.strokes.length && st.board.done_drawing), 30000);
    if (s.status === "finished") break;

    if (s.board.you_are === "drawer" && s.phase === "choose") {
      // ---- the child draws ----
      assert(s.board.options.length === 3 && s.board.options.every((o) => o.emoji), "three picture options");
      const word = s.board.options[0].word;
      kid.send({ choose: word });
      const d = await kid.until((st) => st.phase === "draw" && st.board.word === word);
      assert(d.board.word_emoji, "drawer sees the word and its picture");
      const v0 = (await tool("get_state", B)).state;
      assert(v0.board.word === null && v0.board.word_length > 0 && v0.board.choices === null, "agent guesser can't see the word, gets no picture choices");
      const strokes = shapesToStrokes(recipe(word)).strokes;
      const wake = tool("wait_for_update", { ...B, since: v0.version, timeout_seconds: 20 });
      for (const st of strokes) kid.send({ stroke: st });
      kid.send({ done: true });
      const u = await wake;
      assert(u.changes.some((c) => c.type === "draw" && c.by === "opponent"), "agent is woken by the child drawing");
      await kid.until((st) => st.board.done_drawing);
      // the agent looks at the picture
      const pic = await rpc("tools/call", { name: "get_drawing", arguments: B });
      const img = pic.content.find((c) => c.type === "image");
      assert(img && img.mimeType === "image/png", "get_drawing returns an image");
      const bytes = Buffer.from(img.data, "base64");
      assert(bytes.subarray(1, 4).toString() === "PNG" && bytes.length > 300, "it's a real PNG");
      assert(pic.structuredContent.strokes.length === strokes.length, "and the stroke list");
      const wrong = await tool("make_move", { ...B, move: { guess: "a blob" } });
      assert(wrong.ok && !wrong.event.right, "wrong guess is allowed");
      const right = await tool("make_move", { ...B, move: { guess: `Is it a ${word}?` } });
      assert(right.ok && right.event.right, "right guess (natural wording)");
      kidDrew++;
    } else if (s.board.you_are === "guesser" && s.phase === "choose") {
      // ---- the agent draws ----
      const w = await tool("wait_for_turn", { ...B, timeout_seconds: 20 });
      assert(w.state.board.you_are === "drawer" && w.state.board.options.length === 3, "agent gets three options");
      const word = w.state.board.options[1].word;
      await tool("make_move", { ...B, move: { choose: word } });
      const bad = await tool("make_move", { ...B, move: { shapes: [{ shape: "spiral" }] } });
      assert(bad.error && /Unknown shape/.test(bad.error), "unknown shapes rejected");
      const drew = await tool("make_move", { ...B, move: { shapes: recipe(word), done: true } });
      assert(drew.ok, "agent draws with shapes: " + drew.error);
      await tool("say", { ...B, text: "Ta-da! What do you think it is?" });
      const k = await kid.until((st) => st.board.done_drawing && st.board.choices);
      assert(k.board.word === null && k.board.choices.length === 4 && k.board.choices.some((c) => c.word === word), "child gets four picture choices, word hidden");
      kid.send({ guess: "definitely-not-a-choice" });
      await new Promise((r) => setTimeout(r, 300));
      assert(kid.errors.some((e) => /Tap one of the pictures/.test(e)), "child can only guess from the pictures");
      kid.errors.length = 0;
      const wrongPick = k.board.choices.find((c) => c.word !== word).word;
      kid.send({ guess: wrongPick });
      await kid.until((st) => st.board.guesses.some((g) => g.by === "you" && g.text === wrongPick));
      kid.send({ guess: word });
      agentDrew++;
    }
    rounds++;
    await new Promise((r) => setTimeout(r, 150));
  }
  const fin = await kid.until((st) => st.status === "finished", 30000);
  assert(fin.board.history.length === 6 && fin.board.history.every((h) => h.guessed), "six rounds, all guessed");
  assert(fin.board.scores[0] === 9 && fin.board.scores[1] === 9, "2+1 per round each way: " + fin.board.scores);
  assert(fin.winner === null, "a 9-9 draw");
  log(`Played ${rounds} rounds (child drew ${kidDrew}, agent drew ${agentDrew}). Words: ${fin.board.history.map((h) => h.word).join(", ")}. Score ${fin.board.scores.join("-")}.`);
  kid.ws.send(JSON.stringify({ type: "rematch" }));
  const r2 = await kid.until((st) => st.round === 2 && st.phase === "choose");
  assert(r2.board.you_are === "drawer", "rematch: child draws first again");
  kid.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
