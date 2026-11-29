#!/usr/bin/env python3
"""Nabta Wi-Fi setup without a screen (runs as root: service nabta-wifi, uses NetworkManager).

- The Pi has no network for 90 s (new home, new router, wrong password): it opens its own Wi-Fi
  "Nabta-Setup-XXXX" (password = the pairing code, see nabta_pairing.py). The pot is then at 10.42.0.1:8000.
- The phone app connects to it, shows the networks the Pi saw, and sends the home Wi-Fi name and password
  (through nabta_api.py: logs/wifi_request.json). The Pi saves them, closes the hotspot and joins.
  If that fails (wrong password), the hotspot comes back and the app can try again.
- While the hotspot is on and nobody uses it, the Pi tries its known Wi-Fi again every 5 min
  (the router was only off).
- "Change the pot's Wi-Fi" in the app opens the hotspot on purpose.

Files in logs/ (read by the API): wifi_state.json (home or hotspot), wifi_scan.json (networks seen).

    sudo python3 nabta_wifi.py                  the service
    sudo python3 nabta_wifi.py --test 180       test: hotspot for 180 s, then back to the known Wi-Fi
"""
import argparse, json, os, subprocess, sys, time
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import nabta_pairing as pairing

LOGS = os.path.join(HERE, "logs")       # only files at the top of logs/: no folders made by root
IFACE = "wlan0"
AP_CON = "nabta-setup"
AP_IP = "10.42.0.1"
NO_NET_S = 90           # no network this long: open the hotspot
IDLE_S = 300            # hotspot not used this long: try the known Wi-Fi again
JOIN_S = 40             # time given to join a Wi-Fi
SCAN = os.path.join(LOGS, "wifi_scan.json")
REQ = os.path.join(LOGS, "wifi_request.json")
STATE = os.path.join(LOGS, "wifi_state.json")
TOUCH = os.path.join(LOGS, "wifi_touch")      # the API touches it when a phone uses the hotspot


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def say(*a):
    print(datetime.now().strftime("%H:%M:%S"), *a, flush=True)


def nm(*args, timeout=60):
    try:
        r = subprocess.run(["nmcli", *args], capture_output=True, text=True, timeout=timeout)
        return r.returncode, (r.stdout + r.stderr).strip()
    except subprocess.TimeoutExpired:
        return 1, "timeout"


def write(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f)
    os.chmod(tmp, 0o644)
    st = os.stat(HERE)
    os.chown(tmp, st.st_uid, st.st_gid)
    os.replace(tmp, path)


def online():
    """The Wi-Fi (not our hotspot) or Ethernet connection in use, or None."""
    _, out = nm("-t", "-f", "TYPE,STATE,CONNECTION", "dev")
    for line in out.splitlines():
        typ, state, con = (line.replace("\\:", "\0").split(":") + ["", "", ""])[:3]
        if typ in ("wifi", "ethernet") and state == "connected" and con != AP_CON:
            return con.replace("\0", ":")
    return None


def hotspot_on():
    _, out = nm("-t", "-f", "NAME", "con", "show", "--active")
    return AP_CON in out.splitlines()


def set_state(mode, last=None):
    old = {}
    try:
        with open(STATE) as f:
            old = json.load(f)
    except (OSError, ValueError):
        pass
    card = pairing.load()
    st = {"mode": mode, "wifi": online() if mode == "home" else None, "hotspot": pairing.hotspot_name(card["id"]),
          "since": now(), "last": last if last is not None else old.get("last")}
    write(STATE, st)


def scan():
    """Networks around the Pi, strongest first (done before the hotspot: the chip can't scan well during it)."""
    nm("dev", "wifi", "rescan", "ifname", IFACE, timeout=20)
    time.sleep(4)
    _, out = nm("-t", "-f", "SSID,SIGNAL,SECURITY", "dev", "wifi", "list", "ifname", IFACE, timeout=30)
    nets = {}
    for line in out.splitlines():
        parts = line.replace("\\:", "\0").split(":")
        if len(parts) < 3:
            continue
        ssid = parts[0].replace("\0", ":")
        if not ssid or ssid.startswith("Nabta-Setup"):
            continue
        sig = int(parts[1]) if parts[1].isdigit() else 0
        if ssid not in nets or nets[ssid]["signal"] < sig:
            nets[ssid] = {"ssid": ssid, "signal": sig, "secure": parts[2] not in ("", "--")}
    lst = sorted(nets.values(), key=lambda n: -n["signal"])
    write(SCAN, {"t": now(), "networks": lst})
    say("scan:", len(lst), "networks")


