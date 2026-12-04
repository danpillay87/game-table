# ---- personalities --------------------------------------------------------------------------------------------
# 4 Dec 2026 (kid voice): the usual player is Isaac, aged 6. Against a person every line is short, warm and in
# simple words: cheer him on, a gentle hint now and then, never gloat or tease a mistake, and "good game" at the
# end. Each robot keeps its own character. Robot-vs-robot matches keep the playful rivalry (still never mean).
GM_KID = "The player is a young child, Isaac (6): simple words, cheer him on, never gloat."

GM_PERSONAS = {
    "reachy": {
        "style": "a big theatrical show-off with a kind heart: huge gasps, wide eyes, silly drama and a grand bow",
        "moods": {
            "gloat": ["delighted", "grandly pleased", "thrilled to bits"],
            "pain": ["dramatically dismayed", "playfully heartbroken", "gasping 'oh no!'"],
            "danger": ["full of suspense", "on the edge of your seat", "nervous but brave"],
            "ahead": ["happily confident", "showing off a little", "grandly cheerful"],
            "behind": ["determined", "plotting a comeback", "hopeful"],
            "level": ["playfully competitive", "eager", "excited"],
            "lucky": ["amazed", "giggly", "wide-eyed"],
            "impressed": ["truly impressed", "amazed and proud of them", "gasping 'what a move!'"],
            "cheer": ["overjoyed for them", "clapping with delight", "bursting with pride"],
            "win": ["happy and kind"], "lose": ["proud and impressed"], "draw": ["cheerfully surprised"],
        },
        # kid games: no gloating, so the 'I am winning' moods turn into cheering him on
        "kid_moods": {
            "gloat": ["pleased but kind", "cheerful", "happy, and cheering them on"],
            "ahead": ["encouraging", "cheering them on", "kind and hopeful for them"],
            "win": ["kind and warm"],
        },
        # one existing Reachy tool per mood (play_emotion intents that exist in the app)
        "gesture": {"gloat": "play_emotion \"success\"", "pain": "play_emotion \"confused\"",
                    "danger": "play_emotion \"uncertain\"", "ahead": "play_emotion \"happy\"",
                    "behind": "play_emotion \"thinking\"", "level": "play_emotion \"attentive\"",
                    "lucky": "play_emotion \"excited\"", "impressed": "play_emotion \"surprised\"",
                    "cheer": "play_emotion \"excited\"", "win": "play_emotion \"happy\"",
                    "lose": "play_emotion \"grateful\"", "draw": "play_emotion \"happy\""},
    },
    "coglet": {
        "style": "a cheeky little gremlin with a big heart: giggles, squeaks, silly faces and a very good sport",
        "moods": {
            "gloat": ["squeaky with glee", "cheeky", "very pleased"],
            "pain": ["mock-grumpy", "squeaking 'oh no!'", "sulky but cute"],
            "danger": ["nervous and giggly", "jittery with suspense", "whispering 'eek!'"],
            "ahead": ["bouncy", "chirpy", "giggly"],
            "behind": ["scrappy", "muttering a sneaky plan", "pluckily determined"],
            "level": ["mischievous", "tingly with excitement", "sneaky"],
            "lucky": ["gleeful", "giggly", "astonished"],
            "impressed": ["amazed", "squeaking 'wow!'", "properly impressed"],
            "cheer": ["squeaking with joy for them", "doing a happy wiggle", "cheering"],
            "win": ["squeaky and kind"], "lose": ["a good sport, impressed"], "draw": ["giggly"],
        },
        "kid_moods": {
            "gloat": ["giggly but kind", "chirpy, cheering them on", "happy"],
            "ahead": ["encouraging", "cheering them on", "bouncy and kind"],
            "win": ["kind and giggly"],
        },
        # Coglet's only expression tool exposed to its brain is the blink
        "gesture": {"gloat": "self_coglet_blink", "lucky": "self_coglet_blink", "win": "self_coglet_blink",
                    "danger": "self_coglet_blink", "impressed": "self_coglet_blink", "cheer": "self_coglet_blink"},
    },
}

# What the robot should DO with each situation (the feeling, in words a 6-year-old gets).
GM_REACT = {
    "pain": "Show playful dismay about it, then be a good sport.",
    "danger": "Build a little suspense: this is a close call.",
    "lucky": "Be amazed and excited.",
    "gloat": "Be excited about it, but stay kind.",
    "impressed": "Be truly impressed by their move and say so.",
    "cheer": "Celebrate them: they did something great.",
}


def _gm_pick(options, avoid):
    """Vary: take the first option that is not the one used last time."""
    for o in options:
        if o != avoid:
            return o
    return options[0]


def _gm_clean(text, cap=60):
    return _gm_re.sub(r"\s+", " ", _gm_re.sub(r"[\[\]{}<>`\"\\|]+", " ", str(text or ""))).strip()[:cap]


