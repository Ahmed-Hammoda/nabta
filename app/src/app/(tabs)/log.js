import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Button, Card, Chips, Header, Label, Pill, Screen } from '../../components/ui';
import { usePot } from '../../data/pot';
import { ALERTS, MOISTURE_LEVEL, NOT_WATERED, PUMP_KIND, sourceLabel } from '../../data/rules';
import { colors } from '../../theme';
import { formatDayLabel, formatTime, formatWhen } from '../../utils/format';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'watered', label: 'Watered' },
  { value: 'light', label: 'Light' },
  { value: 'alerts', label: 'Alerts' },
  { value: 'blocked', label: 'Not watered' },
];

const TONE_COLOR = { leaf: colors.leaf, warn: colors.warn, crit: colors.crit, water: colors.water };
const PAGE = 40;

const isWatered = (d) => d.pump === 'watered' || d.pump === 'would_water';
const isBlocked = (d) => NOT_WATERED.includes(d.pump);
const hasIssue = (d) => d.alerts.length > 0 || d.faults.length > 0;
const MATCH = {
  all: () => true,
  watered: isWatered,
  light: (d) => d.light === 'on',
  alerts: hasIssue,
  blocked: isBlocked,
};

export default function LogScreen() {
  const { data } = usePot();
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(PAGE);
  if (!data) return <Screen><Header title="Decision log" /></Screen>;

  const all = data.decisions;
  const matching = all.filter(MATCH[filter]);
  const shown = matching.slice(0, limit);

  // Group by day, keeping newest first.
  const groups = [];
  for (const d of shown) {
    const label = formatDayLabel(d.t);
    if (groups.length === 0 || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(d);
  }

  const askAbout = (d) =>
    router.push({ pathname: '/ask', params: { q: `Explain the decision from ${formatWhen(d.t)}`, decision: d.t } });

  const choose = (f) => {
    setFilter(f);
    setLimit(PAGE);
  };

  return (
    <Screen>
      <Header title="Decision log" subtitle="Every 30 minutes, last 7 days" />

      <Card style={styles.summary}>
        <Summary value={all.filter(isWatered).length} label="waterings" color={colors.water} />
        <Summary value={all.filter(isBlocked).length} label="not watered" color={colors.warn} />
        <Summary value={all.filter(hasIssue).length} label="with alerts" color={colors.crit} />
      </Card>

      <Chips options={FILTERS} value={filter} onChange={choose} />

      {groups.length === 0 && <Text style={styles.empty}>Nothing of this type in the last 7 days.</Text>}

      {groups.map((g) => (
        <View key={g.label} style={styles.group}>
          <Label>{g.label}</Label>
          {g.items.map((d) => {
            const a = d.faults.length ? { icon: 'warning-outline', tone: 'crit', title: 'Sensor problem' } : PUMP_KIND[d.pump] || PUMP_KIND.none;
            const level = d.levels.moisture ? MOISTURE_LEVEL[d.levels.moisture] : null;
            return (
              <Pressable
                key={d.t}
                onPress={() => askAbout(d)}
                style={({ pressed }) => pressed && { opacity: 0.7 }}
                accessibilityRole="button"
                accessibilityHint="Opens Ask Nabta with this decision"
              >
                <Card style={styles.item}>
                  <View style={styles.row}>
                    <Ionicons name={a.icon} size={18} color={TONE_COLOR[a.tone]} />
                    <Text style={styles.title}>{a.title}</Text>
                    <Text style={styles.time}>{formatTime(d.t)}</Text>
                  </View>
                  <View style={styles.pills}>
                    {level && (
                      <Pill tone={level.tone}>
                        Soil {d.soil} · {level.label}
                      </Pill>
                    )}
                    {d.light === 'on' && <Pill tone="leaf">Grow light on</Pill>}
                    {[...d.faults, ...d.alerts].map((x) => (
                      <Pill key={x} tone={ALERTS[x]?.level === 'crit' ? 'crit' : 'warn'}>
                        {ALERTS[x]?.short || x}
                      </Pill>
                    ))}
                  </View>
                  <Text style={styles.sentence}>{d.message}</Text>
                  <Text style={styles.time}>{sourceLabel(d.message_source)}</Text>
                  <Text style={styles.ask}>Ask Nabta about this ›</Text>
                </Card>
              </Pressable>
            );
          })}
        </View>
      ))}

      {matching.length > shown.length && (
        <Button
          variant="outline"
          label={`Show more (${matching.length - shown.length} left)`}
          onPress={() => setLimit(limit + PAGE)}
        />
      )}
    </Screen>
  );
}

function Summary({ value, label, color }) {
  return (
    <View style={styles.summaryItem}>
      <Text style={[styles.summaryValue, { color }]}>{value}</Text>
      <Text style={styles.time}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  summary: { flexDirection: 'row' },
  summaryItem: { flex: 1, alignItems: 'center', gap: 2 },
  summaryValue: { fontSize: 24, fontWeight: '700' },
  group: { gap: 8, marginTop: 4 },
  item: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  title: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.fg },
  time: { fontSize: 13, color: colors.muted },
  sentence: { fontSize: 14, lineHeight: 20, color: colors.fg },
  ask: { fontSize: 13, fontWeight: '600', color: colors.water },
  empty: { fontSize: 14, color: colors.muted, textAlign: 'center', paddingVertical: 24 },
});
