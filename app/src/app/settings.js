import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Card, Header, Label, Row, Screen } from '../components/ui';
import { DEFAULT_ADDRESS, usePot } from '../data/pot';
import { RULES } from '../data/rules';
import { colors } from '../theme';
import { confirmAction, notify } from '../utils/dialog';
import { formatLux, formatLuxHours, formatTime, formatValue, formatWhen } from '../utils/format';

// Settings (gear icon on Home): the connection (home / away / offline), the Raspberry Pi, the live sensors
// and the pot's settings.
export default function SettingsScreen() {
  const { pot, via, setAddress, findAgain, changeWifi, forget, data, mode, lastOk, error, refresh, refreshing, searching } =
    usePot();
  const [manualOpen, setManualOpen] = useState(false);
  const [text, setText] = useState('');

  const s = mode === 'example' || mode === 'setup' ? null : data?.status; // example data says nothing about a real pot
  const pi = s?.pi;
  const live = s?.live;
  const rules = s?.rules || RULES;
  const onOff = (on) => (on ? 'Connected' : 'Not connected yet');

  const state =
    mode === 'live'
      ? via === 'away'
        ? ['leaf', 'Live · away from home (Tailscale)']
        : ['leaf', 'Live · at home (same Wi-Fi)']
      : mode === 'offline'
        ? ['warn', `Offline · last data ${lastOk ? formatWhen(lastOk) : '--'}`]
        : mode === 'example'
          ? ['muted', 'No pot yet · example data']
          : ['muted', 'Looking for the pot…'];
  const busy = refreshing || searching != null;

  return (
    <Screen>
      <Pressable onPress={() => router.back()} style={styles.back} hitSlop={8} accessibilityRole="button">
        <Ionicons name="chevron-back" size={20} color={colors.leaf} />
        <Text style={styles.backText}>Back</Text>
      </Pressable>
      <Header title="Settings" subtitle="Connection and the pot" />

      <Label>Connection</Label>
      <Card style={styles.list}>
        <View style={[styles.row, styles.status]}>
          <Ionicons name="ellipse" size={10} color={colors[state[0]]} />
          <Text style={styles.body}>{state[1]}</Text>
        </View>
        <Row label="Pot" value={pot?.name || '--'} />
        <Row label="Pot ID" value={pot?.id || '--'} />
        <Row label="Pairing code" value={pot?.key ? 'Saved on this phone' : 'Not set'} valueColor={pot?.key ? colors.fg : colors.warn} />
        <Row label="At home" value={pot?.home || '--'} />
        <Row label="Away (Tailscale)" value={pot?.away || 'Not set up'} valueColor={pot?.away ? colors.fg : colors.warn} />
        <Row label="Updated" value={lastOk ? formatTime(lastOk) : '--'} />
      </Card>
      {searching != null ? (
        <Text style={styles.hint}>Searching the Wi-Fi for the pot… {Math.round(searching * 100)} %</Text>
      ) : null}
      {error && mode !== 'live' ? <Text style={styles.error}>{error}</Text> : null}
      <Button
        variant="outline"
        label={busy ? 'Looking…' : 'Find my pot again'}
        icon={<Ionicons name="search" size={18} color={colors.leaf} />}
        onPress={findAgain}
        disabled={busy}
      />
      <Text style={styles.hint}>
        At home the app talks to the pot on the Wi-Fi. Away from home it goes through Tailscale: keep the Tailscale app
        on, on this phone, signed in with the same account as the pot. If the pot gets a new address at home, the app
        finds it again by its ID.
      </Text>

      {pot?.key && mode === 'live' && via === 'home' ? (
        <Button
          variant="outline"
          label="Change the pot's Wi-Fi"
          icon={<Ionicons name="wifi" size={18} color={colors.leaf} />}
          onPress={() =>
            confirmAction(
              "Change the pot's Wi-Fi",
              'The pot leaves this Wi-Fi and opens its own setup Wi-Fi. You then join it with this phone and choose the new Wi-Fi. The pot is offline until then.',
              'Change',
              async () => {
                try {
                  await changeWifi();
                  router.push('/setup');
                } catch (e) {
                  notify("Change the pot's Wi-Fi", e.message);
                }
              }
            )
          }
        />
      ) : null}

      <Pressable onPress={() => setManualOpen(!manualOpen)} hitSlop={8} accessibilityRole="button">
        <Text style={styles.link}>{manualOpen ? 'Hide' : 'Enter the address yourself'}</Text>
      </Pressable>
      {manualOpen && (
        <Card style={styles.gap}>
          <Label>Pot address</Label>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={DEFAULT_ADDRESS}
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={styles.input}
            onSubmitEditing={() => setAddress(text)}
          />
          <Button
            label={busy ? 'Connecting…' : 'Connect'}
            icon={<Ionicons name="link-outline" size={18} color={colors.surface} />}
            onPress={() => setAddress(text)}
            disabled={busy || !text.trim()}
          />
          <Text style={styles.hint}>The Raspberry Pi&apos;s address and port 8000, for example {DEFAULT_ADDRESS}.</Text>
        </Card>
      )}

      {s && (
        <>
          <Label>Raspberry Pi</Label>
          <Card style={styles.list}>
            <Row
              first
              label="CPU temperature"
              value={formatValue(pi?.cpu_c, ' °C')}
              valueColor={pi?.cpu_c >= 75 ? colors.crit : pi?.cpu_c >= 65 ? colors.warn : colors.fg}
            />
            <Row
              label="Model"
              value={`${pi?.model || '--'} · ${pi?.model_loaded ? 'loaded' : pi?.model_loaded === false ? 'not loaded' : '?'}`}
            />
            <Row label="Decisions by" value={pi?.decider === 'rules' ? 'Rules (the model explains)' : pi?.decider || '--'} />
            <Row label="Name" value={pi?.hostname || '--'} />
          </Card>

          <Label>Live sensors (every 10 s)</Label>
          <Card style={styles.list}>
            {live ? (
              <>
                <Row
                  first
                  label="Read"
                  value={live.ok ? `${live.age_s} s ago` : `${formatWhen(live.t)} (logger stopped?)`}
                  valueColor={live.ok ? colors.leaf : colors.crit}
                />
                <Row label="Soil" value={`${formatValue(live.soil)} (raw ${formatValue(live.soil_raw)})`} />
                <Row label="Air" value={`${formatValue(live.temp, ' °C')} · ${formatValue(live.humidity, ' %')}`} />
                <Row label="Light now" value={formatLux(live.lux)} />
                <Row label="Light, last 24 h" value={formatLuxHours(live.lux24h)} />
                <Row
                  label="Float switch"
                  value={live.tank_low == null ? 'No reading' : live.tank_low ? 'Down: tank low' : 'Up: tank OK'}
                  valueColor={live.tank_low ? colors.crit : colors.fg}
                />
              </>
            ) : (
              <Row first label="Sensors" value="No reading yet" />
            )}
          </Card>
          <Button
            variant="outline"
            label={refreshing ? 'Reading…' : 'Read again'}
            icon={<Ionicons name="refresh" size={18} color={colors.leaf} />}
            onPress={() => refresh()}
            disabled={busy}
          />

          <Label>Settings on the pot</Label>
          <Card style={styles.list}>
            <Row first label="Pump" value={onOff(s.pump.enabled)} valueColor={s.pump.enabled ? colors.leaf : colors.warn} />
            <Row label="Grow light" value={onOff(s.light.enabled)} valueColor={s.light.enabled ? colors.leaf : colors.warn} />
            <Row label="Dose" value={`${s.pump.dose_ml} mL (${s.pump.seconds} s)`} />
            <Row label="Waters at" value={`soil ${rules.water_at} or below`} />
            <Row label="Between waterings" value={`at least ${s.pump.wait_hours} h, max ${s.pump.max_per_day} a day`} />
            <Row label="Tank low" value="no watering" />
            <Row
              label="Light target"
              value={`${formatLuxHours(rules.light_target)}, ${rules.light_hours[0]}:00–${rules.light_hours[1]}:00`}
            />
          </Card>
          <Text style={styles.hint}>These settings are changed on the Pi, in nabta_controller.py.</Text>
        </>
      )}

      {pot ? (
        <Pressable
          onPress={() =>
            confirmAction(
              'Forget this pot',
              'This phone forgets the pot and its pairing code. To use it again, scan the QR code on the pot.',
              'Forget',
              () => {
                forget();
                router.replace('/setup');
              }
            )
          }
          hitSlop={8}
          accessibilityRole="button"
        >
          <Text style={styles.danger}>Forget this pot</Text>
        </Pressable>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 10 },
  list: { paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  status: { paddingVertical: 10 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start' },
  backText: { fontSize: 16, color: colors.leaf, fontWeight: '600' },
  body: { fontSize: 15, color: colors.fg, flexShrink: 1 },
  hint: { fontSize: 13, color: colors.muted },
  link: { fontSize: 14, color: colors.water, fontWeight: '600' },
  error: { fontSize: 13, color: colors.crit },
  danger: { fontSize: 14, color: colors.crit, fontWeight: '600', textAlign: 'center', paddingVertical: 8 },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.fg,
    backgroundColor: colors.bg,
  },
});
