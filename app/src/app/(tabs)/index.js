import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Bar, Card, Header, Label, Pill, Row, Screen } from '../../components/ui';
import MoistureGauge from '../../components/MoistureGauge';
import { usePot } from '../../data/pot';
import { ALERTS, MOISTURE_LEVEL, PLANT, PUMP_KIND, RULES, sourceLabel, TEMP_LEVEL } from '../../data/rules';
import { colors } from '../../theme';
import { confirmAction, notify } from '../../utils/dialog';
import { formatLux, formatLuxHours, formatTime, formatValue, formatWhen, ms } from '../../utils/format';

const TONE_COLOR = { leaf: colors.leaf, warn: colors.warn, crit: colors.crit, water: colors.water, muted: colors.muted };

function pumpStatus(pump) {
  if (!pump.enabled) return ['Not connected yet', colors.muted];
  if (pump.state === 'blocked') return ['Blocked: the tank is low', colors.crit];
  if (pump.state === 'wait') return [`Waiting until ${formatTime(pump.wait_until)} (${pump.wait_hours} h rule)`, colors.warn];
  if (pump.state === 'hold') return [`Done for today (${pump.max_per_day} of ${pump.max_per_day})`, colors.warn];
  return ['Ready', colors.leaf];
}

// Why "Water now" can't run at the moment (null = it may run; the Pi checks again).
function waterBlock(s) {
  if (s.tank.low) return 'refill the tank first.';
  if (s.pump.state === 'wait') return `wait until ${formatTime(s.pump.wait_until)} (${s.pump.wait_hours} h rule).`;
  if (s.pump.state === 'hold') return `already ${s.pump.max_per_day} waterings today.`;
  if (s.decision?.faults?.length) return 'a sensor has a problem.';
  return null;
}

