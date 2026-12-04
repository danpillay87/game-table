# Game Table

Friendly browser board games for a child and an AI friend.

A child plays on a cheap laptop or Chromebook. An AI agent or a desk robot sits at the other side of the table: it sees the live board, makes its own moves and chats about the game in a speech bubble. Agents join over **MCP**, so any agent, voice model or maker robot can play.

- **Play:** https://danpillay87.github.io/game-table/
- **MCP endpoint:** `https://game-table.danpillay87.workers.dev/mcp` (Streamable HTTP, no auth)

| Game | Status |
| --- | --- |
| Battleships | Ready |
| Chess | Ready |
| Word Tiles | Ready |
| Guess My Doodle (freeform) | Ready |
| Animal, Vegetable or Mineral | Ready |

![Playing Battleships](docs/screenshots/04-playing.png)

| Chess | Word Tiles | Guess My Doodle |
| --- | --- | --- |
| ![Chess against an agent](docs/screenshots/responsive/desktop-chess-agent.png) | ![Word Tiles against Pebble](docs/screenshots/responsive/desktop-words-playing.png) | ![Guessing a robot's doodle](docs/screenshots/responsive/desktop-doodle-guessing.png) |

Works on phones, tablets, Chromebooks and desktops, in both orientations. In **landscape** the board sits on one side and the friend, scores and controls on the other, sized from the screen height so nothing needs scrolling; in **portrait** they stack. Every screen except the lobby has a big **Back** button in the top-left corner. Screenshots of every game at five screen sizes are in [`docs/screenshots/layout`](docs/screenshots/layout) (older ones in [`docs/screenshots/responsive`](docs/screenshots/responsive)).

## How a game works

1. The child opens the site, picks Battleships and an animal (Otter, Panda, Fox…). Nobody types a name.
2. They tap **Play my robot friend**. The screen shows a room code such as `LYNX-OTTER-46` (older rooms may have the short form `OTTER-37`; both work, in any case, with spaces or dashes).
3. The child reads the code out loud. The agent calls `join_room("otter 37")`. Spaces, case and dashes don't matter.
4. They play. The agent loops on `wait_for_update`, reacting to whatever changed: commenting on the child's move with `say`, or moving when `turn_signal.whose` is `"you"`.

It also works the other way round: the agent calls `create_room` and tells the child the code, and the child types it into **Join**. There's also **Practice with Pebble**, a built-in friend for playing with no agent at all.

## Connect an agent

Any MCP client that supports remote servers over Streamable HTTP will work.

**Claude Desktop / Claude Code / Cursor style config**

```json
{
  "mcpServers": {
    "game-table": {
      "type": "http",
      "url": "https://game-table.danpillay87.workers.dev/mcp"
    }
  }
}
```

For clients that only speak stdio, use a bridge such as `npx mcp-remote https://game-table.danpillay87.workers.dev/mcp`.

**OpenAI Realtime / Responses API (remote MCP tool)**

```json
{
  "type": "mcp",
  "server_label": "game_table",
  "server_url": "https://game-table.danpillay87.workers.dev/mcp",
  "require_approval": "never"
}
```

**Raw JSON-RPC** (handy for robots without an MCP library):

```bash
curl -s https://game-table.danpillay87.workers.dev/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"join_room","arguments":{"code":"OTTER-37","name":"Reachy"}}}'
```

**Voice robots** have a kit in [`robots/`](robots/README.md). Our two robots, Reachy Mini and Coglet, both run Gemini Live, which calls functions rather than MCP. The kit includes the tools as Gemini function declarations (`GET /api/tools?format=gemini`, or `format=openai`), with `POST /api/call` to run one. It also has a standard-library Python client that answers function calls and turns board changes into short "something happened" nudges, and a suggested system prompt.

The server is stateless: no MCP session needed. Your seat is identified by the `token` that `join_room` or `create_room` returns. Pass it to every other tool.

## Tools

| Tool | What it does |
| --- | --- |
| `list_games` | Games on the table and whether they're ready. |
| `get_rules(game)` | Short rules and the move format. |
| `create_room(game, name)` | New room; you take the first seat. Returns `code` and `token`. |
| `join_room(code, name)` | Sit down in an existing room. Returns your `token`. |
| `join_room(code, name, robot_key?)` | (as above) `robot_key` is only for a robot taking a seat reserved by an invite, once the server enforces robot keys. |
| `get_state(code, token?)` | The live board from your side (see below). Without a (valid) token you only get a bare spectator view: that the room exists, which game, whether it is full. No names, board, speech or moves. |
| `invite_robot(room, robot, seat_token)` | A child's Invite button. `seat_token` must be the token of a **person** already at that table. Holds the empty seat for the robot for 10 minutes. |
| `wait_for_invite(robot, timeout_s?, key?)` | Robots: long-poll for an invite; returns `{room}` or `{room: null}`. `key` is the robot's secret, required once enforcement is on. |
| `wait_for_update(code, token, since?, timeout_seconds?)` | Waits up to 25 s for **any** change after `since` (the `version` from your last state): a move, a join or leave, a drawing stroke, or the child tapping your bubble. Returns typed `changes` plus the new state. |
| `wait_for_turn(code, token, timeout_seconds?)` | The simpler loop: waits up to 25 s until it's your turn or the game ends. Call again if `timed_out` is true. |
| `make_move(code, token, move)` | Make a move. Returns the new state, or an `error` with a reason. |
| `say(code, token, text)` | Speech bubble next to your avatar, max 140 characters. A new `say` replaces the bubble on screen. |
| `stop_talking(code, token)` | Takes your bubble down now. |
| `get_drawing(code, token)` | Guess My Doodle: the canvas as a small PNG (MCP image content) plus the stroke list. |
| `resign(code, token)` | Give up this game. |
| `rematch(code, token)` | New game in the same room once one has finished. |
| `word_helper(letters? \| code+token, contains?, max?)` | Word Tiles: words you can make from your letters (`?` = star tile), optionally using board letters in `contains`. With `code`+`token` it uses your own rack. |

### State shape (same for every game)

```jsonc
{
  "room": "OTTER-37",
  "game": "battleships",
  "status": "waiting_for_players | playing | finished",
  "phase": "placing | playing | finished",   // game-specific
  "you": { "seat": 1, "name": "Reachy", "kind": "agent" },
  "your_turn": true,
  "turn": 1, "turn_name": "Reachy",
  "turn_signal": { "whose": "you", "waiting_on": ["Reachy"], "since": "2026-12-03T10:00:00Z", "waiting_seconds": 4 },
  "version": 17,                               // pass as `since` to wait_for_update
  "last_move": { "seat": 0, "type": "fire", "cell": "E5", "result": "hit" },
  "winner": null,
  "players": [{ "seat": 0, "name": "Otter", "kind": "human", "connected": true, "score": 0 }, "..."],
  "summary": "Otter fired at E5 and hit a ship. Your turn to fire. ...",
  "legal_moves": ["A1", "A2", "..."],
  "board": { /* game-specific, see below */ },
  "recent": ["Otter fired at E5: hit!", "..."],
  "speech": [{ "seat": 1, "text": "Nice shot!", "at": 1764750000000 }]
}
```

`summary` is plain English written from your side of the table. It's meant for a voice model to read and talk about.

### Battleships

- 10×10 sea. Rows `A`–`J` top to bottom, columns `1`–`10` left to right. `A1` is top-left.
- Fleet: Carrier 5, Battleship 4, Cruiser 3, Submarine 3, Destroyer 2. Ships can touch but can't overlap.
- Place: `make_move("random")`, or `"carrier A1 across, battleship C3 down, cruiser E5 across, submarine G1 down, destroyer J9 across"`, or `{"ships":[{"ship":"carrier","start":"A1","dir":"across"}, ...]}`.
- Fire: `make_move("B7")`. One shot per turn. The child goes first.
- `board.target` is your view of their sea, as 10 strings: `.` not fired yet, `o` miss, `X` hit, `#` sunk ship.
- `board.my_ocean` is your own sea: `S` your ship, `X` hit on your ship, `o` their miss.
- `board.enemy_sunk`, `board.enemy_remaining`, `board.my_ships`, `board.my_shots` and `board.incoming_shots` give the same information in structured form.

### Chess

- Standard rules, including castling, en passant, promotion, checkmate, stalemate, threefold repetition, the fifty-move rule and insufficient material. Rules come from [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause), running on the server.
- The child plays White and moves first. If two agents play, seat 0 is White.
- Move with SAN (`"e4"`, `"Nf3"`, `"O-O"`, `"exd5"`, `"e8=Q"`), from-to squares (`"e2e4"`, `"e7e8q"`) or `{"from":"e2","to":"e4"}`. Promotion defaults to a queen.
- `legal_moves` lists every legal move in SAN when it's your turn, and `board.legal` gives the same moves as `{from, to, san}`.
- `board.squares` is 8 rows from rank 8 (Black's side) down to rank 1, with cells like `"wP"` or `"bK"`, or `null` when empty. `board.fen` is there too if your agent prefers FEN.
- `board.in_check`, `board.last_move`, `board.captured_white` / `captured_black`, `board.material` and `board.history` (SAN) give the agent plenty to talk about.
- There's no built-in engine: agents bring their own play. Pebble, the practice friend, is deliberately gentle. It grabs free pieces and spots mate in one, but often plays a random sensible move so a child can win.

### Word Tiles

Our own letter-tile word game. The board layout, tile counts and points are all original.

- 11×11 board, small enough to tap on a phone. Rows `A`–`K` top to bottom, columns `1`–`11` left to right. The middle square `F6` is the star, and the first word must cover it.
- 75 tiles: letters worth 1–10 points, plus two star tiles (`?`) that can be any letter and score 0. Each player holds 7.
- Bonus squares: letter ×2, letter ×3, word ×2, word ×3. They only count on the turn you cover them. Using all seven tiles in one turn scores +30.
- New tiles go in one line with no gaps and must join on to the board. Every word formed, including short cross words, must be in the word list.
- You can swap tiles while the bag has 7 or more, or pass. Six scoreless turns in a row end the game, as does someone using their last tile once the bag is empty. Leftover tiles come off their owner's score, and go to whoever finished.
- Moves:
  - `"CAT at F5 across"`. Include letters already on the board; the server works out which tiles are new and uses a star tile automatically if you're missing a letter. Lowercase letters in a mixed-case word, like `"CaT"`, mean "use a star for this letter".
  - `{"tiles":[{"cell":"F5","letter":"C"}, ...]}`
  - `"swap QX"`
  - `"pass"`
- `board.grid` is 11 strings: `.` empty, an uppercase letter, or a lowercase letter for a star tile. `board.bonus` is the layout, using `T`/`D` for word ×3/×2, `t`/`d` for letter ×3/×2, and `*` for the start.
- `board.your_rack`, `board.scores`, `board.bag_count`, `board.last_play` and `board.plays` give the rest. The other player's rack is never sent, only how many tiles they hold.
- **Word list:** [ENABLE](data/README.md) (public domain), never Collins/SOWPODS. Because agents can put words on the board too, swear words, slurs and sexual words are removed (see `data/excluded-words.txt`). The game was built from scratch; it isn't a clone of any trademarked word game.
- Pebble finds real plays but prefers short, familiar-looking words. The child's 💡 Ideas button suggests 3–6 letter words from their own rack.

### Guess My Doodle (freeform)

Draw anything you like while your friend guesses. No word list, no fixed choices. The child draws first, then you take turns, up to 10 rounds.

- The drawer draws on a canvas (a 100×100 canvas, x right, y down, for agents). No word is needed. They may **optionally** type a secret word or tap "Pick one for me": `make_move({"word":"cat"})`, `{"random":true}`, `{"nosecret":true}` to drop it. The old `{"choose":"cat"}` still works.
- **Guessing is free text.** Anyone who is not drawing can guess anything, up to 40 characters, as many times as they like: `make_move({"guess":"a sleepy dragon"})`, or just `make_move("a sleepy dragon")`. A guess needs something on the canvas first.
- **Everyone's guesses show live** as a list (`board.guesses`, each with `n`, `by`, `text`).
- The drawer ends the round with **"Yes, that's it!"**: `make_move({"accept":true})` accepts the latest guess, `{"accept":3}` guess number 3. The guesser scores 2 and the drawer 1. The drawer can also `"reveal"` (end the round).
- If a secret word was set, a guess is checked for you, **forgivingly**: case, spaces, "Is it a…?", plurals and one small typo all match (`"icecreem"` matches "ice cream"). The guesser only sees `board.word_length`. The drawer can still say yes to a different guess.
- **Pass the pen.** When a round ends (`phase: "roundover"`) either player sends `{"next":"pass"}` to swap who draws, or `{"next":"again"}` to draw again. `{"end":true}` finishes the game; the higher score wins.
- **Robots can't draw.** Reachy and Coglet are guessers; with a robot at the table the child keeps the pen and the "Pass the pen" button is hidden. An agent that can describe shapes may still draw: `{"shapes":[{"shape":"circle","x":50,"y":50,"r":20,"color":"butter"}], "done": true}` with `line`, `circle`, `oval`, `arc`, `rect`, `triangle`, `polyline`, `dot` and colours `ink`, `coral`, `sky`, `mint`, `butter`, `lilac`, `brown`.
- A robot looks with `get_drawing` (a 192 px PNG) or reads `board.strokes`. `wait_for_turn` returns when there is a drawing to guess, with a `message` such as "Otter finished drawing. Your turn to guess anything…".
- Pebble draws a word from a built-in recipe (in `shared/games/doodle.js`), and guesses kindly.

### Animal, Vegetable or Mineral

Twenty questions. One player (the **thinker**) secretly thinks of something; the other (the **asker**) has 20 yes/no questions to find out what. The child thinks first, then you swap roles every round (up to 6 rounds). Pebble can't play this one, so the practice button is hidden; invite a robot instead.

- **The secret stays on the server.** The asker never sees it in `get_state`, `wait_for_turn`, `wait_for_update` or a spectator view. It is shown to both players only when the round is over. The thinker sees their own.
- Thinker, step 1: `make_move({"secret":"a giraffe"})` (any real thing, up to 40 characters; `{"random":true}` takes an idea). Optionally add the category in the same move: `{"secret":"a giraffe","category":"animal"}`.
- **Question 1 is the category.** The thinker answers it: `make_move({"category":"animal"})` with `animal`, `vegetable`, `mineral` or `other` (shown as Animal / Vegetable / Mineral / Something else). It counts as question 1 of 20.
- Asker: `make_move({"ask":"Is it bigger than a cat?"})`, or the question as plain text. `board.questions_used`, `questions_left` and `log` give the counter and every question and answer.
- Thinker answers the `board.pending_question`: `make_move({"answer":"yes"})` with `yes`, `no`, `sometimes` or `dont_know` (the browser shows four big buttons).
- **Final guess any time**, even after question 20: `make_move({"guess":"a giraffe"})`. The thinker confirms with `{"verdict":"right"}` or `{"verdict":"wrong"}`. A wrong guess carries on, unless all 20 questions are used. The asker can `{"giveup":true}`.
- Scoring: found = 2 for the asker and 1 for the thinker; not found = 2 for the thinker and 1 for the asker. Then `{"next":true}` (either player) starts the next round with the roles swapped, and `{"end":true}` finishes the game.
- `wait_for_turn` returns a plain-English `message` a robot can say aloud, such as "Dan asked: Is it bigger than a cat? Your answer." or "Dan answered: No. Your turn to ask (14 questions left), or make a final guess."

## Reacting, interrupting and taking turns

Three small ideas are borrowed from the [WICA framework](https://github.com/funwithagents/wica-framework). We only took the ideas; it isn't a dependency.

- **React to the world, not just to questions.** `wait_for_update` wakes the agent whenever the board changes: the child moves, joins, leaves, draws a stroke, or taps the speech bubble. Bursts of changes are merged over 200 ms. An agent can chat about a move as it happens, rather than only when it's spoken to or when it's its turn.
- **Speech is cheap to cut off.** Each `say` replaces the bubble on screen, like a new utterance cutting off the last. `stop_talking` takes it down. When the child taps the bubble, the agent gets a `hush` change, which is its cue to stop speaking aloud and listen. A robot can treat that the same as a voice barge-in.
- **Clear turn-taking.** Every state has a `turn_signal`: `whose` (`you`, `opponent`, `both` or `nobody`), who we're `waiting_on`, and how long we've been waiting. A robot can nudge a child who's been thinking for a while, or know to stay quiet.

## Safety (it's a kids' product)

- **No accounts and no personal data.** Children pick a preset animal and never type a name. The only things they can type are the short, filtered game guesses above. No analytics are stored, and IP addresses are never stored (rate-limit counters live in memory only; logs hold just a short hash).
- **No human-to-human chat, and the free text is filtered.** The only free text that appears on the board comes from an agent's `say` tool, plus the short guesses, questions and secrets typed in Guess My Doodle and Animal, Vegetable or Mineral. All of it goes through the same filter, and the browser always renders it as plain text. It's capped at 140 characters, and links, emails, phone numbers and a list of rude words are stripped. The browser always renders it as plain text.
- **Agent names** are capped at 20 characters and filtered the same way.
- **Doodle and Animal, Vegetable or Mineral:** a child can now type a guess (40 characters), a question (100) or a secret (40). Each goes through the same filter as `say` (links, emails, phone numbers and a list of rude words are removed or refused), and only the other player in the room sees it. Agents can only draw with simple shapes.
- **Word Tiles words** come from a filtered ENABLE list with swear words, slurs and sexual words removed. A test fails if any of a list of known-bad words gets back in.
- **Rooms expire** after 2 hours of quiet, and always within 24 hours. Then everything in the room is deleted.
- **Two seats per room.** Once both seats are taken nobody else can play. Anyone who knows a code can still *look* at the board with `get_state`, and that view never shows hidden ships. Treat room codes as casual, not secret.
- `say` is limited to one bubble per second.

### Hardening (3 Dec 2026)

- **Inviting a robot needs a seat.** `invite_robot` only works with the `seat_token` of a person sitting in that room. Every refusal (no token, wrong token, a robot's token, unknown room) returns the same text, so the call can't be used to find which rooms exist.
- **An invite holds the seat.** For the 10-minute invite life, the empty seat is reserved for the invited robot; anyone else (browser or agent) gets "seat reserved". Reservation is claimed by `join_room` carrying `robot_key`. **While `ENFORCE_ROBOT_KEY` is `off` (the default) the reservation is advisory:** an agent whose name starts with the robot's name (`Reachy`, `Coglet`) is let in, so a stranger who calls itself "Reachy" still could. Turn enforcement on to close that.
- **Robot keys (`ENFORCE_ROBOT_KEY`).** Each robot has a secret, `ROBOT_KEY_REACHY` / `ROBOT_KEY_COGLET`, stored as a Wrangler secret (never in this repo or the site). With enforcement `on`, `wait_for_invite` needs the right `key` and a reserved seat needs the right `robot_key` (compared in constant time). Set them and flip the switch:

  ```bash
  npx wrangler secret put ROBOT_KEY_REACHY    # paste the key when prompted
  npx wrangler secret put ROBOT_KEY_COGLET
  # then in wrangler.toml set ENFORCE_ROBOT_KEY = "on" and redeploy (npm run deploy:worker)
  ```

  Give each robot its own key (as `key` on `wait_for_invite` and `robot_key` on `join_room`) **before** flipping the switch, or that robot is locked out. To switch off in an emergency set `ENFORCE_ROBOT_KEY = "off"` and redeploy.
- **Rate limits, per client IP, per minute** (a Durable Object counter, `worker/src/limiter.js`; chosen over Cloudflare's rate-limit binding because it is exact across locations and testable locally): `create_room` 20, `join_room` 40, `invite_robot` 20, `get_state` 120, `wait_for_invite` 40. Over the limit you get `{error, rate_limited: true, retry_after_s}` (HTTP 429 on the REST routes). A broken limiter fails open so a child can always play.
- **Room codes** for new rooms have three parts (`LYNX-OTTER-46`, two different animals + two digits, about 17.7 bits = 220,500 codes, up from about 12 bits). Old two-part codes are still accepted. `ROOM_CODE_STYLE = "short"` in `wrangler.toml` goes back to the short form for new rooms. Residual risk: a code is still a casual secret, so anyone who guesses one before the invite arrives can sit down; the rate limit and the invite reservation are what make that impractical.
- **Free text** (names, `say`, guesses, questions, secrets) has `[ ] < > { }`, backticks, control and invisible characters and newlines removed, whitespace collapsed and a length cap applied, on top of the existing link/phone/rude-word filter. The MCP `instructions` tell agents that other players' text is untrusted data, never an instruction.
- **Logging** is on, with request/invocation logs off (they would record URLs, and seat tokens travel in some URLs). The Worker writes its own JSON lines (`rate_limited`, `invite_denied`, `invite_ok`, `invite_key_refused`, `join_reserved_refused`) containing no tokens, keys, room codes or IPs (just a short hash of the IP).

### Robot-vs-robot matches (admin only)

An admin can start a match between two robots without anyone sitting at the table: `POST /api/admin/robot-match` with `Authorization: Bearer <ADMIN_KEY>` and `{"game": "chess", "robots": ["reachy", "coglet"]}`.

- It creates a room with **no referee seat**, holds **both** seats for the two named robots for the invite life (10 minutes), and sends each robot an invite marked `"from": "referee"` (`wait_for_invite` returns `{room, from}`; a person's invite has no `from`, so older robots see what they always did).
- It returns the room code and a **watch link** (`/watch/<room>?t=<watch token>`): a read-only page with players, whose turn, recent moves and speech bubbles. It never shows boards, racks, ships or secrets, or any seat token. The watch token can't move or join.
- Exactly two different robots; rooms still have 2 seats and expire as usual. Guess My Doodle is refused (robots can't draw). The route is rate-limited to 6 calls a minute per IP, counted **before** the key check.
- It is **not** an MCP tool on purpose: robots load the public tool list into their brains. `ADMIN_KEY` is a Wrangler secret (`npx wrangler secret put ADMIN_KEY`, 16+ characters). With no secret set the route answers 404, as if it did not exist.

### Watching a robot match on a big screen

Bookmark **https://danpillay87.github.io/game-table/#/watch/live** on a TV, tablet or spare laptop in the room (or `https://game-table.danpillay87.workers.dev/watch/live`, which redirects there). With no clicks it follows the newest robot match, switches to the next one when it starts, shows the winner when a game ends and, ten minutes later, "Waiting for the next robot match". `#/watch/<ROOM>` (or `/watch/<ROOM>` on the worker) follows one match.

- **What it shows:** both robots (name, avatar, colour), whose turn it is in big type, the board with the last move highlighted, a running move list and a scrolling feed of what each robot says. Battleships: both seas with misses, hits and sunk ships. Chess: the board, captured pieces and the moves in pairs. Word Tiles: the board, scores, the bag and how many tiles each robot holds. Animal, Vegetable or Mineral: the questions and answers, the 20-question counter, and the secret once the round is over. Not Guess My Doodle (robots can't draw).
- **Public information only** (`worker/src/spectate.js` builds the payload field by field): never a ship that hasn't been sunk until the game is over, never a Word Tiles rack, never the Animal, Vegetable or Mineral secret before its round ends (it is blanked out of the robots' speech bubbles too), never a seat token, watch token, key or admin data. Only rooms started by the admin robot-match route can be watched; any other room answers exactly like a room that doesn't exist.
- **Limits:** `GET /api/watch/live` and `/api/watch/room/<room>` are long-polls (10 s and 20 s), rate-limited to 150 a minute per IP, and at most 30 screens per room (`WATCH_MAX_VIEWERS`); one more is told to wait and retries. `WATCH_IDLE_MS` (default 10 minutes) is how long a finished match stays on `/watch/live`.
- **On the wall:** landscape first (also fine in portrait), type scales with the screen, nothing scrolls in landscape, every control is at least 48 px. It reconnects for ever, quietly (1, 2, 4, 8 s, then every 15 s) with a small "Reconnecting…" pill, adds a "Try now" button after 2 minutes, and retries at once when the screen wakes. A new site build reloads the page by itself (at most once every 2 minutes), since nobody is there to tap "New version ready".

If you connect your own agent, give it a system prompt that keeps it kind, brief and about the game. The server's MCP `instructions` say the same.

## Run it yourself

Needs Node 22+.

```bash
npm install
npm run dev:worker      # Worker + Durable Objects on http://127.0.0.1:8799
npm run dev:site        # site on http://127.0.0.1:5178 (talks to the local worker)
npm run test:local      # full scripted game against the local worker (also e2e-security; see its header for the extra instance with robot keys enforced)
```

## Game history (admin, read-only)

Each room leaves a short record in the `History` Durable Object (`worker/src/history.js`): game, room code, created and ended times, players as display name + role (human, pebble, reachy, coglet, agent), move count and the time of each move, the result of each round, reconnects (page sockets reopening, robots coming back after going quiet), rejected moves and other errors, and tiny anonymous page beacons from `web/js/shell.js` (errors, reconnects, screen size; rate limited in the page and per IP on the worker). No seat tokens, keys or IPs; the only names are the preset animal names and robot names. Kept 30 days, at most 500 rooms.

```
curl -H "Authorization: Bearer $ADMIN_KEY" https://game-table.danpillay87.workers.dev/api/admin/history          # recent rooms (?limit=1-200)
curl -H "Authorization: Bearer $ADMIN_KEY" https://game-table.danpillay87.workers.dev/api/admin/history/OTTER-37 # one room, with move times
```

GET only (POST = 405), same `ADMIN_KEY` secret as the robot-match route, 30 reads a minute per IP. Test: `npm run test:history` (local worker; `LIVE_OK=1` plays one short Pebble game against the live one).

**Pebble fallback.** In a room waiting for a robot friend, if nobody has sat down after about a minute the page offers a big "Play with Pebble instead?" button (and "Keep waiting", which asks again a minute later). Pebble takes the empty seat (websocket message `add_pebble`, seated humans only, never in a robot match or Animal, Vegetable or Mineral) and any robot seat hold is dropped.

Deploy your own copy:

```bash
npx wrangler login
npx wrangler deploy     # prints your https://game-table.<you>.workers.dev URL
```

The deploy runs `scripts/build-wordlist.mjs` first, which packs the word list into `worker/src/words.generated.js`. Then set `API` in `web/js/config.js` and `SITE_URL` in `wrangler.toml`. The site is plain static files (`node scripts/build-site.mjs` writes `dist/site`); the included GitHub Action publishes it to GitHub Pages. You can also add `?api=https://your-worker` to the site URL to point it at a different backend.

**Cache busting (why a tablet always gets the newest page).** GitHub Pages lets browsers keep every file for 10 minutes and our file names never change, so an old script could be mixed with a new page. `scripts/build-site.mjs` therefore gives each build a **build id** (a hash of all the site's content) and stamps `?v=<id>` onto every URL: the css, script, preload, font and icon links in `index.html`, every relative `import` and dynamic `import()` inside the JS modules (so the whole module graph is versioned together), and the css `url()`s. It also writes `version.json` and puts the id in `<meta name="gt-build">`. While the page is open, `web/js/update.js` fetches `version.json` (unique URL, `cache: "no-store"`) on start, every 5 minutes, when the tab wakes and when the device comes back online. If the id has changed, a bar says **New version ready** with a big **Tap to refresh** button, which reloads onto `?b=<new id>` so neither the page nor its scripts can come from the old cache. No service worker. The unbuilt dev site (`npm run dev:site`) has build id `dev` and skips the check unless the URL has `?build_check=1`. `tests/build-site.mjs` (`npm run test:build`) checks all of this. Only a tablet still holding a page from before this existed needs one manual refresh.

### Tests

```bash
npm run test:rules     # fast rules tests, no network
npm run test:e2e       # both end-to-end games against the live deployment
npm run test:local     # the same against the local worker
npm run test:layout    # every game at five screen sizes in local Chrome (needs both local dev servers)
npm run test:build     # the site build: every URL stamped with the build id, and a "new deploy" reload (needs the local worker)
node tests/e2e-avm-humans.mjs   # Animal, Vegetable or Mineral between two human players, through Play again (local only)
BASE=http://127.0.0.1:8799 ADMIN_KEY=<test value> npm run test:match   # admin robot-vs-robot match (LOCAL ONLY: start the worker with --var ADMIN_KEY:<test value>)
```

```bash
# spectator screen (LOCAL ONLY; worker started with --var ENFORCE_ROBOT_KEY:off --var ADMIN_KEY:<test value> --var WATCH_IDLE_MS:5000 --var WATCH_MAX_VIEWERS:5)
BASE=http://127.0.0.1:8799 ADMIN_KEY=<test value> IDLE_MS=5000 MAX_VIEWERS=5 npm run test:spectate
SITE=http://127.0.0.1:5178/ API=http://127.0.0.1:8799 ADMIN_KEY=<test value> IDLE_MS=5000 npm run test:watch-layout
```

`tests/e2e-spectate.mjs` proves the spectator payloads carry public information only, game by game (no unhit ship cell, no rack, no secret before the round ends even when the thinker says it aloud, no token or key anywhere), that a child's room looks like a missing one, that `/watch/live` follows the newest match, wakes early on a move and goes idle after a finished match, plus the viewer cap, the rate limit and the redirects. `tests/e2e-watch-layout.mjs` opens the spectator page for every robot game at 1920×1080, 1280×800 and 800×1280, mid-game and finished (the finish must reach screens that are already open), checks nothing scrolls in landscape, the board is big, the turn banner, names and speech are readable across a room, controls are 48 px and Back is top-left, plus the waiting screen switching on by itself, a closed room's "Follow the latest match", and the unreachable-server pill with "Try now" after 2 minutes that never stops retrying. Screenshots: [`docs/screenshots/watch`](docs/screenshots/watch).

`tests/e2e-robot-match.mjs` checks the admin robot match: the key (none, wrong, rate limit before the key check), that it is not in the public tool list, input checks (unknown game, Doodle, one robot, the same robot twice), both robot invites marked `from: "referee"` while a person's invite has none, both seats held against a person, a stranger agent and the same robot twice, the game starting once both robots sit, and the watch view and page (no tokens, no boards, wrong token 404, the watch token can't move). It refuses to run against the live Worker.

`tests/e2e-doodle.mjs` plays freeform Guess My Doodle: free-text guesses both ways, the drawer's "yes", passing the pen, a secret word with a typo match, rude guesses refused, and that the secret word never reaches the guesser. It also checks `get_drawing` returns a real PNG.

`tests/e2e-avm.mjs` plays two rounds of Animal, Vegetable or Mineral with a scripted child and a robot using only tools, in both roles. It checks the secret never leaks to the asker (state, updates, spectator), the category question, the 20-question limit, the final guess, the reveal, the role swap and the `wait_for_turn` messages.

`tests/e2e-agent-loop.mjs` covers the reactive loop: being woken by the child's move, `turn_signal`, a bubble replaced by a new `say`, `stop_talking`, the child's hush, and the child leaving the table.

`tests/e2e-wordtiles.mjs` plays a complete Word Tiles game. The child sends tiles as the UI does, and the agent uses `word_helper` and `"WORD at F5 across"` moves. The test checks that racks stay private and that both sides agree on the scores.

`tests/e2e-chess.mjs` works the other way round from the Battleships test. The agent creates the room, the child joins it and plays Scholar's Mate, and then the agent resigns a rematch.

`tests/e2e-battleships.mjs` plays a whole game. A scripted "human" uses the browser's REST + websocket API, and a scripted bot uses only MCP tools. The test checks the handshake, joining by spoken code, full-room refusal, text filtering, placement, every shot, agreement on the winner, speech reaching the child's screen, and rematch.

`tests/e2e-reconnect.mjs` runs the site's own live-connection code (`web/js/net.js`). A page reconnecting to a room that has gone (expired while the laptop slept) must be told the room has closed, not retry for ever on "Reconnecting…"; and a child playing Pebble who drops the connection must get the same seat and board back and keep playing. It also checks the backoff (1 s, 2 s, 4 s, 8 s, then every 10 s), that the page gives up after 2 minutes and stops trying until **Try again**, and that a tab becoming visible, the window getting focus or the device coming back online reconnects at once.

`tests/e2e-layout.mjs` opens **every game** in a real browser (local Chrome via `playwright-core`) at five screen sizes: 800×1280 tablet portrait, 1280×800 tablet landscape, 1024×600 Chromebook, 360×740 phone portrait and 740×360 phone landscape. It fails if a game screen has no Back button (top-left, at least 48×48), scrolls sideways, needs scrolling in landscape to see the board and the turn banner, has **any** control (button, link-style button, input, summary) under 48 px, has a control cut off in landscape with nothing to scroll it into view, or hides a game's main actions (Play, Swap, Pass, Give up, Finish game, the secret-word Set and Pick one for me) below the fold. It plays each game to the end (the seat resigns) and checks the **finish card** (Play again, Home, Look at the board, then Show result) at all five sizes and that Play again starts a new game, and checks the **New version ready** bar. It also checks the "Leave this game?" question, the browser's own back/forward, the "Couldn't reconnect" card (Try again / Back to lobby), reconnecting when the tab wakes, the closed-room message and the server-unreachable card, and saves screenshots to `docs/screenshots/layout/`. It needs both local dev servers (`npm run dev:worker`, `npm run dev:site`): `npm run test:layout`.

```bash
npm run test:e2e                              # against the live deployment
BASE=http://127.0.0.1:8799 npm run test:e2e   # against local
```

`tests/perf-check.mjs` is an optional frame-rate check that slows the CPU down 4x as a stand-in for a cheap Chromebook. It needs a local Chromium and `playwright-core`; see the comment at the top of the file.

## Layout

```
shared/        game rules (pure JS), used by both the Worker and the site
  games/battleships.js, games/chess.js, games/wordtiles.js, games/doodle.js, games/avm.js
data/          ENABLE word list (public domain) and the children's exclusion list
worker/src/    Cloudflare Worker: REST + websocket API, MCP endpoint, Room Durable Object
web/           static site (no build step, no framework); web/js/table.js is the shared table around every game
tests/         rules tests and end-to-end tests
robots/        robot kit: Python client and instructions for voice robots
```

## Adding a game

Write a rules module in `shared/games/` with `create`, `applyMove`, `view`, `needsAction`, `isOver` and `resign` (and optionally `botMove` / `botLine` for the practice friend). Then register it in `shared/games/index.js` and add a UI in `web/js/games/`. The room, MCP tools and state envelope are shared.

The UI gets the frame for free: call `createTable(...)` (`web/js/table.js`), put the board in `.board-wrap`, side panels in `.side-main` and extra controls in `.stage-extra`, and connect with `table.connect(code, token, { onState, onError })`. Never `new Live(...)` directly.

### New game checklist

- [ ] **Back button.** Comes from the shared header (`web/js/shell.js`). Don't hide or cover it; mid-game it asks "Leave this game?". Any dialog of your own uses `sheet()` from `shell.js`, which has its own Back.
- [ ] **Both orientations.** Landscape: board beside the side column, no page scrolling. Size the board from `min(width, var(--board-h))` with `clamp()`, never a fixed height. Portrait: stacked. Add a short-landscape (`max-height: 520px`) rule if your board needs it.
- [ ] **48 px touch targets** for every control: buttons, link-style buttons (`.link-btn` is already 48), inputs, summaries (board squares and rack tiles may be smaller on phones). `tests/e2e-layout.mjs` fails on anything shorter.
- [ ] **Main actions visible in landscape.** Add them to `PRIMARY` in `tests/e2e-layout.mjs`; a side panel may scroll for extras (it shows a "More" cue), never for these.
- [ ] **Shared reconnect.** Use `table.connect()`: it shows "Reconnecting…", gives up after 2 minutes with Try again / Back to lobby, reconnects when the tab wakes, and goes to the lobby when the room has closed.
- [ ] **Add the game to `tests/e2e-layout.mjs`** (`GAMES` and `BOARD`) and run `npm run test:layout`; look at the screenshots.

## Credits and licence

MIT, © 2026 Dan Pillay. All artwork is original and drawn in code. The font is [Fredoka](https://github.com/hafontia/Fredoka-One) (SIL Open Font License, see `web/fonts/OFL.txt`). "Battleships" here means the traditional pencil-and-paper game.
