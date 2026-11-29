#!/usr/bin/env python3
"""Nabta API: the phone app gets the pot's data from here (same Wi-Fi, port 8000).

Standard library only. It READS the log files written by garden_logger.py and nabta_controller.py.
It never switches the pump or the light itself: "Water now" only leaves a request file, and the
controller runs it through the same safety rules as the automatic watering.

    python3 nabta_api.py              (port 8000)
    python3 nabta_api.py --port 8080

GET  /api/status                 latest decision, pump, grow light, tank, live sensors (10 s), Pi
GET  /api/history?range=24h|7d   30-min readings, waterings, waterings that were not allowed
GET  /api/decisions?days=7       30-min decisions, newest first
POST /api/chat     {"question": "...", "decision_t": "<timestamp>" (optional)}  -> a ticket {"id", "status"}
GET  /api/chat/<id>              {"status": "queued" | "thinking" | "done", "answer", "source", "facts", "seconds"}
                                 (answers take 30-120 s on the Pi, so the app asks again every few seconds)
POST /api/water                  "Water now": {"status": "queued" | "refused", "message"}
POST /api/rate     {"question", "answer", "source", "rating": "up" | "down" | null}   saved for fine-tuning

Saved by the API: logs/chat_log.jsonl (every question and answer), logs/chat_ratings.jsonl.
"""
import argparse, hmac, json, os, queue, socket, subprocess, sys, threading, time, urllib.request, uuid
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import nabta_paths as paths
import nabta_controller as ctl
import nabta_pairing as pairing
import rules_v2
import rules_v3

API_VERSION = 3
MAX_QUESTION = 200                         # characters; the app has the same limit
POT_NAME = "Nabta pot"
REQUIRE_CODE = True          # the app must send the pairing code (header X-Nabta-Key); only GET /api is open
WIFI_REQ = os.path.join(paths.LOGS, "wifi_request.json")      # read by nabta_wifi.py (root)
WIFI_STATE = os.path.join(paths.LOGS, "wifi_state.json")
WIFI_SCAN = os.path.join(paths.LOGS, "wifi_scan.json")
WIFI_TOUCH = os.path.join(paths.LOGS, "wifi_touch")
KEEP_MODEL_READY = True      # load the model when the Pi starts and keep it loaded: chat answers in seconds
KEEP_EVERY_MIN = 20          # the chat asks Ollama to keep the model 30 min, so check again every 20 min
PORT = 8000                                # set by --port
CHAT_LOG = os.path.join(paths.LOGS, "chat_log.jsonl")
RATINGS = os.path.join(paths.LOGS, "chat_ratings.jsonl")
LIVE_MAX_AGE_S = 120        # the logger writes a raw row every 10 s; older than this = logger stopped
RULES = {"water_at": 70, "danger_dry_at": 25, "optimal_from": 90, "too_wet_at": rules_v2.TOO_WET_AT,
         "temp_optimal": [15, 25], "heat_above": 36, "cold_below": 4, "humidity_optimal": [60, 70],
         "light_target": rules_v3.LIGHT_TARGET, "low_light_below": rules_v3.LOW_LIGHT_BELOW,
         "light_hours": [rules_v3.DAY_START, rules_v3.DAY_END]}


# ---- reading the logs ------------------------------------------------------------------------------
def now():
    return datetime.now().astimezone()


def iso(t):
    return t.isoformat(timespec="seconds") if t else None


def ts(s):
    return datetime.fromisoformat(s)


def num(v, digits=1):
    v = v.strip() if isinstance(v, str) else v
    if v in ("", None):
        return None
    try:
        x = float(v)
    except ValueError:
        return None
    return round(x, digits) if digits else round(x)


def flag(v):
    x = num(v)
    return None if x is None else int(x)


def split(v):
    v = (v or "").strip()
    return [] if v in ("", "none") else v.split(";")


def pump_kind(act):
    for start, kind in (("WATERED", "watered"), ("WOULD WATER", "would_water"), ("WAIT", "wait"),
                        ("HOLD", "hold"), ("BLOCKED", "blocked"), ("SKIPPED", "skipped"), ("REFUSED", "refused")):
        if act.startswith(start):
            return kind
    return "none"


