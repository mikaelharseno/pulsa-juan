import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { formatRp, toInternationalMobile } from 'pulsa-juan-common';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';

import { useAgentConfig, useTransaction } from '../../../src/api/hooks';
import { BonCard, SellPriceCard } from '../../../src/components/bon';
import { openExternal } from '../../../src/components/home';
import { Button, Card, ErrorView, KeyValue, Loading, Screen } from '../../../src/components/ui';
import { colors, font } from '../../../src/theme';
import { fmtDate } from '../../(tabs)/transaksi';

export default function ResultScreen() {
  const { id, from } = useLocalSearchParams<{ id: string; from?: string }>();
  const router = useRouter();
  const trx = useTransaction(id, true);
  const config = useAgentConfig();
  const [showCost, setShowCost] = useState(false);

  if (trx.isLoading) return <Screen title="Status Transaksi"><Loading /></Screen>;
  if (trx.isError) return <Screen title="Status Transaksi"><ErrorView message={(trx.error as Error).message} onRetry={() => trx.refetch()} /></Screen>;
  const t = trx.data!;
  const wa = toInternationalMobile(config.data?.cs.whatsapp ?? '');
  // PENDING past 8 s or held by the backend: no spinner, the saldo is not back yet
  const awaiting = t.status === 'PENDING' && !!t.awaitingProcess;
  const csText = `Halo CS, mohon dicek transaksi #${t.trxNumber} (${t.segmentLabel}${t.phoneNumber ? `, ${t.phoneNumber}` : ''}) yang ${awaiting ? 'masih menunggu proses' : t.status === 'PENDING' ? 'masih diproses' : t.status === 'FAILED' ? 'gagal' : 'bermasalah'}.`;

  const head =
    t.status === 'SUCCESS'
      ? { icon: 'checkmark-circle' as const, color: colors.primary, title: 'Transaksi Sukses', sub: 'Saldo sudah terpotong dan pesanan berhasil diproses.' }
      : t.status === 'FAILED'
        ? { icon: 'close-circle' as const, color: colors.danger, title: 'Transaksi Gagal', sub: t.failReason ? `Alasan: ${t.failReason}. Saldo telah dikembalikan.` : 'Saldo telah dikembalikan ke akun Anda.' }
        : t.status === 'REFUNDED'
          ? { icon: 'return-down-back' as const, color: colors.muted, title: 'Transaksi Direfund', sub: `${t.refundReason ? `Alasan: ${t.refundReason}. ` : ''}Saldo ${formatRp(t.total)} telah dikembalikan.` }
          : awaiting
            ? {
                icon: 'time' as const,
                color: colors.warning,
                title: 'Menunggu Proses',
                sub: 'Pesanan Anda sedang kami cek. Saldo belum dikembalikan. Silakan hubungi CS untuk menanyakan status transaksi.',
              }
            : { icon: 'time' as const, color: colors.warning, title: 'Sedang Diproses', sub: 'Pesanan sedang kami proses. Halaman ini akan diperbarui otomatis.' };

  return (
    <Screen title="Status Transaksi" back={from === 'list'}>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
        <View style={{ alignItems: 'center', paddingVertical: 20 }}>
          <View style={{ width: 88, height: 88, borderRadius: 28, backgroundColor: t.status === 'SUCCESS' ? colors.tealSoft : t.status === 'FAILED' ? '#FEE2E2' : t.status === 'REFUNDED' ? colors.divider : '#FFF4DE', alignItems: 'center', justifyContent: 'center' }}>
            {t.status === 'PENDING' && !awaiting ? <ActivityIndicator size="large" color={colors.warning} /> : <Ionicons name={head.icon} size={56} color={head.color} />}
          </View>
          <Text style={{ fontSize: 19, fontWeight: '700', color: colors.ink, marginTop: 14, letterSpacing: -0.4 }}>{head.title}</Text>
          <Text style={{ color: colors.muted, textAlign: 'center', marginTop: 6, fontSize: font.body }}>{head.sub}</Text>
        </View>
        <Card style={{ marginBottom: 12 }}>
          <KeyValue label="No. transaksi" value={'#' + t.trxNumber} />
          <KeyValue label="Layanan" value={t.segmentLabel} />
          {t.customerName ? <KeyValue label="Nama pemilik" value={t.customerName} /> : null}
          {t.summary.map((r, i) => (
            <KeyValue key={i} label={r.label} value={r.value} />
          ))}
          {/* the agent may hand the phone over: the cost stays behind a tap */}
          {t.status === 'SUCCESS' || t.status === 'PENDING' ? <KeyValue label="Harga" value={formatRp(t.sellPrice ?? t.total)} bold /> : <KeyValue label="Dikembalikan" value={formatRp(t.total)} bold />}
          {showCost && (t.status === 'SUCCESS' || t.status === 'PENDING') ? <KeyValue label="Modal (dipotong dari saldo)" value={formatRp(t.total)} /> : null}
          {t.serialNumber ? <KeyValue label={t.steps.some((x) => x.type === 'BillInquiry') ? 'No. Referensi' : 'SN / Token'} value={t.serialNumber} bold /> : null}
          <KeyValue label="Waktu" value={fmtDate(t.createdAt)} />
          {t.status === 'SUCCESS' || t.status === 'PENDING' ? (
            <Pressable onPress={() => setShowCost(!showCost)} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 }}>
              <Ionicons name={showCost ? 'eye-off-outline' : 'eye-outline'} size={16} color={colors.tealDark} />
              <Text style={{ color: colors.tealDark, fontSize: font.small, fontWeight: '600' }}>{showCost ? 'Sembunyikan detail' : 'Lihat detail'}</Text>
            </Pressable>
          ) : null}
        </Card>
        {t.status === 'SUCCESS' || t.status === 'PENDING' ? (
          <>
            <SellPriceCard t={t} />
            <BonCard t={t} />
          </>
        ) : null}
        <View style={{ flex: 1 }} />
        {t.status !== 'SUCCESS' ? (
          <Button
            title={t.status === 'PENDING' ? `Hubungi CS (#${t.trxNumber})` : 'Hubungi Customer Service'}
            variant={t.status === 'PENDING' ? 'primary' : 'outline'}
            style={{ marginBottom: 10 }}
            disabled={!wa}
            onPress={() => openExternal(`https://wa.me/${wa}?text=${encodeURIComponent(csText)}`)}
          />
        ) : null}
        <Button title="Kembali ke Beranda" onPress={() => router.replace('/(tabs)')} />
        <View style={{ height: 16 }} />
      </ScrollView>
    </Screen>
  );
}
