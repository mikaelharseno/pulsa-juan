import { Ionicons } from '@expo/vector-icons';
import { formatRp } from 'pulsa-juan-common';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useAgentConfig } from '../api/hooks';
import { PayMethod } from '../api/types';
import { colors, font } from '../theme';
import { Button, Card, ErrorView, Loading, SectionBand } from './ui';

const BANK_STYLE: Record<string, { fg: string }> = {
  BCA: { fg: '#0060AF' },
  BRI: { fg: '#00529C' },
  MANDIRI: { fg: '#003D79' },
};
// a bank this version does not know yet still shows (never crashes the screen)
const DEFAULT_STYLE = { fg: colors.ink };

/**
 * "Pilih Pembayaran" body: the deposit amount, one row per bank account, the QRIS row (greyed out above the
 * QRIS max) and "Lanjut", which hands the picked method to `onSubmit`.
 */
export function PayMethodPicker({
  amount,
  initial = null,
  busy,
  error,
  onSubmit,
}: {
  amount: number;
  initial?: PayMethod | null;
  busy: boolean;
  error: string | null;
  onSubmit: (bank: PayMethod) => void;
}) {
  // App settings, reloaded each time this screen opens, because banks and QRIS can be switched off on the dashboard.
  const config = useAgentConfig({ refetchOnMount: 'always' });
  const [bank, setBank] = useState<PayMethod | null>(initial);
  // Flag for app settings not yet received from the server: there is only the empty stand-in, or nothing after a failure.
  const settingsNotLoaded = config.isPlaceholderData || !config.data;
  // Flag for a failed load with no retry running, which shows the error and the "Coba lagi" button.
  const loadFailed = config.isError && !config.isFetching;
  const accounts = config.data?.bankAccounts ?? [];
  const qris = config.data?.qris;
  // Flag for an amount above the QRIS max. A backend before 1.5.0 sends no maxAmount, so no cap is shown.
  const qrisOverMax = !!qris?.maxAmount && amount > qris.maxAmount;

  return (
      <ScrollView>
        <View style={{ backgroundColor: colors.field, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, marginBottom: 14 }}>
          <Text style={{ color: colors.muted, fontSize: font.small, marginBottom: 2 }}>Jumlah Deposit</Text>
          <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
            <Text style={{ fontSize: 20, color: colors.ink2, fontWeight: '300', marginRight: 2 }}>Rp</Text>
            <Text style={{ color: colors.ink, fontSize: 28, fontWeight: '700', letterSpacing: -0.8 }}>{formatRp(amount).replace('Rp ', '')}</Text>
          </View>
        </View>
        {settingsNotLoaded ? (
          <View style={{ minHeight: 220 }} testID={loadFailed ? 'pay-methods-error' : 'pay-methods-loading'}>
            {loadFailed ? (
              <ErrorView message="Metode pembayaran gagal dimuat. Periksa koneksi internet lalu coba lagi." onRetry={() => config.refetch()} />
            ) : (
              <Loading text="Memuat metode pembayaran..." />
            )}
          </View>
        ) : (
          <>
            <Card style={{ padding: 0, overflow: 'hidden' }}>
              <SectionBand>Bank</SectionBand>
              {accounts.length === 0 ? <Text style={{ padding: 16, color: colors.muted }}>Rekening bank belum tersedia. Hubungi CS.</Text> : null}
              {accounts.map((a, i) => {
                const st = BANK_STYLE[a.bank] ?? DEFAULT_STYLE;
                const selected = bank === a.bank;
                return (
                  <Pressable key={a.bank} onPress={() => setBank(a.bank)} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 15, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: colors.hairline, backgroundColor: selected ? colors.tealTint : colors.card }}>
                    <View style={{ width: 64, height: 30, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', marginRight: 14 }}>
                      <Text style={{ color: st.fg, fontWeight: '800', fontSize: a.bank.length > 4 ? 10 : 12, letterSpacing: 0.5, fontStyle: 'italic' }}>{a.bank}</Text>
                    </View>
                    <Text style={{ flex: 1, fontSize: font.rowLabel, color: colors.ink, fontWeight: '500' }}>Bank {a.bank === 'MANDIRI' ? 'Mandiri' : a.bank}</Text>
                    <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={20} color={selected ? colors.teal : colors.chevron} />
                  </Pressable>
                );
              })}
            </Card>
            {qris?.enabled ? (
              <Card style={{ padding: 0, overflow: 'hidden', marginTop: 12 }}>
                <SectionBand>QRIS</SectionBand>
                <Pressable
                  testID="pay-qris"
                  disabled={qrisOverMax}
                  onPress={() => setBank('QRIS')}
                  style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 15, backgroundColor: bank === 'QRIS' ? colors.tealTint : colors.card, opacity: qrisOverMax ? 0.5 : 1 }}
                >
                  <View style={{ width: 64, height: 30, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', marginRight: 14 }}>
                    <Text style={{ color: '#D7262E', fontWeight: '800', fontSize: 12, letterSpacing: 0.5 }}>QRIS</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <Text style={{ fontSize: font.rowLabel, color: colors.ink, fontWeight: '500' }}>QRIS</Text>
                      <View style={{ backgroundColor: colors.tealSoft, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 }}>
                        <Text style={{ fontSize: 10, fontWeight: '800', color: colors.tealDark, letterSpacing: 0.3 }}>GRATIS BIAYA ADMIN</Text>
                      </View>
                    </View>
                    <Text style={{ fontSize: font.tiny, color: colors.muted, marginTop: 1 }}>Bayar dari e-wallet atau m-banking</Text>
                    {qrisOverMax ? (
                      <Text style={{ fontSize: font.tiny, color: colors.danger, marginTop: 2, fontWeight: '600' }} testID="pay-qris-over-max">
                        Tidak tersedia untuk nominal di atas {formatRp(qris!.maxAmount!)}
                      </Text>
                    ) : null}
                  </View>
                  {qrisOverMax ? null : <Ionicons name={bank === 'QRIS' ? 'radio-button-on' : 'radio-button-off'} size={20} color={bank === 'QRIS' ? colors.teal : colors.chevron} />}
                </Pressable>
              </Card>
            ) : null}
            {error ? <Text style={{ color: colors.danger, marginTop: 8 }}>{error}</Text> : null}
            <View style={{ height: 16 }} />
            <Button title="Lanjut" disabled={!bank || (bank === 'QRIS' && qrisOverMax)} loading={busy} onPress={() => bank && onSubmit(bank)} />
          </>
        )}
      </ScrollView>
  );
}