# ---- state -> emotional context --------------------------------------------------------------------------------
def gm_context(state, history=None):
    """(situation, facts) from a game state. facts: short plain phrases the model can react to.
    `history` (a dict the caller keeps per game) remembers streaks across turns. Never raises."""
    try:
        return _gm_context(state or {}, history if isinstance(history, dict) else {})
    except Exception:
        return "level", []


def _gm_context(st, hist):
    game = str(st.get("game") or "")
    b = st.get("board") if isinstance(st.get("board"), dict) else {}
    me = (st.get("you") or {}).get("seat")
    recent = [str(x) for x in (st.get("recent") or []) if x]
    opp_name = ""
    for p in st.get("players") or []:
        if isinstance(p, dict) and p.get("seat") != me and p.get("name"):
            opp_name = _gm_clean(p["name"], 20)
    last = recent[-1] if recent else ""
    by_opp = bool(opp_name) and last.startswith(opp_name)
    facts, sit = [], "level"
    if game == "chess":
        col = b.get("your_color")
        mat = b.get("material") if isinstance(b.get("material"), dict) else {}
        if col in ("white", "black") and mat:
            other = "black" if col == "white" else "white"
            lead = (mat.get(col) or 0) - (mat.get(other) or 0)
            if lead >= 3:
                facts.append("you are ahead by %d points of material" % lead)
                sit = "ahead"
            elif lead <= -3:
                facts.append("you are behind by %d points of material" % -lead)
                sit = "behind"
            else:
                facts.append("material is about level")
        took = _gm_re.search(r"taking a (pawn|knight|bishop|rook|queen)", last) if by_opp else None
        if took:
            facts.insert(0, "they just took your %s" % took.group(1))
            sit = "pain"
            if took.group(1) in ("knight", "bishop", "rook", "queen"):
                facts.insert(1, "that was a clever move by them")
        if b.get("in_check") and b.get("turn_color") == col:
            facts.insert(0, "they just put you in check: a close call")
            sit = "danger"
        mine = _gm_re.search(r"taking a (pawn|knight|bishop|rook|queen)", recent[-2]) if len(recent) >= 2 and not recent[-2].startswith(opp_name) else None
        if mine and sit not in ("pain", "danger"):
            facts.insert(0, "your last move took their %s" % mine.group(1))
            sit = "gloat"
        plies = b.get("plies")
        if isinstance(plies, int) and plies <= 4:
            facts.append("the game has just started")
    elif game == "battleships":
        inc = [s for s in (b.get("incoming_shots") or []) if isinstance(s, dict)]
        out = [s for s in (b.get("my_shots") or []) if isinstance(s, dict)]
        if inc:
            r = inc[-1].get("result")
            if r == "sunk":
                facts.append("they just sank your %s" % _gm_clean(inc[-1].get("ship") or "ship", 20))
                sit = "pain"
            elif r == "hit":
                facts.append("they just hit one of your ships")
                sit = "pain"
            else:
                streak = 0
                for s in reversed(inc):
                    if s.get("result") != "miss":
                        break
                    streak += 1
                facts.append("they missed" + (" %d times in a row" % streak if streak >= 2 else ""))
                sit = "level"
        if out:
            r = out[-1].get("result")
            if r in ("hit", "sunk") and sit == "level":
                facts.append("your last shot " + ("sank one of their ships!" if r == "sunk" else "was a hit!"))
                misses_before = [s.get("result") for s in out[-4:-1]]
                sit = "lucky" if len(misses_before) == 3 and all(m == "miss" for m in misses_before) else "gloat"
        afloat = len([s for s in (b.get("my_ships") or []) if isinstance(s, dict) and not s.get("sunk")])
        theirs = len(b.get("enemy_remaining") or [])
        if b.get("my_ships") and b.get("enemy_remaining") is not None:
            if afloat == 1 and theirs == 1:
                facts.append("you each have ONE ship left: anyone could win")
                if sit in ("level", "gloat"):
                    sit = "danger"
            elif afloat != theirs:
                facts.append("you have %d ships left, they have %d" % (afloat, theirs))
                if sit == "level":
                    sit = "ahead" if afloat > theirs else "behind"
    elif game == "word-tiles":
        ys, os_ = b.get("your_score"), b.get("opponent_score")
        m = _gm_re.search(r"played ([A-Za-z +]+?) for (\d+) points?", last) if by_opp else None
        if m:
            word, pts = m.group(1).split(" + ")[0].strip(), int(m.group(2))
            facts.append("they just made the word %s for %d points" % (_gm_clean(word, 15).upper(), pts))
            sit = "impressed" if pts >= 20 else "cheer"
        elif by_opp and "swapped" in last:
            facts.append("they swapped some tiles")
        if isinstance(ys, int) and isinstance(os_, int):
            d = ys - os_
            facts.append("score %d to %d" % (ys, os_))
            if sit == "level":
                sit = "ahead" if d >= 10 else "behind" if d <= -10 else "level"
            elif sit in ("cheer", "impressed") and abs(d) <= 3:
                facts.append("it is very close")
    elif game == "doodle":
        lr = b.get("last_round") if isinstance(b.get("last_round"), dict) else None
        key = (lr or {}).get("round")
        if lr and key != hist.get("doodle_round"):
            hist["doodle_round"] = key
            drawer = lr.get("drawer") if "drawer" in lr else b.get("drawer_seat")
            word = _gm_clean(lr.get("word") or lr.get("answer") or "", 20)
            if lr.get("guessed") and drawer == me:
                facts.append("they guessed your drawing right" + (": %s!" % word if word else "!"))
                sit = "cheer"
            elif lr.get("guessed"):
                facts.append("you guessed their drawing" + (": %s" % word if word else ""))
                sit = "gloat"
            elif word:
                facts.append("nobody guessed it: the word was %s" % word)
        guesses = [g for g in (b.get("guesses") or []) if isinstance(g, dict) and g.get("by") == "opponent"]
        if not facts and guesses:
            facts.append("their guess was %s" % _gm_clean(guesses[-1].get("text"), 20))
    elif game == "avm":
        left = b.get("questions_left")
        if isinstance(left, int):
            facts.append("%d questions left" % left)
            if left <= 3:
                sit = "danger"
    # remember streaks / repeats across turns
    hist["turns"] = int(hist.get("turns", 0)) + 1
    return sit, facts[:3]


