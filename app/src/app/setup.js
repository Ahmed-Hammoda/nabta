import Ionicons from '@expo/vector-icons/Ionicons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Card, Header, Label, Screen } from '../components/ui';
import { DEFAULT_ADDRESS, hotspotName, parsePairing, usePot } from '../data/pot';
import { colors } from '../theme';

// First setup, without a screen on the pot (see data/pot.js and pi/nabta_wifi.py):
//   1. scan the QR on the pot (its ID and pairing code), or type the code
//   2. the app looks for the pot: on this Wi-Fi, through Tailscale, or on the pot's own setup Wi-Fi
//   3. on the setup Wi-Fi: choose the home Wi-Fi and type its password; the pot joins it
//   4. the phone goes back to the home Wi-Fi and the app finds the pot there
// The same screen is used for "Change the pot's Wi-Fi" in Settings.
const JOIN_WAIT_MS = 4 * 60 * 1000;
const pretty = (code) => (code ? `${code.slice(0, 4)}-${code.slice(4)}` : '');

export default function SetupScreen() {
  const params = useLocalSearchParams(); // nabta://setup?id=...&code=... (the QR opened with the phone camera)
  const { mode, pot, error, needCode, pair, findAgain, refreshing, searching } = usePot();
  const [joining, setJoining] = useState(null); // { ssid, at } after sending the Wi-Fi
  const busy = refreshing || searching != null || mode === 'loading';

  useEffect(() => {
    if (params.code) {
      pair({ id: params.id ? String(params.id) : null, code: String(params.code) });
      router.setParams({ id: undefined, code: undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.code]);

  useEffect(() => {
    if (mode === 'live' || mode === 'example') router.replace('/');
  }, [mode]);

  // After sending the Wi-Fi: look for the pot every 10 s for 4 min.
  useEffect(() => {
    if (!joining) return undefined;
    const timer = setInterval(() => {
      if (Date.now() - joining.at < JOIN_WAIT_MS) findAgain();
    }, 10000);
    return () => clearInterval(timer);
  }, [joining, findAgain]);

  const hasCode = !!pot?.key && !needCode;
  let step;
  if (!hasCode) step = <CodeStep />;
  else if (mode === 'wifi') step = <WifiStep onSent={(ssid) => setJoining({ ssid, at: Date.now() })} />;
  else if (joining) step = <JoiningStep joining={joining} busy={busy} onRestart={() => setJoining(null)} />;
  else step = <FindStep busy={busy} />;

  return (
    <Screen>
      {pot?.key && router.canGoBack() ? (
        <Pressable onPress={() => router.back()} style={styles.back} hitSlop={8} accessibilityRole="button">
          <Ionicons name="chevron-back" size={20} color={colors.leaf} />
          <Text style={styles.backText}>Back</Text>
        </Pressable>
      ) : null}
      <Header title="Welcome to Nabta" subtitle="Setup, without a screen on the pot" showMode={false} />
      {step}
      {error && !busy && mode !== 'wifi' && !needCode ? <Text style={styles.error}>{error}</Text> : null}
    </Screen>
  );
}

// 1. The pairing code: QR or typed.
function CodeStep() {
  const { pair, needCode, refreshing, skipSetup, pot } = usePot();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [text, setText] = useState('');
  const done = useRef(false);

  const startScan = async () => {
    const p = permission?.granted ? permission : await requestPermission();
    if (p?.granted) {
      done.current = false;
      setScanning(true);
    }
  };
  const onScanned = ({ data }) => {
    const p = parsePairing(data);
    if (!p || done.current) return;
    done.current = true;
    setScanning(false);
    pair(p);
  };

  return (
    <>
      <Card style={styles.gap}>
        <View style={styles.row}>
          <Ionicons name="qr-code-outline" size={22} color={colors.leaf} />
          <Text style={styles.title}>Scan the QR code on your pot</Text>
        </View>
        <Text style={styles.body}>
          It is on the sticker on the pot. It holds the pot&apos;s ID and its pairing code: only phones with this code
          can see and control your pot.
        </Text>
        {needCode ? <Text style={styles.error}>This code is not right for this pot. Check the sticker.</Text> : null}
        {scanning ? (
          <View style={styles.camera}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={onScanned}
            />
          </View>
        ) : null}
        <Button
          variant={scanning ? 'outline' : 'solid'}
          label={scanning ? 'Cancel' : refreshing ? 'Looking for the pot…' : 'Scan the QR code'}
          icon={<Ionicons name={scanning ? 'close' : 'camera-outline'} size={18} color={scanning ? colors.leaf : colors.surface} />}
          onPress={scanning ? () => setScanning(false) : startScan}
          disabled={refreshing}
        />
        {permission && !permission.granted && !permission.canAskAgain ? (
          <Text style={styles.hint}>The camera is blocked for Nabta in the phone settings: type the code below.</Text>
        ) : null}
      </Card>

      <Label>Or type the code</Label>
      <Card style={styles.gap}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="ABCD-2345"
          placeholderTextColor={colors.muted}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={9}
          style={[styles.input, styles.codeInput]}
          onSubmitEditing={() => pair({ id: null, code: text })}
        />
        <Button
          label="Continue"
          icon={<Ionicons name="arrow-forward" size={18} color={colors.surface} />}
          onPress={() => pair({ id: null, code: text })}
          disabled={refreshing || text.replace(/[^A-Za-z0-9]/g, '').length < 8}
        />
      </Card>

      {!pot && (
        <Pressable onPress={skipSetup} hitSlop={8} accessibilityRole="button">
          <Text style={styles.muted}>Use example data for now</Text>
        </Pressable>
      )}
    </>
  );
}

// 2. Looking for the pot; not found: connect to its setup Wi-Fi.
function FindStep({ busy }) {
  const { pot, findAgain, searching, setAddress } = usePot();
  const [manualOpen, setManualOpen] = useState(false);
  const [text, setText] = useState('');

  if (busy) {
    return (
      <Card style={styles.gap}>
        <View style={styles.row}>
          <Ionicons name="search" size={22} color={colors.leaf} />
          <Text style={styles.title}>Looking for your pot…</Text>
        </View>
        <Text style={styles.body}>
          {searching != null ? `Searching this Wi-Fi… ${Math.round(searching * 100)} %` : 'Asking the pot at its addresses…'}
        </Text>
      </Card>
    );
  }
  return (
    <>
      <Card style={styles.gap}>
        <View style={styles.row}>
          <Ionicons name="wifi" size={22} color={colors.water} />
          <Text style={styles.title}>Connect to the pot&apos;s own Wi-Fi</Text>
        </View>
        <Text style={styles.body}>
          A new pot, or a pot that can&apos;t find its Wi-Fi, opens its own Wi-Fi about 2 minutes after it is plugged in.
        </Text>
        <Step n={1} text="Turn off mobile data for the setup." />
        <Step
          n={2}
          text={`In your phone's Wi-Fi settings, join ${hotspotName(pot?.id)}. Password: ${pretty(pot?.key).replace('-', '')}. If the phone says "No internet", choose to stay connected.`}
        />
        <Step n={3} text='Come back here and tap "I am connected".' />
        <Button
          label="I am connected"
          icon={<Ionicons name="checkmark" size={18} color={colors.surface} />}
          onPress={findAgain}
        />
      </Card>
      <Text style={styles.hint}>
        Is the pot already on your home Wi-Fi? Stay on the home Wi-Fi and tap the button: the app also searches it.
      </Text>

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
            label="Connect"
            icon={<Ionicons name="link-outline" size={18} color={colors.surface} />}
            onPress={() => setAddress(text)}
            disabled={!text.trim()}
          />
        </Card>
      )}
    </>
  );
}

// 3. On the pot's setup Wi-Fi: choose the home Wi-Fi.
function WifiStep({ onSent }) {
  const { wifiNetworks, sendWifi } = usePot();
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [ssid, setSsid] = useState('');
  const [other, setOther] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setInfo(await wifiNetworks());
    } catch (e) {
      setLoadError(e.message);
    }
  }, [wifiNetworks]);
  useEffect(() => {
    load();
  }, [load]);

  const name = (other.trim() || ssid).trim();
  const last = info?.state?.last;
  const send = async () => {
    setSending(true);
    setSendError(null);
    try {
      await sendWifi(name, password);
      onSent(name);
    } catch (e) {
      setSendError(e.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Card style={styles.gap}>
        <View style={styles.row}>
          <Ionicons name="checkmark-circle" size={22} color={colors.leaf} />
          <Text style={styles.title}>Connected to the pot</Text>
        </View>
        <Text style={styles.body}>Now choose the Wi-Fi the pot should use at home.</Text>
        {last && last.ok === false ? <Text style={styles.error}>{last.error}</Text> : null}
      </Card>

      <Label>Networks the pot can see</Label>
      <Card style={styles.list}>
        {!info && !loadError ? <Text style={styles.listInfo}>Loading…</Text> : null}
        {loadError ? <Text style={[styles.listInfo, { color: colors.crit }]}>{loadError}</Text> : null}
        {info && info.networks.length === 0 ? <Text style={styles.listInfo}>No network seen. Type its name below.</Text> : null}
        {(info?.networks || []).slice(0, 12).map((n, i) => {
          const on = n.ssid === ssid && !other.trim();
          return (
            <Pressable
              key={n.ssid}
              onPress={() => {
                setSsid(n.ssid);
                setOther('');
              }}
              style={[styles.net, i > 0 && styles.netLine]}
              accessibilityRole="button"
            >
              <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.leaf : colors.muted} />
              <Text style={[styles.netName, on && { color: colors.leaf, fontWeight: '700' }]} numberOfLines={1}>
                {n.ssid}
              </Text>
              {n.secure ? <Ionicons name="lock-closed" size={14} color={colors.muted} /> : null}
              <Text style={styles.netSignal}>{n.signal} %</Text>
            </Pressable>
          );
        })}
      </Card>
      <Pressable onPress={load} hitSlop={8} accessibilityRole="button">
        <Text style={styles.link}>Load the list again</Text>
      </Pressable>

      <Card style={styles.gap}>
        <Label>Not in the list? Its name</Label>
        <TextInput
          value={other}
          onChangeText={setOther}
          placeholder="Wi-Fi name"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
        />
        <Label>Password of {name || 'the Wi-Fi'}</Label>
        <View style={styles.row}>
          <TextInput
            value={password}
            onChangeText={setPassword}
            placeholder="Wi-Fi password"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!show}
            style={[styles.input, styles.flex]}
          />
          <Pressable onPress={() => setShow(!show)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Show the password">
            <Ionicons name={show ? 'eye-off-outline' : 'eye-outline'} size={22} color={colors.muted} />
          </Pressable>
        </View>
        {sendError ? <Text style={styles.error}>{sendError}</Text> : null}
        <Button
          label={sending ? 'Sending…' : 'Connect the pot'}
          icon={<Ionicons name="wifi" size={18} color={colors.surface} />}
          onPress={send}
          disabled={sending || !name}
        />
        <Text style={styles.hint}>The password goes only to the pot, over its own protected Wi-Fi.</Text>
      </Card>
    </>
  );
}

