// Example data, shown only until the app has reached the pot once.
// A simulated week made with the same rules as the Pi (rules v3), in the same format as the Pi's API
// (pi/nabta_api.py): /api/status, /api/history?range=24h|7d, /api/decisions?days=7.
import { decide, DOSE_ML, MAX_PER_DAY, RULES, WAIT_HOURS } from './rules';

const HOUR = 3600 * 1000;
const STEP_H = 0.5; // one decision every 30 min, as on the Pi
const WEEK_H = 168;
const LED_LUX = 3000; // what the grow light adds at the plant (simulator value)
const MODEL = 'qwen3.5:0.8b';

// Small seeded random generator so the example data is the same on every run.
function makeRandom(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const round1 = (v) => Math.round(v * 10) / 10;
const iso = (t) => new Date(t).toISOString();

function message(x, k, kind) {
  const m = x.soil;
  if (kind === 'blocked') {
    return `The soil reads ${m} and needs water, but the water tank is almost empty, so I can't water. Please refill the tank.`;
  }
  if (kind === 'wait') {
    return `The soil reads ${m}, but I watered recently, so I'm waiting before watering again.`;
  }
  const first =
    kind === 'watered'
      ? `I'm watering your mint now: the soil moisture is ${m}, which is 70 or below.`
      : `No watering needed: the soil moisture is ${m}.`;
  const light = k.light === 'on' ? ' The grow light is on.' : '';
  const lowLight = k.alerts.includes('LOW_LIGHT') ? ' Not enough light today, move the pot to a brighter place.' : '';
  return first + lowLight + light;
}

function simulateWeek() {
  const random = makeRandom(7);
  const end = new Date();
  end.setMinutes(end.getMinutes() < 30 ? 0 : 30, 0, 0);
  const start = end.getTime() - WEEK_H * HOUR;
  const tankDay = new Date(end.getTime() - 3 * 24 * HOUR).toDateString(); // the tank ran low once, 3 days ago

  let soil = 84;
  let lightOn = false;
  let tankLowLeft = 0;
  let tankDone = false;
  const luxHistory = [];
  const points = [];
  const decisions = [];
  const waterings = [];
  const notAllowed = [];
  const pumpTimes = [];

  for (let i = 0; i <= WEEK_H / STEP_H; i++) {
    const t = start + i * STEP_H * HOUR;
    const d = new Date(t);
    const h = d.getHours() + d.getMinutes() / 60;
    const sun = h >= 7 && h < 19 ? Math.sin(((h - 7) / 12) * Math.PI) * 6000 : 0;
    const lux = Math.round(sun + (lightOn ? LED_LUX : 0) + random() * 30);
    luxHistory.push(lux);
    const lux24h = Math.round(luxHistory.slice(-48).reduce((a, b) => a + b, 0) * STEP_H);
    const temp = round1(21 + 4 * Math.sin(((h - 9) / 24) * 2 * Math.PI) + (random() - 0.5) * 0.8);
    const humidity = round1(62 - (temp - 21) * 2 + (random() - 0.5) * 2);
    if (i > 0) soil -= (h >= 7 && h < 19 ? 0.9 : 0.4) * STEP_H;
    soil = round1(soil);

    if (!tankDone && d.toDateString() === tankDay && soil <= RULES.water_at) {
      tankLowLeft = 6; // empty for 3 h, then refilled
      tankDone = true;
    }
    const tankLow = tankLowLeft > 0 ? 1 : 0;
    if (tankLowLeft > 0) tankLowLeft -= 1;

    const x = { soil, temp, humidity, lux, lux24h, hour: d.getHours(), light_on: lightOn, tank_low: tankLow };
    const k = decide(x);

    let kind = 'none';
    let action = 'none';
    if (tankLow && soil <= RULES.water_at) {
      kind = 'blocked';
      action = 'BLOCKED (tank low: refill the tank)';
    } else if (k.water === 'yes') {
      const recent = pumpTimes.filter((p) => t - p < WAIT_HOURS * HOUR);
      const today = pumpTimes.filter((p) => new Date(p).toDateString() === d.toDateString());
      if (recent.length) {
        kind = 'wait';
        action = `WAIT (watered less than ${WAIT_HOURS} h ago)`;
      } else if (today.length >= MAX_PER_DAY) {
        kind = 'hold';
        action = `HOLD (already ${MAX_PER_DAY} waterings today)`;
      } else {
        kind = 'watered';
        action = `WATERED ${DOSE_ML} mL`;
        pumpTimes.push(t);
      }
    }
    const lightBefore = lightOn;
    lightOn = k.light === 'on';
    const lightAction = (lightOn ? 'LIGHT ON' : 'LIGHT OFF') + (lightOn === lightBefore ? ' (no change)' : '');
    const source = kind === 'blocked' ? 'code (tank low)' : kind === 'wait' ? 'code (pump safety)' : MODEL;

    decisions.push({
      t: iso(t),
      soil,
      temp,
      humidity,
      lux,
      lux24h,
      tank_low: tankLow,
      levels: k.levels,
      faults: [],
      alerts: k.alerts,
      water: k.water,
      pump_action: action,
      pump: kind,
      light: k.light,
      light_action: lightAction,
      message: message(x, k, kind),
      message_source: source,
    });
    points.push({ t: iso(t), soil, temp, humidity, lux, lux24h, tank_low: tankLow, light_on: lightOn });
    if (kind === 'watered') {
      waterings.push({ t: iso(t), ml: DOSE_ML, real: true, manual: false });
      soil += 13;
    } else if (kind !== 'none') {
      notAllowed.push({ t: iso(t), kind, action, manual: false });
    }
  }
  return { points, decisions, waterings, notAllowed, pumpTimes, end: end.getTime() };
}

function historyFor(week, range) {
  const from = week.end - (range === '24h' ? 24 : WEEK_H) * HOUR;
  const after = (x) => new Date(x.t).getTime() >= from;
  let points = week.points.filter(after);
  if (range === '7d') points = points.filter((_, i) => i % 4 === 0 || i === points.length - 1);
  return { range, points, waterings: week.waterings.filter(after), not_allowed: week.notAllowed.filter(after) };
}

function statusFor(week) {
  const d = week.decisions[week.decisions.length - 1];
  const now = Date.now();
  const last = week.pumpTimes[week.pumpTimes.length - 1];
  const waitUntil = last && now - last < WAIT_HOURS * HOUR ? last + WAIT_HOURS * HOUR : null;
  const today = week.pumpTimes.filter((p) => new Date(p).toDateString() === new Date().toDateString()).length;
  let state = 'ready';
  if (d.tank_low) state = 'blocked';
  else if (waitUntil) state = 'wait';
  else if (today >= MAX_PER_DAY) state = 'hold';
  return {
    decision: d,
    live: {
      t: iso(now - 8000),
      age_s: 8,
      ok: true,
      soil_raw: 9850,
      soil: d.soil,
      temp: d.temp,
      humidity: d.humidity,
      lux: d.lux,
      lux24h: d.lux24h,
      float_raw: 1,
      tank_low: d.tank_low,
    },
    pump: {
      enabled: true,
      state,
      dose_ml: DOSE_ML,
      seconds: 3,
      wait_hours: WAIT_HOURS,
      max_per_day: MAX_PER_DAY,
      today,
      last: last ? iso(last) : null,
      wait_until: waitUntil ? iso(waitUntil) : null,
    },
    light: { enabled: true, on: d.light === 'on', decision: d.light, lux24h: d.lux24h, target: RULES.light_target },
    tank: { known: true, low: d.tank_low === 1 },
    manual: { pending: null, last: null },
    pi: {
      hostname: 'example',
      address: null,
      cpu_c: 48.3,
      model: MODEL,
      use_model: true,
      model_loaded: true,
      decider: 'rules',
      api_version: 1,
      time: iso(now),
    },
    rules: RULES,
  };
}

// The whole example data set, in the same shape the app keeps for the real pot.
export function getExample() {
  const week = simulateWeek();
  return {
    status: statusFor(week),
    history: { '24h': historyFor(week, '24h'), '7d': historyFor(week, '7d') },
    decisions: [...week.decisions].reverse(),
  };
}

export const SUGGESTED_QUESTIONS = [
  'Is my plant okay?',
  'Why did you water?',
  'Is the tank empty?',
  'Why is the light on?',
];

// Example answers, used only with the example data. The real answers come from the Pi (POST /api/chat).
export function exampleAnswer(question, decisionT, data) {
  const s = data.status;
  const d = s.decision;
  const q = question.toLowerCase();
  const n = (v) => Number(v).toLocaleString('en-US');
  const facts = [
    `soil = ${d.soil} (${d.levels.moisture}), waters at 70 or below`,
    `air = ${d.temp} °C, humidity = ${d.humidity} %`,
    `light 24 h = ${n(d.lux24h)} lux-h, target ${n(RULES.light_target)}`,
    `tank = ${s.tank.low ? 'low' : 'OK'}`,
    `water = ${d.water} -> ${d.pump_action}`,
  ];
  const picked = decisionT && data.decisions.find((x) => x.t === decisionT);
  let text;
  let source = 'example (fixed sentence)';
  if (picked) {
    text = picked.message;
    source = picked.message_source;
  } else if (/tank|refill|reservoir/.test(q)) {
    text = s.tank.low
      ? "The water tank is almost empty (float switch). Please refill it: I won't water until it is refilled."
      : 'The water tank is OK: the float switch shows enough water.';
  } else if (/light|lamp|led/.test(q)) {
    text = `The grow light is ${s.light.on ? 'on' : 'off'}. In the last 24 hours the plant got ${n(d.lux24h)} lux-hours (light level: ${d.levels.light}). The light runs only from 06:00 to 22:00, when it is dark and the plant has had less than 225,000 lux-hours.`;
  } else if (/why|water/.test(q)) {
    const w = data.decisions.find((x) => x.pump === 'watered');
    text = w ? w.message : 'I have not watered in the last 7 days.';
  } else if (/okay|ok|fine|how|health|plant|mint/.test(q)) {
    text = `Your mint is fine. ${d.message}`;
  } else {
    text = "I don't know: the pot only measures soil moisture, air temperature, humidity and light.";
  }
  return { answer: text, source, facts, seconds: 0 };
}
