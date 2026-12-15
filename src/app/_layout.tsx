import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { scanQueue } from '../lib/scanQueue';
import { SessionProvider } from '../lib/session';

export default function RootLayout() {
  // Load scans saved offline in an earlier run so their count shows straight away.
  useEffect(() => {
    scanQueue.load().catch(() => {});
  }, []);

  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerShown: false }} />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
