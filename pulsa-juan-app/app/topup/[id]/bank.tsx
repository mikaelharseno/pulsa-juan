import { useLocalSearchParams, useRouter } from 'expo-router';
import React from 'react';

import { useSelectBank, useTopUp } from '../../../src/api/hooks';
import { PayMethodPicker } from '../../../src/components/PayMethodPicker';
import { ErrorView, Loading, Screen } from '../../../src/components/ui';

/** Payment method for a top-up that already exists (made by an app before 1.7.0, or opened from the home card). */
export default function TopUpBankScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const order = useTopUp(id);
  const select = useSelectBank(id);

  if (order.isLoading) return <Screen title="Pilih Pembayaran"><Loading /></Screen>;
  if (order.isError) return <Screen title="Pilih Pembayaran"><ErrorView message={(order.error as Error).message} onRetry={() => order.refetch()} /></Screen>;

  return (
    <Screen title="Pilih Pembayaran">
      <PayMethodPicker
        amount={order.data!.amount}
        initial={order.data!.bank}
        busy={select.isPending}
        error={select.isError ? (select.error as Error).message : null}
        onSubmit={(bank) => select.mutate(bank, { onSuccess: () => router.replace(`/topup/${id}/pay`) })}
      />
    </Screen>
  );
}
