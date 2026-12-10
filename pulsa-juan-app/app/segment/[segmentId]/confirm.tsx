import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { computeTotal, describeSteps, formatRp } from 'pulsa-juan-common';
import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

import { ApiError, post } from '../../../src/api/client';
import { useAgentConfig, useInvalidateMoney, useMe, useSavedSellPrices, useSellMargins, useTree } from '../../../src/api/hooks';
import { Transaction } from '../../../src/api/types';
import { PinSheet } from '../../../src/components/PinSheet';
import { Button, Card, ErrorView, Field, KeyValue, Loading, Screen, SectionTitle } from '../../../src/components/ui';
import { useFlowSession, useFlowStore } from '../../../src/flow/useFlowStore';
import { openLink } from '../../../src/openLink';
import { colors, font } from '../../../src/theme';

export default function ConfirmScreen() {
  // nameCheckId / customerName: from the "Cek nama" page on a tile with a name check (1.6.0+)
  const { segmentId, nameCheckId, customerName } = useLocalSearchParams<{ segmentId: string; nameCheckId?: string; customerName?: string }>();
  const router = useRouter();
  const tree = useTree(segmentId);
  const config = useAgentConfig();
  const me = useMe();
  const session = useFlowSession(segmentId);
  const clear = useFlowStore((s) => s.clear);
  const invalidate = useInvalidateMoney();
  const [idempotencyKey] = useState(() => Crypto.randomUUID());
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [pinOpen, setPinOpen] = useState(false);

  const [lost, setLost] = useState(false);
  // the sell price the agent charges its customer; prefilled, editable, saved for the product with the order
  const [sellText, setSellText] = useState<string | null>(null);
  const qc = useQueryClient();
  const margins = useSellMargins();
  const savedPrices = useSavedSellPrices();

  const submit = useMutation({
    mutationFn: async ({ clientTotal, pin, sellPrice }: { clientTotal: number; pin: string; sellPrice?: number }) => {
      const body = { segmentId, treeVersion: session!.treeVersion, steps: session!.steps, clientTotal, idempotencyKey, pin, sellPrice, nameCheckId };
      setLost(false);
      // a dropped connection must never look like a failed sale: the same key returns the order if it was made
      for (let attempt = 0; ; attempt++) {
        try {
          return await post<{ transaction: Transaction }>('/agent/transactions', body);
        } catch (e) {
          if (e instanceof ApiError || attempt >= 3) {
            if (!(e instanceof ApiError)) setLost(true);
            throw e;
          }
          await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        }
      }
    },
    onSuccess: ({ transaction }) => {
      setPinOpen(false);
      clear(segmentId);
      invalidate();
      qc.invalidateQueries({ queryKey: ['sellPrices'] });
      router.replace(`/transaction/${transaction.id}/result`);
    },
    onError: (e) => {
      // a wrong PIN stays in the sheet for another try; anything else is shown on the page
      if (!(e instanceof ApiError && e.code === 'PIN_INVALID')) setPinOpen(false);
      if (e instanceof ApiError && e.code === 'PIN_REQUIRED') me.refetch();
      if (e instanceof ApiError && e.code === 'PRICE_CHANGED') setServerTotal(e.extra.total as number);
      if (e instanceof ApiError && e.code === 'TREE_OUTDATED') {
        clear(segmentId);
        tree.refetch();
        router.replace(`/segment/${segmentId}`);
      }
    },
  });

  const view = useMemo(() => {
    if (!tree.data || !session || session.steps.length === 0) return null;
    const ctx = { prefixes: config.data?.prefixes ?? [], packages: tree.data.packages };
    try {
      const price = computeTotal(session.steps, tree.data.tree, ctx, tree.data.markupTotal);
      const rows = describeSteps(session.steps, tree.data.tree, ctx);
      return { price, rows };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [tree.data, session, config.data]);

  // what the customer pays by default: the saved product price, else cost + margin
  const suggestedSell = useMemo(() => {
    if (!view || 'error' in view || !tree.data) return null;
    const packageId = view.price!.packageId ?? null;
    const saved = packageId ? savedPrices.data?.find((x) => x.packageId === packageId) : undefined;
    const m = margins.data;
    return saved?.sellPrice ?? view.price!.total + (m ? (m.bySegment[tree.data.segment.id] ?? m.default) : 0);
  }, [view, tree.data, savedPrices.data, margins.data]);
  useEffect(() => {
    if (sellText === null && suggestedSell !== null && !savedPrices.isLoading && !margins.isLoading) setSellText(String(suggestedSell));
  }, [suggestedSell, sellText, savedPrices.isLoading, margins.isLoading]);

  if (tree.isLoading || me.isLoading) return <Screen title="Konfirmasi"><Loading /></Screen>;
  if (!session || !view) return <Screen title="Konfirmasi"><ErrorView message="Sesi transaksi tidak ditemukan" onRetry={() => router.replace(`/segment/${segmentId}`)} /></Screen>;
  if ('error' in view) return <Screen title="Konfirmasi"><ErrorView message={view.error!} /></Screen>;

  const total = serverTotal ?? view.price!.total;
  const packageId = view.price!.packageId ?? null;
  const sellDigits = (sellText ?? '').replace(/\D/g, '');
  const sellPrice = sellDigits ? Number(sellDigits) : undefined;
  const cs = config.data?.cs?.whatsapp;
  const saldo = me.data?.saldo ?? 0;
  const enough = saldo >= total;
  const pinError = submit.error instanceof ApiError && submit.error.code === 'PIN_INVALID' ? submit.error.message + (typeof submit.error.extra.attemptsLeft === 'number' ? ` (sisa ${submit.error.extra.attemptsLeft} kali)` : '') : null;
  // the name check is used, expired or for another number (or missing): the agent checks the name again
  const nameCheckFailed = submit.error instanceof ApiError && ['NAME_CHECK_REQUIRED', 'NAME_CHECK_INVALID', 'NAME_CHECK_STALE'].includes(submit.error.code ?? '');
  const errorMsg = submit.error instanceof ApiError && submit.error.code !== 'PRICE_CHANGED' && submit.error.code !== 'PIN_INVALID' ? submit.error.message : null;

  return (
    <Screen title="Konfirmasi">
      <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled">
        <Card style={{ marginBottom: 12 }}>
          <SectionTitle>{tree.data!.segment.label}</SectionTitle>
          {view.rows!.map((r, i) => (
            <KeyValue key={i} label={r.label} value={r.value} />
          ))}
          {customerName ? <KeyValue label="Nama pemilik" value={customerName} bold /> : null}
        </Card>
        <Card style={{ marginBottom: 12 }}>
          <KeyValue label="Harga" value={formatRp(view.price!.amountBase)} />
          {view.price!.adminFee + view.price!.markupTotal > 0 ? <KeyValue label="Biaya Admin" value={formatRp(view.price!.adminFee + view.price!.markupTotal)} /> : null}
          <KeyValue label="Total dipotong dari saldo" value={formatRp(total)} bold />
          <KeyValue label="Saldo Anda" value={formatRp(saldo)} />
          <KeyValue label="Saldo setelah transaksi" value={formatRp(saldo - total)} last />
        </Card>
        <Card style={{ marginBottom: 12 }}>
          <Field
            label="Harga ke pelanggan (untuk rekap)"
            value={sellText ?? ''}
            onChangeText={(v) => setSellText(v.replace(/\D/g, ''))}
            keyboardType="number-pad"
            placeholder={suggestedSell !== null ? String(suggestedSell) : '0'}
            hint={packageId ? 'Disimpan untuk produk ini: transaksi berikutnya otomatis memakai harga ini.' : 'Dipakai untuk bon transaksi ini.'}
            style={{ marginBottom: 0 }}
            testID="confirm-sell-price"
          />
        </Card>
        {serverTotal !== null ? <Text style={{ color: colors.accent, marginBottom: 8, fontSize: font.small }}>Harga berubah menjadi {formatRp(serverTotal)}. Periksa kembali lalu tekan Bayar.</Text> : null}
        {!enough ? <Text style={{ color: colors.danger, marginBottom: 8 }}>Saldo tidak cukup. Silakan isi saldo terlebih dahulu.</Text> : null}
        {lost ? (
          <Card style={{ marginBottom: 12 }}>
            <Text style={{ color: colors.text, fontWeight: '700', marginBottom: 4 }}>Sedang diproses</Text>
            <Text style={{ color: colors.muted, fontSize: font.body, marginBottom: 10 }}>Koneksi terputus saat mengirim pesanan. Pesanan Anda mungkin sudah masuk dan sedang diproses: cek menu Riwayat sebelum mencoba lagi, atau hubungi CS.</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button title="Cek Riwayat" variant="outline" style={{ flex: 1 }} onPress={() => router.replace('/(tabs)/transaksi')} />
              <Button
                title="Hubungi CS"
                style={{ flex: 1 }}
                disabled={!cs}
                onPress={() => openLink(`https://wa.me/${toWa(cs!)}?text=${encodeURIComponent(`Halo CS, koneksi saya terputus saat order ${tree.data!.segment.label} (kode ${idempotencyKey.slice(0, 8).toUpperCase()}). Mohon dicek apakah pesanan sudah masuk.`)}`)}
              />
            </View>
          </Card>
        ) : errorMsg ? <Text style={{ color: colors.danger, marginBottom: 8 }}>{errorMsg}</Text> : null}
        {nameCheckFailed ? <Button title="Cek nama ulang" variant="outline" style={{ marginBottom: 10 }} onPress={() => router.replace(`/segment/${segmentId}/name-check`)} /> : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {!enough ? <Button title="Isi Saldo" variant="outline" style={{ flex: 1 }} onPress={() => router.push('/topup/amount')} /> : null}
          <Button title="Bayar" style={{ flex: 1 }} disabled={!enough} loading={submit.isPending && !pinOpen} onPress={() => { submit.reset(); setPinOpen(true); }} />
        </View>
      </KeyboardAwareScrollView>
      <PinSheet
        visible={pinOpen}
        hasPin={!!me.data?.hasPin}
        busy={submit.isPending}
        error={pinError}
        onClose={() => setPinOpen(false)}
        onSubmit={(pin) => submit.mutate({ clientTotal: total, pin, sellPrice })}
      />
    </Screen>
  );
}

/** 08xx → 628xx for wa.me */
function toWa(n: string) {
  const d = n.replace(/\D/g, '');
  return d.startsWith('0') ? '62' + d.slice(1) : d;
}
