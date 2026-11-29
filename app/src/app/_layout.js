import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { PotProvider } from '../data/pot';

export default function RootLayout() {
  return (
    <PotProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="setup" options={{ gestureEnabled: false }} />
      </Stack>
    </PotProvider>
  );
}