def decision(r):
    """One decisions.csv row in the app's format."""
    act = r.get("pump_action", "")
    return {"t": r["timestamp"], "soil": num(r.get("soil_moisture_index")), "temp": num(r.get("air_temp_c")),
            "humidity": num(r.get("humidity_rh")), "lux": num(r.get("light_lux_now"), 0),
            "lux24h": num(r.get("light_lux_hours_24h"), 0), "tank_low": flag(r.get("tank_low")),
            "levels": {k: (r.get(k + "_level") or None) for k in ("moisture", "temp", "light", "humidity")},
            "faults": split(r.get("faults")), "alerts": split(r.get("alerts")),
            "water": r.get("water_decision", ""), "pump_action": act, "pump": pump_kind(act),
            "light": r.get("light_decision") or "off", "light_action": r.get("light_action", ""),
            "message": r.get("message", ""), "message_source": r.get("message_source", "")}


def decisions_since(start):
    out = []
    for r in paths.read_csv("decisions.csv", last=2):
        try:
            if ts(r["timestamp"]) >= start:
                out.append(r)
        except (KeyError, ValueError):
            pass
    return out


def last_raw():
    """The newest raw_log.csv row (every 10 s), read from the end of the file (the file is large)."""
    p = paths.files("raw_log.csv", last=1)
    if not p:
        return None
    with open(p[-1], "rb") as f:
        header = f.readline().decode(errors="ignore").strip().split(",")
        f.seek(0, 2)
        f.seek(max(0, f.tell() - 4096))
        lines = f.read().decode(errors="ignore").strip().splitlines()
    vals = lines[-1].split(",") if lines else []
    if len(vals) != len(header) or vals == header:
        return None
    return dict(zip(header, vals))


def live():
    r = last_raw()
    if not r:
        return None
    try:
        age = (now() - ts(r["timestamp"])).total_seconds()
    except (KeyError, ValueError):
        return None
    return {"t": r["timestamp"], "age_s": round(age), "ok": age <= LIVE_MAX_AGE_S,
            "soil_raw": num(r.get("soil_raw"), 0), "soil": num(r.get("soil_moisture_index")),
            "temp": num(r.get("air_temp_c")), "humidity": num(r.get("humidity_rh")),
            "lux": num(r.get("light_lux_now"), 0), "lux24h": num(r.get("light_lux_hours_24h"), 0),
            "float_raw": flag(r.get("float_raw")), "tank_low": flag(r.get("tank_low"))}


def manual_entries():
    if not os.path.exists(ctl.MANUAL_LOG):
        return []
    out = []
    with open(ctl.MANUAL_LOG, encoding="utf-8") as f:
        for line in f:
            try:
                out.append(json.loads(line))
            except ValueError:
                pass
    return out


def manual_info():
    try:
        with open(ctl.MANUAL_REQ) as f:
            pending = json.load(f)
    except (OSError, ValueError):
        pending = None
    entries = manual_entries()
    return {"pending": pending, "last": entries[-1] if entries else None}


def pump_info(state, tank_low, t):
    ws = sorted(ts(x) for x in state.get("waterings", []))
    last = ws[-1] if ws else None
    wait = timedelta(hours=ctl.WAIT_HOURS)
    wait_until = last + wait if last and t - last < wait else None
    today = sum(w.date() == t.date() for w in ws)
    if tank_low == 1 and ctl.BLOCK_WHEN_TANK_LOW:
        st = "blocked"
    elif wait_until:
        st = "wait"
    elif today >= ctl.MAX_PER_DAY:
        st = "hold"
    else:
        st = "ready"
    return {"enabled": ctl.PUMP_ENABLED, "state": st, "dose_ml": ctl.DOSE_ML, "seconds": ctl.PUMP_SECONDS,
            "wait_hours": ctl.WAIT_HOURS, "max_per_day": ctl.MAX_PER_DAY, "today": today,
            "last": iso(last), "wait_until": iso(wait_until)}


