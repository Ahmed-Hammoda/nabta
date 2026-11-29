// Nabta rules v3: the same limits as pi/rules_v3.py. The Pi also sends them in /api/status (rules).
// Used for the example data and for the words shown in the app.

export const PLANT = 'Spearmint';

export const RULES = {
  water_at: 70, // the pump waters when the soil index is 70 or below
  danger_dry_at: 25,
  optimal_from: 90,
  too_wet_at: 98,
  temp_optimal: [15, 25],
  heat_above: 36,
  cold_below: 4,
  humidity_optimal: [60, 70],
  light_target: 225000, // lux-hours in 24 h
  low_light_below: 90000,
  light_hours: [6, 22], // the grow light may run 06:00-21:59
  dark_lux: 2000, // below this the grow light turns on
};

export const DOSE_ML = 75;
export const WAIT_HOURS = 3;
export const MAX_PER_DAY = 3;

export const MOISTURE_LEVEL = {
  danger_dry: { label: 'Very dry', tone: 'crit' },
  dry: { label: 'Dry', tone: 'warn' },
  acceptable: { label: 'Acceptable', tone: 'leaf' },
  optimal: { label: 'Optimal', tone: 'leaf' },
  too_wet: { label: 'Too wet', tone: 'warn' },
};

export const TEMP_LEVEL = {
  danger: { label: 'Danger', tone: 'crit' },
  acceptable: { label: 'Acceptable', tone: 'leaf' },
  optimal: { label: 'Optimal', tone: 'leaf' },
};

export const LIGHT_LEVEL = {
  low: { label: 'Low', tone: 'warn' },
  acceptable: { label: 'Acceptable', tone: 'leaf' },
  optimal: { label: 'Optimal', tone: 'leaf' },
};

// The 6 alerts and 2 faults the rules can raise, in plain words.
export const ALERTS = {
  DRY_DANGER: { level: 'crit', short: 'Very dry', text: 'The soil is very dry. The plant may wilt.' },
  TOO_WET: { level: 'warn', short: 'Too wet', text: 'The soil is soaked. The roots can rot.' },
  HEAT_DANGER: { level: 'crit', short: 'Too hot', text: 'It is too hot (above 36 °C). Move the pot to the shade.' },
  COLD_DANGER: { level: 'crit', short: 'Too cold', text: 'It is too cold (below 4 °C). Bring the pot inside.' },
  LOW_LIGHT: { level: 'warn', short: 'Low light', text: 'Not enough light today. Move the pot to a brighter place.' },
  TANK_LOW: {
    level: 'crit',
    short: 'Tank low',
    text: 'The water tank is almost empty. Refill it: the pump will not run until then.',
  },
  SENSOR_ERROR: {
    level: 'crit',
    short: 'Sensor fault',
    text: 'A sensor is not reading correctly. No watering until it is checked.',
  },
  PUMP_FAULT: { level: 'crit', short: 'Pump fault', text: 'The soil got wetter with the pump off. Check the pump.' },
};

// What the pump did in a 30-min decision (the API sends `pump`, made from pump_action).
export const PUMP_KIND = {
  watered: { icon: 'water', tone: 'water', title: `Watered ${DOSE_ML} mL` },
  would_water: { icon: 'water-outline', tone: 'water', title: `Would water ${DOSE_ML} mL (pump not connected)` },
  wait: { icon: 'hourglass-outline', tone: 'leaf', title: `Waited (${WAIT_HOURS} h rule)` },
  hold: { icon: 'pause-circle-outline', tone: 'warn', title: `Held (${MAX_PER_DAY} waterings today)` },
  blocked: { icon: 'close-circle-outline', tone: 'crit', title: 'Not watered: tank low' },
  skipped: { icon: 'time-outline', tone: 'warn', title: 'Skipped: old reading' },
  refused: { icon: 'close-circle-outline', tone: 'warn', title: 'Water now refused' },
  none: { icon: 'checkmark-circle-outline', tone: 'leaf', title: 'No water needed' },
};

export const NOT_WATERED = ['wait', 'hold', 'blocked', 'skipped', 'refused'];

// "qwen3.5:0.8b" -> "Explained by qwen3.5:0.8b"; "code (pump safety)" -> "Explained by code (pump safety)"
// Who wrote a text: the AI (qwen3.5 on the Pi, its answer checked by code) or the rules (code only).
export function sourceLabel(source, verb = 'Explained') {
  if (!source || source === 'app') return '';
  if (/qwen/i.test(source)) return `${verb} by AI (checked)`;
  if (/^example/i.test(source)) return 'Example answer';
  return 'Written by the rules';
}

// ---- the rules themselves (for the example data) -------------------------------------------------
export function moistureLevel(m) {
  if (m >= RULES.too_wet_at) return 'too_wet';
  if (m >= RULES.optimal_from) return 'optimal';
  if (m > RULES.water_at) return 'acceptable';
  if (m > RULES.danger_dry_at) return 'dry';
  return 'danger_dry';
}

export function tempLevel(t) {
  if (t >= RULES.temp_optimal[0] && t <= RULES.temp_optimal[1]) return 'optimal';
  if (t >= RULES.cold_below && t <= RULES.heat_above) return 'acceptable';
  return 'danger';
}

export function humidityLevel(h) {
  return h >= RULES.humidity_optimal[0] && h <= RULES.humidity_optimal[1] ? 'optimal' : 'outside_optimal';
}

export function lightLevel(lux24h) {
  if (lux24h >= RULES.light_target) return 'optimal';
  if (lux24h >= RULES.low_light_below) return 'acceptable';
  return 'low';
}

export function lightDecision(hour, luxNow, lux24h, lightOn) {
  if (hour < RULES.light_hours[0] || hour >= RULES.light_hours[1]) return 'off';
  if (lux24h >= RULES.light_target) return 'off';
  if (lightOn) return 'on';
  return luxNow < RULES.dark_lux ? 'on' : 'off';
}

// One 30-min reading -> levels, alerts, water, light (rules v3, no faults).
export function decide(x) {
  const levels = {
    moisture: moistureLevel(x.soil),
    temp: tempLevel(x.temp),
    light: lightLevel(x.lux24h),
    humidity: humidityLevel(x.humidity),
  };
  const alerts = [];
  if (levels.moisture === 'danger_dry') alerts.push('DRY_DANGER');
  if (levels.moisture === 'too_wet') alerts.push('TOO_WET');
  if (x.temp > RULES.heat_above) alerts.push('HEAT_DANGER');
  if (x.temp < RULES.cold_below) alerts.push('COLD_DANGER');
  if (levels.light === 'low') alerts.push('LOW_LIGHT');
  if (x.tank_low) alerts.push('TANK_LOW');
  const water = x.soil <= RULES.water_at && !x.tank_low ? 'yes' : 'no';
  return { levels, alerts, water, light: lightDecision(x.hour, x.lux, x.lux24h, x.light_on) };
}
