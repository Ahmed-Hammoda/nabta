# Nabta app

Phone app for the Nabta smart pot (CS496 AI Engineering, MedTech). Built with Expo SDK 58 and Expo Router.

The app has four tabs: Home, History, Ask Nabta and Decision log, plus Settings (the gear icon at the top of Home).

It shows the pot's real data from the Raspberry Pi (`pi/nabta_api.py`, port 8000).

- **First setup, once** (`src/app/setup.js`), no screen needed on the pot:
  1. scan the QR sticker on the pot (pot ID + pairing code) or type the code;
  2. the app looks for the pot on this Wi-Fi, through Tailscale and on the pot's own setup Wi-Fi;
  3. a new pot (no Wi-Fi yet) opens the Wi-Fi `Nabta-Setup-XXXX`: join it (mobile data off), pick the home Wi-Fi in the app and type its password;
  4. back on the home Wi-Fi, the app finds the pot by its ID.
- Every request carries the pairing code (`X-Nabta-Key`): only phones that scanned the QR can see or control the pot.
- **After that** (every 60 s and when the app comes back to the front) it tries the last address, then home and away together, then searches the Wi-Fi for the same pot ID. A new home address is learned by itself.
- **Away from home**: through Tailscale. Install the Tailscale app on the phone, sign in with the same account as the Pi, and keep it on.

| Pill | Meaning |
|---|---|
| **Live · Home** | the pot answered on the home Wi-Fi |
| **Live · Away** | the pot answered through Tailscale |
| **Offline** | the pot did not answer: the last data received is shown |
| **Example data** | no pot yet (setup skipped): a simulated week made with the same rules (`src/data/mock.js`) |

- **Rules** (water at 70 or below, light target 225,000 lux-h, alerts): `src/data/rules.js`, the same limits as `pi/rules_v3.py`.
- **Water now** sends a request; the Pi runs it only if the safety rules allow it (tank, 3 h, 3 a day, fresh reading).
- **Ask Nabta**: the question (at most 200 characters) goes to the Pi. Off-topic questions and orders get an instant fixed answer; plant questions are answered by qwen3.5:0.8b and checked by code. The line under each answer says "Answered by AI (checked)" or "Written by the rules". Thumbs up/down are saved on the Pi.

## Run it on your phone

1. Install [Node.js LTS](https://nodejs.org) on your computer, and **Expo Go** from the Play Store or App Store on your phone.
2. Open a terminal in this folder and install the packages:
   ```
   npm install
   ```
   If the download fails on the MedTech network, use this mirror first (PowerShell):
   ```
   $env:npm_config_registry = "https://registry.yarnpkg.com/"
   ```
3. Start the app:
   ```
   npx expo start
   ```
4. Put your phone on the same Wi-Fi as the computer and scan the QR code with Expo Go (Android) or the Camera app (iPhone). If it doesn't load, run `npx expo start --tunnel` instead.

## Where things are

| Path | What it does |
|---|---|
| `src/app/(tabs)/` | One file per tab: `index.js` (Home), `history.js`, `ask.js`, `log.js` |
| `src/app/settings.js` | Settings: connection (home / away / offline), Find my pot again, Change the pot's Wi-Fi, the Pi (CPU temperature, model), live sensors, the pot's settings, Forget this pot |
| `src/app/setup.js` | Setup: QR or code, finding the pot, choosing the pot's Wi-Fi (also "Change the pot's Wi-Fi") |
| `src/data/pot.js` | Talks to the Pi: pot card, home/away/Wi-Fi search, refresh every 60 s, last data saved on the phone |
| `src/data/rules.js` | Rules v3 limits and the plain words for levels, alerts and pump actions |
| `src/data/mock.js` | Example data: a simulated week with rules v3, in the same format as the Pi's API |
| `src/components/` | Shared pieces: cards, chips, buttons, the moisture gauge, the line chart |
| `src/theme.js` | Colors |

## Build the Android APK

Needs an Expo account (free) with access to the project:

```
npx eas-cli@latest login
npx eas-cli@latest build -p android --profile preview
```

The Pi is reached over plain `http://` (home Wi-Fi or Tailscale, which is already encrypted), so `app.json` sets `usesCleartextTraffic` (plugin `expo-build-properties`); without it an installed APK can't reach the pot.

Run `npx expo-doctor` before building. Install packages with `npx expo install <package>`, not with `--legacy-peer-deps`.