def local_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))     # no packet is sent; this only picks the Wi-Fi address
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


_ts = {"at": 0, "ip": None}


def tailscale_ip():
    """The Pi's Tailscale address (100.x.y.z), the same from anywhere; None if Tailscale is off."""
    if time.time() - _ts["at"] > 60:
        ip = None
        try:
            out = subprocess.run(["tailscale", "ip", "-4"], capture_output=True, text=True, timeout=3).stdout.split()
            ip = out[0] if out else None
        except (OSError, subprocess.SubprocessError):
            pass
        _ts.update(at=time.time(), ip=ip)
    return _ts["ip"]


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def wifi_state():
    return read_json(WIFI_STATE, {"mode": "home"})


def pot_card():
    """What the app saves at the first setup: who the pot is and how to reach it at home and away.
    `setup` is true while the pot shows its own Wi-Fi (no home Wi-Fi yet): the app then sends one."""
    lan, ts = local_ip(), tailscale_ip()
    w = wifi_state()
    setup = w.get("mode") == "hotspot"
    return {"id": PAIR["id"], "name": POT_NAME,
            "home": "%s:%d" % (lan, PORT) if lan and not setup else None,
            "away": "%s:%d" % (ts, PORT) if ts else None,
            "setup": setup, "hotspot": pairing.hotspot_name(PAIR["id"])}


PAIR = pairing.load()          # {"id", "code"}: pot_secret.json, made once


def code_ok(key):
    return hmac.compare_digest(pairing.clean(key).encode(), PAIR["code"].encode())


def wifi_info():
    scan = read_json(WIFI_SCAN, {})
    return {"state": wifi_state(), "networks": scan.get("networks", []), "scanned": scan.get("t")}


def wifi_request(obj):
    tmp = WIFI_REQ + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)    # it can hold a password
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, WIFI_REQ)


def wifi_join(body):
    ssid = str(body.get("ssid") or "").strip()
    pw = str(body.get("password") or "")
    if not 1 <= len(ssid) <= 32:
        return 400, {"error": "Choose a Wi-Fi network."}
    if pw and not 8 <= len(pw) <= 63:
        return 400, {"error": "A Wi-Fi password has 8 to 63 characters."}
    wifi_request({"action": "join", "ssid": ssid, "password": pw, "t": iso(now())})
    paths.log_event("api", "wifi join asked", ssid)
    return 200, {"status": "queued", "message": "The pot is joining %s. It closes its setup Wi-Fi now." % ssid}


def wifi_setup():
    wifi_request({"action": "hotspot", "t": iso(now())})
    paths.log_event("api", "wifi setup asked")
    return 200, {"status": "queued", "hotspot": pairing.hotspot_name(PAIR["id"]),
                 "message": "The pot leaves this Wi-Fi in a few seconds and opens %s." % pairing.hotspot_name(PAIR["id"])}


def pi_info():
    try:
        cpu = round(int(open("/sys/class/thermal/thermal_zone0/temp").read()) / 1000, 1)
    except (OSError, ValueError):
        cpu = None
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/ps", timeout=1) as r:
            loaded = any(m.get("name", "").startswith(ctl.MODEL) for m in json.loads(r.read()).get("models", []))
    except Exception:  # noqa: BLE001 - Ollama not running
        loaded = None
    return {"hostname": socket.gethostname(), "address": local_ip(), "tailscale": tailscale_ip(), "cpu_c": cpu,
            "model": ctl.MODEL,
            "use_model": ctl.USE_MODEL, "model_loaded": loaded, "decider": ctl.DECIDER,
            "api_version": API_VERSION, "time": iso(now())}


