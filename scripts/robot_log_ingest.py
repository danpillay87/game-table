#!/usr/bin/env python3
"""Nightly copy of robot log lines into the Game Table history (runs on the linode from cron).

Reads, since the last run:
  * Reachy's journal (over SSH): game-watch lines, the Address gate decisions (transcript trimmed),
    Gemini session start / close / drop / connect failures, and ERROR lines;
  * Coglet's bridge events (state/events.jsonl on this machine): game events, Gemini connects, abnormal
    closes, stalls, no-reply turns, wakes and bridge restarts.
and POSTs them to the worker's admin ingest route (Bearer key from ~/.config/game-table/admin.key, never
printed). The worker keeps 30 days and ties each line to the room it happened in (by room code, or by time
while that robot sat in the room). Standard library only. Safe to re-run: repeats are ignored by the worker.

  python3 robot_log_ingest.py              # since the last run (first run: last 2 days)
  python3 robot_log_ingest.py --dry-run    # print counts, send nothing
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

WORKER = os.environ.get("GT_WORKER", "https://game-table.danpillay87.workers.dev")
KEY_FILE = os.path.expanduser(os.environ.get("GT_KEY_FILE", "~/.config/game-table/admin.key"))
STATE = os.path.expanduser(os.environ.get("GT_INGEST_STATE", "~/game-table-ingest/state.json"))
COGLET_EVENTS = os.path.expanduser(os.environ.get("COGLET_EVENTS", "~/coglet-bridge/state/events.jsonl"))
REACHY_SSH = os.environ.get("REACHY_SSH", "pollen@100.125.249.82")
REACHY_KEY = os.path.expanduser(os.environ.get("REACHY_SSH_KEY", "~/.ssh/reachy_relay_key"))
REACHY_UNIT = os.environ.get("REACHY_UNIT", "reachy-mini-daemon")
FIRST_RUN_S = 2 * 86400
ROOM_RE = re.compile(r"\b([A-Z]{2,16}(?:-[A-Z]{2,16})?-\d{2})\b")
SECRET_RE = re.compile(r"(token|key|t)=[^&\s\"']+|Bearer\s+\S+|[A-Za-z0-9_-]{24,}", re.I)


def clean(text, cap=110):
    text = SECRET_RE.sub("[x]", str(text or ""))
    return re.sub(r"\s+", " ", text).strip()[:cap]


def room_of(text):
    m = ROOM_RE.search(text or "")
    return m.group(1) if m else None


# ---- Reachy ----------------------------------------------------------------------------------------------
REACHY_GREP = r"game-watch:|Address gate:|Gemini Live (session start|close|drop|connect FAILED|go-away)| ERROR "
REACHY_SKIP = ("holding the turn cue", "turn cue released", "told the model", "Gemini Live timing")


def reachy_kind(msg, level_error):
    if "game-watch:" in msg:
        return "error" if "error" in msg.lower() else "game"
    if "Address gate:" in msg:
        return "address_gate"
    if "Gemini Live session start" in msg:
        return "session_start"
    if "Gemini Live drop" in msg or "connect FAILED" in msg:
        return "session_error"
    if "Gemini Live close" in msg or "go-away" in msg:
        return "session_close"
    if "interrupt" in msg.lower():
        return "interrupted"
    if level_error:
        return "error"
    return None


def reachy_events(since_s):
    cmd = ["ssh", "-i", REACHY_KEY, "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", REACHY_SSH,
           "journalctl -u %s --since @%d -o short-unix --no-pager | grep -E '%s' | tail -n 20000" % (REACHY_UNIT, int(since_s), REACHY_GREP)]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if out.returncode not in (0, 1):
        raise RuntimeError("reachy ssh/journalctl failed (exit %d)" % out.returncode)
    evs = []
    for line in out.stdout.splitlines():
        m = re.match(r"^(\d+\.\d+)\s", line)
        if not m:
            continue
        at_ms = int(float(m.group(1)) * 1000)
        msg = line.split(" | ", 1)[1] if " | " in line else line
        if any(s in msg for s in REACHY_SKIP):
            continue
        kind = reachy_kind(msg, " ERROR " in line)
        if not kind:
            continue
        text = clean(msg, 80 if kind == "address_gate" else 110)
        evs.append({"robot": "reachy", "at": at_ms, "kind": kind, "text": text, "room": room_of(msg)})
    return evs


# ---- Coglet ----------------------------------------------------------------------------------------------
def coglet_kind(e):
    k = str(e.get("kind") or "")
    if k.startswith("game_resume_gave_up"):
        return "error", "gave up re-waking for the game after %s tries" % e.get("wakes", "?")
    if k.startswith("game_cue_late"):
        return "error", "game cue late (%ss)" % e.get("waited_s", "?")
    if k.startswith("game_") and k not in ("game_cue_held", "game_cue_released"):
        return "game", k
    if k == "gemini_connected":
        return "session_start", "gemini connected (%s ms)" % e.get("connect_ms", "?")
    if k == "session_close":
        if e.get("exc_class") or (e.get("close_code") not in (None, 1000)):
            return "session_error", "gemini closed: %s %s %s" % (e.get("close_code") or "", e.get("exc_class") or "", e.get("close_reason") or "")
        return None, None  # normal idle close
    if k == "device_stalled":
        return "stall", "device stalled %ss" % e.get("stall_s", "?")
    if k == "no_reply":
        return "interrupted", "no reply after %ss" % e.get("waited_s", "?")
    if k in ("wake_requested", "wake_delivered", "game_resume_wake_requested"):
        return "wake", k
    if k == "server_start":
        return "error", "bridge restarted"
    return None, None


def coglet_events(since_ms):
    evs = []
    if not os.path.exists(COGLET_EVENTS):
        return evs
    with open(COGLET_EVENTS, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            t = e.get("t")
            if not isinstance(t, (int, float)) or t <= since_ms:
                continue
            kind, text = coglet_kind(e)
            if kind:
                room = e.get("room") or e.get("code")
                evs.append({"robot": "coglet", "at": int(t), "kind": kind, "text": clean(text), "room": room if isinstance(room, str) else None})
    return evs


# ---- send ------------------------------------------------------------------------------------------------
def post(events, key):
    added = skipped = 0
    for i in range(0, len(events), 1500):
        body = json.dumps({"events": events[i:i + 1500]}).encode()
        req = urllib.request.Request(WORKER + "/api/admin/ingest", data=body, method="POST", headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + key, "User-Agent": "game-table-ingest/1"})
        with urllib.request.urlopen(req, timeout=60) as r:
            res = json.loads(r.read().decode())
        added += res.get("added", 0)
        skipped += res.get("skipped", 0)
    return added, skipped


def main():
    dry = "--dry-run" in sys.argv
    now = time.time()
    try:
        state = json.load(open(STATE))
    except (OSError, ValueError):
        state = {}
    r_since = state.get("reachy_since", now - FIRST_RUN_S)
    c_since = state.get("coglet_since_ms", (now - FIRST_RUN_S) * 1000)
    problems = []
    try:
        reachy = reachy_events(r_since - 60)  # small overlap; the worker ignores repeats
    except Exception as e:  # Reachy off / unreachable: try again next night, still send Coglet's
        reachy, r_fail = [], True
        problems.append("reachy: %s" % e)
    else:
        r_fail = False
    coglet = coglet_events(c_since)
    events = sorted(reachy + coglet, key=lambda e: e["at"])
    stamp = time.strftime("%Y-%m-%d %H:%M:%S")
    if dry:
        print("%s dry run: reachy %d, coglet %d" % (stamp, len(reachy), len(coglet)))
        return 0
    key = open(KEY_FILE).read().strip()
    added, skipped = post(events, key) if events else (0, 0)
    state["coglet_since_ms"] = max([e["at"] for e in coglet] + [c_since])
    if not r_fail:
        state["reachy_since"] = now
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    tmp = STATE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(state, f)
    os.replace(tmp, STATE)
    print("%s sent reachy %d + coglet %d: added %d, skipped %d%s" % (stamp, len(reachy), len(coglet), added, skipped,
                                                                     ("; " + "; ".join(problems)) if problems else ""))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