export default function HomeScreen() {
  const { data, mode, lastOk, refresh, request } = usePot();
  const [sending, setSending] = useState(false);
  const openSettings = () => router.push('/settings');
  if (!data)
    return (
      <Screen>
        <Header title="Nabta" subtitle="Connecting to the pot…" onSettings={openSettings} />
      </Screen>
    );

  const s = data.status;
  const d = s.decision;
  const rules = s.rules || RULES;
  const level = d?.levels?.moisture ? MOISTURE_LEVEL[d.levels.moisture] : null;
  const tempTone = d?.levels?.temp ? TEMP_LEVEL[d.levels.temp].tone : 'leaf';
  const issues = d ? [...d.faults, ...d.alerts].filter((a) => ALERTS[a]) : [];
  const [pumpText, pumpColor] = pumpStatus(s.pump);
  const block = waterBlock(s);
  const light = s.light;
  const lightShare = (light.lux24h || 0) / (light.target || rules.light_target);
  const manual = s.manual?.last;
  const recentManual = manual && Date.now() - ms(manual.done_at) < 30 * 60 * 1000 ? manual : null;

  const askAbout = () =>
    router.push({ pathname: '/ask', params: { q: 'Explain the latest decision', decision: d.t } });

  const waterNow = () => {
    if (mode === 'example') {
      notify('Water now', 'This is example data. Connect to the pot first: tap the settings icon at the top.');
      return;
    }
    if (mode !== 'live') {
      notify('Water now', "Can't reach the pot. At home, check the Wi-Fi; away from home, check that Tailscale is on.");
      return;
    }
    confirmAction(
      'Water now?',
      `Give one dose of ${s.pump.dose_ml} mL. The pot checks the safety rules first: tank level, ${s.pump.wait_hours} h between waterings, ${s.pump.max_per_day} a day, a fresh reading.`,
      'Water',
      async () => {
        setSending(true);
        try {
          const r = await request('/api/water', { method: 'POST' });
          notify(r.status === 'queued' ? 'Request sent' : 'Not watering', r.message);
          setTimeout(refresh, 7000); // the Pi runs the request within 5 s
        } catch (e) {
          notify('Water now', e.message);
        } finally {
          setSending(false);
        }
      }
    );
  };

  return (
    <Screen>
      <Header
        title="Nabta"
        subtitle={d ? `Reading from ${formatWhen(d.t)}` : 'No reading yet'}
        onSettings={openSettings}
      />

      {mode === 'offline' && (
        <Pressable onPress={openSettings} style={styles.alert} accessibilityRole="button">
          <Ionicons name="cloud-offline-outline" size={18} color={colors.warn} />
          <Text style={styles.alertText}>
            {"Can't reach the pot. Showing the data from "}
            {lastOk ? formatWhen(lastOk) : 'earlier'}.
          </Text>
        </Pressable>
      )}

      <Card style={styles.plantCard}>
        <MoistureGauge value={d?.soil} waterAt={rules.water_at} dangerAt={rules.danger_dry_at} />
        <View style={styles.plantInfo}>
          <Label>Soil moisture</Label>
          <Text style={styles.plantName}>{PLANT}</Text>
          {level ? <Pill tone={level.tone}>{level.label}</Pill> : <Pill tone="crit">No reading</Pill>}
          <Text style={styles.muted}>
            {typeof d?.soil === 'number' && d.soil <= rules.water_at
              ? `${rules.water_at} or below: needs water`
              : `The pump waters at ${rules.water_at} or below`}
          </Text>
        </View>
      </Card>

      <View style={styles.tiles}>
        <Tile
          icon="thermometer-outline"
          label="Air temp"
          value={formatValue(d?.temp, ' °C')}
          valueColor={tempTone === 'crit' ? colors.crit : colors.fg}
        />
        <Tile icon="water-outline" label="Humidity" value={formatValue(d?.humidity, ' %')} />
        <Tile icon="sunny-outline" label="Light now" value={formatLux(d?.lux)} />
        <Tile
          icon="beaker-outline"
          label="Water tank"
          value={!s.tank.known ? 'Unknown' : s.tank.low ? 'Low' : 'OK'}
          valueColor={!s.tank.known ? colors.muted : s.tank.low ? colors.crit : colors.leaf}
        />
      </View>

      <Card style={styles.gap}>
        <View style={styles.row}>
          <Ionicons name="bulb-outline" size={16} color={colors.muted} />
          <Label>Grow light</Label>
          <View style={styles.flex} />
          {light.enabled ? (
            <Pill tone={light.on ? 'leaf' : 'muted'}>{light.on ? 'On' : 'Off'}</Pill>
          ) : (
            <Pill tone="muted">Not connected</Pill>
          )}
        </View>
        <Bar value={lightShare} color={lightShare >= 1 ? colors.leaf : colors.warn} />
        <Text style={styles.body}>
          {formatLuxHours(light.lux24h)} of {formatLuxHours(light.target || rules.light_target)} in the last 24 h
        </Text>
        <Text style={styles.muted}>
          {!light.enabled && light.decision === 'on' ? 'The rules would turn it on now. ' : ''}
          {`On only ${String(rules.light_hours[0]).padStart(2, '0')}:00–${rules.light_hours[1]}:00, when it is dark and the plant got less than the target.`}
        </Text>
      </Card>

      <Label>Alerts</Label>
      {issues.length === 0 ? (
        <Card style={styles.row}>
          <Ionicons name="checkmark-circle" size={20} color={colors.leaf} />
          <Text style={styles.body}>No alerts. Everything is within limits.</Text>
        </Card>
      ) : (
        issues.map((a) => {
          const crit = ALERTS[a].level === 'crit';
          return (
            <View key={a} style={[styles.alert, crit && styles.alertCrit]}>
              <Ionicons name="warning" size={18} color={crit ? colors.crit : colors.warn} />
              <Text style={[styles.alertText, crit && { color: colors.crit }]}>{ALERTS[a].text}</Text>
            </View>
          );
        })
      )}

      {d && (
        <>
          <Label>Latest decision</Label>
          <Pressable
            onPress={askAbout}
            style={({ pressed }) => pressed && { opacity: 0.7 }}
            accessibilityRole="button"
            accessibilityHint="Opens Ask Nabta with this decision"
          >
            <Card style={styles.gap}>
              <View style={styles.row}>
                <Ionicons
                  name={(PUMP_KIND[d.pump] || PUMP_KIND.none).icon}
                  size={18}
                  color={TONE_COLOR[(PUMP_KIND[d.pump] || PUMP_KIND.none).tone]}
                />
                <Text style={styles.decisionTitle}>{(PUMP_KIND[d.pump] || PUMP_KIND.none).title}</Text>
                <Text style={styles.muted}>{formatTime(d.t)}</Text>
              </View>
              <Text style={styles.sentence}>{d.message}</Text>
              <Text style={styles.meta}>{sourceLabel(d.message_source)}</Text>
              <Text style={styles.link}>Ask Nabta about this ›</Text>
            </Card>
          </Pressable>
        </>
      )}

      <Label>Pump</Label>
      <Card style={styles.list}>
        <Row first label="Status" value={pumpText} valueColor={pumpColor} />
        <Row
          label="Last watering"
          value={s.pump.last ? `${formatWhen(s.pump.last)} · ${s.pump.dose_ml} mL` : 'None in 2 days'}
        />
        <Row label="Today" value={`${s.pump.today} of ${s.pump.max_per_day} waterings`} />
      </Card>

      <Pressable
        onPress={waterNow}
        disabled={sending || (mode === 'live' && !!block)}
        style={({ pressed }) => [
          styles.button,
          (pressed || sending || (mode === 'live' && block)) && { opacity: mode === 'live' && block ? 0.45 : 0.8 },
        ]}
        accessibilityRole="button"
      >
        <Ionicons name="water" size={18} color={colors.surface} />
        <Text style={styles.buttonText}>{sending ? 'Sending…' : `Water now (${s.pump.dose_ml} mL)`}</Text>
      </Pressable>
      {mode === 'live' && block ? <Text style={styles.hint}>Not possible now: {block}</Text> : null}
      {recentManual ? (
        <Text style={styles.hint}>
          Water now at {formatTime(recentManual.done_at)}: {recentManual.action}
        </Text>
      ) : null}

    </Screen>
  );
}

