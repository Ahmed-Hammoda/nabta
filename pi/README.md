# Nabta on the Raspberry Pi 4 (`~/nabta`)

The rules (v3, see `RULES_v3.md`) decide the pump and the grow light; qwen3.5:0.8b explains the decision
and answers questions.
- The **pump and the grow light are OFF** (`PUMP_ENABLED = False`, `LIGHT_ENABLED = False` in `nabta_controller.py`).
- The **model is ON** (`USE_MODEL = True`, since the fan and the 5 V 3 A supply were fitted). Each
  explanation is checked by code; if a check fails, a code sentence is shown instead.
- The **phone app** gets everything from `nabta_api.py` (port 8000, same Wi-Fi). See "Phone app" below.

## Files
| File | What it is |
|---|---|
| `garden_logger.py` | Your friend's sensor logger: one raw row every 10 s, one averaged row every 30 min (changed only to use the monthly `logs/` folders) |
| `soil_calibration.json` | Soil calibration, 17 Nov 2026: dry air 16,700, water 7,886.8 (air = 0, water = 100) |
| `nabta_paths.py` | Where every file lives (one place for all scripts) |
| `live_view.py` | Live view of the sensors and the float switch, read only |
| `rules_v2.py`, `labels.py` | Rules v2: fault check, levels, decision, alerts (see RULES_v2.md) |
| `rules_v3.py` | Rules v3 = v2 + water tank (float switch) + grow light (see RULES_v3.md) |
| `explain_bench.py` | Tested explanation prompt e3 (phase 1), used by the controller |
| `chat_bench.py`, `chat_v3.py` | Tested chat v3.1 code (phase 1), used by the chat |
| `nabta_controller.py` | For each new 30-min row: fault check → rules v3 (pump, light, tank) → pump safety → relays → message |
| `nabta_chat.py` | Chat in the terminal, answers from the latest decision (also used by the API) |
| `nabta_api.py` | API for the phone app: status, history, decisions, chat, "Water now", Wi-Fi setup (needs the pairing code) |
| `nabta_pairing.py` | The pot's pairing code (made once, `pot_secret.json`, never on GitHub) and its QR for the sticker |
| `nabta_wifi.py` | Wi-Fi setup without a screen: no network for 90 s → own Wi-Fi `Nabta-Setup-XXXX` (runs as root) |

## The logs folder
```
logs/
├── 2026-11/
│   ├── raw_log.csv        one row every 10 s (about 0.5 MB a day)
│   ├── log_30min.csv      one row every 30 min; "samples" = readings averaged (180 = a full 30 min)
│   └── decisions.csv      one decision per 30-min row
├── 2026-12/ ...           a new folder only when a new month starts
├── events.csv             every start and stop of the logger and controller (gaps = Pi off)
├── controller_state.json  controller memory: last row done, recent waterings (3-hour wait)
├── manual_water.jsonl     every "Water now" from the app and what happened (watered / refused + why)
├── chat_log.jsonl         every question asked in the app and its answer
├── chat_ratings.jsonl     thumbs up / down from the app (for fine-tuning later)
└── old_calibration/       your friend's logs of 15 Nov (old calibration: do not mix)
```
- **Off and on again:** no new files. The scripts append to the current month's files.
- **Raw logs older than 3 months** are compressed (`raw_log.csv.gz`). The 30-min and decision files
  are kept as they are (about 100 KB a month).
- **After a restart:**
  - The logger rebuilds the 24 h light total from the raw logs.
  - The first 30-min row is shorter: its `samples` value is below 180.
  - The controller goes on after the last row it handled.
  - A reading is compared with the previous one only if that one is at most 45 min older, so a gap
    can't cause a false sensor or pump fault.
  - A row more than 45 min old is recorded but **never** causes watering.

## Commands
```
cd ~/nabta
python3 live_view.py                         # watch the sensors (Ctrl+C to stop)
python3 nabta_chat.py                        # ask questions (needs the model)
tail -n 5 logs/$(date +%Y-%m)/decisions.csv  # the last decisions
cat logs/events.csv                          # starts and stops
```
The logger and the controller start by themselves when the Pi turns on:
```
systemctl status nabta-logger nabta-controller          # are they running?
journalctl -u nabta-controller -f                        # live controller output (Ctrl+C to stop)
sudo systemctl restart nabta-logger nabta-controller     # restart after a change
sudo systemctl stop nabta-logger nabta-controller        # stop both (for calibration or tests)
```
`live_view.py` and `garden_logger.py --calibrate` read the same sensors as the logger. Stop the logger
before you calibrate.

**Turn the Pi off with `sudo shutdown now`**, then unplug it. Every row is written to disk at once,
but pulling the plug can still damage the SD card.

