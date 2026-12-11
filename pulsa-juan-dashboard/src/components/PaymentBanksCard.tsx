import { Alert, Box, FormControlLabel, Paper, Switch, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, errMsg } from '../api';
import { useCan } from '../auth/useSession';

interface PaymentBank {
  bank: 'BRI' | 'BCA' | 'MANDIRI';
  accountNumber: string;
  accountName: string;
  hidden: boolean;
}

/**
 * "Bank di aplikasi" card on Top Up Saldo: one switch per filled-in bank account. A TOPUP admin turns a bank off
 * while its system is down, so agents cannot pick it for a new top-up; orders already made to it keep it.
 */
export function PaymentBanksCard() {
  const canSwitch = useCan('TOPUP');
  const qc = useQueryClient();
  const banks = useQuery({ queryKey: ['payment-banks'], queryFn: async () => (await api.get<PaymentBank[]>('/admin/payment-banks')).data });
  const toggle = useMutation({
    mutationFn: async (b: { bank: PaymentBank['bank']; hidden: boolean }) => (await api.put<PaymentBank[]>('/admin/payment-banks', b)).data,
    onSuccess: (data) => qc.setQueryData(['payment-banks'], data),
  });
  if (!banks.data?.length) return null;
  const hiddenCount = banks.data.filter((b) => b.hidden).length;

  return (
    <Paper variant="outlined" sx={{ px: 2, py: 1.25, mb: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap' }}>
        <Box>
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>Bank di aplikasi</Typography>
          <Typography variant="caption" color="text.secondary">Matikan bank yang sedang gangguan agar agen tidak bisa memilihnya</Typography>
        </Box>
        {banks.data.map((b) => (
          <FormControlLabel
            key={b.bank}
            control={
              <Switch
                checked={!b.hidden}
                disabled={!canSwitch || toggle.isPending}
                onChange={(e) => toggle.mutate({ bank: b.bank, hidden: !e.target.checked })}
              />
            }
            label={b.bank === 'MANDIRI' ? 'Mandiri' : b.bank}
          />
        ))}
      </Box>
      {hiddenCount > 0 && (
        <Alert severity="warning" sx={{ mt: 1 }}>
          {banks.data.filter((b) => b.hidden).map((b) => (b.bank === 'MANDIRI' ? 'Mandiri' : b.bank)).join(', ')} disembunyikan dari pilihan pembayaran di aplikasi.
        </Alert>
      )}
      {toggle.isError && <Alert severity="error" sx={{ mt: 1 }}>{errMsg(toggle.error)}</Alert>}
    </Paper>
  );
}
