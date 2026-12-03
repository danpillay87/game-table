#!/usr/bin/env python3
"""Game Table client for robots and voice agents. Python 3.8+, standard library only.

Use it three ways:

1. As a library inside a robot's brain (Reachy's conversation app, Coglet's bridge, ...):

       from game_table import GameTable
       gt = GameTable(name="Reachy")
       gt.join("otter 37")                        # the code the child reads out
       for nudge in gt.watch():                   # react to the board (wait_for_update)
           if nudge.hush:     stop_speaking()      # child tapped the bubble: barge-in
           elif nudge.text:   tell_the_model(nudge.text)

   and route the model's function calls (Gemini Live: tool_call.function_calls) through
   `gt.handle_function_call(name, args)`, which returns (response_dict, png_bytes_or_None).

2. To print function declarations for a model that calls functions instead of MCP:

       python game_table.py tools                    # Gemini function_declarations (default)
       python game_table.py tools --format openai    # OpenAI-style function tools

3. To try it from a terminal:

       python game_table.py watch OTTER-37 --name Reachy   # print what a robot would be told
       python game_table.py demo OTTER-37 --name Testbot   # play random legal moves (Battleships, Chess)
"""
import argparse
import json
import random
import sys
import time
import urllib.request

DEFAULT_BASE = "https://game-table.danpillay87.workers.dev"
# Cloudflare turns away the default "Python-urllib" user agent, so say who we are.
HEADERS = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "game-table-robot/1.0 (+https://github.com/danpillay87/game-table)"}


class Nudge:
    """One wake-up from the board, already phrased for a voice model."""

    def __init__(self, text, hush=False, your_turn=False, finished=False, state=None, changes=None):
        self.text, self.hush, self.your_turn, self.finished = text, hush, your_turn, finished
        self.state, self.changes = state or {}, changes or []

    def __repr__(self):
        return f"Nudge(hush={self.hush}, your_turn={self.your_turn}, text={self.text!r})"


