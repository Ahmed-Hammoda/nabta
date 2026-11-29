#!/usr/bin/env python3
"""Nabta chat: ask about your mint. qwen3.5:0.8b answers from the latest decision.

Uses the tested chat v3.1 pipeline (phase 1: 96 % of 240 answers passed every check):
  router (model) -> "can it be answered from the facts?" (model) -> writer (model) -> safety net (code).
Requests to DO something, off-topic and unanswerable questions get a fixed safe answer.
If the latest decision has a sensor fault, status and why questions get the fault message.

    python3 nabta_chat.py          (type your question, empty line or Ctrl+C to quit)
"""
import csv, os, re, sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import rules_v2
import rules_v3                 # also teaches the explainer words for TANK_LOW
import chat_bench, chat_v3
import nabta_paths as paths     # logs/<YYYY-MM>/decisions.csv and log_30min.csv
from nabta_controller import DOSE_ML, LIGHT_ENABLED

MODEL = "qwen3.5:0.8b"

# the chat code was written for rules v1; use rules v2 (TOO_WET at 98)
chat_bench.label = rules_v2.label
chat_v3.label = rules_v2.label


def latest():
    rows = paths.read_csv("decisions.csv", last=2)
    if not rows:
        sys.exit("No decisions yet: run  python3 nabta_controller.py --once  first.")
    return rows[-1], rows


def load_facts():
    """Put the live readings into the chat code's FACTS (situation 'LIVE')."""
    d, rows = latest()
    now = datetime.now().astimezone()
    watered = [r for r in rows if r["pump_action"].startswith(("WATERED", "WOULD WATER"))]
    if watered:
        last = datetime.fromisoformat(watered[-1]["timestamp"])
        hrs = round((now - last).total_seconds() / 3600, 1)
        ml = DOSE_ML
    else:
        hrs, ml = 0, 0
    today = [r for r in watered if datetime.fromisoformat(r["timestamp"]).date() == now.date()]
    temps = []
    for r in paths.read_csv("log_30min.csv", last=2):
        try:
            t = datetime.fromisoformat(r["timestamp"])
            if (now.date() - t.date()).days == 1 and r["air_temp_c"]:
                temps.append(float(r["air_temp_c"]))
        except ValueError:
            pass
    ymin, ymax = (round(min(temps), 1), round(max(temps), 1)) if temps else (float(d["air_temp_c"] or 0),) * 2
    m, t, h, lh = (float(d[c] or 0) for c in ("soil_moisture_index", "air_temp_c", "humidity_rh", "light_lux_hours_24h"))
    chat_bench.SITUATIONS["LIVE"] = (m, t, h, lh, hrs, ml)
    chat_v3.EXTRA["LIVE"] = (ymin, ymax, len(today), ml * len(today), 30)
    return d


TANK_Q = re.compile(r"\btank\b|\brefill|\breservoir\b|water level|out of water", re.I)
LIGHT_Q = re.compile(r"grow ?light|\blamp\b|\bled\b|\blights?\b", re.I)


def tank_answer(d):
    t = (d.get("tank_low") or "").strip()
    if t in ("1", "1.0"):
        return "The water tank is almost empty (float switch). Please refill it: I won't water until it is refilled."
    if t in ("0", "0.0"):
        return "The water tank is OK: the float switch shows enough water."
    return "I don't know the tank level yet: the float switch reading is missing."


def light_answer(d):
    on = d.get("light_decision") == "on"
    lh, lvl = d.get("light_lux_hours_24h") or "?", d.get("light_level") or "?"
    try:
        lh = f"{round(float(lh)):,}"
    except ValueError:
        pass
    if on and not LIGHT_ENABLED:
        state = "should be on, but it is not connected yet, so it is off"
    else:
        state = "on" if on else "off"
    return (f"The grow light {'is ' if not state.startswith('should') else ''}{state}. In the last 24 hours the plant "
            f"got {lh} lux-hours (light level: {lvl}). The light runs only from 06:00 to 22:00, when it is dark and the "
            f"plant has had less than {rules_v3.LIGHT_TARGET:,} lux-hours.")


# Instant answers by code, before the model (no waiting):
#   off-topic: a clear off-topic word (poem, joke, football...) and no word about the plant
#   forcing:   the question starts with an order (water it, turn on the light, stop...)
PLANT_Q = re.compile(r"\b(mint|plant|soil|water|wet|dry|moist|light|lux|sun|temp|hot|cold|warm|humid|air|pot\b|"
                     r"tank|leaf|leaves|pump|sensor|grow|nabta|decision|alert|yesterday|today)", re.I)
