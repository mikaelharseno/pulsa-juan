import { Box, Button, Paper, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { api, fmtDate, fmtRp } from '../api';
import { CsvColumn, csvDate, fetchAllPages } from '../lib/exportCsv';
import { DateRangeFields } from './DateRangeFields';
import { ExportCsvButton } from './ExportCsvButton';

/** Kind of one money-history row: a paid top-up, or one kind of hutang change. */
type MoneyKind = 'TOPUP' | 'CREDIT_TOPUP' | 'PAYMENT' | 'REFUND_CLAWBACK' | 'TRANSFER_REVERSAL' | 'OPENING_BALANCE';

interface MoneyEntry {
  id: string;
  kind: MoneyKind;
  at: string;
  moneyIn: number;
  saldoIn: number;
  hutangDelta: number;
  hutangAfter: number | null;
  topUpNumber: number | null;
  bank: string | null;
  proofImageUrl: string | null;
  note: string | null;
  adminName: string | null;
  adminEmail: string | null;
}

interface MoneyTotals {
  topUpMoneyIn: number;
  hutangAdded: number;
  hutangPaid: number;
  moneyIn: number;
  hutangNow: number;
}

interface MoneyPage {
  entries: MoneyEntry[];
  totals: MoneyTotals;
  total: number;
  page: number;
  pageSize: number;
}

/** Lookup dict from each money-history kind to its Jenis label. */
const KIND_LABEL: Record<MoneyKind, string> = {
  TOPUP: 'Top up',
  CREDIT_TOPUP: 'Top up kredit (hutang bertambah)',
  PAYMENT: 'Pelunasan hutang',
  REFUND_CLAWBACK: 'Tarik komisi refund (hutang bertambah)',
  TRANSFER_REVERSAL: 'Pembatalan transfer (hutang bertambah)',
  OPENING_BALANCE: 'Hutang sebelum riwayat dicatat',
};

/** Reference text of a money-history row: the top-up number, or the row's own note. */
function referenceText(e: MoneyEntry) {
  return e.topUpNumber ? `Top up #${e.topUpNumber}${e.bank ? ` · ${e.bank}` : ''}` : e.note ?? '';
}

/** Admin text of a money-history row: name, or "Sistem" when no admin made the change. */
function adminText(e: MoneyEntry) {
  return e.adminName ?? 'Sistem';
}

/** Tuple of every Uang Masuk & Hutang CSV column, in table order. */
const MONEY_CSV: CsvColumn<MoneyEntry>[] = [
  { header: 'Waktu', value: (e) => csvDate(e.at) },
  { header: 'Jenis', value: (e) => KIND_LABEL[e.kind] ?? e.kind },
  { header: 'Referensi', value: referenceText },
  { header: 'Uang masuk', value: (e) => e.moneyIn },
  { header: 'Saldo masuk', value: (e) => e.saldoIn },
  { header: 'Hutang +/-', value: (e) => e.hutangDelta },
  { header: 'Hutang setelah', value: (e) => e.hutangAfter },
  { header: 'Diproses oleh', value: adminText },
  { header: 'Email admin', value: (e) => e.adminEmail },
  { header: 'Bukti', value: (e) => e.proofImageUrl },
];

function TotalCard({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <Paper variant="outlined" sx={{ px: 2, py: 1.25, minWidth: 180 }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography variant="h6" sx={{ fontWeight: 800, color }}>{fmtRp(value)}</Typography>
    </Paper>
  );
}

/**
 * Agent detail tab "Uang Masuk & Hutang": every paid top-up and every hutang change of one agent, with the
 * admin who processed it, totals for the chosen days, and a CSV export.
 */
export function MoneyHistoryTable({ agentId }: { agentId: string }) {
  const [range, setRange] = useState({ from: '', to: '' });
  const filters = { from: range.from || undefined, to: range.to || undefined };
  const url = `/admin/agents/${agentId}/money-history`;
  const q = useInfiniteQuery({
    queryKey: ['admin-agent', agentId, 'money-history', range.from, range.to],
    queryFn: async ({ pageParam }) => (await api.get<MoneyPage>(url, { params: { ...filters, page: pageParam } })).data,
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.entries) ?? [];
  const totals = q.data?.pages[0]?.totals;
  const total = q.data?.pages[0]?.total ?? 0;
  const exportAll = () =>
    fetchAllPages(async (page, pageSize) => {
      const d = (await api.get<MoneyPage>(url, { params: { ...filters, page, pageSize } })).data;
      return { rows: d.entries, total: d.total };
    });

  return (
    <Box>
      <Box sx={{ display: 'flex', gap: 1, mb: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
        <DateRangeFields from={range.from} to={range.to} onChange={setRange} />
        <Typography variant="body2" color="text.secondary" sx={{ ml: 'auto' }}>
          {rows.length} dari {total} · terbaru di atas
        </Typography>
        <ExportCsvButton name={`uang-masuk-hutang-${agentId}`} columns={MONEY_CSV} load={exportAll} disabled={!total} />
      </Box>
      {totals && (
        <Box sx={{ display: 'flex', gap: 1.5, mb: 1.5, flexWrap: 'wrap' }}>
          <TotalCard label="Uang masuk dari top up" value={totals.topUpMoneyIn} />
          <TotalCard label="Uang masuk dari pelunasan hutang" value={totals.hutangPaid} />
          <TotalCard label="Total uang masuk" value={totals.moneyIn} color="success.main" />
          <TotalCard label="Hutang bertambah" value={totals.hutangAdded} color="error.main" />
          <TotalCard label="Hutang sekarang" value={totals.hutangNow} color={totals.hutangNow > 0 ? 'error.main' : undefined} />
        </Box>
      )}
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Waktu</TableCell>
              <TableCell>Jenis</TableCell>
              <TableCell>Referensi</TableCell>
              <TableCell align="right">Uang masuk</TableCell>
              <TableCell align="right">Saldo masuk</TableCell>
              <TableCell align="right">Hutang +/-</TableCell>
              <TableCell align="right">Hutang setelah</TableCell>
              <TableCell>Diproses oleh</TableCell>
              <TableCell>Bukti</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((e) => (
              <TableRow key={`${e.kind}-${e.id}`} hover>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(e.at)}</TableCell>
                <TableCell>{KIND_LABEL[e.kind] ?? e.kind}</TableCell>
                <TableCell>{referenceText(e)}</TableCell>
                <TableCell align="right" sx={{ color: e.moneyIn ? 'success.main' : 'text.disabled', fontWeight: e.moneyIn ? 700 : 400 }}>{e.moneyIn ? fmtRp(e.moneyIn) : '-'}</TableCell>
                <TableCell align="right">{e.saldoIn ? fmtRp(e.saldoIn) : '-'}</TableCell>
                <TableCell align="right" sx={{ color: e.hutangDelta > 0 ? 'error.main' : e.hutangDelta < 0 ? 'success.main' : 'text.disabled', fontWeight: 600 }}>
                  {e.hutangDelta ? `${e.hutangDelta > 0 ? '+' : ''}${fmtRp(e.hutangDelta)}` : '-'}
                </TableCell>
                <TableCell align="right">{e.hutangAfter === null ? '-' : fmtRp(e.hutangAfter)}</TableCell>
                <TableCell>
                  {adminText(e)}
                  {e.adminEmail && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{e.adminEmail}</Typography>
                  )}
                </TableCell>
                <TableCell>
                  {e.proofImageUrl ? (
                    <a href={e.proofImageUrl} target="_blank" rel="noreferrer">
                      <img src={e.proofImageUrl} alt="bukti" style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 4 }} />
                    </a>
                  ) : (
                    '-'
                  )}
                </TableCell>
              </TableRow>
            ))}
            {q.isSuccess && rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} align="center" sx={{ py: 4, color: 'text.secondary' }}>Belum ada uang masuk atau hutang</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Paper>
      {q.hasNextPage && (
        <Box sx={{ textAlign: 'center', mt: 1.5 }}>
          <Button variant="outlined" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>Muat lagi</Button>
        </Box>
      )}
    </Box>
  );
}
