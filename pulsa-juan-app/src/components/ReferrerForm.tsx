import React, { useState } from 'react';
import { Text } from 'react-native';

import { useSetReferrer } from '../api/hooks';
import { colors } from '../theme';
import { Button, Field } from './ui';

/** Referral code as the server stores it: capital letters and digits only, at most 12 characters. */
export function normalizeReferralCode(typed: string) {
  return typed.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

/**
 * Inviter code entry (only while the agent has no upline). The field keeps the text exactly as typed,
 * so the keyboard never sees it rewritten; ``normalizeReferralCode`` runs on blur and on save.
 */
export function ReferrerForm({ onDone }: { onDone?: (uplineName: string) => void }) {
  const [code, setCode] = useState('');
  const set = useSetReferrer();
  return (
    <>
      <Field
        label="Kode referral pengajak"
        value={code}
        onChangeText={setCode}
        onBlur={() => setCode(normalizeReferralCode)}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={20}
        placeholder="Contoh: AB12CD34"
        testID="referrer-code"
      />
      {set.isError ? <Text style={{ color: colors.danger, marginBottom: 8 }}>{(set.error as Error).message}</Text> : null}
      <Button
        title="Simpan kode"
        disabled={normalizeReferralCode(code).length < 4}
        loading={set.isPending}
        onPress={() => {
          const clean = normalizeReferralCode(code);
          setCode(clean);
          set.mutate(clean, { onSuccess: (m) => onDone?.(m.parent?.name ?? clean) });
        }}
      />
    </>
  );
}
