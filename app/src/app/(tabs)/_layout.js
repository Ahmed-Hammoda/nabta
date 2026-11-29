import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, Tabs } from 'expo-router';
import { usePot } from '../../data/pot';
import { colors } from '../../theme';

const TABS = [
  { name: 'index', title: 'Home', icon: 'leaf' },
  { name: 'history', title: 'History', icon: 'stats-chart' },
  { name: 'ask', title: 'Ask', icon: 'chatbubble-ellipses' },
  { name: 'log', title: 'Log', icon: 'list' },
];

export default function TabLayout() {
  const { mode } = usePot();
  if (mode === 'setup' || mode === 'wifi') return <Redirect href="/setup" />; // no pot yet, or it needs its Wi-Fi
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarActiveTintColor: colors.leaf,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line },
      }}
    >
      {TABS.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarIcon: ({ color, size }) => <Ionicons name={tab.icon} size={size} color={color} />,
          }}
        />
      ))}
    </Tabs>
  );
}
