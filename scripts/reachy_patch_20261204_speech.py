#!/usr/bin/env python3
"""Reachy speech + family-facts + stuck-seat batch (4 Dec 2026). Runs ON the robot. Idempotent-ish: refuses to
re-apply a patch whose marker is already present. Backs up every file it touches with .bak-20261204-speech
(never overwrites an existing backup). Prints a short report. Never prints .env values."""
import json, os, re, shutil, sys, time, random, string, py_compile

SUF = ".bak-20261204-speech"
H = os.path.expanduser("~")
PATCH = os.environ.get("RP_PATCH", f"{H}/reachy-gemini-patch")
SITE = os.environ.get("RP_SITE", "/venvs/apps_venv/lib/python3.12/site-packages/reachy_mini_conversation_app")
CONF = os.environ.get("RP_CONF", f"{H}/.config/reachy_mini/conversation_app")
report = []


def backup(p):
    b = p + SUF
    if not os.path.exists(b):
        shutil.copy2(p, b)
    report.append(f"backup {b}")


def edit(rel, fn):
    """Apply fn(text)->text to the patch-folder copy, then install the same bytes in site-packages."""
    src, dst = f"{PATCH}/{rel}", f"{SITE}/{rel}"
    a, b = open(src, encoding="utf-8").read(), open(dst, encoding="utf-8").read()
    if a != b:
        sys.exit(f"STOP: {rel} differs between patch folder and site-packages")
    new = fn(a)
    if new == a:
        report.append(f"{rel}: unchanged")
        return
    for p in (src, dst):
        backup(p)
        open(p, "w", encoding="utf-8").write(new)
    py_compile.compile(dst, doraise=True)
    report.append(f"{rel}: patched + compiles")


def once(text, old, new, marker):
    if marker in text:
        return text
    if text.count(old) != 1:
        sys.exit(f"STOP: anchor not found exactly once for {marker}")
    return text.replace(old, new)


# ---- 1) address gate: a game being open no longer opens the gate --------------------------------------------
def gate(t):
    t = once(t, "    _ADDRESS_WINDOW_S = 120.0\n",
             "    _ADDRESS_WINDOW_S = 120.0\n"
             "    _GAME_FOLLOWUP_S = 20.0  # SPEECH_GATE_V3: in a game, only this long after she spoke counts as a follow-up\n",
             "_GAME_FOLLOWUP_S = 20.0")
    old = ('        if named or in_window or game:\n'
           '            self._last_addressed_t = now\n'
           '            logger.info("Address gate: respond (%s)", "named" if named else ("game open" if game else "follow-up window"))\n'
           '            return True\n')
    new = ('        # SPEECH_GATE_V3 (4 Dec 2026): an open game no longer opens the gate (she answered room chatter and was\n'
           '        # cut off ~70 times). In a game she answers her name, or a short follow-up right after she spoke.\n'
           '        # Game cues are injected text and never pass through this gate.\n'
           '        if game and in_window and not named and (now - last) >= self._GAME_FOLLOWUP_S:\n'
           '            in_window = False\n'
           '        if named or in_window:\n'
           '            self._last_addressed_t = now\n'
           '            logger.info("Address gate: respond (%s)", "named" if named else "follow-up window")\n'
           '            return True\n')
    return once(t, old, new, "SPEECH_GATE_V3 (4 Dec 2026)")


# ---- 3) language: SpeechConfig language_code from settings.json "language" (en -> en-GB) -------------------
def lang(t):
    t = once(t, "    def _config(self) -> Any:\n        t = self._t\n",
             "    @staticmethod\n"
             "    def _language_code() -> str:\n"
             "        \"\"\"SPEECH_LANG_V1 (4 Dec 2026): Gemini speech language. GEMINI_LANGUAGE_CODE (e.g. en-GB, or off) wins;\n"
             "        otherwise settings.json \"language\" from the app's config folder, with plain \"en\" meaning en-GB.\"\"\"\n"
             "        env = os.environ.get(\"GEMINI_LANGUAGE_CODE\", \"\").strip()\n"
             "        if env.lower() in (\"off\", \"none\", \"0\"):\n"
             "            return \"\"\n"
             "        if env:\n"
             "            return env\n"
             "        try:\n"
             "            with open(os.path.expanduser(\"~/.config/reachy_mini/conversation_app/settings.json\"), encoding=\"utf-8\") as f:\n"
             "                code = str(json.load(f).get(\"language\") or \"\").strip()\n"
             "        except Exception:\n"
             "            return \"\"\n"
             "        return {\"en\": \"en-GB\"}.get(code.lower(), code)\n\n"
             "    def _config(self) -> Any:\n        t = self._t\n",
             "SPEECH_LANG_V1")
    old = ("            speech_config=t.SpeechConfig(\n"
           "                voice_config=t.VoiceConfig(prebuilt_voice_config=t.PrebuiltVoiceConfig(voice_name=self._voice))\n"
           "            ),\n")
    new = ("            speech_config=t.SpeechConfig(\n"
           "                voice_config=t.VoiceConfig(prebuilt_voice_config=t.PrebuiltVoiceConfig(voice_name=self._voice)),\n"
           "                **({\"language_code\": self._language_code()} if self._language_code() else {}),\n"
           "            ),\n")
    return once(t, old, new, "self._language_code()} if")


