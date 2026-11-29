import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { getExample } from './mock';

// The app talks to the Nabta API on the Raspberry Pi (pi/nabta_api.py, port 8000).
//
// First setup (once, app/setup.js): scan the QR on the pot (its ID and pairing code), then the app finds the
// pot and saves its "pot card":
//   { id, key, name, home: '192.168.1.29:8000', away: '100.x.y.z:8000' }   (away = Tailscale, from anywhere)
// A new pot (or a pot in a new home) has no Wi-Fi yet: it opens its own Wi-Fi "Nabta-Setup-XXXX" (password =
// the pairing code) and is then at 10.42.0.1:8000. The app sends it the home Wi-Fi from there.
// Every refresh (60 s, and when the app comes back to the front):
//   1. the address that worked last time
//   2. home, away and the setup Wi-Fi together (home first)
//   3. a search of the phone's Wi-Fi for the same pot ID (the home address changed)
//   4. none: mode 'offline', the last data received is shown
//
//   mode 'setup'    no pot yet, or the pairing code is missing or wrong (app/setup.js)
//   mode 'wifi'     the phone is on the pot's setup Wi-Fi: choose the home Wi-Fi (app/setup.js)
//   mode 'live'     the pot answered at the last refresh; via 'home' or 'away'
//   mode 'offline'  the pot did not answer: the last data received is shown
//   mode 'example'  no pot (setup skipped): example data is shown

export const DEFAULT_ADDRESS = '192.168.1.29:8000';
export const PORT = 8000;
export const SETUP_ADDRESS = `10.42.0.1:${PORT}`;
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KEY_POT = 'nabta.pot.v2';
const KEY_SKIP = 'nabta.setupSkipped.v1';
const KEY_OLD_ADDRESS = 'nabta.potAddress.v1'; // before the pot card: one address only
const KEY_CACHE = 'nabta.potData.v1';
const REFRESH_MS = 60 * 1000;
const SEARCH_EVERY_MS = 5 * 60 * 1000; // search the Wi-Fi at most every 5 min (battery)
const NOT_YOURS = 'This is not your pot.';