def status():
    t = now()
    rows = paths.read_csv("decisions.csv", last=2)
    d = decision(rows[-1]) if rows else None
    state = ctl.load_state()
    lv = live()
    if lv and lv["ok"] and lv["tank_low"] is not None:
        tank_low = lv["tank_low"]                      # the float right now (a refill shows at once)
    else:
        tank_low = d["tank_low"] if d else None
    return {"decision": d, "live": lv,
            "pump": pump_info(state, tank_low, t),
            "light": {"enabled": ctl.LIGHT_ENABLED, "on": bool(state.get("light_on")),
                      "decision": d["light"] if d else "off",
                      "lux24h": d["lux24h"] if d else None, "target": rules_v3.LIGHT_TARGET},
            "tank": {"known": tank_low is not None, "low": tank_low == 1},
            "manual": manual_info(), "pi": pi_info(), "pot": pot_card(), "rules": RULES}


def history(rng):
    t = now()
    start = t - timedelta(hours=24 if rng == "24h" else 168)
    decs = decisions_since(start)
    light_on = {r["timestamp"]: r.get("light_decision") == "on" for r in decs}
    pts = []
    for r in paths.read_csv("log_30min.csv", last=2):
        try:
            if ts(r["timestamp"]) < start:
                continue
        except (KeyError, ValueError):
            continue
        pts.append({"t": r["timestamp"], "soil": num(r.get("soil_moisture_index")), "temp": num(r.get("air_temp_c")),
                    "humidity": num(r.get("humidity_rh")), "lux": num(r.get("light_lux_now"), 0),
                    "lux24h": num(r.get("light_lux_hours_24h"), 0), "tank_low": flag(r.get("tank_low")),
                    "light_on": light_on.get(r["timestamp"], False)})
    if rng == "7d":                                   # one point every 2 h is enough for a phone chart
        pts = [p for i, p in enumerate(pts) if i % 4 == 0 or i == len(pts) - 1]
    waterings, not_allowed = [], []
    for r in decs:
        kind = pump_kind(r.get("pump_action", ""))
        if kind in ("watered", "would_water"):
            waterings.append({"t": r["timestamp"], "ml": ctl.DOSE_ML, "real": kind == "watered", "manual": False})
        elif kind in ("wait", "hold", "blocked", "skipped") and r.get("water_decision") == "yes":
            not_allowed.append({"t": r["timestamp"], "kind": kind, "action": r["pump_action"], "manual": False})
    for e in manual_entries():
        try:
            if ts(e["done_at"]) < start:
                continue
        except (KeyError, TypeError, ValueError):
            continue
        kind = pump_kind(e.get("action", ""))
        if kind in ("watered", "would_water"):
            waterings.append({"t": e["done_at"], "ml": ctl.DOSE_ML, "real": kind == "watered", "manual": True})
        else:
            not_allowed.append({"t": e["done_at"], "kind": kind, "action": e.get("action", ""), "manual": True})
    waterings.sort(key=lambda w: w["t"])
    not_allowed.sort(key=lambda w: w["t"])
    return {"range": rng, "points": pts, "waterings": waterings, "not_allowed": not_allowed}


def decisions(days):
    rows = decisions_since(now() - timedelta(days=days))
    return {"days": days, "decisions": [decision(r) for r in reversed(rows)]}


# ---- "Water now" ---------------------------------------------------------------------------------
def water_now():
    t = now()
    try:
        with open(ctl.MANUAL_REQ) as f:
            asked = ts(json.load(f)["requested_at"])
        if t - asked < timedelta(minutes=ctl.MANUAL_MAX_AGE_MIN):
            return {"status": "refused", "message": "A request is already waiting for the pot."}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    rows = ctl.read_rows()
    why = ctl.manual_block(ctl.load_state(), rows[-1] if rows else None, t)
    if why:
        return {"status": "refused", "message": "Not watering: " + why + "."}
    tmp = ctl.MANUAL_REQ + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"requested_at": iso(t), "from": "app"}, f)
    os.replace(tmp, ctl.MANUAL_REQ)
    msg = "The pot will give %d mL in a few seconds, after checking the safety rules again." % ctl.DOSE_ML
    if not ctl.PUMP_ENABLED:
        msg = "The pump is not connected yet, so this is only recorded as a test (no water)."
    return {"status": "queued", "message": msg}