# ---- stuck seat: while seated, still look for invites; leave a stale room for a newer invite -----------------
def seat(t):
    t = once(t, "_MIN_CUE_GAP_S = {\"doodle\": 8.0}",
             "_STALE_SEAT_S = 120.0   # STALE_SEAT_V1: no change this long (or the human left) = the seat may be given up\n"
             "_INVITE_PEEK_S = 10.0   # ...and then look for a newer invite this often\n"
             "_MIN_CUE_GAP_S = {\"doodle\": 8.0}", "STALE_SEAT_V1: no change")
    helper = '''

def seat_is_stale(st: dict, quiet_s: float, stale_s: float = _STALE_SEAT_S) -> str:
    """STALE_SEAT_V1 (4 Dec 2026). Why this seat may be given up for a newer invite, or "" to keep it.
    Reachy used to ignore every invite while seated, so one abandoned room blocked all of Isaac's later invites.
    Never for a robot match (the other seat is a robot), never while a connected human has moved recently."""
    try:
        if str(st.get("status") or "") == "finished":
            return "game over"
        me = (st.get("you") or {}).get("seat")
        opp = [p for p in (st.get("players") or []) if isinstance(p, dict) and p.get("seat") != me]
        o = opp[0] if opp else None
        kind = str((o or {}).get("kind") or "").lower()
        if kind in ("agent", "bot"):
            return ""
        if o is not None and kind == "human" and o.get("connected") is False:
            return "the human left the table"
        if quiet_s >= stale_s:
            return "no move for %d s" % int(quiet_s)
    except Exception:
        return ""
    return ""
'''
    t = once(t, "\n\nasync def _play(code: str) -> None:\n", helper + "\n\nasync def _play(code: str) -> None:\n", "def seat_is_stale(")
    t = once(t, "    held_since = None\n    hold_s = 0.0\n    logger.info(\"game-watch: watching the game\")\n",
             "    held_since = None\n    hold_s = 0.0\n    peeked_at = 0.0\n    logger.info(\"game-watch: watching the game\")\n",
             "    peeked_at = 0.0\n")
    old = ("        if time.monotonic() - quiet_since > _QUIET_LIMIT_S:\n"
           "            _DONE.add(code)\n"
           "            logger.info(\"game-watch: 2 hours quiet, stopped watching\")\n"
           "            return\n")
    new = old + ('''        why = seat_is_stale(st, time.monotonic() - quiet_since)
        if why and time.monotonic() - peeked_at >= _INVITE_PEEK_S:
            peeked_at = time.monotonic()
            inv_args: dict[str, Any] = {"robot": "reachy", "timeout_s": 1}
            rk = _robot_key()
            if rk:
                inv_args["key"] = rk
            res = await _call("wait_for_invite", inv_args, timeout=15.0)
            obj = res.get("result") if isinstance(res, dict) else None
            room = obj.get("room") if isinstance(obj, dict) else None
            if room and _norm_code(room) != code:
                logger.info("game-watch: leaving a stale room (%s) for a newer invite", why)
                _W["next_invite"] = obj   # _idle_poll joins it next, through the usual checks
                _DONE.add(code)
                return
''')
    t = once(t, old, new, "leaving a stale room (")
    old = ("    t0 = time.monotonic()\n"
           "    inv_args: dict[str, Any] = {\"robot\": \"reachy\", \"timeout_s\": 25}\n")
    new = ("    t0 = time.monotonic()\n"
           "    pre = _W.pop(\"next_invite\", None)   # STALE_SEAT_V1: an invite taken while leaving a stale room\n"
           "    if isinstance(pre, dict) and pre.get(\"room\"):\n"
           "        await _join_invite(pre, t0)\n"
           "        return\n"
           "    inv_args: dict[str, Any] = {\"robot\": \"reachy\", \"timeout_s\": 25}\n")
    t = once(t, old, new, "pre = _W.pop(\"next_invite\"")
    # split the join half of _idle_poll into _join_invite(obj, t0) so both paths share the same checks
    old = ("    _W[\"inv_err\"] = 0\n"
           "    _W[\"inv_missing_logged\"] = False\n"
           "    obj = res.get(\"result\")\n")
    new = ("    _W[\"inv_err\"] = 0\n"
           "    _W[\"inv_missing_logged\"] = False\n"
           "    await _join_invite(res.get(\"result\"), t0)\n\n\n"
           "async def _join_invite(obj: Any, t0: float) -> None:\n"
           "    \"\"\"Join the room an invite names (shared by the idle long-poll and the stale-seat hand-over).\"\"\"\n"
           "    rk = _robot_key()\n")
    return once(t, old, new, "async def _join_invite(")


