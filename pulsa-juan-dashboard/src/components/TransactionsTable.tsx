import { Box, Button, Chip, Paper, Table, TableBody, TableCell, TableHead, TableRow, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { statusMeta } from 'pulsa-juan-common';

import { api, errMsg, fmtDate, fmtRp } from '../api';
import { useCan } from '../auth/useSession';
import { CsvColumn, csvDate, fetchAllPages } from '../lib/exportCsv';
import { ConfirmDialog, StatusChip } from './common';
import { DateRangeFields } from './DateRangeFields';
import { ExportCsvButton } from './ExportCsvButton';

export interface Trx {
  id: string;
  trxNumber: number;
  segmentLabel: string;
  phoneNumber: string | null;
  customerId: string | null;
  /** holder name from the e-wallet name check the agent confirmed */
  customerName?: string | null;
  summary: { label: string; value: string }[];
  amountBase: number;
  adminFee: number;
  markupTotal: number;
  total: number;
  status: string;
  fulfillmentMode: 'MANUAL' | 'AUTO';
  provider: string | null;
  serialNumber: string | null;
  failReason: string | null;
  refundReason: string | null;
  supplierMessage: string | null;
  /** time the order was held after a supply-side failure (saldo not refunded) */
  heldAt: string | null;
  heldReason: string | null;
  supplierAttempt: number;
  createdAt: string;
  processedAt: string | null;
  refundedAt: string | null;
  agent: { id: string; name: string; phone: string | null };
  package: { code: string; name: string; supplierSku: string | null } | null;
  supplierAdmin?: number;
  billCheck?: {
    number: number; customerName: string | null; periode: string | null; amountDue: number; supplierAdmin: number; ourFee: number;
    biller: { key: string; name: string; payCode: string };
  } | null;
}

interface TrxPage {
  transactions: Trx[];
  total: number;
  page: number;
  pageSize: number;
}

const PAGE_SIZE = 50;
const STATUS_FILTERS = [
  { value: 'ALL', label: 'Semua' },
  { value: 'PENDING', label: 'Menunggu' },
  { value: 'HELD', label: 'Ditahan' },
  { value: 'SUCCESS', label: 'Sukses' },
  { value: 'FAILED', label: 'Gagal' },
  { value: 'REFUNDED', label: 'Direfund' },
];

/** Tuple of every Order Isi Pulsa CSV column, in table order plus the money split. */
const TRX_CSV: CsvColumn<Trx>[] = [
  { header: 'No', value: (t) => t.trxNumber },
  { header: 'Waktu', value: (t) => csvDate(t.createdAt) },
  { header: 'Agen', value: (t) => t.agent.name },
  { header: 'HP agen', value: (t) => t.agent.phone },
  { header: 'Layanan', value: (t) => t.segmentLabel },
  { header: 'Tujuan', value: (t) => t.phoneNumber ?? t.customerId },
  { header: 'Nama tujuan', value: (t) => t.customerName ?? t.billCheck?.customerName },
  { header: 'Paket', value: (t) => t.package?.name ?? t.billCheck?.biller.name },
  { header: 'Kode produk', value: (t) => t.package?.supplierSku ?? t.package?.code ?? t.billCheck?.biller.payCode },
  { header: 'Harga dasar', value: (t) => t.amountBase },
  { header: 'Biaya admin', value: (t) => t.adminFee },
  { header: 'Total', value: (t) => t.total },
  { header: 'Status', value: (t) => statusMeta(t.status).label },
  { header: 'Ditahan', value: (t) => (t.status === 'PENDING' && t.heldAt ? 'Ya' : '') },
  { header: 'Proses', value: (t) => (t.provider === 'otomax' ? 'OtomaX' : t.fulfillmentMode === 'MANUAL' ? 'Manual' : t.provider) },
  { header: 'SN', value: (t) => t.serialNumber },
  { header: 'Alasan gagal / refund', value: (t) => t.refundReason ?? t.failReason },
  { header: 'Diproses', value: (t) => csvDate(t.processedAt) },
];

/**
 * "Isi pulsa" order log: newest first, all statuses by default, "Muat lagi"
 * paging. With `agentId` it is scoped to one agent (agent detail page and
 * /transactions?agentId=…).
 */
export function TransactionsTable({ agentId, showAgent = true }: { agentId?: string; showAgent?: boolean }) {
  const [status, setStatus] = useState('ALL');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const canAct = useCan('TOPUP');
  const qc = useQueryClient();
  const filters = {
    ...(status === 'HELD' ? { held: '1' } : { status }),
    search: applied || undefined,
    agentId,
    from: range.from || undefined,
    to: range.to || undefined,
  };
  const exportAll = () =>
    fetchAllPages(async (page, pageSize) => {
      const d = (await api.get<TrxPage>('/admin/transactions', { params: { ...filters, page, pageSize } })).data;
      return { rows: d.transactions, total: d.total };
    });
  const q = useInfiniteQuery({
    queryKey: ['admin-transactions', status, applied, agentId ?? null, range.from, range.to],
    queryFn: async ({ pageParam }) => (await api.get<TrxPage>('/admin/transactions', { params: { ...filters, page: pageParam, pageSize: PAGE_SIZE } })).data,
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
    refetchInterval: 20_000,
  });
  const rows = q.data?.pages.flatMap((p) => p.transactions) ?? [];
  const total = q.data?.pages[0]?.total ?? 0;

  const [succeed, setSucceed] = useState<Trx | null>(null);
  const [fail, setFail] = useState<Trx | null>(null);
  const [refund, setRefund] = useState<Trx | null>(null);
  const [detail, setDetail] = useState<Trx | null>(null);
  const [resend, setResend] = useState<Trx | null>(null);
  const [sn, setSn] = useState('');
  const [reason, setReason] = useState('');
  const settle = useMutation({
    mutationFn: async ({ id, body }: { id: string; body: object }) => (await api.put(`/admin/transactions/${id}`, body)).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-transactions'] });
      qc.invalidateQueries({ queryKey: ['admin-agents'] });
      qc.invalidateQueries({ queryKey: ['admin-agent'] });
      setSucceed(null);
      setFail(null);
      setRefund(null);
      setSn('');
      setReason('');
    },
  });
  const resendMutation = useMutation({
    mutationFn: async (id: string) => (await api.post<Trx>(`/admin/transactions/${id}/resend`)).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-transactions'] });
      qc.invalidateQueries({ queryKey: ['admin-agents'] });
      qc.invalidateQueries({ queryKey: ['admin-agent'] });
      setResend(null);
    },
  });
  const closeDialogs = () => {
    setResend(null);
    resendMutation.reset();
    setSucceed(null);
    setFail(null);
    setRefund(null);
    setReason('');
    settle.reset();
  };
  const cols = showAgent ? 11 : 10;

  return (
    <Box>
      <Box sx={{ display: 'flex', gap: 1, mb: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
        <ToggleButtonGroup size="small" exclusive value={status} onChange={(_, v) => v && setStatus(v)}>
          {STATUS_FILTERS.map((f) => (
            <ToggleButton key={f.value} value={f.value} sx={{ px: 1.5 }}>
              {f.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <TextField
          size="small"
          placeholder={showAgent ? 'Cari no. HP / ID / agen / SN / #' : 'Cari no. HP / ID / SN / #'}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && setApplied(search)}
          onBlur={() => setApplied(search)}
          sx={{ minWidth: 240 }}
        />
        <DateRangeFields from={range.from} to={range.to} onChange={setRange} />
        <Typography variant="body2" color="text.secondary" sx={{ ml: 'auto' }}>
          {rows.length} dari {total} order · terbaru di atas
        </Typography>
        <ExportCsvButton name={agentId ? 'order-agen' : 'order-isi-pulsa'} columns={TRX_CSV} load={exportAll} disabled={!total} />
      </Box>
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>#</TableCell>
              <TableCell>Waktu</TableCell>
              {showAgent && <TableCell>Agen</TableCell>}
              <TableCell>Layanan</TableCell>
              <TableCell>Tujuan</TableCell>
              <TableCell>Paket / SKU</TableCell>
              <TableCell align="right">Total</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Proses</TableCell>
              <TableCell>SN / alasan</TableCell>
              <TableCell align="right">Aksi</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((t) => (
              <TableRow key={t.id} hover>
                <TableCell>{t.trxNumber}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(t.createdAt)}</TableCell>
                {showAgent && (
                  <TableCell>
                    <RouterLink to={`/agents/${t.agent.id}`} style={{ color: 'inherit', fontWeight: 700 }}>
                      {t.agent.name}
                    </RouterLink>
                    <br />
                    <Typography variant="caption" color="text.secondary">{t.agent.phone}</Typography>
                  </TableCell>
                )}
                <TableCell>{t.segmentLabel}</TableCell>
                <TableCell>
                  {t.phoneNumber ?? t.customerId ?? '-'}
                  {t.customerName ? (
                    <Typography variant="caption" color="text.secondary" component="div">a.n. {t.customerName}</Typography>
                  ) : null}
                </TableCell>
                <TableCell>
                  {t.package ? (
                    <>
                      {t.package.name}
                      <br />
                      <Typography variant="caption" color="text.secondary">{t.package.supplierSku ?? t.package.code}</Typography>
                    </>
                  ) : t.billCheck ? (
                    <>
                      Tagihan {fmtRp(t.amountBase)}
                      <br />
                      <Typography variant="caption" color="text.secondary">{t.billCheck.biller.payCode || t.billCheck.biller.key}</Typography>
                    </>
                  ) : (
                    <Typography variant="caption" color="text.secondary">{fmtRp(t.amountBase)} + admin {fmtRp(t.adminFee)}</Typography>
                  )}
                </TableCell>
                <TableCell align="right">
                  <b>{fmtRp(t.total)}</b>
                  {t.markupTotal > 0 && (
                    <>
                      <br />
                      <Typography variant="caption" color="text.secondary">termasuk markup {fmtRp(t.markupTotal)}</Typography>
                    </>
                  )}
                </TableCell>
                <TableCell>
                  <StatusChip status={t.status} />
                  {t.status === 'PENDING' && t.heldAt && (
                    <Tooltip title={t.heldReason ?? ''}>
                      <Chip size="small" color="warning" label="Ditahan" sx={{ ml: 0.5 }} />
                    </Tooltip>
                  )}
                </TableCell>
                <TableCell>
                  <Chip size="small" variant="outlined" label={t.fulfillmentMode === 'AUTO' ? `Otomatis · ${t.provider ?? '-'}` : t.provider && t.provider !== 'manual' ? `Manual · ${t.provider}` : 'Manual'} />
                </TableCell>
                <TableCell>
                  {t.status === 'REFUNDED' ? (
                    <>
                      {t.refundReason ?? '-'}
                      {t.serialNumber && (
                        <>
                          <br />
                          <Typography variant="caption" color="text.secondary">SN {t.serialNumber}</Typography>
                        </>
                      )}
                    </>
                  ) : (
                    t.serialNumber ?? t.failReason ?? '-'
                  )}
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  <Button size="small" onClick={() => setDetail(t)}>Detail</Button>
                  {canAct && t.status === 'PENDING' && (
                    <>
                      {t.heldAt && t.provider === 'otomax' && (
                        <Button size="small" variant="outlined" color="warning" sx={{ ml: 1 }} onClick={() => setResend(t)}>Kirim ulang</Button>
                      )}
                      <Button size="small" variant="contained" color="success" sx={{ ml: 1 }} onClick={() => setSucceed(t)}>Sukses</Button>
                      <Button size="small" color="error" sx={{ ml: 1 }} onClick={() => setFail(t)}>Gagal</Button>
                    </>
                  )}
                  {canAct && t.status === 'SUCCESS' && (
                    <Button size="small" color="warning" sx={{ ml: 1 }} onClick={() => setRefund(t)}>Refund</Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {q.isSuccess && rows.length === 0 && (
              <TableRow><TableCell colSpan={cols} align="center" sx={{ color: 'text.secondary', py: 4 }}>Tidak ada order</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Paper>
      {q.hasNextPage && (
        <Box sx={{ textAlign: 'center', mt: 1.5 }}>
          <Button variant="outlined" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
            {q.isFetchingNextPage ? 'Memuat...' : 'Muat lagi'}
          </Button>
        </Box>
      )}

      <ConfirmDialog open={!!resend} title={`Kirim ulang #${resend?.trxNumber ?? ''} ke OtomaX?`} confirmLabel="Kirim ulang" confirmColor="warning" busy={resendMutation.isPending} error={resendMutation.isError ? errMsg(resendMutation.error) : null} onClose={closeDialogs} onConfirm={() => resend && resendMutation.mutate(resend.id)}>
        <Typography variant="body2" sx={{ mb: 1 }}>
          Pastikan deposit OtomaX cukup dan produk sudah normal. Order dikirim lagi sebagai kiriman ke-{(resend?.supplierAttempt ?? 1) + 1} (refID {resend?.trxNumber}R{(resend?.supplierAttempt ?? 1) + 1}); saldo agen tidak dipotong lagi.
        </Typography>
        {resend?.heldReason && (
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', wordBreak: 'break-word' }}>Ditahan karena: {resend.heldReason}</Typography>
        )}
      </ConfirmDialog>
      <ConfirmDialog open={!!succeed} title={`Tandai sukses #${succeed?.trxNumber ?? ''}`} confirmLabel="Sukses" confirmColor="success" busy={settle.isPending} error={settle.isError ? errMsg(settle.error) : null} onClose={closeDialogs} onConfirm={() => succeed && settle.mutate({ id: succeed.id, body: { status: 'SUCCESS', serialNumber: sn || undefined } })}>
        <TextField label="SN / token (opsional)" fullWidth value={sn} onChange={(e) => setSn(e.target.value)} autoFocus />
      </ConfirmDialog>
      <ConfirmDialog open={!!fail} title={`Tandai gagal #${fail?.trxNumber ?? ''}`} confirmLabel="Gagal & refund" confirmColor="error" busy={settle.isPending} error={settle.isError ? errMsg(settle.error) : null} onClose={closeDialogs} onConfirm={() => fail && settle.mutate({ id: fail.id, body: { status: 'FAILED', failReason: reason || undefined } })}>
        <Typography variant="body2" sx={{ mb: 1 }}>Saldo {fmtRp(fail?.total ?? 0)} akan dikembalikan ke agen dan komisi mitra dibatalkan.</Typography>
        <TextField label="Alasan" fullWidth value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </ConfirmDialog>
      <ConfirmDialog open={!!refund} title={`Refund order sukses #${refund?.trxNumber ?? ''}`} confirmLabel="Refund" confirmColor="warning" busy={settle.isPending} disabled={!reason.trim()} error={settle.isError ? errMsg(settle.error) : null} onClose={closeDialogs} onConfirm={() => refund && settle.mutate({ id: refund.id, body: { status: 'REFUNDED', refundReason: reason.trim() } })}>
        <Typography variant="body2" sx={{ mb: 1 }}>
          Order ini sudah sukses. Saldo {fmtRp(refund?.total ?? 0)} dikembalikan ke agen; komisi mitra dibatalkan, dan komisi yang sudah diklaim ditarik dari saldo pengundang (kekurangan dicatat sebagai hutang).
        </Typography>
        <TextField label="Alasan refund" fullWidth value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </ConfirmDialog>
      <ConfirmDialog open={!!detail} title={`Detail order #${detail?.trxNumber ?? ''}`} confirmLabel="Tutup" onClose={() => setDetail(null)} onConfirm={() => setDetail(null)} maxWidth="sm">
        {detail && (
          <Table size="small">
            <TableBody>
              {detail.summary.map((r, i) => (
                <TableRow key={i}><TableCell sx={{ color: 'text.secondary' }}>{r.label}</TableCell><TableCell align="right">{r.value}</TableCell></TableRow>
              ))}
              <TableRow><TableCell sx={{ color: 'text.secondary' }}>Harga dasar</TableCell><TableCell align="right">{fmtRp(detail.amountBase)}</TableCell></TableRow>
              <TableRow><TableCell sx={{ color: 'text.secondary' }}>Biaya admin</TableCell><TableCell align="right">{fmtRp(detail.adminFee)}{detail.billCheck && <Typography component="span" variant="caption" color="text.secondary"> (supplier {fmtRp(detail.billCheck.supplierAdmin)} + kita {fmtRp(detail.billCheck.ourFee)})</Typography>}</TableCell></TableRow>
              <TableRow><TableCell sx={{ color: 'text.secondary' }}>Markup referral</TableCell><TableCell align="right">{fmtRp(detail.markupTotal)}</TableCell></TableRow>
              <TableRow><TableCell><b>Total</b></TableCell><TableCell align="right"><b>{fmtRp(detail.total)}</b></TableCell></TableRow>
              <TableRow><TableCell sx={{ color: 'text.secondary' }}>Status</TableCell><TableCell align="right"><StatusChip status={detail.status} /></TableCell></TableRow>
              <TableRow><TableCell sx={{ color: 'text.secondary' }}>Diproses</TableCell><TableCell align="right">{fmtDate(detail.processedAt)}</TableCell></TableRow>
              {detail.billCheck && (
                <TableRow><TableCell sx={{ color: 'text.secondary' }}>Tagihan</TableCell><TableCell align="right">{detail.billCheck.biller.name} · cek C{detail.billCheck.number} · kode bayar <code>{detail.billCheck.biller.payCode || '-'}</code></TableCell></TableRow>
              )}
              {detail.billCheck && detail.serialNumber && (
                <TableRow><TableCell sx={{ color: 'text.secondary' }}>No. Referensi</TableCell><TableCell align="right" sx={{ fontFamily: 'monospace' }}>{detail.serialNumber}</TableCell></TableRow>
              )}
              {detail.provider === 'otomax' && (
                <TableRow><TableCell sx={{ color: 'text.secondary' }}>OtomaX (refID {detail.supplierAttempt > 1 ? `${detail.trxNumber}R${detail.supplierAttempt}` : `#${detail.trxNumber}`})</TableCell><TableCell align="right" sx={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-word' }}>{detail.supplierMessage ?? 'belum ada balasan'}</TableCell></TableRow>
              )}
              {detail.heldAt && (
                <TableRow><TableCell sx={{ color: 'text.secondary' }}>Ditahan</TableCell><TableCell align="right" sx={{ fontSize: 12, wordBreak: 'break-word' }}>{fmtDate(detail.heldAt)} · {detail.heldReason ?? '-'}</TableCell></TableRow>
              )}
              {detail.refundedAt && (
                <TableRow><TableCell sx={{ color: 'text.secondary' }}>Direfund</TableCell><TableCell align="right">{fmtDate(detail.refundedAt)} · {detail.refundReason}</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        )}
      </ConfirmDialog>
    </Box>
  );
}