export function baseUrl(address) {
  const a = String(address || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(a) ? a : `http://${a}`;
}

export function cleanAddress(a) {
  let c = String(a || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (c && !/:\d+$/.test(c)) c = `${c}:${PORT}`;
  return c;
}

export function cleanCode(code) {
  return [...String(code || '').toUpperCase()].filter((c) => CODE_ALPHABET.includes(c)).join('');
}

export function hotspotName(id) {
  return id ? `Nabta-Setup-${id.slice(-4).toUpperCase()}` : 'Nabta-Setup-…';
}

// The QR on the pot: nabta://setup?id=nabta-72178a9e&code=K7Q2M9XD
export function parsePairing(text) {
  const s = String(text || '');
  const id = /[?&]id=([\w-]+)/.exec(s);
  const code = /[?&]code=([A-Za-z0-9-]+)/.exec(s);
  if (!code) return null;
  return { id: id ? id[1] : null, code: cleanCode(code[1]) };
}

// Tailscale addresses are 100.64.0.0 to 100.127.255.255.
export function isAway(address) {
  const m = /^100\.(\d+)\./.exec(String(address || ''));
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

// One request to the pot. options: { method, body, key } (key = the pairing code).
export async function callPot(address, path, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = {};
  if (options.body) headers['Content-Type'] = 'application/json';
  if (options.key) headers['X-Nabta-Key'] = options.key;
  try {
    let res;
    try {
      res = await fetch(`${baseUrl(address)}${path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'The pot did not answer in time.' : "Can't reach the pot.");
    }
    let data;
    try {
      data = await res.json();
    } catch {
      throw new Error("Can't reach the pot.");
    }
    if (!res.ok) {
      const err = new Error(res.status === 401 ? 'The pairing code is not right.' : data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Is a Nabta pot at this address (and the right one, if we know its ID)? Returns its card or null.
async function probe(address, id, key, timeoutMs = 3000) {
  if (!address) return null;
  try {
    const r = await callPot(address, '/api', { key }, timeoutMs);
    if (r.name !== 'Nabta API' || !r.pot) return null;
    if (id && r.pot.id !== id) return null;
    return { ...r.pot, paired: !!r.paired, reached: address };
  } catch {
    return null;
  }
}

// Search the phone's Wi-Fi (x.y.z.1 to x.y.z.254) for the pot. Only on Wi-Fi, not on mobile data.
async function searchWifi(id, key, onProgress) {
  if (Platform.OS === 'web') return null; // a browser can't see its own Wi-Fi address
  try {
    const net = await Network.getNetworkStateAsync();
    if (net.type !== Network.NetworkStateType.WIFI) return null;
    const ip = await Network.getIpAddressAsync();
    const m = /^(\d+\.\d+\.\d+)\.(\d+)$/.exec(ip || '');
    if (!m || ip.startsWith('0.') || ip.startsWith('10.42.0.') || isAway(ip)) return null;
    const hosts = [];
    for (let i = 1; i < 255; i += 1) if (String(i) !== m[2]) hosts.push(`${m[1]}.${i}:${PORT}`);
    const total = hosts.length;
    let found = null;
    let done = 0;
    const worker = async () => {
      while (!found && hosts.length) {
        const r = await probe(hosts.shift(), id, key, 1500);
        done += 1;
        if (onProgress) onProgress(done / total);
        if (r && (id || r.paired) && !found) found = r; // only the code known: the pot must accept it
      }
    };
    await Promise.all(Array.from({ length: 32 }, worker));
    return found;
  } catch {
    return null;
  }
}

const PotContext = createContext(null);

export function PotProvider({ children }) {
  const [pot, setPotState] = useState(null); // the saved pot card
  const [address, setAddressState] = useState(null); // the address that works now
  const [data, setData] = useState(null);
  const [mode, setMode] = useState('loading');
  const [lastOk, setLastOk] = useState(null);
  const [error, setError] = useState(null);
  const [needCode, setNeedCode] = useState(false); // the pot refused the code
  const [refreshing, setRefreshing] = useState(false);
  const [searching, setSearching] = useState(null); // null, or 0..1 while searching the Wi-Fi
  const potRef = useRef(null);
  const addressRef = useRef(null);
  const fromPot = useRef(false); // true when `data` came from the pot (now or saved earlier)
  const skipped = useRef(false);
  const busy = useRef(false);
  const lastSearch = useRef(0);

  const savePot = useCallback((card) => {
    potRef.current = card;
    setPotState(card);
    if (card) AsyncStorage.setItem(KEY_POT, JSON.stringify(card)).catch(() => {});
    else AsyncStorage.multiRemove([KEY_POT, KEY_CACHE, KEY_OLD_ADDRESS]).catch(() => {});
  }, []);

  const goTo = (a) => {
    addressRef.current = a;
    setAddressState(a);
  };

  // The 4 data calls; the pot's answer also updates the saved card (new home address, Tailscale address).
  const fetchAll = useCallback(
    async (a) => {
      const key = potRef.current?.key;
      const [status, h24, h7, dec] = await Promise.all([
        callPot(a, '/api/status', { key }),
        callPot(a, '/api/history?range=24h', { key }),
        callPot(a, '/api/history?range=7d', { key }),
        callPot(a, '/api/decisions?days=7', { key }),
      ]);
      const old = potRef.current || {};
      if (status.pot && old.id && status.pot.id !== old.id) throw new Error(NOT_YOURS);
      if (status.pot) {
        const card = {
          id: status.pot.id,
          key: old.key || null,
          name: status.pot.name,
          home: status.pot.home || old.home || null,
          away: status.pot.away || old.away || null,
          manual: old.manual || null,
        };
        if (JSON.stringify(card) !== JSON.stringify(old)) savePot(card);
      }
      goTo(a);
      setNeedCode(false);
      setError(null);
      if (status.pot?.setup) {
        setMode('wifi'); // reached on its setup Wi-Fi: it needs the home Wi-Fi first
        return;
      }
      const fresh = { status, history: { '24h': h24, '7d': h7 }, decisions: dec.decisions, at: Date.now(), address: a };
      fromPot.current = true;
      setData(fresh);
      setMode('live');
      setLastOk(fresh.at);
      AsyncStorage.setItem(KEY_CACHE, JSON.stringify(fresh)).catch(() => {});
    },
    [savePot]
  );

  // Where is the pot now? Home, away and the setup Wi-Fi together, then the Wi-Fi search.
  const findPot = useCallback(async (force) => {
    const card = potRef.current || {};
    const tries = [card.home, card.away, card.manual, SETUP_ADDRESS].filter(Boolean);
    if (!card.id) tries.push(DEFAULT_ADDRESS);
    const seen = (await Promise.all([...new Set(tries)].map((a) => probe(a, card.id, card.key)))).filter(Boolean);
    // Only the code is known (typed): the pot must accept it. A pot that refuses it means a wrong code.
    const found = card.id ? seen : seen.filter((r) => r.paired);
    if (!found.length && seen.length) {
      const err = new Error('The pairing code is not right.');
      err.status = 401;
      throw err;
    }
    const rank = (r) => (r.reached === SETUP_ADDRESS ? 2 : isAway(r.reached) ? 1 : 0);
    found.sort((x, y) => rank(x) - rank(y));
    if (found.length) return found[0].reached;
    if (!force && Date.now() - lastSearch.current < SEARCH_EVERY_MS) return null;
    lastSearch.current = Date.now();
    setSearching(0);
    try {
      const r = await searchWifi(card.id, card.key, (p) => setSearching(p));
      return r ? r.reached : null;
    } finally {
      setSearching(null);
    }
  }, []);

  const refresh = useCallback(
    async (force = false) => {
      if (busy.current) return;
      busy.current = true;
      setRefreshing(true);
      try {
        const a = addressRef.current;
        if (a) {
          try {
            await fetchAll(a);
            return;
          } catch (e) {
            if (e.status === 401) throw e;
            if (e.message === NOT_YOURS) addressRef.current = null;
          }
        }
        const b = await findPot(force);
        if (!b) throw new Error("Can't reach the pot.");
        await fetchAll(b);
      } catch (e) {
        setError(e.message);
        if (e.status === 401 || !potRef.current?.key) {
          setNeedCode(e.status === 401);
          setMode(skipped.current && !potRef.current ? 'example' : 'setup');
        } else {
          setMode(fromPot.current ? 'offline' : 'setup');
        }
      } finally {
        busy.current = false;
        setRefreshing(false);
      }
    },
    [fetchAll, findPot]
  );

  // Start: the saved pot card and the last data received, then ask the pot.
  useEffect(() => {
    let timer = null;
    let alive = true;
    (async () => {
      let card = null;
      let cache = null;
      try {
        const raw = await AsyncStorage.getItem(KEY_POT);
        card = raw ? JSON.parse(raw) : null;
        const rawCache = await AsyncStorage.getItem(KEY_CACHE);
        cache = rawCache ? JSON.parse(rawCache) : null;
        skipped.current = (await AsyncStorage.getItem(KEY_SKIP)) === '1';
        if (!card) {
          const old = (await AsyncStorage.getItem(KEY_OLD_ADDRESS)) || cache?.address; // an older version of the app
          if (old) card = { id: null, key: null, name: null, home: old, away: null, manual: null };
        }
      } catch {
        // storage not available: start without
      }
      if (!alive) return;
      potRef.current = card;
      setPotState(card);
      const usable = cache && cache.status && card?.key;
      setData(usable ? cache : getExample());
      if (usable) {
        fromPot.current = true;
        setLastOk(cache.at);
        setMode('offline');
      } else {
        setMode(card?.key ? 'loading' : skipped.current && !card ? 'example' : 'setup');
      }
      if (card?.key) refresh(true);
      timer = setInterval(() => {
        if (potRef.current?.key) refresh();
      }, REFRESH_MS);
    })();
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active' && potRef.current?.key) refresh();
    });
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
      sub.remove();
    };
  }, [refresh]);

  // Setup: the QR (id + code) or a typed code. Then look for the pot.
  const pair = useCallback(
    async ({ id, code }) => {
      const key = cleanCode(code);
      if (key.length !== 8) {
        setError('The code has 8 letters and numbers, as on the sticker.');
        return;
      }
      const old = potRef.current || {};
      const same = !id || !old.id || old.id === id;
      savePot({
        id: id || (same ? old.id : null) || null,
        key,
        name: same ? old.name || null : null,
        home: same ? old.home || null : null,
        away: same ? old.away || null : null,
        manual: same ? old.manual || null : null,
      });
      skipped.current = false;
      AsyncStorage.removeItem(KEY_SKIP).catch(() => {});
      setNeedCode(false);
      setError(null);
      addressRef.current = null;
      await refresh(true);
    },
    [refresh, savePot]
  );

  // Settings: "Find my pot again" (forgets the address that worked last time, searches the Wi-Fi too).
  const findAgain = useCallback(async () => {
    addressRef.current = null;
    await refresh(true);
  }, [refresh]);

  // Settings or setup: an address typed by hand. Returns true if a pot answered there.
  const setAddress = useCallback(
    async (a) => {
      const clean = cleanAddress(a);
      if (!clean) return false;
      const r = await probe(clean, null, null, 5000);
      if (!r) {
        setError(`No Nabta pot answered at ${clean}.`);
        return false;
      }
      const old = potRef.current && (!potRef.current.id || potRef.current.id === r.id) ? potRef.current : {};
      savePot({ ...old, id: r.id, name: r.name, home: r.home || old.home || null, away: r.away || old.away || null, manual: clean });
      addressRef.current = clean;
      await refresh(true);
      return true;
    },
    [refresh, savePot]
  );

  // Setup, on the pot's setup Wi-Fi: the Wi-Fi networks the pot saw.
  const wifiNetworks = useCallback(
    () => callPot(addressRef.current || SETUP_ADDRESS, '/api/wifi', { key: potRef.current?.key }, 8000),
    []
  );

  // Setup: send the home Wi-Fi to the pot. It closes its setup Wi-Fi and joins (see pi/nabta_wifi.py).
  const sendWifi = useCallback(async (ssid, password) => {
    const r = await callPot(addressRef.current || SETUP_ADDRESS, '/api/wifi/join', {
      method: 'POST',
      body: { ssid, password },
      key: potRef.current?.key,
    });
    addressRef.current = null;
    setAddressState(null);
    setMode('setup');
    return r;
  }, []);

  // Settings: "Change the pot's Wi-Fi": the pot leaves its Wi-Fi and opens its setup Wi-Fi.
  const changeWifi = useCallback(async () => {
    const r = await callPot(addressRef.current, '/api/wifi/setup', { method: 'POST', key: potRef.current?.key });
    addressRef.current = null;
    setAddressState(null);
    setMode('setup');
    return r;
  }, []);

  // Settings: "Forget this pot".
  const forget = useCallback(() => {
    savePot(null);
    fromPot.current = false;
    addressRef.current = null;
    setAddressState(null);
    setData(getExample());
    setLastOk(null);
    setError(null);
    setNeedCode(false);
    setMode('setup');
  }, [savePot]);

  // Setup: "Use example data for now".
  const skipSetup = useCallback(() => {
    skipped.current = true;
    AsyncStorage.setItem(KEY_SKIP, '1').catch(() => {});
    setData(getExample());
    setMode('example');
  }, []);

  // For chat, "Water now" and ratings: the pot at the address that works now, with the pairing code.
  const request = useCallback(
    (path, options = {}, timeoutMs) => callPot(addressRef.current, path, { ...options, key: potRef.current?.key }, timeoutMs),
    []
  );

  const via = mode === 'live' ? (isAway(address) ? 'away' : 'home') : null;
  const value = useMemo(
    () => ({
      pot,
      address,
      via,
      pair,
      setAddress,
      findAgain,
      wifiNetworks,
      sendWifi,
      changeWifi,
      forget,
      skipSetup,
      data,
      mode,
      lastOk,
      error,
      needCode,
      refresh,
      refreshing,
      searching,
      request,
    }),
    [pot, address, via, pair, setAddress, findAgain, wifiNetworks, sendWifi, changeWifi, forget, skipSetup, data, mode, lastOk, error, needCode, refresh, refreshing, searching, request]
  );
  return createElement(PotContext.Provider, { value }, children);
}

export function usePot() {
  return useContext(PotContext);
}
