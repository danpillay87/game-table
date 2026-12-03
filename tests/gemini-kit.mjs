// The Gemini function-declaration kit: declarations stay inside Gemini's schema subset, and
// function-style calls (POST /api/call) with JSON-text moves work.
//   BASE=https://game-table.danpillay87.workers.dev node tests/gemini-kit.mjs
import { BASE, log, assert, Human } from "./lib.mjs";

const call = async (name, args) => (await fetch(`${BASE}/api/call`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, arguments: args }) })).json();

async function main() {
  log("Target:", BASE);
  const { function_declarations: decls } = await (await fetch(`${BASE}/api/tools?format=gemini`)).json();
  assert(decls.length >= 14, "all tools declared");
  const banned = new Set(["anyOf", "oneOf", "allOf", "default", "maxLength", "additionalProperties", "$schema", "annotations"]);
  const walk = (o, path) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o)) {
      assert(!banned.has(k), `unsupported schema key ${k} at ${path}`);
      walk(v, `${path}.${k}`);
    }
  };
  for (const d of decls) {
    walk(d.parameters, d.name);
    if (d.parameters) assert(Object.keys(d.parameters.properties || {}).length > 0, `${d.name}: no empty parameter objects`);
  }
  assert(decls.find((d) => d.name === "make_move").parameters.properties.move.type === "string", "move is declared as text");
  log(`${decls.length} declarations OK`);

  const kid = new Human("battleships");
  await kid.create();
  const j = await call("join_room", { code: kid.code, name: "Gemini Bot" });
  assert(j.ok, "join via /api/call");
  const r = await call("make_move", { code: j.code, token: j.token, move: '{"type":"random"}' });
  assert(r.ok && r.event.kind === "place", "JSON-text move accepted: " + JSON.stringify(r).slice(0, 200));
  const t = await call("make_move", { code: j.code, token: j.token, move: "{not json" });
  assert(t.error, "broken JSON is treated as plain text and rejected kindly");
  kid.ws.close();
  log("PASS");
}
main().catch((e) => { console.error("FAIL", e); process.exit(1); }).then(() => process.exit(0));
