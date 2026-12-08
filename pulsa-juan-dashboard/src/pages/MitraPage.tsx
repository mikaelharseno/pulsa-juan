import { Box, MenuItem, Paper, Select, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Link as RouterLink } from 'react-router-dom';
import { useState } from 'react';

import { api, fmtDate, fmtRp } from '../api';
import { PageHeader, StatusChip } from '../components/common';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { CsvColumn, csvDate } from '../lib/exportCsv';

interface Conn { id: string; parentCommisionId: string; childCommisionId: string; commisionAmount: number; createdAt: string; parent: { name: string } | null; child: { name: string } | null }
interface Comm { id: string; level: number; amount: number; status: string; beneficiaryCommisionId: string; createdAt: string; claimedAt: string | null; transaction: { trxNumber: number; status: string }; sourceAgent: { name: string } }

/** Tuple of every Koneksi mitra CSV column. */
const CONN_CSV: CsvColumn<Conn>[] = [
  { header: 'Pengundang', value: (c) => c.parent?.name },
  { header: 'Kode pengundang', value: (c) => c.parentCommisionId },
  { header: 'Mitra', value: (c) => c.child?.name },
  { header: 'Kode mitra', value: (c) => c.childCommisionId },
  { header: 'Sejak', value: (c) => csvDate(c.createdAt) },
];

/** Tuple of every Komisi CSV column. */
const COMM_CSV: CsvColumn<Comm>[] = [
  { header: 'Waktu', value: (c) => csvDate(c.createdAt) },
  { header: 'Transaksi', value: (c) => c.transaction.trxNumber },
  { header: 'Status transaksi', value: (c) => c.transaction.status },
  { header: 'Dari agen', value: (c) => c.sourceAgent.name },
  { header: 'Penerima (kode)', value: (c) => c.beneficiaryCommisionId },
  { header: 'Tingkat', value: (c) => c.level },
  { header: 'Nominal', value: (c) => c.amount },
  { header: 'Status', value: (c) => c.status },
  { header: 'Diklaim', value: (c) => csvDate(c.claimedAt) },
];

export default function MitraPage() {
  const conns = useQuery({ queryKey: ['admin-connections'], queryFn: async () => (await api.get<{ connections: Conn[] }>('/admin/mitra-connections')).data.connections });
  const [status, setStatus] = useState('ALL');
  const comms = useQuery({ queryKey: ['admin-commissions', status], queryFn: async () => (await api.get<{ commissions: Comm[] }>('/admin/commissions', { params: { status } })).data.commissions });

  return (
    <Box>
      <PageHeader title="Referral" subtitle="Koneksi mitra (pengundang → mitra) dan komisi yang dihasilkan. Besar komisi diatur per produk di menu Komisi (satu tingkat, dari margin kita; harga mitra tidak naik)." />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>Koneksi mitra</Typography>
        <Box sx={{ ml: 'auto' }}><ExportCsvButton name="koneksi-mitra" columns={CONN_CSV} rows={conns.data ?? []} disabled={!conns.data?.length} /></Box>
      </Box>
      <Paper sx={{ overflowX: 'auto', mb: 3 }}>
        <Table size="small">
          <TableHead><TableRow><TableCell>Pengundang</TableCell><TableCell>Mitra</TableCell><TableCell>Sejak</TableCell><TableCell /></TableRow></TableHead>
          <TableBody>
            {(conns.data ?? []).map((c) => (
              <TableRow key={c.id} hover>
                <TableCell>{c.parent?.name ?? '-'} <code>{c.parentCommisionId}</code></TableCell>
                <TableCell>{c.child?.name ?? '-'} <code>{c.childCommisionId}</code></TableCell>
                <TableCell>{fmtDate(c.createdAt)}</TableCell>
                <TableCell align="right"><RouterLink to="/komisi">Atur komisi</RouterLink></TableCell>
              </TableRow>
            ))}
            {conns.data?.length === 0 && <TableRow><TableCell colSpan={4} align="center" sx={{ py: 3, color: 'text.secondary' }}>Belum ada koneksi</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Paper>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>Komisi</Typography>
        <Select size="small" value={status} onChange={(e) => setStatus(e.target.value)}>
          <MenuItem value="ALL">Semua</MenuItem><MenuItem value="UNCLAIMED">Belum diklaim</MenuItem><MenuItem value="CLAIMED">Diklaim</MenuItem><MenuItem value="VOIDED">Batal</MenuItem>
        </Select>
        <Box sx={{ ml: 'auto' }}><ExportCsvButton name="komisi" columns={COMM_CSV} rows={comms.data ?? []} disabled={!comms.data?.length} /></Box>
      </Box>
      <Paper sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead><TableRow><TableCell>Waktu</TableCell><TableCell>Transaksi</TableCell><TableCell>Dari agen</TableCell><TableCell>Penerima (kode)</TableCell><TableCell>Tingkat</TableCell><TableCell align="right">Nominal</TableCell><TableCell>Status</TableCell><TableCell>Diklaim</TableCell></TableRow></TableHead>
          <TableBody>
            {(comms.data ?? []).map((c) => (
              <TableRow key={c.id} hover>
                <TableCell>{fmtDate(c.createdAt)}</TableCell>
                <TableCell>#{c.transaction.trxNumber} <StatusChip status={c.transaction.status} /></TableCell>
                <TableCell>{c.sourceAgent.name}</TableCell>
                <TableCell><code>{c.beneficiaryCommisionId}</code></TableCell>
                <TableCell>{c.level === 1 ? 'Pengundang' : 'Tingkat 2'}</TableCell>
                <TableCell align="right">{fmtRp(c.amount)}</TableCell>
                <TableCell><StatusChip status={c.status} /></TableCell>
                <TableCell>{fmtDate(c.claimedAt)}</TableCell>
              </TableRow>
            ))}
            {comms.data?.length === 0 && <TableRow><TableCell colSpan={8} align="center" sx={{ py: 3, color: 'text.secondary' }}>Belum ada komisi</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Paper>
    </Box>
  );
}
