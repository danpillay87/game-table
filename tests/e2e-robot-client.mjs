// The Python robot client (robots/game_table.py) plays a whole Battleships game against a scripted
// child. Needs python on PATH.
//   BASE=http://127.0.0.1:8799 node tests/e2e-robot-client.mjs
import { spawn } from "node:child_process";
import { BASE, log, assert, Human } from "./lib.mjs";

async function main() {
  log("Target:", BASE);
  const kid = new Human("battleships");
  await kid.create();
  const py = spawn(process.env.PYTHON || "python", ["robots/game_table.py", "--base", BASE, "demo", kid.code, "--name", "Pybot"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONUNBUFFERED: "1" } });
  let out = "";
  py.stdout.on("data", (d) => (out += d));
  py.stderr.on("data", (d) => (out += d));
  const exited = new Promise((res) => py.on("exit", res));

  kid.send("random");
  for (let guard = 0; guard < 200; guard++) {
    const s = await kid.until((st) => st.status === "finished" || (st.your_turn && st.phase === "playing"), 60000);
    if (s.status === "finished") break;
    const next = s.legal_moves[0];
    const before = s.board.my_shots.length;
    kid.send(next);
    await kid.until((st) => st.board.my_shots.length > before || st.status === "finished");
  }
  const fin = await kid.until((st) => st.status === "finished");
  const code = await exited;
  assert(code === 0, "python client exited cleanly:\n" + out.slice(-800));
  assert(/Joined/.test(out) && /Otter fired/.test(out), "client printed nudges:\n" + out.slice(0, 600));
  assert(/It's your turn/.test(out), "client was told when it was its turn");
  log(`Finished: ${fin.winner.name} won. Python client output sample:`);
  console.log(out.split("\n").slice(0, 6).map((l) => "    " + l).join("\n"));
  kid.ws.close();
  log("PASS");
}

main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