// 4. The pot is joining the home Wi-Fi: the phone goes back to it and the app finds the pot.
function JoiningStep({ joining, busy, onRestart }) {
  const { pot, findAgain } = usePot();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const late = now - joining.at > JOIN_WAIT_MS;

  return (
    <Card style={styles.gap}>
      <View style={styles.row}>
        <Ionicons name={late ? 'alert-circle-outline' : 'sync'} size={22} color={late ? colors.warn : colors.leaf} />
        <Text style={styles.title}>{late ? 'The pot is not found yet' : `The pot is joining ${joining.ssid}`}</Text>
      </View>
      {late ? (
        <>
          <Text style={styles.body}>
            If {hotspotName(pot?.id)} shows again in your Wi-Fi list, the password was wrong: join it again and tap
            &quot;I am connected&quot;.
          </Text>
          <Button
            label="I am connected"
            icon={<Ionicons name="checkmark" size={18} color={colors.surface} />}
            onPress={() => {
              onRestart();
              findAgain();
            }}
          />
        </>
      ) : (
        <>
          <Step n={1} text={`Connect your phone back to ${joining.ssid} and turn mobile data on again.`} />
          <Step n={2} text="The app finds the pot by itself. It takes about 1 minute." />
          <Text style={styles.hint}>{busy ? 'Looking for the pot…' : `Next try in a few seconds (${Math.round((now - joining.at) / 1000)} s)`}</Text>
        </>
      )}
      <Button
        variant="outline"
        label="Search now"
        icon={<Ionicons name="search" size={18} color={colors.leaf} />}
        onPress={findAgain}
        disabled={busy}
      />
    </Card>
  );
}

