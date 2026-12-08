import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { collectedDestination } from 'pulsa-juan-common';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { ApiError, get, post } from '../../../src/api/client';
import { useTree } from '../../../src/api/hooks';
import { NameCheck } from '../../../src/api/types';
import { Button, Card, ErrorView, KeyValue, Loading, Screen } from '../../../src/components/ui';
import { useFlowSession } from '../../../src/flow/useFlowStore';
import { colors, font } from '../../../src/theme';

/** Longest wait, in milliseconds, for OtomaX to report a name before the page offers "Coba lagi". */
const NAME_WAIT_MS = 30_000;

/**
 * "Cek nama" page between the package pick and Konfirmasi on a tile with a name check (DANA,
 * GoPay, ShopeePay): it looks up the account holder's name and asks "Apakah ini benar?" before the
 * agent can pay.
 */
export default function NameCheckScreen() {
  const { segmentId } = useLocalSearchParams<{ segmentId: string }>();
  const router = useRouter();
  const tree = useTree(segmentId);
  const session = useFlowSession(segmentId);
  const destination = session ? collectedDestination(session.steps) : null;
  const [check, setCheck] = useState<NameCheck | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Counter of check runs: a run that is no longer the latest (retry, leaving the page) stops updating the page
  const attempt = useRef(0);

  const toConfirm = useCallback(
    (c: NameCheck | null) => {
      const params = c ? `?nameCheckId=${c.checkId}${c.status === 'READY' && c.customerName ? `&customerName=${encodeURIComponent(c.customerName)}` : ''}` : '';
      router.replace(`/segment/${segmentId}/confirm${params}`);
    },
    [router, segmentId],
  );

  const run = useCallback(async () => {
    if (!destination) return;
    const mine = ++attempt.current;
    setCheck(null);
    setTimedOut(false);
    setError(null);
    try {
      let c = await post<NameCheck>('/agent/name-checks', { segmentId, destination });
      const started = Date.now();
      while (c.status === 'PENDING' && Date.now() - started < NAME_WAIT_MS) {
        if (mine !== attempt.current) return;
        setCheck(c);
        await new Promise((r) => setTimeout(r, 2000));
        c = await get<NameCheck>(`/agent/name-checks/${c.checkId}`);
      }
      if (mine !== attempt.current) return;
      setCheck(c);
      if (c.status === 'PENDING') setTimedOut(true);
    } catch (e) {
      if (mine !== attempt.current) return;
      // the tile's name check was switched off meanwhile: go straight to Konfirmasi
      if (e instanceof ApiError && e.code === 'NAME_CHECK_OFF') return toConfirm(null);
      setError((e as Error).message);
    }
  }, [destination, segmentId, toConfirm]);

  useEffect(() => {
    run();
    return () => {
      attempt.current++;
    };
  }, [run]);

  const title = 'Cek nama';
  if (tree.isLoading) return <Screen title={title}><Loading /></Screen>;
  if (!session || !destination) return <Screen title={title}><ErrorView message="Sesi transaksi tidak ditemukan" onRetry={() => router.replace(`/segment/${segmentId}`)} /></Screen>;
  if (error) return <Screen title={title}><ErrorView message={error} onRetry={run} /></Screen>;

  const wallet = tree.data?.segment.label ?? '';
  const changeNumber = () => router.back();
  const waiting = !check || (check.status === 'PENDING' && !timedOut);

  return (
    <Screen title={title}>
      <Card style={{ marginBottom: 12 }}>
        <KeyValue label="Layanan" value={wallet} />
        <KeyValue label="Nomor tujuan" value={destination} last />
      </Card>

      {waiting ? (
        <Card style={{ alignItems: 'center', paddingVertical: 28 }}>
          <ActivityIndicator color={colors.teal} />
          <Text style={{ marginTop: 12, color: colors.muted, fontSize: font.body }} testID="name-check-waiting">Mengecek nama pemilik akun…</Text>
        </Card>
      ) : check!.status === 'READY' ? (
        <>
          <Card style={{ marginBottom: 12, alignItems: 'center', paddingVertical: 20 }}>
            <Ionicons name="person-circle-outline" size={44} color={colors.teal} />
            <Text style={{ marginTop: 6, color: colors.muted, fontSize: font.small }}>Nama pemilik {wallet}</Text>
            <Text style={{ marginTop: 4, color: colors.ink, fontSize: font.title, fontWeight: '700', textAlign: 'center' }} testID="name-check-name">{check!.customerName}</Text>
            <Text style={{ marginTop: 12, color: colors.text, fontSize: font.body }}>Apakah ini benar?</Text>
          </Card>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Bukan, ubah nomor" variant="outline" style={{ flex: 1 }} onPress={changeNumber} testID="name-check-wrong" />
            <Button title="Ya, lanjut" style={{ flex: 1 }} onPress={() => toConfirm(check)} testID="name-check-ok" />
          </View>
        </>
      ) : check!.status === 'NOT_PAYABLE' ? (
        <>
          <Card style={{ marginBottom: 12 }}>
            <Text style={{ color: colors.danger, fontWeight: '700', marginBottom: 4 }}>Nomor tidak terdaftar</Text>
            <Text style={{ color: colors.muted, fontSize: font.body }}>{check!.message ?? `Nomor ini tidak terdaftar di ${wallet}. Periksa lagi nomornya.`}</Text>
          </Card>
          <Button title="Ubah nomor" onPress={changeNumber} testID="name-check-change" />
        </>
      ) : (
        <>
          <Card style={{ marginBottom: 12 }}>
            <Text style={{ color: colors.text, fontWeight: '700', marginBottom: 4 }}>Nama belum bisa dicek</Text>
            <Text style={{ color: colors.muted, fontSize: font.body }}>
              {timedOut ? 'Pengecekan nama sedang lambat.' : check!.message ?? 'Nama belum bisa dicek saat ini.'} Coba lagi, atau lanjut tanpa cek nama. Pastikan nomor tujuan sudah benar: saldo yang terkirim ke nomor yang salah tidak bisa ditarik kembali.
            </Text>
          </Card>
          <View style={{ gap: 10 }}>
            <Button title="Coba lagi" variant="outline" onPress={run} testID="name-check-retry" />
            <Button title="Lanjut tanpa cek nama" variant="ink" onPress={() => toConfirm(check)} testID="name-check-skip" />
          </View>
        </>
      )}
    </Screen>
  );
}
