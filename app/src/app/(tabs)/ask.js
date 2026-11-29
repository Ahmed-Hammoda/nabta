import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Header } from '../../components/ui';
import { exampleAnswer, SUGGESTED_QUESTIONS } from '../../data/mock';
import { usePot } from '../../data/pot';
import { sourceLabel } from '../../data/rules';
import { colors } from '../../theme';

const WELCOME = {
  id: 'welcome',
  from: 'bot',
  text: "Hi! Ask me about your mint. I answer only from the pot's sensor data and its last decision. On the pot an answer can take up to 2 minutes.",
  facts: [],
};
const MAX_CHARS = 200; // the pot reads at most 200 characters (pi/nabta_api.py)
const POLL_MS = 3000;
const GIVE_UP_MS = 4 * 60 * 1000;
const sleep = (msec) => new Promise((resolve) => setTimeout(resolve, msec));

export default function AskScreen() {
  const insets = useSafeAreaInsets();
  const { q, decision } = useLocalSearchParams(); // set when opened from Home or the Decision log
  const { data, mode, request } = usePot();
  const [messages, setMessages] = useState([WELCOME]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(null); // { started, ahead }
  const [now, setNow] = useState(Date.now());
  const scrollRef = useRef(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!thinking) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [thinking]);

  const addBot = (answer) =>
    setMessages((m) => [...m, { id: `b${Date.now()}`, from: 'bot', rating: null, facts: [], ...answer }]);

  // Ask the pot: it gives a ticket at once, then we ask for the answer every few seconds.
  const askPot = async (question, decisionT) => {
    let job = await request('/api/chat', { method: 'POST', body: { question, decision_t: decisionT || null } });
    const started = Date.now();
    while (job.status !== 'done') {
      if (Date.now() - started > GIVE_UP_MS) throw new Error('The pot is taking too long. Try again later.');
      if (mounted.current) setThinking((t) => (t ? { ...t, ahead: job.ahead || 0 } : t));
      await sleep(POLL_MS);
      job = await request(`/api/chat/${job.id}`);
    }
    return job;
  };

  const send = async (text, decisionT) => {
    const question = text.trim();
    if (!question || thinking) return;
    setInput('');
    setMessages((m) => [...m, { id: `u${Date.now()}`, from: 'me', text: question }]);
    if (mode === 'example') {
      const a = exampleAnswer(question, decisionT, data);
      addBot({ text: a.answer, source: a.source, facts: a.facts, seconds: 0, question });
      return;
    }
    if (mode !== 'live') {
      addBot({
        text: "I can't reach the pot right now. At home, check the Wi-Fi; away from home, check that Tailscale is on.",
        source: 'app',
        question,
      });
      return;
    }
    setThinking({ started: Date.now(), ahead: 0 });
    try {
      const job = await askPot(question, decisionT);
      if (mounted.current) addBot({ text: job.answer, source: job.source, facts: job.facts, seconds: job.seconds, question });
    } catch (e) {
      if (mounted.current) addBot({ text: e.message, source: 'app', question });
    } finally {
      if (mounted.current) setThinking(null);
    }
  };

  useEffect(() => {
    if (q && data) {
      send(String(q), decision ? String(decision) : undefined);
      router.setParams({ q: undefined, decision: undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, decision, data]);

  const rate = (msg, value) => {
    const rating = msg.rating === value ? null : value;
    setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, rating } : x)));
    if (mode === 'live') {
      // saved on the pot (logs/chat_ratings.jsonl): useful to improve the model later
      request('/api/rate', {
        method: 'POST',
        body: { question: msg.question, answer: msg.text, source: msg.source, rating },
      }).catch(() => {});
    }
  };

  const waited = thinking ? Math.round((now - thinking.started) / 1000) : 0;

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      <View style={[styles.top, { paddingTop: insets.top + 12 }]}>
        <Header title="Ask Nabta" subtitle="Answers from your pot's data" />
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={styles.messages}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
        keyboardShouldPersistTaps="handled"
      >
        {messages.map((m) =>
          m.from === 'me' ? (
            <View key={m.id} style={[styles.bubble, styles.me]}>
              <Text style={styles.meText}>{m.text}</Text>
            </View>
          ) : (
            <BotMessage key={m.id} message={m} onRate={rate} />
          )
        )}
        {thinking && (
          <View style={[styles.bubble, styles.bot]}>
            <Text style={styles.botText}>Nabta is thinking… {waited} s</Text>
            <Text style={styles.meta}>
              {thinking.ahead > 0
                ? `${thinking.ahead} question${thinking.ahead > 1 ? 's' : ''} before yours`
                : 'The model runs on the pot: answers take up to 2 minutes.'}
            </Text>
          </View>
        )}
      </ScrollView>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.suggestions}
        contentContainerStyle={styles.suggestionsRow}
        keyboardShouldPersistTaps="handled"
      >
        {SUGGESTED_QUESTIONS.map((s) => (
          <Pressable key={s} onPress={() => send(s)} style={[styles.suggestion, thinking && { opacity: 0.5 }]}>
            <Text style={styles.suggestionText}>{s}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {input.length > 0 && (
        <Text style={[styles.counter, input.length >= MAX_CHARS && { color: colors.warn }]}>
          {input.length}/{MAX_CHARS}
        </Text>
      )}
      <View style={styles.inputRow}>
        <TextInput
          value={input}
          onChangeText={setInput}
          maxLength={MAX_CHARS}
          placeholder="Ask about your plant…"
          placeholderTextColor={colors.muted}
          style={styles.input}
          returnKeyType="send"
          onSubmitEditing={() => send(input)}
        />
        <Pressable
          onPress={() => send(input)}
          disabled={!input.trim() || !!thinking}
          style={[styles.send, (!input.trim() || thinking) && { opacity: 0.4 }]}
          accessibilityRole="button"
          accessibilityLabel="Send"
        >
          <Ionicons name="send" size={18} color={colors.surface} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function BotMessage({ message, onRate }) {
  const [showFacts, setShowFacts] = useState(false);
  const isWelcome = message.id === 'welcome';
  const facts = message.facts || [];

  return (
    <View style={[styles.bubble, styles.bot]}>
      <Text style={styles.botText}>{message.text}</Text>
      {!isWelcome && (
        <>
          {showFacts && (
            <View style={styles.facts}>
              {facts.map((f) => (
                <Text key={f} style={styles.fact}>
                  {f}
                </Text>
              ))}
            </View>
          )}
          <View style={styles.botFooter}>
            {facts.length > 0 && (
              <Pressable onPress={() => setShowFacts(!showFacts)} hitSlop={8}>
                <Text style={styles.link}>{showFacts ? 'Hide facts' : 'Facts used'}</Text>
              </Pressable>
            )}
            <View style={styles.flex} />
            <Pressable onPress={() => onRate(message, 'up')} hitSlop={8} accessibilityLabel="Helpful answer">
              <Ionicons
                name={message.rating === 'up' ? 'thumbs-up' : 'thumbs-up-outline'}
                size={17}
                color={message.rating === 'up' ? colors.leaf : colors.muted}
              />
            </Pressable>
            <Pressable onPress={() => onRate(message, 'down')} hitSlop={8} accessibilityLabel="Wrong answer">
              <Ionicons
                name={message.rating === 'down' ? 'thumbs-down' : 'thumbs-down-outline'}
                size={17}
                color={message.rating === 'down' ? colors.crit : colors.muted}
              />
            </Pressable>
          </View>
          <Text style={styles.meta}>
            {sourceLabel(message.source, 'Answered')}
            {typeof message.seconds === 'number' && message.seconds > 0 ? ` · ${message.seconds} s` : ''}
          </Text>
        </>
      )}
    </View>
  );
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  top: { paddingHorizontal: 16, paddingBottom: 8 },
  messages: { paddingHorizontal: 16, paddingVertical: 8, gap: 10 },
  bubble: { maxWidth: '85%', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  me: { alignSelf: 'flex-end', backgroundColor: colors.water, borderBottomRightRadius: 4 },
  meText: { color: colors.surface, fontSize: 15 },
  bot: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderBottomLeftRadius: 4,
  },
  botText: { color: colors.fg, fontSize: 15, lineHeight: 21 },
  botFooter: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  link: { color: colors.water, fontSize: 13, fontWeight: '600' },
  facts: { backgroundColor: colors.bg, borderRadius: 8, padding: 8, gap: 2 },
  fact: { fontFamily: mono, fontSize: 12, color: colors.muted },
  meta: { fontSize: 11, color: colors.muted },
  suggestions: { flexGrow: 0 },
  suggestionsRow: { paddingHorizontal: 16, paddingVertical: 6, gap: 8 },
  suggestion: {
    borderRadius: 99,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  suggestionText: { fontSize: 13, color: colors.fg },
  counter: { alignSelf: 'flex-end', paddingHorizontal: 22, fontSize: 11, color: colors.muted },
  inputRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 6, paddingBottom: 12 },
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 99,
    paddingHorizontal: 16,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.fg,
  },
  send: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
