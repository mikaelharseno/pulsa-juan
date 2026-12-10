import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';

import { useCreateTopUp } from '../../src/api/hooks';
import { PayMethodPicker } from '../../src/components/PayMethodPicker';
import { ErrorView, Screen } from '../../src/components/ui';

/**
 * Payment method for a new top-up: the order is created only when the agent presses "Lanjut", with the amount
 * from the Isi Saldo screen and the picked method, so backing out leaves no unpaid order behind.
 */
export default function NewTopUpBankScreen() {
  const { amount: amountParam } = useLocalSearchParams<{ amount: string }>();
  const router = useRouter();
  const create = useCreateTopUp();
  const amount = Number(amountParam);

  if (!Number.isInteger(amount) || amount <= 0) {
    return <Screen title="Pilih Pembayaran"><ErrorView message="Nominal top up tidak valid" onRetry={() => router.back()} /></Screen>;
  }
  return (
    <Screen title="Pilih Pembayaran">
      <PayMethodPicker
        amount={amount}
        busy={create.isPending}
        error={create.isError ? (create.error as Error).message : null}
        onSubmit={(bank) => create.mutate({ amount, bank }, { onSuccess: (order) => router.replace(`/topup/${order.id}/pay`) })}
      />
    </Screen>
  );
}