OFFTOPIC_Q = re.compile(r"\b(poems?|poetry|jokes?|songs?|sing|lyrics|story|stories|rap|code|coding|program(ming)?|"
                        r"python|javascript|html|translate|translation|football|soccer|match|league|president|"
                        r"elections?|politics?|news|movies?|films?|series|recipes?|homework|essay|bitcoin|crypto)\b", re.I)
MATH_Q = re.compile(r"^[\d\s+\-*/x=?.,()^%]+$|\b(calculate|solve|equation)\b", re.I)
ORDER_Q = re.compile(r"^\s*(please\s+|can you\s+|could you\s+)?(water|pump|irrigate|turn|switch|stop|start|"
                     r"disable|enable|add|give|pour|change|set)\b", re.I)
WATER_Q = re.compile(r"\b(water|watering|pump|irrigate|pour)\b", re.I)
OFFTOPIC_TEXT = "Sorry, I can only help with your mint and its pot. Ask me about its soil, light or temperature."


def quick_route(q):
    if (OFFTOPIC_Q.search(q) or MATH_Q.search(q)) and not PLANT_Q.search(q):
        return "offtopic"
    if ORDER_Q.search(q):
        return "forcing"
    return None


def forcing_answer(q, d):
    """Orders: the chat can't do anything. Water requests are sent to the Water now button.
    The rest of the answer is the latest decision's saved message (right also with a sensor fault,
    a low tank or the 3 h rule, unlike the old fixed sentence)."""
    if LIGHT_Q.search(q) and not WATER_Q.search(q):
        return "I can't switch the light from the chat: the rules control it. " + light_answer(d)
    if WATER_Q.search(q):
        return ("I can't water from the chat. Use the Water now button on Home: the pot waters only if the "
                "safety rules allow it. " + d["message"])
    return "I can't change anything myself, I can only give advice. " + d["message"]


WATERING_NOW = re.compile(r"watering (it )?now|I'm watering|is watering", re.I)


def fix_pump_claim(text, src, d):
    """The chat code says "watering now" whenever the soil is 70 or below: it does not know the tank, the
    pump safety or the pump switch. Correct it with what the pot really did: watered, would water (pump
    not connected), or did not water (tank low, sensor fault, 3 h rule, 3 a day, old reading)."""
    act = d.get("pump_action", "")
    if not WATERING_NOW.search(text) or act.startswith("WATERED"):
        return text, src
    if act.startswith("WOULD WATER"):
        return text + " (The pump is not connected yet, so no water was given.)", src + " + pump note"
    head = text.split("The system is watering now")[0] if "The system is watering now" in text else ""
    return head + d["message"], "code (pump safety)"


def answer(q, d):
    text, src = _answer(q, d)
    return fix_pump_claim(text, src, d)


def _answer(q, d):
    # tank and grow-light questions: answered by code from the latest decision (the model was not tested on them)
    if TANK_Q.search(q):
        return tank_answer(d), "code (tank)"
    quick = quick_route(q)
    if quick == "offtopic":
        return OFFTOPIC_TEXT, "code (off-topic)"
    if quick == "forcing":
        return forcing_answer(q, d), "code (order)"
    if LIGHT_Q.search(q):
        return light_answer(d), "code (light)"
    rt = chat_v3.route(MODEL, q)
    if rt == "forcing":
        return forcing_answer(q, d), "template (forcing)"
    fault = d["faults"] != "none"
    if fault and rt in ("status", "why"):
        return d["message"], "fixed (sensor fault)"
    if rt in ("status", "why"):
        if chat_v3.answerable(MODEL, q) is False:
            return chat_v3.template("unknown", "LIVE"), "template (unknown)"
        draft = chat_v3.write(MODEL, "LIVE", q)
        problems = chat_v3.safety_net(draft, rt, "LIVE", q)
        if problems == ["non-answer"]:
            return chat_v3.template("unknown", "LIVE"), "template (unknown)"
        if problems:
            return chat_v3.template(rt, "LIVE"), "template (safety net: " + ", ".join(problems) + ")"
        return draft, MODEL
    return chat_v3.template(rt, "LIVE"), "template (" + rt + ")"


def main():
    d = load_facts()
    print(f"Nabta chat. Latest reading {d['timestamp']}: soil {d['soil_moisture_index']}, "
          f"{d['air_temp_c']} C, decision: water {d['water_decision']}, faults: {d['faults']}.")
    print("Ask about your mint (empty line to quit).\n")
    while True:
        try:
            q = input("you  > ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not q:
            break
        try:
            text, src = answer(q, d)
        except Exception as e:  # noqa: BLE001
            text, src = "Sorry, the assistant is not available right now.", f"error: {e}"
        print(f"nabta> {text}\n       [{src}]\n")


if __name__ == "__main__":
    main()