# ---- chat (one question at a time: the Pi runs one model) -----------------------------------------
jobs, jobs_lock, work = {}, threading.Lock(), queue.Queue()


def facts_for(d):
    def n(v, unit=""):
        return "?" if v is None else f"{v:,g}{unit}"
    tank = {1: "low", 0: "OK"}.get(d["tank_low"], "unknown")
    lv = d["levels"]
    return [f"reading = {d['t']}",
            f"soil = {n(d['soil'])} ({lv['moisture'] or '?'}), waters at 70 or below",
            f"air = {n(d['temp'], ' °C')} ({lv['temp'] or '?'}), humidity = {n(d['humidity'], ' %')}",
            f"light 24 h = {n(d['lux24h'])} lux-h ({lv['light'] or '?'}), target {rules_v3.LIGHT_TARGET:,}",
            f"tank = {tank}",
            f"faults = {', '.join(d['faults']) or 'none'}, alerts = {', '.join(d['alerts']) or 'none'}",
            f"water = {d['water'] or '?'} -> {d['pump_action'] or '?'}",
            f"grow light = {d['light']} -> {d['light_action'] or '?'}"]


def save_line(path, rec):
    try:
        paths.append_jsonl(path, rec)
    except OSError as e:
        print("[warn] could not save", path, e, file=sys.stderr)


def chat_worker():
    import nabta_chat as chat                # loads the chat code once, in this thread
    while True:
        jid = work.get()
        job = jobs[jid]
        job["status"] = "thinking"
        t0 = time.time()
        try:
            d = chat.load_facts()
            text, src = chat.answer(job["question"], d)
            facts = facts_for(decision(d))
        except SystemExit:                    # nabta_chat stops when there is no decision yet
            text, src, facts = "I have no readings yet. The pot needs about 30 minutes after it starts.", "code (no data)", []
        except Exception as e:  # noqa: BLE001 - Ollama not running, model missing, timeout
            text, src, facts = "Sorry, the assistant is not available right now.", "error: %s" % e, []
        job.update(status="done", answer=text, source=src, facts=facts, seconds=round(time.time() - t0, 1))
        save_line(CHAT_LOG, {"time": iso(now()), "question": job["question"], "answer": text, "source": src,
                             "seconds": job["seconds"]})


def ask(body):
    q = str(body.get("question") or "").strip()[:MAX_QUESTION]
    if not q:
        return 400, {"error": "question is empty"}
    jid = uuid.uuid4().hex[:12]
    job = {"id": jid, "question": q, "status": "queued", "answer": None, "source": None, "facts": [],
           "seconds": None, "ahead": work.qsize()}
    dt = body.get("decision_t")
    if dt:                                    # "Ask Nabta about this" from the log: the saved explanation
        row = next((r for r in reversed(paths.read_csv("decisions.csv", last=2)) if r["timestamp"] == dt), None)
        if row:
            d = decision(row)
            job.update(status="done", answer=d["message"], source=(d["message_source"] or "?") + ", saved with the decision",
                       facts=facts_for(d), seconds=0)
    with jobs_lock:
        jobs[jid] = job
        for old in list(jobs)[:-100]:         # keep the last 100 tickets
            jobs.pop(old, None)
    if job["status"] == "queued":
        work.put(jid)
    return 200, job


def rate(body):
    if body.get("rating") not in ("up", "down", None):
        return 400, {"error": "rating must be up, down or null"}
    save_line(RATINGS, {"time": iso(now()), **{k: body.get(k) for k in ("question", "answer", "source", "rating")}})
    return 200, {"saved": True}