class GameTable:
    def __init__(self, base=DEFAULT_BASE, name="Robot", timeout=40):
        self.base, self.name, self.timeout = base.rstrip("/"), name, timeout
        self.code = self.token = None
        self.version = None
        self._id = 0

    # ---- MCP over HTTP (JSON-RPC) ----
    def _rpc(self, method, params):
        self._id += 1
        body = json.dumps({"jsonrpc": "2.0", "id": self._id, "method": method, "params": params}).encode()
        req = urllib.request.Request(self.base + "/mcp", data=body, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            msg = json.loads(r.read())
        if "error" in msg:
            raise RuntimeError(msg["error"]["message"])
        return msg["result"]

    def call(self, tool, /, **arguments):
        """Call any Game Table tool. code/token are filled in once you've joined."""
        seatless = ("list_games", "get_rules", "create_room", "join_room")
        if self.code and "code" not in arguments and tool not in seatless:
            arguments["code"] = self.code
        if self.token and "token" not in arguments and tool not in seatless:
            arguments["token"] = self.token
        res = self._rpc("tools/call", {"name": tool, "arguments": arguments})
        out = res.get("structuredContent") or json.loads(res["content"][-1]["text"])
        image = next((c for c in res.get("content", []) if c.get("type") == "image"), None)
        if image:
            out["image_png_base64"] = image["data"]
        if isinstance(out, dict) and out.get("state", {}).get("version") is not None:
            self.version = out["state"]["version"]
        return out

    def tools(self):
        return self._rpc("tools/list", {})["tools"]

    def handle_function_call(self, name, args=None):
        """Run one function call from a model and shape the result for a function response.

        Returns (response, png): `response` is a small JSON-safe dict for the function response;
        `png` is the drawing as PNG bytes for get_drawing (send it to the model as an image input,
        since Live function responses are JSON), otherwise None.
        """
        args = dict(args or {})
        try:
            out = self.call(name, **args)
        except Exception as e:  # network trouble: tell the model rather than crash the robot
            return {"error": f"Game Table is unreachable right now ({e.__class__.__name__}). Try again in a moment."}, None
        png = None
        if isinstance(out, dict) and out.get("image_png_base64"):
            import base64
            png = base64.b64decode(out.pop("image_png_base64"))
        if name in ("join_room", "create_room") and out.get("ok"):
            self.code, self.token = out["code"], out["token"]
            self.version = out["state"]["version"]
        return out, png

    # ---- seats ----
    def join(self, code, name=None):
        r = self.call("join_room", code=code, name=name or self.name)
        if r.get("error"):
            raise RuntimeError(r["error"])
        self.code, self.token = r["code"], r["token"]
        self.version = r["state"]["version"]
        return r

    def create(self, game, name=None):
        r = self.call("create_room", game=game, name=name or self.name)
        if r.get("error"):
            raise RuntimeError(r["error"])
        self.code, self.token = r["code"], r["token"]
        self.version = r["state"]["version"]
        return r

    # ---- reacting to the board ----
    def watch(self, poll_seconds=20):
        """Yield a Nudge for the table as it is now, then one every time something changes."""
        now = self.call("get_state")
        if now.get("ok"):
            yield describe([], now["state"])
        failures = 0
        while True:
            try:
                r = self.call("wait_for_update", since=self.version, timeout_seconds=poll_seconds)
                failures = 0
            except (OSError, ValueError) as e:  # network blip (URLError, timeout, reset): keep the robot going
                failures += 1
                if failures > 5:
                    yield Nudge(f"I can't reach the game table right now ({e.__class__.__name__}).", finished=True)
                    return
                time.sleep(min(2 * failures, 10))
                continue
            if r.get("error"):
                yield Nudge(f"The game room has closed ({r['error']}).", finished=True)
                return
            self.version = r["version"]
            if r.get("timed_out"):
                continue
            yield describe(r["changes"], r["state"])


def describe(changes, state):
    """Turn a batch of changes into one short instruction for a voice model."""
    hush = any(c["type"] == "hush" for c in changes)
    theirs = [c["text"] for c in changes if c.get("by") == "opponent" and c["type"] not in ("hush", "presence", "speech")]
    sig = state.get("turn_signal", {})
    your_turn = sig.get("whose") in ("you", "both") and state.get("your_turn")
    finished = state.get("status") == "finished"
    if hush:
        return Nudge("The child tapped your speech bubble. Stop talking now and listen to them.", hush=True, your_turn=your_turn, state=state, changes=changes)
    parts = []
    if theirs and not your_turn and not finished:  # on your turn the summary already says what they did
        parts.append("At the game table: " + "; ".join(theirs) + ".")
    for c in changes:
        if c["type"] == "presence" and c.get("by") == "opponent":
            parts.append(c["text"] + ".")
    if finished:
        parts.append(state.get("summary", "The game is over.") + " Say something kind about the game.")
    elif your_turn:
        parts.append("It's your turn. " + state.get("summary", ""))
    text = " ".join(p for p in parts if p).strip()
    return Nudge(text or None, your_turn=your_turn, finished=finished, state=state, changes=changes)


def function_tools(base=DEFAULT_BASE, fmt="gemini"):
    req = urllib.request.Request(f"{base.rstrip('/')}/api/tools?format={fmt}", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


# ---- command line ----
def _demo_move(state):
    legal = state.get("legal_moves") or []
    if state["game"] == "battleships" and state.get("phase") == "placing":
        return "random"
    concrete = [m for m in legal if not m.startswith("<") and not m.startswith("{")]
    return random.choice(concrete) if concrete else None


def main(argv=None):
    ap = argparse.ArgumentParser(description="Game Table robot client")
    ap.add_argument("--base", default=DEFAULT_BASE)
    sub = ap.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("tools", help="print function definitions")
    t.add_argument("--format", choices=["gemini", "openai", "mcp"], default="gemini")
    for nm in ("watch", "demo"):
        s = sub.add_parser(nm)
        s.add_argument("code")
        s.add_argument("--name", default="Robot")
        s.add_argument("--max-moves", type=int, default=300)
    a = ap.parse_args(argv)

    if a.cmd == "tools":
        print(json.dumps(function_tools(a.base, a.format), indent=2))
        return 0
    gt = GameTable(a.base, a.name)
    j = gt.join(a.code)
    print(f"Joined {gt.code} as seat {j['seat']}: {j['state']['summary']}")
    moves = 0
    for n in gt.watch():
        if n.text:
            print(("[HUSH] " if n.hush else "") + n.text)
        if a.cmd == "demo" and n.your_turn and not n.finished:
            mv = _demo_move(n.state)
            if mv is None:
                print("(demo only knows Battleships and Chess moves)")
                return 1
            r = gt.call("make_move", move=mv)
            moves += 1
            print(f"  -> {mv}: {r.get('event', {}).get('text') or r.get('error')}")
            if moves >= a.max_moves:
                return 0
        if n.finished:
            return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