## Phone app (`nabta_api.py`, port 8000)
The app (`app/` in the repo) talks to this API: at home on the Wi-Fi, away from home through Tailscale.
At its first start the app searches the Wi-Fi for the pot and saves the pot card from `GET /api`
(ID from the Pi's serial number, home address, Tailscale address). After that it finds the pot by itself,
also when the home address changes. Settings (gear icon on Home) shows the connection and the Pi.

| Request | Answer |
|---|---|
| `GET /api` | open to all: the pot card `id`, `name`, `home`, `away` (Tailscale), `setup` (on its own Wi-Fi), `hotspot`; `paired` = the code sent is right |
| `GET /api/wifi` | the Wi-Fi state and the networks the Pi saw (for the setup screen) |
| `POST /api/wifi/join` `{"ssid", "password"}` | join this Wi-Fi (`nabta_wifi.py` does it; wrong password: the hotspot comes back) |
| `POST /api/wifi/setup` | "Change the pot's Wi-Fi": leave the Wi-Fi and open `Nabta-Setup-XXXX` |

| `GET /api/status` | latest decision, pump and light state, tank, live sensors (10 s), Pi (CPU temp, model) |
| `GET /api/history?range=24h` or `7d` | 30-min readings, waterings, waterings that were not allowed |
| `GET /api/decisions?days=7` | the 30-min decisions, newest first |
| `POST /api/chat` `{"question": "..."}` | a ticket; then `GET /api/chat/<id>` until `"status": "done"` (answers take 30–120 s) |
| `POST /api/water` | "Water now": one dose, only if the safety rules allow it |
| `POST /api/rate` | thumbs up / down on a chat answer |

- The API only **reads** the log files. It never switches the pump or the light.
- **"Water now"** leaves `logs/water_request.json`. The controller checks for it every 5 s and runs it
  through the same rules as the automatic watering: a fresh reading (45 min), no sensor fault, tank not
  low, 3 h since the last watering, at most 3 a day, soil not soaked (98+). A request older than 10 min
  is dropped. While `PUMP_ENABLED = False` it is only recorded ("WOULD WATER").
- Chat questions are answered one at a time (the Pi runs one model), at most 200 characters. Code answers
  at once, without the model: tank and grow-light questions, clear off-topic questions (poem, joke, code,
  football...) and orders ("water it now" points to the Water now button).
- **Model ready at boot**: the API loads qwen3.5 into Ollama when it starts and keeps it loaded
  (`KEEP_MODEL_READY`), so chat answers take seconds instead of about a minute. Set it to `False` to load
  the model only when needed.
- **Pairing code**: every request except `GET /api` needs the header `X-Nabta-Key: <code>` (a wrong code
  waits 1 s). The app gets the code from the QR sticker at the first setup.

```
python3 nabta_api.py                                   # run it by hand
curl http://localhost:8000/api/status                  # test on the Pi
sudo cp services/nabta-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nabta-api   # start at every boot
journalctl -u nabta-api -f                             # its output
```

### Pairing code and QR sticker
```
python3 nabta_pairing.py                 # pot ID, code, setup Wi-Fi name, QR in the terminal
python3 nabta_pairing.py --png qr.png    # QR picture to print (needs: sudo apt install qrencode)
python3 nabta_pairing.py --new           # new code: every phone must scan again
```
The QR holds `nabta://setup?id=<pot ID>&code=<code>`. `pot_secret.json` stays on the Pi (in `.gitignore`).

### Wi-Fi setup without a screen (`nabta_wifi.py`, service `nabta-wifi`)
1. No network for 90 s → the Pi opens the Wi-Fi `Nabta-Setup-XXXX` (last 4 of the pot ID; password = the
   pairing code). The pot is then at `10.42.0.1:8000`.
2. The app (setup screen) shows the networks the Pi saw; the user picks one and types its password.
3. The Pi saves it (`nabta-wifi-<name>` in NetworkManager), closes the hotspot and joins. Wrong password:
   the hotspot comes back with the error.
4. Hotspot not used for 5 min: the Pi tries its known Wi-Fi again (the router was only off).
```
sudo cp services/nabta-wifi.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nabta-wifi
journalctl -u nabta-wifi -f
sudo systemctl stop nabta-wifi && sudo python3 nabta_wifi.py --test 90 ; sudo systemctl start nabta-wifi   # test
```
During setup the phone must turn off mobile data (Android sends app traffic to mobile data on a Wi-Fi
without internet).

### Away from home: Tailscale
Tailscale gives the Pi a fixed private address (100.x.y.z) that works from any network. Only devices
signed in to the same Tailscale account can reach it.
```
# install (once; Raspberry Pi OS trixie)
curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.tailscale-keyring.list | sudo tee /etc/apt/sources.list.d/tailscale.list
sudo apt-get update && sudo apt-get install -y tailscale
sudo tailscale up --hostname=nabta-pot     # prints a link: open it and sign in (once)
tailscale ip -4                            # the Pi's Tailscale address
```
- In the Tailscale admin page, **Disable key expiry** for `nabta-pot`, or it must sign in again after 180 days.
- On the phone: the Tailscale app, same account, switched on (Android: set it as "Always-on VPN").

## Pump safety (when the pump is connected)
- Water only if soil is 70 or below, there is no sensor fault, **and the tank is not low**.
- No second watering within 3 hours; at most 3 waterings a day; never on an old reading.
  These 3 rules always stay in code, even when a fine-tuned model makes the decision.
- Relay IN2 (K2) = pump on GPIO 24, pin 18 (`PUMP_PIN`), tested 24 Nov 2026. Measure how many mL one run of `PUMP_SECONDS` gives
  (cup test), set it, then `PUMP_ENABLED = True` and restart the controller.

## Grow light (relay IN1, GPIO 23, pin 16)
- On only 06:00–22:00, when it is dark (below 2,000 lux) and the 24 h light total is below 225,000 lux-h.
  Once on, it stays on until the total is reached or 22:00.
- Plug the strip into the USB socket wired to relay K1, then set `LIGHT_ENABLED = True`.
- This relay board switches ON when IN is LOW (`RELAY_ACTIVE_LOW = True`, tested).
- When the controller stops, it switches the pump and the light off.

## Float switch (water tank, GPIO 17)
1. Wire it: one wire to GPIO 17 (pin 11), the other to GND (pin 9). It needs no power.
2. Stop the logger, run `python3 live_view.py`, lift the float up, then let it drop down.
3. Note the `float` value when the float is **down** (tank low): 0 or 1.
4. Put that value in `FLOAT_LOW_VALUE` in `garden_logger.py`, then restart the logger.
Until then `tank_low` stays empty and the pump is not blocked by the tank.
The 30-min row uses the majority of the last minute of readings, so ripples while pumping don't count.