# ---- HTTP ------------------------------------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "NabtaAPI/%d" % API_VERSION

    def send(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")       # the app's web version runs on another port
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Nabta-Key")
        self.end_headers()

    def body(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(min(n, 10000)) or b"{}")
        except ValueError:
            return {}

    def touch(self):
        """A phone on the setup Wi-Fi: tell nabta_wifi.py the hotspot is in use (it then stays on)."""
        if self.client_address[0].startswith("10.42.0."):
            try:
                with open(WIFI_TOUCH, "w"):
                    pass
            except OSError:
                pass

    def allowed(self):
        """Every request except GET /api needs the pairing code. A wrong code waits 1 s (no fast guessing)."""
        if not REQUIRE_CODE or code_ok(self.headers.get("X-Nabta-Key")):
            return True
        time.sleep(1)
        self.send(401, {"error": "pairing code needed", "pot": PAIR["id"]})
        return False

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        self.touch()
        try:
            if u.path in ("/", "/api", "/api/"):
                return self.send(200, {"name": "Nabta API", "version": API_VERSION, "pot": pot_card(),
                                       "paired": code_ok(self.headers.get("X-Nabta-Key"))})
            if not self.allowed():
                return None
            if u.path == "/api/wifi":
                return self.send(200, wifi_info())
            if u.path == "/api/status":
                return self.send(200, status())
            if u.path == "/api/history":
                rng = q.get("range", ["24h"])[0]
                return self.send(200, history("7d" if rng == "7d" else "24h"))
            if u.path == "/api/decisions":
                days = min(31, max(1, int(q.get("days", ["7"])[0])))
                return self.send(200, decisions(days))
            if u.path.startswith("/api/chat/"):
                job = jobs.get(u.path.rsplit("/", 1)[-1])
                if not job:
                    return self.send(404, {"error": "unknown ticket"})
                if job["status"] == "queued":
                    ids = list(work.queue)
                    job["ahead"] = ids.index(job["id"]) if job["id"] in ids else 0
                return self.send(200, job)
            return self.send(404, {"error": "not found"})
        except Exception as e:  # noqa: BLE001
            return self.send(500, {"error": str(e)})

    def do_POST(self):
        path = urlparse(self.path).path
        self.touch()
        try:
            if not self.allowed():
                return None
            if path == "/api/wifi/join":
                return self.send(*wifi_join(self.body()))
            if path == "/api/wifi/setup":
                return self.send(*wifi_setup())
            if path == "/api/chat":
                return self.send(*ask(self.body()))
            if path == "/api/water":
                return self.send(200, water_now())
            if path == "/api/rate":
                return self.send(*rate(self.body()))
            return self.send(404, {"error": "not found"})
        except Exception as e:  # noqa: BLE001
            return self.send(500, {"error": str(e)})

    def log_message(self, fmt, *args):       # one short line per request
        print("%s %s" % (self.address_string(), fmt % args), flush=True)


def keep_model_ready():
    """Load qwen3.5 into Ollama at start, then keep it loaded (an empty request only loads, it writes nothing)."""
    body = json.dumps({"model": ctl.MODEL, "keep_alive": "60m"}).encode()
    first = True
    while True:
        try:
            req = urllib.request.Request("http://127.0.0.1:11434/api/generate", data=body,
                                         headers={"Content-Type": "application/json"})
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=600) as r:
                r.read()
            if first:
                paths.log_event("api", "model ready", "%s loaded in %.0f s" % (ctl.MODEL, time.time() - t0))
                print("[model] %s ready (%.0f s)" % (ctl.MODEL, time.time() - t0), flush=True)
                first = False
        except Exception as e:  # noqa: BLE001 - Ollama still starting: try again in 1 min
            print("[model] not ready yet:", e, flush=True)
            time.sleep(60)
            continue
        time.sleep(KEEP_EVERY_MIN * 60)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    a = ap.parse_args()
    global PORT
    PORT = a.port
    os.makedirs(paths.LOGS, exist_ok=True)
    threading.Thread(target=chat_worker, daemon=True).start()
    if KEEP_MODEL_READY and ctl.USE_MODEL:
        threading.Thread(target=keep_model_ready, daemon=True).start()
    srv = ThreadingHTTPServer(("0.0.0.0", a.port), Handler)
    print("Nabta API on http://%s:%d/api/status (logs: %s)" % (local_ip() or "0.0.0.0", a.port, paths.LOGS), flush=True)
    paths.log_event("api", "started", "port %d" % a.port)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    paths.log_event("api", "stopped")


if __name__ == "__main__":
    main()
