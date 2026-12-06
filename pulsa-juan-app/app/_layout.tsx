import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { View } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAuth } from '../src/auth/useAuth';
import { UpdateGate } from '../src/update/UpdateGate';
import { colors } from '../src/theme';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 15_000 } },
});

export default function RootLayout() {
  const hydrated = useAuth((s) => s.hydrated);
  const token = useAuth((s) => s.token);
  const hydrate = useAuth((s) => s.hydrate);
  useEffect(() => {
    hydrate();
  }, [hydrate]);

  if (!hydrated) return <View style={{ flex: 1, backgroundColor: colors.primary }} />;
  const signedIn = !!token;
  return (
    <SafeAreaProvider>
      <KeyboardProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="auto" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
          <Stack.Protected guard={signedIn}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="topup" />
            <Stack.Screen name="segment" />
            <Stack.Screen name="transaction" />
            <Stack.Screen name="mitra" />
            <Stack.Screen name="komisi" />
            <Stack.Screen name="saldo" />
            <Stack.Screen name="pin" />
            <Stack.Screen name="pengajak" />
            <Stack.Screen name="verifikasi" />
          </Stack.Protected>
          <Stack.Protected guard={!signedIn}>
            <Stack.Screen name="(auth)" />
          </Stack.Protected>
        </Stack>
        <UpdateGate />
      </QueryClientProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
