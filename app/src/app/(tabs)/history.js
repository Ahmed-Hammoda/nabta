import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import LineChart from '../../components/LineChart';
import { Card, Header, Label, Screen, Segmented } from '../../components/ui';
import { usePot } from '../../data/pot';
import { PLANT, PUMP_KIND, RULES } from '../../data/rules';
import { colors } from '../../theme';
import { formatDay, formatTime, formatWhen, ms } from '../../utils/format';

const RANGES = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
];

const kilo = (v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));

// Periods when the grow light was on, from the 30-min readings.
function lightSpans(points) {
  const spans = [];
  let start = null;
  points.forEach((p, i) => {
    if (p.light_on && start === null) start = p.t;
    const next = points[i + 1];
    if (start !== null && (!p.light_on || !next)) {
      spans.push([start, p.t]);
      start = null;
    }
  });
  return spans;
}

function niceMax(values, step) {
  const top = Math.max(step, ...values.filter((v) => typeof v === 'number'));
  return Math.ceil(top / step) * step;
}

export default function HistoryScreen() {
  const { data } = usePot();
  const [range, setRange] = useState('24h');
  if (!data) return <Screen><Header title="History" subtitle={PLANT} /></Screen>;

  const rules = data.status.rules || RULES;
  const { points, waterings, not_allowed: notAllowed = [] } = data.history[range];
  const week = data.history['7d'];
  const formatX = range === '24h' ? formatTime : formatDay;

  const temps = points.map((p) => p.temp).filter((v) => typeof v === 'number');
  const tMin = temps.length ? Math.floor(Math.min(...temps, rules.temp_optimal[0])) : 10;
  const tMax = temps.length ? Math.ceil(Math.max(...temps, rules.temp_optimal[1])) : 30;
  const luxMax = niceMax(points.map((p) => p.lux), 2000);
  const luxHMax = niceMax([...points.map((p) => p.lux24h), rules.light_target], 50000);

  const weekReal = week.waterings.filter((w) => w.real);
  const weekMl = week.waterings.reduce((sum, w) => sum + w.ml, 0);
  const onlyTests = week.waterings.length > 0 && weekReal.length === 0;
  const rangeMl = waterings.reduce((sum, w) => sum + w.ml, 0);

  return (
    <Screen>
      <Header title="History" subtitle={`${PLANT} · one reading every 30 min`} />
      <Segmented options={RANGES} value={range} onChange={setRange} />

      <Card style={styles.gap}>
        <View style={styles.between}>
          <Label>Soil moisture (0–100)</Label>
          <Text style={styles.legend}>● watering</Text>
        </View>
        <LineChart
          points={points}
          valueKey="soil"
          color={colors.water}
          yMin={0}
          yMax={100}
          yTicks={[0, rules.danger_dry_at, rules.water_at, 100]}
          threshold={{ value: rules.water_at, color: colors.warn }}
          markers={waterings}
          formatX={formatX}
        />
        <Text style={styles.caption}>
          Orange line: the pump waters at {rules.water_at} or below. 0 = dry air, 100 = water.
        </Text>
      </Card>

      <Card style={styles.gap}>
        <View style={styles.between}>
          <Label>Light, lux</Label>
          <Text style={[styles.legend, { color: colors.leaf }]}>■ grow light on</Text>
        </View>
        <LineChart
          points={points}
          valueKey="lux"
          color={colors.warn}
          yMin={0}
          yMax={luxMax}
          yTicks={[0, luxMax / 2, luxMax]}
          formatY={kilo}
          spans={lightSpans(points)}
          formatX={formatX}
          height={150}
        />
      </Card>

      <Card style={styles.gap}>
        <Label>Light in the last 24 h, lux-h</Label>
        <LineChart
          points={points}
          valueKey="lux24h"
          color={colors.leaf}
          yMin={0}
          yMax={luxHMax}
          yTicks={[0, luxHMax]}
          formatY={kilo}
          threshold={{ value: rules.light_target, color: colors.leaf }}
          formatX={formatX}
          height={130}
        />
        <Text style={styles.caption}>
          Green line: the target, {kilo(rules.light_target)} lux-h a day (about 15 mol/m² of light for mint).
        </Text>
      </Card>

      <Card style={styles.gap}>
        <Label>Air temperature, °C</Label>
        <LineChart
          points={points}
          valueKey="temp"
          color={colors.warn}
          yMin={tMin - 1}
          yMax={tMax + 1}
          yTicks={[tMin, tMax]}
          band={rules.temp_optimal}
          formatX={formatX}
          height={130}
        />
        <Text style={styles.caption}>
          Green band: best for mint, {rules.temp_optimal[0]}–{rules.temp_optimal[1]} °C.
        </Text>
      </Card>

      <Card style={styles.gap}>
        <Label>Humidity, %</Label>
        <LineChart
          points={points}
          valueKey="humidity"
          color={colors.water}
          yMin={20}
          yMax={100}
          yTicks={[20, 60, 100]}
          band={rules.humidity_optimal}
          formatX={formatX}
          height={130}
        />
        <Text style={styles.caption}>
          Green band: best for mint, {rules.humidity_optimal[0]}–{rules.humidity_optimal[1]} %.
        </Text>
      </Card>

      <Card style={styles.gap}>
        <Label>Water, last 7 days</Label>
        <View style={styles.stats}>
          <Stat value={`${weekMl} mL`} label="total" />
          <Stat value={`${Math.round(weekMl / 7)} mL`} label="per day" />
          <Stat value={String(week.waterings.length)} label="waterings" />
        </View>
        {onlyTests && (
          <Text style={styles.caption}>
            The pump is not connected yet: these are the waterings the rules decided (no water given).
          </Text>
        )}
      </Card>

      <Card style={styles.gap}>
        <View style={styles.between}>
          <Label>Waterings</Label>
          <Text style={styles.caption}>
            {waterings.length} · {rangeMl} mL
          </Text>
        </View>
        {waterings.length === 0 ? (
          <Text style={styles.caption}>No watering in this period.</Text>
        ) : (
          waterings
            .slice(-8)
            .reverse()
            .map((w) => (
              <View key={`${w.t}`} style={[styles.between, styles.listRow]}>
                <Text style={styles.body}>
                  {formatWhen(w.t)}
                  {w.manual ? <Text style={styles.caption}> · Water now</Text> : null}
                </Text>
                <Text style={styles.body}>{w.real ? `${w.ml} mL` : `${w.ml} mL (test)`}</Text>
              </View>
            ))
        )}
      </Card>

      {notAllowed.length > 0 && (
        <Card style={styles.gap}>
          <View style={styles.between}>
            <Label>Needed water, not watered</Label>
            <Text style={styles.caption}>{notAllowed.length}</Text>
          </View>
          {notAllowed
            .slice(-8)
            .reverse()
            .map((w) => (
              <View key={`${w.t}`} style={[styles.between, styles.listRow]}>
                <Text style={styles.body}>{formatWhen(w.t)}</Text>
                <Text style={styles.reason}>
                  {w.manual ? 'Water now: ' : ''}
                  {(PUMP_KIND[w.kind] || PUMP_KIND.none).title}
                </Text>
              </View>
            ))}
          <Text style={styles.caption}>
            The safety rules: tank not low, {data.status.pump.wait_hours} h between waterings, at most{' '}
            {data.status.pump.max_per_day} a day, never on an old reading.
          </Text>
        </Card>
      )}
      <Text style={styles.footer}>Last reading {points.length ? formatWhen(ms(points[points.length - 1].t)) : '--'}</Text>
    </Screen>
  );
}

function Stat({ value, label }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.caption}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 10 },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  legend: { fontSize: 12, color: colors.water },
  caption: { fontSize: 12, color: colors.muted },
  body: { fontSize: 15, color: colors.fg },
  reason: { fontSize: 13, color: colors.warn, flexShrink: 1, textAlign: 'right' },
  footer: { fontSize: 12, color: colors.muted, textAlign: 'center' },
  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: colors.waterSoft, borderRadius: 12, padding: 10, gap: 2 },
  statValue: { fontSize: 20, fontWeight: '700', color: colors.water },
  listRow: { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.line },
});
