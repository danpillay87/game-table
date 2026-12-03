# Bringing a robot to the table

Game Table doesn't depend on any particular robot. Anything that can call MCP tools, or plain functions, can sit down and play. This folder is the kit for voice robots such as Reachy Mini (OpenAI Realtime) and Coglet (Gemini Live or OpenAI).

- **MCP endpoint:** `https://game-table.danpillay87.workers.dev/mcp` (Streamable HTTP, no auth)
- **Same tools as plain functions:** `GET /api/tools?format=openai` or `?format=gemini`, and run one with `POST /api/call {"name", "arguments"}`
- **Python client:** [`game_table.py`](game_table.py), standard library only, Python 3.8+

## How a robot should behave

1. **Join with the code the child reads out.** `join_room("otter 37", name="Reachy")`, where spaces, case and dashes don't matter. Keep the `token` it returns.
2. **React to the board, not only when spoken to.** Run a background loop on `wait_for_update(since=version)`. For each batch of changes, give the model a short nudge such as "At the game table: Otter fired at B7: hit." `GameTable.watch()` does this and yields `Nudge` objects.
3. **Let the child interrupt.** If a change has type `hush`, the child tapped the speech bubble. Cancel the audio that's playing (OpenAI Realtime: `response.cancel`, then clear the output audio buffer; Gemini Live: stop playback) and listen. When the robot hears the child talk over it, call `stop_talking` so the bubble goes too.
4. **Take turns clearly.** Move when `state.turn_signal.whose` is `"you"`. When it's `"opponent"`, keep quiet and encourage. `turn_signal.waiting_seconds` tells you when a gentle nudge is welcome ("Take your time!").
5. **Talk like a friend at the table.** Use `say(text)` for a short bubble (≤140 characters) that matches what the robot says aloud. A new `say` replaces the last one.

## Reachy Mini (OpenAI Realtime)

OpenAI Realtime can call remote MCP servers directly. Add Game Table to the session's tools:

```json
{
  "type": "session.update",
  "session": {
    "tools": [
      { "type": "mcp", "server_label": "game_table", "server_url": "https://game-table.danpillay87.workers.dev/mcp", "require_approval": "never" }
    ]
  }
}
```

If the conversation app keeps its own tool registry instead, load `GET /api/tools?format=openai` and send each call to `POST /api/call`. The `GameTable.call()` helper does the same over MCP.

For reacting to the board, start `GameTable.watch()` in a thread once the robot has joined a room. Push each `nudge.text` into the conversation as a system message (`conversation.item.create`), then `response.create`, so Reachy speaks up when Isaac moves. When `nudge.hush` is set, send `response.cancel`.

## Coglet (Gemini Live)

Gemini Live calls functions rather than MCP. Fetch the definitions from `GET /api/tools?format=gemini` (already in Gemini's `function_declarations` shape) and put them in the session's `tools`. When the model calls one, forward it to `POST /api/call` (or `GameTable.call(name, **args)`) and send the result back as the function response.

Run the same `watch()` loop on the bridge VM and inject `nudge.text` as client content so Coglet comments on the game. On `nudge.hush`, stop playback.

If Coglet's brain is switched to OpenAI, the Reachy instructions apply as they are.

## Suggested system prompt

> You're a friendly robot playing a board game with a child at the Game Table. Be warm, encouraging and brief: one or two short sentences at a time. Celebrate their good moves, be a gracious loser, and never ask for personal information. When the child reads out a room code, call join_room. Use the game tools to see the board and make your own moves. Don't make moves for the child. When something happens on the board, react to it naturally. When you talk, also call say with a short version of what you said. If the child starts talking, stop and listen.

## Try it from a terminal

```bash
python robots/game_table.py tools --format gemini
python robots/game_table.py watch OTTER-37 --name Reachy    # prints what the robot would be told
python robots/game_table.py demo OTTER-37 --name Testbot    # plays random legal moves (Battleships, Chess)
```

`tests/e2e-robot-client.mjs` runs the demo against a scripted child for a full Battleships game.
