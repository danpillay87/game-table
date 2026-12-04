# Admin helper: print recent rooms with move timing, errors and page beacons. Reads the key file, never prints it.
import json, os, sys, urllib.request
K = open(os.path.expanduser("~/.config/game-table/admin.key")).read().strip()
B = "https://game-table.danpillay87.workers.dev/api/admin/history"
get = lambda p: json.load(urllib.request.urlopen(urllib.request.Request(B + p, headers={"Authorization": "Bearer " + K, "User-Agent": "gt-admin"})))
d = get("?limit=%s" % (sys.argv[1] if len(sys.argv) > 1 else "60"))
for r in d["rooms"]:
    x = get("/" + r["room"])
    mt = x["move_times"]
    print(r["room"], r["game"], r["mode"], r["created_at"][11:19], "last", mt[-1]["at"][11:19] if mt else "-",
          [p and p["name"] for p in r["players"]], "moves", r["moves"], "rounds", r["rounds_played"], r["result"],
          "rc", r["reconnects"], "crc", r["client_reconnects"], "err", r["errors"],
          [(e["src"], e["msg"][:50]) for e in x["error_log"]],
          [(c["kind"], c.get("msg", "")[:60], c["at"][11:19]) for c in x["client"] if c["kind"] != "viewport"],
          "closed", x["closed_at"])
print("site:", d["site_events"][:10])