function Tile({ icon, label, value, valueColor = colors.fg }) {
  return (
    <Card style={styles.tile}>
      <View style={styles.row}>
        <Ionicons name={icon} size={16} color={colors.muted} />
        <Label>{label}</Label>
      </View>
      <Text style={[styles.tileValue, { color: valueColor }]}>{value}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { gap: 8 },
  list: { paddingVertical: 6 },
  plantCard: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  plantInfo: { flex: 1, gap: 6 },
  plantName: { fontSize: 22, fontWeight: '700', color: colors.fg },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { width: '48.5%', flexGrow: 1, gap: 6, paddingVertical: 12 },
  tileValue: { fontSize: 22, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  body: { fontSize: 15, color: colors.fg, flexShrink: 1 },
  muted: { fontSize: 13, color: colors.muted },
  hint: { fontSize: 13, color: colors.muted, textAlign: 'center' },
  decisionTitle: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.fg },
  sentence: { fontSize: 14, lineHeight: 20, color: colors.fg },
  meta: { fontSize: 12, color: colors.muted },
  link: { fontSize: 13, fontWeight: '600', color: colors.water },
  alert: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    backgroundColor: colors.warnSoft,
    borderRadius: 12,
    padding: 12,
  },
  alertCrit: { backgroundColor: colors.critSoft },
  alertText: { flex: 1, fontSize: 14, color: colors.warn, fontWeight: '500' },
  button: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.leaf,
    borderRadius: 14,
    paddingVertical: 15,
    marginTop: 4,
  },
  buttonText: { color: colors.surface, fontSize: 16, fontWeight: '700' },
});
