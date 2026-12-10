import { useRouter } from 'expo-router';
import { formatNumberId, formatRp, parseRp } from 'pulsa-juan-common';
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

import { useAgentConfig } from '../../src/api/hooks';
import { AmountField, Button, Card, Chip, Screen } from '../../src/components/ui';
import { colors, font } from '../../src/theme';

const QUICK = [50000, 100000, 200000, 400000, 1000000];

export default function TopUpAmountScreen() {
  const router = useRouter();
  const config = useAgentConfig();
  const [raw, setRaw] = useState('');
  const amount = parseRp(raw);
  const min = config.data?.topUpMin ?? 10000;
  const max = config.data?.topUpMax ?? 5000000;
  const error = !raw ? null : amount < min ? `Minimal ${formatRp(min)}` : amount > max ? `Maksimal ${formatRp(max)}` : null;

  return (
    <Screen title="Isi Saldo">
      <KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled">
        <Card>
          <AmountField label="Jumlah Deposit" value={amount} onChange={(n) => setRaw(n ? String(n) : '')} placeholder={min} autoFocus error={error} hint={`Minimal ${formatRp(min)}, maksimal ${formatRp(max)}`} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: 6 }}>
            {QUICK.map((q) => (
              <Chip key={q} icon="add-circle-outline" label={formatNumberId(q)} selected={amount === q} onPress={() => setRaw(String(q))} />
            ))}
          </View>
          <Button
            title="Pilih Pembayaran"
            disabled={!raw || !!error}
            onPress={() => router.push({ pathname: '/topup/bank', params: { amount: String(amount) } })}
          />
        </Card>
        <Text style={{ color: colors.muted, fontSize: font.small, marginTop: 12, lineHeight: 18 }}>
          Setelah memilih bank, Anda akan mendapat nominal transfer dengan 3 digit kode unik agar pembayaran cepat kami kenali.
        </Text>
      </KeyboardAwareScrollView>
    </Screen>
  );
}
