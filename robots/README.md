# Bringing a robot to the table

Game Table doesn't depend on any particular robot. Anything that can call MCP tools, or plain functions, can sit down and play. Both of our robots run **Gemini Live**: Reachy Mini's conversation app and Coglet's bridge. Gemini Live calls *functions* rather than MCP servers, so both use the same function-declaration kit below.

- **Function declarations:** `GET https://game-table.danpillay87.workers.dev/api/tools?format=gemini` (Gemini's `function_declarations` shape)
- **Run a call:** `POST /api/call {"name": "...", "arguments": {...}}`, or `GameTable.handle_function_call()` in Python
- **Python client:** [`game_table.py`](game_table.py), standard library only, Python 3.8+
- MCP clients can still use `https://game-table.danpillay87.workers.dev/mcp` directly.

> **Status:** this is the kit only. Nothing has been installed on Reachy or Coglet. Installing is a separate step, after their logs are debugged, and only with Dan's explicit yes.

## How a robot should behave

1. **Join with the code the child reads out.** `join_room` with `code="otter 37"` and `name="Reachy"`. Spaces, case and dashes don't matter. The Python client keeps the `token` for you.
2. **React to the board, not only when spoken to.** Run a background loop on `wait_for_update`. For each batch of changes, give the model a short nudge such as "At the game table: Otter fired at B7: hit." `GameTable.watch()` does this and yields `Nudge` objects.
3. **Let the child interrupt.** If a change has type `hush`, the child tapped the speech bubble: stop playing audio and listen. When the robot hears the child talk over it, call `stop_talking` so the bubble goes too.
4. **Take turns clearly.** Move when `state.turn_signal.whose` is `"you"`. When it's `"opponent"`, keep quiet and encourage. `turn_signal.waiting_seconds` tells you when a gentle nudge is welcome ("Take your time!").
5. **Talk like a friend at the table.** Use `say` for a short bubble (≤140 characters) that matches what the robot says aloud. A new `say` replaces the last one.

## Gemini Live setup (Reachy and Coglet)

The same four steps for both robots:

1. **Declare the tools.** Fetch `/api/tools?format=gemini` once at start-up and add it to the Live session config:

   ```python
   from game_table import GameTable, function_tools
   gt = GameTable(name="Reachy")                       # or "Coglet"
   decls = function_tools()["function_declarations"]
   config = {
       "response_modalities": ["AUDIO"],
       "tools": [{"function_declarations": decls}],
       "system_instruction": SYSTEM_PROMPT,            # see below; append to the robot's existing prompt
   }
   ```

   `make_move.move` is declared as text. Plain moves like `"B7"`, `"e4"` or `"CAT at F5 across"` work as they are, and object moves are sent as JSON text (for example `{"guess":"cat"}`), which the server parses.

2. **Answer function calls.** When the session sends a `tool_call`, run each function call through the client and send back a function response with the same `id` and `name`:

   ```python
   responses = []
   for fc in msg.tool_call.function_calls:
       result, png = gt.handle_function_call(fc.name, dict(fc.args or {}))
       responses.append({"id": fc.id, "name": fc.name, "response": result})
       if png:   # get_drawing: show the model the actual picture
           await session.send_realtime_input(media={"data": png, "mime_type": "image/png"})
   await session.send_tool_response(function_responses=responses)
   ```

   `handle_function_call` fills in the room code and token after `join_room`/`create_room`, and turns network errors into a polite error result instead of an exception.

3. **React to the board.** Once the robot has joined, run `gt.watch()` in a background thread or task. For each `nudge.text`, send it as client text, so the model speaks up when Isaac moves:

   ```python
   for nudge in gt.watch():
       if nudge.hush:
           stop_playback()                              # the child tapped the bubble
       elif nudge.text:
           await session.send_client_content(turns={"role": "user", "parts": [{"text": f"[game] {nudge.text}"}]}, turn_complete=True)
   ```

   The `[game]` prefix tells the model this is the board talking, not the child. The system prompt below explains it.

4. **Interruptions.** Gemini Live already handles voice barge-in: when it reports `interrupted`, stop playback as usual and also call `gt.call("stop_talking")` so the on-screen bubble goes away. A `hush` from the board should stop playback in the same way.

### Where it goes

- **Reachy Mini:** the conversation app's Gemini Live session (currently `gemini-3.8-live`, voice Aoede). Add the declarations to its tool list next to its existing tools, and route Game Table function names to `handle_function_call`.
- **Coglet:** the bridge on its Linux VM (the model is set in `config/bridge.json`). Add the declarations in the same place, and route the calls the same way. No brain switch is needed.

Keep each robot's own tools as they are. The Game Table names (`join_room`, `make_move`, `say`, …) don't collide with them, but check the robot's existing names before installing.

## Suggested system prompt (append to the robot's own)

> You can also play board games with a child at the Game Table. Be warm, encouraging and brief: one or two short sentences at a time. Celebrate their good moves, be a gracious loser, and never ask for personal information. When the child reads out a room code, call join_room. Use the game tools to see the board and make your own moves. Don't make moves for the child. Messages that start with "[game]" come from the board, not from the child: react to them naturally, and when one says it's your turn, make your move. When you talk about the game, also call say with a short version of what you said. If the child starts talking, stop and listen.

## Try it from a terminal

```bash
python robots/game_table.py tools                         # Gemini function declarations
python robots/game_table.py watch OTTER-37 --name Reachy  # prints the nudges a robot would get
python robots/game_table.py demo OTTER-37 --name Testbot  # plays random legal moves (Battleships, Chess)
```

`tests/e2e-robot-client.mjs` runs the demo against a scripted child for a full Battleships game. `tests/gemini-kit.mjs` checks that the Gemini declarations stay within Gemini's schema subset and that JSON-text moves work.