def start_hotspot(why):
    card = pairing.load()
    scan()
    nm("con", "delete", AP_CON)
    code, out = nm("con", "add", "type", "wifi", "ifname", IFACE, "con-name", AP_CON, "autoconnect", "no",
                   "ssid", pairing.hotspot_name(card["id"]),
                   "802-11-wireless.mode", "ap", "802-11-wireless.band", "bg", "802-11-wireless.channel", "6",
                   "ipv4.method", "shared", "ipv4.addresses", AP_IP + "/24", "ipv6.method", "disabled",
                   "wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", card["code"],
                   "wifi-sec.proto", "rsn", "wifi-sec.pairwise", "ccmp", "wifi-sec.group", "ccmp")
    if code == 0:
        code, out = nm("con", "up", AP_CON, timeout=40)
    say("hotspot", pairing.hotspot_name(card["id"]), "ON" if code == 0 else "FAILED: " + out, "(" + why + ")")
    set_state("hotspot")
    return code == 0


def stop_hotspot():
    nm("con", "down", AP_CON, timeout=20)


def try_known():
    """Close the hotspot and join a known Wi-Fi: first NetworkManager's own auto-connect, then each one."""
    stop_hotspot()
    t0 = time.time()
    while time.time() - t0 < 20:
        con = online()
        if con:
            return con
        time.sleep(3)
    _, out = nm("-t", "-f", "NAME,TYPE,AUTOCONNECT,AUTOCONNECT-PRIORITY", "con", "show")
    known = []
    for line in out.splitlines():
        p = line.replace("\\:", "\0").split(":")
        if len(p) >= 4 and p[1] == "802-11-wireless" and p[2] == "yes" and p[0] != AP_CON:
            known.append((-int(p[3] or 0) if p[3].lstrip("-").isdigit() else 0, p[0].replace("\0", ":")))
    for _, name in sorted(known):
        nm("--wait", "20", "con", "up", name, timeout=30)
        con = online()
        if con:
            return con
    return None


def join(ssid, password):
    """Save the home Wi-Fi and join it; if it fails, delete it and open the hotspot again."""
    name = "nabta-wifi-" + ssid
    nm("con", "delete", name)
    args = ["con", "add", "type", "wifi", "ifname", IFACE, "con-name", name, "ssid", ssid,
            "autoconnect", "yes", "connection.autoconnect-priority", "10"]
    if password:
        args += ["wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", password]
    code, out = nm(*args)
    if code != 0:
        say("join", ssid, "refused:", out)
        set_state("hotspot" if hotspot_on() else "home", {"ok": False, "ssid": ssid, "t": now(),
                                                          "error": "The pot could not save this network."})
        return False
    stop_hotspot()
    code, out = nm("--wait", str(JOIN_S), "con", "up", name, timeout=JOIN_S + 15)
    con = online()
    if code == 0 and con:
        say("joined", ssid)
        set_state("home", {"ok": True, "ssid": ssid, "t": now()})
        return True
    say("join", ssid, "FAILED:", out)
    nm("con", "delete", name)
    start_hotspot("join failed")
    set_state("hotspot", {"ok": False, "ssid": ssid, "t": now(),
                          "error": "Could not join %s: check the password, then try again." % ssid})
    return False


def read_request():
    try:
        with open(REQ) as f:
            req = json.load(f)
    except (OSError, ValueError):
        return None
    try:
        os.remove(REQ)            # it can hold a password: never keep it
    except OSError:
        pass
    return req


def last_use():
    try:
        return os.path.getmtime(TOUCH)
    except OSError:
        return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--test", type=int, metavar="SECONDS", help="hotspot for this long, then back")
    a = ap.parse_args()
    if os.geteuid() != 0:
        sys.exit("Run as root (sudo): it changes the Wi-Fi.")
    os.makedirs(LOGS, exist_ok=True)
    pairing.load()
    if a.test:
        start_hotspot("test")
        time.sleep(a.test)
        say("back to:", try_known() or "nothing (hotspot stays off; NetworkManager keeps trying)")
        set_state("home")
        return

    say("Nabta Wi-Fi setup started")
    no_net = None
    hs_start = None
    was = None
    if hotspot_on():               # left on by a restart: start clean
        try_known()
    while True:
        req = read_request()
        if req and req.get("action") == "join" and req.get("ssid"):
            join(req["ssid"], req.get("password") or "")
            hs_start = time.time() if hotspot_on() else None
        elif req and req.get("action") == "hotspot":
            start_hotspot("asked by the app")
            hs_start = time.time()

        if hotspot_on():
            hs_start = hs_start or time.time()
            idle = time.time() - max(hs_start, last_use())
            if idle > IDLE_S:
                say("hotspot not used for %d min: trying the known Wi-Fi" % (IDLE_S // 60))
                con = try_known()
                if con:
                    say("back on", con)
                    set_state("home")
                    hs_start, was = None, con
                else:
                    start_hotspot("no known Wi-Fi")
                    hs_start = time.time()
            no_net = None
        else:
            hs_start = None
            con = online()
            if con:
                no_net = None
                if con != was:
                    say("online:", con)
                    set_state("home")
                    was = con
            else:
                was = None
                no_net = no_net or time.time()
                if time.time() - no_net > NO_NET_S:
                    start_hotspot("no network for %d s" % NO_NET_S)
                    hs_start, no_net = time.time(), None
        time.sleep(3)


if __name__ == "__main__":
    main()