def env_edit():
    p = f"{CONF}/.env"
    lines = open(p, encoding="utf-8").read().split("\n")
    out, seen = [], set()
    for ln in lines:
        k = ln.split("=", 1)[0].strip()
        if k == "GEMINI_VAD_START":
            ln = "GEMINI_VAD_START=LOW"
        elif k == "GEMINI_VAD_SILENCE_MS":
            ln = "GEMINI_VAD_SILENCE_MS=800"
        elif k == "GEMINI_EXTRA_INSTRUCTIONS" and "Always reply in British English." not in ln:
            m = re.match(r'^(GEMINI_EXTRA_INSTRUCTIONS=)"(.*)"\s*$', ln)
            ln = f'{m.group(1)}"{m.group(2).rstrip()} Always reply in British English."' if m else ln + " Always reply in British English."
        seen.add(k)
        out.append(ln)
    while out and out[-1] == "":
        out.pop()
    for k, v in (("GEMINI_VAD_START", "LOW"), ("GEMINI_VAD_SILENCE_MS", "800")):
        if k not in seen:
            out.append(f"{k}={v}")
    new = "\n".join(out) + "\n"
    if new != open(p, encoding="utf-8").read():
        backup(p)
        open(p, "w", encoding="utf-8").write(new)
    report.append(".env: GEMINI_VAD_START=LOW, GEMINI_VAD_SILENCE_MS=800, extra instructions + 'Always reply in British English.'")


def memory_edit():
    p = f"{CONF}/memory.v1.json"
    d = json.load(open(p, encoding="utf-8"))
    facts = d["facts"]
    now = int(time.time() * 1000)
    rid = lambda: "m_%d_%s" % (now, "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(6)))
    removed = []
    keep = []
    for f in facts:
        if f.get("id") == "m_1794125277579_c7w01y":
            f["text"] = "The main user is Dan."
            keep.append(f)
        elif re.search(r"\b(isaac|eli|kim)\b|claude|user's name", f.get("text", ""), re.I):
            removed.append(f.get("text"))
        else:
            keep.append(f)
    have = {f.get("text") for f in keep}
    for text in ("Isaac is Dan's son, aged 6.", "Eli is Dan's son, aged 2. Isaac and Eli are brothers.", "Kim is Dan's wife."):
        if text not in have:
            keep.append({"id": rid(), "text": text, "createdAt": now})
            now += 1
    d["facts"] = keep
    backup(p)
    tmp = p + ".tmp"
    json.dump(d, open(tmp, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    json.load(open(tmp, encoding="utf-8"))  # validate
    os.replace(tmp, p)
    report.append(f"memory: {len(keep)} facts {[f['text'] for f in keep]}; removed {removed}")


if __name__ == "__main__":
    what = sys.argv[1:] or ["gate", "lang", "seat", "env", "memory"]
    if "gate" in what: edit("huggingface_realtime.py", gate)
    if "lang" in what: edit("gemini_live_adapter.py", lang)
    if "seat" in what: edit("tools/game_table.py", seat)
    if "env" in what: env_edit()
    if "memory" in what: memory_edit()
    print("\n".join(report))
