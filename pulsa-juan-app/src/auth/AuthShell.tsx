import { LinearGradient } from 'expo-linear-gradient';
import { BRAND_GREEN } from 'pulsa-juan-common';
import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandMark } from '../components/BrandMark';
import { Card } from '../components/ui';
import { colors, font } from '../theme';

/** Handle from AuthShell's ref: scrolls so a point inside the white card (its onLayout y) is in view. */
export interface AuthShellHandle {
  scrollToCardY: (y: number) => void;
}

/**
 * Teal gradient + centred white card shared by login / register / forgot-PIN. The page scrolls the
 * focused field above the keyboard on Android and iOS alike.
 */
export const AuthShell = forwardRef<AuthShellHandle, { title: string; subtitle?: string; logo?: boolean; children: React.ReactNode }>(function AuthShell(
  { title, subtitle, logo, children },
  ref,
) {
  const scroll = useRef<ScrollView>(null);
  const cardY = useRef(0);
  useImperativeHandle(ref, () => ({
    scrollToCardY: (y) => scroll.current?.scrollTo({ y: Math.max(0, cardY.current + y - 24), animated: true }),
  }));
  return (
    <LinearGradient colors={[colors.teal, colors.tealDeep]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }}>
          <KeyboardAwareScrollView
            ref={scroll}
            bottomOffset={24}
            contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}
            keyboardShouldPersistTaps="handled"
          >
            <View style={{ alignItems: 'center', marginBottom: 22 }}>
              {logo ? (
                <View style={{ width: 64, height: 64, borderRadius: 18, backgroundColor: BRAND_GREEN, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
                  <BrandMark size={52} color={colors.white} />
                </View>
              ) : null}
              <Text style={{ color: colors.white, fontSize: logo ? 30 : 28, fontWeight: '800', letterSpacing: -0.7 }}>{title}</Text>
              {subtitle ? <Text style={{ color: 'rgba(255,255,255,0.8)', fontSize: font.body, marginTop: 4, textAlign: 'center' }}>{subtitle}</Text> : null}
            </View>
            <View onLayout={(e) => { cardY.current = e.nativeEvent.layout.y; }} style={{ width: '100%', maxWidth: 440, alignSelf: 'center' }}>
              <Card style={{ padding: 20, borderRadius: 20, borderWidth: 0, width: '100%' }}>{children}</Card>
            </View>
          </KeyboardAwareScrollView>
      </SafeAreaView>
    </LinearGradient>
  );
});

/** "atau" rule between the Google button and the phone form. */
export function OrDivider({ label = 'atau' }: { label?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginVertical: 16 }}>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
      <Text style={{ color: colors.muted, fontSize: font.small, marginHorizontal: 10 }}>{label}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
    </View>
  );
}
