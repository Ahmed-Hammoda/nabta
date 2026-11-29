#!/usr/bin/env python3
"""Nabta pairing code: made once per pot and kept on the Pi only (pot_secret.json, never on GitHub).

The phone app needs this code to use the pot (header X-Nabta-Key). It is also the password of the pot's
setup Wi-Fi "Nabta-Setup-XXXX". Print the QR on a sticker for the pot: the app scans it at the first setup.

    python3 nabta_pairing.py               show the pot ID, the code, the setup Wi-Fi and the QR text
    python3 nabta_pairing.py --png qr.png  also save the QR as a picture (needs: sudo apt install qrencode)
    python3 nabta_pairing.py --new         make a new code (every paired phone must scan again)
"""
import argparse, json, os, secrets, socket, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SECRET = os.path.join(HERE, "pot_secret.json")
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # no 0/O, 1/I: easy to read on a sticker
CODE_LEN = 8                                     # also the hotspot password (WPA needs 8 or more)


def pot_id():
    """The same ID for the life of this Pi (from its serial number): the app finds the pot again by it."""
    serial = ""
    try:
        serial = open("/sys/firmware/devicetree/base/serial-number").read().strip("\x00 \n")
    except OSError:
        try:
            serial = next((l.split(":")[1].strip() for l in open("/proc/cpuinfo") if l.startswith("Serial")), "")
        except OSError:
            pass
    return "nabta-" + (serial[-8:] if serial else socket.gethostname()).lower()


def load(new=False):
    """{"id", "code"}; made on first use. Readable only by the owner of the nabta folder (and root)."""
    if not new:
        try:
            with open(SECRET) as f:
                card = json.load(f)
            if card.get("id") and len(card.get("code", "")) == CODE_LEN:
                return card
        except (OSError, ValueError):
            pass
    card = {"id": pot_id(), "code": "".join(secrets.choice(ALPHABET) for _ in range(CODE_LEN))}
    tmp = SECRET + ".tmp"
    with open(tmp, "w") as f:
        json.dump(card, f)
    os.chmod(tmp, 0o600)
    if hasattr(os, "geteuid") and os.geteuid() == 0:     # made by the root Wi-Fi service: give it to the user
        st = os.stat(HERE)
        os.chown(tmp, st.st_uid, st.st_gid)
    os.replace(tmp, SECRET)
    return card


def clean(code):
    return "".join(c for c in str(code or "").upper() if c in ALPHABET)


def hotspot_name(pid):
    return "Nabta-Setup-" + pid[-4:].upper()


def qr_text(card):
    return "nabta://setup?id=%s&code=%s" % (card["id"], card["code"])


def pretty(code):
    return code[:4] + "-" + code[4:]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--png", help="save the QR picture to this file")
    ap.add_argument("--new", action="store_true", help="make a new code")
    a = ap.parse_args()
    card = load(new=a.new)
    print("Pot ID      :", card["id"])
    print("Pairing code:", pretty(card["code"]))
    print("Setup Wi-Fi :", hotspot_name(card["id"]), " password:", card["code"])
    print("QR text     :", qr_text(card))
    try:
        if a.png:
            subprocess.run(["qrencode", "-s", "12", "-m", "2", "-o", a.png, qr_text(card)], check=True)
            print("QR picture  :", a.png)
        else:
            subprocess.run(["qrencode", "-t", "ansiutf8", qr_text(card)], check=False)
    except FileNotFoundError:
        print("(install qrencode to see the QR: sudo apt install qrencode)")


if __name__ == "__main__":
    main()