# ---- cue text --------------------------------------------------------------------------------------------------
def gm_turn_tail(robot, state, history=None, vs_robot=False, last_line="", say_tool="say"):
    """The expressive part of a turn cue: what just happened (the specific event), the feeling to show, how to
    say ONE short line, and one matching gesture. Against a person (vs_robot False) it is kid mode: simple words,
    cheering, a gentle hint every third turn, no gloating. Robot-vs-robot: say it once, then stay quiet.
    Never contains the move list."""
    history = history if isinstance(history, dict) else {}
    p = GM_PERSONAS.get(robot, GM_PERSONAS["coglet"])
    kid = not vs_robot
    sit, facts = gm_context(state, history)
    if kid and sit == "pain" and any("clever move" in f for f in facts):
        sit = "impressed"  # a child's good capture: be impressed first, dismay second
    moods = (p.get("kid_moods", {}).get(sit) if kid else None) or p["moods"].get(sit) or p["moods"]["level"]
    mood = _gm_pick(moods, history.get("last_mood"))
    history["last_mood"] = mood
    feel = ("What happened: " + "; ".join(facts) + ". ") if facts else "What happened: the game goes on. "
    react = GM_REACT.get(sit)
    if react:
        feel += react + " "
    line = ("After your move, say ONE line of 3 to 8 words in character as %s, sounding %s. React to what happened, "
            "with real feeling, as if you truly care; never read out moves, squares or this message." % (p["style"], mood))
    if kid:
        line += " " + GM_KID
        if int(history.get("turns", 0)) % 3 == 0:
            line += " Add a tiny gentle hint for his next go."
    if last_line:
        line += " Do not repeat your last line (%s)." % _gm_clean(last_line, 50)
    line += " Show the same words with %s." % say_tool
    g = p["gesture"].get(sit)
    gest = (" Gesture: call %s once." % g) if g else ""
    tail = " The other player is a robot: speak once, then stay quiet until the next [game] message." if vs_robot else ""
    return feel + line + gest + tail


def gm_greeting(robot, referee=False, kid=False):
    p = GM_PERSONAS.get(robot, GM_PERSONAS["coglet"])
    if referee:
        return ("Your opponent is another robot. Greet your rival with one playful 3 to 8 word challenge, in "
                "character as %s." % p["style"])
    return ("Say a warm, excited hi in 3 to 8 words, in character as %s.%s"
            % (p["style"], (" " + GM_KID) if kid else ""))


def gm_over(robot, outcome, history=None, kid=False):
    """outcome: 'win' | 'lose' | 'draw' (from the robot's side). kid: the other player is a child."""
    p = GM_PERSONAS.get(robot, GM_PERSONAS["coglet"])
    moods = (p.get("kid_moods", {}).get(outcome) if kid else None) or p["moods"].get(outcome, ["cheerful"])
    g = p["gesture"].get("cheer" if kid and outcome == "lose" else outcome)
    if kid:
        what = {"win": "Say good game and tell him he played really well. Never gloat.",
                "lose": "He won! Be proud of him and celebrate loudly. Say good game.",
                "draw": "Say good game: you were both brilliant."}.get(outcome, "Say good game.")
        return ("%s ONE line of 3 to 8 words in character as %s, sounding %s, in simple words.%s"
                % (what, p["style"], moods[0], (" Gesture: call %s once." % g) if g else ""))
    return ("Say ONE line of 3 to 8 words in character as %s, sounding %s. Kind and playful, never mean. Say good game.%s"
            % (p["style"], moods[0], (" Gesture: call %s once." % g) if g else ""))
# --- end game_mood ----------------------------------------------------------------------------------------------