function Step({ n, text }) {
  return (
    <View style={styles.step}>
      <Text style={styles.stepNumber}>{n}</Text>
      <Text style={[styles.body, styles.flex]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 10 },
  list: { paddingVertical: 4 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start' },
  backText: { fontSize: 16, color: colors.leaf, fontWeight: '600' },
  title: { fontSize: 17, fontWeight: '700', color: colors.fg, flexShrink: 1 },
  body: { fontSize: 15, color: colors.fg, lineHeight: 21 },
  hint: { fontSize: 13, color: colors.muted },
  muted: { fontSize: 14, color: colors.muted, textDecorationLine: 'underline' },
  link: { fontSize: 14, color: colors.water, fontWeight: '600' },
  error: { fontSize: 13, color: colors.crit },
  camera: { height: 260, borderRadius: 12, overflow: 'hidden', backgroundColor: colors.fg },
  step: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  stepNumber: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.leafSoft,
    color: colors.leaf,
    fontWeight: '700',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 22,
    overflow: 'hidden',
  },
  listInfo: { fontSize: 14, color: colors.muted, paddingVertical: 10 },
  net: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11 },
  netLine: { borderTopWidth: 1, borderTopColor: colors.line },
  netName: { flex: 1, fontSize: 15, color: colors.fg },
  netSignal: { fontSize: 12, color: colors.muted, minWidth: 36, textAlign: 'right' },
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
  codeInput: { fontSize: 20, letterSpacing: 3, textAlign: 'center', fontWeight: '700' },
});
