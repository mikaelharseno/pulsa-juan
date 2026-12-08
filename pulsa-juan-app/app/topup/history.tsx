import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { formatRp } from 'pulsa-juan-common';
import React, { useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTopUpHistory } from '../../src/api/hooks';
import { DateField } from '../../src/components/DateField';
import { Button, Empty, ErrorView, Loading, Screen, StatusPill } from '../../src/components/ui';
import { colors, font, size } from '../../src/theme';
import { fmtDate } from '../(tabs)/transaksi';

/** Type alias for the Dari/Sampai filter of Riwayat Top Up: WIB days as YYYY-MM-DD, empty when not set. */
type DayRange = { from?: string; to?: string };

export default function TopUpHistoryScreen() {
  const [range, setRange] = useState<DayRange>({});
  const [draft, setDraft] = useState<DayRange>({});
  const [open, setOpen] = useState(false);
  const q = useTopUpHistory(range.from || undefined, range.to || undefined);
  const rows = q.data?.pages.flat() ?? [];
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const filtered = !!(range.from || range.to);
  const apply = (r: DayRange) => {
    setRange(r);
    setOpen(false);
  };
  return (
    <Screen
      title="Riwayat Top Up"
      padded={false}
      right={
        <Pressable onPress={() => { setDraft(range); setOpen(true); }} hitSlop={10} accessibilityLabel="Filter tanggal" testID="topup-filter">
          <Ionicons name="options-outline" size={22} color={colors.ink} />
          {filtered ? <View style={{ position: 'absolute', top: -2, right: -4, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent }} /> : null}
        </Pressable>
      }
    >
      {filtered && (
        <Pressable onPress={() => apply({})} style={{ marginHorizontal: size.gutter, marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ fontSize: font.small, color: colors.muted }}>{range.from ? fmtDay(range.from) : 'Awal'} – {range.to ? fmtDay(range.to) : 'Hari ini'}</Text>
          <Ionicons name="close-circle" size={16} color={colors.muted} />
        </Pressable>
      )}
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorView message={(q.error as Error).message} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <Empty text={filtered ? 'Tidak ada top up di tanggal ini' : 'Belum ada top up'} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(t) => t.id}
          onEndReachedThreshold={0.4}
          onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()}
          ListFooterComponent={q.isFetchingNextPage ? <Loading /> : <View style={{ height: 16 }} />}
          renderItem={({ item }) => (
            <Pressable onPress={() => router.push(item.bank ? `/topup/${item.id}/pay` : `/topup/${item.id}/bank`)} style={{ backgroundColor: colors.card, marginHorizontal: size.gutter, marginTop: 10, padding: 14, borderRadius: size.cardRadius, borderWidth: 1, borderColor: colors.divider }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: font.rowLabel, fontWeight: '600', color: colors.text }}>#{item.orderNumber} · {item.bank ?? 'Bank belum dipilih'}</Text>
                <Text style={{ fontSize: font.rowLabel, fontWeight: '700', color: colors.text }}>{formatRp(item.totalTransfer)}</Text>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                <Text style={{ fontSize: font.rowSub, color: colors.muted }}>{fmtDate(item.createdAt)}{item.isCredit ? ' · kredit' : ''}</Text>
                <StatusPill status={item.status} />
              </View>
            </Pressable>
          )}
        />
      )}
      <Modal visible={open} animationType="slide" transparent statusBarTranslucent navigationBarTranslucent onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.4)' }} onPress={() => setOpen(false)} />
        <View style={[styles.sheet, { paddingBottom: 20 + insets.bottom }]}>
          <View style={styles.grabber} />
          <Text style={styles.sheetTitle}>Filter tanggal</Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <DateField label="Dari" value={draft.from ?? ''} onChange={(v) => setDraft({ ...draft, from: v })} style={{ flex: 1 }} testID="topup-filter-from" />
            <DateField label="Sampai" value={draft.to ?? ''} onChange={(v) => setDraft({ ...draft, to: v })} style={{ flex: 1 }} testID="topup-filter-to" />
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Reset" variant="outline" style={{ flex: 1 }} onPress={() => apply({})} />
            <Button title="Terapkan" variant="ink" style={{ flex: 1 }} onPress={() => apply(draft)} />
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

/** Short date (8 Des 2026) for a YYYY-MM-DD day picked in the filter. */
function fmtDay(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

const styles = StyleSheet.create({
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 20, paddingTop: 10 },
  grabber: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: 12 },
  sheetTitle: { fontSize: font.title, fontWeight: '600', color: colors.ink, marginBottom: 12 },
});
